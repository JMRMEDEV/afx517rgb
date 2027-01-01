// Picks a Bluetooth device for Web Bluetooth's requestDevice().
//
// Electron has no built-in chooser. Chromium calls the handler repeatedly
// while scanning, each time with the devices found so far.
//
// Manual mode (user clicked Connect): wait for the list to settle, then pick
// the only match, ask the user when there are several, or cancel if nothing
// shows up in time.
//
// Auto mode (after arm(deviceId)): pick that exact device the moment it
// appears. Never shows a dialog, and gives up quietly after autoTimeoutMs.
//
// Timers and the question dialog are injected so the logic can be tested.

function createDeviceChooser({
  ask,                       // async (devices) => deviceId | "" (cancel)
  settleMs = 2000,           // manual: wait this long after the last list update
  timeoutMs = 45000,         // manual: give up if no device is found by then
  autoTimeoutMs = 30000,     // auto: give up if the remembered device is absent
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let current = null;
  let armedId = null;        // remembered device for the next request

  function finish(deviceId) {
    if (!current) return;
    const { callback, settleTimer, overallTimer } = current;
    clearTimer(settleTimer);
    clearTimer(overallTimer);
    current = null;
    callback(deviceId);
  }

  async function decide() {
    if (!current || current.asking) return;
    const { devices } = current;

    if (devices.length === 1) {
      finish(devices[0].deviceId);
      return;
    }

    current.asking = true;
    let choice = "";
    try {
      choice = (await ask(devices)) || "";
    } catch {
      choice = "";
    }
    finish(choice);
  }

  function onSelectDevice(devices, callback) {
    if (!current) {
      const autoId = armedId;
      armedId = null;
      current = {
        callback,
        devices,
        autoId,
        asking: false,
        settleTimer: null,
        overallTimer: setTimer(() => finish(""), autoId ? autoTimeoutMs : timeoutMs),
      };
    }

    current.callback = callback;
    current.devices = devices;

    if (current.autoId) {
      // Other controllers are ignored: only the remembered one is wanted.
      if (devices.some((d) => d.deviceId === current.autoId)) finish(current.autoId);
      return;
    }

    if (current.asking) return;

    // Chromium re-sends the list on every advertisement. Restart the settle
    // wait only when the set of devices changes, or it never elapses.
    const key = devices.map((d) => d.deviceId).sort().join("|");
    if (key === current.key && current.settleTimer) return;
    current.key = key;

    clearTimer(current.settleTimer);
    current.settleTimer = devices.length ? setTimer(decide, settleMs) : null;
  }

  // The next request looks for this device only, without asking.
  onSelectDevice.arm = (deviceId) => { armedId = deviceId || null; };
  onSelectDevice.disarm = () => { armedId = null; };

  return onSelectDevice;
}

module.exports = { createDeviceChooser };
