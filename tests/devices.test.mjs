// جهازان على محل واحد يعملان بلا إنترنت ثم يتزامنان: الإلغاء مرتين، فتح الصندوق مرتين. وفواتير أقدم من ربط الحبة بالكرتونة.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { createSyncEngine } from '../src/sync/engine.js';
import { createFakeServer } from './helpers/fake-server.mjs';
import { makeLine, cartFromInvoice, netLineTotals } from '../src/domain/cart.js';
import { purchaseLine } from '../src/domain/inventory.js';
import { openSessions } from '../src/domain/cash.js';
import { balances, simulateDrawer, DRAWER } from '../src/domain/accounting.js';
import { rescaleLines, linkEvents } from '../src/domain/link.js';
import { stockValue } from '../src/domain/stock.js';
import { uuid, derivedUuid } from '../src/core/ids.js';
import { makeClock, merge3 } from '../src/domain/merge.js';
import { restoreBackup, exportBackup } from '../src/core/backup.js';
import { createSupabase, HttpError } from '../src/sync/supabase.js';
import { createMigrateRepo } from '../src/features/tools/migrate-repo.js';
import { plansPaid } from '../src/domain/installments.js';
import { agingOf } from '../src/domain/ledger.js';
import { createExpenseRepo } from '../src/features/expenses/repo.js';
import { createLoyaltyRepo } from '../src/features/loyalty/repo.js';
import { incomeStatement } from '../src/domain/accounting.js';
import { centerReport } from '../src/domain/centers.js';

let n = 0;
async function device({ shopId = uuid(), server = null, prefix = 'A' } = {}) {
  const db = createDb(Dexie, `dev-${++n}-${Date.now()}`);
  const ctx = { shopId, deviceId: uuid(), prefix, userId: null, deviceName: prefix };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const settings = {};
  const deps = { db, store, getContext: () => ctx, clock, getSettings: () => settings, saveSettings: async (p) => { Object.assign(settings, p); } };
  const inventory = createInventoryRepo(deps), customers = createCustomerRepo(deps);
  const t = {
    db, store, ctx, clock, inventory, customers, products: createProductRepo(deps), sales: createSaleRepo(deps), cash: createCashRepo(deps),
    accounting: createAccountingRepo({ ...deps, inventory, customers }),
  };
  if (server) {
    const session = { current: null };
    t.session = session;
    const api = t.api = server.api(session);
    const engine = t.engine = createSyncEngine({ db, api, getContext: () => ctx, emit: () => {} });
    t.sync = async () => {
      if (!session.current) await api.auth.signInAnonymously();
      server.members.get(shopId)?.add(session.current.user_id);
      const r = await engine.run();
      assert.ok(!r.error, String(r.error));
      assert.equal(await db.outbox.count(), 0);
    };
  }
  return t;
}
async function pair() {
  const server = createFakeServer();
  const a = await device({ server });
  const b = await device({ server, shopId: a.ctx.shopId, prefix: 'B' });
  await a.store.put('shops', { id: a.ctx.shopId, name: 'بقالة', shop_type: 'grocery' });
  a.cashMethod = b.cashMethod = await a.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const both = async () => { await a.sync(); await b.sync(); await a.sync(); };
  return { server, a, b, both };
}
const stock = async (t, id) => (await t.db.stock.get(id))?.qty ?? 0;
const cashNet = async (t) => (await t.db.payments.toArray()).filter((p) => p.method_kind === 'cash').reduce((x, p) => x + (p.direction === 'in' ? p.amount : -p.amount), 0);
const sell = async (t, product, qty, pay) => t.sales.checkout({ lines: [makeLine(product, { qty })], ...pay });

test('derived ids: valid, stable, and different for different seeds', () => {
  const ids = new Set();
  for (let i = 0; i < 20000; i++) ids.add(derivedUuid(`void:${i}`));
  assert.equal(ids.size, 20000);
  for (const x of [...ids].slice(0, 200)) assert.match(x, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(derivedUuid('void:x'), derivedUuid('void:x'));
});

test('two devices void the same sale, purchase and payment offline: everything is reversed once', async () => {
  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const c = await a.customers.create({ name: 'أم أحمد' });
  const s = await a.inventory.saveSupplier({ name: 'أبو خالد' });
  const sale = await sell(a, product, 2000, { customerId: c.id, payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 500 }, { kind: 'credit', amount: 1500 }] });
  const buy = await a.inventory.savePurchase({ lines: [purchaseLine(product, { qty: 4000, unitCost: 500 })], supplierId: s.id, paid: 'cash' });
  await a.customers.recordPayment(c.id, 300, a.cashMethod);
  const pay = (await a.customers.get(c.id)).entries.find((e) => e.type === 'payment');
  await both();
  for (const t of [a, b]) {
    await t.sales.voidInvoice(sale.invoice.id);
    await t.inventory.voidPurchase(buy.invoice.id, 'خطأ');
    await t.customers.voidEntry(pay);
  }
  await both();
  for (const t of [a, b]) {
    assert.equal(await stock(t, product.id), 10000);
    assert.equal(await cashNet(t), 0);
    assert.equal(await t.customers.balance(c.id), 0);
    assert.equal((await t.db.supplier_entries.toArray()).reduce((x, e) => x + e.amount, 0), 0);
  }
  // تراجع ثم إلغاء من جديد: ليس الإلغاء الأول نفسه
  const undo = (await a.db.customer_entries.toArray()).find((e) => e.note === `void:${pay.id}`);
  await a.customers.voidEntry(undo);
  assert.equal(await a.customers.balance(c.id), -300);
  await a.customers.voidEntry(pay);
  assert.equal(await a.customers.balance(c.id), 0);
  assert.equal(await cashNet(a), 0);
});

