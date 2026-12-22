// جهازان على محل واحد يعملان بلا إنترنت ثم يتزامنان: الإلغاء مرتين، فتح الصندوق مرتين. وفواتير أقدم من ربط الحبة بالكرتونة.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { createSyncEngine } from '../src/sync/engine.js';
import { createFakeServer } from './helpers/fake-server.mjs';
import { makeLine, cartFromInvoice } from '../src/domain/cart.js';
import { purchaseLine } from '../src/domain/inventory.js';
import { openSessions } from '../src/domain/cash.js';
import { balances, simulateDrawer, DRAWER } from '../src/domain/accounting.js';
import { rescaleLines, linkEvents } from '../src/domain/link.js';
import { stockValue } from '../src/domain/stock.js';
import { uuid, derivedUuid } from '../src/core/ids.js';
import { makeClock } from '../src/domain/merge.js';

let n = 0;
async function device({ shopId = uuid(), server = null, prefix = 'A' } = {}) {
  const db = createDb(Dexie, `dev-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix, userId: null, deviceName: prefix };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const settings = {};
  const deps = { db, store, getContext: () => ctx, clock, getSettings: () => settings, saveSettings: async (p) => { Object.assign(settings, p); } };
  const inventory = createInventoryRepo(deps), customers = createCustomerRepo(deps);
  const t = {
    db, store, ctx, clock, inventory, customers, products: createProductRepo(deps), sales: createSaleRepo(deps), cash: createCashRepo(deps),
    accounting: createAccountingRepo({ ...deps, inventory, customers }),
  };
  if (server) {
    const session = { current: null };
    const api = server.api(session);
    const engine = createSyncEngine({ db, api, getContext: () => ctx, emit: () => {} });
    t.sync = async () => {
      if (!session.current) await api.auth.signInAnonymously();
      server.members.get(shopId)?.add(session.current.user_id);
      const r = await engine.run();
      assert.ok(!r.error, String(r.error));
      assert.equal(await db.outbox.count(), 0);
    };
  }
  return t;
}
async function pair() {
  const server = createFakeServer();
  const a = await device({ server });
  const b = await device({ server, shopId: a.ctx.shopId, prefix: 'B' });
  await a.store.put('shops', { id: a.ctx.shopId, name: 'بقالة', shop_type: 'grocery' });
  a.cashMethod = b.cashMethod = await a.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const both = async () => { await a.sync(); await b.sync(); await a.sync(); };
  return { server, a, b, both };
}
const stock = async (t, id) => (await t.db.stock.get(id))?.qty ?? 0;
const cashNet = async (t) => (await t.db.payments.toArray()).filter((p) => p.method_kind === 'cash').reduce((x, p) => x + (p.direction === 'in' ? p.amount : -p.amount), 0);
const sell = async (t, product, qty, pay) => t.sales.checkout({ lines: [makeLine(product, { qty })], ...pay });

test('derived ids: valid, stable, and different for different seeds', () => {
  const ids = new Set();
  for (let i = 0; i < 20000; i++) ids.add(derivedUuid(`void:${i}`));
  assert.equal(ids.size, 20000);
  for (const x of [...ids].slice(0, 200)) assert.match(x, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(derivedUuid('void:x'), derivedUuid('void:x'));
});

test('two devices void the same sale, purchase and payment offline: everything is reversed once', async () => {
  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const c = await a.customers.create({ name: 'أم أحمد' });
  const s = await a.inventory.saveSupplier({ name: 'أبو خالد' });
  const sale = await sell(a, product, 2000, { customerId: c.id, payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 500 }, { kind: 'credit', amount: 1500 }] });
  const buy = await a.inventory.savePurchase({ lines: [purchaseLine(product, { qty: 4000, unitCost: 500 })], supplierId: s.id, paid: 'cash' });
  await a.customers.recordPayment(c.id, 300, a.cashMethod);
  const pay = (await a.customers.get(c.id)).entries.find((e) => e.type === 'payment');
  await both();
  for (const t of [a, b]) {
    await t.sales.voidInvoice(sale.invoice.id);
    await t.inventory.voidPurchase(buy.invoice.id, 'خطأ');
    await t.customers.voidEntry(pay);
  }
  await both();
  for (const t of [a, b]) {
    assert.equal(await stock(t, product.id), 10000);
    assert.equal(await cashNet(t), 0);
    assert.equal(await t.customers.balance(c.id), 0);
    assert.equal((await t.db.supplier_entries.toArray()).reduce((x, e) => x + e.amount, 0), 0);
  }
  // تراجع ثم إلغاء من جديد: ليس الإلغاء الأول نفسه
  const undo = (await a.db.customer_entries.toArray()).find((e) => e.note === `void:${pay.id}`);
  await a.customers.voidEntry(undo);
  assert.equal(await a.customers.balance(c.id), -300);
  await a.customers.voidEntry(pay);
  assert.equal(await a.customers.balance(c.id), 0);
  assert.equal(await cashNet(a), 0);
});

test('one device voids while the other edits: the goods come back once and the new invoice stands', async () => {
  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const sale = await sell(a, product, 2000, { payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 2000 }] });
  await both();
  await a.sales.voidInvoice(sale.invoice.id);
  await sell(b, product, 3000, { replaces: sale.invoice.id, payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 3000 }] });
  await both();
  for (const t of [a, b]) {
    assert.equal(await stock(t, product.id), 7000);
    assert.equal(await cashNet(t), 3000);
  }
});

test('two devices open the drawer offline: one drawer, one close ends it on both, books agree', async () => {
  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 100000 });
  await both();
  await a.cash.open(20000);
  await new Promise((r) => setTimeout(r, 5));
  await b.cash.open(30000);
  await both();
  await sell(a, product, 10000, { payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 10000 }] });
  await both();
  for (const t of [a, b]) {
    const s = await t.cash.summary();
    assert.deepEqual([s.opening, s.expectedCash, s.doubleOpen], [30000, 40000, true]);
  }
  await a.cash.close(40000);
  await both();
  for (const t of [a, b]) {
    const s = await t.cash.summary();
    assert.deepEqual([s.virtual, s.expectedCash], [true, 0]);
    const books = balances((await t.accounting.books()).entries);
    assert.equal(books.get(DRAWER) || 0, 0);
    assert.equal(books.get('cash_diff') || 0, 0);
  }
  // يوم جديد: الفتح يعمل ولو بقيت الجلسة القديمة بلا إغلاق
  await b.cash.open(1000);
  assert.equal((await b.cash.summary()).expectedCash, 1000);
  assert.equal(openSessions(await b.db.cash_sessions.toArray()).length, 1);
});

test('drawer sessions: a fast clock on the closing device does not hide the next opening; a second count is not a difference', () => {
  const at = (h, m = 0) => new Date(2026, 11, 22, h, m).toISOString();
  const closed = { id: 'c', opened_at: at(8), closed_at: at(14, 10), opening_cash: 0, counted: { cash: 100 } };
  const next = { id: 'n', opened_at: at(14, 5), closed_at: null, opening_cash: 50 };
  assert.deepEqual(openSessions([closed, next]), []);
  assert.deepEqual(openSessions([closed, { ...next, expected: { after: 'c' } }]).map((s) => s.id), ['n']);
  // الجهازان عدّا الدرج نفسه وأغلقاه بلا إنترنت
  const sim = simulateDrawer({
    flows: [{ at: at(10), delta: 100 }],
    sessions: [{ id: 'a', opened_at: at(8), closed_at: at(20), opening_cash: 200, counted: { cash: 300 } }, { id: 'b', opened_at: at(8, 1), closed_at: at(20, 5), opening_cash: 200, counted: { cash: 300 } }],
    now: at(21),
  });
  assert.equal(sim.balance, 0);
  assert.equal(sim.steps.filter((s) => s.kind === 'close').reduce((x, s) => x + s.counted - s.before, 0), 0);
});

async function linked({ legacy = false, warehouse = false } = {}) {
  const t = await device();
  t.cashMethod = await t.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product: carton } = await t.products.save({ name: 'بسكوت', barcode: '6251111000001', sell_price: 4800, cost_price: 2400 });
  t.sup = await t.inventory.saveSupplier({ name: 'أبو خالد' });
  const wh = warehouse ? await t.store.put('branches', { name: 'المخزن', is_main: false }) : null;
  t.buy = await t.inventory.savePurchase({ lines: [purchaseLine(carton, { qty: 5000, unitCost: 2400 })], supplierId: t.sup.id, paid: 'credit', branchId: wh?.id });
  if (!warehouse) t.sale = await sell(t, carton, 1000, { payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 4800 }] });
  await new Promise((r) => setTimeout(r, 3));
  await t.products.linkPiece({ cartonId: carton.id, pieceBarcode: '6251111000099', count: 24000 });
  if (legacy) { // كما كتبتها الإصدارات السابقة: بلا وسم ولا سطر في سجل العمليات
    await t.db.audit_log.clear();
    await t.db.movements.toCollection().modify((m) => { if (m.ref_type === 'link') m.ref_type = null; });
  }
  t.id = carton.id; t.wh = wh;
  return t;
}

for (const legacy of [false, true]) {
  test(`link piece to carton: older invoices are returned, voided and edited in pieces${legacy ? ' (linked by an older version)' : ''}`, async () => {
    const t = await linked({ legacy });
    assert.equal(await stock(t, t.id), 96000);
    // مرتجع كرتونتين للتاجر: 48 حبة وثمن كرتونتين
    const r = await t.inventory.purchaseReturnable(t.buy.invoice.id);
    const back = await t.inventory.returnPurchase(t.buy.invoice.id, [{ line: r.rows[0].line, qty: 2000 }], 'credit');
    assert.equal(back.total, 4800);
    assert.equal(await stock(t, t.id), 48000);
    assert.equal((await t.inventory.purchaseReturnable(t.buy.invoice.id)).rows[0].returnable, 3000);
    await assert.rejects(() => t.inventory.returnPurchase(t.buy.invoice.id, [{ line: r.rows[0].line, qty: 3000 }], 'credit')); // 72 حبة والموجود 48
    // تعديل فاتورة البيع القديمة بلا تغيير: لا يتغير المخزون. ثم إلغاؤها: ترجع كرتونة = 24 حبة
    const pv = await t.sales.voidPreview(t.sale.invoice.id);
    const edited = await t.sales.checkout({ ...cartFromInvoice(pv.invoice, pv.lines), replaces: t.sale.invoice.id, payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 4800 }] });
    assert.equal(await stock(t, t.id), 48000);
    await t.sales.voidInvoice(edited.invoice.id);
    assert.equal(await stock(t, t.id), 72000);
    assert.equal((await t.db.stock.get(t.id)).avgCost, 100);
  });
}

test('link piece to carton: voiding the old purchase empties the stock; a sale return brings back 24 pieces', async () => {
  const t = await linked();
  const ret = await t.sales.returnable(t.sale.invoice.id);
  await t.sales.processReturn(t.sale.invoice.id, [{ line: ret.lines[0], qty: 1000 }], 'cash');
  assert.equal(await stock(t, t.id), 120000);
  await t.inventory.voidPurchase(t.buy.invoice.id, 'خطأ');
  assert.equal(await stock(t, t.id), 0);
  assert.equal((await t.db.supplier_entries.toArray()).reduce((x, e) => x + e.amount, 0), 0);
});

test('link piece to carton: warehouse stock is converted too, and its old purchase can be voided', async () => {
  const t = await linked({ warehouse: true });
  const w = async () => t.db.wh_stock.get([t.wh.id, t.id]);
  assert.deepEqual([(await w()).qty, (await w()).avgCost], [120000, 100]);
  await t.inventory.voidPurchase(t.buy.invoice.id, 'خطأ');
  assert.equal((await w()).qty, 0);
});

test('link piece to carton: with no stock the average drops to the piece, and the books see no gain or loss', async () => {
  const t = await device();
  const { product } = await t.products.save({ name: 'بسكوت', barcode: '6251111000001', sell_price: 4800, cost_price: 2400 }, { qty: 5000 });
  const before = balances((await t.accounting.books()).entries);
  await t.products.linkPiece({ cartonId: product.id, pieceBarcode: '6251111000099', count: 24000 });
  const after = balances((await t.accounting.books()).entries);
  for (const k of ['capital', 'stock_diff', 'inventory']) assert.equal(after.get(k) || 0, before.get(k) || 0, k);

  const e = await device();
  e.cashMethod = await e.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product: p } = await e.products.save({ name: 'شاي', barcode: '6251111000002', sell_price: 4800, cost_price: 2400 }, { qty: 1000 });
  await sell(e, p, 1000, { payments: [{ kind: 'cash', method_id: e.cashMethod.id, amount: 4800 }] });
  await e.products.linkPiece({ cartonId: p.id, pieceBarcode: '6251111000098', count: 24000 });
  const s = await e.db.stock.get(p.id);
  assert.deepEqual([s.qty, s.avgCost], [0, 100]);
  assert.equal(stockValue(s.qty, s.avgCost), 0);
});

test('link piece to carton: an old sale of the merged duplicate returns to the product that absorbed it', async () => {
  const t = await device();
  t.cashMethod = await t.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product: carton } = await t.products.save({ name: 'بسكوت', barcode: '6251111000001', sell_price: 4800, cost_price: 2400 }, { qty: 1000 });
  const { product: piece } = await t.products.save({ name: 'بسكوت حبة', barcode: '6251111000099', sell_price: 200, cost_price: 100 }, { qty: 10000 });
  const sale = await sell(t, piece, 3000, { payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 600 }] });
  await new Promise((r) => setTimeout(r, 3));
  await t.products.linkPiece({ cartonId: carton.id, pieceId: piece.id, count: 24000 });
  assert.equal(await stock(t, carton.id), 31000);
  await t.sales.voidInvoice(sale.invoice.id);
  assert.equal(await stock(t, carton.id), 34000);
  assert.equal(await stock(t, piece.id), 0);
});

test('link events: a late-entered backdated invoice is already in pieces; an old link with no stock is found by its pack', () => {
  const audit = [{ action: 'link_piece', entity_id: 'c', created_at: '2026-12-10T10:00:00.000Z', data: { factor: 24000, piece: null } }];
  const line = { product_id: 'c', unit_factor: 1000, qty: 1000, created_at: '2026-12-01T10:00:00.000Z' };
  const ev = linkEvents({ audit });
  assert.equal(rescaleLines([line], ev)[0].unit_factor, 24000);
  assert.equal(rescaleLines([line], ev, { enteredAt: '2026-12-15T10:00:00.000Z' })[0].unit_factor, 1000);
  assert.equal(rescaleLines([{ ...line, created_at: '2026-12-11T10:00:00.000Z' }], ev)[0].unit_factor, 1000);
  const old = linkEvents({ prices: [{ product_id: 'c', reason: 'link', created_at: '2026-12-10T10:00:00.000Z' }], packs: [{ product_id: 'c', factor: 12000, created_at: '2026-12-10T10:00:00.002Z' }] });
  assert.equal(rescaleLines([line], old)[0].unit_factor, 12000);
  // صنف أُدخل بالكرتونة من البداية: عبوته أقدم من الربط، ومخزونه بالحبة أصلًا
  assert.deepEqual(linkEvents({ prices: [{ product_id: 'c', reason: 'link', created_at: '2026-12-10T10:00:00.000Z' }], packs: [{ product_id: 'c', factor: 12000, created_at: '2026-11-01T10:00:00.002Z' }] }), []);
  // ملاحظة كتبها التاجر بيده على تعديل كمية ليست ربطًا
  assert.deepEqual(linkEvents({ movements: [{ product_id: 'c', type: 'adjustment', qty: 48000, note: '2 كرتونة × 24 حبة', created_at: '2026-12-10T10:00:00.000Z' }] }), []);
});
