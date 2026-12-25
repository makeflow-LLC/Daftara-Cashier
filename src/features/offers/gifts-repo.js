// بطاقات الهدايا والقسائم على الجهاز (المنطق في domain/gifts.js).
import { GIFT, isGift, giftCode, giftName, couponsOf, cleanCoupon, cleanCode, couponUse, findCoupon } from '../../domain/gifts.js';
import { cancelledIds, balanceOf } from '../../domain/ledger.js';
import { normalizeBarcode, isAcceptableBarcode } from '../../domain/product.js';
import { uuid } from '../../core/ids.js';
import { rowsBy } from '../../core/db.js';

const digit = () => { const a = new Uint8Array(1); do crypto.getRandomValues(a); while (a[0] >= 250); return a[0] % 10; };

export function createGifts({ db, store, customers, products, getSettings, saveSettings }) {
  const fail = (message) => { throw Object.assign(new Error(message), { errors: { form: message } }); };
  const cards = async () => (await db.customers.toArray()).filter((c) => isGift(c) && !c.deleted);
  const repo = {
    /** كل البطاقات: [{ id, code, name, note, created_at, sold (ثمنها), left (الباقي فيها) }]، الأحدث أولًا. */
    async list() {
      const list = await cards();
      const entries = await rowsBy(db, 'customer_entries', 'customer_id', list.map((c) => c.id));
      const by = new Map(list.map((c) => [c.id, []]));
      for (const e of entries) by.get(e.customer_id).push(e);
      return list.map((c) => {
        const es = by.get(c.id), gone = cancelledIds(es);
        const pays = es.filter((e) => e.type === 'payment' && !gone.has(e.id) && !String(e.note || '').startsWith('void:') && e.payment_id && !e.invoice_id);
        return { ...c, code: c.external_ref, sold: pays.reduce((a, e) => a - Math.min(0, e.amount), 0), left: Math.max(0, -balanceOf(es)), used: es.some((e) => e.invoice_id) };
      }).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    },
    /** بطاقة برمزها: { id, name, code, left } أو null. */
    async find(raw) {
      const code = normalizeBarcode(raw);
      const c = code ? (await cards()).find((x) => x.external_ref === code) : null;
      return c ? { id: c.id, name: c.name, phone: null, gift: true, code, left: Math.max(0, -(await customers.balance(c.id))) } : null;
    },
    /** يبيع بطاقة: ثمنها يدخل الصندوق الآن ويبقى فيها حتى يُصرف. code: بطاقة مطبوعة جاهزة، أو null = رمز جديد. */
    async sell({ amount, code = null, method = null, note = null, notice = null }) {
      if (!Number.isSafeInteger(amount) || amount <= 0) fail('اكتب قيمة البطاقة');
      const own = code ? normalizeBarcode(code) : null;
      if (own && (!isAcceptableBarcode(own) || own.length < 8)) fail('رمز البطاقة 8 أرقام أو حروف على الأقل');
      if (own && await db.customers.filter((c) => isGift(c) && c.external_ref === own).count()) fail('هذه البطاقة مبيعة من قبل');
      if (own && await products.findByCode(own)) fail('هذا الباركود لصنف عندك');
      const final = own || giftCode(digit);
      const c = await store.put('customers', { name: giftName(final), phone: null, note: note ? String(note).trim().slice(0, 80) || null : null, source: GIFT, external_ref: final });
      await customers.recordPayment(c.id, amount, method, { note: 'ثمن بطاقة هدية', notice });
      return { id: c.id, code: final, name: c.name, amount };
    },
    /** بيعت خطأً ولم يُصرف منها شيء: يُردّ ثمنها من حيث دخل وتُلغى. */
    async cancel(id) {
      const es = await db.customer_entries.where('customer_id').equals(id).toArray();
      if (es.some((e) => e.invoice_id)) fail('صُرف من هذه البطاقة — لا تُلغى');
      const gone = cancelledIds(es);
      for (const e of es) if (e.type === 'payment' && e.payment_id && !gone.has(e.id) && !String(e.note || '').startsWith('void:')) await customers.voidEntry(e);
      await store.patch('customers', id, { deleted: true });
    },

    // ---------- القسائم ----------
    coupons: () => couponsOf(getSettings()),
    async usage() { return couponUse(await db.invoices.where('type').equals('sale').toArray()); },
    /** القسيمة برمزها ومعها عدد مرات استعمالها، أو null. */
    async coupon(code) {
      const c = findCoupon(getSettings(), code);
      return c ? { ...c, used: (await repo.usage()).get(c.code)?.count || 0 } : null;
    },
    async saveCoupon(c) {
      const list = repo.coupons();
      const r = cleanCoupon({ ...c, id: c.id || uuid(), code: cleanCode(c.code) }, list);
      if (r.error) fail(r.error);
      if (await products.findByCode(r.value.code)) fail('هذا الرمز باركود صنف عندك');
      await saveSettings({ coupons: c.id ? list.map((x) => (x.id === c.id ? r.value : x)) : [...list, r.value] });
      return r.value;
    },
    async stopCoupon(id, active = false) { await saveSettings({ coupons: repo.coupons().map((c) => (c.id === id ? { ...c, active } : c)) }); },
  };
  return repo;
}
