// ربط الحبة بالكرتونة (نقي): التاجر أدخل الكرتونة صنفًا (بباركودها)، ثم مسح باركود الحبة التي بداخلها
// عند البيع. بدل صنفين منفصلين يصير صنفًا واحدًا: يُباع بالحبة، والكرتونة عبوته (24 حبة).
// إن كانت الحبة قد سُجّلت صنفًا مكررًا، يُدمج فيه: مخزونها يُنقل وتُحذف هي.
// المخزون يبقى حركات (لا يُعدَّل رقم): تسوية تُخرج الكراتين، ثم رصيد بالحبات بتكلفة الحبة فيصح متوسط التكلفة.
import { divRound } from './money.js';
import { QTY_SCALE } from './units.js';
import { fineCost, costFields, knownFine, pieceCost } from './stock.js';

/** ref_type لحركات الربط: تحويل وحدة لا دخول بضاعة ولا خروجها (الدفاتر لا تقيّدها — domain/accounting.js). */
export const LINK_REF = 'link';

/**
 * carton:      الصنف الذي يمثل الكرتونة (أو صار له عبوة كرتونة من قبل)
 * cartonPack:  عبوته الرئيسية إن وُجدت (أُدخل بالكرتونة من البداية: مخزونه بالحبة أصلًا)
 * cartonStock: { qty, avgCost } من ذاكرة المخزون
 * piece / pieceStock: الصنف المكرر للحبة (اختياري) ومخزونه
 * pieceBarcode: باركود الحبة الممسوح (أو باركود الصنف المكرر)
 * cartonWarehouses / pieceWarehouses: ما في المخازن الخارجية منهما [{ branch_id, qty, avgCost }] — يُحوَّل كما يُحوَّل ما في المحل
 * count: كم حبة في الكرتونة (بالألف: 24000)، piecePrice: سعر بيع الحبة (null = سعر الكرتونة ÷ العدد)
 * يرجع { product, pack, movements: [{product_id, branch_id, type, qty, unit_cost, ref_type, note}], removeId, preview,
 *          factor: بكم ضُرب مخزون الصنف (بالألف)، أو null إن كان بالحبة أصلًا } أو يرمي خطأ بالعربية.
 */
