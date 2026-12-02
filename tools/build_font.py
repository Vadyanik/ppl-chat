"""Builds a web font (woff2) from Minecraft's bitmap font textures.

usage: python3 build_font.py <extracted client jar root> <out.woff2>
Needs fontTools, Pillow and brotli.
"""
import json
import sys
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image

root = Path(sys.argv[1])
out = sys.argv[2]
PX = 128  # font units per Minecraft pixel; 8 px = 1 em


def tex(ident):
    ns, path = ident.split(":", 1)
    return root / "assets" / ns / "textures" / path


providers = json.loads((root / "assets/minecraft/font/include/default.json").read_text())["providers"]
glyphs = {}  # codepoint -> (advance, rects)

for p in providers:
    if p.get("type") != "bitmap":
        continue
    img = Image.open(tex(p["file"])).convert("RGBA")
    rows = p["chars"]
    cols = max(len(r) for r in rows)
    cw = img.width // cols
    ch = img.height // len(rows)
    height = p.get("height", 8)
    ascent = p["ascent"]
    scale = height / ch
    for ry, row in enumerate(rows):
        for rx, c in enumerate(row):
            cp = ord(c)
            if cp == 0 or cp in glyphs:
                continue
            ox, oy = rx * cw, ry * ch
            px = img.load()
            right = -1
            for x in range(cw):
                for y in range(ch):
                    if px[ox + x, oy + y][3] > 0:
                        right = max(right, x)
            if right < 0:
                continue
            rects = []
            for y in range(ch):
                x = 0
                while x < cw:
                    if px[ox + x, oy + y][3] > 0:
                        x0 = x
                        while x < cw and px[ox + x, oy + y][3] > 0:
                            x += 1
                        rects.append((x0, y, x, y + 1))
                    else:
                        x += 1
            adv = int(round((right + 1) * scale)) + 1
            glyphs[cp] = (adv, rects, scale, ascent)

names = [".notdef", "space"]
cmap = {32: "space"}
advances = {".notdef": (5 * PX, 0), "space": (4 * PX, 0)}
outlines = {}

pen = TTGlyphPen(None)
for x0, y0, x1, y1 in [(0, -1, 5, 0), (0, 6, 5, 7), (0, -1, 1, 7), (4, -1, 5, 7)]:
    pen.moveTo((x0 * PX, y0 * PX)); pen.lineTo((x0 * PX, y1 * PX)); pen.lineTo((x1 * PX, y1 * PX)); pen.lineTo((x1 * PX, y0 * PX)); pen.closePath()
outlines[".notdef"] = pen.glyph()
outlines["space"] = TTGlyphPen(None).glyph()

for cp, (adv, rects, scale, ascent) in sorted(glyphs.items()):
    name = "uni%04X" % cp if cp <= 0xFFFF else "u%06X" % cp
    pen = TTGlyphPen(None)
    for x0, y0, x1, y1 in rects:
        X0, X1 = round(x0 * scale * PX), round(x1 * scale * PX)
        Ytop = round((ascent - y0 * scale) * PX)
        Ybot = round((ascent - y1 * scale) * PX)
        # clockwise for TrueType
        pen.moveTo((X0, Ybot)); pen.lineTo((X0, Ytop)); pen.lineTo((X1, Ytop)); pen.lineTo((X1, Ybot)); pen.closePath()
    outlines[name] = pen.glyph()
    advances[name] = (adv * PX, 0)
    names.append(name)
    cmap[cp] = name

fb = FontBuilder(8 * PX, isTTF=True)
fb.setupGlyphOrder(names)
fb.setupCharacterMap(cmap)
fb.setupGlyf(outlines)
fb.setupHorizontalMetrics(advances)
fb.setupHorizontalHeader(ascent=8 * PX, descent=-1 * PX)
fb.setupNameTable({"familyName": "MinecraftWeb", "styleName": "Regular"})
fb.setupOS2(sTypoAscender=8 * PX, sTypoDescender=-1 * PX, usWinAscent=8 * PX, usWinDescent=1 * PX, sTypoLineGap=0)
fb.setupPost()
fb.font.flavor = "woff2"
fb.save(out)
print("glyphs:", len(names))
