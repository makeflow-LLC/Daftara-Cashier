// النقل من برنامج محاسبة آخر — «الأصيل الذهبي» أولًا (نقي: لا DOM ولا قاعدة بيانات).
// الأصيل يصدّر أي دليل أو تقرير إلى Excel؛ هذا الملف يفهم ما يخرج منه مهما كان شكله:
//   - أسطر عنوان فوق الجدول (اسم الشركة، اسم التقرير، التاريخ) وسطر مجموع تحته، وعناوين تتكرر في كل صفحة
//   - أسماء الأعمدة بمصطلحات الأصيل: المادة، المجموعة، سعر المستهلك، مدين/دائن…
//   - أرقام بفواصل آلاف، سالب بين قوسين أو بإشارة بعد الرقم، وكلمة «مدين/دائن» بجانب الرصيد
// المخرجات جاهزة للحفظ: مال بأصغر وحدة، كميات بالألف.
import { parseDecimal } from './money.js';
import { currency as currencyOf } from './currency.js';
import { normalizeArabic, normalizeBarcode, isAcceptableBarcode } from './product.js';
import { QTY_SCALE } from './units.js';
import { costFields, costValue, fineCost } from './stock.js';

/** ملاحظة كل حركة وقيد يكتبه النقل (بها يُعرف ما جاء من الأصيل). */
export const MIGRATE_NOTE = 'نقل من الأصيل';
/** customers.source للزبون المنقول. */
export const MIGRATE_SOURCE = 'aseel';
/** الملاحظة والمصدر لما يدخل من ملف Excel عادي (ملف المحل نفسه، لا تقرير الأصيل). */
export const EXCEL_NOTE = 'استيراد من Excel';
export const EXCEL_SOURCE = 'excel';

// ---------- الحقول وما يدل عليها في عناوين الأعمدة ----------
// hints: الأخص أولًا. not: كلمات تمنع العمود عن هذا الحقل («اسم المجموعة» ليس اسم المادة).
// last: خذ آخر عمود مطابق (ميزان المراجعة: رصيد سابق، حركة، ثم الرصيد النهائي مدين/دائن).
export const field = (key, label, hints, { not = [], required = false, last = false, main = false } = {}) => Object.freeze({
  key, label, required, last, main, hints: hints.map(normalizeArabic), not: not.map(normalizeArabic),
});

export const ITEM_FIELDS = Object.freeze([
  field('name', 'اسم الصنف', ['اسم المادة', 'اسم الصنف', 'اسم المنتج', 'اسم السلعة', 'المادة', 'الصنف', 'البيان', 'الاسم', 'اسم', 'item name', 'name', 'description', 'item'],
    { required: true, main: true, not: ['رقم', 'رمز', 'كود', 'مجموع', 'وحد', 'مستودع', 'مخزن', 'لاتيني', 'اجنبي', 'انجليزي', 'تصنيف', 'فئة', 'قسم', 'code', 'group', 'unit'] }),
  field('sell_price', 'سعر البيع', ['سعر المستهلك', 'سعر المبيع', 'سعر البيع', 'سعر المفرق', 'المستهلك', 'مستهلك', 'مفرق', 'قطاعي', 'مبيع', 'بيع', 'السعر', 'سعر', 'retail', 'sell', 'sale', 'price'],
    { main: true, not: ['شراء', 'تكلف', 'كلف', 'جمل', 'موزع', 'تصدير', 'وسطي', 'قيم', 'اجمالي', 'cost', 'purchase', 'buy', 'wholesale', 'total'] }),
  field('cost_price', 'سعر التكلفة', ['سعر الكلفة', 'سعر التكلفة', 'الكلفة', 'التكلفة', 'كلفة', 'تكلفة', 'سعر الشراء', 'اخر شراء', 'شراء', 'السعر الوسطي', 'وسطي', 'cost', 'purchase', 'buy'],
    { main: true, not: ['قيم', 'اجمالي', 'total'] }),
  field('qty', 'الكمية الموجودة', ['الكمية الحالية', 'الرصيد الحالي', 'رصيد المادة', 'الكمية', 'كمية', 'الرصيد', 'رصيد', 'المخزون', 'الموجود', 'العدد', 'quantity', 'qty', 'stock', 'balance'],
    { main: true, not: ['قيم', 'سعر', 'الحد', 'ادنى', 'اعلى', 'طلب', 'مدين', 'دائن', 'value', 'min', 'max'] }),
  field('barcode', 'الباركود', ['الباركود', 'باركود', 'بار كود', 'الرمز الشريطي', 'الرقم الدولي', 'barcode', 'ean', 'upc'], { main: true }),
  field('category', 'المجموعة (التصنيف)', ['اسم المجموعة', 'المجموعة', 'مجموعة', 'التصنيف', 'تصنيف', 'الفئة', 'فئة', 'القسم', 'قسم', 'الصنف الرئيسي', 'category', 'group'],
    { main: true, not: ['رمز', 'رقم', 'كود', 'code'] }),
  field('code', 'رمز المادة', ['رمز المادة', 'رقم المادة', 'رمز الصنف', 'رقم الصنف', 'كود الصنف', 'كود المادة', 'الرمز', 'رمز', 'الكود', 'كود', 'item code', 'code', 'sku'],
    { not: ['باركود', 'شريطي', 'دولي', 'مجموع', 'مستودع', 'مخزن', 'barcode', 'group'] }),
  field('unit', 'الوحدة', ['الوحدة الاولى', 'الوحدة الاساسية', 'الوحدة الصغرى', 'وحدة القياس', 'الوحدة', 'وحدة', 'unit'],
    { not: ['ثاني', 'ثالث', 'كبر', 'سعر', 'معامل', 'تحويل', 'تعادل', '2', '3'] }),
  field('pack_name', 'الوحدة الثانية (كرتونة)', ['الوحدة الثانية', 'الوحدة الكبرى', 'الوحدة 2', 'وحدة 2', 'وحدة ثانية', 'العبوة', 'unit 2', 'unit2'], { not: ['سعر', 'معامل', 'تحويل', 'تعادل'] }),
  field('pack_factor', 'كم قطعة في الوحدة الثانية', ['معامل التحويل', 'عامل التحويل', 'التعادل', 'تعادل', 'معامل', 'التعبئة', 'عدد القطع', 'في الكرتون', 'factor'], { not: ['سعر'] }),
  field('low_stock', 'الحد الأدنى للمخزون', ['الحد الادنى', 'حد ادنى', 'حد الطلب', 'الحد الادني', 'minimum', 'min']),
]);

