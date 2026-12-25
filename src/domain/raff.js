// الربط مع «رفّ» (المتجر الإلكتروني) — المنطق النقي: لا DOM ولا قاعدة بيانات ولا شبكة.
//   * ما يُنشر: كل صنف له سعر بيع يذهب إلى المتجر باسمه وسعره ووحدته وتصنيفه وصورته،
//     و«متوفر» تتبع المخزون (صنف نفد = غير متوفر في المتجر).
//   * كيف: نقارن ما نريده بما في المتجر الآن ونرسل الفرق فقط (خطة النشر).
//   * الطلبات: طلب المتجر يصير سطور سلة جاهزة للدفع.
import { unit as unitOf, QTY_SCALE } from './units.js';
import { convertToBase, currency as currencyOf, productInBase } from './currency.js';
import { makeLine, makeCustomLine } from './cart.js';
import { isModel } from './variants.js';

export const RAFF_ORIGIN = 'https://raffy.sbs';
export const BATCH = 200;          // أصناف في الطلب الواحد (شبكة ضعيفة: طلبات صغيرة)
export const MAX_ORDER_QTY = 99;   // أقصى كمية لسطر في طلب رفّ

/** إعداد الربط كما يُحفظ في settings.raff، بقيمه الافتراضية. token = null: غير مربوط. */
export function raffConfig(settings) {
  const r = (settings && settings.raff) || {};
  return {
    token: r.token || null,
    slug: r.slug || '',
    name: r.name || '',
    url: r.url || '',
    linkedAt: r.linkedAt || null,
    // «متوفر» في المتجر تتبع المخزون؟ (محل لا يسجّل مشترياته يطفئها فتبقى أصنافه كلها متوفرة)
    stock: r.stock !== false,
    // all: كل الأصناف إلا ids — picked: الأصناف ids فقط
    publish: r.publish === 'picked' ? 'picked' : 'all',
    ids: Array.isArray(r.ids) ? r.ids : [],
    // رمز QR للمتجر أسفل كل فاتورة وسند قبض (دعاية للمتجر): شغّال ما لم يطفئه صاحب المحل
    receiptQr: r.receiptQr !== false,
  };
}

/** الكود الذي يكتبه صاحب المحل من تطبيق رفّ: 8 أرقام (تُقبل المسافات والأرقام العربية). null إن لم يكتمل. */
export function cleanCode(text) {
  const d = String(text ?? '')
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '');
  return d.length === 8 ? d : null;
}