test('one device voids while the other edits: the goods come back once and the new invoice stands', async () => {
  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const sale = await sell(a, product, 2000, { payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 2000 }] });
  await both();
  await a.sales.voidInvoice(sale.invoice.id);
  await sell(b, product, 3000, { replaces: sale.invoice.id, payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 3000 }] });
  await both();
  for (const t of [a, b]) {
    assert.equal(await stock(t, product.id), 7000);
    assert.equal(await cashNet(t), 3000);
  }
});

test('two devices open the drawer offline: one drawer, one close ends it on both, books agree', async () => {
  const { a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 100000 });
  await both();
  await a.cash.open(20000);
  await new Promise((r) => setTimeout(r, 5));
  await b.cash.open(30000);
  await both();
  await sell(a, product, 10000, { payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 10000 }] });
  await both();
  for (const t of [a, b]) {
    const s = await t.cash.summary();
    assert.deepEqual([s.opening, s.expectedCash, s.doubleOpen], [30000, 40000, true]);
  }
  await a.cash.close(40000);
  await both();
  for (const t of [a, b]) {
    const s = await t.cash.summary();
    assert.deepEqual([s.virtual, s.expectedCash], [true, 0]);
    const books = balances((await t.accounting.books()).entries);
    assert.equal(books.get(DRAWER) || 0, 0);
    assert.equal(books.get('cash_diff') || 0, 0);
  }
  // يوم جديد: الفتح يعمل ولو بقيت الجلسة القديمة بلا إغلاق
  await b.cash.open(1000);
  assert.equal((await b.cash.summary()).expectedCash, 1000);
  assert.equal(openSessions(await b.db.cash_sessions.toArray()).length, 1);
});

test('drawer sessions: a fast clock on the closing device does not hide the next opening; a second count is not a difference', () => {
  const at = (h, m = 0) => new Date(2026, 11, 22, h, m).toISOString();
  const closed = { id: 'c', opened_at: at(8), closed_at: at(14, 10), opening_cash: 0, counted: { cash: 100 } };
  const next = { id: 'n', opened_at: at(14, 5), closed_at: null, opening_cash: 50 };
  assert.deepEqual(openSessions([closed, next]), []);
  assert.deepEqual(openSessions([closed, { ...next, expected: { after: 'c' } }]).map((s) => s.id), ['n']);
  // الجهازان عدّا الدرج نفسه وأغلقاه بلا إنترنت
  const sim = simulateDrawer({
    flows: [{ at: at(10), delta: 100 }],
    sessions: [{ id: 'a', opened_at: at(8), closed_at: at(20), opening_cash: 200, counted: { cash: 300 } }, { id: 'b', opened_at: at(8, 1), closed_at: at(20, 5), opening_cash: 200, counted: { cash: 300 } }],
    now: at(21),
  });
  assert.equal(sim.balance, 0);
  assert.equal(sim.steps.filter((s) => s.kind === 'close').reduce((x, s) => x + s.counted - s.before, 0), 0);
});

async function linked({ legacy = false, warehouse = false } = {}) {
  const t = await device();
  t.cashMethod = await t.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product: carton } = await t.products.save({ name: 'بسكوت', barcode: '6251111000001', sell_price: 4800, cost_price: 2400 });
  t.sup = await t.inventory.saveSupplier({ name: 'أبو خالد' });
  const wh = warehouse ? await t.store.put('branches', { name: 'المخزن', is_main: false }) : null;
  t.buy = await t.inventory.savePurchase({ lines: [purchaseLine(carton, { qty: 5000, unitCost: 2400 })], supplierId: t.sup.id, paid: 'credit', branchId: wh?.id });
  if (!warehouse) t.sale = await sell(t, carton, 1000, { payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 4800 }] });
  await new Promise((r) => setTimeout(r, 3));
  await t.products.linkPiece({ cartonId: carton.id, pieceBarcode: '6251111000099', count: 24000 });
  if (legacy) { // كما كتبتها الإصدارات السابقة: بلا وسم ولا سطر في سجل العمليات
    await t.db.audit_log.clear();
    await t.db.movements.toCollection().modify((m) => { if (m.ref_type === 'link') m.ref_type = null; });
  }
  t.id = carton.id; t.wh = wh;
  return t;
}

