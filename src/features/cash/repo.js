// الصندوق على الجهاز: فتح اليوم (اختياري)، الملخص الحي، والإغلاق. البيع لا يتوقف أبدًا على فتح الصندوق:
// بلا فتح، تُحسب الفترة من أول اليوم بنقد افتتاحي صفر.
import { sum } from '../../domain/money.js';
import { sessionSummary, closingResult, openSessions, drawerOf, drawerKey, drawerFinder, OWNER_DRAWER } from '../../domain/cash.js';
import { paymentReversals } from './reversals.js';
import { startOfDay } from '../../core/queries.js';
import { drawerExpenses } from '../../domain/expenses.js';
import { makeChart, shopBoxes, drawerExtras } from '../../domain/accounting.js';

/**
 * key: أي درج؟ null = درج المحل المشترك، 'owner' أو معرّف موظف = صندوقه («صندوق لكل موظف»).
 * الافتراضي درج من يستعمل الجهاز الآن (ctx.drawer — يبقى null حين الدرج واحد للمحل).
 */
export function createCashRepo({ db, store, getContext, clock, getSettings = () => ({}), getCurrency = () => 'ILS' }) {
  const recent = async () => (await db.cash_sessions.orderBy('opened_at').reverse().limit(400).toArray()).filter((s) => !s.deleted);
  const active = async (key) => openSessions(await recent()).filter((s) => drawerOf(s) === key);
  const mineNow = () => getContext()?.drawer || null;
  const latestClose = (list) => list.filter((s) => s.closed_at).sort((a, b) => (a.closed_at < b.closed_at ? 1 : -1))[0] || null;
  const repo = {
    async openSession(key = mineNow()) {
      return (await active(key))[0] || null;
    },
    /** هل في المحل صندوق مفتوح، مشترك أو لأي موظف؟ (لا يُبدَّل نظام الصناديق وفيها مفتوح) */
    async anyOpen() { return openSessions(await db.cash_sessions.toArray()).length > 0; },
    /** آخر إغلاق لهذا الدرج (لاقتراح نقد أول اليوم = ما بقي في الدرج). */
    async lastClosed(key = mineNow()) {
      return latestClose((await recent()).filter((s) => drawerOf(s) === key));
    },
    /** الفترة الحالية: الجلسة المفتوحة، أو افتراضية من آخر إغلاق اليوم/أول اليوم. */
    async current(key = mineNow()) {
      const all = await active(key);
      const open = all[0];
      // doubleOpen: فُتح من أكثر من جهاز — الدرج واحد، فيُحسب من آخر فتح
      if (open) return { key, session: open, virtual: false, since: open.opened_at, opening: open.opening_cash, doubleOpen: all.length > 1 };
      // صندوق موظف بلا فتح: يبدأ بعد آخر إغلاق له، أو بعد آخر إغلاق للدرج المشترك إن كان أحدث
      const last = latestClose((await recent()).filter((s) => drawerOf(s) === key || !drawerOf(s)));
      const day = startOfDay().toISOString();
      const since = last && last.closed_at > day ? last.closed_at : day;
      return { key, session: null, virtual: true, since, opening: 0 };
    },
    async summary(key = mineNow()) {
      const cur = await repo.current(key);
      const [found, methods, allExpenses, vouchers, cheques, sessions] = await Promise.all([
        db.payments.where('created_at').aboveOrEqual(cur.since).toArray(), db.payment_methods.toArray(), db.expenses.toArray(),
        db.vouchers.toArray(), db.cheques.toArray(), recent(),
      ]);
      // حركات هذا الدرج وحده: ما وقع في جلسة صاحبه، وما لم يُغلق عليه أحد بعد يُحسب لمن سجّله
      const find = drawerFinder(sessions);
      const mine = (by, at) => { const d = find(by, at); return key ? d === key || (d === null && drawerKey(by) === key) : d === null; };
      // ساعة الجهاز كانت متقدمة وضُبطت بين الإغلاق والفتح (open → after): ما قُبض في الصندوق المغلق وقته بعد الفتح،
      // وهو معدود في نقد الافتتاح، فلا يُحسب ثانية
      const before = cur.session?.expected?.after || null;
      const counted = (x) => !!before && x.cash_session_id === before;
      const expenses = allExpenses.filter((e) => !counted(e) && mine(e.created_by, e.created_at));
      // فاتورة قديمة أُدخلت بتاريخ يقع بعد فتح صندوق مفتوح منذ أيام: نقدها لم يدخل الدرج
      let payments = found.filter((p) => !counted(p) && mine(p.created_by, p.created_at));
      if (cur.since < startOfDay().toISOString() && payments.some((p) => p.invoice_id && p.method_kind === 'cash' && !p.cash_session_id)) {
        const old = new Set((await db.audit_log.where('action').equals('invoice_backdated').toArray()).map((a) => a.entity_id));
        payments = payments.filter((p) => !old.has(p.invoice_id));
      }
      // المصاريف المدفوعة نقدًا منذ فتح الصندوق تخرج من الدرج
      const cashIds = new Set(['drawer', ...methods.filter((m) => m.kind === 'cash').map((m) => m.id)]);
      // والسندات والتحويلات بين الصناديق والشيكات التي صُرفت في الدرج
      const boxes = shopBoxes(getSettings());
      const extra = drawerExtras({ vouchers, cheques }, makeChart({ methods, boxes }), cur.since, mine);
      const invoiceIds = [...new Set(payments.filter((p) => p.method_kind === 'cash' && p.direction === 'in' && p.invoice_id).map((p) => p.invoice_id))];
      const purchases = new Set((await db.invoices.bulkGet(invoiceIds)).filter((i) => i && i.type.startsWith('purchase')).map((i) => i.id));
      const names = new Map([...methods.map((m) => [m.id, m.name]), ...boxes.map((b) => [b.id, b.name])]);
      return { ...cur, ...sessionSummary({ opening: cur.opening, payments, methodNames: names, expenses: drawerExpenses(expenses, cashIds, cur.since), extraIn: extra.in, extraOut: extra.out, baseCurrency: getCurrency(), reverses: await paymentReversals(db, payments), purchases }) };
    },
    /**
     * نقد المحل الآن في كل الأدراج: { total, drawers: [ملخص كل درج، وفيه key] }.
     * people: من يظهر صندوقه ولو كان فارغًا. ومن تحرّك في صندوقه نقد اليوم يظهر دائمًا (موظف أُوقف مثلًا).
     */
    async overview(people = []) {
      if (!mineNow()) { const s = await repo.summary(null); return { total: s.expectedCash, drawers: [s] }; }
      const day = startOfDay().toISOString();
      const [pays, exps, vs] = await Promise.all([
        db.payments.where('created_at').aboveOrEqual(day).toArray(), db.expenses.toArray(), db.vouchers.toArray(),
      ]);
      const keys = new Set([OWNER_DRAWER, ...people]);
      for (const p of pays) if (p.method_kind === 'cash') keys.add(drawerKey(p.created_by));
      for (const x of [...exps, ...vs]) if (!x.deleted && x.created_at >= day) keys.add(drawerKey(x.created_by));
      for (const s of openSessions(await recent())) if (drawerOf(s)) keys.add(drawerOf(s));
      const drawers = await Promise.all([...keys].map((k) => repo.summary(k)));
      return { total: sum(drawers, (d) => d.expectedCash), drawers };
    },
    async open(openingCash, key = mineNow()) {
      if (!Number.isSafeInteger(openingCash) || openingCash < 0) throw new Error('اكتب المبلغ الموجود في الدرج');
      if (await repo.openSession(key)) throw new Error('الصندوق مفتوح من قبل');
      const now = clock();
      const last = await repo.lastClosed(key);
      // إغلاق من جهاز ساعته متقدمة وقته بعد الآن: نربط الفتح به كي لا يبدو أقدم منه
      const expected = { ...(last && last.closed_at > now ? { after: last.id } : {}), ...(key ? { user: key } : {}) };
      return store.put('cash_sessions', { opened_at: now, opening_cash: openingCash, device_id: getContext().deviceId, ...(Object.keys(expected).length ? { expected } : {}) });
    },
    /** يغلق الصندوق بالمبلغ المعدود. يرجع { session, summary, difference, state }. */
    async close(counted, note = null, key = mineNow()) {
      if (!Number.isSafeInteger(counted) || counted < 0) throw new Error('اكتب المبلغ الذي عددته في الدرج');
      const s = await repo.summary(key);
      const r = closingResult(s.expectedCash, counted);
      const now = clock();
      const expected = { cash: s.expectedCash, credit: s.credit, ...(s.session?.expected?.after ? { after: s.session.expected.after } : {}), ...(key ? { user: key } : {}) };
      for (const m of s.methods) expected[m.key] = m.total;
      const base = s.session || { opened_at: s.since, opening_cash: 0, device_id: getContext().deviceId };
      const session = await store.put('cash_sessions', { ...base, closed_at: now, closed_by: getContext().userId ?? null, expected, counted: { cash: counted }, difference: r.difference, note });
      return { session: { ...session, counted_cash: counted }, summary: s, ...r };
    },
    /** فُتح الدرج بلا بيع (زر «افتح الدرج»): من فتحه ومتى. لا يغيّر حساب الصندوق. */
    async logDrawerOpen() {
      const ctx = getContext();
      return store.append('audit_log', { user_id: ctx.userId ?? null, device_id: ctx.deviceId, action: 'drawer_open', entity: 'cash_drawer', entity_id: null, data: {} });
    },
    /** آخر مرات فُتح فيها الدرج بلا بيع، الأحدث أولًا. */
    async drawerOpens(limit = 10) {
      return (await db.audit_log.where('action').equals('drawer_open').toArray()).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
    },
    /** الإغلاقات السابقة: كلها، أو لدرج واحد (key). */
    async history(limit = 30, key = undefined) {
      return (await recent()).filter((s) => s.closed_at && (key === undefined || drawerOf(s) === key)).sort((a, b) => (a.closed_at < b.closed_at ? 1 : -1)).slice(0, limit);
    },
  };
  return repo;
}