/** بصمة قصيرة ثابتة لنص (cyrb53): يتغير الصنف ← تتغير بصمته ← يُرسل من جديد. */
export function fingerprint(text) {
  let h1 = 0xdeadbeef ^ 0;
  let h2 = 0x41c6ce57 ^ 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * سعر الصنف كما يراه زبون المتجر: بالشيكل (العملة الأساسية) كعدد عشري، أو null إن لم يُعرف
 * (سعره صفر، أو مسعّر بعملة لم يُكتب سعر صرفها).
 */
export function publicPrice(product, { base = 'ILS', rates = {} } = {}) {
  const price = product.sell_price;
  if (!Number.isSafeInteger(price) || price <= 0) return null;
  const cur = product.currency || base;
  let minor = price;
  if (cur !== base) {
    const rate = rates ? rates[cur] : null;
    if (!Number.isSafeInteger(rate) || rate <= 0) return null;
    minor = convertToBase(price, cur, rate, base);
  }
  return minor / 10 ** currencyOf(base).minor;
}

/** «كيلو»، «متر»… بعد السعر في المتجر. null لما يُباع بالقطعة. */
export function unitLabel(unitId) {
  const u = unitOf(unitId);
  return u.measured ? u.name : null;
}

/**
 * هل يُنشر هذا الصنف حسب اختيار صاحب المحل؟ (لا علاقة له بالسعر والحذف)
 * all: الكل إلا المستثنى — picked: المختار فقط.
 */
export function isPicked(config, productId) {
  const listed = config.ids.includes(productId);
  return config.publish === 'picked' ? listed : !listed;
}

/**
 * ما نريده في المتجر الآن. يرجع قائمة مرتبة بالأولوية (الأهم أولًا — يلزم حين لا تتسع الباقة المجانية للكل):
 *   [{ ref, name, price, unit, cat, available, image, hash }]
 * products: أصناف الجهاز؛ qty: Map(id → الكمية بالألف)؛ categories: Map(id → الاسم)؛
 * images: Map(productId → معرّف أول صورة له).
 */
export function desiredProducts({ products, qty = new Map(), categories = new Map(), images = new Map(), config, base = 'ILS', rates = {} }) {
  const out = [];
  for (const p of products) {
    if (p.deleted || p.parent_id || !isPicked(config, p.id)) continue; // الموديل يُنشر مرة واحدة لا بكل مقاس
    const name = String(p.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const price = publicPrice(p, { base, rates });
    if (!name || price === null) continue;
    const have = qty.get(p.id) || 0;
    const item = {
      ref: p.id,
      name,
      price,
      unit: unitLabel(p.unit),
      cat: (p.category_id && categories.get(p.category_id)) || null,
      available: config.stock ? have > 0 : true,
      image: images.get(p.id) || null,
    };
    item.hash = fingerprint(JSON.stringify([item.name, item.price, item.unit, item.cat, item.available]));
    // الأولوية: ما له صورة، ثم أزرار البيع السريع، ثم المتوفر، ثم الاسم
    item.rank = (item.image ? 0 : 4) + (p.is_quick ? 0 : 2) + (have > 0 ? 0 : 1);
    out.push(item);
  }
  out.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, 'ar'));
  return out;
}

/**
 * خطة النشر: الفرق بين ما نريده وما في المتجر.
 * server: { limit (null = بلا حد), own (منتجات أضافها صاحب المتجر بيده في رفّ), products: [[ref, hash, image]] }
 * يرجع { upsert, remove, images: [{ ref, image }], published, left, capacity }
 *   left = أصناف لم تتسع لها الباقة المجانية. ما هو منشور يبقى منشورًا (لا تتبدل الأصناف مع كل بيع).
 */
export function publishPlan(desired, server) {
  const there = new Map((server.products || []).map((r) => [r[0], { hash: r[1] || null, image: r[2] || null }]));
  const capacity = server.limit == null ? Infinity : Math.max(0, server.limit - (server.own || 0));
  const ordered = [...desired.filter((d) => there.has(d.ref)), ...desired.filter((d) => !there.has(d.ref))];
  const chosen = ordered.slice(0, capacity === Infinity ? ordered.length : capacity);
  const keep = new Set(chosen.map((d) => d.ref));
  const clean = ({ rank, image, ...row }) => row; // ما يُرسل للخادم
  return {
    upsert: chosen.filter((d) => !there.has(d.ref) || there.get(d.ref).hash !== d.hash).map(clean),
    remove: [...there.keys()].filter((ref) => !keep.has(ref)),
    images: chosen.filter((d) => (there.get(d.ref)?.image || null) !== d.image).map((d) => ({ ref: d.ref, image: d.image })),
    published: chosen.length,
    left: ordered.length - chosen.length,
    capacity,
  };
}

/** يقسم قائمة إلى دفعات. */
export function chunks(list, size = BATCH) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// ---------- الطلبات ----------
/** مبلغ بالشيكل (12.5) ← أصغر وحدة (1250). */
export function toMinor(amount, base = 'ILS') {
  return Math.round(Number(amount) * 10 ** currencyOf(base).minor);
}

/** عنوان الطلب في القوائم وعلى الفاتورة: «طلب رفّ 12 — أم خالد». */
export function orderLabel(order) {
  return `طلب رفّ ${order.number}${order.customer ? ` — ${order.customer}` : ''}`;
}

