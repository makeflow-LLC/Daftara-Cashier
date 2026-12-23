import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createSyncEngine } from '../src/sync/engine.js';
import { createAccount } from '../src/core/account.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { licenseState } from '../src/domain/license.js';
import { createFakeServer } from './helpers/fake-server.mjs';

let n = 0;
async function device(server, shopId = null) {
  const db = createDb(Dexie, `acc-${++n}-${Date.now()}`);
  await db.open();
  const ctx = { shopId, deviceId: uuid(), prefix: 'A', userId: null };
  const store = createStore({ db, clock: makeClock(), getContext: () => ctx });
  const api = server.api({ current: null });
  const sync = createSyncEngine({ db, api, getContext: () => ctx });
  const app = {
    db, ctx, api, sync, store,
    meta: { async get(k, d = null) { const r = await db.meta.get(k); return r && r.value != null ? r.value : d; }, set: (key, value) => db.meta.put({ key, value }) },
  };
  app.account = createAccount(app);
  return app;
}

test('phone + password: protect on one phone, log in on a new phone, everything comes back', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  const a = await device(server, shopId);
  await a.store.put('shops', { id: shopId, name: 'بقالة الأمل', shop_type: 'grocery' });
  const p = await a.store.put('products', { name: 'سكر', sell_price: 500 });
  await a.store.append('movements', { product_id: p.id, type: 'opening', qty: 10000 });
  await assert.rejects(a.account.protect('0599123456', '123', '123'), /6 أحرف/);
  await assert.rejects(a.account.protect('0599123456', '123456', '654321'), /غير متطابقتين/);
  assert.equal(await a.account.protect('0599 123 456', 'secret1', 'secret1'), '970599123456');
  assert.equal(await a.account.phone(), '970599123456');

  // جوال جديد بلا محل
  const b = await device(server);
  await assert.rejects(b.account.login('0599123456', 'wrong'), /غير صحيحة/);
  const r = await b.account.login('+970599123456', 'secret1');
  assert.equal(r.shopId, shopId);
  assert.equal(r.name, 'بقالة الأمل');
  assert.equal((await b.db.shops.get(shopId)).name, 'بقالة الأمل');
  assert.equal((await b.db.products.get(p.id)).name, 'سكر');
  assert.equal((await b.db.stock.get(p.id)).qty, 10000, 'stock rebuilt from movements');
  assert.equal(await b.meta.get('shopId'), shopId);
  assert.equal(await b.meta.get('devicePrefix'), 'B', 'the new phone gets its own invoice letter');
  assert.equal(await b.account.refresh(), '970599123456');

  // الجهاز الجديد يبيع، والقديم يرى
  await b.store.append('movements', { product_id: p.id, type: 'sale', qty: -2000 });
  await b.sync.run();
  await a.sync.run();
  assert.equal((await a.db.stock.get(p.id)).qty, 8000);

  // رقم محل آخر لا يُسرق
  const c = await device(server, uuid());
  await c.store.put('shops', { id: c.ctx.shopId, name: 'محل آخر' });
  await assert.rejects(c.account.protect('0599123456', 'abcdef', 'abcdef'), /مسجّل لمحل آخر/);
});

test('login without internet leaves the phone clean (no half-empty shop)', async () => {
  const server = createFakeServer();
  const b = await device(server);
  server.offline = true;
  await assert.rejects(b.account.login('0599123456', 'secret1'), /إنترنت/);
  assert.equal(b.ctx.shopId, null);
  assert.equal(await b.meta.get('shopId'), null);
});

test('after five wrong passwords the account waits', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  const a = await device(server, shopId);
  await a.store.put('shops', { id: shopId, name: 'محل' });
  await a.account.protect('0599000111', 'secret1', 'secret1');
  const b = await device(server);
  for (let i = 0; i < 5; i++) await assert.rejects(b.account.login('0599000111', `x${i}`));
  await assert.rejects(b.account.login('0599000111', 'secret1'), /انتظر/);
});

