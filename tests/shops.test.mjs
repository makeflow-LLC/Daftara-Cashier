import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createStore } from '../src/core/store.js';
import { createSyncEngine } from '../src/sync/engine.js';
import { createAccount } from '../src/core/account.js';
import { createShops, openActive } from '../src/core/shops.js';
import { shopKey, activeDb } from '../src/core/shop-key.js';
import { uuid } from '../src/core/ids.js';
import { makeClock } from '../src/domain/merge.js';
import { createFakeServer } from './helpers/fake-server.mjs';
import { MAIN_DB, SHOPS_KEY, parseRegistry, putShop, dropShop, mergeShops, copyPlan, branchSettings, shopNumbers, groupTotals, quietDays, groupProblem } from '../src/domain/shops.js';

const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const FROM = '2020-01-01T00:00:00.000Z', TO = '2999-01-01T00:00:00.000Z';

test('the list of shops on the device survives a damaged entry and always has something to open', () => {
  assert.deepEqual(parseRegistry('{bad'), { active: MAIN_DB, list: [] });
  assert.deepEqual(parseRegistry(JSON.stringify({ active: 'other-app', list: [{ db: 'evil', shopId: 'x' }, { db: MAIN_DB, shopId: 'a', name: 'أ' }] })), { active: MAIN_DB, list: [{ db: MAIN_DB, shopId: 'a', name: 'أ', type: null }] });
  let r = putShop({ active: MAIN_DB, list: [] }, { db: MAIN_DB, shopId: 'a', name: 'أ', type: null });
  assert.equal(putShop(r, { db: MAIN_DB, shopId: 'a', name: 'أ', type: null }), r, 'nothing to write');
  r = putShop(r, { db: `${MAIN_DB}-1`, shopId: 'b', name: 'ب', type: null });
  assert.deepEqual(dropShop({ ...r, active: `${MAIN_DB}-1` }, `${MAIN_DB}-1`).active, MAIN_DB);
  assert.deepEqual(dropShop(r, MAIN_DB), { active: `${MAIN_DB}-1`, list: [r.list[1]] });
  assert.equal(shopKey('k', MAIN_DB), 'k'); assert.equal(shopKey('k', `${MAIN_DB}-1`), `k:${MAIN_DB}-1`);
  const m = mergeShops(r, [{ id: 'a', name: 'أ', root: true }, { id: 'z', name: 'ي', root: false }]);
  assert.deepEqual(m.map((x) => [x.id, x.db, x.linked, x.current]), [['a', MAIN_DB, true, true], ['z', null, true, false], ['b', `${MAIN_DB}-1`, false, false]]);
});

test('a branch copies the goods with new ids, and nothing that belongs to people', () => {
  const plan = copyPlan({
    categories: [{ id: 'c1', name: 'حلويات', shop_id: 's' }, { id: 'c2', name: 'x', deleted: true }],
    products: [{ id: 'k', name: 'قميص L', parent_id: 'm', sell_price: 5, category_id: 'c1' }, { id: 'm', name: 'قميص', category_id: 'c2', expiry_date: '2026-01-01', shop_id: 's', server_seq: 9 }, { id: 'd', name: 'محذوف', deleted: true }, { id: 'o', name: 'يتيم', parent_id: 'd' }],
    units: [{ id: 'u', product_id: 'm', factor: 12000 }, { id: 'u2', product_id: 'd', factor: 1 }], methods: [{ id: 'p', name: 'نقدي', kind: 'cash' }],
  }, (id) => `n-${id}`);
  assert.deepEqual(plan.map((x) => [x.table, x.row.id]), [['payment_methods', 'n-p'], ['categories', 'n-c1'], ['products', 'n-m'], ['products', 'n-k'], ['product_units', 'n-u']]);
  assert.deepEqual([plan[2].row.category_id, plan[2].row.expiry_date, plan[2].row.server_seq, plan[3].row.parent_id, plan[3].row.category_id, plan[4].row.product_id], [null, null, undefined, 'n-m', 'n-c1', 'n-m']);
  assert.deepEqual(Object.keys(branchSettings({ features: { units: true }, tax: { on: true }, staff: { members: [1] }, payroll: {}, supplierDues: {}, customerTerms: {} })), ['features', 'tax']);
});

