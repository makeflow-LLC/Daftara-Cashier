// طلبية التاجر (نقي): ما طلبته منه، وما وصل منه فعلًا، وما بقي.
//   الطلبية ليست شراءً: لا مخزون ولا دين حتى تصل البضاعة فتُسجَّل فاتورة شراء عادية.
//   ما وصل يُحسب من فواتير الشراء القائمة المرتبطة بها (invoice.notes.supply)، لا من رقم محفوظ: فاتورة أُلغيت
//   تعود كميتها ناقصة وحدها، وجهازان يستلمان في اللحظة نفسها لا يمحو أحدهما ما استلمه الآخر.
import { QTY_SCALE, UNITS, packToBase, formatQty } from './units.js';
import { daysBetween, dueText } from './dues.js';

export const SUPPLY_STATE = Object.freeze({ waiting: 'بانتظار الوصول', part: 'وصل بعضها', done: 'وصلت كاملة', closed: 'أُغلقت', cancelled: 'ملغاة' });
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));

/** بند من صنف: الكمية بوحدة الطلب (قطعة أو كرتونة). */
export function supplyItem(product, { pack = null, qty = QTY_SCALE } = {}) {
  return {
    product_id: product.id, unit_id: pack ? pack.id : null, name: product.name,
    unit: pack ? pack.name : product.unit, factor: pack ? pack.factor : QTY_SCALE, qty,
  };
}

/** بنود صالحة للحفظ: بلا كمية صفر، والصنف بوحدته مرة واحدة. */
export function cleanItems(items) {
  const by = new Map();
  for (const it of items || []) {
    if (!it || !it.product_id || !Number.isSafeInteger(it.qty) || it.qty <= 0) continue;
    const key = `${it.product_id}:${it.unit_id || ''}`;
    const was = by.get(key);
    by.set(key, was ? { ...was, qty: was.qty + it.qty } : {
      product_id: it.product_id, unit_id: it.unit_id || null, name: String(it.name || '').slice(0, 200), unit: it.unit || 'piece', factor: it.factor || QTY_SCALE, qty: it.qty,
    });
  }
  return [...by.values()];
}

/** رسالة خطأ أو null. */
export function supplyProblem(o) {
  if (!o.supplier_id) return 'اختر التاجر';
  if (!cleanItems(o.items).length) return 'أضف صنفًا واحدًا على الأقل';
  if (o.due_date && !isDay(o.due_date)) return 'موعد الوصول غير صحيح';
  return null;
}

/** ما وصل من كل صنف بوحدته الأساسية. lines: سطور فواتير شراء (unit_factor) أو سطور مسودة شراء (factor). */
export function arrivedMap(lines) {
  const by = new Map();
  for (const l of lines || []) {
    const was = by.get(l.product_id) || { qty: 0, name: l.name };
    by.set(l.product_id, { qty: was.qty + packToBase(l.qty, l.unit_factor || l.factor || QTY_SCALE), name: was.name });
  }
  return by;
}

const inUnit = (base, factor) => Math.round((base * QTY_SCALE) / factor);
/**
 * حال الطلبية: { state, open, rows, extras, ordered, complete, missing }
 *   rows   لكل بند { item, got, left, over } بوحدته (بالألف). الصنف المطلوب بوحدتين: الأول يأخذ كفايته ثم الثاني.
 *   extras أصناف وصلت ولم تُطلب [{ product_id, name, qty }] بوحدتها الأساسية.
 *   complete بنود وصلت كلها، missing بنود لم تصل أو نقصت.
 */
export function supplyProgress(order, lines = []) {
  const left = arrivedMap(lines);
  const items = cleanItems(order.items);
  const lastOf = new Map(items.map((it, i) => [it.product_id, i]));
  const rows = items.map((it, i) => {
    const want = packToBase(it.qty, it.factor);
    const a = left.get(it.product_id);
    const have = a ? a.qty : 0;
    const take = lastOf.get(it.product_id) === i ? have : Math.min(have, want); // الزائد يظهر على آخر بند للصنف
    if (a) a.qty -= take;
    return { item: it, got: inUnit(take, it.factor), left: inUnit(Math.max(0, want - take), it.factor), over: inUnit(Math.max(0, take - want), it.factor) };
  });
  const extras = [...left].filter(([id, a]) => a.qty > 0 && !lastOf.has(id)).map(([product_id, a]) => ({ product_id, name: a.name, qty: a.qty }));
  const missing = rows.filter((r) => r.left > 0).length;
  const some = rows.some((r) => r.got > 0) || extras.length > 0;
  const state = order.status === 'cancelled' ? 'cancelled' : !missing ? 'done' : order.status === 'closed' ? 'closed' : some ? 'part' : 'waiting';
  return { state, open: state === 'waiting' || state === 'part', rows, extras, ordered: rows.length, complete: rows.length - missing, missing };
}

/**
 * ما في فاتورة الشراء التي تُكتب الآن مقابل ما بقي من الطلبية:
 * [{ kind: 'none'|'less'|'more'|'extra', name, unit, want, got, first }] — ما طابق لا يظهر. first: أول ما يصل من الطلبية.
 */