export function linkPlan({ carton, cartonPack = null, cartonStock = { qty: 0, avgCost: 0 }, piece = null, pieceStock = { qty: 0, avgCost: 0 }, cartonWarehouses = [], pieceWarehouses = [], pieceBarcode = null, count, piecePrice = null, packName = 'كرتونة', makeId }) {
  if (!carton) throw new Error('اختر الكرتونة');
  if (piece && piece.id === carton.id) throw new Error('اختر صنفين مختلفين');
  if (carton.unit && carton.unit !== 'piece') throw new Error('الربط للأصناف التي تُباع بالقطعة');
  if (!Number.isSafeInteger(count) || count <= QTY_SCALE || count % QTY_SCALE) throw new Error('اكتب كم حبة في الكرتونة (2 أو أكثر)');
  if (piecePrice !== null && !(Number.isSafeInteger(piecePrice) && piecePrice >= 0)) throw new Error('سعر الحبة غير صحيح');
  const n = count / QTY_SCALE;
  const barcode = pieceBarcode || piece?.barcode || null;
  const movements = [];
  let product, pack;

  if (cartonPack) {
    // أُدخل بالكرتونة من البداية: السعر والمخزون بالحبة أصلًا. باركوده (الذي مُسح وقتها) هو باركود الكرتونة.
    const moveCode = barcode && carton.barcode && carton.barcode !== barcode && !cartonPack.barcode;
    product = { ...carton, barcode: barcode || carton.barcode, sell_price: piecePrice ?? carton.sell_price };
    pack = { ...cartonPack, factor: count, barcode: moveCode ? carton.barcode : cartonPack.barcode };
  } else {
    // الصنف نفسه هو الكرتونة: سعره وتكلفته ومخزونه بالكرتونة ← تصير بالحبة
    pack = { id: makeId(), product_id: carton.id, name: packName, factor: count, barcode: carton.barcode || null, sell_price: carton.sell_price ?? null, deleted: false };
    product = {
      ...carton, barcode,
      sell_price: piecePrice ?? divRound((carton.sell_price || 0) * QTY_SCALE, count),
      ...costFields(pieceCost(fineCost(carton.cost_price, carton.cost_milli), count), 'cost_price'),
    };
    for (const st of [{ ...cartonStock, branch_id: null }, ...cartonWarehouses]) {
      const q = st.qty || 0;
      const at = { product_id: carton.id, branch_id: st.branch_id || null, ref_type: LINK_REF };
      const cost = pieceCost(knownFine(st, carton), count);
      const note = `${q / QTY_SCALE} ${packName} × ${n} حبة`;
      if (q !== 0) movements.push({ ...at, type: 'adjustment', qty: -q, unit_cost: null, note: `تحويل ${packName} إلى حبات` });
      if (q > 0) { movements.push({ ...at, type: 'opening', qty: q * n, ...costFields(cost), note }); continue; }
      // لا مخزون (أو بِيع أكثر من المسجّل): المتوسط باقٍ بسعر الكرتونة، فتُباع أول حبة كأنها كرتونة — يُنزل إلى سعر الحبة
      if (cost > 0 && fineCost(st.avgCost, st.avgFine) > 0) {
        movements.push({ ...at, type: 'adjustment', qty: count, ...costFields(cost), note: 'إعادة تقييم التكلفة' });
        movements.push({ ...at, type: 'adjustment', qty: -count, unit_cost: null, note: 'إعادة تقييم التكلفة' });
      }
      if (q < 0) movements.push({ ...at, type: 'adjustment', qty: q * n, unit_cost: null, note });
    }
  }

  // الحبة المكررة: مخزونها ينتقل، وهي تُحذف (فواتيرها القديمة تبقى كما هي)
  if (piece) {
    for (const st of [{ ...pieceStock, branch_id: null }, ...pieceWarehouses]) {
      const p = st.qty || 0;
      if (p === 0) continue;
      const at = { branch_id: st.branch_id || null, ref_type: LINK_REF };
      movements.push(p > 0
        ? { ...at, product_id: carton.id, type: 'opening', qty: p, ...costFields(knownFine(st, piece)), note: `دمج «${piece.name}»` }
        : { ...at, product_id: carton.id, type: 'adjustment', qty: p, unit_cost: null, note: `دمج «${piece.name}»` });
      movements.push({ ...at, product_id: piece.id, type: 'adjustment', qty: -p, unit_cost: null, note: `دُمج في «${carton.name}»` });
    }
  }

  const finalQty = (cartonPack ? cartonStock.qty || 0 : (cartonStock.qty || 0) * n) + (piece ? pieceStock.qty || 0 : 0);
  return { product, pack, movements, removeId: piece ? piece.id : null, factor: cartonPack ? null : count, preview: { piecePrice: product.sell_price, packPrice: pack.sell_price, count: n, qty: finalQty } };
}

// ---------- فواتير أقدم من الربط ----------
// سطر «5 كراتين» كُتب والصنف كرتونة: معامله 1. بعد الربط صار مخزون الصنف بالحبة، فإرجاع السطر أو إلغاؤه بمعامله
// القديم يُخرج 5 حبات بدل 120. السطر المحفوظ لا يُعدَّل: يُضبط معامله عند القراءة (core/links.js).

const LEGACY_OUT = /^تحويل .+ إلى حبات$/;
const LEGACY_IN = /^-?\d+(?:\.\d+)? .+ × (\d+) حبة$/;

