// ميزان الكاش والتطبيق: العمولة، كم معك من كل مال، هل يكفي ما عليك، والربح بعد العمولة
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createSaleRepo } from '../src/features/sale/repo.js';
import { createExpenseRepo } from '../src/features/expenses/repo.js';
import { createCashRepo } from '../src/features/cash/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { createLiquidity } from '../src/core/liquidity.js';
import { createAgenda } from '../src/core/agenda.js';
import { createDues } from '../src/core/dues.js';
import { makeCustomLine } from '../src/domain/cart.js';
import { makeClock } from '../src/domain/merge.js';
import { agendaFor, dueOnDay, morningMessage } from '../src/domain/agenda.js';
import { balances, trialBalance } from '../src/domain/accounting.js';
import { addDays } from '../src/domain/dues.js';
import { localDay } from '../src/domain/offers.js';
import { categoryName, CONVERT_FEE } from '../src/domain/expenses.js';
import { uuid } from '../src/core/ids.js';
import {
  liquidityConfig, rateProblem, feeFrom, netFrom, grossFrom, rateText, bpText, rateAge, coverage, obligations, undatedApp, planTotals,
  shortageText, liquidityItem, realProfit, thinMargins, conversionProblem, whenText, POCKET,
} from '../src/domain/liquidity.js';

const T0 = '2026-12-20T08:00:00.000Z';
const raw = (x = {}) => ({ liquidity: { side: 'cash', bp: 500, at: T0, app: { amount: 210000, at: T0 }, cash: { amount: 900000, at: T0 }, ...x } });
const cfg = (x) => liquidityConfig(raw(x));
const DAY = '2026-12-22'; // الثلاثاء

test('config: nothing until the rate and both counts are written; off means off', () => {
  assert.equal(liquidityConfig({}), null);
  assert.equal(liquidityConfig(null), null);
  assert.equal(liquidityConfig({ liquidity: { side: 'cash', bp: 500, at: T0, app: { amount: 1, at: T0 } } }), null);
  assert.equal(cfg({ on: false }), null);
  assert.equal(cfg({ bp: 9000 }), null);
  assert.deepEqual(cfg({ accepts: { a: 'app', b: 'x', c: 'cash' } }).accepts, { a: 'app', c: 'cash' });
  assert.ok(rateProblem({ bp: null }) && rateProblem({ bp: -1 }) && rateProblem({ bp: 5001 }));
  assert.equal(rateProblem({ bp: 0 }), null);
});

test('commission works one way only, and the money needed for an exact amount is the least that covers it', () => {
  const c = cfg();
  assert.equal(feeFrom('cash', 10000, c), 500);
  assert.equal(netFrom('cash', 10000, c), 9500);
  assert.equal(feeFrom('app', 10000, c), 0);
  assert.equal(grossFrom('app', 9500, c), 9500);
  for (const bp of [0, 1, 37, 250, 300, 500, 775, 1000, 2300, 4000, 5000]) {
    const x = cfg({ bp });
    for (const net of [1, 2, 3, 99, 100, 101, 9500, 123457, 390000, 98765432]) {
      const g = grossFrom('cash', net, x);
      assert.ok(netFrom('cash', g, x) >= net, `${bp} ${net}: covers`);
      assert.ok(g === 1 || netFrom('cash', g - 1, x) < net, `${bp} ${net}: least`);
    }
  }
  assert.equal(rateText(c), 'كل 100 كاش = 95 في التطبيق');
  assert.equal(rateText(cfg({ side: 'app', bp: 750 })), 'كل 100 في التطبيق = 92.5 كاش');
  assert.equal(rateText(cfg({ bp: 0 })), 'الكاش والتطبيق بالقيمة نفسها');
  assert.equal(bpText(250), '2.5%');
  assert.equal(rateAge(c, Date.parse(T0) + 8.5 * 86400000), 8);
});

const owe = (name, amount, days, pay = 'any') => ({ key: name, kind: 'supplier', name, amount, days, date: addDays(DAY, days), pay });
const enough = { cash: 900000, app: 210000 };

