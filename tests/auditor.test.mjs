// المدقق المالي: كل فحص يُجرَّب بحالة يجب أن يكتشفها، وبحالة تشبهها ويجب أن يسكت عنها. نتيجة كاذبة واحدة تُفقد الثقة بالباقي.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  runAudit, auditFloor, shelfPrice, auditTotals, urgentFindings, seenOf, withKnown, withFix, fixGains, auditSections, count,
  AUDIT_GROUPS, AUDIT_KINDS, CHECK_IDS, KNOWN_MAX, FIXES_MAX,
} from '../src/domain/auditor.js';
import { agingReport } from '../src/domain/ledger.js';

const NOW = Date.parse('2026-12-20T18:00:00.000Z');
const DAY = 86400000;
const ago = (days, min = 0) => new Date(NOW - days * DAY + min * 60000).toISOString();
const from = ago(90), to = new Date(NOW).toISOString();
let seq = 0;

/** محل للفحص: بيع وشراء وأصناف تُضاف واحدًا واحدًا، ثم audit(). */
function shop({ staff = null, currency = 'ILS' } = {}) {
  const d = {
    from, to, invoices: [], lines: [], products: [], prices: [], sessions: [], movements: [], audit: [], expenses: [], transfers: [], debts: [], expiries: [],
    sold: new Map(), suppliers: new Map([['s1', 'أحمد'], ['s2', 'خالد']]), staff, book: new Map(),
  };
  const t = {
    d,
    product(name, sell, cost, o = {}) {
      const p = { id: o.id || `p${++seq}`, name, sell_price: sell, cost_price: cost, currency, qty: 10000, tracked: true, avgCost: cost, avgFine: null, created_at: ago(200), last_sale_at: ago(1), ...o };
      d.products.push(p);
      return p;
    },
    invoice(type, lines, o = {}) {
      const id = `i${++seq}`;
      const rows = lines.map(([p, qty, price, cost, x = {}], position) => ({
        id: `l${++seq}`, invoice_id: id, position, product_id: p.id || null, name: p.name, unit_id: null, unit_factor: 1000, qty: qty * 1000, unit_price: price, discount: 0,
        total: qty * price - (x.discount || 0), unit_cost: cost, cost_milli: null, created_at: o.at || ago(10), ...x,
      }));
      const subtotal = rows.reduce((a, l) => a + l.total, 0);
      const inv = { id, number: `A-${seq}`, type, status: 'final', customer_id: null, supplier_id: null, subtotal, discount: 0, tax: 0, total: subtotal - (o.discount || 0), fee_total: 0,
        cost_total: rows.reduce((a, l) => a + (l.qty / 1000) * l.unit_cost, 0), created_by: null, created_at: ago(10), ...o, ...(o.at ? { created_at: o.at } : {}) };
      d.invoices.push(inv); d.lines.push(...rows);
      return inv;
    },
    sell: (p, qty, o = {}) => t.invoice('sale', [[p, qty, o.price ?? p.sell_price, o.cost ?? p.cost_price, o.line || {}]], o),
    /** مبيعات عادية رابحة حتى يكون للمحل حجم. */
    trade(n = 30, o = {}) { const p = t.base ||= t.product('بضاعة عامة', 5000, 4000); for (let i = 0; i < n; i++) t.sell(p, 1, { at: ago(1 + (i % 80)), ...o }); return t; },
    history: (p, rows) => d.prices.push(...rows.map(([days, old_sell, new_sell, old_cost, new_cost, reason = 'purchase']) => ({ id: `h${++seq}`, product_id: p.id, old_sell, new_sell, old_cost, new_cost, reason, created_at: ago(days) }))),
    close: (days, difference, o = {}) => d.sessions.push({ id: `c${++seq}`, opened_at: ago(days, -600), closed_at: ago(days), difference, expected: o.user ? { user: o.user } : {}, closed_by: o.by ?? null }),
    act: (action, user_id, data = {}, days = 5) => d.audit.push({ id: `a${++seq}`, action, user_id, data, created_at: ago(days) }),
    audit: (known = {}) => runAudit(d, { now: NOW, currency, known }),
    find: (check, known) => t.audit(known).findings.filter((f) => f.check === check),
  };
  return t;
}
const one = (list) => { assert.equal(list.length, 1, JSON.stringify(list.map((f) => f.title))); return list[0]; };

