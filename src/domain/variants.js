// المقاسات والألوان (نقي): تيشيرت واحد بثلاثة ألوان وأربعة مقاسات = موديل واحد وتحته 12 صنفًا.
// الموديل سطر في products بلا مخزون: variant = { sizes: ['S','M'], colors: ['أحمر'] } و parent_id = null.
// وكل مقاس/لون صنف عادي تمامًا (باركوده ومخزونه وسعره وتكلفته): parent_id = الموديل، variant = { size, color }.
// فالبيع والشراء والجرد والدفاتر لا تعرف عنه شيئًا خاصًا، والقوائم وحدها تجمعه تحت موديله.
import { normalizeArabic, matchScore } from './product.js';
import { fineCost, costFields, knownCostFields } from './stock.js';
import { LINK_REF } from './link.js';

export const MAX_VALUES = 40;      // مقاسًا أو لونًا في الموديل
export const MAX_VARIANTS = 300;   // صنفًا تحت الموديل الواحد
const VALUE_MAX = 24;

const listOf = (x) => (Array.isArray(x) ? x : []);
/** موديل: صنف له قائمة مقاسات أو ألوان. لا يُباع ولا يُشترى بنفسه. */
export const isModel = (p) => !!p && !p.parent_id && !!p.variant && listOf(p.variant.sizes).length + listOf(p.variant.colors).length > 0;
/** مقاس أو لون من موديل. */
export const isVariant = (p) => !!p && !!p.parent_id && !!p.variant && !!(p.variant.size || p.variant.color);

/** مفتاح مقاس/لون داخل موديله (لا يفرّق بين «أحمر» و«احمر»). */
export const variantKey = (v) => `${normalizeArabic(v?.size || '')}|${normalizeArabic(v?.color || '')}`;
/** «أحمر / L» أو «L» أو «أحمر». */
export const variantLabel = (v) => [v?.color, v?.size].filter(Boolean).join(' / ');
/** اسم المقاس كما يظهر في السلة والفاتورة والتقارير: «تيشيرت — أحمر / L». */
export function variantName(model, v) {
  const label = variantLabel(v);
  return `${String(model || '').trim().slice(0, 117 - label.length)} — ${label}`;
}

/**
 * ما كُتب في خانة المقاسات أو الألوان ← قيم: يفصل بينها الفاصلة أو السطر، والمقاسات القصيرة تكفيها المسافة («S M L»).
 * «38-45» أو «38 إلى 45» = كل المقاسات بينها.
 */
