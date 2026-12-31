#!/usr/bin/env python3
"""Upload firmware to the TUF-RGB controller over Bluetooth LE.

Run on Windows (WSL has no Bluetooth access):
    py -3 -m pip install bleak
    py -3 ble_ota.py [path\\to\\tuf-rgb.ino.bin]

Password lookup order:
    1. TUF_OTA_PASSWORD environment variable
    2. OTA_PASSWORD in ../secrets.h (next to the sketch)
    3. interactive prompt
"""

import argparse
import asyncio
import hashlib
import sys
import time
from pathlib import Path

from bleak import BleakClient
from bleak.exc import BleakError

from tufrgb_ble import (
    OTA_CONTROL_UUID, OTA_DATA_UUID, SKETCH_DIR,
    TextChannel, find_device, load_password,
)

DEFAULT_IMAGE = SKETCH_DIR / "build" / "tuf-rgb.ino.bin"
BLOCK_BYTES = 16 * 1024   # data sent between SYNC checks


async def run(args: argparse.Namespace) -> None:
    image_path = Path(args.firmware)
    image = image_path.read_bytes()

    if not image or image[0] != 0xE9:
        sys.exit(f"{image_path} is not an ESP32 app image (missing 0xE9 header)")

    digest = hashlib.sha256(image).hexdigest()
    password = load_password("OTA_PASSWORD", "TUF_OTA_PASSWORD")

    print(f"Image: {image_path} ({len(image)} bytes, sha256 {digest[:16]}...)")
    target = await find_device(args.name, args.address)

    async with BleakClient(target, timeout=20.0) as client:
        session = TextChannel(client, OTA_CONTROL_UUID)
        await session.start()
        await session.authenticate(password)
        print("Authenticated")

        await session.command(f"BEGIN {len(image)} {digest}", "READY", timeout=20.0)

        chunk = max(20, min(client.mtu_size - 3, 512))
        chunks_per_block = max(1, BLOCK_BYTES // chunk)
        print(f"MTU {client.mtu_size}, sending {chunk}-byte chunks")

        started = time.monotonic()
        last_percent = -1
        offset = 0

        while offset < len(image):
            # Send one block without per-packet acknowledgements...
            for _ in range(chunks_per_block):
                if offset >= len(image):
                    break
                await client.write_gatt_char(
                    OTA_DATA_UUID, image[offset:offset + chunk], response=False
                )
                offset += min(chunk, len(image) - offset)

            # ...then confirm the device received exactly that many bytes.
            ack = await session.command("SYNC", "ACK ", timeout=20.0)
            received = int(ack.split()[1])
            if received != offset:
                raise RuntimeError(f"device has {received} bytes, sent {offset}")

            percent = offset * 100 // len(image)
            if percent != last_percent:
                rate = offset / max(time.monotonic() - started, 0.001) / 1024
                print(f"\r{percent:3d}%  {offset}/{len(image)} bytes  {rate:.1f} KiB/s",
                      end="", flush=True)
                last_percent = percent

        print()
        await session.command("END", "OK", timeout=30.0)

    print(f"Done in {time.monotonic() - started:.1f} s. The device is rebooting.")


def main() -> None:
    parser = argparse.ArgumentParser(description="TUF-RGB Bluetooth firmware update")
    parser.add_argument("firmware", nargs="?", default=str(DEFAULT_IMAGE),
                        help=f"app image (.bin), default {DEFAULT_IMAGE}")
    parser.add_argument("--name", default="TUF-RGB", help="BLE device name")
    parser.add_argument("--address", help="BLE address, skips scanning")
    args = parser.parse_args()

    try:
        asyncio.run(run(args))
    except (RuntimeError, BleakError, asyncio.TimeoutError) as error:
        sys.exit(f"Update failed: {error or 'timeout'}")


if __name__ == "__main__":
    main()
