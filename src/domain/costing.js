// تكلفة ما بيع بلا تكلفة (نقي). سطر فاتورة تكلفته صفر معناه «لا نعرف كم كلّف» لا «مجاني»: صنف كُتب بيده في
// «يدوي»، أو «مبلغ بلا صنف»، أو صنف مسجّل بلا سعر تكلفة. لو حُسب صفرًا لصار ثمنه كله ربحًا (باع بـ 2500 فظهر ربحه 700).
// القاعدة الواحدة لكل الشاشات (الرئيسية، التقارير، الدفاتر، المراكز، المحلات):
//   1) له تكلفة أو نسبة ربح حدّدها صاحب المحل (settings.itemCosts) ← نحسب بها، وللفواتير السابقة أيضًا.
//   2) للصنف تكلفة في بطاقته ← نحسب بها.
//   3) غير ذلك ← لا يدخل الربح: يُعرض وحده «مبيعات بلا تكلفة» حتى تُحدَّد.
// settings.itemCosts: { مفتاح: { name, c } تكلفة الواحدة | { name, m } نسبة الربح من ثمن البيع بنقاط الأساس }.
//   المفتاح: ‎p:<معرّف الصنف>‎ أو ‎n:<الاسم بعد التطبيع>‎. خدمة بلا تكلفة (طباعة، حلاقة) = m: 10000.
//   ما تتغير تكلفته كل يوم (دجاج، لحوم، خضار): d = أول يوم للتكلفة الحالية، وh = ما قبلها [{ c|m, d? }] الأحدث أولًا.
//   فبيع الأمس يبقى بتكلفة الأمس.
import { allocate, percentOf } from './money.js';
import { costValue, fineCost, knownFine, packCost, COST_SCALE } from './stock.js';
import { normalizeArabic } from './product.js';
import { packToBase } from './units.js';
import { CUSTOM_NAME } from './cart.js';
import { localDay } from './offers.js';

export const ALL_PROFIT = 10000;
export const ITEM_COSTS_MAX = 500;
export const COST_DAYS_MAX = 31; // كم تغييرًا سابقًا يُحفظ لكل اسم

export const costKey = (l) => (l.product_id ? `p:${l.product_id}` : `n:${normalizeArabic(l.name)}`);

const okEntry = (e) => !!e && ((Number.isSafeInteger(e.c) && e.c > 0) || (Number.isSafeInteger(e.m) && e.m >= 0 && e.m <= ALL_PROFIT));

/** ما حدّده صاحب المحل بعد التنظيف: Map(مفتاح → { name, c } | { name, m }). */
export function costBook(settings) {
  const raw = settings && settings.itemCosts && typeof settings.itemCosts === 'object' ? settings.itemCosts : {};
  return new Map(Object.entries(raw).filter(([, e]) => okEntry(e)));
}

/** أجرة التوصيل (طلبات المتجر) خدمة: ثمنها ربح ما لم يحدَّد غير ذلك. */
const isDelivery = (l) => !l.product_id && /^توصيل( |$)/.test(normalizeArabic(l.name));
const DELIVERY = Object.freeze({ m: ALL_PROFIT });
/** التكلفة التي كانت سارية في يوم 'YYYY-MM-DD' (null = الحالية). ما قبل أول تكلفة عُرفت يُحسب بها. */
export function entryAt(e, day = null) {
  const old = Array.isArray(e.h) ? e.h.filter(okEntry) : [];
  if (!day || !e.d || day >= e.d || !old.length) return e;
  return old.find((x) => !x.d || day >= x.d) || old[old.length - 1];
}
const entryOf = (l, book, day = null) => { const e = book.get(costKey(l)); return e ? entryAt(e, day) : isDelivery(l) ? DELIVERY : null; };

