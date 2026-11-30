#!/usr/bin/env python3
"""בודק שכל קוד שמופיע ב-src/icons.js קיים בגופני האייקונים שבחבילה (src/fonts).
הרצה מתיקיית שורש המאגר: python3 tests/check_icon_fonts.py   (דורש: pip install fonttools)"""
import os, re, sys
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ic = open(os.path.join(ROOT, 'src', 'icons.js'), encoding='utf-8').read()
i1 = ic.index('const FLUENT_ICON_GLYPHS'); i2 = ic.index('const OTZARIA_ICON_GLYPHS'); i3 = ic.index('});', i2)
def cps(part): return sorted({int(x, 16) for x in re.findall(r'0x([0-9A-Fa-f]{3,6})', part)})
checks = [('FluentSystemIcons-Regular.ttf', cps(ic[i1:i2])), ('FluentSystemIcons-Filled.ttf', cps(ic[i1:i2])), ('otzaria_icons.otf', cps(ic[i2:i3]))]
bad = 0
for fn, lst in checks:
    cmap = TTFont(os.path.join(ROOT, 'src', 'fonts', fn)).getBestCmap()
    missing = [hex(c) for c in lst if c not in cmap]
    if missing:
        bad += 1
        print(f'✗ {fn}: חסרים בגופן {missing}')
    else:
        print(f'✓ {fn}: כל {len(lst)} הקודים קיימים')
sys.exit(1 if bad else 0)
