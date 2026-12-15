import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createQuoteRepo } from '../src/features/quotes/repo.js';
import { createInstallmentRepo } from '../src/features/installments/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { makeLine, cartTotals } from '../src/domain/cart.js';
import { applyOffers } from '../src/domain/offers.js';
import { formatInvoiceNumber } from '../src/domain/numbering.js';
import {
  quoteLines, cleanQuote, quoteProblem, quoteState, quoteValidText, quoteActions, filterQuotes, quoteCounts, quoteDoc, quoteCartLines, quoteMessage,
} from '../src/domain/quotes.js';
import {
  addMonths, buildSchedule, cleanPlan, planProblem, planPaid, planProgress, planLine, sortPlans, planCounts, suggestedPayment, installmentReminderText, planDoc,
} from '../src/domain/installments.js';
import { FEATURES, SHOP_TYPES } from '../src/domain/features.js';

const milk = { id: 'p1', name: 'حليب', unit: 'piece', sell_price: 500, cost_price: 350 };
const TODAY = '2026-12-15';

// ---------- عروض الأسعار ----------
test('quotes: numbering, features', () => {
  assert.equal(formatInvoiceNumber('A', 'quote', 4), 'A-E0004');
  assert.equal(formatInvoiceNumber('B', 'installment', 12), 'B-K0012');
  assert.ok(FEATURES.quotes && FEATURES.installments);
  assert.ok(SHOP_TYPES.other.on.includes('quotes') && SHOP_TYPES.other.on.includes('installments'));
  assert.ok(!SHOP_TYPES.grocery.on.includes('quotes'));
});

test('quotes: cleaning keeps the priced lines and the validity', () => {
  const lines = [makeLine(milk, { qty: 3000 }), { ...makeLine(milk), qty: 0 }];
  const t = cartTotals(lines, { type: 'amount', value: 100 });
  const q = cleanQuote({ lines, discount: { type: 'amount', value: 100 }, customer_name: '  شركة   النور ', phone: '0599 123 456' }, t, { today: TODAY, validDays: 7 });
  assert.equal(q.lines.length, 1, 'zero-qty lines dropped');
  assert.deepEqual(Object.keys(q.lines[0]).sort(), ['discount', 'factor', 'name', 'product_id', 'qty', 'unit', 'unit_id', 'unit_price']);
  assert.equal(q.customer_name, 'شركة النور');
  assert.equal(q.valid_until, '2026-12-22');
  assert.equal(q.total, 1400);
  assert.equal(q.discount_total, 100);
  assert.equal(quoteProblem(q), null);
  assert.equal(quoteProblem({ ...q, customer_name: null }), 'اكتب اسم الزبون');
  assert.ok(quoteProblem({ ...q, lines: [] }));
  assert.deepEqual(quoteLines([{ ...makeLine(milk), discount: 50 }])[0].discount, 50);
});

test('quotes: state, validity text, actions, filter, counts', () => {
  const base = { id: 'q', number: 'A-E0001', status: 'open', total: 1000, lines: [{ name: 'حليب' }], created_at: '2026-12-10T10:00:00Z' };
  const open = { ...base, valid_until: '2026-12-20' };
  const last = { ...base, id: 'q2', number: 'A-E0002', valid_until: TODAY };
  const expired = { ...base, id: 'q3', number: 'A-E0003', valid_until: '2026-12-14', customer_name: 'سامي' };
  const done = { ...base, id: 'q4', status: 'accepted', valid_until: '2026-12-01', status_at: '2026-12-02' };
  const off = { ...base, id: 'q5', status: 'cancelled', valid_until: '2026-12-30' };
  assert.equal(quoteState(open, TODAY), 'open');
  assert.equal(quoteState(last, TODAY), 'open', 'valid through its last day');
  assert.equal(quoteState(expired, TODAY), 'expired');
  assert.equal(quoteState(done, TODAY), 'accepted');
  assert.equal(quoteValidText(open, TODAY), 'صالح حتى 20/12/2026 (5 أيام)');
  assert.equal(quoteValidText(last, TODAY), 'صالح حتى 15/12/2026 (آخر يوم)');
  assert.equal(quoteValidText(expired, TODAY), 'انتهى في 14/12/2026');
  assert.ok(quoteActions(open, TODAY).includes('sell'));
  assert.ok(quoteActions(expired, TODAY).includes('sell_fresh') && quoteActions(expired, TODAY).includes('renew'));
  assert.deepEqual(quoteActions(done, TODAY), ['share']);
  assert.ok(quoteActions(off, TODAY).includes('reopen'));
  const all = [expired, open, last, done, off];
  assert.deepEqual(filterQuotes(all, { tab: 'open', today: TODAY }).map((x) => x.id), ['q2', 'q', 'q3'], 'open by expiry, then expired');
  assert.deepEqual(filterQuotes(all, { tab: 'accepted', today: TODAY }).map((x) => x.id), ['q4']);
  assert.deepEqual(filterQuotes(all, { tab: 'open', query: 'سامي', today: TODAY }).map((x) => x.id), ['q3']);
  assert.deepEqual(filterQuotes(all, { tab: 'open', query: '3', today: TODAY }).map((x) => x.id), ['q3'], 'by number');
  assert.deepEqual(quoteCounts(all, TODAY), { open: 2, expiring: 1, expired: 1, accepted: 1, openTotal: 2000 });
});

