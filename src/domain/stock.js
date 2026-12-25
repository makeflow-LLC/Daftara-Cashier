// المخزون ليس رقمًا يُعدَّل: كل تغيير «حركة» تُضاف ولا تُعدَّل، والرصيد مجموع الحركات.
// هذا ما يجعل المزامنة بلا إنترنت صحيحة: جهازان باعا من نفس الصنف وهما مقطوعان
// يرفع كلٌّ حركته، والمجموع صحيح على الجهازين بعد المزامنة.
import { divRound, assertInt } from './money.js';

// ---------- التكلفة بأجزاء الأغورة ----------
// علبة فيها 144 حبة بخمسة شواكل: تكلفة الحبة 3.47 أغورة. لو حُفظت 3 لصارت العلبة 4.32. لذلك بجانب التكلفة الصحيحة
// (unit_cost وcost_price وavgCost) تُحفظ التكلفة نفسها بألف جزء من الأغورة (cost_milli، وavgFine في ذاكرة المخزون).
// الصحيحة تبقى كما كانت لكل ما يقرؤها (وللأجهزة الأقدم)، والدقيقة تُعتمد فقط ما دامت تُقرَّب إليها:
// من غيّر الصحيحة وحدها (جهاز بإصدار أقدم) أبطل الدقيقة، فلا تُستعمل تكلفة قديمة.
export const COST_SCALE = 1000;

/** التكلفة بألف جزء من الأغورة، من الصحيحة والدقيقة المحفوظتين. */
export function fineCost(whole, milli = null) {
  const w = Number.isSafeInteger(whole) ? whole : 0;
  return Number.isSafeInteger(milli) && milli > 0 && divRound(milli, COST_SCALE) === w ? milli : w * COST_SCALE;
}

/** التكلفة الدقيقة ← الحقلان المحفوظان. cost_milli = null حين لا كسر فيها. */
export function costFields(fine, key = 'unit_cost') {
  return { [key]: divRound(fine, COST_SCALE), cost_milli: fine % COST_SCALE ? fine : null };
}

/** مثل costFields لحركة، لكن التكلفة غير المعروفة (صفر) تُكتب فارغة لا صفرًا. */
export function knownCostFields(fine) {
  return fine > 0 ? costFields(fine) : { unit_cost: null, cost_milli: null };
}

/** a × b ÷ c على تكلفة دقيقة؛ أرقام أكبر مما يتسع له العدد الصحيح تُحسب بالأغورة (الكسر فيها بلا معنى). */
function scaled(fine, by, over) {
  if (Number.isSafeInteger(fine * by)) return divRound(fine * by, over);
  return divRound(divRound(fine, COST_SCALE) * by, over / COST_SCALE);
}

/** قيمة كمية (بالألف) بتكلفتها الدقيقة، بأصغر وحدة للعملة. */
export function costValue(qtyMilli, fine) {
  return scaled(fine, assertInt(qtyMilli, 'qty'), 1000 * COST_SCALE);
}

/** تكلفة الوحدة الأساسية ← تكلفة العبوة (factor بالألف)، والعكس. كلاهما دقيق. */
export function packCost(fine, factor) {
  return Number.isSafeInteger(fine * factor) ? divRound(fine * factor, 1000) : divRound(divRound(fine, COST_SCALE) * factor, 1000) * COST_SCALE;
}
export function pieceCost(fine, factor) {
  return Number.isSafeInteger(fine * 1000) ? divRound(fine * 1000, factor) : divRound(divRound(fine, COST_SCALE) * 1000, factor) * COST_SCALE;
}

/** حقلا تكلفة الوحدة الأساسية لحركة مخزون من سطر فاتورة (unit_cost فيه تكلفة وحدته المباعة أو المشتراة). */
export function lineBaseCost(l, factor = l.unit_factor ?? l.factor) {
  return costFields(pieceCost(fineCost(l.unit_cost, l.cost_milli), factor));
}

/** أنواع الحركات واتجاه كل منها: +1 يزيد المخزون، ‎-1 ينقصه، 0 بالإشارة كما هي (جرد). */
export const MOVEMENT_TYPES = Object.freeze({
  opening: +1,         // رصيد افتتاحي
  purchase: +1,        // شراء من مورّد
  sale: -1,            // بيع
  sale_return: +1,     // مرتجع من زبون
  purchase_return: -1, // مرتجع إلى مورّد
  adjustment: 0,       // تسوية جرد (موجبة أو سالبة)
  damage: -1,          // تالف
  transfer_in: +1,     // تحويل من فرع (المرحلة 2)
  transfer_out: -1,    // تحويل إلى فرع (المرحلة 2)
});

