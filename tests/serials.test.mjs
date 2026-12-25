// أرقام الأجهزة (IMEI): المنطق، ومساره في البيع والمرتجع والشراء والإلغاء، وجهازا كاشير باعا القطعة نفسها بلا إنترنت.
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
import { createSerialRepo } from '../src/features/serials/repo.js';
import { createSyncEngine } from '../src/sync/engine.js';
import { createFakeServer } from './helpers/fake-server.mjs';
import { makeLine, addLine, cartFromInvoice } from '../src/domain/cart.js';
import { purchaseLine } from '../src/domain/inventory.js';
import { receiptModel, filterInvoices } from '../src/domain/invoice.js';
import { findAll } from '../src/domain/find.js';
import { FEATURES, SHOP_TYPES } from '../src/domain/features.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { balances, balanceSheet, incomeStatement } from '../src/domain/accounting.js';
import { stockCost } from '../src/domain/stock.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import {
  normalizeSerial, validImei, checkSerial, warrantyEnd, warrantyLeft, serialsOf, serialsLine, foldUnit, serialLine, serialLinesProblem,
} from '../src/domain/serials.js';

const A = '490154203237518', B = '356938035643809', C = '352099001761481';

test('serials: cleaning what is typed or scanned, and the IMEI check digit', () => {
  assert.equal(normalizeSerial(' ٤٩٠١٥٤٢٠٣٢٣٧٥١٨ '), A);
  assert.equal(normalizeSerial('49-015420-323751-8'), A);
  assert.equal(normalizeSerial('IMEI: 490154203237518'), A);
  assert.equal(normalizeSerial('490154203237518/02'), A);
  assert.equal(normalizeSerial('sn-ab12c'), 'SN-AB12C');
  assert.ok(validImei(A) && validImei(B) && validImei(C));
  assert.ok(checkSerial('490154203237519').warning && !checkSerial('490154203237519').error, 'a warning only');
  assert.ok(checkSerial('12').error && checkSerial('').error && checkSerial('جوال1').error);
});

test('serials: warranty end keeps the end of the month', () => {
  assert.equal(warrantyEnd(new Date(2026, 0, 31, 12).toISOString(), 1), '2026-02-28');
  assert.equal(warrantyEnd(new Date(2026, 11, 25, 12).toISOString(), 12), '2027-12-25');
  assert.equal(warrantyEnd(new Date().toISOString(), 0), null);
  assert.equal(warrantyLeft('2026-02-28', '2026-02-27'), 1);
  assert.equal(warrantyLeft(null, '2026-02-27'), null);
});

test('serials: printed line and what may not be saved', () => {
  assert.match(serialsLine([{ n: A, n2: B, w: '2027-01-02' }]), /IMEI: 490154203237518 ، 356938035643809 — الضمان حتى 02\/01\/2027/);
  assert.match(serialsLine([{ n: A }, { n: B }]), /أرقام الأجهزة/);
  assert.equal(serialsOf([{ name: 'x' }]), null);
  const l = (n, extra = {}) => ({ name: 'جوال', qty: 1000, serial: { n }, ...extra });
  assert.equal(serialLinesProblem([l(A), l(B)]), null);
  assert.ok(serialLinesProblem([l(A), l(A)]));
  assert.ok(serialLinesProblem([l(A), l(B, { serial: { n: B, n2: A } })]), 'second number counts too');
  assert.ok(serialLinesProblem([l(A, { qty: 2000 })]));
  assert.ok(serialLinesProblem([{ name: 'x', qty: 1000, serials: [{ n: A }, { n: B }] }]));
  assert.ok(FEATURES.serials && SHOP_TYPES.accessories.on.includes('serials') && !SHOP_TYPES.grocery.on.includes('serials'));
});

