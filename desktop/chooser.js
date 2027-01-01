// Picks a Bluetooth device for Web Bluetooth's requestDevice().
//
// Electron has no built-in chooser. Chromium calls the handler repeatedly
// while scanning, each time with the devices found so far. This waits for
// the list to settle, then picks the only match, asks the user when there
// are several, or cancels if nothing shows up in time.
//
// Timers and the question dialog are injected so the logic can be tested.

function createDeviceChooser({
  ask,                       // async (devices) => deviceId | "" (cancel)
  settleMs = 2000,           // wait this long after the last list update
  timeoutMs = 20000,         // give up if no device is found by then
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let current = null;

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

  return function onSelectDevice(devices, callback) {
    if (!current) {
      current = {
        callback,
        devices,
        asking: false,
        settleTimer: null,
        overallTimer: setTimer(() => finish(""), timeoutMs),
      };
    }

    current.callback = callback;
    current.devices = devices;

    if (current.asking) return;
    clearTimer(current.settleTimer);
    current.settleTimer = devices.length ? setTimer(decide, settleMs) : null;
  };
}

module.exports = { createDeviceChooser };
