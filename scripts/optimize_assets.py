#!/usr/bin/env python3
"""Rebuild the shipped images in public/ from the full-size masters in art/source/.

    python3 scripts/optimize_assets.py

Masters stay out of public/ so they are not copied into dist/. Needs Pillow (with WebP support).
Sizes are checked by `npm run check:assets` (scripts/check-asset-budget.mjs).

  background.webp  4096x720, lossy (quality 90). The background shader only uses the texture's aspect ratio, so
                   this is the same picture; lossless PNG of a painted image is 8.5 MB.
  platform.png     512x512 (master 2048x2048). A platform draws the whole texture stretched over its box (0.4 units
                   thick is ~50 px on screen), so 512 is already several times oversampled. Decor `uv` rectangles
                   on this texture are in the shipped file's pixels.
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "art" / "source"
PUBLIC = ROOT / "public"


def background() -> None:
    image = Image.open(SOURCE / "background-4096x720.png").convert("RGB")
    out = PUBLIC / "background.webp"
    image.save(out, "WEBP", quality=90, method=6)
    print(f"{out.relative_to(ROOT)}: {image.size[0]}x{image.size[1]}, {out.stat().st_size // 1024} KB")


def platform() -> None:
    image = Image.open(SOURCE / "platform-2048.png").convert("RGB")
    small = image.resize((512, 512), Image.Resampling.LANCZOS)
    out = PUBLIC / "platform.png"
    small.save(out, "PNG", optimize=True)
    print(f"{out.relative_to(ROOT)}: 512x512, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    background()
    platform()
