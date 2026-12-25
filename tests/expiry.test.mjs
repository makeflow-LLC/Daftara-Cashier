// تواريخ الصلاحية بالدفعات: ما بقي من كل تاريخ بعد البيع والمرتجع والنقل والتالف، والتنبيهات، والدفاتر لا تتأثر.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device } from './helpers/device.mjs';
import { createFakeServer } from './helpers/fake-server.mjs';
import { cleanDay, foldLots, pickLots, daysTo, expiryText, expiryRows, expiringSoon, expirySummary, expiryNotes } from '../src/domain/lots.js';
import { purchaseLine, purchaseKey } from '../src/domain/inventory.js';
import { receiptModel } from '../src/domain/invoice.js';
import { uuid } from '../src/core/ids.js';

const D1 = '2026-06-10', D2 = '2026-09-01', D3 = '2027-01-01';
let n = 0;
const mv = (type, qty, x = {}) => ({ id: `m${++n}`, product_id: 'p', type, qty, created_at: new Date(Date.UTC(2026, 4, 1, 12, n)).toISOString(), ...x });
const left = (list) => foldLots(list).map((l) => [l.date, l.qty]);

test('lots: dates and wording', () => {
  assert.equal(cleanDay('2026-02-30'), null); assert.equal(cleanDay('2026-02-28'), '2026-02-28'); assert.equal(cleanDay('x'), null);
  assert.equal(daysTo('2026-03-01', '2026-02-28'), 1);
  assert.equal(expiryText(0), 'ينتهي اليوم'); assert.equal(expiryText(-3), 'انتهى منذ 3 أيام'); assert.equal(expiryText(12), 'ينتهي بعد 12 يومًا');
  assert.deepEqual(expiryNotes([{}, { expiry: D1 }]), { 1: D1 }); assert.equal(expiryNotes([{}]), null);
});

test('lots: a sale leaves from the nearest date, and older goods without a date go first', () => {
  const buy = [mv('purchase', 5000, { expiry_date: D2 }), mv('purchase', 5000, { expiry_date: D1 })];
  assert.deepEqual(left([...buy, mv('sale', -6000)]), [[D2, 4000]]);
  assert.deepEqual(left([mv('opening', 3000), mv('purchase', 5000, { expiry_date: D1 }), mv('sale', -4000)]), [[D1, 4000]]);
  assert.deepEqual(left([mv('purchase', 5000, { expiry_date: D1 }), mv('purchase', 3000), mv('sale', -4000)]), [[D1, 1000], [null, 3000]]);
  // المنتهي لا يُفترض أنه بِيع ما دام غيره موجودًا
  const late = { created_at: '2026-07-01T10:00:00.000Z' };
  assert.deepEqual(left([...buy, mv('sale', -2000, late)]), [[D1, 5000], [D2, 3000]]);
  assert.deepEqual(left([...buy, mv('damage', -2000, late)]), [[D1, 3000], [D2, 5000]], 'what is thrown away is the expired one');
});

test('lots: tagged goods leave their own date, returns come back to the date they left', () => {
  const buy = [mv('purchase', 5000, { expiry_date: D1 }), mv('purchase', 5000, { expiry_date: D2 })];
  assert.deepEqual(left([...buy, mv('purchase_return', -2000, { expiry_date: D2 })]), [[D1, 5000], [D2, 3000]]);
  assert.deepEqual(left([...buy, mv('sale', -1000), mv('sale_return', 1000)]), [[D1, 5000], [D2, 5000]]);
  assert.deepEqual(left([mv('sale', -2000), mv('purchase', 5000, { expiry_date: D1 })]), [[D1, 3000]], 'sold before it was entered');
  const swap = [mv('transfer_out', -4000, { expiry_date: D1, ref_type: 'expiry' }), mv('transfer_in', 4000, { expiry_date: D3, ref_type: 'expiry' })];
  assert.deepEqual(left([...buy, ...swap]), [[D1, 1000], [D2, 5000], [D3, 4000]]);
  // بلا تاريخ عمدًا: من البضاعة التي بلا تاريخ
  assert.deepEqual(left([buy[0], mv('opening', 2000), mv('damage', -1000, { ref_type: 'expiry' })]), [[D1, 5000], [null, 1000]]);
});

test('lots: whatever happens, the lots add up to the stock', () => {
  let seed = 7;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  for (let round = 0; round < 300; round++) {
    const list = [];
    for (let i = 0; i < 14; i++) {
      const type = ['purchase', 'sale', 'damage', 'adjustment', 'transfer_out', 'sale_return', 'opening', 'purchase_return'][rnd(8)];
      const q = (rnd(9) + 1) * 500;
      const out = ['sale', 'damage', 'transfer_out', 'purchase_return'].includes(type) || (type === 'adjustment' && rnd(2));
      list.push(mv(type, out ? -q : q, rnd(3) ? { expiry_date: [D1, D2, D3][rnd(3)] } : {}));
    }
    const lots = foldLots(list);
    const total = lots.reduce((a, l) => a + l.qty, 0), stock = list.reduce((a, m) => a + m.qty, 0);
    assert.ok(lots.every((l) => l.qty > 0));
    assert.equal(total, Math.max(0, stock));
    assert.deepEqual(foldLots([...list].reverse()), lots, 'arrival order does not matter');
  }
});

