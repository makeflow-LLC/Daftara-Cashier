// نقاط الولاء على الجهاز: رصيد الزبون وكشف نقاطه، وما يُكتب داخل معاملة البيع والإلغاء والمرتجع
// (onSale / onVoid / onReturn يستدعيها features/sale/repo.js — إما الفاتورة ونقاطها معًا أو لا شيء).
import { derivedUuid } from '../../core/ids.js';
import {
  balanceOf, earnFor, pointsValue, invoicePoints, voidEntries, returnEntries, adjustProblem, balances, loyaltySummary, MAX_NOTE,
} from '../../domain/loyalty.js';

export function createLoyaltyRepo({ db, store, getRules = () => null }) {
  function invalid(message, field = 'form') { return Object.assign(new Error(message), { errors: { [field]: message } }); }
  const of = (customerId) => db.loyalty_entries.where('customer_id').equals(customerId).toArray();

  const repo = {
    /** القاعدة الفعّالة أو null (البرنامج مطفأ). */
    rules: () => getRules(),

    async balance(customerId) { return customerId ? balanceOf(await of(customerId)) : 0; },
    /** حركات نقاط الزبون، الأحدث أولًا. */
    async entries(customerId) { return (await of(customerId)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)); },
    /** أرصدة كل الزبائن: Map(customer_id → نقاط). */
    async balances() { return balances(await db.loyalty_entries.toArray()); },
    async summary({ from = null, top = 20 } = {}) {
      const [entries, customers] = await Promise.all([db.loyalty_entries.toArray(), db.customers.toArray()]);
      return loyaltySummary(entries, customers, getRules(), { from, top });
    },

    /** تعديل يدوي: نقاط هدية (موجب) أو خصم نقاط (سالب). */
    async adjust(customerId, points, note = null) {
      const c = await db.customers.get(customerId);
      if (!c || c.deleted) throw invalid('الزبون غير موجود');
      const err = adjustProblem(points, await repo.balance(customerId));
      if (err) throw invalid(err, 'points');
      return store.append('loyalty_entries', { customer_id: customerId, type: 'adjust', points, amount: 0, note: note ? String(note).trim().slice(0, MAX_NOTE) || null : null });
    },

    /** نقاط فاتورة بيع لعرضها عليها: { earned, redeemed, value, balance } أو null (لا زبون ولا نقاط). */
    async forInvoice(invoice) {
      if (!invoice || !invoice.customer_id || invoice.type !== 'sale') return null;
      const entries = await of(invoice.customer_id);
      const p = invoicePoints(entries, invoice.id);
      if (!p.earned && !p.redeemed && !getRules()) return null;
      return { ...p, balance: balanceOf(entries) };
    },
    /** ما صُرف من نقاط على فاتورة (لتعديلها): { points, value }. */
    async redeemedOn(invoice) {
      if (!invoice || !invoice.customer_id) return { points: 0, value: 0 };
      const p = invoicePoints(await of(invoice.customer_id), invoice.id);
      return { points: Math.max(0, p.redeemed), value: Math.max(0, p.value) };
    },

    // ---------- داخل معاملة البيع ----------
    /** بعد كتابة فاتورة البيع: يصرف redeem نقطة (إن طُلب) ويكتب ما كُسب منها. يرجع { earned, redeemed, balance } أو null. */
    async onSale(w, invoice, { redeem = 0 } = {}) {
      const rules = getRules();
      if (!invoice.customer_id) {
        if (redeem > 0) throw new Error('النقاط تُصرف لزبون له حساب — اختر الزبون');
        return null;
      }
      if (!rules && !redeem) return null;
      let balance = balanceOf(await of(invoice.customer_id));
      if (redeem > 0) {
        if (!rules) throw new Error('برنامج النقاط مطفأ — أزل النقاط من الفاتورة');
        if (!Number.isSafeInteger(redeem) || redeem > balance) throw new Error('نقاط الزبون لا تكفي — أزل النقاط من الفاتورة وأعد المحاولة');
        await w.append('loyalty_entries', { customer_id: invoice.customer_id, type: 'redeem', points: -redeem, amount: pointsValue(redeem, rules), invoice_id: invoice.id, note: invoice.number, created_at: invoice.created_at });
        balance -= redeem;
      }
      const earned = earnFor(invoice.total, rules);
      if (earned > 0) {
        await w.append('loyalty_entries', { customer_id: invoice.customer_id, type: 'earn', points: earned, amount: invoice.total, invoice_id: invoice.id, note: invoice.number, created_at: invoice.created_at });
        balance += earned;
      }
      return { earned, redeemed: redeem, balance };
    },
    /** إلغاء فاتورة (أو تعديلها): نقاطها تنعكس. يعمل حتى لو أُطفئ البرنامج بعدها. */
    async onVoid(w, invoice) {
      if (!invoice.customer_id) return;
      for (const e of voidEntries(await of(invoice.customer_id), invoice)) await w.appendOnce('loyalty_entries', { ...e, id: derivedUuid(`void:${invoice.id}:${e.type}`) });
    },
    /**
     * تعديل فاتورة صُرفت عليها نقاط والبرنامج مطفأ الآن: خصم النقاط باقٍ على الفاتورة الجديدة، فتبقى النقاط مصروفة عليها
     * (وإلا رجعت للزبون وبقي الخصم). red: redeemedOn(الأصلية) قبل إلغائها.
     */
    async onEdit(w, old, invoice, red) {
      if (getRules() || !(red.points > 0) || invoice.customer_id !== old.customer_id || (invoice.discount || 0) < red.value) return;
      await w.append('loyalty_entries', { customer_id: invoice.customer_id, type: 'redeem', points: -red.points, amount: red.value, invoice_id: invoice.id, note: invoice.number, created_at: invoice.created_at });
    },
    /** مرتجع من فاتورة: returned = مجموع مرتجعاتها مع هذا المرتجع. */
    async onReturn(w, original, returned, completes, number = null) {
      if (!original.customer_id) return;
      for (const e of returnEntries(await of(original.customer_id), original, returned, completes, number)) await w.append('loyalty_entries', e);
    },
  };
  return repo;
}
