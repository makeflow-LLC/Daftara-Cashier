// الربط مع متجر رفّ: ما يُنشر وتوفّره، خطة النشر وحد الباقة المجانية، الربط بكود، الصور،
// وطلب المتجر ← فاتورة. الخادم هنا مزيّف في الذاكرة يحاكي ‎/api/pos/* في رفّ (مختبَر هناك على قاعدة حقيقية).
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createRaff } from '../src/core/raff.js';
import { makeClock } from '../src/domain/merge.js';
import { cartTotals } from '../src/domain/cart.js';
import { receiptModel, voucherModel, invoiceText, storePromo } from '../src/domain/invoice.js';
import { uuid } from '../src/core/ids.js';
import {
  raffConfig, cleanCode, fingerprint, publicPrice, unitLabel, isPicked, desiredProducts, publishPlan, chunks, orderCart, orderLabel, ago, toMinor,
} from '../src/domain/raff.js';

// ---------- المنطق النقي ----------
test('config: defaults, and the link code is 8 digits in any numerals', () => {
  assert.deepEqual(raffConfig(null), { token: null, slug: '', name: '', url: '', linkedAt: null, stock: true, publish: 'all', ids: [], receiptQr: true });
  assert.equal(raffConfig({ raff: { stock: false, publish: 'picked', ids: ['a'] } }).stock, false);
  assert.equal(raffConfig({ raff: { publish: 'weird' } }).publish, 'all');
  assert.equal(cleanCode('1234 5678'), '12345678');
  assert.equal(cleanCode('١٢٣٤٥٦٧٨'), '12345678');
  assert.equal(cleanCode('1234567'), null);
  assert.equal(cleanCode(''), null);
});

test('price: shekels for the shopper, other currencies by the shop rate, none without a rate', () => {
  assert.equal(publicPrice({ sell_price: 1250, currency: 'ILS' }), 12.5);
  assert.equal(publicPrice({ sell_price: 0 }), null);
  assert.equal(publicPrice({ sell_price: 1000, currency: 'USD' }, { rates: { USD: 3650000 } }), 36.5);
  assert.equal(publicPrice({ sell_price: 1000, currency: 'USD' }, { rates: { USD: null } }), null);
  assert.equal(unitLabel('kg'), 'كيلو');
  assert.equal(unitLabel('piece'), null);
  assert.notEqual(fingerprint('a'), fingerprint('b'));
  assert.equal(fingerprint('سكر'), fingerprint('سكر'));
});

const P = (id, extra = {}) => ({ id, name: `صنف ${id}`, sell_price: 500, currency: 'ILS', unit: 'piece', ...extra });

test('desired: only sellable picked products; availability follows stock when asked', () => {
  const products = [
    P('a', { category_id: 'c1', is_quick: true }), P('b', { unit: 'kg' }), P('gone', { deleted: true }), P('free', { sell_price: 0 }),
    P('child', { parent_id: 'a' }), P('usd', { currency: 'USD', sell_price: 1000 }),
  ];
  const qty = new Map([['a', 3000], ['b', 0]]);
  const base = { products, qty, categories: new Map([['c1', 'معلبات']]), images: new Map([['b', 'img-b']]) };
  let d = desiredProducts({ ...base, config: raffConfig({}) });
  assert.deepEqual(d.map((x) => x.ref).sort(), ['a', 'b']);
  const a = d.find((x) => x.ref === 'a');
  const b = d.find((x) => x.ref === 'b');
  assert.deepEqual([a.name, a.price, a.unit, a.cat, a.available, a.image], ['صنف a', 5, null, 'معلبات', true, null]);
  assert.deepEqual([b.unit, b.available, b.image], ['كيلو', false, 'img-b']);
  // بلا متابعة المخزون: كل شيء متوفر
  d = desiredProducts({ ...base, config: raffConfig({ raff: { stock: false } }) });
  assert.ok(d.every((x) => x.available));
  // سعر الصرف يُدخل الصنف المسعّر بالدولار
  d = desiredProducts({ ...base, config: raffConfig({}), rates: { USD: 3700000 } });
  assert.equal(d.find((x) => x.ref === 'usd').price, 37);
  // الاختيار
  d = desiredProducts({ ...base, config: raffConfig({ raff: { publish: 'picked', ids: ['b'] } }) });
  assert.deepEqual(d.map((x) => x.ref), ['b']);
  d = desiredProducts({ ...base, config: raffConfig({ raff: { publish: 'all', ids: ['b'] } }) });
  assert.deepEqual(d.map((x) => x.ref), ['a']);
  assert.equal(isPicked(raffConfig({ raff: { publish: 'picked', ids: ['b'] } }), 'a'), false);
});

