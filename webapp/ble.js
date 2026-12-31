// Web Bluetooth client for the TUF-RGB controller (firmware 0.3+).
// Works in Chrome and Edge on a secure origin (http://localhost counts).

const uuid = (n) => `7b9100${n.toString(16).padStart(2, "0")}-8e50-4b31-a390-2026f1517001`;

export const SERVICE_UUID = uuid(1);
const CHARACTERISTICS = {
  command: uuid(2),
  status: uuid(3),
  otaControl: uuid(4),
  otaData: uuid(5),
  auth: uuid(6),
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---------- crypto helpers ----------

export function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  return bytes;
}

export function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256Hex(password, message) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return bytesToHex(await crypto.subtle.sign("HMAC", key, message));
}

export async function sha256Hex(data) {
  return bytesToHex(await crypto.subtle.digest("SHA-256", data));
}

// ---------- reply channel ----------

// Buffers notifications from a write+notify characteristic so a request
// can wait for the next reply without missing one that arrives early.
class ReplyChannel {
  constructor() {
    this.messages = [];
    this.waiters = [];
  }

  push(message) {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(message);
    else this.messages.push(message);
  }

  clear() {
    this.messages = [];
  }

  next(timeoutMs) {
    if (this.messages.length) return Promise.resolve(this.messages.shift());

    return new Promise((resolve, reject) => {
      const waiter = { resolve: (m) => { clearTimeout(timer); resolve(m); } };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error("No reply from device (timeout)"));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  failAll(error) {
    for (const waiter of this.waiters.splice(0)) waiter.resolve(`ERR ${error}`);
  }
}

// ---------- device ----------

// Events: "status" (detail: text), "auth-message" (detail: text),
//         "connected", "disconnected".
export class TufRgbDevice extends EventTarget {
  constructor() {
    super();
    this.device = null;
    this.chars = {};
    this.channels = { auth: new ReplyChannel(), otaControl: new ReplyChannel() };
    this.chain = Promise.resolve();
    this.otaChunk = 512;
  }

  static get supported() {
    return typeof navigator !== "undefined" && "bluetooth" in navigator;
  }

  get connected() {
    return Boolean(this.device && this.device.gatt && this.device.gatt.connected);
  }

  get known() {
    return this.device !== null;
  }

  get name() {
    return this.device ? this.device.name || "TUF-RGB" : "";
  }

  // Shows the browser's device chooser. Must be called from a click.
  async choose() {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SERVICE_UUID] }, { name: "TUF-RGB" }],
      optionalServices: [SERVICE_UUID],
    });

    if (this.device !== device) {
      this.device = device;
      device.addEventListener("gattserverdisconnected", () => this._onDisconnected());
    }

    await this.open();
  }

  // Connects to the device picked earlier, without the chooser.
  // Weak links often drop right after connecting, so retry a few times.
  async open(attempts = 3) {
    if (!this.device) throw new Error("No device selected");

    let lastError;
    this.opening = true;
    try {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          await this._openOnce();
          return;
        } catch (error) {
          lastError = error;
          if (this.device.gatt.connected) this.device.gatt.disconnect();
          if (attempt < attempts) {
            this.dispatchEvent(new CustomEvent("retry", { detail: { attempt, attempts, error } }));
            await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
          }
        }
      }
    } finally {
      this.opening = false;
    }

    throw lastError;
  }

  async _openOnce() {
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE_UUID);

    this.chars = {};
    for (const [key, id] of Object.entries(CHARACTERISTICS)) {
      try {
        this.chars[key] = await service.getCharacteristic(id);
      } catch {
        this.chars[key] = null;   // older firmware, e.g. no auth characteristic
      }
    }

    if (!this.chars.command || !this.chars.status) {
      throw new Error("This device does not look like a TUF-RGB controller");
    }

    this.chain = Promise.resolve();
    this.otaChunk = 512;
    this.channels.auth.clear();
    this.channels.otaControl.clear();

    await this._subscribe("status", (text) =>
      this.dispatchEvent(new CustomEvent("status", { detail: text })));
    await this._subscribe("auth", (text) => {
      this.channels.auth.push(text);
      this.dispatchEvent(new CustomEvent("auth-message", { detail: text }));
    });
    await this._subscribe("otaControl", (text) => this.channels.otaControl.push(text));

    this.dispatchEvent(new Event("connected"));

    const status = await this.readStatus();
    if (status) this.dispatchEvent(new CustomEvent("status", { detail: status }));
  }

  disconnect() {
    if (this.connected) this.device.gatt.disconnect();
  }

  get hasAuth() {
    return Boolean(this.chars.auth);
  }

  get hasOta() {
    return Boolean(this.chars.otaControl && this.chars.otaData);
  }

  // ----- GATT operations (Web Bluetooth allows only one at a time) -----

  _gatt(operation) {
    const result = this.chain.then(operation);
    this.chain = result.catch(() => {});
    return result;
  }

  async _subscribe(key, handler) {
    const characteristic = this.chars[key];
    if (!characteristic) return;

    // Assigning the handler (instead of addEventListener) keeps exactly one
    // handler when the same characteristic object is reused on reconnect.
    characteristic.oncharacteristicvaluechanged = (event) =>
      handler(decoder.decode(event.target.value));
    await this._gatt(() => characteristic.startNotifications());
  }

  async readStatus() {
    const value = await this._gatt(() => this.chars.status.readValue());
    return decoder.decode(value);
  }

  async sendCommand(text) {
    const bytes = encoder.encode(text);
    if (bytes.length > 20) throw new Error(`Command too long: ${text}`);
    await this._gatt(() => this.chars.command.writeValueWithResponse(bytes));
  }

  async _request(key, text, expect, timeoutMs = 10000) {
    const channel = this.channels[key];
    channel.clear();
    await this._gatt(() => this.chars[key].writeValueWithResponse(encoder.encode(text)));

    const reply = await channel.next(timeoutMs);
    if (!reply.startsWith(expect)) {
      throw new Error(friendlyError(text.split(" ")[0], reply));
    }
    return reply;
  }

  async _authenticate(key, password) {
    const nonce = (await this._request(key, "HELLO", "NONCE ")).split(" ")[1];
    const proof = await hmacSha256Hex(password, hexToBytes(nonce));
    await this._request(key, `AUTH ${proof}`, "AUTH OK");
  }

  // Unlocks light control for this connection.
  async authenticate(password) {
    if (!this.hasAuth) return;   // firmware without control auth
    await this._authenticate("auth", password);
  }

  // Uploads an app image. onProgress(sentBytes, totalBytes).
  async updateFirmware(image, password, onProgress = () => {}) {
    if (!this.hasOta) throw new Error("This firmware has no Bluetooth update support");

    const bytes = new Uint8Array(image);
    if (bytes.length === 0 || bytes[0] !== 0xe9) {
      throw new Error("Not an ESP32 app image (missing 0xE9 header)");
    }

    const digest = await sha256Hex(bytes);
    await this._authenticate("otaControl", password);
    await this._request("otaControl", `BEGIN ${bytes.length} ${digest}`, "READY", 20000);

    const BLOCK = 16 * 1024;
    const CHUNK_SIZES = [512, 244, 180, 128, 20];
    let offset = 0;

    while (offset < bytes.length) {
      const blockEnd = Math.min(offset + BLOCK, bytes.length);

      while (offset < blockEnd) {
        const piece = bytes.subarray(offset, Math.min(offset + this.otaChunk, blockEnd));
        try {
          await this._gatt(() => this.chars.otaData.writeValueWithoutResponse(piece));
          offset += piece.length;
        } catch (error) {
          // The browser rejects packets larger than the negotiated MTU.
          const smaller = CHUNK_SIZES.find((size) => size < this.otaChunk);
          if (!smaller || !this.connected) throw error;
          this.otaChunk = smaller;
        }
      }

      const ack = await this._request("otaControl", "SYNC", "ACK ", 20000);
      const received = Number(ack.split(" ")[1]);
      if (received !== offset) {
        throw new Error(`Device has ${received} bytes but ${offset} were sent. Try again.`);
      }

      onProgress(offset, bytes.length);
    }

    await this._request("otaControl", "END", "OK", 30000);
  }

  _onDisconnected() {
    this.channels.auth.failAll("DISCONNECTED");
    this.channels.otaControl.failAll("DISCONNECTED");
    // A drop during open() is handled by its retry loop.
    if (!this.opening) this.dispatchEvent(new Event("disconnected"));
  }
}

function friendlyError(step, reply) {
  const messages = {
    "ERR AUTH": "Wrong password",
    "ERR LOCKED": "Too many attempts. Wait 3 seconds and try again.",
    "ERR AUTH REQUIRED": "Not unlocked",
    "ERR BUSY": "A firmware update is already running",
    "ERR DISCONNECTED": "Device disconnected",
  };
  return messages[reply] || `${step} failed: ${reply}`;
}

// "#FF8000 B025 ON BREATHE S5" -> object, "TEST" -> { test: true }
export function parseStatus(text) {
  if (text.trim() === "TEST") return { test: true };

  const match = /^#([0-9A-F]{6}) B(\d{1,3}) (ON|OFF) ([A-Z]+)(?: S(\d+))?/i.exec(text.trim());
  if (!match) return null;

  const rgb = parseInt(match[1], 16);
  return {
    test: false,
    r: (rgb >> 16) & 255,
    g: (rgb >> 8) & 255,
    b: rgb & 255,
    brightness: Number(match[2]),
    on: match[3].toUpperCase() === "ON",
    mode: match[4].toUpperCase(),
    speed: match[5] ? Number(match[5]) : 5,
  };
}
