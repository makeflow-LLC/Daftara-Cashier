import { test } from 'node:test';
import assert from 'node:assert/strict';
import { device } from './helpers/device.mjs';
import { createFakeServer } from './helpers/fake-server.mjs';
import { createShared } from '../src/core/shared.js';
import { purchaseLine, purchaseTotal, purchaseKey } from '../src/domain/inventory.js';
import { makeLine } from '../src/domain/cart.js';
import { codeText, parseCode, shareDoc, cleanDoc, cleanAnswer, sharedInvoice, receivedLines, answerDiffs, diffText, missingValue, agreedTotal, inboxState, sentState, sharedAgenda, compareBalances, shareText } from '../src/domain/shared.js';

const doc = (over = {}) => cleanDoc({
  v: 1, from: { name: 'شركة النور', phone: '0599000000' }, number: 'A-7', at: '2026-12-20T10:00:00.000Z', currency: 'ILS', subtotal: 10000, discount: 1000, tax: 0, total: 9000, paid: 0, balance: 12000,
  lines: [{ n: 'كولا', q: 2000, u: 'كرتونة', f: 24000, bu: 'piece', b: '111111', pb: '222222', p: 4000, t: 8000 }, { n: 'شيبس', q: 5000, u: 'piece', f: 1000, bu: 'piece', b: '333333', pb: '333333', p: 400, t: 2000 }], ...over,
});

test('the code is read from a link, a whole message, or typed by hand', () => {
  const c = 'ABCD23EFGHJK';
  assert.equal(codeText(c), 'ABCD-23EF-GHJK');
  for (const s of [c, 'abcd-23ef-ghjk', ' abcd 23ef ghjk ', `https://makeflow.tech/apps/cashier/app/receive.html?c=${c}`, shareText({ doc: doc(), code: c })]) assert.equal(parseCode(s), c, s);
  for (const s of ['', null, 'ABCD', 'hello there friend', '0599123456', 'ABCD-23EF-GHJ0']) assert.equal(parseCode(s), null, String(s));
});

test('what leaves the shop is what the printed invoice shows: no cost, no profit', () => {
  const d = shareDoc({
    shop: { name: 'النور', phone: '059' }, customer: { name: 'بقالة' }, balance: 500, products: new Map([['p', { id: 'p', name: 'كولا', unit: 'piece', barcode: '222222', cost_price: 913 }]]), packs: new Map([['u', { id: 'u', barcode: '111111' }]]),
    invoice: { number: 'A-1', created_at: '2026-12-20T10:00:00.000Z', currency: 'ILS', subtotal: 100, discount: 0, total: 100, paid: 0, cost_total: 77 }, lines: [{ product_id: 'p', unit_id: 'u', unit_factor: 24000, qty: 1000, unit: 'كرتونة', unit_price: 100, total: 100, unit_cost: 77, name: 'كولا (كرتونة)' }],
  });
  assert.ok(!/cost|77|913/.test(JSON.stringify(d)), JSON.stringify(d));
  assert.deepEqual(d.lines[0], { n: 'كولا', q: 1000, u: 'كرتونة', f: 24000, bu: 'piece', b: '111111', pb: '222222', p: 100, t: 100 });
  assert.deepEqual(cleanDoc(JSON.parse(JSON.stringify(d))).lines, d.lines);
});

test('a document from another shop is cleaned before use', () => {
  assert.equal(cleanDoc(null), null);
  assert.equal(cleanDoc({ lines: [] }), null);
  assert.equal(cleanDoc({ ...doc(), lines: [{ n: 'x', q: -5 }] }), null);
  assert.equal(cleanDoc({ ...doc(), at: 'nonsense' }), null);
  const d = cleanDoc({ ...doc(), from: { name: 'أ\u202eب\n'.repeat(90) }, currency: 'constructor', paid: 1e12, lines: [{ n: '', q: 1000, f: 'x', bu: 'toString', b: '<img>', p: 'x', t: null }] });
  assert.equal(d.currency, 'ILS'); assert.equal(d.paid, d.total); assert.ok(d.from.name.length <= 80 && !/[\n\u202e]/.test(d.from.name));
  assert.deepEqual(d.lines[0], { n: 'صنف', q: 1000, u: null, f: 1000, bu: null, b: null, pb: null, p: 0, t: 0 });
  assert.deepEqual(cleanAnswer({ lines: [{ i: 0, q: -4 }, { i: 99, q: 1 }, null, { i: 1, q: 4000 }] }, doc()).lines, [{ i: 0, q: 2000 }, { i: 1, q: 4000 }]);
  assert.equal(cleanAnswer('x', doc()), null);
});