test('serials: the state of a unit does not depend on the order its rows arrive in', () => {
  const at = (i) => `2026-01-0${i}T00:00:00.000Z`;
  const e = (i, type, x = {}) => ({ id: `e${i}`, product_id: 'p', serial: A, type, created_at: at(i), ...x });
  const rows = [e(1, 'purchase', { invoice_id: 'P1', cost: 100 }), e(2, 'sale', { invoice_id: 'S1' }), e(3, 'sale_return', { invoice_id: 'R1', ref_id: 'S1' }), e(4, 'sale', { invoice_id: 'S2' })];
  for (const list of [rows, [...rows].reverse()]) {
    const u = foldUnit(list);
    assert.equal(u.status, 'sold'); assert.equal(u.sale.invoice_id, 'S2'); assert.equal(u.conflict, false); assert.equal(u.cost, 100);
  }
  assert.equal(foldUnit(rows.slice(0, 3)).status, 'in');
  const twice = foldUnit([rows[0], rows[1], e(4, 'sale', { invoice_id: 'S2' })]);
  assert.equal(twice.conflict, true);
  // إلغاء إحدى الفاتورتين يحل التعارض ويبقى مباعًا
  const fixed = foldUnit([rows[0], rows[1], e(4, 'sale', { invoice_id: 'S2' }), e(5, 'sale_void', { invoice_id: 'S1', ref_id: 'S1' })]);
  assert.equal(fixed.conflict, false); assert.equal(fixed.sale.invoice_id, 'S2');
  assert.equal(foldUnit([rows[0], e(2, 'purchase_void', { invoice_id: 'P1', ref_id: 'P1' })]).status, 'gone');
  // اشتُري من جديد من زبون: بيعه السابق تاريخ
  const again = foldUnit([rows[0], rows[1], e(5, 'purchase', { invoice_id: 'P2', cost: 60 })]);
  assert.equal(again.status, 'in'); assert.equal(again.cost, 60); assert.equal(again.conflict, false);
});

