// فاتورة واحدة في دفترين: إرسال فاتورة البيع إلى دفتر الزبون، واستقبال فواتير التجار، وجواب ما وصل (0031_shared_invoices.sql).
// ما يُعرف من الخادم يُحفظ على الجهاز (meta) فيظهر بلا إنترنت، والجواب ينتظر في طابور حتى يُرفع. المنطق في domain/shared.js.
import { AccountError, friendly, OFFLINE } from './account.js';
import { rowsBy } from './db.js';
import { MAX_SHARED, shareDoc, cleanDoc, sentState, inboxState, shareProblem, parseCode, sharedAgenda } from '../domain/shared.js';

const STATE = 'shared:state';     // { at, on, inbox: { code: row }, sent: { invoice_id: row }, partners: [{ customer_id, at }] }
const QUEUE = 'shared:answers';   // { code: answer } لم يُرفع بعد
const SEEN = 'shared:seen';       // { invoice_id: updated_at } فروق رآها التاجر
const SUPPLIERS = 'shared:suppliers'; // { from_shop: supplier_id }
const FRESH = 10 * 60 * 1000, IDLE = 24 * 3600 * 1000; // من لا يستعمل الميزة يُسأل عنه الخادم مرة في اليوم
const KEEP = 90 * 86400000;

