import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createTransferRepo } from '../src/features/transfers/repo.js';
import { createWalletRepo } from '../src/features/wallet/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { makeCustomLine } from '../src/domain/cart.js';
import { parseCsv } from '../src/domain/files.js';
import { refKey, parseWhen, parseTime, cleanNotice, checkNotice, transferTotals, analyzeStatement, statementReady, statementLines, matchStatement } from '../src/domain/transfers.js';

const TODAY = '2026-12-23';
const ids = (r) => r.flags.map((f) => f.id);

test('reference: spaces, dashes, labels and Arabic digits do not matter; a short one is no reference', () => {
  assert.equal(refKey('REF: 1234-5678'), '12345678');
  assert.equal(refKey('١٢٣٤ ٥٦٧٨'), '12345678');
  assert.equal(refKey('ft26357abc9'), 'FT26357ABC9');
  assert.equal(refKey('12'), '');
  assert.equal(refKey('شكرا'), '');
  assert.equal(refKey(null), '');
});

test('dates as notices and statements write them', () => {
  assert.deepEqual(parseWhen('2026-12-23 14:05:33'), { day: TODAY, time: '14:05' });
  assert.deepEqual(parseWhen('23/12/2026 02:05 PM'), { day: TODAY, time: '14:05' });
  assert.deepEqual(parseWhen('٢٣/١٢/٢٠٢٦ ٢:٠٥ م'), { day: TODAY, time: '14:05' });
  assert.equal(parseWhen('12/23/2026').day, TODAY);
  assert.equal(parseWhen('23.12.26').day, TODAY);
  assert.equal(parseWhen('23 Dec 2026').day, TODAY);
  assert.equal(parseWhen('23 ديسمبر 2026').day, TODAY);
  assert.equal(parseWhen('23 كانون الأول 2026')?.day, TODAY);
  assert.equal(parseWhen('46379').day, TODAY);
  assert.equal(parseWhen('31/02/2026'), null);
  assert.equal(parseWhen('1500.00'), null);
  assert.equal(parseTime('12:10 ص'), '00:10');
  assert.equal(parseTime('99:10'), null);
});

test('a notice is kept only when there is something to check', () => {
  assert.equal(cleanNotice({ sender: 'أحمد' }), null);
  assert.equal(cleanNotice(null), null);
  assert.deepEqual(cleanNotice({ ref: ' 77 88 ', amount: -5, day: 'x' }), { ref: '77 88' });
});

test('duplicate: same reference stops, whoever used it first is named', () => {
  const used = [{ id: 'p1', at: '2026-12-20T10:00:00Z', amount: 5000, label: 'فاتورة A-0012', notice: { ref: '9988-7766', amount: 5000 } }];
  const r = checkNotice({ ref: '99887766', amount: 5000, day: TODAY }, used, { amount: 5000, today: TODAY });
  assert.equal(r.level, 'stop');
  assert.match(r.flags[0].text, /A-0012/);
  assert.equal(r.flags[0].other.id, 'p1');
  assert.equal(checkNotice({ ref: '11112222', amount: 5000, day: TODAY }, used, { amount: 5000, today: TODAY }).level, 'ok');
  assert.equal(checkNotice({ ref: '99887766' }, used, { skip: ['p1'] }).level, 'ok', 'correcting its own notice is not a duplicate');
});

test('duplicate: the same picture stops even when nothing on it could be read', () => {
  const hash = 'a'.repeat(64);
  assert.equal(checkNotice({ hash }, [{ id: 'x', at: '1', label: 'فاتورة A-1', notice: { hash } }]).level, 'stop');
});

test('a notice whose invoice was cancelled is a warning, not a stop', () => {
  const used = [{ id: 'p1', at: '1', label: 'فاتورة A-1', void: true, notice: { ref: '55556666' } }];
  const r = checkNotice({ ref: '55556666' }, used);
  assert.equal(r.level, 'warn');
  assert.deepEqual(ids(r), ['reused-void']);
});

