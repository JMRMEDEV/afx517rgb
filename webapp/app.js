import { TufRgbDevice, parseStatus } from "./ble.js";
import { computeFrame, cycleLabel, testDurationMs } from "./preview.js";
import { buildKeyboard } from "./keyboard.js";

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const now = () => performance.now();

const PRESETS = [
  ["TUF Red", "#FF0000"], ["Orange", "#FF5A00"], ["Amber", "#FFB000"], ["Lime", "#7CFF00"],
  ["Green", "#00FF40"], ["Cyan", "#00E5FF"], ["Blue", "#0050FF"], ["Violet", "#8A2BFF"],
  ["Magenta", "#FF00C8"], ["White", "#FFFFFF"],
];

const PASSWORD_KEY = "tufrgb.controlPassword";
const AUTO_CONNECT_KEY = "tufrgb.autoConnect";

// On unless the user turned it off.
const autoConnectEnabled = () => localStorage.getItem(AUTO_CONNECT_KEY) !== "off";

// Mirrors the controller. Updated optimistically on input and corrected
// by status notifications from the device.
const state = {
  r: 255, g: 255, b: 255,
  brightness: 25,
  on: false,
  mode: "SOLID",
  speed: 5,
  test: false,
  testStart: 0,
  animStart: now(),
};

const ui = {
  hsv: { h: 0, s: 0, v: 1 },
  dragging: null,          // "color" | "brightness" | "speed" while a control is held
  forceChooser: false,
  rebootExpected: false,
  otaImage: null,
};

const device = new TufRgbDevice();
let authed = false;
let otaBusy = false;

const canControl = () => device.connected && (authed || !device.hasAuth) && !otaBusy;

// ---------------------------------------------------------------- helpers

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hex2 = (n) => n.toString(16).padStart(2, "0").toUpperCase();
const toHex = (r, g, b) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

function parseHex(text) {
  const match = /^#?([0-9a-f]{6})$/i.exec(text.trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hsvToRgb(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)].map((x) => Math.round(x * 255));
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

const titleCase = (s) => s.charAt(0) + s.slice(1).toLowerCase();

// ---------------------------------------------------------------- activity log & toast

function log(kind, text) {
  const list = $("log");
  list.querySelector(".empty")?.remove();

  const item = document.createElement("li");
  item.dataset.kind = kind;
  const time = document.createElement("time");
  time.textContent = new Date().toLocaleTimeString([], { hour12: false });
  const dir = document.createElement("span");
  dir.className = "dir";
  dir.textContent = { tx: "→", rx: "←", error: "!", info: "•" }[kind] || "•";
  const message = document.createElement("span");
  message.textContent = text;
  item.append(time, dir, message);

  list.append(item);
  while (list.children.length > 150) list.firstElementChild.remove();
  list.scrollTop = list.scrollHeight;
}

function showEmptyLog() {
  const item = document.createElement("li");
  item.className = "empty";
  item.textContent = "Nothing yet. Commands and replies appear here.";
  $("log").replaceChildren(item);
}

let toastTimer;
function toast(text, kind = "info") {
  const el = $("toast");
  el.textContent = text;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
}

// ---------------------------------------------------------------- sending

// Coalesces rapid changes (e.g. dragging a slider): only the newest value
// per key is sent, one GATT write at a time.
const pending = new Map();
let pumping = false;

function send(key, command) {
  if (!canControl()) return;
  pending.delete(key);
  pending.set(key, command);
  pump();
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (pending.size && device.connected) {
      const [key, command] = pending.entries().next().value;
      pending.delete(key);
      try {
        await device.sendCommand(command);
        log("tx", command);
      } catch (error) {
        log("error", `${command}: ${error.message}`);
      }
    }
  } finally {
    pumping = false;
  }
}

// ---------------------------------------------------------------- actions (match firmware behavior)

