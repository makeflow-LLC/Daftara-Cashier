// فواتير المشتريات من ملف Excel (نقي): الملف كما أخرجه البرنامج السابق ← فواتير بموردها وتاريخها وسطورها.
// شكلان يُفهمان بلا ترتيب مسبق: سطر للفاتورة وتحته سطور أصنافها (وعناوين فرعية تتكرر)، أو كل صنف في سطر ومعه
// رقم الفاتورة والتاريخ والمورد. عدة شركات في ملف واحد لا تُفصل: كل فاتورة تذهب لموردها.
// المبلغ المكتوب في الملف هو المعتمد: تكلفة الوحدة = مجموع السطر ÷ كميته، بأجزاء الأغورة.
import { field, guessMapping, findHeaderRow, parseNumber, cleanCode, cleanNumber, isTotalRow, oneLine, unitOf } from './migrate.js';
import { normalizeArabic } from './product.js';
import { currency as currencyOf } from './currency.js';
import { divRound, allocate } from './money.js';
import { isAcceptableBarcode } from './product.js';
import { QTY_SCALE, unitRatio, unit as unitInfo } from './units.js';

export const PURCHASE_FIELDS = Object.freeze([
  field('kind', 'نوع السطر', ['نوع السطر', 'نوع السجل', 'نوع الحركة', 'نوع الفاتورة', 'نوع المستند', 'النوع', 'type']),
  field('number', 'رقم الفاتورة', ['رقم الفاتورة', 'رقم فاتورة', 'رقم المستند', 'رقم السند', 'الفاتورة', 'invoice number', 'invoice no', 'invoice', 'bill'],
    { main: true, not: ['حاله', 'تاريخ', 'نوع', 'اجمالي', 'مجموع', 'قيمه', 'مورد', 'عميل', 'status', 'date', 'total', 'type'] }),
  field('date', 'التاريخ', ['تاريخ الفاتورة', 'التاريخ', 'تاريخ', 'date'], { main: true, not: ['انتهاء', 'صلاحيه', 'استحقاق', 'expiry', 'due'] }),
  field('supplier', 'المورد (الشركة)', ['اسم المورد', 'المورد', 'العميل / المورد', 'العميل/المورد', 'مورد', 'الشركة', 'شركة', 'التاجر', 'اسم الحساب', 'الحساب', 'العميل', 'supplier', 'vendor'],
    { main: true, not: ['رقم', 'هاتف', 'جوال', 'رصيد', 'كود', 'رمز', 'phone'] }),
  field('name', 'اسم الصنف', ['اسم الصنف', 'اسم المادة', 'اسم المنتج', 'الصنف', 'المادة', 'المنتج', 'السلعة', 'البيان', 'item name', 'product', 'description', 'item'],
    { required: true, main: true, not: ['رقم', 'رمز', 'كود', 'مجموعه', 'تصنيف', 'وحده', 'code', 'unit'] }),
  field('barcode', 'الباركود', ['الباركود', 'باركود', 'بار كود', 'رمز الصنف', 'رقم الصنف', 'كود الصنف', 'barcode', 'ean', 'code'], { main: true }),
  field('unit', 'الوحدة', ['الوحدة', 'وحدة', 'unit'], { main: true, not: ['معامل', 'سعر', 'تحويل', 'عدد', 'factor', 'price'] }),
  field('factor', 'معامل الوحدة', ['معامل الوحدة', 'معامل التحويل', 'معامل', 'factor']),
  field('qty', 'الكمية', ['الكمية', 'كمية', 'العدد', 'quantity', 'qty'], { required: true, main: true, not: ['سعر', 'قيمه', 'مجاني', 'بونص', 'price'] }),
  field('price', 'سعر الشراء للوحدة', ['سعر الوحدة', 'سعر الشراء', 'السعر', 'سعر', 'التكلفة', 'price', 'cost'], { main: true, not: ['بيع', 'مستهلك', 'مفرق', 'اجمالي', 'sell', 'total'] }),
  field('discount', 'الخصم', ['الخصم', 'خصم', 'discount']),
  field('tax', 'الضريبة', ['الضريبة', 'ضريبة', 'tax', 'vat'], { not: ['نسبه', 'رقم', '%'] }),
  field('total', 'المجموع', ['الاجمالي', 'اجمالي', 'المجموع', 'المبلغ', 'القيمة', 'الصافي', 'total', 'amount'], { main: true, last: true }),
  field('status', 'حالة الفاتورة', ['حالة الفاتورة', 'الحالة', 'status']),
]);