/** تكلفة الواحدة بسعر بيع معيّن: 0 = خدمة كلها ربح، null = غير معروفة. */
export function unitCostFrom(entry, price) {
  if (!okEntry(entry)) return null;
  return entry.c ?? price - percentOf(price, entry.m);
}
export const bookCost = (book, name, price) => unitCostFrom(entryOf({ name }, book), price);

/**
 * إعداد itemCosts بعد تحديد تكلفة واحد (entry) أو إزالتها (entry = null). الأقدم يخرج إن زاد العدد.
 * day: التكلفة تغيّرت من هذا اليوم، وما قبله يبقى بتكلفته. null = تصحيح: تُحسب لكل ما بيع من قبل أيضًا.
 * line: { product_id, name }. «مبيعات متنوعة» اسم لأشياء مختلفة: تُقبل لها نسبة ربح لا تكلفة واحدة.
 */
export function withItemCost(settings, line, entry, day = null) {
  const key = costKey(line);
  const { [key]: was, ...rest } = (settings && settings.itemCosts) || {};
  if (!entry) return rest;
  if (!okEntry(entry) || (entry.c && !line.product_id && line.name === CUSTOM_NAME)) throw new Error('التكلفة غير صحيحة');
  const val = (e) => (e.c ? { c: e.c } : { m: e.m });
  let next = { name: line.name, ...val(entry) };
  if (day && okEntry(was)) {
    const old = Array.isArray(was.h) ? was.h.filter(okEntry) : [];
    const same = was.c === next.c && was.m === next.m;
    // اليوم نفسه مرتين: الأخيرة وحدها
    const h = same || was.d === day ? old : [{ ...val(was), ...(was.d ? { d: was.d } : {}) }, ...old].slice(0, COST_DAYS_MAX);
    const d = same ? was.d : day;
    next = { ...next, ...(d ? { d } : {}), ...(h.length ? { h } : {}) };
  }
  const list = [...Object.entries(rest), [key, next]];
  return Object.fromEntries(list.slice(-ITEM_COSTS_MAX));
}

/** ما يُكتب لتكلفة كتبها البائع مع السطر: صفر = خدمة. null = لا جديد يُحفظ. */
export function typedEntry(book, name, price, cost) {
  if (cost === null || cost < 0 || name === CUSTOM_NAME || bookCost(book, name, price) === cost) return null;
  return cost === 0 ? { m: ALL_PROFIT } : { c: cost };
}

/** تكلفة سطر حُفظ بلا تكلفة، صافيه net. null = للسطر تكلفته، وإلا { cost, unknown }. */
function missing(l, net, prod, book, invoice) {
  if (fineCost(l.unit_cost, l.cost_milli)) return null;
  const { currency } = invoice;
  const factor = l.unit_factor || l.factor || 1000;
  const e = entryOf(l, book, invoice.created_at ? localDay(new Date(invoice.created_at)) : null);
  if (e) return { cost: e.c ? costValue(l.product_id ? packToBase(l.qty, factor) : l.qty, e.c * COST_SCALE) : net - percentOf(net, e.m), unknown: 0 };
  const p = l.product_id ? prod.get(l.product_id) : null;
  // بطاقة بعملة أخرى: تكلفتها ليست بعملة الفاتورة
  const card = p && (!p.currency || !currency || p.currency === currency) ? knownFine(null, p) : 0;
  if (card) return { cost: costValue(l.qty, packCost(card, factor)), unknown: 0 };
  return { cost: net, unknown: net };
}

/** صافي كل سطر من فاتورته: بعد حصته من خصمها وضريبتها الشاملة. مجموعها = الإجمالي − الضريبة تمامًا. */
export function lineNets(invoice, lines) {
  const totals = lines.map((l) => Math.max(0, l.total || 0));
  const shares = allocate(invoice.discount || 0, totals);
  const nets = totals.map((t, i) => t - shares[i]);
  const inclusive = (invoice.tax || 0) > 0 && (invoice.total || 0) <= (invoice.subtotal || 0) - (invoice.discount || 0);
  if (!inclusive || !nets.some((n) => n > 0)) return nets;
  const taxes = allocate(invoice.tax, nets);
  return nets.map((n, i) => n - taxes[i]);
}

