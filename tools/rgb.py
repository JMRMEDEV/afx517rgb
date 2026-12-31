#!/usr/bin/env python3
"""Send light-control commands to the TUF-RGB controller over Bluetooth LE.

Run on Windows (WSL has no Bluetooth access):
    py -3 -m pip install bleak
    py -3 rgb.py "#FF0000" B40 BREATHE "SPEED 3"
    py -3 rgb.py               (interactive: type commands, empty line quits)

Password lookup order:
    1. TUF_RGB_PASSWORD environment variable
    2. CONTROL_PASSWORD in ../secrets.h (next to the sketch)
    3. interactive prompt
"""

import argparse
import asyncio
import sys

from bleak import BleakClient
from bleak.exc import BleakError

from tufrgb_ble import (
    AUTH_UUID, COMMAND_UUID, STATUS_UUID,
    TextChannel, find_device, load_password,
)


async def run(args: argparse.Namespace) -> None:
    password = load_password("CONTROL_PASSWORD", "TUF_RGB_PASSWORD")
    target = await find_device(args.name, args.address)

    async with BleakClient(target, timeout=20.0) as client:
        auth = TextChannel(client, AUTH_UUID)
        await auth.start()
        await auth.authenticate(password)
        print("Authenticated")

        status: asyncio.Queue[str] = asyncio.Queue()
        await client.start_notify(
            STATUS_UUID, lambda _s, data: status.put_nowait(data.decode(errors="replace"))
        )

        async def send(command: str) -> None:
            if len(command.encode()) > 20:
                print(f"{command!r}: too long (max 20 bytes)")
                return

            await client.write_gatt_char(COMMAND_UUID, command.encode(), response=True)

            # Most commands answer with a status notification. SAVE, VERSION,
            # HELP and error messages are only printed on USB serial.
            try:
                print(f"{command} -> {await asyncio.wait_for(status.get(), 1.5)}")
            except asyncio.TimeoutError:
                print(f"{command} -> sent (no status reply)")

        if args.commands:
            for command in args.commands:
                await send(command)
        else:
            loop = asyncio.get_running_loop()
            print("Type commands (HELP lists them on USB serial). Empty line quits.")
            while True:
                line = (await loop.run_in_executor(None, input, "> ")).strip()
                if not line:
                    break
                await send(line)


def main() -> None:
    parser = argparse.ArgumentParser(description="TUF-RGB Bluetooth light control")
    parser.add_argument("commands", nargs="*", help='e.g. "#FF0000" B40 BREATHE "SPEED 3"')
    parser.add_argument("--name", default="TUF-RGB", help="BLE device name")
    parser.add_argument("--address", help="BLE address, skips scanning")
    args = parser.parse_args()

    try:
        asyncio.run(run(args))
    except (RuntimeError, BleakError, asyncio.TimeoutError) as error:
        sys.exit(f"Failed: {error or 'timeout'}")
    except (KeyboardInterrupt, EOFError):
        pass


if __name__ == "__main__":
    main()
