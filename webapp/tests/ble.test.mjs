// Protocol test for webapp/ble.js against a simulated TUF-RGB controller.
// The mock follows the firmware's rules and checks HMACs with Node's own
// crypto module, so it independently verifies the browser-side math.
import { createHmac, createHash, randomBytes } from "node:crypto";

const CONTROL_PASSWORD = "control-pass";
const OTA_PASSWORD = "ota-pass";
const MAX_WRITE_NR = 244;          // simulate a smaller MTU to test the fallback

const uuid = (n) => `7b9100${n.toString(16).padStart(2, "0")}-8e50-4b31-a390-2026f1517001`;
const enc = new TextEncoder();
const dec = new TextDecoder();

class FakeChar extends EventTarget {
  constructor(id, onWrite) { super(); this.uuid = id; this.onWrite = onWrite; this.value = new Uint8Array(); }
  async startNotifications() { this.notifying = true; }
  async readValue() { return new DataView(this.value.buffer.slice(0)); }
  async writeValueWithResponse(data) { await this.onWrite(new Uint8Array(data), true); }
  async writeValueWithoutResponse(data) {
    if (data.length > MAX_WRITE_NR) throw new Error("GATT operation failed (too long)");
    await this.onWrite(new Uint8Array(data), false);
  }
  notify(text) {
    this.value = enc.encode(text);
    if (!this.notifying) return;
    const event = new Event("characteristicvaluechanged");
    Object.defineProperty(event, "target", { value: { value: new DataView(this.value.buffer.slice(0)) } });
    setTimeout(() => this.oncharacteristicvaluechanged?.(event), 1);
  }
}

function makeController() {
  const s = { status: "#FFFFFF B025 OFF SOLID S5", controlAuthed: false, controlNonce: null, otaNonce: null,
    otaAuthed: false, ota: null, received: [], commands: [] };
  const chars = {};
  const hmacOk = (password, nonce, hex) => nonce && createHmac("sha256", password).update(nonce).digest("hex") === hex.toLowerCase();

  chars[uuid(3)] = new FakeChar(uuid(3), async () => {});
  chars[uuid(3)].value = enc.encode(s.status);

  chars[uuid(6)] = new FakeChar(uuid(6), async (data) => {
    const text = dec.decode(data);
    if (text === "HELLO") { s.controlNonce = randomBytes(16); chars[uuid(6)].notify(`NONCE ${s.controlNonce.toString("hex")}`); }
    else if (text.startsWith("AUTH ")) {
      if (!s.controlNonce) return chars[uuid(6)].notify("ERR SEQUENCE");
      s.controlAuthed = hmacOk(CONTROL_PASSWORD, s.controlNonce, text.slice(5));
      s.controlNonce = null;
      chars[uuid(6)].notify(s.controlAuthed ? "AUTH OK" : "ERR AUTH");
    }
  });

  chars[uuid(2)] = new FakeChar(uuid(2), async (data) => {
    if (!s.controlAuthed) return chars[uuid(6)].notify("ERR AUTH REQUIRED");
    const cmd = dec.decode(data);
    s.commands.push(cmd);
    if (/^#[0-9A-F]{6}$/i.test(cmd)) s.status = `${cmd.toUpperCase()} B025 ON SOLID S5`;
    chars[uuid(3)].notify(s.status);
  });

  const ota = chars[uuid(4)] = new FakeChar(uuid(4), async (data) => {
    const text = dec.decode(data);
    if (text === "HELLO") { s.otaNonce = randomBytes(16); ota.notify(`NONCE ${s.otaNonce.toString("hex")}`); }
    else if (text.startsWith("AUTH ")) {
      s.otaAuthed = hmacOk(OTA_PASSWORD, s.otaNonce, text.slice(5)); s.otaNonce = null;
      ota.notify(s.otaAuthed ? "AUTH OK" : "ERR AUTH");
    } else if (text.startsWith("BEGIN ")) {
      if (!s.otaAuthed) return ota.notify("ERR NOT AUTHENTICATED");
      const [, size, hash] = text.split(" ");
      s.ota = { size: Number(size), hash }; s.received = []; ota.notify("READY");
    } else if (text === "SYNC") {
      ota.notify(`ACK ${s.received.reduce((n, c) => n + c.length, 0)}`);
    } else if (text === "END") {
      const image = Buffer.concat(s.received);
      const ok = image.length === s.ota.size && createHash("sha256").update(image).digest("hex") === s.ota.hash;
      ota.notify(ok ? "OK REBOOTING" : "ERR HASH");
    }
  });

  chars[uuid(5)] = new FakeChar(uuid(5), async (data) => { if (s.ota) s.received.push(Buffer.from(data)); });

  const service = { getCharacteristic: async (id) => { if (!chars[id]) throw new Error("NotFound"); return chars[id]; } };
  const device = new EventTarget();
  device.name = "TUF-RGB";
  // s.dropNext > 0 simulates a weak link: the connection drops right after
  // gatt.connect(), before services can be read.
  s.dropNext = 0;
  device.gatt = { connected: false,
    connect: async () => {
      device.gatt.connected = true;
      return { getPrimaryService: async () => {
        if (s.dropNext > 0) {
          s.dropNext--;
          device.gatt.connected = false;
          device.dispatchEvent(new Event("gattserverdisconnected"));
          throw new Error("GATT Server is disconnected. Cannot retrieve services.");
        }
        return service;
      } };
    },
    disconnect: () => { device.gatt.connected = false; device.dispatchEvent(new Event("gattserverdisconnected")); } };
  return { device, s };
}

const { device: fake, s } = makeController();
globalThis.navigator = { bluetooth: { requestDevice: async () => fake } };

const { TufRgbDevice, parseStatus } = await import("../ble.js");

let failures = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); if (!ok) failures++; };
const rejects = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

