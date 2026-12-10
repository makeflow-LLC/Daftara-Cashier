import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { makeLine, backdateAt, buildSale, buildVoid } from '../src/domain/cart.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';

// ---------- backdateAt ----------
test('backdateAt: a past day keeps the time of entry; today, the future and bad input are refused', () => {
  const now = new Date(2026, 11, 10, 14, 35, 20);
  const r = backdateAt('2026-03-14', now);
  const d = new Date(r.at);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()], [2026, 2, 14, 14, 35]);
  assert.ok(backdateAt('2026-12-09', now).at);
  assert.match(backdateAt('2026-12-10', now).error, /قبل اليوم/);
  assert.match(backdateAt('2027-01-01', now).error, /قبل اليوم/);
  assert.match(backdateAt('', now).error, /اختر/);
  assert.match(backdateAt('2026-02-30', now).error, /غير صحيح/);
  assert.match(backdateAt('1999-12-31', now).error, /قديم جدًا/);
});

// ---------- pure: buildSale / buildVoid with env.at ----------
let k = 0;
const env = (extra = {}) => ({ newId: () => `id${++k}`, now: '2026-12-10T10:00:00.000Z', prefix: 'A', seq: 3, currency: 'ILS', cashSessionId: 's1', ...extra });
const line = { product_id: 'p1', unit_id: null, name: 'دفتر', unit: 'قطعة', factor: 1000, qty: 2000, unit_price: 500, unit_cost: 300, discount: 0 };

test('buildSale with at: every record carries the old date, no stock movement, cash outside the drawer session', () => {
  const at = '2026-03-14T09:00:00.000Z';
  const r = buildSale({ lines: [line], customerId: 'c1', payments: [{ kind: 'cash', amount: 400 }, { kind: 'credit', amount: 600 }] }, env({ at }));
  assert.equal(r.invoice.created_at, at);
  assert.ok(r.lines.every((l) => l.created_at === at));
  assert.ok(r.payments.every((p) => p.created_at === at && p.cash_session_id === null));
  assert.equal(r.customerEntries[0].created_at, at);
  assert.equal(r.customerEntries[0].amount, 600);
  assert.deepEqual(r.movements, []);
  // بلا at: كما كان
  const today = buildSale({ lines: [line], payments: [{ kind: 'cash', amount: 1000 }] }, env());
  assert.equal(today.movements.length, 1);
  assert.equal(today.payments[0].cash_session_id, 's1');
});

test('buildVoid with at: reversals on the invoice date, no stock coming back', () => {
  const at = '2026-03-14T09:00:00.000Z';
  const r = buildSale({ lines: [line], customerId: 'c1', payments: [{ kind: 'cash', amount: 400 }, { kind: 'credit', amount: 600 }] }, env({ at }));
  const v = buildVoid({ invoice: r.invoice, lines: r.lines, payments: r.payments, entries: r.customerEntries }, env({ at }));
  assert.deepEqual(v.movements, []);
  assert.ok(v.payments.every((p) => p.created_at === at && p.cash_session_id === null));
  assert.equal(v.customerEntries[0].created_at, at);
  assert.equal(v.credit, 600);
});

