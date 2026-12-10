"""Dessine le logo de l'appli « Pile Poil » en PNG (et en SVG), sans aucune bibliothèque.

Le logo : un grand P dont la boucle est une horloge à midi pile (sable sur fond ardoise).
Pourquoi sans Pillow : éviter une dépendance pour quelques images. On calcule la couleur de chaque
pixel à la main puis on écrit le format PNG (zlib + struct, bibliothèque standard).
Utilisation : py -3.12 scripts/make_icons.py
  -> docs/icons/icon-192.png, icon-512.png (coins arrondis), icon-maskable-512.png (plein cadre, marge),
     apple-touch-icon.png (plein cadre, iOS arrondit lui-même), logo.svg (favicon et titre)
"""

import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "docs" / "icons"

SLATE = (46, 74, 98, 255)     # ardoise #2E4A62
SAND = (232, 199, 122, 255)   # sable #E8C77A
WHITE = (255, 255, 255, 255)
CLEAR = (0, 0, 0, 0)

# Géométrie de référence : une tuile de 160 unités (validée dans la conversation sur le nom)
TILE = 160
STEM = (44, 28, 64, 132, 10)          # jambage : x1, y1, x2, y2, rayon des coins
RING = (92, 64, 28, 15)               # anneau : centre x, y, rayon, épaisseur
HAND_LONG = ((92, 64), (92, 48), 5)   # aiguille longue (blanche) : départ, bout, largeur
HAND_SHORT = ((92, 64), (92, 54), 5)  # aiguille courte (sable)
DOT = (92, 64, 4.5)                   # point central
TICKS = [(92, 47), (109, 64), (92, 81)]  # repères 12, 3 et 6 h
TICK_R = 2.2
CORNER = 34                           # arrondi du fond (versions à coins arrondis)


def in_round_rect(x, y, x1, y1, x2, y2, r):
    if not (x1 <= x <= x2 and y1 <= y <= y2):
        return False
    dx = max(x1 + r - x, 0, x - (x2 - r))
    dy = max(y1 + r - y, 0, y - (y2 - r))
    return dx * dx + dy * dy <= r * r


def in_segment(x, y, a, b, width):
    """Trait aux bouts arrondis de a à b."""
    (ax, ay), (bx, by) = a, b
    vx, vy = bx - ax, by - ay
    t = max(0, min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)))
    return math.hypot(x - ax - t * vx, y - ay - t * vy) <= width / 2


def logo_color(x, y):
    """Couleur du logo au point (x, y), en unités de la tuile (0..160)."""
    color = SLATE
    if in_round_rect(x, y, *STEM):
        color = SAND
    cx, cy, r, w = RING
    if abs(math.hypot(x - cx, y - cy) - r) <= w / 2:
        color = SAND
    if any(math.hypot(x - tx, y - ty) <= TICK_R for tx, ty in TICKS):
        color = WHITE
    if in_segment(x, y, *HAND_LONG):
        color = WHITE
    if in_segment(x, y, *HAND_SHORT):
        color = SAND
    if math.hypot(x - DOT[0], y - DOT[1]) <= DOT[2]:
        color = WHITE
    return color


def render(size, rounded, scale, samples=4):
    """rounded : coins du fond arrondis (transparents autour).
    scale < 1 : dessin réduit autour du centre, le fond reste plein cadre (icônes "maskable").
    Anticrénelage : on moyenne samples x samples points par pixel."""
    rows = []
    n = samples * samples
    for py in range(size):
        row = bytearray([0])  # octet de filtre PNG
        for px in range(size):
            r = g = b = a = 0
            for sy in range(samples):
                for sx in range(samples):
                    u = (px + (sx + 0.5) / samples) / size * TILE
                    v = (py + (sy + 0.5) / samples) / size * TILE
                    if rounded and not in_round_rect(u, v, 0, 0, TILE, TILE, CORNER):
                        c = CLEAR
                    else:
                        c = logo_color((u - TILE / 2) / scale + TILE / 2, (v - TILE / 2) / scale + TILE / 2)
                    r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]
            row += bytes((r // a, g // a, b // a, a // n) if a else (0, 0, 0, 0))
        rows.append(bytes(row))
    return b"".join(rows)


def write_png(name, size, rounded=False, scale=1.0):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8 bits, RGBA
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + \
        chunk(b"IDAT", zlib.compress(render(size, rounded, scale), 9)) + chunk(b"IEND", b"")
    (OUT / name).write_bytes(png)
    print(f"{name} ({size}x{size}, {len(png)} octets)")


def write_svg():
    (hx, hy), (lx, ly), _ = HAND_LONG
    _, (sx, sy), _ = HAND_SHORT
    ticks = "".join(f'<circle cx="{x}" cy="{y}" r="{TICK_R}" fill="#fff"/>' for x, y in TICKS)
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {TILE} {TILE}">
<rect width="{TILE}" height="{TILE}" rx="{CORNER}" fill="#2E4A62"/>
<rect x="{STEM[0]}" y="{STEM[1]}" width="{STEM[2] - STEM[0]}" height="{STEM[3] - STEM[1]}" rx="{STEM[4]}" fill="#E8C77A"/>
<circle cx="{RING[0]}" cy="{RING[1]}" r="{RING[2]}" fill="none" stroke="#E8C77A" stroke-width="{RING[3]}"/>
{ticks}
<g stroke-linecap="round" stroke-width="5">
<line x1="{hx}" y1="{hy}" x2="{lx}" y2="{ly}" stroke="#fff"/>
<line x1="{hx}" y1="{hy}" x2="{sx}" y2="{sy}" stroke="#E8C77A"/>
</g>
<circle cx="{DOT[0]}" cy="{DOT[1]}" r="{DOT[2]}" fill="#fff"/>
</svg>
"""
    (OUT / "logo.svg").write_text(svg, encoding="utf-8")
    print("logo.svg")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    write_png("icon-192.png", 192, rounded=True)
    write_png("icon-512.png", 512, rounded=True)
    # Android peut découper l'icône en rond : le dessin doit tenir dans le cercle central (~80 %)
    write_png("icon-maskable-512.png", 512, scale=0.85)
    write_png("apple-touch-icon.png", 180)
    write_svg()