function setColor(r, g, b, { fromPicker = false } = {}) {
  Object.assign(state, { r, g, b, on: true, test: false });
  if (state.mode === "RAINBOW") state.mode = "SOLID";   // firmware does the same
  if (!fromPicker) {
    const hsv = rgbToHsv(r, g, b);
    ui.hsv = { ...hsv, h: hsv.s ? hsv.h : ui.hsv.h };   // keep hue for grays
  }
  send("color", toHex(r, g, b));
  updateControls();
}

function setBrightness(value) {
  state.brightness = value;
  state.test = false;
  send("brightness", `B${value}`);
  updateControls();
}

function setMode(mode) {
  Object.assign(state, { mode, on: true, test: false, animStart: now() });
  send("mode", mode);
  updateControls();
}

function setSpeed(speed) {
  state.speed = speed;
  send("speed", `SPEED ${speed}`);
  updateControls();
}

function setPower(on) {
  state.on = on;
  state.test = false;
  if (on) state.animStart = now();
  send("power", on ? "ON" : "OFF");
  updateControls();
}

function runTest() {
  Object.assign(state, { test: true, testStart: now(), on: false });
  send(`test-${Date.now()}`, "TEST");
  updateControls();
}

function saveDefaults() {
  if (!canControl()) return;
  send(`save-${Date.now()}`, "SAVE");
  toast("Saved on the controller. It turns on with these lights when powered up (firmware 0.3.3 or newer).", "ok");
}

// ---------------------------------------------------------------- device status

device.addEventListener("status", (event) => {
  const status = parseStatus(event.detail);
  if (!status) return;
  log("rx", event.detail);

  if (status.test) {
    if (!state.test) Object.assign(state, { test: true, testStart: now() });
    state.on = false;
    updateControls();
    return;
  }

  const restart = status.mode !== state.mode || (status.on && !state.on);
  state.test = false;
  state.on = status.on;
  state.mode = status.mode;

  // Don't fight a control the user is moving or a value not yet sent.
  if (ui.dragging !== "color" && !pending.has("color")) {
    const changed = status.r !== state.r || status.g !== state.g || status.b !== state.b;
    Object.assign(state, { r: status.r, g: status.g, b: status.b });
    if (changed) {
      const hsv = rgbToHsv(status.r, status.g, status.b);
      ui.hsv = { ...hsv, h: hsv.s ? hsv.h : ui.hsv.h };
    }
  }
  if (ui.dragging !== "brightness" && !pending.has("brightness")) state.brightness = status.brightness;
  if (ui.dragging !== "speed" && !pending.has("speed")) state.speed = clamp(status.speed, 1, 10);

  if (restart) state.animStart = now();
  updateControls();
});

device.addEventListener("connected", () => {
  authed = !device.hasAuth;
  ui.forceChooser = false;
  setConnection("on", device.name || "TUF-RGB");
  log("info", `Connected to ${device.name || "TUF-RGB"}`);
  if (!device.hasOta) log("info", "This firmware has no Bluetooth update support");
  updateLock();

  if (device.hasAuth && $("ctrlPass").value) unlock();
});

device.addEventListener("disconnected", () => {
  authed = false;
  pending.clear();
  setConnection("off", "Disconnected");
  log("info", "Disconnected");
  updateLock();

  if (ui.rebootExpected) {
    ui.rebootExpected = false;
    reconnectAfterUpdate();
  }
});

device.addEventListener("retry", (event) => {
  const { attempt, attempts, error } = event.detail;
  log("info", `Connection dropped (${error.message}). Retrying ${attempt + 1}/${attempts}…`);
});

device.addEventListener("auth-message", (event) => {
  if (event.detail === "ERR AUTH REQUIRED") {
    authed = false;
    updateLock();
    log("error", "Controller says: unlock required");
  }
});

// ---------------------------------------------------------------- connection & auth

function setConnection(kind, text) {
  $("connPill").dataset.state = kind;
  $("connText").textContent = text;
  $("connectBtn").textContent = device.connected ? "Disconnect" : device.known ? "Reconnect" : "Connect";
  $("connectBtn").disabled = kind === "busy" || !TufRgbDevice.supported;
}

