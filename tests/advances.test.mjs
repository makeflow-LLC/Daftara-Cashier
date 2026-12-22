// سلف الموظفين: مصروف بتاريخ وملاحظة وموظف، يُخصم من راتب شهره، وتحويل مصروف قديم إلى سلفة.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADVANCE, SALARY, EXPENSE_CATEGORIES, pickCategories, salaryStatus, looseAdvances, expenseTotals, categoryName } from '../src/domain/expenses.js';
import { makeChart } from '../src/domain/accounting.js';
import { createExpenseRepo } from '../src/features/expenses/repo.js';
import { createPayroll } from '../src/core/payroll.js';

const ahmad = { id: 'a', name: 'أحمد', salary: 200000, payDay: 31, since: '2026-11-01', active: true };
const sara = { id: 's', name: 'سارة', salary: 150000, payDay: 31, since: '2026-11-01', active: true };

function device(rows = []) {
  const db = { expenses: new Map(rows.map((r) => [r.id, r])) };
  let n = 0;
  const store = {
    put: async (_, r) => { const row = { id: `n${++n}`, deleted: false, ...r }; db.expenses.set(row.id, row); return row; },
    patch: async (_, id, r) => { const row = { ...db.expenses.get(id), ...r }; db.expenses.set(id, row); return row; },
  };
  const expenses = createExpenseRepo({ store, clock: () => '2026-12-22T09:00:00.000Z', db: {
    expenses: { toArray: async () => [...db.expenses.values()], where: () => ({ between: (a, b) => ({ toArray: async () => [...db.expenses.values()].filter((e) => e.spent_at >= a && e.spent_at < b) }) }) },
    cash_sessions: { orderBy: () => ({ reverse: () => ({ limit: () => ({ toArray: async () => [] }) }) }) },
  } });
  const app = { shop: { settings: { payroll: { employees: [ahmad, sara] } } }, expenses };
  return { expenses, payroll: createPayroll(app, { today: () => '2026-12-22', storage: null }) };
}

test('an advance is taken off the salary of its month, and only once in the expenses', () => {
  const rows = [
    { category: ADVANCE, employee_id: 'a', period: '2026-12', amount: 30000 },
    { category: ADVANCE, employee_id: 'a', period: '2026-12', amount: 5000, deleted: true },
    { category: ADVANCE, employee_id: 'a', period: '2027-01', amount: 7000 },
    { category: SALARY, employee_id: 'a', period: '2026-12', amount: 100000 },
    { category: ADVANCE, employee_id: 's', period: '2026-12', amount: 9000 },
  ];
  const st = salaryStatus(ahmad, rows, '2026-12-22');
  assert.deepEqual([st.paid, st.advances, st.remaining], [130000, 30000, 70000]);
  assert.equal(expenseTotals(rows).total, 146000);
});

test('an advance needs an employee and a month; its date and note are kept', async () => {
  const { expenses, payroll } = device();
  await assert.rejects(expenses.save({ category: ADVANCE, amount: 100 }), /اختر الموظف/);
  await assert.rejects(expenses.save({ category: ADVANCE, amount: 100, employee_id: 'a' }), /اختر الشهر/);
  await expenses.save({ category: ADVANCE, amount: 5000, employee_id: 'a', period: '2026-12', note: 'دواء', spent_at: '2026-12-03T10:00:00.000Z' });
  await payroll.pay('a', { amount: 1000, spent_at: '2026-12-10T10:00:00.000Z' });
  assert.deepEqual((await payroll.payments('a')).map((p) => [p.category, p.spent_at.slice(0, 10), p.note]), [[SALARY, '2026-12-10', 'راتب أحمد'], [ADVANCE, '2026-12-03', 'دواء']]);
});

test('an advance logged as a plain expense is found, suggested an employee, and converted without counting twice', async () => {
  const old = (id, category, note, extra = {}) => ({ id, category, note, amount: 5000, spent_at: '2026-12-05T10:00:00.000Z', created_at: '2026-12-05T10:00:00.000Z', method_id: 'cash', deleted: false, ...extra });
  const { expenses, payroll } = device([old('1', 'other', 'سلفة أحمد'), old('2', 'سلف', null), old('3', 'rent', 'إيجار أحمد'), old('4', 'other', 'سلفة', { deleted: true })]);
  assert.deepEqual((await payroll.loose()).map((x) => [x.expense.id, x.employee?.id ?? null]), [['1', 'a'], ['2', null]]);
  await expenses.save({ ...old('1', ADVANCE, 'سلفة أحمد'), method: { id: 'cash', kind: 'cash' }, employee_id: 'a', period: '2026-12' });
  assert.deepEqual((await payroll.loose()).map((x) => x.expense.id), ['2']);
  assert.equal((await payroll.statuses()).find((s) => s.employee.id === 'a').remaining, 195000);
  const all = await expenses.all();
  assert.deepEqual([all.length, all.find((e) => e.id === '1').created_at], [3, '2026-12-05T10:00:00.000Z']);
  assert.equal(looseAdvances([old('5', 'other', 'سلفة أحمد وسارة')], [ahmad, sara])[0].employee, null, 'two names: the owner chooses');
});

test('the new category sits after salaries in the picker and keeps the old account codes', () => {
  const keys = pickCategories().map((c) => c.key);
  assert.equal(keys.indexOf(ADVANCE), keys.indexOf(SALARY) + 1);
  assert.equal(keys.length, EXPENSE_CATEGORIES.length);
  assert.ok(!pickCategories({ advances: false }).some((c) => c.key === ADVANCE));
  assert.equal(categoryName(ADVANCE), 'سلف الموظفين');
  assert.equal(EXPENSE_CATEGORIES.findIndex((c) => c.key === 'other'), 10, 'account code 5311 stays «أخرى»');
  assert.ok(makeChart({ methods: [], boxes: [] }));
});
