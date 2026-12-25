// ما بيع بلا تكلفة: لا يُحسب ثمنه كله ربحًا (شكوى زبون: باع بـ 2500 فظهر ربحه 700 لأن الدجاج كُتب بيده بلا تكلفة).
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCustomLine, makeLine, cartTotals, CUSTOM_NAME } from '../src/domain/cart.js';
import { costBook, costKey, withItemCost, typedEntry, bookCost, lineNets, missingCosts, cartProfit, ITEM_COSTS_MAX, COST_DAYS_MAX } from '../src/domain/costing.js';
import { dailyRows, dailyChanges } from '../src/domain/today.js';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { buildReport } from '../src/domain/reports.js';

const AT = '2026-12-24T10:00:00.000Z';
const line = (o) => ({ id: o.id || o.name, invoice_id: 'a', product_id: null, unit_factor: 1000, qty: 1000, unit_price: o.total, unit_cost: 0, ...o });
const sale = (total, o = {}) => ({ id: 'a', type: 'sale', status: 'final', total, subtotal: total, discount: 0, tax: 0, cost_total: 0, fee_total: 0, paid: total, currency: 'ILS', created_at: AT, ...o });
const one = (invoice, lines, rest = {}) => missingCosts({ invoices: [invoice], lines, ...rest }).byInvoice.get('a');
const report = (invoices, lines, o = {}) => buildReport({ invoices, lines, payments: [], products: [], from: '2026', to: '2027', ...o });

test('the customer case: chicken typed by hand is not all profit, and its cost fixes past sales', () => {
  // 2500 مبيعات: 1800 أصناف مسجّلة ربحها 200، و700 دجاج كُتب بيده
  const lines = [line({ name: 'بقالة', product_id: 'p', total: 180000, unit_cost: 160000 }), line({ name: 'دجاجة', total: 70000, unit_price: 1750, qty: 40000 })];
  const inv = sale(250000, { cost_total: 160000 });
  const products = [{ id: 'p', name: 'بقالة', cost_price: 160000, currency: 'ILS' }];
  const before = report([inv], lines, { products });
  assert.deepEqual([before.profit, before.uncosted], [20000, 70000]);
  assert.deepEqual(before.uncostedItems.map((x) => [x.name, x.qty, x.amount]), [['دجاجة', 40000, 70000]]);
  const book = costBook({ itemCosts: withItemCost({}, { name: 'دجاجة' }, { c: 1500 }) });
  const after = report([inv], lines, { products, book });
  assert.deepEqual([after.profit, after.uncosted], [30000, 0]);
});

test('the cost comes from the product card, then what the owner set, else it stays out of the profit', () => {
  const l = line({ name: 'رز', product_id: 'p', total: 2400, unit_factor: 6000 });
  const card = { id: 'p', name: 'رز', cost_price: 300, currency: 'ILS' };
  assert.deepEqual(one(sale(2400), [l], { products: [card] }), { cost: 1800, unknown: 0 });
  assert.deepEqual(one(sale(2400), [l], { products: [{ ...card, currency: 'USD' }] }), { cost: 2400, unknown: 2400 }, 'card in another currency');
  const book = costBook({ itemCosts: withItemCost({}, l, { c: 350 }) });
  assert.deepEqual(one(sale(2400), [l], { products: [{ ...card, cost_price: 0 }], book }), { cost: 2100, unknown: 0 });
  assert.equal(one(sale(2400), [{ ...l, unit_cost: 1000 }], { products: [card] }), undefined, 'a line with its own cost is left alone');
});