test('the numbers of a shop, and totals that never mix currencies', () => {
  const at = '2026-12-20T10:00:00.000Z';
  const n = shopNumbers({
    invoices: [{ type: 'sale', status: 'final', total: 10000, cost_total: 7000, fee_total: 100, paid: 6000, created_at: at }, { type: 'sale_return', status: 'final', total: 1000, cost_total: 700, paid: 1000, created_at: at },
      { type: 'sale', status: 'void', total: 999, created_at: at }, { type: 'sale', status: 'final', total: 5, paid: 5, created_at: '2026-12-01T00:00:00.000Z' }],
    payments: [{ direction: 'in', method_kind: 'cash', amount: 4000, created_at: at }, { direction: 'in', method_kind: 'transfer', amount: 2000, created_at: at }, { direction: 'out', method_kind: 'cash', amount: 1000, created_at: at }, { direction: 'out', method_kind: 'cash', amount: 7777, supplier_id: 's', created_at: at }],
    expenses: [{ amount: 300, spent_at: at }, { amount: 9, spent_at: at, deleted: true }],
    customerEntries: [{ customer_id: 'a', amount: 4000 }, { customer_id: 'b', amount: -500 }, { customer_id: 'gone', amount: 90 }], customers: new Set(['a', 'b']),
    supplierEntries: [{ supplier_id: 's', amount: 800 }], suppliers: new Set(['s']), from: '2026-12-20T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z',
  });
  assert.deepEqual(n, { sales: 10000, returns: 1000, count: 1, profit: 2600, uncosted: 0, credit: 4000, cash: 3000, app: 2000, expenses: 300, owed: 4000, owing: 800, last_sale: at });
  const t = groupTotals([{ ...n, currency: 'ILS' }, { ...n, currency: 'JOD' }, { ...n, currency: 'ILS' }]);
  assert.deepEqual(t.map((x) => [x.currency, x.shops, x.net, x.left]), [['ILS', 2, 18000, 4600], ['JOD', 1, 9000, 2300]]);
  assert.equal(quietDays({ last_sale: at }, Date.parse('2026-12-23T11:00:00Z')), 3);
  assert.equal(quietDays({ last_sale: at }, Date.parse('2026-12-21T11:00:00Z')), null);
  assert.match(groupProblem({ reason: 'locked', wait: 90 }), /دقيقة/);
});

// جهاز كامل: التطبيق على المحل المفتوح من السجل، ويُعاد فتحه بعد التبديل كما يفعل location.reload
async function phone(server, prefix) {
  const storage = memory();
  const names = new Set();
  // كل جهاز في الاختبار له قواعده: الاسم نفسه على جهازين لا يلتقي
  class D extends Dexie { constructor(name) { super(prefix + name); names.add(name); } static async getDatabaseNames() { return [...names]; } static async delete(name) { names.delete(name); return Dexie.delete(prefix + name); } }
  const sessions = new Map();
  const makeApi = (meta, name) => { if (!sessions.has(name)) sessions.set(name, { current: null }); return server.api(sessions.get(name)); };
  async function boot() {
    const { db, name } = await openActive(D, storage);
    const meta = { async get(k, d = null) { return (await db.meta.get(k))?.value ?? d; }, set: (key, value) => db.meta.put({ key, value }) };
    if (!(await meta.get('deviceId'))) await meta.set('deviceId', uuid());
    const ctx = { shopId: await meta.get('shopId'), deviceId: await meta.get('deviceId'), prefix: 'A', userId: null, role: 'owner' };
    const api = makeApi(meta, name);
    const app = { name, db, meta, ctx, api, config: { syncEnabled: true }, license: { state: {} } };
    app.store = createStore({ db, clock: makeClock(), getContext: () => ctx });
    app.sync = createSyncEngine({ db, api, getContext: () => ctx });
    app.shops = createShops(app, { Dexie: D, storage, makeApi, makeSync: ({ db: d, api: a, ctx: c }) => createSyncEngine({ db: d, api: a, getContext: () => c }) });
    app.account = createAccount(app);
    await app.account.init();
    if (ctx.shopId) { app.shop = await db.shops.get(ctx.shopId); app.shops.remember(); }
    app.sell = async (total) => { await app.store.put('invoices', { type: 'sale', status: 'final', number: 'A-1', seq: 1, total, paid: total, cost_total: Math.round(total / 2) }); await app.store.append('payments', { direction: 'in', method_kind: 'cash', amount: total }); };
    return app;
  }
  const first = await boot();
  return { boot, storage, names, first, reopen: async (app) => { app.db.close(); return boot(); } };
}
async function newShop(app, name) {
  const id = uuid();
  app.ctx.shopId = id;
  await app.store.put('shops', { id, name, shop_type: 'grocery', base_currency: 'ILS', settings: { features: { units: true }, staff: { enabled: false } } });
  await app.meta.set('shopId', id);
  app.shop = await app.db.shops.get(id);
  app.shops.remember();
  return id;
}