/**
 * طلب من المتجر ← سلة بيع. order: { id, number, customer, fee, items: [{ ref, name, qty, price, total }] }
 * productById: Map(id → صنف الجهاز)، avgCost: Map(id → متوسط التكلفة).
 *   - صنف معروف: سطر بصنفه (ينزل من المخزون) وبالسعر الذي رآه الزبون وقت الطلب.
 *   - صنف غير موجود في الكاشير (أضافه صاحب المتجر بيده، أو حُذف): سطر «مبلغ بلا صنف» باسمه.
 *   - «السعر عند الطلب»: لا يدخل السلة (يضيفه البائع بسعره)، ويُعدّ في unpriced.
 *   - رسوم التوصيل: سطر مبلغ باسم «توصيل».
 *   - موديل بمقاسات وألوان: لا يدخل السلة حتى يُختار مقاسه، ويُعدّ في choose [{ product_id, name, qty, price }].
 * يرجع { lines, name, raff: { id, number }, discount (خصم الكوبون أو null), unpriced: [أسماء], unknown: عدد }.
 */
export function orderCart(order, { productById = new Map(), avgCost = new Map(), avgFine = new Map(), base = 'ILS', rates = {} } = {}) {
  const lines = [];
  const unpriced = [];
  const choose = [];
  let unknown = 0;
  (order.items || []).forEach((it, i) => {
    const qty = Math.max(1, Math.min(MAX_ORDER_QTY, Math.round(Number(it.qty) || 1)));
    if (it.price == null) { unpriced.push(it.name); return; }
    const price = toMinor(it.price, base);
    const p = it.ref ? productById.get(it.ref) : null;
    // موديل بمقاسات: المتجر لا يعرف أي مقاس يريد الزبون — تسأل شاشة البيع عنه وتضيفه بسعر الطلب
    if (p && !p.deleted && isModel(p)) { choose.push({ product_id: p.id, name: it.name, qty: qty * QTY_SCALE, price }); return; }
    if (p && !p.deleted) {
      // صنف مسعّر بعملة أخرى: تكلفته بالعملة الأساسية (السعر نفسه من الطلب)
      const conv = productInBase(p, { base, rates });
      const line = makeLine(conv.error ? { ...p, cost_price: 0, cost_milli: null } : conv.product, { qty: qty * QTY_SCALE, avgCost: avgCost.get(p.id) ?? null, avgFine: avgFine.get(p.id) ?? null, key: `${p.id}:raff${i}` });
      // سعر الطلب هو ما وُعد به الزبون: ‎:custom يمنع العروض من إعادة تسعيره
      lines.push({ ...line, unit_price: price, key: `${line.key}:custom` });
    } else if (price > 0) {
      unknown += 1;
      lines.push(makeCustomLine({ name: qty > 1 ? `${it.name} × ${qty}` : it.name, amount: price * qty, key: `raff${i}` }));
    }
  });
  const fee = toMinor(order.fee || 0, base);
  if (fee > 0) lines.push(makeCustomLine({ name: order.area ? `توصيل — ${order.area}` : 'توصيل', amount: fee, key: 'raff-fee' }));
  return {
    lines,
    name: String(orderLabel(order)).slice(0, 60),
    raff: { id: order.id, number: order.number },
    // خصم كوبون المتجر: خصم على الفاتورة بالمبلغ نفسه، فيطابق إجماليها ما رآه الزبون
    discount: toMinor(order.discount || 0, base) > 0 ? { type: 'amount', value: toMinor(order.discount, base) } : null,
    unpriced,
    choose,
    unknown,
  };
}

/** كم مضى على الطلب: «الآن»، «منذ 12 د»، «منذ 3 س»، «منذ يومين». */
export function ago(iso, now = Date.now()) {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'الآن';
  if (min < 60) return `منذ ${min} د`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `منذ ${hrs} س`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? 'أمس' : `منذ ${days} أيام`;
}
