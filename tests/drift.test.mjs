// أسعار «تتغير وحدها» وكميات «أكثر من المدخل»: كل حالة هنا كانت تحدث بلا أن يغيّر أحد السعر أو الكمية.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createSyncEngine } from '../src/sync/engine.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { purchaseLine } from '../src/domain/inventory.js';
import * as P0 from '../src/domain/product.js';
import { sessionSummary, closingText } from '../src/domain/cash.js';
import { makeClock } from '../src/domain/merge.js';
import { HttpError } from '../src/sync/supabase.js';
import { uuid } from '../src/core/ids.js';
import { createFakeServer } from './helpers/fake-server.mjs';

const { editedPack, sameStock } = P0;
let n = 0;
let t = Date.parse('2026-12-20T08:00:00Z');
const later = (ms = 60_000) => { t += ms; };
function device(server, shopId, session = { current: null }) {
  const db = createDb(Dexie, `drift-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix: 'A', userId: null, deviceName: `d${n}` };
  const clock = makeClock(() => t);
  const store = createStore({ db, clock, getContext: () => ctx });
  const api = server.api(session);
  const deps = { db, store, getContext: () => ctx, clock };
  const engine = () => createSyncEngine({ db, api, getContext: () => ctx, now: () => new Date(t).toISOString() });
  return { db, ctx, store, api, session, engine, sync: engine(), products: createProductRepo(deps), inventory: createInventoryRepo(deps), cash: createCashRepo(deps) };
}
/** جهازان على محل واحد، وصنف بسعر 5.00 وكمية 10 وصل إليهما. */
async function pair() {
  const server = createFakeServer();
  const a = device(server, uuid());
  await a.store.put('shops', { id: a.ctx.shopId, name: 'بقالة' });
  const { product } = await a.products.save({ name: 'سكر', sell_price: 500, cost_price: 300 }, { qty: 10000 });
  await a.sync.run();
  const b = device(server, a.ctx.shopId, { current: { ...a.session.current } });
  await b.sync.run();
  assert.equal((await b.db.products.get(product.id)).sell_price, 500);
  later();
  const settle = async () => { for (const d of [a, b, a, b]) assert.equal((await d.sync.run()).error, undefined); };
  const both = async (f) => { const x = [await f(a), await f(b)]; assert.deepEqual(x[0], x[1]); return x[0]; };
  return { server, a, b, id: product.id, settle, both };
}
const price = (id) => async (d) => (await d.db.products.get(id)).sell_price;

test('sync: a purchase on a device that has not seen the new price does not bring the old price back', async () => {
  const { a, b, id, settle, both } = await pair();
  await a.store.patch('products', id, { sell_price: 700 });
  await a.sync.run();
  later();
  await b.inventory.savePurchase({ lines: [purchaseLine(await b.db.products.get(id), { qty: 10000, unitCost: 500 })], paid: 'cash' });
  await settle();
  assert.equal(await both(price(id)), 700);
  assert.equal(await both(async (d) => (await d.db.products.get(id)).cost_price), 400);
});

test('sync: a price changed offline survives a newer edit of another field, whichever device syncs first', async () => {
  for (const first of ['a', 'b']) {
    const { a, b, id, settle, both } = await pair();
    await a.store.patch('products', id, { sell_price: 700 });
    later();
    await b.store.patch('products', id, { is_quick: true });
    await (first === 'a' ? a : b).sync.run();
    await settle();
    assert.equal(await both(price(id)), 700, first);
    assert.equal(await both(async (d) => (await d.db.products.get(id)).is_quick), true, first);
    assert.equal(await a.store.pendingCount() + await b.store.pendingCount(), 0);
  }
});

test('sync: the same price changed on both devices — the last edit wins', async () => {
  for (const first of ['a', 'b']) {
    const { a, b, id, settle, both } = await pair();
    await a.store.patch('products', id, { sell_price: 700 });
    later();
    await b.store.patch('products', id, { sell_price: 800 });
    await (first === 'a' ? a : b).sync.run();
    await settle();
    assert.equal(await both(price(id)), 800, first);
  }
});

test('sync: an edit made while the previous one is uploading is not undone', async () => {
  const { a, id, settle, both } = await pair();
  const real = a.api.rest.upsert;
  await a.store.patch('products', id, { sell_price: 700 });
  a.api.rest.upsert = async (...args) => {
    const r = await real(...args);
    if (args[0] === 'cashier_products') { a.api.rest.upsert = real; await a.store.patch('products', id, { sell_price: 500 }); }
    return r;
  };
  await settle();
  assert.equal(await both(price(id)), 500);
});

test('sync: a value an older server dropped is kept and uploaded once the server knows the column', async () => {
  const { server, a, b, id, settle, both } = await pair();
  const real = a.api.rest.upsert;
  a.api.rest.upsert = async (name, rows, o) => {
    if (rows.some((r) => 'cost_milli' in r)) throw new HttpError(400, { code: 'PGRST204', message: `Could not find the 'cost_milli' column of '${name}' in the schema cache` }, name);
    return real(name, rows, o);
  };
  await a.store.patch('products', id, { cost_price: 3, cost_milli: 3472 });
  await a.sync.run();
  a.api.rest.upsert = real;
  for (const r of server.tables.get('cashier_products').values()) r.cost_milli = null; // شُغّل setup.sql: العمود موجود وفارغ
  later();
  await b.store.patch('products', id, { sell_price: 700 }); // غيّر السعر على جهاز آخر ولم يُرفع بعد
  a.sync = a.engine(); // إعادة تشغيل التطبيق
  later();
  await a.sync.run();
  await settle();
  assert.equal(await both(price(id)), 700);
  assert.equal(await both(async (d) => (await d.db.products.get(id)).cost_milli), 3472);
});

test('product card: saving it keeps a price and a pack another device changed while it was open', async () => {
  const { a, id } = await pair();
  await a.products.addPack(id, { barcode: '7290000000017', count: 24000, sellPrice: 8000 });
  const was = await a.products.get(id); // فُتحت البطاقة
  await a.store.patch('products', id, { sell_price: 700 });
  await a.store.patch('product_units', was.units[0].id, { sell_price: 9000 });
  await a.store.put('product_units', { product_id: id, name: 'دستة', factor: 12000, sell_price: 5000 });
  await a.store.append('movements', { product_id: id, type: 'sale', qty: -4000 });
  const { qty, avg_cost, avg_fine, units, images, ...rest } = was;
  await a.products.save({ ...rest, note: 'على الرف' }, { packs: units, was });
  const now = await a.products.get(id);
  assert.deepEqual([now.sell_price, now.note, now.qty], [700, 'على الرف', 6000]);
  assert.deepEqual(now.units.map((u) => u.sell_price).sort(), [5000, 9000]);
  // وما غيّره في البطاقة نفسها يُحفظ
  await a.products.save({ ...rest, sell_price: 650 }, { packs: [], was: { ...was, units: now.units } });
  const end = await a.products.get(id);
  assert.deepEqual([end.sell_price, end.units.length], [650, 0]);
});

test('product card by the carton: the price of the single piece is not recalculated unless its price is edited', () => {
  const pack = { name: 'كرتونة', factor: 24000, sell_price: 8000, wholesale_price: 7000 };
  const base = { pack, piece: 400, wholesale: 350 };
  assert.deepEqual(editedPack({ ...base, count: 24000, sell: 8000, own: 400, whole: 7000 }), { sell: 400, wholesale: 350 });
  // رُفع سعر الكرتونة: سعر القطعة الخاص يبقى كما كُتب، والمحسوب يُحسب من جديد
  assert.equal(editedPack({ ...base, count: 24000, sell: 9600, own: 400, whole: 7000 }).sell, 400);
  assert.equal(editedPack({ ...base, piece: 333, count: 24000, sell: 9600, own: null, whole: 7000 }).sell, 400);
  // مُسح سعر القطعة من خانته: يُحسب من الكرتونة
  assert.equal(editedPack({ ...base, count: 24000, sell: 8000, own: null, whole: 7000 }).sell, 333);
  assert.equal(editedPack({ ...base, count: 24000, sell: 8000, own: 400, whole: 7200 }).wholesale, 300);
  assert.equal(editedPack({ ...base, count: 24000, sell: 8000, own: 400, whole: null }).wholesale, null);
});

test('product card: quantity is written only when it was edited', () => {
  assert.equal(sameStock(46000, 46000, false), true);
  assert.equal(sameStock(46000, 46000, true), true);
  assert.equal(sameStock(45000, 46000, true), false);
  assert.equal(sameStock(0, -5000, false), true, 'a card by the carton shows a negative stock as 0');
  assert.equal(sameStock(0, -5000, true), false, 'typing 0 corrects it');
});

test('stock count: what is sold between counting and approving is not put back', async () => {
  const { a, id } = await pair();
  const row = { product_id: id, name: 'سكر', recorded: 10000, actual: 9000, unit_cost: 300, at: new Date(t).toISOString() };
  later();
  await a.store.append('movements', { product_id: id, type: 'sale', qty: -3000 });
  const r = await a.inventory.applyCount([row]);
  assert.equal(r.diffValue, -300);
  assert.equal((await a.db.stock.get(id)).qty, 6000); // عُدّ 9 ثم بيع 3
});

test('drawer: cash in is split into sales, customer payments and the rest', async () => {
  const P = (x) => ({ method_kind: 'cash', direction: 'in', ...x });
  const s = sessionSummary({ payments: [P({ amount: 15263, invoice_id: 'i' }), P({ amount: 24672, customer_id: 'c' }), P({ amount: 100, invoice_id: 'pr' })], purchases: new Set(['pr']) });
  assert.deepEqual([s.cashIn, s.cashSales, s.cashDebts, s.cashOther], [40035, 15263, 24672, 100]);
  assert.match(closingText({ shopName: 'x', session: { opened_at: 'x', closed_at: 'x', counted_cash: 0 }, summary: s }), /دفعات زبائن/);
  const { a } = await pair();
  await a.store.put('invoices', { id: 'pr', type: 'purchase_return', number: 'x' });
  await a.store.append('payments', P({ amount: 100, invoice_id: 'pr', created_at: new Date().toISOString() }));
  assert.equal((await a.cash.summary()).cashOther, 100);
});
