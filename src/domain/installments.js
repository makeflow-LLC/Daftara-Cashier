// التقسيط (نقي): دين على زبون (من بيع آجل غالبًا) يُقسَم أقساطًا بمواعيد — شهرية أو أسبوعية.
//   الخطة لا تُنشئ دينًا ولا تغيّر الرصيد: الدين قيد على حساب الزبون كالمعتاد، والخطة جدول مواعيد فوقه.
//   كل دفعة تُسجَّل عن الخطة تحمل plan_id في قيد الزبون، فالمدفوع من الخطة = مجموع تلك القيود القائمة
//   (الملغاة بقيد عكسي لا تُحسب). المدفوع يملأ الأقساط بالترتيب: الأقدم أولًا.
//   الجدول (schedule) يُحفظ مع الخطة عند إنشائها فلا يتغير بعدها.
import { formatMoney } from './currency.js';
import { addDays, daysBetween, dueText } from './dues.js';
import { dateTimeText } from './invoice.js';
import { effectiveEntries, settlingEntries, statement } from './ledger.js';
import { sum } from './money.js';

export const PERIODS = Object.freeze({ month: 'شهري', week: 'أسبوعي' });
export const COUNTS = Object.freeze([3, 4, 6, 10, 12]);
export const MAX_COUNT = 60;
export const PLAN_STATUS = Object.freeze({ active: 'جارية', done: 'سُدّدت', cancelled: 'ملغاة' });

const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
export const dayText = (d) => { const [y, m, dd] = String(d).split('-'); return `${dd}/${m}/${y}`; };

/** يوم + n شهر. يوم 31 في شهر أقصر يصير آخر يوم فيه (31/1 + شهر = 28/2 أو 29/2). */
export function addMonths(day, n) {
  const [y, m, d] = String(day).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1, 12));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0, 12)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** موعد القسط رقم i (من 0). */
export const dueOf = (first, period, i) => (period === 'week' ? addDays(first, i * 7) : addMonths(first, i));

/**
 * جدول الأقساط: [{ due, amount }]. الأقساط متساوية مقرّبة إلى وحدة العملة الكاملة (unit = 100 للشيكل)،
 * والأخير يأخذ الفرق — «6 أقساط × 250 والأخير 245». مبلغ صغير لا يُقرَّب: يُقسَم بالتساوي والفرق على الأول.
 */
export function buildSchedule({ total, count, first_due, period = 'month' }, unit = 100) {
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(count) || count < 1 || !isDay(first_due)) return [];
  let each = Math.floor(total / count / unit) * unit;
  const amounts = [];
  if (each > 0 && total - each * (count - 1) > 0) {
    // يرفع القسط وحدة إن بقي للأخير أكثر من قسطين (حتى لا يكون الأخير ضخمًا)
    while (total - each * (count - 1) > each * 2 && total - (each + unit) * (count - 1) > 0) each += unit;
    for (let i = 0; i < count - 1; i++) amounts.push(each);
    amounts.push(total - each * (count - 1));
  } else {
    const base = Math.floor(total / count);
    for (let i = 0; i < count; i++) amounts.push(base);
    amounts[0] += total - base * count;
  }
  return amounts.map((amount, i) => ({ due: dueOf(first_due, period, i), amount }));
}

/** حقول الخطة بعد التنظيف (ما يكتبه البائع). */
export function cleanPlan(p, unit = 100) {
  const period = p.period === 'week' ? 'week' : 'month';
  const count = Number.isSafeInteger(p.count) ? p.count : 0;
  const total = Number.isSafeInteger(p.total) ? p.total : 0;
  const first_due = isDay(p.first_due) ? p.first_due : null;
  return {
    customer_id: p.customer_id || null,
    invoice_id: p.invoice_id || null,
    total, count, period, first_due,
    schedule: first_due ? buildSchedule({ total, count, first_due, period }, unit) : [],
    note: String(p.note ?? '').trim().replace(/\s+/g, ' ').slice(0, 200) || null,
  };
}

/** رسالة خطأ أو null. balance: رصيد الزبون الآن، planned: ما عليه في خطط جارية أخرى (لم يُسدَّد بعد). */
export function planProblem(p, { balance = null, planned = 0 } = {}) {
  if (!p.customer_id) return 'اختر الزبون';
  if (!Number.isSafeInteger(p.total) || p.total <= 0) return 'اكتب المبلغ المقسَّط';
  if (!Number.isSafeInteger(p.count) || p.count < 2) return 'عدد الأقساط قسطان على الأقل';
  if (p.count > MAX_COUNT) return `أكثر عدد للأقساط ${MAX_COUNT}`;
  if (!p.first_due) return 'اختر موعد القسط الأول';
  if (p.total < p.count) return 'المبلغ أصغر من عدد الأقساط';
  if (Number.isSafeInteger(balance)) {
    if (balance <= 0) return 'لا دين على الزبون ليُقسَّط — بِع له آجلًا أولًا';
    if (p.total > balance - planned) return planned > 0 ? 'المبلغ أكبر مما عليه خارج خططه الجارية' : 'المبلغ أكبر من دين الزبون';
  }
  return null;
}

