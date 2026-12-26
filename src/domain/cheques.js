// الشيكات (نقي): شيك استلمته من زبون (وارد) أو أعطيته لتاجر (صادر)، وموعد استحقاقه، وما يصير به:
//   وارد:  بانتظار ← صُرف (دخل صندوقًا) | رجع (عاد دينًا على الزبون) | جُيّر لتاجر (سدّد ما عليك له)
//   صادر:  بانتظار ← صُرف (خرج من صندوق) | أُلغي (عاد دينًا عليك للتاجر) | رجع (بقي عليك: تسدّده نقدًا أو أقساطًا)
//          وقد يُخصم من الحساب ثم يرجع: يعود المال إلى الصندوق نفسه بسندين (خرج يوم صرفه، ورجع يوم رجوعه).
// أثر الشيك على كشف الزبون أو التاجر قيود «إضافة فقط» تحمل payment_id = رقم الشيك، فلا تُعدَّل من الكشف بل من الشيك.
import { dueStatus, isDay } from './dues.js';
import { formatMoney } from './currency.js';
import { VOID_PREFIX, effectiveEntries } from './ledger.js';
import { buildSchedule, planProgress, MAX_COUNT } from './installments.js';

export const CHEQUE_STATUS = Object.freeze({
  pending: 'بانتظار الصرف', cleared: 'صُرف', bounced: 'رجع', endorsed: 'جُيّر', cancelled: 'أُلغي',
});
export const SOON_DAYS = 3;

/** رسالة خطأ أو null. */
export function chequeProblem(c) {
  if (c.direction !== 'in' && c.direction !== 'out') return 'اختر: شيك استلمته أم أعطيته';
  if (!Number.isSafeInteger(c.amount) || c.amount <= 0) return 'اكتب مبلغ الشيك';
  if (!isDay(c.due_date)) return 'اختر تاريخ استحقاق الشيك';
  if (c.party_type !== 'customer' && c.party_type !== 'supplier' && !String(c.party_name || '').trim()) return c.direction === 'in' ? 'اكتب ممّن الشيك' : 'اكتب لمن الشيك';
  if ((c.party_type === 'customer' || c.party_type === 'supplier') && !c.party_id) return c.party_type === 'customer' ? 'اختر الزبون' : 'اختر التاجر';
  return null;
}

/** وصف قصير للشيك: «شيك 100245 — بنك فلسطين». */
export function chequeLabel(c) {
  return ['شيك', c.number || null, c.bank ? `— ${c.bank}` : null].filter(Boolean).join(' ');
}

/** ما يمكن فعله بالشيك الآن: مفاتيح من clear | bounce | endorse | cancel | reopen | remove. */
export function chequeActions(c) {
  if (c.deleted) return [];
  if (c.status === 'pending') return c.direction === 'in' ? ['clear', 'endorse', 'bounce', 'remove'] : ['clear', 'bounce', 'cancel', 'remove'];
  // شيكك الذي خُصم قد يعيده البنك بعدها. والملغى قد يكون راجعًا لم يُسدَّد: يُنقل إلى الراجعة
  if (c.direction === 'out' && c.status === 'cleared') return ['bounce'];
  if (c.direction === 'out' && c.status === 'cancelled') return ['reopen'];
  if (c.status === 'endorsed') return ['bounce'];
  return [];
}

/**
 * القيود التي يكتبها حدث على الشيك في كشف الزبون أو التاجر (نقي). كلها تحمل payment_id = رقم الشيك.
 * action: record | bounce | endorse | cancel. supplierId للتجيير. (close وreopen بلا قيود: ما عليك للتاجر عاد يوم رجع الشيك.)
 * يرجع { customer: [...], supplier: [...] } — سجلات جاهزة للإضافة (بلا id ولا تاريخ).
 */
export function chequeEntries(action, c, { supplierId = null } = {}) {
  const out = { customer: [], supplier: [] };
  const label = chequeLabel(c);
  const cust = (amount, type, note) => out.customer.push({ customer_id: c.party_id, type, amount, payment_id: c.id, note });
  const supp = (id, amount, type, note) => out.supplier.push({ supplier_id: id, type, amount, payment_id: c.id, note });
  const due = c.due_date ? ` (يستحق ${c.due_date})` : '';
  if (action === 'record') {
    if (c.direction === 'in' && c.party_type === 'customer') cust(-c.amount, 'payment', `${label}${due}`);
    if (c.direction === 'out' && c.party_type === 'supplier') supp(c.party_id, -c.amount, 'payment', `${label}${due}`);
  } else if (action === 'bounce') {
    // الشيك الوارد رجع: يعود دينًا على الزبون؛ وإن كان مجيَّرًا لتاجر يعود ما عليك له
    if (c.party_type === 'customer') cust(c.amount, 'adjustment', `${label} رجع`);
    // شيكك رجع: ما عليك للتاجر يعود كما كان حتى تسدّده
    if (c.direction === 'out' && c.party_type === 'supplier') supp(c.party_id, c.amount, 'adjustment', `${label} رجع`);
    if (c.status === 'endorsed' && c.endorsed_to) supp(c.endorsed_to, c.amount, 'adjustment', `${label} المجيَّر رجع`);
  } else if (action === 'endorse') {
    supp(supplierId, -c.amount, 'payment', `${label} مجيَّر${c.party_name ? ` من ${c.party_name}` : ''}`);
  } else if (action === 'cancel') {
    if (c.party_type === 'supplier') supp(c.party_id, c.amount, 'adjustment', `${label} أُلغي`);
  }
  return out;
}

