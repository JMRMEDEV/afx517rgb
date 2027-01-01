// TUF RGB Control Center, desktop shell.
//
// Wraps the web app in an installable Windows app. The web app is served
// from a private app:// protocol (a secure origin, so Web Bluetooth and
// crypto work) and nothing is hosted or listening on the network.

const { app, BrowserWindow, Menu, dialog, protocol, session, shell } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createDeviceChooser } = require("./chooser");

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
    },
  });

  const { webContents } = mainWindow;

  const chooser = createDeviceChooser({ ask: askWhichDevice });
  webContents.on("select-bluetooth-device", (event, devices, callback) => {
    event.preventDefault();
    chooser(devices, callback);
  });

  // The app never needs to leave its own origin.
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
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
  window.show();   // hidden windows may not paint, which gives blank captures
  await new Promise((resolve) => setTimeout(resolve, 2500));

  const title = await window.webContents.executeJavaScript("document.title");
  const facts = await window.webContents.executeJavaScript(`({
    secure: window.isSecureContext,
    bluetooth: "bluetooth" in navigator,
    subtle: Boolean(crypto.subtle),
    keys: document.querySelectorAll(".key").length,
  })`);
  const image = await window.webContents.capturePage();
  const target = process.argv.find((a) => a.startsWith("--smoke="))?.slice(8) || "smoke.png";
  await fs.writeFile(target, image.toPNG());

  // Optional: connect to a powered controller and read its status line.
  let ble = null;
  if (process.argv.includes("--smoke-ble")) {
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
          device.gatt.disconnect();
          return { ok: true, name: device.name, status: new TextDecoder().decode(value) };
        } catch (error) {
          return { ok: false, error: String(error) };
        }
      })()`, true)   // true = counts as a user gesture, which requestDevice needs
      .catch((error) => ({ ok: false, error: String(error) }));
  }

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

    const window = createWindow();
    if (process.argv.some((a) => a.startsWith("--smoke="))) runSmokeTest(window);
  });

  app.on("window-all-closed", () => app.quit());
}
