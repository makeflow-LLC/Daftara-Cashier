// المقاسات والألوان: القوائم، حفظ الموديل ومقاساته، تحويل صنف موجود بلا خلل في الدفاتر، والعروض والمتجر والمزامنة.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device } from './helpers/device.mjs';
import { createFakeServer } from './helpers/fake-server.mjs';
import {
  isModel, isVariant, parseValues, combinations, modelProblem, variantKey, variantLabel, variantName, foldFamilies, searchFamilies, followModel, newVariants, droppedVariants, splitStock,
} from '../src/domain/variants.js';
import { FEATURES, SHOP_TYPES } from '../src/domain/features.js';
import { purchaseLine, reorderPlan, deadStock } from '../src/domain/inventory.js';
import { applyOffers } from '../src/domain/offers.js';
import { orderCart } from '../src/domain/raff.js';
import { makeLine } from '../src/domain/cart.js';
import { uuid } from '../src/core/ids.js';

test('variants: reading what the shop owner types', () => {
  assert.deepEqual(parseValues('S M L'), ['S', 'M', 'L']);
  assert.deepEqual(parseValues('S، M,XL'), ['S', 'M', 'XL']);
  assert.deepEqual(parseValues('٣٦-٣٩'), ['36', '37', '38', '39']);
  assert.deepEqual(parseValues('38 إلى 40'), ['38', '39', '40']);
  assert.deepEqual(parseValues('أزرق فاتح، أحمر، احمر', 'color'), ['أزرق فاتح', 'أحمر'], 'spaces stay in a colour, no duplicates');
  assert.deepEqual(parseValues('3-6 شهور'), ['3-6 شهور']);
  assert.equal(combinations({ sizes: ['S', 'M'], colors: ['أحمر', 'أسود'] }).length, 4);
  assert.deepEqual(combinations({ sizes: ['S'], colors: [] }), [{ size: 'S', color: null }]);
  assert.ok(modelProblem({ sizes: [], colors: [] }) && !modelProblem({ sizes: ['S'], colors: [] }));
  assert.ok(modelProblem({ sizes: Array.from({ length: 40 }, (_, i) => `s${i}`), colors: Array.from({ length: 10 }, (_, i) => `c${i}`) }));
  assert.equal(variantLabel({ size: 'L', color: 'أحمر' }), 'أحمر / L');
  assert.equal(variantKey({ size: 'l', color: 'أحمر' }), variantKey({ size: 'L', color: 'احمر' }));
  assert.ok(variantName('ا'.repeat(200), { size: 'XXL' }).length <= 120 && variantName('ا'.repeat(200), { size: 'XXL' }).endsWith('XXL'));
  assert.ok(FEATURES.variants && SHOP_TYPES.clothing.on.includes('variants') && !SHOP_TYPES.grocery.on.includes('variants'));
});

const shirt = async (t, extra = {}, opts = {}) => {
  const r = await t.products.saveModel({ name: 'تيشيرت قطن', sell_price: 5000, cost_price: 3000, ...extra }, { sizes: ['S', 'M'], colors: ['أحمر', 'أسود'], qty: { [variantKey({ size: 'S', color: 'أحمر' })]: 3000, [variantKey({ size: 'M', color: 'أسود' })]: 2000 }, ...opts });
  return { ...r, kids: await t.products.variants(r.product.id) };
};
const kid = (kids, color, size) => kids.find((k) => k.variant.color === color && k.variant.size === size);

