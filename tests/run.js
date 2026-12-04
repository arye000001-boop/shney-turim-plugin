#!/usr/bin/env node
/* בדיקות אוטומטיות לתוסף (ללא תלות בדפדפן/באוצריא). הרצה מתיקיית שורש המאגר:  node tests/run.js
   דורש: npm install --no-save acorn  (בשימוש לחילוץ פונקציות מתוך index.html) */
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const acorn = require('acorn');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
let failures = 0, passed = 0;
function ok(cond, msg) { if (cond) { passed++; } else { failures++; console.error('✗ ' + msg); } }
function section(t) { console.log('\n== ' + t); }

const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const main = scripts.reduce((a, b) => (b.length > a.length ? b : a), '');

// ---------- 1. תחביר ----------
section('תחביר JavaScript');
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'otz-'));
const mainFile = path.join(tmp, 'main.js');
fs.writeFileSync(mainFile, scripts.join('\n'));
const files = [mainFile, ...fs.readdirSync(SRC).filter(f => f.endsWith('.js')).map(f => path.join(SRC, f))];
for (const f of files) {
  const r = cp.spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  ok(r.status === 0, 'שגיאת תחביר ב-' + path.basename(f) + ' ' + (r.stderr || '').slice(0, 300));
}

// ---------- 2. הפניות לקבצים ו-manifest ----------
section('הפניות לקבצים ו-manifest');
const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
ok(/^\d+\.\d+\.\d+$/.test(manifest.version), 'manifest.version אינו בפורמט x.y.z: ' + manifest.version);
const refs = new Set();
for (const m of html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) refs.add(m[1]);
for (const m of html.matchAll(/url\(['"]?(fonts\/[^'")]+)['"]?\)/g)) refs.add(m[1]);
// ספריות שנטענות בקוד (ensureExportLibs)
for (const m of html.matchAll(/ensureExportLibs\(\[([^\]]+)\]/g)) for (const x of m[1].matchAll(/'([^']+)'/g)) refs.add(x[1]);
for (const r of refs) {
  if (/^(https?:)?\/\//.test(r)) continue;
  ok(fs.existsSync(path.join(SRC, r)), 'קובץ מופנה חסר בחבילה: src/' + r);
}

// ---------- 2ב. חוקי :has על body/root (איטיים) ----------
section('חוקי CSS איטיים');
{
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const bad = [...css.matchAll(/(?:^|[,{}\s])(?:body|html|:root)(?:[.#][\w-]+)*:has\(/g)];
  ok(bad.length === 0, 'נמצאו ' + bad.length + ' חוקי :has() שעוגנים על body/html/root: כל שינוי DOM במסמך מחשב אותם מחדש בעלות שגדלה עם גודל המסמך (האטה ריבועית בעימוד). השתמשו במחלקה על ה-body במקום.');
}

// ---------- 3. ניקוי HTML (sanitizeAndBalanceTags) ----------
section('sanitizeAndBalanceTags');
const ast = acorn.parse(main, { ecmaVersion: 2022, sourceType: 'script' });
function pick(names) {
  let out = '';
  for (const n of ast.body) {
    const nm = n.type === 'FunctionDeclaration' ? n.id.name : (n.type === 'VariableDeclaration' ? n.declarations[0].id.name : null);
    if (nm && names.includes(nm)) out += main.slice(n.start, n.end) + '\n';
  }
  return out;
}
let tick = 0, adv = false;
const perf = { now: () => (adv ? (tick += 31) : 0) };
const rafStub = (cb) => setImmediate(cb);
const sanitize = new Function('performance', 'requestAnimationFrame',
  pick(['VALID_TAG_RE', 'VOID_TAG_NAMES', 'sanitizeAndBalanceTags']) + '; return sanitizeAndBalanceTags;')(perf, rafStub);

const VOID = new Set(['br', 'img', 'hr', 'wbr', 'input', 'meta', 'link']);
function balanced(out) {
  const st = [];
  for (const m of out.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)[^>]*?(\/?)>/g)) {
    const closing = m[1] === '/', tag = m[2].toLowerCase();
    if (VOID.has(tag) || m[3] === '/') continue;
    if (!closing) st.push(tag);
    else { if (st.pop() !== tag) return false; }
  }
  return st.length === 0;
}
(async () => {
  ok((await sanitize('<b>שלום</b> עולם')) === '<b>שלום</b> עולם', 'טקסט תקין צריך לעבור ללא שינוי');
  ok(balanced(await sanitize('<b>א<i>ב</b>ג')), 'תגים לא מאוזנים צריכים להתאזן');
  ok(!/<\/i>/.test(await sanitize('אבג</i>דהו')), 'תג סגירה יתום צריך להימחק');

  // תכונה: הפלט תמיד מאוזן
  const tags = ['b', 'i', 'p', 'span', 'div', 'small', 'br', 'img', 'big', 'u'];
  const rnd = n => Math.floor(Math.random() * n);
  let unbalanced = 0;
  for (let i = 0; i < 3000; i++) {
    let t = ''; const len = 1 + rnd(40);
    for (let j = 0; j < len; j++) {
      const r = rnd(10);
      if (r < 3) t += '<' + tags[rnd(tags.length)] + '>'; else if (r < 6) t += '</' + tags[rnd(tags.length)] + '>'; else t += 'טקסט' + rnd(9) + ' ';
    }
    if (!balanced(await sanitize(t))) unbalanced++;
  }
  ok(unbalanced === 0, 'נמצאו ' + unbalanced + ' פלטים לא מאוזנים מתוך 3000');

  // מרוץ: שתי קריאות מקבילות ארוכות לא משבשות זו את זו (הרגרסיה של משימה 02)
  adv = true;
  const a1 = '<p>Aא</p>'.repeat(4000), b1 = '<i>BBBBב</i>'.repeat(7000);
  const [ra, rb] = await Promise.all([sanitize(a1), sanitize(b1)]);
  ok(ra === a1 && rb === b1, 'ניקוי HTML מקבילי משבש פלט (regex משותף)');
  adv = false;

  // ביצועים: אלפי תגי סגירה יתומים
  const deep = '<b>'.repeat(4000) + 'טקסט' + '</i>'.repeat(4000);
  const t0 = Date.now(); await sanitize(deep); const dt = Date.now() - t0;
  ok(dt < 1000, 'סגירות יתומות איטיות מדי: ' + dt + 'ms');

  console.log('\n' + passed + ' עברו, ' + failures + ' נכשלו');
  process.exit(failures ? 1 : 0);
})();
