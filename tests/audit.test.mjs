// تدقيق منطق الأعمال: كل اختبار هنا خلل وُجد بالمراجعة وأُصلح — يبقى هنا كي لا يعود.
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
import { makeLine, addLine, buildSale, returnableLines } from '../src/domain/cart.js';
import { buildPurchase, buildPurchaseReturn, purchaseLine } from '../src/domain/inventory.js';
import { makeClock } from '../src/domain/merge.js';
import { planParties, planItems } from '../src/domain/migrate.js';
import { orderCart } from '../src/domain/orders.js';
import { applyOffers } from '../src/domain/offers.js';
import { redeemPlan } from '../src/domain/loyalty.js';
import { exportBackup } from '../src/core/backup.js';
import { uuid } from '../src/core/ids.js';

let n = 0;
async function setup() {
  const db = createDb(Dexie, `audit-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const cashMethod = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  return { db, store, clock, cashMethod, products: createProductRepo(deps), sales: createSaleRepo(deps), customers: createCustomerRepo(deps), inventory: createInventoryRepo(deps) };
}
const cashOut = async (t) => (await t.db.payments.toArray()).reduce((a, p) => a + (p.method_kind !== 'cash' ? 0 : p.direction === 'out' ? p.amount : -p.amount), 0);

test('returns: the same product on two lines is returned line by line, never more than was paid', async () => {
  const t = await setup();
  const { product: shirt } = await t.products.save({ name: 'قميص', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const { product: jeans } = await t.products.save({ name: 'بنطال', sell_price: 2000, cost_price: 900 }, { qty: 10000 });
  let lines = [];
  lines = addLine(lines, { ...makeLine(shirt), discount: 400 }); // صافيه 6.00
  lines = addLine(lines, makeLine(shirt)); // 10.00
  lines = addLine(lines, makeLine(jeans));
  const sale = await t.sales.checkout({ lines, payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 3600 }] });
  let ret = await t.sales.returnable(sale.invoice.id);
  assert.equal(ret.lines.filter((l) => l.product_id === shirt.id).length, 2);
  const r1 = await t.sales.processReturn(sale.invoice.id, [{ line: ret.lines[1], qty: 1000 }], 'cash');
  assert.equal(r1.total, 1000);
  ret = await t.sales.returnable(sale.invoice.id);
  assert.deepEqual(ret.rows.map((x) => x.returnable), [1000, 0, 1000]);
  await assert.rejects(() => t.sales.processReturn(sale.invoice.id, [{ line: ret.lines[1], qty: 1000 }], 'cash'), /أكبر مما يمكن/);
  const r2 = await t.sales.processReturn(sale.invoice.id, [{ line: ret.lines[0], qty: 1000 }], 'cash');
  assert.equal(r1.total + r2.total, 1600);
  // مرتجع قديم (موضعه ترتيبه بين المختار، لا موضع سطره): يُحسب على أول سطر للصنف كما كان
  const orig = [{ position: 0, product_id: 'a', qty: 1000 }, { position: 1, product_id: 'b', qty: 2000 }];
  assert.deepEqual(returnableLines(orig, [{ position: 0, product_id: 'b', qty: 1000 }]).map((x) => x.returned), [0, 1000]);
});

test('returns: a customer who already paid the invoice debt is refunded in cash by default', async () => {
  const t = await setup();
  const { product } = await t.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const c = await t.customers.create({ name: 'أم أحمد' });
  const sale = await t.sales.checkout({ lines: [makeLine(product, { qty: 2000 })], customerId: c.id, payments: [{ kind: 'credit', amount: 2000 }] });
  assert.equal((await t.sales.returnable(sale.invoice.id)).creditLeft, 2000);
  await t.customers.recordPayment(c.id, 1500, t.cashMethod);
  const ret = await t.sales.returnable(sale.invoice.id);
  assert.equal(ret.creditLeft, 500);
  const r = await t.sales.processReturn(sale.invoice.id, [{ line: ret.lines[0], qty: 2000 }], 'auto');
  assert.deepEqual([r.credit, r.cash], [500, 1500]);
  assert.equal(await t.customers.balance(c.id), 0);
});

test('ledger: an entry cannot be voided twice, and an edited payout cannot exceed what the customer is owed', async () => {
  const t = await setup();
  const c = await t.customers.create({ name: 'سامي' });
  await t.customers.addDebt(c.id, 1000, 'دين');
  await t.customers.recordPayment(c.id, 300, t.cashMethod);
  const pay = (await t.customers.get(c.id)).entries.find((e) => e.type === 'payment');
  const undo = await t.customers.voidEntry(pay);
  await assert.rejects(() => t.customers.voidEntry(pay), (e) => /ملغاة من قبل/.test(e.errors.amount));
  assert.equal(await t.customers.balance(c.id), 1000);
  assert.equal(await cashOut(t), 0);
  await t.customers.voidEntry(undo); // تراجع: الدفعة قائمة من جديد
  assert.equal(await t.customers.balance(c.id), 700);
  await assert.rejects(() => t.customers.voidEntry(undo), (e) => /ملغاة من قبل/.test(e.errors.amount));

  const d = await t.customers.create({ name: 'خالد' });
  await t.customers.recordPayment(d.id, 100, t.cashMethod); // له عندنا 100
  await t.customers.payOut(d.id, 50, t.cashMethod);
  const payout = (await t.customers.get(d.id)).entries.find((e) => e.amount === 50);
  await assert.rejects(() => t.customers.editEntry(payout, 400), (e) => /أكبر من رصيده/.test(e.errors.amount));
  await t.customers.editEntry(payout, 100);
  assert.equal(await t.customers.balance(d.id), 0);

  const s = await t.inventory.saveSupplier({ name: 'أبو خالد', opening: 1000 });
  const sp = await t.inventory.paySupplier(s.id, 300);
  await t.inventory.voidSupplierEntry(sp);
  await assert.rejects(() => t.inventory.voidSupplierEntry(sp), /ملغاة من قبل/);
});

test('import: a file with no balance column or an empty quantity cell changes nothing that exists', () => {
  const existing = [{ id: '1', ref: null, name: 'شركة النور', phone: null, balance: 50000, touched: false }];
  const list = [{ ref: null, name: 'شركة النور', phone: '0599111222', balance: 0 }];
  assert.deepEqual(planParties(list, existing, { hasBalance: false }).change, [{ id: '1', party: list[0], diff: 0, phone: '0599111222' }]);
  assert.equal(planParties(list, existing).change[0].diff, -50000); // ملف فيه عمود الرصيد وقيمته صفر: يُصفَّر كما كان
  const prod = [{ id: 'p', name: 'أرز', barcode: null, sell_price: 500, cost_price: 300, qty: 4500, touched: false }];
  const item = { name: 'أرز', barcode: null, sell_price: 600, cost_price: 300, qty: 0 };
  assert.equal(planItems([{ ...item, qtyBlank: true }], prod, { hasQty: true }).change[0].qtyDiff, 0);
  assert.equal(planItems([item], prod, { hasQty: true }).change[0].qtyDiff, -4500);
});

test('purchases: tax-inclusive line totals add up to the invoice net, so a half return credits half', () => {
  let i = 0;
  const env = { newId: () => `id${++i}`, now: '2026-12-21T10:00:00.000Z', prefix: 'A', seq: 1 };
  const line = { product_id: 'p', unit_id: null, name: 'علكة', unit: 'piece', factor: 1000, qty: 1000000, unit_cost: 10 };
  const p = buildPurchase({ lines: [line, { ...line, product_id: 'q', qty: 3000, unit_cost: 333 }], supplierId: 's', paid: 'credit', tax: { rate: 1600, mode: 'inclusive' } }, env);
  assert.equal(p.lines.reduce((a, l) => a + l.total, 0), p.invoice.subtotal);
  const one = buildPurchase({ lines: [line], supplierId: 's', paid: 'credit', tax: { rate: 1600, mode: 'inclusive' } }, env);
  const half = buildPurchaseReturn(one.invoice, one.lines, [{ line: one.lines[0], qty: 500000 }], 'credit', { ...env, seq: 2 });
  assert.ok(Math.abs(half.total - 5000) <= 1, `half return credits ${half.total}`);
});

test('sale: agreed prices take no shop-wide offer, and a corrupt line is refused', () => {
  const cart = orderCart({ id: 'o1', number: 'A-D0001', title: 'كعكة', total: 10000 });
  const offer = { id: 'x', name: 'خصم', type: 'percent', percent: 1000, target: { kind: 'all' }, active: true };
  assert.equal(applyOffers(cart.lines, [offer], { today: '2026-12-21' }).saved, 0);
  assert.equal(applyOffers([{ ...cart.lines[0], key: 'p:' }], [offer], { today: '2026-12-21' }).saved, 1000); // العرض نفسه يعمل على سطر عادي
  let i = 0;
  const env = { newId: () => `id${++i}`, now: '2026-12-21T10:00:00.000Z', prefix: 'A', seq: 1 };
  const line = { key: 'k', product_id: 'p', unit_id: null, name: 'x', unit: 'piece', factor: 1000, qty: 1000, unit_price: 1000, unit_cost: 500, discount: 0 };
  for (const bad of [{ qty: -1000 }, { qty: 0 }, { unit_price: -5 }, { discount: -100 }]) {
    assert.throws(() => buildSale({ lines: [{ ...line, ...bad }], payments: [{ kind: 'cash', amount: 1000 }] }, env), /غير صحيح/);
  }
  assert.throws(() => buildSale({ lines: [line], discount: { type: 'amount', value: 10.5 }, payments: [{ kind: 'cash', amount: 1000 }] }, env));
  assert.equal(buildSale({ lines: [line], payments: [{ kind: 'cash', amount: 1000 }] }, env).invoice.total, 1000);
});

test('loyalty and backup: worthless points are not burned; every number counter is backed up', async () => {
  const line = { key: 'k', product_id: 'p', name: 'x', unit: 'piece', factor: 1000, qty: 1000, unit_price: 1000, unit_cost: 500, discount: 0 };
  assert.equal(redeemPlan([line], null, 19, { per: 100, worth: 5 }).points, 0);
  assert.ok(redeemPlan([line], null, 200, { per: 100, worth: 5 }).value > 0);
  const t = await setup();
  for (const k of ['seq:sale', 'seq:order', 'seq:quote', 'seq:installment']) await t.db.meta.put({ key: k, value: 7 });
  await t.db.meta.put({ key: 'shopId', value: 's' });
  const b = await exportBackup(t.db);
  assert.deepEqual(['seq:sale', 'seq:order', 'seq:quote', 'seq:installment'].map((k) => b.meta[k]), [7, 7, 7, 7]);
});

test('reports and drawer: items add up to the report, credit sales are net of voids, ties never change the expected cash', async () => {
  const { buildReport } = await import('../src/domain/reports.js');
  const { sessionSummary } = await import('../src/domain/cash.js');
  const at = '2026-12-21T10:00:00.000Z';
  const inv = { id: 'i', type: 'sale', status: 'final', created_at: at, subtotal: 10000, discount: 2000, total: 8000, tax: 0, cost_total: 6000, fee_total: 0 };
  const ret = { id: 'r', type: 'sale_return', status: 'final', created_at: at, subtotal: 5000, discount: 0, total: 5000, tax: 0, cost_total: 3000, fee_total: 0 };
  const L = (invoice_id, product_id, total, cost) => ({ invoice_id, product_id, name: product_id, qty: 1000, unit_factor: 1000, unit_price: total, total, unit_cost: cost });
  const products = [{ id: 'a', name: 'a', unit: 'piece', category_id: 'c1', cost_price: 3000 }, { id: 'b', name: 'b', unit: 'piece', category_id: 'c1', cost_price: 3000 }, { id: 'z', name: 'z', unit: 'piece', category_id: 'c2', cost_price: 3000 }];
  const r = buildReport({ invoices: [inv, ret], lines: [L('i', 'a', 5000, 3000), L('i', 'b', 5000, 3000), L('r', 'z', 5000, 3000)], payments: [], products, categories: [{ id: 'c1', name: 'بقالة' }, { id: 'c2', name: 'منظفات' }], from: '2026-12-21T00:00:00.000Z', to: '2026-12-22T00:00:00.000Z' });
  assert.equal(r.best.reduce((a, x) => a + x.amount, 0), 8000);
  assert.equal(r.best.reduce((a, x) => a + x.profit, 0), 2000);
  const cats = Object.fromEntries(r.byCategory.map((c) => [c.name, [c.amount, c.profit]]));
  assert.deepEqual(cats, { 'بقالة': [8000, 2000], 'منظفات': [-5000, -2000] });

  const P = (method_kind, direction, amount, x = {}) => ({ method_kind, direction, amount, created_at: at, ...x });
  assert.equal(sessionSummary({ payments: [P('credit', 'in', 10000, { invoice_id: 'v' }), P('credit', 'out', 10000, { invoice_id: 'v', note: 'إلغاء A-1' }), P('credit', 'in', 8000)] }).credit, 8000);
  // تراجع عن تصحيح + تصحيح + دفعة حقيقية في اللحظة نفسها: المتوقع لا يتغير
  const tie = sessionSummary({ payments: [P('cash', 'in', 100, { customer_id: 'c', note: 'تصحيح دفعة' }), P('cash', 'out', 100, { customer_id: 'c', note: 'تصحيح دفعة' }), P('cash', 'in', 100, { customer_id: 'c' })] });
  assert.equal(tie.expectedCash, 100);
});
