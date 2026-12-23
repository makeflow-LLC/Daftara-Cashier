// ما قُرئ من صورة (نقي): فاتورة شراء، إشعار تحويل، أو كشف حساب. النموذج ينقل ما يراه، وهنا يُنظَّف ويُفحص
// ويُطابَق بأصناف المحل. لا شيء يُحفظ من هنا: كل نتيجة تُعرض للمراجعة أولًا.
import { normalizeArabic } from './product.js';
import { QTY_SCALE, lineAmount } from './units.js';
import { CURRENCIES } from './currency.js';
import { WESTERN } from './migrate.js';
import { cleanNotice, parseWhen, parseTime } from './transfers.js';

const MAX_LINES = 200;
const str = (v, max = 120) => { const s = String(v ?? '').replace(/[\u0000-\u001f\u200e\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); return s && !/^(null|undefined|n\/a|-+)$/i.test(s) ? s : ''; };
/** عدد من القارئ ← عدد صحيح بـ places منازل. null إن لم يكن عددًا موجبًا معقولًا. */
function int(v, places) {
  const n = typeof v === 'string' ? Number(WESTERN(v).replace(/[^\d.]/g, '')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  const r = Math.round(n * 10 ** places);
  return Number.isSafeInteger(r) && r > 0 && r < 1e13 ? r : null;
}
const code = (v) => { const c = String(v ?? '').toUpperCase().trim(); return CURRENCIES[c] ? c : c === 'NIS' ? 'ILS' : null; };
const minorOf = (c) => CURRENCIES[c]?.minor ?? 2;

/** نص الوسيط ← { kind, problem, notice, invoice, statement } أو null إن لم يُفهم. */
export function parseReading(text) {
  let j = null;
  try { j = JSON.parse(String(text || '').replace(/^```(?:json)?|```$/g, '').trim()); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const kind = ['invoice', 'notice', 'statement'].includes(j.kind) && j[j.kind] && typeof j[j.kind] === 'object' ? j.kind : 'other';
  return { kind, problem: str(j.problem, 160) || null, [kind]: kind === 'other' ? null : j[kind] };
}

// ---------- إشعار تحويل ----------
/** إشعار مقروء ← إشعار نظيف كما يفحصه checkNotice. base: عملة المحل (حين لا تظهر عملة في الإشعار). */
export function readNotice(raw, { base = 'ILS', hash = null } = {}) {
  const currency = code(raw?.currency) || base;
  const when = parseWhen(raw?.date);
  const to = [str(raw?.to_number, 40), str(raw?.to_name, 40)].filter(Boolean).join(' ');
  return cleanNotice({
    ref: str(raw?.ref, 40), sender: str(raw?.sender, 60), to, amount: int(raw?.amount, minorOf(currency)),
    currency, day: when?.day || null, time: parseTime(raw?.time) || when?.time || null,
    status: raw?.status, hash,
  });
}

// ---------- فاتورة شراء ----------
/** مفتاح اسم الصنف كما يكتبه التاجر: يُحفظ معه الصنف الذي اختاره المستخدم، فيُعرف وحده في الفاتورة التالية. */
export const itemKey = (name) => normalizeArabic(WESTERN(name)).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const PACK_WORDS = /^(كرتون|كرتونه|كراتين|صندوق|صناديق|علبه كبيره|باكيت|باكو|ربطه|شوال|كيس|طرد|درزن|دزينه|box|carton|ctn|pack|case)/;

const MEASURE = /^(غم|غ|جم|جرام|غرام|كغم|كغ|كجم|كيلو|مل|لتر|ل|متر|سم|حبه|قطعه|كيس|علبه|عبوه|كرتونه|g|gm|kg|ml|l|pcs?)$/;
const split = (key) => [...new Set(key.split(' ').filter((w) => w.length > 1 || /\d/.test(w)))];
const cache = new WeakMap(); // صنف ← كلماته: فاتورة بخمسين سطرًا على آلاف الأصناف
function wordsOf(p) {
  let x = cache.get(p);
  if (!x) { const key = itemKey(p.name); const words = split(key); x = { key, words, sizes: words.filter((w) => /\d/.test(w)).join(' ') }; cache.set(p, x); }
  return x;
}
/** هل الوحدة المكتوبة عبوة (كرتونة، صندوق، شوال…) لا حبة؟ */
export const isPackWord = (u) => PACK_WORDS.test(normalizeArabic(u || ''));

/**
 * يطابق اسمًا في الفاتورة بصنف في المحل: { product, pack, sure }.
 * sure: الاسم نفسه، أو سبق أن اختاره المستخدم لهذا الاسم (memory). غير ذلك اقتراح يؤكده المستخدم.
 */
export function matchItem(name, unitName, products, memory = {}) {
  const key = itemKey(name);
  if (!key) return null;
  const unitKey = normalizeArabic(unitName || '');
  const packOf = (p) => (p.pack && unitKey && (normalizeArabic(p.pack.name) === unitKey || isPackWord(unitKey)) ? p.pack : null);
  const known = memory[key];
  if (known) {
    const p = products.find((x) => x.id === known.p);
    if (p) return { product: p, pack: known.u && p.pack && p.pack.id === known.u ? p.pack : null, sure: true };
  }
  const exact = products.filter((p) => wordsOf(p).key === key);
  if (exact.length === 1) return { product: exact[0], pack: packOf(exact[0]), sure: true };
  const words = split(key);
  const sizes = words.filter((w) => /\d/.test(w)).join(' ');
  const real = words.filter((w) => !/\d/.test(w) && !MEASURE.test(w)); // «400 غم» وحدها لا تجعل المعجون حمصًا
  let best = null, bestScore = 0;
  for (const p of exact.length ? exact : products) {
    const own = wordsOf(p);
    const same = own.words.filter((w) => words.includes(w)).length;
    if (!same || !own.words.some((w) => real.includes(w))) continue;
    // أرقام الحجم المختلفة صنفان مختلفان: «زيت 1 لتر» ليس «زيت 5 لتر»
    const clash = sizes && own.sizes && sizes !== own.sizes;
    const s = (same / Math.max(own.words.length, words.length)) * (clash ? 0.4 : 1);
    if (s > bestScore) { bestScore = s; best = p; }
  }
  return best && bestScore >= 0.4 ? { product: best, pack: packOf(best), sure: false } : null;
}

/**
 * فاتورة مقروءة ← { supplier, number, day, currency, lines, sum, total, discount, tax, diff }.
 * line: { name, qty (بالألف), unit, cost (سعر الوحدة), total, odd: السعر × الكمية لا يساوي المكتوب, match }.
 * sum مجموع السطور، و diff = الإجمالي المكتوب − (المجموع − الخصم + الضريبة): غير الصفر يعني سطرًا ناقصًا أو رقمًا أُسيئت قراءته.
 */
export function readInvoice(raw, { products = [], memory = {}, base = 'ILS', convert = null } = {}) {
  const paper = code(raw?.currency) || base;
  const foreign = paper !== base;
  const minor = minorOf(paper);
  const conv = foreign && convert ? (v) => (v === null ? null : convert(v, paper)) : (v) => v;
  const lines = [];
  for (const l of (Array.isArray(raw?.lines) ? raw.lines : []).slice(0, MAX_LINES)) {
    const name = str(l?.name);
    if (!name) continue;
    const written = int(l?.qty, 3);
    const total = conv(int(l?.total, minor));
    let cost = conv(int(l?.price, minor));
    let qty = written;
    if (!qty) qty = cost && total ? Math.max(1, Math.round((total * QTY_SCALE) / cost)) : QTY_SCALE;
    if (cost === null && total !== null) cost = Math.round((total * QTY_SCALE) / qty);
    const calc = cost === null ? null : lineAmount(cost, qty);
    // قرشان لتقريب سعر الوحدة المطبوع لكل وحدة: فرق أكبر منه خطأ قراءة أو خصم على السطر
    const odd = calc !== null && total !== null && Math.abs(calc - total) > Math.max(2, Math.ceil(qty / QTY_SCALE));
    lines.push({ name, qty, unit: str(l?.unit, 20) || null, cost, total, odd, match: matchItem(name, l?.unit, products, memory) });
  }
  const sum = lines.reduce((a, l) => a + (l.total ?? (l.cost === null ? 0 : lineAmount(l.cost, l.qty))), 0);
  const total = conv(int(raw?.total, minor));
  const discount = conv(int(raw?.discount, minor)) || 0;
  const tax = conv(int(raw?.tax, minor)) || 0;
  // الضريبة قد تكون داخل الأسعار أو فوقها: أقرب التفسيرين للإجمالي المكتوب
  const options = total === null ? [0] : [total - (sum - discount), total - (sum - discount + tax)];
  const diff = options.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
  return {
    supplier: str(raw?.supplier, 80) || null, number: str(raw?.number, 30) || null, day: parseWhen(raw?.date)?.day || null,
    currency: paper, converted: foreign && !!convert, foreign, lines, sum, total, discount, tax, diff,
  };
}

/** يوزّع خصم الفاتورة على تكلفة السطور بنسبتها، فتدخل البضاعة بما دُفع فيها فعلًا. */
export function spreadDiscount(lines, discount) {
  const sum = lines.reduce((a, l) => a + (l.cost === null ? 0 : lineAmount(l.cost, l.qty)), 0);
  if (!(discount > 0) || !(sum > discount)) return lines;
  return lines.map((l) => (l.cost === null ? l : { ...l, cost: Math.round((l.cost * (sum - discount)) / sum) }));
}

// ---------- كشف حساب ----------
/** كشف مقروء ← أسطر الداخل كما تعيدها statementLines، فتُطابَق بالطريقة نفسها. */
export function readStatement(raw, { base = 'ILS' } = {}) {
  const minor = minorOf(code(raw?.currency) || base);
  const lines = [];
  let out = 0, skipped = 0;
  (Array.isArray(raw?.lines) ? raw.lines : []).slice(0, 500).forEach((l, i) => {
    const amount = int(l?.in, minor);
    if (!amount) { if (int(l?.out, minor)) out++; return; }
    const when = parseWhen(l?.date);
    if (!when) { skipped++; return; }
    lines.push({ i, day: when.day, time: when.time, amount, ref: str(l?.ref, 60) || null, text: str(l?.text, 160) || null });
  });
  const days = lines.map((l) => l.day).sort();
  return { lines, out, skipped, from: days[0] || null, to: days[days.length - 1] || null };
}
