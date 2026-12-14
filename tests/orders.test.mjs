// دفتر الطلبيات: الطلبية وعربونها وتسليمها بفاتورة — والدرج والدفاتر صحيحة في كل خطوة.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { createOrderRepo } from '../src/features/orders/repo.js';
import { makeClock } from '../src/domain/merge.js';
import { balances, trialBalance, balanceSheet, incomeStatement } from '../src/domain/accounting.js';
import {
  cleanOrder, orderProblem, orderPaid, orderDue, orderDueText, filterOrders, orderCounts, ordersDue, orderDoc, orderReadyText,
  orderCart, orderPrior, orderActions,
} from '../src/domain/orders.js';
import { invoiceText, receiptModel } from '../src/domain/invoice.js';
import { formatInvoiceNumber } from '../src/domain/numbering.js';
import { resolveFeatures } from '../src/domain/features.js';
import { TABLE } from '../src/sync/tables.js';
import { uuid } from '../src/core/ids.js';

let n = 0;
async function setup() {
  const db = createDb(Dexie, `orders-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const settings = {};
  const getSettings = () => settings;
  const cash = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const bank = await store.put('payment_methods', { name: 'بنك فلسطين', kind: 'transfer', sort: 1 });
  await store.put('payment_methods', { name: 'آجل (دين)', kind: 'credit', sort: 2 });
  const inventory = createInventoryRepo(deps);
  const customers = createCustomerRepo(deps);
  return {
    db, store, cash, bank, customers, sales: createSaleRepo(deps), orders: createOrderRepo(deps),
    drawer: createCashRepo({ ...deps, getSettings }),
    accounting: createAccountingRepo({ ...deps, getSettings, saveSettings: async (p) => Object.assign(settings, p), inventory, customers }),
  };
}
const bal = (b, key) => balances(b.entries).get(key) || 0;
function assertBalanced(b) {
  for (const e of b.entries) assert.equal(e.lines.reduce((a, l) => a + l.debit, 0), e.lines.reduce((a, l) => a + l.credit, 0), `entry ${e.memo} is not balanced`);
  assert.ok(trialBalance(b.entries, b.chart).balanced, 'trial balance');
  assert.ok(balanceSheet(b.entries, b.chart).balanced, 'balance sheet');
  assert.equal(bal(b, 'suspense'), 0, 'nothing in suspense');
}
const books = async (t) => { t.accounting.invalidate(); const b = await t.accounting.books(); assertBalanced(b); return b; };
const base = { customer_name: 'أم علي', phone: '0599 123456', title: 'كروت شخصية 1000', details: 'ورق 350 غم\nوجهان', due_date: '2026-12-20', total: 10000 };
/** التسليم كما تفعله شاشة البيع: سلة الطلبية، العربون دفعات سابقة، والباقي بالطريقة المختارة. */
async function deliver(t, id, method = t.cash, { lines = null } = {}) {
  const c = await t.orders.cartFor(id);
  const prior = await t.orders.prior(id);
  const use = lines || c.lines;
  const total = use.reduce((a, l) => a + l.unit_price, 0);
  const paid = prior.reduce((a, p) => a + p.amount, 0);
  const payments = [...prior.map((p) => ({ ...p, fee_bp: 0 })), ...(total > paid ? [{ method_id: method.id, kind: method.kind, amount: total - paid }] : [])];
  return t.sales.checkout({
    lines: use, payments, customerId: c.customer ? c.customer.id : null, note: c.customer ? null : c.name, contact: c.contact,
    inTx: (w, r) => t.orders.settle(w, id, r.invoice),
  });
}

test('order fields are cleaned and checked', () => {
  const o = cleanOrder({ customer_name: '  أم   علي ', phone: '٠٥٩٩-123456', title: ' كروت ', details: 'سطر\r\n\n\n\nآخر ', due_date: '2026-13-40', delivery: 'x', channel: 'tiktok', total: 500, address: ' الرمال ' });
  assert.deepEqual(o, { customer_id: null, customer_name: 'أم علي', phone: '0599-123456', address: 'الرمال', channel: 'shop', title: 'كروت', details: 'سطر\n\nآخر', due_date: null, delivery: 'pickup', total: 500, note: null });
  assert.equal(orderProblem(o), null);
  assert.equal(orderProblem({ ...o, customer_name: null }), 'اكتب اسم الزبون');
  assert.equal(orderProblem({ ...o, title: null, details: null }), 'اكتب ما الطلبية');
  assert.equal(orderProblem(o, 600), 'العربون أكثر من السعر');
  assert.equal(orderProblem({ ...o, total: 0 }, 600), null, 'price not agreed yet: a deposit is still fine');
  assert.equal(orderProblem({ ...o, delivery: 'delivery', address: null }), 'اكتب عنوان التوصيل');
  assert.equal(formatInvoiceNumber('A', 'order', 7), 'A-D0007');
  assert.ok(TABLE.orders && TABLE.orders.mode === 'lww');
  assert.equal(resolveFeatures('other').orders, true);
  assert.equal(resolveFeatures('grocery').orders, false);
  assert.equal(resolveFeatures('grocery', { orders: true }).orders, true);
});

test('due dates, tabs, search and the home alerts', () => {
  const today = '2026-12-14';
  const mk = (id, status, due, extra = {}) => ({ id, number: `A-D000${id}`, status, due_date: due, customer_name: 'زبون', created_at: `2026-12-0${id}T10:00:00Z`, ...extra });
  const list = [mk(1, 'new', '2026-12-10'), mk(2, 'working', '2026-12-14', { customer_name: 'أحمد', phone: '0599-111 222' }), mk(3, 'ready', '2026-12-15', { title: 'بنر محل' }), mk(4, 'new', '2026-12-30'), mk(5, 'delivered', '2026-12-01'), mk(6, 'cancelled', null), mk(7, 'new', null), { ...mk(8, 'new', '2026-12-14'), deleted: true }];
  assert.deepEqual(orderDue(list[0], today), { days: -4, state: 'late' });
  assert.equal(orderDueText(list[0], today), 'متأخرة 4 أيام');
  assert.equal(orderDueText(list[1], today), 'التسليم اليوم');
  assert.equal(orderDue(list[4], today), null);
  assert.deepEqual(filterOrders(list, { tab: 'open' }).map((o) => o.id), [1, 2, 3, 4, 7]);
  assert.deepEqual(filterOrders(list, { tab: 'ready' }).map((o) => o.id), [3]);
  assert.deepEqual(filterOrders(list, { tab: 'delivered' }).map((o) => o.id), [5]);
  assert.deepEqual(filterOrders(list, { tab: 'open', query: '599111' }).map((o) => o.id), [2]);
  assert.deepEqual(filterOrders(list, { tab: 'open', query: 'بنر' }).map((o) => o.id), [3]);
  assert.deepEqual(filterOrders(list, { tab: 'open', query: '4' }).map((o) => o.id), [4]);
  assert.deepEqual(orderCounts(list, today), { open: 5, ready: 1, late: 1, today: 1 });
  assert.deepEqual(ordersDue(list, today).map((x) => x.order.id), [1, 2, 3]);
  assert.ok(!orderActions(list[4]).length && orderActions(list[5]).includes('reopen') && orderActions(list[2]).includes('deliver'));
});

test('customer card, WhatsApp text and the cart for delivery', () => {
  const o = { id: 'o1', number: 'A-D0007', status: 'new', created_at: '2026-12-14T08:00:00Z', ...cleanOrder({ ...base, delivery: 'delivery', address: 'الرمال، شارع الشهداء' }) };
  const doc = orderDoc(o, { name: 'مكتبة المبدع', phone: '0599' }, { paid: 3000 });
  assert.equal(doc.title, 'طلبية');
  assert.equal(doc.party, 'الزبون: أم علي');
  assert.deepEqual(doc.contact.map((c) => c.value), ['0599 123456', 'الرمال، شارع الشهداء']);
  assert.deepEqual(doc.rows.map((r) => [r.name, !!r.plain]), [['كروت شخصية 1000', false], ['ورق 350 غم', true], ['وجهان', true]]);
  assert.deepEqual(doc.totals.map((t) => [t.label, t.value]), [['السعر', '100.00 ₪'], ['المدفوع (عربون)', '30.00 ₪'], ['الباقي عند الاستلام', '70.00 ₪'], ['موعد التسليم', '20/12/2026'], ['الاستلام', 'توصيل']]);
  const text = invoiceText(doc);
  assert.ok(text.includes('طلبية A-D0007') && text.includes('\nورق 350 غم\n') && !text.includes(' = '), 'detail rows have no price maths');
  assert.ok(!/cost|profit|ربح|تكلفة/.test(JSON.stringify(doc)));
  assert.equal(orderReadyText({ shopName: 'مكتبة المبدع', order: o, paid: 3000 }), 'مرحبًا أم علي،\nطلبيتك (كروت شخصية 1000) رقم A-D0007 جاهزة وسنوصلها لك.\nالباقي: 70.00 ₪\nمكتبة المبدع');
  const cart = orderCart(o);
  assert.equal(cart.lines.length, 1);
  assert.deepEqual([cart.lines[0].name, cart.lines[0].unit_price, cart.lines[0].product_id], ['كروت شخصية 1000', 10000, null]);
  assert.deepEqual(cart.contact, { phone: '0599 123456', address: 'الرمال، شارع الشهداء' });
  assert.deepEqual(orderCart({ ...o, total: 0 }).lines, []);
  assert.deepEqual(orderPrior([{ account: 'c', amount: 300 }, { account: 'b', amount: 200 }, { account: 'drawer', amount: 5 }], [{ id: 'c', kind: 'cash' }, { id: 'b', kind: 'transfer' }]),
    [{ method_id: 'c', kind: 'cash', amount: 300 }, { method_id: 'b', kind: 'transfer', amount: 200 }, { method_id: 'c', kind: 'cash', amount: 5 }]);
  // سند أُلغي لا يُحسب، وسند لم يصل الجهاز يُحسب بما حُفظ في الطلبية
  const paid = orderPaid({ deposits: [{ voucher_id: 'v1', amount: 300, dir: 'in', account: 'c' }, { voucher_id: 'v2', amount: 200, dir: 'in', account: 'b' }, { voucher_id: 'v3', amount: 100, dir: 'in', account: 'c' }] },
    new Map([['v1', { amount: 300, account: 'c', status: 'final' }], ['v2', { amount: 200, account: 'b', status: 'void' }]]));
  assert.deepEqual(paid, { paid: 400, parts: [{ account: 'c', amount: 400 }] });
});

test('a deposit is money in the drawer against a liability — not a sale', async () => {
  const t = await setup();
  const { order, voucher } = await t.orders.save(base, { deposit: { amount: 3000, account: t.cash.id } });
  assert.equal(order.number, 'A-D0001');
  assert.equal(order.status, 'new');
  assert.deepEqual([voucher.type, voucher.contra, voucher.amount, voucher.party_name, voucher.note], ['receipt', 'deposits', 3000, 'أم علي', 'عربون طلبية A-D0001']);
  assert.equal(voucher.number, 'A-V0001');
  let b = await books(t);
  assert.equal(bal(b, 'drawer'), 3000);
  assert.equal(bal(b, 'deposits'), -3000);
  assert.equal(bal(b, 'sales'), 0);
  assert.equal(incomeStatement(b.entries, b.chart).net, 0, 'no profit until delivery');
  assert.equal((await t.drawer.summary()).expectedCash, 3000);
  assert.equal(await t.db.invoices.count(), 0);
  assert.equal(b.chart.info('deposits').type, 'liability');
  assert.equal(t.accounting.contraName('receipt', 'deposits'), 'عربون طلبية');
  // دفعة ثانية بالتحويل
  await t.orders.addDeposit(order.id, { amount: 2000, account: t.bank.id });
  await assert.rejects(t.orders.addDeposit(order.id, { amount: 5001, account: t.cash.id }), /أكثر من الباقي/);
  const o = await t.orders.get(order.id);
  assert.equal(o.paid, 5000);
  assert.deepEqual(o.parts, [{ account: t.cash.id, amount: 3000 }, { account: t.bank.id, amount: 2000 }]);
  b = await books(t);
  assert.equal(bal(b, `method:${t.bank.id}`), 2000);
  assert.equal(bal(b, 'deposits'), -5000);
  // سند العربون أُلغي من شاشة السندات: المدفوع ينقص وحده
  await t.accounting.voidVoucher(voucher.id);
  assert.equal((await t.orders.get(order.id)).paid, 2000);
  assert.deepEqual((await t.orders.list()).map((x) => [x.number, x.paid]), [['A-D0001', 2000]]);
  // تعديل الطلبية وحالتها
  await t.orders.save({ ...base, id: order.id, total: 12000, title: 'كروت 2000' });
  await t.orders.setStatus(order.id, 'ready');
  const e = await t.orders.get(order.id);
  assert.deepEqual([e.total, e.title, e.status, e.number, e.paid], [12000, 'كروت 2000', 'ready', 'A-D0001', 2000]);
  await assert.rejects(t.orders.save({ customer_name: '', title: 'x' }), /اسم الزبون/);
  await assert.rejects(t.orders.save(base, { deposit: { amount: 100, account: null } }), /كيف دُفع/);
});

test('delivery: one sale invoice, the deposit counted by its own method, the customer pays the rest', async () => {
  const t = await setup();
  const { order } = await t.orders.save({ ...base, delivery: 'delivery', address: 'الرمال' }, { deposit: { amount: 3000, account: t.cash.id } });
  await t.orders.addDeposit(order.id, { amount: 2000, account: t.bank.id });
  assert.deepEqual(await t.orders.prior(order.id), [{ method_id: t.cash.id, kind: 'cash', amount: 3000 }, { method_id: t.bank.id, kind: 'transfer', amount: 2000 }]);
  const r = await deliver(t, order.id);
  const inv = await t.db.invoices.get(r.invoice.id);
  assert.deepEqual([inv.number, inv.total, inv.paid, inv.note, inv.contact_phone, inv.contact_address], ['A-0001', 10000, 10000, 'أم علي', '0599 123456', 'الرمال']);
  const o = await t.orders.get(order.id);
  assert.deepEqual([o.status, o.invoice_id, o.paid, o.invoice.number], ['delivered', inv.id, 0, 'A-0001']);
  const b = await books(t);
  assert.equal(bal(b, 'deposits'), 0, 'the liability is cleared');
  assert.equal(bal(b, 'sales'), -10000);
  assert.equal(bal(b, 'drawer'), 8000, 'cash: 30 deposit + 50 at delivery');
  assert.equal(bal(b, `method:${t.bank.id}`), 2000);
  assert.equal((await t.drawer.summary()).expectedCash, 8000);
  // الفاتورة تعرض ما دُفع بطرقه
  const pays = await t.db.payments.where('invoice_id').equals(inv.id).toArray();
  const model = receiptModel({ invoice: inv, lines: await t.db.invoice_lines.where('invoice_id').equals(inv.id).toArray(), payments: pays, methodNames: new Map([[t.cash.id, 'نقدًا'], [t.bank.id, 'بنك فلسطين']]) });
  assert.deepEqual(model.rows.map((x) => [x.name, x.total]), [['كروت شخصية 1000', '100.00 ₪']]);
  assert.equal(pays.reduce((a, p) => a + p.amount, 0), 10000);
  assert.ok(pays.some((p) => p.method_id === t.bank.id && p.amount === 2000));
  // لا تُسلَّم مرتين: البيع الثاني يُلغى كله
  await assert.rejects(t.sales.checkout({ lines: orderCart(order).lines, payments: [{ kind: 'cash', method_id: t.cash.id, amount: 10000 }], inTx: (w, x) => t.orders.settle(w, order.id, x.invoice) }), /لم تعد جارية/);
  assert.equal(await t.db.invoices.count(), 1);
  assert.equal((await t.db.meta.get('seq:sale')).value, 1, 'no invoice number consumed');
  assert.equal(await t.orders.cartFor(order.id), null);
  await assert.rejects(t.orders.addDeposit(order.id, { amount: 100, account: t.cash.id }), /أُغلقت/);
  // فاتورة التسليم أُلغيت: المال كله خرج، والطلبية تعود جاهزة بلا عربون
  await t.sales.voidInvoice(inv.id);
  const b2 = await books(t);
  assert.equal(bal(b2, 'sales'), 0);
  assert.equal(bal(b2, 'deposits'), 0);
  await t.orders.reopen(order.id);
  assert.deepEqual([(await t.orders.get(order.id)).status, (await t.orders.get(order.id)).paid], ['ready', 0]);
});

test('delivery of a fully paid order, of one sold on credit, and with a changed price', async () => {
  const t = await setup();
  // مدفوعة كاملة سلفًا
  const a = (await t.orders.save(base, { deposit: { amount: 10000, account: t.bank.id } })).order;
  await deliver(t, a.id);
  let b = await books(t);
  assert.equal(bal(b, 'deposits'), 0);
  assert.equal(bal(b, `method:${t.bank.id}`), 10000);
  assert.equal(bal(b, 'drawer'), 0);
  // زبون له حساب: الباقي آجل على حسابه
  const cu = await t.customers.create({ name: 'مدرسة النور', phone: '0599000111' });
  const c = (await t.orders.save({ ...base, customer_id: cu.id, customer_name: cu.name }, { deposit: { amount: 4000, account: t.cash.id } })).order;
  const cart = await t.orders.cartFor(c.id);
  assert.equal(cart.customer.id, cu.id);
  const prior = await t.orders.prior(c.id);
  await t.sales.checkout({ lines: cart.lines, customerId: cu.id, payments: [...prior, { kind: 'credit', amount: 6000 }], inTx: (w, r) => t.orders.settle(w, c.id, r.invoice) });
  b = await books(t);
  assert.equal(bal(b, 'ar'), 6000);
  assert.equal(bal(b, 'drawer'), 4000);
  assert.equal(bal(b, 'deposits'), 0);
  assert.equal((await t.customers.list()).find((x) => x.id === cu.id).balance, 6000);
  // بلا عربون وبسعر غُيّر في السلة
  const d = (await t.orders.save({ ...base, total: 0 })).order;
  assert.deepEqual(await t.orders.prior(d.id), []);
  const line = orderCart({ ...d, total: 2500 }).lines;
  await deliver(t, d.id, t.cash, { lines: line });
  b = await books(t);
  assert.equal(bal(b, 'drawer'), 6500);
  assert.equal(bal(b, 'sales'), -22500);
  assert.deepEqual((await t.orders.list()).map((x) => x.status), ['delivered', 'delivered', 'delivered']);
});

test('cancelling: the deposit goes back to the customer or stays as income', async () => {
  const t = await setup();
  const a = (await t.orders.save(base, { deposit: { amount: 4000, account: t.cash.id } })).order;
  await t.orders.cancel(a.id, { refund: true });
  let b = await books(t);
  assert.deepEqual([bal(b, 'drawer'), bal(b, 'deposits'), bal(b, 'other_income')], [0, 0, 0]);
  assert.equal((await t.drawer.summary()).expectedCash, 0);
  assert.deepEqual([(await t.orders.get(a.id)).status, (await t.orders.get(a.id)).paid], ['cancelled', 0]);
  await assert.rejects(t.orders.cancel(a.id), /لا يمكن إلغاء/);
  await t.orders.reopen(a.id);
  assert.equal((await t.orders.get(a.id)).status, 'new');
  const k = (await t.orders.save(base, { deposit: { amount: 2500, account: t.bank.id } })).order;
  await t.orders.cancel(k.id, { refund: false });
  b = await books(t);
  assert.deepEqual([bal(b, `method:${t.bank.id}`), bal(b, 'deposits'), bal(b, 'other_income')], [2500, 0, -2500]);
  assert.equal((await t.orders.get(k.id)).paid, 0);
  // بلا عربون: إلغاء بلا سندات
  const z = (await t.orders.save(base)).order;
  const before = await t.db.vouchers.count();
  await t.orders.cancel(z.id);
  assert.equal(await t.db.vouchers.count(), before);
});