/** قيد عكسي لقيد شيك (عند حذف شيك سُجّل خطأ أو التراجع عن حدث). */
export function chequeUndoEntry(entry) {
  const { id, created_at, shop_id, device_id, created_by, ...rest } = entry;
  return { ...rest, amount: -entry.amount, note: `${VOID_PREFIX}${id}` };
}

// ---------- شيكاتك الراجعة: ما دُفع عنها وما بقي ----------
// دفعة عن شيك راجع: لتاجر = دفعة تاجر عادية ملاحظتها الداخلية (payments.note) تحمل رقم الشيك، ولغيره = سند صرف مقابله
// حساب «شيكات عليك». والأقساط مواعيد فقط: settings.chequePlans = { [رقم الشيك]: { total, count, period, first_due, before, unit } }.
const PAY_MARK = ' chq:';
/** ملاحظة الدفعة الداخلية (لا تُعرض). */
export const chequePayNote = (base, chequeId) => (chequeId ? `${base}${PAY_MARK}${chequeId}` : base);
/** رقم الشيك الذي تسدّده هذه الدفعة، أو null. */
export function chequeOfPayment(p) {
  const n = String(p?.note || ''), i = n.indexOf(PAY_MARK);
  return i < 0 ? null : n.slice(i + PAY_MARK.length);
}
/** سند يخص شيكًا: 'cleared' خُصم يوم صرفه | 'returned' عاد يوم رجوعه | 'settle' دفعة عنه | null. */
export const chequeVoucherKind = (v) => (v?.ref_id && !v.ref_table && Array.isArray(v.lines) && v.lines[0]?.cheque) || null;

/**
 * ما دُفع عن الشيكات الراجعة: Map(رقم الشيك → [{ id, source: 'supplier'|'voucher', at, amount, account, entry }]) الأقدم أولًا.
 * entries: قيود التجار كلها (الملغى يُستبعد هنا)، payments: دفعاتها، vouchers: السندات.
 */
export function chequePayments({ entries = [], payments = [], vouchers = [] }) {
  const out = new Map();
  const add = (id, x) => { if (!out.has(id)) out.set(id, []); out.get(id).push(x); };
  const byId = new Map(payments.map((p) => [p.id, p]));
  for (const e of effectiveEntries(entries)) {
    const p = e.type === 'payment' && e.payment_id ? byId.get(e.payment_id) : null;
    const id = chequeOfPayment(p);
    if (id) add(id, { id: e.id, source: 'supplier', at: e.created_at, amount: -e.amount, account: p.method_id, entry: e });
  }
  for (const v of vouchers) {
    if (v.deleted || v.status === 'void' || chequeVoucherKind(v) !== 'settle') continue;
    add(v.ref_id, { id: v.id, source: 'voucher', at: v.voucher_at || v.created_at, amount: v.amount, account: v.account });
  }
  for (const list of out.values()) list.sort((a, b) => (a.at < b.at ? -1 : 1));
  return out;
}

/** حقول خطة أقساط شيك راجع. remaining: الباقي عليه الآن، paid: ما دُفع قبلها. يرجع { plan } أو { problem }. */
export function chequePlan({ count, period, first_due }, { remaining, paid = 0, unit = 100 }) {
  if (!(remaining > 0)) return { problem: 'لم يبقَ شيء على هذا الشيك' };
  if (!Number.isSafeInteger(count) || count < 2) return { problem: 'عدد الأقساط قسطان على الأقل' };
  if (count > MAX_COUNT) return { problem: `أكثر عدد للأقساط ${MAX_COUNT}` };
  if (!isDay(first_due)) return { problem: 'اختر موعد القسط الأول' };
  if (remaining < count) return { problem: 'المبلغ أصغر من عدد الأقساط' };
  return { plan: { total: remaining, count, period: period === 'week' ? 'week' : 'month', first_due, before: paid, unit } };
}

/** حال شيك صادر رجع: { cheque, paid, remaining, open, pays, plan, progress } — progress من planProgress أو null. */
export function returnState(c, pays = [], plan = null, today = null) {
  const paid = pays.reduce((a, x) => a + x.amount, 0);
  const remaining = Math.max(0, c.amount - paid);
  const open = !c.deleted && c.direction === 'out' && c.status === 'bounced' && remaining > 0;
  const schedule = open && plan ? buildSchedule(plan, plan.unit || 100) : [];
  return { cheque: c, paid, remaining, open, pays, plan: schedule.length ? plan : null, progress: schedule.length ? planProgress({ ...plan, schedule }, paid - (plan.before || 0), today) : null };
}