// ---------- على الجهاز ----------
let n = 0;
async function device(server = null, prefix = 'A', shopId = uuid()) {
  const db = createDb(Dexie, `serials-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const serials = createSerialRepo(deps);
  const t = { db, store, clock, serials, products: createProductRepo(deps), customers: createCustomerRepo(deps), sales: createSaleRepo({ ...deps, serials }), inventory: createInventoryRepo({ ...deps, serials }) };
  if (server) {
    const session = { current: null };
    const api = server.api(session);
    const engine = createSyncEngine({ db, api, getContext: () => ctx, emit: () => {} });
    t.engine = { run: async () => {
      if (!session.current) await api.auth.signInAnonymously();
      server.members.get(shopId)?.add(session.current.user_id);
      const r = await engine.run();
      assert.ok(!r.error, String(r.error));
      assert.equal(await db.outbox.count(), 0);
    } };
  }
  const settings = {};
  const cashDeps = { ...deps, getSettings: () => settings, saveSettings: async (x) => { Object.assign(settings, x); } };
  t.accounting = createAccountingRepo({ ...cashDeps, inventory: t.inventory, customers: t.customers });
  return t;
}
const phone = async (t, qty = 0) => (await t.products.save({ name: 'Galaxy A15', sell_price: 60000, cost_price: 50000, track_serial: true, warranty_months: 12 }, { qty })).product;
async function sell(t, p, serial, extra = {}) {
  const s = await t.db.stock.get(p.id);
  const unit = (await t.serials.find(serial, p.id))[0] || { product_id: p.id, serial };
  const line = serialLine(makeLine(p, { avgCost: s ? s.avgCost : null }), unit, { months: p.warranty_months });
  return t.sales.checkout({ lines: [line], payments: [{ kind: 'cash', method_id: null, amount: line.unit_price }], ...extra });
}

test('serials: buy, sell, ask who bought it, return, sell again', async () => {
  const t = await device();
  const p = await phone(t);
  const sup = await t.inventory.saveSupplier({ name: 'تاجر الجوالات' });
  const { invoice: buy } = await t.inventory.savePurchase({ lines: [{ ...purchaseLine(p), qty: 2000, unit_cost: 48000, serials: [{ n: A, n2: C }, { n: B }] }], supplierId: sup.id, paid: 'cash' });
  assert.deepEqual(buy.notes.serials, { 0: [{ n: A, n2: C }, { n: B }] });
  assert.equal((await t.serials.ofProduct(p.id, { only: 'in' })).length, 2);

  const r = await sell(t, p, A, { note: 'سامي عوض', contact: { phone: '0599000000' } });
  const inv = await t.db.invoices.get(r.invoice.id);
  assert.equal(inv.notes.serials[0][0].n, A);
  assert.ok(inv.notes.serials[0][0].w, 'warranty date printed');
  const lines = await t.db.invoice_lines.where('invoice_id').equals(inv.id).toArray();
  assert.match(receiptModel({ invoice: inv, lines }).rows[0].note, new RegExp(`IMEI: ${A}`));

  // لمن بِيع؟ بأي من رقميه
  const u = (await t.serials.find(C))[0];
  assert.equal(u.status, 'sold');
  const card = await t.serials.card(u);
  assert.equal(card.sale.party.name, 'سامي عوض'); assert.equal(card.sale.party.phone, '0599000000');
  assert.equal(card.buy.party.name, 'تاجر الجوالات');
  assert.equal(card.sale.price, 60000); assert.equal(card.sale.profit, 12000);
  assert.deepEqual(await t.serials.find('999999999999'), [], 'not ours');
  await assert.rejects(sell(t, p, A), /بِيع من قبل/);
  assert.equal((await t.db.invoices.toArray()).filter((i) => i.type === 'sale').length, 1, 'nothing half saved');

  // البحث في الفواتير وفي البحث الشامل
  const all = await t.db.invoices.toArray();
  assert.equal(filterInvoices(all, { query: A.slice(-6), type: 'sale' }).length, 1);
  assert.equal(findAll(A, { invoices: all })[0].kind, 'serial');

  const back = await t.sales.returnable(inv.id);
  const ret = await t.sales.processReturn(inv.id, [{ line: back.rows[0].line, qty: 1000 }], 'cash');
  assert.equal((await t.db.invoices.get(ret.invoice.id)).notes.serials[0][0].n, A);
  assert.equal((await t.serials.find(A))[0].status, 'in');
  await sell(t, p, A, { note: 'هدى' });
  assert.equal((await t.serials.card((await t.serials.find(A))[0])).sale.party.name, 'هدى');
  assert.equal((await t.db.stock.get(p.id)).qty, 1000);
});

test('serials: a number never entered before can be sold, voiding and editing free it', async () => {
  const t = await device();
  const p = await phone(t, 3000);
  const r = await sell(t, p, A);
  assert.equal((await t.serials.find(A))[0].status, 'sold');
  // تعديل الفاتورة نفسها: الجهاز نفسه يبقى عليها وضمانه لا يتغير
  const lines = await t.db.invoice_lines.where('invoice_id').equals(r.invoice.id).toArray();
  const cart = cartFromInvoice(r.invoice, lines);
  assert.equal(cart.lines[0].serial.n, A);
  const e = await t.sales.checkout({ lines: cart.lines, payments: [{ kind: 'cash', method_id: null, amount: 60000 }], replaces: r.invoice.id });
  assert.equal(e.invoice.notes.serials[0][0].w, r.invoice.notes.serials[0][0].w);
  let u = (await t.serials.find(A))[0];
  assert.equal(u.sale.invoice_id, e.invoice.id); assert.equal(u.conflict, false);
  await t.sales.voidInvoice(e.invoice.id);
  u = (await t.serials.find(A))[0];
  assert.equal(u.status, 'in');
  // سطران بجهازين لا يندمجان
  const two = addLine([serialLine(makeLine(p), { serial: A })], serialLine(makeLine(p), { serial: B }));
  assert.equal(two.length, 2);
});

test('serials: own price and cost, register, remove, damage, purchase void and return', async () => {
  const t = await device();
  const p = await phone(t, 1000);
  await t.serials.register(p.id, [{ n: 'usedphone1' }]);
  await assert.rejects(t.serials.register(p.id, [{ n: 'USEDPHONE1' }]), /مسجّل/);
  await t.serials.setInfo((await t.serials.find('USEDPHONE1'))[0], { price: 35000, cost: 20000, note: 'مستعمل' });
  const u = (await t.serials.find('USEDPHONE1'))[0];
  assert.equal(u.price, 35000); assert.equal(u.note, 'مستعمل');
  const r = await sell(t, p, 'USEDPHONE1');
  assert.equal(r.invoice.total, 35000);
  assert.equal((await t.serials.card((await t.serials.find('USEDPHONE1'))[0])).sale.profit, 15000);

  const { invoice } = await t.inventory.savePurchase({ lines: [{ ...purchaseLine(p), qty: 3000, unit_cost: 40000, serials: [{ n: A }, { n: B }, { n: C }] }], paid: 'cash' });
  await assert.rejects(t.inventory.savePurchase({ lines: [{ ...purchaseLine(p), qty: 1000, unit_cost: 40000, serials: [{ n: A }] }], paid: 'cash' }), /مسجّل لجهاز في المحل/);
  const { rows } = await t.inventory.purchaseReturnable(invoice.id);
  await assert.rejects(t.inventory.returnPurchase(invoice.id, [{ line: rows[0].line, qty: 1000, serials: ['NOTHERE'] }], 'cash'));
  await t.inventory.returnPurchase(invoice.id, [{ line: rows[0].line, qty: 1000, serials: [B] }], 'cash');
  assert.equal((await t.serials.find(B))[0].reason, 'purchase_return');
  await assert.rejects(sell(t, p, B), /ليس في المحل/);
  await t.inventory.damage(p.id, 1000, 'كسر', await t.serials.find(C));
  assert.equal((await t.serials.find(C))[0].reason, 'damage');
  assert.equal((await t.db.stock.get(p.id)).qty, 1000);
  await t.serials.remove((await t.serials.find(A))[0]);
  assert.equal((await t.serials.find(A))[0].status, 'gone');

  const p2 = await t.inventory.savePurchase({ lines: [{ ...purchaseLine(p), qty: 1000, unit_cost: 40000, serials: [{ n: 'NEWONE77' }] }], paid: 'cash' });
  await sell(t, p, 'NEWONE77');
  await t.inventory.savePurchase({ lines: [{ ...purchaseLine(p), qty: 5000, unit_cost: 40000 }], paid: 'cash' });
  assert.match((await t.inventory.purchaseVoidPreview(p2.invoice.id)).problem, /NEWONE77/);
  const p3 = await t.inventory.savePurchase({ lines: [{ ...purchaseLine(p), qty: 1000, unit_cost: 40000, serials: [{ n: 'WRONG123' }] }], paid: 'cash' });
  await t.inventory.voidPurchase(p3.invoice.id, 'خطأ');
  assert.equal((await t.serials.find('WRONG123'))[0].status, 'gone');
});

test('serials: two offline tills sell the same phone; both sales survive and the clash is reported', async () => {
  const server = createFakeServer();
  const shop = uuid();
  const a = await device(server, 'A', shop), b = await device(server, 'B', shop);
  await a.store.put('shops', { id: shop, name: 'محل' });
  const p = await phone(a, 2000);
  await a.serials.register(p.id, [{ n: A }, { n: B }]);
  await a.engine.run(); await b.engine.run();
  assert.equal((await b.serials.ofProduct(p.id, { only: 'in' })).length, 2);
  await sell(a, p, A, { note: 'سامي' });
  const second = await sell(b, p, A, { note: 'هدى' });
  assert.equal((await a.serials.conflicts()).length, 0);
  for (const t of [a, b, a, b]) await t.engine.run();
  for (const t of [a, b]) {
    const c = await t.serials.conflicts();
    assert.equal(c.length, 1); assert.equal(c[0].sales.length, 2);
  }
  await a.sales.voidInvoice(second.invoice.id);
  for (const t of [a, b]) await t.engine.run();
  for (const t of [a, b]) {
    assert.equal((await t.serials.conflicts()).length, 0);
    assert.equal((await t.serials.card((await t.serials.find(A))[0])).sale.party.name, 'سامي');
  }
});

test('serials: rows that have not arrived yet are read from the invoices', async () => {
  const t = await device();
  const p = await phone(t, 1000);
  const r = await sell(t, p, A, { note: 'سامي' });
  await t.db.serial_entries.clear();
  const u = (await t.serials.find(A))[0];
  assert.equal(u.status, 'sold');
  assert.equal((await t.serials.card(u)).sale.party.name, 'سامي');
  await assert.rejects(sell(t, p, A), /بِيع من قبل/);
  await t.sales.voidInvoice(r.invoice.id);
  assert.equal((await t.serials.find(A)).filter((x) => x.status === 'sold').length, 0);
});

test('serials: selling each phone at its own cost keeps the books right', async () => {
  const t = await device();
  const p = await phone(t);
  const buy = (n, cost) => t.inventory.savePurchase({ lines: [{ ...purchaseLine(p), qty: 1000, unit_cost: cost, serials: [{ n }] }], paid: 'cash' });
  await buy(A, 40000); await buy(B, 60000); // المتوسط 50000
  const check = async () => {
    t.accounting.invalidate();
    const b = await t.accounting.books();
    const bal = balances(b.entries);
    assert.ok(balanceSheet(b.entries, b.chart).balanced);
    assert.equal(bal.get('inventory') || 0, (await t.inventory.productsWithStock()).reduce((a, x) => a + stockCost(x), 0));
    return { net: incomeStatement(b.entries, b.chart).net, diff: bal.get('stock_diff') || 0 };
  };
  const sold = await sell(t, p, A);
  const [line] = await t.db.invoice_lines.where('invoice_id').equals(sold.invoice.id).toArray();
  assert.equal(line.unit_cost, 40000, 'its own cost, not the average');
  await check();
  await sell(t, p, B);
  const end = await check();
  assert.equal(end.net, 20000, '120000 sold - 100000 paid');
  assert.equal(end.diff, 0, 'the temporary difference is gone once both are sold');
});
