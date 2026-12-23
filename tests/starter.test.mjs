import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { PACKS, PRESETS, packItems, markExisting, nameKey, needsPrice, suggestedPacks } from '../src/domain/starter.js';
import { UNITS } from '../src/domain/units.js';
import { SHOP_TYPES } from '../src/domain/features.js';
import { stockAlerts } from '../src/domain/inventory.js';

let n = 0;
function setup() {
  const db = createDb(Dexie, `starter-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const store = createStore({ db, clock: makeClock(), getContext: () => ctx });
  return { db, store, repo: createProductRepo({ db, store, getContext: () => ctx }) };
}

test('packs: every item has a valid unit, a category, and appears once per pack', () => {
  const ids = PACKS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of PACKS) {
    const raw = p.groups.flatMap(([, items]) => items);
    const items = packItems([p.id]);
    assert.equal(items.length, raw.length, `${p.id}: a name is written twice`);
    assert.ok(items.length >= 10, `${p.id} is too short to be useful`);
    for (const it of items) {
      assert.ok(UNITS[it.unit], it.name);
      assert.ok(it.category && it.name && !it.name.includes('@'), it.name);
      assert.equal('price' in it, false, 'we never invent a price');
    }
    for (const r of raw) if (r.includes('@')) assert.ok(UNITS[r.split('@')[1]], `${r}: unknown unit`);
  }
  for (const p of PRESETS) for (const id of p.packs) assert.ok(ids.includes(id), `${p.id} → ${id}`);
  for (const t of Object.keys(SHOP_TYPES)) for (const id of suggestedPacks(t)) assert.ok(ids.includes(id));
});

test('fruits, vegetables, or both: joined without repeats, sold by the kilo', () => {
  const f = packItems(['fruits']), v = packItems(['vegetables']), both = packItems(['fruits', 'vegetables']);
  assert.equal(both.length, f.length + v.length);
  assert.equal(f.find((x) => x.name === 'موز').unit, 'kg');
  assert.equal(v.find((x) => x.name === 'خس').unit, 'piece');
  assert.equal(packItems(['nope']).length, 0);
  // «عسل» في البقالة وفي العطارة: مرة واحدة
  assert.equal(packItems(['grocery', 'spices']).filter((x) => x.name === 'عسل').length, 1);
});

test('what the shop already has is recognised however it is written', () => {
  assert.equal(nameKey('البندورة'), nameKey('بندورة'));
  assert.equal(nameKey('الفلفل الأسود'), nameKey('فلفل اسود'));
  const m = markExisting(packItems(['vegetables']), [{ name: 'البندورة' }, { name: 'خيار', deleted: true }]);
  assert.equal(m.find((x) => x.name === 'بندورة').have, true);
  assert.equal(m.find((x) => x.name === 'خيار').have, false);
});

test('an item without a price asks for it; a carton with its own price does not', () => {
  assert.equal(needsPrice({ sell_price: 0 }), true);
  assert.equal(needsPrice({ sell_price: 500 }), false);
  assert.equal(needsPrice({ sell_price: 0 }, { sell_price: 5500 }), false);
  assert.equal(needsPrice({ sell_price: 0 }, { sell_price: null }), true);
});

test('adding: categories reused, existing items skipped, prices kept, and undo removes only what is unused', async () => {
  const { db, store, repo } = setup();
  await repo.addCategory('فواكه');
  await repo.save({ name: 'الموز', sell_price: 700, cost_price: 0 });
  const items = packItems(['fruits', 'vegetables']).map((it) => (it.name === 'تفاح أحمر' ? { ...it, price: 850 } : it));
  const r = await repo.addStarter(items, { currency: 'ILS' });
  assert.equal(r.ids.length, items.length - 1);
  assert.equal(r.skipped, 1);
  const cats = (await repo.categories()).map((c) => c.name).sort();
  assert.deepEqual(cats, ['خضار', 'فواكه', 'ورقيات'].sort());
  const list = await repo.list();
  const apple = list.find((p) => p.name === 'تفاح أحمر');
  assert.equal(apple.sell_price, 850);
  assert.equal(apple.unit, 'kg');
  assert.equal(apple.is_quick, true);
  assert.equal(list.find((p) => p.name === 'خوخ').sell_price, 0);
  // مرة ثانية: لا شيء يتكرر
  assert.equal((await repo.addStarter(items)).ids.length, 0);
  // بيع من التفاح ثم تراجع: التفاح يبقى والباقي يزول
  await store.append('movements', { product_id: apple.id, type: 'sale', qty: -1000 });
  assert.equal(await repo.removeStarter(r), r.ids.length - 1);
  const left = (await repo.list()).map((p) => p.name).sort();
  assert.deepEqual(left, ['الموز', 'تفاح أحمر'].sort());
  assert.deepEqual((await repo.categories()).map((c) => c.name), ['فواكه']);
  await db.delete();
});

test('items never stocked are not reported as finished', () => {
  const p = { sell_price: 0, qty: 0, created_at: '2026-01-01' };
  assert.equal(stockAlerts([{ ...p, id: 'a', tracked: false }]).out.length, 0);
  assert.equal(stockAlerts([{ ...p, id: 'b', tracked: true }]).out.length, 1);
});
