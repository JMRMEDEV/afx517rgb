/*
 * TUF RGB Keyboard Controller
 * Firmware V0.3
 * Target: ESP32-C3 SuperMini
 * Arduino ESP32 Core 3.x (tested on 3.3.13, NimBLE backend)
 *
 * New in V0.3.3:
 *  - Once settings have been saved (SAVE), the controller boots with the
 *    lights on, using them. Never saved: it still boots with the lights off.
 *
 * New in V0.3.2:
 *  - Bluetooth transmit power pinned at +9 dBm. V0.3.1 used +20 dBm,
 *    which stops the SuperMini from advertising at all. Don't use 0.3.1.
 *
 * New in V0.3.1:
 *  - Bluetooth transmit power raised from +9 to +20 dBm
 *
 * New in V0.3:
 *  - Password-protected light control over BLE (USB serial stays open)
 *
 * New in V0.2:
 *  - Animations: SOLID, BREATHE, BLINK, RAINBOW with SPEED 1-10
 *  - Decimal color command: RGB r,g,b
 *  - 12-bit PWM for smoother fades
 *  - BLE status notifications
 *  - Password-protected firmware update over BLE
 *  - Automatic rollback if an updated image fails to start
 */

#include <Arduino.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <Preferences.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <esp_random.h>
#include <mbedtls/md.h>
#include <mbedtls/sha256.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <math.h>

#if __has_include("secrets.h")
#include "secrets.h"
#else
#error "Copy secrets.h.example to secrets.h and set the passwords"
#endif

#if !defined(OTA_PASSWORD) || !defined(CONTROL_PASSWORD)
#error "secrets.h must define OTA_PASSWORD and CONTROL_PASSWORD"
#endif

// Refuse to build with the placeholders from secrets.h.example: anyone
// could read them in the repository. (A lambda, not a function, so the
// Arduino preprocessor doesn't insert its prototypes here.)
constexpr auto startsWithPlaceholder = [](const char *s) {
  const char *p = "place your ";
  while (*p) {
    if (*s++ != *p++) return false;
  }
  return true;
};
static_assert(!startsWithPlaceholder(OTA_PASSWORD),
              "Set OTA_PASSWORD in secrets.h (it still has the placeholder)");
static_assert(!startsWithPlaceholder(CONTROL_PASSWORD),
              "Set CONTROL_PASSWORD in secrets.h (it still has the placeholder)");

#define FW_VERSION "0.3.3"

// ================= HARDWARE =================

constexpr uint8_t PIN_R = 0;
constexpr uint8_t PIN_G = 1;
constexpr uint8_t PIN_B = 3;

constexpr uint32_t PWM_FREQ = 2000;
constexpr uint8_t PWM_BITS = 12;
constexpr uint32_t PWM_MAX = (1u << PWM_BITS) - 1;

// Optional individual color calibration
// 255 = unrestricted PWM duty
constexpr uint8_t LIMIT_R = 255;
constexpr uint8_t LIMIT_G = 255;
constexpr uint8_t LIMIT_B = 255;

// ================= BLUETOOTH =================

#define DEVICE_NAME "TUF-RGB"

// Bluetooth transmit power. Keep at +9 dBm (the chip default) on the
// ESP32-C3 SuperMini: tested Dec 2026, the board stops advertising
// entirely at +12, +15 and +20 dBm, a known RF design flaw of this board
// (its Wi-Fi has the same limit). Only raise it on boards with a proper
// antenna design.
constexpr esp_power_level_t BLE_TX_POWER = ESP_PWR_LVL_P9;

#define SERVICE_UUID     "7b910001-8e50-4b31-a390-2026f1517001"
#define COMMAND_UUID     "7b910002-8e50-4b31-a390-2026f1517001"
#define STATUS_UUID      "7b910003-8e50-4b31-a390-2026f1517001"
#define OTA_CONTROL_UUID "7b910004-8e50-4b31-a390-2026f1517001"
#define OTA_DATA_UUID    "7b910005-8e50-4b31-a390-2026f1517001"
#define AUTH_UUID        "7b910006-8e50-4b31-a390-2026f1517001"

BLECharacteristic *statusCharacteristic = nullptr;
BLECharacteristic *otaControlCharacteristic = nullptr;

// Queue keeps BLE callbacks separate from PWM control.
struct Command {
  char text[21];
};

QueueHandle_t commandQueue;

