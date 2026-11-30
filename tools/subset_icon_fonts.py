#!/usr/bin/env python3
"""יוצר את גופני האייקונים הקטנים שבתוך החבילה (src/fonts) מהגופנים המלאים (tools/full-fonts),
כך שיכילו רק את הגליפים שמופיעים ב-src/icons.js.

שימוש (מתיקיית שורש המאגר):  python3 tools/subset_icon_fonts.py
דרישות: pip install fonttools

חשוב: טוענים עם recalcBBoxes=False ומשחזרים את head.flags המקוריים. בגופני Fluent המקוריים ה-xMin בכותרת
הגליף (0) שונה מהקואורדינטות בפועל (50), וחישוב מחדש שלו היה מזיז את כל הגליפים אופקית.
"""
import os, re, sys
from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FULL = os.path.join(ROOT, 'tools', 'full-fonts')
OUT = os.path.join(ROOT, 'src', 'fonts')

ic = open(os.path.join(ROOT, 'src', 'icons.js'), encoding='utf-8').read()
i1 = ic.index('const FLUENT_ICON_GLYPHS'); i2 = ic.index('const OTZARIA_ICON_GLYPHS'); i3 = ic.index('});', i2)
def cps(part): return sorted({int(x, 16) for x in re.findall(r'0x([0-9A-Fa-f]{3,6})', part)})
fluent, otzaria = cps(ic[i1:i2]), cps(ic[i2:i3])

for fn, lst in [('FluentSystemIcons-Regular.ttf', fluent), ('FluentSystemIcons-Filled.ttf', fluent), ('otzaria_icons.otf', otzaria)]:
    src = os.path.join(FULL, fn)
    orig = TTFont(src, recalcBBoxes=False)
    font = TTFont(src, recalcBBoxes=False)
    missing = [hex(c) for c in lst if c not in orig.getBestCmap()]
    if missing:
        sys.exit(f'{fn}: קודים שאינם קיימים בגופן המלא: {missing}')
    o = subset.Options()
    o.layout_features = []; o.name_IDs = ['*']; o.name_languages = ['*']; o.notdef_outline = True
    o.glyph_names = True; o.hinting = True; o.legacy_kern = False; o.recalc_bounds = False
    o.drop_tables += ['DSIG']
    s = subset.Subsetter(o); s.populate(unicodes=lst); s.subset(font)
    font['head'].flags = orig['head'].flags
    font.recalcBBoxes = False
    font.save(os.path.join(OUT, fn))
    print(fn, os.path.getsize(os.path.join(OUT, fn)), 'bytes,', len(lst), 'glyphs')