export const PARTY_FIELDS = Object.freeze([
  field('name', 'الاسم', ['اسم الحساب', 'اسم الزبون', 'اسم العميل', 'اسم المورد', 'اسم التاجر', 'اسم المشتري', 'اسم الشخص', 'الحساب', 'الزبون', 'العميل', 'المورد', 'المشتري', 'المدين', 'البيان', 'الاسم', 'اسم', 'account name', 'customer', 'client', 'supplier', 'name', 'account'],
    { required: true, main: true, not: ['رقم', 'رمز', 'كود', 'نوع', 'لاتيني', 'اجنبي', 'انجليزي', 'code'] }),
  field('debit', 'مدين (عليه)', ['الرصيد مدين', 'رصيد مدين', 'مدين', 'عليه', 'debit'], { main: true, last: true, not: ['دائن', 'اسم', 'المدين'] }),
  field('credit', 'دائن (له)', ['الرصيد دائن', 'رصيد دائن', 'دائن', 'له', 'credit'], { main: true, last: true, not: ['مدين', 'limit'] }),
  field('balance', 'الرصيد (عمود واحد)', ['الرصيد الحالي', 'الرصيد النهائي', 'صافي الرصيد', 'المبلغ المستحق', 'المبلغ المتبقي', 'المبلغ المطلوب', 'الرصيد', 'رصيد', 'المديونية', 'مديونية', 'المستحق', 'المتبقي', 'الباقي', 'الذمة', 'الدين', 'الديون', 'دين', 'الصافي', 'المبلغ', 'الحساب', 'balance', 'outstanding', 'amount due', 'debt', 'owed', 'due', 'amount'],
    { main: true, last: true, not: ['مدين', 'دائن', 'نوع', 'طبيع', 'سابق', 'افتتاح', 'اول', 'اسم', 'رقم', 'رمز', 'كود', 'تاريخ', 'حد', 'سقف', 'مدفوع', 'date', 'limit', 'paid'] }),
  field('phone', 'رقم الجوال', ['رقم الجوال', 'الجوال', 'جوال', 'الموبايل', 'موبايل', 'المحمول', 'الخليوي', 'رقم الهاتف', 'الهاتف', 'هاتف', 'تلفون', 'تليفون', 'واتساب', 'واتس', 'رقم التواصل', 'التواصل', 'الرقم', 'whatsapp', 'mobile', 'phone', 'contact', 'tel'], { main: true, not: ['حساب', 'هوي', 'ضريب', 'وطني', 'مسلسل', 'تسلسل'] }),
  field('code', 'رمز الحساب', ['رمز الحساب', 'رقم الحساب', 'رمز الزبون', 'رقم الزبون', 'الرمز', 'رمز', 'الكود', 'كود', 'account code', 'code'],
    { not: ['هاتف', 'جوال', 'موبايل', 'تلفون', 'تليفون', 'محمول', 'خليوي', 'ضريب', 'هوي', 'phone', 'mobile'] }),
  field('nature', 'نوع الرصيد (مدين/دائن)', ['نوع الرصيد', 'طبيعة الرصيد', 'طبيعة الحساب', 'مدين/دائن', 'طبيعة']),
  field('note', 'العنوان أو ملاحظة', ['العنوان', 'عنوان', 'ملاحظات', 'ملاحظة', 'address', 'notes', 'note']),
]);

