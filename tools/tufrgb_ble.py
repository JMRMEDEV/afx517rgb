"""Shared BLE helpers for the TUF-RGB tools."""

import asyncio
import getpass
import hashlib
import hmac
import os
import re
from pathlib import Path

from bleak import BleakClient, BleakScanner

SKETCH_DIR = Path(__file__).resolve().parent.parent


def uuid(n: int) -> str:
    return f"7b9100{n:02x}-8e50-4b31-a390-2026f1517001"


COMMAND_UUID = uuid(2)
STATUS_UUID = uuid(3)
OTA_CONTROL_UUID = uuid(4)
OTA_DATA_UUID = uuid(5)
AUTH_UUID = uuid(6)


def load_password(define: str, env_var: str) -> str:
    """Environment variable, then the #define in ../tuf-rgb/secrets.h, then a prompt."""
    password = os.environ.get(env_var)
    if password:
        return password

    secrets = SKETCH_DIR / "tuf-rgb" / "secrets.h"
    if secrets.exists():
        pattern = rf'#define\s+{define}\s+"([^"\\]*)"'
        match = re.search(pattern, secrets.read_text())
        if match:
            return match.group(1)

    return getpass.getpass(f"{define}: ")


async def find_device(name: str, address: str | None):
    if address:
        return address

    print(f"Scanning for {name}...")
    device = await BleakScanner.find_device_by_name(name, timeout=15.0)
    if device is None:
        raise RuntimeError(f"{name} not found. Is it powered and not connected elsewhere?")
    return device


class TextChannel:
    """A write + notify characteristic used as a request/reply text channel."""

    def __init__(self, client: BleakClient, char_uuid: str):
        self.client = client
        self.uuid = char_uuid
        self.replies: asyncio.Queue[str] = asyncio.Queue()

    def _on_notify(self, _sender, data: bytearray) -> None:
        self.replies.put_nowait(data.decode(errors="replace"))

    async def start(self) -> None:
        await self.client.start_notify(self.uuid, self._on_notify)

    async def command(self, text: str, expect: str, timeout: float = 10.0) -> str:
        await self.client.write_gatt_char(self.uuid, text.encode(), response=True)
        reply = await asyncio.wait_for(self.replies.get(), timeout)
        if not reply.startswith(expect):
            raise RuntimeError(f"{text.split()[0]} failed: {reply}")
        return reply

    async def authenticate(self, password: str) -> None:
        """HELLO / AUTH challenge-response; the password is never sent."""
        nonce = (await self.command("HELLO", "NONCE ")).split()[1]
        proof = hmac.new(password.encode(), bytes.fromhex(nonce), hashlib.sha256).hexdigest()
        await self.command(f"AUTH {proof}", "AUTH OK")