/** المدفوع عن الخطة من قيود الزبون (كل قيوده: العكسية والملغاة تُستبعد هنا). دفعة وخصم معها كلاهما يُحسب. */
export function planPaid(entries, planId) {
  return Math.max(0, -sum(effectiveEntries(entries || []).filter((e) => e.plan_id === planId && e.amount < 0), (e) => e.amount));
}

/**
 * المدفوع من كل خطة لزبون واحد: plans خططه، entries كل قيوده. يرجع Map(id → paid).
 * الباقي على الخطط الجارية لا يتجاوز دين الزبون الفعلي: إن سدّد دينه بدفعات عامة (أو مرتجع أو خصم) تُعدّ خططه
 * مسدّدة بقدر ذلك — الأقدم خطةً أولًا. فلا تبقى خطة «متأخرة» على زبون لا دين عليه.
 * وما سُدّد من الخطة لا يعود: دين جديد بعد التسديد ليس من أقساطها، فنمرّ على القيود بترتيبها ونحفظ أقل باقٍ وصلته.
 */
export function plansPaid(plans, entries) {
  const out = new Map();
  const rows = statement(settlingEntries(effectiveEntries(entries || [])));
  const totalOf = (p) => sum(p.schedule || [], (s) => s.amount) || p.total || 0;
  // الأحدث خطةً أولًا: الباقي من الدين عليها، فتكون الدفعات قد سدّدت الأقدم
  const live = plans.filter((p) => p.status === 'active').sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const left = new Map(live.map((p) => [p.id, totalOf(p)]));
  const own = new Map(live.map((p) => [p.id, 0]));
  const allocate = (balance, at = null) => {
    let room = Math.max(0, balance);
    for (const p of live) {
      if (at !== null && !((p.created_at || '') < at)) continue; // الخطة لم تُنشأ بعد
      const l = Math.min(left.get(p.id), Math.max(0, totalOf(p) - own.get(p.id)), room);
      left.set(p.id, l);
      room -= l;
    }
  };
  let balance = 0;
  for (const e of rows) {
    balance = e.balance;
    if (e.amount >= 0) continue;
    if (e.plan_id && own.has(e.plan_id)) own.set(e.plan_id, own.get(e.plan_id) - e.amount);
    if (live.length) allocate(balance, e.created_at);
  }
  allocate(balance);
  for (const p of plans) out.set(p.id, p.status === 'active' ? totalOf(p) - left.get(p.id) : planPaid(entries, p.id));
  return out;
}

/**
 * حال الخطة اليوم. paid من planPaid. يرجع:
 *   items   [{ n, due, amount, paid, left, state: paid|partial|late|today|soon|upcoming, days }]
 *   paid, remaining, overdue (المستحق حتى اليوم ولم يُدفع), lateCount, next (أول قسط لم يُسدَّد كاملًا), done, status
 */
export function planProgress(plan, paid, today) {
  let left = Math.max(0, paid);
  let overdue = 0, lateCount = 0, next = null;
  const items = (plan.schedule || []).map((s, i) => {
    const p = Math.min(left, s.amount);
    left -= p;
    const days = daysBetween(today, s.due);
    const rest = s.amount - p;
    let state;
    if (!rest) state = 'paid';
    else if (days < 0) state = 'late';
    else if (days === 0) state = 'today';
    else if (p > 0) state = 'partial';
    else state = days <= 3 ? 'soon' : 'upcoming';
    if (rest && days <= 0) overdue += rest;
    if (rest && days < 0) lateCount += 1;
    const item = { n: i + 1, due: s.due, amount: s.amount, paid: p, left: rest, state, days };
    if (rest && !next) next = item;
    return item;
  });
  const total = sum(plan.schedule || [], (s) => s.amount) || plan.total || 0;
  const done = paid >= total;
  return {
    items, paid: Math.min(paid, total), remaining: Math.max(0, total - paid), overdue, lateCount, next, done,
    status: plan.status === 'cancelled' ? 'cancelled' : done ? 'done' : 'active',
  };
}

/** نص حال الخطة في سطر: «متأخر قسطان (500 ₪)» أو «القسط القادم 15/01 — 250 ₪» … */
export function planLine(progress, currency = 'ILS') {
  if (progress.status === 'cancelled') return 'ملغاة';
  if (progress.done) return 'سُدّدت كاملة';
  if (progress.lateCount) return `متأخر ${progress.lateCount === 1 ? 'قسط' : progress.lateCount === 2 ? 'قسطان' : `${progress.lateCount} أقساط`} (${formatMoney(progress.overdue, currency)})`;
  const n = progress.next;
  if (!n) return '';
  if (n.state === 'today') return `قسط اليوم — ${formatMoney(n.left, currency)}`;
  return `القسط القادم ${dueText(n.days)} (${dayText(n.due)}) — ${formatMoney(n.left, currency)}`;
}

