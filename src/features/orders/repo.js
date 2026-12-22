// دفتر الطلبيات على الجهاز: الطلبية وحالتها، وعربونها سندات قبض وصرف مقابل حساب «عربون الطلبيات»،
// وتسليمها داخل معاملة فاتورة البيع نفسها (settle) — إما الفاتورة والتسليم معًا أو لا شيء.
import { cleanOrder, orderProblem, orderPaid, orderPrior, orderCart, orderActions, isOpen, DEPOSITS } from '../../domain/orders.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';

export function createOrderRepo({ db, store, getContext, clock }) {
  function invalid(message, field = 'form') { return Object.assign(new Error(message), { errors: { [field]: message } }); }
  async function nextNumber(type) {
    const key = `seq:${type}`;
    const seq = ((await db.meta.get(key))?.value || 0) + 1;
    await db.meta.put({ key, value: seq });
    const prefix = getContext().prefix;
    return { seq, number: formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', type, seq) };
  }
  const vouchersOf = async (orders) => {
    const ids = [...new Set(orders.flatMap((o) => (Array.isArray(o.deposits) ? o.deposits : []).map((d) => d && d.voucher_id).filter(Boolean)))];
    const rows = ids.length ? await db.vouchers.bulkGet(ids) : [];
    return new Map(rows.filter(Boolean).map((v) => [v.id, v]));
  };
  const who = (o) => o.customer_name || null;
  /** سند عربون داخل معاملة: قبض (in) أو صرف (out) مقابل حساب العربون. يرجع مرجعه في الطلبية. */
  async function depositVoucher(w, order, { dir, amount, account, note }) {
    const type = dir === 'in' ? 'receipt' : 'payment';
    const { seq, number } = await nextNumber(type);
    const v = await w.put('vouchers', {
      type, seq, number, status: 'final', amount, account, contra: DEPOSITS, party_name: who(order),
      note: String(note).slice(0, 200), voucher_at: clock(), device_id: getContext().deviceId ?? null,
    });
    return { ref: { voucher_id: v.id, amount, dir, account }, voucher: v };
  }

  const repo = {
    /** كل الطلبيات مع ما دُفع من كل واحدة: [{ ...order, paid }]. */
    async list() {
      const orders = (await db.orders.toArray()).filter((o) => !o.deleted);
      const vs = await vouchersOf(orders);
      return orders.map((o) => ({ ...o, paid: orderPaid(o, vs).paid }));
    },
    /** طلبية برقمها مع المدفوع وأجزائه، وفاتورة التسليم القائمة (بعد تعديلها إن عُدّلت) أو null. */
    async get(id) {
      const o = await db.orders.get(id);
      if (!o || o.deleted) return null;
      const p = orderPaid(o, await vouchersOf([o]));
      let invoice = o.invoice_id ? await db.invoices.get(o.invoice_id) : null;
      // الفاتورة عُدّلت بعد التسليم: القائمة هي التي حلّت مكانها
      for (let i = 0; invoice && invoice.status === 'void' && i < 20; i++) {
        const all = (await db.invoices.where('number').equals(invoice.number).toArray()).filter((x) => x.original_invoice_id === invoice.id && !x.deleted);
        const next = all.find((x) => x.status !== 'void') || all[0]; // عُدّلت على جهازين: القائمة لا الملغاة
        if (!next) break;
        invoice = next;
      }
      return { ...o, paid: p.paid, parts: p.parts, invoice: invoice && !invoice.deleted ? invoice : null };
    },

    /**
     * طلبية جديدة أو تعديل طلبية جارية. deposit: { amount, account } عربون يُقبض الآن (للجديدة) — account معرّف طريقة دفع.
     * يرجع { order, voucher } (voucher سند العربون أو null).
     */
    async save(input, { deposit = null } = {}) {
      const fields = cleanOrder(input);
      const amount = deposit && deposit.amount > 0 ? deposit.amount : 0;
      const err = orderProblem(fields, input.id ? 0 : amount);
      if (err) throw invalid(err);
      if (input.id) {
        const old = await db.orders.get(input.id);
        if (!old || old.deleted) throw invalid('الطلبية غير موجودة');
        if (!isOpen(old)) throw invalid('الطلبية أُغلقت — لا تُعدَّل');
        const order = await store.patch('orders', input.id, fields);
        return { order, voucher: null };
      }
      if (amount && !deposit.account) throw invalid('اختر كيف دُفع العربون');
      return store.write(async (w) => {
        const { seq, number } = await nextNumber('order');
        let order = await w.put('orders', { ...fields, seq, number, status: 'new', status_at: clock(), deposits: [], device_id: getContext().deviceId ?? null });
        let voucher = null;
        if (amount) {
          const d = await depositVoucher(w, order, { dir: 'in', amount, account: deposit.account, note: `عربون طلبية ${number}` });
          voucher = d.voucher;
          order = await w.patch('orders', order.id, { deposits: [d.ref] });
        }
        return { order, voucher };
      });
    },

    /** دفعة أخرى من الزبون قبل التسليم. */
    async addDeposit(id, { amount, account }) {
      const o = await repo.get(id);
      if (!o) throw invalid('الطلبية غير موجودة');
      if (!isOpen(o)) throw invalid('الطلبية أُغلقت');
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid('اكتب المبلغ', 'amount');
      if (!account) throw invalid('اختر كيف دُفع', 'amount');
      if (o.total > 0 && o.paid + amount > o.total) throw invalid('المبلغ أكثر من الباقي على الطلبية', 'amount');
      return store.write(async (w) => {
        const d = await depositVoucher(w, o, { dir: 'in', amount, account, note: `${o.paid > 0 ? 'دفعة من' : 'عربون'} طلبية ${o.number}` });
        const order = await w.patch('orders', id, { deposits: [...(o.deposits || []), d.ref] });
        return { order, voucher: d.voucher };
      });
    },

    /** الحالة بين الجارية: جديدة ↔ قيد التجهيز ↔ جاهزة. */
    async setStatus(id, status) {
      const o = await db.orders.get(id);
      if (!o || o.deleted) throw invalid('الطلبية غير موجودة');
      if (!isOpen(o) || !['new', 'working', 'ready'].includes(status)) throw invalid('لا يمكن تغيير حالة هذه الطلبية');
      return store.patch('orders', id, { status, status_at: clock() });
    },

    /**
     * إلغاء طلبية جارية. العربون المدفوع: refund = true يُردّ للزبون من الصندوق الذي دخله (سند صرف)،
     * و false يبقى للمحل (قيد: من عربون الطلبيات إلى إيرادات أخرى).
     */
    async cancel(id, { refund = true } = {}) {
      const o = await repo.get(id);
      if (!o) throw invalid('الطلبية غير موجودة');
      if (!orderActions(o).includes('cancel')) throw invalid('لا يمكن إلغاء هذه الطلبية');
      return store.write(async (w) => {
        const refs = [];
        if (o.paid > 0 && refund) {
          for (const p of o.parts) refs.push((await depositVoucher(w, o, { dir: 'out', amount: p.amount, account: p.account, note: `ردّ عربون طلبية ملغاة ${o.number}` })).ref);
        } else if (o.paid > 0) {
          const { seq, number } = await nextNumber('journal');
          const v = await w.put('vouchers', {
            type: 'journal', seq, number, status: 'final', amount: o.paid, party_name: who(o), note: `عربون طلبية ملغاة ${o.number} بقي للمحل`,
            lines: [{ account: DEPOSITS, debit: o.paid, credit: 0 }, { account: 'other_income', debit: 0, credit: o.paid }],
            voucher_at: clock(), device_id: getContext().deviceId ?? null,
          });
          // مرجع خروج لكل صندوق حتى يصير المحجوز صفرًا؛ المال نفسه بقي في مكانه (القيد بلا صندوق)
          for (const p of o.parts) refs.push({ voucher_id: v.id, amount: p.amount, dir: 'out', account: p.account, kept: true });
        }
        return w.patch('orders', id, { status: 'cancelled', status_at: clock(), deposits: [...(o.deposits || []), ...refs] });
      });
    },
    /** طلبية ملغاة (أو فاتورة تسليمها أُلغيت) تعود جارية. */
    async reopen(id) {
      const o = await repo.get(id);
      if (!o) throw invalid('الطلبية غير موجودة');
      const voided = o.status === 'delivered' && (!o.invoice || o.invoice.status === 'void');
      if (o.status !== 'cancelled' && !voided) throw invalid('لا يمكن إعادة هذه الطلبية');
      return store.patch('orders', id, { status: voided ? 'ready' : 'new', status_at: clock(), invoice_id: null });
    },

    /** الطلبية ← سلة بيع للتسليم (domain orderCart)، أو null إن لم تعد جارية. */
    async cartFor(id) {
      const o = await repo.get(id);
      if (!o || !isOpen(o)) return null;
      const customer = o.customer_id ? await db.customers.get(o.customer_id) : null;
      return { ...orderCart(o), customer: customer && !customer.deleted ? { id: customer.id, name: customer.name, phone: customer.phone } : null, paid: o.paid };
    },
    /** عربون الطلبية كدفعات سابقة لنافذة الدفع، بحاله الآن. */
    async prior(id) {
      const o = await repo.get(id);
      if (!o || !isOpen(o)) return null;
      return orderPrior(o.parts, (await db.payment_methods.toArray()).filter((m) => !m.deleted));
    },

    /**
     * التسليم — يُنادى داخل معاملة فاتورة البيع (sales.checkout({ inTx })): العربون يخرج من حسابه بسند صرف
     * (وقد سُجّل في الفاتورة دفعةً بطريقته)، والطلبية تُغلق على الفاتورة. طلبية أُغلقت من جهاز آخر ← خطأ يلغي البيع كله.
     */
    async settle(w, id, invoice) {
      const o = await repo.get(id);
      if (!o || !isOpen(o)) throw new Error('الطلبية لم تعد جارية — افتح دفتر الطلبيات');
      const refs = [];
      for (const p of o.parts) refs.push((await depositVoucher(w, o, { dir: 'out', amount: p.amount, account: p.account, note: `عربون طلبية ${o.number} دخل في الفاتورة ${invoice.number}` })).ref);
      await w.patch('orders', id, { status: 'delivered', status_at: clock(), invoice_id: invoice.id, deposits: [...(o.deposits || []), ...refs] });
    },
  };
  return repo;
}