test('desired: the fingerprint changes with price, name, category or availability — not with the photo', () => {
  const cfg = raffConfig({});
  const h = (p, qty = 1000, images = new Map()) => desiredProducts({ products: [p], qty: new Map([[p.id, qty]]), images, config: cfg })[0].hash;
  const base = h(P('a'));
  assert.equal(h(P('a')), base);
  assert.notEqual(h(P('a', { sell_price: 600 })), base);
  assert.notEqual(h(P('a', { name: 'آخر' })), base);
  assert.notEqual(h(P('a'), 0), base);
  assert.equal(h(P('a'), 1000, new Map([['a', 'img']])), base);
});

test('plan: sends only what differs, removes what left, and photos separately', () => {
  const cfg = raffConfig({});
  const products = [P('a'), P('b'), P('c')];
  const d = desiredProducts({ products, qty: new Map([['a', 1], ['b', 1], ['c', 1]]), images: new Map([['a', 'i1'], ['b', 'i2']]), config: cfg });
  const hash = (ref) => d.find((x) => x.ref === ref).hash;
  const plan = publishPlan(d, { limit: null, own: 0, products: [['a', hash('a'), 'i1'], ['b', 'old', 'old-img'], ['z', 'x', null]] });
  assert.deepEqual(plan.upsert.map((u) => u.ref).sort(), ['b', 'c']);
  assert.ok(!('rank' in plan.upsert[0]) && !('image' in plan.upsert[0]), 'only what the server stores is sent');
  assert.deepEqual(plan.remove, ['z']);
  assert.deepEqual(plan.images, [{ ref: 'b', image: 'i2' }]);
  assert.equal(plan.published, 3);
  assert.equal(plan.left, 0);
  // لا شيء تغيّر: لا شيء يُرسل
  const same = publishPlan(d, { limit: null, own: 0, products: d.map((x) => [x.ref, x.hash, x.image]) });
  assert.deepEqual([same.upsert, same.remove, same.images], [[], [], []]);
});

