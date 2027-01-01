// TUF RGB Control Center, desktop shell.
//
// Wraps the web app in an installable Windows app. The web app is served
// from a private app:// protocol (a secure origin, so Web Bluetooth and
// crypto work) and nothing is hosted or listening on the network.

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell } = require("electron");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { createDeviceChooser } = require("./chooser");
const { createStartup, launchedAtStartup } = require("./startup");

const WEB_ROOT = path.join(__dirname, "..", "webapp");
const ORIGIN = "app://tufrgb";

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Web Bluetooth is on by default in Chromium on Windows and macOS; this
// makes it explicit so the app behaves the same everywhere.
app.commandLine.appendSwitch("enable-features", "WebBluetooth");

function registerAppProtocol() {
  protocol.handle("app", async (request) => {
    const { pathname } = new URL(request.url);
    const relative = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
    const file = path.normalize(path.join(WEB_ROOT, relative));
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()];

    // Only serve known file types from inside the web app folder.
    if (!type || !file.startsWith(WEB_ROOT + path.sep)) {
      return new Response("Not found", { status: 404 });
    }

    try {
      return new Response(await fs.readFile(file), { headers: { "Content-Type": type } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

let mainWindow = null;

// ---- last controller (for auto-connect) ----------------------------------
// Electron's deviceId is the Bluetooth address, which stays the same between
// runs. Stored per Windows user in the app's data folder.

const lastDeviceFile = () => path.join(app.getPath("userData"), "last-device.json");

function loadLastDevice() {
  try {
    const data = JSON.parse(fsSync.readFileSync(lastDeviceFile(), "utf8"));
    if (typeof data.deviceId === "string" && data.deviceId.length > 0 && data.deviceId.length <= 100) {
      return data;
    }
  } catch {
    // none saved yet, or unreadable: treat as no remembered controller
  }
  return null;
}

function saveLastDevice(deviceId, devices) {
  const name = devices.find((d) => d.deviceId === deviceId)?.deviceName || "";
  try {
    fsSync.mkdirSync(app.getPath("userData"), { recursive: true });
    fsSync.writeFileSync(lastDeviceFile(), JSON.stringify({ deviceId, name }));
  } catch (error) {
    console.error("Couldn't save the last controller:", error.message);
  }
}

function askWhichDevice(devices) {
  const buttons = devices.map((d) => `${d.deviceName || "Unnamed"} (${d.deviceId.slice(-8)})`);
  buttons.push("Cancel");

  return dialog
    .showMessageBox(mainWindow, {
      type: "question",
      title: "Choose controller",
      message: "More than one controller was found.",
      detail: "Pick the one to connect to.",
      buttons,
      cancelId: buttons.length - 1,
      noLink: true,
    })
    .then(({ response }) => (response < devices.length ? devices[response].deviceId : ""));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 940,
    minWidth: 900,
    minHeight: 640,
    title: "TUF RGB Control Center",
    backgroundColor: "#07080c",
    autoHideMenuBar: true,
    show: false,
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  const { webContents } = mainWindow;

  const chooser = createDeviceChooser({ ask: askWhichDevice });
  const debugBluetooth = process.argv.includes("--debug-bluetooth");
  webContents.on("select-bluetooth-device", (event, devices, callback) => {
    event.preventDefault();
    if (debugBluetooth) {
      console.log("[bt] scan update:", JSON.stringify(devices.map((d) => [d.deviceName, d.deviceId])));
    }
    chooser(devices, (deviceId) => {
      if (deviceId) saveLastDevice(deviceId, devices);
      callback(deviceId);
    });
  });

  // Reconnect to the last controller on startup. The page checks the user's
  // "Connect automatically" setting. executeJavaScript(..., true) counts as
  // a user gesture, which Web Bluetooth requires to start a search.
  webContents.once("did-finish-load", () => {
    const last = loadLastDevice();
    if (!last) return;

    chooser.arm(last.deviceId);
    webContents
      .executeJavaScript('window.tufrgbAutoConnect ? window.tufrgbAutoConnect() : "unavailable"', true)
      .catch(() => {})
      .finally(() => chooser.disarm());
  });

  // The app never needs to leave its own origin.
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });

  // Started with Windows: sit minimized on the taskbar without taking focus.
  // minimize() alone leaves a never-shown window invisible, with no taskbar
  // button, so show it inactive first. Auto-connect runs in the background.
  mainWindow.once("ready-to-show", () => {
    if (launchedAtStartup()) {
      mainWindow.showInactive();
      mainWindow.minimize();
    } else {
      mainWindow.show();
    }
  });
  mainWindow.on("closed", () => { mainWindow = null; });

  mainWindow.loadURL(`${ORIGIN}/index.html`);
  return mainWindow;
}

// Development check: `npm run smoke` loads the page, saves a screenshot and
// reports console errors, then quits.
async function runSmokeTest(window) {
  const errors = [];
  window.webContents.on("console-message", (event) => {
    if (event.level === "error") errors.push(event.message);
  });

  await new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
  if (!launchedAtStartup()) window.show();   // hidden windows may not paint, which gives blank captures
  const delay = Number(process.argv.find((a) => a.startsWith("--smoke-delay="))?.slice(14)) || 2500;
  await new Promise((resolve) => setTimeout(resolve, delay));

  // Optional: tick or untick "Start with Windows" through the real UI.
  const toggle = process.argv.find((a) => a.startsWith("--smoke-startup="))?.slice(16);
  if (toggle === "on" || toggle === "off") {
    await window.webContents.executeJavaScript(`(() => {
      const box = document.getElementById("startWithWindows");
      if (box.checked !== ${toggle === "on"}) box.click();
    })()`, true);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  const title = await window.webContents.executeJavaScript("document.title");
  const facts = await window.webContents.executeJavaScript(`({
    secure: window.isSecureContext,
    bluetooth: "bluetooth" in navigator,
    subtle: Boolean(crypto.subtle),
    keys: document.querySelectorAll(".key").length,
    connection: document.getElementById("connText").textContent,
    startupRow: !document.getElementById("startupRow").hidden,
    startupChecked: document.getElementById("startWithWindows").checked,
    lock: document.getElementById("lockBadge").textContent,
    lights: document.getElementById("chipColor").textContent + " " + document.getElementById("chipPower").textContent + " " + document.getElementById("chipMode").textContent,
  })`);
  const image = await window.webContents.capturePage();
  const target = process.argv.find((a) => a.startsWith("--smoke="))?.slice(8) || "smoke.png";
  await fs.writeFile(target, image.toPNG());

  // Optional: connect to a powered controller and read its status line.
  //   --smoke-ble            connect, read, disconnect, quit
  //   --smoke-ble-keep       connect, read, quit while still connected
  //   --smoke-hold=<ms>      stay open this long after the Bluetooth step
  let ble = null;
  if (process.argv.some((a) => a.startsWith("--smoke-ble"))) {
    const keep = process.argv.includes("--smoke-ble-keep");
    ble = await window.webContents
      .executeJavaScript(`(async () => {
        const SERVICE = "7b910001-8e50-4b31-a390-2026f1517001";
        const STATUS = "7b910003-8e50-4b31-a390-2026f1517001";
        try {
          const device = await navigator.bluetooth.requestDevice({
            filters: [{ services: [SERVICE] }], optionalServices: [SERVICE] });
          const server = await device.gatt.connect();
          const service = await server.getPrimaryService(SERVICE);
          const value = await (await service.getCharacteristic(STATUS)).readValue();
          if (!${keep}) device.gatt.disconnect();
          return { ok: true, name: device.name, status: new TextDecoder().decode(value), kept: ${keep} };
        } catch (error) {
          return { ok: false, error: String(error) };
        }
      })()`, true)   // true = counts as a user gesture, which requestDevice needs
      .catch((error) => ({ ok: false, error: String(error) }));
    console.log(`[smoke] bluetooth step done ${new Date().toISOString()}`);
  }

  const hold = Number(process.argv.find((a) => a.startsWith("--smoke-hold="))?.slice(13)) || 0;
  if (hold) await new Promise((resolve) => setTimeout(resolve, hold));

  console.log(JSON.stringify({ title, ...facts, errors, screenshot: target, ble }));
  app.exit(errors.length || (ble && !ble.ok) ? 1 : 0);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    registerAppProtocol();
    Menu.setApplicationMenu(null);

    // This app only needs Bluetooth, which is granted through the chooser.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

    // "Start with Windows". Calls are accepted only from the app's own page.
    const startup = createStartup(app);
    startup.refresh();
    const fromApp = (event) => (event.senderFrame?.url || "").startsWith(`${ORIGIN}/`);
    ipcMain.handle("startup:get", (event) => (fromApp(event) ? startup.get() : null));
    ipcMain.handle("startup:set", (event, enabled) =>
      fromApp(event) && typeof enabled === "boolean" ? startup.set(enabled) : null);

    const window = createWindow();
    if (process.argv.some((a) => a.startsWith("--smoke="))) runSmokeTest(window);
  });

  app.on("window-all-closed", () => app.quit());
}
