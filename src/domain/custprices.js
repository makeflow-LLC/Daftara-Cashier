// سعر خاص لكل زبون (نقي): «أبو علي يأخذ الزيت بـ 24 والباقون بـ 26». يُحفظ مرة، ويُطبَّق وحده حين يُختار الزبون في البيع.
// سجل واحد لكل زبون وصنف ووحدة (customer_prices)، بعملة الصنف: صنف مسعّر بالدولار سعره الخاص بالدولار كذلك.
// الترتيب: السعر الخاص، ثم سعر الجملة (فاتورة جملة)، ثم المفرق. وما غيّر البائع سعره بيده في السلة لا يُمسّ.
import { lineAmount } from './units.js';
import { convertToBase, CURRENCIES } from './currency.js';
import { repriceLines } from './wholesale.js';

export const priceKey = (productId, unitId = null) => `${productId}:${unitId || ''}`;

/** أسعار زبون: Map(الصنف والوحدة → سجلها). */
export function priceMap(rows) {
  const map = new Map();
  for (const r of rows) {
    if (r.deleted || !(r.price > 0)) continue;
    const k = priceKey(r.product_id, r.unit_id), was = map.get(k);
    if (!was || r.updated_at > was.updated_at) map.set(k, r);
  }
  return map;
}

/** سعر محفوظ بعملته ← عملة المحل، أو null إن لا سعر صرف لها. */
export function toBase(row, { base = 'ILS', rates = {} } = {}) {
  const cur = row.currency || base;
  if (cur === base) return row.price;
  const rate = rates ? rates[cur] : null;
  return CURRENCIES[cur] && Number.isSafeInteger(rate) && rate > 0 ? convertToBase(row.price, cur, rate, base) : null;
}

/**
 * السعر الخاص للوحدة المباعة (قطعة أو عبوة)، أو null.
 * عبوة لا سعر خاص لها وللقطعة سعر خاص: سعر القطعة × ما فيها، إن كان أرخص من سعرها المعتاد (normal).
 */
export function specialFor(map, { product_id, unit_id = null, factor = 1000 }, normal = null, env = {}) {
  if (!map || !map.size || !product_id) return null;
  const own = map.get(priceKey(product_id, unit_id));
  if (own) return toBase(own, env);
  const piece = unit_id ? map.get(priceKey(product_id)) : null;
  const each = piece ? toBase(piece, env) : null;
  if (each === null) return null;
  const all = lineAmount(each, factor);
  return normal === null || all < normal ? all : null;
}

/** سطور السلة بأسعار زبونها ونوع الفاتورة (مفرق أو جملة). map = null أو فارغة: بلا أسعار خاصة. */
export function priceLines(lines, { map = null, tier = 'retail', base = 'ILS', rates = {} } = {}) {
  let changed = false;
  const next = lines.map((l) => {
    if (!l.prices) return l;
    const normal = tier === 'wholesale' && l.prices.wholesale ? l.prices.wholesale : l.prices.retail;
    const special = specialFor(map, l, normal, { base, rates });
    if ((l.prices.special ?? null) === special) return l;
    changed = true;
    const { special: _, ...prices } = l.prices;
    return { ...l, prices: special === null ? prices : { ...prices, special } };
  });
  return repriceLines(changed ? next : lines, tier);
}

/** رسالة خطأ أو null. */
export function specialProblem(price) {
  return Number.isSafeInteger(price) && price > 0 ? null : 'اكتب السعر الخاص';
}

/** ما يستحق الانتباه في سعر خاص: 'loss' تحت التكلفة، 'above' ليس أقل من السعر العادي، أو null. */
export function specialNote({ price, normal = null, cost = null }) {
  if (cost > 0 && price < cost) return 'loss';
  if (normal > 0 && price >= normal) return 'above';
  return null;
}
