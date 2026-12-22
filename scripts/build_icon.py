"""Generate the Windows launcher icon and the web page icons without external image dependencies.

Run with --web to print the page icons for ICONS in program/server.py.
"""

from base64 import b64encode
from pathlib import Path
import struct
import sys
import zlib


ROOT = Path(__file__).resolve().parent
SIZES = (16, 24, 32, 48, 64, 128, 256)


def rounded(x, y, left, top, right, bottom, radius):
    near_x = min(max(x, left + radius), right - radius)
    near_y = min(max(y, top + radius), bottom - radius)
    return (x - near_x) ** 2 + (y - near_y) ** 2 <= radius ** 2


def color_at(x, y):
    if not rounded(x, y, 0.055, 0.055, 0.945, 0.945, 0.2):
        return (0, 0, 0, 0)
    gold = (239, 180, 77, 255)
    navy = (22, 38, 55, 255)
    if rounded(x, y, 0.265, 0.205, 0.735, 0.795, 0.04):
        if 0.305 <= x <= 0.695 and 0.245 <= y <= 0.755:
            if (0.365 <= x <= 0.405 or 0.485 <= x <= 0.525 or 0.605 <= x <= 0.645):
                return navy
            return gold
        return navy
    return gold


# The logo in the page header: the path in panelbook.html on its 24 unit grid.
BOLT = ((14.6, 1), (3, 14), (10, 14), (9, 23), (21, 9.5), (13, 9.5))


def logo(x, y, rounding, size):
    if rounding and not rounded(x, y, 0, 0, 1, 1, rounding):
        return (0, 0, 0, 0)
    x, y = (x - 0.5) * 24 / size + 12, (y - 0.5) * 24 / size + 12
    inside = False
    for (ax, ay), (bx, by) in zip(BOLT, BOLT[1:] + BOLT[:1]):
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return (35, 32, 53, 255) if inside else (187, 245, 205, 255)


def tab_icon(x, y):
    return logo(x, y, 0.28, 0.92)


def touch_icon(x, y):
    # Phones round the corners themselves.
    return logo(x, y, 0, 0.74)


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def image(size, color_at=color_at):
    rows = bytearray()
    samples = 4
    for py in range(size):
        rows.append(0)
        for px in range(size):
            colors = [color_at((px + (sx + 0.5) / samples) / size,
                               (py + (sy + 0.5) / samples) / size)
                      for sy in range(samples) for sx in range(samples)]
            alpha = sum(c[3] for c in colors) / len(colors)
            if alpha:
                rgb = [round(sum(c[channel] * c[3] for c in colors) / (alpha * len(colors)))
                       for channel in range(3)]
            else:
                rgb = [0, 0, 0]
            rows.extend((*rgb, round(alpha)))
    return (b"\x89PNG\r\n\x1a\n" +
            chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b""))


def main():
    pictures = [image(size) for size in SIZES]
    offset = 6 + 16 * len(pictures)
    entries = bytearray()
    for size, picture in zip(SIZES, pictures):
        entries.extend(struct.pack("<BBBBHHII", size if size < 256 else 0,
                                   size if size < 256 else 0, 0, 0, 1, 32,
                                   len(picture), offset))
        offset += len(picture)
    (ROOT / "panelbook.ico").write_bytes(struct.pack("<HHH", 0, 1, len(pictures)) +
                                          entries + b"".join(pictures))
    (ROOT / "panelbook-preview.png").write_bytes(pictures[-1])


if __name__ == "__main__":
    if "--web" in sys.argv:
        for picture in (image(64, tab_icon), image(180, touch_icon)):
            print(b64encode(picture).decode())
    else:
        main()