test('variants: a model holds no stock; each size and colour is an ordinary product', async () => {
  const t = await device();
  const { product, kids, added } = await shirt(t, {}, { codes: true });
  assert.equal(added, 4); assert.equal(kids.length, 4);
  assert.ok(isModel(product) && !isVariant(product) && kids.every(isVariant) && !kids.some(isModel));
  assert.equal(kids[0].name, 'تيشيرت قطن — أحمر / S');
  assert.equal(new Set(kids.map((k) => k.barcode)).size, 4, 'own barcodes');
  assert.equal(await t.qty(kid(kids, 'أحمر', 'S')), 3000);
  assert.equal(await t.qty(product), 0);
  // القوائم: ما يُباع بلا الموديل، والمعروضة الموديل مرة واحدة
  assert.equal((await t.products.list()).length, 4);
  const [fam] = await t.products.list({ families: true });
  assert.equal(fam.qty, 5000); assert.equal(fam.kids.length, 4);
  assert.equal((await t.products.list({ models: true })).length, 5);
  assert.equal((await t.inventory.productsWithStock()).length, 4);
  assert.equal((await t.products.findByCode(kids[2].barcode)).product.id, kids[2].id);

  await t.sell(kid(kids, 'أحمر', 'S'), 1000);
  await t.inventory.savePurchase({ lines: [purchaseLine(kid(kids, 'أحمر', 'M'), { qty: 6000, unitCost: 3500 })], paid: 'cash' });
  assert.equal((await t.db.products.get(product.id)).cost_price, 3500, 'new sizes start from the latest cost');
  const { net } = await t.books();
  assert.equal(net, 2000);
});

test('variants: searching shows the model, or the size when it is named', async () => {
  const t = await device();
  const { product, kids } = await shirt(t);
  await t.products.save({ name: 'بنطلون', sell_price: 100, cost_price: 0 }, { qty: 0 });
  const list = await t.products.list({ families: true });
  assert.deepEqual(searchFamilies(list, 'تيشيرت').map((p) => p.id), [product.id]);
  assert.deepEqual(searchFamilies(list, 'تيشيرت احمر').map((p) => p.variant.color), ['أحمر', 'أحمر']);
  assert.equal(searchFamilies(list, '').length, 2);
  const rank = (p) => (p.id === kids[3].id ? 9 : 0);
  assert.equal(searchFamilies(list, '', 1, rank)[0].id, product.id, 'sales of the sizes count for the model');
  const orphan = foldFamilies(kids);
  assert.equal(orphan.length, 4, 'a size whose model is gone still shows');
});

test('variants: editing the model reaches its sizes, except prices set on their own', async () => {
  const t = await device();
  const { product, kids } = await shirt(t);
  const special = kid(kids, 'أسود', 'M');
  await t.products.save({ ...(await t.db.products.get(special.id)), sell_price: 5500 });
  const was = await t.products.get(product.id);
  const { kids: k0, units, images, qty, avg_cost, avg_fine, ...row } = was;
  await t.products.saveModel({ ...row, name: 'تيشيرت صيفي', sell_price: 6000 }, { sizes: ['S', 'M', 'L'], colors: ['أحمر', 'أسود'], qty: { [variantKey({ size: 'L', color: 'أحمر' })]: 1000 }, was });
  const now = await t.products.variants(product.id);
  assert.equal(now.length, 6);
  assert.equal(kid(now, 'أسود', 'M').sell_price, 5500);
  assert.equal(kid(now, 'أحمر', 'S').sell_price, 6000);
  assert.equal(kid(now, 'أحمر', 'S').name, 'تيشيرت صيفي — أحمر / S');
  assert.equal(await t.qty(kid(now, 'أحمر', 'L')), 1000);
  assert.equal(await t.qty(kid(now, 'أحمر', 'S')), 3000, 'saving again does not add stock');
  // من القائمة المختصرة (غيّر السعر): يصل إلى المقاسات أيضًا
  await t.products.save({ ...(await t.db.products.get(product.id)), sell_price: 7000 });
  assert.equal(kid(await t.products.variants(product.id), 'أحمر', 'L').sell_price, 7000);

  // مقاس فيه كمية لا يُحذف مع قائمته، والفارغ يُحذف، ويرجع بباركوده إن أُضيف من جديد
  const save = (sizes) => (async () => { const w = await t.products.get(product.id); const { kids: a, units: b, images: c, qty: d, avg_cost: e, avg_fine: f, ...r } = w; return t.products.saveModel(r, { sizes, colors: ['أحمر', 'أسود'], was: w }); })();
  await assert.rejects(save(['M', 'L']), /فيه كمية/);
  assert.equal((await t.products.variants(product.id)).length, 6, 'nothing half saved');
  await t.sell(kid(now, 'أحمر', 'S'), 3000);
  const r = await save(['M', 'L']);
  assert.equal(r.removed, 2);
  const back = await save(['S', 'M', 'L']);
  assert.equal(back.added, 2);
  assert.equal(kid(await t.products.variants(product.id), 'أحمر', 'S').id, kid(now, 'أحمر', 'S').id, 'the same product comes back');
  await t.books();
});

