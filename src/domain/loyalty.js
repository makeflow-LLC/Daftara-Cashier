// نقاط الولاء (نقي): الزبون صاحب الحساب يجمع نقاطًا مع كل شراء ويصرفها خصمًا على فاتورة لاحقة.
// القاعدة في settings.loyalty للمحل (تتزامن بين الأجهزة): { on, spend, per, worth, min }
//   spend: كل كم يشتري (بأصغر وحدة للعملة) = نقطة واحدة.   per و worth: كل per نقطة = worth خصمًا.
//   min: أقل رصيد يُصرف منه (افتراضيًا per).
// الحركات في loyalty_entries (إضافة فقط): points موجبة أو سالبة، والرصيد مجموعها.
//   earn كسب من فاتورة | redeem صرف على فاتورة (amount = قيمة الخصم) | unearn سحب كسب (مرتجع أو إلغاء)
//   restore رد نقاط مصروفة (مرتجع أو إلغاء) | adjust تعديل يدوي من صاحب المحل
import { sum } from './money.js';
import { cartTotals } from './cart.js';
import { formatMoney } from './currency.js';

export const DEFAULT_RULES = Object.freeze({ spend: 1000, per: 100, worth: 500 });
export const MAX_NOTE = 120;

const posInt = (v) => Number.isSafeInteger(v) && v > 0;

/** رسالة خطأ في القاعدة أو null. */
export function rulesProblem(r) {
  if (!r || !posInt(r.spend)) return 'اكتب كم يشتري الزبون ليأخذ نقطة';
  if (!posInt(r.per)) return 'اكتب عدد النقاط التي تُصرف';
  if (!posInt(r.worth)) return 'اكتب قيمة الخصم مقابل النقاط';
  if (r.min !== undefined && r.min !== null && !posInt(r.min)) return 'أقل رصيد للصرف رقم صحيح';
  // حماية من خطأ كتابة: برنامج يرد للزبون أكثر من نصف ما اشترى
  if (cashbackBp(r) > 5000) return 'القاعدة ترد للزبون أكثر من نصف مشترياته — راجع الأرقام';
  return null;
}

/** القاعدة الفعّالة أو null (الميزة مطفأة، أو البرنامج لم يُشغَّل، أو قاعدته ناقصة). */
export function loyaltyRules(settings, featureOn = true) {
  const l = settings && settings.loyalty;
  if (!featureOn || !l || !l.on) return null;
  const r = { spend: l.spend, per: l.per, worth: l.worth, min: posInt(l.min) ? l.min : l.per };
  return rulesProblem(r) ? null : r;
}

/** كم يرجع للزبون من مشترياته بنقاط الأساس (50 = 0.5%). */
export function cashbackBp(r) {
  return Math.round((r.worth * 10000) / (r.per * r.spend));
}

/** نقاط تُكسب من فاتورة بهذا الإجمالي. */
export function earnFor(total, rules) {
  return rules && total > 0 ? Math.floor(total / rules.spend) : 0;
}
/** قيمة النقاط خصمًا (بأصغر وحدة للعملة). */
export function pointsValue(points, rules) {
  return rules && points > 0 ? Math.floor((points * rules.worth) / rules.per) : 0;
}
/** أكثر نقاط تُصرف على مبلغ: لا تزيد على الرصيد، ولا قيمتها على المبلغ. 0 إن كان الرصيد دون الحد. */
export function maxRedeem(balance, payable, rules) {
  if (!rules || balance < rules.min || payable <= 0) return 0;
  return Math.max(0, Math.min(balance, Math.floor((payable * rules.per) / rules.worth)));
}

export function balanceOf(entries) {
  return sum(entries, (e) => e.points || 0);
}

/** «5 نقاط»، «نقطة واحدة»، «120 نقطة». */
export function pointsText(n) {
  const a = Math.abs(n);
  const s = n < 0 ? '−' : '';
  if (a === 1) return `${s}نقطة واحدة`;
  if (a === 2) return `${s}نقطتان`;
  return `${s}${a.toLocaleString('en-US')} ${a >= 3 && a <= 10 ? 'نقاط' : 'نقطة'}`;
}