// ---------- repo ----------
let n = 0;
async function setup() {
  const db = createDb(Dexie, `backdate-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'B' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const products = createProductRepo(deps);
  const sales = createSaleRepo(deps);
  const customers = createCustomerRepo(deps);
  const cash = createCashRepo(deps);
  await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product } = await products.save({ name: 'قلم', sell_price: 500, cost_price: 300 }, { qty: 20000 });
  return { db, sales, customers, cash, product: await products.get(product.id) };
}
const daysAgo = (d) => { const x = new Date(); x.setDate(x.getDate() - d); return x.toISOString(); };

test('old invoice: in the customer statement on its date, not in today\'s drawer, stock untouched', async () => {
  const { db, sales, customers, cash, product } = await setup();
  const c = await customers.create({ name: 'مدرسة النور' });
  const at = daysAgo(40);
  const r = await sales.checkout({ lines: [makeLine(product, { qty: 3000 })], customerId: c.id, payments: [{ kind: 'cash', amount: 500 }, { kind: 'credit', amount: 1000 }], at });
  assert.equal(r.invoice.created_at, at);
  assert.equal(r.invoice.number, 'B-0001');
  assert.equal(await customers.balance(c.id), 1000);
  const entry = (await db.customer_entries.toArray()).find((e) => e.invoice_id === r.invoice.id);
  assert.equal(entry.created_at, at);
  assert.equal((await db.stock.get(product.id)).qty, 20000);
  assert.equal((await cash.summary()).expectedCash, 0);
  const b = await sales.backdated(r.invoice.id);
  assert.equal(b.at, at);
  assert.ok(b.entered > at);
  // فاتورة اليوم بعدها: رقمها التالي، وتنقص المخزون وتدخل الدرج كالمعتاد
  const t = await sales.checkout({ lines: [makeLine(product)], payments: [{ kind: 'cash', amount: 500 }] });
  assert.equal(t.invoice.number, 'B-0002');
  assert.equal(await sales.backdated(t.invoice.id), null);
  assert.equal((await db.stock.get(product.id)).qty, 19000);
  assert.equal((await cash.summary()).expectedCash, 500);
});

test('old invoice: a date today or later is refused and nothing is saved', async () => {
  const { db, sales, product } = await setup();
  await assert.rejects(sales.checkout({ lines: [makeLine(product)], payments: [{ kind: 'cash', amount: 500 }], at: new Date().toISOString() }), /قبل اليوم/);
  assert.equal(await db.invoices.count(), 0);
});

test('old invoice: voiding or editing it keeps its date, the drawer and the stock', async () => {
  const { db, sales, customers, cash, product } = await setup();
  const c = await customers.create({ name: 'أبو سامي' });
  const at = daysAgo(10);
  const r = await sales.checkout({ lines: [makeLine(product, { qty: 2000 })], customerId: c.id, payments: [{ kind: 'credit', amount: 1000 }], at });
  // تعديل: كمية أكثر، يبقى بتاريخه وبلا مخزون
  const e = await sales.checkout({ replaces: r.invoice.id, lines: [makeLine(product, { qty: 3000 })], customerId: c.id, payments: [{ kind: 'credit', amount: 1500 }] });
  assert.equal(e.invoice.number, r.invoice.number);
  assert.equal(e.invoice.created_at, at);
  assert.equal(await customers.balance(c.id), 1500);
  assert.equal((await db.stock.get(product.id)).qty, 20000);
  assert.ok(await sales.backdated(e.invoice.id));
  assert.ok((await db.customer_entries.toArray()).every((x) => x.created_at === at));
  // إلغاء: الدين ينزل، والمخزون والدرج كما هما
  const cashSale = await sales.checkout({ lines: [makeLine(product)], payments: [{ kind: 'cash', amount: 500 }], at });
  await sales.voidInvoice(cashSale.invoice.id);
  await sales.voidInvoice(e.invoice.id);
  assert.equal(await customers.balance(c.id), 0);
  assert.equal((await db.stock.get(product.id)).qty, 20000);
  assert.equal((await cash.summary()).expectedCash, 0);
  const info = await sales.voidInfo(e.invoice.id);
  assert.equal(info.action, 'invoice_void');
});

test('returning goods from an old invoice today brings them into stock and pays from today\'s drawer', async () => {
  const { db, sales, cash, product } = await setup();
  const r = await sales.checkout({ lines: [makeLine(product, { qty: 2000 })], payments: [{ kind: 'cash', amount: 1000 }], at: daysAgo(5) });
  const ret = await sales.returnable(r.invoice.id);
  await sales.processReturn(r.invoice.id, [{ line: ret.lines[0], qty: 1000 }], 'cash');
  assert.equal((await db.stock.get(product.id)).qty, 21000);
  assert.equal((await cash.summary()).expectedCash, -500);
});
