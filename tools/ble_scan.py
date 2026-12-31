"""List nearby BLE devices (diagnostic helper)."""
import asyncio

from bleak import BleakScanner


async def main() -> None:
    found = await BleakScanner.discover(timeout=10.0, return_adv=True)
    for device, adv in sorted(found.values(), key=lambda x: -x[1].rssi):
        print(f"{device.address}  {adv.rssi:4d} dBm  {adv.local_name or device.name or '-'}  {adv.service_uuids}")


asyncio.run(main())