test('quotes: document and message', () => {
  const q = {
    number: 'A-E0001', status: 'open', customer_name: 'شركة النور', phone: '0599123456', created_at: '2026-12-15T10:00:00Z',
    lines: [{ name: 'حليب', qty: 3000, unit_price: 500, discount: 0 }], subtotal: 1500, discount_total: 100, tax: 0, total: 1400, valid_until: '2026-12-22', note: 'التوصيل مجاني',
  };
  const d = quoteDoc(q, { name: 'المحل' }, { currency: 'ILS', today: TODAY });
  assert.equal(d.title, 'عرض سعر');
  assert.equal(d.rows.length, 1);
  assert.ok(d.totals.some((t) => t.label === 'العرض صالح حتى' && t.value === '22/12/2026'));
  assert.ok(d.totals.some((t) => t.label === 'خصم'));
  assert.ok(d.totals.some((t) => t.label === 'ملاحظة'));
  assert.equal(quoteDoc({ ...q, status: 'cancelled' }, {}, { today: TODAY }).title, 'عرض سعر ملغى');
  assert.ok(quoteMessage({ shopName: 'المحل', quote: q }).includes('A-E0001'));
});

test('quotes: back to a cart at quoted or fresh prices', () => {
  const q = { id: 'q1', lines: [{ product_id: 'p1', unit_id: null, name: 'حليب', qty: 2000, unit_price: 450, discount: 50 }, { product_id: 'gone', name: 'صنف حُذف', qty: 1000, unit_price: 300, discount: 0 }] };
  const find = (l) => (l.product_id === 'p1' ? { product: { ...milk, sell_price: 600 }, pack: null, avgCost: 360 } : null);
  const [a, b] = quoteCartLines(q, find);
  assert.equal(a.unit_price, 450, 'quoted price kept');
  assert.equal(a.discount, 50);
  assert.equal(a.unit_cost, 360, 'cost from today');
  assert.ok(a.key.endsWith(':custom'), 'offers will not reprice it');
  assert.equal(b.product_id, null);
  assert.equal(b.unit_price, 300);
  const offers = [{ id: 'o', type: 'percent', percent: 1000, target: { kind: 'all' } }];
  assert.equal(applyOffers([a], offers, { today: TODAY }).saved, 0);
  const [f] = quoteCartLines(q, find, { fresh: true });
  assert.equal(f.unit_price, 600, 'fresh = today price');
  assert.equal(f.discount, 0);
});

