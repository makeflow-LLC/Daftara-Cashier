import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createLoyaltyRepo } from '../src/features/loyalty/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { makeLine, cartTotals } from '../src/domain/cart.js';
import {
  DEFAULT_RULES, rulesProblem, loyaltyRules, cashbackBp, earnFor, pointsValue, maxRedeem, pointsText, redeemPlan, invoicePoints,
  voidEntries, returnEntries, adjustProblem, loyaltySummary, receiptLines, balanceMessage, rulesText, balanceOf,
} from '../src/domain/loyalty.js';
import {
  parseRate, rateText, commissionProblem, hasPlan, staffSales, commissionPaid, commissionStatus, commissionBoard, targetText, commissionText, COMMISSION,
} from '../src/domain/commission.js';
import { receiptModel } from '../src/domain/invoice.js';
import { FEATURES, SHOP_TYPES } from '../src/domain/features.js';
import { EXPENSE_CATEGORIES, categoryName } from '../src/domain/expenses.js';

const RULES = { spend: 1000, per: 100, worth: 500, min: 100 }; // كل 10 = نقطة، كل 100 نقطة = 5
const milk = { id: 'p1', name: 'حليب', unit: 'piece', sell_price: 500, cost_price: 350 };

// ---------- نقاط الولاء: القواعد ----------
test('loyalty: rules, feature flag, cashback', () => {
  assert.ok(FEATURES.loyalty);
  assert.ok(SHOP_TYPES.grocery.on.includes('loyalty') && SHOP_TYPES.pharmacy.on.includes('loyalty'));
  assert.ok(!SHOP_TYPES.fabrics.on.includes('loyalty'));
  assert.equal(rulesProblem(DEFAULT_RULES), null);
  assert.ok(rulesProblem({ spend: 0, per: 100, worth: 500 }));
  assert.ok(rulesProblem({ spend: 1000, per: 0, worth: 500 }));
  assert.ok(rulesProblem({ spend: 100, per: 1, worth: 100 }), 'gives back 100%: a typing mistake');
  assert.equal(cashbackBp(RULES), 50, '0.5%');
  assert.equal(loyaltyRules({ loyalty: { on: true, spend: 1000, per: 100, worth: 500 } }).min, 100, 'min defaults to per');
  assert.equal(loyaltyRules({ loyalty: { on: false, spend: 1000, per: 100, worth: 500 } }), null);
  assert.equal(loyaltyRules({ loyalty: { on: true, spend: 1000, per: 100, worth: 500 } }, false), null, 'feature off');
  assert.equal(loyaltyRules({}), null);
  assert.equal(rulesText(RULES).length, 2);
  assert.match(rulesText(RULES)[1], /0\.5%/);
});

test('loyalty: earn, value, max redeem, wording', () => {
  assert.equal(earnFor(12999, RULES), 12);
  assert.equal(earnFor(999, RULES), 0);
  assert.equal(earnFor(5000, null), 0);
  assert.equal(pointsValue(340, RULES), 1700);
  assert.equal(pointsValue(1, RULES), 5);
  assert.equal(maxRedeem(340, 100000, RULES), 340);
  assert.equal(maxRedeem(340, 1000, RULES), 200, 'never worth more than the bill');
  assert.equal(maxRedeem(99, 100000, RULES), 0, 'below the minimum');
  assert.equal(maxRedeem(340, 0, RULES), 0);
  assert.equal(pointsText(1), 'نقطة واحدة');
  assert.equal(pointsText(2), 'نقطتان');
  assert.equal(pointsText(5), '5 نقاط');
  assert.equal(pointsText(120), '120 نقطة');
  assert.equal(pointsText(1500), '1,500 نقطة');
});

