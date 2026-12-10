import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRENCIES, formatMoney, parseRate, convertToBase, dueInCurrency, productInBase, shopCurrencies, setShopCurrencies,
  cleanCurrency, customCode, rateText,
} from '../src/domain/currency.js';
import { makeLine, buildSale } from '../src/domain/cart.js';
import { receiptModel } from '../src/domain/invoice.js';
import { sessionSummary, closingText } from '../src/domain/cash.js';
import { orderCart } from '../src/domain/raff.js';

const USD = parseRate('3.65');
const JOD = parseRate('5.15');
let n = 0;
const env = (extra = {}) => ({ newId: () => `id${++n}`, now: '2026-12-10T10:00:00.000Z', prefix: 'A', seq: 1, currency: 'ILS', ...extra });

test('a product priced in dollars is sold in shekels at the exchange rate (was sold as 10 ₪ for 10 $)', () => {
  const cover = { id: 'p1', name: 'كفر', unit: 'piece', currency: 'USD', sell_price: 1000, cost_price: 600 };
  const r = productInBase(cover, { base: 'ILS', rates: { USD } });
  assert.equal(r.product.sell_price, 3650);
  assert.equal(r.product.cost_price, 2190);
  assert.equal(r.product.currency, 'ILS');
  assert.equal(r.product.price_currency, 'USD');
  const line = makeLine(r.product);
  assert.equal(line.unit_price, 3650);
  assert.equal(line.unit_cost, 2190);
  // عبوة بسعرها الخاص تُحوَّل أيضًا
  const pack = { id: 'u1', name: 'كرتونة', factor: 10000, sell_price: 9000 };
  assert.equal(productInBase(cover, { rates: { USD }, pack }).pack.sell_price, 32850);
  // بلا سعر صرف: رسالة لا بيع بسعر خاطئ
  assert.match(productInBase(cover, { rates: {} }).error, /سعر صرفه/);
  assert.match(productInBase(cover, { rates: { USD: null } }).error, /الدولار|دولار/);
  // صنف بالشيكل كما هو
  const milk = { id: 'p2', name: 'حليب', sell_price: 500 };
  assert.equal(productInBase(milk, { rates: { USD } }).product, milk);
  assert.equal(productInBase({ ...milk, currency: 'ILS' }, {}).product.sell_price, 500);
});

test('raff orders: cost of a dollar-priced product in shekels, price from the order', () => {
  const p = { id: 'p1', name: 'شاحن', unit: 'piece', currency: 'USD', sell_price: 1000, cost_price: 500 };
  const cart = orderCart({ id: 'o', number: 1, items: [{ ref: 'p1', name: 'شاحن', qty: 1, price: 36.5 }] }, { productById: new Map([['p1', p]]), rates: { USD } });
  assert.equal(cart.lines[0].unit_price, 3650);
  assert.equal(cart.lines[0].unit_cost, 1825);
});

test('due in another currency rounds up so it always covers the total', () => {
  assert.equal(dueInCurrency(15000, 'USD', USD), 4110); // 150 ₪ = 41.0958… $ → 41.10 $
  assert.ok(convertToBase(4110, 'USD', USD) >= 15000);
  assert.equal(dueInCurrency(15000, 'ILS', 1), 15000);
  assert.equal(dueInCurrency(1000, 'JOD', JOD), 1942); // 10 ₪ = 1.9417… د.أ → 1.942
  for (const total of [1, 99, 101, 3650, 12345, 99999]) {
    for (const [code, rate] of [['USD', USD], ['JOD', JOD], ['USD', parseRate('3.7123')]]) {
      const d = dueInCurrency(total, code, rate);
      assert.ok(convertToBase(d, code, rate) >= total, `${total} ${code}`);
    }
  }
  assert.equal(rateText(USD), '3.65');
});

