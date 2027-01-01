// "Start with Windows" for the desktop app.
//
// Uses Electron's login item support, which writes a value under
// HKCU\Software\Microsoft\Windows\CurrentVersion\Run. The app then also
// appears in Settings > Apps > Startup and Task Manager, where it can be
// switched off too; that switch is respected here.
//
// The Electron `app` object is injected so the logic can be tested.

const STARTUP_ARGS = ["--autostart"];

function createStartup(app, { platform = process.platform, execPath = process.execPath } = {}) {
  // Registry value name. The uninstaller removes the same name.
  const name = app.getName();
  const supported = platform === "win32" && app.isPackaged;
  const query = () => app.getLoginItemSettings({ name, path: execPath, args: STARTUP_ARGS });
  const ourItem = (settings) => (settings.launchItems || []).find((item) => item.name === name);

  function get() {
    if (!supported) return { supported: false, enabled: false };
    // Follows the Settings > Apps > Startup toggle as well as our own.
    return { supported: true, enabled: Boolean(query().executableWillLaunchAtLogin) };
  }

  function set(enabled) {
    if (!supported) return get();
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      enabled: true,          // turning it on here also re-enables it in Settings
      name,
      path: execPath,
      args: STARTUP_ARGS,
    });
    return get();
  }

  // After a reinstall to a different folder, point the entry at this copy.
  function refresh() {
    if (!supported) return false;
    const item = ourItem(query());
    if (!item || !item.enabled || item.path.toLowerCase() === execPath.toLowerCase()) return false;
    set(true);
    return true;
  }

  return { get, set, refresh, name };
}

const launchedAtStartup = (argv = process.argv) => argv.includes(STARTUP_ARGS[0]);

module.exports = { createStartup, launchedAtStartup, STARTUP_ARGS };
