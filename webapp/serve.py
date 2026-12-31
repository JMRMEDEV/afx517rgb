#!/usr/bin/env python3
"""Serve the TUF RGB Control Center on http://localhost and open it.

Web Bluetooth only works on secure origins, and http://localhost counts.
The server listens on 127.0.0.1 only, so other computers can't reach it.

    py -3 serve.py            (Windows)
    python3 serve.py --no-browser --port 8765
"""

import argparse
import http.server
import subprocess
import webbrowser
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent

# Set explicitly: Windows can map .js to text/plain in the registry,
# which breaks ES modules.
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json",
}


class Handler(http.server.BaseHTTPRequestHandler):
    # Reads files in one go instead of using SimpleHTTPRequestHandler,
    # whose os.fstat() call fails on \\wsl.localhost shares (WinError 50).

    def _resolve(self) -> Path | None:
        path = unquote(urlsplit(self.path).path).lstrip("/") or "index.html"
        target = (ROOT / path).resolve()
        if target != ROOT and ROOT not in target.parents:
            return None   # outside the web app folder
        if target.is_dir():
            target = target / "index.html"
        return target if target.is_file() else None

    def _respond(self, include_body: bool) -> None:
        target = self._resolve()
        if target is None or target.suffix.lower() not in CONTENT_TYPES:
            self.send_error(404)
            return

        body = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", CONTENT_TYPES[target.suffix.lower()])
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if include_body:
            self.wfile.write(body)

    def do_GET(self) -> None:
        self._respond(include_body=True)

    def do_HEAD(self) -> None:
        self._respond(include_body=False)

    def log_message(self, format, *args) -> None:
        pass


def running_in_wsl() -> bool:
    try:
        return "microsoft" in Path("/proc/version").read_text().lower()
    except OSError:
        return False


def open_browser(url: str) -> None:
    # Inside WSL, open the Windows default browser; Web Bluetooth needs the
    # Windows side. WSL forwards localhost, so the same URL works there.
    if running_in_wsl():
        try:
            subprocess.Popen(["cmd.exe", "/c", "start", "", url], cwd="/mnt/c",
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
        except OSError:
            pass
    webbrowser.open(url)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://localhost:{args.port}/"

    print(f"TUF RGB Control Center: {url}  (Ctrl+C to stop)")
    if not args.no_browser:
        open_browser(url)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
