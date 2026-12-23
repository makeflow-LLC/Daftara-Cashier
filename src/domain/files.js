// قراءة ملفات الجداول بلا مكتبات (نقي): CSV، و Excel (.xlsx = أرشيف zip فيه XML، مضغوط بـ deflate).
// يعمل على WebView قديم (لا يعتمد على DecompressionStream).

// ---------- inflate (RFC 1951) ----------
const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function huffman(lengths) {
  const count = new Uint16Array(16);
  const symbols = new Uint16Array(lengths.length);
  for (const l of lengths) count[l]++;
  count[0] = 0;
  const offs = new Uint16Array(17);
  for (let i = 1; i < 16; i++) offs[i + 1] = offs[i] + count[i];
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[offs[lengths[s]]++] = s;
  return { count, symbols };
}

export function inflateRaw(src, sizeHint = 0) {
  let pos = 0, bitBuf = 0, bitCnt = 0;
  let out = new Uint8Array(sizeHint || Math.max(1024, src.length * 4));
  let n = 0;
  const need = (k) => { if (n + k > out.length) { const b = new Uint8Array(Math.max(out.length * 2, n + k)); b.set(out); out = b; } };
  const bits = (k) => {
    while (bitCnt < k) { if (pos >= src.length) throw new Error('الملف تالف'); bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
    const v = bitBuf & ((1 << k) - 1);
    bitBuf >>>= k; bitCnt -= k;
    return v;
  };
  const decode = (h) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= bits(1);
      const c = h.count[len];
      if (code - c < first) return h.symbols[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('الملف تالف');
  };
  let fixed = null;
  for (;;) {
    const final = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0; bitCnt = 0;
      const len = src[pos] | (src[pos + 1] << 8);
      pos += 4;
      need(len); out.set(src.subarray(pos, pos + len), n); n += len; pos += len;
    } else if (type === 1 || type === 2) {
      let lit, dist;
      if (type === 1) {
        if (!fixed) {
          const l = new Uint8Array(288);
          l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
          fixed = { lit: huffman(l), dist: huffman(new Uint8Array(30).fill(5)) };
        }
        lit = fixed.lit; dist = fixed.dist;
      } else {
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[ORDER[i]] = bits(3);
        const ch = huffman(cl);
        const lens = new Uint8Array(hlit + hdist);
        for (let i = 0; i < hlit + hdist;) {
          const sym = decode(ch);
          if (sym < 16) lens[i++] = sym;
          else {
            let prev = 0, rep;
            if (sym === 16) { prev = lens[i - 1]; rep = 3 + bits(2); } else if (sym === 17) rep = 3 + bits(3); else rep = 11 + bits(7);
            while (rep--) lens[i++] = prev;
          }
        }
        lit = huffman(lens.subarray(0, hlit)); dist = huffman(lens.subarray(hlit));
      }
      for (;;) {
        let sym = decode(lit);
        if (sym === 256) break;
        if (sym < 256) { need(1); out[n++] = sym; continue; }
        sym -= 257;
        const len = LBASE[sym] + bits(LEXT[sym]);
        const ds = decode(dist);
        const d = DBASE[ds] + bits(DEXT[ds]);
        if (d > n) throw new Error('الملف تالف');
        need(len);
        for (let i = 0; i < len; i++, n++) out[n] = out[n - d];
      }
    } else throw new Error('الملف تالف');
    if (final) break;
  }
  return out.subarray(0, n);
}

// ---------- zip ----------
/** يقرأ أرشيف zip: Map(اسم الملف → Uint8Array). */
export function unzip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let e = buf.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('الملف ليس ملف Excel صالحًا');
  const count = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const files = new Map();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nl));
    const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
    const data = buf.subarray(start, start + csize);
    files.set(name, { method, data, usize });
    p += 46 + nl + el + cl;
  }
  return { has: (n) => files.has(n), names: () => [...files.keys()], read(n) { const f = files.get(n); if (!f) return null; return f.method === 0 ? f.data : inflateRaw(f.data, f.usize); } };
}

