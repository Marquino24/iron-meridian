#!/usr/bin/env python3
"""App icons and iOS launch screens (step 15), drawn from the same shapes as
the original 512 px icon: a gold diamond, a darker inner diamond and the
meridian bar, on the dark background.

  python3 tools/build-icons.py

Writes assets/icons/:
  icon-<size>.png          "any" icons, 32–512 px (favicon, Android, desktop)
  maskable-<size>.png      Android adaptive icons: the art inside the 80 % safe circle
  apple-touch-icon.png     180 px (iOS Home Screen)
  splash-<w>x<h>.png       iOS launch screens (installed web app), portrait
Drawn at 4x and scaled down, so small sizes stay sharp.
"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / 'assets' / 'icons'
BG = (13, 17, 23)
GOLD = (255, 181, 71)
INNER = (171, 124, 54)
BAR_ON_GOLD = (133, 98, 46)
BAR_ON_INNER = (91, 70, 38)


def art(draw, cx, cy, r):
    """The emblem centered at (cx, cy); r = half the outer diamond's diagonal."""
    def diamond(rr, fill):
        draw.polygon([(cx, cy - rr), (cx + rr, cy), (cx, cy + rr), (cx - rr, cy)], fill=fill)
    diamond(r, GOLD)
    ri = r * 102 / 184
    diamond(ri, INNER)
    h = r * 7.5 / 184
    # The bar: dark across the gold, darker across the inner diamond.
    draw.rounded_rectangle([cx - r, cy - h, cx + r, cy + h], radius=h, fill=BAR_ON_GOLD)
    draw.rectangle([cx - ri + h, cy - h, cx + ri - h, cy + h], fill=BAR_ON_INNER)


def emblem(size, scale):
    """A square icon; scale = the outer diamond's half-diagonal as a share of the size."""
    S = size * 4
    im = Image.new('RGB', (S, S), BG)
    art(ImageDraw.Draw(im), S / 2, S / 2, S * scale)
    return im.resize((size, size), Image.LANCZOS)


def splash(w, h):
    S = 2
    im = Image.new('RGB', (w * S, h * S), BG)
    r = min(w, h) * S * 0.16
    art(ImageDraw.Draw(im), w * S / 2, h * S * 0.46, r)
    return im.resize((w, h), Image.LANCZOS)


ANY = [32, 48, 72, 96, 128, 144, 152, 167, 180, 192, 256, 384, 512]
MASKABLE = [192, 512]
# iPhone and iPad portrait screens (CSS size × pixel ratio).
SPLASH = [(750, 1334), (828, 1792), (1170, 2532), (1179, 2556), (1284, 2778), (1290, 2796), (1620, 2160), (1668, 2388), (2048, 2732)]

if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    for s in ANY:
        emblem(s, 184 / 512).save(OUT / f'icon-{s}.png', optimize=True)
    for s in MASKABLE:
        # Android crops to a circle (or squircle) of 80 % of the width: keep the tips inside it.
        emblem(s, 0.30).save(OUT / f'maskable-{s}.png', optimize=True)
    emblem(180, 0.33).save(OUT / 'apple-touch-icon.png', optimize=True)
    for w, h in SPLASH:
        splash(w, h).save(OUT / f'splash-{w}x{h}.png', optimize=True)
    total = sum(p.stat().st_size for p in OUT.glob('*.png'))
    print(f'{len(list(OUT.glob("*.png")))} images, {total / 1024:.0f} KB in {OUT}')
