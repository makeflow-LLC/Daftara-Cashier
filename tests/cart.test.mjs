import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeLine, weighedLine, fractionOf, lineTotal, addLine, cartTotals, paymentSummary, validatePayment, buildSale,
  returnableLines, netLineTotals, buildReturn,
} from '../src/domain/cart.js';

const milk = { id: 'p1', name: 'حليب', unit: 'piece', sell_price: 500, cost_price: 400 };
const cloth = { id: 'p2', name: 'قماش', unit: 'meter', sell_price: 1200, cost_price: 800 };
const carton = { id: 'u1', name: 'كرتونة', factor: 12000, sell_price: 5500 };
let n = 0;
const env = (extra = {}) => ({ newId: () => `id${++n}`, now: '2026-11-13T10:00:00.000Z', prefix: 'A', seq: 7, currency: 'ILS', ...extra });

test('lines: pieces, packs, fractional meters, merging', () => {
  const l = makeLine(milk, { avgCost: 380 });
  assert.equal(l.unit_cost, 380);
  assert.equal(lineTotal(l), 500);
  const pk = makeLine(milk, { pack: carton, avgCost: 380 });
  assert.equal(pk.unit_price, 5500);
  assert.equal(pk.unit_cost, 4560); // 12 × 3.80
  assert.equal(makeLine(milk, { pack: { ...carton, sell_price: null } }).unit_price, 6000);
  const m = makeLine(cloth, { qty: 2500 }); // 2.5 متر
  assert.equal(lineTotal(m), 3000);
  let lines = addLine([], l);
  lines = addLine(lines, makeLine(milk));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 2000);
  lines = addLine(lines, pk);
  assert.equal(lines.length, 2, 'carton is its own line');
  assert.equal(lineTotal({ ...l, discount: 9999 }), 0, 'never negative');
});

test('totals with line and invoice discounts, profit after fees', () => {
  const lines = [{ ...makeLine(milk, { qty: 3000, avgCost: 400 }), discount: 100 }, makeLine(cloth, { qty: 1500 })];
  // 3×5 − 1 = 14 ؛ 1.5×12 = 18 → 32
  let t = cartTotals(lines);
  assert.deepEqual(t, { subtotal: 3200, discount: 0, tax: 0, total: 3200, cost: 2400, profit: 800, count: 2 });
  t = cartTotals(lines, { type: 'percent', value: 1000 }, 50);
  assert.equal(t.discount, 320);
  assert.equal(t.total, 2880);
  assert.equal(t.profit, 2880 - 2400 - 50);
  assert.equal(cartTotals(lines, { type: 'amount', value: 99999 }).total, 0, 'discount capped');
});

test('payments: change from cash, fees on transfers, credit, validation', () => {
  let s = paymentSummary(3200, [{ kind: 'cash', amount: 5000 }]);
  assert.equal(s.change, 1800);
  assert.equal(s.remaining, 0);
  s = paymentSummary(3200, [{ kind: 'transfer', amount: 2000, fee_bp: 150 }, { kind: 'cash', amount: 2000 }]);
  assert.equal(s.fees, 30);
  assert.equal(s.change, 800);
  assert.equal(validatePayment(3200, [{ kind: 'cash', amount: 3000 }]), 'المبلغ المدفوع أقل من الإجمالي');
  assert.equal(validatePayment(3200, [{ kind: 'transfer', amount: 4000 }]), 'المدفوع بالتحويل أو الآجل أكثر من المطلوب');
  assert.equal(validatePayment(3200, [{ kind: 'credit', amount: 3200 }]), 'اختر الزبون للبيع بالآجل');
  assert.equal(validatePayment(3200, [{ kind: 'credit', amount: 3200 }], 'c1'), null);
  assert.equal(validatePayment(3200, []), 'اختر طريقة الدفع');
});

test('buildSale: invoice, lines, stock out in base units, cash net of change', () => {
  const lines = [makeLine(milk, { pack: carton, qty: 2000, avgCost: 400 }), makeLine(milk, { qty: 3000, avgCost: 400 })];
  const r = buildSale({ lines, payments: [{ kind: 'cash', amount: 20000, method_id: 'm-cash' }] }, env());
  assert.equal(r.invoice.number, 'A-0007');
  assert.deepEqual(r.lines.map((l) => l.position), [0, 1], 'cart order kept');
  assert.equal(r.invoice.total, 11000 + 1500);
  assert.equal(r.invoice.cost_total, 9600 + 1200);
  assert.equal(r.change, 20000 - 12500);
  assert.equal(r.payments[0].amount, 12500, 'drawer gets total, not the 200 note');
  assert.deepEqual(r.movements.map((m) => m.qty), [-24000, -3000]);
  assert.equal(r.movements[0].unit_cost, 400, 'cost per base unit');
  assert.equal(r.customerEntries.length, 0);
  assert.equal(r.profit, 12500 - 10800);
});

