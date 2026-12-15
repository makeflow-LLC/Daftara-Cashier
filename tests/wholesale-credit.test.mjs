import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { makeLine } from '../src/domain/cart.js';
import { applyOffers } from '../src/domain/offers.js';
import { validateProduct, validatePack } from '../src/domain/product.js';
import { productInBase } from '../src/domain/currency.js';
import {
  wholesaleOf, hasWholesale, cleanWholesale, repriceLines, wholesaleSaving, isWholesaleCustomer, setWholesaleCustomer,
} from '../src/domain/wholesale.js';
import {
  creditCheck, cleanCreditLimit, AGING_BUCKETS, daysSince, bucketOf, agingOf, agingReport, agingSections,
} from '../src/domain/ledger.js';
import { ROLES, allowed, PERM_KEYS } from '../src/domain/staff.js';
import { FEATURES, SHOP_TYPES } from '../src/domain/features.js';

const milk = { id: 'p1', name: 'حليب', unit: 'piece', sell_price: 500, cost_price: 350, wholesale_price: 420 };
const box = { id: 'u1', name: 'كرتونة', factor: 12000, sell_price: 5500 };

// ---------- سعر الجملة ----------
test('wholesale: price of a piece and a pack', () => {
  assert.equal(wholesaleOf(milk), 420);
  assert.equal(wholesaleOf(milk, box), 5040, 'pack without its own price: piece wholesale × count');
  assert.equal(wholesaleOf(milk, { ...box, wholesale_price: 4800 }), 4800);
  assert.equal(wholesaleOf({ ...milk, wholesale_price: null }), null);
  assert.equal(wholesaleOf({ ...milk, wholesale_price: 0 }), null, 'zero means no wholesale price');
  assert.equal(wholesaleOf({ ...milk, wholesale_price: null }, box), null);
  assert.ok(hasWholesale(milk));
  assert.ok(hasWholesale({ ...milk, wholesale_price: null }, [{ wholesale_price: 10 }]));
  assert.ok(!hasWholesale({ ...milk, wholesale_price: null }, [box]));
});

test('wholesale: field cleaning', () => {
  assert.deepEqual(cleanWholesale(null), { value: null });
  assert.deepEqual(cleanWholesale(0), { value: null });
  assert.deepEqual(cleanWholesale(450), { value: 450 });
  assert.ok(cleanWholesale(-1).error);
  assert.ok(cleanWholesale(1.5).error);
});

test('wholesale: lines carry both prices and switch tiers', () => {
  const retail = makeLine(milk, { qty: 10000 });
  assert.equal(retail.unit_price, 500);
  assert.equal(retail.wholesale, false);
  assert.deepEqual(retail.prices, { retail: 500, wholesale: 420 });
  const w = makeLine(milk, { qty: 10000, tier: 'wholesale' });
  assert.equal(w.unit_price, 420);
  assert.equal(w.wholesale, true);
  const noW = makeLine({ ...milk, id: 'p2', wholesale_price: null }, { tier: 'wholesale' });
  assert.equal(noW.unit_price, 500, 'no wholesale price: stays retail');
  assert.equal(noW.wholesale, false);

  const custom = { ...makeLine(milk), key: 'p1::custom', unit_price: 450 };
  const lines = [retail, noW, custom];
  const up = repriceLines(lines, 'wholesale');
  assert.equal(up[0].unit_price, 420);
  assert.equal(up[0].wholesale, true);
  assert.equal(up[1], noW, 'unchanged line kept as is');
  assert.equal(up[2], custom, 'a price the seller typed is never touched');
  assert.equal(wholesaleSaving(up), 800, '10 pieces × (500 − 420)');
  const back = repriceLines(up, 'retail');
  assert.equal(back[0].unit_price, 500);
  assert.equal(back[0].wholesale, false);
  assert.equal(repriceLines(back, 'retail'), back, 'nothing to change: same array');
  assert.equal(wholesaleSaving(back), 0);
  const scale = { ...retail, prices: null };
  assert.equal(repriceLines([scale], 'wholesale')[0], scale, 'scale label lines stay retail');
});

test('wholesale: offers skip wholesale lines', () => {
  const offers = [{ id: 'o1', type: 'percent', percent: 1000, target: { kind: 'all' } }];
  const today = '2026-12-15';
  const r1 = applyOffers([makeLine(milk, { qty: 2000 })], offers, { today });
  assert.ok(r1.saved > 0);
  const r2 = applyOffers([makeLine(milk, { qty: 2000, tier: 'wholesale' })], offers, { today });
  assert.equal(r2.saved, 0);
});

test('wholesale: customers flag in shop settings', () => {
  const map = setWholesaleCustomer(undefined, 'c1', true);
  assert.deepEqual(map, { c1: true });
  assert.ok(isWholesaleCustomer({ wholesaleCustomers: map }, 'c1'));
  assert.ok(!isWholesaleCustomer({ wholesaleCustomers: map }, 'c2'));
  assert.ok(!isWholesaleCustomer({}, 'c1'));
  assert.ok(!isWholesaleCustomer({ wholesaleCustomers: map }, null));
  const off = setWholesaleCustomer(map, 'c1', false);
  assert.deepEqual(off, {});
  assert.deepEqual(map, { c1: true }, 'original map not mutated');
});

