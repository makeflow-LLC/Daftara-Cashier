// عروض الأسعار على الجهاز: حفظ سلة كعرض، تعديله، إلغاؤه، وتحويله سلة بيع.
// القبول يُكتب داخل معاملة فاتورة البيع نفسها (accept) — إما الفاتورة والقبول معًا أو لا شيء.
import { cleanQuote, quoteProblem, quoteState, quoteCart } from '../../domain/quotes.js';
import { addDays } from '../../domain/dues.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';
import { productInBase } from '../../domain/currency.js';
import { rowsBy } from '../../core/db.js';

export function createQuoteRepo({ db, store, getContext, clock, today, getCurrency = () => 'ILS', getRates = () => ({}) }) {
  function invalid(message, field = 'form') { return Object.assign(new Error(message), { errors: { [field]: message } }); }
  async function nextNumber() {
    const key = 'seq:quote';
    const seq = ((await db.meta.get(key))?.value || 0) + 1;
    await db.meta.put({ key, value: seq });
    const prefix = getContext().prefix;
    return { seq, number: formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', 'quote', seq) };
  }
  async function live(id) {
    const q = await db.quotes.get(id);
    return q && !q.deleted ? q : null;
  }

  const repo = {
    async list() { return (await db.quotes.toArray()).filter((q) => !q.deleted); },
    get: live,

    /**
     * يحفظ السلة عرضَ سعر. input: { id?, lines (مسعّرة بعد العروض), discount, customer_id, customer_name, phone, valid_until?, note }،
     * totals من cartTotals. validDays إن لم يُذكر valid_until. id = تعديل عرض مفتوح (يبقى برقمه).
     */
    async save(input, totals, { validDays } = {}) {
      const fields = cleanQuote(input, totals, { today: today(), validDays });
      const err = quoteProblem(fields);
      if (err) throw invalid(err);
      if (input.id) {
        const old = await live(input.id);
        if (!old) throw invalid('العرض غير موجود');
        if (old.status !== 'open') throw invalid('العرض أُغلق — احفظه عرضًا جديدًا');
        return store.patch('quotes', input.id, fields);
      }
      return store.write(async (w) => {
        const { seq, number } = await nextNumber();
        return w.put('quotes', { ...fields, seq, number, status: 'open', status_at: clock(), device_id: getContext().deviceId ?? null });
      });
    },

    /** تمديد عرض منتهٍ أو مفتوح: صالح days يومًا من اليوم. */
    async renew(id, days) {
      const q = await live(id);
      if (!q || q.status !== 'open') throw invalid('لا يمكن تمديد هذا العرض');
      return store.patch('quotes', id, { valid_until: addDays(today(), days) });
    },
    async cancel(id) {
      const q = await live(id);
      if (!q || q.status !== 'open') throw invalid('لا يمكن إلغاء هذا العرض');
      return store.patch('quotes', id, { status: 'cancelled', status_at: clock() });
    },
    async reopen(id) {
      const q = await live(id);
      if (!q || q.status !== 'cancelled') throw invalid('لا يمكن إعادة هذا العرض');
      return store.patch('quotes', id, { status: 'open', status_at: clock() });
    },
    async remove(id) { return store.remove('quotes', id); },

    /**
     * العرض ← سلة بيع (domain quoteCart)، أو null إن لم يعد مفتوحًا. fresh = بأسعار اليوم.
     * الأصناف بأسعارها وتكلفتها اليوم بالعملة الأساسية؛ المحذوف يبقى سطرًا بلا صنف بسعر العرض.
     */
    async cartFor(id, { fresh = false } = {}) {
      const q = await live(id);
      if (!q || q.status !== 'open') return null;
      const ids = [...new Set((q.lines || []).map((l) => l.product_id).filter(Boolean))];
      const [products, packs, stock] = await Promise.all([db.products.bulkGet(ids), rowsBy(db, 'product_units', 'product_id', ids), db.stock.bulkGet(ids)]);
      const pmap = new Map(products.filter((p) => p && !p.deleted).map((p) => [p.id, p]));
      const smap = new Map(stock.filter(Boolean).map((s) => [s.product_id, s]));
      const find = (l) => {
        const p0 = pmap.get(l.product_id);
        if (!p0) return null;
        const pack0 = l.unit_id ? packs.find((u) => u.id === l.unit_id && !u.deleted) : null;
        if (l.unit_id && !pack0) return null;
        const r = productInBase(p0, { base: getCurrency(), rates: getRates(), pack: pack0 });
        if (r.error) return null;
        const s = smap.get(l.product_id);
        return { product: r.product, pack: r.pack, avgCost: s ? s.avgCost : null, avgFine: s?.avgFine ?? null };
      };
      const customer = q.customer_id ? await db.customers.get(q.customer_id) : null;
      return {
        ...quoteCart(q, find, { fresh }),
        customer: customer && !customer.deleted ? { id: customer.id, name: customer.name, phone: customer.phone } : null,
        state: quoteState(q, today()),
      };
    },

    /** القبول — داخل معاملة فاتورة البيع (sales.checkout({ inTx })). عرض أُغلق من جهاز آخر ← خطأ يلغي البيع كله. */
    async accept(w, id, invoice) {
      const q = await live(id);
      if (!q || q.status !== 'open') throw new Error('عرض السعر لم يعد مفتوحًا — افتح عروض الأسعار');
      await w.patch('quotes', id, { status: 'accepted', status_at: clock(), invoice_id: invoice.id });
    },
  };
  return repo;
}