// ---------- xlsx ----------
function xmlText(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&amp;/g, '&');
}
function colIndex(ref) {
  let n = 0;
  for (const ch of ref) { const c = ch.charCodeAt(0); if (c < 65 || c > 90) break; n = n * 26 + (c - 64); }
  return n - 1;
}

/** ترتيب الأوراق كما يراها المستخدم في Excel (workbook.xml)؛ ما لا يُعرف ترتيبه يأتي بعدها برقم ملفه. */
function sheetOrder(zip, dec) {
  const files = zip.names().filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  const wb = zip.read('xl/workbook.xml');
  const rels = zip.read('xl/_rels/workbook.xml.rels');
  if (!wb || !rels) return files.map((file) => ({ file, name: '' }));
  const target = new Map();
  for (const m of dec.decode(rels).matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0]);
    const t = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && t) target.set(id[1], t[1].replace(/^\/?(xl\/)?/, 'xl/'));
  }
  const out = [];
  for (const m of dec.decode(wb).matchAll(/<sheet\b[^>]*>/g)) {
    const rid = /\br:id="([^"]+)"/.exec(m[0]);
    const name = /\bname="([^"]*)"/.exec(m[0]);
    const file = rid && target.get(rid[1]);
    if (file && files.includes(file)) out.push({ file, name: name ? xmlText(name[1]) : '' });
  }
  for (const file of files) if (!out.some((o) => o.file === file)) out.push({ file, name: '' });
  return out;
}

