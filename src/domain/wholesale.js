// سعر الجملة (نقي): للصنف سعر مفرق (sell_price) وسعر جملة اختياري (wholesale_price) للوحدة الأساسية، وللعبوة مثلهما
// للعبوة كاملة. فاتورة الجملة تبيع كل سطر بسعر جملته، وما لا سعر جملة له يبقى بسعر المفرق.
// السطر يحمل السعرين (prices) فيتحول بين المفرق والجملة بلا رجوع للأصناف. السطر الذي غيّر البائع سعره
// (مفتاحه ينتهي بـ ‎:custom) لا يُمسّ، والعروض لا تُطبَّق على سطر بسعر الجملة (domain/offers.js).
// زبون الجملة: settings.wholesaleCustomers = { <معرّف الزبون>: true } — اختياره في البيع يحوّل الفاتورة جملة.
import { lineAmount } from './units.js';
import { sum } from './money.js';

export const TIER_NAMES = Object.freeze({ retail: 'مفرق', wholesale: 'جملة' });

const price = (v) => Number.isSafeInteger(v) && v > 0;

/**
 * سعر جملة الوحدة المباعة (القطعة/الكيلو أو العبوة كاملة)، أو null إن لا سعر جملة.
 * العبوة بلا سعر جملة خاص بها: سعر جملة القطعة × عدد القطع فيها.
 */
export function wholesaleOf(product, pack = null) {
  if (pack) {
    if (price(pack.wholesale_price)) return pack.wholesale_price;
    return price(product?.wholesale_price) ? lineAmount(product.wholesale_price, pack.factor) : null;
  }
  return price(product?.wholesale_price) ? product.wholesale_price : null;
}

/** هل للصنف (أو لإحدى عبواته) سعر جملة؟ */
export function hasWholesale(product, packs = []) {
  return price(product?.wholesale_price) || (packs || []).some((p) => price(p.wholesale_price));
}

/** يقرأ سعر جملة من خانة: '' أو 0 = لا سعر جملة (null). يرجع { value } أو { error }. */
export function cleanWholesale(v) {
  if (v === null || v === undefined || v === 0) return { value: null };
  if (!Number.isSafeInteger(v) || v < 0) return { error: 'سعر الجملة غير صحيح' };
  return { value: v };
}

/** يعيد تسعير سطور السلة حين تصير الفاتورة جملة أو مفرقًا. prices.special (domain/custprices.js) يسبقهما. يرجع قائمة جديدة (أو السطور نفسها بلا تغيير). */
export function repriceLines(lines, tier) {
  let changed = false;
  const out = lines.map((l) => {
    if (!l.prices || String(l.key || '').endsWith(':custom')) return l;
    const s = price(l.prices.special);
    const w = !s && tier === 'wholesale' && price(l.prices.wholesale);
    const p = s ? l.prices.special : w ? l.prices.wholesale : l.prices.retail;
    if (p === l.unit_price && !!l.wholesale === w && !!l.special === s) return l;
    changed = true;
    const { special: _, ...rest } = l;
    return { ...rest, unit_price: p, wholesale: w, ...(s ? { special: true } : {}) };
  });
  return changed ? out : lines;
}

/** كم توفّر فاتورة الجملة على الزبون مقارنة بالمفرق (سطور بسعر الجملة فقط). */
export function wholesaleSaving(lines) {
  return sum(lines.filter((l) => l.wholesale && l.prices), (l) => Math.max(0, lineAmount(l.prices.retail - l.prices.wholesale, l.qty)));
}

/** هل هذا الزبون زبون جملة؟ */
export function isWholesaleCustomer(settings, id) {
  return !!(id && settings?.wholesaleCustomers && settings.wholesaleCustomers[id] === true);
}

/** قائمة زبائن الجملة بعد تعليم زبون أو إلغائه (نسخة جديدة). */
export function setWholesaleCustomer(map, id, on) {
  const next = { ...(map || {}) };
  if (on) next[id] = true; else delete next[id];
  return next;
}
