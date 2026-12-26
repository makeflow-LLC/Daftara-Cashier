// «يُباع كاملًا ومجزأً» (نقي): لتر بـ 75 ومنه 50 مل بـ 15، أو شوال 20 كيلو بـ 90 والكيلو منه بـ 5.
// صنف واحد ومخزون واحد: المخزون بالوحدة الصغيرة (مل، غرام، كيلو، حبة)، والكامل والجرعة عبوتان بسعريهما.
import { QTY_SCALE, formatQty, unit as unitOf } from './units.js';
import { divRound } from './money.js';
import { packToPiece, upsertPack } from './product.js';

/** أشكال جاهزة: الوحدة الصغيرة، واسم الكامل وكم فيه، وأصغر ما يُباع منه عادة (بالألف). */
export const SPLIT_KINDS = Object.freeze([
  Object.freeze({ id: 'liquid', label: 'سائل: لتر ومل', unit: 'ml', whole: 'لتر', size: 1000 * QTY_SCALE, part: 50 * QTY_SCALE }),
  Object.freeze({ id: 'weight', label: 'وزن: كيلو وغرام', unit: 'gram', whole: 'كيلو', size: 1000 * QTY_SCALE, part: 100 * QTY_SCALE }),
  Object.freeze({ id: 'sack', label: 'شوال بالكيلو', unit: 'kg', whole: 'شوال', size: 20 * QTY_SCALE, part: QTY_SCALE }),
  Object.freeze({ id: 'count', label: 'علبة بالحبة', unit: 'piece', whole: 'علبة', size: 10 * QTY_SCALE, part: QTY_SCALE }),
]);

/** «50 مل»: اسم عبوة الجزء في الفاتورة. */
export const partName = (part, unitId) => `${formatQty(part)} ${unitOf(unitId).name}`;

/** هل هذه العبوة جزء كتبه «كاملًا ومجزأً» (اسمها كميتها)؟ */
export const isPart = (pack, unitId) => !!pack && pack.name === partName(pack.factor, unitId);

/** صنف محفوظ بهذا الشكل ← { kind, whole: العبوة الكاملة, part: عبوة الجزء أو null }، أو null. */
export function splitOf(unitId, packs) {
  const kind = SPLIT_KINDS.find((k) => k.unit === unitId);
  const live = (packs || []).filter((p) => !p.deleted);
  const whole = live.filter((p) => !isPart(p, unitId)).sort((a, b) => b.factor - a.factor)[0];
  return kind && whole ? { kind, whole, part: live.find((p) => isPart(p, unitId)) || null } : null;
}

/**
 * الكمية المسجّلة في البطاقة قبل التحويل ← { wholes, rest } بالألف. الوحدة نفسها: تُقسم على حجم الكامل.
 * كانت «قطعة»: ثمنها يقول ما هي — 950 قطعة بـ 0.05 واللتر بـ 50 = 950 مل، و3 قطع بـ 50 = ثلاثة لترات.
 * was: تكلفة القطعة (أو سعرها) كما كانت، whole: تكلفة الكامل (أو سعره). بلا ثمن: 1000 فأكثر من لتر = مكتوبة بالمل.
 */
export function splitStock(qty, { from, to, size, was = 0, whole = 0 }) {
  const q = Math.max(0, qty || 0);
  const small = was > 0 && whole > 0 ? was * Math.sqrt(size / QTY_SCALE) < whole : q >= size;
  if (from !== to && !small) return { wholes: q, rest: 0 };
  const n = Math.floor(q / size);
  return { wholes: n * QTY_SCALE, rest: q - n * size };
}

/**
 * ما كُتب في الورقة ← ما يُحفظ. size: كم وحدة صغيرة في الكامل، part: أصغر ما يُباع (كلها بالألف)، والأسعار بأصغر وحدة للعملة.
 * wholes و rest: الموجود الآن (كم كامل، وكم زيادة بالوحدة الصغيرة)، بالألف.
 * packs: عبوات الصنف الأخرى تبقى. old: عبوتا الشكل السابق (splitOf) فتُحدَّثان لا تتكرران.
 * يرجع { unit, sell, cost, costFine, qty, packs } أو { error }.
 */
export function buildSplit({ kind, wholeName, size, part, wholeSell, wholeCost = 0, partSell, wholes = 0, rest = 0, packs = [], old = null, makeId }) {
  const u = unitOf(kind.unit);
  const name = String(wholeName || '').trim();
  if (!name) return { error: 'اكتب اسم العبوة الكاملة' };
  if (!(size > QTY_SCALE)) return { error: `اكتب كم ${u.name} في ${name} (أكثر من 1)` };
  if (!(part > 0) || part >= size) return { error: `الجزء الذي تبيعه يجب أن يكون أقل من ${name} كامل` };
  if (!(wholeSell > 0)) return { error: `اكتب سعر بيع ${name} كامل` };
  if (!(partSell > 0)) return { error: `اكتب سعر بيع ${partName(part, u.id)}` };
  if (!Number.isSafeInteger(wholeCost) || wholeCost < 0) return { error: 'التكلفة غير صحيحة' };
  if (!(wholes >= 0) || !(rest >= 0)) return { error: 'الكمية غير صحيحة' };
  if (name === partName(part, u.id)) return { error: 'اسم الكامل واسم الجزء متطابقان' };
  // سعر الوحدة الصغيرة من سعر الجزء: 15 لكل 50 مل = 0.30 للمل، لمن يطلب كمية أخرى. أقل من أغورة يُحفظ أغورة
  const sell = Math.max(1, divRound(partSell * QTY_SCALE, part));
  const per = packToPiece({ count: size, sell: wholeSell, cost: wholeCost, qty: wholes });
  const gone = new Set([old?.whole?.id, old?.part?.id].filter(Boolean));
  let list = packs.filter((p) => !gone.has(p.id));
  const add = (was, x) => {
    if (was) list = [...list.filter((p) => p.name.trim() !== x.name), { ...was, name: x.name, factor: x.count, sell_price: x.sell }];
    else list = upsertPack(list, { ...x, makeId });
  };
  add(old?.whole, { name, count: size, sell: wholeSell });
  // الكيلو من الشوال والحبة من العلبة: هي الوحدة نفسها، لا عبوة لها
  if (part > QTY_SCALE) add(old?.part, { name: partName(part, u.id), count: part, sell: partSell });
  return { unit: u.id, sell, cost: per.cost, costFine: per.costFine, qty: per.qty + rest, packs: list };
}