// One pending HELLO/AUTH challenge (see CHALLENGE-RESPONSE AUTH).
struct Challenge {
  uint8_t nonce[16];
  bool pending;
  uint32_t lockedUntil;
};

// ================= RGB STATE =================

enum Mode : uint8_t {
  MODE_SOLID,
  MODE_BREATHE,
  MODE_BLINK,
  MODE_RAINBOW,
  MODE_COUNT
};

const char *const modeNames[MODE_COUNT] = {
  "SOLID", "BREATHE", "BLINK", "RAINBOW"
};

// Animation period in ms for SPEED 1 ... 10.
constexpr uint16_t SPEED_PERIOD_MS[10] = {
  8000, 6000, 5000, 4000, 3000, 2500, 2000, 1500, 1000, 600
};

uint8_t red = 255;
uint8_t green = 255;
uint8_t blue = 255;

uint8_t brightness = 25;   // percent, 0-100
uint8_t mode = MODE_SOLID;
uint8_t speed = 5;         // 1-10

bool enabled = false;
bool testRunning = false;

uint32_t animationStart = 0;

uint8_t testStep = 0;
uint32_t testTimestamp = 0;

Preferences preferences;
bool storageReady = false;

// ================= PWM ENGINE =================

// level: overall intensity 0-65535 (brightness x animation).
uint32_t calculateDuty(uint8_t color, uint8_t limit, uint32_t level) {
  const uint64_t num = (uint64_t)color * limit * level * PWM_MAX;
  const uint64_t den = 255ULL * 255ULL * 65535ULL;
  return (uint32_t)((num + den / 2) / den);
}

uint32_t percentToLevel(uint8_t percent) {
  return (uint32_t)percent * 65535 / 100;
}

void writeRGB(uint8_t r, uint8_t g, uint8_t b, uint32_t level) {
  ledcWrite(PIN_R, calculateDuty(r, LIMIT_R, level));
  ledcWrite(PIN_G, calculateDuty(g, LIMIT_G, level));
  ledcWrite(PIN_B, calculateDuty(b, LIMIT_B, level));
}

void allOff() {
  ledcWrite(PIN_R, 0);
  ledcWrite(PIN_G, 0);
  ledcWrite(PIN_B, 0);
}

// hue: 0-1535 (six 256-step sectors), full saturation and value.
void hueToRgb(uint16_t hue, uint8_t &r, uint8_t &g, uint8_t &b) {
  const uint8_t f = hue & 0xFF;

  switch (hue >> 8) {
    case 0:  r = 255;     g = f;       b = 0;       break;
    case 1:  r = 255 - f; g = 255;     b = 0;       break;
    case 2:  r = 0;       g = 255;     b = f;       break;
    case 3:  r = 0;       g = 255 - f; b = 255;     break;
    case 4:  r = f;       g = 0;       b = 255;     break;
    default: r = 255;     g = 0;       b = 255 - f; break;
  }
}

// Called every loop; computes the current animation frame.
void renderFrame() {
  if (testRunning) return;

  if (!enabled) {
    allOff();
    return;
  }

  const uint32_t period = SPEED_PERIOD_MS[speed - 1];
  const uint32_t elapsed = millis() - animationStart;
  const uint32_t level = percentToLevel(brightness);

  switch (mode) {
    case MODE_BREATHE: {
      const float phase = (float)(elapsed % period) / period;
      const float wave = 0.5f - 0.5f * cosf(phase * 2.0f * PI);
      // Squaring approximates gamma so the fade looks even to the eye.
      writeRGB(red, green, blue, (uint32_t)(level * wave * wave + 0.5f));
      break;
    }

    case MODE_BLINK: {
      const uint32_t blinkPeriod = period / 4;
      const bool on = (elapsed % blinkPeriod) < blinkPeriod / 2;
      writeRGB(red, green, blue, on ? level : 0);
      break;
    }

    case MODE_RAINBOW: {
      const uint32_t cycle = period * 3;
      const uint16_t hue =
        (uint64_t)(elapsed % cycle) * 1536 / cycle;
      uint8_t r, g, b;
      hueToRgb(hue, r, g, b);
      writeRGB(r, g, b, level);
      break;
    }

    default:
      writeRGB(red, green, blue, level);
      break;
  }
}

// ================= STATUS =================

