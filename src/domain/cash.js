// إغلاق الصندوق (نقي): المتوقع في الدرج = نقد أول اليوم + النقد الداخل − النقد الخارج، ومقارنته بالمعدود فعلًا.
// وباقي طرق الدفع (تحويل، محافظ، آجل) تُعرض مجاميعها للمراجعة.
import { sum } from './money.js';
import { formatMoney, convertToBase, currencyOrCode } from './currency.js';
import { dateTimeText } from './invoice.js';

/**
 * payments: دفعات الفترة. methodNames: Map(id → اسم).
 * expenses: مجموع المصاريف التي دُفعت نقدًا من الدرج في الفترة (domain/expenses.js).
 * يرجع { opening, cashIn, cashOut, expenses, extraIn, extraOut, expectedCash, methods: [{ key, name, kind, total }], credit }.
 */
export function sessionSummary({ opening = 0, payments = [], methodNames = new Map(), expenses = 0, extraIn = 0, extraOut = 0, baseCurrency = 'ILS' }) {
  const cash = payments.filter((p) => p.method_kind === 'cash');
  const cashIn = sum(cash.filter((p) => p.direction === 'in'), (p) => p.amount);
  const cashOut = sum(cash.filter((p) => p.direction === 'out'), (p) => p.amount);
  const by = new Map();
  for (const p of payments) {
    if (p.method_kind !== 'transfer') continue;
    const key = p.method_id || 'transfer';
    const row = by.get(key) || { key, name: methodNames.get(p.method_id) || 'تحويل', kind: 'transfer', total: 0 };
    row.total += p.direction === 'in' ? p.amount : -p.amount;
    by.set(key, row);
  }
  const credit = sum(payments.filter((p) => p.method_kind === 'credit' && p.direction === 'in'), (p) => p.amount);
  // نقد بعملات أخرى: الدولار في الدرج دولار. يُعرض كم منه، وقيمته بسعر صرفه (داخلة في المتوقع)،
  // والباقي الذي رُدّ للزبون بالعملة الأساسية خرج من نقدها (المتوقع بها وحدها = المتوقع − قيمة العملات).
  const fx = new Map();
  for (const p of cash) {
    if (!p.currency || !Number.isSafeInteger(p.amount_currency) || !Number.isSafeInteger(p.rate) || p.rate <= 0) continue;
    if (p.currency === baseCurrency) continue;
    const row = fx.get(p.currency) || { code: p.currency, name: currencyOrCode(p.currency).name, amount: 0, base: 0 };
    const sign = p.direction === 'in' ? 1 : -1;
    row.amount += sign * p.amount_currency;
    row.base += sign * convertToBase(p.amount_currency, p.currency, p.rate, baseCurrency);
    fx.set(p.currency, row);
  }
  const foreign = [...fx.values()].filter((r) => r.amount);
  // extraIn / extraOut: ما دخل الدرج وخرج منه بالسندات والتحويلات بين الصناديق والشيكات (domain/accounting.js)
  const expectedCash = opening + cashIn - cashOut - expenses + extraIn - extraOut;
  return { opening, cashIn, cashOut, expenses, extraIn, extraOut, expectedCash, methods: [...by.values()], credit,
    foreign, expectedBaseCash: expectedCash - sum(foreign, (r) => r.base) };
}

/** نتيجة العدّ: الفرق موجب = زيادة، سالب = عجز. */
export function closingResult(expectedCash, counted) {
  const difference = counted - expectedCash;
  return { difference, state: difference === 0 ? 'match' : difference > 0 ? 'over' : 'short' };
}

export const STATE_LABEL = Object.freeze({ match: 'الصندوق مطابق', over: 'زيادة في الصندوق', short: 'عجز في الصندوق' });

/** ملخص الإغلاق نصًا (يرسله الكاشير لصاحب المحل على واتساب). */
export function closingText({ shopName, session, summary, currency = 'ILS' }) {
  const m = (v) => formatMoney(v, currency);
  const r = closingResult(summary.expectedCash, session.counted_cash);
  const out = [`*إغلاق صندوق ${shopName}*`, `من ${dateTimeText(session.opened_at)} إلى ${dateTimeText(session.closed_at)}`,
    `نقد أول اليوم: ${m(summary.opening)}`, `دخل نقدًا: ${m(summary.cashIn)}`, `خرج نقدًا: ${m(summary.cashOut)}`,
    ...(summary.expenses ? [`مصاريف من الدرج: ${m(summary.expenses)}`] : []),
    ...(summary.extraIn ? [`سندات قبض وتحويلات إلى الدرج: ${m(summary.extraIn)}`] : []),
    ...(summary.extraOut ? [`سندات صرف وتحويلات من الدرج: ${m(summary.extraOut)}`] : []),
    `المتوقع في الدرج: ${m(summary.expectedCash)}`,
    ...((summary.foreign || []).length ? [`منها بالعملات: ${summary.foreign.map((r) => `${formatMoney(r.amount, r.code)} (= ${m(r.base)})`).join('، ')}`, `والباقي بالـ${currencyOrCode(currency).name}: ${m(summary.expectedBaseCash)}`] : []),
    `المعدود فعلًا: ${m(session.counted_cash)}`,
    `*${STATE_LABEL[r.state]}${r.difference ? `: ${m(Math.abs(r.difference))}` : ''}*`];
  for (const x of summary.methods) out.push(`${x.name}: ${m(x.total)}`);
  if (summary.credit) out.push(`بيع آجل: ${m(summary.credit)}`);
  return out.join('\n');
}