test('a healthy shop gets silence, and is told what could not be checked', () => {
  const t = shop().trade(40);
  const r = t.audit();
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.totals, { lost: 0, check: 0, stuck: 0 });
  assert.deepEqual(r.coverage.map((x) => x.key), ['cash', 'count', 'buy', 'staff']);
  assert.equal(r.scanned.invoices, 40);
  assert.deepEqual(shop().audit().coverage, [], 'an empty shop is not scolded');
});

test('the floor follows the size of the shop, and shelf prices are ones people write', () => {
  assert.equal(auditFloor(0), 1000);
  assert.equal(auditFloor(9000000), 4500);
  assert.equal(auditFloor(900000000), 10000);
  assert.equal(auditFloor(0, 'JOD'), 10000);
  assert.equal(auditFloor(0, 'IQD'), 1000);
  assert.deepEqual([42, 342, 2730, 12820].map((v) => shelfPrice(v)), [45, 350, 2750, 12900]);
  assert.deepEqual([350, 2750].map((v) => shelfPrice(v)), [350, 2750], 'a round price stays');
  assert.equal(shelfPrice(12310, 'IQD'), 12500);
  assert.equal(shelfPrice(1234, 'JOD'), 1300);
});

// ---------- أين يضيع ربحك؟ ----------

test('sold below cost: exact loss, a price that earns, and it goes away once the price is fixed', () => {
  const t = shop().trade();
  const p = t.product('كولا', 300, 340);
  for (let i = 0; i < 10; i++) t.sell(p, 5, { at: ago(20 - i) });
  const f = one(t.find('below'));
  assert.deepEqual([f.kind, f.group, f.amount], ['lost', 'profit', 2000]);
  assert.equal(f.fix.type, 'price');
  assert.equal(f.fix.product_id, p.id);
  assert.ok(f.fix.suggest > 340, `suggested ${f.fix.suggest}`);
  assert.equal(t.audit().totals.lost, 2000);
  // رفع سعره: لا يُعاد عليه كل يوم
  p.sell_price = 400;
  t.history(p, [[1, 300, 400, 340, 340, 'manual']]);
  assert.deepEqual(t.find('below'), []);
});

test('a return undoes the loss, and a voided invoice never counts', () => {
  const t = shop().trade();
  const p = t.product('كولا', 300, 340);
  t.sell(p, 100);
  assert.equal(one(t.find('below')).amount, 4000);
  t.invoice('sale_return', [[p, 100, 300, 340]]);
  assert.deepEqual(t.find('below'), []);
  const v = shop().trade();
  v.sell(v.product('كولا', 300, 340), 100, { status: 'void' });
  assert.deepEqual(v.find('below'), []);
});

test('a discount that goes under the cost is told as a discount, not a wrong price', () => {
  const t = shop().trade();
  const p = t.product('طقم', 20000, 15000);
  const inv = t.sell(p, 1, { discount: 8000 });
  const f = one(t.find('below'));
  assert.equal(f.amount, 3000);
  assert.match(f.text, /الخصم/);
  assert.deepEqual([f.fix.type, f.fix.id], ['invoice', inv.id]);
});

test('inclusive tax is not income: the sale is below cost once the tax is out', () => {
  const t = shop().trade();
  const p = t.product('جهاز', 11600, 10500);
  t.sell(p, 10, { tax: 16000 });
  assert.equal(one(t.find('below')).amount, 5000);
});