test('variants: a size the owner deleted stays deleted when the model is saved again', () => {
  const kids = [{ id: 'a', deleted: true, variant: { size: 'S', color: null } }, { id: 'b', variant: { size: 'M', color: null } }];
  const before = { sizes: ['S', 'M'], colors: [] };
  assert.deepEqual(newVariants({ sizes: ['S', 'M'], colors: [], before, kids }), []);
  assert.equal(newVariants({ sizes: ['S', 'M'], colors: [], before, kids, qty: { [variantKey({ size: 'S' })]: 1000 } })[0].old.id, 'a');
  assert.deepEqual(newVariants({ sizes: ['S', 'M', 'L'], colors: [], before, kids }).map((x) => x.v.size), ['L']);
  assert.deepEqual(droppedVariants({ sizes: ['S'], colors: [], kids }).map((k) => k.id), ['b']);
  assert.equal(followModel({ name: 'س — M', variant: { size: 'M' }, sell_price: 5 }, { name: 'س', sell_price: 5 }, { name: 'س', sell_price: 5 }), null);
});

test('variants: turning a stocked product into a model moves its goods without touching the books', async () => {
  const key = (size) => variantKey({ size });
  for (const [qty, lost, net] of [[{ S: 6000, M: 4000 }, 0, 0], [{ S: 6000, M: 2000 }, 2000, -6000], [{ S: 8000, M: 4000 }, 0, 0]]) {
    const t = await device();
    const { product } = await t.products.save({ name: 'حذاء', sell_price: 5000, cost_price: 3000 }, { qty: 10000 });
    const was = await t.products.get(product.id);
    const before = (await t.books()).bal.get('inventory');
    assert.equal(before, 30000);
    const r = await t.products.saveModel(product, { sizes: ['S', 'M'], colors: [], qty: Object.fromEntries(Object.entries(qty).map(([s, q]) => [key(s), q])), was });
    assert.equal(r.lost, lost);
    assert.equal(await t.qty(product), 0);
    const kids = await t.products.variants(product.id);
    assert.deepEqual(kids.map((k) => k.qty), [qty.S, qty.M]);
    const b = await t.books();
    assert.equal(b.net, net, 'only what was not handed out is a loss');
    assert.equal(b.bal.get('inventory'), ((qty.S + qty.M) * 3000) / 1000);
  }
  const s = splitStock({ productId: 'm', stock: { qty: -2000 }, fine: 0, rows: [{ product_id: 'a', qty: 1000 }] });
  assert.equal(s.movements.filter((m) => m.product_id === 'm').reduce((a, m) => a + m.qty, 0), 2000, 'an oversold product starts clean');
});

test('variants: what cannot become a model says why', async () => {
  const t = await device();
  const { product } = await t.products.save({ name: 'ماء', sell_price: 100, cost_price: 0 }, { qty: 1000, packs: [{ id: uuid(), name: 'كرتونة', factor: 12000, barcode: null, sell_price: null }] });
  await assert.rejects(t.products.saveModel(product, { sizes: ['S'], colors: [] }), /كرتونة/);
  const { kids } = await shirt(t);
  assert.match(await t.products.modelBlocked(kids[0].id), /مقاس من موديل/);
  await assert.rejects(t.products.saveModel({ name: 'x', sell_price: 1, cost_price: 0 }, { sizes: [], colors: [] }), /مقاسًا أو لونًا/);
});