/** أقساط الشيكات الراجعة التي حلّت أو اقتربت في يوم: [{ cheque, days, date, amount }]. rows: من returnState. */
export function returnedDue(rows, today, soonDays = SOON_DAYS) {
  const out = [];
  for (const r of rows) {
    if (!r.open || !r.plan) continue;
    const p = returnState(r.cheque, r.pays, r.plan, today).progress;
    if (!p.next || p.next.days > soonDays) continue;
    out.push({ cheque: r.cheque, days: p.next.days, date: p.next.due, amount: Math.min(r.remaining, p.overdue || p.next.left) });
  }
  return out.sort((a, b) => a.days - b.days);
}

/** حالة موعد شيك بانتظار الصرف: { days, state: overdue | today | soon | later }. */
export function chequeDue(c, today, soonDays = SOON_DAYS) {
  return dueStatus(c.due_date, today, soonDays);
}

/**
 * الشيكات التي حان موعدها أو اقترب (خلال soonDays) ولم تُصرف بعد، الأقدم موعدًا أولًا.
 * كل عنصر: { cheque, days, state }.
 */
export function chequesDue(cheques, today, soonDays = SOON_DAYS) {
  const out = [];
  for (const c of cheques) {
    if (c.deleted || c.status !== 'pending' || !isDay(c.due_date)) continue;
    const st = chequeDue(c, today, soonDays);
    if (st.state === 'later') continue;
    out.push({ cheque: c, days: st.days, state: st.state });
  }
  return out.sort((a, b) => a.days - b.days);
}

/** سطر التنبيه في الرئيسية: { title, total, overdue, count } أو null. */
export function chequesSummary(list) {
  if (!list || !list.length) return null;
  const total = list.reduce((a, x) => a + x.cheque.amount, 0);
  const overdue = list.filter((x) => x.state === 'overdue').length;
  if (list.length === 1) {
    const { cheque: c, state, days } = list[0];
    const who = c.party_name ? ` ${c.direction === 'in' ? 'من' : 'لـ'} ${c.party_name}` : '';
    const when = state === 'overdue' ? 'فات موعده' : state === 'today' ? 'يستحق اليوم' : days === 1 ? 'يستحق غدًا' : `يستحق بعد ${days} أيام`;
    return { title: `${c.direction === 'in' ? 'شيك لك' : 'شيك عليك'}${who} ${when}`, total, overdue, count: 1 };
  }
  return { title: `${list.length} شيكات حان موعدها أو اقترب`, total, overdue, count: list.length };
}

/** مجاميع الشيكات التي لم تُصرف: { inTotal, inCount, outTotal, outCount }. */
export function chequeTotals(cheques) {
  const t = { inTotal: 0, inCount: 0, outTotal: 0, outCount: 0 };
  for (const c of cheques) {
    if (c.deleted || c.status !== 'pending') continue;
    if (c.direction === 'in') { t.inTotal += c.amount; t.inCount += 1; } else { t.outTotal += c.amount; t.outCount += 1; }
  }
  return t;
}

/**
 * قائمة للعرض: بانتظار الصرف أولًا (الأقرب موعدًا)، ثم المنتهية (الأحدث أولًا).
 * filter: { direction, status ('' | pending | returned | done), query, open: أرقام شيكاتك الراجعة التي لم تُسدَّد }.
 */
export function filterCheques(cheques, { direction = '', status = '', query = '', open = new Set() } = {}, normalize = (s) => String(s || '').trim()) {
  const q = normalize(query);
  return cheques.filter((c) => {
    if (c.deleted) return false;
    if (direction && c.direction !== direction) return false;
    if (status === 'pending' && c.status !== 'pending') return false;
    if (status === 'returned' && !(c.status === 'bounced' && (c.direction === 'in' || open.has(c.id)))) return false;
    if (status === 'done' && (c.status === 'pending' || open.has(c.id))) return false;
    if (!q) return true;
    return normalize(c.party_name).includes(q) || normalize(c.bank).includes(q) || String(c.number || '').includes(String(query).trim());
  }).sort((a, b) => {
    const pa = a.status === 'pending' ? 0 : 1, pb = b.status === 'pending' ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (pa === 0) return String(a.due_date).localeCompare(String(b.due_date));
    return String(b.status_at || b.updated_at || '').localeCompare(String(a.status_at || a.updated_at || ''));
  });
}

/** رسالة واتساب تذكّر صاحب الشيك بموعده (مهذبة وقصيرة). */
export function chequeReminderText({ shopName, cheque, currency = 'ILS' }) {
  return `مرحبًا ${cheque.party_name || ''}،\nنذكّرك بأن ${chequeLabel(cheque)} بمبلغ ${formatMoney(cheque.amount, currency)} يستحق بتاريخ ${cheque.due_date}.\n${shopName}`.replace('مرحبًا ،', 'مرحبًا،');
}