test('loyalty: redeeming becomes one amount discount on top of the invoice discount', () => {
  const lines = [makeLine(milk, { qty: 10000 })]; // 5000
  const plain = redeemPlan(lines, null, 0, RULES);
  assert.equal(plain.points, 0);
  assert.equal(plain.totals.total, 5000);
  const r = redeemPlan(lines, { type: 'percent', value: 1000 }, 200, RULES); // 10% = 500، ثم 200 نقطة = 1000
  assert.equal(r.points, 200);
  assert.equal(r.value, 1000);
  assert.deepEqual(r.discount, { type: 'amount', value: 1500 });
  assert.equal(r.totals.total, 3500);
  const capped = redeemPlan(lines, { type: 'amount', value: 4000 }, 900, RULES); // بقي 1000 ← 200 نقطة فقط
  assert.equal(capped.points, 200);
  assert.equal(capped.totals.total, 0);
  assert.equal(redeemPlan(lines, null, 200, null).points, 0, 'programme off');
});

test('loyalty: void and return entries', () => {
  const inv = { id: 'i1', number: 'A-0001', customer_id: 'c1', total: 10000 };
  const entries = [
    { customer_id: 'c1', type: 'redeem', points: -100, amount: 500, invoice_id: 'i1' },
    { customer_id: 'c1', type: 'earn', points: 10, amount: 10000, invoice_id: 'i1' },
    { customer_id: 'c1', type: 'earn', points: 7, amount: 7000, invoice_id: 'other' },
  ];
  assert.deepEqual(invoicePoints(entries, 'i1'), { earned: 10, redeemed: 100, value: 500 });
  const v = voidEntries(entries, inv);
  assert.deepEqual(v.map((e) => [e.type, e.points, e.amount]), [['unearn', -10, 0], ['restore', 100, 500]]);
  assert.deepEqual(voidEntries([...entries, ...v], inv), [], 'nothing left to reverse');
  // مرتجع 25% ثم الباقي
  const r1 = returnEntries(entries, inv, 2500, false, 'A-R0001');
  assert.deepEqual(r1.map((e) => [e.type, e.points, e.amount]), [['unearn', -3, 0], ['restore', 25, 125]], 'earn reversal rounds up, restore rounds down');
  const after1 = [...entries, ...r1];
  const r2 = returnEntries(after1, inv, 10000, true);
  assert.deepEqual(r2.map((e) => [e.type, e.points, e.amount]), [['unearn', -7, 0], ['restore', 75, 375]]);
  assert.deepEqual(invoicePoints([...after1, ...r2], 'i1'), { earned: 0, redeemed: 0, value: 0 });
  assert.equal(balanceOf([...after1, ...r2]), 7);
  assert.deepEqual(returnEntries([], inv, 5000, false), [], 'an invoice with no points');
});

test('loyalty: adjust, summary, receipt lines, message', () => {
  assert.ok(adjustProblem(0, 10));
  assert.ok(adjustProblem(-11, 10));
  assert.equal(adjustProblem(-10, 10), null);
  assert.equal(adjustProblem(50, 0), null);
  const customers = [{ id: 'c1', name: 'سامي' }, { id: 'c2', name: 'ليلى' }, { id: 'c3', name: 'محذوف', deleted: true }];
  const entries = [
    { customer_id: 'c1', type: 'earn', points: 300, amount: 0, created_at: '2026-11-01T10:00:00Z' },
    { customer_id: 'c1', type: 'redeem', points: -100, amount: 500, created_at: '2026-12-05T10:00:00Z' },
    { customer_id: 'c2', type: 'earn', points: 40, amount: 0, created_at: '2026-12-06T10:00:00Z' },
    { customer_id: 'c3', type: 'earn', points: 900, amount: 0, created_at: '2026-12-06T10:00:00Z' },
  ];
  const s = loyaltySummary(entries, customers, RULES, { from: '2026-12-01T00:00:00Z' });
  assert.equal(s.holders, 2);
  assert.equal(s.points, 240);
  assert.equal(s.value, 1200);
  assert.equal(s.earned, 940);
  assert.equal(s.redeemed, 100);
  assert.equal(s.redeemedValue, 500);
  assert.deepEqual(s.top.map((r) => r.customer.name), ['سامي', 'ليلى']);
  assert.deepEqual(receiptLines(null), []);
  assert.deepEqual(receiptLines({ earned: 0, redeemed: 0, balance: 0 }), []);
  assert.deepEqual(receiptLines({ earned: 12, redeemed: 100, balance: 252 }).map((l) => l.value), ['100', '+12', '252']);
  const msg = balanceMessage({ shopName: 'الأمل', customerName: 'سامي', points: 200, rules: RULES });
  assert.match(msg, /200 نقطة/);
  assert.match(msg, /10\.00/);
  const model = receiptModel({ invoice: { type: 'sale', status: 'final', number: 'A-0001', total: 1000, subtotal: 1000, discount: 0, created_at: '2026-12-15T10:00:00Z' }, lines: [], loyalty: { earned: 1, redeemed: 0, balance: 5 } });
  assert.ok(model.totals.some((t) => t.label === 'رصيد نقاطك' && t.value === '5'));
});

