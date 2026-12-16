#!/usr/bin/env python3
"""Builds every app icon from the brand mark (design: Brand page, "On each platform").

  macOS    icon.icns       rounded square, blue gradient, soft shadow
  Windows  icon.ico, Square*Logo.png, StoreLogo.png   no plate, the mark in a gradient
  Linux    icon.png, 32x32.png, 128x128*.png          Adwaita style, with a base edge
  iOS      icons/ios/*                                full-bleed square (iOS adds the corners)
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

# The mark on its 64-unit grid: a prompt chevron and three rising bars.
def mark(fill: str, stroke_w: float = 6, bar_w: float = 6) -> str:
    d = (bar_w - 6) / 2
    bars = [(30.5, 36, 10), (39.5, 29, 17), (48.5, 18, 28)]
    rects = "".join(
        f'<rect x="{x - d}" y="{y - d}" width="{bar_w}" height="{h + 2 * d}" rx="{bar_w / 2}" fill="{fill}"/>'
        for x, y, h in bars
    )
    return (
        f'<path d="M12.5 21L23.5 32L12.5 43" fill="none" stroke="{fill}" stroke-width="{stroke_w}" '
        f'stroke-linecap="round" stroke-linejoin="round"/>{rects}'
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

# iOS: opaque, full bleed; the system rounds the corners.
IOS = f'''<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs>{GRAD}</defs><rect width="1024" height="1024" fill="url(#plate)"/>
<g transform="translate(143.4 143.4) scale(11.52)">{mark("#fff")}</g></svg>'''

# Windows 11: no plate, the mark in a diagonal gradient, slightly heavier strokes.
WIN = f'''<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="6 6 52 52">
<defs><linearGradient id="wg" gradientUnits="userSpaceOnUse" x1="9" y1="14" x2="55" y2="50">
<stop offset="0" stop-color="#3b91ff"/><stop offset="1" stop-color="#0055b3"/></linearGradient></defs>
{mark("url(#wg)", 7, 7)}</svg>'''

# GNOME: a blue face over a darker base edge (Adwaita style), on an 88-unit canvas.
GNOME = f'''<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 88 88">
<rect x="4" y="8" width="80" height="78" rx="16" fill="#003d82"/>
<rect x="4" y="4" width="80" height="76" rx="16" fill="#147af5"/>
<path d="M18 4.5 H70" stroke="#fff" stroke-opacity="0.25" stroke-width="1" stroke-linecap="round"/>
<g transform="translate(14 12) scale(0.9375)">{mark("#fff")}</g></svg>'''

# Menu bar / tray glyph, 16 pt grid, drawn at 32 px.
TRAY = '''<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 16 16">
<path d="M2.2 4.4L5.4 8L2.2 11.6" fill="none" stroke="#000" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="7.6" y="9.4" width="1.9" height="3.2" rx="0.95"/><rect x="10.4" y="7" width="1.9" height="5.6" rx="0.95"/>
<rect x="13.2" y="3.4" width="1.9" height="9.2" rx="0.95"/></svg>'''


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

    # iOS: same names and sizes as already there, opaque.
    for p in sorted((OUT / "ios").glob("*.png")):
        w = Image.open(p).width
        render(IOS, w).convert("RGB").save(p)

    # Tray: alpha only.
    (OUT / "tray.alpha").write_bytes(render(TRAY, 32).getchannel("A").tobytes())
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