test('buildSale: split cash + transfer + credit to a customer', () => {
  const lines = [makeLine(milk, { qty: 10000 })];
  const r = buildSale({
    lines, customerId: 'c1',
    payments: [{ kind: 'cash', amount: 2000 }, { kind: 'transfer', amount: 2000, fee_bp: 100, method_id: 'bank' }, { kind: 'credit', amount: 1000 }],
  }, env());
  assert.equal(r.invoice.total, 5000);
  assert.equal(r.invoice.paid, 4000);
  assert.equal(r.invoice.fee_total, 20);
  assert.equal(r.payments.length, 3);
  assert.deepEqual(r.customerEntries.map((e) => [e.type, e.amount, e.customer_id]), [['sale_credit', 1000, 'c1']]);
  assert.throws(() => buildSale({ lines: [], payments: [] }, env()), /السلة فارغة/);
  assert.throws(() => buildSale({ lines, payments: [{ kind: 'credit', amount: 5000 }] }, env()), /اختر الزبون/);
});

test('returns: proportional refund incl. invoice discount, no over-return', () => {
  const inv = { id: 'inv1', number: 'A-0001', customer_id: 'c1', discount: 300, currency: 'ILS' };
  const lines = [
    { product_id: 'p1', unit_id: null, name: 'حليب', unit: 'piece', unit_factor: 1000, qty: 4000, unit_price: 500, total: 2000, unit_cost: 400 },
    { product_id: 'p2', unit_id: null, name: 'قماش', unit: 'meter', unit_factor: 1000, qty: 1000, unit_price: 1000, total: 1000, unit_cost: 800 },
  ];
  assert.deepEqual(netLineTotals(inv, lines), [1800, 900]);
  const r = buildReturn(inv, lines, [{ line: lines[0], qty: 1000 }], 'cash', env({ seq: 2 }));
  assert.equal(r.invoice.number, 'A-R0002');
  assert.equal(r.total, 450);
  assert.equal(r.movements[0].qty, 1000);
  assert.equal(r.payments[0].direction, 'out');
  assert.equal(r.payments[0].amount, 450);
  const c = buildReturn(inv, lines, [{ line: lines[1], qty: 1000 }], 'credit', env({ seq: 3 }));
  assert.deepEqual(c.customerEntries.map((e) => [e.type, e.amount]), [['return_credit', -900]]);
  assert.equal(c.payments.length, 0);
  const left = returnableLines(lines, r.lines);
  assert.equal(left[0].returnable, 3000);
  assert.equal(left[1].returnable, 1000);
  assert.throws(() => buildReturn(inv, lines, [{ line: lines[0], qty: 5000 }], 'cash', env()), /أكبر من المباع/);
  assert.throws(() => buildReturn({ ...inv, customer_id: null }, lines, [{ line: lines[0], qty: 1000 }], 'credit', env()), /نقدًا فقط/);
});

test('weighed line: several carton weights add up to one line at today\'s price, with an amount discount', () => {
  const tomato = { id: 't1', name: 'بندورة', unit: 'kg', sell_price: 400, cost_price: 280 };
  const line = makeLine(tomato, { avgCost: 280 });
  // 5 كراتين بندورة كل واحدة بوزنها، بسعر اليوم 10 شيكل للكيلو
  const l = weighedLine(line, { weights: [10200, 11000, 10500, 10600, 10500], price: 1000, discount: 0, stamp: 7 });
  assert.equal(l.qty, 52800);
  assert.equal(l.unit_price, 1000);
  assert.equal(lineTotal(l), 52800);
  assert.equal(l.key, 't1::7:custom'); // سعر مغيَّر: العروض لا تعيد تسعيره
  // السعر كما في البطاقة: المفتاح بلا ‎:custom
  assert.equal(weighedLine(line, { weights: [1500], stamp: 8 }).key, 't1::8');
  // زهرة 11.3 × 9 = 101.70 ← التاجر يترك الكسور: خصم 0.70 فالمبلغ 101
  const c = weighedLine(line, { weights: [11300], price: 900 });
  assert.equal(fractionOf(lineTotal(c)), 70);
  const c2 = weighedLine(line, { weights: [11300], price: 900, discount: fractionOf(lineTotal(c)) });
  assert.equal(lineTotal(c2), 10100);
  assert.equal(fractionOf(lineTotal(c2)), 0);
  // الخصم لا يتجاوز مبلغ السطر، والأوزان الفارغة تُهمل، ولا سطر بلا وزن
  assert.equal(weighedLine(line, { weights: [1000], price: 500, discount: 9999 }).discount, 500);
  assert.equal(weighedLine(line, { weights: [0, 2000, null] }).qty, 2000);
  assert.equal(weighedLine(line, { weights: [] }), null);
  assert.throws(() => weighedLine(line, { weights: [1000], price: -1 }));
  // فاتورة تاجر الخضار كما يكتبها بيده: كل صنف سطر، والإجمالي 1791
  const mk = (kg, price) => { const x = weighedLine(line, { weights: [kg], price }); return { ...x, discount: fractionOf(lineTotal(x)) }; };
  const inv = [mk(44600, 1000), mk(11300, 900), mk(11800, 700), mk(52800, 1000), mk(63400, 1000)];
  assert.equal(cartTotals(inv).total, 179100);
});

