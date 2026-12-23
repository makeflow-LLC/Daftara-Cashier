// التحويلات على الجهاز: إشعار كل تحويل وحالته سطران في سجل العمليات (audit_log)، فيتزامنان مع كل الأجهزة
// ولا يغيّران الدفعة نفسها. آخر حالة تُكتب هي المعتمدة.
import { NOTICE, CONFIRM, transferList, checkNotice, cleanNotice } from '../../domain/transfers.js';
import { shopWallets } from '../../domain/wallet.js';
import { localDay } from '../../domain/offers.js';
import { paymentReversals } from '../cash/reversals.js';

export function createTransferRepo({ db, store, getSettings = () => ({}), getCurrency = () => 'ILS', today = () => localDay() }) {
  const logs = () => db.audit_log.filter((a) => a.action === NOTICE || a.action === CONFIRM).toArray();
  const add = (w, action, paymentId, data) => w.append('audit_log', { user_id: w.ctx.userId ?? null, action, entity: 'payment', entity_id: paymentId, data });

  const repo = {
    /** داخل معاملة: يحفظ إشعار دفعة. */
    async write(w, paymentId, notice, extra = {}) {
      const n = cleanNotice(notice);
      return n ? add(w, NOTICE, paymentId, { ...n, ...(notice.forced ? { forced: notice.forced } : {}), ...extra }) : null;
    },
    /**
     * داخل معاملة: فاتورة أو دفعة عُدّلت فصارت لها دفعة جديدة — ينتقل إليها إشعار القديمة وحالتها (الحالة ما دام المبلغ نفسه).
     * from: دفعات قبل التعديل، to: بعده. done: دفعات لها إشعار جديد كُتب الآن فلا يُستبدل.
     */
    async carry(w, from, to, done = new Set()) {
      const all = await logs();
      const left = to.filter((p) => p.method_kind === 'transfer' && p.direction === 'in' && !done.has(p.id));
      for (const p of from) {
        if (p.method_kind !== 'transfer' || p.direction !== 'in') continue;
        const last = (action) => all.filter((a) => a.action === action && a.entity_id === p.id).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
        const n = last(NOTICE), c = last(CONFIRM);
        if (!n && !c) continue;
        const i = left.findIndex((x) => (x.method_id ?? null) === (p.method_id ?? null));
        if (i < 0) continue;
        const [t] = left.splice(i, 1);
        if (n) await add(w, NOTICE, t.id, { ...n.data, from: p.id });
        if (c && t.amount === p.amount) await add(w, CONFIRM, t.id, c.data);
      }
    },

    /** كل التحويلات الداخلة: { rows, used } (domain/transfers.js) مع اسم الزبون ووصف كل دفعة. */
    async list() {
      const [payments, log, invoices, customers, suppliers] = await Promise.all([
        db.payments.toArray(), logs(), db.invoices.toArray(), db.customers.toArray(), db.suppliers.toArray(),
      ]);
      const transfers = payments.filter((p) => p.method_kind === 'transfer');
      const inv = new Map(invoices.map((i) => [i.id, i]));
      const names = new Map([...customers, ...suppliers].map((c) => [c.id, c.name]));
      const who = (p) => names.get(p.customer_id) || names.get(p.supplier_id) || names.get(inv.get(p.invoice_id)?.customer_id) || inv.get(p.invoice_id)?.note || null;
      const labelOf = (p) => (p.invoice_id ? `فاتورة ${inv.get(p.invoice_id)?.number || ''}` : p.customer_id ? `دفعة من ${names.get(p.customer_id) || 'زبون'}` : p.supplier_id ? `ردّ من ${names.get(p.supplier_id) || 'تاجر'}` : 'استلام بالمحفظة').trim();
      const r = transferList({ payments: transfers, logs: log, reverses: await paymentReversals(db, transfers), labelOf });
      const byId = new Map(transfers.map((p) => [p.id, p]));
      for (const x of r.rows) x.customer = who(byId.get(x.id));
      return r;
    },

    /** أرقام المحل التي يصح أن يُحوَّل إليها: محافظه، وما كتبه من أرقام حساباته. */
    numbers() {
      const s = getSettings();
      const wallets = shopWallets(s).map((w) => w.number);
      const own = (Array.isArray(s.transferAccounts) ? s.transferAccounts : []).filter(Boolean);
      // محفظة فقط بلا رقم حساب بنكي مكتوب: لا نحكم على إشعار بنك، فنسكت بدل تنبيه كاذب
      return own.length ? [...wallets, ...own] : [];
    },
    /** يفحص إشعارًا مقابل كل ما سُجّل على هذا الجهاز ووصله بالمزامنة. */
    async check(notice, { amount = null, currency = getCurrency(), skip = [], extra = [] } = {}) {
      const { used } = await repo.list();
      return checkNotice(notice, [...extra, ...used], { amount, currency, today: today(), numbers: repo.numbers(), skip });
    },
    /** يضيف إشعارًا (أو يصححه) لتحويل محفوظ. */
    attach(paymentId, notice) {
      return store.write((w) => repo.write(w, paymentId, notice));
    },
    /** حالة التحويل: 'arrived' وصل، 'missing' لم يصل، 'none' بلا علامة. items: [{ id, state, ref? }]. */
    mark(items, by = 'manual') {
      return store.write(async (w) => { for (const x of items) await add(w, CONFIRM, x.id, { state: x.state, by, ...(x.ref ? { ref: x.ref } : {}) }); });
    },
  };
  return repo;
}