for (const legacy of [false, true]) {
  test(`link piece to carton: older invoices are returned, voided and edited in pieces${legacy ? ' (linked by an older version)' : ''}`, async () => {
    const t = await linked({ legacy });
    assert.equal(await stock(t, t.id), 96000);
    // مرتجع كرتونتين للتاجر: 48 حبة وثمن كرتونتين
    const r = await t.inventory.purchaseReturnable(t.buy.invoice.id);
    const back = await t.inventory.returnPurchase(t.buy.invoice.id, [{ line: r.rows[0].line, qty: 2000 }], 'credit');
    assert.equal(back.total, 4800);
    assert.equal(await stock(t, t.id), 48000);
    assert.equal((await t.inventory.purchaseReturnable(t.buy.invoice.id)).rows[0].returnable, 3000);
    await assert.rejects(() => t.inventory.returnPurchase(t.buy.invoice.id, [{ line: r.rows[0].line, qty: 3000 }], 'credit')); // 72 حبة والموجود 48
    // تعديل فاتورة البيع القديمة بلا تغيير: لا يتغير المخزون. ثم إلغاؤها: ترجع كرتونة = 24 حبة
    const pv = await t.sales.voidPreview(t.sale.invoice.id);
    const edited = await t.sales.checkout({ ...cartFromInvoice(pv.invoice, pv.lines), replaces: t.sale.invoice.id, payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 4800 }] });
    assert.equal(await stock(t, t.id), 48000);
    await t.sales.voidInvoice(edited.invoice.id);
    assert.equal(await stock(t, t.id), 72000);
    assert.equal((await t.db.stock.get(t.id)).avgCost, 100);
  });
}

test('link piece to carton: voiding the old purchase empties the stock; a sale return brings back 24 pieces', async () => {
  const t = await linked();
  const ret = await t.sales.returnable(t.sale.invoice.id);
  await t.sales.processReturn(t.sale.invoice.id, [{ line: ret.lines[0], qty: 1000 }], 'cash');
  assert.equal(await stock(t, t.id), 120000);
  await t.inventory.voidPurchase(t.buy.invoice.id, 'خطأ');
  assert.equal(await stock(t, t.id), 0);
  assert.equal((await t.db.supplier_entries.toArray()).reduce((x, e) => x + e.amount, 0), 0);
});

test('link piece to carton: warehouse stock is converted too, and its old purchase can be voided', async () => {
  const t = await linked({ warehouse: true });
  const w = async () => t.db.wh_stock.get([t.wh.id, t.id]);
  assert.deepEqual([(await w()).qty, (await w()).avgCost], [120000, 100]);
  await t.inventory.voidPurchase(t.buy.invoice.id, 'خطأ');
  assert.equal((await w()).qty, 0);
});

test('link piece to carton: with no stock the average drops to the piece, and the books see no gain or loss', async () => {
  const t = await device();
  const { product } = await t.products.save({ name: 'بسكوت', barcode: '6251111000001', sell_price: 4800, cost_price: 2400 }, { qty: 5000 });
  const before = balances((await t.accounting.books()).entries);
  await t.products.linkPiece({ cartonId: product.id, pieceBarcode: '6251111000099', count: 24000 });
  const after = balances((await t.accounting.books()).entries);
  for (const k of ['capital', 'stock_diff', 'inventory']) assert.equal(after.get(k) || 0, before.get(k) || 0, k);

  const e = await device();
  e.cashMethod = await e.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product: p } = await e.products.save({ name: 'شاي', barcode: '6251111000002', sell_price: 4800, cost_price: 2400 }, { qty: 1000 });
  await sell(e, p, 1000, { payments: [{ kind: 'cash', method_id: e.cashMethod.id, amount: 4800 }] });
  await e.products.linkPiece({ cartonId: p.id, pieceBarcode: '6251111000098', count: 24000 });
  const s = await e.db.stock.get(p.id);
  assert.deepEqual([s.qty, s.avgCost], [0, 100]);
  assert.equal(stockValue(s.qty, s.avgCost), 0);
});

