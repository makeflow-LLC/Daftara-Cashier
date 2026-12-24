// «صوّر الرف»: ما يُقبل من جواب النموذج، وما يُقص من الصورة، وإضافة الأصناف بصورها.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseShelf, shelfCategory, cutArea, SHELF_MAX } from '../src/domain/shelf.js';

const item = (o = {}) => ({ name: 'شاي 100 كيس', category: 'مشروبات', price: 9.5, box: [100, 100, 300, 200], ...o });
const parse = (...items) => parseShelf(JSON.stringify({ items, problem: null }));

test('a shelf answer keeps named products with a real place in the picture', () => {
  assert.equal(parseShelf('sorry'), null);
  assert.equal(parseShelf('{"kind":"other"}'), null);
  assert.deepEqual(parse(item()), { items: [item()], problem: null });
  assert.equal(parseShelf(`\`\`\`json\n${JSON.stringify({ items: [item()], problem: 'معتمة' })}\n\`\`\``).problem, 'معتمة');
  const bad = [item({ name: ' ' }), item({ box: [1, 2, 3] }), item({ box: [100, 100, 105, 400] }), item({ box: [300, 200, 100, 100] }), item({ box: ['1', 2, 300, 400] }), null];
  assert.equal(parse(...bad).items.length, 0);
  assert.deepEqual(parse(item({ box: [-20, 5.4, 1200, 300] })).items[0].box, [0, 5, 1000, 300]);
});

test('a product repeated on the shelf comes once, and a page has a limit', () => {
  assert.equal(parse(item({ name: 'المكرونة' }), item({ name: 'مكرونه' })).items.length, 1);
  assert.equal(parse(...Array.from({ length: 50 }, (_, i) => item({ name: `صنف ${i}` }))).items.length, SHELF_MAX);
});

test('a price is a sensible number or nothing', () => {
  const price = (p) => parse(item({ price: p })).items[0].price;
  assert.deepEqual([12, '٣٫٥', 0, -4, 'غالي', null, 1e9].map(price), [12, 3.5, null, null, null, null, null]);
});

test('a suggested category uses the name the shop already has', () => {
  const cats = [{ name: 'المشروبات' }, { name: 'ألبان' }];
  assert.equal(shelfCategory('مشروبات', cats), 'المشروبات');
  assert.equal(shelfCategory('معلبات', cats), 'معلبات');
  assert.equal(shelfCategory('', cats), '');
});

test('the cut is the product alone, centred in a white square, never outside the picture', () => {
  const a = cutArea([250, 250, 750, 500], 1000, 2000, 800);
  assert.equal(a.side, 800);
  assert.ok(Math.abs(a.sx - 240) < 1e-6 && Math.abs(a.sy - 460) < 1e-6 && Math.abs(a.sw - 270) < 1e-6 && Math.abs(a.sh - 1080) < 1e-6);
  assert.ok(Math.abs(a.dw / a.dh - a.sw / a.sh) < 1e-9);
  assert.ok(Math.abs(a.dx * 2 + a.dw - a.side) < 1e-9 && Math.abs(a.dy * 2 + a.dh - a.side) < 1e-9);
  assert.equal(a.small, false);
  const edge = cutArea([0, 0, 1000, 1000], 200, 100, 800);
  assert.deepEqual([edge.sx, edge.sy, edge.sw, edge.sh, edge.side, edge.small], [0, 0, 200, 100, 220, true]);
});