test('the promised case: 6,000 by app on Thursday with only 2,100 there', () => {
  const [r] = coverage([owe('أبو خالد', 600000, 2, 'app')], enough, cfg()).rows;
  assert.equal(r.state, 'convert');
  assert.equal(r.had, 210000);
  assert.equal(r.gap, 390000);
  assert.equal(r.convert, 410526);
  assert.equal(r.convert - r.cost, 390000);
  const t = shortageText(r);
  assert.match(t.title, /3,900/);
  assert.match(t.sub, /عليك .*6,000.* لـ أبو خالد بالتطبيق يوم الخميس، ومعك .*2,100.* فقط/);
  assert.match(t.sub, /حوّل .*4,105\.26.* من الكاش/);
});

test('coverage: flexible traders are paid with the cheaper money, dearer money is kept for who takes nothing else', () => {
  const items = [owe('أ', 300000, 1), owe('ب', 200000, 3, 'app')];
  const a = coverage(items, enough, cfg());
  assert.deepEqual(a.rows.map((r) => r.state), ['ok', 'ok']);
  assert.deepEqual(a.left, { cash: 600000, app: 10000 });
  const b = coverage(items, enough, cfg({ side: 'app' })); // هنا التطبيق هو الأرخص: يُدفع منه أولًا
  assert.equal(b.left.app, 0);
  assert.equal(b.rows[1].state, 'convert');
  assert.equal(b.rows[1].cost, 0); // الكاش إلى التطبيق بلا عمولة في هذا الاتجاه
});

test('coverage: not enough even after converting everything; negative balances count as nothing', () => {
  const [r] = coverage([owe('أ', 600000, 0, 'app')], { cash: 100000, app: 50000 }, cfg()).rows;
  assert.equal(r.state, 'short');
  assert.equal(r.convert, 100000);
  assert.equal(r.short, 600000 - 50000 - 95000);
  assert.match(shortageText(r).sub, /كل ما في يدك بقي عليك .*4,550/);
  const [n] = coverage([owe('أ', 1000, 0, 'app')], { cash: -5, app: -900 }, cfg()).rows;
  assert.deepEqual([n.had, n.convert, n.short, n.state], [0, 0, 1000, 'short']);
  assert.match(shortageText(n).sub, /ولا كاش عندك/);
  const [any] = coverage([owe('أ', 1000, -3)], { cash: 300, app: 200 }, cfg()).rows;
  assert.equal(any.short, 500);
  assert.match(shortageText(any).sub, /\(متأخر 3 أيام\)/);
  const [c] = coverage([owe('أ', 50000, 1, 'cash')], { cash: 0, app: 100000 }, cfg({ side: 'app', bp: 1000 })).rows;
  assert.match(shortageText(c).title, /الكاش لا يكفي/);
  assert.equal(c.convert, 55556);
});

test('coverage never spends money twice', () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 400; i++) {
    const have = { cash: rnd(500000), app: rnd(500000) };
    const c = cfg({ side: rnd(2) ? 'cash' : 'app', bp: rnd(1500) });
    const items = Array.from({ length: 1 + rnd(6) }, (_, k) => owe(`t${k}`, 1 + rnd(300000), k, ['any', 'app', 'cash'][rnd(3)]));
    const { rows, left } = coverage(items, have, c);
    const paid = rows.reduce((a, r) => a + r.amount - r.short, 0);
    const cost = rows.reduce((a, r) => a + r.cost, 0);
    const spare = have.cash + have.app - paid - cost - left.cash - left.app; // أغورة تقريب على الأكثر لكل تحويل
    assert.ok(left.cash >= 0 && left.app >= 0 && spare >= 0 && spare <= rows.length, `run ${i}: ${spare}`);
    for (const r of rows) assert.ok(r.short >= 0 && r.convert >= 0 && (r.state === 'short') === (r.short > 0));
  }
});