test('goods are matched by barcode, then by what was chosen before, then by name; the cost is what is really paid', () => {
  const cola = { id: 'c', name: 'مشروب غازي', unit: 'piece', cost_price: 150, pack: null }, chips = { id: 's', name: 'شيبس', unit: 'piece', cost_price: 300, pack: null };
  const d = doc();
  const inv = sharedInvoice(d, { products: [cola, chips], byCode: new Map([['222222', { product: cola, pack: null }]]) });
  assert.deepEqual(inv.lines.map((l) => [l.match.product.id, l.match.sure, l.match.pack && l.match.pack.factor]), [['c', true, 24000], ['s', true, null]]);
  assert.equal(inv.lines.reduce((a, l) => a + l.total, 0), 9000, 'the discount is spread over the lines');
  assert.deepEqual(inv.lines.map((l) => l.cost), [3600, 360]);
  const own = { ...cola, pack: { id: 'box', name: 'صندوق', factor: 24000 } };
  assert.equal(sharedInvoice(d, { products: [own], byCode: new Map([['222222', { product: own }]]) }).lines[0].match.pack.id, 'box', 'the shop’s own pack of the same size');
  assert.equal(sharedInvoice(doc({ currency: 'USD' }), { base: 'ILS', convert: (v) => v * 3 }).total, 27000);
  assert.equal(sharedInvoice(doc({ total: 0, discount: 10000 }), {}).lines[0].cost, 0);
});

test('a pack that only the supplier has keeps its own purchase line, and stock grows by pieces', () => {
  const p = { id: 'c', name: 'كولا', unit: 'piece', cost_price: 150 };
  const pack = purchaseLine(p, { pack: { id: null, name: 'كرتونة', factor: 24000 }, qty: 2000, unitCost: 3600 }), piece = purchaseLine(p, { qty: 1000 });
  assert.notEqual(pack.key, piece.key);
  assert.equal(pack.key, purchaseKey(pack)); assert.equal(piece.key, 'c:');
  assert.equal(purchaseTotal([pack]), 7200);
});

test('received quantities come back per line of the supplier’s invoice', () => {
  const d = doc({ total: 10500, discount: 0, lines: [{ n: 'كولا', q: 2000, u: 'كرتونة', f: 24000, t: 8000 }, { n: 'كولا هدية', q: 3000, u: 'piece', f: 1000, t: 0 }, { n: 'شيبس', q: 5000, u: 'piece', f: 1000, t: 2000 }, { n: 'لبن', q: 1000, u: 'piece', f: 1000, t: 500 }] });
  const links = [{ i: 0, product_id: 'c', unit_id: null, factor: 24000 }, { i: 1, product_id: 'c', unit_id: null, factor: 1000 }, { i: 2, product_id: 's', unit_id: null, factor: 1000 }];
  const got = receivedLines(d, links, [{ product_id: 'c', factor: 24000, qty: 2000 }, { product_id: 'c', factor: 1000, qty: 1000 }, { product_id: 's', factor: 1000, qty: 7000 }]);
  assert.deepEqual(got, [{ i: 0, q: 2000 }, { i: 1, q: 1000 }, { i: 2, q: 7000 }, { i: 3, q: 0 }]);
  const diffs = answerDiffs(d, { lines: got });
  assert.deepEqual(diffs.map((x) => [x.i, x.kind, x.value]), [[1, 'less', 0], [2, 'more', 800], [3, 'none', 500]]);
  assert.equal(missingValue(diffs), 500);
  assert.equal(missingValue(answerDiffs(doc(), { lines: [{ i: 0, q: 1000 }] })), 3600, 'a missing carton is worth its price after the invoice discount');
  assert.match(diffText(diffs[2]), /لم يصل/); assert.match(diffText(diffs[0]), /ناقص 2/); assert.match(diffText(diffs[1]), /زيادة 2/);
});