/** ترتيب الخطط: المتأخرة أولًا (الأكثر تأخرًا)، ثم أقربها موعدًا، ثم المسدّدة والملغاة. */
export function sortPlans(rows) {
  const rank = (r) => (r.progress.status !== 'active' ? 3 : r.progress.lateCount ? 0 : r.progress.next && r.progress.next.days <= 3 ? 1 : 2);
  const day = (r) => (r.progress.next ? r.progress.next.due : '9999-12-31');
  return [...rows].sort((a, b) => rank(a) - rank(b) || day(a).localeCompare(day(b)) || b.progress.overdue - a.progress.overdue);
}

/** أعداد الشاشة والرئيسية: { active, late, lateAmount, week (مستحق خلال 7 أيام), weekAmount, remaining }. */
export function planCounts(rows, today) {
  const c = { active: 0, late: 0, lateAmount: 0, week: 0, weekAmount: 0, remaining: 0 };
  for (const r of rows) {
    if (r.progress.status !== 'active') continue;
    c.active += 1;
    c.remaining += r.progress.remaining;
    if (r.progress.lateCount) { c.late += 1; c.lateAmount += r.progress.overdue; }
    const soon = r.progress.items.filter((it) => it.left > 0 && it.days >= 0 && daysBetween(today, it.due) <= 7);
    if (soon.length) { c.week += 1; c.weekAmount += sum(soon, (it) => it.left); }
  }
  return c;
}

/** المبلغ المقترح للدفعة الآن: المتأخر والمستحق اليوم، وإلا القسط القادم. */
export function suggestedPayment(progress) {
  if (progress.done || progress.status === 'cancelled') return 0;
  if (progress.overdue > 0) return progress.overdue;
  return progress.next ? progress.next.left : 0;
}

/** رسالة تذكير واتساب بالقسط. */
export function installmentReminderText({ shopName, customerName, plan, progress, currency = 'ILS' }) {
  const m = (v) => formatMoney(v, currency);
  const out = [`مرحبًا ${customerName || ''}،`.replace(' ،', '،')];
  if (progress.lateCount) out.push(`نذكّرك بأقساط مستحقة عليك بقيمة ${m(progress.overdue)} (خطة التقسيط ${plan.number}).`);
  else if (progress.next) out.push(`نذكّرك بالقسط رقم ${progress.next.n} بقيمة ${m(progress.next.left)}، موعده ${dayText(progress.next.due)} (خطة التقسيط ${plan.number}).`);
  out.push(`الباقي من الخطة: ${m(progress.remaining)}.`);
  out.push(shopName || '');
  return out.filter(Boolean).join('\n');
}

const STATE_TEXT = { paid: 'مدفوع', partial: 'دُفع جزء', late: 'متأخر', today: 'اليوم', soon: 'قريبًا', upcoming: '' };

/** جدول الأقساط للزبون: بشكل الفاتورة (شاشة، صورة واتساب، طباعة). */
export function planDoc(plan, progress, shop = {}, { customerName = '', currency = 'ILS' } = {}) {
  const m = (v) => formatMoney(v, currency);
  const totals = [
    { label: 'المبلغ المقسَّط', value: m(sum(plan.schedule || [], (s) => s.amount) || plan.total), strong: true },
    { label: 'الأقساط', value: `${plan.count} × ${PERIODS[plan.period] || ''}` },
    { label: 'المدفوع', value: m(progress.paid) },
    { label: 'الباقي', value: m(progress.remaining), strong: true },
  ];
  if (progress.overdue > 0) totals.push({ label: 'مستحق الآن', value: m(progress.overdue) });
  const cancelled = progress.status === 'cancelled';
  return {
    shopName: shop.name || '', shopPhone: shop.phone || '', shopAddress: shop.address || '',
    title: `جدول أقساط${cancelled ? ' ملغى' : ''}`, number: plan.number || '', date: dateTimeText(plan.created_at),
    voided: cancelled,
    party: customerName ? `الزبون: ${customerName}` : '',
    contact: [],
    rows: progress.items.map((it) => ({
      name: `القسط ${it.n} — ${dayText(it.due)}`,
      calc: it.state === 'partial' ? `دُفع ${formatMoney(it.paid, currency, { symbol: false })}، الباقي ${formatMoney(it.left, currency, { symbol: false })}` : STATE_TEXT[it.state] || '',
      total: m(it.amount),
    })),
    totals,
    foot: progress.done ? 'سُدّدت الأقساط كاملة — شكرًا لكم' : 'شكرًا لالتزامكم بمواعيد الأقساط',
    promo: null,
  };
}