/**
 * الحركات التي تُدخل بضاعة بتكلفة معروفة فتدخل في متوسط التكلفة المرجّح.
 * التسوية الموجبة منها: «عدّلت الكمية من بطاقة الصنف» هي أول دخول لبضاعة كثير من المحلات —
 * بدونها يبقى متوسط التكلفة صفرًا فيُحسب الربح كأن البضاعة بلا تكلفة.
 */
const COSTED_INFLOWS = new Set(['opening', 'purchase', 'transfer_in', 'adjustment']);

/**
 * حركة إلغاء فاتورة شراء (ref_type): بضاعتها تخرج بتكلفة شرائها، ومتوسط التكلفة يعود كأنها لم تدخل أصلًا.
 * (المرتجع العادي لا يغيّر المتوسط؛ الإلغاء يمحو أثر سعر خاطئ دخل المتوسط.)
 */
export const PURCHASE_VOID = 'purchase_void';

/**
 * يضبط إشارة الكمية حسب النوع: البيع دائمًا سالب، الشراء دائمًا موجب، والتسوية كما هي.
 * qtyMilli بالوحدة الأساسية وبالألف.
 */
export function signedQty(type, qtyMilli) {
  const dir = MOVEMENT_TYPES[type];
  if (dir === undefined) throw new RangeError(`unknown movement type ${type}`);
  assertInt(qtyMilli, 'qty');
  if (dir === 0) return qtyMilli;
  return dir * Math.abs(qtyMilli);
}

/** ملاحظة حركتي «إعادة التقييم»: خروج ثم دخول بنفس الكمية حين تتغير تكلفة صنف في المحل بضاعة منه. */
export const REVALUE_NOTE = 'إعادة تقييم التكلفة';

/** حركتا إعادة تقييم الموجود بتكلفة جديدة (دقيقة)، أو [] إن لا موجود أو لا فرق. الخروج يحمل التكلفة القديمة للدفاتر. */
export function revalueMovements(stock, fine) {
  const was = stock ? fineCost(stock.avgCost, stock.avgFine) : 0;
  if (!stock || was === fine) return [];
  // بِيع كله أو يُباع بلا تسجيل شرائه (خضار، لحوم): لا بضاعة تتغير قيمتها، لكن البيع القادم بالتكلفة الجديدة لا بالقديمة
  if (!(stock.qty > 0)) return was > 0 ? [-1000, 1000].map((qty) => ({ type: 'adjustment', qty, ...costFields(fine), note: REVALUE_NOTE })) : [];
  return [
    { type: 'adjustment', qty: -stock.qty, ...costFields(was), note: REVALUE_NOTE },
    { type: 'adjustment', qty: stock.qty, ...costFields(fine), note: REVALUE_NOTE },
  ];
}

/** المخزون الحالي لكل صنف من قائمة حركات: Map(product_id → كمية بالألف). */
export function stockByProduct(movements) {
  const out = new Map();
  for (const m of movements) {
    out.set(m.product_id, (out.get(m.product_id) || 0) + assertInt(m.qty, 'qty'));
  }
  return out;
}

/**
 * متوسط التكلفة المرجّح: يُحدَّث مع كل دخول بضاعة بتكلفتها.
 * state = { qty, avgCost, avgFine } — avgCost بأصغر وحدة للعملة لكل وحدة أساسية واحدة، وavgFine هو نفسه
 * بأجزاء الأغورة (لا يُكتب حين لا كسر فيه).
 * إن كان المخزون صفرًا أو سالبًا (بيع قبل تسجيل الشراء) تصبح التكلفة تكلفة الدفعة الجديدة.
 */
export function applyMovement(state, m) {
  const qty = assertInt(m.qty, 'qty');
  const q = state.qty;
  let avg = fineCost(state.avgCost, state.avgFine);
  const cost = fineCost(m.unit_cost, m.cost_milli);
  // التسوية بلا تكلفة (جرد صنف لم تُعرف تكلفته) لا تُنزل المتوسط إلى الصفر
  if (qty > 0 && COSTED_INFLOWS.has(m.type) && Number.isSafeInteger(m.unit_cost) && (m.type !== 'adjustment' || cost > 0)) {
    avg = q <= 0 ? cost : blend(q, avg, qty, cost);
  } else if (qty < 0 && m.ref_type === PURCHASE_VOID && cost > 0 && q > 0 && q + qty > 0) {
    const back = blend(q, avg, qty, cost);
    if (back > 0) avg = back;
  }
  return withAvg({ qty: q + qty }, avg);
}

/** متوسط كميتين بتكلفتيهما الدقيقتين. */
function blend(q, avg, qty, cost) {
  const total = q * avg + qty * cost;
  if (Number.isSafeInteger(total) && Number.isSafeInteger(q * avg) && Number.isSafeInteger(qty * cost)) return divRound(total, q + qty);
  return divRound(q * divRound(avg, COST_SCALE) + qty * divRound(cost, COST_SCALE), q + qty) * COST_SCALE;
}