void publishStatus() {
  char buffer[40];

  if (testRunning) {
    snprintf(buffer, sizeof(buffer), "TEST");
  } else {
    snprintf(
      buffer, sizeof(buffer),
      "#%02X%02X%02X B%03u %s %s S%u",
      red, green, blue, brightness,
      enabled ? "ON" : "OFF",
      modeNames[mode], speed
    );
  }

  Serial.println(buffer);

  if (statusCharacteristic != nullptr) {
    statusCharacteristic->setValue(String(buffer));
    statusCharacteristic->notify();
  }
}

const char *runningPartitionLabel() {
  const esp_partition_t *running = esp_ota_get_running_partition();
  return running ? running->label : "?";
}

void printVersion() {
  Serial.printf(
    "TUF-RGB %s (%s) built %s %s\n",
    FW_VERSION, runningPartitionLabel(), __DATE__, __TIME__
  );
}

void printHelp() {
  Serial.println("Commands:");
  Serial.println("  #RRGGBB         set color, e.g. #FF8000");
  Serial.println("  RGB r,g,b       set color, 0-255 each");
  Serial.println("  B0 ... B100     brightness percent");
  Serial.println("  SOLID BREATHE BLINK RAINBOW  (or MODE <name>)");
  Serial.println("  SPEED 1 ... 10  animation speed");
  Serial.println("  ON OFF TEST SAVE STATUS VERSION HELP");
}

// ================= FLASH STORAGE =================

struct StoredSettings {
  uint8_t version;
  uint8_t red;
  uint8_t green;
  uint8_t blue;
  uint8_t brightness;
  uint8_t mode;
  uint8_t speed;
};

constexpr uint8_t SETTINGS_VERSION = 2;

void saveSettings() {
  if (!storageReady) {
    Serial.println("NVS unavailable");
    return;
  }

  const StoredSettings s = {
    SETTINGS_VERSION, red, green, blue, brightness, mode, speed
  };

  if (preferences.putBytes("cfg", &s, sizeof(s)) == sizeof(s)) {
    Serial.println("Settings saved. The lights will turn on with them at power-up.");
  } else {
    Serial.println("Save failed");
  }
}

void loadSettings() {
  // Never saved: boot with the lights off.
  enabled = false;

  if (!storageReady || !preferences.isKey("cfg")) return;

  StoredSettings s;

  if (preferences.getBytes("cfg", &s, sizeof(s)) != sizeof(s) ||
      s.version != SETTINGS_VERSION) {
    return;
  }

  red = s.red;
  green = s.green;
  blue = s.blue;
  brightness = s.brightness <= 100 ? s.brightness : 25;
  mode = s.mode < MODE_COUNT ? s.mode : (uint8_t)MODE_SOLID;
  speed = (s.speed >= 1 && s.speed <= 10) ? s.speed : 5;

  // Saved at least once: come back on with the saved look.
  enabled = true;
  animationStart = millis();
}

// ================= HARDWARE TEST =================

const uint8_t testColors[][3] = {
  {255,   0,   0},  // Red
  {  0, 255,   0},  // Green
  {  0,   0, 255},  // Blue
  {255, 255,   0},  // Yellow
  {  0, 255, 255},  // Cyan
  {255,   0, 255},  // Magenta
  {255, 255, 255},  // White
  {  0,   0,   0}   // Off
};

const char *testNames[] = {
  "RED", "GREEN", "BLUE", "YELLOW",
  "CYAN", "MAGENTA", "WHITE", "OFF"
};

constexpr uint8_t TEST_COUNT =
  sizeof(testColors) / sizeof(testColors[0]);

void showTestStep() {
  writeRGB(
    testColors[testStep][0],
    testColors[testStep][1],
    testColors[testStep][2],
    percentToLevel(25)
  );

  Serial.println(testNames[testStep]);
}

void startTest() {
  enabled = false;
  testRunning = true;
  testStep = 0;
  testTimestamp = millis();

  Serial.println("Starting RGB test at 25% duty");

  showTestStep();
  publishStatus();
}

void updateTest() {
  if (!testRunning) return;

  if (millis() - testTimestamp >= 2000) {
    testTimestamp = millis();
    testStep++;

    if (testStep >= TEST_COUNT) {
      testRunning = false;
      enabled = false;
      allOff();

      Serial.println("RGB test complete");
      publishStatus();
      return;
    }

    showTestStep();
  }
}

// ================= COMMAND PARSER =================

int findMode(const String &name) {
  for (int i = 0; i < MODE_COUNT; i++) {
    if (name == modeNames[i]) return i;
  }
  return -1;
}

