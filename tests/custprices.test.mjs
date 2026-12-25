// سعر خاص لكل زبون، وسعر أقل من كمية معيّنة، وما أُزيل من السلة قبل الدفع
import test from 'node:test';
import assert from 'node:assert/strict';
import { priceMap, priceLines, specialFor, specialNote, toBase } from '../src/domain/custprices.js';
import { makeLine, makeCustomLine, cartTotals } from '../src/domain/cart.js';
import { applyOffers, offerProblem, offerTitle } from '../src/domain/offers.js';
import { trackSeen, removedFrom, removedLog, removedByPerson } from '../src/domain/removed.js';
import { trailEvents } from '../src/domain/trail.js';
import { createCustomerPrices } from '../src/features/customers/prices-repo.js';
import { device } from './helpers/device.mjs';

const oil = { id: 'oil', name: 'زيت', unit: 'piece', sell_price: 2600, wholesale_price: 2500, cost_price: 2200 };
const box = { id: 'box', product_id: 'oil', name: 'كرتونة', factor: 12000, sell_price: 30000 };
const row = (x) => ({ id: 'r', product_id: 'oil', unit_id: null, price: 2400, currency: 'ILS', updated_at: '1', deleted: false, ...x });
const day = { today: '2026-12-25' };

test('the customer’s own price comes before wholesale and retail, and leaves with the customer', () => {
  const map = priceMap([row()]);
  let lines = [makeLine(oil), makeLine(oil, { pack: box }), makeCustomLine({ amount: 500, key: 'x' })];
  lines = priceLines(lines, { map });
  assert.deepEqual(lines.map((l) => [l.unit_price, !!l.special]), [[2400, true], [28800, true], [500, false]]); // كرتونة بلا سعر خاص: 12 × 24
  assert.deepEqual(priceLines(lines, { map, tier: 'wholesale' }).map((l) => [l.unit_price, !!l.wholesale]), [[2400, false], [28800, false], [500, false]]);
  const back = priceLines(lines, { map: null });
  assert.deepEqual(back.map((l) => l.unit_price), [2600, 30000, 500]);
  assert.ok(!('special' in back[0]) && !('special' in back[0].prices));
  const same = priceLines(back, { map: null });
  assert.equal(same, back, 'لا تغيير ← القائمة نفسها');
  // ما غيّره البائع بيده يبقى
  const typed = [{ ...lines[0], unit_price: 2000, key: `${lines[0].key}:custom` }];
  assert.equal(priceLines(typed, { map: null })[0].unit_price, 2000);
});

test('a carton keeps its own special price, or its normal price when twelve pieces cost more', () => {
  assert.equal(specialFor(priceMap([row(), row({ id: 'b', unit_id: 'box', price: 28000 })]), { product_id: 'oil', unit_id: 'box', factor: 12000 }, 30000), 28000);
  assert.equal(specialFor(priceMap([row({ price: 2550 })]), { product_id: 'oil', unit_id: 'box', factor: 12000 }, 30000), null);
  assert.equal(specialFor(priceMap([row({ deleted: true })]), { product_id: 'oil' }), null);
  assert.equal(priceMap([row(), row({ id: 'z', price: 2300, updated_at: '2' })]).get('oil:').price, 2300);
});

test('a dollar price follows the rate, and is ignored without one', () => {
  const usd = row({ price: 1000, currency: 'USD' });
  assert.equal(toBase(usd, { base: 'ILS', rates: { USD: 3650000 } }), toBase({ price: 1000, currency: 'USD' }, { base: 'ILS', rates: { USD: 3650000 } }));
  assert.ok(toBase(usd, { base: 'ILS', rates: { USD: 3650000 } }) > 1000);
  assert.equal(toBase(usd, { base: 'ILS', rates: {} }), null);
  assert.equal(specialNote({ price: 2100, normal: 2600, cost: 2200 }), 'loss');
  assert.equal(specialNote({ price: 2600, normal: 2600, cost: 2200 }), 'above');
  assert.equal(specialNote({ price: 2400, normal: 2600, cost: 2200 }), null);
});

test('quantity price reaches wholesale and special lines when it is cheaper; other offers do not', () => {
  const vol = { id: 'v', type: 'volume', target: { kind: 'product', id: 'oil' }, qty: 10, price: 2300, unit: null, active: true };
  const pct = { id: 'p', type: 'percent', target: { kind: 'all' }, percent: 500, active: true };
  assert.equal(offerProblem(vol), null);
  assert.ok(offerProblem({ ...vol, qty: 1 }));
  assert.match(offerTitle(vol, { product: 'زيت' }), /من 10 فأكثر الواحدة بـ 23\.00/);
  const total = (lines, offers) => cartTotals(applyOffers(lines, offers, day).lines).total;
  const at = (qty, tier, map = null) => priceLines([makeLine(oil, { qty: qty * 1000, tier })], { tier, map });
  assert.equal(total(at(9, 'retail'), [vol]), 9 * 2600);
  assert.equal(total(at(10, 'retail'), [vol]), 23000);
  assert.equal(total(at(10, 'wholesale'), [vol, pct]), 23000);
  assert.equal(total(at(9, 'wholesale'), [vol, pct]), 9 * 2500);
  assert.equal(total(at(10, 'retail', priceMap([row()])), [vol, pct]), 23000);
  assert.equal(total(at(10, 'retail', priceMap([row({ price: 2200 })])), [vol, pct]), 22000); // سعره الخاص أرخص
  assert.equal(total(at(10, 'retail'), [vol, { ...pct, percent: 2000 }]), 20800); // الأفضل للزبون
  // الدرجة الثانية، والكرتونة لا تُحسب مع القطع
  assert.equal(total(at(50, 'retail'), [vol, { ...vol, id: 'v2', qty: 50, price: 2200 }]), 50 * 2200);
  const cartons = [makeLine(oil, { pack: box, qty: 10000 })];
  assert.equal(total(cartons, [vol]), 300000);
  assert.equal(total(cartons, [{ ...vol, unit: 'box', price: 28000 }]), 280000);
  // سطران للصنف نفسه يُجمعان، وما عليه خصم باليد لا يُمسّ
  const two = [makeLine(oil, { qty: 6000 }), { ...makeLine(oil, { qty: 4000 }), key: 'note', note: 'أزرق' }];
  assert.equal(total(two, [vol]), 23000);
  assert.equal(total([{ ...two[0], qty: 10000, discount: 100 }], [vol]), 25900);
});

