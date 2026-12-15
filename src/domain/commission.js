// عمولة الموظف وهدف مبيعاته (نقي): لكل موظف في الرواتب نسبة من صافي مبيعاته، وهدف شهري اختياري ومكافأة بلوغه.
// الحقول مع الموظف في settings.payroll.employees: commission (نقاط أساس: 200 = 2%)، target و bonus (بأصغر وحدة للعملة).
// مبيعات الموظف = فواتير البيع التي سجّلها (invoices.created_by = معرّف حسابه staffId) ناقص ما رُجع منها —
// المرتجع يُحسب على من باع الفاتورة الأصلية لا على من استلم المرتجع. ودفع العمولة مصروف ببند «عمولات».
import { sum, percentOf } from './money.js';
import { periodBounds } from './expenses.js';
import { formatMoney } from './currency.js';

export const COMMISSION = 'commission';
export const MAX_COMMISSION_BP = 5000;

/** نسبة مكتوبة («2.5») ← نقاط أساس، أو null إن لم تصح. فارغة = 0. */
export function parseRate(text) {
  const t = String(text ?? '').trim().replace('%', '').replace(',', '.');
  if (!t) return 0;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
export function rateText(bp) {
  return `${(bp / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

/** رسالة خطأ أو null. */
export function commissionProblem({ commission = 0, target = null, bonus = null }) {
  if (!Number.isSafeInteger(commission) || commission < 0 || commission > MAX_COMMISSION_BP) return 'نسبة العمولة بين 0 و 50%';
  if (target !== null && target !== undefined && (!Number.isSafeInteger(target) || target <= 0)) return 'هدف المبيعات مبلغ أكبر من صفر';
  if (bonus !== null && bonus !== undefined && (!Number.isSafeInteger(bonus) || bonus <= 0)) return 'مكافأة الهدف مبلغ أكبر من صفر';
  if (bonus && !target) return 'اكتب هدف المبيعات لتكون له مكافأة';
  return null;
}
/** هل لهذا الموظف عمولة أو هدف؟ */
export function hasPlan(emp) {
  return !!emp && ((emp.commission || 0) > 0 || (emp.target || 0) > 0);
}

/**
 * مبيعات كل موظف في شهر: Map(معرّف الحساب أو null لصاحب المحل → { sales, returns, net, count }).
 * invoices: كل الفواتير (المرتجع يحتاج فاتورته الأصلية ولو من شهر سابق).
 */
export function staffSales(invoices, period) {
  const { from, to } = periodBounds(period);
  const byId = new Map(invoices.map((i) => [i.id, i]));
  const out = new Map();
  const row = (k) => { if (!out.has(k)) out.set(k, { sales: 0, returns: 0, net: 0, count: 0 }); return out.get(k); };
  for (const i of invoices) {
    if (i.deleted || i.status !== 'final' || !(i.created_at >= from && i.created_at < to)) continue;
    if (i.type === 'sale') { const r = row(i.created_by || null); r.sales += i.total; r.count += 1; }
    else if (i.type === 'sale_return') {
      const orig = i.original_invoice_id ? byId.get(i.original_invoice_id) : null;
      row((orig ? orig.created_by : i.created_by) || null).returns += i.total;
    }
  }
  for (const r of out.values()) r.net = r.sales - r.returns;
  return out;
}

/** ما دُفع لموظف من عمولة شهر (مصاريف بند «عمولات»). */
export function commissionPaid(expenses, employeeId, period) {
  return sum(expenses.filter((e) => !e.deleted && e.category === COMMISSION && e.employee_id === employeeId && e.period === period), (e) => e.amount);
}

/**
 * حال موظف في شهر: { employee, period, linked, net, count, rate, commission, target, pct, reached, toTarget, bonus, earned, paid, remaining }
 * linked: له حساب دخول (staffId) فتُعرف مبيعاته. pct: نسبة بلوغ الهدف 0..100+ (عدد صحيح). earned = العمولة + مكافأة الهدف إن بُلغ.
 */
export function commissionStatus(emp, sales, expenses, period) {
  const s = (emp.staffId && sales.get(emp.staffId)) || { sales: 0, returns: 0, net: 0, count: 0 };
  const net = Math.max(0, s.net);
  const rate = emp.commission || 0;
  const commission = percentOf(net, rate);
  const target = emp.target || 0;
  const reached = target > 0 && net >= target;
  const bonus = reached ? emp.bonus || 0 : 0;
  const earned = commission + bonus;
  const paid = commissionPaid(expenses, emp.id, period);
  return {
    employee: emp, period, linked: !!emp.staffId, net, count: s.count, rate, commission, target,
    pct: target > 0 ? Math.floor((net * 100) / target) : 0, reached, toTarget: target > 0 ? Math.max(0, target - net) : 0,
    bonus, earned, paid, remaining: Math.max(0, earned - paid),
  };
}

/** حال كل الموظفين الذين لهم عمولة أو هدف، الأعلى مبيعًا أولًا. */
export function commissionBoard(employees, invoices, expenses, period) {
  const sales = staffSales(invoices, period);
  return employees.filter((e) => e.active !== false && hasPlan(e)).map((e) => commissionStatus(e, sales, expenses, period)).sort((a, b) => b.net - a.net);
}

/** سطر الهدف بكلام مفهوم. */
export function targetText(st, currency = 'ILS') {
  if (!st.target) return '';
  if (st.reached) return `بلغ الهدف ✓ (${st.pct}%)${st.bonus ? ` — مكافأته ${formatMoney(st.bonus, currency)}` : ''}`;
  return `${st.pct}% من الهدف — باقٍ ${formatMoney(st.toTarget, currency)}`;
}
/** سطر العمولة: «2% من 12,000.00 = 240.00». */
export function commissionText(st, currency = 'ILS') {
  if (!st.rate) return '';
  return `${rateText(st.rate)} من ${formatMoney(st.net, currency)} = ${formatMoney(st.commission, currency)}`;
}