export function parseValues(text, kind = 'size') {
  const digits = String(text || '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  const out = [];
  for (const part of digits.split(/[,،;؛\n]+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    const range = kind === 'size' ? /^(\d{1,3})\s*(?:-|–|الى|إلى)\s*(\d{1,3})$/.exec(part) : null;
    if (range && +range[2] > +range[1] && +range[2] - +range[1] < MAX_VALUES) { for (let n = +range[1]; n <= +range[2]; n++) out.push(String(n)); continue; }
    const words = part.split(' ');
    if (kind === 'size' && words.length > 1 && words.every((w) => /^[0-9A-Za-z.]{1,5}$/.test(w))) out.push(...words); else out.push(part);
  }
  return cleanValues(out);
}

/** قيم بلا تكرار ولا فراغ، بترتيبها. */
export function cleanValues(list) {
  const seen = new Set();
  const out = [];
  for (const raw of listOf(list)) {
    const v = String(raw || '').replace(/[|]/g, '').replace(/\s+/g, ' ').trim().slice(0, VALUE_MAX);
    const k = normalizeArabic(v);
    if (!k || seen.has(k)) continue;
    seen.add(k); out.push(v);
  }
  return out;
}

/** كل المقاسات والألوان الممكنة: [{ size, color }] (ما لا قائمة له = null). */
export function combinations({ sizes = [], colors = [] } = {}) {
  const S = sizes.length ? sizes : [null], C = colors.length ? colors : [null];
  if (!sizes.length && !colors.length) return [];
  return C.flatMap((color) => S.map((size) => ({ size, color })));
}

/** سبب يمنع حفظ الموديل، أو null. */
export function modelProblem({ sizes = [], colors = [] }) {
  if (!sizes.length && !colors.length) return 'اكتب مقاسًا أو لونًا واحدًا على الأقل';
  if (sizes.length > MAX_VALUES || colors.length > MAX_VALUES) return `حتى ${MAX_VALUES} مقاسًا و${MAX_VALUES} لونًا للموديل`;
  if (combinations({ sizes, colors }).length > MAX_VARIANTS) return `المقاسات × الألوان أكثر من ${MAX_VARIANTS} — قسّمها على موديلين`;
  return null;
}

/** ترتيب مقاسات الموديل وألوانه كما كتبها صاحب المحل. */
export function sortVariants(model, kids) {
  const pos = (list, v) => { const i = listOf(list).findIndex((x) => normalizeArabic(x) === normalizeArabic(v || '')); return i < 0 ? 999 : i; };
  return [...kids].sort((a, b) => pos(model.variant.colors, a.variant?.color) - pos(model.variant.colors, b.variant?.color)
    || pos(model.variant.sizes, a.variant?.size) - pos(model.variant.sizes, b.variant?.size) || a.name.localeCompare(b.name, 'ar'));
}

/**
 * قائمة أصناف معروضة (فيها qty) ← الموديل مرة واحدة وتحته kids، بمجموع كمياتها. المقاس الذي حُذف موديله يبقى صنفًا وحده.
 * على سطر الموديل: kids، qty (المجموع)، sell_min، sell_max.
 */
export function foldFamilies(products) {
  const models = new Map(products.filter(isModel).map((p) => [p.id, []]));
  const out = [];
  for (const p of products) { if (p.parent_id && models.has(p.parent_id)) models.get(p.parent_id).push(p); else out.push(p); }
  return out.map((p) => {
    if (!models.has(p.id)) return p;
    const kids = sortVariants(p, models.get(p.id));
    const prices = kids.map((k) => k.sell_price || 0);
    return {
      ...p, kids, qty: (p.qty || 0) + kids.reduce((a, k) => a + (k.qty || 0), 0),
      sell_min: prices.length ? Math.min(...prices) : p.sell_price, sell_max: prices.length ? Math.max(...prices) : p.sell_price,
    };
  });
}

/**
 * بحث في قائمة من foldFamilies: اسم الموديل يظهره وحده، و«تيشيرت أحمر» أو باركود مقاس يظهر المقاس نفسه.
 * بلا نص: الموديلات والأصناف كلها. rank كما في searchProducts.
 */
export function searchFamilies(list, query, limit = Infinity, rank = null) {
  const rankOf = rank ? (p) => (p.kids ? p.kids.reduce((a, k) => a + rank(k), rank(p)) : rank(p)) : () => 0;
  const order = (a, b) => rankOf(b) - rankOf(a) || a.name.localeCompare(b.name, 'ar');
  if (!normalizeArabic(query)) return (rank ? list.slice().sort(order) : list).slice(0, limit);
  const hits = [];
  for (const p of list) {
    const s = matchScore(query, p);
    if (s > 0) { hits.push([s, p]); continue; }
    for (const k of p.kids || []) { const n = matchScore(query, k); if (n > 0) hits.push([n, k]); }
  }
  return hits.sort((a, b) => b[0] - a[0] || order(a[1], b[1])).slice(0, limit).map(([, p]) => p);
}

/** «6 مقاسات × 3 ألوان» بأعداد الموجود فعلًا. */
export function familyText(model) {
  const n = (list, one, two, few, many) => (list.length === 1 ? one : list.length === 2 ? two : list.length <= 10 ? `${list.length} ${few}` : `${list.length} ${many}`);
  const s = listOf(model.variant?.sizes), c = listOf(model.variant?.colors);
  return [s.length ? n(s, 'مقاس واحد', 'مقاسان', 'مقاسات', 'مقاسًا') : '', c.length ? n(c, 'لون واحد', 'لونان', 'ألوان', 'لونًا') : ''].filter(Boolean).join(' × ');
}

// ---------- الحفظ ----------
/** ما ينتقل من الموديل إلى مقاساته دائمًا: لا معنى لأن يختلف بينها. */
const SHARED = ['currency', 'unit', 'category_id', 'track_serial', 'warranty_months'];
/** وما ينتقل إلى المقاس الذي ما زال على قيمة الموديل القديمة: من سُعّر وحده يبقى بسعره. */
const FOLLOWED = ['sell_price', 'wholesale_price', 'low_stock', 'cost_price'];

/** تعديلات المقاس بعد حفظ موديله (كان before وصار after)، أو null إن لم يتغير فيه شيء. */
export function followModel(kid, before, after) {
  const ch = {};
  const name = variantName(after.name, kid.variant);
  if (kid.name !== name) ch.name = name;
  for (const k of SHARED) if ((kid[k] ?? null) !== (after[k] ?? null)) ch[k] = after[k];
  for (const k of FOLLOWED) {
    if (!before || (before[k] ?? null) === (after[k] ?? null) || (kid[k] ?? null) !== (before[k] ?? null)) continue;
    ch[k] = after[k];
    if (k === 'cost_price') ch.cost_milli = after.cost_milli ?? null;
  }
  return Object.keys(ch).length ? ch : null;
}

/** صنف جديد لمقاس من الموديل. */
export function variantProduct(model, v) {
  const pick = Object.fromEntries([...SHARED, ...FOLLOWED, 'cost_milli', 'track_expiry'].map((k) => [k, model[k] ?? null]));
  return { ...pick, track_expiry: !!model.track_expiry, track_serial: !!model.track_serial, name: variantName(model.name, v), parent_id: model.id, variant: { size: v.size || null, color: v.color || null }, barcode: null };
}

/**
 * ما يُنشأ من مقاسات عند حفظ الموديل. before: قوائمه قبل الحفظ (null = موديل جديد)، kids: مقاساته كلها (ومنها المحذوفة).
 * qty: { مفتاح: كمية }. المقاس الذي حذفه صاحب المحل بيده لا يرجع إلا إن كتب له كمية أو أضاف قيمته من جديد.
 * يرجع [{ v, key, qty, old: السجل المحذوف إن وُجد }].
 */
export function newVariants({ sizes, colors, before = null, kids = [], qty = {} }) {
  const had = { sizes: new Set(listOf(before?.sizes).map(normalizeArabic)), colors: new Set(listOf(before?.colors).map(normalizeArabic)) };
  const live = new Map(kids.filter((k) => !k.deleted).map((k) => [variantKey(k.variant), k]));
  const gone = new Map(kids.filter((k) => k.deleted).map((k) => [variantKey(k.variant), k]));
  const out = [];
  for (const v of combinations({ sizes, colors })) {
    const key = variantKey(v);
    if (live.has(key)) continue;
    const fresh = !before || (v.size && !had.sizes.has(normalizeArabic(v.size))) || (v.color && !had.colors.has(normalizeArabic(v.color)));
    if (fresh || qty[key] > 0) out.push({ v, key, qty: qty[key] > 0 ? qty[key] : 0, old: gone.get(key) || null });
  }
  return out;
}

/** مقاسات لم تعد قيمتها في القوائم (أُزيل «XL» أو «أحمر»). */
export function droppedVariants({ sizes, colors, kids }) {
  const keep = new Set(combinations({ sizes, colors }).map(variantKey));
  return kids.filter((k) => !k.deleted && !keep.has(variantKey(k.variant)));
}

/**
 * صنف موجود صار موديلًا: مخزونه ينتقل إلى مقاساته. rows: [{ product_id, qty }] ما كُتب لكل مقاس، stock: مخزونه { qty }، fine: تكلفته.
 * ما ينتقل بضاعة نفسها (ref_type = link: لا قيد في الدفاتر)، والزائد رصيد افتتاحي، والناقص تسوية نقص، فتبقى الدفاتر موزونة.
 * يرجع { movements, moved, extra, lost }.
 */
export function splitStock({ productId, stock, fine = 0, rows }) {
  const have = stock?.qty || 0;
  const typed = rows.filter((r) => r.qty > 0);
  const total = typed.reduce((a, r) => a + r.qty, 0);
  const costs = costFields(fine);
  const movements = [];
  let left = Math.max(0, have);
  const moved = Math.min(left, total), lost = left - moved;
  if (have < 0) movements.push({ product_id: productId, type: 'adjustment', qty: -have, ...knownCostFields(fine), note: 'صار موديلًا بمقاسات وألوان' });
  if (moved > 0) movements.push({ product_id: productId, type: 'adjustment', qty: -moved, unit_cost: null, ref_type: LINK_REF, note: 'وُزّع على المقاسات والألوان' });
  if (lost > 0) movements.push({ product_id: productId, type: 'adjustment', qty: -lost, ...knownCostFields(fine), note: 'لم يُوزَّع على المقاسات والألوان' });
  left = moved;
  for (const r of typed) {
    const link = Math.min(left, r.qty);
    left -= link;
    if (link > 0) movements.push({ product_id: r.product_id, type: 'opening', qty: link, ...costs, ref_type: LINK_REF, note: 'من مخزون الموديل' });
    if (r.qty > link) movements.push({ product_id: r.product_id, type: 'opening', qty: r.qty - link, ...costs, note: 'رصيد افتتاحي' });
  }
  return { movements, moved, extra: total - moved, lost };
}

/** تكلفة الموديل للمقاسات الجديدة بعد شراء أحدها. */
export const modelCost = (product) => costFields(fineCost(product.cost_price, product.cost_milli), 'cost_price');

/** عدد السطور والكمية في شبكة مقاسات: { count, total }. */
export function gridTotals(qty) {
  const v = Object.values(qty).filter((q) => q > 0);
  return { count: v.length, total: v.reduce((a, b) => a + b, 0) };
}
