#!/usr/bin/env python3
"""Pixel-diff two PNGs: tools/imgdiff.py a.png b.png  -> differing px %, max diff."""
import sys
from PIL import Image, ImageChops

a = Image.open(sys.argv[1]).convert("RGB")
b = Image.open(sys.argv[2]).convert("RGB")
if a.size != b.size:
    print("size differs:", a.size, b.size)
diff = ImageChops.difference(a, b)
px = list(diff.getdata())
bad = sum(1 for p in px if p[0] + p[1] + p[2] > 12)
mx = max(max(p) for p in px)
print(f"{sys.argv[1]} vs {sys.argv[2]}: {100.0 * bad / len(px):.3f}% px differ (>4/255), max {mx}")