export function createShared(app, { clock = () => Date.now() } = {}) {
  let cache = null;
  let running = null;
  let missing = false; // خادم لم تُشغَّل عليه 0031 بعد
  const load = async () => {
    if (!cache) { const saved = await app.meta.get(STATE); cache = cache || { at: 0, on: false, since: null, inbox: {}, sent: {}, partners: [], ...saved }; }
    return cache;
  };
  const save = () => app.meta.set(STATE, cache);
  const call = async (fn, args) => {
    if (!app.api || !app.ctx.shopId) throw new AccountError(OFFLINE, 'offline');
    try { return await app.api.rest.rpc(fn, args); } catch (e) {
      if (e && e.status === 404) { missing = true; throw new AccountError('تحتاج هذه الميزة تحديث الخادم — تواصل مع MakeFlow', 'server'); }
      throw friendly(e);
    }
  };
  const ok = (r) => { if (!r || !r.ok) throw new AccountError(shareProblem(r), (r && r.reason) || 'server'); return r; };

  async function build(invoiceId) {
    const invoice = await app.db.invoices.get(invoiceId);
    if (!invoice || invoice.type !== 'sale' || invoice.status === 'void') throw new AccountError('هذه الفاتورة لا تُرسل');
    const lines = (await app.db.invoice_lines.where('invoice_id').equals(invoiceId).toArray()).sort((a, b) => a.position - b.position);
    if (lines.length > MAX_SHARED) throw new AccountError(`الفاتورة أكبر من ${MAX_SHARED} سطر — أرسلها صورة أو PDF`);
    const [products, packs, customer, entries] = await Promise.all([
      app.db.products.bulkGet(lines.map((l) => l.product_id || '')), app.db.product_units.bulkGet(lines.map((l) => l.unit_id || '')),
      invoice.customer_id ? app.db.customers.get(invoice.customer_id) : null,
      invoice.customer_id ? app.db.customer_entries.where('customer_id').equals(invoice.customer_id).toArray() : [],
    ]);
    const map = (rows) => new Map(rows.filter(Boolean).map((r) => [r.id, r]));
    // الرصيد كما كان بعد هذه الفاتورة، لا بعد ما جاء بعدها
    const balance = customer ? entries.filter((e) => e.created_at <= invoice.created_at || e.invoice_id === invoiceId).reduce((a, e) => a + e.amount, 0) : null;
    return { invoice, customer, doc: shareDoc({ shop: app.shop, invoice, lines, products: map(products), packs: map(packs), customer, balance }) };
  }

  const shared = {
    /** هل الميزة متاحة الآن؟ (نسخة متصلة بخادم محدّث) */
    get available() { return !!app.api && !missing; },

    /** يرسل فاتورة بيع: { code, linked (وصلت دفتره مباشرة), doc, phone }. يلزم إنترنت. */
    async send(invoiceId) {
      const { invoice, customer, doc } = await build(invoiceId);
      const s0 = await load();
      if (app.sync && !s0.on) { const r0 = await app.sync.run({ force: true }); if (r0 && r0.error) throw friendly(r0.error); } // أول إرسال: المحل على الخادم أولًا
      const r = ok(await call('cashier_share_send', { p_shop: app.ctx.shopId, p_invoice: invoiceId, p_customer: invoice.customer_id || null, p_doc: doc }));
      const s = await load();
      s.on = true;
      s.sent[invoiceId] = { ...(s.sent[invoiceId] || {}), invoice_id: invoiceId, code: r.code, status: r.status, linked: r.linked, at: new Date(clock()).toISOString() };
      await save();
      return { code: r.code, linked: r.linked, doc, phone: customer?.phone || null };
    },

    /** حال فاتورة أُرسلت: { tone, text, diffs, row } أو null إن لم تُرسل. */
    async sentOf(invoiceId) {
      const row = (await load()).sent[invoiceId];
      if (!row) return null;
      const { doc } = await build(invoiceId).catch(() => ({ doc: null }));
      return { row, ...(doc ? sentState(row, doc) : { tone: 'muted', text: 'أُلغيت', diffs: [] }) };
    },
    /** كل ما أرسله المحل: [{ row, invoice, customer, tone, text, diffs }] الأحدث أولًا. */
    async sentList() {
      const s = await load();
      const ids = Object.keys(s.sent);
      const invoices = (await app.db.invoices.bulkGet(ids)).filter(Boolean);
      const [lines, customers] = await Promise.all([rowsBy(app.db, 'invoice_lines', 'invoice_id', invoices.map((i) => i.id)), app.db.customers.bulkGet(invoices.map((i) => i.customer_id || ''))]);
      const by = new Map();
      for (const l of lines) { if (!by.has(l.invoice_id)) by.set(l.invoice_id, []); by.get(l.invoice_id).push(l); }
      const names = new Map(customers.filter(Boolean).map((c) => [c.id, c.name]));
      return invoices.filter((i) => by.has(i.id)).map((invoice) => {
        const row = s.sent[invoice.id];
        const doc = shareDoc({ shop: app.shop, invoice, lines: by.get(invoice.id).sort((a, b) => a.position - b.position) });
        return { row, invoice, name: names.get(invoice.customer_id) || null, ...sentState(invoice.status === 'void' ? { status: 'cancelled' } : row, doc) };
      }).sort((a, b) => (a.invoice.created_at < b.invoice.created_at ? 1 : -1));
    },

    /** ما وصل من التجار: [{ code, from, doc, status, at, invoice (الشراء الذي دخلت به، أو null) }] الأحدث أولًا. */
    async inbox() {
      const s = await load();
      const rows = Object.values(s.inbox).map((r) => ({ ...r, doc: cleanDoc(r.doc) })).filter((r) => r.doc);
      if (!rows.length) return [];
      const oldest = rows.reduce((a, r) => (r.at < a ? r.at : a), rows[0].at);
      const done = new Map();
      for (const i of await app.db.invoices.where('created_at').aboveOrEqual(new Date(Date.parse(oldest) - 86400000).toISOString()).toArray()) {
        if (i.type === 'purchase' && i.status !== 'void' && i.notes?.shared) done.set(i.notes.shared, i);
      }
      return rows.map((r) => ({ ...r, invoice: done.get(r.code) || null })).sort((a, b) => (a.at < b.at ? 1 : -1));
    },
    async one(code) { return (await shared.inbox()).find((r) => r.code === code) || null; },

    /** يأخذ فاتورة برابطها أو رمزها إلى هذا المحل. يرجع الرمز. */
    async take(raw) {
      const code = parseCode(raw);
      if (!code) throw new AccountError('الصق رابط الفاتورة، أو اكتب رمزها (12 حرفًا ورقمًا)');
      const s = await load();
      if (s.inbox[code]) return code;
      if (app.sync) { const r = await app.sync.run({ force: true }); if (r && r.error) throw friendly(r.error); } // المحل على الخادم أولًا
      const r = ok(await call('cashier_share_take', { p_shop: app.ctx.shopId, p_code: code }));
      if (!cleanDoc(r.doc)) throw new AccountError('الفاتورة غير مقروءة — اطلب من التاجر إرسالها من جديد');
      s.on = true;
      s.inbox[code] = { code, from: r.from, doc: r.doc, status: r.status, answer: r.answer || null, at: r.at };
      await save();
      return code;
    },

    /** التاجر المقابل في هذا المحل، كما رُبط أول مرة. */
    async supplierOf(from) {
      const id = (await app.meta.get(SUPPLIERS, {}))[from];
      const s = id ? await app.db.suppliers.get(id) : null;
      return s && !s.deleted ? s : null;
    },
    async setSupplier(from, supplierId) {
      const all = await app.meta.get(SUPPLIERS, {});
      if (from && supplierId && all[from] !== supplierId) await app.meta.set(SUPPLIERS, { ...all, [from]: supplierId });
    },

    /** ما وصل فعلًا: يُحفظ على الجهاز ويُرفع الآن أو حين يعود الإنترنت. */
    async answer(code, answer) {
      const s = await load();
      if (s.inbox[code]) { s.inbox[code] = { ...s.inbox[code], status: 'answered', answer }; await save(); }
      await app.meta.set(QUEUE, { ...(await app.meta.get(QUEUE, {})), [code]: answer });
      await shared.flush().catch(() => null);
    },
    async flush() {
      const queue = await app.meta.get(QUEUE, {});
      for (const [code, answer] of Object.entries(queue)) {
        // رُفضت (ألغاها التاجر): لا تُعاد. بلا إنترنت: تبقى كلها. خطأ آخر: يبقى هذا وحده
        try { await call('cashier_share_answer', { p_code: code, p_answer: answer, p_shop: app.ctx.shopId }); } catch (e) {
          if (e.kind === 'offline') throw e;
          console.warn('shared answer', e); continue;
        }
        const now = { ...(await app.meta.get(QUEUE, {})) };
        if (JSON.stringify(now[code]) === JSON.stringify(answer)) { delete now[code]; await app.meta.set(QUEUE, now); }
      }
    },

    /** يوقف وصول فواتير تاجر. */
    async stop(from) { await call('cashier_share_stop', { p_shop: app.ctx.shopId, p_from: from, p_customer: null }); },
    /** التاجر: لا تُرسل فواتير هذا الزبون وحدها بعد الآن. */
    async unlink(customerId) {
      await call('cashier_share_stop', { p_shop: app.ctx.shopId, p_from: null, p_customer: customerId });
      const s = await load();
      s.partners = s.partners.filter((p) => p.customer_id !== customerId);
      await save();
    },
    async partner(customerId) { return !!customerId && (await load()).partners.some((p) => p.customer_id === customerId); },

    /**
     * بعد كل مزامنة: يرفع الأجوبة، ويسأل عن الجديد، ويرسل فواتير الزبائن المربوطين، ويلغي ما أُلغي. force: الآن مهما كان آخر سؤال.
     */
    async refresh({ force = false } = {}) {
      if (!shared.available || !app.ctx.shopId) return false;
      if (running) return running;
      running = (async () => {
        const s = await load();
        if (!force && clock() - s.at < (s.on ? FRESH : IDLE)) return false;
        await shared.flush();
        const n = await call('cashier_share_news', { p_shop: app.ctx.shopId, p_since: s.since });
        if (!n) return false;
        for (const r of n.inbox || []) s.inbox[r.code] = r;
        for (const r of n.sent || []) s.sent[r.invoice_id] = r;
        s.partners = n.partners || [];
        s.since = n.now || s.since;
        s.at = clock();
        const old = new Date(clock() - KEEP).toISOString();
        for (const k of Object.keys(s.inbox)) if (s.inbox[k].at < old) delete s.inbox[k];
        for (const k of Object.keys(s.sent)) if (s.sent[k].at < old) delete s.sent[k];
        s.on = s.on || !!(s.partners.length || Object.keys(s.inbox).length || Object.keys(s.sent).length);
        await save();
        if (s.on) await shared.push(s);
        if (app.bus) app.bus.emit('shared');
        return true;
      })().finally(() => { running = null; });
      return running;
    },
    /** فواتير الزبائن المربوطين تذهب وحدها، وما أُلغي منها هنا يُلغى عندهم. */
    async push(s) {
      const week = clock() - 7 * 86400000;
      for (const p of s.partners) {
        const from = new Date(Math.max(week, Date.parse(p.at))).toISOString();
        const list = (await app.db.invoices.where('customer_id').equals(p.customer_id).toArray())
          .filter((i) => i.type === 'sale' && i.status === 'final' && i.created_at > from && !s.sent[i.id]);
        for (const i of list) {
          // فاتورة لا تُرسل (أكبر من الحد مثلًا) لا توقف ما بعدها
          try { await shared.send(i.id); } catch (e) { if (e.kind === 'offline') throw e; console.warn('shared send', e); }
        }
      }
      const live = Object.values(s.sent).filter((r) => r.status !== 'cancelled');
      const rows = await app.db.invoices.bulkGet(live.map((r) => r.invoice_id));
      for (const [n, r] of live.entries()) {
        if (!rows[n] || rows[n].status !== 'void') continue;
        await call('cashier_share_cancel', { p_shop: app.ctx.shopId, p_invoice: r.invoice_id });
        s.sent[r.invoice_id] = { ...r, status: 'cancelled' };
        await save();
      }
    },

    async seen(invoiceId) {
      const row = (await load()).sent[invoiceId];
      if (row) await app.meta.set(SEEN, { ...(await app.meta.get(SEEN, {})), [invoiceId]: row.at });
    },
    /** للرئيسية: ما وصل ولم يُدخل، وما نقص مما أُرسل ولم يره أحد بعد. */
    async agenda() {
      if (!(await load()).on) return [];
      const [inbox, sent, seen] = await Promise.all([app.can('purchases') ? shared.inbox() : [], app.can('see_debts') ? shared.sentList() : [], app.meta.get(SEEN, {})]);
      return sharedAgenda({
        inbox: inbox.filter((r) => inboxState(r) === 'new').slice(0, 3),
        short: sent.filter((r) => r.tone === 'warn' && seen[r.invoice.id] !== r.row.at).slice(0, 3).map((r) => ({ invoice_id: r.invoice.id, name: r.name, number: r.invoice.number, text: r.text })),
      });
    },
  };
  return shared;
}