test('wholesale: product validation and currency conversion', () => {
  assert.ok(validateProduct({ name: 'حليب', sell_price: 500, wholesale_price: -5 }).errors.wholesale_price);
  const hi = validateProduct({ name: 'حليب', sell_price: 500, cost_price: 300, wholesale_price: 600 });
  assert.ok(hi.ok);
  assert.ok(hi.warnings.some((w) => w.includes('سعر الجملة أعلى')));
  const lo = validateProduct({ name: 'حليب', sell_price: 500, cost_price: 450, wholesale_price: 400 });
  assert.ok(lo.warnings.some((w) => w.includes('بخسارة')));
  assert.ok(validateProduct({ name: 'حليب', sell_price: 500, cost_price: 300, wholesale_price: 420 }).ok);
  assert.equal(validatePack({ name: 'كرتونة', factor: 12000, sell_price: 5500, wholesale_price: -1 }), 'سعر جملة العبوة غير صحيح');
  assert.equal(validatePack({ name: 'كرتونة', factor: 12000, sell_price: 5500, wholesale_price: 5000 }), null);
});

test('wholesale: feature flag is listed and on for grocery shops', () => {
  assert.ok(FEATURES.wholesale);
  assert.ok(SHOP_TYPES.grocery.on.includes('wholesale'));
});