test('removed before payment: only what really left the cart', () => {
  const a = makeLine(oil, { qty: 3000 }), b = makeCustomLine({ name: 'تغليف', amount: 500, key: 'k' });
  let seen = trackSeen(null, [a]);
  seen = trackSeen(seen, [a, b]);
  seen = trackSeen(seen, [{ ...a, qty: 1000 }]);
  assert.deepEqual(removedFrom(seen, [{ ...a, qty: 1000 }]), [{ name: 'زيت', qty: 2000, value: 5200 }, { name: 'تغليف', qty: 1000, value: 500 }]);
  // تراجع: عاد كل شيء. وتغيير السعر ليس حذفًا
  assert.deepEqual(removedFrom(seen, [{ ...a, key: `${a.key}:custom`, unit_price: 1000 }, b]), []);
  assert.equal(removedLog([]), null);
  const log = removedLog(removedFrom(seen, []), { number: 'A-0001' });
  assert.deepEqual([log.count, log.value, log.number], [2, 8300, 'A-0001']);
  const e = trailEvents({ audit: [{ id: 'x', user_id: 'm1', action: 'cart_removed', entity: 'invoice', entity_id: 'i', created_at: '2026-12-25T10:00:00Z', data: log }] }, {});
  assert.equal(e[0].invoice, 'i');
  assert.match(e[0].lines[0], /زيت × 3/);
  assert.deepEqual(removedByPerson([...e, { kind: 'sale', by: 'm1', dir: 'in' }, { kind: 'sale', by: null, dir: 'in' }]), [{ by: 'm1', times: 1, value: 8300, sales: 1 }]);
});

test('on the device: saved once, logged, copied to another customer, and kept with the invoice', async () => {
  const d = await device();
  const prices = createCustomerPrices(d);
  const ali = await d.customers.create({ name: 'أبو علي', phone: '' }), omar = await d.customers.create({ name: 'عمر', phone: '' });
  const { product } = await d.products.save({ name: 'زيت', sell_price: 2600, cost_price: 2200, unit: 'piece' }, { qty: 50000 });
  await prices.set(ali.id, { productId: product.id, price: 2400, currency: 'ILS' });
  await prices.set(ali.id, { productId: product.id, price: 2400, currency: 'ILS' });
  await prices.set(ali.id, { productId: product.id, price: 2350, currency: 'ILS' });
  assert.equal(await d.db.customer_prices.count(), 1);
  assert.equal((await prices.list(ali.id))[0].price, 2350);
  assert.equal(await prices.copy(ali.id, omar.id), 1);
  assert.equal(await prices.copy(ali.id, omar.id), 0);
  await prices.remove(ali.id, { productId: product.id });
  assert.equal(await prices.count(ali.id), 0);
  await assert.rejects(prices.set(ali.id, { productId: product.id, price: 0, currency: 'ILS' }));
  const ctx = { customers: new Map([[ali.id, 'أبو علي'], [omar.id, 'عمر']]) };
  const titles = trailEvents({ audit: (await d.db.audit_log.toArray()).filter((a) => a.action === 'customer_price') }, ctx).map((e) => e.title);
  assert.deepEqual(titles.sort(), ['حُذف السعر الخاص لـ أبو علي', 'سعر خاص لـ أبو علي', 'سعر خاص لـ أبو علي', 'أسعار خاصة منسوخة (1) لـ عمر'].sort());

  const map = await prices.mapOf(omar.id);
  const lines = priceLines([makeLine(product, { qty: 2000 })], { map });
  const { invoice } = await d.sales.checkout({ lines, payments: [{ kind: 'cash', method_id: null, amount: 4700 }], customerId: omar.id, removed: [{ name: 'سكر', qty: 1000, value: 400 }] });
  assert.equal(invoice.total, 4700);
  assert.equal((await prices.lastSold(omar.id, product.id)).price, 2350);
  assert.equal(await prices.lastSold(ali.id, product.id), null);
  const gone = (await d.db.audit_log.toArray()).filter((a) => a.action === 'cart_removed');
  assert.deepEqual([gone.length, gone[0].entity_id, gone[0].data.number, gone[0].data.value], [1, invoice.id, invoice.number, 400]);
  await d.sales.logRemoved([]);
  await d.sales.logRemoved([{ name: 'سكر', qty: 1000, value: 400 }]);
  assert.equal((await d.db.audit_log.toArray()).filter((a) => a.action === 'cart_removed').length, 2);
});