test('lots: picking for a transfer keeps the earliest first', () => {
  const lots = [{ date: D2, qty: 2000, at: '1' }, { date: D1, qty: 1000, at: '2' }];
  assert.deepEqual(pickLots(lots, 2500, { day: '2026-05-01' }), [{ date: D1, qty: 1000 }, { date: D2, qty: 1500 }]);
});

test('lots: the date on the card covers goods bought without one', () => {
  const p = { id: 'p', name: 'حليب', expiry_date: D2 }, q = { id: 'q', name: 'جبنة', expiry_date: D1 };
  const rows = expiryRows([p, q], { today: '2026-06-01', lots: new Map([['p', new Map([['', [{ date: D1, qty: 1000 }, { date: null, qty: 2000 }]]])]]), qty: [{ product_id: 'q', qty: 3000 }, { product_id: 'p', qty: 3000 }] });
  assert.deepEqual(rows.map((r) => [r.p.id, r.date, r.qty, r.undated]), [['q', D1, 3000, true], ['p', D1, 1000, false], ['p', D2, 2000, true]]);
  assert.equal(expiringSoon(rows).length, 2);
  const s = expirySummary(expiryRows([p], { today: '2026-07-01', lots: new Map([['p', new Map([['', [{ date: D1, qty: 1000 }, { date: D2, qty: 2000 }]]])]]) }), new Map([['p', 3000]]));
  assert.deepEqual([s.get('p').expired, s.get('p').expired_date, s.get('p').rest], [1000, D1, 2000]);
});

const milk = async (t, qty = 0, extra = {}) => (await t.products.save({ name: 'حليب', sell_price: 1000, cost_price: 600, ...extra }, { qty })).product;
const line = (p, qty, expiry, cost = 600) => { const l = { ...purchaseLine(p, { qty, unitCost: cost }), expiry }; return { ...l, key: purchaseKey(l) }; };
const shop = async (t, p) => (await t.inventory.productLots(p.id)).filter((l) => !l.branch_id).map((l) => [l.date, l.qty]);

test('expiry: one invoice, two dates — printed, sold nearest first, returned from its own date', async () => {
  const time = { now: '2026-05-01T09:00:00.000Z' };
  const t = await device({ time });
  const p = await milk(t);
  const { invoice } = await t.inventory.savePurchase({ lines: [line(p, 5000, D2), line(p, 3000, D1)], paid: 'cash' });
  assert.deepEqual(invoice.notes.expiry, { 0: D2, 1: D1 });
  const lines = await t.db.invoice_lines.where('invoice_id').equals(invoice.id).toArray();
  assert.ok(receiptModel({ invoice, lines }).rows.some((r) => /ينتهي 10\/06\/2026/.test(r.note || '')));
  assert.deepEqual(await shop(t, p), [[D1, 3000], [D2, 5000]]);
  await t.sell(p, 1000);
  assert.deepEqual(await shop(t, p), [[D1, 2000], [D2, 5000]]);
  await t.inventory.returnPurchase(invoice.id, [{ line: lines.find((l) => l.position === 0), qty: 2000 }], 'cash');
  assert.deepEqual(await shop(t, p), [[D1, 2000], [D2, 3000]]);
  assert.equal(await t.qty(p), 5000);
  await t.books();
  await assert.rejects(t.inventory.savePurchase({ lines: [line(p, 1000, '2026-02-31')], paid: 'cash' }), /تاريخ انتهاء/);
});

test('expiry: alerts follow what is left of each date', async () => {
  const time = { now: '2026-05-20T09:00:00.000Z' };
  const t = await device({ time });
  const p = await milk(t);
  await t.inventory.savePurchase({ lines: [line(p, 2000, D1), line(p, 5000, D3)], paid: 'cash' });
  const soon = await t.inventory.expiries({ days: 30 });
  assert.deepEqual(soon.map((r) => [r.date, r.qty, r.days]), [[D1, 2000, 21]]);
  assert.equal((await t.inventory.alerts({ expiry: true })).expiring[0].expiring_qty, 2000);
  await t.sell(p, 2000);
  assert.deepEqual(await t.inventory.expiries({ days: 30 }), [], 'sold out of that date: no alert');
  assert.equal((await t.inventory.alerts({ expiry: true })).expiring.length, 0);
});

