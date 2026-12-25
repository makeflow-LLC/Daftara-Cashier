import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device } from './helpers/device.mjs';
import { createRepsRepo } from '../src/features/staff/reps-repo.js';
import { carName, repsOf, repDay, repText, quietDay } from '../src/domain/reps.js';
import { ROLES, allowed, placeOf, roleFor } from '../src/domain/staff.js';

const FROM = '2020-01-01T00:00:00.000Z', TO = '2999-01-01T00:00:00.000Z';

test('a sales rep sells and collects, and sees neither profit nor all the debts', () => {
  const rep = { id: 'r', role: 'rep', place: 'car' };
  assert.deepEqual(['sell', 'credit', 'see_profit', 'see_debts', 'purchases', 'cash'].map((k) => allowed(rep, k)), [true, true, false, false, false, false]);
  assert.equal(roleFor(ROLES.rep.perms), 'rep');
  assert.deepEqual([placeOf(rep), placeOf({ ...rep, owner: true }), placeOf({ id: 'x' }), placeOf(null)], ['car', null, null, null]);
  assert.equal(carName(' خالد '), 'سيارة خالد');
  const staff = { enabled: true, members: [rep, { id: 'c', role: 'cashier' }, { id: 'o', role: 'rep', active: false }, { id: 'w', role: 'custom', place: 'car2' }] };
  assert.deepEqual(repsOf(staff).map((m) => m.id), ['r', 'w']);
  assert.deepEqual(repsOf({ ...staff, enabled: false }), []);
});

test('what was in the car in the morning, and at the end of a past day', () => {
  const d = (h) => `2026-12-20T${h}:00:00.000Z`;
  const day = repDay({
    invoices: [{ type: 'sale', status: 'final', total: 900, created_at: d('10') }, { type: 'sale', status: 'void', total: 50, created_at: d('11') }, { type: 'sale_return', status: 'final', total: 100, created_at: d('12') }],
    payments: [{ direction: 'in', method_kind: 'cash', amount: 500, invoice_id: 'i', created_at: d('10') }, { direction: 'in', method_kind: 'credit', amount: 400, invoice_id: 'i', created_at: d('10') }, { direction: 'out', method_kind: 'cash', amount: 100, invoice_id: 'j', created_at: d('12') },
      { direction: 'in', method_kind: 'cash', amount: 250, customer_id: 'c', created_at: d('13') }, { direction: 'out', method_kind: 'cash', amount: 5, supplier_id: 's', created_at: d('13') }],
    expenses: [{ amount: 60, created_at: d('14') }],
    movements: [{ product_id: 'p', type: 'transfer_in', qty: 10000, created_at: d('08') }, { product_id: 'p', type: 'sale', qty: -4000, created_at: d('10') }, { product_id: 'p', type: 'sale_return', qty: 1000, created_at: d('12') }, { product_id: 'p', type: 'transfer_out', qty: -2000, created_at: d('15') }, { product_id: 'p', type: 'sale', qty: -1000, created_at: '2026-12-21T09:00:00.000Z' }],
    stock: new Map([['p', 7000], ['q', 0]]), from: d('00'), to: '2026-12-21T00:00:00.000Z',
  });
  assert.deepEqual([day.net, day.count, day.cash, day.credit, day.collected, day.spent, day.handover], [800, 1, 650, 400, 250, 60, 590]);
  assert.deepEqual(day.items, [{ product_id: 'p', start: 3000, loaded: 10000, sold: 3000, back: 2000, other: 0, left: 8000 }]);
  assert.equal(quietDay(day), false);
  const text = repText({ shopName: 'الأمل', name: 'خالد', label: 'أمس', day, names: new Map([['p', 'كولا']]) });
  assert.match(text, /خالد — أمس[\s\S]*كولا: 3 \(بقي 8\)/);
});

test('on the device: he sells from his car, the shop stock does not move, and every correction goes back to the car', async () => {
  const t = await device();
  const { product: p } = await t.products.save({ name: 'كولا', unit: 'piece', cost_price: 200, sell_price: 300 });
  await t.store.append('movements', { product_id: p.id, type: 'opening', qty: 50000, unit_cost: 200 });
  const car = await t.inventory.saveWarehouse({ name: 'سيارة خالد' });
  await t.inventory.transfer({ to: car.id, lines: [{ product_id: p.id, name: 'كولا', qty: 20000 }] });
  t.ctx.userId = 'rep-1'; t.ctx.place = car.id;
  const here = async () => (await t.inventory.stockHere(p.id)).qty;
  assert.equal(await here(), 20000);
  const a = await t.sell(p, 5000);
  const b = await t.sell(p, 2000);
  assert.deepEqual([await here(), await t.qty(p)], [15000 - 2000, 30000]);
  assert.ok((await t.db.stock.get(p.id)).last_sale_at, 'sold by the rep: not a dead product');
  const inv = await t.db.invoices.get((a.invoice || a).id);
  assert.equal(inv.branch_id, car.id);

  // المدير في المحل يلغي فاتورته: البضاعة ترجع إلى السيارة لا إلى الرف
  t.ctx.userId = null; t.ctx.place = null;
  await t.sales.voidInvoice((b.invoice || b).id);
  assert.deepEqual([(await t.db.wh_stock.get([car.id, p.id])).qty, await t.qty(p)], [15000, 30000]);
  // بيع من المحل كالعادة
  await t.sell(p, 1000);
  assert.equal(await t.qty(p), 29000);
  await t.books();

  const reps = createRepsRepo({ db: t.db, getSettings: () => ({ staff: { enabled: true, members: [{ id: 'rep-1', role: 'rep', place: car.id, name: 'خالد' }] } }) });
  const m = reps.list()[0];
  const day = (await reps.days([m], { from: FROM, to: TO })).get('rep-1');
  assert.deepEqual([day.net, day.count, day.handover], [1500, 1, 1500]);
  assert.deepEqual([day.items[0].loaded, day.items[0].sold, day.items[0].left], [20000, 5000, 15000]);
  const lines = await reps.carLines(car.id);
  assert.deepEqual(lines.map((l) => [l.name, l.qty]), [['كولا', 15000]]);
  await t.inventory.transfer({ from: car.id, lines });
  assert.deepEqual([(await t.db.wh_stock.get([car.id, p.id])).qty, await t.qty(p)], [0, 44000]);
});