bool parseNumber(const String &text, long minValue,
                 long maxValue, long &out) {
  if (text.length() == 0) return false;

  for (unsigned int i = 0; i < text.length(); i++) {
    if (!isdigit(text[i])) return false;
  }

  out = text.toInt();
  return out >= minValue && out <= maxValue;
}

void setMode(int newMode) {
  mode = newMode;
  enabled = true;
  testRunning = false;
  animationStart = millis();
}

void setColor(uint8_t r, uint8_t g, uint8_t b) {
  red = r;
  green = g;
  blue = b;

  // Rainbow ignores the stored color, so a color command
  // switches back to SOLID. Other animations keep running.
  if (mode == MODE_RAINBOW) {
    mode = MODE_SOLID;
  }

  enabled = true;
  testRunning = false;
}

void processCommand(String cmd) {
  cmd.trim();
  cmd.toUpperCase();

  if (cmd.length() == 0) return;

  int newMode;

  if (cmd == "STATUS") {
    publishStatus();
    return;
  }

  if (cmd == "SAVE") {
    saveSettings();
    return;
  }

  if (cmd == "TEST") {
    startTest();
    return;
  }

  if (cmd == "VERSION") {
    printVersion();
    return;
  }

  if (cmd == "HELP") {
    printHelp();
    return;
  }

  if (cmd == "OFF") {
    testRunning = false;
    enabled = false;
  }

  else if (cmd == "ON") {
    testRunning = false;
    enabled = true;
    animationStart = millis();
  }

  // Examples: #FF0000, #FFFFFF, #0080FF
  else if (cmd.length() == 7 && cmd[0] == '#') {
    for (int i = 1; i < 7; i++) {
      if (!isxdigit(cmd[i])) {
        Serial.println("Invalid RGB color");
        return;
      }
    }

    const uint32_t color =
      strtoul(cmd.c_str() + 1, nullptr, 16);

    setColor((color >> 16) & 0xFF, (color >> 8) & 0xFF, color & 0xFF);
  }

  // Examples: RGB 255,128,0   RGB 255 128 0
  else if (cmd.startsWith("RGB ")) {
    String args = cmd.substring(4);
    args.replace(',', ' ');

    int r, g, b;
    char extra;

    if (sscanf(args.c_str(), "%d %d %d %c", &r, &g, &b, &extra) != 3 ||
        r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) {
      Serial.println("Usage: RGB r,g,b (0-255)");
      return;
    }

    setColor(r, g, b);
  }

  // Brightness commands: B0 ... B100
  else if (cmd[0] == 'B' && cmd.length() > 1 && isdigit(cmd[1])) {
    long value;

    if (!parseNumber(cmd.substring(1), 0, 100, value)) {
      Serial.println("Brightness must be 0-100");
      return;
    }

    brightness = value;
    testRunning = false;
  }

  // Examples: SPEED 1, SPEED 10
  else if (cmd.startsWith("SPEED ")) {
    String arg = cmd.substring(6);
    arg.trim();
    long value;

    if (!parseNumber(arg, 1, 10, value)) {
      Serial.println("Speed must be 1-10");
      return;
    }

    speed = value;
  }

  // Examples: MODE BREATHE, BREATHE
  else if (cmd.startsWith("MODE ")) {
    String name = cmd.substring(5);
    name.trim();
    newMode = findMode(name);

    if (newMode < 0) {
      Serial.println("Modes: SOLID BREATHE BLINK RAINBOW");
      return;
    }

    setMode(newMode);
  }

  else if ((newMode = findMode(cmd)) >= 0) {
    setMode(newMode);
  }

  else {
    Serial.println("Unknown command (try HELP)");
    return;
  }

  renderFrame();
  publishStatus();
}

// ================= CHALLENGE-RESPONSE AUTH =================
//
// Used for both light control and firmware updates, each with its own
// password. The client sends HELLO and gets "NONCE <32 hex>", then
// sends "AUTH <64 hex>" where the value is
//   HMAC-SHA256(key = password, message = the 16 nonce bytes).
// The password never goes over the air and each nonce works once.
// A wrong answer blocks new challenges for 3 s.
// (struct Challenge is defined near the top of the file so the Arduino
// preprocessor's auto-generated prototypes can see it.)

