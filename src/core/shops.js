// محلات صاحب المحل على هذا الجهاز: كل محل في قاعدة بياناته وبجلسته، وواحد مفتوح. التبديل يعيد فتح التطبيق على الآخر.
// والمجموعة على الخادم (0030_shop_groups.sql): مجموع مبيعات كل المحلات، ودخول أي محل منها بلا كلمة سره.
// المنطق في domain/shops.js.
import { createDb, rowsBy } from './db.js';
import { createStore } from './store.js';
import { createAccount, AccountError, friendly, OFFLINE } from './account.js';
import { uuid, derivedUuid } from './ids.js';
import { makeClock } from '../domain/merge.js';
import { costBook } from '../domain/costing.js';
import { defaultPaymentMethods, resolveFeatures } from '../domain/features.js';
import { readShops as read, writeShops as write, activeDb } from './shop-key.js';
import { MAIN_DB, putShop, dropShop, mergeShops, branchSettings, copyPlan, shopNumbers, groupProblem } from '../domain/shops.js';

const HOME = 'group:root';           // معرّف المحل الرئيسي: هذا المحل في مجموعة (يُرجع إليه منها ولو بلا حساب)
const LAST = 'group:last';           // آخر أرقام من الخادم { key, at, rows } لتظهر بلا إنترنت
const PUSH_EVERY = 10 * 60 * 1000;

/**
 * يفتح قاعدة المحل الذي اختاره صاحبه. محل خرج منه ولم يبقَ على الجهاز: يُنسى، ويُفتح غيره.
 * يرجع { db, name }.
 */
export async function openActive(Dexie, storage = globalThis.localStorage) {
  for (let i = 0; i < 50; i++) {
    const name = activeDb(storage);
    const db = createDb(Dexie, name);
    await db.open();
    if (name === MAIN_DB && !(read(storage).list.some((x) => x.db !== MAIN_DB) && !(await db.meta.get('shopId'))?.value)) return { db, name };
    if (name !== MAIN_DB && (await db.meta.get('shopId'))?.value) return { db, name };
    db.close();
    const next = dropShop({ ...read(storage), active: name }, name);
    write(storage, next);
    if (next.active === name) break;
  }
  const db = createDb(Dexie, MAIN_DB);
  await db.open();
  return { db, name: MAIN_DB };
}

