// التكلفة بأجزاء الأغورة، والفاتورة المعدَّلة على جهازين، واقتران تصحيح الدفعات في ملخص الصندوق.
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
import { makeLine, buildSale } from '../src/domain/cart.js';
import { purchaseLine, buildPurchase, stockWorth } from '../src/domain/inventory.js';
import { packEntry } from '../src/domain/product.js';
import { productInBase } from '../src/domain/currency.js';
import { rowsToItems, guessMapping, ITEM_FIELDS, planItems } from '../src/domain/migrate.js';
import { dropCancelled } from '../src/domain/cash.js';
import { doubleEdits, invoiceArrived } from '../src/domain/invoice.js';
import { balances, incomeStatement } from '../src/domain/accounting.js';
import { linkPlan } from '../src/domain/link.js';
import { fineCost, costFields, costValue, foldProduct, applyMovement, stockCost, REVALUE_NOTE } from '../src/domain/stock.js';
import { restoreBackup, exportBackup } from '../src/core/backup.js';
import { uuid } from '../src/core/ids.js';
import { makeClock } from '../src/domain/merge.js';

let n = 0;
async function device({ shopId = uuid(), server = null, prefix = 'A' } = {}) {
  const db = createDb(Dexie, `cost-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix, userId: null, deviceName: prefix };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const inventory = createInventoryRepo(deps), customers = createCustomerRepo(deps);
  const t = { db, store, ctx, clock, inventory, customers, products: createProductRepo(deps), sales: createSaleRepo(deps), cash: createCashRepo(deps),
    accounting: createAccountingRepo({ ...deps, inventory, customers }) };
  t.books = async () => { t.accounting.invalidate(); return t.accounting.books(); };
  t.stock = (id) => db.stock.get(id);
  t.item = async (id) => (await t.products.list()).find((p) => p.id === id);
  if (server) {
    const session = { current: null };
    const api = server.api(session);
    let engine;
    t.restart = () => { engine = createSyncEngine({ db, api, getContext: () => ctx, emit: () => {} }); };
    t.restart();
    t.sync = async () => {
      if (!session.current) await api.auth.signInAnonymously();
      server.members.get(shopId)?.add(session.current.user_id);
      const r = await engine.run();
      assert.ok(!r.error, String(r.error));
      assert.equal(await db.outbox.count(), 0);
    };
  } else t.cashMethod = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  return t;
}
async function pair(server = createFakeServer()) {
  const a = await device({ server });
  const b = await device({ server, shopId: a.ctx.shopId, prefix: 'B' });
  await a.store.put('shops', { id: a.ctx.shopId, name: 'بقالة', shop_type: 'grocery' });
  a.cashMethod = b.cashMethod = await a.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  return { a, b, both: async () => { await a.sync(); await b.sync(); await a.sync(); } };
}
const cashNet = async (t) => (await t.db.payments.toArray()).filter((p) => p.method_kind === 'cash').reduce((x, p) => x + (p.direction === 'in' ? p.amount : -p.amount), 0);
const paid = (t, amount) => [{ kind: 'cash', method_id: t.cashMethod.id, amount }];
/** علبة 144 حبة بخمسة شواكل. */
const box = (t, qty = 1000) => {
  const r = packEntry({ name: 'علبة', count: 144000, sell: 1000, cost: 500, qty, makeId: uuid });
  return t.products.save({ name: 'علكة', sell_price: r.sell, cost_price: r.cost, cost_milli: r.costFine }, { qty: r.qty, packs: r.packs });
};

// ---------- التكلفة بأجزاء الأغورة ----------
test('fine cost: trusted only while it rounds to the whole cost next to it', () => {
  assert.equal(fineCost(3, 3472), 3472);
  assert.equal(fineCost(3), 3000);
  assert.equal(fineCost(5, 3472), 5000, 'an older device changed the whole cost: the stale fraction is ignored');
  assert.equal(fineCost(0, 300), 300, 'less than half an agora is still a known cost');
  assert.equal(fineCost(null, null), 0);
  assert.deepEqual(costFields(3472), { unit_cost: 3, cost_milli: 3472 });
  assert.deepEqual(costFields(4000), { unit_cost: 4, cost_milli: null });
  assert.equal(costValue(144000, 3472), 500);
  // أرقام أكبر من العدد الصحيح الآمن: تُحسب بالأغورة ولا تتوقف
  assert.equal(costValue(1e9, 1e8), 1e11);
  assert.ok(Number.isSafeInteger(applyMovement({ qty: 1e8, avgCost: 1e6 }, { type: 'purchase', qty: 1e6, unit_cost: 1e6 }).avgCost));
});

test('a box of 144 for 5.00 is worth 5.00 on the shelf, in the books, and on the card', async () => {
  const t = await device();
  const { product } = await box(t);
  const p = await t.item(product.id);
  assert.deepEqual([p.qty, p.avg_cost, p.avg_fine], [144000, 3, 3472]);
  assert.equal(stockCost(p), 500);
  assert.equal(stockWorth([p]).cost, 500);
  assert.equal(balances((await t.books()).entries).get('inventory'), 500);
  // بيع العلبة كاملة: تكلفتها خمسة، وبيع الحبات العشر 35 أغورة لا 30
  const full = await t.products.get(product.id);
  const line = makeLine(full, { pack: full.units[0], avgCost: 3, avgFine: 3472 });
  assert.equal(line.unit_cost, 500);
  assert.equal(makeLine(full, { qty: 10000, avgCost: 3, avgFine: 3472 }).cost_milli, 3472);
  const sale = await t.sales.checkout({ lines: [makeLine(full, { qty: 10000, avgCost: 3, avgFine: 3472 })], payments: paid(t, 70) });
  assert.equal(sale.invoice.cost_total, 35);
  await t.sales.voidInvoice(sale.invoice.id);
  assert.equal(stockCost(await t.item(product.id)), 500);
});

test('buying the box and buying it again keeps the fraction; an older app reads whole agorot', async () => {
  const t = await device();
  const { product } = await box(t);
  const pack = (await t.products.get(product.id)).units[0];
  const buy = await t.inventory.savePurchase({ lines: [purchaseLine(product, { pack, qty: 3000, unitCost: 700 })], paid: 'cash' });
  const p = await t.item(product.id);
  assert.equal(stockCost(p), 2600); // 5 + 3×7
  assert.deepEqual([p.cost_price, p.cost_milli], [5, 4514]);
  const m = (await t.db.movements.toArray()).find((x) => x.type === 'purchase');
  assert.deepEqual([m.unit_cost, m.cost_milli], [5, 4861]);
  assert.equal(foldProduct((await t.db.movements.toArray()).map(({ cost_milli, ...x }) => x)).avgCost, 5);
  await t.inventory.voidPurchase(buy.invoice.id, 'خطأ');
  assert.equal(stockCost(await t.item(product.id)), 500);
});

test('tax-inclusive purchase: the net cost of a cheap piece is not rounded piece by piece', () => {
  const r = buildPurchase({ lines: [purchaseLine({ id: 'p', name: 'x', unit: 'piece', cost_price: 0 }, { qty: 100000, unitCost: 5 })], tax: { rate: 1600, mode: 'inclusive' } },
    { newId: uuid, now: '2026-12-22T10:00:00.000Z', prefix: 'A', seq: 1 });
  assert.equal(r.invoice.subtotal, 431);
  assert.equal(costValue(100000, fineCost(r.movements[0].unit_cost, r.movements[0].cost_milli)), 431);
});

test('the fraction reaches the other device and survives a backup; a cost typed by hand replaces it', async () => {
  const { a, b, both } = await pair();
  const { product } = await box(a);
  await both();
  for (const t of [a, b]) assert.equal(stockCost(await t.item(product.id)), 500);
  assert.deepEqual(await a.stock(product.id), await b.stock(product.id));
  await a.db.meta.put({ key: 'shopId', value: a.ctx.shopId });
  const file = JSON.parse(JSON.stringify(await exportBackup(a.db)));
  await restoreBackup(a.db, file);
  assert.equal(stockCost(await a.item(product.id)), 500);
  // تصحيح التكلفة من البطاقة: 3.472 ← 3.5 (كلتاهما تُقرَّبان إلى رقمين متجاورين) ثم 3 تمامًا
  await b.products.save({ ...(await b.db.products.get(product.id)), cost_price: 4, cost_milli: 3500 });
  assert.equal(stockCost(await b.item(product.id)), 504);
  await b.products.save({ ...(await b.db.products.get(product.id)), cost_price: 3, cost_milli: null });
  assert.equal(stockCost(await b.item(product.id)), 432);
  assert.equal((await b.stock(product.id)).avgFine, undefined);
});

test('a server without the new column still takes everything; the product fraction arrives after the update', async () => {
  const server = createFakeServer();
  let old = true;
  server.reject = (name, r) => (old && 'cost_milli' in r ? { code: 'PGRST204', message: `Could not find the 'cost_milli' column of '${name}' in the schema cache` } : false);
  const { a, b, both } = await pair(server);
  const { product } = await box(a);
  await both();
  assert.equal((await b.stock(product.id)).avgCost, 3);
  assert.equal(stockCost(await a.item(product.id)), 500, 'the device that wrote it keeps the exact cost');
  assert.deepEqual([(await b.db.products.get(product.id)).cost_price, (await b.db.products.get(product.id)).cost_milli ?? null], [3, null]);
  // شُغّل setup.sql، وفُتح التطبيق من جديد
  old = false;
  a.restart(); b.restart();
  await both(); await both();
  assert.equal((await b.db.products.get(product.id)).cost_milli, 3472);
});

test('linking a piece to its carton, transfers, counts and foreign prices keep the fraction', async () => {
  const plan = linkPlan({ carton: { id: 'c', name: 'علكة', unit: 'piece', cost_price: 500, sell_price: 1000 }, cartonStock: { qty: 2000, avgCost: 500 }, count: 144000, makeId: uuid });
  assert.equal(plan.product.cost_milli, 3472);
  const s = foldProduct(plan.movements.map((m, i) => ({ ...m, id: String(i), created_at: String(i) })), { qty: 2000, avgCost: 500 });
  assert.equal(costValue(s.qty, fineCost(s.avgCost, s.avgFine)), 1000);
  const r = productInBase({ id: 'u', name: 'x', currency: 'USD', sell_price: 10, cost_price: 3, cost_milli: 3472 }, { base: 'ILS', rates: { USD: 37000 } }).product;
  assert.equal(r.cost_price, Math.round(fineCost(r.cost_price, r.cost_milli) / 1000));

  const t = await device();
  const { product } = await box(t);
  const wh = await t.inventory.saveWarehouse({ name: 'المخزن' });
  await t.inventory.transfer({ to: wh.id, lines: [{ product_id: product.id, name: 'علكة', qty: 144000 }] });
  assert.equal((await t.inventory.warehouses())[0].value, 500);
  await t.inventory.transfer({ from: wh.id, lines: [{ product_id: product.id, name: 'علكة', qty: 144000 }] });
  const c = await t.inventory.applyCount([{ product_id: product.id, name: 'علكة', recorded: 144000, actual: 0, unit_cost: 3 }]);
  assert.equal(c.diffValue, -500);
  assert.equal(balances((await t.books()).entries).get('stock_diff'), 500);
});

test('import: a cost of 0.0347 is kept, and importing the same file again changes nothing', () => {
  const headers = ['الاسم', 'سعر البيع', 'سعر التكلفة', 'الكمية'];
  const { items } = rowsToItems([['علكة', '0.10', '0.0347', '144'], ['سكر', '5', '4', '10']], guessMapping(headers, ITEM_FIELDS));
  assert.deepEqual([items[0].cost_price, items[0].cost_milli, items[1].cost_price, items[1].cost_milli], [3, 3470, 400, undefined]);
  const have = items.map((x, i) => ({ id: String(i), barcode: null, ...x }));
  assert.equal(planItems(items, have, { hasQty: true }).change.length, 0);
  assert.deepEqual(planItems(items, [{ ...have[0], cost_milli: null }, have[1]], {}).change[0].set, { cost_price: 3, cost_milli: 3470 });
});

// ---------- إعادة تقييم التكلفة في الدفاتر ----------
test('changing the cost of a product in stock books only the difference, not a loss of the whole stock', async () => {
  const t = await device();
  const { product } = await t.products.save({ name: 'سكر', sell_price: 1000, cost_price: 600 }, { qty: 100000 });
  await t.products.save({ ...(await t.db.products.get(product.id)), cost_price: 700 });
  let bal = balances((await t.books()).entries);
  assert.deepEqual([bal.get('inventory'), bal.get('capital'), bal.get('stock_diff')], [70000, -60000, -10000]);
  // ما كُتب قبل هذا الإصدار: حركة الخروج بلا تكلفة
  await t.db.movements.filter((m) => m.note === REVALUE_NOTE && m.qty < 0).modify({ unit_cost: null });
  const b = await t.books();
  bal = balances(b.entries);
  assert.deepEqual([bal.get('inventory'), bal.get('capital'), bal.get('stock_diff')], [70000, -60000, -10000]);
  assert.equal(incomeStatement(b.entries, b.chart).net, 10000);
  assert.equal(b.entries.filter((e) => e.id === 'stock:revalue').length, 0, 'no leftover to reconcile');
});

test('writing a cost for a product that had none is opening stock, not profit', async () => {
  const t = await device();
  const { product } = await t.products.save({ name: 'سكر', sell_price: 1000, cost_price: 0 }, { qty: 100000 });
  await t.products.save({ ...(await t.db.products.get(product.id)), cost_price: 600 });
  const check = async () => {
    const b = await t.books(), bal = balances(b.entries);
    assert.deepEqual([bal.get('inventory'), bal.get('capital'), incomeStatement(b.entries, b.chart).net], [60000, -60000, 0]);
  };
  await check();
  await t.db.movements.filter((m) => m.note === REVALUE_NOTE && m.qty < 0).modify({ unit_cost: null });
  await check();
});

// ---------- الفاتورة نفسها عُدّلت على جهازين ----------
test('the same invoice edited on two offline devices: the last edit stands on both, goods and cash count once', async () => {
  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const c = await a.customers.create({ name: 'أم أحمد' });
  const sell = (t, qty, extra) => t.sales.checkout({ lines: [makeLine(product, { qty })], ...extra });
  const sale = await sell(a, 2000, { payments: paid(a, 2000) });
  await both();
  const first = await sell(a, 3000, { replaces: sale.invoice.id, payments: paid(a, 3000) });
  await new Promise((r) => setTimeout(r, 5));
  await sell(b, 4000, { replaces: sale.invoice.id, customerId: c.id, payments: [...paid(b, 1000), { kind: 'credit', amount: 3000 }] });
  await both();
  // الجهازان يحسمانها قبل أن يتزامنا ثانية، ثم مرة أخرى بلا أثر
  assert.deepEqual([await a.sales.settleDoubleEdits(), await b.sales.settleDoubleEdits()], [[sale.invoice.number], [sale.invoice.number]]);
  await both();
  assert.deepEqual([await a.sales.settleDoubleEdits(), await b.sales.settleDoubleEdits()], [[], []]);
  for (const t of [a, b]) {
    const live = (await t.db.invoices.toArray()).filter((i) => i.type === 'sale' && i.status === 'final');
    assert.deepEqual([live.length, live[0].total, live[0].number], [1, 4000, sale.invoice.number]);
    assert.equal((await t.stock(product.id)).qty, 6000);
    assert.equal(await cashNet(t), 1000);
    assert.equal(await t.customers.balance(c.id), 3000);
    assert.equal((await t.db.audit_log.toArray()).filter((x) => x.action === 'invoice_duplicate').length, 1);
    assert.equal((await t.sales.voidInfo(first.invoice.id)).action, 'invoice_duplicate');
    const bal = balances((await t.books()).entries);
    assert.deepEqual([bal.get('sales'), bal.get('suspense') || 0], [-4000, 0]);
  }
});

test('double edit: an edit of an edit is the same sale; what is incomplete or already returned is left alone', async () => {
  const inv = (id, original, status = 'final') => ({ id, type: 'sale', status, original_invoice_id: original });
  assert.deepEqual(doubleEdits([inv('a', null, 'void'), inv('b', 'a', 'void'), inv('c', 'b'), inv('d', 'a')]).map((g) => g.map((i) => i.id)), [['c', 'd']]);
  assert.deepEqual(doubleEdits([inv('a', null, 'void'), inv('b', 'a'), inv('x', null), inv('y', 'z')]), []);
  const r = buildSale({ lines: [makeLine({ id: 'p', name: 'x', unit: 'piece', sell_price: 1000, cost_price: 1 }, {})], customerId: 'c', payments: [{ kind: 'cash', amount: 400 }, { kind: 'credit', amount: 600 }] },
    { newId: uuid, now: '2026-12-22T10:00:00.000Z', prefix: 'A', seq: 1 });
  const d = { invoice: r.invoice, lines: r.lines, payments: r.payments, entries: r.customerEntries };
  assert.ok(invoiceArrived(d));
  for (const part of ['lines', 'payments', 'entries']) assert.ok(!invoiceArrived({ ...d, [part]: [] }), part);

  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const sell = (t, qty, extra) => t.sales.checkout({ lines: [makeLine(product, { qty })], payments: paid(t, qty), ...extra });
  const sale = await sell(a, 2000);
  await both();
  const mine = await sell(a, 3000, { replaces: sale.invoice.id });
  await a.sales.processReturn(mine.invoice.id, [{ line: (await a.sales.invoice(mine.invoice.id)).lines[0], qty: 1000 }], 'cash');
  await sell(b, 4000, { replaces: sale.invoice.id });
  await both();
  assert.deepEqual(await a.sales.settleDoubleEdits(), []);
});

// ---------- اقتران تصحيح الدفعة بأصلها ----------
test("correcting last week's payment does not hide the same amount paid today", async () => {
  const t = await device();
  const c = await t.customers.create({ name: 'أم أحمد' });
  await t.customers.recordPayment(c.id, 5000, t.cashMethod);
  const old = (await t.db.customer_entries.toArray())[0];
  const week = new Date(Date.now() - 7 * 86400000).toISOString();
  await t.db.payments.update(old.payment_id, { created_at: week });
  await t.db.customer_entries.update(old.id, { created_at: week });
  await t.customers.recordPayment(c.id, 5000, t.cashMethod);
  await t.customers.voidEntry(await t.db.customer_entries.get(old.id));
  let s = await t.cash.summary();
  assert.deepEqual([s.cashIn, s.cashOut, s.cancelled, s.expectedCash], [5000, 5000, 0, 0]);
  // وتصحيح دفعة اليوم نفسها يُسقطهما معًا
  const today = (await t.db.customer_entries.toArray()).find((e) => e.type === 'payment' && e.id !== old.id && !String(e.note || '').startsWith('void:'));
  await t.customers.voidEntry(today);
  s = await t.cash.summary();
  assert.deepEqual([s.cashIn, s.cashOut, s.cancelled, s.expectedCash], [0, 5000, 5000, -5000]);
  // بلا معرفة الأصل يبقى الاقتران بالمبلغ كما كان
  const rows = [{ id: 'p', direction: 'in', amount: 10, created_at: '1' }, { id: 'r', direction: 'out', amount: 10, note: 'تصحيح دفعة', created_at: '2' }];
  assert.equal(dropCancelled(rows).cancelled, 10);
  assert.equal(dropCancelled(rows, new Map([['r', 'other']])).cancelled, 0);
});