test('plan: the free plan keeps what is already published and fills the rest by priority', () => {
  const cfg = raffConfig({});
  const products = Array.from({ length: 20 }, (_, i) => P(`p${String(i).padStart(2, '0')}`, { is_quick: i === 19 }));
  const qty = new Map(products.map((p) => [p.id, 1000]));
  const d = desiredProducts({ products, qty, images: new Map([['p18', 'img']]), config: cfg });
  // 15 − 2 (أضافهما صاحب المتجر بيده) = 13 مكانًا
  let plan = publishPlan(d, { limit: 15, own: 2, products: [] });
  assert.equal(plan.published, 13);
  assert.equal(plan.left, 7);
  assert.deepEqual(plan.upsert.slice(0, 2).map((u) => u.ref), ['p18', 'p19'], 'photo first, then quick buttons');
  // صنف منشور من قبل يبقى منشورًا ولو كانت أولويته أدنى
  plan = publishPlan(d, { limit: 15, own: 2, products: [['p05', 'x', null]] });
  assert.ok(plan.upsert.some((u) => u.ref === 'p05'));
  assert.deepEqual(plan.remove, []);
  // امتلأت الباقة بمنتجات صاحب المتجر: ما كان منشورًا يُزال
  plan = publishPlan(d, { limit: 15, own: 15, products: [['p05', 'x', null]] });
  assert.deepEqual([plan.published, plan.remove], [0, ['p05']]);
  assert.deepEqual(chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test('order → cart: known products at the ordered price, the rest as plain amounts, plus delivery', () => {
  const order = {
    id: 'o1', number: 12, customer: 'أم خالد', fee: 5, area: 'الزوايدة',
    items: [
      { ref: 'a', name: 'سكر', qty: 3, price: 4.5, total: 13.5 },
      { ref: null, name: 'كيكة بيتية', qty: 2, price: 10, total: 20 },
      { ref: 'gone', name: 'محذوف', qty: 1, price: 2, total: 2 },
      { ref: 'a', name: 'شيء', qty: 1, price: null, total: null },
    ],
  };
  const c = orderCart(order, { productById: new Map([['a', P('a', { cost_price: 300 })]]), avgCost: new Map([['a', 320]]) });
  assert.equal(c.name, 'طلب رفّ 12 — أم خالد');
  assert.deepEqual(c.raff, { id: 'o1', number: 12 });
  assert.equal(c.lines.length, 4);
  const [l1, l2, l3, fee] = c.lines;
  assert.deepEqual([l1.product_id, l1.qty, l1.unit_price, l1.unit_cost], ['a', 3000, 450, 320]);
  assert.ok(l1.key.endsWith(':custom'), 'offers must not reprice an ordered line');
  assert.deepEqual([l2.product_id, l2.name, l2.unit_price], [null, 'كيكة بيتية × 2', 2000]);
  assert.deepEqual([l3.product_id, l3.unit_price], [null, 200]);
  assert.deepEqual([fee.name, fee.unit_price], ['توصيل — الزوايدة', 500]);
  assert.deepEqual(c.unpriced, ['شيء']);
  assert.equal(c.unknown, 2);
  assert.equal(cartTotals(c.lines).total, 1350 + 2000 + 200 + 500);
  assert.equal(c.discount, null);
  // كوبون المتجر: خصم على الفاتورة، فإجماليها = إجمالي الطلب كما رآه الزبون
  const withCoupon = orderCart({ ...order, discount: 2.25 }, { productById: new Map([['a', P('a')]]) });
  assert.deepEqual(withCoupon.discount, { type: 'amount', value: 225 });
  assert.equal(cartTotals(withCoupon.lines, withCoupon.discount).total, 1350 + 2000 + 200 + 500 - 225);
  assert.equal(orderLabel({ number: 3 }), 'طلب رفّ 3');
  assert.equal(toMinor(12.35), 1235);
  const now = Date.parse('2026-01-01T12:00:00Z');
  assert.equal(ago('2026-01-01T11:59:40Z', now), 'الآن');
  assert.equal(ago('2026-01-01T11:30:00Z', now), 'منذ 30 د');
  assert.equal(ago('2026-01-01T09:00:00Z', now), 'منذ 3 س');
  assert.equal(ago('2025-12-31T10:00:00Z', now), 'أمس');
});

test('receipts invite the customer to the store: QR on sale invoices and payment vouchers, unless turned off', () => {
  const invoice = { type: 'sale', status: 'final', number: 'A-0001', currency: 'ILS', subtotal: 500, discount: 0, total: 500, paid: 500, created_at: '2026-01-01T10:00:00Z' };
  const shop = (raff) => ({ name: 'بقالة', settings: raff ? { raff } : {} });
  const linked = { token: 't', url: 'https://raffy.sbs/s/alnoor' };
  let m = receiptModel({ invoice, lines: [], shop: shop(linked) });
  assert.deepEqual([m.promo.url, m.promo.short], ['https://raffy.sbs/s/alnoor', 'raffy.sbs/s/alnoor']);
  assert.match(invoiceText(m), /اطلب من جوالك: https:\/\/raffy\.sbs\/s\/alnoor$/);
  assert.equal(receiptModel({ invoice, lines: [], shop: shop(null) }).promo, null, 'no store, no invitation');
  assert.equal(receiptModel({ invoice, lines: [], shop: shop({ ...linked, receiptQr: false }) }).promo, null, 'the owner turned it off');
  assert.equal(receiptModel({ invoice: { ...invoice, status: 'void' }, lines: [], shop: shop(linked) }).promo, null);
  assert.equal(receiptModel({ invoice: { ...invoice, type: 'purchase' }, lines: [], shop: shop(linked) }).promo, null, 'supplier papers carry no ad');
  assert.ok(!invoiceText(receiptModel({ invoice, lines: [], shop: shop(null) })).includes('raffy'));
  const v = voucherModel({ payment: { amount: 100, currency: 'ILS', created_at: '2026-01-01T10:00:00Z' }, shop: shop(linked) });
  assert.equal(v.promo.url, linked.url);
  assert.equal(storePromo(null), null);
});

// ---------- الخدمة مع خادم رفّ مزيّف ----------
function fakeRaff({ limit = 15 } = {}) {
  const s = { limit, own: 0, products: new Map(), orders: [], codes: new Map([['12345678', 'tok-1']]), token: null, calls: [], offline: false, images: [] };
  const json = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
  s.fetch = async (url, init = {}) => {
    if (s.offline) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const auth = (init.headers?.Authorization || '').replace('Bearer ', '');
    s.calls.push(`${init.method} ${u.pathname}${u.search}`);
    if (u.pathname === '/api/pos/link') {
      const tok = s.codes.get(body.code);
      if (!tok) return json(400, { error: 'BAD_CODE' });
      s.codes.delete(body.code);
      s.token = tok;
      s.shopName = body.shop_name;
      return json(200, { token: tok, store: { name: 'بقالة النور', slug: 'alnoor', url: 'https://raffy.sbs/s/alnoor' } });
    }
    if (!s.token || auth !== s.token) return json(401, { error: 'UNLINKED' });
    if (u.pathname === '/api/pos/state') {
      const out = { name: 'بقالة النور', slug: 'alnoor', url: 'https://raffy.sbs/s/alnoor', limit: s.limit, own: s.own, count: s.products.size, new_orders: s.orders.filter((o) => o.status === 'new').length };
      if (!u.searchParams.has('lite')) out.products = [...s.products].map(([ref, p]) => [ref, p.hash, p.image || null]);
      return json(200, out);
    }
    if (u.pathname === '/api/pos/sync') {
      for (const r of body.remove) s.products.delete(r);
      const ok = []; const skipped = [];
      for (const it of body.upsert) {
        if (!s.products.has(it.ref) && s.limit != null && s.products.size + s.own >= s.limit) { skipped.push(it.ref); continue; }
        s.products.set(it.ref, { ...(s.products.get(it.ref) || {}), ...it });
        ok.push(it.ref);
      }
      return json(200, { ok, skipped, bad: [] });
    }
    if (u.pathname === '/api/pos/image') {
      const p = s.products.get(body.ref);
      if (!p) return json(404, { error: 'NO_PRODUCT' });
      p.image = body.image;
      s.images.push(body);
      return json(200, { ok: true });
    }
    if (u.pathname === '/api/pos/orders' && init.method === 'GET') return json(200, { orders: s.orders.filter((o) => o.status === 'new') });
    if (u.pathname === '/api/pos/orders') {
      const o = s.orders.find((x) => x.id === body.id);
      if (!o) return json(404, { error: 'BAD_ORDER' });
      o.status = body.status; o.invoice = body.invoice;
      return json(200, { ok: true });
    }
    if (u.pathname === '/api/pos/unlink') { s.token = null; return json(200, { ok: true }); }
    return json(404, null);
  };
  return s;
}

let n = 0;
async function setup(serverOpts) {
  const db = createDb(Dexie, `raff-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const handlers = new Map();
  const bus = {
    on(e, fn) { handlers.set(e, [...(handlers.get(e) || []), fn]); return () => {}; },
    emit(e, p) { for (const fn of handlers.get(e) || []) fn(p); },
  };
  const store = createStore({ db, clock, getContext: () => ctx, emit: (e) => bus.emit('data', e) });
  const deps = { db, store, getContext: () => ctx, clock };
  const app = {
    db, store, bus, ctx, shop: null, config: {},
    meta: { async get(k, d = null) { return (await db.meta.get(k))?.value ?? d; }, set(k, v) { return db.meta.put({ key: k, value: v }); } },
    can: () => true,
    products: createProductRepo(deps), sales: createSaleRepo(deps),
    async updateShopSettings(patch) {
      await store.patch('shops', ctx.shopId, { settings: { ...(app.shop.settings || {}), ...patch } });
      app.shop = await db.shops.get(ctx.shopId);
    },
  };
  await store.put('shops', { id: ctx.shopId, name: 'بقالة أبو أحمد', shop_type: 'grocery', base_currency: 'ILS', settings: {} });
  app.shop = await db.shops.get(ctx.shopId);
  const cash = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const server = fakeRaff(serverOpts);
  const toasts = [];
  const raff = createRaff(app, { fetchImpl: server.fetch, origin: 'https://raff.test', isOnline: () => !server.offline, toast: (m) => toasts.push(m), encodeImage: async () => ({ full: 'data:image/webp;base64,AA==', thumb: 'data:image/jpeg;base64,AA==' }) });
  app.raff = raff;
  const add = async (name, price, qty, extra = {}) => (await app.products.save({ name, sell_price: price, cost_price: Math.round(price * 0.7), unit: 'piece', currency: 'ILS', ...extra }, { qty })).product;
  return { app, db, server, raff, toasts, cash, add };
}

test('link: the code pairs the shop, saves the token in shop settings and publishes', async () => {
  const t = await setup({ limit: null });
  await t.add('سكر', 450, 5000);
  await t.add('أرز', 800, 0);
  assert.equal(t.raff.linked, false);
  assert.equal(await t.raff.run(), null, 'nothing happens before linking');
  await assert.rejects(t.raff.link('123'), { code: 'BAD_CODE' });
  await assert.rejects(t.raff.link('99999999'), { code: 'BAD_CODE' });
  const store = await t.raff.link('١٢٣٤ ٥٦٧٨');
  assert.equal(store.slug, 'alnoor');
  assert.equal(t.server.shopName, 'بقالة أبو أحمد');
  assert.equal(t.app.shop.settings.raff.token, 'tok-1');
  assert.equal(t.raff.config.stock, true, 'the shop tracks stock, so availability follows it');
  await t.raff.run();
  assert.equal(t.server.products.size, 2);
  const byName = Object.fromEntries([...t.server.products.values()].map((p) => [p.name, p]));
  assert.deepEqual([byName['سكر'].price, byName['سكر'].available], [4.5, true]);
  assert.equal(byName['أرز'].available, false);
  assert.deepEqual([t.raff.status.state, t.raff.status.published, t.raff.status.left], ['ok', 2, 0]);
});

test('a shop that never recorded stock links with "always available"', async () => {
  const t = await setup({ limit: null });
  await t.add('خبز', 300, null);
  await t.raff.link('12345678');
  await t.raff.run();
  assert.equal(t.raff.config.stock, false);
  assert.equal([...t.server.products.values()][0].available, true);
});

test('publishing: a sale that empties the stock flips the store to unavailable — one small request', async () => {
  const t = await setup({ limit: null });
  const sugar = await t.add('سكر', 450, 1000);
  await t.add('أرز', 800, 9000);
  await t.raff.link('12345678');
  await t.raff.run();
  const before = t.server.calls.length;
  const { makeLine } = await import('../src/domain/cart.js');
  await t.app.sales.checkout({ lines: [makeLine(sugar, { qty: 1000 })], payments: [{ kind: 'cash', method_id: t.cash.id, amount: 450 }] });
  await t.raff.run();
  assert.equal(t.server.products.get(sugar.id).available, false);
  assert.deepEqual(t.server.calls.slice(before), ['POST /api/pos/sync'], 'fresh state: no re-read, one push');
  // لا تغيير: لا طلبات
  const quiet = t.server.calls.length;
  await t.raff.run();
  assert.equal(t.server.calls.length, quiet);
  // سعر جديد وحذف صنف
  await t.app.products.save({ ...sugar, sell_price: 500 });
  const rice = (await t.app.products.list()).find((p) => p.name === 'أرز');
  await t.app.store.remove('products', rice.id);
  await t.raff.run();
  assert.equal(t.server.products.get(sugar.id).price, 5);
  assert.equal(t.server.products.has(rice.id), false);
});

test('publishing: the free plan publishes what fits and says how many were left', async () => {
  const t = await setup({ limit: 15 });
  for (let i = 0; i < 20; i++) await t.add(`صنف ${String(i).padStart(2, '0')}`, 100 + i, 1000);
  t.server.own = 1;
  await t.raff.link('12345678');
  await t.raff.run();
  assert.equal(t.server.products.size, 14);
  assert.deepEqual([t.raff.status.published, t.raff.status.left, t.raff.status.limit], [14, 6, 15]);
  assert.deepEqual(await t.raff.last().then((l) => [l.published, l.left]), [14, 6]);
  // صاحب المحل يختار بنفسه
  const all = await t.app.products.list();
  await t.raff.setOptions({ publish: 'picked', ids: [] });
  await t.raff.setPicked(all[19].id, true);
  await t.raff.setPicked(all[18].id, true);
  await t.raff.setPicked(all[18].id, false);
  await t.raff.run();
  assert.deepEqual([...t.server.products.keys()], [all[19].id]);
  assert.equal(t.raff.status.left, 0);
});

test('photos: the first photo of a product follows it to the store', async () => {
  const t = await setup({ limit: null });
  const p = await t.add('عصير', 500, 2000);
  const img = await t.app.store.put('product_images', { product_id: p.id, path: 'x', position: 0 });
  await t.db.files.put({ id: img.id, kind: 'product', path: 'x', blob: { type: 'image/webp' }, thumb: null, state: 'synced' });
  // صورة من جهاز آخر لم تنزل بعد: تنتظر، ولا تعطّل النشر
  const q = await t.add('شاي', 900, 2000);
  await t.app.store.put('product_images', { product_id: q.id, path: 'y', position: 0 });
  await t.raff.link('12345678');
  await t.raff.run();
  assert.equal(t.server.products.get(p.id).image, img.id);
  assert.equal(t.server.images.length, 1);
  assert.match(t.server.images[0].thumb, /^data:image\/jpeg/);
  assert.equal(t.server.products.get(q.id).image, undefined);
  // حُذفت الصورة: تُزال من المتجر
  await t.app.store.remove('product_images', img.id);
  await t.raff.run({ force: true });
  assert.equal(t.server.products.get(p.id).image, null);
});

test('orders: a store order becomes an invoice, stock drops, and the store learns the invoice number', async () => {
  const t = await setup({ limit: null });
  const sugar = await t.add('سكر', 450, 5000);
  await t.raff.link('12345678');
  await t.raff.run();
  t.server.orders.push({ id: 'o1', number: 7, status: 'new', customer: 'أبو سامي', fulfillment: 'delivery', area: 'الزوايدة', fee: 3, note: null, subtotal: 8, total: 11, at: new Date().toISOString(),
    items: [{ ref: sugar.id, name: 'سكر', qty: 2, price: 4, total: 8 }] });
  const orders = await t.raff.orders();
  assert.equal(orders.length, 1);
  assert.equal(t.raff.status.newOrders, 1);
  const c = await t.raff.cartFor('o1');
  assert.equal(c.name, 'طلب رفّ 7 — أبو سامي');
  const total = cartTotals(c.lines).total;
  assert.equal(total, 800 + 300, 'the price the shopper saw (4), not today\'s (4.5), plus delivery');
  const r = await t.app.sales.checkout({ lines: c.lines, payments: [{ kind: 'cash', method_id: t.cash.id, amount: total }], note: c.name });
  await t.raff.closeOrder('o1', 'done', r.invoice.number);
  assert.deepEqual([t.server.orders[0].status, t.server.orders[0].invoice], ['done', 'A-0001']);
  assert.equal((await t.db.stock.get(sugar.id)).qty, 3000);
  assert.equal(r.invoice.note, 'طلب رفّ 7 — أبو سامي');
  assert.equal(t.raff.status.newOrders, 0);
  assert.equal(await t.raff.cartFor('o1'), null);
});

test('orders: closing an order offline waits and is sent when the internet returns', async () => {
  const t = await setup({ limit: null });
  await t.add('سكر', 450, 5000);
  await t.raff.link('12345678');
  await t.raff.run();
  t.server.orders.push({ id: 'o2', number: 8, status: 'new', customer: 'x', fee: 0, total: 1, at: new Date().toISOString(), items: [] });
  await t.raff.orders();
  t.server.offline = true;
  await t.raff.closeOrder('o2', 'cancelled');
  assert.equal(t.server.orders[0].status, 'new');
  assert.deepEqual(await t.raff.orders(), [], 'it no longer shows while it waits');
  t.server.offline = false;
  assert.deepEqual(await t.raff.orders(), [], 'still hidden: the close is queued');
  await t.raff.run();
  assert.equal(t.server.orders[0].status, 'cancelled');
});

test('a new order raises one notice; the periodic check is the light request', async () => {
  const t = await setup({ limit: null });
  await t.add('سكر', 450, 5000);
  await t.raff.link('12345678');
  await t.raff.run();
  assert.deepEqual(t.toasts, []);
  t.server.orders.push({ id: 'o3', number: 9, status: 'new', customer: 'x', fee: 0, total: 1, at: new Date().toISOString(), items: [] });
  // مرّ وقت على آخر قراءة للحالة
  const realNow = Date.now;
  Date.now = () => realNow() + 100_000;
  try {
    const before = t.server.calls.length;
    await t.raff.run();
    assert.deepEqual(t.server.calls.slice(before), ['GET /api/pos/state?lite=1']);
    assert.equal(t.toasts.length, 1);
    assert.match(t.toasts[0], /طلب جديد/);
    assert.equal(t.raff.status.newOrders, 1);
    // منتج أُضيف بيده في رفّ: العدد تغيّر فنقرأ الحالة كاملة
    t.server.own = 1;
    Date.now = () => realNow() + 300_000;
    const b2 = t.server.calls.length;
    await t.raff.run();
    assert.deepEqual(t.server.calls.slice(b2), ['GET /api/pos/state?lite=1', 'GET /api/pos/state']);
  } finally { Date.now = realNow; }
});

test('unlinked from the store app: the token is dropped and the owner is told; options stay', async () => {
  const t = await setup({ limit: null });
  await t.add('سكر', 450, 5000);
  await t.raff.link('12345678');
  await t.raff.setOptions({ stock: false });
  await t.raff.run();
  t.server.token = null; // فُكّ الربط من تطبيق رفّ
  await t.raff.run({ force: true });
  assert.equal(t.raff.linked, false);
  assert.equal(t.raff.config.stock, false);
  assert.match(t.toasts.at(-1), /الربط أُلغي/);
  // ربط جديد يحتفظ بالاختيارات
  t.server.codes.set('22223333', 'tok-2');
  await t.raff.link('22223333');
  assert.equal(t.raff.config.stock, false);
  // فك الربط من الكاشير
  await t.raff.unlink();
  assert.equal(t.server.token, null);
  assert.equal(t.raff.linked, false);
});

test('the «متجر رفّ» entry appears only once the store server supports the link', async () => {
  const t = await setup({ limit: null });
  let live = false;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(new URL(url).pathname);
    if (new URL(url).pathname === '/api/pos/ping') return live ? { ok: true, status: 200, json: async () => ({ ok: true }) } : { ok: false, status: 404, json: async () => { throw new Error('html'); } };
    return t.server.fetch(url, init);
  };
  const raff = createRaff(t.app, { fetchImpl, origin: 'https://raff.test' });
  assert.equal(raff.ready, false);
  assert.equal(await raff.probe(), false);
  assert.equal(await raff.probe(), false);
  assert.equal(calls.length, 1, 'asked once, not on every look');
  live = true;
  assert.equal(await raff.probe({ force: true }), true);
  assert.equal(raff.ready, true);
  // يُحفظ على الجهاز: لا سؤال بعدها
  const again = createRaff(t.app, { fetchImpl: async () => { throw new Error('no network needed'); }, origin: 'https://raff.test' });
  assert.equal(await again.probe(), true);
  // المحل المربوط يراه دائمًا
  const u = await setup({ limit: null });
  await u.raff.link('12345678');
  assert.equal(u.raff.ready, true);
});

test('offline or a server that is not updated yet: clear words, no crash', async () => {
  const t = await setup({ limit: null });
  t.server.offline = true;
  await assert.rejects(t.raff.link('12345678'), { code: 'OFFLINE' });
  t.server.offline = false;
  const old = createRaff(t.app, { fetchImpl: async () => ({ ok: false, status: 404, json: async () => { throw new Error('html'); } }), origin: 'https://raff.test' });
  await assert.rejects(old.link('12345678'), { code: 'SOON' });
});