async function connectClicked() {
  if (device.connected) {
    device.disconnect();
    return;
  }

  setConnection("busy", "Connecting…");
  try {
    if (device.known && !ui.forceChooser) {
      try {
        await device.open();
      } catch (error) {
        ui.forceChooser = true;
        throw new Error(`Couldn't reconnect (${error.message}). Click Connect to pick the controller again.`);
      }
    } else {
      await device.choose();
    }
  } catch (error) {
    setConnection("off", "Disconnected");
    if (error.name === "NotFoundError") {
      // Search timed out or the chooser was cancelled. The usual cause is
      // another app or browser tab still holding the controller's only link.
      const hint = "No controller selected. Check that it's powered, and close other apps or browser tabs connected to it. It accepts one connection at a time.";
      toast(hint);
      log("info", hint);
      return;
    }
    toast(error.message, "error");
    log("error", error.message);
  }
}

// Called by the desktop app right after it starts, when a controller was
// used before. The desktop shell narrows the search to that controller.
// Returns a short status string for logging.
window.tufrgbAutoConnect = async () => {
  if (!autoConnectEnabled()) return "disabled";
  if (device.connected || !TufRgbDevice.supported) return "skipped";

  setConnection("busy", "Connecting…");
  log("info", "Looking for the last controller…");
  try {
    await device.choose();
    return "connected";
  } catch (error) {
    setConnection("off", "Disconnected");
    if (error.name === "NotFoundError") {
      log("info", "Last controller not found. Click Connect to search again.");
      return "not-found";
    }
    toast(error.message, "error");
    log("error", error.message);
    return "error";
  }
};

async function unlock() {
  const password = $("ctrlPass").value;
  if (!password) {
    toast("Enter the control password first.");
    $("ctrlPass").focus();
    return;
  }
  if (!device.connected) {
    toast("Connect to the controller first.");
    return;
  }

  $("authBtn").disabled = true;
  $("authState").textContent = "Unlocking…";
  try {
    await device.authenticate(password);
    authed = true;
    log("info", "Unlocked light control");

    if ($("rememberPass").checked) localStorage.setItem(PASSWORD_KEY, password);
    else localStorage.removeItem(PASSWORD_KEY);
  } catch (error) {
    authed = false;
    toast(error.message, "error");
    log("error", `Unlock: ${error.message}`);
  } finally {
    $("authBtn").disabled = false;
    updateLock();
  }
}

function updateLock() {
  const locked = device.connected && !canControl();
  $("main-layout").dataset.locked = String(locked);

  const badge = $("lockBadge");
  const unlocked = device.connected && (authed || !device.hasAuth);
  badge.dataset.state = unlocked ? "unlocked" : "locked";
  badge.textContent = unlocked ? "Unlocked" : "Locked";

  $("authState").textContent = !device.connected
    ? "Connect to the controller, then unlock."
    : unlocked
      ? "Light control is unlocked for this connection."
      : "Enter the password to change the lights.";

  $("previewNote").textContent = otaBusy
    ? "Updating firmware…"
    : !device.connected
      ? "Preview only. Connect to control the keyboard."
      : unlocked
        ? "Live. Changes apply to the keyboard right away."
        : "Connected. Unlock to change the lights.";

  updateOtaButton();
}

// ---------------------------------------------------------------- firmware update

function updateOtaButton() {
  $("otaBtn").disabled = !(device.connected && device.hasOta && ui.otaImage && $("otaPass").value && !otaBusy);
}

async function fileChosen() {
  const file = $("fwFile").files[0];
  ui.otaImage = null;
  if (!file) return updateOtaButton();

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0xe9) {
    $("fwName").textContent = `${file.name}: not an ESP32 app image`;
    toast("That file is not an ESP32 firmware image (.bin from the build folder).", "error");
  } else {
    ui.otaImage = bytes;
    $("fwName").textContent = `${file.name} · ${(bytes.length / 1024).toFixed(0)} KB`;
  }
  updateOtaButton();
}