/** حالة المخزون بمتوسطها. avgFine القديم يُزال حين يصير المتوسط بلا كسر. */
function withAvg(state, fine) {
  const { avgFine, ...rest } = state;
  return { ...rest, avgCost: divRound(fine, COST_SCALE), ...(fine % COST_SCALE ? { avgFine: fine } : {}) };
}

/**
 * تكلفة الوحدة المعتمدة للبيع والتقييم: متوسط التكلفة من الحركات إن عُرف (> 0)، وإلا التكلفة المكتوبة في بطاقة الصنف.
 * صنف بِيع قبل تسجيل أي بضاعة له متوسطه صفر — هذا «غير معروف» لا «مجاني».
 */
export function knownCost(avgCost, fallback = 0) {
  if (Number.isSafeInteger(avgCost) && avgCost > 0) return avgCost;
  return Number.isSafeInteger(fallback) && fallback > 0 ? fallback : 0;
}

/** التكلفة نفسها بأجزاء الأغورة. stock: سطر ذاكرة المخزون { avgCost, avgFine } أو null، product: بطاقة الصنف. */
export function knownFine(stock, product = null) {
  const avg = stock ? fineCost(stock.avgCost, stock.avgFine) : 0;
  return avg > 0 ? avg : Math.max(0, product ? fineCost(product.cost_price, product.cost_milli) : 0);
}

/** حقلا التكلفة لصنف معروض مع مخزونه: avg_cost للعرض، وavg_fine للحساب. */
export function avgFields(stock, product) {
  const fine = knownFine(stock, product);
  return { avg_cost: divRound(fine, COST_SCALE), avg_fine: fine };
}

/** قيمة الموجود من صنف معروض (avgFields) بالتكلفة. */
export function stockCost(p) {
  return p.qty > 0 ? costValue(p.qty, fineCost(p.avg_cost ?? p.cost_price ?? 0, p.avg_cost === undefined ? p.cost_milli : p.avg_fine)) : 0;
}

/**
 * حركات صنف واحد موزعة على أماكنها: المحل (branch_id فارغ) وكل مخزن خارجي (branch_id = المخزن).
 * يرجع { shop: {qty, avgCost}, warehouses: Map(branch_id → {qty, avgCost}) }.
 */
export function foldByLocation(movements) {
  const shop = [];
  const by = new Map();
  for (const m of movements) {
    if (!m.branch_id) { shop.push(m); continue; }
    if (!by.has(m.branch_id)) by.set(m.branch_id, []);
    by.get(m.branch_id).push(m);
  }
  const warehouses = new Map();
  for (const [id, mv] of by) warehouses.set(id, foldProduct(mv));
  return { shop: foldProduct(shop), shopCount: shop.length, warehouses };
}

/** يطوي حركات صنف واحد (مرتبة زمنيًا) إلى {qty, avgCost}. */
export function foldProduct(movements, initial = { qty: 0, avgCost: 0 }) {
  const sorted = [...movements].sort(byTime);
  let state = initial;
  const voided = new Set();
  sorted.forEach((m, i) => {
    let next = applyMovement(state, m);
    if (m.ref_type === PURCHASE_VOID && m.ref_id) {
      // فاتورة شراء أُلغيت بعد بيع جزء من بضاعتها: طرح سعرها من المتوسط لا يعيده كما كان (ما بيع خرج به).
      // الصحيح: المتوسط كأن الفاتورة لم تدخل أصلًا
      voided.add(m.ref_id);
      const clean = sorted.slice(0, i).filter((x) => !voided.has(x.ref_id)).reduce(applyMovement, initial);
      const avg = fineCost(clean.avgCost, clean.avgFine);
      if (avg > 0) next = withAvg(next, avg);
    }
    state = next;
  });
  return state;
}

/** ترتيب ثابت للحركات: بالوقت ثم بالمعرّف (حتى يتطابق الحساب على كل الأجهزة). */
export function byTime(a, b) {
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** قيمة المخزون: الكمية × سعر الوحدة (تكلفة أو بيع)، بأصغر وحدة للعملة. */
export function stockValue(qtyMilli, unitPriceMinor) {
  if (qtyMilli <= 0) return 0;
  return divRound(qtyMilli * unitPriceMinor, 1000);
}

/** حالة التنبيه لصنف: 'out' نفد، 'low' منخفض، null سليم. */
export function stockLevel(qtyMilli, thresholdMilli) {
  if (qtyMilli <= 0) return 'out';
  if (thresholdMilli > 0 && qtyMilli <= thresholdMilli) return 'low';
  return null;
}