test('explore first, then a gentle nudge, then the account is required (one-session pass when offline)', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  const a = await device(server, shopId);
  a.config = { syncEnabled: true };
  await a.store.put('shops', { id: shopId, name: 'محل' });
  await a.account.init();
  assert.equal(a.account.stage, 'explore');
  assert.equal(a.account.required, false, 'a new shop browses freely');
  assert.equal(a.account.missing, true);
  for (let i = 0; i < 3; i++) await a.store.put('invoices', { type: 'sale', number: `A-${i}` });
  await a.store.put('invoices', { type: 'purchase', number: 'P-1' });
  assert.equal(await a.account.check(), 'nudge');
  assert.equal(a.account.required, false, 'a nudge never blocks');
  for (let i = 3; i < 20; i++) await a.store.put('invoices', { type: 'sale', number: `A-${i}` });
  assert.equal(await a.account.check(), 'required');
  assert.equal(a.account.required, true);
  server.offline = true;
  await assert.rejects(a.account.protect('0599000222', 'secret1', 'secret1'), (e) => e.kind === 'offline');
  a.account.skipForNow();
  assert.equal(a.account.required, false, 'works offline this session');
  // الفتح القادم: خدمة جديدة ← يُطلب من جديد
  const { createAccount } = await import('../src/core/account.js');
  a.account = createAccount(a);
  await a.account.init();
  assert.equal(a.account.required, true);
  server.offline = false;
  await a.account.protect('0599000222', 'secret1', 'secret1');
  assert.equal(a.account.required, false);
  a.account = createAccount(a);
  await a.account.init();
  assert.equal(a.account.required, false, 'stays satisfied after restart');
  // نسخة بلا خادم: لا حساب ولا إلزام
  // محل عمره أيام ولم يبع شيئًا: ما زال يستكشف (الوقت وحده لا يُلزم). بعد 3 فواتير يصير الحساب مطلوبًا
  const old = await device(server, uuid());
  old.config = { syncEnabled: true };
  await old.store.put('shops', { id: old.ctx.shopId, name: 'قديم', created_at: new Date(Date.now() - 3 * 86400000 - 1000).toISOString() });
  await old.account.init();
  assert.equal(old.account.required, false, 'opened days later without selling: no account wall');
  for (let i = 0; i < 3; i++) await old.store.put('invoices', { type: 'sale', number: `A-${i}` });
  assert.equal(await old.account.check(), 'required');
  assert.equal(old.account.required, true);
  const b = await device(server, uuid());
  b.config = { syncEnabled: false };
  await b.account.init();
  assert.equal(b.account.required, false);
  await assert.rejects(a.account.protect('12', 'secret1', 'secret1'), (e) => e.kind === 'input');
});

