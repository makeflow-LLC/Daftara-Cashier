import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { createSyncEngine } from '../src/sync/engine.js';
import { TABLE } from '../src/sync/tables.js';
import { createFakeServer } from './helpers/fake-server.mjs';
import { pendingRows, recentRows, applyPeer } from '../src/sync/nearby.js';
import { toBase32, fromBase32, readSdp, encodeSignal, decodeSignal, toSdp, frames, joiner, helloProblem, FRAME } from '../src/domain/nearby.js';

const PRINT = Array.from({ length: 32 }, (_, i) => (i * 7 % 256).toString(16).padStart(2, '0').toUpperCase()).join(':');
const SDP = ['v=0', 'a=candidate:1 1 udp 2113937151 3f2504e0-4f89-41d3-9a0c-0305e82c3301.local 51234 typ host', 'a=candidate:2 1 udp 2113937151 192.168.1.7 40001 typ host', 'a=candidate:3 1 tcp 1518 192.168.1.7 9 typ host tcptype active',
  'a=ice-ufrag:aB3+', 'a=ice-pwd:abcdefghijklmnopqrstuvwx', `a=fingerprint:sha-256 ${PRINT}`].join('\r\n');

test('the QR code carries what the other device needs and nothing is lost', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 97]) { const b = Array.from({ length: n }, (_, i) => (i * 37) % 256); assert.deepEqual(fromBase32(toBase32(b)), b); }
  const got = readSdp(SDP, ['10.0.0.5', '8.8.8.8']);
  assert.deepEqual(got.hosts[0], { host: '10.0.0.5', port: 51234 });
  assert.ok(!got.hosts.some((x) => x.host === '8.8.8.8'));
  const code = encodeSignal({ kind: 'offer', shopId: 'shop-1', ...got });
  assert.match(code, /^[A-Z2-7]+$/);
  assert.ok(code.length < 260);
  const r = decodeSignal(` ${code.toLowerCase()} `, { shopId: 'shop-1', want: 'offer' });
  assert.deepEqual(r.value, { kind: 'offer', ...got });
  const back = readSdp(toSdp(r.value));
  assert.equal(back.print, PRINT); assert.equal(back.pwd, got.pwd); assert.equal(back.ufrag, got.ufrag);
});

test('a wrong, damaged or foreign code is refused with a reason', () => {
  const code = encodeSignal({ kind: 'offer', shopId: 'shop-1', ...readSdp(SDP) });
  const at = (c, o) => decodeSignal(c, { shopId: 'shop-1', want: 'offer', ...o }).error;
  assert.match(at('7290000000001'), /ليس رمز الاتصال/);
  assert.match(at(`${code.slice(0, 20)}${code[20] === 'A' ? 'B' : 'A'}${code.slice(21)}`), /ناقص/);
  assert.match(at(code.slice(0, -6)), /ناقص/);
  assert.match(at(code, { shopId: 'shop-2' }), /لمحل آخر/);
  assert.ok(at(code, { want: 'answer' }));
  const me = { v: 1, shop: 's', device: 'a', prefix: 'A' };
  assert.equal(helloProblem(me, { ...me, device: 'b', prefix: 'B' }), null);
  assert.ok(helloProblem(me, { ...me, device: 'b' }));
  assert.ok(helloProblem(me, { ...me, device: 'b', prefix: 'B', shop: 'x' }));
});

test('long messages are cut into frames and joined again', () => {
  const m = { t: 'rows', x: 'مرحبا'.repeat(FRAME) };
  const join = joiner(), fs = frames(m, 5);
  assert.ok(fs.length > 1);
  const out = fs.map(join);
  assert.ok(out.slice(0, -1).every((x) => x === null));
  assert.deepEqual(out[out.length - 1], m);
  assert.equal(join('garbage'), null);
  assert.equal(joiner()(fs[1]), null);
});