test('the purchase is worth what the supplier wrote, not rounded unit costs times the quantity', () => {
  const d = doc({ total: 9500, discount: 500, lines: [{ n: 'شاي', q: 12000, u: 'piece', f: 1000, t: 8000 }, { n: 'لبن', q: 3000, u: 'piece', f: 1000, t: 2000 }] });
  const p = (id) => ({ id, name: id, unit: 'piece', cost_price: 0 });
  const inv = sharedInvoice(d, {}), nets = inv.lines.map((l) => l.total);
  const links = [{ i: 0, product_id: 'a', factor: 1000 }, { i: 1, product_id: 'b', factor: 1000 }];
  const lines = (qa, qb) => [purchaseLine(p('a'), { qty: qa, unitCost: inv.lines[0].cost }), purchaseLine(p('b'), { qty: qb, unitCost: inv.lines[1].cost })];
  assert.notEqual(purchaseTotal(lines(12000, 3000)), 9500, 'the rounding this is about');
  assert.equal(agreedTotal(d, links, nets, lines(12000, 3000)), 9500);
  assert.equal(agreedTotal(d, links, nets, lines(6000, 3000)), 3800 + 1900, 'half of the tea');
  const extra = purchaseLine(p('x'), { qty: 2000, unitCost: 70 });
  assert.equal(agreedTotal(d, links, nets, [...lines(12000, 3000), extra]), 9640);
  const changed = lines(12000, 3000); changed[0].unit_cost += 1;
  assert.equal(agreedTotal(d, links, nets, changed), null, 'the shop changed a cost: its own sum counts');
});

test('the state of an invoice on both sides', () => {
  const d = doc();
  assert.equal(inboxState({ status: 'sent', doc: d }), 'new');
  assert.equal(inboxState({ status: 'answered', doc: d, answer: { lines: [{ i: 0, q: 0 }, { i: 1, q: 0 }] } }), 'refused');
  assert.equal(inboxState({ status: 'answered', doc: d, answer: { lines: [{ i: 0, q: 0 }] } }), 'new', 'confirmed by link, still to be entered');
  assert.equal(inboxState({ status: 'answered', doc: d, invoice: {} }), 'entered');
  assert.equal(inboxState({ status: 'cancelled', doc: d, invoice: {} }), 'cancelled');
  assert.equal(sentState({ status: 'sent', linked: false }, d).tone, 'info');
  assert.equal(sentState({ status: 'answered', answer: { lines: [] } }, d).tone, 'ok');
  assert.deepEqual([sentState({ status: 'answered', answer: { lines: [{ i: 0, q: 1000 }] } }, d)].map((s) => [s.tone, s.text]), [['warn', 'نقص صنف']]);
  assert.deepEqual(compareBalances(12000, 12050), { theirs: 12000, mine: 12050, diff: 50, same: true });
  assert.equal(compareBalances(12000, 9000).same, false); assert.equal(compareBalances(null, 1), null);
  const items = sharedAgenda({ inbox: [{ code: 'X', doc: d }], short: [{ invoice_id: 'i', name: null, number: 'A-1', text: 'نقص صنف' }] });
  assert.deepEqual(items.map((x) => x.route), ['/shared?code=X', '/shared?sent=i']);
});

// محل كامل على خادم مزيّف: المستودعات الحقيقية وخدمة الفواتير المشتركة
async function shop(server, name, time) {
  const t = await device({ time });
  const session = { current: null };
  const api = server.api(session);
  await api.auth.signInAnonymously();
  server.members.set(t.ctx.shopId, new Set([session.current.user_id]));
  if (!server.tables.has('cashier_shops')) server.tables.set('cashier_shops', new Map());
  server.tables.get('cashier_shops').set(t.ctx.shopId, { id: t.ctx.shopId, shop_id: t.ctx.shopId, name });
  const meta = { async get(k, d = null) { return (await t.db.meta.get(k))?.value ?? d; }, set: (key, value) => t.db.meta.put({ key, value }) };
  const app = { ...t, meta, api, shop: { name, phone: null, base_currency: 'ILS', settings: {} }, can: () => true };
  app.shared = createShared(app);
  app.fresh = () => { app.shared = createShared(app); return app.shared; }; // إعادة فتح التطبيق
  return app;
}