bool hexToBytes(const char *hex, uint8_t *out, size_t length) {
  if (strlen(hex) != length * 2) return false;

  for (size_t i = 0; i < length; i++) {
    char pair[3] = { hex[i * 2], hex[i * 2 + 1], 0 };

    if (!isxdigit(pair[0]) || !isxdigit(pair[1])) return false;
    out[i] = (uint8_t)strtoul(pair, nullptr, 16);
  }

  return true;
}

bool constantTimeEqual(const uint8_t *a, const uint8_t *b, size_t length) {
  uint8_t diff = 0;

  for (size_t i = 0; i < length; i++) {
    diff |= a[i] ^ b[i];
  }

  return diff == 0;
}

void challengeClear(Challenge &c) {
  memset(c.nonce, 0, sizeof(c.nonce));
  c.pending = false;
}

// Writes "NONCE <hex>" to out (at least 39 bytes).
// Returns false while locked out after a failed attempt.
bool challengeIssue(Challenge &c, char *out, size_t outSize) {
  if ((int32_t)(millis() - c.lockedUntil) < 0) return false;

  esp_fill_random(c.nonce, sizeof(c.nonce));
  c.pending = true;

  size_t n = snprintf(out, outSize, "NONCE ");
  for (size_t i = 0; i < sizeof(c.nonce) && n < outSize; i++) {
    n += snprintf(out + n, outSize - n, "%02x", c.nonce[i]);
  }

  return true;
}

// Checks the AUTH value against the pending nonce, then discards it.
bool challengeVerify(Challenge &c, const char *hex, const char *password) {
  if (!c.pending) return false;

  uint8_t given[32];
  uint8_t expected[32];
  const bool parsed = hexToBytes(hex, given, sizeof(given));

  mbedtls_md_hmac(
    mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),
    (const unsigned char *)password, strlen(password),
    c.nonce, sizeof(c.nonce),
    expected
  );

  challengeClear(c);

  if (parsed && constantTimeEqual(given, expected, sizeof(given))) {
    return true;
  }

  c.lockedUntil = millis() + 3000;
  return false;
}

// Copies a BLE write into a NUL-terminated string without trailing
// whitespace. Returns false if it is empty or does not fit.
bool readText(BLECharacteristic *characteristic, char *out, size_t outSize) {
  const size_t length = characteristic->getLength();

  if (length == 0 || length >= outSize) return false;

  memcpy(out, characteristic->getData(), length);
  out[length] = 0;

  for (int i = length - 1; i >= 0 && isspace((unsigned char)out[i]); i--) {
    out[i] = 0;
  }

  return out[0] != 0;
}

// ================= LIGHT CONTROL AUTH =================
//
// Auth characteristic (text). Replies arrive as notifications.
//   HELLO          -> NONCE <32 hex> | ERR LOCKED
//   AUTH <64 hex>  -> AUTH OK | ERR AUTH | ERR SEQUENCE
// Commands written over BLE are ignored until AUTH OK, and the
// session ends when the connection closes. USB serial needs no auth.

BLECharacteristic *authCharacteristic = nullptr;
Challenge controlChallenge = {};
bool controlAuthenticated = false;   // accessed only in the BLE task

void authReply(const char *message) {
  Serial.printf("[AUTH] %s\n", message);

  if (authCharacteristic != nullptr) {
    authCharacteristic->setValue(String(message));
    authCharacteristic->notify();
  }
}

void controlAuthReset() {
  controlAuthenticated = false;
  challengeClear(controlChallenge);
}

void handleAuth(const char *text) {
  if (strcmp(text, "HELLO") == 0) {
    char message[40];
    controlAuthenticated = false;

    if (!challengeIssue(controlChallenge, message, sizeof(message))) {
      authReply("ERR LOCKED");
      return;
    }

    authReply(message);
  }

  else if (strncmp(text, "AUTH ", 5) == 0) {
    if (!controlChallenge.pending) {
      authReply("ERR SEQUENCE");
      return;
    }

    if (challengeVerify(controlChallenge, text + 5, CONTROL_PASSWORD)) {
      controlAuthenticated = true;
      authReply("AUTH OK");
    } else {
      authReply("ERR AUTH");
    }
  }

  else {
    authReply("ERR UNKNOWN");
  }
}