test('an unknown cost is not a loss, and a carton cost on a piece is an entry mistake', () => {
  const t = shop().trade();
  t.sell(t.product('بلا تكلفة', 300, 0), 100);
  assert.deepEqual(t.find('below'), []);
  assert.equal(t.audit().coverage[0].key, 'costs');
  const p = t.product('علكة', 100, 2400);
  t.sell(p, 20);
  const f = one(t.find('below'));
  assert.deepEqual([f.kind, f.group], ['check', 'entry']);
  assert.equal(t.audit().totals.lost, 0, 'not announced as a real loss');
});

test('a carton sold under its cost points at the carton, not the piece price', () => {
  const t = shop().trade();
  const p = t.product('عصير', 200, 150);
  t.sell(p, 5, { price: 3000, cost: 3600, line: { unit_id: 'u1', unit_factor: 24000 } });
  const f = one(t.find('below'));
  assert.match(f.title, /عبوة/);
  assert.deepEqual([f.amount, f.fix.type], [3000, 'go']);
});

test('many small losses are one line with a total', () => {
  const t = shop().trade();
  for (let i = 0; i < 12; i++) t.sell(t.product(`صنف ${i}`, 100, 130), 10);
  const f = one(t.find('below'));
  assert.deepEqual([f.key, f.amount, f.lines.length], ['below:small', 3600, 10]);
  assert.equal(f.lines[0].fix.type, 'price');
});

test('the cost rose and the price stayed: missed profit since the rise only', () => {
  const t = shop().trade();
  const p = t.product('زيت', 1200, 1100);
  t.history(p, [[60, 1000, 1200, 1000, 1000, 'manual'], [30, 1200, 1200, 1000, 1100]]);
  t.sell(p, 50, { at: ago(45), cost: 1000 });
  t.sell(p, 20, { at: ago(20), cost: 1100 });
  const f = one(t.find('rise'));
  assert.deepEqual([f.kind, f.amount], ['check', 2000]);
  assert.equal(f.fix.suggest, 1350, 'keeps the old share of profit, rounded up to a shelf price');
  assert.equal(t.audit().totals.lost, 0);
});

test('no rise when the price followed, when the cost was corrected, or when it fell back', () => {
  const t = shop().trade();
  const a = t.product('زيت', 1300, 1100);
  t.history(a, [[30, 1200, 1200, 1000, 1100], [29, 1200, 1300, 1100, 1100, 'manual']]);
  t.sell(a, 100, { at: ago(5) });
  const b = t.product('سكر', 5000, 2500);
  t.history(b, [[30, 5000, 5000, 100, 2500, 'manual']]);
  t.sell(b, 100, { at: ago(5) });
  const c = t.product('أرز', 1200, 1000);
  t.history(c, [[30, 1200, 1200, 1000, 1100], [10, 1200, 1200, 1100, 1000]]);
  t.sell(c, 100, { at: ago(5) });
  const e = t.product('جديد', 1200, 1000);
  t.history(e, [[30, 1200, 1200, 0, 1000]]);
  t.sell(e, 100, { at: ago(5) });
  assert.deepEqual(t.find('rise'), []);
});

test('an item below cost is not repeated as a cost rise', () => {
  const t = shop().trade();
  const p = t.product('زيت', 1000, 1100);
  t.history(p, [[30, 1000, 1000, 900, 1100]]);
  t.sell(p, 50, { at: ago(5) });
  assert.deepEqual(t.audit().findings.map((f) => f.check), ['below']);
});

test('the same item from two suppliers: what was paid above the cheaper one', () => {
  const t = shop().trade();
  const p = t.product('شاي', 1500, 1000);
  t.invoice('purchase', [[p, 100, 0, 1000, { total: 100000 }]], { supplier_id: 's1', at: ago(20) });
  t.invoice('purchase', [[p, 100, 0, 900, { total: 90000 }]], { supplier_id: 's2', at: ago(10) });
  const f = one(t.find('supplier'));
  assert.deepEqual([f.amount, f.kind], [10000, 'check']);
  assert.match(f.title, /خالد/);
  // بفارق بسيط، أو من تاجر واحد: لا شيء
  const u = shop().trade();
  const q = u.product('شاي', 1500, 1000);
  u.invoice('purchase', [[q, 100, 0, 1000, { total: 100000 }]], { supplier_id: 's1', at: ago(20) });
  u.invoice('purchase', [[q, 100, 0, 900, { total: 90000 }]], { supplier_id: 's1', at: ago(10) });
  u.invoice('purchase', [[q, 100, 0, 990, { total: 89000 }]], { supplier_id: 's2', at: ago(9) });
  assert.deepEqual(u.find('supplier'), []);
});