let n = 0;
function device(server, shopId, prefix) {
  const db = createDb(Dexie, `near-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix, userId: null, deviceName: prefix };
  const store = createStore({ db, clock: makeClock(() => Date.now()), getContext: () => ctx });
  const sync = createSyncEngine({ db, api: server.api({ current: null }), getContext: () => ctx });
  return { db, ctx, store, sync, cursor: 0, skip: new Set() };
}
/** يرسل كل ما ينتظر عند a إلى b كما تفعل القناة. */
async function send(a, b) {
  const { messages, cursor } = await pendingRows(a.db, a.cursor, a.skip);
  a.cursor = cursor;
  for (const m of messages) for (const s of (await applyPeer(b.db, JSON.parse(JSON.stringify(m)), { shopId: b.ctx.shopId })).seqs) b.skip.add(s);
  return messages.length;
}
async function settle(a, b) { for (let i = 0; i < 10; i++) if (!((await send(a, b)) + (await send(b, a)))) return i; throw new Error('never settles'); }

test('two devices without internet see the same goods, stock and invoices', async () => {
  const server = createFakeServer(), shopId = uuid();
  const [a, b] = [device(server, shopId, 'A'), device(server, shopId, 'B')];
  const p = await a.store.put('products', { name: 'سكر', sell_price: 500 });
  await a.store.append('movements', { product_id: p.id, type: 'opening', qty: 10000, unit_cost: 300 });
  await settle(a, b);
  assert.equal((await b.db.stock.get(p.id)).qty, 10000);
  await b.store.append('movements', { product_id: p.id, type: 'sale', qty: -3000 });
  await a.store.append('movements', { product_id: p.id, type: 'sale', qty: -2000 });
  await settle(a, b);
  assert.equal((await a.db.stock.get(p.id)).qty, 5000);
  assert.equal((await b.db.stock.get(p.id)).qty, 5000);
  // من محل آخر، أو جدول لا نعرفه، أو إعدادات المحل: لا تُحفظ
  const none = { changed: 0, seqs: [] };
  assert.deepEqual(await applyPeer(b.db, { table: 'products', p: true, rows: [{ ...p, id: uuid(), shop_id: uuid() }] }, { shopId }), none);
  assert.deepEqual(await applyPeer(b.db, { table: 'outbox', p: true, rows: [{ id: 'x', shop_id: shopId }] }, { shopId }), none);
  assert.deepEqual(await applyPeer(b.db, { table: 'shops', p: true, rows: [{ id: shopId, shop_id: shopId }] }, { shopId }), none);
});

test('both edited the same product: both changes stay, and the devices stop talking about it', async () => {
  const server = createFakeServer(), shopId = uuid();
  const [a, b] = [device(server, shopId, 'A'), device(server, shopId, 'B')];
  await a.store.put('shops', { id: shopId, name: 'بقالة', shop_type: 'grocery' });
  const p = await a.store.put('products', { name: 'سكر', sell_price: 500, cost_price: 300 });
  await a.sync.run({ force: true });
  for (const m of await recentRows(a.db, new Date().toISOString())) await applyPeer(b.db, m, { shopId });
  await a.store.patch('products', p.id, { sell_price: 600 });
  await b.store.patch('products', p.id, { cost_price: 350 });
  await settle(a, b);
  for (const d of [a, b]) { const x = await d.db.products.get(p.id); assert.equal(x.sell_price, 600); assert.equal(x.cost_price, 350); }
  // أحدهما وحده يتصل: الخادم يأخذ عمل الاثنين مرة واحدة
  const sale = await b.store.append('movements', { product_id: p.id, type: 'sale', qty: -1000 });
  await settle(a, b);
  const r = await a.sync.run({ force: true });
  assert.ok(!r.error, String(r.error));
  assert.equal(await a.db.outbox.count(), 0);
  assert.ok(server.tables.get(TABLE.movements.remote).get(sale.id));
  const up = server.tables.get('cashier_products').get(p.id);
  assert.equal(up.sell_price, 600); assert.equal(up.cost_price, 350);
});

test('going back to the old price on the other device is an edit, not “no change”', async () => {
  const server = createFakeServer(), shopId = uuid();
  const [a, b] = [device(server, shopId, 'A'), device(server, shopId, 'B')];
  await a.store.put('shops', { id: shopId, name: 'بقالة', shop_type: 'grocery' });
  const p = await a.store.put('products', { name: 'سكر', sell_price: 500 });
  await a.sync.run({ force: true });
  for (const m of await recentRows(a.db, new Date().toISOString())) await applyPeer(b.db, m, { shopId });
  await a.store.patch('products', p.id, { sell_price: 600 });
  await settle(a, b);
  await b.store.patch('products', p.id, { sell_price: 500 });
  await settle(a, b);
  for (const d of [a, b]) assert.equal((await d.db.products.get(p.id)).sell_price, 500);
});

test('what was already uploaded still reaches a device that missed it, without queueing it again', async () => {
  const server = createFakeServer(), shopId = uuid();
  const [a, b] = [device(server, shopId, 'A'), device(server, shopId, 'B')];
  const c = await a.store.put('customers', { name: 'أحمد' });
  const inv = await a.store.put('invoices', { number: 'A-1', type: 'sale', total: 100 });
  const line = await a.store.append('invoice_lines', { invoice_id: inv.id, name: 'سكر', qty: 1000, total: 100 });
  await a.db.outbox.clear();
  for (const m of await recentRows(a.db, new Date().toISOString())) await applyPeer(b.db, m, { shopId });
  assert.ok(await b.db.customers.get(c.id)); assert.ok(await b.db.invoice_lines.get(line.id));
  assert.equal(await b.db.outbox.count(), 0);
});