/**
 * السلة بعد صرف نقاط: خصم الفاتورة + قيمة النقاط خصمًا واحدًا بالمبلغ.
 * يرجع { totals, discount (ما يُرسل للحفظ), points (ما صُرف فعلًا), value }.
 */
export function redeemPlan(lines, discount, points, rules, tax = null) {
  const base = cartTotals(lines, discount, 0, tax);
  const p = rules && points > 0 ? Math.min(points, Math.floor(((base.subtotal - base.discount) * rules.per) / rules.worth)) : 0;
  if (p <= 0) return { totals: base, discount, points: 0, value: 0 };
  const value = pointsValue(p, rules);
  // نقاط قيمتها أقل من أصغر وحدة نقد لا تُصرف: لا تُحرق بلا خصم
  if (value <= 0) return { totals: base, discount, points: 0, value: 0 };
  const eff = { type: 'amount', value: base.discount + value };
  return { totals: cartTotals(lines, eff, 0, tax), discount: eff, points: p, value };
}

/** نقاط فاتورة بعد ما سُحب أو رُدّ منها: { earned, redeemed, value }. */
export function invoicePoints(entries, invoiceId) {
  const mine = entries.filter((e) => e.invoice_id === invoiceId);
  const of = (...types) => mine.filter((e) => types.includes(e.type));
  return {
    earned: sum(of('earn', 'unearn'), (e) => e.points),
    redeemed: 0 - sum(of('redeem', 'restore'), (e) => e.points),
    value: sum(of('redeem'), (e) => e.amount || 0) - sum(of('restore'), (e) => e.amount || 0),
  };
}

/** إلغاء فاتورة: ما كُسب منها يُسحب، وما صُرف عليها يرجع. */
export function voidEntries(entries, invoice) {
  const p = invoicePoints(entries, invoice.id);
  const out = [];
  if (p.earned > 0) out.push({ customer_id: invoice.customer_id, type: 'unearn', points: -p.earned, amount: 0, invoice_id: invoice.id, note: `إلغاء ${invoice.number}` });
  if (p.redeemed > 0) out.push({ customer_id: invoice.customer_id, type: 'restore', points: p.redeemed, amount: p.value, invoice_id: invoice.id, note: `إلغاء ${invoice.number}` });
  return out;
}

/**
 * مرتجع من فاتورة: بنسبة ما رُجع منها (returned = مجموع مرتجعاتها مع هذا) يُسحب من كسبها ويُرد من نقاطها المصروفة.
 * completes: رُجعت كلها ← يُسحب الكسب كله ويُرد المصروف كله.
 */
export function returnEntries(entries, original, returned, completes, number = null) {
  const mine = entries.filter((e) => e.invoice_id === original.id);
  const earn0 = sum(mine.filter((e) => e.type === 'earn'), (e) => e.points);
  const red0 = 0 - sum(mine.filter((e) => e.type === 'redeem'), (e) => e.points);
  const val0 = sum(mine.filter((e) => e.type === 'redeem'), (e) => e.amount || 0);
  const now = invoicePoints(entries, original.id);
  const total = original.total || 0;
  const part = (x) => (completes ? x : total > 0 ? Math.floor((x * Math.min(returned, total)) / total) : 0);
  const keep = earn0 - (completes ? earn0 : total > 0 ? Math.ceil((earn0 * Math.min(returned, total)) / total) : 0);
  const note = `مرتجع ${number || original.number}`;
  const out = [];
  const unearn = now.earned - keep;
  if (unearn > 0) out.push({ customer_id: original.customer_id, type: 'unearn', points: -unearn, amount: 0, invoice_id: original.id, note });
  const restore = part(red0) - (red0 - now.redeemed);
  if (restore > 0) out.push({ customer_id: original.customer_id, type: 'restore', points: restore, amount: Math.max(0, part(val0) - (val0 - now.value)), invoice_id: original.id, note });
  return out;
}

/** رسالة خطأ في تعديل يدوي أو null. */
export function adjustProblem(points, balance) {
  if (!Number.isSafeInteger(points) || points === 0) return 'اكتب عدد النقاط';
  if (balance + points < 0) return `رصيده ${pointsText(balance)} فقط`;
  return null;
}

