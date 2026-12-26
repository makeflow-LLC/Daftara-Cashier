// ما ينتظر صاحب المحل (نقي): الأقساط، الطلبيات، الشيكات، الرواتب، دفعات التجار، والمخزون — ليوم معيّن.
// تستعمله الرئيسية («تنبيهات»)، وتقرير المساء («غدًا ينتظرك»)، وجدولة التنبيهات التي تصل والتطبيق مغلق.
// المصادر تُجمع مرة واحدة (core/agenda.js) ثم يُحسب منها أي يوم: اليوم، غدًا، أو بعد أسبوع.
import { formatMoney } from './currency.js';
import { dueText, supplierDues } from './dues.js';
import { ordersDue, orderDueText } from './orders.js';
import { planProgress, planLine } from './installments.js';
import { chequesDue, returnedDue } from './cheques.js';
import { payrollDue } from './expenses.js';
import { daysLeftText } from './inventory.js';
import { liquidityItem } from './liquidity.js';
import { creditsDue, invoicesText } from './terms.js';
import { suppliesDue, supplyDueText, progressText } from './supply.js';
import { formatQty } from './units.js';
import { goodsAgenda } from './goodsback.js';

/**
 * src (كلها اختيارية، وما لا يحق للمستخدم رؤيته يُترك فارغًا):
 *   plans      [{ plan, customer, paid }]    خطط الأقساط الجارية والمدفوع منها
 *   credits    [{ id, name, dues }]          فواتير الزبائن الآجلة التي لها موعد (domain/terms.js)
 *   orders     [order]                       الطلبيات
 *   cheques    [cheque]
 *   returned   [{ cheque, pays, plan… }] شيكاتك الراجعة (returnState): أقساطها
 *   payroll    { employees, expenses } | null
 *   suppliers  [{ id, name, balance }], supplierDues: settings.supplierDues
 *   soon       [{ p, daysLeft, qty }]        مساعد المخزون (يخلص قريبًا)
 *   alerts     { out, low, expiring }        تنبيهات المخزون
 *   supplies   [{ ...order, progress }]      طلبيات المحل من التجار (domain/supply.js)
 *   liquidity  { cfg, have }                 ميزان الكاش والتطبيق (domain/liquidity.js)
 *   shared     عناصر جاهزة من الفواتير المشتركة (domain/shared.js sharedAgenda)
 *   goodsback  [صف]                         ما يُرجَع للتجار وحتى متى (domain/goodsback.js)
 * within: الأقساط التي يحلّ موعدها خلال كم يوم (0 = اليوم وما تأخر).
 * stock: هل نضيف المخزون؟ (حاله الآن فقط، فلا معنى له ليوم بعيد). perGroup: أقصى عدد من كل نوع.
 * كل عنصر: { kind, key, icon, title, sub, tone: danger|warn|info, days (من ذلك اليوم؛ null للمخزون), route }.
 */
