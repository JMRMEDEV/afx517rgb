# TUF RGB Keyboard Controller

Firmware for an ESP32-C3 SuperMini that drives an RGB keyboard backlight with
PWM. You control it over Bluetooth LE or USB serial. Bluetooth light control
and Bluetooth firmware updates each need their own password. USB serial needs
no password.

Current version: **0.3.3**

## Contents

- [Install on Windows](#install-on-windows)
- [Using the Control Center](#using-the-control-center)
- [Hardware](#hardware)
- [Commands](#commands)
- [Controlling it over Bluetooth](#controlling-it-over-bluetooth)
- [Building](#building)
- [Updating firmware over Bluetooth](#updating-firmware-over-bluetooth)
- [Flashing over USB](#flashing-over-usb)
- [Troubleshooting](#troubleshooting)
- [Security notes](#security-notes)
- [Reference](#reference)

## Install on Windows

The Control Center is a Windows app. Each user installs their own copy.
Nothing is hosted and no server runs.

**You need:** Windows 10 or 11 (64-bit), a Bluetooth 4.0 or newer adapter, and
a controller already running firmware 0.3 or newer (see
[Flashing over USB](#flashing-over-usb) for the first install).

1. Open the [latest release](https://github.com/JMRMEDEV/afx517rgb/releases/latest)
   and download `TUF-RGB-Control-Center-Setup-<version>.exe`.
2. Run it. Windows SmartScreen shows **Windows protected your PC** because the
   installer isn't code-signed. Click **More info**, then **Run anyway**.
3. In the installer, choose where to install (the default is fine) and click
   **Install**. It installs for your user only and doesn't ask for
   administrator rights.
4. Start **TUF RGB Control Center** from the Start menu or the desktop
   shortcut.

To update, run the newer installer. It replaces the old version and keeps
your settings. To uninstall, use **Settings > Apps > Installed apps**. That
also deletes the app's saved settings, including a remembered password.

## Using the Control Center

You need the controller powered and within Bluetooth range, and its **control
password**. The app can show the keyboard preview without a connection, so you
can try colors and effects first.

### 1. Connect

1. Click **Connect** (top right). The status changes to *Connecting…* and
   then to the controller's name.
2. If more than one controller is nearby, a window asks which to use. Pick
   one.

Nothing gets paired in Windows Settings. If Connect fails, see
[Troubleshooting](#troubleshooting).

**Automatic reconnect:** after you have connected once, the app looks for
that same controller each time it starts and connects by itself, without
asking. If the controller isn't in range within about 30 seconds, the app
stays disconnected and **Connect** works as usual. Untick **Connect
automatically on start** in the **Access** card to turn this off. It only
connects; you still unlock with the password, or automatically if you ticked
**Remember on this computer**.

**Start with Windows:** tick **Start with Windows** in the **Access** card to
open the app each time you sign in. It starts minimized on the taskbar and,
with automatic reconnect on, connects in the background. You can also turn it
off in **Settings > Apps > Startup**; the checkbox follows that setting.
Uninstalling the app removes the startup entry.

### 2. Unlock

Everything except the preview is greyed out until you unlock. In the
**Access** card, type the control password and click **Unlock**. The badge
changes from *Locked* to *Unlocked*.

Tick **Remember on this computer** to unlock automatically next time. The
password is then saved unencrypted in your Windows profile, so don't use it on
a shared account. A wrong password shows *Wrong password* and blocks new
attempts for 3 seconds.

You unlock once per connection. If the link drops, reconnect and unlock again.

### 3. Change the lights

| Card | What it does |
|------|--------------|
| **Color** | Click in the square for shade and brightness of color, and drag the rainbow bar for the hue. You can also type a hex value (`#FF8000`) or R, G, B numbers, or click one of the 10 presets. |
| **Effect** | **Solid** is a steady color. **Breathe** fades it in and out. **Blink** switches it on and off. **Rainbow** cycles through all hues and ignores the chosen color. Picking a color while on Rainbow switches back to Solid. |
| **Speed** | 1 is slowest and 10 is fastest. The label shows how long one cycle takes. |
| **Power** | Turns the lights on or off. Your settings stay. |
| **Brightness** | 0 to 100 %. |

Changes apply right away, and the keyboard drawing at the top mirrors what
the real lights do. The chips above it show the current color, power, effect,
brightness and speed.

### 4. Keep your settings

The controller forgets changes when it loses power. Click **Save as default**
to store the current color, brightness, effect and speed. From then on, the
controller turns on with that look every time it gets power (firmware 0.3.3 or
newer). A controller that has never been saved starts with the lights off.

To change the look it starts with, set it up and click **Save as default**
again.

**Color test** runs red, green, blue, yellow, cyan, magenta and white for 2
seconds each. Use it to check that all three color channels work.

### 5. Update the firmware

1. Build the firmware as described in [Building](#building). The app needs
   the `build\tuf-rgb.ino.bin` file.
2. In the **Firmware update** card, click the file box and choose the `.bin`.
3. Type the **update password**. It is different from the control password,
   and the app never stores it.
4. Click **Upload firmware** and confirm. A progress bar shows the transfer,
   which takes about 20 seconds.
5. The controller restarts by itself and the app reconnects. If it doesn't,
   click **Connect** again. Log in again with **Unlock**.

If anything goes wrong during an update, the controller keeps its current
firmware.

### The activity log

The **Activity** card lists every command the app sent (`→`) and every status
the controller reported (`←`), with errors marked `!`. Use it when something
doesn't respond, and click **Clear** to empty it.

### Tips

- The controller accepts one Bluetooth connection at a time. Close any other
  app using it, such as a phone app or a second copy of the Control Center.
- A weak signal causes dropped connections. Keep the controller away from
  metal, and see the signal note in [Troubleshooting](#troubleshooting).
- Only a computer that knows the control password can change the lights over
  Bluetooth. USB serial needs no password, so anyone with a cable has full
  control.

## Hardware

| Signal | GPIO |
|--------|------|
| Red    | 0    |
| Green  | 1    |
| Blue   | 3    |

The outputs are 3.3 V PWM at 2 kHz with 12-bit resolution. A higher duty
cycle means brighter. A GPIO can supply only about 20 mA, so drive the LEDs
through one logic-level N-channel MOSFET per color (for example AO3400) on the
low side:

```
5V pin ─── LED common anode
LED cathode (R/G/B) ─── MOSFET drain
MOSFET source ─── GND
GPIO ── 100 Ω ── MOSFET gate, and 10 kΩ from gate to GND
```

- The 5V pin is wired straight to USB VBUS. It is not regulated by the board.
- Don't connect an external 5 V supply to the 5V pin while USB is plugged in.
- All grounds must be connected together.
- The GPIOs are not 5 V tolerant.

The board boots with the LEDs **off** until settings have been saved with
`SAVE`. After that, it boots with the saved settings and the LEDs on.

## Commands

Commands are plain text and are not case sensitive. Each command can be up to
20 characters. Send them over USB serial (115200 baud, ending each line with
`\n` or `\r\n`) or over Bluetooth with `tools/rgb.py` (see
[Controlling it over Bluetooth](#controlling-it-over-bluetooth)).

### Color and brightness

| Command | Effect |
|---------|--------|
| `#RRGGBB` | Set color in hex, e.g. `#FF8000`. Turns the LEDs on. |
| `RGB r,g,b` | Set color in decimal, 0–255 each, e.g. `RGB 255,128,0` or `RGB 255 128 0`. Turns the LEDs on. |
| `B0` … `B100` | Brightness in percent. Doesn't turn the LEDs on by itself. |
| `ON` / `OFF` | Turn the LEDs on or off. Settings are kept. |

### Animations

| Command | Effect |
|---------|--------|
| `SOLID` | Steady color (default). |
| `BREATHE` | Fades the current color in and out. |
| `BLINK` | Switches the current color on and off. |
| `RAINBOW` | Cycles through all hues. Ignores the set color. |
| `MODE <name>` | Same as the commands above, e.g. `MODE BREATHE`. |
| `SPEED 1` … `SPEED 10` | Animation speed. 1 is slowest, 10 is fastest. |

Selecting a mode turns the LEDs on. Changing the color keeps the current
animation, except in `RAINBOW`, which switches back to `SOLID`.

Cycle length for each `SPEED` value:

| SPEED | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|-------|---|---|---|---|---|---|---|---|---|----|
| BREATHE (one fade in and out) | 8 s | 6 s | 5 s | 4 s | 3 s | 2.5 s | 2 s | 1.5 s | 1 s | 0.6 s |
| BLINK (one on/off) | 2 s | 1.5 s | 1.25 s | 1 s | 0.75 s | 0.63 s | 0.5 s | 0.38 s | 0.25 s | 0.15 s |
| RAINBOW (all hues) | 24 s | 18 s | 15 s | 12 s | 9 s | 7.5 s | 6 s | 4.5 s | 3 s | 1.8 s |

### Other

| Command | Effect |
|---------|--------|
| `SAVE` | Store color, brightness, mode and speed in flash. At every boot after that, the board turns on with them. |
| `STATUS` | Print the current state. |
| `TEST` | Show red, green, blue, yellow, cyan, magenta and white for 2 s each at 25 %, then switch off. |
| `VERSION` | Print the firmware version, the active flash partition (`app0` or `app1`) and the build time. |
| `HELP` | List the commands. |

After each change, the board replies with a status line like this:

```
#FF8000 B025 ON BREATHE S5
 color  bright on/off mode speed
```

Errors are reported as text, e.g. `Speed must be 1-10` or
`Unknown command (try HELP)`.

### Examples

```
RGB 0,120,255      blue-ish, LEDs on
B40                40 % brightness
BREATHE            start breathing
SPEED 3            slower
SAVE               keep these settings; the board boots with them, lights on
```

## Controlling it over Bluetooth

Bluetooth commands are ignored until the client proves it knows
`CONTROL_PASSWORD`. It does this with the same challenge-response used for
firmware updates, so the password is never sent over the air. Each
connection has to authenticate again.

### Control Center (desktop app)

The easiest way to control it. See [Install on Windows](#install-on-windows)
and [Using the Control Center](#using-the-control-center). It's a normal
Windows app with a live preview of the FX517 keyboard, color picker, effects,
speed, brightness, power, password unlock, firmware update and an activity
log. Settings stay in each user's Windows profile, and nothing is hosted.

**Build the installer** (in WSL, from the repository folder):

```bash
sudo dpkg --add-architecture i386 && sudo apt update && sudo apt install -y wine32:i386   # once
npm install
npm run dist       # writes dist/TUF-RGB-Control-Center-Setup-<version>.exe
```

Wine is only needed to assemble the Windows installer on Linux. Other npm
scripts: `npm start` runs the app from source (needs a desktop session, such
as WSLg), `npm test` runs all tests, and `npm run smoke` loads the app and
saves a screenshot.

The installer is large (about 120 MB) because it includes its own copy of
Chromium.

**Release a new version:**

1. Set the new version in `package.json` (`"version"`). The installer file
   name comes from it. If the firmware changed too, update `FW_VERSION` in
   `tuf-rgb/tuf-rgb.ino` and the "Current version" line at the top of this README.
2. Run the tests, then build the installer:

   ```bash
   npm test
   npm run dist
   ```

   This writes `dist/TUF-RGB-Control-Center-Setup-<version>.exe`. It doesn't
   need `secrets.h`, and the installer contains no passwords.

   To try the installer without touching your own installed copy, build a
   separate test edition. It has its own app ID, name and folder, so it
   installs and uninstalls independently:

   ```bash
   npx electron-builder --win nsis --x64 -c.appId=com.jmrmedev.tufrgb.test \
     -c.productName="TUF RGB Test" -c.extraMetadata.productName="TUF RGB Test" \
     -c.nsis.shortcutName="TUF RGB Test" -c.directories.output=dist-test
   ```

   Running the real installer on a computer that already has the app
   installed upgrades that copy, even with `/S` and `/D=<folder>`.
3. Commit and push the version change, for example
   `git commit -am "chore: release 0.4.0"`.
4. Create the GitHub release and attach the installer:

   ```bash
   VERSION=0.4.0
   gh release create "v$VERSION" "dist/TUF-RGB-Control-Center-Setup-$VERSION.exe" \
     --title "TUF RGB Control Center $VERSION" --notes "What changed in this version."
   ```

   Add the installer's SHA-256 (`sha256sum dist/*.exe`) to the notes so people
   can verify the download. The "Install on Windows" section links to
   `releases/latest`, so new releases are picked up automatically.

Don't attach the firmware image (`build/tuf-rgb.ino.bin`) to a release. It is
compiled with your passwords from `secrets.h` and contains them in plain text.

### Control Center (browser version)

The same app also runs in Chrome or Edge from a small local server, without
installing anything. Use this if you can't or don't want to install the
desktop app.

Start it on Windows by double-clicking `webapp\start.cmd`, or run:

```powershell
\\wsl.localhost\Ubuntu\home\jmrmedev\repos\afx517rgb\webapp\start.cmd
```

Or start it from WSL:

```bash
cd ~/repos/afx517rgb/webapp
npm start          # starts the server and opens your Windows browser
npm run serve      # starts the server only
```

WSL passes `localhost` through to Windows, so the Windows browser reaches the
server in WSL. The page has to run in the Windows browser either way, because
WSL has no Bluetooth access.

It opens `http://localhost:8765` in your default browser. If that browser
isn't Chrome or Edge, copy the address into one of them. Then:

1. Click **Connect**, pick **TUF-RGB** in the browser's list, and click Pair.
   This only grants the page access. Nothing is paired in Windows.
2. Enter the control password and click **Unlock**. Tick **Remember on this
   computer** to unlock automatically next time.
3. Change the lights. The keyboard preview runs the same animation math as
   the firmware.

**Firmware update** in the app:

1. Choose `build\tuf-rgb.ino.bin`. From Windows, it's at
   `\\wsl.localhost\Ubuntu\home\jmrmedev\repos\afx517rgb\build\`.
2. Enter the OTA password and click **Upload firmware**.
3. The app reconnects after the controller restarts. You only need to click
   Connect again if the restart takes longer than about 20 s.

Without a connection, every control still works on the preview. That's
useful for trying out colors.

**Notes**

- **Browser support:** Firefox and Safari don't support Web Bluetooth.
- **Address:** the page has to be opened from `localhost`. Browsers block
  Bluetooth on other plain-HTTP addresses.
- **Server:** it listens on `127.0.0.1` only, so other computers can't reach
  it. Stop it with Ctrl+C in its window.
- **Remembered password:** a password saved with "Remember on this computer"
  is kept unencrypted in the browser's local storage for `localhost:8765`.
  Leave the box unticked on shared computers.
- **OTA password:** never stored.
- **Keyboard map:** the map in `webapp/keyboard.js` is an approximation of
  the FX517 US layout. Edit the `ROWS` table there if your unit differs.
- **Tests:** `cd webapp && npm test` runs the Bluetooth protocol tests
  against a simulated controller. They need Node 18 or newer.

### From Windows (command line)

One-time setup: `py -3 -m pip install bleak`.

Send commands as arguments. Quote any command that contains a space:

```powershell
py -3 \\wsl.localhost\Ubuntu\home\jmrmedev\repos\afx517rgb\tools\rgb.py "RGB 0,120,255" B40 BREATHE "SPEED 3"
```

```
Scanning for TUF-RGB...
Authenticated
RGB 0,120,255 -> #0078FF B040 ON BREATHE S5
SPEED 3 -> #0078FF B040 ON BREATHE S3
...
```

Run it without arguments for an interactive prompt. An empty line quits.

The script looks for the password in this order:

1. The `TUF_RGB_PASSWORD` environment variable.
2. `CONTROL_PASSWORD` in `secrets.h`.
3. A prompt.

`sent (no status reply)` is normal for `SAVE`, `VERSION` and `HELP`. It also
appears for invalid commands, such as `SPEED 0`. The error text for those is
only printed on USB serial.

### From a phone

Generic apps like nRF Connect can no longer change the lights, because they
can't compute the authentication answer. You can still use them to read the
Status characteristic. Chrome on Android supports Web Bluetooth, but the
phone can't open the PC's `localhost` page. Phone control would need the
Control Center hosted over HTTPS, or a small custom app.

The board accepts one connection at a time. Close the Control Center,
`rgb.py` and any phone app before running `ble_ota.py`.

## Building

The build runs in WSL with `arduino-cli` and **esp32 core 3.3.x**.
Core 4.x doesn't include the BLE library this sketch uses.

One-time setup:

```bash
arduino-cli config add board_manager.additional_urls \
  https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
arduino-cli core update-index
arduino-cli core install esp32:esp32@3.3.13

cp tuf-rgb/secrets.h.example tuf-rgb/secrets.h   # then set both passwords in it
```

Build (from `~/repos/afx517rgb`):

```bash
arduino-cli compile \
  --fqbn "esp32:esp32:esp32c3:CDCOnBoot=cdc,CPUFreq=160,FlashSize=4M,PartitionScheme=default" \
  --output-dir build tuf-rgb
```

This writes the firmware image to `build/tuf-rgb.ino.bin`.

The `default` partition scheme is required. It has the two app partitions
that Bluetooth updates switch between, 1.25 MB each. The current image is
about 0.7 MB.

Arduino IDE equivalent: board **ESP32C3 Dev Module**, USB CDC On Boot
**Enabled**, CPU 160 MHz, Flash 4 MB, Partition scheme **Default**.

## Updating firmware over Bluetooth

This is the normal way to update. USB isn't needed, and the board only needs
power.

One-time setup on Windows (WSL has no Bluetooth access):

```powershell
py -3 -m pip install bleak
```

Update:

1. Build as shown above.
2. Turn on Windows Bluetooth. Don't pair the board in Windows Settings.
3. Disconnect any phone app that is connected to TUF-RGB.
4. Run on Windows:

   ```powershell
   py -3 \\wsl.localhost\Ubuntu\home\jmrmedev\repos\afx517rgb\tools\ble_ota.py
   ```

Expected output:

```
Scanning for TUF-RGB...
Authenticated
MTU 517, sending 512-byte chunks
100%  703296/703296 bytes  39.7 KiB/s
Done in 17.6 s. The device is rebooting.
```

Options:

| Option | Use |
|--------|-----|
| `ble_ota.py path\to\image.bin` | Upload a different image. The default is `build\tuf-rgb.ino.bin`. |
| `--name NAME` | Device name to scan for. The default is `TUF-RGB`. |
| `--address AA:BB:…` | Connect by address and skip scanning. |

The script looks for the password in this order:

1. The `TUF_OTA_PASSWORD` environment variable.
2. `OTA_PASSWORD` in `secrets.h`.
3. A prompt.

### What happens during an update

1. The board sends a random one-time challenge. The script answers with
   HMAC-SHA256(password, challenge), so the password itself is never sent.
2. The image goes into the partition that isn't running, while the LEDs keep
   working.
3. The board checks the image size, its SHA-256, and the ESP32's own image
   validation. If any check fails, or the connection drops, the update is
   discarded and the current firmware keeps running.
4. The board restarts into the new image. After **10 s** of running, the
   image is confirmed (`[OTA] New firmware confirmed` on serial).
5. If the new image crashes or resets before it is confirmed, the bootloader
   goes back to the previous firmware.
   - This includes a power cycle within those first 10 s.

Check the result with `VERSION`. The partition alternates between `app0` and
`app1` with each Bluetooth update.

> **Every future firmware must keep the OTA code.** If you install and
> confirm an image without it, you'll need USB to restore Bluetooth updates.

## Flashing over USB

USB flashing is needed for the first install, for recovery, or if Bluetooth
updates don't work.

The board must be attached to WSL with usbipd-win. Run `bind` in an
**administrator** PowerShell. The bus ID can change when you use a different
USB port.

```powershell
usbipd list                        # find 303a:1001 "USB JTAG/serial debug unit"
usbipd bind --busid <BUSID>        # once per port, as administrator
usbipd attach --wsl --busid <BUSID>    # after every replug
```

Then in WSL:

```bash
arduino-cli upload -p /dev/ttyACM0 \
  --fqbn "esp32:esp32:esp32c3:CDCOnBoot=cdc,CPUFreq=160,FlashSize=4M,PartitionScheme=default,UploadSpeed=115200" \
  --input-dir build tuf-rgb
```

After a USB upload, the board stays in download mode (`waiting for download`
on serial) until you **unplug and replug it**. A USB flash always resets the
board to `app0`.

If the board keeps reconnecting in Device Manager, or won't accept an upload,
use download mode:

1. Hold **BOOT**.
2. Plug in the board, or tap RESET.
3. Release BOOT.
4. Upload, then replug.

Serial monitor:

```bash
arduino-cli monitor -p /dev/ttyACM0 -c baudrate=115200
```

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `Bluetooth radio is not powered on` | Turn on Windows Bluetooth. |
| `TUF-RGB not found` | Check that the board has power and that no phone is connected to it. Run `py -3 ...\tools\ble_scan.py` to list what Windows can see. |
| Controller disappears after using another app, and only a replug brings it back | Another program still holds the Bluetooth link, most often an open browser tab with the Control Center. The controller doesn't advertise while it is connected. Close those tabs and apps; it shows up again within a few seconds. |
| `AUTH failed: ERR AUTH` | Wrong password. The board then refuses new attempts for 3 s. |
| `ERR LOCKED` | Wait 3 s after a failed password attempt. |
| `ERR AUTH REQUIRED` | A Bluetooth command was sent before authenticating. Use `rgb.py`. |
| `ERR BEGIN ...` | The image is too large for the app partition, or the flash failed. |
| `device has N bytes, sent M` | Packets were lost. Run the update again. The old firmware is still active. |
| `BLEDevice.h: No such file` when compiling | Core 4.x is installed. Install `esp32:esp32@3.3.13`. |
| No serial output after a USB upload | The board is in download mode. Replug it, then run `usbipd attach` again. |
| `/dev/ttyACM0` missing | Run `usbipd attach --wsl --busid <BUSID>`. If `usbipd list` shows "Not shared", run `bind` first. |
| Board runs (answers on USB serial) but never shows up over Bluetooth | Check `BLE_TX_POWER` in `tuf-rgb/tuf-rgb.ino`. The C3 SuperMini stops advertising above +9 dBm (tested at +12, +15 and +20). Firmware 0.3.1 had this bug; use 0.3.2 or newer. |
| Weak signal (below about -85 dBm in `tools\ble_watch.py`) | Metal near the antenna. Move the board toward a plastic part of the case, or use a C3 board with an external antenna. More transmit power doesn't work on the SuperMini. |

## Security notes

- **Two passwords, both set in `secrets.h`:**
  - `CONTROL_PASSWORD` is needed to change the lights over Bluetooth.
  - `OTA_PASSWORD` is needed to update the firmware.
- **The Status characteristic is not protected.** Anyone in range can read
  the current color and mode.
- **USB serial needs no password.** Anyone with a cable has full control.
- **Only the login is protected.** After authenticating, commands travel
  unencrypted. A nearby listener can see which colors you set, but can't
  learn the password or replay the login.
- **The passwords are stored in plain text in `secrets.h` and in the board's
  flash.** Someone with physical access to the board could read them out.
  `secrets.h` is listed in `.gitignore`, so don't commit it.
- To change a password:
  1. Edit `tuf-rgb/secrets.h` and rebuild.
  2. Upload with the **old** OTA password: in PowerShell, run
     `$env:TUF_OTA_PASSWORD = "<old>"` before `ble_ota.py`.
     (If you're only changing `CONTROL_PASSWORD`, the OTA password in
     `secrets.h` still works.)
  3. Later updates use the new password. Close that PowerShell window, or
     run `Remove-Item Env:TUF_OTA_PASSWORD`, so the old one isn't reused.

## Reference

### BLE service

Service `7b910001-8e50-4b31-a390-2026f1517001`, advertised as `TUF-RGB`.

| UUID suffix | Name | Properties | Content |
|-------------|------|------------|---------|
| `…0002…` | Command | write | Text command, up to 20 bytes. Ignored until authenticated. |
| `…0003…` | Status | read, notify | Status line |
| `…0004…` | OTA control | write, notify | Update protocol (below) |
| `…0005…` | OTA data | write, write without response | Raw image bytes |
| `…0006…` | Auth | write, notify | Light-control login (below) |

The full UUIDs are `7b9100XX-8e50-4b31-a390-2026f1517001`.

### Authentication

The Auth characteristic (for light control) and the OTA control
characteristic (for updates) use the same exchange, each with its own
password. Replies arrive as notifications on the same characteristic.

```
HELLO                -> NONCE <32 hex>  | ERR LOCKED
AUTH <64 hex>        -> AUTH OK | ERR AUTH | ERR SEQUENCE
```

The AUTH value is the hex encoding, in either case, of
`HMAC-SHA256(key = password as UTF-8, message = the 16 nonce bytes)`.

Example in Python:

```python
proof = hmac.new(password.encode(), bytes.fromhex(nonce_hex), hashlib.sha256).hexdigest()
```

- Each nonce works only once.
- A wrong answer locks out new challenges for 3 s.
- Authentication lasts until the connection closes.

### OTA protocol

After `AUTH OK` on OTA control:

```
BEGIN <size> <sha256 hex>    -> READY | ERR ...
  ...image bytes written in order to OTA data...
SYNC                         -> ACK <bytes received>
END                          -> OK REBOOTING | ERR ...
ABORT                        -> ABORTED
```

`tools/ble_ota.py` sends 16 KB blocks without per-packet acknowledgements and
sends `SYNC` after each block to confirm the byte count.

### Files

| Path | Purpose |
|------|---------|
| `tuf-rgb/tuf-rgb.ino` | Firmware (the folder name must match the sketch name for Arduino) |
| `tuf-rgb/secrets.h` | Control and OTA passwords (not in version control) |
| `tuf-rgb/secrets.h.example` | Template for `secrets.h` |
| `tools/rgb.py` | Bluetooth light control (Windows) |
| `tools/ble_ota.py` | Bluetooth firmware updater (Windows) |
| `tools/tufrgb_ble.py` | Shared code for the two scripts above |
| `tools/ble_scan.py` | Lists nearby BLE devices |
| `tools/ble_watch.py` | Watches TUF-RGB advertisements for 25 s and reports signal strength |
| `webapp/` | Control Center web app, shared by the desktop and browser versions (`start.cmd` runs the browser version) |
| `desktop/` | Electron shell, Bluetooth device chooser, app icons and their tests |
| `package.json` | Desktop app scripts and installer settings (`npm run dist`, `npm test`) |
| `build/` | Build output |
| `~/tuf-rgb-v0.1/` | Backup of firmware 0.1 |