/** أفضل ورقة وسطر عناوينها. { index, headerRow, headers, mapping, width } أو null إن لم يكن في الملف جدول مشتريات. */
export function findPurchases(tables) {
  let best = null;
  tables.forEach((t, index) => {
    const headerRow = findHeaderRow(t.rows, PURCHASE_FIELDS);
    if (headerRow < 0) return;
    const mapping = guessMapping(t.rows[headerRow], PURCHASE_FIELDS);
    if (mapping.name < 0 || mapping.qty < 0 || (mapping.price < 0 && mapping.total < 0)) return;
    const score = Object.values(mapping).filter((c) => c >= 0).length * 100000 + t.rows.length;
    if (!best || score > best.score) best = { index, headerRow, headers: t.rows[headerRow], mapping, width: t.rows.reduce((m, r) => Math.max(m, r.length), 0), score };
  });
  return best;
}

const pad = (n) => String(n).padStart(2, '0');
const day = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1990 && y < 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
};
/** تاريخ من ملف ← «2026-09-05» أو null: رقم Excel، و 2026-09-05، و 5/9/2026 (اليوم أولًا). */
export function parseDay(raw) {
  const s = String(raw ?? '').replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[‎‏]/g, '').trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000);
    return day(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s);
  if (m) return day(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(s);
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  return day(y, +m[2], +m[1]) || day(y, +m[1], +m[2]);
}

/** «شركة النور » و«شركه النور»: المورد نفسه. */
export const partyKey = (name) => normalizeArabic(name).replace(/\s+/g, ' ').trim();
/** تكلفة الوحدة (بألف جزء من الأغورة) من مجموع السطر وكميته بالألف. */
export const fineOf = (total, qty) => (Number.isSafeInteger(total * 1e6) ? divRound(total * 1e6, qty) : divRound(total * 1000, qty) * 1000);

const NO_SUPPLIER = 'مورد غير مسمّى';
const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);

/**
 * صفوف الورقة ← { invoices, products, suppliers, skipped, notes }.
 *  invoices: [{ number, date, supplier (مفتاحه), total, lines: [{ product (مفتاحه), name, unit, qty, total, row }], row }]
 *  products: [{ key, name, barcode, unit, fine (آخر تكلفة معروفة) }] — الكميات في السطور محوّلة إلى وحدة الصنف.
 *  suppliers: [{ key, name, count, total, from, to }] الأكبر أولًا.
 *  skipped: [{ row, reason }]، notes: [{ row, text }] ما دخل وفيه ما يستحق نظرة.
 */