export const fieldsOf = (kind) => (kind === 'items' ? ITEM_FIELDS : PARTY_FIELDS);

// ---------- الأرقام ----------
/** الأرقام العربية والفارسية ← غربية، وما عداها كما هو (المسافات تبقى، بعكس normalizeDigits). */
export const WESTERN = (s) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

/**
 * نص رقم كما يظهر في التقارير ← نص عشري نظيف ("-1234.5") أو null:
 * «1,234.50»، «1.234,50»، «(120.00)»، «120-»، «12.5 ₪»، «٣٫٥»، «6.29E+12».
 */
export function cleanNumber(raw) {
  let s = WESTERN(String(raw ?? '')).replace(/[\s ‎‏‪-‮]/g, '').replace(/٫/g, '.').replace(/[٬']/g, '');
  s = s.replace(/^[^\d.,()+\-−]+|[^\d.,()+\-−]+$/g, '').replace(/−/g, '-');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/^[+-]/.test(s)) { if (s[0] === '-') neg = !neg; s = s.slice(1); }
  if (/[+-]$/.test(s)) { if (s[s.length - 1] === '-') neg = !neg; s = s.slice(0, -1); }
  if (/^\d+(\.\d+)?e[+-]?\d+$/i.test(s)) {
    const v = Number(s);
    if (!Number.isFinite(v) || Math.abs(v) > 1e15) return null;
    s = v.toFixed(6);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const dot = s.includes('.'), comma = s.includes(',');
  if (dot && comma) s = s.lastIndexOf('.') > s.lastIndexOf(',') ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  else if (comma) s = /^\d{1,3}(,\d{3})+$/.test(s) || s.split(',').length > 2 ? s.replace(/,/g, '') : s.replace(',', '.');
  else if (dot && s.split('.').length > 2) s = s.replace(/\./g, '');
  return (neg ? '-' : '') + s;
}

/** رقم من تقرير ← عدد صحيح بـ places منازل (null إن لم يكن رقمًا). */
export function parseNumber(raw, places) {
  const s = cleanNumber(raw);
  return s === null ? null : parseDecimal(s, places);
}

/** رمز أو باركود كما يحفظه Excel: «6291003000017.0» و «6.291003E+12» و «'0105» ← النص الصحيح. */
export function cleanCode(raw) {
  let s = normalizeBarcode(String(raw ?? '').replace(/[‎‏‪-‮']/g, ''));
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  else if (/^\d+(\.\d+)?e\+?\d+$/i.test(s)) { const v = Number(s); if (Number.isSafeInteger(Math.round(v))) s = String(Math.round(v)); }
  return s;
}

/** رقم جوال من ملف: أرقام فقط، ويعود الصفر الذي يحذفه Excel من أوله (599123456 ← 0599123456). */
export function cleanPhone(raw) {
  const s = WESTERN(String(raw ?? '')).split(/[\/،,;\n]/)[0].replace(/\.0+$/, '');
  const plus = /^\s*\+/.test(s);
  const d = s.replace(/\D/g, '');
  if (d.length < 7 || d.length > 15) return null;
  if (!plus && d.length === 9 && d[0] === '5') return `0${d}`;
  return (plus ? '+' : '') + d;
}

// ---------- العناوين ومطابقة الأعمدة ----------
const isNumeric = (c) => cleanNumber(c) !== null && /^[\d\s.,()+\-−٠-٩٫٬%₪$]+$/.test(String(c));

/** درجة تطابق عنوان عمود (بعد التوحيد) مع حقل: 0 = لا تطابق. المطابق تمامًا أعلى من المحتوي، والتلميح الأخص أعلى. */
export function headerScore(header, f) {
  const h = normalizeArabic(header).replace(/[:：*#]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!h || h.length > 40) return 0;
  const exact = f.hints.indexOf(h);
  if (exact >= 0) return 2000 - exact;
  if (f.not.some((n) => h.includes(n))) return 0;
  for (let i = 0; i < f.hints.length; i++) {
    const hint = f.hints[i];
    // تلميح من كلمة قصيرة (min، ean، رقم…) يطابق كلمة كاملة لا جزءًا من كلمة
    if (hint.length <= 3 ? h.split(' ').includes(hint) : h.includes(hint)) return 1000 - i;
  }
  return 0;
}

/** أي عمود لكل حقل؟ { name: 1, sell_price: 6, … } (‎-1 = غير موجود). الأقوى تطابقًا يأخذ عموده أولًا. */
export function guessMapping(headers, fields) {
  const pairs = [];
  headers.forEach((hd, col) => {
    for (const f of fields) {
      const s = headerScore(hd, f);
      if (s > 0) pairs.push({ key: f.key, col, score: s + (f.last ? col : -col) / 1000 });
    }
  });
  pairs.sort((a, b) => b.score - a.score);
  const map = Object.fromEntries(fields.map((f) => [f.key, -1]));
  const used = new Set();
  for (const p of pairs) {
    if (map[p.key] >= 0 || used.has(p.col)) continue;
    map[p.key] = p.col;
    used.add(p.col);
  }
  return map;
}

/**
 * سطر العناوين بين أول الأسطر: الذي تطابق خلاياه أكثر عدد من الحقول (حقلان على الأقل).
 * يرجع رقمه (من 0) أو ‎-1 إن لم يُعرف.
 */
export function findHeaderRow(rows, fields, scan = 60) {
  let best = -1, bestScore = 1;
  for (let i = 0; i < Math.min(rows.length, scan); i++) {
    const cells = rows[i].filter((c) => c !== '' && !isNumeric(c));
    if (cells.length < 2) continue;
    const hit = fields.filter((f) => cells.some((c) => headerScore(c, f) > 0)).length;
    if (hit > bestScore) { best = i; bestScore = hit; }
  }
  return best;
}

const SERIAL = (vals) => vals.length >= 3 && vals.filter((v, i) => i > 0 && Number(cleanNumber(v)) === Number(cleanNumber(vals[i - 1])) + 1).length >= (vals.length - 1) * 0.8;

/**
 * ملف بلا عناوين (أو بعناوين لا نعرفها): أي عمود لكل حقل من محتواه؟
 * الاسم = العمود الذي أكثره نص؛ الجوال = أرقام بشكل جوال؛ الباركود = أرقام طويلة؛ السعر أو الرصيد = أول عمود أرقام ليس ترقيمًا (1، 2، 3…).
 * يرجع { name: 0, … } بما عُرف فقط.
 */
export function guessByContent(rows, kind) {
  const sample = rows.slice(0, 60);
  const width = sample.reduce((m, r) => Math.max(m, r.length), 0);
  const cols = Array.from({ length: width }, (_, i) => {
    const vals = sample.map((r) => String(r[i] ?? '').trim()).filter((v) => v !== '');
    const nums = vals.filter(isNumeric);
    const digits = (v) => cleanCode(v).replace(/^\+/, '');
    return {
      i, n: vals.length, text: vals.length - nums.length, len: vals.reduce((a, v) => a + v.length, 0) / (vals.length || 1),
      num: nums.length, serial: SERIAL(nums),
      phone: vals.filter((v) => /^\d{9,13}$/.test(digits(v)) && /^(0|5|97|96|20|00)/.test(digits(v)) && cleanPhone(v)).length,
      code: vals.filter((v) => /^\d{8,14}$/.test(digits(v))).length,
    };
  }).filter((c) => c.n > 0);
  const out = {};
  const used = new Set();
  const take = (key, c) => { if (c) { out[key] = c.i; used.add(c.i); } };
  const most = (c) => c.n >= sample.length * 0.3;
  take('name', cols.filter((c) => c.text >= c.n * 0.6).sort((a, b) => b.text - a.text || b.len - a.len)[0]);
  const free = () => cols.filter((c) => !used.has(c.i) && most(c));
  if (kind === 'items') take('barcode', free().find((c) => c.code >= c.n * 0.5));
  else take('phone', free().find((c) => c.phone >= c.n * 0.5));
  take(kind === 'items' ? 'sell_price' : 'balance', free().find((c) => c.num >= c.n * 0.6 && !c.serial && c.code < c.n * 0.5));
  return out;
}

/**
 * يفهم جدولًا خامًا: أين العناوين، وأي عمود لكل حقل.
 * يرجع { headerRow, dataStart, headers, mapping, width }. headerRow = ‎-1: بلا عناوين (الأعمدة تُخمَّن من محتواها: guessed، وتُصحَّح يدويًا).
 * العناوين على سطرين (ميزان المراجعة: «الرصيد» فوق «مدين | دائن») تُدمج: «الرصيد مدين»، «دائن».
 */
export function analyzeTable(rows, kind, headerRow = null) {
  const fields = fieldsOf(kind);
  const width = rows.slice(0, 200).reduce((m, r) => Math.max(m, r.length), 0);
  let at = headerRow === null ? findHeaderRow(rows, fields) : headerRow;
  // ملف بسيط بعمود أو عمودين: السطر الأول عناوين إن خلا من الأرقام
  if (headerRow === null && at < 0 && rows.length > 1 && rows[0].some((c) => c !== '') && rows[0].every((c) => c === '' || !isNumeric(c)) && rows[0].some((c) => fields.some((f) => headerScore(c, f) > 0))) at = 0;
  if (at < 0 || !rows[at]) return { headerRow: -1, dataStart: 0, headers: Array.from({ length: width }, () => ''), mapping: { ...Object.fromEntries(fields.map((f) => [f.key, -1])), ...guessByContent(rows, kind) }, width, guessed: true };
  const cellAt = (r, i) => String((rows[r] || [])[i] ?? '').trim();
  const sub = rows[at + 1] || [];
  const subCells = sub.filter((c) => c !== '');
  const two = subCells.length > 0 && subCells.every((c) => !isNumeric(c)) && subCells.some((c) => fields.some((f) => headerScore(c, f) > 0));
  const headers = Array.from({ length: width }, (_, i) => (two ? `${cellAt(at, i)} ${cellAt(at + 1, i)}`.trim() : cellAt(at, i)));
  const dataStart = at + (two ? 2 : 1);
  const mapping = guessMapping(headers, fields);
  // عناوين وُجدت لكن عمود الاسم بعنوان لا نعرفه («التفاصيل»، «من»…): نأخذه من محتواه
  if (mapping.name < 0) {
    const g = guessByContent(rows.slice(dataStart), kind);
    if (g.name >= 0 && !Object.values(mapping).includes(g.name)) mapping.name = g.name;
  }
  return { headerRow: at, dataStart, headers, mapping, width };
}

/**
 * ملف بعدة أوراق: أي ورقة فيها الجدول المطلوب؟ التي عُرف فيها عمود الاسم ولها أكثر أسطر؛ وإلا فأكبر ورقة.
 * tables: [{ name, rows }]. يرجع رقم الورقة (من 0).
 */
export function bestTable(tables, kind) {
  let best = 0, bestScore = -1;
  tables.forEach((t, i) => {
    const info = analyzeTable(t.rows, kind);
    const hits = Object.values(info.mapping).filter((c) => c >= 0).length;
    const score = (info.mapping.name >= 0 ? 1e9 : 0) + Math.min(hits, 9) * 1e7 + Math.max(0, t.rows.length - info.dataStart);
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}

const TOTAL_ROW = /^(ال)?(مجموع|مجاميع|اجمالي|اجماليات)( |:|$)|^(grand )?total( |:|$)/;
/** سطر مجموع في آخر التقرير؟ */
export const isTotalRow = (name) => TOTAL_ROW.test(normalizeArabic(name));

const GROUP_LABEL = /^(اسم )?(ال)?مجموع[ةه]\s*[:：-]\s*/;
export const oneLine = (s, max) => String(s ?? '').replace(/[\s ]+/g, ' ').trim().slice(0, max);

/** وحدة الأصيل ← وحدة دفترة كاشير (ما لا يُعرف = قطعة). */
export function unitOf(text) {
  const t = normalizeArabic(text);
  if (!t) return 'piece';
  if (/كغ|كجم|كيلو|\bkg\b|^ك$/.test(t)) return 'kg';
  if (/اوقيه|وقيه/.test(t)) return 'ounce';
  if (/غرام|جرام|^غم$|^جم$|^غ$|\bgram\b|^g$|^gr$/.test(t)) return 'gram';
  if (/^(ال)?متر|\bmeter\b|^م$|^m$/.test(t)) return 'meter';
  if (/^(ال)?(مل|ملل|ملي|مللي|ملليلتر|مليلتر|ميليلتر|ml|cc)( |$|\.)/.test(t)) return 'ml';
  if (/لتر|ليتر|\bliter\b|\blitre\b|^ل$|^l$/.test(t)) return 'liter';
  return 'piece';
}

// ---------- الأصناف ----------
/**
 * صفوف البيانات (بعد سطر العناوين) ← أصناف جاهزة للحفظ.
 * options: currency، codeAsBarcode (رمز المادة باركودًا لما لا باركود له)، headers (لتخطّي العناوين المكررة في كل صفحة)،
 *          offset (رقم أول صف في الملف، لرسائل التخطّي).
 * يرجع { items, skipped: [{ row, reason }], stats }.
 */
export function rowsToItems(rows, mapping, { currency = 'ILS', codeAsBarcode = false, headers = null, offset = 1 } = {}) {
  const places = currencyOf(currency).minor;
  const has = (k) => mapping[k] >= 0;
  const cell = (r, k) => (has(k) ? String(r[mapping[k]] ?? '').trim() : '');
  const mapped = Object.values(mapping).filter((c) => c >= 0).length;
  const headName = headers && has('name') ? normalizeArabic(headers[mapping.name]) : null;
  const items = [];
  const skipped = [];
  const stats = { noPrice: 0, negQty: 0, dupBarcode: 0, withQty: 0, withBarcode: 0, stockCost: 0, stockSell: 0, groups: 0 };
  const byBarcode = new Map();
  const plainNames = new Set();
  let group = null;
  rows.forEach((r, i) => {
    const row = offset + i;
    const filled = r.filter((c) => String(c ?? '').trim() !== '');
    // تقرير مرتب حسب المجموعات: سطر فيه اسم المجموعة وحده، وتحته موادها
    // (صنف ليس له إلا اسمه يبقى صنفًا: سطر المجموعة خارج عمود الاسم، أو يبدأ بكلمة «المجموعة»)
    if (!has('category') && mapped >= 3 && filled.length === 1 && !isNumeric(filled[0])) {
      const text = oneLine(filled[0], 60);
      const labelled = GROUP_LABEL.test(text);
      if (labelled || String(r[mapping.name] ?? '').trim() === '') {
        const g = text.replace(GROUP_LABEL, '');
        if (g && !isTotalRow(g)) { group = g; stats.groups++; }
        return;
      }
    }
    const name = oneLine(cell(r, 'name'), 120);
    if (!name || isTotalRow(name) || (headName && normalizeArabic(name) === headName)) return;
    if (isNumeric(name) && filled.length <= 2) return; // ترقيم صفحات وأسطر مجاميع بلا اسم
    const sell = parseNumber(cell(r, 'sell_price'), places);
    const fine = parseNumber(cell(r, 'cost_price'), places + 3); // بأجزاء الأغورة: 0.0347 للحبة
    const cost = costFields(fine !== null && fine > 0 ? fine : 0, 'cost_price');
    let qty = parseNumber(cell(r, 'qty'), 3);
    if (qty !== null && qty < 0) { qty = 0; stats.negQty++; }
    const code = cleanCode(cell(r, 'code'));
    let barcode = cleanCode(cell(r, 'barcode'));
    if (!isAcceptableBarcode(barcode) || /^0+$/.test(barcode)) barcode = null;
    if (!barcode && codeAsBarcode && isAcceptableBarcode(code) && !/^0+$/.test(code)) barcode = code;
    const key = normalizeArabic(name);
    if (barcode && byBarcode.has(barcode)) {
      if (byBarcode.get(barcode) === key) { skipped.push({ row, reason: `«${name}»: مكرر في الملف` }); return; }
      barcode = null; stats.dupBarcode++;
    }
    if (!barcode && plainNames.has(key)) { skipped.push({ row, reason: `«${name}»: الاسم مكرر في الملف بلا باركود يميّزه` }); return; }
    if (barcode) byBarcode.set(barcode, key); else plainNames.add(key);
    const factor = parseNumber(cell(r, 'pack_factor'), 3);
    const low = parseNumber(cell(r, 'low_stock'), 3);
    const it = {
      name, barcode, code: code || null,
      sell_price: sell !== null && sell > 0 ? sell : 0,
      cost_price: cost.cost_price, ...(cost.cost_milli ? { cost_milli: cost.cost_milli } : {}),
      qty: qty !== null && qty > 0 ? qty : 0, ...(qty === null ? { qtyBlank: true } : {}),
      category: oneLine(cell(r, 'category'), 60) || group,
      unit: unitOf(cell(r, 'unit')),
      pack: factor !== null && factor > QTY_SCALE && factor <= 100000 * QTY_SCALE ? { name: oneLine(cell(r, 'pack_name'), 30) || 'كرتونة', factor } : null,
      low_stock: low !== null && low > 0 ? low : null,
    };
    if (!it.sell_price) stats.noPrice++;
    if (it.qty) { stats.withQty++; stats.stockCost += costValue(it.qty, fineCost(it.cost_price, it.cost_milli)); stats.stockSell += Math.round((it.qty * it.sell_price) / QTY_SCALE); }
    if (it.barcode) stats.withBarcode++;
    items.push(it);
  });
  return { items, skipped, stats };
}

/**
 * ماذا يُفعل بكل صنف من الملف مقابل ما في التطبيق؟ (نقي — الحفظ في features/tools/migrate-repo.js)
 * existing: [{ id, name, barcode, sell_price, cost_price, category_id, qty, touched }] الأصناف غير المحذوفة.
 *   touched = للصنف حركات غير رصيده الافتتاحي (بيع، شراء، جرد…): كميته لا تُمسّ.
 * packBarcodes: باركودات العبوات (لا يأخذها صنف جديد).
 * options: update (حدّث الموجود)، hasQty (في الملف عمود كمية).
 * يرجع { add: [item], change: [{ id, item, set, qtyDiff }], same, keptQty }. same = موجود لا يتغيّر فيه شيء؛ keptQty = كميته في الملف مختلفة وبقيت.
 */
export function planItems(items, existing, { update = true, hasQty = false, packBarcodes = [] } = {}) {
  const byBarcode = new Map();
  const byName = new Map();
  for (const p of existing) {
    if (p.barcode) byBarcode.set(p.barcode, p);
    const k = normalizeArabic(p.name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(p);
  }
  const packs = new Set(packBarcodes);
  const claimed = new Set();
  const out = { add: [], change: [], same: 0, keptQty: 0 };
  for (const it of items) {
    if (it.barcode && packs.has(it.barcode)) { out.same++; continue; } // باركود كرتونة صنف موجود
    let found = it.barcode ? byBarcode.get(it.barcode) : null;
    if (found && claimed.has(found.id)) { out.same++; continue; } // صاحب هذا الباركود طابقه سطر سابق بالاسم
    if (!found) {
      const same = (byName.get(normalizeArabic(it.name)) || []).filter((p) => !claimed.has(p.id));
      // بالاسم: صنف بلا باركود أولًا (نُقل سابقًا من ملف بلا باركودات)، ولا نخلط صنفين بباركودين مختلفين
      found = same.find((p) => !p.barcode) || (it.barcode ? null : same[0]) || null;
    }
    if (!found) { out.add.push(it); continue; }
    claimed.add(found.id);
    if (!update) { out.same++; continue; }
    const set = {};
    if (it.sell_price > 0 && it.sell_price !== found.sell_price) set.sell_price = it.sell_price;
    const cost = fineCost(it.cost_price, it.cost_milli);
    if (cost > 0 && cost !== fineCost(found.cost_price, found.cost_milli)) Object.assign(set, { cost_price: it.cost_price }, it.cost_milli || found.cost_milli ? { cost_milli: it.cost_milli ?? null } : {});
    if (it.barcode && !found.barcode && !byBarcode.has(it.barcode)) { set.barcode = it.barcode; byBarcode.set(it.barcode, found); }
    let qtyDiff = 0, kept = false;
    // خانة كمية فارغة في الملف لا تصفّر الموجود
    if (hasQty && !it.qtyBlank && it.qty !== found.qty) { if (found.touched) kept = true; else qtyDiff = it.qty - found.qty; }
    if (kept) out.keptQty++;
    if (Object.keys(set).length || qtyDiff) out.change.push({ id: found.id, item: it, set, qtyDiff });
    else if (!kept) out.same++;
  }
  return out;
}

// ---------- الزبائن والموردون وأرصدتهم ----------
/**
 * صفوف البيانات ← زبائن أو موردون بأرصدتهم.
 * balance موجب دائمًا بمعنى «دين»: على الزبون للمحل (kind = customer)، أو على المحل للمورد (kind = supplier).
 * مصدر الرصيد: عمودا مدين ودائن، أو عمود واحد بإشارة (ومعه عمود «مدين/دائن» أو الكلمة بجانب الرقم إن وُجدت).
 * عمود واحد بلا ما يدل على طبيعته: إن كان أغلب الأرصدة سالبًا فالتقرير يكتبها معكوسة فنعكسها (autoFlipped).
 * options: kind، currency، flip (يعكس صاحب المحل الإشارة بيده)، onlyWithBalance، headers، offset.
 * يرجع { list: [{ ref, code, name, phone, note, balance }], skipped, stats }.
 */
export function rowsToParties(rows, mapping, { kind = 'customer', currency = 'ILS', flip = false, onlyWithBalance = false, headers = null, offset = 1 } = {}) {
  const places = currencyOf(currency).minor;
  const has = (k) => mapping[k] >= 0;
  const cell = (r, k) => (has(k) ? String(r[mapping[k]] ?? '').trim() : '');
  const headName = headers && has('name') ? normalizeArabic(headers[mapping.name]) : null;
  const twoCols = has('debit') || has('credit');
  // (normalizeArabic يكتب «دائن» ← «داين»)
  const natureOf = (t) => { const n = normalizeArabic(t); return /داين|\bcr\b|credit/.test(n) ? -1 : /مدين|\bdr\b|debit/.test(n) ? 1 : 0; };
  const raw = [];
  const skipped = [];
  const seen = new Set();
  let known = twoCols, neg = 0, pos = 0;
  rows.forEach((r, i) => {
    const row = offset + i;
    const name = oneLine(cell(r, 'name'), 120);
    if (!name || isTotalRow(name) || (headName && normalizeArabic(name) === headName)) return;
    if (isNumeric(name) && r.filter((c) => String(c ?? '').trim() !== '').length <= 2) return;
    // debit: الرصيد بمعنى «مدين موجب» (على صاحب الحساب)
    let debit = 0;
    if (twoCols) debit = (parseNumber(cell(r, 'debit'), places) || 0) - (parseNumber(cell(r, 'credit'), places) || 0);
    else if (has('balance')) {
      const text = cell(r, 'balance');
      const v = parseNumber(text, places) || 0;
      const n = natureOf(cell(r, 'nature')) || natureOf(text);
      if (n) { known = true; debit = n * Math.abs(v); } else debit = v;
    }
    if (debit < 0) neg++; else if (debit > 0) pos++;
    const code = cleanCode(cell(r, 'code'));
    const ref = code ? `c:${code}` : `n:${normalizeArabic(name)}`;
    if (seen.has(ref)) { skipped.push({ row, reason: `«${name}»: مكرر في الملف` }); return; }
    seen.add(ref);
    raw.push({ ref, code: code || null, name, phone: cleanPhone(cell(r, 'phone')), note: oneLine(cell(r, 'note'), 200) || null, debit });
  });
  // طبيعة الرصيد معروفة: الزبون مدين = عليه، والمورد دائن = له علينا. غير معروفة: الأغلب هو «الدين».
  const autoFlipped = !known && neg > pos;
  const sign = (known ? (kind === 'supplier' ? -1 : 1) : autoFlipped ? -1 : 1) * (flip ? -1 : 1);
  const stats = { owed: 0, credit: 0, withBalance: 0, autoFlipped, signKnown: known, hasBalance: twoCols || has('balance') };
  const list = [];
  for (const p of raw) {
    const balance = sign * p.debit || 0;
    if (onlyWithBalance && !balance) continue;
    if (balance > 0) stats.owed += balance; else stats.credit -= balance;
    if (balance) stats.withBalance++;
    list.push({ ref: p.ref, code: p.code, name: p.name, phone: p.phone, note: p.note, balance });
  }
  return { list, skipped, stats };
}

/**
 * ماذا يُفعل بكل اسم من الملف مقابل الموجود؟
 * existing: [{ id, name, ref, phone, balance, touched }] غير المحذوفين. ref = المرجع المحفوظ من نقل سابق (للزبائن).
 *   touched = له حركات غير «رصيد سابق» (بيع آجل، دفعة…): رصيده لا يُمسّ.
 * يرجع { add: [party], change: [{ id, party, diff, phone }], same, kept }.
 */
export function planParties(list, existing, { update = true, hasBalance = true } = {}) {
  const out = { add: [], change: [], same: 0, kept: 0 };
  for (const { party: p, found } of matchParties(list, existing, { hasBalance })) {
    if (!found) { out.add.push(p); continue; }
    if (!update) { out.same++; continue; }
    let diff = 0, kept = false;
    // ملف بلا عمود رصيد (أسماء وجوالات فقط) لا يصفّر الأرصدة الموجودة
    if (hasBalance && p.balance !== found.balance) { if (found.touched) kept = true; else diff = p.balance - found.balance; }
    if (kept) out.kept++;
    const phone = p.phone && !found.phone ? p.phone : null;
    if (diff || phone) out.change.push({ id: found.id, party: p, diff, phone });
    else if (!kept) out.same++;
  }
  return out;
}

/** كل اسم في الملف وحسابه الموجود هنا: [{ party, found: من existing أو null }] بترتيب الملف. */
export function matchParties(list, existing, { hasBalance = true } = {}) {
  const byRef = new Map();
  const byName = new Map();
  for (const e of existing) {
    if (e.ref) byRef.set(e.ref, e);
    const k = normalizeArabic(e.name);
    byName.set(k, [...(byName.get(k) || []), e]);
  }
  const claimed = new Set();
  const refs = new Set(list.map((p) => p.ref).filter(Boolean));
  return list.map((p) => {
    // اسمان متطابقان في الملف (شركتان باسم واحد): كل سطر يأخذ واحدًا منهما بترتيب إدخالهما، فلا تُضاف نسخة ثالثة
    // في كل استيراد. ومن له رمز آخر في هذا الملف يبقى لصاحب رمزه.
    let found = byRef.get(p.ref) || null;
    if (found && claimed.has(found.id)) found = null;
    if (!found) {
      const same = (byName.get(normalizeArabic(p.name)) || []).filter((e) => !claimed.has(e.id) && !(e.ref && e.ref !== p.ref && refs.has(e.ref)));
      found = same.find((e) => hasBalance && e.balance === p.balance) || same[0] || null;
    }
    if (found) claimed.add(found.id);
    return { party: p, found };
  });
}