async function uploadFirmware() {
  const image = ui.otaImage;
  const password = $("otaPass").value;
  if (!image || !password) return;
  if (!confirm(`Install ${$("fwName").textContent} on the controller? It restarts when done.`)) return;

  otaBusy = true;
  pending.clear();
  updateLock();
  $("otaBar").style.width = "0%";
  $("otaState").textContent = "Authenticating…";
  log("info", `Firmware update started (${image.length} bytes)`);

  const started = now();
  try {
    await device.updateFirmware(image, password, (sent, total) => {
      const pct = Math.floor((sent * 100) / total);
      const rate = sent / Math.max((now() - started) / 1000, 0.001) / 1024;
      $("otaBar").style.width = `${pct}%`;
      $("otaState").textContent = `${pct}% · ${(sent / 1024).toFixed(0)} / ${(total / 1024).toFixed(0)} KB · ${rate.toFixed(1)} KB/s`;
    });

    $("otaBar").style.width = "100%";
    const seconds = ((now() - started) / 1000).toFixed(1);
    $("otaState").textContent = `Installed in ${seconds} s. The controller is restarting…`;
    log("info", `Firmware installed in ${seconds} s, controller restarting`);
    toast("Firmware installed. Reconnecting after the restart…", "ok");
    ui.rebootExpected = true;
  } catch (error) {
    $("otaState").textContent = `Update failed: ${error.message}. The current firmware is unchanged.`;
    toast(`Update failed: ${error.message}`, "error");
    log("error", `Firmware update: ${error.message}`);
  } finally {
    otaBusy = false;
    $("otaPass").value = "";
    updateLock();
  }
}

async function reconnectAfterUpdate() {
  setConnection("busy", "Restarting…");
  for (let attempt = 1; attempt <= 6; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 6000 : 3000));
    try {
      await device.open();
      $("otaState").textContent = "Update complete. The new firmware is running.";
      return;
    } catch {
      log("info", `Waiting for controller (attempt ${attempt})`);
    }
  }
  setConnection("off", "Disconnected");
  $("otaState").textContent = "Update installed. Click Reconnect when the controller is back.";
}

// ---------------------------------------------------------------- color picker

function sizeCanvas() {
  const canvas = $("svCanvas");
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * ratio);
  canvas.height = Math.round(canvas.clientHeight * ratio);
  drawPicker();
}

function drawPicker() {
  const canvas = $("svCanvas");
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;

  ctx.fillStyle = `hsl(${ui.hsv.h} 100% 50%)`;
  ctx.fillRect(0, 0, w, h);

  let gradient = ctx.createLinearGradient(0, 0, w, 0);
  gradient.addColorStop(0, "#fff");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, w, h);

  gradient = ctx.createLinearGradient(0, 0, 0, h);
  gradient.addColorStop(0, "rgba(0,0,0,0)");
  gradient.addColorStop(1, "#000");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, w, h);

  const cursor = $("svCursor");
  cursor.style.left = `${ui.hsv.s * 100}%`;
  cursor.style.top = `${(1 - ui.hsv.v) * 100}%`;
}

function pickerFromPointer(event) {
  const rect = $("svCanvas").getBoundingClientRect();
  ui.hsv.s = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  ui.hsv.v = clamp(1 - (event.clientY - rect.top) / rect.height, 0, 1);
  const [r, g, b] = hsvToRgb(ui.hsv.h, ui.hsv.s, ui.hsv.v);
  setColor(r, g, b, { fromPicker: true });
}