/** كل أوراق ملف xlsx بترتيبها ← [{ name, rows }] (الورقة الفارغة rows = []). */
export function readXlsxSheets(buf) {
  const zip = unzip(buf);
  const dec = new TextDecoder();
  const shared = [];
  const ss = zip.read('xl/sharedStrings.xml');
  if (ss) for (const m of dec.decode(ss).matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)) shared.push(xmlText([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const sheets = sheetOrder(zip, dec);
  if (!sheets.length) throw new Error('لا ورقة في ملف Excel');
  return sheets.map(({ file, name }) => ({ name, rows: sheetRows(dec.decode(zip.read(file)), shared) }));
}

/** أول ورقة فيها بيانات في ملف xlsx ← صفوف من النصوص. */
export function readXlsx(buf) {
  const sheets = readXlsxSheets(buf);
  return (sheets.find((s) => s.rows.length) || sheets[0]).rows;
}

function sheetRows(xml, shared) {
  const rows = [];
  for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] || '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs);
      const type = /\bt="(\w+)"/.exec(attrs);
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
      let val = '';
      if (type && type[1] === 's') val = v ? shared[Number(v[1])] ?? '' : '';
      else if (type && type[1] === 'inlineStr') val = xmlText([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
      else val = v ? xmlText(v[1]) : '';
      const i = ref ? colIndex(ref[1]) : row.length;
      while (row.length < i) row.push('');
      row[i] = String(val).trim();
    }
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

// ---------- csv ----------
/** CSV (فاصلة أو فاصلة منقوطة أو tab، مع علامات الاقتباس) ← صفوف. */
export function parseCsv(text) {
  let s = String(text).replace(/^﻿/, '');
  // الفاصل من أول 30 سطرًا لا من السطر الأول وحده (قد يكون عنوانًا بلا فواصل): الذي يظهر في أكثر الأسطر، ثم الأكثر عددًا
  const head = s.split(/\r?\n/, 30).filter((l) => l.trim() !== '');
  const delim = [',', ';', '\t'].map((d) => [d, head.filter((l) => l.includes(d)).length, head.reduce((n, l) => n + l.split(d).length - 1, 0)])
    .sort((a, b) => b[1] - a[1] || b[2] - a[2])[0][0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

// ---------- النصوص: الترميز ----------
/**
 * بايتات ملف نصي ← نص. ملفات البرامج القديمة على ويندوز العربي تُحفظ بترميز Windows-1256 لا UTF-8:
 * نقرأ علامة الترميز (BOM) إن وُجدت، ثم UTF-8 إن صحّ، وإلا Windows-1256.
 */
export function decodeText(bytes, hint = '') {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes.subarray(3));
  if (hint) { try { return new TextDecoder(hint).decode(bytes); } catch { /* ترميز لا يعرفه المتصفح */ } }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return decodeAnsi(bytes); }
}
/** نص من بايت واحد لكل حرف، كما يكتبه ويندوز العربي (1256). */
function decodeAnsi(bytes, codepage = 1256) {
  let ascii = true;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] > 127) { ascii = false; break; }
  if (ascii) return bytes.length < 8192 ? String.fromCharCode.apply(null, bytes) : new TextDecoder().decode(bytes);
  // 1252 (اللاتيني) هو ما تكتبه برامج كثيرة في رأس الملف وهي تحفظ العربية: نقرؤه عربيًا
  const name = codepage === 65001 ? 'utf-8' : codepage >= 1250 && codepage <= 1258 && codepage !== 1252 ? `windows-${codepage}` : 'windows-1256';
  try { return new TextDecoder(name).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

// ---------- xls (Excel 97-2003 وما قبله): حاوية OLE2 فيها سجلات BIFF ----------
/** يستخرج دفق المصنّف (Workbook أو Book) من حاوية OLE2. */
function oleWorkbook(buf) {
  const bad = () => new Error('تعذّرت قراءة ملف ‎.xls — افتحه في Excel واحفظه بصيغة ‎.xlsx ثم أعد المحاولة');
  if (buf.length < 512) throw bad();
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ssz = 1 << dv.getUint16(0x1e, true), mssz = 1 << dv.getUint16(0x20, true);
  if (ssz !== 512 && ssz !== 4096) throw bad();
  const sector = (n) => { const o = (n + 1) * ssz; if (o >= buf.length) throw bad(); return buf.subarray(o, Math.min(o + ssz, buf.length)); };
  const u32s = (s) => { const d = new DataView(s.buffer, s.byteOffset, s.byteLength); const a = []; for (let i = 0; i + 4 <= s.length; i += 4) a.push(d.getUint32(i, true)); return a; };
  // DIFAT: أول 109 في الرأس، والباقي في قطاعات متسلسلة
  const difat = [];
  for (let i = 0; i < 109; i++) difat.push(dv.getUint32(0x4c + i * 4, true));
  let ds = dv.getUint32(0x44, true);
  for (let guard = 0; ds < 0xfffffffa && guard < 10000; guard++) { const a = u32s(sector(ds)); ds = a.pop(); difat.push(...a); }
  const fat = [];
  for (const s of difat) if (s < 0xfffffffa) fat.push(...u32s(sector(s)));
  const chain = (start, size = null) => {
    const parts = [];
    let n = start, total = 0;
    for (let guard = 0; n < 0xfffffffa && guard <= fat.length; guard++) { const s = sector(n); parts.push(s); total += s.length; n = fat[n]; if (n === undefined) throw bad(); }
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return size === null ? out : out.subarray(0, Math.min(size, out.length));
  };
  const dir = chain(dv.getUint32(0x30, true));
  const dd = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nl = dd.getUint16(o + 0x40, true);
    if (!nl || nl > 64) continue;
    let name = '';
    for (let i = 0; i < nl - 2; i += 2) name += String.fromCharCode(dd.getUint16(o + i, true));
    entries.push({ name, type: dir[o + 0x42], start: dd.getUint32(o + 0x74, true), size: dd.getUint32(o + 0x78, true) });
  }
  const root = entries.find((e) => e.type === 5);
  const wb = entries.find((e) => e.type === 2 && /^workbook$/i.test(e.name)) || entries.find((e) => e.type === 2 && /^book$/i.test(e.name));
  if (!wb) throw bad();
  if (wb.size >= dv.getUint32(0x38, true) || !root) return chain(wb.start, wb.size);
  // دفق صغير (أقل من 4096 بايتًا): يسكن في «الدفق المصغّر» داخل الجذر
  const mini = chain(root.start, root.size);
  const mfat = u32s(chain(dv.getUint32(0x3c, true)));
  const out = new Uint8Array(wb.size);
  let n = wb.start, o = 0;
  for (let guard = 0; n < 0xfffffffa && o < wb.size && guard <= mfat.length; guard++) {
    out.set(mini.subarray(n * mssz, Math.min(n * mssz + mssz, mini.length)).subarray(0, wb.size - o), o);
    o += mssz; n = mfat[n];
  }
  return out;
}

/** رقم Excel ← نص بلا ضجيج الكسور الثنائية (0.1 + 0.2). */
function numText(v) {
  if (!Number.isFinite(v)) return '';
  if (Number.isInteger(v)) return Math.abs(v) < 1e21 ? String(v) : v.toLocaleString('en-US', { useGrouping: false });
  return String(Number(v.toPrecision(15)));
}
function rkValue(rk) {
  let v;
  if (rk & 2) v = rk >> 2;
  else { const b = new DataView(new ArrayBuffer(8)); b.setUint32(4, rk & 0xfffffffc, true); v = b.getFloat64(0, true); }
  return rk & 1 ? v / 100 : v;
}

/** سجلات BIFF (أي إصدار: 2 إلى 8) ← صفوف أول ورقة فيها بيانات. */
export function readBiff(wb) {
  const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
  const recs = [];
  for (let p = 0; p + 4 <= wb.length;) {
    const id = dv.getUint16(p, true), len = dv.getUint16(p + 2, true);
    if (p + 4 + len > wb.length) break;
    recs.push({ id, o: p + 4, len });
    p += 4 + len;
  }
  let biff8 = false, biff2 = false, codepage = 1256;
  const sst = [];
  const sheets = [];
  let cur = null;
  const set = (r, c, v) => { if (!cur || v === '' || r > 1048575 || c > 16383) return; (cur[r] || (cur[r] = []))[c] = v; };
  const bytesText = (o, n) => decodeAnsi(wb.subarray(o, o + n), codepage);
  // نص BIFF8: عدد الحروف، ثم بايت خصائص (16 بت؟ منسّق؟ صوتيات؟)، ثم الحروف
  const uniText = (o, cch) => {
    const fl = wb[o]; let p = o + 1;
    if (fl & 8) p += 2;
    if (fl & 4) p += 4;
    if (fl & 1) { let s = ''; for (let i = 0; i < cch; i++) s += String.fromCharCode(dv.getUint16(p + i * 2, true)); return s; }
    let s = ''; for (let i = 0; i < cch; i++) s += String.fromCharCode(wb[p + i]); return s;
  };
  for (let i = 0; i < recs.length; i++) {
    const { id, o, len } = recs[i];
    switch (id) {
      case 0x0009: case 0x0209: case 0x0409: cur = []; sheets.push(cur); biff8 = false; biff2 = id === 0x0009; break; // BIFF2-4: ورقة واحدة
      case 0x0809: { // BOF: بداية المصنّف أو ورقة
        const ver = dv.getUint16(o, true), dt = dv.getUint16(o + 2, true);
        if (dt === 0x0005) biff8 = ver >= 0x0600;
        if (dt === 0x0010) { cur = []; sheets.push(cur); } else cur = null;
        break;
      }
      case 0x0042: codepage = dv.getUint16(o, true); break;
      case 0x00fc: { // SST: جدول النصوص المشتركة، يمتد على سجلات CONTINUE
        const chunks = [[o, o + len]];
        while (i + 1 < recs.length && recs[i + 1].id === 0x003c) { i++; chunks.push([recs[i].o, recs[i].o + recs[i].len]); }
        let ci = 0, p = o + 8;
        const next = () => { ci++; if (ci >= chunks.length) return false; p = chunks[ci][0]; return true; };
        const room = () => chunks[ci][1] - p;
        const skip = (n) => { while (n > 0) { const k = Math.min(n, room()); p += k; n -= k; if (n > 0 && !next()) return; } };
        const total = dv.getUint32(o + 4, true);
        for (let k = 0; k < total; k++) {
          if (room() <= 0 && !next()) break;
          if (room() < 3) break;
          let cch = dv.getUint16(p, true);
          const fl = wb[p + 2]; p += 3;
          let wide = fl & 1, runs = 0, ext = 0;
          if (fl & 8) { runs = dv.getUint16(p, true); p += 2; }
          if (fl & 4) { ext = dv.getUint32(p, true); p += 4; }
          let s = '';
          while (cch > 0) {
            if (room() <= 0) { if (!next()) break; wide = wb[p] & 1; p += 1; } // السجل التالي يعيد ذكر عرض الحرف
            const n = Math.min(cch, wide ? room() >> 1 : room());
            if (n <= 0) break;
            if (wide) for (let j = 0; j < n; j++) s += String.fromCharCode(dv.getUint16(p + j * 2, true));
            else for (let j = 0; j < n; j++) s += String.fromCharCode(wb[p + j]);
            p += wide ? n * 2 : n; cch -= n;
          }
          sst.push(s);
          skip(runs * 4 + ext);
        }
        break;
      }
      case 0x00fd: set(dv.getUint16(o, true), dv.getUint16(o + 2, true), (sst[dv.getUint32(o + 6, true)] ?? '').trim()); break; // LABELSST
      case 0x0204: case 0x00d6: { // LABEL / RSTRING
        const cch = dv.getUint16(o + 6, true);
        set(dv.getUint16(o, true), dv.getUint16(o + 2, true), (biff8 ? uniText(o + 8, cch) : bytesText(o + 8, Math.min(cch, len - 8))).trim());
        break;
      }
      case 0x0004: set(dv.getUint16(o, true), dv.getUint16(o + 2, true), bytesText(o + 8, Math.min(wb[o + 7], len - 8)).trim()); break; // LABEL (BIFF2)
      case 0x0203: set(dv.getUint16(o, true), dv.getUint16(o + 2, true), numText(dv.getFloat64(o + 6, true))); break; // NUMBER
      case 0x0003: set(dv.getUint16(o, true), dv.getUint16(o + 2, true), numText(dv.getFloat64(o + 7, true))); break; // NUMBER (BIFF2)
      case 0x0002: set(dv.getUint16(o, true), dv.getUint16(o + 2, true), String(dv.getUint16(o + 7, true))); break; // INTEGER (BIFF2)
      case 0x027e: set(dv.getUint16(o, true), dv.getUint16(o + 2, true), numText(rkValue(dv.getInt32(o + 6, true)))); break; // RK
      case 0x00bd: { // MULRK: عدة أرقام في صف واحد
        const r = dv.getUint16(o, true), c0 = dv.getUint16(o + 2, true);
        for (let p = o + 4, c = c0; p + 6 <= o + len - 2; p += 6, c++) set(r, c, numText(rkValue(dv.getInt32(p + 2, true))));
        break;
      }
      case 0x0006: case 0x0206: case 0x0406: { // FORMULA: القيمة المحسوبة المحفوظة
        const r = dv.getUint16(o, true), c = dv.getUint16(o + 2, true);
        const vo = biff2 ? o + 7 : o + 6;
        if (dv.getUint16(vo + 6, true) !== 0xffff) { set(r, c, numText(dv.getFloat64(vo, true))); break; }
        if (wb[vo] !== 0) break; // منطقي أو خطأ أو فارغ
        // النتيجة نص: في سجل STRING بعده (قد يسبقه سجل صيغة مشتركة)
        for (let k = i + 1; k < recs.length && k <= i + 3; k++) {
          const n = recs[k];
          if (n.id === 0x0007) set(r, c, bytesText(n.o + 1, Math.min(wb[n.o], n.len - 1)).trim());
          else if (n.id === 0x0207) { const cch = dv.getUint16(n.o, true); set(r, c, (biff8 ? uniText(n.o + 2, cch) : bytesText(n.o + 2, Math.min(cch, n.len - 2))).trim()); }
          else continue;
          break;
        }
        break;
      }
      default:
    }
  }
  const sheet = sheets.find((s) => s.length) || [];
  const rows = [];
  for (const r of sheet) {
    if (!r) continue;
    const row = Array.from(r, (c) => c ?? '');
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}
/** ملف ‎.xls ← صفوف أول ورقة فيها بيانات. */
export function readXls(buf) {
  return readBiff(oleWorkbook(buf));
}

// ---------- جدول HTML و XML (ما تحفظه البرامج القديمة باسم Excel) ----------
const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function htmlText(s) {
  return s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \s]+/g, ' ').trim();
}
/** كل صفوف الجداول في صفحة HTML بترتيبها (الخلية الممتدة colspan تترك أعمدتها فارغة فتبقى الأعمدة متحاذية). */
export function readHtmlTable(html) {
  const rows = [];
  for (const rm of html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/tr>|<\/table>|$)/gi)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<t[dh]\b|<\/t[dh]>|$)/gi)) {
      row.push(htmlText(cm[2]));
      const span = /\bcolspan\s*=\s*["']?(\d+)/i.exec(cm[1]);
      for (let i = 1; i < Math.min(Number(span?.[1] || 1), 50); i++) row.push('');
    }
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}
/** «جدول XML 2003» (SpreadsheetML): أول ورقة. */
export function readSpreadsheetXml(xml) {
  const sheet = /<(?:\w+:)?Worksheet\b[\s\S]*?<\/(?:\w+:)?Worksheet>/i.exec(xml);
  const rows = [];
  for (const rm of (sheet ? sheet[0] : xml).matchAll(/<(?:\w+:)?Row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Row>/gi)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<(?:\w+:)?Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Cell>)/gi)) {
      const at = /\bss:Index="(\d+)"/i.exec(cm[1]);
      if (at) while (row.length < Number(at[1]) - 1) row.push('');
      const d = /<(?:\w+:)?Data\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Data>/i.exec(cm[2] || '');
      row.push(d ? htmlText(d[1]) : '');
    }
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

