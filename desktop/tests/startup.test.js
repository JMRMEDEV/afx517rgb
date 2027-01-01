// Tests for desktop/startup.js with a fake Electron app that mimics the
// Windows Run key and the Settings > Apps > Startup toggle.
const assert = require("node:assert/strict");
const { createStartup, launchedAtStartup, STARTUP_ARGS } = require("../startup");

function fakeApp({ packaged = true } = {}) {
  const run = new Map();        // name -> { path, args, approved }
  return {
    run,
    isPackaged: packaged,
    getName: () => "TUF RGB Control Center",
    setLoginItemSettings({ openAtLogin, name, path, args, enabled }) {
      if (openAtLogin) run.set(name, { path, args, approved: enabled !== false });
      else run.delete(name);
    },
    getLoginItemSettings({ name, path }) {
      const item = run.get(name);
      return {
        openAtLogin: Boolean(item),
        executableWillLaunchAtLogin: Boolean(item && item.approved && item.path === path),
        launchItems: [...run.entries()].map(([n, v]) => ({ name: n, path: v.path, args: v.args, scope: "user", enabled: v.approved })),
      };
    },
  };
}

const EXE = "C:\\Program Files\\TUF RGB Control Center\\TUF RGB Control Center.exe";
let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); }
  catch (error) { failures++; console.log(`FAIL  ${name}\n      ${error.message}`); }
}

test("off by default", () => {
  const s = createStartup(fakeApp(), { platform: "win32", execPath: EXE });
  assert.deepEqual(s.get(), { supported: true, enabled: false });
});

test("turning on writes one entry with the startup flag", () => {
  const app = fakeApp();
  const s = createStartup(app, { platform: "win32", execPath: EXE });
  assert.deepEqual(s.set(true), { supported: true, enabled: true });
  assert.deepEqual(app.run.get("TUF RGB Control Center"), { path: EXE, args: STARTUP_ARGS, approved: true });
});

test("turning off removes the entry", () => {
  const app = fakeApp();
  const s = createStartup(app, { platform: "win32", execPath: EXE });
  s.set(true);
  assert.deepEqual(s.set(false), { supported: true, enabled: false });
  assert.equal(app.run.size, 0);
});

test("respects the Settings > Apps > Startup switch", () => {
  const app = fakeApp();
  const s = createStartup(app, { platform: "win32", execPath: EXE });
  s.set(true);
  app.run.get("TUF RGB Control Center").approved = false;   // user switched it off in Windows
  assert.equal(s.get().enabled, false);
  assert.equal(s.set(true).enabled, true);                  // ticking the box turns it back on
});

test("not offered outside the installed Windows app", () => {
  for (const [platform, packaged] of [["linux", true], ["win32", false]]) {
    const app = fakeApp({ packaged });
    const s = createStartup(app, { platform, execPath: EXE });
    assert.deepEqual(s.set(true), { supported: false, enabled: false });
    assert.equal(app.run.size, 0);
  }
});

test("refresh repoints an entry left by a copy in another folder", () => {
  const app = fakeApp();
  createStartup(app, { platform: "win32", execPath: "C:\\Old\\TUF RGB Control Center.exe" }).set(true);
  const s = createStartup(app, { platform: "win32", execPath: EXE });
  assert.equal(s.get().enabled, false);
  assert.equal(s.refresh(), true);
  assert.equal(app.run.get("TUF RGB Control Center").path, EXE);
  assert.equal(s.get().enabled, true);
});

test("refresh leaves matching or switched-off entries alone", () => {
  const app = fakeApp();
  const s = createStartup(app, { platform: "win32", execPath: EXE });
  assert.equal(s.refresh(), false);                         // no entry
  s.set(true);
  assert.equal(s.refresh(), false);                         // already correct
  app.run.get("TUF RGB Control Center").path = "C:\\Old\\x.exe";
  app.run.get("TUF RGB Control Center").approved = false;   // off in Windows Settings
  assert.equal(s.refresh(), false);
});

test("detects a launch at startup", () => {
  assert.equal(launchedAtStartup(["app.exe", "--autostart"]), true);
  assert.equal(launchedAtStartup(["app.exe"]), false);
});

console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
process.exit(failures ? 1 : 0);