test('missed profit is not added twice when the supplier and the rise are the same money', () => {
  const t = shop().trade();
  const p = t.product('شاي', 1500, 1000);
  t.history(p, [[20, 1500, 1500, 900, 1000]]);
  t.invoice('purchase', [[p, 100, 0, 1000, { total: 100000 }]], { supplier_id: 's1', at: ago(20) });
  t.invoice('purchase', [[p, 100, 0, 900, { total: 90000 }]], { supplier_id: 's2', at: ago(30) });
  t.sell(p, 100, { at: ago(5) });
  const r = t.audit();
  assert.deepEqual(r.findings.map((f) => f.check).sort(), ['rise', 'supplier']);
  assert.equal(r.totals.check, 10000);
});

// ---------- أين ينقص مالك؟ ----------

const STAFF = { enabled: true, owner: { name: 'سامي' }, members: [{ id: 'u1', name: 'رامي', active: true }, { id: 'u2', name: 'علي', active: true }] };

test('a drawer that keeps coming short, net of what came over', () => {
  const t = shop().trade();
  t.close(20, -3000); t.close(15, -2500); t.close(10, 1000); t.close(5, 0);
  const f = one(t.find('short'));
  assert.deepEqual([f.amount, f.kind, f.key], [4500, 'lost', 'short:shop']);
  // نقص يعوضه زيادة، أو نقص صغير مرة واحدة: خطأ عدّ
  const u = shop().trade();
  u.close(20, -3000); u.close(19, 2900); u.close(5, -200);
  assert.deepEqual(u.find('short'), []);
  const v = shop().trade();
  v.close(20, -2000);
  assert.deepEqual(v.find('short'), []);
  v.close(19, -9000);
  assert.equal(one(v.find('short')).amount, 11000);
});

test('a shortage that repeats on one weekday says which', () => {
  const t = shop().trade();
  for (const w of [1, 2, 3, 4]) t.close(w * 7, -2000);
  t.close(3, -500);
  const day = new Date(ago(7)).getDay();
  assert.match(one(t.find('short')).text, new RegExp(`4 من 5 يوم ${['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'][day]}`));
});

test('several signs about one cashier become one careful finding', () => {
  const t = shop({ staff: STAFF });
  t.trade(60, { created_by: 'u1' }).trade(60, { created_by: 'u2' });
  for (let i = 0; i < 8; i++) t.act('invoice_void', 'u1', { total: 4000 });
  t.act('invoice_void', 'u2', { total: 4000 });
  for (let i = 0; i < 9; i++) t.act('cart_removed', 'u1', { value: 1500 });
  t.close(6, -4000, { user: 'u1' }); t.close(4, -3000, { user: 'u1' }); t.close(4, 0, { user: 'u2' });
  const r = t.audit();
  const f = one(r.findings);
  assert.deepEqual([f.key, f.kind, f.amount, f.lines.length], ['staff:u1', 'lost', 7000, 3]);
  assert.equal(r.totals.lost, 7000, 'voids and removals are shown, never summed as a loss');
  assert.match(f.title, /يحتاج مراجعة/);
  assert.doesNotMatch(JSON.stringify(f), /سرق|سارق|اختلاس|متهم/);
});

