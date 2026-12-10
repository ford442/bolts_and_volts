#!/usr/bin/env python3
"""Draws the install icons in public/ from the first idle frame of the player spritesheet.

    python3 scripts/gen_pwa_icons.py

Writes pwa-192x192.png, pwa-512x512.png, pwa-maskable-512x512.png (the art inside the central 80 % "safe zone", the
background full-bleed) and apple-touch-icon.png (180x180, opaque: iOS rounds it itself). Needs Pillow. Reproducible:
the output only depends on public/wazzy_spritesheet.png and the constants below.
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SHEET = ROOT / "public" / "wazzy_spritesheet.png"
OUT = ROOT / "public"
BACKGROUND = (4, 20, 28, 255)  # the settings panel's dark teal
FRAME = 64                     # px per sheet frame


def icon(size: int, art_fraction: float) -> Image.Image:
    sheet = Image.open(SHEET).convert("RGBA")
    frame = sheet.crop((0, 0, FRAME, FRAME))
    # Only the dog: crop to its opaque box so the icon is not mostly empty frame.
    frame = frame.crop(frame.getbbox())
    art = int(size * art_fraction)
    scale = max(1, art // max(frame.size))  # whole-number scale keeps the pixel art crisp
    frame = frame.resize((frame.width * scale, frame.height * scale), Image.NEAREST)
    canvas = Image.new("RGBA", (size, size), BACKGROUND)
    canvas.alpha_composite(frame, ((size - frame.width) // 2, (size - frame.height) // 2))
    return canvas


def save(name: str, size: int, art_fraction: float) -> None:
    path = OUT / name
    icon(size, art_fraction).convert("RGB").save(path, optimize=True)
    print(f"{path.relative_to(ROOT)}: {path.stat().st_size} bytes")


if __name__ == "__main__":
    save("pwa-192x192.png", 192, 0.7)
    save("pwa-512x512.png", 512, 0.7)
    save("pwa-maskable-512x512.png", 512, 0.55)
    save("apple-touch-icon.png", 180, 0.7)