test('link piece to carton: an old sale of the merged duplicate returns to the product that absorbed it', async () => {
  const t = await device();
  t.cashMethod = await t.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product: carton } = await t.products.save({ name: 'بسكوت', barcode: '6251111000001', sell_price: 4800, cost_price: 2400 }, { qty: 1000 });
  const { product: piece } = await t.products.save({ name: 'بسكوت حبة', barcode: '6251111000099', sell_price: 200, cost_price: 100 }, { qty: 10000 });
  const sale = await sell(t, piece, 3000, { payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 600 }] });
  await new Promise((r) => setTimeout(r, 3));
  await t.products.linkPiece({ cartonId: carton.id, pieceId: piece.id, count: 24000 });
  assert.equal(await stock(t, carton.id), 31000);
  await t.sales.voidInvoice(sale.invoice.id);
  assert.equal(await stock(t, carton.id), 34000);
  assert.equal(await stock(t, piece.id), 0);
});

test('link events: a late-entered backdated invoice is already in pieces; an old link with no stock is found by its pack', () => {
  const audit = [{ action: 'link_piece', entity_id: 'c', created_at: '2026-12-10T10:00:00.000Z', data: { factor: 24000, piece: null } }];
  const line = { product_id: 'c', unit_factor: 1000, qty: 1000, created_at: '2026-12-01T10:00:00.000Z' };
  const ev = linkEvents({ audit });
  assert.equal(rescaleLines([line], ev)[0].unit_factor, 24000);
  assert.equal(rescaleLines([line], ev, { enteredAt: '2026-12-15T10:00:00.000Z' })[0].unit_factor, 1000);
  assert.equal(rescaleLines([{ ...line, created_at: '2026-12-11T10:00:00.000Z' }], ev)[0].unit_factor, 1000);
  const old = linkEvents({ prices: [{ product_id: 'c', reason: 'link', created_at: '2026-12-10T10:00:00.000Z' }], packs: [{ product_id: 'c', factor: 12000, created_at: '2026-12-10T10:00:00.002Z' }] });
  assert.equal(rescaleLines([line], old)[0].unit_factor, 12000);
  // صنف أُدخل بالكرتونة من البداية: عبوته أقدم من الربط، ومخزونه بالحبة أصلًا
  assert.deepEqual(linkEvents({ prices: [{ product_id: 'c', reason: 'link', created_at: '2026-12-10T10:00:00.000Z' }], packs: [{ product_id: 'c', factor: 12000, created_at: '2026-11-01T10:00:00.002Z' }] }), []);
  // ملاحظة كتبها التاجر بيده على تعديل كمية ليست ربطًا
  assert.deepEqual(linkEvents({ movements: [{ product_id: 'c', type: 'adjustment', qty: 48000, note: '2 كرتونة × 24 حبة', created_at: '2026-12-10T10:00:00.000Z' }] }), []);
});

// ===== المزامنة
test('shop settings: two devices add different things, both survive', async () => {
  const { a, b, both } = await pair();
  await a.store.patch('shops', a.ctx.shopId, { settings: { staff: [{ id: 's1', name: 'سامي' }], tax: { on: false } } });
  await both();
  const edit = async (t, fn) => { const s = await t.db.shops.get(a.ctx.shopId); await t.store.patch('shops', s.id, { settings: fn(structuredClone(s.settings)) }); };
  await edit(a, (s) => ({ ...s, staff: [...s.staff, { id: 's2', name: 'رامي' }], boxes: [{ id: 'x', name: 'خزنة' }] }));
  await edit(b, (s) => ({ ...s, staff: s.staff.map((x) => ({ ...x, name: 'سامي علي' })).concat({ id: 's3', name: 'ليلى' }), tax: { on: true } }));
  await b.store.patch('shops', a.ctx.shopId, { phone: '0599' });
  await both(); await both();
  for (const t of [a, b]) {
    const s = await t.db.shops.get(a.ctx.shopId);
    assert.deepEqual(s.settings.staff.map((x) => x.name).sort(), ['رامي', 'سامي علي', 'ليلى'].sort());
    assert.deepEqual([s.settings.boxes?.length, s.settings.tax.on, s.phone], [1, true, '0599']);
  }
});

test('merge3: a removal on one side stays removed, a conflict keeps this device', () => {
  const base = { l: [{ id: 1, n: 'a' }, { id: 2, n: 'b' }], k: 1, m: { x: 1, y: 1 } };
  assert.deepEqual(merge3(base, { ...base, l: [{ id: 1, n: 'a' }], m: { x: 2, y: 1 } }, { ...base, k: 5, m: { y: 3, x: 1 } }), { l: [{ id: 1, n: 'a' }], k: 5, m: { x: 2, y: 3 } });
  assert.deepEqual(merge3({ k: 1 }, { k: 2 }, { k: 3 }), { k: 2 });
});