test('a busy cashier, a small sample, or the owner is not singled out', () => {
  const busy = shop({ staff: STAFF });
  busy.trade(200, { created_by: 'u1' }).trade(50, { created_by: 'u2' });
  for (let i = 0; i < 8; i++) busy.act('invoice_void', 'u1', { total: 4000 });
  for (let i = 0; i < 2; i++) busy.act('invoice_void', 'u2', { total: 4000 });
  assert.deepEqual(busy.audit().findings, []);
  const tiny = shop({ staff: STAFF });
  tiny.trade(60, { created_by: 'u2' }).trade(5, { created_by: 'u1' });
  for (let i = 0; i < 6; i++) tiny.act('invoice_void', 'u1', { total: 9000 });
  assert.deepEqual(tiny.audit().findings, []);
  const owner = shop({ staff: STAFF });
  owner.trade(60).trade(60, { created_by: 'u1' });
  for (let i = 0; i < 20; i++) owner.act('invoice_void', null, { total: 9000 });
  assert.deepEqual(owner.audit().findings, []);
  const off = shop();
  off.trade(60, { created_by: 'u1' }).trade(60);
  for (let i = 0; i < 20; i++) off.act('invoice_void', 'u1', { total: 9000 });
  assert.deepEqual(off.audit().findings, [], 'staff switched off');
});

test('discounts well above the others: only the extra is counted, coupons are not the cashier', () => {
  const t = shop({ staff: STAFF });
  t.trade(40, { created_by: 'u1', discount: 500 }).trade(40, { created_by: 'u2', discount: 50 });
  const f = one(t.find('discount'));
  assert.deepEqual([f.user_id, f.kind], ['u1', 'check']);
  assert.ok(f.amount > 17000 && f.amount < 20000, String(f.amount));
  const u = shop({ staff: STAFF });
  u.trade(40, { created_by: 'u1', discount: 500, notes: { coupon: 'EID' } }).trade(40, { created_by: 'u2', discount: 50 });
  assert.deepEqual(u.find('discount'), []);
});

test('transfers: one that never came, a notice used twice, and ones nobody confirmed', () => {
  const t = shop().trade();
  const row = (id, days, amount, o = {}) => ({ id, at: ago(days), amount, label: `فاتورة ${id}`, invoice_id: id, state: null, stateAt: null, dup: [], ...o });
  t.d.transfers.push(
    row('a', 10, 5000, { state: 'missing', stateAt: ago(3) }), row('b', 9, 8000, { state: 'arrived', stateAt: ago(8) }),
    row('c', 8, 7000, { state: 'arrived', stateAt: ago(8), dup: ['d'] }), row('d', 7, 7000, { dup: ['c'] }),
    row('e', 6, 3000), row('f', 1, 9000),
  );
  assert.deepEqual([one(t.find('missing')).amount, one(t.find('missing')).kind], [5000, 'lost']);
  assert.deepEqual([one(t.find('dup')).amount, one(t.find('dup')).kind], [7000, 'check'], 'the first use is fine');
  assert.equal(one(t.find('wait')).amount, 3000, 'yesterday is too early to ask, and the repeated one is told once');
  const u = shop().trade();
  u.d.transfers.push(row('a', 10, 5000), row('b', 9, 8000));
  assert.deepEqual(u.find('wait'), [], 'a shop that never confirms is told in coverage instead');
  assert.ok(u.audit().coverage.some((x) => x.key === 'transfers'));
});

// ---------- أين تختفي بضاعتك؟ ----------

test('stock counts: net shortage by item; a revaluation or a typed quantity is not a count', () => {
  const t = shop().trade();
  const a = t.product('حليب', 700, 600), b = t.product('جبنة', 1500, 1200);
  const move = (p, qty, o = {}) => t.d.movements.push({ id: `m${++seq}`, product_id: p.id, type: 'adjustment', ref_type: 'stock_count', qty: qty * 1000, unit_cost: p.cost_price, cost_milli: null, created_at: ago(5), ...o });
  move(a, -10); move(b, 1);
  move(a, -100, { ref_type: null }); move(a, -50, { note: 'إعادة تقييم التكلفة' });
  const f = one(t.find('count'));
  assert.deepEqual([f.amount, f.kind, f.lines.length], [4800, 'lost', 1]);
  assert.match(f.text, /زاد 12\.00/);
  move(b, 3);
  assert.deepEqual(t.find('count')[0].amount, 1200);
  move(b, 5);
  assert.deepEqual(t.find('count'), [], 'what is over covers what is short');
});