test('no reference: same amount at the same minute, or from the same person that day, is suspicious', () => {
  const used = [{ id: 'p1', at: '1', label: 'فاتورة A-1', notice: { amount: 5000, day: TODAY, time: '14:05', sender: 'أحمد علي' } }];
  assert.ok(ids(checkNotice({ amount: 5000, day: TODAY, time: '14:05' }, used, { today: TODAY })).includes('twin'));
  assert.ok(ids(checkNotice({ amount: 5000, day: TODAY, sender: 'احمد على' }, used, { today: TODAY })).includes('twin'));
  assert.ok(!ids(checkNotice({ amount: 5000, day: TODAY, time: '15:00' }, used, { today: TODAY })).includes('twin'));
  // رقمان مرجعيان مختلفان: حوالتان ولو تشابه كل شيء
  const withRef = [{ ...used[0], notice: { ...used[0].notice, ref: '11112222' } }];
  assert.ok(!ids(checkNotice({ amount: 5000, day: TODAY, time: '14:05', ref: '33334444' }, withRef, { today: TODAY })).includes('twin'));
});

test('amount, date, account and status are checked', () => {
  const c = { amount: 5000, today: TODAY, numbers: ['0599123456', '1234567890'] };
  assert.ok(ids(checkNotice({ ref: '1234567', amount: 4000 }, [], c)).includes('short'));
  const more = checkNotice({ ref: '1234567', amount: 6000 }, [], c);
  assert.equal(more.level, 'ok');
  assert.ok(ids(more).includes('more'));
  assert.ok(ids(checkNotice({ ref: '1234567', amount: 5000, currency: 'USD' }, [], c)).includes('currency'));
  assert.ok(ids(checkNotice({ ref: '1234567', day: '2026-12-20' }, [], c)).includes('old'));
  assert.ok(ids(checkNotice({ ref: '1234567', day: '2026-12-25' }, [], c)).includes('future'));
  assert.ok(ids(checkNotice({ ref: '1234567', to: '0591111111' }, [], c)).includes('other-account'));
  for (const to of ['+970 599 123 456', '0599123456', 'محل الأمل', '0599***456']) assert.ok(!ids(checkNotice({ ref: '1234567', to }, [], c)).includes('other-account'), to);
  assert.equal(checkNotice({ ref: '1234567', status: 'failed' }, [], c).level, 'stop');
  assert.equal(checkNotice({ ref: '1234567', status: 'pending' }, [], c).level, 'warn');
});