test('a device that lost its session keeps its outbox and says so; signing in again uploads everything', async () => {
  const { server, a, b, both } = await pair();
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  await both();
  await sell(a, product, 1000, { payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 1000 }] });
  const old = a.session.current;
  const pending = await a.db.outbox.count();
  a.session.current = null; // رُمز الجلسة رُفض
  let r = await a.engine.run();
  assert.match(String(r.error?.message), /ادخل بحساب المحل/);
  assert.equal(a.session.current, null, 'no new anonymous user');
  // نسخة أقدم دخلت بمجهول ليس عضوًا: الرفض لا يعزل السجلات
  a.session.current = { access_token: 't', user_id: 'stranger' };
  for (let i = 0; i < 7; i++) r = await a.engine.run();
  assert.ok(r.error);
  assert.equal(a.engine.status.login, true);
  assert.equal(await a.db.outbox.count(), pending);
  assert.equal(await a.db.outbox.filter((e) => !!e.dead).count(), 0);
  // وما عزلته نسخة سابقة يعود وحده
  await a.db.outbox.toCollection().modify({ dead: true, tries: 5, error: 'POST /rest/v1/x: HTTP 403 {"code":"42501"}' });
  a.session.current = old;
  await both();
  assert.equal(await stock(b, product.id), 9000);
  assert.ok(server);
});

test('two tabs share a session: the second takes the token the first one refreshed', async () => {
  let saved = { access_token: 'old', refresh_token: 'r1', expires_at: Math.floor(Date.now() / 1000) + 10, user_id: 'u' };
  let refreshes = 0;
  const live = new Set(['r1']);
  const fetchImpl = async (url, o) => {
    const body = o.body ? JSON.parse(o.body) : {};
    if (url.includes('grant_type=refresh_token')) {
      refreshes++;
      if (!live.delete(body.refresh_token)) return new Response('{"error":"already used"}', { status: 400 });
      live.add(`r${refreshes + 1}`);
      return new Response(JSON.stringify({ access_token: 'new', refresh_token: `r${refreshes + 1}`, expires_in: 3600, user: { id: 'u' } }), { status: 200 });
    }
    return new Response('[]', { status: 200 });
  };
  const tab = () => createSupabase({ url: 'http://x', anonKey: 'k', fetchImpl, loadSession: async () => saved, saveSession: async (s) => { saved = s; } });
  const [one, two] = [tab(), tab()];
  // الثانية قرأت الجلسة قبل أن تجدّدها الأولى
  const first = saved; let served = false;
  const late = createSupabase({ url: 'http://x', anonKey: 'k', fetchImpl, loadSession: async () => { if (!served) { served = true; return first; } return saved; }, saveSession: async (s) => { saved = s; } });
  assert.equal((await one.auth.getSession()).refresh_token, 'r2');
  assert.equal((await late.auth.getSession())?.refresh_token, 'r2');
  assert.equal((await two.auth.getSession()).refresh_token, 'r2');
  assert.equal(refreshes, 1);
  assert.ok(HttpError);
});

test('restoring an older backup does not reuse numbers that came later', async () => {
  const { a, both } = await pair();
  await a.db.meta.bulkPut([{ key: 'shopId', value: a.ctx.shopId }, { key: 'devicePrefix', value: 'A' }]);
  const { product } = await a.products.save({ name: 'سكر', sell_price: 1000, cost_price: 500 }, { qty: 10000 });
  const cash = { payments: [{ kind: 'cash', method_id: a.cashMethod.id, amount: 1000 }] };
  await sell(a, product, 1000, cash);
  const file = JSON.parse(JSON.stringify(await exportBackup(a.db)));
  await sell(a, product, 1000, cash);
  await both();
  await restoreBackup(a.db, file);
  assert.equal((await sell(a, product, 1000, cash)).invoice.number, 'A-0003');
  // جهاز آخر لا يعرف العدّاد: ما يعود من الخادم يرفعه
  await a.db.meta.delete('seq:sale');
  await a.db.invoices.clear(); await a.db.meta.delete('cursor:invoices'); await a.db.outbox.clear();
  await a.engine.run();
  assert.equal((await a.db.meta.get('seq:sale')).value, 2);
});

// ===== الديون والمخزون
test('voiding a wrong-price purchase after selling part of it restores the average cost', async () => {
  const t = await device();
  t.cashMethod = await t.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product } = await t.products.save({ name: 'قلم', sell_price: 1500, cost_price: 0 });
  const buy = (unitCost) => t.inventory.savePurchase({ lines: [purchaseLine(product, { qty: 10000, unitCost })], paid: 'cash' });
  await buy(1000);
  const wrong = await buy(10000);
  await sell(t, product, 5000, { payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 7500 }] });
  await t.inventory.voidPurchase(wrong.invoice.id, 'السعر خطأ');
  assert.deepEqual(await t.db.stock.get(product.id).then((s) => [s.qty, s.avgCost]), [5000, 1000]);
  assert.equal((await t.db.products.get(product.id)).cost_price, 1000);
});

