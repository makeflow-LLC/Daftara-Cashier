// ما أُزيل من السلة قبل الدفع (نقي). صنف مُسح ثم حُذف قبل حفظ الفاتورة لا يترك أثرًا في الفواتير: قد يكون خطأ مسح،
// وقد يكون بضاعة خرجت بلا ثمن. السلة تتذكر أعلى كمية وصل إليها كل صنف (seen)، وعند الحفظ (أو حين تُفرغ) يُكتب الفرق
// سطرًا واحدًا في سجل العمليات: action = 'cart_removed'. التراجع وإعادة الصنف لا يُحسبان، لأن الكمية تعود كما كانت.
import { lineAmount, formatQty } from './units.js';
import { formatMoney } from './currency.js';

const MAX_ITEMS = 12;
// السعر المغيَّر يختم مفتاح السطر بـ ‎:custom: السطر نفسه ما زال في السلة
const idOf = (l) => (l.product_id ? `${l.product_id}:${l.unit_id || ''}${l.serial ? `:${l.serial.n}` : ''}` : String(l.key || l.name).replace(/(:custom)+$/, ''));

function group(lines) {
  const by = new Map();
  for (const l of lines) {
    const id = idOf(l), g = by.get(id) || { name: l.name, qty: 0, value: 0 };
    g.qty += l.qty;
    g.value += lineAmount(l.unit_price, l.qty);
    by.set(id, g);
  }
  return by;
}

/** يحدّث أعلى كمية رآها البائع لكل صنف. seen: { [id]: { name, qty, value } } أو null. */
export function trackSeen(seen, lines) {
  let next = seen || null;
  for (const [id, g] of group(lines)) if (!next || !next[id] || g.qty > next[id].qty) next = { ...(next || {}), [id]: g };
  return next;
}

/** ما نقص من السلة عن أعلى ما وصلت إليه: [{ name, qty, value }]، الأغلى أولًا. */
export function removedFrom(seen, lines) {
  if (!seen) return [];
  const now = group(lines);
  const out = [];
  for (const [id, was] of Object.entries(seen)) {
    const gone = was.qty - (now.get(id)?.qty || 0);
    if (gone > 0) out.push({ name: was.name, qty: gone, value: Math.round((was.value * gone) / was.qty) });
  }
  return out.sort((a, b) => b.value - a.value);
}

/** بيانات السطر في سجل العمليات، أو null إن لم يُزَل شيء. */
export function removedLog(items, { number = null } = {}) {
  if (!items.length) return null;
  return {
    number, count: items.length, value: items.reduce((a, x) => a + x.value, 0),
    items: items.slice(0, MAX_ITEMS).map((x) => ({ name: String(x.name).slice(0, 60), qty: x.qty, value: x.value })),
  };
}

/** أسطر الأصناف كما تُعرض: «كولا × 2 — 6.00 ₪». */
export function removedLines(data, currency = 'ILS', max = 3) {
  const list = data.items || [];
  const out = list.slice(0, max).map((x) => `${x.name} × ${formatQty(x.qty)} — ${formatMoney(x.value, currency)}`);
  if (data.count > out.length) out.push(`و${data.count - out.length} غيرها`);
  return out;
}

/** مجموع ما أُزيل لكل شخص من أحداث السجل (kind = 'cart'): [{ by, times, value, sales }]، الأكثر قيمة أولًا. sales: كم فاتورة باع في المدة. */
export function removedByPerson(events) {
  const by = new Map();
  for (const e of events) {
    const id = e.by || null;
    if (!by.has(id)) by.set(id, { by: id, times: 0, value: 0, sales: 0 });
    const p = by.get(id);
    if (e.kind === 'cart') { p.times += 1; p.value += e.amount || 0; } else if (e.kind === 'sale' && e.dir !== 'out') p.sales += 1;
  }
  return [...by.values()].filter((p) => p.times).sort((a, b) => b.value - a.value);
}
