// الشراء بالفيزا أو التحويل (لا يمس الدرج)، والتنبيه إلى زبون أو تاجر مسجّل من قبل.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { purchaseLine } from '../src/domain/inventory.js';
import { makeClock } from '../src/domain/merge.js';
import { balances, DRAWER } from '../src/domain/accounting.js';
import { receiptModel } from '../src/domain/invoice.js';
import { withCard } from '../src/domain/features.js';
import { findSame, sameText } from '../src/domain/same.js';
import { uuid } from '../src/core/ids.js';

let n = 0;
async function setup(shopId = uuid()) {
  const db = createDb(Dexie, `card-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const settings = {};
  await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', active: true, sort: 0 });
  const bank = await store.put('payment_methods', { name: 'تحويل بنكي', kind: 'transfer', active: true, sort: 1 });
  const inventory = createInventoryRepo(deps), customers = createCustomerRepo(deps);
  return {
    db, store, bank, inventory, customers, products: createProductRepo(deps), sales: createSaleRepo(deps),
    cash: createCashRepo({ ...deps, getSettings: () => settings }),
    accounting: createAccountingRepo({ ...deps, getSettings: () => settings, saveSettings: async (p) => Object.assign(settings, p), inventory, customers }),
  };
}
const card = async (t) => (await t.inventory.payChoices((await t.sales.paymentMethods()).filter((m) => m.kind === 'transfer'))).find((m) => m.card);
const bal = async (t, key) => { t.accounting.invalidate(); return balances((await t.accounting.books()).entries).get(key) || 0; };

test('withCard: always one card, an existing or switched-off one before a new one', () => {
  const bank = { id: 'b', name: 'بنك', kind: 'transfer' };
  assert.deepEqual(withCard([bank]).map((m) => m.name), ['بنك', 'فيزا']);
  const mine = { id: 'v', name: 'بطاقة ماستركارد', kind: 'transfer' };
  assert.deepEqual(withCard([bank, mine]), [bank, mine]);
  assert.equal(withCard([bank], [bank, { ...mine, active: false }])[1].id, 'v');
  assert.equal(withCard([bank], [bank, { ...mine, deleted: true }])[1].id, null);
});

test('buy with a card: goods in, drawer untouched, nothing owed, and the card method is added once and stays off the sale screen', async () => {
  const t = await setup();
  const { product } = await t.products.save({ name: 'دخان', sell_price: 3000, cost_price: 2500 });
  const s = await t.inventory.saveSupplier({ name: 'أبو خالد' });
  const before = (await t.cash.summary()).expectedCash;
  const buy = await t.inventory.savePurchase({ lines: [purchaseLine(product, { qty: 10000, unitCost: 2500 })], supplierId: s.id, paid: 'transfer', method: await card(t) });
  await t.inventory.savePurchase({ lines: [purchaseLine(product, { qty: 2000, unitCost: 2500 })], paid: 'transfer', method: await card(t) });
  const visa = (await t.db.payment_methods.toArray()).filter((m) => m.name === 'فيزا');
  assert.equal(visa.length, 1);
  assert.equal((await t.sales.paymentMethods()).some((m) => m.name === 'فيزا'), false);
  assert.equal((await t.accounting.moneyChoices()).some((m) => m.id === visa[0].id), true);
  assert.equal((await t.cash.summary()).expectedCash, before);
  assert.equal(await bal(t, DRAWER), before);
  assert.equal(await bal(t, `method:${visa[0].id}`), -30000);
  assert.equal((await t.inventory.supplier(s.id)).balance, 0);
  assert.equal(buy.invoice.paid, 25000);
  const payments = await t.db.payments.where('invoice_id').equals(buy.invoice.id).toArray();
  assert.deepEqual(payments.map((p) => [p.method_kind, p.method_id, p.cash_session_id]), [['transfer', visa[0].id, null]]);
  const m = receiptModel({ invoice: buy.invoice, lines: [], payments, methodNames: new Map([[visa[0].id, 'فيزا']]) });
  assert.ok(m.totals.some((x) => x.label === 'فيزا'));

  // مرتجع: يرجع إلى الفيزا أو نقدًا حسب الاختيار
  const r = await t.inventory.purchaseReturnable(buy.invoice.id);
  assert.equal(r.paidBy, visa[0].id);
  const back = await t.inventory.returnPurchase(buy.invoice.id, [{ line: r.rows[0].line, qty: 4000 }], 'transfer');
  assert.deepEqual([back.back, back.cash, back.credit], [10000, 0, 0]);
  assert.equal((await t.cash.summary()).expectedCash, before);
  assert.equal(await bal(t, `method:${visa[0].id}`), -20000);
});

test('void a card purchase: the money goes back to the card, not the drawer', async () => {
  const t = await setup();
  const { product } = await t.products.save({ name: 'دخان', sell_price: 3000, cost_price: 2500 });
  const buy = await t.inventory.savePurchase({ lines: [purchaseLine(product, { qty: 1000, unitCost: 2500 })], paid: 'transfer', method: t.bank });
  const pv = await t.inventory.purchaseVoidPreview(buy.invoice.id);
  assert.deepEqual([pv.refund, pv.other, pv.methodId], [0, 2500, t.bank.id]);
  const before = (await t.cash.summary()).expectedCash;
  await t.inventory.voidPurchase(buy.invoice.id, 'خطأ');
  assert.equal((await t.cash.summary()).expectedCash, before);
  assert.equal(await bal(t, `method:${t.bank.id}`), 0);
});

test('two devices that add the card before syncing write the same method; a transfer needs a method; a supplier can be paid by card', async () => {
  const shop = uuid();
  const ids = [];
  for (const t of [await setup(shop), await setup(shop)]) {
    const s = await t.inventory.saveSupplier({ name: 'النور', opening: 5000 });
    await t.inventory.paySupplier(s.id, 2000, { method: await card(t) });
    assert.equal((await t.inventory.supplier(s.id)).balance, 3000);
    ids.push((await t.db.payment_methods.toArray()).find((m) => m.name === 'فيزا').id);
    const { product } = await t.products.save({ name: 'أرز', sell_price: 900, cost_price: 500 });
    await assert.rejects(t.inventory.savePurchase({ lines: [purchaseLine(product)], paid: 'transfer' }), /من أين دفعت/);
  }
  assert.equal(ids[0], ids[1]);
});

test('same person: name in any spelling, phone in any format, the closest match first', () => {
  const list = [{ id: '1', name: 'أبو أحمد', phone: '0599111222' }, { id: '2', name: 'فاطمة', phone: null }, { id: '3', name: 'سامي', phone: '0598000111', deleted: true }];
  assert.deepEqual([findSame(list, { name: ' ابو  احمد ' })?.by, findSame(list, { name: 'فاطمه' })?.row.id], ['name', '2']);
  assert.equal(findSame(list, { name: 'غيره', phone: '+970 599 111 222' }).by, 'phone');
  assert.equal(findSame(list, { name: 'أبو أحمد', phone: '٠٥٩٩١١١٢٢٢' }).by, 'both');
  assert.equal(findSame(list, { name: 'فاطمة', phone: '0599111222' }).row.id, '1'); // الجوال أدلّ من الاسم
  assert.equal(findSame(list, { name: 'سامي' }), null);
  assert.equal(findSame(list, { name: 'أبو أحمد' }, '1'), null);
  assert.equal(findSame(list, { name: 'أبو أحمد العلي' }), null);
  assert.equal(findSame(list, {}), null);
  assert.match(sameText(findSame(list, { name: 'فاطمة' })), /«فاطمة» مسجّل عندك بنفس الاسم/);
});

test('the repos look among live people only', async () => {
  const t = await setup();
  const c = await t.customers.create({ name: 'أبو علي', phone: '0599333444' });
  await t.inventory.saveSupplier({ name: 'الجنيدي' });
  assert.equal((await t.customers.same({ name: 'ابو علي' })).row.id, c.id);
  assert.equal(await t.customers.same({ name: 'ابو علي' }, c.id), null);
  assert.equal((await t.inventory.sameSupplier({ name: 'الجنيدي' })).by, 'name');
  assert.equal(await t.inventory.sameSupplier({ name: 'أبو علي' }), null);
});

test('another way typed while paying: saved once under its name, offered next time, off the sale screen', async () => {
  const t = await setup();
  const { product } = await t.products.save({ name: 'دخان', sell_price: 3000, cost_price: 2500 });
  const ways = async () => (await t.inventory.payChoices((await t.sales.paymentMethods()).filter((m) => m.kind === 'transfer'))).map((m) => m.name);
  const buy = (name) => t.inventory.savePurchase({ lines: [purchaseLine(product, { qty: 1000, unitCost: 2500 })], paid: 'transfer', method: { id: null, add: true, name, kind: 'transfer' } });
  const before = (await t.cash.summary()).expectedCash;
  await buy('  بطاقه  الشركة ');
  await buy('بطاقة الشركه');
  await buy('بنك القدس');
  await buy('تحويل بنكي'); // مسجّلة من قبل: هي نفسها
  const all = await t.db.payment_methods.toArray();
  assert.equal(all.length, 4);
  assert.equal((await ways()).filter((x) => x === 'بنك القدس').length, 1);
  assert.equal((await t.sales.paymentMethods()).some((m) => m.name === 'بنك القدس'), false);
  assert.equal((await t.accounting.moneyChoices()).some((m) => m.name === 'بنك القدس'), true);
  assert.equal((await t.cash.summary()).expectedCash, before);
  await assert.rejects(buy('   '), /اكتب اسم/);
  // طريقة أوقفها صاحب المحل بنفسه لا تعود إلى القائمة
  await t.store.patch('payment_methods', t.bank.id, { active: false });
  assert.equal((await ways()).includes('تحويل بنكي'), false);
});