test('plans: general payments settle the oldest plan first, and a settled plan never comes back with a new debt', () => {
  const plan = (id, total, day) => ({ id, total, status: 'active', created_at: `2026-0${day}-01T10:00:00.000Z`, schedule: [{ due: '2026-10-01', amount: total }] });
  const e = (id, amount, at, x = {}) => ({ id, amount, type: amount > 0 ? 'adjustment' : 'payment', created_at: `2026-${at}T10:00:00.000Z`, ...x });
  let paid = plansPaid([plan('old', 600, 2), plan('new', 600, 4)], [e('1', 1200, '01-01'), e('2', -400, '05-01')]);
  assert.deepEqual([paid.get('old'), paid.get('new')], [400, 0]);
  const rows = [e('1', 900, '01-01'), e('2', -900, '05-01'), e('3', 300, '06-01')];
  assert.equal(plansPaid([plan('p', 900, 2)], rows).get('p'), 900);
  // الدفعة أُلغيت، أو كانت شيكًا رجع: الخطة تعود
  assert.equal(plansPaid([plan('p', 900, 2)], [...rows, e('4', 900, '06-02', { note: 'void:2' })]).get('p'), 0);
  assert.equal(plansPaid([plan('p', 900, 2)], [e('1', 900, '01-01'), e('2', -900, '05-01', { payment_id: 'q' }), e('3', 900, '06-01', { payment_id: 'q' })]).get('p'), 0);
});

test('a bounced cheque leaves the debt as old as it was', () => {
  const rows = [
    { id: '1', type: 'sale_credit', amount: 1000, created_at: '2026-06-01T10:00:00.000Z' },
    { id: '2', type: 'payment', amount: -1000, payment_id: 'q', created_at: '2026-06-10T10:00:00.000Z' },
    { id: '3', type: 'adjustment', amount: 1000, payment_id: 'q', created_at: '2026-12-10T10:00:00.000Z' },
  ];
  const a = agingOf(rows, Date.parse('2026-12-15T10:00:00.000Z'));
  assert.deepEqual([a.total, a.oldestDays], [1000, 197]);
});

test('deleting a payment also removes the discount that closed the debt with it; undo brings both back', async () => {
  const t = await device();
  const c = await t.customers.create({ name: 'أم أحمد' });
  await t.customers.addDebt(c.id, 271000);
  const pay = await t.customers.recordPayment(c.id, 270000, null, { discount: 1000 });
  assert.equal(await t.customers.balance(c.id), 0);
  const undo = await t.customers.voidEntry(pay);
  assert.equal(await t.customers.balance(c.id), 271000);
  await t.customers.voidEntry(undo);
  assert.equal(await t.customers.balance(c.id), 0);
});

test('an offset can be cancelled later from either statement', async () => {
  for (const side of ['customer', 'supplier']) {
    const t = await device();
    const c = await t.customers.create({ name: 'سامي' });
    await t.customers.addDebt(c.id, 1000);
    const s = await t.inventory.supplierOfCustomer(c.id, { create: true });
    await t.inventory.addSupplierDebt(s.id, 600);
    const done = await t.inventory.offsetAccounts(c.id, 600);
    const r = await t.inventory.offsetOf(side === 'customer' ? done.customer[0] : done.supplier, side);
    await t.inventory.undoOffset(r);
    assert.equal(await t.customers.balance(c.id), 1000);
    assert.equal((await t.inventory.supplier(s.id)).balance, 600);
    assert.equal(await t.inventory.offsetOf(done.supplier, 'supplier'), null, 'already cancelled');
  }
});

test('re-importing a supplier file with two same-named suppliers adds nothing', async () => {
  const t = await device();
  const repo = createMigrateRepo({ db: t.db, store: t.store, clock: t.clock, getContext: () => t.ctx });
  const list = [{ ref: '1', name: 'شركة النور', phone: null, note: null, balance: 50000 }, { ref: '2', name: 'شركة النور', phone: null, note: null, balance: 30000 }, { ref: '3', name: 'أبو علي', phone: null, note: null, balance: 20000 }];
  for (let i = 0; i < 3; i++) await repo.importParties('supplier', list);
  assert.equal(await t.db.suppliers.count(), 3);
  assert.equal((await t.db.supplier_entries.toArray()).reduce((x, e) => x + e.amount, 0), 100000);
});