// ---------- نقاط الولاء: على الجهاز ----------
async function env({ rules = RULES } = {}) {
  const db = createDb(Dexie, `loy-${uuid()}`);
  await db.open();
  const clock = makeClock(() => Date.parse('2026-12-15T09:00:00Z'));
  const ctx = { shopId: 's1', deviceId: 'd1', prefix: 'A', userId: null };
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx };
  let live = rules;
  const loyalty = createLoyaltyRepo({ ...deps, getRules: () => live });
  const sales = createSaleRepo({ ...deps, clock, loyalty });
  const customers = createCustomerRepo(deps);
  await store.put('payment_methods', { id: 'cash', name: 'نقدًا', kind: 'cash', active: true, sort: 0 });
  await store.put('payment_methods', { id: 'credit', name: 'آجل', kind: 'credit', active: true, sort: 1 });
  const cash = (amount) => [{ method_id: 'cash', kind: 'cash', amount, fee_bp: 0 }];
  return { db, store, ctx, loyalty, sales, customers, cash, setRules: (r) => { live = r; } };
}

test('loyalty repo: a sale earns, a later sale redeems, the receipt knows both', async () => {
  const t = await env();
  const c = await t.customers.create({ name: 'سامي' });
  const lines = [makeLine(milk, { qty: 300000 })]; // 150,000 ← 150 نقطة
  const r1 = await t.sales.checkout({ lines, payments: t.cash(150000), customerId: c.id });
  assert.deepEqual(r1.points, { earned: 150, redeemed: 0, balance: 150 });
  assert.equal(await t.loyalty.balance(c.id), 150);
  // بلا زبون: لا نقاط
  const anon = await t.sales.checkout({ lines, payments: t.cash(150000) });
  assert.equal(anon.points, null);
  // يصرف 100 نقطة = 5.00 على فاتورة بـ 50.00
  const small = [makeLine(milk, { qty: 10000 })];
  const pl = redeemPlan(small, null, 100, RULES);
  const r2 = await t.sales.checkout({ lines: small, discount: pl.discount, points: pl.points, payments: t.cash(pl.totals.total), customerId: c.id });
  assert.equal(r2.invoice.total, 4500);
  assert.equal(r2.invoice.discount, 500);
  assert.deepEqual(r2.points, { earned: 4, redeemed: 100, balance: 54 });
  assert.deepEqual(await t.loyalty.forInvoice(r2.invoice), { earned: 4, redeemed: 100, value: 500, balance: 54 });
  assert.deepEqual(await t.loyalty.redeemedOn(r2.invoice), { points: 100, value: 500 });
  const entries = await t.loyalty.entries(c.id);
  assert.equal(entries.length, 3);
  assert.equal((await t.db.outbox.toArray()).filter((o) => o.table === 'loyalty_entries').length, 3, 'queued for sync');
});

test('loyalty repo: not enough points cancels the whole sale', async () => {
  const t = await env();
  const c = await t.customers.create({ name: 'ليلى' });
  const lines = [makeLine(milk, { qty: 10000 })];
  const pl = redeemPlan(lines, null, 100, RULES);
  await assert.rejects(() => t.sales.checkout({ lines, discount: pl.discount, points: 100, payments: t.cash(pl.totals.total), customerId: c.id }), /لا تكفي/);
  assert.equal(await t.db.invoices.count(), 0, 'no invoice was written');
  await assert.rejects(() => t.sales.checkout({ lines, discount: pl.discount, points: 100, payments: t.cash(pl.totals.total) }), /اختر الزبون/);
  assert.equal(await t.db.invoices.count(), 0);
});