test('wholesale: saved on products and packs', async () => {
  const db = createDb(Dexie, `ws-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const store = createStore({ db, clock: makeClock(), getContext: () => ctx });
  const products = createProductRepo({ db, store, getContext: () => ctx });
  const { product } = await products.save(
    { name: 'حليب', sell_price: 500, cost_price: 350, wholesale_price: 420 },
    { packs: [{ name: 'كرتونة', factor: 12000, sell_price: 5500, wholesale_price: 4800 }] },
  );
  assert.equal((await db.products.get(product.id)).wholesale_price, 420);
  const packs = await db.product_units.where('product_id').equals(product.id).toArray();
  assert.equal(packs[0].wholesale_price, 4800);
});

// ---------- حد الدين ----------
test('credit limit: check', () => {
  assert.deepEqual(creditCheck({ balance: 500, limit: null, add: 1000 }), { limited: false, available: null, after: 1500, over: 0 });
  assert.deepEqual(creditCheck({ balance: 500, limit: 1000, add: 400 }), { limited: true, available: 500, after: 900, over: 0 });
  assert.deepEqual(creditCheck({ balance: 500, limit: 1000, add: 700 }), { limited: true, available: 500, after: 1200, over: 200 });
  assert.equal(creditCheck({ balance: 0, limit: 0, add: 1 }).over, 1, 'limit zero: no credit at all');
  assert.equal(creditCheck({ balance: 1500, limit: 1000, add: 0 }).over, 0, 'nothing added: no prompt');
  assert.equal(creditCheck({ balance: 1500, limit: 1000, add: 0 }).available, 0);
  assert.equal(creditCheck({ balance: -300, limit: 1000, add: 1200 }).over, 0, 'an advance counts');
  assert.deepEqual(cleanCreditLimit(null), { value: null });
  assert.deepEqual(cleanCreditLimit(0), { value: 0 });
  assert.ok(cleanCreditLimit(-1).error);
  assert.ok(cleanCreditLimit(2.5).error);
});

test('credit limit: permission belongs to managers and owners', () => {
  assert.ok(PERM_KEYS.includes('over_limit'));
  assert.ok(ROLES.manager.perms.includes('over_limit'));
  assert.ok(!ROLES.senior.perms.includes('over_limit'));
  assert.ok(!allowed({ role: 'senior' }, 'over_limit'));
  assert.ok(allowed({ role: 'manager' }, 'over_limit'));
  assert.ok(allowed(null, 'over_limit'));
  assert.ok(!allowed({ role: 'custom', perms: ['sell', 'credit'], pv: 2 }, 'over_limit'));
});

test('credit limit: stored on the customer and checked by the repo', async () => {
  const db = createDb(Dexie, `cl-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const store = createStore({ db, clock: makeClock(), getContext: () => ctx });
  const customers = createCustomerRepo({ db, store, getContext: () => ctx });
  const c = await customers.create({ name: 'أبو أحمد', credit_limit: 10000 });
  assert.equal((await db.customers.get(c.id)).credit_limit, 10000);
  await customers.addDebt(c.id, 8000);
  const info = await customers.creditInfo(c.id, 3000);
  assert.equal(info.limit, 10000);
  assert.equal(info.balance, 8000);
  assert.equal(info.available, 2000);
  assert.equal(info.over, 1000);
  await customers.update(c.id, { name: 'أبو أحمد', credit_limit: null });
  assert.equal((await customers.creditInfo(c.id, 3000)).limited, false);
  await customers.update(c.id, { name: 'أبو أحمد' });
  assert.equal((await db.customers.get(c.id)).credit_limit, null, 'missing field keeps the old value');
  await assert.rejects(customers.update(c.id, { name: 'أبو أحمد', credit_limit: -5 }), (e) => !!e.errors?.credit_limit);
  assert.equal((await customers.creditInfo(null, 500)).over, 0, 'no customer: no limit');
});

// ---------- أعمار الديون ----------
const NOW = Date.parse('2026-12-15T12:00:00Z');
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
const entry = (amount, d, extra = {}) => ({ id: uuid(), type: amount > 0 ? 'sale' : 'payment', amount, created_at: ago(d), ...extra });

test('aging: buckets and days', () => {
  assert.equal(AGING_BUCKETS.length, 4);
  assert.equal(daysSince(ago(0), NOW), 0);
  assert.equal(daysSince(ago(45), NOW), 45);
  assert.equal(daysSince(new Date(NOW + 86400000).toISOString(), NOW), 0, 'future dates count as today');
  assert.equal(bucketOf(0), 0);
  assert.equal(bucketOf(30), 0);
  assert.equal(bucketOf(31), 1);
  assert.equal(bucketOf(90), 2);
  assert.equal(bucketOf(91), 3);
  assert.equal(bucketOf(1000), 3);
});

test('aging: payments settle the oldest debt first', () => {
  const a = agingOf([entry(1000, 120), entry(2000, 50), entry(500, 5), entry(-1500, 2)], NOW);
  // 1500 paid: the 120-day debt (1000) and 500 of the 50-day debt
  assert.deepEqual(a.buckets, [500, 1500, 0, 0]);
  assert.equal(a.total, 2000);
  assert.equal(a.oldestDays, 50);
  assert.equal(a.advance, 0);
  const paid = agingOf([entry(1000, 10), entry(-1300, 1)], NOW);
  assert.equal(paid.total, 0);
  assert.equal(paid.oldestAt, null);
  assert.equal(paid.advance, 300);
  const voided = agingOf([entry(1000, 100, { id: 'e1', type: 'adjustment' }), entry(-1000, 1, { type: 'adjustment', note: 'void:e1' })], NOW);
  assert.equal(voided.total, 0, 'a reversed entry is not a debt');
});

test('aging: report sorted oldest first, with totals and export sections', () => {
  const report = agingReport([
    { id: 'a', name: 'أحمد', entries: [entry(1000, 10)] },
    { id: 'b', name: 'باسم', phone: '0599', entries: [entry(3000, 100), entry(500, 40)] },
    { id: 'c', name: 'جميل', entries: [entry(700, 3), entry(-700, 1)] },
    { id: 'd', name: 'داود', entries: [] },
  ], NOW);
  assert.deepEqual(report.rows.map((r) => r.id), ['b', 'a'], 'only debtors, oldest debt first');
  assert.deepEqual(report.totals, [1000, 500, 0, 3000]);
  assert.equal(report.total, 4500);
  const fmt = (v) => String(v / 100);
  const [summary, pdf] = agingSections(report, { fmt });
  assert.equal(summary.rows.length, AGING_BUCKETS.length + 1);
  assert.deepEqual(summary.rows.at(-1), ['المجموع', '45', '100%']);
  assert.equal(pdf.head.length, 4, 'PDF keeps few columns');
  assert.deepEqual(pdf.rows[0], ['باسم', '35', '30', '100']);
  const [, xl] = agingSections(report, { fmt, full: true });
  assert.equal(xl.head.length, 2 + AGING_BUCKETS.length + 2);
  assert.deepEqual(xl.rows[0], ['باسم', '0599', '0', '5', '0', '30', '35', '100']);
  const empty = agingSections(agingReport([], NOW), { fmt });
  assert.deepEqual(empty[0].rows.at(-1), ['المجموع', '0', '0%']);
});

test('aging: repo builds the report from the device data', async () => {
  const db = createDb(Dexie, `ag-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const store = createStore({ db, clock: makeClock(), getContext: () => ctx });
  const customers = createCustomerRepo({ db, store, getContext: () => ctx });
  const c = await customers.create({ name: 'سامي' });
  await customers.addDebt(c.id, 2500);
  const r = await customers.aging(Date.now() + 40 * 86400000);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].name, 'سامي');
  assert.deepEqual(r.rows[0].buckets, [0, 2500, 0, 0]);
});

test('currency: wholesale prices convert to the base currency', () => {
  const p = { ...milk, currency: 'USD', sell_price: 100, wholesale_price: 80 };
  const { product, pack } = productInBase(p, { base: 'ILS', rates: { USD: 3700000 }, pack: { ...box, sell_price: 1100, wholesale_price: 1000 } });
  assert.ok(product.sell_price !== 100);
  assert.equal(product.wholesale_price * 100, product.sell_price * 80);
  assert.equal(pack.wholesale_price * 1100, pack.sell_price * 1000);
  assert.equal(productInBase({ ...p, wholesale_price: null }, { base: 'ILS', rates: { USD: 3700000 } }).product.wholesale_price, null);
});