test('obligations: dated traders, my cheques and salaries in order; undated app-only traders are listed apart', () => {
  const suppliers = [{ id: 's1', name: 'أبو خالد', balance: 600000 }, { id: 's2', name: 'النور', balance: 40000 }, { id: 's3', name: 'بعيد', balance: 5 }, { id: 's4', name: 'مسدَّد', balance: 0 }];
  const supplierDues = { s1: { date: addDays(DAY, 2) }, s3: { date: addDays(DAY, 60) }, s4: { date: DAY } };
  const cheques = [
    { id: 'c1', direction: 'out', status: 'pending', amount: 7000, due_date: addDays(DAY, 1), party_name: 'سامي' },
    { id: 'c2', direction: 'in', status: 'pending', amount: 9000, due_date: DAY },
    { id: 'c3', direction: 'out', status: 'cleared', amount: 9000, due_date: DAY },
  ];
  const payroll = { employees: [{ id: 'e1', name: 'رامي', salary: 150000, payDay: 22, since: '2026-12-01' }], expenses: [] };
  const accepts = { s1: 'app', s2: 'app' };
  const list = obligations({ suppliers, supplierDues, cheques, payroll, accepts, today: DAY });
  assert.deepEqual(list.map((x) => [x.kind, x.name, x.days, x.pay]), [['salary', 'رامي', 0, 'any'], ['cheque', 'سامي', 1, 'app'], ['supplier', 'أبو خالد', 2, 'app']]);
  assert.deepEqual(undatedApp({ suppliers, supplierDues, accepts }).map((s) => s.id), ['s2']);
  const totals = planTotals(coverage(list, enough, cfg({ accepts })).rows);
  assert.equal(totals.app.convert, grossFrom('cash', 397000, cfg()));
  assert.equal(totals.short, 0);
});

test('the reminder: a week ahead at home, two days ahead in the morning notification, silent when the money is enough', () => {
  const src = { suppliers: [{ id: 's1', name: 'أبو خالد', balance: 600000 }], supplierDues: { s1: { date: addDays(DAY, 6) } }, liquidity: { cfg: cfg({ accepts: { s1: 'app' } }), have: enough } };
  const [first] = agendaFor(src, DAY);
  assert.equal(first.kind, 'liquidity');
  assert.equal(first.tone, 'warn');
  assert.equal(first.route, '/liquidity');
  assert.equal(first.days, 4);
  assert.equal(dueOnDay(agendaFor(src, addDays(DAY, 3))).length, 0);
  const morning = morningMessage(dueOnDay(agendaFor(src, addDays(DAY, 4))));
  assert.match(morning.title, /رصيد التطبيق لا يكفي/);
  assert.equal(morning.route, '/liquidity');
  assert.equal(agendaFor(src, addDays(DAY, 4))[0].tone, 'danger');
  assert.equal(liquidityItem({ ...src, liquidity: { ...src.liquidity, have: { cash: 0, app: 600000 } } }, DAY), null);
  assert.equal(liquidityItem({ ...src, liquidity: null }, DAY), null);
  assert.equal(liquidityItem({ ...src, supplierDues: { s1: { date: addDays(DAY, 9) } } }, DAY), null);
  assert.equal(whenText(DAY, 0), 'اليوم');
  assert.equal(whenText(addDays(DAY, 9), 9), 'بعد 9 أيام');
});

test('real profit: the example of 100 cash with 8 profit leaves 3; money already spent or converted is not charged again', () => {
  const inn = (delta, side = 'cash') => ({ at: T0, side, delta });
  assert.deepEqual(realProfit(800, [inn(10000)], cfg()), { profit: 800, left: 10000, side: 'cash', cost: 500, real: 300 });
  assert.equal(realProfit(800, [inn(10000, 'app')], cfg()).real, 800);
  assert.equal(realProfit(800, [inn(10000), inn(-6000)], cfg()).cost, 200);
  assert.equal(realProfit(800, [inn(10000), inn(-16000)], cfg()).cost, 0);
  assert.equal(realProfit(800, [inn(10000, 'app')], cfg({ side: 'app' })).real, 300);
});