let n = 0;
async function setup() {
  const db = createDb(Dexie, `qi-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const products = createProductRepo(deps);
  const sales = createSaleRepo(deps);
  const customers = createCustomerRepo(deps);
  let day = TODAY;
  const quotes = createQuoteRepo({ ...deps, today: () => day });
  const installments = createInstallmentRepo({ ...deps, today: () => day, customers });
  const cash = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const { product } = await products.save({ name: 'حليب', sell_price: 500, cost_price: 400 }, { qty: 20000 });
  return { db, sales, products, customers, quotes, installments, cash, product: await products.get(product.id), setDay: (d) => { day = d; } };
}

test('quotes repo: save, edit, convert inside the sale, never twice', async () => {
  const t = await setup();
  const lines = [makeLine(t.product, { qty: 4000 })];
  const totals = cartTotals(lines);
  const q = await t.quotes.save({ lines, customer_name: 'مدرسة النور', phone: '0598000111' }, totals);
  assert.equal(q.number, 'A-E0001');
  assert.equal(q.status, 'open');
  assert.equal(q.total, 2000);
  assert.equal((await t.db.stock.get(t.product.id)).qty, 20000, 'a quote does not touch stock');
  const lines2 = [makeLine(t.product, { qty: 6000 })];
  const edited = await t.quotes.save({ id: q.id, lines: lines2, customer_name: 'مدرسة النور' }, cartTotals(lines2));
  assert.equal(edited.number, 'A-E0001', 'edit keeps its number');
  assert.equal(edited.total, 3000);
  await t.products.save({ ...t.product, sell_price: 700 });
  const cart = await t.quotes.cartFor(q.id);
  assert.equal(cart.lines[0].unit_price, 500, 'quoted price, not the new one');
  assert.equal(cart.name, 'مدرسة النور');
  const fresh = await t.quotes.cartFor(q.id, { fresh: true });
  assert.equal(fresh.lines[0].unit_price, 700);
  const r = await t.sales.checkout({ lines: cart.lines, payments: [{ kind: 'cash', method_id: t.cash.id, amount: 3000 }], inTx: (w, x) => t.quotes.accept(w, q.id, x.invoice) });
  const after = await t.quotes.get(q.id);
  assert.equal(after.status, 'accepted');
  assert.equal(after.invoice_id, r.invoice.id);
  assert.equal(await t.quotes.cartFor(q.id), null);
  const count = await t.db.invoices.count();
  await assert.rejects(t.sales.checkout({ lines: cart.lines, payments: [{ kind: 'cash', method_id: t.cash.id, amount: 3000 }], inTx: (w, x) => t.quotes.accept(w, q.id, x.invoice) }), /لم يعد مفتوحًا/);
  assert.equal(await t.db.invoices.count(), count, 'the second sale rolled back');
});

test('quotes repo: expiry, renew, cancel, reopen', async () => {
  const t = await setup();
  const lines = [makeLine(t.product)];
  const q = await t.quotes.save({ lines, customer_name: 'سامي' }, cartTotals(lines), { validDays: 3 });
  assert.equal(q.valid_until, '2026-12-18');
  t.setDay('2026-12-20');
  assert.equal((await t.quotes.cartFor(q.id)).state, 'expired');
  const r = await t.quotes.renew(q.id, 7);
  assert.equal(r.valid_until, '2026-12-27');
  await t.quotes.cancel(q.id);
  assert.equal(await t.quotes.cartFor(q.id), null);
  await assert.rejects(t.quotes.save({ id: q.id, lines, customer_name: 'سامي' }, cartTotals(lines)), /أُغلق/);
  await t.quotes.reopen(q.id);
  assert.equal((await t.quotes.get(q.id)).status, 'open');
});

// ---------- التقسيط ----------
test('installments: months and schedule', () => {
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
  const s = buildSchedule({ total: 150000, count: 6, first_due: '2027-01-15' });
  assert.equal(s.length, 6);
  assert.ok(s.every((x) => x.amount === 25000));
  assert.equal(s[5].due, '2027-06-15');
  const odd = buildSchedule({ total: 100000, count: 3, first_due: '2027-01-01' });
  assert.deepEqual(odd.map((x) => x.amount), [33300, 33300, 33400], 'whole shekels, last takes the rest');
  assert.equal(odd.reduce((a, x) => a + x.amount, 0), 100000);
  const weekly = buildSchedule({ total: 1000, count: 4, first_due: '2026-12-20', period: 'week' });
  assert.deepEqual(weekly.map((x) => x.due), ['2026-12-20', '2026-12-27', '2027-01-03', '2027-01-10']);
  const tiny = buildSchedule({ total: 250, count: 3, first_due: '2027-01-01' });
  assert.equal(tiny.reduce((a, x) => a + x.amount, 0), 250);
  assert.ok(tiny.every((x) => x.amount > 0));
  const lumpy = buildSchedule({ total: 1050000, count: 12, first_due: '2027-01-01' });
  assert.equal(lumpy.reduce((a, x) => a + x.amount, 0), 1050000);
  assert.ok(lumpy[11].amount <= lumpy[0].amount * 2);
  assert.deepEqual(buildSchedule({ total: 0, count: 3, first_due: '2027-01-01' }), []);
});

test('installments: validation', () => {
  const p = cleanPlan({ customer_id: 'c', total: 60000, count: 6, first_due: '2027-01-15' });
  assert.equal(p.schedule.length, 6);
  assert.equal(planProblem(p, { balance: 60000 }), null);
  assert.equal(planProblem(p, { balance: 50000 }), 'المبلغ أكبر من دين الزبون');
  assert.equal(planProblem(p, { balance: 80000, planned: 30000 }), 'المبلغ أكبر مما عليه خارج خططه الجارية');
  assert.ok(planProblem(p, { balance: 0 }).includes('لا دين'));
  assert.ok(planProblem({ ...p, count: 1 }));
  assert.ok(planProblem({ ...p, count: 61 }));
  assert.ok(planProblem({ ...p, first_due: null }));
  assert.ok(planProblem({ ...p, customer_id: null }));
});

test('installments: progress fills installments oldest first', () => {
  const plan = { id: 'k', number: 'A-K0001', status: 'active', total: 60000, count: 6, period: 'month', schedule: buildSchedule({ total: 60000, count: 6, first_due: '2026-10-15' }) };
  // مواعيد: 15/10، 15/11، 15/12 (اليوم)، 15/1 …
  const p = planProgress(plan, 15000, TODAY);
  assert.deepEqual(p.items.map((x) => x.state), ['paid', 'partial', 'today', 'upcoming', 'upcoming', 'upcoming'].map((s, i) => (i === 1 ? 'late' : s)));
  assert.equal(p.items[1].paid, 5000);
  assert.equal(p.overdue, 5000 + 10000);
  assert.equal(p.lateCount, 1);
  assert.equal(p.remaining, 45000);
  assert.equal(p.next.n, 2);
  assert.equal(suggestedPayment(p), 15000);
  assert.ok(planLine(p).startsWith('متأخر قسط'));
  const ok = planProgress(plan, 30000, TODAY);
  assert.equal(ok.overdue, 0);
  assert.equal(ok.next.n, 4);
  assert.equal(suggestedPayment(ok), 10000);
  assert.ok(planLine(ok).startsWith('القسط القادم'));
  const done = planProgress(plan, 60000, TODAY);
  assert.ok(done.done);
  assert.equal(done.status, 'done');
  assert.equal(planLine(done), 'سُدّدت كاملة');
  assert.equal(planProgress({ ...plan, status: 'cancelled' }, 0, TODAY).status, 'cancelled');
  const text = installmentReminderText({ shopName: 'المحل', customerName: 'سامي', plan, progress: p });
  assert.ok(text.includes('A-K0001') && text.includes('سامي'));
  const doc = planDoc(plan, p, { name: 'المحل' }, { customerName: 'سامي' });
  assert.equal(doc.rows.length, 6);
  assert.equal(doc.rows[0].calc, 'مدفوع');
  // الترتيب والأعداد
  const rows = [{ plan, progress: ok }, { plan, progress: p }, { plan, progress: done }];
  assert.deepEqual(sortPlans(rows).map((r) => r.progress), [p, ok, done]);
  const c = planCounts(rows, TODAY);
  assert.equal(c.active, 2);
  assert.equal(c.late, 1);
  assert.equal(c.lateAmount, 15000);
  assert.equal(c.remaining, 45000 + 30000);
});

test('installments: paid counts only live entries of the plan', () => {
  const e = (amount, extra = {}) => ({ id: uuid(), customer_id: 'c', type: 'payment', amount, created_at: '2026-12-01T10:00:00Z', ...extra });
  const pay = e(-5000, { plan_id: 'k' });
  const other = e(-3000);
  const voided = e(-2000, { plan_id: 'k' });
  const reverse = e(2000, { plan_id: 'k', note: `void:${voided.id}` });
  assert.equal(planPaid([e(60000, { type: 'sale_credit' }), pay, other, voided, reverse], 'k'), 5000);
});

test('installments repo: plan on a credit sale, pay, void, cancel', async () => {
  const t = await setup();
  const c = await t.customers.create({ name: 'أبو سامي', phone: '0599111222' });
  const sale = await t.sales.checkout({ lines: [makeLine(t.product, { qty: 12000 })], customerId: c.id, payments: [{ kind: 'cash', method_id: t.cash.id, amount: 1000 }, { kind: 'credit', amount: 5000 }] });
  assert.equal(await t.customers.balance(c.id), 5000);
  assert.deepEqual(await t.installments.room(c.id), { balance: 5000, planned: 0, room: 5000 });
  await assert.rejects(t.installments.create({ customer_id: c.id, total: 6000, count: 5, first_due: '2027-01-15' }), /أكبر من دين/);
  const plan = await t.installments.create({ customer_id: c.id, invoice_id: sale.invoice.id, total: 5000, count: 5, first_due: '2027-01-15' });
  assert.equal(plan.number, 'A-K0001');
  assert.equal(plan.schedule.length, 5);
  assert.equal(await t.customers.balance(c.id), 5000, 'a plan does not change the debt');
  assert.equal((await t.installments.room(c.id)).room, 0);
  await assert.rejects(t.installments.create({ customer_id: c.id, total: 1000, count: 2, first_due: '2027-01-15' }), /خارج خططه/);

  const entry = await t.installments.pay(plan.id, 1500, { id: t.cash.id, kind: 'cash' });
  assert.equal(entry.plan_id, plan.id);
  assert.ok(entry.payment_id, 'a normal receipt voucher');
  assert.equal(await t.customers.balance(c.id), 3500);
  let row = await t.installments.get(plan.id);
  assert.equal(row.progress.paid, 1500);
  assert.deepEqual(row.progress.items.map((x) => x.state).slice(0, 2), ['paid', 'partial']);
  await assert.rejects(t.installments.pay(plan.id, 4000, null), /أكبر من الباقي/);
  // دفعة عامة: الدين صار 3000 والخطة لا تبقى بأكثر منه
  const general = await t.customers.recordPayment(c.id, 500, null);
  assert.equal((await t.installments.get(plan.id)).progress.paid, 2000);
  // حذف الدفعة يعيدها للخطة
  await t.customers.voidEntry(entry);
  row = await t.installments.get(plan.id);
  assert.equal(row.progress.paid, 500, 'debt is 4500 now: the plan cannot owe more than that');
  await t.customers.voidEntry(general);
  assert.equal((await t.installments.get(plan.id)).progress.paid, 0);
  // تُسدَّد كاملة
  await t.installments.pay(plan.id, 4000, null, { discount: 1000 });
  row = await t.installments.get(plan.id);
  assert.ok(row.progress.done);
  await assert.rejects(t.installments.pay(plan.id, 100, null), /سُدّدت/);
  const list = await t.installments.forCustomer(c.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].customer.name, 'أبو سامي');
});

test('installments: a plan never owes more than the customer', async () => {
  const { plansPaid } = await import('../src/domain/installments.js');
  const mk = (id, total, created_at, status = 'active') => ({ id, total, status, created_at, schedule: [{ due: '2027-01-01', amount: total }] });
  const plans = [mk('b', 3000, '2026-12-02'), mk('a', 5000, '2026-12-01'), mk('x', 9000, '2026-11-01', 'cancelled')];
  const entries = [{ id: '1', amount: 8000, created_at: '2026-11-30' }, { id: '2', amount: -1000, plan_id: 'b', created_at: '2026-12-05' }, { id: '3', amount: -3000, created_at: '2026-12-06' }];
  // الدين 4000: الخطة الأقدم (a) تأخذ أولًا كل باقيها؟ لا — باقي a 5000 > 4000 فتأخذ 4000، وb مسدّدة بالقدر
  const paid = plansPaid(plans, entries);
  assert.equal(paid.get('a'), 1000);
  assert.equal(paid.get('b'), 3000);
  assert.equal(paid.get('x'), 0, 'cancelled plans keep their own count');
  assert.equal(plansPaid([mk('a', 5000, '2026-12-01')], [{ id: '1', amount: 9000 }]).get('a'), 0);
});

test('installments repo: cancel keeps the debt', async () => {
  const t = await setup();
  const c = await t.customers.create({ name: 'رامي' });
  await t.customers.addDebt(c.id, 9000);
  const plan = await t.installments.create({ customer_id: c.id, total: 9000, count: 3, period: 'week', first_due: '2026-12-22' });
  await t.installments.cancel(plan.id);
  assert.equal((await t.installments.get(plan.id)).progress.status, 'cancelled');
  assert.equal(await t.customers.balance(c.id), 9000);
  assert.equal((await t.installments.room(c.id)).room, 9000, 'a cancelled plan frees the debt');
  await t.installments.reopen(plan.id);
  assert.equal((await t.installments.get(plan.id)).progress.status, 'active');
});
