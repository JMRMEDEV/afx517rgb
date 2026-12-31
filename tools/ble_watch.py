"""Watch TUF-RGB advertisements for a while (diagnostic).

A board that keeps restarting shows up in bursts; a board that is
connected to another app does not advertise at all.
"""
import asyncio
import time

from bleak import BleakScanner

SERVICE = "7b910001-8e50-4b31-a390-2026f1517001"


async def main(seconds: float = 25.0) -> None:
    start = time.monotonic()
    seen = []

    def found(device, adv):
        if adv.local_name == "TUF-RGB" or SERVICE in adv.service_uuids:
            seen.append((time.monotonic() - start, adv.rssi, device.address))

    async with BleakScanner(found):
        await asyncio.sleep(seconds)

    if not seen:
        print(f"TUF-RGB not seen in {seconds:.0f} s")
        return

    print(f"{len(seen)} advertisements from {seen[0][2]}, RSSI {min(s[1] for s in seen)} to {max(s[1] for s in seen)} dBm")
    gaps = [b[0] - a[0] for a, b in zip(seen, seen[1:])]
    print(f"first at {seen[0][0]:.1f} s, last at {seen[-1][0]:.1f} s, longest gap {max(gaps, default=0):.1f} s")


asyncio.run(main())
