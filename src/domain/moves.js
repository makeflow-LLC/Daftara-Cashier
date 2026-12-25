// سجل الحركات (نقي): كل ما جرى على الكاشير في آخر أيام — بيع، قبض، دفع، دين، شراء، مصروف، إضافة، وفتح الصندوق وإغلاقه —
// بوقته واسم صاحبه، ومعه أحداث سجل التعديلات (domain/trail.js). يُقرأ من السجلات نفسها: لا نسخة ثانية تختلف عنها.
import { formatMoney } from './currency.js';
import { isVoidEntry, isOffsetEntry, isPayoutEntry, isDiscountEntry } from './ledger.js';
import { drawerOf, OWNER_DRAWER } from './cash.js';
import { categoryName } from './expenses.js';
import { VOUCHER_TITLES } from './accounting.js';
import { countOf } from './ask.js';

/** كم يومًا يعرض السجل (اليوم منها). */
export const MOVES_DAYS = 10;

/** أقسام التصفية: [المفتاح، الاسم، الأنواع التي تدخله]. */
export const MOVE_GROUPS = Object.freeze([
  ['all', 'الكل', null],
  ['sale', 'البيع', ['sale']],
  ['money', 'قبض ودفع', ['money']],
  ['debt', 'الديون', ['debt']],
  ['purchase', 'المشتريات', ['purchase']],
  ['add', 'إضافات', ['add']],
  ['change', 'تعديل وحذف', ['delete', 'price', 'invoice', 'edit', 'settings', 'transfer']],
  ['cart', 'حُذف قبل الدفع', ['cart']],
  ['stock', 'المخزون', ['stock']],
  ['cash', 'الصندوق', ['cash']],
]);

/**
 * data: { invoices, payments, customerEntries, supplierEntries, expenses, vouchers, cheques, sessions, movements, orders, quotes, plans, audit }
 *   كلها للمدة المطلوبة (from)، وallCheques: Set بمعرّفات كل الشيكات.
 * ctx: كما في trailEvents. يرجع أحداثًا بشكل أحداثها، ومعها amount (بأصغر وحدة) وdir: 'in' دخل الصندوق أو الحساب، 'out' خرج، '' لا نقد فيه.
 * by: معرّف الموظف، null صاحب المحل، undefined لا يُعرف من (سُجّل قبل أن يُحفظ الاسم).
 */