test('shop currencies: dollar and dinar by default, presets and own currencies, hidden ones still readable', () => {
  assert.deepEqual(shopCurrencies(undefined).active.map((c) => c.code), ['USD', 'JOD']);
  assert.deepEqual(shopCurrencies({ currencies: [] }).active, []);
  const settings = { currencies: [
    { code: 'USD', off: false }, { code: 'EUR', symbol: '€', name: 'يورو', minor: 2 }, { code: 'JOD', off: true },
    { code: 'X01', name: 'ريال يمني', symbol: 'ر.ي', minor: 0 }, { code: 'ILS' }, { code: 'bad' }, { code: 'X01', name: 'مكرر', symbol: 'م', minor: 2 },
  ] };
  const s = shopCurrencies(settings);
  assert.deepEqual(s.active.map((c) => c.code), ['USD', 'EUR', 'X01']);
  assert.deepEqual(s.all.map((c) => c.code), ['USD', 'EUR', 'JOD', 'X01']);
  assert.equal(s.all.find((c) => c.code === 'USD').symbol, '$');
  assert.equal(CURRENCIES.X01, undefined);
  setShopCurrencies(settings);
  assert.equal(formatMoney(1500, 'X01'), '1,500 ر.ي');
  assert.equal(formatMoney(1250, 'EUR'), '12.50 €');
  setShopCurrencies({});
  assert.equal(CURRENCIES.X01, undefined);
  assert.equal(formatMoney(1500, 'X01'), '15.00 X01'); // لم تعد معرّفة: تُعرض برمزها لا تتعطل
  assert.equal(cleanCurrency({ code: 'x02', name: ' ليرة ', symbol: 'ل', minor: 2 }).code, 'X02');
  assert.equal(cleanCurrency({ code: 'X02', name: '', symbol: 'ل', minor: 2 }), null);
  assert.equal(cleanCurrency({ code: 'X02', name: 'ل', symbol: 'ل', minor: 5 }), null);
  assert.equal(customCode([{ code: 'X01' }]), 'X02');
});

test('paying in dollars: shekel total, dollars received, change in shekels — on the invoice and in the drawer', () => {
  // 150 ₪، الزبون دفع 50 $ نقدًا بسعر 3.65 = 182.50 ₪ ← الباقي 32.50 ₪
  const lines = [makeLine({ id: 'p1', name: 'سماعة', unit: 'piece', sell_price: 15000, cost_price: 9000 })];
  const pay = { method_id: 'cash', kind: 'cash', amount: convertToBase(5000, 'USD', USD), fee_bp: 0, currency: 'USD', amount_currency: 5000, rate: USD };
  const r = buildSale({ lines, payments: [pay] }, env());
  assert.equal(r.invoice.total, 15000);
  assert.equal(r.invoice.paid, 15000);
  assert.equal(r.payments.length, 1);
  assert.equal(r.payments[0].amount, 15000);      // ما بقي في الدرج بقيمته
  assert.equal(r.payments[0].currency, 'USD');
  assert.equal(r.payments[0].amount_currency, 5000);
  assert.equal(r.payments[0].rate, USD);

  const model = receiptModel({ invoice: r.invoice, lines: r.lines, payments: r.payments, methodNames: new Map([['cash', 'نقدًا']]) });
  const t = Object.fromEntries(model.totals.map((x) => [x.label, x.value]));
  assert.equal(t['نقدًا (دولار)'], '50.00 $');
  assert.equal(t['بسعر صرف 3.65'], '182.50 ₪');
  assert.equal(t['الباقي للزبون'], '32.50 ₪');

  // الدرج: 50 $ وقيمتها 182.50، والباقي المردود خرج من الشيكل
  const s = sessionSummary({ opening: 10000, payments: r.payments, baseCurrency: 'ILS' });
  assert.equal(s.expectedCash, 25000);
  assert.deepEqual(s.foreign.map((x) => [x.code, x.amount, x.base]), [['USD', 5000, 18250]]);
  assert.equal(s.expectedBaseCash, 25000 - 18250); // 100 أول اليوم − 32.50 باقٍ
  const text = closingText({ shopName: 'م', session: { opened_at: env().now, closed_at: env().now, counted_cash: 25000 }, summary: s });
  assert.match(text, /منها بالعملات: 50\.00 \$/);
  // دفعات بالشيكل فقط: لا عملات
  assert.deepEqual(sessionSummary({ payments: [{ method_kind: 'cash', direction: 'in', amount: 500, currency: 'ILS' }] }).foreign, []);
});

test('split: part in dinars by transfer, the rest in shekels', () => {
  const lines = [makeLine({ id: 'p1', name: 'شاشة', unit: 'piece', sell_price: 20000, cost_price: 0 })];
  const jod = { method_id: 'bank', kind: 'transfer', amount: convertToBase(20000, 'JOD', JOD), fee_bp: 0, currency: 'JOD', amount_currency: 20000, rate: JOD };
  const ils = { method_id: 'cash', kind: 'cash', amount: 20000 - jod.amount, fee_bp: 0, currency: 'ILS' };
  const r = buildSale({ lines, payments: [jod, ils] }, env());
  assert.deepEqual(r.payments.map((p) => [p.currency, p.amount, p.amount_currency]), [['JOD', 10300, 20000], ['ILS', 9700, null]]);
});
