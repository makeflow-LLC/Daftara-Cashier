import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockSkew, ownClock, gapText, aheadInvoices } from '../src/domain/clock.js';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { uuid } from '../src/core/ids.js';
import { createSupabase } from '../src/sync/supabase.js';

const NOW = Date.parse('2026-12-25T22:14:00Z'); // 00:14 in Gaza, 26 December
const HOUR = 3600000;

test('clock: skew is measured at the middle of the request, and only from a usable reply', () => {
  assert.equal(clockSkew(new Date(NOW).toUTCString(), NOW - 1000, NOW + 1000), 0);
  assert.equal(clockSkew(new Date(NOW).toUTCString(), NOW + 10 * HOUR, NOW + 10 * HOUR), 10 * HOUR);
  assert.equal(clockSkew(null, NOW, NOW), null);
  assert.equal(clockSkew('soon', NOW, NOW), null);
  assert.equal(clockSkew(new Date(NOW).toUTCString(), NOW, NOW + 20000), null); // slow reply
  assert.equal(clockSkew(new Date(NOW).toUTCString(), NOW, NOW - HOUR), null);  // clock changed meanwhile
});

test('clock: only a gap that can move a sale to another day is reported', () => {
  assert.equal(ownClock(undefined), null);
  assert.equal(ownClock(null), null);
  assert.equal(ownClock(4 * 60000), null);
  assert.deepEqual(ownClock(10 * HOUR + 2000), { ahead: true, gap: '10 ساعات' });
  assert.deepEqual(ownClock(-HOUR), { ahead: false, gap: 'ساعة' });
  assert.equal(gapText(35 * 60000), '35 دقيقة');
  assert.equal(gapText(72 * HOUR), '3 أيام');
});

test('clock: invoices from the future name the device whose clock is ahead', () => {
  const inv = (number, ms) => ({ number, created_at: new Date(NOW + ms).toISOString() });
  assert.equal(aheadInvoices([inv('A-0001', -HOUR), inv('B-0002', 60000)], NOW), null);
  assert.deepEqual(aheadInvoices([inv('A-0001', -HOUR), inv('B-0002', 9 * HOUR), inv('B-R0001', 3 * HOUR)], NOW), { count: 2, devices: ['B'] });
});

test('the client hands over the server time of every reply, and lives without it', async () => {
  const got = [];
  const make = (headers) => createSupabase({ url: 'https://x.test', anonKey: 'anon', loadSession: async () => null, onServerDate: (d) => got.push(d),
    fetchImpl: async () => ({ ok: true, status: 200, headers, text: async () => '[]' }) });
  await make(new Headers({ date: 'Fri, 25 Dec 2026 22:14:00 GMT' })).rest.select('cashier_products', {});
  await make(new Headers()).rest.select('cashier_products', {});
  await make(undefined).rest.select('cashier_products', {});
  assert.deepEqual(got, ['Fri, 25 Dec 2026 22:14:00 GMT']);
});

test('clock put right after closing: the drawer opened again counts the rest of the day', async () => {
  const db = createDb(Dexie, `clock-${Date.now()}`), ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  let ahead = 10 * HOUR, tick = 0;
  const clock = () => new Date(Date.now() + ahead + tick++).toISOString();
  const store = createStore({ db, clock, getContext: () => ctx });
  const cash = createCashRepo({ db, store, clock, getContext: () => ctx });
  const pay = async (amount) => store.append('payments', { cash_session_id: (await cash.openSession()).id, method_kind: 'cash', direction: 'in', amount, base_amount: amount, currency: 'ILS' });
  await cash.open(10000);
  await pay(5000);
  await cash.close(15000);
  ahead = 0;
  await cash.open(15000);
  await pay(700);
  const s = await cash.summary();
  assert.equal(s.virtual, false);
  assert.equal(s.expectedCash, 15700);
  // والإغلاق التالي بلا فرق
  assert.equal((await cash.close(15700)).difference, 0);
});
