// رواتب الموظفين: القائمة في إعدادات المحل settings.payroll (تتزامن بين الأجهزة)، ودفع الراتب مصروف ببند «رواتب».
// تذكير مرة في اليوم بما حان موعده أو تأخر (والرئيسية تعرضه في التنبيهات). المنطق في domain/expenses.js.
import { shopKey } from './shop-key.js';
import { payrollEmployees, payrollDue, payrollSummary, employeeProblem, salaryStatus, periodOf, SALARY, ADVANCE, looseAdvances, periodBounds } from '../domain/expenses.js';
import { localDay } from '../domain/offers.js';
import { formatMoney } from '../domain/currency.js';
import { uuid } from './ids.js';
import { COMMISSION, commissionProblem, commissionBoard, commissionStatus, staffSales, hasPlan } from '../domain/commission.js';

const TOLD_KEY = 'cashier-payroll-told';

export function createPayroll(app, { toast = () => {}, storage = globalThis.localStorage, today = () => localDay() } = {}) {
  const all = () => (app.shop?.settings?.payroll?.employees || []).filter((e) => e && e.id);
  const save = (employees) => app.updateShopSettings({ payroll: { employees } });
  /** الرواتب شأن صاحب المحل وحده. */
  const allowed = () => !app.staff || !!app.user?.owner;

  const p = {
    allowed,
    employees: () => payrollEmployees(app.shop?.settings),
    get: (id) => all().find((e) => e.id === id) || null,

    /** موظف جديد أو تعديله: { id?, name, salary, payDay, staffId?, phone?, commission? (نقاط أساس), target?, bonus? } */
    async saveEmployee(input) {
      const emp = {
        name: String(input.name || '').trim().slice(0, 60), salary: input.salary, payDay: input.payDay,
        staffId: input.staffId || null, phone: input.phone ? String(input.phone).trim() || null : null,
        commission: input.commission || 0, target: input.target || null, bonus: input.bonus || null,
      };
      const err = employeeProblem(emp) || commissionProblem(emp);
      if (err) throw new Error(err);
      if (hasPlan(emp) && !emp.staffId) throw new Error('العمولة والهدف يحتاجان حساب الموظف في التطبيق — اختره من «حسابه في التطبيق»');
      const list = all();
      if (input.id) {
        await save(list.map((e) => (e.id === input.id ? { ...e, ...emp } : e)));
        return p.get(input.id);
      }
      const row = { id: uuid(), ...emp, since: today(), active: true };
      await save([...list, row]);
      return row;
    },
    /** لا يُمحى الموظف (رواتبه المدفوعة تبقى في المصاريف): يصير غير عامل. */
    async removeEmployee(id) { await save(all().map((e) => (e.id === id ? { ...e, active: false } : e))); },
    async restoreEmployee(id) { await save(all().map((e) => (e.id === id ? { ...e, active: true } : e))); },

    /** حالة كل موظف عن شهر (الحالي افتراضيًا). */
    async statuses(period = periodOf(today())) {
      const expenses = await app.expenses.all();
      return p.employees().map((e) => salaryStatus(e, expenses, today(), period));
    },
    /** يدفع راتبًا (كله أو جزءًا): مصروف ببند «رواتب» باسم الموظف وشهره. */
    async pay(employeeId, { amount, period = periodOf(today()), method = null, note = null, spent_at = null }) {
      const emp = p.get(employeeId);
      if (!emp) throw new Error('الموظف غير موجود');
      return app.expenses.save({ category: SALARY, amount, method, period, spent_at, employee_id: emp.id, note: note || `راتب ${emp.name}` });
    },
    // ---------- العمولة وهدف المبيعات (domain/commission.js) ----------
    /** حال كل موظف له عمولة أو هدف في شهر، الأعلى مبيعًا أولًا. */
    async board(period = periodOf(today())) {
      const emps = p.employees().filter(hasPlan);
      if (!emps.length) return [];
      const [invoices, expenses] = await Promise.all([app.db.invoices.toArray(), app.expenses.all()]);
      return commissionBoard(emps, invoices, expenses, period);
    },
    /** حال من يستعمل الجهاز الآن (موظف له عمولة أو هدف)، أو null. يراه هو نفسه في الرئيسية. */
    async mine(period = periodOf(today())) {
      const id = app.user && !app.user.owner ? app.user.id : null;
      const emp = id ? p.employees().find((e) => e.staffId === id && hasPlan(e)) : null;
      if (!emp) return null;
      const [invoices, expenses] = await Promise.all([app.db.invoices.toArray(), app.expenses.all()]);
      return commissionStatus(emp, staffSales(invoices, period), expenses, period);
    },
    /** يدفع عمولة شهر (كلها أو جزءًا): مصروف ببند «عمولات» باسم الموظف وشهره. */
    async payCommission(employeeId, { amount, period = periodOf(today()), method = null, note = null, spent_at = null }) {
      const emp = p.get(employeeId);
      if (!emp) throw new Error('الموظف غير موجود');
      return app.expenses.save({ category: COMMISSION, amount, method, period, spent_at, employee_id: emp.id, note: note || `عمولة ${emp.name}` });
    },

    /** مصاريف صُرفت في شهر وتبدو سلفًا غير مربوطة بموظف. */
    async loose(period = periodOf(today())) {
      const { from, to } = periodBounds(period);
      return looseAdvances(await app.expenses.list(from, to), p.employees());
    },
    /** دفعات موظف (راتب وسلف وعمولة)، الأحدث أولًا. */
    async payments(employeeId) {
      return (await app.expenses.all()).filter((e) => (e.category === SALARY || e.category === ADVANCE || e.category === COMMISSION) && e.employee_id === employeeId)
        .sort((a, b) => (a.spent_at < b.spent_at ? 1 : -1));
    },

    /** ما حان موعده أو اقترب ولم يُدفع. */
    async due(day = today()) {
      if (!app.shop || !allowed()) return [];
      const emps = p.employees();
      if (!emps.length) return [];
      return payrollDue(emps, await app.expenses.all(), day);
    },
    async check(day = today()) {
      const s = payrollSummary(await p.due(day));
      if (!s) return null;
      let told = null;
      try { told = storage.getItem(shopKey(TOLD_KEY)); } catch { /* */ }
      if (told === day) return s;
      try { storage.setItem(shopKey(TOLD_KEY), day); } catch { /* */ }
      toast(`${s.title} — ${formatMoney(s.total, app.shop?.base_currency || 'ILS')}`, { kind: s.overdue ? 'error' : 'info', ms: 6000 });
      return s;
    },
    start() {
      setTimeout(() => p.check().catch(() => {}), 6000);
      setInterval(() => p.check().catch(() => {}), 30 * 60 * 1000);
    },
  };
  return p;
}