export function agendaFor(src, day, { currency = 'ILS', stock = true, perGroup = Infinity, within = 0 } = {}) {
  const m = (v) => formatMoney(v, currency);
  const cap = (list) => list.slice(0, perGroup);
  const out = [];

  // أول القائمة: تحويل المال يحتاج وقتًا قبل موعد الدفع
  const short = liquidityItem(src, day, currency);
  if (short) out.push(short);
  out.push(...cap(src.shared || []));
  const plans = (src.plans || []).map((r) => ({ ...r, progress: planProgress(r.plan, r.paid || 0, day) }))
    .filter((r) => r.progress.status === 'active' && r.progress.next && r.progress.next.days <= within)
    .sort((a, b) => a.progress.next.days - b.progress.next.days);
  for (const r of cap(plans)) {
    out.push({ kind: 'installment', key: `plan:${r.plan.id}`, icon: 'calendar', title: `قسط ${r.customer?.name || r.plan.number}: ${m(r.progress.overdue || r.progress.next.left)}`, sub: planLine(r.progress, currency), tone: r.progress.lateCount ? 'danger' : 'warn', days: r.progress.next.days, route: `/installments?id=${r.plan.id}` });
  }
  // فواتير آجلة حلّ موعدها: سطر لكل زبون بمجموع ما فات (أو حلّ) من فواتيره
  for (const x of cap(creditsDue(src.credits || [], day))) {
    out.push({ kind: 'credit', key: `credit:${x.customer.id}:${x.date}`, icon: 'users', title: `${x.customer.name}: ${m(x.amount)}`, sub: `${invoicesText(x.count)} — موعد السداد ${dueText(x.days)}`, tone: x.days < 0 ? 'danger' : 'warn', days: x.days, route: `/customers/view?id=${x.customer.id}` });
  }
  for (const x of cap(ordersDue(src.orders || [], day))) {
    const o = x.order;
    out.push({ kind: 'order', key: `order:${o.id}`, icon: 'clipboard', title: `طلبية ${o.customer_name || o.number}${o.title ? ` — ${o.title}` : ''}`, sub: `${orderDueText(o, day)}${o.status === 'ready' ? ' · جاهزة' : ''}`, tone: x.due.state === 'late' ? 'danger' : 'warn', days: x.due.days, route: `/orders?id=${o.id}` });
  }
  for (const x of cap(suppliesDue(src.supplies || [], day))) {
    const o = x.order;
    out.push({ kind: 'supply', key: `supply:${o.id}`, icon: 'truck', title: `بضاعة من ${o.supplier_name || o.number}`, sub: `${supplyDueText(o, day)}${o.progress.state === 'part' ? ` — ${progressText(o.progress)}` : ''}`, tone: x.days < 0 ? 'danger' : 'warn', days: x.days, route: `/inventory/orders/view?id=${o.id}` });
  }
  for (const x of cap(chequesDue(src.cheques || [], day))) {
    const c = x.cheque;
    out.push({ kind: 'cheque', key: `cheque:${c.id}`, icon: 'cheque', title: `${c.direction === 'in' ? 'شيك لك' : 'شيك عليك'}${c.party_name ? ` — ${c.party_name}` : ''}: ${m(c.amount)}`, sub: `موعده ${dueText(x.days)}`, tone: x.state === 'soon' ? 'warn' : 'danger', days: x.days, route: `/accounting/cheques${c.direction === 'out' ? '?dir=out' : ''}` });
  }
  for (const x of cap(returnedDue(src.returned || [], day))) {
    const c = x.cheque;
    out.push({ kind: 'cheque', key: `chequepay:${c.id}`, icon: 'cheque', title: `قسط شيك راجع${c.party_name ? ` — ${c.party_name}` : ''}: ${m(x.amount)}`, sub: `موعده ${dueText(x.days)}`, tone: x.days > 0 ? 'warn' : 'danger', days: x.days, route: '/accounting/cheques?dir=out&show=returned' });
  }
  if (src.payroll && src.payroll.employees?.length) {
    for (const st of cap(payrollDue(src.payroll.employees, src.payroll.expenses || [], day))) {
      out.push({ kind: 'salary', key: `salary:${st.employee.id}:${st.period}`, icon: 'users', title: `راتب ${st.employee.name}: ${m(st.remaining)}`, sub: `موعده ${dueText(st.days)}`, tone: st.state === 'soon' ? 'warn' : 'danger', days: st.days, route: '/payroll' });
    }
  }
  for (const d of cap(supplierDues(src.suppliers || [], src.supplierDues, day))) {
    out.push({ kind: 'supplier', key: `supplier:${d.supplier.id}`, icon: 'truck', title: `ادفع لـ ${d.supplier.name}: ${m(d.supplier.balance)}`, sub: `موعد الدفع ${dueText(d.days)}`, tone: d.state === 'overdue' || d.state === 'today' ? 'danger' : 'warn', days: d.days, route: `/suppliers/view?id=${d.supplier.id}` });
  }
  out.push(...cap(goodsAgenda(src.goodsback || [], day, currency)));
  if (stock) {
    const soon = (src.soon || []).filter((x) => x.p.qty > 0);
    const soonIds = new Set(soon.map((x) => x.p.id));
    for (const x of cap(soon)) out.push({ kind: 'soon', key: `soon:${x.p.id}`, icon: 'bulb', title: x.p.name, sub: `${daysLeftText(x.daysLeft)} — اطلب ${formatQty(x.qty)}`, tone: 'warn', days: null, route: '/inventory/assistant' });
    const a = src.alerts || {};
    for (const p of cap(a.out || [])) out.push({ kind: 'out', key: `out:${p.id}`, icon: 'alert', title: p.name, sub: 'نفد من المخزون', tone: 'danger', days: null, route: '/inventory?tab=alerts' });
    for (const p of cap((a.low || []).filter((p) => !soonIds.has(p.id)))) out.push({ kind: 'low', key: `low:${p.id}`, icon: 'box', title: p.name, sub: 'المخزون منخفض', tone: 'warn', days: null, route: '/inventory?tab=alerts' });
    for (const p of cap(a.expiring || [])) out.push({ kind: 'expiring', key: `exp:${p.id}`, icon: 'alert', title: p.name, sub: `${p.expiry_date < day ? 'انتهى' : 'ينتهي'} ${p.expiry_date}`, tone: 'warn', days: null, route: '/inventory?tab=expiring' });
  }
  return out;
}