test('damage is told only when it is big next to the sales', () => {
  const t = shop().trade(30);
  const p = t.product('خس', 500, 300);
  t.d.movements.push({ id: 'd1', product_id: p.id, type: 'damage', qty: -5000, unit_cost: 300, cost_milli: null, created_at: ago(3) });
  assert.deepEqual(t.find('damage'), []);
  t.d.movements.push({ id: 'd2', product_id: p.id, type: 'damage', qty: -15000, unit_cost: 300, cost_milli: null, created_at: ago(3) });
  assert.equal(one(t.find('damage')).amount, 6000);
});

test('expiry: what is already gone is a loss, what will not sell in time is stuck, what will sell is quiet', () => {
  const t = shop().trade();
  const [a, b, c] = ['لبن', 'عصير', 'خبز'].map((n) => t.product(n, 500, 400, { last_sale_at: ago(80) }));
  t.d.sold.set(b.id, 30000).set(c.id, 90000);
  t.d.expiries.push({ p: a, date: '2026-12-15', qty: 10000, days: -5 }, { p: b, date: '2026-12-30', qty: 40000, days: 10 }, { p: c, date: '2026-12-30', qty: 20000, days: 10 });
  assert.deepEqual([one(t.find('expired')).amount, one(t.find('expired')).kind], [4000, 'lost']);
  const s = one(t.find('expiring'));
  assert.deepEqual([s.amount, s.kind], [12000, 'stuck'], '40 in stock, one a day, 10 days: 30 left');
});

// ---------- أين مالك المحبوس؟ ----------

test('old debts: only the part older than two months, and who still buys on credit', () => {
  const t = shop().trade();
  const entry = (id, days, amount) => ({ id, customer_id: 'x', type: 'debt', amount, created_at: ago(days), note: null });
  t.d.debts = agingReport([
    { id: 'c1', name: 'أبو خليل', entries: [entry('1', 100, 30000), entry('2', 5, 10000)] },
    { id: 'c2', name: 'أم أحمد', entries: [entry('3', 70, 8000)] },
    { id: 'c3', name: 'محمود', entries: [entry('4', 20, 90000)] },
  ], NOW).rows;
  const f = one(t.find('debts'));
  assert.deepEqual([f.amount, f.kind, f.lines.length], [38000, 'stuck', 2]);
  assert.match(f.text, /واحد منهم ما زال يأخذ/);
});

test('dead stock tells when it was bought again', () => {
  const t = shop().trade();
  const p = t.product('شال', 9000, 6000, { last_sale_at: ago(100) });
  const f = one(t.find('dead'));
  assert.equal(f.amount, 60000);
  assert.doesNotMatch(f.text, /مرة أخرى/);
  t.invoice('purchase', [[p, 5, 0, 6000, { total: 30000 }]], { supplier_id: 's1', at: ago(30) });
  assert.match(one(t.find('dead')).text, /مرة أخرى/);
});

// ---------- أين أخطاء التسجيل؟ ----------

test('a price far from the usual one: once is a mistake, repeated is a decision', () => {
  const t = shop().trade();
  const p = t.product('عطر', 5000, 3000);
  for (let i = 0; i < 10; i++) t.sell(p, 1, { at: ago(10 + i) });
  const bad = t.sell(p, 1, { price: 500, at: ago(2) });
  const r = t.audit();
  assert.deepEqual(r.findings.map((f) => f.check), ['odd'], 'not told again as sold below cost');
  assert.deepEqual([r.findings[0].amount, r.findings[0].fix.id], [4500, bad.id]);
  t.sell(p, 1, { price: 500, at: ago(1) }); t.sell(p, 1, { price: 500, at: ago(1) });
  assert.deepEqual(t.find('odd'), []);
  assert.equal(t.find('below').length, 1);
});