/**
 * ما ينقص تكلفة فواتير البيع والمرتجع. products: مصفوفة أو Map. book: costBook().
 * يرجع { byLine: Map(سطر → { cost, unknown })، byInvoice: Map(معرّف → { cost, unknown }) } لما فيه نقص فقط:
 *   cost يُطرح من الربح مع cost_total، وunknown منه ما لا تُعرف تكلفته (صافي ثمنه: ربحه صفر حتى تُحدَّد).
 */
export function missingCosts({ invoices, lines, products = [], book = new Map() }) {
  const prod = products instanceof Map ? products : new Map(products.map((p) => [p.id, p]));
  const inv = new Map(invoices.filter((i) => i.type === 'sale' || i.type === 'sale_return').map((i) => [i.id, i]));
  const need = new Set();
  for (const l of lines) if (inv.has(l.invoice_id) && !fineCost(l.unit_cost, l.cost_milli)) need.add(l.invoice_id);
  const groups = new Map();
  for (const l of lines) {
    if (!need.has(l.invoice_id)) continue;
    if (!groups.has(l.invoice_id)) groups.set(l.invoice_id, []);
    groups.get(l.invoice_id).push(l);
  }
  const byLine = new Map(), byInvoice = new Map();
  for (const [id, group] of groups) {
    const nets = lineNets(inv.get(id), group);
    const t = { cost: 0, unknown: 0 };
    group.forEach((l, i) => {
      const x = missing(l, nets[i], prod, book, inv.get(id));
      if (!x || (!x.cost && !x.unknown)) return;
      byLine.set(l, x); t.cost += x.cost; t.unknown += x.unknown;
    });
    if (t.cost || t.unknown) byInvoice.set(id, t);
  }
  return { byLine, byInvoice };
}

/** ربح السلة قبل حفظها (domain/cart.js cartTotals) بلا ما لا تُعرف تكلفته: { profit, unknown }. */
export function cartProfit(lines, totals, { products = new Map(), book = new Map() } = {}) {
  const rows = lines.map((l) => ({ ...l, invoice_id: 'cart', total: Math.max(0, costValue(l.qty, l.unit_price * COST_SCALE) - (l.discount || 0)) }));
  const x = missingCosts({ invoices: [{ id: 'cart', type: 'sale', ...totals }], lines: rows, products, book }).byInvoice.get('cart') || { cost: 0, unknown: 0 };
  return { profit: totals.profit - x.cost, unknown: x.unknown };
}

/**
 * ما بيع في مدة ولا تُعرف تكلفته، مجموعًا بالصنف أو الاسم، الأكبر أولًا: [{ key, product_id, name, qty, amount, count }].
 * missing: نتيجة missingCosts لفواتير المدة. المرتجع يُطرح.
 */
export function uncostedItems({ invoices, lines, products = [] }, missingOf) {
  const sign = new Map(invoices.map((i) => [i.id, i.type === 'sale' ? 1 : -1]));
  const prod = products instanceof Map ? products : new Map(products.map((p) => [p.id, p]));
  const out = new Map();
  for (const l of lines) {
    const x = missingOf.byLine.get(l);
    if (!x || !x.unknown) continue;
    const key = costKey(l), s = sign.get(l.invoice_id);
    const p = l.product_id ? prod.get(l.product_id) : null;
    const it = out.get(key) || { key, product_id: l.product_id || null, name: p ? p.name : l.name, unit: p ? p.unit : 'piece', currency: p ? p.currency || null : null, qty: 0, amount: 0, count: 0 };
    it.qty += s * packToBase(l.qty, l.unit_factor || 1000); it.amount += s * x.unknown; it.count += s;
    out.set(key, it);
  }
  return [...out.values()].filter((x) => x.amount > 0).sort((a, b) => b.amount - a.amount);
}