export function parsePurchases(rows, { mapping, headerRow, headers }, { currency = 'ILS', today = null } = {}) {
  const places = currencyOf(currency).minor;
  const cell = (r, k) => (mapping[k] >= 0 ? String(r[mapping[k]] ?? '').trim() : '');
  const amount = (r, k) => parseNumber(cell(r, k), places);
  const skipped = [], notes = [];
  const drafts = [];
  let cur = null, dropped = false;
  const nested = rows.slice(headerRow + 1).some((r) => !cell(r, 'name') && cell(r, 'number') && (cell(r, 'supplier') || cell(r, 'date')));
  // سم = سنتيمتر مكعب (مل) في ملف فيه سوائل، وإلا سنتيمتر
  const liquids = rows.some((r) => ['ml', 'liter'].includes(unitOf(cell(r, 'unit')))) && mapping.unit >= 0;
  const unitText = (t) => (liquids && /^(سم|سم3|سي سي)$/.test(normalizeArabic(t)) ? 'ml' : unitOf(t));
  const isHeading = (r) => ['name', 'qty', 'unit'].every((k) => mapping[k] < 0 || normalizeArabic(cell(r, k)) === normalizeArabic(headers[mapping[k]] ?? '') || (k !== 'name' && !cell(r, k)));
  const refuse = (kind, status) => (/مرتجع|مردود|return/.test(kind) ? 'مرتجع: سجّله من «مرتجع للتاجر»' : /مبيع|بيع|sale/.test(kind) && !/شراء|مشتر/.test(kind) ? 'فاتورة بيع لا شراء'
    : /ملغ|محذوف|void|cancel/.test(status) ? 'فاتورة ملغاة في الملف' : null);

  function open(r, row) {
    dropped = false;
    const why = refuse(normalizeArabic(cell(r, 'kind')), normalizeArabic(cell(r, 'status')));
    const date = parseDay(cell(r, 'date'));
    const number = cleanCode(cell(r, 'number')) || '';
    const label = number ? `فاتورة ${number}` : 'فاتورة';
    const bad = why || (!date ? 'بلا تاريخ مفهوم' : today && date > today ? 'تاريخها في المستقبل' : null);
    cur = null;
    if (bad) { skipped.push({ row, reason: `${label}: ${bad}` }); dropped = true; return; }
    const supplier = oneLine(cell(r, 'supplier'), 60) || NO_SUPPLIER;
    if (supplier === NO_SUPPLIER) notes.push({ row, text: `${label} بلا مورد: تدخل باسم «${NO_SUPPLIER}»` });
    cur = { number, date, supplierName: supplier, head: nested ? amount(r, 'total') : null, lines: [], row };
    drafts.push(cur);
  }

  let last = { number: '', date: '', supplier: '' };
  const flat = new Map();
  rows.slice(headerRow + 1).forEach((r, i) => {
    const row = headerRow + 2 + i;
    const name = oneLine(cell(r, 'name'), 120);
    if (isHeading(r) && name) return;
    if (/عنوان/.test(cell(r, 'kind'))) return;
    if (!name) {
      if (nested && cell(r, 'number') && (cell(r, 'supplier') || cell(r, 'date'))) open(r, row);
      return;
    }
    if (isTotalRow(name)) return;
    if (!nested) {
      // كل صنف ومعه فاتورته: الفارغ يأخذ ما فوقه
      const now = { number: cell(r, 'number') || last.number, date: cell(r, 'date') || last.date, supplier: cell(r, 'supplier') || last.supplier };
      last = now;
      const key = `${now.number}|${now.date}|${partyKey(now.supplier)}`;
      if (!flat.has(key)) {
        const full = r.slice();
        for (const k of ['number', 'date', 'supplier']) if (mapping[k] >= 0) full[mapping[k]] = now[k];
        open(full, row);
        flat.set(key, cur);
      }
      cur = flat.get(key);
      if (!cur) return;
    }
    if (!cur) { if (!dropped) skipped.push({ row, reason: `«${name}»: لا فاتورة فوقه` }); return; }
    const qty = parseNumber(cell(r, 'qty'), 3);
    if (!(qty > 0)) { skipped.push({ row, reason: `«${name}»: كميته ${cell(r, 'qty') || 'فارغة'}` }); return; }
    const price = amountFine(cell(r, 'price'), places);
    const listed = price === null ? null : divRound(price * qty, 1e6) - (amount(r, 'discount') || 0) + (amount(r, 'tax') || 0);
    let total = amount(r, 'total');
    if (total === null) total = listed;
    if (total === null || total < 0) { skipped.push({ row, reason: `«${name}»: بلا سعر` }); return; }
    if (total === 0) notes.push({ row, text: `«${name}» بسعر صفر: تدخل كميته بلا تكلفة (هدية من المورد؟)` });
    else if (listed !== null && Math.abs(listed - total) > Math.max(2, total * 0.005)) notes.push({ row, text: `«${name}»: السعر × الكمية لا يساوي المجموع المكتوب — اعتمدنا المجموع` });
    const factor = Number(cleanNumber(cell(r, 'factor')) ?? 1);
    if (factor > 0 && factor !== 1) notes.push({ row, text: `«${name}»: معامل الوحدة ${factor} — دخلت الكمية كما كُتبت: ${cell(r, 'qty')}` });
    const raw = cell(r, 'barcode');
    let barcode = /e\+?\d+$/i.test(raw) && Number(raw) > 1e15 ? '' : cleanCode(raw);
    if (raw && !isAcceptableBarcode(barcode)) { if (barcode !== '0') notes.push({ row, text: `«${name}»: باركوده في الملف غير صالح فلم نأخذه` }); barcode = ''; }
    cur.lines.push({ name, barcode: barcode || null, unit: unitText(cell(r, 'unit')), qty, total, row });
  });

  // المجموع المكتوب على الفاتورة هو ما عليك للمورد: فرقه عن سطورها (تقريب أو خصم أو ضريبة) يُوزّع عليها
  const kept = [];
  for (const d of drafts) {
    if (!d.lines.length) { skipped.push({ row: d.row, reason: `فاتورة ${d.number}: بلا أصناف` }); continue; }
    const lines = sum(d.lines, (l) => l.total);
    if (d.head !== null && d.head > 0 && lines > 0 && d.head !== lines) {
      const gap = Math.abs(d.head - lines) / lines;
      if (gap <= 0.35) {
        const shares = allocate(d.head, d.lines.map((l) => l.total));
        d.lines.forEach((l, i) => { l.total = shares[i]; });
        if (Math.abs(d.head - lines) > Math.max(5, d.lines.length)) notes.push({ row: d.row, text: `فاتورة ${d.number}: مجموعها ${d.head < lines ? 'أقل من مجموع سطورها (خصم): وزّعناه' : 'أكثر من مجموع سطورها (ضريبة): وزّعناها'} على أصنافها` });
      } else notes.push({ row: d.row, text: `فاتورة ${d.number}: مجموعها المكتوب بعيد عن مجموع سطورها — اعتمدنا مجموع السطور` });
    }
    kept.push(d);
  }

  // الصنف نفسه بباركوده أو باسمه، على أي فاتورة. وسطر بلا باركود يأخذ صنف اسمه
  const byName = new Map();
  for (const d of kept) for (const l of d.lines) if (l.barcode && !byName.has(normalizeArabic(l.name))) byName.set(normalizeArabic(l.name), l.barcode);
  const products = new Map();
  for (const d of kept) for (const l of d.lines) {
    const code = l.barcode || byName.get(normalizeArabic(l.name)) || null;
    const base = code ? `b:${code}` : `n:${normalizeArabic(l.name)}`;
    // وحدتان لا تتحولان إحداهما إلى الأخرى (علبة ومل): صنفان
    let key = base;
    for (let n = 2; products.has(key) && unitRatio(l.unit, products.get(key).unit) === null; n++) key = `${base}#${n}`;
    const p = products.get(key);
    if (!p) products.set(key, { key, name: key === base ? l.name : `${l.name} (${unitInfo(l.unit).name})`.slice(0, 120), barcode: key === base ? code : null, unit: l.unit, fine: 0 });
    else if (unitRatio(l.unit, p.unit) < QTY_SCALE) p.unit = l.unit; // الأصغر: كل الكميات أعداد به
    l.product = key;
  }
  kept.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row));
  const suppliers = new Map();
  const invoices = kept.map((d) => {
    const key = partyKey(d.supplierName);
    const lines = d.lines.map((l) => {
      const p = products.get(l.product);
      const qty = divRound(l.qty * unitRatio(l.unit, p.unit), QTY_SCALE);
      if (l.total > 0) p.fine = fineOf(l.total, qty);
      return { product: l.product, name: l.name, unit: p.unit, qty, total: l.total, row: l.row };
    });
    const total = sum(lines, (l) => l.total);
    const s = suppliers.get(key) || { key, name: d.supplierName, count: 0, total: 0, from: d.date, to: d.date };
    s.count++; s.total += total; s.to = d.date;
    suppliers.set(key, s);
    return { number: d.number, date: d.date, supplier: key, total, lines, row: d.row };
  });
  return { invoices, products: [...products.values()], suppliers: [...suppliers.values()].sort((a, b) => b.total - a.total), skipped: skipped.sort((a, b) => a.row - b.row), notes: notes.sort((a, b) => a.row - b.row) };
}