test('variants: deleting a model deletes its sizes, undo brings back exactly those', async () => {
  const t = await device();
  const { product, kids } = await shirt(t);
  await t.products.remove(kids[1].id);
  await t.products.remove(product.id);
  assert.equal((await t.products.list({ models: true })).length, 0);
  await t.products.restore(product.id);
  assert.equal((await t.products.variants(product.id)).length, 3);
});

test('variants: a factory barcode is saved on the size it belongs to', async () => {
  const t = await device();
  const { kids } = await shirt(t);
  await t.products.setCode(kids[0].id, '7290000000017');
  assert.equal((await t.products.findByCode('7290000000017')).product.id, kids[0].id);
  await assert.rejects(t.products.setCode(kids[0].id, '7290000000024'), /باركود آخر/);
  await assert.rejects(t.products.setCode(kids[1].id, '7290000000017'));
});

test('variants: an offer on the model counts its sizes together', () => {
  const line = (id, qty = 1000) => makeLine({ id, name: id, sell_price: 5000, cost_price: 0, unit: 'piece' }, { qty });
  const offers = [{ id: 'o', name: '2+1', type: 'bxgy', buy: 2, free: 1, get: 1, target: { kind: 'product', id: 'model' }, active: true }];
  const parentOf = (id) => (id.startsWith('k') ? 'model' : null);
  const off = (lines, o = offers) => applyOffers(lines, o, { today: '2026-12-25', parentOf }).lines.reduce((a, l) => a + (l.discount || 0), 0);
  const one = off([line('model', 3000)]);
  assert.ok(one > 0, 'the offer itself works');
  assert.equal(off([line('k1'), line('k2'), line('k3')]), one);
  assert.equal(off([line('k1'), line('x2'), line('x3')]), 0);
});

test('variants: helpers for ordering and dead stock look at the sizes, not the model', () => {
  const model = { id: 'm', name: 'م', variant: { sizes: ['S'] }, qty: 0, avg_cost: 0 };
  const size = { id: 'k', name: 'م — S', parent_id: 'm', variant: { size: 'S' }, qty: 1000, avg_cost: 100, cost_price: 100, tracked: true };
  assert.deepEqual(reorderPlan([model, size], new Map([['k', 30000]]), { days: 30 }).map((x) => (x.p || x).id), ['k']);
  assert.ok(!deadStock([model, size], { now: Date.now() }).some((x) => (x.p || x).id === 'm'));
});

test('variants: a store order on a model asks for the size instead of guessing', () => {
  const model = { id: 'm', name: 'تيشيرت', sell_price: 5000, cost_price: 0, currency: 'ILS', variant: { sizes: ['S', 'M'] } };
  const c = orderCart({ id: 1, number: 1, items: [{ ref: 'm', name: 'تيشيرت', qty: 2, price: 45, total: 90 }], fee: 0 }, { productById: new Map([['m', model]]) });
  assert.equal(c.lines.length, 0);
  assert.deepEqual(c.choose, [{ product_id: 'm', name: 'تيشيرت', qty: 2000, price: 4500 }]);
});

test('variants: two offline tills sell different sizes and agree after syncing', async () => {
  const server = createFakeServer();
  const shopId = uuid();
  const a = await device({ server, shopId, prefix: 'A' }), b = await device({ server, shopId, prefix: 'B' });
  await a.store.put('shops', { id: shopId, name: 'محل' });
  const { product, kids } = await shirt(a);
  await a.sync(); await b.sync();
  assert.equal((await b.products.variants(product.id)).length, 4);
  await a.sell(kid(kids, 'أحمر', 'S')); await b.sell(kid(kids, 'أسود', 'M'));
  for (const t of [a, b, a]) await t.sync();
  for (const t of [a, b]) {
    const [fam] = await t.products.list({ families: true });
    assert.equal(fam.qty, 3000); assert.deepEqual(fam.variant, { sizes: ['S', 'M'], colors: ['أحمر', 'أسود'] });
  }
});
