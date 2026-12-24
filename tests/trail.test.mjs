// سجل التعديلات وصندوق كل موظف.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { createExpenseRepo } from '../src/features/expenses/repo.js';
import { createTrailRepo } from '../src/features/trail/repo.js';
import { makeCustomLine } from '../src/domain/cart.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { trailRow, foldRows, staffChanges, filterTrail, trailEvents } from '../src/domain/trail.js';
import { openSessions, sessionEnd, splitDrawers, drawerFinder } from '../src/domain/cash.js';

const A = uuid(), B = uuid();
const staff = { enabled: true, owner: { name: 'أبو محمد', pin: { salt: 's', hash: 'OWNERHASH' } }, members: [{ id: A, name: 'سامي', role: 'cashier', pin: { salt: 'x', hash: 'SAMIHASH' } }, { id: B, name: 'رامي', role: 'cashier', pin: { salt: 'y', hash: 'RAMIHASH' } }] };

async function setup({ drawers = false } = {}) {
  const db = createDb(Dexie, `trail-${uuid()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A', userId: null, drawer: drawers ? 'owner' : null };
  const settings = { staff };
  const deps = { db, clock: makeClock(), getContext: () => ctx, getSettings: () => settings };
  deps.store = createStore({ ...deps, trail: { row: trailRow, fold: foldRows } });
  const cashM = await deps.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const as = (id) => { ctx.userId = id; ctx.drawer = drawers ? id || 'owner' : null; };
  const sales = createSaleRepo(deps);
  const sell = (amount) => sales.checkout({ lines: [makeCustomLine({ name: 'بضاعة', amount, key: uuid() })], payments: [{ kind: 'cash', method_id: cashM.id, amount }] });
  return { ...deps, ctx, settings, cashM, as, sell, sales, products: createProductRepo(deps), customers: createCustomerRepo(deps), cash: createCashRepo(deps), expenses: createExpenseRepo(deps), trail: createTrailRepo(deps) };
}
const START = '2000-01-01T00:00:00.000Z';

test('every edit and delete leaves one line: who, what it was, what it became', async () => {
  const t = await setup();
  const { product } = await t.products.save({ name: 'سكر', sell_price: 400, cost_price: 300, unit: 'piece' });
  assert.equal(await t.db.audit_log.count(), 0, 'creating is not an edit');
  t.as(A);
  await t.products.save({ ...product, name: 'سكر أبيض', sell_price: 450 });
  await t.products.save({ ...(await t.db.products.get(product.id)) });
  let log = await t.db.audit_log.toArray();
  assert.equal(log.length, 1, 'saving with no change writes nothing');
  assert.deepEqual([log[0].action, log[0].entity, log[0].user_id, log[0].data.changes], ['edit', 'product', A, { name: ['سكر', 'سكر أبيض'] }]);
  const c = await t.customers.create({ name: 'أبو علي', phone: '0599' });
  await t.store.patch('customers', c.id, { credit_limit: 50000 });
  await t.store.remove('customers', c.id);
  const ev = await t.trail.events(START);
  assert.deepEqual(ev.map((e) => e.title), ['حُذف: الزبون أبو علي', 'تعديل: الزبون أبو علي', 'سكر أبيض', 'تعديل: الصنف سكر أبيض'].sort((x, y) => ev.findIndex((e) => e.title === x) - ev.findIndex((e) => e.title === y)));
  assert.ok(ev.every((e) => e.by === A));
  assert.match(ev.find((e) => e.kind === 'price').lines[0], /السعر: .*4.00.* ← .*4.50/);
  assert.match(ev.find((e) => e.title.startsWith('تعديل: الزبون')).lines[0], /حد الدين: فارغ ← .*500/);
  assert.equal(filterTrail(ev, { kind: 'delete' }).length, 1);
  assert.equal(filterTrail(ev, { by: null }).length, 0);
  assert.equal(filterTrail(ev, { text: 'أبو علي' }).length, 2);
});

test('a failed save leaves no trace, and a big change is one line', async () => {
  const t = await setup();
  const ids = [];
  await t.store.write(async (w) => { for (let i = 0; i < 30; i++) ids.push((await w.put('products', { name: `ص${i}`, sell_price: 100 })).id); });
  await assert.rejects(t.store.write(async (w) => { await w.patch('products', ids[0], { name: 'س' }); throw new Error('x'); }));
  assert.equal(await t.db.audit_log.count(), 0);
  await t.store.write(async (w) => { for (const id of ids) await w.patch('products', id, { low_stock: 5000 }); });
  const [row] = await t.db.audit_log.toArray();
  assert.deepEqual([await t.db.audit_log.count(), row.action, row.data.count, row.data.fields], [1, 'bulk_edit', 30, ['low_stock']]);
  await t.store.write(async (w) => { await w.patch('products', ids[0], { name: 'أ' }); await w.patch('products', ids[0], { name: 'ب' }); });
  const last = (await t.db.audit_log.toArray()).find((a) => a.action === 'edit');
  assert.deepEqual(last.data.changes.name, ['ص0', 'ب'], 'two steps of one save are one change');
});

test('staff and settings: what changed is written, never the PIN or its hash', async () => {
  const next = { ...staff, members: [{ ...staff.members[0], role: 'custom', perms: ['sell', 'discount'], pv: 2, pin: { salt: 'n', hash: 'NEWHASH' } }] };
  assert.deepEqual(staffChanges(staff, next).map((x) => `${x.who}: ${x.what}`), ['سامي: تغيّر الرمز', 'سامي: أُعطي: يعطي خصمًا ويغيّر السعر', 'رامي: حُذف']);
  const row = trailRow('shops', { id: 's', name: 'م', settings: { staff, raff: { key: 'SECRET1' } } }, { id: 's', name: 'م', settings: { staff: next, raff: { key: 'SECRET2' }, cashierDrawers: true } });
  assert.doesNotMatch(JSON.stringify(row), /HASH|SECRET|salt/);
  assert.deepEqual(row.data.settings, [{ k: 'cashierDrawers', to: true }]);
  assert.equal(trailRow('shops', { id: 's', name: 'م', settings: { raff: 1 } }, { id: 's', name: 'م', settings: { raff: 2 } }), null, 'unlisted settings are not logged');
  const [e] = trailEvents({ audit: [{ ...row, id: '1', created_at: START, user_id: null }] }, {});
  assert.deepEqual([e.kind, e.lines[0]], ['settings', 'صندوق لكل موظف: شُغّل']);
});

test('voids, deleted payments and drawer differences appear once each', async () => {
  const t = await setup();
  const r = await t.sell(5000);
  t.as(B);
  await t.sales.voidInvoice(r.invoice.id);
  const c = await t.customers.create({ name: 'هدى' });
  await t.customers.addDebt(c.id, 3000);
  await t.customers.voidEntry((await t.customers.get(c.id)).entries[0]);
  await t.cash.close(700);
  const ev = await t.trail.events(START);
  assert.deepEqual(ev.map((e) => [e.kind, e.by]), [['cash', B], ['delete', B], ['delete', B]]);
  assert.match(ev[0].title, /^زيادة في الصندوق/);
  assert.match(ev[1].title, /حُذف دين من حساب الزبون هدى/);
  assert.match(ev[2].title, /أُلغيت فاتورة A-/);
});

test('a drawer per cashier: each counts his own cash and the shop sees the total', async () => {
  const t = await setup({ drawers: true });
  await t.sell(1000);
  t.as(A); await t.sell(2000); await t.cash.open(500); await t.sell(3000);
  await t.expenses.save({ category: 'rent', amount: 400, method: t.cashM });
  t.as(B); await t.sell(4000);
  assert.equal((await t.cash.summary()).expectedCash, 4000);
  assert.equal((await t.cash.summary(A)).expectedCash, 500 + 3000 - 400, 'opening counts the whole drawer');
  const all = await t.cash.overview();
  assert.deepEqual([all.total, all.drawers.length], [1000 + 3100 + 4000, 3]);
  const closed = await t.cash.close(3900);
  assert.deepEqual([closed.difference, closed.session.expected.user, closed.session.closed_by], [-100, B, B]);
  assert.equal(await t.cash.anyOpen(), true, 'closing one drawer leaves the others open');
  assert.equal((await t.cash.summary(A)).expectedCash, 3100);
  assert.equal((await t.cash.overview()).total, 1000 + 3100);
  t.as(null);
  await t.cash.close(3100, null, A); // صاحب المحل يغلق صندوق سامي عنه
  assert.equal(await t.cash.anyOpen(), false);
  assert.deepEqual((await t.cash.history(30, A)).map((s) => s.difference), [0]);
  const ev = await t.trail.events(START);
  assert.deepEqual(ev.filter((e) => e.kind === 'cash').map((e) => e.lines[0]), ['صندوق رامي']);
  // رجع الدرج واحدًا: ما أُغلق على أصحابه لا يُعدّ ثانية
  t.ctx.drawer = null;
  assert.equal((await t.cash.summary()).expectedCash, 1000);
});

test('sessions of different drawers do not close each other; switching systems does', () => {
  const s = (id, user, opened_at, closed_at = null) => ({ id, opened_at, closed_at, opening_cash: 0, ...(user ? { expected: { user } } : {}) });
  const at = (h) => `2026-12-05T${String(h).padStart(2, '0')}:00:00.000Z`;
  const list = [s('a', 'u1', at(8)), s('b', 'u2', at(9), at(11)), s('old', null, at(7))];
  assert.deepEqual(openSessions(list).map((x) => x.id), ['a']);
  assert.equal(sessionEnd(list[2], list), at(8), 'the shared drawer ends when a cashier starts his own');
  const find = drawerFinder(list);
  assert.deepEqual([find('u1', at(10)), find('u2', at(10)), find('u2', at(12)), find(null, at(10))], ['u1', 'u2', null, null]);
  const parts = splitDrawers([{ at: at(10), delta: 5, by: 'u1' }, { at: at(12), delta: 7, by: 'u2' }], list);
  assert.deepEqual(parts.map((p) => [p.key, p.flows.length, p.sessions.length]), [[null, 1, 1], ['u1', 1, 1], ['u2', 0, 1]]);
});

test('movements log: every money move and addition once, with who, amount and direction', async () => {
  const t = await setup();
  const { bornRow } = await import('../src/domain/trail.js');
  t.store = createStore({ ...t, trail: { row: trailRow, fold: foldRows, born: bornRow } });
  const deps = { ...t };
  const products = createProductRepo(deps), customers = createCustomerRepo(deps), sales = createSaleRepo(deps), expenses = createExpenseRepo(deps);
  t.as(A);
  await products.save({ name: 'سكر', sell_price: 400, cost_price: 300, unit: 'piece' });
  const c = await customers.create({ name: 'أبو علي' });
  const line = () => makeCustomLine({ name: 'بضاعة', amount: 3000, key: uuid() });
  const s1 = await sales.checkout({ lines: [line()], customerId: c.id, payments: [{ kind: 'cash', method_id: t.cashM.id, amount: 1000 }, { kind: 'credit', amount: 2000 }] });
  t.as(null);
  await customers.recordPayment(c.id, 500);
  await expenses.save({ category: 'rent', amount: 2000 });
  await t.store.append('customer_entries', { customer_id: c.id, type: 'adjustment', amount: 700, created_at: '2024-01-05T10:00:00.000Z' });
  const since = new Date(Date.now() - 9 * 86400000).toISOString();
  let ev = await t.trail.moves(since);
  const one = (re) => { const l = ev.filter((e) => re.test(e.title)); assert.equal(l.length, 1, `${re}: ${ev.map((e) => e.title).join(' | ')}`); return l[0]; };
  assert.deepEqual([one(/^بيع/).by, one(/^بيع/).amount, one(/^بيع/).dir], [A, 3000, 'in']);
  assert.equal(one(/^بيع/).lines[0], 'أبو علي');
  assert.match(one(/^بيع/).lines[1], /^نقدًا \+ دين .*20\.00/, 'only what was really paid');
  assert.deepEqual([one(/^دفعة من أبو علي/).by, one(/^دفعة من/).amount, one(/^دفعة من/).dir], [null, 500, 'in']);
  assert.deepEqual([one(/^مصروف/).amount, one(/^مصروف/).dir], [2000, 'out']);
  assert.equal(one(/^صنف جديد: سكر/).by, A);
  assert.equal(one(/^زبون جديد: أبو علي/).by, A);
  assert.match(one(/^دين بتاريخ قديم: أبو علي/).lines.join(' '), /05\/01\/2024/);
  assert.ok(!(await t.trail.events(since)).some((e) => e.kind === 'add'), 'additions are not edits');
  // تعديل الفاتورة: البيعة سطر واحد بمبلغها الجديد، ومعه سطر التعديل
  await sales.checkout({ lines: [{ ...line(), unit_price: 2500 }], customerId: c.id, payments: [{ kind: 'cash', method_id: t.cashM.id, amount: 1000 }, { kind: 'credit', amount: 1500 }], replaces: s1.invoice.id });
  ev = await t.trail.moves(since);
  assert.equal(one(/^بيع/).amount, 2500); one(/^عُدّلت فاتورة/);
  assert.ok(ev.every((e, i) => !i || ev[i - 1].at >= e.at), 'newest first');
  // استيراد مئات الأصناف سطر واحد
  await t.store.write(async (w) => { for (let i = 0; i < 40; i++) await w.put('products', { name: `ص${i}`, sell_price: 100 }); });
  ev = await t.trail.moves(since);
  assert.match(one(/^أُضيف معًا/).title, /40/);
});
