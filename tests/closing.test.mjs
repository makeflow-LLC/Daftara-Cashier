// إقفال السنة المالية: قيود الإقفال تُصفّر الإيرادات والمصاريف وجاري صاحب المحل في رأس المال، الدفاتر تبقى متوازنة،
// قائمة دخل السنة المقفلة لا تتغيّر، والقفل يمنع التسجيل والتعديل والإلغاء بتاريخ قبل الإقفال.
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
import { createExpenseRepo } from '../src/features/expenses/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { makeLine, makeCustomLine } from '../src/domain/cart.js';
import { makeClock } from '../src/domain/merge.js';
import { trialBalance, incomeStatement, balanceSheet, balances } from '../src/domain/accounting.js';
import {
  shopClosings, lockOf, closingProblem, closingLabel, dayEnd, touchesLocked, lockedError, auditSections, closingDrift,
} from '../src/domain/closing.js';
import { localDay } from '../src/domain/offers.js';
import { uuid } from '../src/core/ids.js';

const daysAgo = (n, hour = 12) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
const dayAgo = (n) => localDay(new Date(daysAgo(n)));

let n = 0;
async function setup() {
  const db = createDb(Dexie, `closing-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const settings = {};
  const store = createStore({ db, clock, getContext: () => ctx, lock: () => lockOf(settings) });
  const deps = { db, store, getContext: () => ctx, clock };
  const cashMethod = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const inventory = createInventoryRepo(deps);
  const customers = createCustomerRepo(deps);
  const t = {
    db, store, settings, cashMethod, products: createProductRepo(deps), sales: createSaleRepo(deps), expenses: createExpenseRepo(deps),
    accounting: createAccountingRepo({ ...deps, getSettings: () => settings, saveSettings: async (p) => { Object.assign(settings, p); }, inventory, customers }),
  };
  t.pen = (await t.products.save({ name: 'قلم', sell_price: 1000, cost_price: 600 })).product;
  t.sell = (at = null, qty = 1000) => t.sales.checkout({ lines: [makeLine(t.pen, { qty, avgCost: 600 })], payments: [{ kind: 'cash', method_id: cashMethod.id, amount: qty }], ...(at ? { at } : {}) });
  return t;
}
function assertBalanced(b) {
  for (const e of b.entries) assert.equal(e.lines.reduce((a, l) => a + l.debit - l.credit, 0), 0, e.memo);
  assert.ok(trialBalance(b.entries, b.chart).balanced);
  assert.ok(balanceSheet(b.entries, b.chart).balanced);
}

test('closing helpers: cleaning, lock, label, problems', () => {
  const s = { closings: [{ id: 'b', date: '2026-12-31' }, { id: 'a', date: '2025-12-31' }, { id: '', date: '2024-12-31' }, { id: 'x', date: 'bad' }, null] };
  assert.deepEqual(shopClosings(s).map((c) => c.id), ['a', 'b']);
  assert.equal(lockOf(s).day, '2026-12-31');
  assert.equal(lockOf(s).end, dayEnd('2026-12-31'));
  assert.equal(lockOf({}), null);
  assert.equal(closingLabel('2026-12-31'), 'سنة 2026');
  assert.match(closingLabel('2026-06-30'), /30\/06\/2026/);
  assert.match(closingProblem({ date: '' }, [], '2027-01-05'), /اختر/);
  assert.match(closingProblem({ date: '2027-01-05' }, [], '2027-01-05'), /قبل اليوم/);
  assert.match(closingProblem({ date: '2026-06-30' }, shopClosings(s), '2027-01-05'), /مقفل من قبل/);
  assert.equal(closingProblem({ date: '2027-01-04' }, shopClosings(s), '2027-01-05'), null);
  const e = lockedError('2026-12-31');
  assert.ok(e.locked && /31\/12\/2026/.test(e.message));
  assert.equal(e.errors.amount, e.message); // أي شاشة تعرض errors.حقل تعرض السبب
  assert.equal(e.errors.name, e.message);
});

test('touchesLocked: new rows by their date, edits only when they change the books', () => {
  const end = dayEnd('2026-12-31');
  const old = '2026-11-01T10:00:00.000Z', fresh = new Date(Date.parse(end) + 3600e3).toISOString();
  assert.ok(touchesLocked('payments', { created_at: old }, null, end));
  assert.ok(!touchesLocked('payments', { created_at: fresh }, null, end));
  assert.ok(touchesLocked('expenses', { spent_at: old, created_at: fresh, amount: 5 }, null, end));
  assert.ok(touchesLocked('vouchers', { voucher_at: old, created_at: fresh }, null, end));
  const inv = { created_at: old, status: 'paid', total: 100, tax: 0, cost_total: 60, type: 'sale', deleted: false, note: null };
  assert.ok(!touchesLocked('invoices', { ...inv, note: 'ملاحظة', contact_phone: '059' }, inv, end));
  assert.ok(touchesLocked('invoices', { ...inv, status: 'void' }, inv, end));
  assert.ok(touchesLocked('expenses', { spent_at: old, amount: 5, deleted: true }, { spent_at: old, amount: 5, deleted: false }, end));
  assert.ok(touchesLocked('expenses', { spent_at: old, amount: 5 }, { spent_at: fresh, amount: 5 }, end), 'moving a record into the closed year');
  // شيك استُلم في السنة المقفلة يُصرف في الجديدة، لكن صرفًا تمّ في المقفلة لا يُتراجع عنه
  const chq = { created_at: old, amount: 100, direction: 'in', status: 'pending', status_at: null };
  assert.ok(!touchesLocked('cheques', { ...chq, status: 'cleared', status_at: fresh }, chq, end));
  assert.ok(touchesLocked('cheques', { ...chq, status: 'pending', status_at: fresh }, { ...chq, status: 'cleared', status_at: old }, end));
  assert.ok(touchesLocked('cheques', { ...chq, amount: 200 }, chq, end));
  assert.ok(!touchesLocked('products', { created_at: old }, null, end));
  assert.ok(!touchesLocked('payments', { created_at: old }, null, null));
});

test('closing a year: profit and drawings move to capital, books stay balanced, the closed year keeps its income statement', async () => {
  const t = await setup();
  await t.sell(daysAgo(40), 3000);                 // السنة المقفلة: بيع 30 بتكلفة 18
  await t.expenses.save({ category: 'rent', amount: 500, method: null, spent_at: daysAgo(35) }); // من جيب صاحب المحل
  await t.sell(null, 2000);                        // اليوم: بيع 20 بتكلفة 12
  const date = dayAgo(10), end = dayEnd(date);
  const before = await t.accounting.books();
  assertBalanced(before);
  const incBefore = incomeStatement(before.entries, before.chart, { to: end });
  assert.equal(incBefore.net, 3000 - 1800 - 500);

  const pre = await t.accounting.closingPreview(date);
  assert.equal(pre.problem, null);
  assert.equal(pre.figures.net, 700);
  const c = await t.accounting.closeYear(date);
  assert.equal(lockOf(t.settings).day, date);
  const b = await t.accounting.books();
  assertBalanced(b);
  const closing = b.entries.filter((e) => e.kind === 'closing');
  assert.equal(closing.length, 2);
  assert.ok(closing.every((e) => e.date < end && e.id.startsWith(`close:${c.id}:`)));
  // بعد الإقفال: الإيرادات والمصاريف وجاري صاحب المحل صفر عند نهاية السنة، والربح في رأس المال
  const atEnd = balances(b.entries, end);
  for (const [key, v] of atEnd) if (['income', 'expense'].includes(b.chart.info(key).type)) assert.equal(v, 0, key);
  assert.equal(atEnd.get('owner') || 0, 0);
  assert.equal(0 - (atEnd.get('capital') || 0), pre.figures.capitalAfter);
  // قائمة دخل السنة المقفلة كما كانت، والسنة الجديدة تبدأ من صفر
  assert.deepEqual(incomeStatement(b.entries, b.chart, { to: end }), incBefore);
  const incNew = incomeStatement(b.entries, b.chart, { from: end });
  assert.equal(incNew.income.find((r) => r.key === 'sales').amount, 2000);
  assert.equal(incNew.expenses.find((r) => r.key === 'cogs').amount, 1200);
  const bs = balanceSheet(b.entries, b.chart);
  const profit = bs.equity.find((r) => r.key === 'profit');
  assert.equal(profit.amount, incNew.net); // ربح السنة الجديدة وحده: ربح المقفلة صار في رأس المال
  assert.match(profit.name, /الفترة الحالية/);
  // الميزان: قبل قيود الإقفال يعرض أرصدة السنة، وبعدها صفر
  const tbPre = trialBalance(b.entries, b.chart, { to: end, closing: false });
  const tbPost = trialBalance(b.entries, b.chart, { to: end });
  assert.ok(tbPre.balanced && tbPost.balanced);
  assert.equal(tbPre.rows.find((r) => r.key === 'sales').closing, -3000);
  assert.equal(tbPost.rows.find((r) => r.key === 'sales').closing, 0);
  // سنة جديدة تبدأ برصيد سابق صفر للمبيعات
  assert.equal(trialBalance(b.entries, b.chart, { from: end, closing: false }).rows.find((r) => r.key === 'sales').opening, 0);

  const [info] = await t.accounting.closings();
  assert.equal(info.figures.net, 700);
  assert.deepEqual(info.drift, []);
  assert.ok(info.last);
  // نسخة المدقق
  const sections = auditSections(b.entries, b.chart, { from: null, end, id: c.id }, { fmt: String, dateText: (d) => d.slice(0, 10), journal: true });
  assert.deepEqual(sections.map((s) => s.title).slice(0, 2), ['ميزان المراجعة قبل الإقفال', 'قائمة الدخل']);
  assert.ok(sections.find((s) => s.title === 'قائمة الدخل').rows.some((r) => r[0] === 'صافي الربح' && r[1] === '700'));
  assert.ok(sections.find((s) => s.title === 'قيود الإقفال').rows.length >= 3);
  assert.ok(sections.find((s) => s.title === 'قيود اليومية').rows.length > 0);
});

test('the lock: nothing is written, edited or voided before the closing date; today keeps working; reopening lifts it', async () => {
  const t = await setup();
  const oldSale = await t.sell(daysAgo(40));
  const oldExp = await t.expenses.save({ category: 'rent', amount: 500, method: null, spent_at: daysAgo(35) });
  const date = dayAgo(10);
  const c = await t.accounting.closeYear(date);
  const locked = { locked: true };
  await assert.rejects(t.sell(daysAgo(20)), locked);                                      // فاتورة بتاريخ مقفل
  await assert.rejects(t.sales.voidInvoice(oldSale.invoice.id), locked);                 // إلغاء فاتورة مقفلة
  await assert.rejects(t.expenses.remove(oldExp.id), locked);                            // حذف مصروف مقفل
  await assert.rejects(t.expenses.save({ id: oldExp.id, category: 'rent', amount: 900, method: null, spent_at: oldExp.spent_at }), locked);
  await assert.rejects(t.expenses.save({ category: 'rent', amount: 100, method: null, spent_at: daysAgo(15) }), locked);
  await assert.rejects(t.accounting.saveVoucher({ type: 'receipt', amount: 100, account: 'drawer', contra: 'owner', date: daysAgo(15) }), locked);
  // لم يُحفظ شيء من المحاولات (المعاملة كلها تُلغى)
  assert.equal((await t.db.invoices.toArray()).length, 1);
  assert.equal((await t.db.invoices.get(oldSale.invoice.id)).status, oldSale.invoice.status);
  // تعديل لا يمسّ الدفاتر يمرّ، والعمل بعد التاريخ مستمر
  await t.store.patch('invoices', oldSale.invoice.id, { note: 'للمدقق' });
  await t.sell(daysAgo(5));
  await t.sell();
  await t.expenses.save({ category: 'rent', amount: 100, method: null });
  await t.accounting.saveVoucher({ type: 'receipt', amount: 100, account: 'drawer', contra: 'owner' });
  assertBalanced(await t.accounting.books());
  // أرقام السنة المقفلة لم تتغيّر
  assert.deepEqual((await t.accounting.closings())[0].drift, []);
  // لا إقفال بتاريخ أقدم، ولا يُفتح إلا الأخير
  await assert.rejects(t.accounting.closeYear(dayAgo(20)), /مقفل من قبل/);
  const c2 = await t.accounting.closeYear(dayAgo(2));
  await assert.rejects(t.accounting.reopenYear(c.id), /آخر إقفال/);
  assert.equal((await t.accounting.books()).entries.filter((e) => e.kind === 'closing').length, 4);
  assertBalanced(await t.accounting.books());
  await t.accounting.reopenYear(c2.id);
  await t.accounting.reopenYear(c.id);
  assert.equal(lockOf(t.settings), null);
  assert.equal((await t.accounting.books()).entries.filter((e) => e.kind === 'closing').length, 0);
  await t.sales.voidInvoice(oldSale.invoice.id);
  await t.expenses.remove(oldExp.id);
});

test('drift: a record that lands in a closed year from another device is reported, then accepted', async () => {
  const t = await setup();
  await t.sell(daysAgo(40));
  const c = await t.accounting.closeYear(dayAgo(10));
  // سجل يصل بالمزامنة (لا يمر بطبقة الكتابة)
  await t.db.expenses.put({ id: uuid(), category: 'rent', amount: 300, method_id: null, spent_at: daysAgo(30), created_at: daysAgo(30), deleted: false });
  t.accounting.invalidate();
  let [info] = await t.accounting.closings();
  assert.ok(info.drift.some((d) => d.key === 'exp:rent' && d.was === 0 && d.now === 300));
  assertBalanced(await t.accounting.books());
  await t.accounting.acceptClosing(c.id);
  [info] = await t.accounting.closings();
  assert.deepEqual(info.drift, []);
  const b = await t.accounting.books();
  assert.deepEqual(closingDrift(null, {}, b.chart), []);
});

test('sales without a cost: a year closed before this rule keeps its figures, a year closed after it holds them apart', async () => {
  const t = await setup();
  const hand = (at) => t.sales.checkout({ lines: [makeCustomLine({ name: 'دجاجة', amount: 1800, key: 'k' })], payments: [{ kind: 'cash', method_id: t.cashMethod.id, amount: 1800 }], ...(at ? { at } : {}) });
  await hand(daysAgo(40)); await hand();
  const end = dayEnd(dayAgo(10));
  const net = (b, range) => incomeStatement(b.entries, b.chart, range).net;
  let b = await t.accounting.books();
  assert.deepEqual([net(b, { to: end }), net(b, { from: end })], [0, 0], 'neither sale is counted as profit');
  await t.accounting.closeYear(dayAgo(10));
  assert.deepEqual((await t.accounting.closings())[0].drift, []);
  // إقفال من نسخة أقدم: صورته بلا الحساب، وربحه يومها كان الثمن كله
  const [c] = t.settings.closings;
  t.settings.closings = [{ ...c, snap: { drawer: 1800, sales: -1800 } }];
  t.accounting.invalidate();
  b = await t.accounting.books();
  assertBalanced(b);
  assert.deepEqual([net(b, { to: end }), net(b, { from: end })], [1800, 0]);
});