test('"I have an account" on a device that already has a trial shop: the account shop replaces it', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  const a = await device(server, shopId);
  await a.store.put('shops', { id: shopId, name: 'مكتبة المبدع', shop_type: 'stationery' });
  const real = await a.store.put('products', { name: 'دفتر', sell_price: 800 });
  await a.store.append('movements', { product_id: real.id, type: 'opening', qty: 5000 });
  await a.account.protect('0599123456', 'secret1', 'secret1');

  // الحاسوب: جرّب عليه التطبيق من قبل فعليه محل تجريبي بأصنافه وطابور رفعه وسلة معلّقة
  const b = await device(server, uuid());
  const trial = b.ctx.shopId;
  await b.store.put('shops', { id: trial, name: 'تجربة', shop_type: 'grocery' });
  const junk = await b.store.put('products', { name: 'صنف تجريبي', sell_price: 100 });
  await b.store.append('movements', { product_id: junk.id, type: 'opening', qty: 9000 });
  await b.meta.set('shopId', trial);
  await b.meta.set('deviceId', b.ctx.deviceId);
  await b.meta.set('installedAt', '2026-11-01T00:00:00.000Z');
  await b.meta.set('seq:sale', 7);
  await b.meta.set('cart:current', { lines: [{ name: 'x' }] });
  await b.db.held.put({ id: 'h1', created_at: '2026-11-20T10:00:00.000Z', cart: {} });
  assert.deepEqual(await b.account.localShop(), { name: 'تجربة', products: 1, sales: 0 });
  // والمحل التجريبي تزامن مع الخادم: الجهاز مسجّل عنده عضوًا في المحل التجريبي
  assert.ok(!(await b.sync.run()).error);
  await b.store.put('products', { name: 'صنف لم يُرفع بعد', sell_price: 50 });
  const trialDevice = b.ctx.deviceId;

  // كلمة سر خاطئة: لا يُمسّ شيء على الجهاز
  await assert.rejects(b.account.login('0599123456', 'wrong'), /غير صحيحة/);
  assert.equal(b.ctx.shopId, trial);
  assert.equal((await b.db.products.get(junk.id)).name, 'صنف تجريبي');

  // انقطع الإنترنت بعد قبول كلمة السر وقبل نزول البيانات: يرجع الجهاز كما كان تمامًا
  const realSync = b.sync;
  const { HttpError } = await import('../src/sync/supabase.js');
  b.sync = { run: async () => ({ error: new HttpError(0, 'offline', 'x') }) };
  await assert.rejects(b.account.login('0599123456', 'secret1'), /إنترنت/);
  assert.equal(b.ctx.shopId, trial);
  assert.equal(await b.meta.get('shopId'), trial);
  assert.equal(await b.meta.get('seq:sale'), 7);
  assert.equal((await b.db.products.get(junk.id)).name, 'صنف تجريبي');
  assert.equal((await b.db.stock.get(junk.id)).qty, 9000);
  assert.equal(await b.db.held.count(), 1);
  assert.ok(await b.db.outbox.count() > 0, 'pending uploads of the trial shop are kept');
  assert.equal(b.ctx.deviceId, trialDevice);
  assert.equal(await b.meta.get('deviceId'), trialDevice);
  b.sync = realSync;

  // الدخول ينجح: محل الحساب مكان التجريبي، ولا يختلط شيء
  const r = await b.account.login('0599123456', 'secret1');
  assert.deepEqual([r.shopId, r.name, r.replaced], [shopId, 'مكتبة المبدع', true]);
  assert.equal(b.ctx.shopId, shopId);
  assert.equal(await b.meta.get('shopId'), shopId);
  assert.deepEqual((await b.db.products.toArray()).map((p) => p.name), ['دفتر']);
  assert.deepEqual((await b.db.shops.toArray()).map((x) => x.name), ['مكتبة المبدع']);
  assert.equal((await b.db.stock.get(real.id)).qty, 5000);
  assert.equal(await b.db.stock.get(junk.id), undefined);
  assert.equal(await b.db.outbox.count(), 0, 'nothing of the trial shop is uploaded into the account');
  assert.equal(await b.db.held.count(), 0);
  assert.equal(await b.meta.get('seq:sale'), null);
  assert.equal(await b.meta.get('cart:current'), null);
  // الجهاز مسجّل على الخادم في المحل التجريبي، فيدخل محل الحساب برقم جهاز جديد (لا «الرقم مسجّل لمحل آخر»)،
  // ومفتاح ترخيصه يبقى كما كان (التجربة وكود التفعيل مربوطان به). تاريخ تثبيته باقٍ، وله حرف فواتيره في المحل
  assert.notEqual(b.ctx.deviceId, trialDevice);
  assert.equal(await b.meta.get('deviceId'), b.ctx.deviceId);
  assert.equal(await b.meta.get('deviceKey'), trialDevice.replace(/-/g, ''));
  assert.equal(await b.meta.get('installedAt'), '2026-11-01T00:00:00.000Z');
  assert.equal(await b.meta.get('devicePrefix'), 'B');
  assert.equal(await b.account.phone(), '970599123456');
  // والبيع من الحاسوب يصل الجوال
  await b.store.append('movements', { product_id: real.id, type: 'sale', qty: -1000 });
  await b.sync.run(); await a.sync.run();
  assert.equal((await a.db.stock.get(real.id)).qty, 4000);
});

