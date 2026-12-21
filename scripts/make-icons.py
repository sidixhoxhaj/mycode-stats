#!/usr/bin/env python3
"""Builds every app icon from the brand mark (design: Brand page, "On each platform").

  macOS    icon.icns       rounded square, blue gradient, soft shadow
  Windows  icon.ico, Square*Logo.png, StoreLogo.png   no plate, the mark in a gradient
  Linux    icon.png, 32x32.png, 128x128*.png          Adwaita style, with a base edge
  Tray     tray.alpha      32x32 alpha mask; the app tints it per platform

Needs rsvg-convert (brew install librsvg), Pillow and, for .icns, macOS iconutil.
Run from the repo root: python3 scripts/make-icons.py
"""
import io
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

OUT = Path("src-tauri/icons")

# The mark on its 64-unit grid: a token (a coin) with three rising bars cut out of it.
BARS = [(18.75, 34, 10), (28.5, 27, 17), (38.25, 20, 24)]  # x, top, height; 7 wide, rounded, centred


def mark(fill: str, uid: str = "m") -> str:
    cut = "".join(f'<rect x="{x}" y="{y}" width="7" height="{h}" rx="3.5" fill="#000"/>' for x, y, h in BARS)
    return (
        f'<mask id="{uid}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">'
        f'<rect width="64" height="64" fill="#fff"/>{cut}</mask>'
        f'<circle cx="32" cy="32" r="26" fill="{fill}" mask="url(#{uid})"/>'
    )

GRAD = '<linearGradient id="plate" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b8cff"/><stop offset="1" stop-color="#0058c9"/></linearGradient>'

# macOS: 1024 canvas, 824 body (Apple's grid), corner radius 22.5 %, mark at 72 % of the body.
MAC = f'''<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs>{GRAD}
<filter id="sh" x="-20%" y="-20%" width="140%" height="140%">
  <feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#003d82" flood-opacity="0.30"/>
</filter></defs>
<rect x="100" y="100" width="824" height="824" rx="185.4" fill="url(#plate)" filter="url(#sh)"/>
<rect x="101.5" y="101.5" width="821" height="821" rx="184" fill="none" stroke="#000" stroke-opacity="0.12" stroke-width="3"/>
<path d="M190 102 H834" stroke="#fff" stroke-opacity="0.35" stroke-width="3" stroke-linecap="round"/>
<g transform="translate(215.5 215.5) scale(9.265)">{mark("#fff")}</g>
</svg>'''

# Windows 11: no plate, the coin in a diagonal gradient (light enough for a dark taskbar).
WIN = f'''<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="4 4 56 56">
<defs><linearGradient id="wg" gradientUnits="userSpaceOnUse" x1="8" y1="8" x2="56" y2="56">
<stop offset="0" stop-color="#4fa3ff"/><stop offset="1" stop-color="#0a66d9"/></linearGradient></defs>
{mark("url(#wg)")}</svg>'''

# GNOME: a blue face over a darker base edge (Adwaita style), on an 88-unit canvas.
GNOME = f'''<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 88 88">
<rect x="4" y="8" width="80" height="78" rx="16" fill="#003d82"/>
<rect x="4" y="4" width="80" height="76" rx="16" fill="#147af5"/>
<path d="M18 4.5 H70" stroke="#fff" stroke-opacity="0.25" stroke-width="1" stroke-linecap="round"/>
<g transform="translate(14 12) scale(0.9375)">{mark("#fff")}</g></svg>'''

# Menu bar / tray glyph: the same coin, drawn at 32 px (16 pt) with a hair more room.
TRAY = f'''<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="3 3 58 58">
{mark("#000")}</svg>'''


def render(svg: str, size: int) -> Image.Image:
    png = subprocess.run(
        ["rsvg-convert", "-w", str(size), "-h", str(size), "-f", "png"],
        input=svg.encode(), capture_output=True, check=True,
    ).stdout
    return Image.open(io.BytesIO(png)).convert("RGBA")


def save(svg: str, size: int, path: Path) -> None:
    render(svg, size).save(path)


def main() -> None:
    # macOS .icns
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "icon.iconset"
        iconset.mkdir()
        for s in (16, 32, 128, 256, 512):
            save(MAC, s, iconset / f"icon_{s}x{s}.png")
            save(MAC, s * 2, iconset / f"icon_{s}x{s}@2x.png")
        if shutil.which("iconutil"):
            subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(OUT / "icon.icns")], check=True)
        else:
            print("iconutil not found (macOS only): icon.icns not rebuilt")

    # Windows .ico, each size rendered on its own so small sizes stay sharp.
    sizes = [16, 20, 24, 32, 40, 48, 64, 256]
    imgs = [render(WIN, s) for s in sizes]
    imgs[-1].save(OUT / "icon.ico", format="ICO", sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
    for name, s in [("Square30x30Logo", 30), ("Square44x44Logo", 44), ("Square71x71Logo", 71),
                    ("Square89x89Logo", 89), ("Square107x107Logo", 107), ("Square142x142Logo", 142),
                    ("Square150x150Logo", 150), ("Square284x284Logo", 284), ("Square310x310Logo", 310),
                    ("StoreLogo", 50)]:
        save(WIN, s, OUT / f"{name}.png")

    # Linux (and the default window icon)
    for name, s in [("icon", 512), ("32x32", 32), ("64x64", 64), ("128x128", 128), ("128x128@2x", 256)]:
        save(GNOME, s, OUT / f"{name}.png")

    # Tray: alpha only.
    (OUT / "tray.alpha").write_bytes(render(TRAY, 32).getchannel("A").tobytes())
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