/** ما يجب فعله في ذلك اليوم نفسه: ما حلّ موعده أو فات (لا ما سيأتي بعد أيام). */
export function dueOnDay(items) {
  return items.filter((x) => x.days !== null && x.days !== undefined && x.days <= 0);
}

const MONEY_KINDS = new Set(['liquidity', 'installment', 'credit', 'order', 'cheque', 'salary', 'supplier', 'supply', 'goodsback']);

/** عنوان ونص تنبيه الصباح من قائمة اليوم، أو null إن لم يكن فيها ما يستحق. */
export function morningMessage(items) {
  const due = items.filter((x) => MONEY_KINDS.has(x.kind));
  if (!due.length) return null;
  const late = due.filter((x) => x.days < 0).length;
  const title = due.length === 1 ? `اليوم: ${due[0].title}` : `${due.length} مواعيد تنتظرك اليوم${late ? ` (${late} متأخرة)` : ''}`;
  const body = due.length === 1 ? due[0].sub : due.slice(0, 3).map((x) => x.title).join(' · ') + (due.length > 3 ? ' …' : '');
  return { title, body, route: due.length === 1 && due[0].route ? due[0].route : '/' };
}

// ---------- التنبيهات المجدولة (تصل والتطبيق مغلق) ----------
export const NOTIFY_DAYS = 7;
const ID_DAILY = 41000, ID_MORNING = 42000;
export const NOTIFY_IDS = { from: ID_DAILY, to: ID_MORNING + 99 };

const atTime = (day, hhmm) => {
  const [y, mo, d] = day.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(y, mo - 1, d, hh, mm, 0, 0).getTime();
};
const plusDays = (day, n) => {
  const [y, mo, d] = day.split('-').map(Number);
  const x = new Date(y, mo - 1, d + n, 12);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

/** صيغة الساعة HH:MM صحيحة؟ */
export const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));

/** إعدادات تنبيهات هذا الجهاز (تُحفظ على الجهاز نفسه: كل جوال يقرر). */
export function notifySettings(saved) {
  const s = saved || {};
  return { enabled: s.enabled !== false, morning: s.morning !== false, morningTime: isTime(s.morningTime) ? s.morningTime : '09:00' };
}

/**
 * ما يُجدول على الجهاز للأيام القادمة. pure: agendaOn(day) يعطي قائمة اليوم (dueOnDay مطبّقة عليها هنا).
 *   now (ms), today 'YYYY-MM-DD'
 *   daily   { enabled, time }  — تقرير المساء كل يوم في ساعته
 *   notify  notifySettings(...) — تنبيه الصباح بما حلّ موعده
 * يرجع [{ id, at, title, body, route }] مرتبة بالوقت.
 */
export function notificationPlan({ now, today, daily, notify, agendaOn, shopName = '', days = NOTIFY_DAYS }) {
  const out = [];
  if (!notify.enabled) return out;
  for (let i = 0; i < days; i++) {
    const day = plusDays(today, i);
    if (notify.morning) {
      const at = atTime(day, notify.morningTime);
      if (at > now) {
        const msg = morningMessage(dueOnDay(agendaOn(day)));
        if (msg) out.push({ id: ID_MORNING + i, at, title: msg.title, body: msg.body, route: msg.route });
      }
    }
    if (daily && daily.enabled && isTime(daily.time)) {
      const at = atTime(day, daily.time);
      if (at > now) out.push({ id: ID_DAILY + i, at, title: 'ملخص اليوم جاهز', body: `${shopName ? `${shopName}: ` : ''}المبيعات والربح مقارنة بأمس، وما ينتظرك غدًا`, route: `/reports/daily?day=${day}` });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
