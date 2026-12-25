import test from 'node:test';
import assert from 'node:assert/strict';
import { dueOf, withDue, termOf, setTerm, defaultDue, dueProblem, customerDues, creditsDue, duesLine, dueReminderText, termText, afterText, invoicesText } from '../src/domain/terms.js';
import { buildSale, cartFromInvoice, makeCustomLine } from '../src/domain/cart.js';
import { receiptModel, invoiceText } from '../src/domain/invoice.js';
import { trailEvents } from '../src/domain/trail.js';
import { agendaFor, morningMessage, dueOnDay } from '../src/domain/agenda.js';
import { localDay } from '../src/domain/offers.js';
import { addDays } from '../src/domain/dues.js';
import { device } from './helpers/device.mjs';

const credit = (id, amount, day, invoice = id) => ({ id, customer_id: 'c', type: 'sale_credit', amount, invoice_id: invoice, note: `A-${invoice}`, created_at: `${day}T09:00:00.000Z` });
const paid = (id, amount, day) => ({ id, customer_id: 'c', type: 'payment', amount: -amount, payment_id: `p${id}`, created_at: `${day}T09:00:00.000Z` });

test('the term is the customer’s own, then the shop’s; zero means no date for this customer', () => {
  const s = { customerTerms: { all: 30, a: 7, b: 0 } };
  assert.equal(termOf(s, 'a'), 7);
  assert.equal(termOf(s, 'b'), null);
  assert.equal(termOf(s, 'x'), 30);
  assert.equal(termOf({}, 'x'), null);
  assert.equal(defaultDue(s, 'a', '2026-12-28'), '2027-01-04');
  assert.equal(defaultDue(s, 'b', '2026-12-28'), null);
  assert.deepEqual(setTerm({ all: 30, a: 7 }, 'a', null), { all: 30 });
  assert.deepEqual(setTerm({ all: 30 }, 'all', 0), {});
  assert.deepEqual(setTerm({}, 'a', 0), { a: 0 });
  assert.throws(() => setTerm({}, 'a', 400));
  assert.equal(termText(30), 'شهر');
  assert.deepEqual([afterText(60), afterText(14), afterText(45)], ['بعد شهرين', 'بعد أسبوعين', 'بعد 45 يومًا']);
  assert.equal(invoicesText(3), '3 فواتير');
});

test('notes keep what they had when the date is set or removed', () => {
  assert.deepEqual(withDue({ memo: 'x' }, '2027-01-04'), { memo: 'x', due: '2027-01-04' });
  assert.deepEqual(withDue({ memo: 'x', due: '2027-01-04' }, null), { memo: 'x' });
  assert.equal(withDue({ due: '2027-01-04' }, null), null);
  assert.throws(() => withDue(null, 'soon'));
  assert.equal(dueProblem('2026-12-01', '2026-12-02'), 'موعد السداد قبل تاريخ الفاتورة');
  assert.equal(dueProblem('2026-12-02', '2026-12-02'), null);
});

test('payments settle the oldest invoice first, so only what is really left is late', () => {
  const entries = [credit('1', 1000, '2026-11-01'), credit('2', 500, '2026-11-10'), credit('3', 700, '2026-12-01'), paid('4', 1200, '2026-12-02')];
  const dues = new Map([['1', '2026-12-01'], ['2', '2026-12-10'], ['3', '2026-12-31']]);
  const d = customerDues(entries, dues, '2026-12-25');
  assert.deepEqual(d.items.map((x) => [x.number, x.left, x.state]), [['A-2', 300, 'overdue'], ['A-3', 700, 'later']]);
  assert.deepEqual([d.late, d.lateCount, d.lateDays], [300, 1, 15]);
  assert.equal(duesLine(d).tone, 'bad');
  assert.equal(duesLine({ items: [] }), null);
  const msg = dueReminderText({ shopName: 'محل', customerName: 'أبو علي', dues: d, balance: 1000 });
  assert.match(msg, /A-2/);
  assert.doesNotMatch(msg, /A-3/); // لم يحلّ موعدها
  assert.match(msg, /10\.00/);
  const on = creditsDue([{ id: 'c', name: 'أبو علي', dues: d }], '2026-12-31');
  assert.deepEqual([on[0].amount, on[0].count, on[0].days], [1000, 2, -21]);
});

