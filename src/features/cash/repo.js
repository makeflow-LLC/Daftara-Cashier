// الصندوق على الجهاز: فتح اليوم (اختياري)، الملخص الحي، والإغلاق. البيع لا يتوقف أبدًا على فتح الصندوق:
// بلا فتح، تُحسب الفترة من أول اليوم بنقد افتتاحي صفر.
import { sessionSummary, closingResult, openSessions } from '../../domain/cash.js';
import { startOfDay } from '../../core/queries.js';
import { drawerExpenses } from '../../domain/expenses.js';
import { makeChart, shopBoxes, drawerExtras } from '../../domain/accounting.js';

export function createCashRepo({ db, store, getContext, clock, getSettings = () => ({}), getCurrency = () => 'ILS' }) {
  const active = async () => openSessions(await db.cash_sessions.orderBy('opened_at').reverse().limit(60).toArray());
  /** أي دفعة صحّحتها كل حركة «تصحيح دفعة» في هذه الدفعات: من القيد العكسي في الكشف (void:<القيد الأصلي>). */
  async function reversedBy(payments) {
    const out = new Map();
    for (const p of payments) {
      if (p.invoice_id || !String(p.note || '').startsWith('تصحيح دفعة')) continue;
      const [table, key, id] = p.supplier_id ? [db.supplier_entries, 'supplier_id', p.supplier_id] : [db.customer_entries, 'customer_id', p.customer_id];
      if (!id) continue;
      const entry = (await table.where(key).equals(id).toArray()).find((e) => e.payment_id === p.id && String(e.note || '').startsWith('void:'));
      const orig = entry ? await table.get(entry.note.slice(5)) : null;
      if (orig && orig.payment_id) out.set(p.id, orig.payment_id);
    }
    return out;
  }
  const repo = {
    async openSession() {
      return (await active())[0] || null;
    },
    /** آخر إغلاق (لاقتراح نقد أول اليوم = ما بقي في الدرج). */
    async lastClosed() {
      return (await db.cash_sessions.orderBy('opened_at').reverse().limit(20).toArray()).filter((s) => !s.deleted && s.closed_at)
        .sort((a, b) => (a.closed_at < b.closed_at ? 1 : -1))[0] || null;
    },
    /** الفترة الحالية: الجلسة المفتوحة، أو افتراضية من آخر إغلاق اليوم/أول اليوم. */
    async current() {
      const all = await active();
      const open = all[0];
      // doubleOpen: فُتح من أكثر من جهاز — الدرج واحد، فيُحسب من آخر فتح
      if (open) return { session: open, virtual: false, since: open.opened_at, opening: open.opening_cash, doubleOpen: all.length > 1 };
      const last = await repo.lastClosed();
      const day = startOfDay().toISOString();
      const since = last && last.closed_at > day ? last.closed_at : day;
      return { session: null, virtual: true, since, opening: 0 };
    },
    async summary() {
      const cur = await repo.current();
      const [found, methods, expenses, vouchers, cheques] = await Promise.all([
        db.payments.where('created_at').aboveOrEqual(cur.since).toArray(), db.payment_methods.toArray(), db.expenses.toArray(),
        db.vouchers.toArray(), db.cheques.toArray(),
      ]);
      // فاتورة قديمة أُدخلت بتاريخ يقع بعد فتح صندوق مفتوح منذ أيام: نقدها لم يدخل الدرج
      let payments = found;
      if (cur.since < startOfDay().toISOString() && found.some((p) => p.invoice_id && p.method_kind === 'cash' && !p.cash_session_id)) {
        const old = new Set((await db.audit_log.filter((a) => a.action === 'invoice_backdated').toArray()).map((a) => a.entity_id));
        payments = found.filter((p) => !old.has(p.invoice_id));
      }
      // المصاريف المدفوعة نقدًا منذ فتح الصندوق تخرج من الدرج
      const cashIds = new Set(['drawer', ...methods.filter((m) => m.kind === 'cash').map((m) => m.id)]);
      // والسندات والتحويلات بين الصناديق والشيكات التي صُرفت في الدرج
      const boxes = shopBoxes(getSettings());
      const extra = drawerExtras({ vouchers, cheques }, makeChart({ methods, boxes }), cur.since);
      const invoiceIds = [...new Set(payments.filter((p) => p.method_kind === 'cash' && p.direction === 'in' && p.invoice_id).map((p) => p.invoice_id))];
      const purchases = new Set((await db.invoices.bulkGet(invoiceIds)).filter((i) => i && i.type.startsWith('purchase')).map((i) => i.id));
      const names = new Map([...methods.map((m) => [m.id, m.name]), ...boxes.map((b) => [b.id, b.name])]);
      return { ...cur, ...sessionSummary({ opening: cur.opening, payments, methodNames: names, expenses: drawerExpenses(expenses, cashIds, cur.since), extraIn: extra.in, extraOut: extra.out, baseCurrency: getCurrency(), reverses: await reversedBy(payments), purchases }) };
    },
    async open(openingCash) {
      if (!Number.isSafeInteger(openingCash) || openingCash < 0) throw new Error('اكتب المبلغ الموجود في الدرج');
      if (await repo.openSession()) throw new Error('الصندوق مفتوح من قبل');
      const now = clock();
      const last = await repo.lastClosed();
      // إغلاق من جهاز ساعته متقدمة وقته بعد الآن: نربط الفتح به كي لا يبدو أقدم منه
      const after = last && last.closed_at > now ? { expected: { after: last.id } } : {};
      return store.put('cash_sessions', { opened_at: now, opening_cash: openingCash, device_id: getContext().deviceId, ...after });
    },
    /** يغلق الصندوق بالمبلغ المعدود. يرجع { session, summary, difference, state }. */
    async close(counted, note = null) {
      if (!Number.isSafeInteger(counted) || counted < 0) throw new Error('اكتب المبلغ الذي عددته في الدرج');
      const s = await repo.summary();
      const r = closingResult(s.expectedCash, counted);
      const now = clock();
      const expected = { cash: s.expectedCash, credit: s.credit, ...(s.session?.expected?.after ? { after: s.session.expected.after } : {}) };
      for (const m of s.methods) expected[m.key] = m.total;
      const base = s.session || { opened_at: s.since, opening_cash: 0, device_id: getContext().deviceId };
      const session = await store.put('cash_sessions', { ...base, closed_at: now, expected, counted: { cash: counted }, difference: r.difference, note });
      return { session: { ...session, counted_cash: counted }, summary: s, ...r };
    },
    /** فُتح الدرج بلا بيع (زر «افتح الدرج»): من فتحه ومتى. لا يغيّر حساب الصندوق. */
    async logDrawerOpen() {
      const ctx = getContext();
      return store.append('audit_log', { user_id: ctx.userId ?? null, device_id: ctx.deviceId, action: 'drawer_open', entity: 'cash_drawer', entity_id: null, data: {} });
    },
    /** آخر مرات فُتح فيها الدرج بلا بيع، الأحدث أولًا. */
    async drawerOpens(limit = 10) {
      return (await db.audit_log.filter((a) => a.action === 'drawer_open').toArray()).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
    },
    async history(limit = 30) {
      return (await db.cash_sessions.orderBy('opened_at').reverse().limit(limit * 2).toArray()).filter((s) => !s.deleted && s.closed_at).slice(0, limit);
    },
  };
  return repo;
}