export function moveEvents(data, ctx, from = '') {
  const cur = ctx.currency || 'ILS';
  const m = (v) => formatMoney(v || 0, cur);
  const nameIn = (map, id) => (map && map.get(id)) || null;
  const out = [];
  const add = (e) => { if (e.at && e.at >= from) out.push({ tone: '', to: null, invoice: null, amount: null, dir: '', ...e, lines: (e.lines || []).filter(Boolean) }); };

  // دفعات كل فاتورة: كيف دُفعت
  const paidBy = new Map();
  for (const p of data.payments || []) if (p.invoice_id) { if (!paidBy.has(p.invoice_id)) paidBy.set(p.invoice_id, []); paidBy.get(p.invoice_id).push(p); }
  const how = (inv) => {
    const kinds = new Set((paidBy.get(inv.id) || []).filter((p) => p.method_kind !== 'credit').map((p) => (p.method_kind === 'cash' ? 'نقدًا' : nameIn(ctx.methods, p.method_id) || 'تحويل')));
    const rest = inv.total - (inv.paid || 0);
    return [...kinds, rest > 0 && inv.customer_id ? `دين ${m(rest)}` : null].filter(Boolean).join(' + ') || null;
  };
  // أصل فاتورة عُدّلت: سطر «عُدّلت» يقول ما كانت، فلا تظهر البيعة مرتين
  const replaced = new Set((data.audit || []).filter((a) => a.action === 'invoice_edit' || a.action === 'invoice_duplicate').map((a) => a.entity_id));
  for (const i of data.invoices || []) {
    if (i.deleted || replaced.has(i.id)) continue;
    const base = { id: `inv:${i.id}`, at: i.created_at, by: i.created_by || null, amount: i.total };
    const party = i.type.startsWith('purchase') ? nameIn(ctx.suppliers, i.supplier_id) : nameIn(ctx.customers, i.customer_id);
    if (i.type === 'sale') add({ ...base, kind: 'sale', dir: i.paid > 0 ? 'in' : '', icon: 'receipt', title: `بيع ${i.number || ''}`.trim(), lines: [party, how(i)], invoice: i.id });
    else if (i.type === 'sale_return') add({ ...base, kind: 'sale', dir: 'out', tone: 'warn', icon: 'undo', title: `مرتجع ${i.number || ''}`.trim(), lines: [party], invoice: i.id });
    else if (i.type === 'purchase') add({ ...base, kind: 'purchase', dir: i.paid > 0 ? 'out' : '', icon: 'truck', title: `شراء ${i.number || ''}`.trim(), lines: [party, i.paid < i.total ? `باقٍ للتاجر ${m(i.total - (i.paid || 0))}` : null], to: i.supplier_id ? `/suppliers/view?id=${i.supplier_id}` : null });
    else if (i.type === 'purchase_return') add({ ...base, kind: 'purchase', dir: '', icon: 'undo', title: `مرتجع شراء ${i.number || ''}`.trim(), lines: [party], to: i.supplier_id ? `/suppliers/view?id=${i.supplier_id}` : null });
  }

  // حسابات الزبائن والتجار: ما ليس من فاتورة (لها سطرها) ولا شيك (له سطره) ولا حذفًا (في سجل التعديلات)
  const cheques = data.allCheques || new Set();
  const plain = (e) => !e.invoice_id && !isVoidEntry(e) && !(e.payment_id && cheques.has(e.payment_id));
  for (const e of data.customerEntries || []) {
    if (!plain(e)) continue;
    const who = nameIn(ctx.customers, e.customer_id) || 'زبون';
    const base = { id: `ce:${e.id}`, at: e.created_at, by: e.created_by || null, amount: Math.abs(e.amount), to: `/customers/view?id=${e.customer_id}`, lines: [e.note] };
    if (isOffsetEntry(e)) add({ ...base, kind: 'debt', icon: 'swap', title: `مقاصّة مع ${who}` });
    else if (isPayoutEntry(e)) add({ ...base, kind: 'money', dir: 'out', icon: 'coins', title: `صرف رصيد لـ${who}` });
    else if (isDiscountEntry(e)) add({ ...base, kind: 'debt', icon: 'tag', title: `خصم من دين ${who}`, lines: [e.note === 'خصم' ? null : e.note] });
    else if (e.amount < 0) add({ ...base, kind: 'money', dir: e.payment_id ? 'in' : '', icon: 'cash', title: `دفعة من ${who}` });
    else add({ ...base, kind: 'debt', icon: 'users', title: `${e.type === 'opening' ? 'رصيد سابق' : 'دين'} على ${who}` });
  }
  for (const e of data.supplierEntries || []) {
    if (!plain(e) || isOffsetEntry(e)) continue; // المقاصّة سطرها عند الزبون
    const who = nameIn(ctx.suppliers, e.supplier_id) || 'تاجر';
    const base = { id: `se:${e.id}`, at: e.created_at, by: e.created_by || null, amount: Math.abs(e.amount), to: `/suppliers/view?id=${e.supplier_id}`, lines: [e.note] };
    if (e.amount < 0) add({ ...base, kind: 'money', dir: e.payment_id ? 'out' : '', icon: 'cash', title: `دفعة لـ${who}` });
    else add({ ...base, kind: 'debt', icon: 'truck', title: `${e.type === 'opening' ? 'رصيد سابق' : 'دين'} لـ${who}` });
  }

  for (const x of data.expenses || []) add({ id: `ex:${x.id}`, at: x.created_at, by: x.created_by || null, kind: 'money', dir: 'out', icon: 'coins', amount: x.amount, title: `مصروف: ${categoryName(x.category)}`, lines: [x.note, x.deleted ? 'حُذف بعدها' : null], to: '/expenses' });
  for (const v of data.vouchers || []) if (!v.deleted) add({ id: `vo:${v.id}`, at: v.created_at, by: v.created_by || null, kind: 'money', dir: v.type === 'receipt' ? 'in' : v.type === 'payment' ? 'out' : '', icon: v.type === 'transfer' ? 'swap' : 'book', amount: v.amount, title: `${VOUCHER_TITLES[v.type] || 'سند'} ${v.number || ''}`.trim(), lines: [v.party_name, v.note, v.status === 'void' ? 'أُلغي بعدها' : null], to: '/accounting/vouchers' });
  for (const c of data.cheques || []) if (!c.deleted) add({ id: `ch:${c.id}`, at: c.created_at, by: c.created_by || null, kind: 'money', icon: 'cheque', amount: c.amount, title: c.direction === 'in' ? 'شيك وارد' : 'شيك صادر', lines: [c.party_name, c.number ? `رقمه ${c.number}` : null], to: '/accounting/cheques' });

  for (const [list, label, icon, to] of [[data.orders, 'طلبية', 'basket', '/orders'], [data.quotes, 'عرض سعر', 'clipboard', '/quotes'], [data.plans, 'خطة تقسيط', 'calendar', '/installments']]) {
    for (const o of list || []) if (!o.deleted) add({ id: `new:${o.id}`, at: o.created_at, by: o.created_by || null, kind: 'add', icon, amount: o.total || null, title: `${label} ${o.number || ''}`.trim(), lines: [o.customer_name || nameIn(ctx.customers, o.customer_id)], to });
  }

  // الصندوق: فتحه وإغلاقه مطابقًا (الإغلاق بفرق في سجل التعديلات)
  for (const s of data.sessions || []) {
    if (s.deleted) continue;
    const key = drawerOf(s), by = key ? (key === OWNER_DRAWER ? null : key) : undefined;
    // جلسة كُتبت عند إغلاق صندوق لم يُفتح: ليس لها لحظة فتح
    if (Math.abs(Date.parse(s.created_at || s.opened_at) - Date.parse(s.opened_at)) < 60000) add({ id: `op:${s.id}`, at: s.opened_at, by, kind: 'cash', icon: 'cash', title: 'فُتح الصندوق', lines: [`فيه ${m(s.opening_cash)}`], to: '/cash' });
    if (s.closed_at && !s.difference) add({ id: `cl:${s.id}`, at: s.closed_at, by: s.closed_by || null, kind: 'cash', icon: 'lock', title: 'أُغلق الصندوق مطابقًا', lines: [s.counted ? `المعدود ${m(s.counted.cash)}` : null], to: '/cash' });
  }

  // نقل بين المخازن: سطر واحد لكل نقلة
  const moved = new Map();
  for (const x of data.movements || []) if (x.ref_type === 'transfer') { if (!moved.has(x.ref_id)) moved.set(x.ref_id, []); moved.get(x.ref_id).push(x); }
  for (const [id, list] of moved) add({ id: `tr:${id}`, at: list[0].created_at, by: list[0].created_by || null, kind: 'stock', icon: 'warehouse', title: 'نقل بضاعة بين المخازن', lines: [countOf(new Set(list.map((x) => x.product_id)).size, 'صنف')], to: '/inventory/warehouses' });
  return out;
}

const newest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1);
/** كل الحركات: ما فوق مع أحداث سجل التعديلات، الأحدث أولًا. */
export const allMoves = (moves, trail) => [...moves, ...trail.map((e) => (e.kind === 'price' && !e.id.startsWith('batch:') ? { ...e, title: `تغيّر سعر ${e.title}` } : e))].sort(newest);