test('one invoice, two books: sent, entered, short by a carton, corrected, and the next one arrives by itself', async () => {
  const server = createFakeServer();
  const wholesaler = await shop(server, 'شركة النور'), grocer = await shop(server, 'بقالة الحي');
  const { product: cola } = await wholesaler.products.save({ name: 'كولا 330', unit: 'piece', sell_price: 250, cost_price: 150, barcode: '7290000000017' }, { qty: 240000, packs: [{ name: 'كرتونة', factor: 24000, sell_price: 4800, barcode: '7290000000024' }] });
  const pack = (await wholesaler.db.product_units.toArray())[0];
  const cust = await wholesaler.customers.create({ name: 'بقالة الحي', phone: '0599111222' });
  const customerId = (cust.customer || cust).id;
  const sell = (qty) => { const line = makeLine(cola, { pack, qty }); return wholesaler.sales.checkout({ lines: [line], payments: [{ kind: 'credit', amount: Math.round(line.unit_price * qty / 1000) }], customerId }); };
  const first = await sell(5000);
  const sent = await wholesaler.shared.send(first.id || first.invoice.id);
  const invoiceId = first.id || first.invoice.id;
  assert.equal(sent.linked, false); assert.equal(sent.doc.balance, 24000); assert.equal(sent.phone.replace(/\D/g, '').slice(-9), '599111222');
  assert.equal((await wholesaler.shared.sentOf(invoiceId)).tone, 'info');

  // عند البقالة: الصنف نفسه بباركود القطعة وباسم آخر
  const { product: mine } = await grocer.products.save({ name: 'كوكاكولا علبة', unit: 'piece', sell_price: 300, cost_price: 200, barcode: '7290000000017' });
  await assert.rejects(wholesaler.shared.take(sent.code), /أرسلتها أنت/);
  await assert.rejects(grocer.shared.take('????'), /رمز/);
  const code = await grocer.shared.take(codeText(sent.code));
  const row = await grocer.shared.one(code);
  assert.equal(inboxState(row), 'new');
  assert.equal((await grocer.shared.agenda()).length, 1);
  const hit = await grocer.products.findByCode(row.doc.lines[0].pb);
  const inv = sharedInvoice(row.doc, { products: [mine], byCode: new Map([[row.doc.lines[0].pb, { product: mine, pack: hit.pack }]]) });
  assert.equal(inv.lines[0].match.product.id, mine.id);
  const line = purchaseLine(mine, { pack: inv.lines[0].match.pack, qty: 4000, unitCost: inv.lines[0].cost }); // وصلت 4 من 5
  const links = [{ i: 0, product_id: mine.id, unit_id: line.unit_id, factor: line.factor }];
  const sup = await grocer.inventory.saveSupplier({ name: row.doc.from.name });
  const supplierId = (sup.supplier || sup).id;
  const owed = agreedTotal(row.doc, links, inv.lines.map((l) => l.total), [line]);
  await grocer.inventory.savePurchase({ lines: [line], supplierId, paid: 'credit', sharedCode: code, agreed: owed });
  assert.equal((await grocer.inventory.supplier(supplierId)).balance, 19200);
  assert.equal(await grocer.qty(mine), 96000, '4 cartons of 24');
  await grocer.shared.setSupplier(row.from, supplierId);
  await grocer.books();

  // بلا إنترنت: الجواب ينتظر، ولا يُنسى بعد إغلاق التطبيق
  server.offline = true;
  await grocer.shared.answer(code, { v: 1, by: 'بقالة الحي', lines: receivedLines(row.doc, links, [line]) });
  assert.equal(server.shared.rows[0].status, 'sent');
  server.offline = false;
  await grocer.fresh().refresh({ force: true });
  assert.equal(server.shared.rows[0].status, 'answered');
  assert.equal(inboxState(await grocer.shared.one(code)), 'entered');
  assert.deepEqual(await grocer.shared.agenda(), []);
  assert.equal((await grocer.shared.supplierOf(row.from)).id, supplierId);

  await wholesaler.shared.refresh({ force: true });
  const state = await wholesaler.shared.sentOf(invoiceId);
  assert.deepEqual([state.tone, state.diffs.length, missingValue(state.diffs), state.row.to], ['warn', 1, 4800, 'بقالة الحي']);
  assert.equal((await wholesaler.shared.agenda()).length, 1);
  await wholesaler.shared.seen(invoiceId);
  assert.deepEqual(await wholesaler.shared.agenda(), []);

  // الفاتورة التالية للزبون المربوط تصل وحدها، وإلغاؤها يصل أيضًا
  const second = await sell(2000);
  const secondId = second.id || second.invoice.id;
  await wholesaler.shared.refresh({ force: true });
  assert.equal(server.shared.rows.length, 2);
  await wholesaler.shared.refresh({ force: true });
  assert.equal(server.shared.rows.length, 2, 'sent once');
  await grocer.shared.refresh({ force: true });
  assert.deepEqual((await grocer.shared.inbox()).map(inboxState).sort(), ['entered', 'new']);
  await wholesaler.sales.voidInvoice(secondId);
  await wholesaler.shared.refresh({ force: true });
  await grocer.shared.refresh({ force: true });
  assert.deepEqual((await grocer.shared.inbox()).map(inboxState).sort(), ['cancelled', 'entered']);

  // التاجر يفصل المحل: لا يذهب شيء وحده بعدها
  assert.equal(await wholesaler.shared.partner(customerId), true);
  await wholesaler.shared.unlink(customerId);
  await sell(1000);
  await wholesaler.shared.refresh({ force: true });
  assert.equal(server.shared.rows.length, 2);
});