// ===== الدفاتر والتقارير
const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
async function shop() {
  const t = await device();
  t.cashMethod = await t.store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  t.product = (await t.products.save({ name: 'سكر', sell_price: 1000, cost_price: 600 }, { qty: 100000 })).product;
  t.paid = (amount) => ({ payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount }] });
  t.books = async () => { t.accounting.invalidate(); return t.accounting.books(); };
  // كأن الفاتورة سُجّلت قبل d يومًا
  t.age = async (invoice, d) => {
    const at = ago(d);
    await t.db.invoices.update(invoice.id, { created_at: at });
    for (const name of ['payments', 'invoice_lines']) await t.db.table(name).where('invoice_id').equals(invoice.id).modify({ created_at: at });
    await t.db.movements.filter((m) => m.ref_id === invoice.id).modify({ created_at: at });
    await t.db.supplier_entries.filter((m) => m.invoice_id === invoice.id).modify({ created_at: at });
  };
  return t;
}
const balanced = (b) => { for (const e of b.entries) assert.equal(e.lines.reduce((a, l) => a + l.debit - l.credit, 0), 0, e.id); assert.equal(balances(b.entries).get('suspense') || 0, 0); };
const salesIn = (b, r) => incomeStatement(b.entries, b.chart, r).income.find((x) => x.key === 'sales')?.amount || 0;

test('editing an old invoice corrects its own month, not this one; cancelling it is dated today', async () => {
  const t = await shop();
  const { invoice } = await sell(t, t.product, 1000, t.paid(1000));
  await t.age(invoice, 40);
  const edited = (await t.sales.checkout({ lines: [makeLine(t.product, { qty: 2000 })], ...t.paid(2000), replaces: invoice.id })).invoice;
  let b = await t.books();
  balanced(b);
  assert.deepEqual([salesIn(b, { to: ago(20) }), salesIn(b, { from: ago(20) })], [2000, 0]);
  assert.equal(balances(b.entries).get(DRAWER), (await t.cash.summary()).expectedCash);
  await t.sales.voidInvoice(edited.id);
  b = await t.books();
  balanced(b);
  assert.deepEqual([salesIn(b, { to: ago(20) }), salesIn(b, { from: ago(20) })], [2000, -2000]);
});

test('a cancelled purchase stays in its month and is reversed on the day it was cancelled', async () => {
  const t = await shop();
  const s = await t.inventory.saveSupplier({ name: 'تاجر' });
  for (const paid of ['cash', 'credit']) {
    const p = await t.inventory.savePurchase({ lines: [purchaseLine(t.product, { qty: 1000, unitCost: 600 })], supplierId: s.id, paid });
    await t.age(p.invoice, 40);
    await t.inventory.voidPurchase(p.invoice.id, 'خطأ');
    const b = await t.books();
    balanced(b);
    const of = b.entries.filter((e) => e.ref?.id === p.invoice.id);
    assert.equal(of.length, 2);
    assert.ok(of[0].date < ago(20) && of[1].date > ago(20));
    assert.equal(balances(b.entries).get('ap') || 0, 0);
    assert.equal(balances(b.entries).get(DRAWER) || 0, (await t.cash.summary()).expectedCash);
  }
});

test('an old invoice entered inside a closed session is not a drawer deficit, nor in a session left open', async () => {
  const t = await shop();
  await t.store.put('cash_sessions', { opened_at: ago(5), opening_cash: 0, closed_at: ago(3), counted: { cash: 0 }, difference: 0 });
  await sell(t, t.product, 4000, { ...t.paid(4000), at: ago(4) });
  const b = await t.books();
  balanced(b);
  const bal = balances(b.entries);
  assert.deepEqual([bal.get('cash_diff') || 0, bal.get(DRAWER) || 0, bal.get('owner'), bal.get('stock_diff') || 0], [0, 0, 4000, 0]);
  assert.equal(incomeStatement(b.entries, b.chart, {}).net, 4000 - 2400);
  await t.store.put('cash_sessions', { opened_at: ago(2), opening_cash: 500 });
  await sell(t, t.product, 1000, { ...t.paid(1000), at: ago(1) });
  assert.equal((await t.cash.summary()).expectedCash, 500);
  assert.equal(balances((await t.books()).entries).get(DRAWER), 500);
});

test('a manual journal entry on the drawer shows on the cash screen', async () => {
  const t = await shop();
  await sell(t, t.product, 2000, t.paid(2000));
  await t.accounting.saveVoucher({ type: 'journal', note: 'رأس مال', lines: [{ account: DRAWER, debit: 50000, credit: 0 }, { account: 'capital', debit: 0, credit: 50000 }] });
  assert.equal((await t.cash.summary()).expectedCash, 52000);
  assert.equal(balances((await t.books()).entries).get(DRAWER), 52000);
  await t.cash.close(52000);
  const bal = balances((await t.books()).entries);
  assert.deepEqual([bal.get(DRAWER) || 0, bal.get('cash_diff') || 0], [0, 0]);
});