/** هل هذه حركة ربط؟ (ومنها ما كُتب قبل وسمها بـ ref_type) */
export function isLinkMovement(m) {
  if (m.ref_type === LINK_REF) return true;
  if (m.ref_type || !['opening', 'adjustment'].includes(m.type)) return false;
  const note = String(m.note || '');
  return LEGACY_OUT.test(note) || LEGACY_IN.test(note) || /^دمج «.*»$/.test(note) || /^دُمج في «.*»$/.test(note);
}

/**
 * عمليات الربط، الأقدم أولًا: [{ at, product, factor (بالألف أو null), piece (المدموج أو null), shopOnly }].
 * الجديدة من سجل العمليات (link_piece). والأقدم منه تُستنتج من آثارها: حركة التحويل، أو إن لم يكن للصنف مخزون وقتها
 * فسطر سجل الأسعار مع عبوة أُنشئت في اللحظة نفسها. القديمة لم تكن تحوّل المخازن الخارجية (shopOnly).
 */
export function linkEvents({ audit = [], movements = [], prices = [], packs = [] }) {
  const out = audit.filter((a) => a.action === 'link_piece' && a.data)
    .map((a) => ({ at: a.created_at, product: a.entity_id, factor: a.data.factor || null, piece: a.data.piece || null, shopOnly: false }));
  const near = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) <= 5000;
  const known = (pid, at) => out.some((e) => (e.product === pid || e.piece === pid) && near(e.at, at));
  const old = movements.filter((m) => !m.ref_type && !m.branch_id && isLinkMovement(m));
  const legacy = [];
  for (const m of old) {
    // الحركتان تُكتبان معًا دائمًا: ملاحظة كتبها التاجر بيده تشبه إحداهما لا تكفي
    const hit = old.some((x) => x.product_id === m.product_id && LEGACY_OUT.test(x.note) && near(x.created_at, m.created_at)) ? LEGACY_IN.exec(m.note) : null;
    if (hit && !known(m.product_id, m.created_at)) legacy.push({ at: m.created_at, product: m.product_id, factor: Number(hit[1]) * QTY_SCALE, piece: null, shopOnly: true });
    if (/^دُمج في «/.test(m.note)) {
      const into = old.find((x) => x.product_id !== m.product_id && x.qty === -m.qty && /^دمج «/.test(x.note) && near(x.created_at, m.created_at));
      if (into) legacy.push({ at: m.created_at, product: into.product_id, factor: null, piece: m.product_id, shopOnly: true });
    }
  }
  for (const p of prices) {
    if (p.reason !== 'link' || known(p.product_id, p.created_at) || legacy.some((e) => e.product === p.product_id && e.factor && near(e.at, p.created_at))) continue;
    const pack = packs.find((u) => u.product_id === p.product_id && u.factor > QTY_SCALE && near(u.created_at, p.created_at));
    if (pack) legacy.push({ at: p.created_at, product: p.product_id, factor: pack.factor, piece: null, shopOnly: true });
  }
  return [...out, ...legacy].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/**
 * سطور فاتورة بوحدة المخزون الحالية: ما كُتب قبل ربط صنفه يُضرب معامله بعدد الحبات، والصنف المدموج يصير الصنف الذي دُمج فيه.
 * branchId: مخزن الفاتورة (null = المحل). enteredAt: وقت الإدخال الفعلي لفاتورة كُتبت بتاريخ قديم.
 */
export function rescaleLines(lines, events, { branchId = null, enteredAt = null } = {}) {
  if (!events.length) return lines;
  return lines.map((l) => {
    const at = enteredAt || l.created_at || '';
    let product = l.product_id, factor = l.unit_factor || QTY_SCALE;
    for (const e of events) {
      if (!product || !(e.at > at) || (e.shopOnly && branchId)) continue;
      if (e.piece && e.piece === product) product = e.product;
      else if (e.factor && e.product === product) factor = divRound(factor * e.factor, QTY_SCALE);
    }
    return product === l.product_id && factor === (l.unit_factor || QTY_SCALE) ? l : { ...l, product_id: product, unit_factor: factor };
  });
}