function bindPicker() {
  const picker = $("picker");
  picker.addEventListener("pointerdown", (event) => {
    picker.setPointerCapture(event.pointerId);
    ui.dragging = "color";
    pickerFromPointer(event);
  });
  picker.addEventListener("pointermove", (event) => {
    if (ui.dragging === "color" && picker.hasPointerCapture(event.pointerId)) pickerFromPointer(event);
  });
  const release = () => { ui.dragging = null; };
  picker.addEventListener("pointerup", release);
  picker.addEventListener("pointercancel", release);

  const hue = $("hue");
  hue.addEventListener("pointerdown", () => { ui.dragging = "color"; });
  hue.addEventListener("input", () => {
    ui.hsv.h = Number(hue.value);
    if (ui.hsv.s === 0) ui.hsv.s = 1;   // moving hue on white should show a color
    if (ui.hsv.v === 0) ui.hsv.v = 1;
    const [r, g, b] = hsvToRgb(ui.hsv.h, ui.hsv.s, ui.hsv.v);
    setColor(r, g, b, { fromPicker: true });
  });
  hue.addEventListener("change", release);

  $("hexInput").addEventListener("input", (event) => {
    const rgb = parseHex(event.target.value);
    if (rgb) setColor(...rgb);
  });

  for (const id of ["rInput", "gInput", "bInput"]) {
    $(id).addEventListener("change", () => {
      const rgb = ["rInput", "gInput", "bInput"].map((i) => clamp(Math.round(Number($(i).value) || 0), 0, 255));
      setColor(...rgb);
    });
  }

  const swatches = $("swatches");
  for (const [name, hex] of PRESETS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "swatch";
    button.title = `${name} ${hex}`;
    button.setAttribute("aria-label", name);
    button.style.setProperty("--c", hex);
    button.dataset.hex = hex;
    button.addEventListener("click", () => setColor(...parseHex(hex)));
    swatches.append(button);
  }
}

// ---------------------------------------------------------------- other controls

// "Start with Windows" exists only in the installed desktop app. The state
// lives in Windows (it can also be changed in Settings > Apps > Startup), so
// it is read back from there instead of being stored here.
async function bindStartWithWindows() {
  const api = window.tufrgbDesktop?.startup;
  if (!api) return;

  const box = $("startWithWindows");
  const show = (state) => {
    $("startupRow").hidden = !state?.supported;
    box.checked = Boolean(state?.enabled);
  };

  try {
    show(await api.get());
  } catch {
    return;
  }

  // Pick up changes made in Windows Settings while the app was open.
  window.addEventListener("focus", () => api.get().then(show).catch(() => {}));

  box.addEventListener("change", async () => {
    const wanted = box.checked;
    box.disabled = true;
    try {
      const state = await api.set(wanted);
      show(state);
      if (state?.enabled !== wanted) throw new Error("Windows didn't accept the change");
      log("info", wanted ? "Will start with Windows" : "Won't start with Windows");
    } catch (error) {
      toast(`Couldn't change startup setting: ${error.message}`, "error");
      log("error", `Start with Windows: ${error.message}`);
    } finally {
      box.disabled = false;
    }
  });
}

function bindRange(id, key, apply) {
  const input = $(id);
  input.addEventListener("pointerdown", () => { ui.dragging = key; });
  input.addEventListener("input", () => apply(Number(input.value)));
  input.addEventListener("change", () => { ui.dragging = null; });
}

function bindControls() {
  bindPicker();
  bindRange("brightness", "brightness", setBrightness);
  bindRange("speed", "speed", setSpeed);

  for (const button of document.querySelectorAll(".mode")) {
    button.addEventListener("click", () => setMode(button.dataset.mode));
  }

  $("powerBtn").addEventListener("click", () => setPower(!state.on));
  $("saveBtn").addEventListener("click", saveDefaults);
  $("testBtn").addEventListener("click", runTest);
  $("connectBtn").addEventListener("click", connectClicked);
  $("authForm").addEventListener("submit", (event) => { event.preventDefault(); unlock(); });
  $("rememberPass").addEventListener("change", (event) => {
    if (!event.target.checked) localStorage.removeItem(PASSWORD_KEY);
  });
  $("autoConnect").checked = autoConnectEnabled();
  $("autoConnect").addEventListener("change", (event) => {
    localStorage.setItem(AUTO_CONNECT_KEY, event.target.checked ? "on" : "off");
  });
  bindStartWithWindows();
  $("fwFile").addEventListener("change", fileChosen);
  $("otaPass").addEventListener("input", updateOtaButton);
  $("otaBtn").addEventListener("click", uploadFirmware);
  $("clearLog").addEventListener("click", showEmptyLog);

  new ResizeObserver(sizeCanvas).observe($("svCanvas"));
}