export function compareArrival(progress, draftLines) {
  const now = supplyProgress({ items: progress.rows.filter((r) => r.left > 0).map((r) => ({ ...r.item, qty: r.left })) }, draftLines);
  const first = progress.rows.every((r) => !r.got); // لم يصل منها شيء قبل هذه الفاتورة
  const out = [];
  for (const r of now.rows) {
    if (!r.got) out.push({ kind: 'none', name: r.item.name, unit: r.item.unit, want: r.item.qty, got: 0 });
    else if (r.left) out.push({ kind: 'less', name: r.item.name, unit: r.item.unit, want: r.item.qty, got: r.got });
    else if (r.over) out.push({ kind: 'more', name: r.item.name, unit: r.item.unit, want: r.item.qty, got: r.got });
  }
  for (const x of now.extras) {
    const was = progress.rows.find((r) => r.item.product_id === x.product_id); // طُلب ووصل كله من قبل: زيادة لا صنف لم يُطلب
    out.push({ kind: was ? 'more' : 'extra', name: x.name, unit: null, want: 0, got: x.qty });
  }
  return out.map((r) => ({ ...r, first }));
}

/** اسم الوحدة: رمز من وحداتنا أو اسم عبوة كما كتبه صاحب المحل. */
export const unitText = (u) => (u && u in UNITS ? UNITS[u].short : u || '');
const qtyText = (qty, u) => `${formatQty(qty)}${u ? ` ${unitText(u)}` : ''}`;
export const itemQtyText = (it, qty = it.qty) => qtyText(qty, it.unit);
/** «طلبت 10 كرتونة، ووصل 8». */
export function compareText(r) {
  const asked = r.first ? 'طلبت' : 'بقي من طلبك';
  if (r.kind === 'none') return `لم يصل — ${asked} ${qtyText(r.want, r.unit)}`;
  if (r.kind === 'less') return `${asked} ${qtyText(r.want, r.unit)}، ووصل ${formatQty(r.got)}: ناقص ${formatQty(r.want - r.got)}`;
  if (r.kind === 'more') return r.want ? `${asked} ${qtyText(r.want, r.unit)}، ووصل ${formatQty(r.got)}: زيادة ${formatQty(r.got - r.want)}` : `زيادة ${formatQty(r.got)} على ما طلبت`;
  return `لم تطلبه — وصل ${formatQty(r.got)}`;
}

/** رسالة الطلبية للتاجر. items: بنود، أو [{ name, unit, qty }]. */
export function supplyText({ shopName, supplierName = '', number = '', items, due = null, note = null }) {
  const lines = [`مرحبًا${supplierName ? ` ${supplierName}` : ''}،`, `طلبية ${shopName}${number ? ` رقم ${number}` : ''}:`];
  items.forEach((it, i) => lines.push(`${i + 1}. ${it.name} — ${qtyText(it.qty, it.unit)}`));
  if (due) lines.push(`نحتاجها يوم ${due.split('-').reverse().join('/')}.`);
  if (note) lines.push(note);
  lines.push('شكرًا لك.');
  return lines.join('\n');
}
/** رسالة بما نقص من طلبية وصل بعضها. */
export function missingText({ shopName, supplierName = '', number = '', progress }) {
  const rows = progress.rows.filter((r) => r.left > 0);
  const lines = [`مرحبًا${supplierName ? ` ${supplierName}` : ''}،`, `من طلبية ${shopName}${number ? ` رقم ${number}` : ''} لم يصلنا بعد:`];
  rows.forEach((r, i) => lines.push(`${i + 1}. ${r.item.name} — ${qtyText(r.left, r.item.unit)}${r.got ? ` (وصل ${formatQty(r.got)} من ${formatQty(r.item.qty)})` : ''}`));
  lines.push('متى تصل؟ شكرًا لك.');
  return lines.join('\n');
}

/** طلبيات حلّ موعد وصولها أو فات ولم تكتمل. orders: [{ ...order, progress }]. */
export function suppliesDue(orders, day) {
  return orders.filter((o) => o.progress && o.progress.open && o.due_date && o.due_date <= day)
    .map((o) => ({ order: o, days: daysBetween(day, o.due_date) })).sort((a, b) => a.days - b.days);
}
export const supplyDueText = (o, day) => (o.due_date ? `موعد وصولها ${dueText(daysBetween(day, o.due_date))}` : '');
/** «وصل 3 من 5 أصناف». */
export const progressText = (p) => (p.state === 'done' ? SUPPLY_STATE.done : p.complete || p.state === 'part' ? `وصل كاملًا ${p.complete} من ${p.ordered}` : SUPPLY_STATE[p.state]);

/** المفتوحة أولًا (الأقرب موعدًا ثم الأقدم)، ثم المنتهية الأحدث أولًا. */
export function sortSupplies(list) {
  return [...list].sort((a, b) => {
    if (a.progress.open !== b.progress.open) return a.progress.open ? -1 : 1;
    if (!a.progress.open) return a.created_at < b.created_at ? 1 : -1;
    const x = a.due_date || '9', y = b.due_date || '9';
    return x === y ? (a.created_at < b.created_at ? -1 : 1) : x < y ? -1 : 1;
  });
}

/** ما تشتريه عادة من تاجر: من سطور فواتيره، الأكثر تكرارًا أولًا، بآخر كمية ووحدة. lines مرتبة الأقدم أولًا. */
export function usualItems(lines, limit = 60) {
  const by = new Map();
  for (const l of lines) {
    if (!l.product_id) continue;
    const was = by.get(l.product_id);
    by.set(l.product_id, { product_id: l.product_id, unit_id: l.unit_id || null, qty: l.qty, times: (was ? was.times : 0) + 1, at: l.created_at });
  }
  return [...by.values()].sort((a, b) => b.times - a.times || (a.at < b.at ? 1 : -1)).slice(0, limit);
}
