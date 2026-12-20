// الفاتورة اليدوية (نقي): البائع يكتب الفاتورة سطرًا سطرًا كما في دفتر الفواتير — اسم، كمية، سعر —
// بلا باركود وبلا صنف مسجّل. ما كُتب يُحفظ على الجهاز باسمه وآخر سعر له فيُقترح في المرة القادمة.
import { normalizeArabic } from './product.js';
import { parseQty, lineAmount, QTY_SCALE } from './units.js';
import { parseMoney } from './currency.js';
import { CUSTOM_NAME } from './cart.js';

export const MANUAL_MEMORY_MAX = 150;
const NAME_MAX = 60;

export function cleanManualName(v) {
  return String(v || '').trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
}

/**
 * يقرأ سطرًا كما كُتب: { name, qty, price } نصوص.
 *   فارغ كله ← { empty: true } (يُتجاهل).
 *   وإلا { name, qty (بالألف), price (أصغر وحدة), total } أو { error, field } بالعربية.
 * الكمية الفارغة = 1. الاسم الفارغ مع سعر = «مبيعات متنوعة». fixedPrice: سعر صنف لا يغيّره البائع.
 */
export function readManualRow(row, currency = 'ILS', { fixedPrice = null } = {}) {
  const name = cleanManualName(row.name);
  const qtyText = String(row.qty ?? '').trim();
  const priceText = String(row.price ?? '').trim();
  if (!name && !priceText && fixedPrice === null) return { empty: true };
  const qty = qtyText ? parseQty(qtyText) : QTY_SCALE;
  if (!qty || qty <= 0) return { error: 'اكتب الكمية', field: 'qty' };
  const price = fixedPrice !== null ? fixedPrice : priceText ? parseMoney(priceText, currency) : null;
  if (price === null || price < 0 || (price === 0 && fixedPrice === null)) return { error: name ? `اكتب سعر «${name}»` : 'اكتب السعر', field: 'price' };
  return { name: name || CUSTOM_NAME, qty, price, total: lineAmount(price, qty) };
}

/** مجموع السطور الصالحة وعددها (ما فيه خطأ أو فارغ لا يُحسب). */
export function manualTotal(reads) {
  const ok = reads.filter((r) => r && !r.empty && !r.error);
  return { total: ok.reduce((a, r) => a + r.total, 0), count: ok.length };
}

/**
 * يحدّث ذاكرة الأسماء المكتوبة: [{ name, price }] الأحدث أولًا، بلا تكرار (بتطبيع العربية)، بحد أقصى.
 * «مبيعات متنوعة» لا تُحفظ.
 */
export function rememberManual(memory, items, max = MANUAL_MEMORY_MAX) {
  const out = [];
  const seen = new Set();
  const push = (x) => {
    const name = cleanManualName(x && x.name);
    const k = normalizeArabic(name);
    if (!k || name === CUSTOM_NAME || seen.has(k) || !Number.isSafeInteger(x.price) || x.price <= 0) return;
    seen.add(k);
    out.push({ name, price: x.price });
  };
  for (const x of [...items].reverse()) push(x);
  for (const x of Array.isArray(memory) ? memory : []) push(x);
  return out.slice(0, max);
}

/** اقتراحات من الذاكرة لما يكتبه البائع: ما يبدأ بالنص أولًا ثم ما يحتويه. skip: أسماء تُستثنى (أصناف ظاهرة). */
export function suggestManual(memory, query, limit = 4, skip = []) {
  const q = normalizeArabic(query);
  if (!q) return [];
  const not = new Set(skip.map((s) => normalizeArabic(s)));
  const starts = [];
  const has = [];
  for (const m of Array.isArray(memory) ? memory : []) {
    const k = normalizeArabic(m.name);
    if (not.has(k)) continue;
    if (k.startsWith(q)) starts.push(m);
    else if (k.includes(q)) has.push(m);
  }
  return [...starts, ...has].slice(0, limit);
}