test('creating an account with a phone that already has one says so (kind "taken")', async () => {
  const server = createFakeServer();
  const a = await device(server, uuid());
  await a.store.put('shops', { id: a.ctx.shopId, name: 'محلي' });
  await a.account.protect('0599123456', 'secret1', 'secret1');
  const b = await device(server, uuid());
  await b.store.put('shops', { id: b.ctx.shopId, name: 'تجربة' });
  await assert.rejects(b.account.protect('0599123456', 'abcdef', 'abcdef'), (e) => e.kind === 'taken' && /عندي حساب/.test(e.message));
});

// ---------- تسجيل الخروج ----------
async function shopWithAccount(server, phone = '0599777001') {
  const shopId = uuid();
  const a = await device(server, shopId);
  a.license = { state: {} };
  await a.meta.set('shopId', shopId);
  await a.meta.set('deviceId', a.ctx.deviceId);
  await a.store.put('shops', { id: shopId, name: 'خضار المدينة', shop_type: 'grocery' });
  const p = await a.store.put('products', { name: 'موز', sell_price: 500 });
  await a.store.append('movements', { product_id: p.id, type: 'opening', qty: 10000 });
  return { a, shopId, p, phone };
}

test('logout uploads first, wipes the device, and the same account brings everything back', async () => {
  for (const old of [false, true]) { // old: خادم لم تُشغَّل عليه 0023
    const server = createFakeServer();
    server.old = old;
    const { a, shopId, p, phone } = await shopWithAccount(server);
    await a.account.protect(phone, 'secret1', 'secret1');
    await a.meta.set('installedAt', 111);
    await a.meta.set('license:server', { is_active: true });
    await a.meta.set('printer', { name: 'X' });
    await a.meta.set('applock', { pin: '1' });
    await a.store.put('products', { name: 'بصل', sell_price: 300 }); // لم يُرفع بعد
    const before = a.ctx.deviceId;
    assert.deepEqual(await a.account.prepareLogout(), { phone: '970599777001', deleted: false, pending: 0 });
    await a.account.logout();
    assert.equal(await a.db.products.count(), 0);
    assert.equal(await a.db.shops.count(), 0);
    assert.equal(await a.db.outbox.count(), 0);
    for (const k of ['shopId', 'account:phone', 'license:server', 'auth', 'remote', 'applock']) assert.equal(await a.meta.get(k), null, k);
    assert.equal(await a.meta.get('installedAt'), 111, 'the trial does not restart');
    assert.deepEqual(await a.meta.get('printer'), { name: 'X' });
    assert.notEqual(await a.meta.get('deviceId'), before);
    assert.equal(await a.meta.get('deviceKey'), before.replace(/-/g, '').slice(0, 32), 'activation codes still fit this device');
    assert.equal(await a.account.phone(), null);
    assert.deepEqual(await a.sync.run({ force: true }), { skipped: 'no-shop' });

    const r = await a.account.login(phone, 'secret1');
    assert.equal(r.shopId, shopId);
    assert.equal(await a.db.products.count(), 2, 'the unsent product was uploaded before logging out');
    assert.equal((await a.db.stock.get(p.id)).qty, 10000);
    assert.equal(await a.meta.get('devicePrefix'), 'B', 'a fresh letter, so invoice numbers never repeat');
  }
});

test('logout is refused offline, without an account, and with unsent records unless accepted', async () => {
  const server = createFakeServer();
  const { a, phone } = await shopWithAccount(server);
  await assert.rejects(a.account.logout(), (e) => e.kind === 'unprotected');
  await a.account.protect(phone, 'secret1', 'secret1');
  server.offline = true;
  await assert.rejects(a.account.logout(), (e) => e.kind === 'offline');
  server.offline = false;
  server.reject = (name) => name === 'cashier_products';
  await a.store.put('products', { name: 'بطاطا', sell_price: 200 });
  await a.sync.run();
  assert.ok((await a.account.prepareLogout()).pending > 0);
  await assert.rejects(a.account.logout(), (e) => e.kind === 'pending');
  assert.equal(await a.db.products.count(), 2, 'nothing was wiped');
  await a.account.logout({ force: true });
  assert.equal(await a.db.products.count(), 0);
});