// ================= BLE FIRMWARE UPDATE =================
//
// OTA control characteristic (text). Replies arrive as notifications.
//   HELLO / AUTH            -> as described above, using OTA_PASSWORD
//   BEGIN <size> <sha256>   -> READY | ERR ...
//   (raw image bytes are written in order to the data characteristic,
//    normally as write-without-response for speed)
//   SYNC                    -> ACK <bytes received>   (flow control check)
//   END                     -> OK REBOOTING | ERR ...
//   ABORT                   -> ABORTED
//
// All OTA callbacks run in the BLE host task.

enum OtaState : uint8_t {
  OTA_IDLE,
  OTA_CHALLENGED,
  OTA_AUTHENTICATED,
  OTA_RECEIVING
};

OtaState otaState = OTA_IDLE;
Challenge otaChallenge = {};
uint32_t otaExpectedSize = 0;
uint32_t otaReceived = 0;
uint8_t otaExpectedHash[32];
mbedtls_sha256_context otaSha;

// millis() at which loop() restarts the chip; 0 = no restart pending.
volatile uint32_t rebootAt = 0;

void otaReply(const char *message) {
  Serial.printf("[OTA] %s\n", message);

  if (otaControlCharacteristic != nullptr) {
    otaControlCharacteristic->setValue(String(message));
    otaControlCharacteristic->notify();
  }
}

void otaReset() {
  if (otaState == OTA_RECEIVING) {
    Update.abort();
    mbedtls_sha256_free(&otaSha);
  }

  otaState = OTA_IDLE;
  challengeClear(otaChallenge);
}

void otaFail(const char *message) {
  otaReset();
  otaReply(message);
}

void handleOtaControl(const char *text) {
  if (rebootAt != 0) return;

  if (strcmp(text, "HELLO") == 0) {
    if (otaState == OTA_RECEIVING) {
      otaReply("ERR BUSY");
      return;
    }

    char message[40];

    if (!challengeIssue(otaChallenge, message, sizeof(message))) {
      otaReply("ERR LOCKED");
      return;
    }

    otaState = OTA_CHALLENGED;
    otaReply(message);
  }

  else if (strncmp(text, "AUTH ", 5) == 0) {
    if (otaState != OTA_CHALLENGED) {
      otaReply("ERR SEQUENCE");
      return;
    }

    if (challengeVerify(otaChallenge, text + 5, OTA_PASSWORD)) {
      otaState = OTA_AUTHENTICATED;
      otaReply("AUTH OK");
    } else {
      otaState = OTA_IDLE;
      otaReply("ERR AUTH");
    }
  }

  else if (strncmp(text, "BEGIN ", 6) == 0) {
    if (otaState != OTA_AUTHENTICATED) {
      otaReply("ERR NOT AUTHENTICATED");
      return;
    }

    unsigned long size = 0;
    char hashHex[65] = {};

    if (sscanf(text + 6, "%lu %64s", &size, hashHex) != 2 ||
        size == 0 ||
        !hexToBytes(hashHex, otaExpectedHash, sizeof(otaExpectedHash))) {
      otaReply("ERR BAD BEGIN");
      return;
    }

    // Update.begin() rejects images larger than the OTA partition.
    if (!Update.begin(size, U_FLASH)) {
      char message[64];
      snprintf(message, sizeof(message), "ERR BEGIN %s", Update.errorString());
      otaReply(message);
      return;
    }

    otaExpectedSize = size;
    otaReceived = 0;
    mbedtls_sha256_init(&otaSha);
    mbedtls_sha256_starts(&otaSha, 0);
    otaState = OTA_RECEIVING;

    Serial.printf("[OTA] Receiving %lu bytes into next partition\n", size);
    otaReply("READY");
  }

  // ATT requests on one connection are handled in order, so this reply
  // reflects every data packet the client sent before SYNC.
  else if (strcmp(text, "SYNC") == 0) {
    if (otaState != OTA_RECEIVING) {
      otaReply("ERR SEQUENCE");
      return;
    }

    char message[24];
    snprintf(message, sizeof(message), "ACK %lu", (unsigned long)otaReceived);

    if (otaControlCharacteristic != nullptr) {
      otaControlCharacteristic->setValue(String(message));
      otaControlCharacteristic->notify();
    }
  }

  else if (strcmp(text, "END") == 0) {
    if (otaState != OTA_RECEIVING) {
      otaReply("ERR SEQUENCE");
      return;
    }

    if (otaReceived != otaExpectedSize) {
      otaFail("ERR SIZE");
      return;
    }

    uint8_t actual[32];
    mbedtls_sha256_finish(&otaSha, actual);

    if (!constantTimeEqual(actual, otaExpectedHash, sizeof(actual))) {
      otaFail("ERR HASH");
      return;
    }

    mbedtls_sha256_free(&otaSha);
    otaState = OTA_IDLE;

    // end() validates the image and marks it as the next boot target.
    if (!Update.end()) {
      char message[64];
      snprintf(message, sizeof(message), "ERR END %s", Update.errorString());
      otaReply(message);
      return;
    }

    otaReply("OK REBOOTING");

    const uint32_t when = millis() + 1500;
    rebootAt = when != 0 ? when : 1;
  }

  else if (strcmp(text, "ABORT") == 0) {
    otaReset();
    otaReply("ABORTED");
  }

  else {
    otaReply("ERR UNKNOWN");
  }
}

