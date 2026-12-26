// شيك أعطيته: مشى فينخصم، أو رجع فيعود المال إلى صندوقه ويُسدَّد نقدًا أو أقساطًا.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { uuid } from '../src/core/ids.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { balances, trialBalance, balanceSheet, DRAWER } from '../src/domain/accounting.js';
import { chequePlan, returnState, returnedDue, filterCheques, chequeOfPayment, chequePayNote } from '../src/domain/cheques.js';
import { agendaFor } from '../src/domain/agenda.js';
import { obligations } from '../src/domain/liquidity.js';

let n = 0;
async function setup() {
  const db = createDb(Dexie, `chqret-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A', userId: null, drawer: null };
  // ساعة قرب الآن: ملخص الدرج يبدأ من أول اليوم الحقيقي
  let at = Date.now();
  const clock = () => new Date(at += 1000).toISOString();
  const store = createStore({ db, clock, getContext: () => ctx });
  const settings = {};
  const deps = { db, store, getContext: () => ctx, clock, getSettings: () => settings, saveSettings: async (p) => { Object.assign(settings, p); } };
  const cashM = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const bank = await store.put('payment_methods', { name: 'بنك', kind: 'transfer', sort: 1 });
  const inventory = createInventoryRepo(deps);
  const customers = createCustomerRepo(deps);
  const acc = createAccountingRepo({ ...deps, inventory, customers });
  const cash = createCashRepo(deps);
  const s = await inventory.saveSupplier({ name: 'أحمد', opening: 100000 });
  const cheque = (x = {}) => acc.saveCheque({ direction: 'out', number: '55', amount: 60000, due_date: '2026-12-20', party_type: 'supplier', party_id: s.id, party_name: 'أحمد', ...x });
  const owe = async () => (await inventory.supplier(s.id)).balance;
  const books = async () => {
    acc.invalidate();
    const b = await acc.books();
    assert.ok(trialBalance(b.entries, b.chart).balanced && balanceSheet(b.entries, b.chart).balanced);
    const bal = balances(b.entries);
    assert.equal(bal.get('suspense') || 0, 0);
    return (k) => bal.get(k) || 0;
  };
  return { db, acc, cash, inventory, settings, bank: { id: bank.id, kind: 'transfer' }, cashM: { id: cashM.id, kind: 'cash' }, bankKey: `method:${bank.id}`, s, cheque, owe, books };
}

test('a cheque that clears leaves the box; when the bank returns it the money is back and the debt too', async () => {
  const t = await setup();
  await t.acc.saveVoucher({ type: 'receipt', amount: 200000, account: t.bank.id, contra: 'owner' });
  const c = await t.cheque();
  assert.equal(await t.owe(), 40000);
  await t.acc.chequeAction(c.id, 'clear', { accountId: t.bank.id });
  assert.equal((await t.books())(t.bankKey), 140000);
  assert.equal(await t.acc.lastChequeAccount(), t.bank.id);
  const clearedAt = (await t.acc.cheque(c.id)).status_at;
  await t.acc.chequeAction(c.id, 'bounce');
  let g = await t.books();
  assert.equal(g(t.bankKey), 200000);
  assert.equal(g('cheques_out'), 0);
  assert.equal(await t.owe(), 100000);
  // المال خرج يوم الصرف وعاد يوم الرجوع: حركتان لا محو
  const vs = (await t.acc.vouchers()).filter((v) => v.chequeId === c.id);
  assert.deepEqual(vs.map((v) => v.type), ['receipt', 'payment']);
  assert.equal(vs[1].date, clearedAt);
  await assert.rejects(t.acc.voidVoucher(vs[0].id), /من الشيك نفسه/);
  // التراجع عن الرجوع يعيده «صُرف» كما كان
  const u = await t.acc.chequeUndo(c.id);
  assert.deepEqual([u.status, u.account, u.status_at], ['cleared', t.bank.id, clearedAt]);
  g = await t.books();
  assert.equal(g(t.bankKey), 140000);
  assert.equal(await t.owe(), 40000);
});

test('a drawer that was closed and counted between clearing and returning keeps its count', async () => {
  const t = await setup();
  await t.cash.open(100000);
  const c = await t.cheque();
  await t.acc.chequeAction(c.id, 'clear', { accountId: 'drawer' });
  assert.equal((await t.cash.summary()).expectedCash, 40000);
  const closed = await t.cash.close(40000);
  assert.equal(closed.difference, 0);
  await t.cash.open(40000);
  await t.acc.chequeAction(c.id, 'bounce');
  assert.equal((await t.cash.summary()).expectedCash, 100000);
  const g = await t.books();
  assert.equal(g(DRAWER), 100000);
  assert.equal(g('cash_diff'), 0);
});

test('a returned cheque is paid in cash in parts, from the drawer, and the trader statement follows', async () => {
  const t = await setup();
  await t.cash.open(80000);
  const c = await t.cheque();
  await t.acc.chequeAction(c.id, 'bounce');
  let r = await t.acc.payReturned(c.id, 25000, t.cashM);
  assert.deepEqual([r.paid, r.remaining, r.open], [25000, 35000, true]);
  assert.equal((await t.cash.summary()).expectedCash, 55000);
  assert.equal(await t.owe(), 75000);
  await assert.rejects(t.acc.payReturned(c.id, 35001, t.cashM), /أكبر من الباقي/);
  await assert.rejects(t.acc.chequeUndo(c.id), /احذف دفعاته/);
  // تعديل الدفعة من كشف التاجر يبقيها على الشيك، وحذفها يعيد الباقي
  const entry = (await t.inventory.supplier(t.s.id)).entries.find((e) => e.type === 'payment' && !e.cancelled && e.id === r.pays[0].id);
  await t.inventory.editSupplierEntry(entry, 20000);
  r = await t.acc.returnedOne(c.id);
  assert.deepEqual([r.paid, r.pays.length], [20000, 1]);
  r = await t.acc.payReturned(c.id, 40000, t.bank);
  assert.deepEqual([r.remaining, r.open], [0, false]);
  assert.equal(await t.owe(), 40000);
  await t.acc.removeReturnedPay(r.pays[1]);
  r = await t.acc.returnedOne(c.id);
  assert.deepEqual([r.remaining, r.open], [40000, true]);
  await t.books();
});

test('a returned cheque to someone who is not a trader stays owed until it is paid', async () => {
  const t = await setup();
  const c = await t.cheque({ party_type: 'other', party_id: null, party_name: 'الأستاذ أحمد' });
  await t.acc.chequeAction(c.id, 'bounce');
  let g = await t.books();
  assert.equal(g('cheques_out'), -60000);
  assert.equal(g('other_expense'), 60000);
  let r = await t.acc.payReturned(c.id, 10000, t.bank);
  g = await t.books();
  assert.deepEqual([g('cheques_out'), g(t.bankKey), g('other_expense')], [-50000, -10000, 60000]);
  // تنازل عن الباقي: لا يبقى عليك شيء، والمصروف ما دُفع فعلًا
  await t.acc.closeReturned(c.id);
  g = await t.books();
  assert.deepEqual([g('cheques_out'), g('other_expense')], [0, 10000]);
  await t.acc.chequeAction(c.id, 'reopen');
  r = await t.acc.returnedOne(c.id);
  assert.deepEqual([r.remaining, r.open], [50000, true]);
  await t.acc.removeReturnedPay(r.pays[0]);
  assert.equal((await t.acc.returnedOne(c.id)).remaining, 60000);
});

test('instalments on a returned cheque: only dates, filled by payments made after the plan', async () => {
  const t = await setup();
  const c = await t.cheque();
  await t.acc.chequeAction(c.id, 'bounce');
  await t.acc.payReturned(c.id, 15000, t.bank);
  await assert.rejects(t.acc.planReturned(c.id, { count: 1, period: 'month', first_due: '2027-01-10' }), /قسطان/);
  let r = await t.acc.planReturned(c.id, { count: 3, period: 'month', first_due: '2027-01-10' });
  assert.deepEqual(r.progress.items.map((i) => [i.due, i.amount, i.paid]), [['2027-01-10', 15000, 0], ['2027-02-10', 15000, 0], ['2027-03-10', 15000, 0]]);
  assert.equal((await t.books())(t.bankKey), -15000);
  await t.acc.payReturned(c.id, 20000, t.bank);
  r = await t.acc.returnedOne(c.id);
  assert.deepEqual([r.progress.next.n, r.progress.next.left], [2, 10000]);
  const day = '2027-02-09';
  assert.deepEqual(returnedDue([r], day).map((x) => [x.days, x.amount]), [[1, 10000]]);
  assert.match(agendaFor({ returned: [r] }, day, {}).map((x) => x.title).join(), /قسط شيك راجع — أحمد/);
  assert.equal(obligations({ returned: [r], today: day }).length, 1);
  // تاجر له موعد دفع لكل رصيده: لا يُحسب الشيك مرتين
  const both = obligations({ returned: [r], today: day, suppliers: [{ id: t.s.id, name: 'أحمد', balance: 65000 }], supplierDues: { [t.s.id]: { date: day } } });
  assert.deepEqual(both.map((x) => x.kind), ['supplier']);
  // سُدّد: لا قسط بعده، وخطته تُحذف مع أول خطة جديدة
  await t.acc.payReturned(c.id, 25000, t.bank);
  assert.deepEqual(returnedDue(await t.acc.returned(), '2027-05-01'), []);
  const c2 = await t.cheque({ amount: 9000 });
  await t.acc.chequeAction(c2.id, 'bounce');
  await t.acc.planReturned(c2.id, { count: 2, period: 'week', first_due: '2027-01-05' });
  assert.deepEqual(Object.keys(t.settings.chequePlans), [c2.id]);
});

test('the returned tab: open ones there, settled ones among the finished', () => {
  const base = { direction: 'out', status: 'bounced', amount: 100, party_name: 'س' };
  const list = [{ ...base, id: 'a' }, { ...base, id: 'b' }, { ...base, id: 'c', status: 'pending', due_date: '2026-12-30' }, { ...base, id: 'd', direction: 'in' }];
  const open = new Set(['a']);
  const ids = (f) => filterCheques(list, { open, ...f }).map((c) => c.id).sort();
  assert.deepEqual(ids({ direction: 'out', status: 'returned' }), ['a']);
  assert.deepEqual(ids({ direction: 'out', status: 'done' }), ['b']);
  assert.deepEqual(ids({ direction: 'in', status: 'returned' }), ['d']);
  assert.equal(chequeOfPayment({ note: chequePayNote('دفعة لتاجر', 'x1') }), 'x1');
  assert.equal(chequeOfPayment({ note: chequePayNote('دفعة لتاجر', null) }), null);
  assert.ok(chequePlan({ count: 2, period: 'month', first_due: 'x' }, { remaining: 100 }).problem);
  assert.equal(returnState({ ...base, id: 'z' }).remaining, 100);
});
