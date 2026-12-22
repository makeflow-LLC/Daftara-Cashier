// إلغاء فاتورة الشراء: الفاتورة المحفوظة لا تُعدَّل؛ الخطأ الكامل يُلغى (بسبب) ثم يُدخل من جديد.
// لا شيء يُمحى: حركات عكسية، ومتوسط التكلفة يعود كما كان، والدفاتر والكشوف والدرج تبقى متطابقة.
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
import { createExpenseRepo } from '../src/features/expenses/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { makeLine } from '../src/domain/cart.js';
import { purchaseLine, purchaseVoidProblem, buildPurchaseVoid } from '../src/domain/inventory.js';
import { makeClock } from '../src/domain/merge.js';
import { stockValue, foldProduct, PURCHASE_VOID } from '../src/domain/stock.js';
import { balances, trialBalance, DRAWER } from '../src/domain/accounting.js';
import { buildReport } from '../src/domain/reports.js';
import { uuid } from '../src/core/ids.js';

let n = 0;
async function setup() {
  const db = createDb(Dexie, `pvoid-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const settings = {};
  const getSettings = () => settings;
  const saveSettings = async (patch) => { Object.assign(settings, patch); };
  const cashMethod = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const inventory = createInventoryRepo(deps);
  const customers = createCustomerRepo(deps);
  return {
    db, store, clock, cashMethod, inventory, customers,
    products: createProductRepo(deps), sales: createSaleRepo(deps),
    cash: createCashRepo({ ...deps, getSettings }), expenses: createExpenseRepo(deps),
    accounting: createAccountingRepo({ ...deps, getSettings, saveSettings, inventory, customers }),
  };
}
const sellCash = async (t, product, qty = 1000) => {
  const s = await t.db.stock.get(product.id);
  const line = makeLine(product, { qty, avgCost: s ? s.avgCost : null });
  return t.sales.checkout({ lines: [line], payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: Math.round((line.unit_price * qty) / 1000) }] });
};
const bal = (b, key) => balances(b.entries).get(key) || 0;
function assertBalanced(b) {
  for (const e of b.entries) {
    const d = e.lines.reduce((a, l) => a + l.debit, 0), c = e.lines.reduce((a, l) => a + l.credit, 0);
    assert.equal(d, c, `entry ${e.id} (${e.memo}) is not balanced`);
  }
  const tb = trialBalance(b.entries, b.chart);
  assert.equal(tb.totals.debit, tb.totals.credit);
}

test('stock: a purchase-void movement takes its goods out and puts the average cost back', () => {
  const at = (i) => `2026-01-0${i}T00:00:00.000Z`;
  const mv = [
    { id: '1', created_at: at(1), type: 'purchase', qty: 10000, unit_cost: 500 },
    { id: '2', created_at: at(2), type: 'purchase', qty: 10000, unit_cost: 700 }, // سعر خطأ
  ];
  assert.deepEqual(foldProduct(mv), { qty: 20000, avgCost: 600 });
  const undo = { id: '3', created_at: at(3), type: 'purchase_return', qty: -10000, unit_cost: 700, ref_type: PURCHASE_VOID };
  assert.deepEqual(foldProduct([...mv, undo]), { qty: 10000, avgCost: 500 });
  // المرتجع العادي لا يغيّر المتوسط
  assert.deepEqual(foldProduct([...mv, { ...undo, ref_type: 'invoice' }]), { qty: 10000, avgCost: 600 });
  // خروج كل المخزون: المتوسط يبقى (لا قسمة على صفر)
  assert.deepEqual(foldProduct([mv[0], { ...undo, qty: -10000, unit_cost: 500 }]), { qty: 0, avgCost: 500 });
});

test('purchase void problems: only a live purchase, no returns, and its goods still in stock', () => {
  const inv = { id: 'i', type: 'purchase', status: 'final', number: 'A-P0001' };
  const lines = [{ product_id: 'p', name: 'أرز', qty: 5000, unit_factor: 1000 }];
  assert.equal(purchaseVoidProblem(null), 'الفاتورة غير موجودة');
  assert.match(purchaseVoidProblem({ ...inv, type: 'sale' }), /الشراء فقط/);
  assert.match(purchaseVoidProblem({ ...inv, status: 'void' }), /ملغاة من قبل/);
  assert.match(purchaseVoidProblem(inv, lines, [{ id: 'r' }]), /مرتجع للتاجر/);
  assert.match(purchaseVoidProblem(inv, lines, [], () => 4000), /«أرز»: بِيع منه/);
  assert.equal(purchaseVoidProblem(inv, lines, [], () => 5000), null);
  // كرتونة من 12: تحتاج 12 قطعة
  assert.match(purchaseVoidProblem(inv, [{ ...lines[0], qty: 1000, unit_factor: 12000 }], [], () => 11000), /بِيع منه/);
  const v = buildPurchaseVoid({ invoice: inv, lines: [{ ...lines[0], unit_cost: 900 }], payments: [], entries: [] }, { newId: uuid, now: 'x' });
  assert.deepEqual(v.movements.map((m) => [m.type, m.qty, m.unit_cost, m.ref_type, m.ref_id]), [['purchase_return', -5000, 900, PURCHASE_VOID, 'i']]);
});

test('void a credit purchase: goods out, cost back, the debt goes, books still match every screen', async () => {
  const t = await setup();
  const { product: rice } = await t.products.save({ name: 'أرز', sell_price: 1200, cost_price: 900 });
  const supplier = await t.inventory.saveSupplier({ name: 'أبو خالد' });
  await t.inventory.savePurchase({ lines: [purchaseLine(rice, { qty: 10000, unitCost: 800 })], supplierId: supplier.id, paid: 'credit' });
  // سعر خطأ (1000 بدل 800): المتوسط صار 900 والدين 18000
  const wrong = await t.inventory.savePurchase({ lines: [purchaseLine(rice, { qty: 10000, unitCost: 1000 })], supplierId: supplier.id, paid: 'credit' });
  assert.equal((await t.db.stock.get(rice.id)).avgCost, 900);
  assert.equal((await t.products.get(rice.id)).cost_price, 900);
  assert.equal((await t.inventory.supplier(supplier.id)).balance, 18000);
  await sellCash(t, rice, 3000); // بقي 17 — يكفي لإخراج 10

  const pv = await t.inventory.purchaseVoidPreview(wrong.invoice.id);
  assert.deepEqual([pv.problem, pv.debt, pv.refund], [null, 10000, 0]);
  await assert.rejects(t.inventory.voidPurchase(wrong.invoice.id, '  '), /سبب/);
  const r = await t.inventory.voidPurchase(wrong.invoice.id, 'السعر خطأ');
  assert.equal(r.invoice.status, 'void');
  assert.deepEqual([r.debt, r.refund], [10000, 0]);
  // المتوسط كأن الفاتورة الخطأ لم تدخل: 800 (الطرح من المتوسط كان يعطي 757، وقد يبقيه خاطئًا تمامًا إن بيع أكثر).
  // الثلاث المبيعة حُسبت بـ 900 ولا يُعاد حسابها؛ الفرق 3.00 يظهر في «مطابقة قيمة البضاعة»
  assert.deepEqual(await t.db.stock.get(rice.id).then((s) => [s.qty, s.avgCost]), [7000, 800]);
  assert.equal((await t.products.get(rice.id)).cost_price, 800);
  // كشف التاجر: الفاتورة الملغاة ظاهرة بعلامة ولا تدخل الرصيد
  const s = await t.inventory.supplier(supplier.id);
  assert.equal(s.balance, 8000);
  assert.ok(s.entries.some((e) => e.invoice_id === wrong.invoice.id && e.cancelled));
  // لا تُلغى مرتين، ولا يُعاد منها
  await assert.rejects(t.inventory.voidPurchase(wrong.invoice.id, 'مرة ثانية'), /ملغاة من قبل/);
  assert.ok(!(await t.inventory.recentPurchases()).some((i) => i.id === wrong.invoice.id));
  // السجل: من ألغى ولماذا
  const info = await t.sales.voidInfo(wrong.invoice.id);
  assert.equal(info.action, 'purchase_void');
  assert.equal(info.data.reason, 'السعر خطأ');
  // الدفاتر متوازنة وتطابق كشف التاجر وقيمة المخزون
  const b = await t.accounting.books();
  assertBalanced(b);
  assert.ok(!b.entries.some((e) => e.lines.some((l) => l.account === 'suspense')));
  assert.equal(-bal(b, 'ap'), 8000);
  const stock = (await t.inventory.productsWithStock()).reduce((a, p) => a + stockValue(p.qty, p.avg_cost), 0);
  assert.equal(bal(b, 'inventory'), stock);
  assert.equal(bal(b, DRAWER), (await t.cash.summary()).expectedCash);
  // التقرير: المشتريات بلا الملغاة
  const report = buildReport({
    invoices: await t.db.invoices.toArray(), lines: await t.db.invoice_lines.toArray(), payments: await t.db.payments.toArray(),
    products: await t.db.products.toArray(), from: '2000-01-01T00:00:00.000Z', to: '2100-01-01T00:00:00.000Z',
  });
  assert.equal(report.purchasesTotal, 8000);
});

test('void a cash purchase: the cash comes back to the drawer; blocked once its goods were sold or returned', async () => {
  const t = await setup();
  const { product: oil } = await t.products.save({ name: 'زيت', sell_price: 2500, cost_price: 2000 });
  const supplier = await t.inventory.saveSupplier({ name: 'أبو سامي' });
  const before = (await t.cash.summary()).expectedCash;
  const buy = await t.inventory.savePurchase({ lines: [purchaseLine(oil, { qty: 4000, unitCost: 2000 })], supplierId: supplier.id, paid: 'cash' });
  assert.equal((await t.cash.summary()).expectedCash, before - 8000);
  const r = await t.inventory.voidPurchase(buy.invoice.id, 'التاجر خطأ');
  assert.deepEqual([r.refund, r.debt], [8000, 0]);
  assert.equal((await t.cash.summary()).expectedCash, before);
  assert.equal((await t.inventory.supplier(supplier.id)).balance, 0);
  assert.equal((await t.db.stock.get(oil.id)).qty, 0);
  const b = await t.accounting.books();
  assertBalanced(b);
  assert.equal(bal(b, DRAWER), (await t.cash.summary()).expectedCash);

  // بيع منها: الموجود لا يكفي ← الإلغاء ممنوع، والمرتجع للموجود متاح
  const sold = await t.inventory.savePurchase({ lines: [purchaseLine(oil, { qty: 2000, unitCost: 2000 })], paid: 'cash' });
  await sellCash(t, oil, 1000);
  assert.match((await t.inventory.purchaseVoidPreview(sold.invoice.id)).problem, /بِيع منه/);
  await assert.rejects(t.inventory.voidPurchase(sold.invoice.id, 'خطأ'), /بِيع منه/);
  // أُعيد منها جزء: الإلغاء ممنوع
  const more = await t.inventory.savePurchase({ lines: [purchaseLine(oil, { qty: 3000, unitCost: 2000 })], supplierId: supplier.id, paid: 'credit' });
  const rr = await t.inventory.purchaseReturnable(more.invoice.id);
  await t.inventory.returnPurchase(more.invoice.id, [{ line: rr.rows[0].line, qty: 1000 }], 'credit');
  assert.match((await t.inventory.purchaseVoidPreview(more.invoice.id)).problem, /مرتجع للتاجر/);
  // فاتورة بيع لا تُلغى من هنا
  const sale = await sellCash(t, oil, 1000);
  assert.match((await t.inventory.purchaseVoidPreview(sale.invoice.id)).problem, /الشراء فقط/);
});

test('void a purchase into a warehouse: its goods leave that warehouse, not the shop', async () => {
  const t = await setup();
  const { product: sugar } = await t.products.save({ name: 'سكر', sell_price: 600, cost_price: 400 });
  const wh = await t.inventory.saveWarehouse({ name: 'المخزن' });
  await t.inventory.savePurchase({ lines: [purchaseLine(sugar, { qty: 5000, unitCost: 400 })], paid: 'cash' });
  const buy = await t.inventory.savePurchase({ lines: [purchaseLine(sugar, { qty: 8000, unitCost: 450 })], paid: 'cash', branchId: wh.id });
  await t.inventory.voidPurchase(buy.invoice.id, 'دخلت المخزن خطأ');
  assert.equal((await t.db.stock.get(sugar.id)).qty, 5000);
  assert.equal((await t.db.wh_stock.get([wh.id, sugar.id])).qty, 0);
});
