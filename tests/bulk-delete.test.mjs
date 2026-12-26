import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { duplicateGroups, extraCopies } from '../src/domain/duplicates.js';

let n = 0;
function setup() {
  const db = createDb(Dexie, `bulk-${++n}-${Date.now()}`), ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const store = createStore({ db, clock: makeClock(), getContext: () => ctx });
  const repo = createProductRepo({ db, store, getContext: () => ctx });
  const add = async (name, x = {}, qty = 0) => {
    const p = await store.put('products', { name, sell_price: 500, cost_price: 300, currency: 'ILS', unit: 'piece', ...x });
    if (qty) await store.append('movements', { product_id: p.id, type: 'opening', qty, unit_cost: 300 });
    return p;
  };
  const qty = async (id) => (await db.stock.get(id))?.qty ?? 0;
  return { db, store, repo, add, qty };
}

test('duplicates: same name in any spelling; the used, coded, stocked, oldest copy stays', () => {
  const p = (id, name, x = {}) => ({ id, name, qty: 0, created_at: id, ...x });
  const list = [p('1', 'قهوة'), p('2', 'قهوه ', { barcode: '1' }), p('3', 'قهوة', { qty: 5 }), p('4', 'شاي'), p('5', 'سكر'), p('6', 'سكر')];
  const groups = duplicateGroups(list, new Set(['1']));
  assert.deepEqual(groups.map((g) => g.map((x) => x.id)), [['1', '2', '3'], ['5', '6']]);
  assert.deepEqual(extraCopies(groups, new Set(['1', '6'])).map((x) => x.id), ['2', '3']); // sold copies are never proposed
});

test('bulk delete: hides all, takes opening stock out, keeps sold history, and comes back whole', async () => {
  const t = setup();
  const ids = [];
  for (let i = 0; i < 230; i++) ids.push((await t.add(`صنف ${i}`, {}, i % 2 ? 2000 : 0)).id);
  const sold = await t.add('مباع', {}, 5000);
  await t.store.append('movements', { product_id: sold.id, type: 'sale', qty: -1000, unit_cost: 300 });
  const stay = await t.add('باقٍ', {}, 1000);
  const steps = [];
  assert.deepEqual(await t.repo.removeMany([...ids, sold.id, ids[0]], { onProgress: (d, all) => steps.push([d, all]) }), { removed: 231 });
  assert.deepEqual(steps, [[100, 231], [200, 231], [231, 231]]);
  assert.deepEqual((await t.repo.list()).map((p) => p.id), [stay.id]);
  assert.equal(await t.qty(ids[1]), 0);
  assert.equal(await t.qty(sold.id), 4000);
  assert.equal((await t.repo.lastBulk()).count, 231);
  assert.deepEqual(await t.repo.restoreBulk(), { restored: 231, kept: 0 });
  assert.equal((await t.repo.list()).length, 232);
  assert.equal(await t.qty(ids[1]), 2000);
  assert.equal(await t.qty(sold.id), 4000);
  assert.equal(await t.repo.lastBulk(), null);
  assert.deepEqual(await t.repo.restoreBulk(), { restored: 0, kept: 0 });
});

test('bulk delete: a model goes with its sizes; a barcode taken since then is not restored twice', async () => {
  const t = setup();
  const model = await t.add('قميص', { options: [{ name: 'المقاس', values: ['S', 'M'] }] });
  const s = await t.add('قميص S', { parent_id: model.id }, 3000);
  const old = await t.add('عصير', { barcode: '4006381333931' }, 1000);
  assert.deepEqual(await t.repo.removeMany([model.id, old.id]), { removed: 2 });
  assert.equal((await t.db.products.get(s.id)).deleted, true);
  await t.add('عصير', { barcode: '4006381333931' });
  assert.deepEqual(await t.repo.restoreBulk(), { restored: 1, kept: 1 });
  assert.equal((await t.db.products.get(s.id)).deleted, false);
  assert.equal(await t.qty(s.id), 3000);
  assert.equal((await t.db.products.get(old.id)).deleted, true);
});