void handleOtaData(const uint8_t *data, size_t length) {
  // Data written without a successful BEGIN is ignored.
  if (otaState != OTA_RECEIVING || rebootAt != 0) return;

  if (otaReceived + length > otaExpectedSize) {
    otaFail("ERR SIZE");
    return;
  }

  if (Update.write(const_cast<uint8_t *>(data), length) != length) {
    char message[64];
    snprintf(message, sizeof(message), "ERR WRITE %s", Update.errorString());
    otaFail(message);
    return;
  }

  mbedtls_sha256_update(&otaSha, data, length);

  const uint32_t previous = otaReceived;
  otaReceived += length;

  if (previous / 65536 != otaReceived / 65536) {
    Serial.printf("[OTA] %lu / %lu bytes\n",
                  (unsigned long)otaReceived,
                  (unsigned long)otaExpectedSize);
  }
}

// ================= ROLLBACK PROTECTION =================
//
// After an update the bootloader starts the new image in a
// "pending verify" state. If it resets before being confirmed,
// the bootloader goes back to the previous firmware.
// Returning true tells the Arduino core to leave that decision to us.

extern "C" bool verifyRollbackLater() {
  return true;
}

constexpr uint32_t CONFIRM_AFTER_MS = 10000;
bool firmwareConfirmed = false;

void confirmFirmwareIfHealthy() {
  if (firmwareConfirmed || millis() < CONFIRM_AFTER_MS) return;

  firmwareConfirmed = true;

  const esp_partition_t *running = esp_ota_get_running_partition();
  esp_ota_img_states_t state;

  if (esp_ota_get_state_partition(running, &state) == ESP_OK &&
      state == ESP_OTA_IMG_PENDING_VERIFY) {
    esp_ota_mark_app_valid_cancel_rollback();
    Serial.println("[OTA] New firmware confirmed");
  }
}

// ================= BLE CALLBACKS =================

class CommandCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    if (!controlAuthenticated) {
      authReply("ERR AUTH REQUIRED");
      return;
    }

    const size_t length = characteristic->getLength();

    if (length == 0 || length > 20) return;

    Command command = {};
    memcpy(command.text, characteristic->getData(), length);

    xQueueSend(commandQueue, &command, 0);
  }
};

class AuthCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    char text[80];

    if (!readText(characteristic, text, sizeof(text))) {
      authReply("ERR LENGTH");
      return;
    }

    handleAuth(text);
  }
};

class OtaControlCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    char text[128];

    if (!readText(characteristic, text, sizeof(text))) {
      otaReply("ERR LENGTH");
      return;
    }

    handleOtaControl(text);
  }
};

class OtaDataCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    handleOtaData(characteristic->getData(), characteristic->getLength());
  }
};

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *server) override {
    controlAuthReset();
    otaReset();
  }

#if defined(CONFIG_NIMBLE_ENABLED)
  // Ask for a 7.5-15 ms connection interval (units of 1.25 ms) so updates
  // and commands are faster. The central may refuse and keep its own.
  void onConnect(BLEServer *server, ble_gap_conn_desc *desc) override {
    server->requestConnParams(desc->conn_handle, 6, 12, 0, 400);
  }
#endif

  void onDisconnect(BLEServer *server) override {
    // An interrupted update is discarded; the running firmware stays.
    if (otaState == OTA_RECEIVING) {
      Serial.println("[OTA] Connection lost, update aborted");
    }

    otaReset();
    controlAuthReset();
    BLEDevice::startAdvertising();
  }
};

// ================= BLE INITIALIZATION =================

