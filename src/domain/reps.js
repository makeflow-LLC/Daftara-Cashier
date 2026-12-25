// مندوب المبيعات (نقي): موظف يبيع خارج المحل من بضاعة سيارته. السيارة مخزن كأي مخزن (branches)، وفي بطاقة الموظف
// place = معرّفها (domain/staff.js placeOf)، فما يبيعه ينقص منها هي لا من المحل.
// يومه: ما حُمّل في السيارة، وما باع، وما حصّل، والنقد الذي يسلّمه، وما بقي معه.
import { sum } from './money.js';
import { formatMoney } from './currency.js';
import { formatQty } from './units.js';

/** اسم سيارة مندوب جديد. */
export const carName = (name) => `سيارة ${String(name || '').trim()}`.trim();

/** المندوبون من إعداد الموظفين: من له سيارة يبيع منها، أو دوره مندوب. */
export function repsOf(staff) {
  if (!staff || !staff.enabled) return [];
  return (staff.members || []).filter((m) => m.active !== false && (m.place || m.role === 'rep'));
}

const inside = (at, from, to) => at >= from && at < to;

/**
 * يوم المندوب (أو فترته).
 *   invoices  فواتيره، payments  دفعاته، expenses مصاريف دفعها من نقده — كلها باسمه (created_by)
 *   movements حركات سيارته منذ from (وما بعد to إن وُجد: منها يُعرف ما كان فيها في نهاية الفترة)
 *   stock     Map(product_id → الكمية في السيارة الآن)
 * يرجع { sales, count, returns, net, cash, app, credit, collected, spent, handover, items, loaded, left }
 *   items: [{ product_id, start, loaded, sold, back (رجع للمحل), other, left }] الأكثر بيعًا أولًا.
 *   handover: النقد الذي معه من هذه الفترة = ما قبضه نقدًا − ما ردّه نقدًا − ما صرفه منه.
 */
export function repDay({ invoices = [], payments = [], expenses = [], movements = [], stock = new Map(), from, to }) {
  const live = invoices.filter((i) => !i.deleted && i.status !== 'void' && inside(i.created_at, from, to));
  const sold = live.filter((i) => i.type === 'sale');
  const back = live.filter((i) => i.type === 'sale_return');
  const pays = payments.filter((p) => !p.deleted && !p.supplier_id && inside(p.created_at, from, to));
  const sign = (p) => (p.direction === 'out' ? -p.amount : p.amount);
  const cash = sum(pays.filter((p) => p.method_kind === 'cash'), sign);
  const spent = sum(expenses.filter((e) => !e.deleted && inside(e.created_at, from, to)), (e) => e.amount);
  const sales = sum(sold, (i) => i.total);
  const returns = sum(back, (i) => i.total);

  const items = new Map();
  const at = (id) => { if (!items.has(id)) items.set(id, { product_id: id, start: 0, loaded: 0, sold: 0, back: 0, other: 0, left: stock.get(id) || 0 }); return items.get(id); };
  for (const [id, qty] of stock) if (qty) at(id);
  for (const m of movements) {
    if (m.created_at < from) continue;
    const r = at(m.product_id);
    if (m.created_at >= to) { r.left -= m.qty; continue; } // حدث بعد الفترة: لم يكن قد وقع في نهايتها
    if (m.type === 'sale' || m.type === 'sale_return') r.sold -= m.qty;
    else if (m.type === 'transfer_out') r.back -= m.qty;
    else if (m.type === 'transfer_in' || m.type === 'purchase' || m.type === 'opening') r.loaded += m.qty;
    else r.other += m.qty; // جرد وتالف
  }
  for (const r of items.values()) r.start = r.left - r.loaded - r.other + r.sold + r.back;
  const list = [...items.values()].filter((r) => r.start || r.loaded || r.sold || r.back || r.other || r.left)
    .sort((a, b) => b.sold - a.sold || b.left - a.left);
  return {
    sales, count: sold.length, returns, net: sales - returns,
    cash, app: sum(pays.filter((p) => p.method_kind === 'transfer'), sign),
    credit: sum(pays.filter((p) => p.method_kind === 'credit'), sign),
    collected: sum(pays.filter((p) => !p.invoice_id && p.customer_id && p.method_kind !== 'credit'), sign),
    spent, handover: cash - spent,
    items: list, loaded: list.filter((r) => r.loaded > 0).length, left: list.filter((r) => r.left > 0).length,
  };
}

/** هل في اليوم شيء يُذكر؟ */
export const quietDay = (d) => !d.count && !d.returns && !d.cash && !d.app && !d.collected;

/** ملخص اليوم رسالةً (واتساب). names: Map(product_id → الاسم). */
export function repText({ shopName, name, label, day, names = new Map(), currency = 'ILS', top = 15 }) {
  const m = (v) => formatMoney(v, currency);
  const out = [`${name} — ${label}`, shopName || '', '',
    `باع: ${m(day.net)} في ${day.count} فاتورة`,
    `نقدًا يسلّمه: ${m(day.handover)}`,
    day.app ? `تحويل ومحفظة: ${m(day.app)}` : null,
    day.credit ? `على الحساب: ${m(day.credit)}` : null,
    day.collected ? `منها ديون حصّلها: ${m(day.collected)}` : null,
    day.spent ? `صرف: ${m(day.spent)}` : null];
  const sold = day.items.filter((r) => r.sold > 0);
  if (sold.length) {
    out.push('', 'ما باعه (وما بقي في السيارة):');
    for (const r of sold.slice(0, top)) out.push(`• ${names.get(r.product_id) || 'صنف'}: ${formatQty(r.sold)} (بقي ${formatQty(Math.max(0, r.left))})`);
    if (sold.length > top) out.push(`و${sold.length - top} صنف آخر`);
  }
  return out.filter((x) => x !== null).join('\n').replace(/\n{3,}/g, '\n\n');
}
