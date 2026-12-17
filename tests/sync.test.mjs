import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createSyncEngine, rejectionInfo, worthUploading } from '../src/sync/engine.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { createFakeServer } from './helpers/fake-server.mjs';
import { createSupabase, HttpError } from '../src/sync/supabase.js';

let n = 0;
function device(server, { shopId, prefix = 'A', session = { current: null }, clockMs } = {}) {
  const db = createDb(Dexie, `test-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix, userId: null, deviceName: `d${n}` };
  const clock = makeClock(clockMs || (() => Date.now()));
  const events = [];
  const store = createStore({ db, clock, getContext: () => ctx, emit: (e) => events.push(e) });
  const sync = createSyncEngine({ db, api: server.api(session), getContext: () => ctx, emit: (e) => events.push(e) });
  return { db, ctx, store, sync, session, events };
}

async function newShop(dev, name = 'بقالة') {
  await dev.store.put('shops', { id: dev.ctx.shopId, name, shop_type: 'grocery' });
}

test('store: every write is timestamped, scoped to the shop and queued', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  const p = await a.store.put('products', { name: 'سكر', sell_price: 500 });
  assert.equal(p.shop_id, a.ctx.shopId);
  assert.ok(p.created_at && p.updated_at);
  assert.equal(p.unit, 'piece');          // أعمدة كاملة بقيمها الافتراضية
  assert.equal(await a.store.pendingCount(), 2);
  await a.store.patch('products', p.id, { sell_price: 600 });
  assert.equal(await a.store.pendingCount(), 2); // نفس السجل: قيد واحد في outbox
  await assert.rejects(a.store.put('movements', { product_id: p.id }), /not an lww table/);
  await assert.rejects(a.store.append('products', { name: 'x' }), /not an append-only table/);
});

test('store: a failed write leaves nothing behind (atomic)', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  const before = await a.store.pendingCount();
  await assert.rejects(a.store.write(async (w) => {
    await w.put('products', { name: 'شاي' });
    await w.append('movements', { product_id: 'p', type: 'sale', qty: -1000 });
    throw new Error('boom');
  }));
  assert.equal(await a.db.products.count(), 0);
  assert.equal(await a.db.movements.count(), 0);
  assert.equal(await a.db.stock.count(), 0);
  assert.equal(await a.store.pendingCount(), before);
});

test('movements keep a live stock cache', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  const p = await a.store.put('products', { name: 'رز' });
  await a.store.append('movements', { product_id: p.id, type: 'purchase', qty: 10000, unit_cost: 300 });
  await a.store.append('movements', { product_id: p.id, type: 'sale', qty: -2500 });
  const s = await a.db.stock.get(p.id);
  assert.equal(s.qty, 7500);
  assert.equal(s.avgCost, 300);
  assert.ok(s.last_sale_at);
});

test('offline first: works offline, syncs silently later', async () => {
  const server = createFakeServer();
  server.offline = true;
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  await a.store.put('products', { name: 'زيت', sell_price: 2500 });
  let r = await a.sync.run();
  assert.ok(r.error);
  assert.equal(a.sync.status.state, 'offline');
  assert.equal(a.sync.status.pending, 2);
  server.offline = false;
  r = await a.sync.run();
  assert.equal(r.pushed, 2);
  assert.equal(a.sync.status.state, 'synced');
  assert.equal(a.sync.status.pending, 0);
  assert.equal(server.tables.get('cashier_products').size, 1);
});

test('two devices of one shop converge (products, sales, stock)', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  const a = device(server, { shopId });
  await newShop(a);
  const sugar = await a.store.put('products', { name: 'سكر', sell_price: 500 });
  await a.store.append('movements', { product_id: sugar.id, type: 'purchase', qty: 20000, unit_cost: 300 });
  await a.sync.run();

  // الجهاز الثاني: نفس الحساب (دخل برقم الجوال وكلمة السر)، حرفه المفضّل A محجوز فيأخذ B
  const b = device(server, { shopId, prefix: 'A', session: { current: { ...a.session.current } } });
  await b.sync.run();
  assert.equal((await b.db.meta.get('devicePrefix')).value, 'B');
  assert.equal((await b.db.products.get(sugar.id)).name, 'سكر');
  assert.equal((await b.db.stock.get(sugar.id)).qty, 20000);
  assert.equal((await b.db.shops.get(shopId)).name, 'بقالة');

  // بيع على الجهازين وهما مقطوعان
  server.offline = true;
  await a.store.append('movements', { product_id: sugar.id, type: 'sale', qty: -3000 });
  await b.store.append('movements', { product_id: sugar.id, type: 'sale', qty: -4000 });
  await a.sync.run(); await b.sync.run();
  server.offline = false;
  await a.sync.run(); await b.sync.run(); await a.sync.run();
  assert.equal((await a.db.stock.get(sugar.id)).qty, 13000);
  assert.equal((await b.db.stock.get(sugar.id)).qty, 13000);
  assert.equal(await a.db.movements.count(), 3);
  assert.equal(await b.db.movements.count(), 3);
});

test('last write wins across devices, even with server time format', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  let t = Date.parse('2026-03-01T08:00:00Z');
  const a = device(server, { shopId, clockMs: () => t });
  await newShop(a);
  const p = await a.store.put('products', { name: 'حليب', sell_price: 400 });
  await a.sync.run();
  const b = device(server, { shopId, session: { current: { ...a.session.current } }, clockMs: () => t });
  await b.sync.run();

  server.offline = true;
  t += 60_000; await a.store.patch('products', p.id, { sell_price: 450 }); // أقدم
  t += 60_000; await b.store.patch('products', p.id, { sell_price: 480 }); // أحدث
  server.offline = false;
  await b.sync.run(); // الأحدث يصل الخادم أولًا
  await a.sync.run(); // تعديل A الأقدم يُرفض على الخادم، ويأخذ A نسخة B
  await b.sync.run();
  assert.equal((await a.db.products.get(p.id)).sell_price, 480);
  assert.equal((await b.db.products.get(p.id)).sell_price, 480);
  assert.equal([...server.tables.get('cashier_products').values()][0].sell_price, 480);
  assert.equal(await a.store.pendingCount(), 0);
});

test('a rejected record is isolated, the rest still syncs', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  await a.store.put('products', { name: 'جيد 1' });
  const bad = await a.store.put('products', { name: 'معطوب' });
  await a.store.put('products', { name: 'جيد 2' });
  server.reject = (table, row) => row.id === bad.id;
  for (let i = 0; i < 5; i++) await a.sync.run();
  assert.equal(server.tables.get('cashier_products').size, 2);
  const left = await a.db.outbox.toArray();
  assert.equal(left.length, 1);
  assert.equal(left[0].dead, true);
  assert.equal(a.sync.status.state, 'error');
  assert.equal(a.sync.status.dead, 1);
});

test('rejected records: the server reason is listed by table, and a retry uploads them once the server accepts', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  await a.store.put('products', { name: 'جيد' });
  await a.store.put('products', { name: 'معطوب 1' });
  await a.store.put('products', { name: 'معطوب 2' });
  const why = { code: '23514', message: 'new row for relation "cashier_products" violates check constraint "cashier_products_x_check"' };
  server.reject = (table, row) => (row.name.startsWith('معطوب') ? why : false);
  for (let i = 0; i < 5; i++) await a.sync.run();
  const groups = await a.sync.rejected();
  assert.equal(groups.length, 1);
  assert.deepEqual([groups[0].table, groups[0].remote, groups[0].count, groups[0].code], ['products', 'cashier_products', 2, '23514']);
  assert.match(groups[0].message, /violates check constraint "cashier_products_x_check"/);
  // ما دام الخادم يرفض: إعادة المحاولة لا تضيّع شيئًا
  await a.sync.retryRejected();
  assert.equal((await a.db.outbox.toArray()).length, 2);
  server.reject = null; // حُدِّث الخادم
  await a.sync.retryRejected();
  assert.equal(server.tables.get('cashier_products').size, 3);
  assert.equal(await a.store.pendingCount(), 0);
  assert.equal(a.sync.status.state, 'synced');
  assert.deepEqual(await a.sync.rejected(), []);
});

test('a product by the ounce waits for an older server instead of being dropped', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  await a.store.put('products', { name: 'زعتر', unit: 'ounce', sell_price: 500 });
  await a.store.put('products', { name: 'سكر' });
  // خادم لم يُشغَّل عليه setup.sql الجديد: قيد الوحدة القديم يرفض «أوقية»
  const old = { code: '23514', message: 'new row for relation "cashier_products" violates check constraint "cashier_products_unit_check"' };
  server.reject = (table, row) => (row.unit === 'ounce' ? old : false);
  for (let i = 0; i < 8; i++) await a.sync.run();
  assert.equal(server.tables.get('cashier_products').size, 1);
  const left = await a.db.outbox.toArray();
  assert.equal(left.length, 1);
  assert.ok(!left[0].dead && !left[0].tries);
  assert.notEqual(a.sync.status.state, 'error');
  server.reject = null; // حُدِّث الخادم
  await a.sync.run();
  assert.equal(server.tables.get('cashier_products').size, 2);
  assert.equal(await a.store.pendingCount(), 0);
});

test('pull asks once and skips tables with nothing new', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  await a.store.put('products', { name: 'خبز' });
  await a.sync.run();
  await a.sync.run(); // استقرار المؤشرات
  const before = server.requests;
  await a.sync.run();
  // لا شيء جديد: سؤال heads فقط (الجلسة والتسجيل محفوظان، ولا رفع)
  assert.equal(server.requests - before, 1);
});

test('another account cannot claim the shop', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  const a = device(server, { shopId });
  await newShop(a);
  await a.sync.run();
  const stranger = device(server, { shopId });
  const r = await stranger.sync.run();
  assert.ok(r.error);
  assert.equal(stranger.sync.status.state, 'error');
});

test('concurrent run() calls share one sync', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  const [x, y] = [a.sync.run(), a.sync.run()];
  assert.equal(x, y);
  await x;
});

test('rejectionInfo: code and message from the stored error text, even when cut short', () => {
  assert.deepEqual(rejectionInfo('POST /rest/v1/cashier_payments: HTTP 400 {"code":"23514","details":null,"message":"violates check constraint \\"c\\""}'),
    { status: '400', code: '23514', message: 'violates check constraint "c"' });
  assert.deepEqual(rejectionInfo('POST /rest/v1/x: HTTP 403 {"code":"42501","message":"new row violates row-level secur'), { status: '403', code: '42501', message: 'new row violates row-level secur' });
  assert.deepEqual(rejectionInfo('POST /rest/v1/x: HTTP 413 too large'), { status: '413', code: '', message: 'too large' });
  assert.deepEqual(rejectionInfo(undefined), { status: '', code: '', message: '' });
});

test('an expired session (HTTP 401) never isolates records, and records an older version isolated for it come back', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await newShop(a);
  await a.sync.run();
  await a.store.put('products', { name: 'سكر' });
  await a.store.put('products', { name: 'أرز' });
  const api = server.api(a.session);
  const real = api.rest.upsert;
  const expired = () => { throw new HttpError(401, { code: 'PGRST303', message: 'JWT expired' }, 'POST /rest/v1/cashier_products'); };
  const sync = (upsert) => { api.rest.upsert = upsert; return createSyncEngine({ db: a.db, api, getContext: () => a.ctx }); };
  let s = sync(expired);
  for (let i = 0; i < 7; i++) await s.run();
  let left = await a.db.outbox.toArray();
  assert.equal(left.length, 2);
  assert.ok(left.every((e) => !e.dead && !e.tries));
  assert.equal(s.status.state, 'error');
  assert.ok(!s.status.dead);
  // جهاز عزلتها عليه النسخة السابقة
  for (const e of left) await a.db.outbox.update(e.seq, { dead: true, tries: 5, error: 'POST /rest/v1/cashier_products?on_conflict=id: HTTP 401 {"code":"PGRST303","message":"JWT expired"}' });
  s = sync(real);
  await s.run();
  assert.equal(server.tables.get('cashier_products').size, 2);
  assert.equal(await a.store.pendingCount(), 0);
  assert.equal(s.status.state, 'synced');
});

test('supabase client: a 401 renews the session and repeats the request once; expiry is counted on the device clock', async () => {
  const calls = [];
  let saved = null;
  const res = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, o) => {
    calls.push([o.method, url.replace('https://x.test', ''), o.headers.Authorization || '']);
    if (url.includes('grant_type=refresh_token')) return res(200, { access_token: 'new', refresh_token: 'r2', expires_in: 3600, expires_at: 1, user: { id: 'u1', is_anonymous: true } });
    if (o.headers.Authorization === 'Bearer old') return res(401, { code: 'PGRST303', message: 'JWT expired' });
    return res(200, [{ ok: true }]);
  };
  // ساعة الجوال متأخرة: الجلسة المحفوظة تبدو سارية وهي منتهية عند الخادم
  const stored = { access_token: 'old', refresh_token: 'r1', expires_at: Math.floor(Date.now() / 1000) + 3000, user_id: 'u1', anonymous: true };
  const api = createSupabase({ url: 'https://x.test', anonKey: 'anon', fetchImpl, loadSession: async () => stored, saveSession: async (x) => { saved = x; } });
  assert.deepEqual(await api.rest.select('cashier_products', { select: '*' }), [{ ok: true }]);
  assert.deepEqual(calls.map((c) => c[2]), ['Bearer old', '', 'Bearer new']);
  assert.equal(saved.access_token, 'new');
  assert.equal(saved.user_id, 'u1');
  // expires_at من الخادم (1) يُهمل: الآن + expires_in بساعة الجهاز
  assert.ok(Math.abs(saved.expires_at - (Math.floor(Date.now() / 1000) + 3600)) < 5);
});

test('supabase client: when the session cannot be renewed the 401 comes back as it is, and the session is kept', async () => {
  let saved = 'untouched';
  const res = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url) => (url.includes('grant_type=refresh_token') ? res(400, { error: 'invalid_grant' }) : res(401, { code: 'PGRST303', message: 'JWT expired' }));
  const stored = { access_token: 'old', refresh_token: 'r1', expires_at: Math.floor(Date.now() / 1000) + 3000, user_id: 'u1', anonymous: true };
  const api = createSupabase({ url: 'https://x.test', anonKey: 'anon', fetchImpl, loadSession: async () => stored, saveSession: async (x) => { saved = x; } });
  await assert.rejects(api.rest.select('cashier_products', { select: '*' }), (e) => e instanceof HttpError && e.status === 401);
  assert.equal(saved, 'untouched');
});

test('a new shop stays on the device until it is used, then uploads by itself', async () => {
  assert.equal(worthUploading({ sales: 0, products: 2 }), false);
  assert.equal(worthUploading({ sales: 1, products: 0 }), true);
  assert.equal(worthUploading({ sales: 0, products: 3 }), true);
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  const trialEndsAt = new Date(Date.now() + 20 * 86400000).toISOString(); // أُنشئ قبل 10 أيام
  await a.store.put('shops', { id: a.ctx.shopId, name: 'input text', shop_type: 'other', settings: { createdOnDevice: a.ctx.deviceId, trialEndsAt } });
  const calls = [];
  const rpc = server.api(a.session).rest.rpc;
  a.sync = createSyncEngine({ db: a.db, api: { ...server.api(a.session), rest: { ...server.api(a.session).rest, rpc: (fn, x) => { calls.push([fn, x]); return rpc(fn, x); } } }, getContext: () => a.ctx });
  await a.store.put('products', { name: 'سكر' });
  await a.store.put('products', { name: 'شاي' });
  assert.deepEqual(await a.sync.run(), { skipped: 'local' });
  assert.equal(a.sync.status.state, 'local');
  assert.equal(server.tables.get('cashier_shops')?.size || 0, 0, 'nothing reaches the server');
  assert.ok(await a.store.pendingCount() > 0, 'everything waits in the queue');
  await a.store.put('products', { name: 'رز' });
  const r = await a.sync.run();
  assert.ok(!r.skipped && !r.error, 'the third product uploads the shop');
  assert.equal(server.tables.get('cashier_products').size, 3);
  assert.equal(await a.store.pendingCount(), 0);
  const create = calls.find(([fn]) => fn === 'cashier_create_shop')[1];
  assert.equal(create.p_trial_days, 20, 'the server gives only the trial left on the device');
});

test('account, subscription and “sync now” upload an unused shop right away', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await a.store.put('shops', { id: a.ctx.shopId, name: 'WEAR HOUSE', shop_type: 'clothes', settings: { createdOnDevice: a.ctx.deviceId } });
  assert.deepEqual(await a.sync.run(), { skipped: 'local' });
  const slow = a.sync.run();                     // مزامنة عادية جارية…
  const forced = a.sync.run({ force: true });    // …و«زامن الآن» لا يكتفي بنتيجتها
  assert.deepEqual(await slow, { skipped: 'local' });
  const r = await forced;
  assert.ok(!r.skipped && !r.error);
  assert.ok(server.tables.get('cashier_shops').has(a.ctx.shopId));
  // بعد رفعه مرة يبقى يتزامن كالمعتاد
  const again = await a.sync.run();
  assert.ok(!again.skipped && !again.error);
});

test('a shop from the server (sign-in, second device) or from an older version is never held back', async () => {
  const server = createFakeServer();
  const a = device(server, { shopId: uuid() });
  await a.store.put('shops', { id: a.ctx.shopId, name: 'قديم', shop_type: 'grocery', settings: { createdOnDevice: 'another-device' } });
  const r = await a.sync.run();
  assert.ok(!r.skipped && !r.error);
  assert.ok(server.tables.get('cashier_shops').has(a.ctx.shopId));
});