test('expiry: throw away, correct a date, and "not on the shelf" keep stock and books right', async () => {
  const time = { now: '2026-05-01T09:00:00.000Z' };
  const t = await device({ time });
  const p = await milk(t);
  const { invoice } = await t.inventory.savePurchase({ lines: [line(p, 4000, D1), line(p, 4000, D2)], paid: 'cash' });
  time.now = '2026-06-20T09:00:00.000Z';
  assert.equal((await t.inventory.expiryState()).get(p.id).expired, 4000);
  assert.equal((await t.inventory.lotPurchase(p.id, D1)).id, invoice.id);
  await t.inventory.damage(p.id, 1000, 'منتهي', [], { date: D1 });
  assert.deepEqual(await shop(t, p), [[D1, 3000], [D2, 4000]]);
  await assert.rejects(t.inventory.damage(p.id, 9000, null, [], { date: D1 }), /فقط/);
  const before = await t.books();
  await t.inventory.redate(p.id, { from: D1, to: D2, qty: 2000 });
  assert.deepEqual(await shop(t, p), [[D1, 1000], [D2, 6000]]);
  await t.inventory.redate(p.id, { from: D1, to: D3, qty: 1000 });
  assert.equal(await t.qty(p), 7000);
  const after = await t.books();
  assert.equal(after.net, before.net); assert.equal(after.bal.get('inventory'), before.bal.get('inventory'));
  assert.equal((await t.inventory.transfers()).length, 0, 'a date correction is not a warehouse transfer');
  await assert.rejects(t.inventory.redate(p.id, { from: D3, to: D3, qty: 1000 }));
  await assert.rejects(t.inventory.redate(p.id, { from: D3, to: D2, qty: 5000 }), /فقط/);
});

test('expiry: goods without a date can be given one, or thrown away as such', async () => {
  const t = await device({ time: { now: '2026-05-01T09:00:00.000Z' } });
  const p = await milk(t, 5000);
  assert.deepEqual(await t.inventory.productLots(p.id), [{ branch_id: null, date: null, qty: 5000, undated: true }]);
  await t.inventory.redate(p.id, { from: null, to: D1, qty: 3000 });
  assert.deepEqual(await shop(t, p), [[D1, 3000], [null, 2000]]);
  await t.inventory.damage(p.id, 500, null, [], { date: null });
  assert.deepEqual(await shop(t, p), [[D1, 3000], [null, 1500]]);
  await t.books();
});

test('expiry: a warehouse transfer carries the dates and shows as one item', async () => {
  const t = await device({ time: { now: '2026-05-01T09:00:00.000Z' } });
  const p = await milk(t);
  const wh = await t.inventory.saveWarehouse({ name: 'المخزن' });
  const id = wh.id || wh.warehouse?.id;
  await t.inventory.savePurchase({ lines: [line(p, 2000, D1), line(p, 5000, D2)], paid: 'cash', branchId: id });
  const r = await t.inventory.transfer({ from: id, to: null, lines: [{ product_id: p.id, name: p.name, qty: 3000 }] });
  assert.equal(r.count, 1);
  assert.deepEqual(await shop(t, p), [[D1, 2000], [D2, 1000]]);
  assert.deepEqual((await t.inventory.productLots(p.id)).filter((l) => l.branch_id).map((l) => [l.date, l.qty]), [[D2, 4000]]);
  const [h] = await t.inventory.transfers();
  assert.equal(h.items.length, 1); assert.equal(h.items[0].qty, 3000);
  await t.inventory.damage(p.id, 1000, null, [], { date: D2, branchId: id });
  assert.equal((await t.inventory.lotQty(p.id, id, D2)), 3000);
  await t.books();
});

test('expiry: cancelling the purchase removes its own date', async () => {
  const t = await device({ time: { now: '2026-05-01T09:00:00.000Z' } });
  const p = await milk(t);
  await t.inventory.savePurchase({ lines: [line(p, 2000, D1)], paid: 'cash' });
  const { invoice } = await t.inventory.savePurchase({ lines: [line(p, 5000, D2)], paid: 'cash' });
  await t.inventory.voidPurchase(invoice.id, 'كُتبت خطأ');
  assert.deepEqual(await shop(t, p), [[D1, 2000]]);
  await t.books();
});

test('expiry: two offline tills end with the same lots', async () => {
  const server = createFakeServer(), shopId = uuid(), time = { now: '2026-05-01T09:00:00.000Z' };
  const a = await device({ server, shopId, prefix: 'A', time }), b = await device({ server, shopId, prefix: 'B', time });
  await a.store.put('shops', { id: shopId, name: 'محل' });
  const p = await milk(a);
  await a.inventory.savePurchase({ lines: [line(p, 3000, D1), line(p, 3000, D2)], paid: 'cash' });
  await a.sync(); await b.sync();
  time.now = '2026-05-02T09:00:00.000Z';
  await a.sell(p, 2000); await b.sell(p, 2000);
  for (const t of [a, b, a]) await t.sync();
  assert.deepEqual(await shop(a, p), [[D2, 2000]]);
  assert.deepEqual(await shop(b, p), await shop(a, p));
});