test('a frozen account cannot be signed in to; a deleted shop can only be left', async () => {
  const server = createFakeServer();
  const { a, shopId, phone } = await shopWithAccount(server);
  await a.account.protect(phone, 'secret1', 'secret1');
  server.frozen.add(shopId);
  await assert.rejects((await device(server)).account.login(phone, 'secret1'), /مجمّد/);
  a.license.state = licenseState({ now: 1, installedAt: 1, server: { is_active: false, deleted: true } });
  assert.equal(a.license.state.readOnly, true);
  assert.equal((await a.account.prepareLogout()).deleted, true);
  await a.account.logout({ force: true });
  assert.equal(await a.db.shops.count(), 0);
});

// ---------- تأكيد الجوال برمز SMS ----------
test('confirming the phone: asked only when the server can send, wrong and right codes, once', async () => {
  const server = createFakeServer();
  const { a, phone } = await shopWithAccount(server, '0599777002');
  await a.account.protect(phone, 'secret1', 'secret1');
  assert.equal(a.account.unverified, false, 'SMS is off on this server: nobody is asked');
  server.otp = true;
  await a.account.refresh();
  assert.equal(a.account.unverified, true);
  assert.deepEqual(await a.account.sendCode(), { wait: 60 });
  await assert.rejects(a.account.confirmCode('12'), /6 أرقام/);
  await assert.rejects(a.account.confirmCode('999999'), /غير صحيح/);
  assert.equal(a.account.unverified, true);
  const ar = server.sms[0].code.replace(/\d/g, (d) => String.fromCharCode(0x660 + Number(d)));
  await a.account.confirmCode(` ${ar.slice(0, 3)} ${ar.slice(3)} `);
  assert.equal(a.account.unverified, false);
  assert.equal(await a.account.verified(), true);
  assert.deepEqual(await a.account.sendCode(), { done: true });
  await a.account.protect(phone, 'secret2', 'secret2');
  assert.equal(a.account.unverified, false, 'a new password keeps it');
  await a.account.protect('0599777003', 'secret2', 'secret2');
  assert.equal(a.account.unverified, true, 'a new phone must be confirmed');
  assert.equal(await a.account.verified(), false);
  server.smsFail = 'wait';
  assert.deepEqual(await a.account.sendCode(), { wait: 40 }, 'the code sent a moment ago still works');
  server.smsFail = 'limit';
  await assert.rejects(a.account.sendCode(), /غدًا/);
  server.offline = true;
  await assert.rejects(a.account.sendCode(), (e) => e.kind === 'offline');
});

test('forgotten password: an SMS code for a confirmed phone, WhatsApp for everyone else', async () => {
  const server = createFakeServer();
  const { a, shopId, phone } = await shopWithAccount(server, '0599777004');
  await a.account.protect(phone, 'secret1', 'secret1');
  await a.sync.run({ force: true });
  const b = await device(server);
  const manual = { phone: '970599777004', manual: true };
  server.old = true;
  assert.deepEqual(await b.account.resetSend(phone), manual, 'a server without 0024');
  server.old = false;
  server.otp = true;
  assert.deepEqual(await b.account.resetSend(phone), manual, 'a phone that was never confirmed');
  await a.account.refresh();
  await a.account.sendCode();
  await a.account.confirmCode(server.sms[0].code);
  await assert.rejects(b.account.resetSend('0599000001'), /غير مسجّل/);
  server.smsFail = 'failed';
  assert.deepEqual(await b.account.resetSend(phone), manual, 'the SMS company is down');
  server.smsFail = null;
  assert.deepEqual(await b.account.resetSend(phone), { phone: '970599777004', wait: 60 });
  await assert.rejects(b.account.resetConfirm(phone, server.sms[1].code, 'newpass', 'other'), /متطابقتين/);
  await assert.rejects(b.account.resetConfirm(phone, '000000', 'newpass', 'newpass'), /غير صحيح/);
  await b.account.resetConfirm(phone, server.sms[1].code, 'newpass', 'newpass');
  await assert.rejects(b.account.login(phone, 'secret1'));
  assert.equal((await b.account.login(phone, 'newpass')).shopId, shopId);
});