test('one phone, two shops: made without internet, joined to the main account, and each keeps its own books', async () => {
  const server = createFakeServer();
  const p = await phone(server, 'one-');
  let app = p.first;
  await newShop(app, 'السوق');
  const cola = await app.store.put('products', { name: 'كولا', barcode: '729', sell_price: 300 });
  await app.store.append('movements', { product_id: cola.id, type: 'opening', qty: 9000 });
  await app.store.put('customers', { name: 'أبو أحمد' });
  server.offline = true;
  const made = await app.shops.create({ name: 'فرع البلد' });
  assert.equal(made.products, 1);
  await assert.rejects(app.shops.create({ name: 'فرع البلد' }), /بهذا الاسم/);
  await assert.rejects(app.shops.create({ name: ' ' }), /اسم المحل/);
  assert.equal(app.shops.several, true);
  assert.equal((await app.shops.state()).offline, true);
  server.offline = false;

  // بلا حساب للرئيسي لا مجموعة؛ ثم كلمة سره تفتحها وتضمّ الفرع
  let st = await app.shops.state();
  assert.deepEqual([st.open, st.account], [false, false]);
  await app.sync.run();
  await assert.rejects(app.shops.unlock('x'), /بلا حساب/);
  await app.account.protect('0599123456', 'secret1', 'secret1');
  await assert.rejects(app.shops.unlock('nope'), /غير صحيحة/);
  await app.shops.unlock('secret1');
  assert.deepEqual(await app.shops.joinAll(await app.shops.state()), { joined: 1, failed: [] });
  await app.sell(5000);
  await app.sync.run();

  // إلى الفرع: أصنافه منسوخة بلا كمية، ولا زبائن
  app.shops.open(made.db);
  app = await p.reopen(app);
  assert.equal(app.shop.name, 'فرع البلد');
  const copy = await app.db.products.toArray();
  assert.deepEqual([copy.length, copy[0].name, copy[0].sell_price, copy[0].id === cola.id], [1, 'كولا', 300, false]);
  assert.equal(await app.db.stock.count(), 0); assert.equal(await app.db.customers.count(), 0);
  assert.equal(app.account.missing, false, 'a branch is not asked for an account of its own');
  assert.equal(shopKey('told', activeDb(p.storage)), `told:${made.db}`);
  await app.sell(2000);

  // رجوع إلى الرئيسي قبل أن يُرفع بيع الفرع: يُرفع من هنا، والمجموع كامل
  app.shops.open(MAIN_DB);
  app = await p.reopen(app);
  assert.equal(await app.db.invoices.count(), 1, 'the branch sale is not here');
  st = await app.shops.state();
  assert.deepEqual([st.open, st.shops.map((s) => [s.name, s.root, s.linked, s.current])], [true, [['السوق', true, true, true], ['فرع البلد', false, true, false]]]);
  const sum = await app.shops.summary(st, { from: FROM, to: TO, key: 'k' });
  assert.deepEqual(sum.rows.map((r) => [r.name, r.sales, r.cash, r.source]), [['السوق', 5000, 5000, 'server'], ['فرع البلد', 2000, 2000, 'server']]);
  // بلا إنترنت: أرقام ما على الجهاز
  server.offline = true;
  const off = await app.shops.summary(await app.shops.state(), { from: FROM, to: TO, key: 'k' });
  assert.deepEqual(off.rows.map((r) => [r.sales, r.source]), [[5000, 'device'], [2000, 'device']]);
  server.offline = false;

  // جوال جديد لصاحب المحل: يدخل الرئيسي، وينزل الفرع بلا كلمة سره
  const q = await phone(server, 'two-');
  let b = q.first;
  await b.account.login('0599123456', 'secret1');
  b = await q.reopen(b);
  let s2 = await b.shops.state();
  assert.deepEqual([s2.open, s2.size, s2.shops.length], [false, 2, 1]);
  await b.shops.unlock('secret1');
  s2 = await b.shops.state();
  const branch = s2.shops.find((x) => !x.root);
  assert.equal(branch.db, null);
  assert.equal((await b.shops.summary(s2, { from: FROM, to: TO, key: 'k' })).rows[1].sales, 2000);
  const got = await b.shops.bring(branch.id);
  b.shops.open(got.db);
  b = await q.reopen(b);
  assert.equal(b.shop.name, 'فرع البلد'); assert.equal(await b.db.invoices.count(), 1); assert.equal(b.account.missing, false);
  // الخروج من الفرع بلا حساب مسموح، ويُفتح المحل الآخر
  assert.equal((await b.account.prepareLogout()).phone, null);
  await b.account.logout();
  assert.equal(await b.shops.left(), true);
  b = (await q.boot());
  assert.equal(b.shop.name, 'السوق');

  // مدير الفرع: حساب الفرع لا يفتح المجموعة
  await app.db.close();
  app.shops.open(made.db); app = await p.boot();
  await app.account.protect('0599777777', 'branch1', 'branch1');
  const m = await phone(server, 'three-');
  await m.first.account.login('0599777777', 'branch1');
  const mb = await m.reopen(m.first);
  const ms = await mb.shops.state();
  assert.deepEqual([ms.open, ms.branch, ms.size, ms.shops.length], [false, true, 0, 1]);
  await assert.rejects(mb.shops.unlock('branch1'), /غير صحيحة/);
  // يُفصل المحل بعد أن صار له حساب
  await b.shops.cut(branch.id);
  assert.equal((await b.shops.state()).shops.length, 1);
});