const KIND = Object.freeze({
  earn: 'كسب من فاتورة', redeem: 'صرف على فاتورة', unearn: 'سُحبت', restore: 'رجعت له', adjust: 'تعديل يدوي',
});
/** سطر الحركة في كشف النقاط. */
export function entryLabel(e) {
  if (e.type === 'unearn' || e.type === 'restore') return e.note ? `${KIND[e.type]} — ${e.note}` : KIND[e.type];
  if (e.type === 'adjust') return e.note ? `${e.points > 0 ? 'هدية' : 'خصم نقاط'} — ${e.note}` : e.points > 0 ? 'نقاط هدية' : 'خصم نقاط';
  return KIND[e.type] || 'حركة';
}

/** أرصدة الزبائن: Map(customer_id → نقاط). */
export function balances(entries) {
  const m = new Map();
  for (const e of entries) m.set(e.customer_id, (m.get(e.customer_id) || 0) + (e.points || 0));
  return m;
}

/**
 * ملخص البرنامج: { holders, points, value (التزام المحل لو صُرفت كلها), earned, redeemed, redeemedValue, top }
 * from: بداية الفترة (ISO) لما كُسب وصُرف فيها. top: أعلى الزبائن رصيدًا [{ customer, points, value }].
 */
export function loyaltySummary(entries, customers, rules, { from = null, top = 20 } = {}) {
  const bal = balances(entries);
  const byId = new Map(customers.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const rows = [...bal.entries()].filter(([id, p]) => p > 0 && byId.has(id))
    .map(([id, p]) => ({ customer: byId.get(id), points: p, value: pointsValue(p, rules) }))
    .sort((a, b) => b.points - a.points);
  const inPeriod = from ? entries.filter((e) => e.created_at >= from) : entries;
  const net = (...types) => sum(inPeriod.filter((e) => types.includes(e.type)), (e) => e.points);
  return {
    holders: rows.length,
    points: sum(rows, (r) => r.points),
    value: sum(rows, (r) => r.value),
    earned: Math.max(0, net('earn', 'unearn')),
    redeemed: Math.max(0, -net('redeem', 'restore')),
    redeemedValue: Math.max(0, sum(inPeriod.filter((e) => e.type === 'redeem'), (e) => e.amount || 0) - sum(inPeriod.filter((e) => e.type === 'restore'), (e) => e.amount || 0)),
    top: rows.slice(0, top),
  };
}

/** القاعدة بكلام مفهوم: سطران. */
export function rulesText(r, currency = 'ILS') {
  const pct = cashbackBp(r) / 100;
  return [
    `كل ${formatMoney(r.spend, currency)} يشتريها الزبون = نقطة واحدة`,
    `كل ${pointsText(r.per)} = ${formatMoney(r.worth, currency)} خصمًا (يرجع له ${pct.toLocaleString('en-US', { maximumFractionDigits: 2 })}% من مشترياته)`,
  ];
}

/** سطور النقاط في الفاتورة (تحت الإجمالي): [{ label, value }]. */
export function receiptLines(p) {
  if (!p) return [];
  const out = [];
  if (p.redeemed > 0) out.push({ label: 'نقاط صُرفت في هذه الفاتورة', value: p.redeemed.toLocaleString('en-US') });
  if (p.earned > 0) out.push({ label: 'نقاط كسبتها', value: `+${p.earned.toLocaleString('en-US')}` });
  if (out.length || p.balance > 0) out.push({ label: 'رصيد نقاطك', value: p.balance.toLocaleString('en-US') });
  return out;
}

/** رسالة واتساب برصيد النقاط. */
export function balanceMessage({ shopName, customerName, points, rules, currency = 'ILS' }) {
  const v = pointsValue(points, rules);
  return [
    `مرحبًا ${customerName}،`,
    `رصيد نقاطك في ${shopName || 'محلنا'}: ${pointsText(points)}${v > 0 ? ` = ${formatMoney(v, currency)} خصمًا على مشترياتك` : ''}.`,
    points < rules.min ? `تصرفها حين تصل ${pointsText(rules.min)}.` : 'اطلب صرفها في زيارتك القادمة.',
  ].join('\n');
}