test('the date is saved only for what stays on the account, printed, and kept through an edit', () => {
  let n = 0;
  const env = { newId: () => `id${++n}`, now: '2026-12-25T10:00:00.000Z', prefix: 'A', seq: 1, currency: 'ILS' };
  const lines = [makeCustomLine({ name: 'بضاعة', amount: 5000, key: 'k' })];
  const sale = (payments, extra = {}) => buildSale({ lines, payments, customerId: 'c', due: '2027-01-24', ...extra }, env).invoice;
  const onAccount = sale([{ kind: 'credit', amount: 5000 }], { memo: 'سلّمها الخميس' });
  assert.deepEqual(onAccount.notes, { memo: 'سلّمها الخميس', due: '2027-01-24' });
  assert.equal(dueOf(sale([{ kind: 'cash', amount: 5000 }])), null);
  assert.equal(dueOf(sale([{ kind: 'cash', amount: 2000 }, { kind: 'credit', amount: 3000 }])), '2027-01-24');
  const text = invoiceText(receiptModel({ invoice: onAccount, lines: [], shop: { name: 'محل' } }));
  assert.match(text, /موعد السداد: 24\/01\/2027/);
  assert.equal(cartFromInvoice(onAccount, []).due, '2027-01-24');
});

test('home and the morning notice tell which customers are due', () => {
  const dues = customerDues([credit('1', 1000, '2026-11-01')], new Map([['1', '2026-12-25']]), '2026-12-20');
  const credits = [{ id: 'c', name: 'أبو علي', dues }];
  assert.equal(agendaFor({ credits }, '2026-12-24').length, 0);
  const items = agendaFor({ credits }, '2026-12-25');
  assert.equal(items[0].kind, 'credit');
  assert.match(morningMessage(dueOnDay(items)).title, /أبو علي/);
  const e = trailEvents({ audit: [{ id: 'x', action: 'invoice_due', entity_id: '1', created_at: '2026-12-25T10:00:00Z', data: { number: 'A-1', from: '2026-12-25', to: '2027-01-25', customer: 'c' } }] }, { customers: new Map([['c', 'أبو علي']]) });
  assert.equal(e[0].tone, 'warn');
  assert.match(e[0].lines[1], /25\/12\/2026 ← 25\/01\/2027/);
});

test('on the device: the date follows what is still owed, and changing it is logged', async () => {
  const d = await device();
  const c = await d.customers.create({ name: 'أبو علي', phone: '' });
  const today = localDay();
  const sell = (amount, due, key) => d.sales.checkout({ lines: [makeCustomLine({ name: 'بضاعة', amount, key })], payments: [{ kind: 'credit', method_id: null, amount }], customerId: c.id, due });
  const a = (await sell(1000, today, 'a')).invoice, b = (await sell(500, addDays(today, 30), 'b')).invoice;
  let dues = await d.customers.duesOf(c.id);
  assert.deepEqual(dues.items.map((x) => [x.number, x.left, x.state]), [[a.number, 1000, 'today'], [b.number, 500, 'later']]);
  await d.customers.recordPayment(c.id, 1000);
  dues = await d.customers.duesOf(c.id);
  assert.deepEqual(dues.items.map((x) => x.number), [b.number]);
  await d.customers.setDue(b.id, addDays(today, 60));
  assert.equal(dueOf(await d.db.invoices.get(b.id)), addDays(today, 60));
  const log = (await d.db.audit_log.toArray()).filter((x) => x.action === 'invoice_due');
  assert.deepEqual([log.length, log[0].data.from, log[0].data.to], [1, addDays(today, 30), addDays(today, 60)]);
  assert.equal((await d.customers.duesList()).length, 1);
});