test('a purchase entered twice, but not a standing order', () => {
  const t = shop().trade();
  const p = t.product('شاي', 1500, 1000);
  const buy = (days, o = {}) => t.invoice('purchase', [[p, 10, 0, 1000, { total: 10000 }]], { supplier_id: 's1', at: ago(days), ...o });
  buy(5);
  const second = buy(4.9);
  const f = one(t.find('dupbuy'));
  assert.deepEqual([f.fix.id, f.amount, f.kind], [second.id, 10000, 'check']);
  assert.deepEqual(t.find('dupbuy', { [f.key]: to }), []);
  second.status = 'void';
  assert.deepEqual(t.find('dupbuy'), []);
  const u = shop().trade();
  const bread = u.product('خبز', 400, 300);
  for (let i = 1; i < 30; i++) u.invoice('purchase', [[bread, 50, 0, 300, { total: 15000 }]], { supplier_id: 's1', at: ago(i) });
  assert.deepEqual(u.find('dupbuy'), []);
});

test('an expense entered twice the same day, but not two salaries or two days', () => {
  const t = shop().trade();
  const spend = (id, o = {}) => t.d.expenses.push({ id, category: 'electricity', amount: 20000, spent_at: ago(5), created_at: ago(5), employee_id: null, period: null, ...o });
  spend('e1');
  spend('e2', { category: 'salary', employee_id: 'w1' }); spend('e3', { category: 'salary', employee_id: 'w2' });
  spend('e4', { spent_at: ago(35) }); spend('e5', { amount: 300, category: 'transport' }); spend('e6', { amount: 300, category: 'transport' });
  assert.deepEqual(t.find('dupexp'), []);
  spend('e7', { created_at: ago(4) });
  assert.deepEqual([one(t.find('dupexp')).amount, one(t.find('dupexp')).key], [20000, 'dupexp:e7']);
});

test('negative stock has no amount and needs more than one or two items', () => {
  const t = shop().trade();
  t.product('أ', 100, 50, { qty: -1000 }); t.product('ب', 100, 50, { qty: -2000 });
  assert.deepEqual(t.find('negative'), []);
  t.product('ج', 100, 50, { qty: -3000 }); t.product('د', 100, 50, { qty: -9000, tracked: false });
  assert.deepEqual([one(t.find('negative')).kind, one(t.find('negative')).amount, one(t.find('negative')).lines.length], ['info', 0, 3]);
});

// ---------- ما بعد الفحص ----------

test('«I know»: a state stays quiet for a month, an event counts only what came after', () => {
  const t = shop().trade();
  const p = t.product('كولا', 300, 340);
  t.sell(p, 100);
  assert.deepEqual(t.find('below', { [`below:${p.id}`]: ago(1) }), []);
  assert.equal(t.find('below', { [`below:${p.id}`]: ago(31) }).length, 1);
  t.close(20, -5000); t.close(10, -5000); t.close(2, -1500); t.close(1, -1500);
  assert.equal(one(t.find('short')).amount, 13000);
  assert.equal(one(t.find('short', { 'short:shop': ago(5) })).amount, 3000);
  let known = {};
  for (let i = 0; i < KNOWN_MAX + 20; i++) known = withKnown(known, `k${i}`, new Date(NOW + i * 1000).toISOString());
  assert.equal(Object.keys(known).length, KNOWN_MAX);
  assert.ok(!('k0' in known) && `k${KNOWN_MAX + 19}` in known);
  assert.ok(!('k50' in withKnown(known, 'k50', null)));
});

test('kinds are never summed together, and what is certain comes first', () => {
  const t = shop().trade();
  t.sell(t.product('كولا', 300, 340), 100);
  t.d.debts = [{ id: 'c1', name: 'زبون', buckets: [0, 0, 20000, 0], oldestDays: 80, total: 20000 }];
  const r = t.audit();
  assert.deepEqual(r.findings.map((f) => f.check), ['below', 'debts']);
  assert.deepEqual(r.totals, { lost: 4000, check: 0, stuck: 20000 });
  assert.deepEqual(auditTotals([{ kind: 'check', amount: 5, counted: false }, { kind: 'check', amount: 7 }]), { lost: 0, check: 7, stuck: 0 });
});