void setupBLE() {
  BLEDevice::init(DEVICE_NAME);
  BLEDevice::setMTU(517);   // larger packets = faster updates

  // Transmit power is set explicitly so a library default change can't
  // silently push it above what the SuperMini tolerates (see BLE_TX_POWER).
  BLEDevice::setPower(BLE_TX_POWER, ESP_BLE_PWR_TYPE_DEFAULT);
  BLEDevice::setPower(BLE_TX_POWER, ESP_BLE_PWR_TYPE_ADV);

  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  BLEService *service = server->createService(SERVICE_UUID);

  BLECharacteristic *commandCharacteristic =
    service->createCharacteristic(
      COMMAND_UUID,
      BLECharacteristic::PROPERTY_WRITE
    );
  commandCharacteristic->setCallbacks(new CommandCallbacks());

  authCharacteristic =
    service->createCharacteristic(
      AUTH_UUID,
      BLECharacteristic::PROPERTY_WRITE |
      BLECharacteristic::PROPERTY_NOTIFY
    );
  authCharacteristic->setCallbacks(new AuthCallbacks());

  statusCharacteristic =
    service->createCharacteristic(
      STATUS_UUID,
      BLECharacteristic::PROPERTY_READ |
      BLECharacteristic::PROPERTY_NOTIFY
    );

  otaControlCharacteristic =
    service->createCharacteristic(
      OTA_CONTROL_UUID,
      BLECharacteristic::PROPERTY_WRITE |
      BLECharacteristic::PROPERTY_NOTIFY
    );
  otaControlCharacteristic->setCallbacks(new OtaControlCallbacks());

  BLECharacteristic *otaDataCharacteristic =
    service->createCharacteristic(
      OTA_DATA_UUID,
      BLECharacteristic::PROPERTY_WRITE |
      BLECharacteristic::PROPERTY_WRITE_NR
    );
  otaDataCharacteristic->setCallbacks(new OtaDataCallbacks());

  service->start();

  BLEAdvertising *advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(SERVICE_UUID);
  advertising->setScanResponse(true);

  BLEDevice::startAdvertising();

  Serial.println("BLE advertising: " DEVICE_NAME);
}

// ================= USB SERIAL =================

void handleSerial() {
  static String input;
  static bool overflow = false;

  while (Serial.available()) {
    char c = Serial.read();

    if (c == '\n' || c == '\r') {
      if (!overflow && input.length() > 0) {
        processCommand(input);
      }

      input = "";
      overflow = false;
    }
    else if (!overflow) {
      if (input.length() < 20) {
        input += c;
      } else {
        overflow = true;
      }
    }
  }
}

// ================= SETUP =================

void setup() {
  const uint8_t pins[] = { PIN_R, PIN_G, PIN_B };

  // Immediately establish OFF state.
  for (uint8_t pin : pins) {
    pinMode(pin, OUTPUT);
    digitalWrite(pin, LOW);
  }

  Serial.begin(115200);

  for (uint8_t pin : pins) {
    if (!ledcAttach(pin, PWM_FREQ, PWM_BITS)) {
      Serial.println("PWM initialization failed");

      // Fail safely: disable every output.
      for (uint8_t p : pins) {
        ledcDetach(p);
        pinMode(p, OUTPUT);
        digitalWrite(p, LOW);
      }

      while (true) delay(1000);
    }

    ledcWrite(pin, 0);
  }

  commandQueue = xQueueCreate(8, sizeof(Command));

  if (commandQueue == nullptr) {
    allOff();
    while (true) delay(1000);
  }

  storageReady = preferences.begin("tufrgb", false);
  loadSettings();

  setupBLE();
  allOff();

  Serial.println();
  Serial.println("==========================");
  Serial.println(" TUF RGB Controller V" FW_VERSION);
  Serial.println("==========================");
  printVersion();
  Serial.println("R=GPIO0 G=GPIO1 B=GPIO3");
  printHelp();
  Serial.println();

  publishStatus();
}

// ================= MAIN LOOP =================

void loop() {
  handleSerial();

  Command command;

  while (xQueueReceive(commandQueue, &command, 0) == pdTRUE) {
    processCommand(String(command.text));
  }

  updateTest();
  renderFrame();
  confirmFirmwareIfHealthy();

  if (rebootAt != 0 && (int32_t)(millis() - rebootAt) >= 0) {
    allOff();
    Serial.println("Restarting into new firmware");
    Serial.flush();
    delay(100);
    ESP.restart();
  }

  delay(5);
}