// ---------- على الجهاز ----------
let n = 0;
function setup() {
  const db = createDb(Dexie, `tr-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A', userId: null };
  const clock = makeClock();
  const deps = { db, store: createStore({ db, clock, getContext: () => ctx }), getContext: () => ctx };
  const transfers = createTransferRepo(deps);
  const sales = createSaleRepo({ ...deps, clock, transfers });
  const customers = createCustomerRepo({ ...deps, transfers });
  return { db, ctx, transfers, sales, customers, wallet: createWalletRepo({ ...deps, customers, transfers }) };
}
const line = (amount) => makeCustomLine({ name: 'بضاعة', amount, key: uuid() });
const bankPay = (amount, notice) => [{ kind: 'transfer', method_id: 'bank', amount, ...(notice ? { notice } : {}) }];

test('repo: a notice is saved with the sale and the second use is caught', async () => {
  const { transfers, sales, db } = setup();
  const r = await sales.checkout({ lines: [line(5000)], payments: bankPay(5000, { ref: 'FT-100200', amount: 5000 }) });
  const { rows } = await transfers.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].notice.ref, 'FT-100200');
  assert.equal(rows[0].label, `فاتورة ${r.invoice.number}`);
  assert.equal((await transfers.check({ ref: 'ft100200' }, { amount: 5000 })).level, 'stop');
  assert.equal((await db.payments.toArray())[0].notice, undefined, 'the payment row itself is unchanged');
  await db.delete();
});

test('repo: editing the invoice moves the notice and its state; it is not its own duplicate', async () => {
  const { transfers, sales, db } = setup();
  const a = await sales.checkout({ lines: [line(5000)], payments: bankPay(5000, { ref: 'FT100200', amount: 5000 }) });
  await transfers.mark([{ id: (await transfers.list()).rows[0].id, state: 'arrived' }]);
  const b = await sales.checkout({ lines: [line(5000)], payments: bankPay(5000), replaces: a.invoice.id });
  const { rows, used } = await transfers.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].invoice_id, b.invoice.id);
  assert.equal(rows[0].notice.ref, 'FT100200');
  assert.equal(rows[0].state, 'arrived');
  assert.deepEqual(rows[0].dup, []);
  assert.equal(used.length, 1);
  // عُدّلت ثانية بمبلغ آخر: الإشعار يبقى، و«وصل» لا يُقال عن مبلغ لم يُراجع
  await sales.checkout({ lines: [line(7000)], payments: bankPay(7000), replaces: b.invoice.id });
  const again = (await transfers.list()).rows;
  assert.equal(again.length, 1);
  assert.equal(again[0].notice.ref, 'FT100200');
  assert.equal(again[0].state, null);
  await db.delete();
});

test('repo: a cancelled sale leaves the list, and its notice gives a warning only', async () => {
  const { transfers, sales, db } = setup();
  const a = await sales.checkout({ lines: [line(5000)], payments: bankPay(5000, { ref: 'FT100200' }) });
  await sales.voidInvoice(a.invoice.id);
  assert.equal((await transfers.list()).rows.length, 0);
  assert.equal((await transfers.check({ ref: 'FT100200' })).level, 'warn');
  assert.equal((await sales.voidInfo(a.invoice.id)).action, 'invoice_void');
  await db.delete();
});

test('repo: a debt payment keeps its notice when edited, deleted, and restored', async () => {
  const { transfers, customers, db } = setup();
  const c = await customers.create({ name: 'أبو أحمد' });
  await customers.addDebt(c.id, 20000);
  const e = await customers.recordPayment(c.id, 5000, { id: 'bank', kind: 'transfer' }, { notice: { ref: '77778888', amount: 5000 } });
  assert.equal((await transfers.list()).rows[0].label, 'دفعة من أبو أحمد');
  const e2 = await customers.editEntry(e, 6000);
  let { rows } = await transfers.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 6000);
  assert.equal(rows[0].notice.ref, '77778888');
  const gone = await customers.voidEntry(e2);
  assert.equal((await transfers.list()).rows.length, 0);
  await customers.voidEntry(gone); // تراجع
  ({ rows } = await transfers.list());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].notice.ref, '77778888');
  assert.deepEqual(rows[0].dup, []);
  await db.delete();
});

test('repo: two sales accepted with one notice (two offline devices) are both flagged', async () => {
  const { transfers, sales, wallet, db } = setup();
  await sales.checkout({ lines: [line(5000)], payments: bankPay(5000, { ref: 'FT100200' }) });
  await wallet.receive({ walletId: 'jawwal', amount: 5000, notice: { ref: 'ft 100-200' } });
  const { rows } = await transfers.list();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.dup.length === 1));
  assert.equal(transferTotals(rows).dup, 2);
  await transfers.mark([{ id: rows[0].id, state: 'arrived' }, { id: rows[1].id, state: 'missing' }]);
  await transfers.mark([{ id: rows[1].id, state: 'none' }]);
  const t = transferTotals((await transfers.list()).rows);
  assert.deepEqual([t.arrived, t.missing, t.waiting], [5000, 0, 5000]);
  await db.delete();
});

// ---------- كشف الحساب ----------
const CSV = `بنك فلسطين,,,,,
كشف حساب من 20/12/2026 إلى 23/12/2026,,,,,
تاريخ الحركة,الرقم المرجعي,البيان,مدين,دائن,الرصيد
20/12/2026,FT100200,حوالة واردة من احمد علي,,50.00,"1,050.00"
21/12/2026,FT100300,عمولة,2.00,,"1,048.00"
21/12/2026,FT100400,حوالة واردة من محمود النجار,,"1,200.00","2,248.00"
22/12/2026,FT100500,حوالة واردة,,75.00,"2,323.00"
23/12/2026,FT100600,سحب نقدي,300.00,,"2,023.00"
`;

test('statement: title rows skipped, columns recognised, only money that came in is read', () => {
  const rows = parseCsv(CSV);
  const a = analyzeStatement(rows);
  assert.ok(statementReady(a.mapping));
  const s = statementLines(rows, a.mapping, { dataStart: a.dataStart });
  assert.deepEqual(s.lines.map((l) => [l.day, l.amount, l.ref]), [['2026-12-20', 5000, 'FT100200'], ['2026-12-21', 120000, 'FT100400'], ['2026-12-22', 7500, 'FT100500']]);
  assert.equal(s.out, 2);
  assert.equal(s.from, '2026-12-20');
});

test('statement: one signed amount column, English headers', () => {
  const rows = parseCsv('Date,Description,Reference,Amount,Balance\n2026-12-20,Transfer in,9001,50.00,150\n2026-12-21,Fee,9002,-2.00,148\n');
  const a = analyzeStatement(rows);
  const s = statementLines(rows, a.mapping, { dataStart: a.dataStart });
  assert.deepEqual(s.lines.map((l) => l.amount), [5000]);
  assert.equal(s.out, 1);
});

test('statement: a date column without a known title is found by its content', () => {
  const rows = parseCsv('متى,البيان,دائن\n20/12/2026,حوالة,50\n21/12/2026,حوالة,60\n');
  assert.equal(analyzeStatement(rows).mapping.date, 0);
});

const row = (id, at, value, x = {}) => ({ id, at: `${at}T09:00:00.000Z`, value, amount: value, fee: 0, notice: null, customer: null, ...x });
const ln = (i, day, amount, x = {}) => ({ i, day, amount, ref: null, text: null, ...x });

test('matching: reference first, then amount within the window, one line for one transfer', () => {
  const rows = [
    row('a', '2026-12-20', 5000, { notice: { ref: 'FT100200' } }),
    row('b', '2026-12-21', 5000),
    row('c', '2026-12-21', 9900),
    row('d', '2026-12-23', 4400),
  ];
  const lines = [ln(0, '2026-12-22', 5000), ln(1, '2026-12-21', 5000, { text: 'وارد FT100200' }), ln(2, '2026-12-23', 777)];
  const m = matchStatement(rows, lines, { from: '2026-12-20', to: '2026-12-23' });
  assert.deepEqual(m.matched.map((x) => [x.row.id, x.line.i, x.by]), [['a', 1, 'ref'], ['b', 0, 'amount']]);
  assert.deepEqual(m.missing.map((r) => r.id), ['c']);
  assert.deepEqual(m.early.map((r) => r.id), ['d'], 'the last day may still arrive after the statement');
  assert.deepEqual(m.extra.map((l) => l.i), [2]);
});

test('matching: a different amount under the same reference is shown, a fee is understood', () => {
  const m = matchStatement(
    [row('a', '2026-12-20', 5000, { notice: { ref: '12345678' } }), row('b', '2026-12-20', 10000, { fee: 100 })],
    [ln(0, '2026-12-20', 4000, { ref: '12345678' }), ln(1, '2026-12-21', 9900)],
  );
  assert.deepEqual(m.matched.map((x) => [x.row.id, x.diff]), [['a', -1000], ['b', -100]]);
});

test('matching: the sender name wins over the nearer date', () => {
  const m = matchStatement([row('a', '2026-12-20', 5000, { customer: 'محمود النجار' }), row('b', '2026-12-20', 5000)],
    [ln(0, '2026-12-20', 5000), ln(1, '2026-12-22', 5000, { text: 'حوالة من محمود النجار' })]);
  assert.equal(m.matched.find((x) => x.row.id === 'a').line.i, 1);
  assert.equal(m.matched.find((x) => x.row.id === 'b').line.i, 0);
});

test('matching: two visible, different references are never matched by amount', () => {
  const m = matchStatement([row('a', '2026-12-20', 5000, { notice: { ref: '11112222' } })], [ln(0, '2026-12-20', 5000, { ref: '33334444' })], { to: '2026-12-25' });
  assert.equal(m.matched.length, 0);
  assert.equal(m.missing.length, 1);
});