/**
 * يقرأ ملف جدول من بايتاته: xlsx، xls القديم (97-2003 وما قبله)، جدول HTML أو XML محفوظ باسم Excel،
 * أو نص مفصول (CSV / tab) بترميز UTF-8 أو Windows-1256.
 */
export function readTable(bytes, fileName = '') {
  return readTables(bytes, fileName)[0].rows;
}

/** مثل readTable لكن بكل أوراق الملف التي فيها بيانات: [{ name, rows }] (ورقة واحدة على الأقل، وقد تكون فارغة). */
export function readTables(bytes, fileName = '') {
  const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) {
    const sheets = readXlsxSheets(bytes);
    const full = sheets.filter((s) => s.rows.length);
    return full.length ? full : sheets.slice(0, 1);
  }
  return [{ name: '', rows: readOne(bytes, fileName) }];
}

/** نص JSON (نسخة احتياطية من تطبيق) لا جدول: لو قُرئ كـ CSV لصار كل سطر منه «زبونًا». */
export function looksLikeJson(text) {
  return /^\s*(?:\{\s*(?:"|\}|$)|\[\s*(?:[{["\]]|$))/.test(String(text).replace(/^\ufeff/, ''));
}

function readOne(bytes, fileName) {
  if (bytes.length > 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return readXls(bytes);
  if (/\.xls$/i.test(fileName) && bytes.length > 1 && bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('تعذّرت قراءة ملف ‎.xls — افتحه في Excel واحفظه بصيغة ‎.xlsx ثم أعد المحاولة');
  // BIFF بلا حاوية (Excel 2 إلى 4، وما تكتبه برامج قديمة مباشرة): يبدأ بسجل BOF
  if (bytes.length > 8 && bytes[0] === 0x09 && [0x00, 0x02, 0x04, 0x08].includes(bytes[1]) && bytes[3] === 0 && bytes[2] >= 4 && bytes[2] <= 16) return readBiff(bytes);
  const head = decodeAnsi(bytes.subarray(0, 2048)).toLowerCase();
  const charset = /charset\s*=\s*["']?([\w-]+)/.exec(head) || /encoding\s*=\s*["']([\w-]+)/.exec(head);
  const text = decodeText(bytes, charset ? charset[1] : '');
  if (/<(?:\w+:)?worksheet\b/i.test(text) && /<(?:\w+:)?row\b/i.test(text)) return readSpreadsheetXml(text);
  if (/<table\b/i.test(text) || /<tr\b[\s\S]*<td\b/i.test(text)) return readHtmlTable(text);
  if (looksLikeJson(text)) throw new Error('هذا ملف نسخة احتياطية (JSON) وليس جدولًا. اختر ملف Excel أو CSV');
  return parseCsv(text);
}
