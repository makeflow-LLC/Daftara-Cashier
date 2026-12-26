// يُباع كاملًا ومجزأً: لتر بـ 75 و50 مل منه بـ 15، من صنف واحد (domain/split.js، domain/units.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPLIT_KINDS, buildSplit, splitOf, splitStock } from '../src/domain/split.js';
import { unitRatio, mainPack, parseQty, qtyValue } from '../src/domain/units.js';
import { unitOf } from '../src/domain/migrate.js';
import { makeLine } from '../src/domain/cart.js';
import { device } from './helpers/device.mjs';

const [liquid, , sack] = SPLIT_KINDS;
let n = 0;
const makeId = () => `p${++n}`;
const litre = { kind: liquid, wholeName: 'لتر', size: 1000000, part: 50000, wholeSell: 7500, wholeCost: 5000, partSell: 1500, wholes: 3000, rest: 200000, makeId };

test('units: a quantity written into a field reads back as itself, thousands too', () => {
  for (const q of [3200000, 1000000, 1250, 500]) assert.equal(parseQty(qtyValue(q)), q);
});

test('units: ml and litre, gram and kilo convert; others do not', () => {
  assert.equal(unitRatio('liter', 'ml'), 1000000);
  assert.equal(unitRatio('ml', 'liter'), 1);
  assert.equal(unitRatio('kg', 'gram'), 1000000);
  assert.equal(unitRatio('ml', 'gram'), null);
  for (const [t, u] of [['مل', 'ml'], ['ملي', 'ml'], ['ML', 'ml'], ['لتر', 'liter'], ['غم', 'gram'], ['كغم', 'kg'], ['علبة', 'piece']]) assert.equal(unitOf(t), u, t);
});

test('split: a litre at 75 (cost 50) and 50 ml at 15', () => {
  const r = buildSplit(litre);
  assert.deepEqual([r.unit, r.sell, r.cost, r.costFine, r.qty], ['ml', 30, 5, 5000, 3200000]);
  assert.deepEqual(r.packs.map((p) => [p.name, p.factor, p.sell_price]), [['لتر', 1000000, 7500], ['50 مل', 50000, 1500]]);
  assert.equal(mainPack(r.packs).name, 'لتر');
  const was = splitOf('ml', r.packs);
  assert.deepEqual([was.whole.name, was.part.name], ['لتر', '50 مل']);
  const again = buildSplit({ ...litre, part: 100000, partSell: 2500, packs: r.packs, old: was });
  assert.deepEqual(again.packs.map((p) => [p.id, p.name]), [[was.whole.id, 'لتر'], [was.part.id, '100 مل']], 'edited, not added');
  assert.match(buildSplit({ ...litre, part: 1000000 }).error, /أقل من لتر/);
  assert.match(buildSplit({ ...litre, wholeSell: 0 }).error, /سعر بيع لتر/);
  const s = buildSplit({ kind: sack, wholeName: 'شوال', size: 20000, part: 1000, wholeSell: 9000, wholeCost: 7000, partSell: 500, makeId });
  assert.deepEqual([s.unit, s.sell, s.cost, s.packs.length], ['kg', 500, 350, 1]);
});

test('split: what the card held before becomes whole ones and a rest', () => {
  assert.deepEqual(splitStock(3000, { from: 'piece', to: 'ml', size: 1000000 }), { wholes: 3000, rest: 0 });
  assert.deepEqual(splitStock(1250000, { from: 'piece', to: 'ml', size: 1000000 }), { wholes: 1000, rest: 250000 });
  assert.deepEqual(splitStock(950000, { from: 'piece', to: 'ml', size: 1000000, was: 5, whole: 5000 }), { wholes: 0, rest: 950000 }, '950 pieces at 0.05 are ml');
  assert.deepEqual(splitStock(3000, { from: 'piece', to: 'ml', size: 1000000, was: 5000, whole: 5000 }), { wholes: 3000, rest: 0 });
  assert.deepEqual(splitStock(950000, { from: 'ml', to: 'ml', size: 1000000 }), { wholes: 0, rest: 950000 });
});

test('split: turning a stocked product into ml changes no profit; litre and 50 ml sell from one stock, on credit too', async () => {
  const t = await device();
  const { product } = await t.products.save({ name: 'دواء', unit: 'piece', sell_price: 7500, cost_price: 5000, currency: 'ILS' }, { qty: 3000 });
  const before = await t.books();
  const r = buildSplit({ ...litre, rest: 0 });
  await t.products.save({ ...product, unit: r.unit, sell_price: r.sell, cost_price: r.cost, cost_milli: null }, { qty: r.qty, packs: r.packs, rescale: true });
  assert.equal(await t.qty(product), 3000000);
  const mid = await t.books();
  assert.equal(mid.net, before.net);
  assert.equal(mid.bal.get('inventory'), before.bal.get('inventory'));
  const p = await t.products.get(product.id), s = await t.db.stock.get(p.id);
  const line = (name) => makeLine(p, { pack: p.units.find((u) => u.name === name), avgCost: s.avgCost, avgFine: s.avgFine ?? null });
  const c = await t.customers.create({ name: 'زبون' });
  await t.sales.checkout({ lines: [line('لتر')], payments: [{ kind: 'credit', amount: 7500 }], customerId: c.id });
  assert.equal(await t.qty(p), 2000000, 'a credit sale takes the stock');
  await t.sales.checkout({ lines: [line('50 مل')], payments: [{ kind: 'cash', method_id: null, amount: 1500 }] });
  assert.equal(await t.qty(p), 1950000);
  const end = await t.books();
  assert.equal(end.net - mid.net, 7500 - 5000 + 1500 - 250);
});