test('the daily word is only for something new, or something that grew', () => {
  const t = shop().trade();
  const p = t.product('كولا', 300, 340);
  t.sell(p, 100);
  const r = t.audit();
  assert.equal(urgentFindings(r).length, 1);
  assert.deepEqual(urgentFindings(r, seenOf(r)), []);
  t.sell(p, 30);
  assert.deepEqual(urgentFindings(t.audit(), seenOf(r)), [], 'a little more is not news');
  t.sell(p, 200);
  assert.equal(urgentFindings(t.audit(), seenOf(r)).length, 1);
});

test('the saved counter counts real sales above the old price, never more than the fix itself', () => {
  const p = { id: 'p', name: 'كولا' };
  const row = (days, qty, price, type = 'sale', status = 'final') => ({ inv: { type, status, created_at: ago(days) }, l: { product_id: 'p', qty: qty * 1000, unit_factor: 1000, total: qty * price } });
  const fix = { p: p.id, name: p.name, at: ago(20), from: 300, to: 380 };
  const g = (rows, f = fix) => fixGains([f], rows, { now: NOW });
  assert.equal(g([row(25, 50, 300), row(10, 50, 380)]).total, 4000);
  assert.equal(g([row(10, 50, 450)]).total, 4000, 'a later rise by the owner is not ours');
  assert.equal(g([row(10, 50, 280)]).total, 0, 'never negative');
  assert.equal(g([row(10, 50, 380), row(9, 10, 380, 'sale_return'), row(8, 99, 380, 'sale', 'void')]).total, 3200);
  assert.equal(g([row(25, 300, 300), row(10, 50, 380)]).items[0].drop, 75, 'sales fell after the rise: say so');
  assert.equal(g([row(25, 60, 300), row(10, 50, 380)]).items[0].drop, 0);
  const again = withFix(withFix([], fix), { ...fix, at: ago(2), from: 380, to: 420 });
  assert.deepEqual(again, [{ ...fix, to: 420 }], 'two fixes of one item are one, from the first price');
  let many = [];
  for (let i = 0; i < FIXES_MAX + 5; i++) many = withFix(many, { ...fix, p: `p${i}` });
  assert.equal(many.length, FIXES_MAX);
});

test('every finding has a known check, group and kind, a title, and something to do', () => {
  const t = shop({ staff: STAFF });
  t.trade(60, { created_by: 'u1' }).trade(60, { created_by: 'u2' });
  t.sell(t.product('كولا', 300, 340), 100);
  t.close(20, -5000); t.close(10, -5000);
  t.product('شال', 9000, 6000, { last_sale_at: ago(100) });
  for (const n of ['أ', 'ب', 'ج']) t.product(n, 100, 50, { qty: -1000 });
  const r = t.audit();
  assert.equal(r.findings.length, 4);
  for (const f of r.findings) {
    assert.ok(CHECK_IDS.includes(f.check) && AUDIT_KINDS[f.kind] && AUDIT_GROUPS.some((g) => g.id === f.group), f.key);
    assert.ok(f.title && f.text && f.at && (f.fix || f.lines.some((l) => l.fix)), f.key);
    assert.ok(Number.isSafeInteger(f.amount) && f.amount >= 0, f.key);
  }
  assert.equal(new Set(r.findings.map((f) => f.key)).size, r.findings.length);
  const s = auditSections(r);
  assert.equal(s[0].rows[0][1], '140.00 ₪');
  assert.ok(s.every((x) => x.rows.every((row) => row.length === x.head.length)));
});

test('Arabic counting', () => {
  assert.deepEqual([1, 2, 3, 10, 11, 100, 103].map((n) => count(n, 'مرة', 'مرتين', 'مرات', 'مرة')), ['مرة', 'مرتين', '3 مرات', '10 مرات', '11 مرة', '100 مرة', '103 مرات']);
});
