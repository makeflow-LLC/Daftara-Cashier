// يجمع مصادر «ما ينتظرك» مرة واحدة حسب صلاحيات من يستعمل الجهاز، ثم يحسب منها أي يوم (domain/agenda.js).
import { agendaFor } from '../domain/agenda.js';

export function createAgenda(app) {
  const a = {
    /** المصادر الخام: ما لا يحق للمستخدم رؤيته يبقى فارغًا. */
    async sources({ stock = true, liquidity = true } = {}) {
      if (!app.shop) return {};
      const purchases = app.can('purchases');
      const [credits, plans, orders, supplies, cheques, payroll, suppliers, assistant, alerts, balance, shared, goodsback, returned] = await Promise.all([
        app.can('see_debts') ? app.customers.duesList() : [],
        app.feature('installments') && app.can('see_debts') ? app.installments.list() : [],
        app.feature('orders') ? app.orders.list() : [],
        purchases ? app.supply.list() : [],
        app.feature('accounting') && app.can('cash') ? app.accounting.cheques() : [],
        app.payroll.allowed() && app.payroll.employees().length ? app.expenses.all().then((expenses) => ({ employees: app.payroll.employees(), expenses })) : null,
        purchases ? app.inventory.suppliers() : [],
        stock && purchases ? app.inventory.assistant() : null,
        stock ? app.inventory.alerts({ expiry: app.feature('expiry') }) : null,
        liquidity && app.liquidity ? app.liquidity.source() : null, // ميزان الكاش والتطبيق: لصاحب المحل إن شغّله
        app.shared ? app.shared.agenda() : [],
        purchases && app.goodsBack ? app.goodsBack.forAgenda() : [],
        app.feature('accounting') && app.can('cash') ? app.accounting.returned() : [],
      ]);
      return {
        plans: plans.filter((r) => r.progress.status === 'active').map((r) => ({ plan: r.plan, customer: r.customer, paid: r.progress.paid })),
        credits, orders, supplies: supplies.filter((o) => o.progress.open), cheques, returned, payroll, suppliers, supplierDues: app.shop?.settings?.supplierDues,
        soon: assistant ? assistant.soon : [], alerts, liquidity: balance, shared, goodsback,
      };
    },
    /** قائمة يوم واحد. */
    async on(day, { stock = true, perGroup = Infinity, sources = null, within = 0 } = {}) {
      const src = sources || (await a.sources({ stock }));
      return agendaFor(src, day, { currency: app.shop?.base_currency || 'ILS', stock, perGroup, within });
    },
  };
  return a;
}