const dev = new TufRgbDevice();
const statuses = [];
dev.addEventListener("status", (e) => statuses.push(e.detail));

await dev.choose();
check("connects and reads initial status", dev.connected && statuses[0] === "#FFFFFF B025 OFF SOLID S5");
check("detects auth + OTA support", dev.hasAuth && dev.hasOta);

await dev.sendCommand("#FF0000");
await new Promise((r) => setTimeout(r, 20));
check("command before unlock is rejected by controller", s.commands.length === 0);

check("wrong control password fails", (await rejects(() => dev.authenticate("nope"))) === "Wrong password");
check("right control password unlocks", (await rejects(() => dev.authenticate(CONTROL_PASSWORD))) === null && s.controlAuthed);

await dev.sendCommand("#00FF80");
await new Promise((r) => setTimeout(r, 20));
check("command after unlock is applied", s.commands.at(-1) === "#00FF80" && statuses.at(-1) === "#00FF80 B025 ON SOLID S5");

check("over-long command is refused locally", (await rejects(() => dev.sendCommand("X".repeat(21)))) !== null);

const image = new Uint8Array(100_000);
for (let i = 0; i < image.length; i++) image[i] = (i * 31 + 7) & 255;
image[0] = 0xe9;

check("wrong OTA password fails", (await rejects(() => dev.updateFirmware(image, "nope"))) === "Wrong password");
check("non-image is refused", (await rejects(() => dev.updateFirmware(new Uint8Array([1, 2, 3]), OTA_PASSWORD))) !== null);

const progress = [];
const otaError = await rejects(() => dev.updateFirmware(image, OTA_PASSWORD, (sent, total) => progress.push([sent, total])));
check("firmware upload completes with hash verified", otaError === null, otaError || `chunk ${dev.otaChunk}`);
check("falls back to smaller packets when 512 is rejected", dev.otaChunk === 244);
check("progress reaches 100%", progress.at(-1)?.[0] === image.length, `${progress.length} updates`);
check("device received identical bytes", Buffer.compare(Buffer.concat(s.received), Buffer.from(image)) === 0);

check("parseStatus normal", JSON.stringify(parseStatus("#FF8000 B040 ON BREATHE S3")) ===
  JSON.stringify({ test: false, r: 255, g: 128, b: 0, brightness: 40, on: true, mode: "BREATHE", speed: 3 }));
check("parseStatus TEST", parseStatus("TEST").test === true);
check("parseStatus garbage", parseStatus("hello") === null);

let disconnected = false;
dev.addEventListener("disconnected", () => { disconnected = true; });
dev.disconnect();
check("disconnect event fires", disconnected && !dev.connected);

// Weak link: the first two attempts drop before services are read.
let retries = 0;
disconnected = false;
dev.addEventListener("retry", () => { retries++; });
s.dropNext = 2;
const reopenError = await rejects(() => dev.open());
check("reconnect survives two immediate drops", reopenError === null && dev.connected, reopenError || `${retries} retries`);
check("no disconnect event while retrying", !disconnected);

// After reconnecting, each status notification must arrive exactly once.
await dev.authenticate(CONTROL_PASSWORD);
const before = statuses.length;
await dev.sendCommand("#0000FF");
await new Promise((r) => setTimeout(r, 20));
check("status delivered once after reconnect", statuses.length - before === 1, `${statuses.length - before} events`);

s.dropNext = 5;
dev.disconnect();
check("gives up after 3 failed attempts", (await rejects(() => dev.open())) !== null && !dev.connected);

console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
process.exit(failures ? 1 : 0);