test('a voided purchase can be entered again, and another shop cannot take the same invoice', async () => {
  const server = createFakeServer();
  const a = await shop(server, 'أ'), b = await shop(server, 'ب'), c = await shop(server, 'ج');
  const { product: p } = await a.products.save({ name: 'سكر', unit: 'kg', sell_price: 500, cost_price: 300 }, { qty: 50000 });
  const r = await a.sell(p, 10000);
  const { code } = await a.shared.send(r.id || r.invoice.id);
  await b.shared.take(code);
  await assert.rejects(c.shared.take(code), /محل آخر/);
  const { product: q } = await b.products.save({ name: 'سكر', unit: 'kg', sell_price: 600, cost_price: 0 });
  const saved = await b.inventory.savePurchase({ lines: [purchaseLine(q, { qty: 10000, unitCost: 500 })], paid: 'cash', sharedCode: code });
  const row = await b.shared.one(code);
  assert.equal(inboxState(row), 'entered');
  await b.inventory.voidPurchase(row.invoice.id, 'خطأ');
  assert.equal(inboxState(await b.shared.one(code)), 'new');
  assert.ok(saved);
});

test('an older server or no internet never breaks the shop', async () => {
  const server = createFakeServer();
  const a = await shop(server, 'أ');
  const { product: p } = await a.products.save({ name: 'سكر', unit: 'kg', sell_price: 500, cost_price: 300 }, { qty: 50000 });
  const r = await a.sell(p, 1000);
  server.offline = true;
  await assert.rejects(a.shared.send(r.id || r.invoice.id), (e) => e.kind === 'offline');
  assert.equal(a.shared.available, true);
  server.offline = false; server.old = true;
  await assert.rejects(a.shared.refresh({ force: true }), /تحديث الخادم/);
  assert.equal(a.shared.available, false);
  assert.equal(await a.shared.refresh({ force: true }), false);
  assert.deepEqual(await a.shared.agenda(), []);
});

test('the books stay balanced when the agreed total is a few agorot off the rounded costs', async () => {
  const t = await device();
  const { product: p } = await t.products.save({ name: 'شاي', unit: 'piece', sell_price: 900, cost_price: 0 });
  const sup = await t.inventory.saveSupplier({ name: 'الأمل' });
  await t.inventory.savePurchase({ lines: [purchaseLine(p, { qty: 12000, unitCost: 834 })], supplierId: sup.id, paid: 'credit', agreed: 10000 });
  const inv = (await t.db.invoices.toArray())[0], line = (await t.db.invoice_lines.toArray())[0];
  assert.deepEqual([inv.total, inv.subtotal, line.total, (await t.inventory.supplier(sup.id)).balance], [10000, 10000, 10000, 10000]);
  await t.books();
  await t.sell(p, 12000);
  await t.books();
});