test('loyalty repo: void, edit and return put the points right', async () => {
  const t = await env();
  const c = await t.customers.create({ name: 'سامي' });
  await t.loyalty.adjust(c.id, 500, 'هدية الافتتاح');
  await assert.rejects(() => t.loyalty.adjust(c.id, -501), /رصيده/);
  const lines = [makeLine(milk, { qty: 40000 })]; // 20,000
  const pl = redeemPlan(lines, null, 400, RULES);  // 400 نقطة = 2,000
  const r = await t.sales.checkout({ lines, discount: pl.discount, points: pl.points, payments: t.cash(pl.totals.total), customerId: c.id });
  assert.equal(r.invoice.total, 18000);
  assert.equal(await t.loyalty.balance(c.id), 500 - 400 + 18);
  // تعديل الفاتورة: نقاطها تنعكس وتُكتب من جديد على الفاتورة الجديدة (نفس النقاط المصروفة)
  const more = [makeLine(milk, { qty: 60000 })]; // 30,000
  const pl2 = redeemPlan(more, null, 400, RULES);
  const e = await t.sales.checkout({ lines: more, discount: pl2.discount, points: pl2.points, payments: t.cash(pl2.totals.total), customerId: c.id, replaces: r.invoice.id });
  assert.equal(e.invoice.number, r.invoice.number);
  assert.equal(e.invoice.total, 28000);
  assert.equal(await t.loyalty.balance(c.id), 500 - 400 + 28);
  assert.deepEqual(await t.loyalty.forInvoice(r.invoice), { earned: 0, redeemed: 0, value: 0, balance: 128 }, 'the replaced invoice holds no points');
  // مرتجع نصف البضاعة: يُسحب نصف الكسب ويرجع نصف المصروف
  const { rows } = await t.sales.returnable(e.invoice.id);
  await t.sales.processReturn(e.invoice.id, [{ line: rows[0].line, qty: 30000 }], 'cash');
  assert.deepEqual(await t.loyalty.forInvoice(e.invoice), { earned: 14, redeemed: 200, value: 1000, balance: 500 - 200 + 14 });
  // مرتجع الباقي
  const again = await t.sales.returnable(e.invoice.id);
  await t.sales.processReturn(e.invoice.id, [{ line: again.rows[0].line, qty: again.rows[0].returnable }], 'cash');
  assert.equal(await t.loyalty.balance(c.id), 500, 'everything returned: back to the gift alone');
  // فاتورة أخرى ثم إلغاؤها — والبرنامج أُطفئ بين الاثنين
  const r3 = await t.sales.checkout({ lines, payments: t.cash(20000), customerId: c.id });
  assert.equal(await t.loyalty.balance(c.id), 520);
  t.setRules(null);
  await t.sales.voidInvoice(r3.invoice.id);
  assert.equal(await t.loyalty.balance(c.id), 500, 'void reverses even when the programme is off');
  const off = await t.sales.checkout({ lines, payments: t.cash(20000), customerId: c.id });
  assert.equal(off.points, null, 'programme off: nothing earned');
});

test('loyalty repo: summary', async () => {
  const t = await env();
  const a = await t.customers.create({ name: 'أ' });
  const b = await t.customers.create({ name: 'ب' });
  await t.loyalty.adjust(a.id, 300);
  await t.loyalty.adjust(b.id, 50);
  const s = await t.loyalty.summary();
  assert.equal(s.holders, 2);
  assert.equal(s.points, 350);
  assert.equal(s.top[0].customer.name, 'أ');
  assert.equal((await t.loyalty.balances()).get(b.id), 50);
});

