import { test } from 'node:test';
import assert from 'node:assert/strict';
import { giftCode, giftName, isGift, cleanCoupon, findCoupon, couponProblem, couponDiscount, couponUse } from '../src/domain/gifts.js';
import { isValidEan } from '../src/domain/product.js';
import { buildNotes, buildSale } from '../src/domain/cart.js';

test('gift codes are printable EAN-13 numbers and the invoice shows only the last digits', () => {
  let n = 0;
  const code = giftCode(() => n++ % 10);
  assert.equal(code.length, 13);
  assert.ok(isValidEan(code));
  assert.ok(!giftName(code).includes(code));
  assert.ok(isGift({ source: 'gift' }) && !isGift({ source: 'daftara' }) && !isGift(null));
});

test('coupon codes are read whatever the case or digits, and checked', () => {
  const r = cleanCoupon({ id: 'a', code: ' eid١٠ ', type: 'percent', value: 1000, min: 5000, until: '2026-12-31', limit: 2 });
  assert.equal(r.value.code, 'EID10');
  const settings = { coupons: [r.value] };
  assert.equal(findCoupon(settings, 'eid10').id, 'a');
  assert.equal(findCoupon(settings, ''), null);
  assert.ok(cleanCoupon({ id: 'b', code: 'EID10', type: 'amount', value: 100 }, settings.coupons).error);
  assert.ok(cleanCoupon({ id: 'b', code: 'X', type: 'amount', value: 100 }).error);
  assert.ok(cleanCoupon({ id: 'b', code: 'XYZ', type: 'percent', value: 10001 }).error);
  const c = r.value, ok = { subtotal: 6000, today: '2026-12-31', used: 1 };
  assert.equal(couponProblem(c, ok), null);
  assert.ok(couponProblem(c, { ...ok, today: '2027-01-01' }));
  assert.ok(couponProblem(c, { ...ok, subtotal: 4999 }));
  assert.ok(couponProblem(c, { ...ok, used: 2 }));
  assert.ok(couponProblem({ ...c, active: false }, ok));
});

test('an amount coupon never exceeds the goods, and use is counted from standing invoices', () => {
  assert.deepEqual(couponDiscount({ code: 'A', type: 'amount', value: 5000 }, 3000), { type: 'amount', value: 3000, coupon: 'A' });
  const inv = (x) => ({ type: 'sale', status: 'final', discount: 100, total: 900, notes: { coupon: 'A' }, ...x });
  assert.deepEqual(couponUse([inv(), inv({ status: 'void' }), inv({ notes: null }), inv({ type: 'sale_return' })]).get('A'), { count: 1, discount: 100, total: 900 });
});

test('the invoice remembers its coupon', () => {
  assert.deepEqual(buildNotes(null, [], null, null, 0, 'A'), { coupon: 'A' });
  assert.equal(buildNotes(null, []), null);
  const line = { product_id: 'p', name: 'x', qty: 1000, unit_price: 1000, discount: 0, unit_cost: 0, factor: 1000, unit: 'piece' };
  let id = 0;
  const env = { newId: () => String(++id), now: '2026-12-25T10:00:00.000Z', prefix: 'A', seq: 1 };
  const r = buildSale({ lines: [line], discount: { type: 'percent', value: 1000, coupon: 'A' }, coupon: 'A', payments: [{ kind: 'cash', amount: 900 }] }, env);
  assert.equal(r.invoice.total, 900);
  assert.equal(r.invoice.notes.coupon, 'A');
});