// ---------- الفاتورة اليدوية ----------
test('manual invoice: rows are read like a paper invoice book', async () => {
  const { readManualRow, manualTotal } = await import('../src/domain/manual.js');
  assert.deepEqual(readManualRow({ name: '', qty: '1', price: '' }), { empty: true });
  assert.deepEqual(readManualRow({ name: ' سكر   5 كيلو ', qty: '3', price: '12.5' }), { name: 'سكر 5 كيلو', qty: 3000, price: 1250, total: 3750 });
  // الكمية الفارغة = 1، والكسور للوزن والمتر
  assert.equal(readManualRow({ name: 'قماش', qty: '', price: '10' }).qty, 1000);
  assert.equal(readManualRow({ name: 'قماش', qty: '2.5', price: '10' }).total, 2500);
  // سعر بلا اسم = «مبيعات متنوعة»
  assert.equal(readManualRow({ name: '', qty: '1', price: '5' }).name, 'مبيعات متنوعة');
  assert.equal(readManualRow({ name: 'سكر', qty: '1', price: '' }).field, 'price');
  assert.equal(readManualRow({ name: 'سكر', qty: '1', price: '0' }).field, 'price');
  assert.equal(readManualRow({ name: 'سكر', qty: '0', price: '5' }).field, 'qty');
  assert.equal(readManualRow({ name: 'سكر', qty: 'x', price: '5' }).field, 'qty');
  // موظف لا يغيّر السعر: سعر الصنف ثابت مهما كُتب
  assert.equal(readManualRow({ name: 'سكر', qty: '2', price: '1' }, 'ILS', { fixedPrice: 700 }).total, 1400);
  const t = manualTotal([readManualRow({ name: 'أ', qty: '2', price: '3' }), { empty: true }, readManualRow({ name: 'ب', qty: '1', price: '' })]);
  assert.deepEqual(t, { total: 600, count: 1 });
});

test('manual invoice: typed names are remembered with their last price', async () => {
  const { rememberManual, suggestManual } = await import('../src/domain/manual.js');
  let mem = rememberManual([], [{ name: 'أسمنت', price: 2500 }, { name: 'رمل ناعم', price: 400 }]);
  assert.deepEqual(mem.map((m) => m.name), ['رمل ناعم', 'أسمنت']);
  // نفس الاسم بهمزة أخرى = نفس الصنف، بسعره الجديد وفي الأول
  mem = rememberManual(mem, [{ name: 'اسمنت', price: 2700 }, { name: 'مبيعات متنوعة', price: 100 }]);
  assert.deepEqual(mem, [{ name: 'اسمنت', price: 2700 }, { name: 'رمل ناعم', price: 400 }]);
  assert.equal(rememberManual(mem, [{ name: 'س', price: 1 }], 2).length, 2);
  assert.deepEqual(suggestManual(mem, 'أسم').map((m) => m.name), ['اسمنت']);
  assert.deepEqual(suggestManual(mem, 'ناعم').map((m) => m.name), ['رمل ناعم']);
  assert.deepEqual(suggestManual(mem, 'اسم', 4, ['أسمنت']), []);
  assert.deepEqual(suggestManual(mem, ''), []);
});

test('manual invoice: a typed line with a quantity sells without touching stock', async () => {
  const { makeCustomLine, cartTotals, buildSale } = await import('../src/domain/cart.js');
  const line = makeCustomLine({ name: 'أسمنت', amount: 2500, qty: 3000, key: 'k' });
  assert.equal(line.qty, 3000);
  assert.equal(line.product_id, null);
  assert.throws(() => makeCustomLine({ amount: 100, qty: 0, key: 'k' }));
  assert.equal(cartTotals([line]).total, 7500);
  let n = 0;
  const sale = buildSale({ lines: [line], payments: [{ kind: 'cash', amount: 7500 }] }, { newId: () => `id${++n}`, now: '2026-12-20T10:00:00.000Z', prefix: 'A', seq: 1 });
  assert.equal(sale.invoice.total, 7500);
  assert.equal(sale.lines[0].qty, 3000);
  assert.equal(sale.lines[0].total, 7500);
  assert.equal(sale.movements.length, 0);
});