test('thin margins: what earns less than the commission, worst first', () => {
  const p = (name, sell_price, avg_cost) => ({ name, sell_price, avg_cost });
  const list = thinMargins([p('سجائر', 2500, 2400), p('سكر', 400, 390), p('زيت', 2600, 1900), p('بلا تكلفة', 100, 0), p('خاسر', 100, 120), p('حدّ', 10000, 9500)], cfg());
  assert.deepEqual(list.map((x) => [x.product.name, x.left]), [['سكر', -10], ['سجائر', -25]]);
  assert.deepEqual(thinMargins([p('سكر', 400, 390)], cfg({ bp: 0 })), []);
});

// ---------- على قاعدة بيانات حقيقية ----------
let n = 0;
async function shop({ staff = null } = {}) {
  const db = createDb(Dexie, `liq-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const kept = new Map();
  const meta = { get: async (k, d = null) => (kept.has(k) ? structuredClone(kept.get(k)) : d), set: async (k, v) => { kept.set(k, structuredClone(v)); } };
  const app = { db, store, ctx, meta, shop: { settings: {}, base_currency: 'ILS' }, staff, user: null, can: () => true, feature: () => true };
  const getSettings = () => app.shop.settings;
  app.updateShopSettings = async (patch) => { app.shop.settings = { ...app.shop.settings, ...patch }; };
  const cashM = await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0, active: true });
  const bank = await store.put('payment_methods', { name: 'بنك', kind: 'transfer', sort: 1, active: true });
  app.inventory = createInventoryRepo(deps); app.customers = createCustomerRepo(deps);
  app.sales = createSaleRepo(deps); app.expenses = createExpenseRepo(deps); app.cash = createCashRepo({ ...deps, getSettings });
  app.accounting = createAccountingRepo({ ...deps, getSettings, saveSettings: app.updateShopSettings, inventory: app.inventory, customers: app.customers });
  app.installments = { list: async () => [] }; app.orders = { list: async () => [] }; app.supply = { list: async () => [] };
  app.payroll = { allowed: () => true, employees: () => [] };
  app.liquidity = createLiquidity(app, { clock }); app.agenda = createAgenda(app); app.dues = createDues(app);
  const sell = (amount, m) => app.sales.checkout({ lines: [makeCustomLine({ name: 'بضاعة', amount, key: uuid() })], payments: [{ kind: m.kind, method_id: m.id, amount }] });
  return { app, cashM, bank, sell };
}

test('what is in hand follows sales, payments, expenses and transfers after the count', async () => {
  const { app, cashM, bank, sell } = await shop();
  await sell(99900, cashM); // قبل العدّ: داخل في ما عُدّ
  assert.equal(await app.liquidity.have(), null);
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 210000, cash: 900000 });
  assert.deepEqual(await app.liquidity.have(), { cash: 900000, app: 210000 });
  await sell(10000, cashM); await sell(7000, bank);
  assert.deepEqual(await app.liquidity.have(), { cash: 910000, app: 217000 });
  const s = await app.inventory.saveSupplier({ name: 'أبو خالد', opening: 600000 });
  await app.inventory.paySupplier(s.id, 20000, { method: bank });
  await app.expenses.save({ category: 'rent', amount: 5000, method: null }); // من خارج الصندوق: من كاش صاحب المحل
  await app.expenses.save({ category: 'internet', amount: 3000, method: bank });
  assert.deepEqual(await app.liquidity.have(), { cash: 905000, app: 194000 });
  // إغلاق الدرج يسلّم النقد لصاحبه: الكاش ما زال معه، والفرق لا يغيّر ما عدّه
  await app.cash.close(50000);
  assert.deepEqual(await app.liquidity.have(), { cash: 905000, app: 194000 });
  // العدّ من جديد يبدأ من الرقم الجديد، والسعر يبقى
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 200000, cash: 900000 });
  assert.deepEqual(await app.liquidity.have(), { cash: 900000, app: 200000 });

  await app.dues.set(s.id, addDays(localDay(), 3));
  await app.liquidity.setAccepts(s.id, 'app');
  assert.equal(app.liquidity.accepts(s.id), 'app');
  const plan = await app.liquidity.plan();
  assert.deepEqual(plan.rows.map((r) => [r.name, r.state, r.gap]), [['أبو خالد', 'convert', 380000]]);
  assert.equal((await app.agenda.on(localDay(), { stock: false }))[0].kind, 'liquidity');
  await app.liquidity.setAccepts(s.id, 'any');
  assert.deepEqual(app.shop.settings.liquidity.accepts, {});
  assert.equal((await app.liquidity.plan()).rows[0].state, 'ok');
});

test('recording a conversion: both sides move, the commission is an expense, the books stay balanced, undo returns all', async () => {
  const { app, cashM, bank, sell } = await shop();
  await sell(500000, cashM);
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 0, cash: 1000000 });
  const [drawer] = await app.accounting.moneyChoices();
  const toBank = (await app.accounting.moneyChoices()).find((m) => m.id === bank.id);
  const book = async () => { const b = await app.accounting.books(); assert.ok(trialBalance(b.entries, b.chart).balanced); return balances(b.entries); };
  const drawerNow = async () => (await app.cash.summary()).expectedCash;

  const ids = await app.accounting.saveConversion({ from: drawer, to: toBank, gave: 100000, got: 95000 });
  assert.deepEqual(await app.liquidity.have(), { cash: 900000, app: 95000 });
  assert.equal(await drawerNow(), 400000);
  let b = await book();
  assert.equal(b.get(`method:${bank.id}`), 95000);
  assert.equal(b.get(`exp:${CONVERT_FEE}`), 5000);
  assert.equal(categoryName(CONVERT_FEE), 'عمولة تحويل');
  for (const id of ids) await app.accounting.voidVoucher(id);
  assert.deepEqual(await app.liquidity.have(), { cash: 1000000, app: 0 });
  assert.equal(await drawerNow(), 500000);

  // كاش عند صاحب المحل: الدرج لا يتغير، وفي الدفاتر دخل المال من صاحب المحل
  const pocket = await app.accounting.saveConversion({ from: POCKET, to: toBank, gave: 200000, got: 190000 });
  assert.deepEqual(await app.liquidity.have(), { cash: 800000, app: 190000 });
  assert.equal(await drawerNow(), 500000);
  b = await book();
  assert.equal(b.get(`method:${bank.id}`), 190000);
  assert.equal(b.get('owner'), -200000);
  assert.equal(b.get(`exp:${CONVERT_FEE}`), 10000);

  // العكس: سحب رصيد كاشًا، ثم تحويل وصل فيه أكثر مما خرج
  await app.accounting.saveConversion({ from: toBank, to: POCKET, gave: 50000, got: 48000 });
  assert.deepEqual(await app.liquidity.have(), { cash: 848000, app: 140000 });
  await app.accounting.saveConversion({ from: toBank, to: POCKET, gave: 10000, got: 11000 });
  assert.deepEqual(await app.liquidity.have(), { cash: 859000, app: 130000 });
  await app.accounting.saveConversion({ from: drawer, to: toBank, gave: 10000, got: 10300 });
  assert.deepEqual(await app.liquidity.have(), { cash: 849000, app: 140300 });
  b = await book();
  assert.equal(b.get('other_income'), -1300);
  assert.equal(b.get('suspense') || 0, 0);
  assert.equal(pocket.length, 2);

  await assert.rejects(app.accounting.saveConversion({ from: drawer, to: POCKET, gave: 100, got: 95 }));
  await assert.rejects(app.accounting.saveConversion({ from: drawer, to: toBank, gave: 100000, got: 9500 }), /كبير/);
  assert.ok(conversionProblem({ gave: 0, got: 5 }) && conversionProblem({ gave: 5, got: 0 }));
});

test('a trader paid with cash kept outside the drawer: the drawer count is unchanged, cash in hand goes down', async () => {
  const { app, cashM, sell } = await shop();
  await sell(30000, cashM);
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 0, cash: 1000000 });
  const s = await app.inventory.saveSupplier({ name: 'النور', opening: 400000 });
  const state = async () => {
    app.accounting.invalidate();
    const b = await app.accounting.books(); const bal = balances(b.entries);
    assert.ok(trialBalance(b.entries, b.chart).balanced);
    assert.equal((await app.cash.summary()).expectedCash, 30000);
    assert.equal(bal.get('drawer'), 30000);
    return { cash: (await app.liquidity.have()).cash, ap: -(bal.get('ap') || 0) + 0, entry: (await app.inventory.supplier(s.id)).entries.find((e) => e.type === 'payment' && !e.cancelled) };
  };
  const paid = await app.inventory.paySupplier(s.id, 400000, { method: POCKET });
  let st = await state();
  assert.deepEqual([st.cash, st.ap], [600000, 0]);
  // حذف الدفعة، ثم التراجع عن الحذف، ثم تعديل المبلغ: الدرج لا يتغير في أي منها
  const undo = await app.inventory.voidSupplierEntry(paid);
  st = await state();
  assert.deepEqual([st.cash, st.ap], [1000000, 400000]);
  await app.inventory.voidSupplierEntry(undo);
  st = await state();
  assert.deepEqual([st.cash, st.ap], [600000, 0]);
  await app.inventory.editSupplierEntry(st.entry, 250000);
  st = await state();
  assert.deepEqual([st.cash, st.ap], [750000, 150000]);
});

test('voiding a sale paid by a wallet with a fee gives back what really came in, even if it was sold before the count', async () => {
  const { app, bank, sell } = await shop();
  const wallet = await app.store.put('payment_methods', { name: 'محفظة', kind: 'transfer', fee_bp: 150, sort: 2, active: true });
  const inv = (await app.sales.checkout({ lines: [makeCustomLine({ name: 'بضاعة', amount: 100000, key: uuid() })], payments: [{ kind: 'transfer', method_id: wallet.id, amount: 100000, fee_bp: 150 }] })).invoice;
  const fee = (await app.db.payments.toArray())[0].fee;
  assert.ok(fee > 0);
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 500000, cash: 0 });
  await sell(1000, bank);
  await app.sales.voidInvoice(inv.id);
  assert.deepEqual(await app.liquidity.have(), { cash: 0, app: 501000 - (100000 - fee) });
});

test('the running total equals a fresh sum after every sale, void, late payment and recount', async () => {
  const { app, cashM, bank, sell } = await shop();
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 100000, cash: 100000 });
  const cfg0 = () => app.liquidity.config();
  const check = async (what) => {
    const c = cfg0(); const want = { cash: c.cash.amount, app: c.app.amount };
    for (const f of await app.accounting.flows(c.app.at)) if (f.at > c.app.at) want[f.side] += f.delta;
    assert.deepEqual(await app.liquidity.have(), want, what);
  };
  await check('empty');
  const sales = [];
  for (let i = 1; i <= 6; i++) { sales.push(await sell(1000 * i, i % 2 ? cashM : bank)); await check(`sale ${i}`); }
  await app.sales.voidInvoice(sales[3].invoice.id); await check('void');
  // دفعة وصلت بالمزامنة بتاريخ أقدم من آخر ما جُمع
  const [, second] = await app.db.payments.orderBy('created_at').toArray();
  await app.db.payments.add({ ...second, id: uuid(), invoice_id: uuid(), amount: 777, created_at: second.created_at });
  await check('late');
  await sell(500, cashM); await check('after late');
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 5, cash: 6 });
  assert.deepEqual(await app.liquidity.have(), { cash: 6, app: 5 });
  await sell(100, bank); await check('recount');
});

test('only the owner sees it', async () => {
  const { app } = await shop();
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 0, cash: 0 });
  app.staff = { enabled: true }; app.user = { id: 'x', owner: false };
  assert.equal(app.liquidity.config(), null);
  assert.equal(await app.liquidity.source(), null);
  assert.equal(await app.liquidity.plan(), null);
  app.user = { owner: true };
  assert.ok(app.liquidity.config());
  await app.liquidity.stop();
  assert.equal(app.liquidity.config(), null);
  assert.equal(app.liquidity.last().bp, 500); // يبقى ما كُتب إن أعاد تشغيله
  await assert.rejects(app.liquidity.setup({ side: 'cash', bp: null }), /نسبة/);
});