test('a service is all profit, a margin is a share of the price, delivery is a service', () => {
  let itemCosts = withItemCost({}, { name: 'طباعة' }, { m: 10000 });
  itemCosts = withItemCost({ itemCosts }, { name: CUSTOM_NAME }, { m: 2000 });
  const book = costBook({ itemCosts });
  assert.equal(one(sale(500), [line({ name: 'طِباعـة', total: 500 })], { book }), undefined, 'same name with other spelling');
  assert.deepEqual(one(sale(500), [line({ name: CUSTOM_NAME, total: 500 })], { book }), { cost: 400, unknown: 0 });
  assert.equal(one(sale(500), [line({ name: 'توصيل البيرة', total: 500 })]), undefined);
  assert.throws(() => withItemCost({}, { name: CUSTOM_NAME }, { c: 100 }), 'one cost cannot fit many different things');
});

test('discount, tax and returns: an unknown item earns exactly zero', () => {
  const lines = [line({ name: 'أ', total: 700 }), line({ name: 'ب', total: 301 })];
  const disc = sale(901, { subtotal: 1001, discount: 100 });
  assert.equal(lineNets(disc, lines).reduce((a, b) => a + b, 0), 901);
  assert.deepEqual(one(disc, lines), { cost: 901, unknown: 901 });
  const incl = sale(1001, { tax: 138 }), excl = sale(1161, { subtotal: 1001, tax: 160 });
  assert.equal(one(incl, lines).cost, 863);
  assert.equal(one(excl, lines).cost, 1001);
  const back = { ...sale(301), id: 'r', type: 'sale_return' };
  const r = report([sale(1001), back], [...lines, line({ id: 'x', invoice_id: 'r', name: 'ب', total: 301 })]);
  assert.deepEqual([r.profit, r.uncosted, r.uncostedItems.map((x) => x.name)], [0, 700, ['أ']]);
});

test('the cart shows the profit of what has a cost only', () => {
  const lines = [makeLine({ id: 'p', name: 'رز', sell_price: 500, cost_price: 300, unit: 'piece' }, { avgCost: 300 }), makeCustomLine({ name: 'دجاجة', amount: 1800, key: 'k' })];
  assert.deepEqual(cartProfit(lines, cartTotals(lines)), { profit: 200, unknown: 1800 });
  const typed = [lines[0], makeCustomLine({ name: 'دجاجة', amount: 1800, key: 'k', cost: 1500 })];
  assert.deepEqual(cartProfit(typed, cartTotals(typed)), { profit: 500, unknown: 0 });
});

test('a typed cost is remembered by name; the book is bounded and ignores bad entries', () => {
  const book = costBook({ itemCosts: withItemCost({}, { name: 'دجاجة' }, { c: 1500 }) });
  assert.equal(bookCost(book, 'دجاجه', 1800), 1500);
  assert.equal(bookCost(book, 'سمك', 1800), null);
  assert.equal(typedEntry(book, 'دجاجة', 1800, 1500), null, 'nothing new');
  assert.deepEqual(typedEntry(book, 'دجاجة', 1800, 1600), { c: 1600 });
  assert.deepEqual(typedEntry(book, 'طباعة', 500, 0), { m: 10000 });
  assert.equal(typedEntry(book, 'طباعة', 500, null), null, 'blank is unknown, not free');
  assert.equal(costBook({ itemCosts: { 'n:أ': { c: -5 }, 'n:ب': { m: 20000 }, 'n:ج': null, 'n:د': { c: 1.5 } } }).size, 0);
  let itemCosts = {};
  for (let i = 0; i < ITEM_COSTS_MAX + 5; i++) itemCosts = withItemCost({ itemCosts }, { name: `صنف ${i}` }, { c: 100 });
  assert.equal(Object.keys(itemCosts).length, ITEM_COSTS_MAX);
  assert.ok(!(costKey({ name: 'صنف 0' }) in itemCosts) && costKey({ name: `صنف ${ITEM_COSTS_MAX + 4}` }) in itemCosts);
});