// ---------- عمولة الموظف وهدف المبيعات ----------
test('commission: rate parsing and validation', () => {
  assert.equal(parseRate(''), 0);
  assert.equal(parseRate('2'), 200);
  assert.equal(parseRate('2.5%'), 250);
  assert.equal(parseRate('0,75'), 75);
  assert.equal(parseRate('abc'), null);
  assert.equal(parseRate('2.555'), null);
  assert.equal(rateText(250), '2.5%');
  assert.equal(commissionProblem({ commission: 200, target: 1000000, bonus: 20000 }), null);
  assert.equal(commissionProblem({}), null);
  assert.ok(commissionProblem({ commission: 6000 }));
  assert.ok(commissionProblem({ commission: 0, target: -5 }));
  assert.ok(commissionProblem({ commission: 0, bonus: 100 }), 'a bonus needs a target');
  assert.ok(hasPlan({ commission: 100 }) && hasPlan({ target: 5 }) && !hasPlan({ salary: 5 }));
  assert.ok(EXPENSE_CATEGORIES.some((c) => c.key === COMMISSION));
  assert.equal(categoryName(COMMISSION), 'عمولات');
});

test('commission: sales per staff, returns go to the seller, target and bonus', () => {
  const at = (d) => new Date(2026, 11, d, 12).toISOString();
  const invoices = [
    { id: 'i1', type: 'sale', status: 'final', total: 600000, created_by: 'u1', created_at: at(2) },
    { id: 'i2', type: 'sale', status: 'final', total: 500000, created_by: 'u1', created_at: at(10) },
    { id: 'i3', type: 'sale', status: 'void', total: 900000, created_by: 'u1', created_at: at(11) },
    { id: 'i4', type: 'sale', status: 'final', total: 200000, created_by: 'u2', created_at: at(12) },
    { id: 'i5', type: 'sale', status: 'final', total: 300000, created_by: null, created_at: at(12) },
    // مرتجع استلمه u2 من فاتورة باعها u1
    { id: 'r1', type: 'sale_return', status: 'final', total: 100000, created_by: 'u2', original_invoice_id: 'i1', created_at: at(13) },
    { id: 'old', type: 'sale', status: 'final', total: 777, created_by: 'u1', created_at: new Date(2026, 10, 30, 12).toISOString() },
    { id: 'p1', type: 'purchase', status: 'final', total: 5555, created_by: 'u1', created_at: at(3) },
  ];
  const sales = staffSales(invoices, '2026-12');
  assert.deepEqual(sales.get('u1'), { sales: 1100000, returns: 100000, net: 1000000, count: 2 });
  assert.deepEqual(sales.get('u2'), { sales: 200000, returns: 0, net: 200000, count: 1 });
  assert.equal(sales.get(null).net, 300000);
  const sami = { id: 'e1', name: 'سامي', staffId: 'u1', commission: 200, target: 1000000, bonus: 50000 };
  const lama = { id: 'e2', name: 'لمى', staffId: 'u2', commission: 0, target: 800000 };
  const plainEmp = { id: 'e3', name: 'بلا خطة', staffId: 'u3' };
  const expenses = [
    { category: COMMISSION, employee_id: 'e1', period: '2026-12', amount: 10000 },
    { category: COMMISSION, employee_id: 'e1', period: '2026-11', amount: 99999 },
    { category: 'salary', employee_id: 'e1', period: '2026-12', amount: 300000 },
    { category: COMMISSION, employee_id: 'e1', period: '2026-12', amount: 5000, deleted: true },
  ];
  assert.equal(commissionPaid(expenses, 'e1', '2026-12'), 10000);
  const st = commissionStatus(sami, sales, expenses, '2026-12');
  assert.equal(st.commission, 20000);
  assert.equal(st.reached, true);
  assert.equal(st.pct, 100);
  assert.equal(st.earned, 70000);
  assert.equal(st.remaining, 60000);
  assert.match(targetText(st), /بلغ الهدف/);
  assert.match(commissionText(st), /2%/);
  const board = commissionBoard([lama, plainEmp, sami], invoices, expenses, '2026-12');
  assert.deepEqual(board.map((b) => b.employee.name), ['سامي', 'لمى'], 'only employees with a plan, best seller first');
  assert.equal(board[1].pct, 25);
  assert.equal(board[1].toTarget, 600000);
  assert.equal(board[1].earned, 0);
  assert.match(targetText(board[1]), /25% من الهدف/);
  // موظف بلا حساب: لا مبيعات تُعرف له
  const un = commissionStatus({ id: 'e9', name: 'x', commission: 500 }, sales, [], '2026-12');
  assert.equal(un.linked, false);
  assert.equal(un.commission, 0);
});
