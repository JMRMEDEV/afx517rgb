#!/usr/bin/env python3
"""Generate the desktop app icons (requires Pillow): python3 desktop/make_icons.py

Writes build/icon.png (window icon) and build/icon.ico (Windows app and installer).
"""

import colorsys
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
SS = 4  # supersampling factor for smooth edges


def rainbow(t: float) -> tuple[int, int, int]:
    r, g, b = colorsys.hsv_to_rgb(t % 1.0, 0.85, 1.0)
    return int(r * 255), int(g * 255), int(b * 255)


def draw_icon(size: int, maskable: bool = False) -> Image.Image:
    s = size * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Background: full-bleed for maskable, rounded square otherwise.
    bg = (11, 12, 16, 255)
    if maskable:
        d.rectangle([0, 0, s, s], fill=bg)
    else:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=bg)

    # Keyboard glyph, sized to stay inside the safe zone.
    scale = 0.64 if maskable else 0.76
    w = s * scale
    h = w * 0.62
    x0 = (s - w) / 2
    y0 = (s - h) / 2

    d.rounded_rectangle([x0, y0, x0 + w, y0 + h], radius=w * 0.07, fill=(30, 32, 40, 255))

    # Rows of keys with a rainbow sweep, like the keyboard backlight.
    pad = w * 0.06
    gap = w * 0.018
    rows = [11, 11, 10, 9]
    row_h = (h - 2 * pad - gap * (len(rows) - 1) - h * 0.05) / (len(rows) + 0.7)
    y = y0 + pad
    for r_idx, count in enumerate(rows):
        key_w = (w - 2 * pad - gap * (count - 1)) / count
        for k in range(count):
            t = (k / max(count - 1, 1)) * 0.85 + r_idx * 0.04
            kx = x0 + pad + k * (key_w + gap)
            d.rounded_rectangle([kx, y, kx + key_w, y + row_h], radius=key_w * 0.2, fill=rainbow(t))
        y += row_h + gap

    # Space bar
    bar_w = w * 0.5
    bx = x0 + (w - bar_w) / 2
    d.rounded_rectangle([bx, y, bx + bar_w, y + row_h * 0.7], radius=row_h * 0.25, fill=rainbow(0.55))

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    build = HERE / "build"
    build.mkdir(parents=True, exist_ok=True)

    # Desktop app: window icon (PNG) and Windows installer/app icon (ICO).
    big = draw_icon(512, False)
    big.save(build / "icon.png")
    big.save(build / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print(f"wrote {build / 'icon.png'} and {build / 'icon.ico'}")


if __name__ == "__main__":
    main()