export function createShops(app, { Dexie = globalThis.Dexie, storage = globalThis.localStorage, makeApi = null, makeSync = null, clock = () => Date.now() } = {}) {
  const online = () => !!app.api;
  const reg = () => read(storage);
  const save = (r) => write(storage, r);

  /** محل آخر على هذا الجهاز كأنه التطبيق نفسه، بلا شاشات: لدخوله أول مرة، ولرفع ما بقي فيه، ولقراءة أرقامه. */
  async function side(name) {
    const db = createDb(Dexie, name);
    await db.open();
    const meta = { async get(key, def = null) { return (await db.meta.get(key))?.value ?? def; }, set: (key, value) => db.meta.put({ key, value }) };
    const ctx = { shopId: await meta.get('shopId'), deviceId: await meta.get('deviceId'), prefix: await meta.get('devicePrefix', 'A'), userId: null, role: 'owner', deviceName: null };
    if (!ctx.deviceId) { ctx.deviceId = uuid(); await meta.set('deviceId', ctx.deviceId); }
    const api = makeApi ? makeApi(meta, name) : null;
    const mini = { name, db, meta, ctx, api, config: app.config, license: null, mediaSync: null, close: () => db.close() };
    mini.sync = makeSync && api ? makeSync({ db, api, ctx }) : { run: async () => ({ skipped: 'disabled' }) };
    mini.store = createStore({ db, clock: makeClock(), getContext: () => ctx });
    mini.account = createAccount(mini);
    return mini;
  }
  async function withSide(name, fn) {
    const m = await side(name);
    try { return await fn(m); } finally { m.close(); }
  }

  /** قاعدة جديدة فارغة لمحل آخر: ترث من الجهاز رقم ترخيصه (التجربة لا تبدأ من جديد) وطابعته. */
  async function fresh() {
    const name = `${MAIN_DB}-${uuid().slice(0, 8)}`;
    const m = await side(name);
    const old = await app.meta.get('deviceId');
    const key = (await app.meta.get('deviceKey')) || (old ? String(old).replace(/-/g, '').slice(0, 32) : null);
    if (key) await m.meta.set('deviceKey', key);
    for (const k of ['installedAt', 'lastSeen', 'printer', 'devices', 'tourDone']) {
      const v = await app.meta.get(k);
      if (v !== null && v !== undefined) await m.meta.set(k, v);
    }
    return m;
  }
  async function discard(m) { m.close(); await Dexie.delete(m.name); }

  const call = async (api, fn, args) => {
    try { return await api.rest.rpc(fn, args); } catch (e) {
      if (e && e.status === 404) throw new AccountError('تحتاج هذه الميزة تحديث الخادم — تواصل مع MakeFlow', 'server');
      throw friendly(e);
    }
  };
  const ok = (r) => { if (!r || !r.ok) throw new AccountError(groupProblem(r), (r && r.reason) || 'server'); return r; };

  /** يضمّ محلًا على هذا الجهاز إلى مجموعة المحل المفتوح. */
  async function joinSide(m) {
    const s = await m.sync.run({ force: true }); // المحل يجب أن يكون على الخادم أولًا
    if (s && s.error) throw friendly(s.error);
    const token = await call(app.api, 'cashier_group_token', { p_shop: app.ctx.shopId });
    const r = ok(await call(m.api, 'cashier_group_join', { p_shop: m.ctx.shopId, p_token: token }));
    await m.meta.set(HOME, r.root);
    await app.meta.set(HOME, r.root);
    app.account?.link(r.root);
  }

  let pushedAt = 0;
  const shops = {
    /** محلات هذا الجهاز: { active, list }. */
    get registry() { return reg(); },
    get several() { return reg().list.length > 1; },

    /** عند الفتح وتغيّر اسم المحل: المحل المفتوح في السجل باسمه. */
    remember() {
      if (!app.ctx.shopId || !app.shop) return;
      const r = reg();
      const next = putShop(r, { db: r.active, shopId: app.ctx.shopId, name: app.shop.name, type: app.shop.shop_type });
      if (next !== r) save(next);
    },

    /** قواعد محلات على الجهاز ليست في السجل (مسح المتصفح تخزينه الصغير): تعود إليه. */
    async recover() {
      let names = [];
      try { names = await Dexie.getDatabaseNames(); } catch { return; }
      const r = reg();
      for (const name of names) {
        if (!name.startsWith(`${MAIN_DB}-`) && name !== MAIN_DB) continue;
        if (r.list.some((x) => x.db === name)) continue;
        const found = await withSide(name, async (m) => (m.ctx.shopId ? { shop: await m.db.shops.get(m.ctx.shopId) } : null)).catch(() => null);
        if (found && found.shop) save(putShop(reg(), { db: name, shopId: found.shop.id, name: found.shop.name, type: found.shop.shop_type }));
      }
    },

    /** ينتقل إلى محل آخر على الجهاز (يُعاد فتح التطبيق بعده). */
    open(name) {
      const r = reg();
      if (!r.list.some((x) => x.db === name)) throw new Error('هذا المحل ليس على الجهاز');
      save({ ...r, active: name });
    },

    /** بعد الخروج من المحل المفتوح: هل بقي غيره؟ يُنسى هذا ويُفتح الآخر. */
    async left() {
      const name = reg().active;
      const next = dropShop(reg(), name);
      save(next);
      if (name !== MAIN_DB) { app.db.close(); await Dexie.delete(name); }
      return next.list.length > 0;
    },

    /**
     * محل جديد على هذا الجهاز، بلا إنترنت أيضًا. copy: ينسخ أصناف المحل المفتوح وأسعاره وإعداداته (بلا كميات).
     * يرجع { db, shopId, products }. لا ينتقل إليه.
     */
    async create({ name, shopType = null, phone = null, copy = true }) {
      const n = String(name || '').trim();
      if (!n) throw new AccountError('اكتب اسم المحل');
      if (reg().list.some((x) => x.name === n)) throw new AccountError('عندك محل بهذا الاسم — ميّزه (مثل: فرع البلد)');
      const m = await fresh();
      try {
        const shopId = uuid();
        const cur = app.shop;
        const type = copy && cur ? cur.shop_type : shopType || cur?.shop_type || 'other';
        const src = copy ? await Promise.all(['categories', 'products', 'product_units', 'payment_methods'].map((t) => app.db.table(t).toArray())) : null;
        const plan = src ? copyPlan({ categories: src[0], products: src[1], units: src[2], methods: src[3] }, (id) => derivedUuid(`${shopId}:${id}`)) : [];
        m.ctx.shopId = shopId;
        await m.store.write(async (w) => {
          await w.put('shops', {
            id: shopId, name: n, phone: phone ? String(phone).trim() || null : null, shop_type: type, base_currency: cur?.base_currency || 'ILS',
            settings: { ...(copy && cur ? branchSettings(cur.settings) : { features: resolveFeatures(type), rates: { USD: null, JOD: null } }), trialEndsAt: cur?.settings?.trialEndsAt || null },
          });
          await w.put('branches', { name: 'المحل الرئيسي', is_main: true });
          if (!plan.some((p) => p.table === 'payment_methods')) {
            let sort = 0;
            for (const x of defaultPaymentMethods()) await w.put('payment_methods', { name: x.name, kind: x.kind, fee_bp: x.fee_bp, sort: sort++ });
          }
          for (const p of plan) await w.put(p.table, p.row);
          await m.db.meta.put({ key: 'shopId', value: shopId });
          await m.db.meta.put({ key: 'devicePrefix', value: 'A' });
        });
        save(putShop(reg(), { db: m.name, shopId, name: n, type }));
        m.close();
        return { db: m.name, shopId, products: plan.filter((p) => p.table === 'products').length };
      } catch (e) { await discard(m); throw e; }
    },

    /** يضيف محلًا له حساب من قبل: يدخله برقمه وكلمة سره في قاعدته، والمحل المفتوح لا يُمسّ. */
    async addAccount(phone, password) {
      if (!online()) throw new AccountError(OFFLINE, 'offline');
      const m = await fresh();
      try {
        const r = await m.account.login(phone, password);
        const here = reg().list.find((x) => x.shopId === r.shopId);
        if (here) { await discard(m); return { db: here.db, shopId: r.shopId, name: r.name, already: true }; }
        const shop = await m.db.shops.get(r.shopId);
        save(putShop(reg(), { db: m.name, shopId: r.shopId, name: shop.name, type: shop.shop_type }));
        m.close();
        return { db: m.name, shopId: r.shopId, name: shop.name };
      } catch (e) { await discard(m); throw e; }
    },

    // ---------- المجموعة على الخادم ----------
    /**
     * { open, account, branch, shops: mergeShops(...), offline?, old? }. open: كلمة سر المحل الرئيسي كُتبت على هذا الجهاز.
     * offline: لا إنترنت الآن أو نسخة بلا خادم. old: خادم لم تُشغَّل عليه 0030 بعد.
     */
    async state() {
      if (!online() || !app.ctx.shopId) return { open: false, account: false, branch: false, offline: true, shops: mergeShops(reg()) };
      let g;
      try { g = await app.api.rest.rpc('cashier_group_list', { p_shop: app.ctx.shopId }); } catch (e) {
        return { open: false, account: false, branch: false, offline: !(e && e.status === 404), old: !!(e && e.status === 404), shops: mergeShops(reg()) };
      }
      if (!g) return { open: false, account: false, branch: false, offline: true, shops: mergeShops(reg()) };
      if (g.open && g.shops.length > 1 && (await app.meta.get(HOME)) !== g.root) { await app.meta.set(HOME, g.root); app.account?.link(g.root); }
      return { open: !!g.open, account: !!g.account, branch: !!g.branch, size: Number(g.size) || 0, shops: mergeShops(reg(), g.open && g.shops.length > 1 ? g.shops : null) };
    },

    /** كلمة سر المحل الرئيسي، مرة لكل جهاز. */
    async unlock(password) {
      if (!online()) throw new AccountError(OFFLINE, 'offline');
      return ok(await call(app.api, 'cashier_group_unlock', { p_shop: app.ctx.shopId, p_password: password }));
    },

    /** يضمّ محلات هذا الجهاز التي ليست في المجموعة بعد. يرجع { joined, failed: [{ name, message }] }. */
    async joinAll(state) {
      const out = { joined: 0, failed: [] };
      for (const s of state.shops.filter((x) => x.db && !x.linked && !x.current)) {
        try { await withSide(s.db, joinSide); out.joined++; } catch (e) { out.failed.push({ name: s.name, message: e.message }); if (e.kind === 'offline') break; }
      }
      return out;
    },

    /** ينزّل محلًا من المجموعة على هذا الجهاز (بلا كلمة سره). يرجع { db, shopId, name }. */
    async bring(shopId) {
      const here = reg().list.find((x) => x.shopId === shopId);
      if (here) return here;
      if (!online()) throw new AccountError(OFFLINE, 'offline');
      const token = await call(app.api, 'cashier_group_token', { p_shop: app.ctx.shopId, p_target: shopId });
      const m = await fresh();
      try {
        const r = await m.account.enter(token);
        await m.meta.set(HOME, r.root);
        const shop = await m.db.shops.get(r.shopId);
        const entry = { db: m.name, shopId: r.shopId, name: shop.name, type: shop.shop_type };
        save(putShop(reg(), entry));
        m.close();
        return entry;
      } catch (e) { await discard(m); throw e; }
    },

    /** يفصل محلًا عن المجموعة (يبقى على الجهاز إن كان عليه). */
    async cut(shopId) {
      ok(await call(app.api, 'cashier_group_leave', { p_shop: app.ctx.shopId, p_target: shopId }));
      const here = reg().list.find((x) => x.shopId === shopId);
      if (here && here.db === reg().active) { await app.meta.set(HOME, null); app.account?.link(null); }
      else if (here) await withSide(here.db, (m) => m.meta.set(HOME, null));
    },

    /** ما بيع في المحلات الأخرى على هذا الجهاز ولم يُرفع قبل الانتقال منها: يُرفع الآن. */
    async pushOthers({ force = false } = {}) {
      if (!online() || (!force && clock() - pushedAt < PUSH_EVERY)) return 0;
      pushedAt = clock();
      let n = 0;
      const r = reg();
      for (const x of r.list.filter((s) => s.db !== r.active)) {
        n += await withSide(x.db, async (m) => { if (!(await m.db.outbox.count())) return 0; const s = await m.sync.run({ force: true }); return s && s.error ? 0 : 1; }).catch(() => 0);
      }
      return n;
    },

    /**
     * أرقام كل المحلات في فترة. من الخادم إن أمكن، وإلا: ما على هذا الجهاز من كل محل، وآخر ما عُرف عن غيره.
     * يرجع { rows: [{ id, name, currency, ..., source: 'server'|'device'|'none' }], at }.
     */
    async summary(state, { from, to, key }) {
      let rows = null;
      let at = new Date(clock()).toISOString();
      if (state.open && state.shops.some((s) => s.linked)) {
        await shops.pushOthers({ force: true });
        try { rows = await app.api.rest.rpc('cashier_group_summary', { p_shop: app.ctx.shopId, p_from: from, p_to: to }); } catch (e) { console.warn('group summary', e); }
        if (rows) await app.meta.set(LAST, { key, at, rows });
      }
      let last = null;
      if (!rows && state.offline) { last = await app.meta.get(LAST); if (!last || last.key !== key) last = null; }
      const by = new Map((rows || last?.rows || []).map((r) => [r.id, r]));
      if (last) at = last.at;
      const list = [...state.shops];
      if (last) for (const r of last.rows) if (!list.some((s) => s.id === r.id)) list.push({ id: r.id, name: r.name, currency: r.currency, root: r.root, db: null, linked: true, current: false });
      const out = [];
      for (const s of list) {
        const hit = by.get(s.id);
        // المحل المفتوح وما على الجهاز: أرقامه من هنا إن لم يجب الخادم
        if (hit && !(last && s.db)) {
          // خادم لم يُحدَّث (supabase/setup.sql) يحسب ما بيع بلا تكلفة ربحًا كله: ربح ما على الجهاز من هنا
          const own = hit.uncosted === undefined && s.db ? await shops.numbers(s, { from, to }) : null;
          out.push({ ...s, ...hit, ...(own ? { profit: own.profit, uncosted: own.uncosted } : {}), source: last ? 'last' : 'server' });
          continue;
        }
        if (s.db) { out.push({ ...s, ...(await shops.numbers(s, { from, to })), source: 'device' }); continue; }
        out.push({ ...s, source: 'none' });
      }
      return { rows: out, at };
    },

    /** أرقام محل من قاعدته على هذا الجهاز. */
    async numbers(s, { from, to }) {
      const run = async (db) => {
        const since = (t, f) => db.table(t).where(f).aboveOrEqual(from).toArray();
        const [invoices, payments, expenses, customerEntries, supplierEntries, customers, suppliers, shop, newest] = await Promise.all([
          since('invoices', 'created_at'), since('payments', 'created_at'), since('expenses', 'spent_at'), db.customer_entries.toArray(), db.supplier_entries.toArray(),
          db.customers.toArray(), db.suppliers.toArray(), db.shops.get(s.id), db.invoices.orderBy('created_at').reverse().filter((i) => i.type === 'sale' && !i.deleted).first(),
        ]);
        const [lines, products] = await Promise.all([rowsBy(db, 'invoice_lines', 'invoice_id', invoices.filter((i) => i.created_at < to).map((i) => i.id)), db.products.toArray()]);
        const ids = (rows) => new Set(rows.filter((r) => !r.deleted).map((r) => r.id));
        return {
          ...shopNumbers({ invoices, payments, expenses, customerEntries, supplierEntries, customers: ids(customers), suppliers: ids(suppliers), lines, products, book: costBook(shop?.settings), from, to }),
          last_sale: newest ? newest.created_at : null, currency: shop?.base_currency || 'ILS', name: shop?.name || s.name,
        };
      };
      return s.current ? run(app.db) : withSide(s.db, (m) => run(m.db));
    },
  };
  return shops;
}