test('a cost that changes every day: yesterday keeps its own cost, a correction reaches back', () => {
  const chicken = { name: 'دجاجة' };
  let s = { itemCosts: withItemCost({}, chicken, { c: 1500 }) };
  const step = (c, day) => { s = { itemCosts: withItemCost(s, chicken, { c }, day) }; };
  step(1600, '2026-12-20'); step(1650, '2026-12-20'); step(1400, '2026-12-22'); step(1400, '2026-12-23');
  const book = costBook(s);
  assert.equal(bookCost(book, 'دجاجة', 1800), 1400, 'the newest one is suggested');
  const on = (day) => one(sale(1800, { created_at: new Date(`${day}T12:00:00`).toISOString() }), [line({ name: 'دجاجة', total: 1800 })], { book }).cost;
  assert.deepEqual(['2026-12-01', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-25'].map(on), [1500, 1500, 1650, 1650, 1400, 1400]);
  s = { itemCosts: withItemCost(s, chicken, { c: 1000 }) };
  assert.deepEqual(s.itemCosts[costKey(chicken)], { name: 'دجاجة', c: 1000 }, 'a correction replaces every day');
  for (let i = 0; i < 60; i++) step(1000 + i, `2027-01-${String(i).padStart(3, '0')}`);
  assert.equal(s.itemCosts[costKey(chicken)].h.length, COST_DAYS_MAX);
});

test("today's prices: the list, and only what changed is written", () => {
  const products = [{ id: 'k', name: 'دجاج', unit: 'kg' }, { id: 'p', name: 'قلم', unit: 'piece' }];
  assert.deepEqual(dailyRows({}, products).products.map((p) => p.id), ['k'], 'sold by weight first');
  const settings = { dailyItems: ['p', 'gone'], itemCosts: { 'n:سمك': { name: 'سمك', c: 1200 }, 'n:طباعه': { name: 'طباعة', m: 10000 } } };
  assert.deepEqual(dailyRows(settings, products), { products: [products[1]], hand: [{ name: 'سمك', cost: 1200 }] });
  assert.deepEqual(dailyChanges([
    { id: 'k', wasCost: 1500, wasSell: 1800, cost: 1600, sell: 1800 }, { id: 'p', wasCost: 50, wasSell: 100, cost: null, sell: 100 },
    { name: 'سمك', wasCost: 1200, cost: 1300, sell: null }]), { products: [{ id: 'k', cost: 1600 }], hand: [{ name: 'سمك', cost: 1300 }] });
});

test("today's cost counts for the next sale even when the stock is zero or negative, and past sales keep theirs", async () => {
  const db = createDb(Dexie, `today-${Date.now()}`), ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' }, clock = makeClock();
  const deps = { db, store: createStore({ db, clock, getContext: () => ctx }), getContext: () => ctx, clock };
  const cash = await deps.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const products = createProductRepo(deps), sales = createSaleRepo(deps);
  const { product } = await products.save({ name: 'دجاج', unit: 'kg', sell_price: 1800, cost_price: 1500 }, { qty: 1000 });
  const sell = async () => {
    const s = await db.stock.get(product.id);
    return (await sales.checkout({ lines: [makeLine(await db.products.get(product.id), { avgCost: s.avgCost, avgFine: s.avgFine })], payments: [{ kind: 'cash', method_id: cash.id, amount: 1800 }] })).profit;
  };
  assert.deepEqual([await sell(), await sell()], [300, 300]); // الثاني بلا رصيد
  await products.setToday([{ id: product.id, cost: 1700 }]);
  assert.equal((await db.stock.get(product.id)).qty, -1000, 'the quantity does not move');
  assert.equal(await sell(), 100);
  await products.save({ ...(await db.products.get(product.id)), cost_price: 1300 });
  assert.equal(await sell(), 500, 'the same from the product card');
  assert.equal(await products.soldBare(product.id), false);
  const inv = await db.invoices.toArray();
  assert.equal(report(inv.map((i) => ({ ...i, created_at: AT })), await db.invoice_lines.toArray(), { products: await db.products.toArray() }).profit, 1200);
});