// ---------------------------------------------------------------- rendering

function setIfIdle(input, value) {
  if (document.activeElement !== input) input.value = value;
}

function updateControls() {
  const { r, g, b } = state;
  const hex = toHex(r, g, b);

  // UI accent: the selected color at full brightness so it stays visible.
  const max = Math.max(r, g, b);
  const accent = max < 8 ? [130, 136, 150] : [r, g, b].map((c) => Math.round((c * 255) / max));
  root.style.setProperty("--accent-rgb", accent.join(" "));

  setIfIdle($("hexInput"), hex);
  setIfIdle($("rInput"), r);
  setIfIdle($("gInput"), g);
  setIfIdle($("bInput"), b);
  if (ui.dragging !== "color") $("hue").value = Math.round(ui.hsv.h);
  drawPicker();
  $("colorHint").textContent = state.mode === "RAINBOW" ? "Rainbow ignores the color" : "";

  for (const swatch of document.querySelectorAll(".swatch")) {
    swatch.setAttribute("aria-pressed", String(swatch.dataset.hex === hex));
  }

  for (const button of document.querySelectorAll(".mode")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === state.mode));
  }

  const brightness = $("brightness");
  if (ui.dragging !== "brightness") brightness.value = state.brightness;
  brightness.style.setProperty("--fill", `${state.brightness}%`);
  $("brightOut").textContent = `${state.brightness}%`;

  const speed = $("speed");
  if (ui.dragging !== "speed") speed.value = state.speed;
  speed.style.setProperty("--fill", `${((state.speed - 1) / 9) * 100}%`);
  $("speedOut").textContent = state.mode === "SOLID"
    ? `${state.speed}`
    : `${state.speed} · ${cycleLabel(state.mode, state.speed)} cycle`;

  $("powerBtn").setAttribute("aria-pressed", String(state.on || state.test));
  $("powerText").textContent = state.test ? "Testing" : state.on ? "On" : "Off";

  $("chipColor").textContent = hex;
  $("chipPower").textContent = state.test ? "Color test" : state.on ? "On" : "Off";
  $("chipMode").textContent = titleCase(state.mode);
  $("chipBright").textContent = `${state.brightness}%`;
  $("chipSpeed").textContent = `Speed ${state.speed}`;
}

const UNLIT = [78, 84, 96];

function frame(time) {
  if (state.test && time - state.testStart > testDurationMs()) {
    state.test = false;
    updateControls();
  }

  const { rgb, level } = computeFrame(state, time);
  // LEDs look brighter than their duty cycle; this curve approximates that.
  const intensity = level > 0 ? Math.pow(level, 0.45) : 0;
  const legend = rgb.map((c, i) => {
    const lit = c + (255 - c) * 0.12;
    return Math.round(UNLIT[i] * (1 - intensity) + lit * intensity);
  });

  root.style.setProperty("--led-rgb", rgb.join(" "));
  root.style.setProperty("--led-level", intensity.toFixed(3));
  root.style.setProperty("--legend", `rgb(${legend.join(" ")})`);

  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- start

function init() {
  buildKeyboard($("keyboard"));
  bindControls();
  showEmptyLog();

  const saved = localStorage.getItem(PASSWORD_KEY);
  if (saved) {
    $("ctrlPass").value = saved;
    $("rememberPass").checked = true;
  }

  const banner = $("banner");
  if (!window.isSecureContext) {
    banner.textContent = "Open this page through http://localhost (run start.cmd). Bluetooth is blocked on other addresses.";
    banner.hidden = false;
  } else if (!TufRgbDevice.supported) {
    banner.textContent = "This browser has no Web Bluetooth. Open the page in Chrome or Edge on Windows. The preview still works here.";
    banner.hidden = false;
  }

  setConnection("off", "Disconnected");
  updateControls();
  updateLock();
  requestAnimationFrame(frame);
}

init();
