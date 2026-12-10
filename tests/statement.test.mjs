import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statementModel, statementDetailText, periodStart, itemText } from '../src/domain/ledger.js';

// زبونة مكتبة: رصيد سابق، ثلاث فواتير آجلة بأصنافها، دفعة بمحفظة، وفاتورة دُفع جزء منها
const E = (id, type, amount, at, extra = {}) => ({ id, customer_id: 'c', type, amount, created_at: at, note: null, ...extra });
const entries = [
  E('e0', 'opening', 3900, '2026-11-20T09:00:00.000Z'),
  E('e1', 'sale_credit', 100, '2026-12-05T10:00:00.000Z', { invoice_id: 'i1', note: 'C-0100' }),
  E('e2', 'payment', -4000, '2026-12-05T11:00:00.000Z', { payment_id: 'pay1' }),
  E('e3', 'sale_credit', 950, '2026-12-08T10:00:00.000Z', { invoice_id: 'i2', note: 'C-0150' }),
  E('e4', 'sale_credit', 300, '2026-12-09T10:00:00.000Z', { invoice_id: 'i3', note: 'C-0200' }),
];
const L = (invoice_id, position, name, qty, unit_price, extra = {}) => ({ invoice_id, position, name, qty, unit_price, total: Math.round(unit_price * qty / 1000), discount: 0, ...extra });
const docs = new Map([
  ['i1', { invoice: { id: 'i1', number: 'C-0100', total: 100 }, lines: [L('i1', 0, 'ضمة', 1000, 100)] }],
  ['i2', { invoice: { id: 'i2', number: 'C-0150', total: 950 }, lines: [L('i2', 1, 'بطاقة A5 فوتو', 1000, 600), L('i2', 0, 'شرايح فوتو', 1000, 350)] }],
  ['i3', { invoice: { id: 'i3', number: 'C-0200', total: 500 }, lines: [L('i3', 0, 'بطاقة', 2000, 250)] }],
]);
const payNames = new Map([['pay1', 'جوال باي']]);

test('statement model: previous balance, each invoice with its items, payment method, partly paid invoice', () => {
  const m = statementModel({ entries, docs, payNames, from: '2026-12-03T00:00:00.000Z' });
  assert.equal(m.opening, 3900);
  assert.equal(m.rows.length, 4);
  assert.equal(m.closing, 1250);
  assert.equal(m.debit, 1350);
  assert.equal(m.credit, 4000);
  const [a, pay, b, c] = m.rows;
  assert.equal(a.ref, 'C-0100');
  assert.equal(a.note, null); // رقم الفاتورة لا يتكرر ملاحظةً
  assert.deepEqual(b.items.map((i) => i.name), ['شرايح فوتو', 'بطاقة A5 فوتو']); // بترتيبها في الفاتورة
  assert.equal(pay.method, 'جوال باي');
  assert.equal(pay.label, 'دفعة');
  assert.equal(c.paidNow, 200); // 5 ₪ فاتورة، 3 آجل، 2 دُفعت عند الشراء
  assert.equal(b.balance, 950);
  // كل الحركات: لا رصيد سابق
  const all = statementModel({ entries, docs, payNames });
  assert.equal(all.opening, 0);
  assert.equal(all.rows.length, 5);
  assert.equal(all.closing, 1250);
  // بلا فواتير محمّلة: الحركات كما هي بلا أصناف
  assert.deepEqual(statementModel({ entries }).rows[1].items, []);
});

test('periods: open debt since the last full settlement, 7 days, month, all', () => {
  const now = new Date(2026, 11, 10, 12).getTime();
  assert.equal(periodStart('open', entries, now), '2026-12-08T10:00:00.000Z'); // بعد دفعة 40 صار الرصيد صفرًا (39 + 1 − 40)
  assert.equal(periodStart('all', entries, now), null);
  assert.equal(periodStart('d7', entries, now), new Date(2026, 11, 4).toISOString());
  assert.equal(periodStart('month', entries, now), new Date(2026, 11, 1).toISOString());
  // لم يُسدَّد قط: من البداية
  assert.equal(periodStart('open', entries.filter((e) => e.type !== 'payment'), now), null);
  // الدين المفتوح يطابق الرصيد كله
  const m = statementModel({ entries, docs, from: periodStart('open', entries, now) });
  assert.equal(m.opening, 0);
  assert.equal(m.rows.reduce((a, r) => a + r.amount, 0), m.closing);
});

test('statement text for WhatsApp lists what is inside every invoice', () => {
  const model = statementModel({ entries, docs, payNames, from: '2026-12-03T00:00:00.000Z' });
  const text = statementDetailText({ shopName: 'مكتبة ومطبعة المبدع', customerName: 'ازهار', model, period: 'آخر 7 أيام', formatDate: (iso) => iso.slice(0, 10) });
  assert.match(text, /^\*مكتبة ومطبعة المبدع — كشف حساب\*/);
  assert.match(text, /الزبون: ازهار/);
  assert.match(text, /رصيد سابق: 39 ₪/);
  assert.match(text, /2026-12-08 — بيع آجل \(C-0150\) — \+9\.5 ₪/);
  assert.match(text, /بطاقة A5 فوتو · 1 × 6 = 6/);
  assert.match(text, /دفعة · جوال باي — −40 ₪/);
  assert.match(text, /دُفع عند الشراء: 2 ₪/);
  assert.match(text, /\*الرصيد المستحق: 12\.5 ₪\*$/);
  // بلا الأصناف: سطر لكل حركة فقط
  const short = statementDetailText({ shopName: 'م', customerName: 'ز', model, items: false });
  assert.doesNotMatch(short, /بطاقة/);
  assert.equal(itemText({ name: 'قماش', qty: 2500, price: 1200, discount: 100, total: 2900 }), 'قماش · 2.5 × 12 − 1 = 29');
});
