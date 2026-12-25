import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device } from './helpers/device.mjs';
import { createSupplyRepo } from '../src/features/inventory/supply-repo.js';
import { purchaseLine } from '../src/domain/inventory.js';
import { supplyItem, cleanItems, supplyProgress, compareArrival, compareText, supplyText, missingText, suppliesDue, progressText, usualItems } from '../src/domain/supply.js';

const oil = { id: 'p1', name: 'زيت', unit: 'piece', cost_price: 2200 }, tea = { id: 'p2', name: 'شاي', unit: 'piece', cost_price: 900 }, rice = { id: 'p3', name: 'أرز', unit: 'kg', cost_price: 500 };
const box = { id: 'u1', name: 'كرتونة', factor: 12000 };

test('what arrived is counted against what was ordered, whatever the unit', () => {
  const o = { items: [supplyItem(oil, { pack: box, qty: 5000 }), supplyItem(tea, { qty: 10000 })], status: 'open' };
  let p = supplyProgress(o, []);
  assert.deepEqual([p.state, p.missing, p.open], ['waiting', 2, true]);
  p = supplyProgress(o, [{ product_id: 'p1', name: 'زيت', qty: 48000, unit_factor: 1000 }, { product_id: 'p2', name: 'شاي', qty: 10000, unit_factor: 1000 }, { product_id: 'p3', name: 'أرز', qty: 2000, unit_factor: 1000 }]);
  assert.deepEqual([p.state, p.complete, p.missing, p.rows[0].got, p.rows[0].left], ['part', 1, 1, 4000, 1000]);
  assert.deepEqual(p.extras, [{ product_id: 'p3', name: 'أرز', qty: 2000 }]);
  assert.equal(progressText(p), 'وصل كاملًا 1 من 2');
  assert.equal(supplyProgress({ ...o, status: 'closed' }, []).state, 'closed');
  assert.equal(supplyProgress({ ...o, status: 'cancelled' }, []).open, false);
  // الصنف نفسه بالكرتونة والحبة
  const two = supplyProgress({ items: [supplyItem(oil, { pack: box, qty: 1000 }), supplyItem(oil, { qty: 5000 })] }, [{ product_id: 'p1', qty: 20000, unit_factor: 1000 }]);
  assert.deepEqual(two.rows.map((r) => [r.got, r.left, r.over]), [[1000, 0, 0], [8000, 0, 3000]]);
  assert.equal(cleanItems([supplyItem(oil), supplyItem(oil), { product_id: 'x', qty: 0 }])[0].qty, 2000);
});

test('the purchase being written is compared with what is left', () => {
  const p = supplyProgress({ items: [supplyItem(oil, { pack: box, qty: 10000 }), supplyItem(tea, { qty: 6000 }), supplyItem(rice, { qty: 3000 })] }, [{ product_id: 'p3', qty: 3000, unit_factor: 1000 }]);
  const rows = compareArrival(p, [purchaseLine(oil, { pack: box, qty: 8000 }), purchaseLine(rice, { qty: 1000 }), purchaseLine({ id: 'p9', name: 'ملح', unit: 'piece', cost_price: 1 }, { qty: 2000 })]);
  assert.deepEqual(rows.map((r) => [r.kind, r.name]), [['less', 'زيت'], ['none', 'شاي'], ['more', 'أرز'], ['extra', 'ملح']]);
  assert.equal(compareText(rows[0]), 'بقي من طلبك 10 كرتونة، ووصل 8: ناقص 2');
  assert.equal(compareText(rows[1]), 'لم يصل — بقي من طلبك 6 قطعة');
  assert.deepEqual(compareArrival(p, [purchaseLine(oil, { pack: box, qty: 10000 }), purchaseLine(tea, { qty: 6000 })]), []);
  assert.match(supplyText({ shopName: 'الأمل', supplierName: 'أبو خالد', number: 'A-B0001', items: p.rows.map((r) => r.item), due: '2026-12-30' }), /1\. زيت — 10 كرتونة\n2\. شاي — 6 قطعة[\s\S]*30\/12\/2026/);
  const text = missingText({ shopName: 'الأمل', number: 'A-B0001', progress: p });
  assert.match(text, /زيت — 10 كرتونة/); assert.doesNotMatch(text, /أرز/);
  assert.deepEqual(usualItems([{ product_id: 'a', qty: 1, created_at: '1' }, { product_id: 'b', qty: 2, created_at: '1' }, { product_id: 'a', qty: 5, unit_id: 'u', created_at: '2' }]).map((x) => [x.product_id, x.qty, x.times]), [['a', 5, 2], ['b', 2, 1]]);
});

test('on the device: ordered, received in two deliveries, and a voided purchase goes back to missing', async () => {
  const d = await device();
  const supply = createSupplyRepo({ ...d, getContext: () => d.ctx });
  const sup = await d.inventory.saveSupplier({ name: 'أبو خالد' });
  const { product: a } = await d.products.save({ name: 'زيت', sell_price: 2600, cost_price: 2200, unit: 'piece' });
  const { product: b } = await d.products.save({ name: 'شاي', sell_price: 1200, cost_price: 900, unit: 'piece' });
  await assert.rejects(supply.save({ supplier: sup, items: [] }), /أضف صنف/);
  await assert.rejects(supply.save({ supplier: null, items: [supplyItem(a)] }), /اختر التاجر/);
  const o = await supply.save({ supplier: sup, items: [supplyItem(a, { qty: 10000 }), supplyItem(b, { qty: 5000 })], due_date: '2026-12-28' }, { sent: true });
  assert.equal(o.number, 'A-B0001'); assert.ok(o.sent_at);
  assert.equal(await d.qty(a), 0); // الطلبية لا تغيّر المخزون
  const first = await d.inventory.savePurchase({ lines: [purchaseLine(a, { qty: 10000 }), purchaseLine(b, { qty: 2000 })], supplierId: sup.id, paid: 'credit', supplyId: o.id });
  assert.equal(first.invoice.notes.supply, o.id);
  let now = await supply.get(o.id);
  assert.deepEqual([now.progress.state, now.progress.missing, now.invoices.length], ['part', 1, 1]);
  assert.equal(suppliesDue(await supply.list(), '2026-12-27').length, 0);
  assert.equal(suppliesDue(await supply.list(), '2026-12-29')[0].days, -1);
  const second = await d.inventory.savePurchase({ lines: [purchaseLine(b, { qty: 3000 })], supplierId: sup.id, paid: 'credit', supplyId: o.id });
  assert.equal((await supply.get(o.id)).progress.state, 'done');
  assert.equal((await supply.openFor(sup.id)).length, 0);
  await assert.rejects(supply.save({ id: o.id, supplier: sup, items: [supplyItem(a)] }), /انتهت/);
  await d.db.invoices.update(second.invoice.id, { status: 'void' });
  now = await supply.get(o.id);
  assert.deepEqual([now.progress.state, now.progress.rows[1].left], ['part', 3000]);
  await supply.close(o.id);
  assert.equal((await supply.get(o.id)).progress.state, 'closed');
  await supply.reopen(o.id);
  assert.equal((await supply.openFor(sup.id)).length, 1);
  const usual = await supply.usual(sup.id, await d.products.list());
  assert.deepEqual(usual.map((x) => [x.p.name, x.qty]).sort(), [['زيت', 10000], ['شاي', 2000]].sort());
});
