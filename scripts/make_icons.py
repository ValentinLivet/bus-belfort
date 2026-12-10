"""Dessine l'icône de l'appli (un bus blanc sur fond bleu) en PNG, sans aucune bibliothèque.

Pourquoi sans Pillow : éviter une dépendance pour 3 images. On calcule la couleur de chaque
pixel à la main puis on écrit le format PNG (zlib + struct, bibliothèque standard).
Utilisation : py -3.12 scripts/make_icons.py  -> docs/icons/icon-192.png, icon-512.png, apple-touch-icon.png
"""

import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "docs" / "icons"

BG = (46, 74, 98)        # ardoise (couleur principale de l'appli)
WHITE = (255, 255, 255)
YELLOW = (244, 197, 66)  # phares
BLUE = (232, 199, 122)   # sable (couleur d'accent)

# Formes en coordonnées 0..1 (le centre de l'image est 0.5, 0.5), dessinées dans l'ordre.
# Tout tient dans le cercle central de rayon 0.4 : Android peut découper l'icône en rond.
SHAPES = [
    ("rect", (0.31, 0.66, 0.39, 0.80, 0.025), WHITE),   # roue gauche
    ("rect", (0.61, 0.66, 0.69, 0.80, 0.025), WHITE),   # roue droite
    ("rect", (0.27, 0.20, 0.73, 0.74, 0.07), WHITE),    # carrosserie
    ("rect", (0.37, 0.235, 0.63, 0.285, 0.015), BLUE),  # girouette (panneau de ligne)
    ("rect", (0.32, 0.31, 0.68, 0.52, 0.03), BG),       # pare-brise
    ("circle", (0.355, 0.625, 0.035), YELLOW),          # phare gauche
    ("circle", (0.645, 0.625, 0.035), YELLOW),          # phare droit
]


def inside(shape, x, y):
    kind, p, _ = shape
    if kind == "circle":
        cx, cy, r = p
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
    x1, y1, x2, y2, r = p  # rectangle aux coins arrondis
    if not (x1 <= x <= x2 and y1 <= y <= y2):
        return False
    dx = max(x1 + r - x, 0, x - (x2 - r))
    dy = max(y1 + r - y, 0, y - (y2 - r))
    return dx * dx + dy * dy <= r * r


def color_at(x, y):
    color = BG
    for shape in SHAPES:
        if inside(shape, x, y):
            color = shape[2]
    return color


def render(size, samples=3):
    """Anticrénelage : on moyenne samples x samples points par pixel pour des bords lisses."""
    rows = []
    for py in range(size):
        row = bytearray([0])  # octet de filtre PNG
        for px in range(size):
            r = g = b = 0
            for sy in range(samples):
                for sx in range(samples):
                    c = color_at((px + (sx + 0.5) / samples) / size, (py + (sy + 0.5) / samples) / size)
                    r += c[0]; g += c[1]; b += c[2]
            n = samples * samples
            row += bytes((r // n, g // n, b // n))
        rows.append(bytes(row))
    return b"".join(rows)


def write_png(path, size):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)  # 8 bits, RGB
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + \
        chunk(b"IDAT", zlib.compress(render(size), 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)
    print(f"{path.name} ({size}x{size}, {len(png)} octets)")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    write_png(OUT / "icon-192.png", 192)
    write_png(OUT / "icon-512.png", 512)
    write_png(OUT / "apple-touch-icon.png", 180)
