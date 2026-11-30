/*
 * DocxExport - exports paginated .print-page elements to a real, text-based .docx
 * "Exact" mode: every visual line the browser produced becomes one Word paragraph with an
 * exact line height; justified spaces are reproduced as explicit per-space character spacing,
 * so Word does not depend on its own line breaking / justification.
 * Requires: JSZip (global), pages laid out in the DOM (RTL Hebrew, CSS multi-column).
 */
(function (g) {
  const TW = 15;                       // 1 CSS px = 15 twips
  const tw = (px) => Math.round(px * TW);
  // XML 1.0 forbids most control characters (they would make Word report a corrupt file)
  const xmlSafe = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  const esc = (s) => xmlSafe(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
  const BASE = { color: null };   // text colour of the page being exported (set in analysePage)
  const isHeb = (c) => /[\u0590-\u05FF\uFB1D-\uFB4F]/.test(c);
  // combining marks (niqqud, cantillation, Latin accents...) and invisible format characters (ZWJ, LRM, RLM, ...)
  // have no box of their own: they stay attached to the previous character
  const isMark = (c) => /[\p{M}\p{Cf}]/u.test(c);
  const isSpace = (c) => c === ' ' || c === '\u00a0' || c === '\n' || c === '\t';

  let _cv;
  // רוחב הרווח הטבעי לפי גופן+משקל+גודל: נמדד פעם אחת לכל עבודת ייצוא (ולא מחדש לכל רווח גלוי). המטמון מתאפס
  // בתחילת כל build/buildEditable, כך שהחלפת גופן/bytes בין ייצואים לא משאירה ערך ישן.
  const _spaceCache = new Map();
  function naturalSpace(font) {
    let w = _spaceCache.get(font);
    if (w === undefined) {
      _cv = _cv || document.createElement('canvas').getContext('2d');
      _cv.font = font;
      w = _cv.measureText(' ').width;
      _spaceCache.set(font, w);
    }
    return w;
  }
  // ---- Unicode Bidirectional Algorithm (UAX #9) for ONE paragraph with an RTL base direction ----------------------------
  // Chrome lays the text out with this algorithm; Word decides where each bracket / punctuation mark goes from the run
  // direction we write, so every run must carry the direction the algorithm gives that character (level 1 = RTL).
  const RTL_LETTER = /[\u0590-\u05FF\uFB1D-\uFB4F\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
  const BR_OPEN = '([{\u2045\u207D\u208D\u2308\u230A\u2329\u2768\u276A\u276C\u276E\u2770\u2772\u2774\u27E6\u27E8\u27EA\u2983\u2985\u3008\u300A\u300C\u300E\u3010\u3014\u3016\uFF08\uFF3B\uFF5B';
  const BR_CLOSE = ')]}\u2046\u207E\u208E\u2309\u230B\u232A\u2769\u276B\u276D\u276F\u2771\u2773\u2775\u27E7\u27E9\u27EB\u2984\u2986\u3009\u300B\u300D\u300F\u3011\u3015\u3017\uFF09\uFF3D\uFF5D';
  function bidiClass(c) {                       // R, L, EN (digit), ES, ET, CS, N (neutral)
    if (RTL_LETTER.test(c) && /\p{L}|[\u05BE\u05C0\u05C3\u05C6\u05F3\u05F4]/u.test(c)) return 'R';
    if (/\p{L}/u.test(c)) return 'L';
    if (/\p{Nd}/u.test(c)) return 'EN';
    if (c === '+' || c === '-' || c === '\u2212') return 'ES';
    if (/[#$%\u00A2-\u00A5\u00B0\u00B1\u2030-\u2034\u20A0-\u20CF\u066A]/.test(c)) return 'ET';
    if (/[,./:\u00A0\u060C\u2044]/.test(c)) return 'CS';
    return 'N';
  }
  function resolveLevels(chars) {               // chars: array of single characters, in logical order -> levels (1 or 2)
    const n = chars.length;
    const t = chars.map(bidiClass);
    const orig = chars.slice();
    // W4: a single separator between two numbers joins them
    for (let i = 1; i < n - 1; i++) {
      if (t[i - 1] === 'EN' && t[i + 1] === 'EN' && (t[i] === 'ES' || t[i] === 'CS')) t[i] = 'EN';
    }
    // W5: terminators next to a number become part of it
    for (let i = 0; i < n; i++) {
      if (t[i] !== 'ET') continue;
      let j = i; while (j < n && t[j] === 'ET') j++;
      if ((i > 0 && t[i - 1] === 'EN') || (j < n && t[j] === 'EN')) for (let k = i; k < j; k++) t[k] = 'EN';
      i = j - 1;
    }
    // W6: what is left of separators / terminators is neutral
    for (let i = 0; i < n; i++) if (t[i] === 'ES' || t[i] === 'ET' || t[i] === 'CS') t[i] = 'N';
    // W7: a number after L letters is L (sos = R)
    let last = 'R';
    for (let i = 0; i < n; i++) {
      if (t[i] === 'R' || t[i] === 'L') last = t[i];
      else if (t[i] === 'EN' && last === 'L') t[i] = 'L';
    }
    const strongOf = (x) => (x === 'L' ? 'L' : (x === 'R' || x === 'EN') ? 'R' : null);   // numbers count as R for neutrals
    // N0: paired brackets take the direction of what they enclose (BD16)
    const pairs = []; const stack = [];
    for (let i = 0; i < n; i++) {
      if (t[i] !== 'N') continue;
      const oi = BR_OPEN.indexOf(orig[i]);
      if (oi >= 0) { if (stack.length < 63) stack.push({ i, close: BR_CLOSE[oi] }); else break; continue; }
      const ci = BR_CLOSE.indexOf(orig[i]);
      if (ci >= 0) {
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].close === orig[i]) { pairs.push([stack[k].i, i]); stack.length = k; break; }
        }
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    for (const [o, c] of pairs) {
      let foundE = false, foundO = false;
      for (let k = o + 1; k < c; k++) { const sk = strongOf(t[k]); if (sk === 'R') foundE = true; else if (sk === 'L') foundO = true; }
      let dir = null;
      if (foundE) dir = 'R';
      else if (foundO) {
        let ctx = 'R';
        for (let k = o - 1; k >= 0; k--) { const sk = strongOf(t[k]); if (sk) { ctx = sk; break; } }
        dir = ctx === 'L' ? 'L' : 'R';
      }
      if (dir) { t[o] = dir; t[c] = dir; }
    }
    // N1 / N2: remaining neutrals take the direction around them, otherwise the paragraph's (R)
    const res = t.slice();
    for (let i = 0; i < n; i++) {
      if (t[i] !== 'N') continue;
      let j = i; while (j < n && t[j] === 'N') j++;
      const before = i > 0 ? strongOf(res[i - 1]) : 'R';
      const after = j < n ? strongOf(t[j]) : 'R';
      const d = (before && before === after) ? before : 'R';
      for (let k = i; k < j; k++) res[k] = d;
      i = j - 1;
    }
    // I1 / I2 (base level 1): R -> 1; L and numbers -> 2
    return res.map(x => (x === 'R' ? 1 : 2));
  }
  function resolveDirections(chars) { return resolveLevels(chars).map(l => l === 1); }   // true = RTL run

  // The browser resolves bidi once per paragraph and only then breaks it into lines, so a bracket or a "?" at the end of
  // a line is decided by the text on BOTH sides, even when the other side is on the next line. Resolve over the whole block.
  function assignBlockDirections(lines) {
    const seq = [];
    for (const L of lines) for (const c of L.chars) if (!c.mark) seq.push(c);
    const dirs = resolveDirections(seq.map(c => c.ch));
    seq.forEach((c, i) => { c.rtl = dirs[i]; });
  }

  // ---- text-node walking -------------------------------------------------------------------
  function hexColor(c) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c || '');
    if (!m) return null;
    const al = m[4] == null ? 1 : parseFloat(m[4]);
    const mix = (v) => Math.round(255 - (255 - parseFloat(v)) * al).toString(16).padStart(2, '0');
    return (mix(m[1]) + mix(m[2]) + mix(m[3])).toUpperCase();
  }
  // text-decoration is not inherited in computed style, but it is painted over descendants
  function decoration(el, kind) {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      if ((getComputedStyle(e).textDecorationLine || '').includes(kind)) return true;
      if (e.classList && e.classList.contains('print-page')) break;
    }
    return false;
  }
  function fmtOf(el, baseColor) {
    const cs = getComputedStyle(el);
    let sup = false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      // trust the computed style, not the tag: e.g. footnote numbers are <sup> but rendered inline
      if (getComputedStyle(e).verticalAlign === 'super') { sup = true; break; }
      if (e.classList && e.classList.contains('print-page')) break;
    }
    return {
      bold: parseInt(cs.fontWeight, 10) >= 600,
      sizePx: parseFloat(cs.fontSize),
      sup,
      family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
      weight: cs.fontWeight,
      italic: cs.fontStyle === 'italic' || cs.fontStyle === 'oblique',
      sub: !sup && (() => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { if (getComputedStyle(e).verticalAlign === 'sub') return true; if (e.classList && e.classList.contains('print-page')) break; } return false; })(),
      underline: decoration(el, 'underline'),
      strike: decoration(el, 'line-through'),
      color: (hexColor(cs.color) && hexColor(cs.color) !== baseColor) ? hexColor(cs.color) : null,
    };
  }

  // returns array of char records {ch, mark, fmt, rect|null} for a block element
  function collectChars(block) {
    const out = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let n;
    while ((n = walker.nextNode())) {
      const el = n.parentElement;
      if (!el) continue;
      if (el.closest('table') && !(block.parentElement && block.parentElement.closest('table')) && !block.closest('td, th')) continue;      // table text is exported as a real table
      const fmt = fmtOf(el, BASE.color);
      const s = n.nodeValue;
      for (let i = 0; i < s.length;) {
        const cp = s.codePointAt(i);
        const ch = String.fromCodePoint(cp);
        const at = i; i += ch.length;
        if (isMark(ch)) { out.push({ ch, mark: true, fmt }); continue; }
        range.setStart(n, at); range.setEnd(n, at + ch.length);
        const rs = range.getClientRects();
        const r = rs.length ? rs[0] : null;
        out.push({ ch, mark: false, fmt, rect: r && (r.width > 0 || r.height > 0) ? r : null });
      }
    }
    return out;
  }

  // ---- layout analysis -------------------------------------------------------------------------
  // Turn the chars of one block into visual lines (per column).
  function linesOfBlock(block, geo) {
    const cs = getComputedStyle(block);
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
    const chars = collectChars(block);
    const lines = [];
    let cur = null;
    let pendingSpace = null;
    for (const c of chars) {
      if (c.mark) { if (cur) cur.chars.push(c); continue; }
      if (isSpace(c.ch)) {
        if (!c.rect || c.rect.width <= 0.01) continue;           // collapsed whitespace
        pendingSpace = c; continue;
      }
      if (!c.rect) { continue; }
      const r = c.rect;
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      const col = geo.colOf(cx);
      const newLine = !cur || col !== cur.col ||
        (!c.fmt.sup && cy > cur.refY + lh * 0.55);
      if (newLine) {
        cur = { col, chars: [], left: Infinity, right: -Infinity, ys: [], refY: cy, block, lh };
        lines.push(cur); pendingSpace = null;
      } else if (pendingSpace) {
        cur.chars.push(pendingSpace);
      }
      pendingSpace = null;
      cur.chars.push(c);
      cur.left = Math.min(cur.left, r.left); cur.right = Math.max(cur.right, r.right);
      if (!c.fmt.sup) { cur.ys.push(cy); cur.refY = Math.max(cur.refY, cy); }
    }
    for (const L of lines) {
      L.ys.sort((a, b) => a - b);
      const med = L.ys.length ? L.ys[L.ys.length >> 1] : L.refY;
      L.top = med - lh / 2;
    }
    return lines;
  }


  // ---- font embedding (obfuscated .odttf, ECMA-376 Part 2) --------------------------------------------
  function fsTypeOf(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const n = dv.getUint16(4);
    for (let i = 0; i < n; i++) {
      const o = 12 + i * 16;
      const tag = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
      if (tag === 'OS/2') return dv.getUint16(dv.getUint32(o + 8) + 8);
    }
    return 0;
  }
  function newGuid() {
    const r = (g.crypto || window.crypto).getRandomValues(new Uint8Array(16));
    const h = [...r].map(x => x.toString(16).padStart(2, '0').toUpperCase()).join('');
    return `{${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}}`;
  }
  function obfuscate(bytes, guid) {
    const hex = guid.replace(/[{}-]/g, '');
    const key = []; for (let i = 0; i < 16; i++) key.push(parseInt(hex.substr(i * 2, 2), 16));
    key.reverse();
    const out = bytes.slice();
    for (let i = 0; i < 32 && i < out.length; i++) out[i] ^= key[i % 16];
    return out;
  }

  // ---- XML builders ---------------------------------------------------------------------------
  function rPr(fmt, font, extra) {
    const szPx = fmt.sup ? fmt.sizePx : fmt.sizePx;
    const hp = Math.round(szPx * 0.75 * 2);        // half-points
    const fa = escAttr(font);
    let x = `<w:rFonts w:ascii="${fa}" w:hAnsi="${fa}" w:cs="${fa}" w:eastAsia="${fa}"/>`;
    if (fmt.bold) x += '<w:b/><w:bCs/>';
    if (fmt.italic) x += '<w:i/><w:iCs/>';
    if (fmt.strike) x += '<w:strike/>';
    if (fmt.color) x += `<w:color w:val="${fmt.color}"/>`;
    if (extra && extra.spacing) x += `<w:spacing w:val="${extra.spacing}"/>`;
    if (fmt.sup) x += `<w:position w:val="${Math.round(fmt.sizePx * 0.75 * 2 * 0.35 / 0.65)}"/>`;
    if (fmt.sub) x += `<w:position w:val="${-Math.round(fmt.sizePx * 0.75 * 2 * 0.2 / 0.65)}"/>`;
    x += `<w:sz w:val="${hp}"/><w:szCs w:val="${hp}"/>`;
    if (fmt.underline) x += '<w:u w:val="single"/>';
    if (extra && extra.rtl) x += '<w:rtl/>';
    return `<w:rPr>${x}</w:rPr>`;
  }

  // chars -> runs. Spaces become their own runs carrying the measured extra width.
  function runsXml(line, font, opts) {
    const runs = [];
    // trim leading/trailing spaces
    const cs = line.chars.slice();
    while (cs.length && !cs[0].mark && isSpace(cs[0].ch)) cs.shift();
    while (cs.length && !cs[cs.length - 1].mark && isSpace(cs[cs.length - 1].ch)) cs.pop();
    const nSpaces = cs.filter(c => !c.mark && isSpace(c.ch)).length;
    // resolved direction for every visible character (marks follow their base character)
    const base = cs.filter(c => !c.mark);
    const dirs = resolveDirections(base.map(c => c.ch));
    let bi = -1, curDir = true;
    for (const c of cs) {
      if (!c.mark) { bi++; if (c.rtl === undefined) c.rtl = dirs[bi]; curDir = c.rtl; } else c.rtl = curDir;
    }
    // characters the chosen font has no glyph for (digits/Latin in many Hebrew fonts): the browser falls back to another
    // font, so the document must name that fallback explicitly - otherwise Word picks its own and the line widths change
    for (const c of cs) {
      c.font = font;
      if (!c.mark && !isSpace(c.ch) && opts.hasGlyph && opts.fallbackFont && !opts.hasGlyph(c.ch.codePointAt(0))) c.font = opts.fallbackFont;
    }
    let buf = '', bufFmt = null, bufRtl = true, bufFont = font;
    const same = (a, b) => a.bold === b.bold && a.sup === b.sup && a.sub === b.sub && a.sizePx === b.sizePx &&
      a.italic === b.italic && a.color === b.color && a.underline === b.underline && a.strike === b.strike;
    const flush = () => {
      if (!buf) return;
      runs.push(`<w:r>${rPr(bufFmt, bufFont, { rtl: bufRtl })}<w:t xml:space="preserve">${esc(buf)}</w:t></w:r>`);
      buf = '';
    };
    for (const c of cs) {
      if (!c.mark && isSpace(c.ch)) {
        flush();
        const f = c.fmt;
        const nat = naturalSpace(`${f.weight} ${f.sizePx}px "${f.family}"`);
        let extra = c.rect.width - nat;
        extra -= (opts.epsilonPx || 0) / Math.max(1, nSpaces);
        const sp = Math.round(extra * TW);
        const sch = c.ch === '\u00a0' ? '\u00a0' : ' ';      // keep non-breaking spaces as such
        runs.push(`<w:r>${rPr(f, font, { spacing: sp > 0 ? sp : 0, rtl: c.rtl })}<w:t xml:space="preserve">${sch}</w:t></w:r>`);
        continue;
      }
      if (!bufFmt || !same(bufFmt, c.fmt) || bufRtl !== c.rtl || bufFont !== c.font) {
        if (c.mark && bufFmt) { buf += c.ch; continue; }       // a mark never starts a run of its own
        flush(); bufFmt = c.fmt; bufRtl = c.rtl; bufFont = c.font;
      }
      buf += c.ch;
    }
    flush();
    return runs.join('');
  }

  function para(runs, o) {
    // o: before, after, lineTw, centered, border:{side,sz,space,color}, tabs(pos), indStart, slack
    let ppr = '<w:widowControl w:val="0"/>';
    if (o.border) ppr += `<w:pBdr><w:${o.border.side} w:val="single" w:sz="${o.border.sz}" w:space="${o.border.space}" w:color="${o.border.color || 'A6A6A6'}"/></w:pBdr>`;
    if (o.tabs) ppr += `<w:tabs><w:tab w:val="right" w:pos="${o.tabs}"/></w:tabs>`;
    ppr += '<w:bidi/>';
    ppr += `<w:spacing w:before="${Math.max(0, o.before | 0)}" w:after="${Math.max(0, o.after | 0)}" w:line="${o.lineTw}" w:lineRule="exact"/>`;
    // indStart = start side (right edge in RTL = w:left in a bidi paragraph); slack = end side (w:right)
    if (o.indStart || o.slack) ppr += `<w:ind${o.indStart ? ` w:left="${o.indStart}"` : ''}${o.slack ? ` w:right="${-o.slack}"` : ''}/>`;
    if (o.centered) ppr += '<w:jc w:val="center"/>';
    return `<w:p><w:pPr>${ppr}</w:pPr>${runs}</w:p>`;
  }

  // ---- page analysis -----------------------------------------------------------------------------
  function analysePage(P, log) {
    const pr = P.getBoundingClientRect();
    const scale = pr.width / P.offsetWidth || 1;
    const cs = getComputedStyle(P);
    BASE.color = hexColor(cs.color);
    const padT = parseFloat(cs.paddingTop), padB = parseFloat(cs.paddingBottom);
    const padL = parseFloat(cs.paddingLeft), padR = parseFloat(cs.paddingRight);
    const wPx = P.offsetWidth, hPx = P.offsetHeight;
    const contentW = wPx - padL - padR;
    const cLeft = pr.left + padL * scale, cRight = pr.right - padR * scale;
    const cTop = pr.top + padT * scale;
    const cols = parseInt(cs.columnCount, 10) || 1;
    const gap = parseFloat(cs.columnGap) || 0;
    const colW = (contentW - (cols - 1) * gap) / cols;
    const rtl = cs.direction === 'rtl';
    const geoFor = (nCols, gp) => {
      const cw = (contentW - (nCols - 1) * gp) / nCols;
      return {
        nCols, gap: gp, colW: cw,
        colOf: (x) => {
          const d = rtl ? (cRight - x) / scale : (x - cLeft) / scale;
          return Math.max(0, Math.min(nCols - 1, Math.floor(d / (cw + gp))));
        },
        colStart: (i) => i * (cw + gp),       // from start edge (right in rtl), unscaled
        startEdge: (i) => (rtl ? cRight - i * (cw + gp) * scale : cLeft + i * (cw + gp) * scale),
      };
    };

    // split children into segments
    const kids = [...P.children];
    const segs = [];
    for (const k of kids) {
      const kcs = getComputedStyle(k);
      const span = kcs.columnSpan === 'all';
      const rect = k.getBoundingClientRect();
      const mb = parseFloat(kcs.marginBottom) || 0;
      if (span || !segs.length || segs[segs.length - 1].span) {
        segs.push({ span, kids: [k], top: (rect.top - cTop) / scale, el: k, kcs });
      } else {
        segs[segs.length - 1].kids.push(k);
      }
      const s = segs[segs.length - 1];
      s.bottom = (rect.bottom - cTop) / scale + mb;
    }
    return { P, pr, scale, segs, geoFor, cols, gap, colW, padT, padB, padL, padR, wPx, hPx, contentW, cTop, cRight, cLeft, rtl, cs };
  }

  function parseRgb(c) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c || '');
    if (!m) return '999999';
    const al = m[4] == null ? 1 : parseFloat(m[4]);
    const mix = (v) => Math.round(255 - (255 - parseFloat(v)) * al).toString(16).padStart(2, '0');
    return (mix(m[1]) + mix(m[2]) + mix(m[3])).toUpperCase();
  }
  const emptyP = '<w:p><w:pPr><w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>';

  // A multi-column segment becomes a fixed table: one cell per column, plus two thin "gap" cells
  // (the column rule is the border between them). No Word column flow / balancing is involved.
  function tableXml(colsXml, geo, segHtw, ruleColor, ruleSz, slackTw, rtl) {
    const n = geo.nCols, colTw = tw(geo.colW), gapTw = tw(geo.gap);
    const cell = (w, inner, bord) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${bord || ''}</w:tcPr>${inner || emptyP}</w:tc>`;
    let grid = '', cells = '';
    const order = []; for (let i = 0; i < n; i++) order.push(rtl ? n - 1 - i : i);   // visual left -> right
    order.forEach((ci, vi) => {
      const w = colTw + slackTw;
      grid += `<w:gridCol w:w="${w}"/>`; cells += cell(w, colsXml[ci]);
      if (vi < n - 1) {
        const g1 = Math.round(gapTw / 2), g2 = gapTw - g1 - slackTw;
        grid += `<w:gridCol w:w="${g1}"/><w:gridCol w:w="${g2}"/>`;
        cells += cell(g1, '', ruleColor ? `<w:tcBorders><w:right w:val="single" w:sz="${ruleSz}" w:space="0" w:color="${ruleColor}"/></w:tcBorders>` : '');
        cells += cell(g2, '');
      }
    });
    const total = n * (colTw + slackTw) + (n - 1) * (gapTw - slackTw);
    return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:tblInd w:w="${-slackTw}" w:type="dxa"/>` +
      `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000"/></w:tblPr>` +
      `<w:tblGrid>${grid}</w:tblGrid><w:tr><w:trPr><w:trHeight w:val="${segHtw}" w:hRule="atLeast"/></w:trPr>${cells}</w:tr></w:tbl>`;
  }

  function injectFloaters(pageXml, runs, tables) {
    if (!runs && !tables) return pageXml;
    const re = /<w:tbl>|<\/w:tbl>|<\/w:p>/g;
    let depth = 0, m;
    while ((m = re.exec(pageXml))) {
      if (m[0] === '<w:tbl>') depth++;
      else if (m[0] === '</w:tbl>') depth--;
      else if (depth === 0) { const i = m.index; return pageXml.slice(0, i) + runs + '</w:p>' + tables + pageXml.slice(i + 6); }
    }
    return pageXml + `<w:p><w:pPr><w:bidi/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr>${runs}</w:p>` + tables;
  }
  // pictures, tables and rules of one page, each placed at its exact position on the page
  function pageFloaters(A, P, media, font, opts, stats) {
    const scale = A.scale, pr = A.pr;
    const top = (el) => !(el.parentElement && el.parentElement.closest('table'));
    let runs = '', tables = '', z = 0;
    for (const el of P.querySelectorAll('img, svg')) {
      if (!media.byEl.has(el) || !top(el) || (isSvgEl(el) && el.parentElement.closest('svg'))) continue;
      const r = el.getBoundingClientRect();
      runs += floatingPicture(media, el, ((r.left - pr.left) / scale) * EMU, ((r.top - pr.top) / scale) * EMU, z++);
      stats.images++;
    }
    const env = { font, opts, ctx: { stats, media }, fnRun: () => '', media, scale, baseFontPx: parseFloat(A.cs.fontSize) || 16, pageBg: hexColor(A.cs.backgroundColor),
      offStart: () => 0, availPx: A.contentW, pageEl: P,
      floatPos: (orig, W, tbl) => {
        // a table the browser split between columns: its first row marks where it starts
        const r0 = tbl.rows[0] ? tbl.rows[0].getBoundingClientRect() : orig, tcs = getComputedStyle(tbl);
        const bT = (parseFloat(tcs.borderTopWidth) || 0) + (tcs.borderCollapse === 'separate' ? (parseFloat(String(tcs.borderSpacing).split(' ')[1] || tcs.borderSpacing) || 0) : 0);
        const bS = (parseFloat(tcs.borderLeftWidth) || 0) + (tcs.borderCollapse === 'separate' ? (parseFloat(String(tcs.borderSpacing).split(' ')[0]) || 0) : 0);
        const edge = A.rtl ? r0.right + bS * scale : r0.left - bS * scale;
        return { x: ((A.rtl ? edge - W * scale : edge) - pr.left) / scale, y: (r0.top - bT * scale - pr.top) / scale };
      } };
    for (const t of P.querySelectorAll('table')) {
      if (!top(t)) continue;
      const res = tableEditable(t, env);
      if (res) { tables += res.xml; stats.tables++; }
    }
    for (const h of P.querySelectorAll('hr')) {
      const r = h.getBoundingClientRect(), cs = getComputedStyle(h);
      const bd = borderOf(cs, 'Top') || borderOf(cs, 'Bottom') || { val: 'single', sz: 6, color: 'A6A6A6' };
      const x = ((A.rtl ? r.right - r.width : r.left) - pr.left) / scale, y = (r.top - pr.top) / scale;
      tables += `<w:tbl><w:tblPr><w:tblpPr w:leftFromText="0" w:rightFromText="0" w:topFromText="0" w:bottomFromText="0" w:vertAnchor="page" w:horzAnchor="page" w:tblpX="${tw(x)}" w:tblpY="${tw(y)}"/><w:tblOverlap w:val="overlap"/><w:tblW w:w="${tw(r.width / scale)}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
        `<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${tw(r.width / scale)}"/></w:tblGrid>` +
        `<w:tr><w:trPr><w:trHeight w:val="${Math.max(20, tw(r.height / scale))}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${tw(r.width / scale)}" w:type="dxa"/><w:tcBorders>${bdrXml('bottom', bd)}</w:tcBorders></w:tcPr>${TINY_P}</w:tc></w:tr></w:tbl>`;
      stats.rules = (stats.rules || 0) + 1;
    }
    return { runs, tables };
  }

  function buildPageXml(A, font, opts, pageIdx, stats) {
    const slackPx = opts.slackPx == null ? 18 : opts.slackPx;
    const xml = [];
    let pendingBreak = pageIdx > 0;
    const brk = (p) => { if (pendingBreak) { pendingBreak = false; return p.replace('<w:widowControl', '<w:pageBreakBefore/><w:widowControl'); } return p; };
    const segCount = A.segs.length;
    A.segs.forEach((seg, si) => {
      const nextTop = si + 1 < segCount ? A.segs[si + 1].top : seg.bottom;   // gap (margins) belongs to the segment above
      const segH = Math.max(0, nextTop - seg.top);
      const k0 = seg.kids[0];
      if (opts.debug) (stats.segInfo = stats.segInfo || []).push({ page: pageIdx + 1, si, span: seg.span, top: +seg.top.toFixed(1), bottom: +seg.bottom.toFixed(1), nextTop: +nextTop.toFixed(1), segH: +segH.toFixed(1), mt: si + 1 < segCount ? marginTopOf(A.segs[si + 1]) : 0 });

      // ----- header (flex container with two spans) -----------------------------------------------
      if (seg.span && k0.classList.contains('page-header')) {
        const spans = [...k0.children];
        const lineH = parseFloat(getComputedStyle(spans[0]).lineHeight) || 20;
        const bw = parseFloat(seg.kcs.borderBottomWidth) || 0;
        const pd = parseFloat(seg.kcs.paddingBottom) || 0;
        const spacePt = Math.round(pd * 0.75);
        const hdrHidden = getComputedStyle(k0).visibility === 'hidden';
        const mkRuns = (sp) => { if (hdrHidden) return ''; const f = fmtOf(sp, BASE.color), t = sp.textContent;
          return `<w:r>${rPr(f, font, { rtl: isHeb(t) })}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`; };
        const runs = mkRuns(spans[0]) + '<w:r><w:tab/></w:r>' + mkRuns(spans[1]);
        xml.push(brk(para(runs, { before: 0, after: tw(segH) - tw(lineH) - tw(bw) - spacePt * 20, lineTw: tw(lineH),
          tabs: tw(A.contentW), border: { side: 'bottom', sz: Math.max(2, Math.round(bw * 6)), space: spacePt, color: 'CAC4D0' } })));
        return;
      }

      // ----- generic block segments ---------------------------------------------------------------------
      const nCols = seg.span ? (parseInt(getComputedStyle(k0).columnCount, 10) || 1) : A.cols;
      const gp = seg.span ? (parseFloat(getComputedStyle(k0).columnGap) || 0) : A.gap;
      const geo = A.geoFor(nCols, gp);
      let blocks = [];
      for (const k of seg.kids) {
        if (k.classList.contains('page-footnotes-block')) blocks.push(...k.querySelectorAll(':scope > .page-footnote-line'));
        else blocks.push(k);
      }
      let lines = [];
      for (const b of blocks) {
        const bl = linesOfBlock(b, { colOf: geo.colOf });
        assignBlockDirections(bl);
        const bcs = getComputedStyle(b);
        bl.forEach((l) => { l.toCenter = bcs.textAlign === 'center'; });
        lines.push(...bl);
      }
      if (!lines.length) {
        if (segH > 1 && seg.kids.some(k => k.matches('img, svg, table, hr') || k.querySelector('img, svg, table, hr'))) xml.push(brk(spacerP(tw(segH))));   // keep the room the picture / table takes
        else stats.empty++;
        return;
      }
      for (const L of lines) L.topRel = (L.top - A.cTop) / A.scale;
      for (const L of lines) {
        if (opts.debug) (stats.dbg = stats.dbg || []).push({ page: pageIdx + 1, seg: si, kind: seg.span ? (k0.className || k0.tagName) : 'body', col: L.col, nCols,
          yc: (L.top + L.lh / 2 - A.pr.top) / A.scale, left: (L.left - A.pr.left) / A.scale,
          right: (L.right - A.pr.left) / A.scale, chars: L.chars.length });
      }
      const hasBorderTop = seg.kids.some(k => getComputedStyle(k).borderTopWidth !== '0px');
      const byCol = [];
      for (let c = 0; c < nCols; c++) byCol.push(lines.filter(l => l.col === c).sort((a, b) => a.topRel - b.topRel));
      const colXml = byCol.map((colLines, ci) => colLines.map((L, i) => {
        const lhTw = tw(L.lh);
        const isLast = i === colLines.length - 1;
        let before = i === 0 ? tw(L.topRel - seg.top) : 0;
        let slot = isLast ? tw(segH - (L.topRel - seg.top)) : tw(colLines[i + 1].topRel - L.topRel);
        let after = isLast && nCols > 1 ? 0 : slot - lhTw;       // table row height carries the rest
        let border = null;
        if (i === 0 && ci === 0 && hasBorderTop) {
          const kc = getComputedStyle(seg.kids[0]);
          const bw = parseFloat(kc.borderTopWidth) || 1, pd = parseFloat(kc.paddingTop) || 0;
          const spacePt = Math.round(pd * 0.75);
          border = { side: 'top', sz: Math.max(2, Math.round(bw * 6)), space: spacePt };
          before = Math.max(0, before - tw(bw) - spacePt * 20);
        }
        const runs = runsXml(L, font, { epsilonPx: 0.5, hasGlyph: opts.hasGlyph, fallbackFont: opts.fallbackFont });
        const centered = L.toCenter && Math.abs(geo.colW - (L.right - L.left) / A.scale) > 4;
        const off = A.rtl ? (geo.startEdge(ci) - L.right) / A.scale : (L.left - geo.startEdge(ci)) / A.scale;
        const indStart = (!centered && A.rtl && off > 1.5) ? tw(off) : 0;
        stats.lines++;
        return para(runs, { before, after, lineTw: lhTw, centered, border, indStart,
          slack: nCols === 1 && !centered ? tw(slackPx) : 0 });
      }).join(''));
      if (nCols > 1) {
        const rc = seg.span ? getComputedStyle(k0) : A.cs;
        const ruleOn = /solid/.test(rc.columnRuleStyle);
        const rw = parseFloat(rc.columnRuleWidth) || 1;
        const t = tableXml(colXml, geo, tw(segH), ruleOn ? parseRgb(rc.columnRuleColor) : null,
          Math.max(2, Math.round(rw * 6)), tw(slackPx), A.rtl);
        xml.push(brk(t));
      } else {
        xml.push(brk(colXml[0]));
      }
    });
    return xml.join('');
  }
  function marginTopOf(seg) { return parseFloat(getComputedStyle(seg.kids[0]).marginTop) || 0; }

  // ---- package ----------------------------------------------------------------------------------------
  async function build(pageEls, opts) {
    _spaceCache.clear();
    const JSZip = opts.JSZip || g.JSZip;
    const font = opts.fontName;
    const stats = { lines: 0, empty: 0, pages: 0, skipped: 0, images: 0, tables: 0 };
    const media = await prepareMedia(pageEls, stats);
    let body = '';
    let lastYield = performance.now();
    for (let idx = 0; idx < pageEls.length; idx++) {
      const P = pageEls[idx];
      const A = analysePage(P);
      const fl = pageFloaters(A, P, media, font, opts, stats);
      body += injectFloaters(buildPageXml(A, font, opts, idx, stats), fl.runs, fl.tables);
      stats.pages++;
      if (opts.onProgress) opts.onProgress(idx + 1, pageEls.length);
      if (performance.now() - lastYield > 40) {       // keep the UI alive on big books
        await new Promise(r => setTimeout(r, 0));
        lastYield = performance.now();
      }
    }
    const A0 = analysePage(pageEls[0]);
    const finalSect = `<w:sectPr><w:pgSz w:w="${tw(A0.wPx)}" w:h="${tw(A0.hPx)}"/><w:pgMar w:top="${tw(A0.padT)}" w:right="${tw(A0.padR)}" w:bottom="${tw(Math.min(A0.padB, opts.bottomMarginPx == null ? 24 : opts.bottomMarginPx))}" w:left="${tw(A0.padL)}" w:header="0" w:footer="0" w:gutter="0"/><w:cols w:space="720"/></w:sectPr>`;
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}${emptyP}${finalSect}</w:body></w:document>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/><w:sz w:val="28"/><w:szCs w:val="28"/><w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;
    const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;
    const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...new Set(media.files.map(f => f.ext))].map(e => `<Default Extension="${e}" ContentType="${IMG_CT[e]}"/>`).join('')}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>`;
    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
    const drels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>${media.files.map(f => `<Relationship Id="${f.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${f.file}"/>`).join('')}</Relationships>`;
    // embedded fonts (only if the font's licence bits allow it: fsType bit 1 = "restricted")
    const emb = [];
    for (const f of (opts.fonts || [])) {
      const parts = [];
      for (const [kind, bytes] of [['Regular', f.regular], ['Bold', f.bold]]) {
        if (!bytes) continue;
        parts.push({ kind, guid: newGuid(), data: bytes });
      }
      if (parts.length) emb.push({ name: f.name, parts });
    }
    let fontTable = '', fontRels = '', n = 0;
    if (emb.length) {
      for (const f of emb) {
        let x = '';
        for (const p of f.parts) { n++; p.id = 'rId' + n; p.file = `fonts/font${n}.odttf`;
          x += `<w:embed${p.kind} r:id="${p.id}" w:fontKey="${p.guid}"/>`;
          fontRels += `<Relationship Id="${p.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="${p.file}"/>`; }
        fontTable += `<w:font w:name="${f.name}"><w:charset w:val="B1"/><w:family w:val="roman"/><w:pitch w:val="variable"/>${x}</w:font>`;
      }
    }
    const zip = new JSZip();
    zip.file('[Content_Types].xml', emb.length ? ct.replace('<Default Extension="xml"', '<Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/><Default Extension="xml"').replace('</Types>', '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/></Types>') : ct);
    zip.file('_rels/.rels', rels);
    zip.file('word/document.xml', doc);
    for (const f of media.files) zip.file('word/' + f.file, f.bytes);
    zip.file('word/styles.xml', styles);
    zip.file('word/settings.xml', emb.length ? settings.replace('<w:defaultTabStop', '<w:embedTrueTypeFonts/><w:saveSubsetFonts/><w:defaultTabStop') : settings);
    if (emb.length) {
      zip.file('word/fontTable.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${fontTable}</w:fonts>`);
      zip.file('word/_rels/fontTable.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${fontRels}</Relationships>`);
      for (const f of emb) for (const p of f.parts) zip.file('word/' + p.file, obfuscate(p.data, p.guid));
    }
    zip.file('word/_rels/document.xml.rels', emb.length ? drels.replace('</Relationships>', '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/></Relationships>') : drels);
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    return { bytes, stats, xml: doc };
  }

  // ---- media: images / SVG ---------------------------------------------------------------------------------
  // Pictures are read once, before the XML is built (reading is asynchronous), and kept in a registry that the
  // synchronous XML builders consult. PNG / JPEG / GIF are embedded byte-for-byte; anything else (WebP, SVG, BMP,
  // inline <svg> ...) is drawn on a canvas and embedded as PNG.
  const EMU = 9525;                          // 1 CSS px = 9525 EMU
  const isSvgEl = (el) => !!el && el.nodeType === 1 && String(el.tagName).toLowerCase() === 'svg';
  const isPicEl = (el) => !!el && el.nodeType === 1 && (String(el.tagName).toUpperCase() === 'IMG' || isSvgEl(el));
  function sniffImage(b) {
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'png';
    if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpeg';
    if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
    return null;
  }
  function loadImageElement(src) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('image load failed'));
      im.src = src;
    });
  }
  async function canvasPng(source, nw, nh, wPx, hPx) {
    let w = Math.round(nw > 0 ? nw : wPx * 2), h = Math.round(nh > 0 ? nh : hPx * 2);
    if (!(w > 0 && h > 0)) { w = Math.max(1, Math.round(wPx)); h = Math.max(1, Math.round(hPx)); }
    const k = Math.min(1, 4096 / Math.max(w, h)); w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(source, 0, 0, w, h);
    const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
    if (!blob) throw new Error('canvas export failed');
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function pictureBytes(el, wPx, hPx) {
    if (isSvgEl(el)) {
      const clone = el.cloneNode(true);
      if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      if (!clone.getAttribute('xmlns:xlink') && /xlink:/.test(clone.outerHTML)) clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
      clone.setAttribute('width', String(Math.max(1, Math.round(wPx)))); clone.setAttribute('height', String(Math.max(1, Math.round(hPx))));
      if (!clone.getAttribute('viewBox') && el.getBBox) { try { const bb = el.getBBox(); if (bb.width && bb.height) clone.setAttribute('viewBox', `${bb.x} ${bb.y} ${bb.width} ${bb.height}`); } catch (e) { /* no viewBox */ } }
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
      const im = await loadImageElement(url);
      return { bytes: await canvasPng(im, wPx * 2, hPx * 2, wPx, hPx), ext: 'png' };
    }
    const src = el.currentSrc || el.src;
    let blobBytes = null;
    try {
      if (src) { const r = await fetch(src); if (r.ok || r.type === 'opaque' || !r.status) blobBytes = new Uint8Array(await r.arrayBuffer()); }
    } catch (e) { blobBytes = null; }
    if (blobBytes && blobBytes.length) {
      const kind = sniffImage(blobBytes);
      if (kind) return { bytes: blobBytes, ext: kind };
      try {                                            // WebP / SVG / BMP / AVIF ...: decode and re-encode as PNG
        const url = URL.createObjectURL(new Blob([blobBytes]));
        try { const im = await loadImageElement(url); return { bytes: await canvasPng(im, im.naturalWidth, im.naturalHeight, wPx, hPx), ext: 'png' }; }
        finally { URL.revokeObjectURL(url); }
      } catch (e) { /* fall through to drawing the element itself */ }
    }
    if (el.complete && el.naturalWidth > 0) return { bytes: await canvasPng(el, el.naturalWidth, el.naturalHeight, wPx, hPx), ext: 'png' };
    throw new Error('image could not be read');
  }
  // registry: Map(element -> {rid, file, ext, cx, cy, alt})
  async function prepareMedia(pageEls, stats) {
    const reg = { byEl: new Map(), files: [], bySrc: new Map(), nextDoc: 1, failed: 0 };
    for (const P of pageEls) {
      const els = [...P.querySelectorAll('img, svg')].filter(e => !(isSvgEl(e) && e.parentElement && e.parentElement.closest('svg')));
      for (const el of els) {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 0.5 || r.height < 0.5) continue;   // not visible in the book either
        const sc = P.offsetWidth ? P.getBoundingClientRect().width / P.offsetWidth || 1 : 1;
        const wPx = r.width / sc, hPx = r.height / sc;
        const key = isSvgEl(el) ? null : (el.currentSrc || el.src || null);
        try {
          let f = key ? reg.bySrc.get(key + '|' + Math.round(wPx) + 'x' + Math.round(hPx)) : null;
          if (!f) {
            const got = await pictureBytes(el, wPx, hPx);
            const n = reg.files.length + 1;
            f = { rid: 'rIdImg' + n, file: `media/image${n}.${got.ext}`, ext: got.ext, bytes: got.bytes };
            reg.files.push(f);
            if (key) reg.bySrc.set(key + '|' + Math.round(wPx) + 'x' + Math.round(hPx), f);
          }
          reg.byEl.set(el, { rid: f.rid, cx: Math.max(1, Math.round(wPx * EMU)), cy: Math.max(1, Math.round(hPx * EMU)),
            alt: isSvgEl(el) ? (el.getAttribute('aria-label') || '') : (el.getAttribute('alt') || ''), wPx, hPx });
        } catch (e) {
          reg.failed++; stats.skipped++;
          (stats.skippedWhat = stats.skippedWhat || []).push(isSvgEl(el) ? 'svg' : 'img');
        }
      }
    }
    return reg;
  }
  const NS_PIC = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  function pictureGraphic(m, id) {
    return `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}" descr="${escAttr(m.alt || '')}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${m.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${m.cx}" cy="${m.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
  }
  function inlinePicture(reg, el) {
    const m = reg && reg.byEl.get(el); if (!m) return '';
    const id = reg.nextDoc++;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${m.cx}" cy="${m.cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
      `<wp:docPr id="${id}" name="Picture ${id}" descr="${escAttr(m.alt || '')}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      `${pictureGraphic(m, id)}</wp:inline></w:drawing></w:r>`;
  }
  // a picture that floats at an exact position of the page (used by the "exact" export)
  function floatingPicture(reg, el, xEmu, yEmu, z) {
    const m = reg && reg.byEl.get(el); if (!m) return '';
    const id = reg.nextDoc++;
    return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${251658240 + z}" behindDoc="0" locked="0" layoutInCell="0" allowOverlap="1">` +
      `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${Math.round(xEmu)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${Math.round(yEmu)}</wp:posOffset></wp:positionV>` +
      `<wp:extent cx="${m.cx}" cy="${m.cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>` +
      `<wp:docPr id="${id}" name="Picture ${id}" descr="${escAttr(m.alt || '')}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      `${pictureGraphic(m, id)}</wp:anchor></w:drawing></w:r>`;
  }
  const IMG_CT = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif' };

  // ---- borders / shading (tables, rules) ---------------------------------------------------------------------
  const BORDER_VAL = { solid: 'single', dashed: 'dashed', dotted: 'dotted', double: 'double', groove: 'threeDEngrave', ridge: 'threeDEmboss', inset: 'inset', outset: 'outset' };
  function borderOf(cs, side) {          // side: Top | Right | Bottom | Left  ->  {val, sz, color} | null
    const st = cs['border' + side + 'Style'], w = parseFloat(cs['border' + side + 'Width']) || 0;
    if (!st || st === 'none' || st === 'hidden' || w <= 0) return null;
    return { val: BORDER_VAL[st] || 'single', sz: Math.max(2, Math.min(96, Math.round(w * 6))), color: hexColor(cs['border' + side + 'Color']) || 'auto' };
  }
  const bdrXml = (tag, b) => b ? `<w:${tag} w:val="${b.val}" w:sz="${b.sz}" w:space="0" w:color="${b.color}"/>` : '';
  function bgOf(el, pageBg) {            // first non-transparent background of the element and its table ancestors
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c || '');
      if (m && (m[4] == null || parseFloat(m[4]) > 0.02)) { const h = hexColor(c); return h && h !== pageBg ? h : null; }
      if (e.tagName === 'TABLE') break;
    }
    return null;
  }

  // =====================================================================================================
  // "For editing" mode: real Word paragraphs that reflow, real Word columns, real footnotes, real page header.
  // The layout (page size, margins, columns, fonts, line height, spacing) follows the plugin's pages, but Word does the
  // line breaking and pagination itself, so a few lines may fall differently - in exchange the file is fully editable.
  // =====================================================================================================
  const BLOCK_DISPLAY = new Set(['block', 'list-item', 'flex', 'grid', 'table', 'flow-root']);
  const isBlockEl = (el) => el.nodeType === 1 && BLOCK_DISPLAY.has(getComputedStyle(el).display);

  // leaf blocks (elements that only contain inline content), in document order; lists become one block per <li>
  function leafBlocks(el, out, ctx) {
    const tag = el.tagName;
    if (isPicEl(el)) { out.push({ kind: 'img', el }); return; }
    if (tag === 'HR') { out.push({ kind: 'hr', el }); return; }
    if (tag === 'TABLE') { out.push({ kind: 'table', el }); return; }
    const kids = [...el.childNodes];
    if (!kids.some(k => k.nodeType === 1 && isBlockEl(k))) { out.push({ el, nodes: kids, list: tag === 'LI' ? el.parentElement : null }); return; }
    let inline = [];
    const flush = () => { if (inline.some(n => n.nodeType === 1 || (n.nodeValue || '').trim())) out.push({ el, nodes: inline, list: null }); inline = []; };
    for (const k of kids) {
      if (k.nodeType === 1 && isBlockEl(k)) { flush(); leafBlocks(k, out, ctx); } else inline.push(k);
    }
    flush();
  }

  // inline content -> flat list of {type:'text'|'br'|'fn'}; each text keeps the formatting of its element
  function inlineItems(nodes, out, ctx) {
    for (const n of nodes) {
      if (n.nodeType === 3) { if (n.nodeValue) out.push({ type: 'text', text: n.nodeValue, fmt: fmtOf(n.parentElement, BASE.color) }); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName;
      if (tag === 'BR') { out.push({ type: 'br' }); continue; }
      if (isPicEl(n)) { out.push({ type: 'img', el: n }); continue; }
      if (tag === 'SUP' && n.classList.contains('footnote-ref')) {
        out.push({ type: 'fn', id: n.getAttribute('data-fn-id') || n.textContent.trim(), fmt: fmtOf(n, BASE.color) });
        continue;
      }
      if (getComputedStyle(n).display === 'none') continue;
      inlineItems([...n.childNodes], out, ctx);
    }
  }

  // items -> runs. Whitespace is collapsed like in the browser; bidi directions are resolved over the whole paragraph.
  function editableRuns(items, font, opts, fnRun, imgRun) {
    const chars = [];
    let lastSpace = true;                                   // drops leading whitespace
    for (const it of items) {
      if (it.type === 'text') {
        for (const ch of it.text) {
          if (/\s/.test(ch) && ch !== '\u00a0') {
            if (lastSpace) continue;
            chars.push({ ch: ' ', fmt: it.fmt, space: true }); lastSpace = true;
          } else { chars.push({ ch, fmt: it.fmt, mark: isMark(ch) }); lastSpace = false; }
        }
      } else if (it.type === 'br') {
        while (chars.length && chars[chars.length - 1].space) chars.pop();
        chars.push({ br: true }); lastSpace = true;
      } else if (it.type === 'fn') { chars.push({ fn: it }); lastSpace = false; }
      else if (it.type === 'img') { chars.push({ img: it }); lastSpace = false; }
    }
    while (chars.length && chars[chars.length - 1].space) chars.pop();
    const base = chars.filter(c => !c.mark && !c.br && !c.fn && !c.img);
    const dirs = resolveDirections(base.map(c => c.ch));
    let bi = -1, cur = true;
    for (const c of chars) {
      if (c.br || c.fn || c.img) continue;
      if (!c.mark) { bi++; cur = dirs[bi]; }
      c.rtl = cur;
      c.font = font;
      if (!c.mark && !c.space && opts.hasGlyph && opts.fallbackFont && !opts.hasGlyph(c.ch.codePointAt(0))) c.font = opts.fallbackFont;
    }
    const same = (a, b) => a.bold === b.bold && a.sup === b.sup && a.sub === b.sub && a.sizePx === b.sizePx &&
      a.italic === b.italic && a.color === b.color && a.underline === b.underline && a.strike === b.strike;
    const runs = [];
    let buf = '', bf = null, br = true, bfont = font;
    const flush = () => { if (buf) runs.push(`<w:r>${rPr(bf, bfont, { rtl: br })}<w:t xml:space="preserve">${esc(buf)}</w:t></w:r>`); buf = ''; };
    for (const c of chars) {
      if (c.br) { flush(); runs.push('<w:r><w:br/></w:r>'); continue; }
      if (c.fn) { flush(); runs.push(fnRun(c.fn)); continue; }
      if (c.img) { flush(); if (imgRun) runs.push(imgRun(c.img.el)); continue; }
      if (!bf || !same(bf, c.fmt) || br !== c.rtl || bfont !== c.font) {
        if (c.mark && bf && buf) { buf += c.ch; continue; }
        flush(); bf = c.fmt; br = c.rtl; bfont = c.font;
      }
      buf += c.ch;
    }
    flush();
    return runs.join('');
  }

  function paraE(runs, o) {        // schema order: pStyle keepNext widowControl bidi spacing ind jc outlineLvl sectPr
    let p = '';
    if (o.style) p += `<w:pStyle w:val="${o.style}"/>`;
    if (o.keepNext) p += '<w:keepNext/>';
    if (o.border) p += `<w:pBdr><w:${o.border.side} w:val="${o.border.val || 'single'}" w:sz="${o.border.sz}" w:space="${o.border.space || 0}" w:color="${o.border.color || 'A6A6A6'}"/></w:pBdr>`;
    p += '<w:bidi/>';                      // widow/orphan control stays at Word's default (on), like the browser's 2-line default
    p += `<w:spacing w:before="${Math.max(0, o.before | 0)}" w:after="${Math.max(0, o.after | 0)}" w:line="${o.lineTw}" w:lineRule="${o.lineRule || 'exact'}"/>`;
    if (o.indStart || o.indEnd || o.firstLine) {
      p += `<w:ind${o.indStart ? ` w:left="${o.indStart}"` : ''}${o.indEnd ? ` w:right="${o.indEnd}"` : ''}${o.firstLine ? ` w:firstLine="${o.firstLine}"` : ''}/>`;
    }
    if (o.jc) p += `<w:jc w:val="${o.jc}"/>`;
    if (o.outline != null) p += `<w:outlineLvl w:val="${o.outline}"/>`;
    if (o.sectPr) p += o.sectPr;
    return `<w:p><w:pPr>${p}</w:pPr>${runs}</w:p>`;
  }

  function fieldRuns(instr, cached, rp) {
    return `<w:r>${rp}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rp}<w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
      `<w:r>${rp}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rp}<w:t>${esc(cached)}</w:t></w:r><w:r>${rp}<w:fldChar w:fldCharType="end"/></w:r>`;
  }

  // ---- "for editing" mode: one leaf block -> Word XML --------------------------------------------------------------
  const TINY_P = '<w:p><w:pPr><w:bidi/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>';
  const spacerP = (twips) => `<w:p><w:pPr><w:bidi/><w:spacing w:before="0" w:after="0" w:line="${Math.max(20, Math.min(31000, twips | 0))}" w:lineRule="exact"/></w:pPr></w:p>`;

  function blockXml(b, st, env) {            // -> { xml, kind: 'p' | 'tbl' } | null
    const kind = b.kind || 'text';
    if (kind === 'img') return imageBlock(b, st, env);
    if (kind === 'hr') return hrBlock(b, st, env);
    if (kind === 'table') return tableBlock(b, st, env);
    return textBlock(b, st, env);
  }

  function textBlock(b, st, env) {
    const { font, opts, ctx } = env;
    const cs = getComputedStyle(b.el);
    const items = [];
    b.nodeSets.forEach((ns, i) => { if (i > 0) items.push({ type: 'text', text: ' ', fmt: fmtOf(b.el, BASE.color) }); inlineItems(ns, items, ctx); });
    if (b.list) items.unshift({ type: 'text', text: (b.list.tagName === 'OL' ? (Array.prototype.indexOf.call(b.list.children, b.el) + 1) + '. ' : '\u2022 '), fmt: fmtOf(b.el, BASE.color) });
    if (!items.some(i => i.type !== 'text' || /\S/.test(i.text))) { st.prevMb = 0; return null; }
    const heading = /^H[1-6]$/.test(b.el.tagName);
    const fontPx = parseFloat(cs.fontSize) || env.baseFontPx;
    const lineH = parseFloat(cs.lineHeight) || fontPx * 1.5;
    const mt = parseFloat(cs.marginTop) || 0, mb = parseFloat(cs.marginBottom) || 0;
    const ta = cs.textAlign;
    const jc = ta === 'justify' ? 'both' : ta === 'center' ? 'center' : (ta === 'left' || ta === 'end') ? 'right' : null;
    const own = env.cellEl && b.el === env.cellEl;                    // the cell's own padding is written as the cell margin
    const startPx = own ? 0 : (parseFloat(cs.marginRight) || 0) + (parseFloat(cs.paddingRight) || 0);
    const endPx = own ? 0 : (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.paddingLeft) || 0);
    const hasPic = items.some(i => i.type === 'img' && env.media && env.media.byEl.has(i.el));
    const xml = paraE(editableRuns(items, font, opts, env.fnRun, (el) => inlinePicture(env.media, el)), {
      style: heading ? 'OtzHeading' : null, keepNext: heading, outline: heading ? parseInt(b.el.tagName[1], 10) - 1 : null,
      before: tw(Math.max(0, mt - st.prevMb)), after: tw(mb), lineTw: tw(lineH), lineRule: hasPic ? 'atLeast' : 'exact',
      indStart: startPx > 0.5 ? tw(startPx) : 0, indEnd: endPx > 0.5 ? tw(endPx) : 0,
      firstLine: (!own && (parseFloat(cs.textIndent) || 0) > 0.5) ? tw(parseFloat(cs.textIndent)) : 0, jc
    });
    st.prevMb = mb;
    ctx.stats.paragraphs++; if (heading) ctx.stats.headings++;
    return { xml, kind: 'p' };
  }

  function imageBlock(b, st, env) {
    const m = env.media && env.media.byEl.get(b.el);
    if (!m) return null;                                                   // not visible / unreadable (already counted)
    const cs = getComputedStyle(b.el);
    const mt = parseFloat(cs.marginTop) || 0, mb = parseFloat(cs.marginBottom) || 0;
    const par = b.el.parentElement, pcs = getComputedStyle(par), sc = env.scale;
    const pr = par.getBoundingClientRect(), r = b.el.getBoundingClientRect();
    const cl = pr.left + (parseFloat(pcs.paddingLeft) || 0) * sc, cr = pr.right - (parseFloat(pcs.paddingRight) || 0) * sc;
    const gl = r.left - cl, gr = cr - r.right;                              // free space on the visual left / right
    const jc = Math.abs(gl - gr) <= 3 * sc ? 'center' : (gl < gr ? 'right' : null);   // bidi paragraph: jc "right" = visual left
    const xml = paraE(inlinePicture(env.media, b.el), { before: tw(Math.max(0, mt - st.prevMb)), after: tw(mb), lineTw: 240, lineRule: 'auto', jc });
    st.prevMb = mb; env.ctx.stats.images++;
    return { xml, kind: 'p' };
  }

  function hrBlock(b, st, env) {
    const cs = getComputedStyle(b.el);
    const mt = parseFloat(cs.marginTop) || 0, mb = parseFloat(cs.marginBottom) || 0;
    const bd = borderOf(cs, 'Top') || borderOf(cs, 'Bottom') || { sz: 6, color: 'A6A6A6', val: 'single' };
    const xml = paraE('', { before: tw(Math.max(0, mt - st.prevMb)), after: tw(mb), lineTw: 20, border: { side: 'bottom', sz: bd.sz, space: 0, color: bd.color === 'auto' ? 'A6A6A6' : bd.color, val: bd.val } });
    st.prevMb = mb; env.ctx.stats.rules = (env.ctx.stats.rules || 0) + 1;
    return { xml, kind: 'p' };
  }

  function tableBlock(b, st, env) {
    const res = tableEditable(b.el, env);
    if (!res) return null;
    const cs = getComputedStyle(b.el);
    const mt = parseFloat(cs.marginTop) || 0, mb = parseFloat(cs.marginBottom) || 0;
    let xml = '';
    const before = Math.max(0, mt - st.prevMb);
    if (before > 1) xml += spacerP(tw(before));
    const capBottom = cs.captionSide === 'bottom';
    xml += (capBottom ? '' : res.caption) + res.xml + (capBottom ? res.caption : '');
    let kind = (capBottom && res.caption) ? 'p' : 'tbl';
    if (mb > 1) { xml += spacerP(tw(mb)); kind = 'p'; }
    st.prevMb = mb; env.ctx.stats.tables++;
    return { xml, kind };
  }

  // A real Word table. The grid is rebuilt from the measured cell edges, so column / row spans, widths, borders and shading
  // come out as the browser drew them. Cell content goes through the same block converter as the body text.
  // The browser may cut a table between two columns / pages; Word gets the whole table, so it is measured un-fragmented:
  // a copy laid out alone in a single column of the same width, with the same classes and inherited styles.
  function measureTable(tbl, env) {
    const host = env.pageEl;
    const holder = document.createElement('div');
    holder.className = host.className;
    holder.setAttribute('style', host.getAttribute('style') || '');
    Object.assign(holder.style, { position: 'absolute', left: '-99999px', top: '0', width: Math.max(20, env.availPx * env.scale) + 'px', height: 'auto', minHeight: '0', maxHeight: 'none',
      columnCount: '1', columns: 'auto', padding: '0', margin: '0', overflow: 'visible', border: '0', background: 'none', direction: getComputedStyle(tbl).direction });
    const clone = tbl.cloneNode(true);
    holder.appendChild(clone);
    (host.parentNode || document.body).appendChild(holder);
    const q = (t) => [...t.querySelectorAll('table, tr, td, th')];
    const A = q(tbl), B = q(clone);
    const map = new Map();
    map.set(tbl, clone.getBoundingClientRect());
    A.forEach((el, i) => { if (B[i]) map.set(el, B[i].getBoundingClientRect()); });
    holder.remove();
    return map;
  }

  function tableEditable(tbl, env) {
    const rows = [...tbl.rows];
    const RM = measureTable(tbl, env);
    const rectOf = (el) => RM.get(el) || el.getBoundingClientRect();
    const sc = env.scale;
    const cs = getComputedStyle(tbl);
    const rtl = cs.direction === 'rtl';
    const tr0 = rectOf(tbl);
    if (!rows.length || tr0.width < 1) return null;
    const Wpx = tr0.width / sc;
    const toU = (x) => (rtl ? tr0.right - x : x - tr0.left) / sc;            // distance from the table's start edge (px)
    const cells = [];
    rows.forEach((row, ri) => [...row.cells].forEach(c => {
      const r = rectOf(c);
      if (r.width < 0.1 && r.height < 0.1) return;
      cells.push({ c, ri, a: toU(rtl ? r.right : r.left), b: toU(rtl ? r.left : r.right) });
    }));
    if (!cells.length) return null;
    const spacing = cs.borderCollapse === 'separate' ? (parseFloat(String(cs.borderSpacing).split(' ')[0]) || 0) : 0;
    const tol = 1.5 + spacing + Math.max(parseFloat(cs.borderLeftWidth) || 0, parseFloat(cs.borderRightWidth) || 0);
    const edges = [0, Wpx]; cells.forEach(k => edges.push(k.a, k.b));
    edges.sort((x, y) => x - y);
    const grid = [];
    for (const e of edges) if (!grid.length || e - grid[grid.length - 1] > tol) grid.push(e);
    grid[0] = 0;
    if (Math.abs(grid[grid.length - 1] - Wpx) <= tol) grid[grid.length - 1] = Wpx; else grid.push(Wpx);
    const nCol = grid.length - 1;
    if (nCol < 1) return null;
    const near = (u) => { let best = 0, bd = Infinity; grid.forEach((g, i) => { const d = Math.abs(g - u); if (d < bd) { bd = d; best = i; } }); return best; };
    cells.forEach(k => { k.s = near(k.a); k.e = Math.max(k.s + 1, near(k.b)); });
    const fit = Math.min(1, (env.availPx || Wpx) / Wpx);
    const colTw = []; for (let i = 0; i < nCol; i++) colTw.push(Math.max(20, Math.round((grid[i + 1] - grid[i]) * fit * TW)));
    const spanTw = (s, e) => { let t = 0; for (let i = s; i < e; i++) t += colTw[i]; return t; };
    const total = spanTw(0, nCol);
    const startSide = rtl ? 'Right' : 'Left', endSide = rtl ? 'Left' : 'Right';

    const cont = rows.map(() => []);
    const cellsByRow = rows.map(() => []);                  // אינדקס שורה->תאים (במקום סינון כל התאים לכל שורה)
    cells.forEach(k => cellsByRow[k.ri].push(k));
    const trs = [];
    rows.forEach((row, ri) => {
      const entries = cellsByRow[ri].map(k => ({ s: k.s, e: k.e, cell: k })).concat(cont[ri].map(k => ({ s: k.s, e: k.e, merge: true })));
      entries.sort((x, y) => x.s - y.s);
      const seq = []; let pos = 0;
      for (const en of entries) {
        if (en.s < pos) en.s = pos;
        if (en.e <= en.s) continue;
        if (en.s > pos) seq.push({ s: pos, e: en.s, empty: true });
        seq.push(en); pos = en.e;
      }
      if (pos < nCol) seq.push({ s: pos, e: nCol, empty: true });
      entries.forEach(en => {
        if (!en.cell) return;
        const c = en.cell.c;
        const rs = c.rowSpan === 0 ? rows.length - ri : Math.max(1, c.rowSpan || 1);
        en.cell.vm = Math.min(rs, rows.length - ri) > 1;
        for (let rr = ri + 1; rr < Math.min(rows.length, ri + rs); rr++) cont[rr].push({ s: en.s, e: en.e });
      });
      const tcs = seq.map(en => {
        let pr = `<w:tcW w:w="${spanTw(en.s, en.e)}" w:type="dxa"/>`;
        if (en.e - en.s > 1) pr += `<w:gridSpan w:val="${en.e - en.s}"/>`;
        if (en.merge) return `<w:tc><w:tcPr>${pr}<w:vMerge/></w:tcPr>${TINY_P}</w:tc>`;
        if (en.empty) return `<w:tc><w:tcPr>${pr}</w:tcPr>${TINY_P}</w:tc>`;
        const c = en.cell.c, ccs = getComputedStyle(c);
        if (en.cell.vm) pr += '<w:vMerge w:val="restart"/>';
        const bd = borderOf(ccs, 'Top'), bb = borderOf(ccs, 'Bottom'), bs = borderOf(ccs, startSide), be = borderOf(ccs, endSide);
        if (bd || bb || bs || be) pr += `<w:tcBorders>${bdrXml('top', bd)}${bdrXml('left', bs)}${bdrXml('bottom', bb)}${bdrXml('right', be)}</w:tcBorders>`;
        const bg = bgOf(c, env.pageBg);
        if (bg) pr += `<w:shd w:val="clear" w:color="auto" w:fill="${bg}"/>`;
        const pT = parseFloat(ccs.paddingTop) || 0, pB = parseFloat(ccs.paddingBottom) || 0;
        const pS = parseFloat(ccs['padding' + startSide]) || 0, pE = parseFloat(ccs['padding' + endSide]) || 0;
        pr += `<w:tcMar><w:top w:w="${tw(pT)}" w:type="dxa"/><w:left w:w="${tw(pS)}" w:type="dxa"/><w:bottom w:w="${tw(pB)}" w:type="dxa"/><w:right w:w="${tw(pE)}" w:type="dxa"/></w:tcMar>`;
        const va = ccs.verticalAlign;
        if (va === 'middle') pr += '<w:vAlign w:val="center"/>'; else if (va === 'bottom') pr += '<w:vAlign w:val="bottom"/>';
        // content
        const cr = rectOf(c);
        const innerPx = Math.max(10, (spanTw(en.s, en.e) / TW) - pS - pE);
        const env2 = Object.assign({}, env, { cellEl: c, availPx: innerPx,
          offStart: (rr) => (rtl ? (cr.right - pS * sc - rr.right) : (rr.left - (cr.left + pS * sc))) / sc });
        const leaves = []; leafBlocks(c, leaves, env.ctx);
        const st2 = { prevMb: 0 }; let inner = '', last = 'p';
        for (const lf of leaves) {
          const blk = lf.kind ? { kind: lf.kind, el: lf.el, span: false } : { el: lf.el, els: [lf.el], nodeSets: [lf.nodes], span: false, list: lf.list };
          const o = blockXml(blk, st2, env2);
          if (!o) continue;
          if (o.kind === 'tbl' && last === 'tbl') inner += TINY_P;
          inner += o.xml; last = o.kind;
        }
        if (!inner || last === 'tbl') inner += TINY_P;
        return `<w:tc><w:tcPr>${pr}</w:tcPr>${inner}</w:tc>`;
      });
      const rh = rectOf(row).height / sc;
      const head = row.parentElement && row.parentElement.tagName === 'THEAD';
      trs.push(`<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${tw(rh)}" w:hRule="atLeast"/>${head ? '<w:tblHeader/>' : ''}</w:trPr>${tcs.join('')}</w:tr>`);
    });

    // position inside the column: from the start edge, or centred
    const offStart = env.offStart ? env.offStart(tbl.getBoundingClientRect()) : 0;
    const offEnd = (env.availPx || Wpx) - offStart - Wpx;
    let pos = '';
    let flo = '';
    if (env.floatPos) { const fp = env.floatPos(tbl.getBoundingClientRect(), Wpx, tbl); flo = `<w:tblpPr w:leftFromText="0" w:rightFromText="0" w:topFromText="0" w:bottomFromText="0" w:vertAnchor="page" w:horzAnchor="page" w:tblpX="${tw(fp.x)}" w:tblpY="${tw(fp.y)}"/><w:tblOverlap w:val="overlap"/>`; }
    else if (offStart > 3 && Math.abs(offStart - offEnd) <= 2) pos = '<w:jc w:val="center"/>';
    else if (offStart > 1.5) pos = `<w:tblInd w:w="${tw(offStart)}" w:type="dxa"/>`;
    let caption = '';
    if (tbl.caption) {
      const cl = []; leafBlocks(tbl.caption, cl, env.ctx);
      const st3 = { prevMb: 0 };
      for (const lf of cl) { const o = blockXml(lf.kind ? { kind: lf.kind, el: lf.el, span: false } : { el: lf.el, els: [lf.el], nodeSets: [lf.nodes], span: false, list: lf.list }, st3, env); if (o) caption += o.xml; }
    }
    const xml = `<w:tbl><w:tblPr>${flo}${rtl ? '<w:bidiVisual/>' : ''}<w:tblW w:w="${total}" w:type="dxa"/>${pos}<w:tblLayout w:type="fixed"/>` +
      `<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000"/></w:tblPr>` +
      `<w:tblGrid>${colTw.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${trs.join('')}</w:tbl>`;
    return { xml, caption };
  }

  async function buildEditable(pageEls, opts) {
    _spaceCache.clear();
    const JSZip = opts.JSZip || g.JSZip;
    const font = opts.fontName;
    const stats = { paragraphs: 0, footnotes: 0, headings: 0, skipped: 0, images: 0, tables: 0, pages: pageEls.length, mode: 'edit' };
    const media = await prepareMedia(pageEls, stats);
    const ctx = { stats, media };
    const P0 = pageEls[0];
    const cs0 = getComputedStyle(P0);
    BASE.color = hexColor(cs0.color);
    const wPx = P0.offsetWidth, hPx = P0.offsetHeight;
    const padT = parseFloat(cs0.paddingTop), padB = parseFloat(cs0.paddingBottom);
    const padL = parseFloat(cs0.paddingLeft), padR = parseFloat(cs0.paddingRight);
    const cols = parseInt(cs0.columnCount, 10) || 1;
    const gapPx = parseFloat(cs0.columnGap) || 0;
    const ruleOn = /solid/.test(cs0.columnRuleStyle);
    const baseFontPx = parseFloat(cs0.fontSize) || 18.67;
    const scale = P0.getBoundingClientRect().width / P0.offsetWidth || 1;

    // ---- 1) logical blocks across all pages; paragraphs the plugin cut at a page break are joined again
    const blocks = [];
    const fnEntries = [];
    const lastFnById = new Map();
    let hdrInfo = null;
    for (let pi = 0; pi < pageEls.length; pi++) {
      const P = pageEls[pi];
      for (const k of P.children) {
        if (k.classList.contains('page-header')) {
          if (!hdrInfo) {
            const r = k.getBoundingClientRect(), kcs = getComputedStyle(k);
            hdrInfo = { h: r.height / scale + (parseFloat(kcs.marginBottom) || 0), hidden: kcs.visibility === 'hidden',
              fontPx: parseFloat(kcs.fontSize) || 13.33, color: hexColor(kcs.color), lineH: parseFloat(getComputedStyle(k.firstElementChild || k).lineHeight) || 20,
              bw: parseFloat(kcs.borderBottomWidth) || 0, pad: parseFloat(kcs.paddingBottom) || 0, bcolor: hexColor(kcs.borderBottomColor) };
          }
          continue;
        }
        if (k.classList.contains('page-footnotes-block')) {
          for (const line of k.querySelectorAll(':scope > .page-footnote-line')) {
            const id = line.getAttribute('data-fn-id') || (line.firstElementChild && line.firstElementChild.textContent.trim()) || '';
            const prev = lastFnById.get(id);                  // ההערה האחרונה עם אותו מזהה (בלי העתקת כל הרשימה)
            if (line.classList.contains('page-footnote-continued') && prev) prev.lines.push(line);
            else { const fe = { id, lines: [line] }; fnEntries.push(fe); lastFnById.set(id, fe); }
          }
          continue;
        }
        const span = getComputedStyle(k).columnSpan === 'all';
        const leaves = []; leafBlocks(k, leaves, ctx);
        for (const lf of leaves) {
          if (lf.kind) { blocks.push({ kind: lf.kind, el: lf.el, span }); continue; }      // picture / table / rule
          const prev = blocks[blocks.length - 1];
          const joins = prev && !prev.kind && !span && !prev.span && prev.el.tagName === lf.el.tagName &&
            (prev.els[prev.els.length - 1].classList.contains('split-continued') || lf.el.classList.contains('split-continuation'));
          if (joins) { prev.els.push(lf.el); prev.nodeSets.push(lf.nodes); } else blocks.push({ el: lf.el, els: [lf.el], nodeSets: [lf.nodes], span, list: lf.list });
        }
      }
      if (opts.onProgress) opts.onProgress(pi + 1, pageEls.length);
      if (pi % 20 === 19) await new Promise(r => setTimeout(r, 0));
    }

    // ---- 2) footnote bookkeeping: each reference in the text takes the next footnote entry with the same label
    const fnQueue = new Map();
    for (const e of fnEntries) { if (!fnQueue.has(e.id)) fnQueue.set(e.id, []); fnQueue.get(e.id).push(e); }
    const footnotes = [];                                   // {n, id, entry, auto}
    const supRp = (fmt) => rPr(fmt, font, { rtl: false });
    let autoCount = 0;                                      // Word's own numbering counts only footnotes WITHOUT a custom mark
    const fnRun = (it) => {
      const entry = (fnQueue.get(it.id) || []).shift();
      if (!entry) return `<w:r>${supRp(it.fmt)}<w:t>${esc(it.id)}</w:t></w:r>`;
      const n = footnotes.length + 1;
      // labels that simply count 1, 2, 3... use Word's automatic numbering (it keeps renumbering when the user edits);
      // any other label (restarts, letters, ...) is written as a custom mark so it stays exactly as in the book
      const auto = String(it.id) === String(autoCount + 1);
      if (auto) autoCount++;
      footnotes.push({ n, id: it.id, entry, auto });
      const rf = `<w:rFonts w:ascii="${escAttr(font)}" w:hAnsi="${escAttr(font)}" w:cs="${escAttr(font)}"/>`;
      if (auto) return `<w:r><w:rPr>${rf}<w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${n}"/></w:r>`;
      // Word's own form of a custom mark: the reference and its mark text are in ONE run (a separate mark run made Word lay the
      // whole section out wrongly, with the text pushed into the wrong column)
      let mrp = rPr(it.fmt, font, { rtl: false });
      if (!/<w:vertAlign /.test(mrp)) mrp = mrp.replace(/(<w:(?:rtl|cs|em|lang)[ />][^]*)?<\/w:rPr>$/, (m0) => '<w:vertAlign w:val="superscript"/>' + m0);
      return `<w:r>${mrp}<w:footnoteReference w:customMarkFollows="1" w:id="${n}"/><w:t>${esc(it.id)}</w:t></w:r>`;
    };

    // ---- 3) paragraphs, grouped into sections (a section break wherever the column count changes)
    // footnote columns exactly as the plugin shows them (one column across the page, or two), not Word's default of
    // "follow the section's columns"
    let fnCols = 1;
    for (const P of pageEls) { const fb = P.querySelector(':scope > .page-footnotes-block'); if (fb) { fnCols = Math.max(1, parseInt(getComputedStyle(fb).columnCount, 10) || 1); break; } }
    const hasHdr = !!hdrInfo && !hdrInfo.hidden;
    const topPx = padT + (hdrInfo ? hdrInfo.h : 0);
    const first = blocks[0];
    const useStyleRef = !!first && /^H[1-6]$/.test(first.el.tagName);
    const pgNumFmt = opts.pageNumFmt || 'hebrew1';
    const pgW = tw(wPx), pgH = tw(hPx);
    const hdrRefs = '<w:headerReference w:type="default" r:id="rIdHdrOdd"/><w:headerReference w:type="even" r:id="rIdHdrEven"/>';
    const sectPrOf = (span, firstSec) =>
      `<w:sectPr>${hdrRefs}<w:type w:val="${firstSec ? 'nextPage' : 'continuous'}"/><w:pgSz w:w="${pgW}" w:h="${pgH}"/>` +
      `<w:pgMar w:top="${tw(topPx)}" w:right="${tw(padR)}" w:bottom="${tw(padB)}" w:left="${tw(padL)}" w:header="${tw(padT)}" w:footer="${tw(padB / 2)}" w:gutter="0"/>` +
      `<w:pgNumType w:fmt="${pgNumFmt}"/>` +
      (span || cols < 2 ? '<w:cols w:space="720"/>' : `<w:cols w:num="${cols}" w:space="${tw(gapPx)}" w:sep="${ruleOn ? 1 : 0}" w:equalWidth="1"/>`) + '<w:bidi/>' + (footnotes.length ? `<w15:footnoteColumns w:val="${fnCols}"/>` : '') + '</w:sectPr>';
    const colWpx = (wPx - padL - padR - (cols - 1) * gapPx) / cols;
    const pageBg = hexColor(cs0.backgroundColor);
    const pageRtl = cs0.direction === 'rtl';
    const pr0 = P0.getBoundingClientRect();
    // distance of an element from the start edge of the column it sits in (px)
    const topOffStart = (rr) => {
      const cR = pr0.right - padR * scale, cL = pr0.left + padL * scale;
      const d = (pageRtl ? cR - rr.right : rr.left - cL) / scale;
      if (cols < 2) return d;
      const k = Math.max(0, Math.min(cols - 1, Math.floor((d + 0.5) / (colWpx + gapPx))));
      return d - k * (colWpx + gapPx);
    };
    const env = { font, opts, ctx, fnRun, media, scale, baseFontPx, pageBg, offStart: topOffStart, availPx: colWpx, pageEl: P0 };
    const segments = [];
    let seg = null;
    const st = { prevMb: 0 };
    for (const b of blocks) {
      const o = blockXml(b, st, Object.assign({}, env, { availPx: b.span || cols < 2 ? wPx - padL - padR : colWpx }));
      if (!o) continue;
      if (!seg || seg.span !== b.span) { seg = { span: b.span, paras: [], kinds: [] }; segments.push(seg); }
      if (o.kind === 'tbl' && seg.kinds[seg.kinds.length - 1] === 'tbl') { seg.paras.push(TINY_P); seg.kinds.push('p'); }   // two tables would merge
      seg.paras.push(o.xml); seg.kinds.push(o.kind);
    }
    segments.forEach(sg => { if (sg.kinds[sg.kinds.length - 1] === 'tbl') { sg.paras.push(TINY_P); sg.kinds.push('p'); } });   // a section break needs a paragraph
    if (!segments.length) throw new Error('no text to export');
    let body = '';
    segments.forEach((sg, i) => {
      const last = i === segments.length - 1;
      if (last) body += sg.paras.join('') + sectPrOf(sg.span, i === 0);        // the final section's properties live at the body level
      else {
        const p = sg.paras.slice(); const tail = p.pop();
        p.push(tail.replace('</w:pPr>', sectPrOf(sg.span, i === 0) + '</w:pPr>'));
        body += p.join('');
      }
    });

    // ---- 4) footnotes part
    let fnXml = '';
    if (footnotes.length) {
      const f0 = footnotes[0].entry.lines[0];
      const fcs = getComputedStyle(f0);
      const fLine = parseFloat(fcs.lineHeight) || (parseFloat(fcs.fontSize) || 13) * 1.5;
      const items0 = (fe) => {
        const out = [];
        fe.lines.forEach((ln, i) => {
          const kids = [...ln.childNodes];
          if (kids.length && kids[0].nodeType === 1 && kids[0].tagName === 'SUP') kids.shift();       // the label is written separately
          if (i > 0) out.push({ type: 'text', text: ' ', fmt: fmtOf(ln, BASE.color) });
          inlineItems(kids, out, ctx);
        });
        return out;
      };
      fnXml = footnotes.map((fn) => {
        const lf = fn.entry.lines[0];
        const lfmt = Object.assign({}, fmtOf(lf, BASE.color), { bold: true, sup: false });
        const mark = fn.auto
          ? `<w:r>${rPr(lfmt, font, { rtl: false })}<w:footnoteRef/></w:r><w:r>${rPr(lfmt, font, { rtl: false })}<w:t xml:space="preserve"> </w:t></w:r>`
          : '';
        // a custom label (letters ...) is written like any other text of the footnote, so the label, the space after it and the
        // text share the same right-to-left handling and the space is not swallowed
        const its = items0(fn.entry);
        if (!fn.auto) its.unshift({ type: 'text', text: String(fn.id) + ' ', fmt: lfmt });
        const runs = editableRuns(its, font, opts, () => '', (el) => inlinePicture(media, el));
        const p = paraE(mark + runs, { before: 0, after: 0, lineTw: tw(fLine), jc: 'both' });
        stats.footnotes++;
        return `<w:footnote w:id="${fn.n}">${p}</w:footnote>`;
      }).join('');
    }
    const sepP = (inner) => `<w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r>${inner}</w:r></w:p>`;
    const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
    const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const footnotesPart = footnotes.length
      ? `${XML}<w:footnotes ${NS}><w:footnote w:type="separator" w:id="-1">${sepP('<w:separator/>')}</w:footnote><w:footnote w:type="continuationSeparator" w:id="0">${sepP('<w:continuationSeparator/>')}</w:footnote>${fnXml}</w:footnotes>` : '';

    // ---- 5) page headers (odd / even like the plugin: page number on the outer edge, chapter or book title opposite)
    const hs = hdrInfo || { fontPx: 13.33, color: null, lineH: 20, bw: 1, pad: 6, bcolor: 'CAC4D0' };
    const hFmt = (bold) => ({ bold, italic: false, sizePx: hs.fontPx, sup: false, sub: false, underline: false, strike: false, color: hs.color && hs.color !== BASE.color ? hs.color : null });
    const hRp = (bold) => rPr(hFmt(bold), font, { rtl: true });
    const title = opts.bookTitle || '';
    const hdrPara = (inner) => paraE(inner, { before: 0, after: 0, lineTw: tw(hs.lineH), tabs: tw(wPx - padL - padR) });
    const hdrParaB = (inner) => hdrPara(inner).replace('<w:bidi/>',
      `<w:pBdr><w:bottom w:val="single" w:sz="${Math.max(2, Math.round(hs.bw * 6))}" w:space="${Math.round(hs.pad * 0.75)}" w:color="${hs.bcolor || 'CAC4D0'}"/></w:pBdr><w:tabs><w:tab w:val="right" w:pos="${tw(wPx - padL - padR)}"/></w:tabs><w:bidi/>`);
    const numF = fieldRuns('PAGE', '1', hRp(true));
    const titleRun = (t) => `<w:r>${hRp(true)}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
    const tabRun = '<w:r><w:tab/></w:r>';
    const rightOdd = useStyleRef ? fieldRuns('STYLEREF "Otzaria Heading"', title || ' ', hRp(true)) : titleRun(title);
    const hdrOdd = hasHdr ? hdrParaB(rightOdd + tabRun + numF) : paraE('', { before: 0, after: 0, lineTw: tw(hs.lineH) });
    const hdrEven = hasHdr ? hdrParaB(numF + tabRun + titleRun(title)) : paraE('', { before: 0, after: 0, lineTw: tw(hs.lineH) });
    const hdrPart = (p) => `${XML}<w:hdr ${NS}>${p}</w:hdr>`;

    // ---- 6) package
    const hp = Math.round(baseFontPx * 0.75 * 2);
    const fa = escAttr(font);
    const styles = `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${fa}" w:hAnsi="${fa}" w:cs="${fa}" w:eastAsia="${fa}"/><w:sz w:val="${hp}"/><w:szCs w:val="${hp}"/><w:lang w:val="he-IL" w:bidi="he-IL"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:bidi/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
      `<w:style w:type="paragraph" w:customStyle="1" w:styleId="OtzHeading"><w:name w:val="Otzaria Heading"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/></w:style></w:styles>`;
    const settingsBase = `${XML}<w:settings ${NS}><w:defaultTabStop w:val="720"/><w:evenAndOddHeaders/>` +
      (footnotes.length ? '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>' : '') +
      '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>';
    const emb = [];
    for (const f of (opts.fonts || [])) {
      const parts = [];
      for (const [kind, bytes] of [['Regular', f.regular], ['Bold', f.bold]]) {
        if (!bytes) continue;
        parts.push({ kind, guid: newGuid(), data: bytes });
      }
      if (parts.length) emb.push({ name: f.name, parts });
    }
    let fontTable = '', fontRels = '', fn = 0;
    for (const f of emb) {
      let x = '';
      for (const p of f.parts) {
        fn++; p.id = 'rId' + fn; p.file = `fonts/font${fn}.odttf`;
        x += `<w:embed${p.kind} r:id="${p.id}" w:fontKey="${p.guid}"/>`;
        fontRels += `<Relationship Id="${p.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="${p.file}"/>`;
      }
      fontTable += `<w:font w:name="${escAttr(f.name)}"><w:charset w:val="B1"/><w:family w:val="roman"/><w:pitch w:val="variable"/>${x}</w:font>`;
    }
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    let ct = `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      (emb.length ? '<Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/>' : '') +
      [...new Set(media.files.map(f => f.ext))].map(e => `<Default Extension="${e}" ContentType="${IMG_CT[e]}"/>`).join('') +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
      '<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
      (footnotes.length ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : '') +
      (emb.length ? '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>' : '') + '</Types>';
    let drels = `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/>` +
      `<Relationship Id="rIdHdrOdd" Type="${R}/header" Target="header1.xml"/><Relationship Id="rIdHdrEven" Type="${R}/header" Target="header2.xml"/>` +
      (footnotes.length ? `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` : '') +
      (emb.length ? `<Relationship Id="rIdFont" Type="${R}/fontTable" Target="fontTable.xml"/>` : '') +
      media.files.map(f => `<Relationship Id="${f.rid}" Type="${R}/image" Target="${f.file}"/>`).join('') + '</Relationships>';
    const doc = `${XML}<w:document ${NS} mc:Ignorable="w15"><w:body>${body}</w:body></w:document>`;
    const zip = new JSZip();
    for (const f of media.files) zip.file('word/' + f.file, f.bytes);
    if (footnotes.length && media.files.length) zip.file('word/_rels/footnotes.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${media.files.map(f => `<Relationship Id="${f.rid}" Type="${R}/image" Target="${f.file}"/>`).join('')}</Relationships>`);
    zip.file('[Content_Types].xml', ct);
    zip.file('_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`);
    zip.file('word/document.xml', doc);
    zip.file('word/styles.xml', styles);
    zip.file('word/settings.xml', emb.length ? settingsBase.replace('<w:defaultTabStop', '<w:embedTrueTypeFonts/><w:saveSubsetFonts/><w:defaultTabStop') : settingsBase);
    zip.file('word/header1.xml', hdrPart(hdrOdd));
    zip.file('word/header2.xml', hdrPart(hdrEven));
    if (footnotes.length) zip.file('word/footnotes.xml', footnotesPart);
    if (emb.length) {
      zip.file('word/fontTable.xml', `${XML}<w:fonts ${NS}>${fontTable}</w:fonts>`);
      zip.file('word/_rels/fontTable.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${fontRels}</Relationships>`);
      for (const f of emb) for (const p of f.parts) zip.file('word/' + p.file, obfuscate(p.data, p.guid));
    }
    zip.file('word/_rels/document.xml.rels', drels);
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    return { bytes, stats, xml: doc };
  }

  // quick look at raw font bytes: container kind + OS/2 fsType (embedding licence bits)
  function fontInfo(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const tag = String.fromCharCode(u[0], u[1], u[2], u[3]);
    let kind = 'unknown';
    if (tag === '\u0000\u0001\u0000\u0000' || tag === 'true') kind = 'ttf';
    else if (tag === 'OTTO') kind = 'cff';
    else if (tag === 'wOFF') kind = 'woff';
    else if (tag === 'wOF2') kind = 'woff2';
    else if (tag === 'ttcf') kind = 'ttc';
    let fsType = null;
    if (kind === 'ttf') { try { fsType = fsTypeOf(u); } catch (e) { fsType = null; } }
    return { kind, fsType };
  }

  g.DocxExport = { build, buildEditable, fontInfo, _internals: { resolveDirections, resolveLevels, bidiClass } };
})(typeof window !== 'undefined' ? window : globalThis);
