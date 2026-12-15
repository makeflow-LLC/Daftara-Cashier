// التقسيط على الجهاز: خطة أقساط فوق دين الزبون، ودفعاتها دفعات زبون عادية (سند قبض) تحمل plan_id.
import { cleanPlan, planProblem, plansPaid, planProgress, sortPlans } from '../../domain/installments.js';
import { balanceOf } from '../../domain/ledger.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';
import { currency as currencyDef } from '../../domain/currency.js';

export function createInstallmentRepo({ db, store, getContext, clock, today, customers, getCurrency = () => 'ILS' }) {
  function invalid(message, field = 'form') { return Object.assign(new Error(message), { errors: { [field]: message } }); }
  const unit = () => { try { return 10 ** currencyDef(getCurrency()).minor; } catch { return 100; } };
  async function nextNumber() {
    const key = 'seq:installment';
    const seq = ((await db.meta.get(key))?.value || 0) + 1;
    await db.meta.put({ key, value: seq });
    const prefix = getContext().prefix;
    return { seq, number: formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', 'installment', seq) };
  }
  const entriesOf = (customerId) => db.customer_entries.where('customer_id').equals(customerId).toArray();
  /** الخطط مع حالها: [{ plan, progress, customer }]. المدفوع يُحسب مع كل خطط الزبون (plansPaid). */
  async function withProgress(plans) {
    const ids = [...new Set(plans.map((p) => p.customer_id))];
    const [cs, entries, siblings] = await Promise.all([
      db.customers.bulkGet(ids),
      ids.length ? db.customer_entries.where('customer_id').anyOf(ids).toArray() : [],
      ids.length ? db.installment_plans.where('customer_id').anyOf(ids).toArray() : [],
    ]);
    const byC = new Map();
    for (const e of entries) { if (!byC.has(e.customer_id)) byC.set(e.customer_id, []); byC.get(e.customer_id).push(e); }
    const paid = new Map();
    for (const id of ids) {
      for (const [k, v] of plansPaid(siblings.filter((p) => p.customer_id === id && !p.deleted), byC.get(id) || [])) paid.set(k, v);
    }
    const cmap = new Map(cs.filter(Boolean).map((c) => [c.id, c]));
    const day = today();
    return plans.map((plan) => ({ plan, customer: cmap.get(plan.customer_id) || null, progress: planProgress(plan, paid.get(plan.id) || 0, day) }));
  }
  /** ما بقي على الزبون في خططه الجارية (غير المسدّدة). */
  async function plannedFor(customerId, exceptId = null) {
    const plans = (await db.installment_plans.where('customer_id').equals(customerId).toArray()).filter((p) => !p.deleted && p.status === 'active' && p.id !== exceptId);
    return (await withProgress(plans)).reduce((a, r) => a + r.progress.remaining, 0);
  }

  const repo = {
    unit,
    /** كل الخطط بحالها، المتأخرة أولًا. */
    async list() {
      return sortPlans(await withProgress((await db.installment_plans.toArray()).filter((p) => !p.deleted)));
    },
    async forCustomer(customerId) {
      return sortPlans(await withProgress((await db.installment_plans.where('customer_id').equals(customerId).toArray()).filter((p) => !p.deleted)));
    },
    async get(id) {
      const p = await db.installment_plans.get(id);
      if (!p || p.deleted) return null;
      return (await withProgress([p]))[0];
    },
    /** ما يمكن تقسيطه للزبون الآن: دينه ناقص ما بقي في خططه الجارية. */
    async room(customerId) {
      const balance = balanceOf(await entriesOf(customerId));
      const planned = await plannedFor(customerId);
      return { balance, planned, room: Math.max(0, balance - planned) };
    },

    /** خطة جديدة: { customer_id, invoice_id?, total, count, period, first_due, note }. */
    async create(input) {
      const fields = cleanPlan(input, unit());
      const balance = fields.customer_id ? balanceOf(await entriesOf(fields.customer_id)) : null;
      const planned = fields.customer_id ? await plannedFor(fields.customer_id) : 0;
      const err = planProblem(fields, { balance, planned });
      if (err) throw invalid(err);
      return store.write(async (w) => {
        const { seq, number } = await nextNumber();
        return w.put('installment_plans', { ...fields, seq, number, status: 'active', status_at: clock(), device_id: getContext().deviceId ?? null });
      });
    },

    /** دفعة عن الخطة: سند قبض عادي من دين الزبون (customers.recordPayment) يحمل plan_id. */
    async pay(id, amount, method = null, { discount = 0, note = null } = {}) {
      const r = await repo.get(id);
      if (!r) throw invalid('الخطة غير موجودة');
      if (r.progress.status !== 'active') throw invalid(r.progress.done ? 'الخطة سُدّدت كاملة' : 'الخطة ملغاة');
      if (amount + discount > r.progress.remaining) throw invalid('المبلغ أكبر من الباقي على الخطة', 'amount');
      return customers.recordPayment(r.plan.customer_id, amount, method, { discount, note: note || `قسط ${r.plan.number}`, planId: id });
    },

    /** إلغاء الخطة: الدين يبقى على حساب الزبون كما هو، والأقساط فقط تتوقف. */
    async cancel(id) {
      const p = await db.installment_plans.get(id);
      if (!p || p.deleted || p.status !== 'active') throw invalid('لا يمكن إلغاء هذه الخطة');
      return store.patch('installment_plans', id, { status: 'cancelled', status_at: clock() });
    },
    async reopen(id) {
      const p = await db.installment_plans.get(id);
      if (!p || p.deleted || p.status !== 'cancelled') throw invalid('لا يمكن إعادة هذه الخطة');
      return store.patch('installment_plans', id, { status: 'active', status_at: clock() });
    },
  };
  return repo;
}