/** السعر كما كُتب (0.054 للمل) بألف جزء من أصغر وحدة للعملة. */
function amountFine(raw, places) { return parseNumber(raw, places + 3); }

/**
 * صنف الملف ← الصنف الموجود هنا: بباركوده (أو باركود إضافي له، أو باركود عبوته) ثم باسمه.
 * existing: [{ id, name, unit, fine, codes: [], packs: [{ barcode, factor }] }] بلا الموديلات.
 * يرجع Map(key → { id, ratio }): ratio بالألف، كم وحدة عنده في وحدة الملف. odd: تكلفته هنا بعيدة عن تكلفة الملف.
 */
export function matchProducts(products, existing) {
  const byCode = new Map(), byPack = new Map(), byName = new Map();
  for (const e of existing) {
    for (const c of e.codes) if (c && !byCode.has(c)) byCode.set(c, e);
    for (const k of e.packs) if (k.barcode && !byPack.has(k.barcode)) byPack.set(k.barcode, { e, factor: k.factor });
    const n = normalizeArabic(e.name);
    if (!byName.has(n)) byName.set(n, e);
  }
  const out = new Map();
  for (const p of products) {
    const pack = p.barcode && !byCode.has(p.barcode) ? byPack.get(p.barcode) : null;
    const e = (p.barcode && byCode.get(p.barcode)) || pack?.e || byName.get(normalizeArabic(p.name));
    if (!e) continue;
    // قطعة هنا ومل في الملف (أدخلها بالمل واختار «قطعة»): العدد نفسه
    const ratio = pack ? pack.factor : unitRatio(p.unit, e.unit) ?? QTY_SCALE;
    const mine = p.fine ? divRound(p.fine * QTY_SCALE, ratio) : 0;
    const odd = mine > 0 && e.fine > 0 && (mine > e.fine * 5 || e.fine > mine * 5);
    out.set(p.key, { id: e.id, ratio, odd });
  }
  return out;
}