test('an expense from the drawer counts when the cash method is switched off', async () => {
  const t = await shop();
  await t.store.patch('payment_methods', t.cashMethod.id, { active: false });
  const drawer = (await t.accounting.moneyChoices()).find((c) => c.drawer);
  assert.equal(drawer.id, t.cashMethod.id);
  const expenses = createExpenseRepo({ db: t.db, store: t.store, clock: t.clock, getContext: () => t.ctx, getSettings: () => ({}) });
  await expenses.save({ category: 'rent', amount: 3000, method: drawer });
  assert.equal((await t.cash.summary()).expectedCash, -3000);
  assert.equal(balances((await t.books()).entries).get(DRAWER), -3000);
});

test('returning a line piece by piece gives back exactly what was paid', async () => {
  const t = await shop();
  const other = (await t.products.save({ name: 'ملح', sell_price: 500, cost_price: 100 }, { qty: 9000 })).product;
  const { invoice } = await t.sales.checkout({ lines: [makeLine(t.product, { qty: 3000 }), makeLine(other, { qty: 1000 })], discount: { type: 'amount', value: 400 }, ...t.paid(3100) });
  const data = await t.sales.returnable(invoice.id);
  const net = netLineTotals(invoice, data.lines)[0];
  assert.notEqual(net % 3, 0);
  let back = 0;
  for (let i = 0; i < 3; i++) back += (await t.sales.processReturn(invoice.id, [{ line: data.rows[0].line, qty: 1000 }], 'cash')).total;
  assert.equal(back, net);
  back += (await t.sales.processReturn(invoice.id, [{ line: data.rows[1].line, qty: 1000 }], 'cash')).total;
  assert.equal(back, 3100);
  // سطر وحده يكتمل والفاتورة لم تكتمل
  const p = await t.inventory.savePurchase({ lines: [{ ...purchaseLine(t.product, { qty: 3000, unitCost: 333 }) }, purchaseLine(other, { qty: 1000, unitCost: 700 })], paid: 'cash' });
  const rows = (await t.inventory.purchaseReturnable(p.invoice.id)).rows;
  let got = 0;
  for (let i = 0; i < 3; i++) got += (await t.inventory.returnPurchase(p.invoice.id, [{ line: rows[0].line, qty: 1000 }], 'cash')).total;
  assert.equal(got, rows[0].line.total);
});

test('damage cannot exceed what is there; a product with no counted stock still records it', async () => {
  const t = await shop();
  await assert.rejects(t.inventory.damage(t.product.id, 900000), /الموجود/);
  await t.inventory.damage(t.product.id, 100000);
  await t.inventory.damage(t.product.id, 1000);
  assert.equal(await stock(t, t.product.id), -1000);
});

test('editing an invoice with redeemed points after the programme is switched off keeps them spent', async () => {
  const t = await shop();
  let rules = { earn: 1000, value: 10, every: 100, spend: 100, points: 1, min: 0 };
  const loyalty = createLoyaltyRepo({ db: t.db, store: t.store, getRules: () => rules });
  const sales = createSaleRepo({ db: t.db, store: t.store, getContext: () => t.ctx, clock: t.clock, loyalty });
  const c = await t.customers.create({ name: 'سعاد' });
  const first = await sales.checkout({ lines: [makeLine(t.product, { qty: 2000 })], discount: { type: 'amount', value: 500 }, customerId: c.id, ...t.paid(1500) });
  await t.store.append('loyalty_entries', { customer_id: c.id, type: 'adjust', points: 100 });
  await t.store.append('loyalty_entries', { customer_id: c.id, type: 'redeem', points: -50, amount: 500, invoice_id: first.invoice.id });
  const earned = (await t.db.loyalty_entries.toArray()).filter((e) => e.type === 'earn').reduce((a, e) => a + e.points, 0);
  rules = null;
  const before = await loyalty.balance(c.id);
  await sales.checkout({ lines: [makeLine(t.product, { qty: 3000 })], discount: { type: 'amount', value: 500 }, customerId: c.id, ...t.paid(2500), replaces: first.invoice.id });
  assert.equal(await loyalty.balance(c.id), before - earned);
});

test('cost centres: tax-inclusive lines add up to the invoice tax exactly', () => {
  const invoices = [], lines = [];
  for (let i = 0; i < 20; i++) {
    invoices.push({ id: `i${i}`, type: 'sale', status: 'final', subtotal: 3131, discount: 0, tax: 432, total: 3131, created_at: ago(1) });
    for (const [k, total] of [[0, 1111], [1, 1010], [2, 1010]]) lines.push({ invoice_id: `i${i}`, product_id: `p${k}`, total, qty: 1000, unit_cost: 0 });
  }
  assert.equal(centerReport({ invoices, lines }, []).total.sales, 20 * (3131 - 432));
});