test('a second shop with its own account comes down beside the first; a wrong password leaves nothing behind', async () => {
  const server = createFakeServer();
  const a = await phone(server, 'four-'), b = await phone(server, 'five-');
  const idA = await newShop(a.first, 'أول');
  await a.first.account.protect('0599111111', 'secret1', 'secret1');
  const idB = await newShop(b.first, 'ثانٍ');
  await b.first.account.protect('0599222222', 'secret2', 'secret2');
  await assert.rejects(a.first.shops.addAccount('0599222222', 'wrong'), /غير صحيحة/);
  assert.equal(a.names.size, 1, 'no empty database is left');
  const r = await a.first.shops.addAccount('0599222222', 'secret2');
  assert.deepEqual([r.shopId, r.already], [idB, undefined]);
  assert.equal((await a.first.db.shops.toArray()).length, 1); assert.equal(a.first.ctx.shopId, idA);
  assert.equal((await a.first.shops.addAccount('0599222222', 'secret2')).already, true);
  assert.equal(a.names.size, 2);
  // ضاع السجل الصغير: المحلات تُعرف من قواعدها
  a.storage.m.delete(SHOPS_KEY);
  await a.first.shops.recover();
  assert.deepEqual(a.first.shops.registry.list.map((x) => x.name).sort(), ['أول', 'ثانٍ']);
  // خادم قديم: يعمل كل شيء على الجهاز
  server.old = true;
  const st = await a.first.shops.state();
  assert.deepEqual([st.old, st.shops.length], [true, 2]);
});
