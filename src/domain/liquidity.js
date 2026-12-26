// ميزان الكاش والتطبيق (نقي): الشيكل في اليد والشيكل في تطبيق البنك ليسا مالًا واحدًا. تحويل أحدهما إلى الآخر بعمولة،
// وبعض التجار لا يقبلون إلا أحدهما. من هنا: كم معك من كلٍّ منهما، هل يكفي ما عليك في موعده وبالمال الذي يقبله صاحبه،
// كم تحوّل قبل الموعد وكم يكلّفك، وكم يبقى من ربحك بعد العمولة.
// settings.liquidity للمحل: { side: 'cash'|'app' (المال الذي ينقص حين تحوّله), bp (العمولة، 100 = 1%), at (متى كُتبت),
//   app: { amount, at }, cash: { amount, at } (ما عدّه صاحب المحل ومتى), accepts: { [supplierId]: 'app'|'cash' } }
// لصاحب المحل وحده: لا تظهر العمولة لزبون ولا تغيّر سعر بيع، والدفاتر والتقارير لا تتغير بها.
import { percentOf, sum, divRound, formatDecimal } from './money.js';
import { formatMoney } from './currency.js';
import { addDays, dueStatus, dueText, isDay, supplierDues } from './dues.js';
import { chequesDue, returnedDue } from './cheques.js';
import { payrollDue } from './expenses.js';
import { DRAWER, liveVoucher } from './accounting.js';

export const MAX_BP = 5000;        // عمولة فوق 50% خطأ في الكتابة
export const RATE_STALE_DAYS = 7;  // السعر يتغيّر: بعد أسبوع نسأل «ما زال كذلك؟»
export const PLAN_DAYS = 30;       // مواعيد الشاشة
export const WARN_DAYS = 7;        // مواعيد التنبيه في الرئيسية
export const LEAD_DAYS = 2;        // التحويل يحتاج وقتًا: التنبيه الذي يصل والتطبيق مغلق يبدأ قبل الموعد بيومين
export const ACCEPTS = Object.freeze({ any: 'كاش أو تطبيق', app: 'تطبيق فقط', cash: 'كاش فقط' });
const OTHER = { cash: 'app', app: 'cash' };
// كاش سلّمه الدرج لصاحب المحل فصار معه: في الدفاتر حسابه «جاري صاحب المحل»، وهنا ما زال من كاش المحل.
export const POCKET = Object.freeze({ id: 'pocket', name: 'كاش عندي (خارج الدرج)', kind: 'cash', drawer: false, box: false, pocket: true, side: 'cash' });
/** علامة في سطور سند مقابله صاحب المحل: كم دخل كاشه (موجب) أو خرج منه. لا تقرؤها الدفاتر (سطورها للقيد اليدوي فقط). */
export const pocketLines = (delta) => [{ account: POCKET.id, debit: Math.max(0, delta), credit: Math.max(0, -delta) }];
/** «بالكاش» / «بالتطبيق» */
export const byText = (side) => (side === 'app' ? 'بالتطبيق' : 'بالكاش');
/** كيف يُدفع هذا الموعد: شيكك يُصرف من حسابك في البنك. */
export const howText = (r) => (r.kind === 'cheque' && r.pay === 'app' ? 'من البنك' : r.pay === 'any' ? 'كاش أو تطبيق' : byText(r.pay));

const amountOf = (v) => (v && Number.isSafeInteger(v.amount) && v.at ? { amount: v.amount, at: v.at } : null);

/** إعداد الميزان بعد التنظيف، أو null إن لم يُشغَّل بعد (أو أُوقف). */
export function liquidityConfig(settings) {
  const s = settings && settings.liquidity;
  if (!s || s.on === false || rateProblem(s)) return null;
  const app = amountOf(s.app), cash = amountOf(s.cash);
  if (!app || !cash) return null;
  const accepts = {};
  for (const [id, v] of Object.entries(s.accepts || {})) if (v === 'app' || v === 'cash') accepts[id] = v;
  return { side: s.side === 'app' ? 'app' : 'cash', bp: s.bp, at: s.at || app.at, app, cash, accepts };
}

/** رسالة خطأ أو null. */
export function rateProblem({ bp }) {
  if (!Number.isSafeInteger(bp) || bp < 0) return 'اكتب العمولة نسبة مئوية، مثل 5';
  if (bp > MAX_BP) return 'العمولة كبيرة جدًا — تأكد من الرقم';
  return null;
}

// ---------- العمولة ----------
/** عمولة تحويل مبلغ من side إلى المال الآخر. التحويل بالاتجاه المعاكس بلا عمولة. */
export const feeFrom = (side, amount, cfg) => (side === cfg.side && amount > 0 ? percentOf(amount, cfg.bp) : 0);
/** ما يصل من تحويل مبلغ. */
export const netFrom = (side, amount, cfg) => amount - feeFrom(side, amount, cfg);
/** أقل ما تدفعه من side ليصلك net كاملًا في المال الآخر. */
export function grossFrom(side, net, cfg) {
  if (net <= 0) return 0;
  if (side !== cfg.side || !cfg.bp) return net;
  let g = divRound(net * 10000, 10000 - cfg.bp);
  while (netFrom(side, g, cfg) < net) g += 1;
  while (g > 1 && netFrom(side, g - 1, cfg) >= net) g -= 1;
  return g;
}
export const bpText = (bp) => `${formatDecimal(bp, 2, { trim: true })}%`;
/** «كل 100 كاش = 95 في التطبيق» */
export function rateText({ side, bp }) {
  if (!bp) return 'الكاش والتطبيق بالقيمة نفسها';
  const left = formatDecimal(10000 - bp, 2, { trim: true });
  return side === 'app' ? `كل 100 في التطبيق = ${left} كاش` : `كل 100 كاش = ${left} في التطبيق`;
}
/** عمر السعر المكتوب بالأيام. */
export const rateAge = (cfg, now) => Math.max(0, Math.floor((now - Date.parse(cfg.at)) / 86400000));

// ---------- كم معك من كل مال ----------
/**
 * كل ما دخل المحل وخرج منه مالًا، وفي أي المالين: [{ at, side, delta, source }].
 * الكاش: الدرج والصناديق النقدية وما عند صاحب المحل (ومنه مصروف «من خارج الصندوق»). التطبيق: البنك والمحافظ وطرق التحويل. بداية اليوم وتسليم الدرج لصاحب المحل ليسا
 * حركة هنا: الكاش ما زال معه. ولا فرق الإغلاق: أكثره فكّة تُركت في الدرج أو مبلغ أخذه صاحب المحل ولم يكتبه، وهو معه.
 */
export function moneyFlows({ payments = [], expenses = [], vouchers = [], cheques = [] }, chart) {
  const out = [];
  const sideOf = (key) => {
    if (key === DRAWER || key === POCKET.id) return 'cash';
    if (key === 'bank_other') return 'app';
    const kind = chart.info(key).money;
    return kind ? (kind === 'cash' ? 'cash' : 'app') : null;
  };
  const add = (at, key, delta, source) => { const side = key ? sideOf(key) : null; if (side && delta && at) out.push({ at, side, delta, source }); };
  const feeOf = new Map(); // رسوم طريقة الدفع تعود مع إلغاء الفاتورة، كما في الدفاتر
  const feeKey = (p) => `${p.invoice_id}|${p.method_id}`;
  for (const p of payments) if (p.fee && p.invoice_id && p.direction === 'in' && !p.deleted) feeOf.set(feeKey(p), (feeOf.get(feeKey(p)) || 0) + p.fee);
  for (const p of payments) {
    if (p.deleted || p.method_kind === 'credit') continue;
    let fee = p.fee || 0;
    if (p.invoice_id && p.direction === 'out' && feeOf.get(feeKey(p))) { fee = Math.min(feeOf.get(feeKey(p)), p.amount); feeOf.set(feeKey(p), feeOf.get(feeKey(p)) - fee); }
    const v = p.amount - fee;
    add(p.created_at, p.method_kind === 'cash' ? DRAWER : chart.money(p.method_id), p.direction === 'in' ? v : -v, 'payment');
  }
  for (const x of expenses) if (!x.deleted) add(x.spent_at || x.created_at, chart.money(x.method_id, POCKET.id), -x.amount, 'expense');
  for (const v of vouchers) {
    if (!liveVoucher(v)) continue;
    const at = v.voucher_at || v.created_at;
    if (v.type === 'journal') { for (const l of Array.isArray(v.lines) ? v.lines : []) add(at, l.account, (l.debit || 0) - (l.credit || 0), 'journal'); continue; }
    if (v.type === 'transfer') { add(at, chart.money(v.account), -v.amount, 'transfer'); add(at, chart.money(v.to_account), v.amount, 'transfer'); continue; }
    add(at, chart.money(v.account), v.type === 'receipt' ? v.amount : -v.amount, 'voucher');
    for (const l of Array.isArray(v.lines) ? v.lines : []) if (l.account === POCKET.id) add(at, POCKET.id, (l.debit || 0) - (l.credit || 0), 'pocket');
  }
  for (const c of cheques) {
    if (c.deleted || c.status !== 'cleared') continue;
    add(c.status_at || c.updated_at, chart.money(c.account || DRAWER), c.direction === 'in' ? c.amount : -c.amount, 'cheque');
  }
  return out;
}

/** مجموع الداخل والخارج لكل مال: { cash: { in, out }, app: { in, out } }. */
export function flowTotals(flows) {
  const t = { cash: { in: 0, out: 0 }, app: { in: 0, out: 0 } };
  for (const f of flows) { if (f.delta > 0) t[f.side].in += f.delta; else t[f.side].out -= f.delta; }
  return t;
}

/** ما معك الآن: ما عددته + ما دخل وخرج بعد العدّ. { cash, app } (قد يكون سالبًا: مال خرج ولم يُعدّ). */
export function moneyNow(cfg, flows) {
  const out = { cash: cfg.cash.amount, app: cfg.app.amount };
  for (const f of flows) if (f.at > cfg[f.side].at) out[f.side] += f.delta;
  return out;
}

// ---------- هل يكفي ما عليك؟ ----------
/**
 * ما عليك حتى days يومًا، الأقرب أولًا: دفعات التجار بمواعيدها، شيكاتك التي لم تُصرف (تُسحب من البنك)، والرواتب.
 * [{ key, kind, id, name, amount, date, days, pay: 'app'|'cash'|'any', route }]
 */
export function obligations({ suppliers = [], supplierDues: dues = {}, cheques = [], returned = [], payroll = null, accepts = {}, today, days = PLAN_DAYS }) {
  const out = [];
  for (const d of supplierDues(suppliers, dues, today, { soonDays: days })) {
    out.push({ key: `supplier:${d.supplier.id}`, kind: 'supplier', id: d.supplier.id, name: d.supplier.name, amount: d.supplier.balance, date: d.date, days: d.days, pay: accepts[d.supplier.id] || 'any', route: `/suppliers/view?id=${d.supplier.id}` });
  }
  for (const x of chequesDue(cheques.filter((c) => c.direction === 'out'), today, days)) {
    out.push({ key: `cheque:${x.cheque.id}`, kind: 'cheque', id: x.cheque.id, name: x.cheque.party_name || x.cheque.number || '', amount: x.cheque.amount, date: x.cheque.due_date, days: x.days, pay: 'app', route: '/accounting/cheques?dir=out' });
  }
  // أقساط شيك رجع. تاجر له موعد دفع: رصيده كله محسوب أعلاه، ومنه هذا الشيك
  const counted = new Set(out.filter((x) => x.kind === 'supplier').map((x) => x.id));
  for (const x of returnedDue(returned, today, days)) {
    if (counted.has(x.cheque.party_id)) continue;
    out.push({ key: `chequepay:${x.cheque.id}`, kind: 'cheque', id: x.cheque.id, name: x.cheque.party_name || x.cheque.number || '', amount: x.amount, date: x.date, days: x.days, pay: accepts[x.cheque.party_id] || 'any', route: '/accounting/cheques?dir=out&show=returned' });
  }
  if (payroll && payroll.employees?.length) {
    for (const s of payrollDue(payroll.employees, payroll.expenses || [], today, { soonDays: days })) {
      out.push({ key: `salary:${s.employee.id}:${s.period}`, kind: 'salary', id: s.employee.id, name: s.employee.name, amount: s.remaining, date: s.dueDate, days: s.days, pay: 'any', route: '/payroll' });
    }
  }
  return out.sort((a, b) => a.days - b.days || b.amount - a.amount);
}

/** تجار لا يقبلون إلا التطبيق وعليك لهم بلا موعد: لا يدخلون الحساب حتى يُكتب موعدهم. */
export function undatedApp({ suppliers = [], supplierDues: dues = {}, accepts = {} }) {
  return suppliers.filter((s) => s.balance > 0 && accepts[s.id] === 'app' && !(dues && dues[s.id] && isDay(dues[s.id].date)));
}

/**
 * يمرّ على ما عليك بترتيب مواعيده ويخصمه مما معك. لكل دفعة:
 *   had: ما كان معك من مالها حين جاء دورها، gap: ما ينقصه، convert: كم تحوّل من المال الآخر، cost: عمولته،
 *   short: ما ينقص حتى بعد تحويل كل ما معك، from: المال الذي تحوّل منه، state: ok | convert | short
 * من يقبل الاثنين يُدفع له بالمال الأرخص أولًا (الذي ينقص بالتحويل)، فيبقى الأغلى لمن لا يقبل غيره.
 */
export function coverage(items, have, cfg) {
  const left = { cash: Math.max(0, have.cash), app: Math.max(0, have.app) };
  const rows = items.map((item) => {
    if (item.pay === 'any') {
      const had = left.cash + left.app;
      let need = item.amount;
      for (const side of [cfg.side, OTHER[cfg.side]]) { const v = Math.min(left[side], need); left[side] -= v; need -= v; }
      return { ...item, had, gap: need, from: null, convert: 0, cost: 0, short: need, state: need ? 'short' : 'ok' };
    }
    const side = item.pay, from = OTHER[side], had = left[side];
    const own = Math.min(had, item.amount);
    left[side] -= own;
    const gap = item.amount - own;
    if (!gap) return { ...item, had, gap: 0, from, convert: 0, cost: 0, short: 0, state: 'ok' };
    const give = Math.min(grossFrom(from, gap, cfg), left[from]);
    const got = Math.min(gap, netFrom(from, give, cfg));
    left[from] -= give;
    return { ...item, had, gap, from, convert: give, cost: feeFrom(from, give, cfg), short: gap - got, state: got < gap ? 'short' : 'convert' };
  });
  return { rows, left };
}

/** كل ما يلزم تحويله للمواعيد كلها: { app: { convert, cost } (كاش يصير تطبيقًا), cash: {…}, short }. */
export function planTotals(rows) {
  const to = (side) => { const list = rows.filter((r) => r.pay === side); return { convert: sum(list, (r) => r.convert), cost: sum(list, (r) => r.cost) }; };
  return { app: to('app'), cash: to('cash'), short: sum(rows, (r) => r.short) };
}

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
/** «اليوم» / «غدًا» / «يوم الخميس» (خلال أسبوع) / «بعد 12 يومًا» */
export function whenText(date, days) {
  return days >= 2 && days < 7 ? `يوم ${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}` : dueText(days);
}
const oweText = (r, m) => (r.kind === 'supplier' ? `عليك ${m(r.amount)} لـ ${r.name}` : r.kind === 'cheque' ? `شيك عليك${r.name ? ` لـ ${r.name}` : ''} بـ ${m(r.amount)}` : `راتب ${r.name} ${m(r.amount)}`);

/** جملتا التحذير لدفعة لا يكفيها ما معك: { title, sub }. */
export function shortageText(r, currency = 'ILS') {
  const m = (v) => formatMoney(v, currency);
  const when = r.days < 0 ? `(${dueText(r.days)})` : whenText(r.date, r.days);
  if (r.pay === 'any') return { title: `ينقصك ${m(r.short)}`, sub: `${oweText(r, m)} ${when}، وكل ما معك ${m(r.had)}` };
  const title = r.pay === 'app' ? `رصيد التطبيق لا يكفي: ينقصه ${m(r.gap)}` : `الكاش لا يكفي: ينقصه ${m(r.gap)}`;
  const fee = r.cost ? ` (عمولته ${m(r.cost)})` : '';
  const fix = r.state === 'convert' ? `حوّل ${m(r.convert)} من ${r.from === 'cash' ? 'الكاش' : 'التطبيق'}${fee}`
    : r.convert ? `لو حوّلت كل ما في ${r.from === 'cash' ? 'يدك' : 'التطبيق'} بقي عليك ${m(r.short)}` : `ولا ${r.from === 'cash' ? 'كاش' : 'رصيد'} عندك تحوّله`;
  return { title, sub: `${oweText(r, m)} ${howText(r)} ${when}، ومعك ${m(r.had)} فقط. ${fix}` };
}

/**
 * سطر «ما ينتظرك» (domain/agenda.js): أول دفعة خلال أسبوع لا يكفيها ما معك، أو null.
 * src: مصادر agenda ومعها liquidity: { cfg, have }. days: متى تبدأ التحويل (قبل الموعد بيومين).
 */
export function liquidityItem(src, day, currency = 'ILS') {
  const l = src.liquidity;
  if (!l || !l.cfg || !l.have) return null;
  const list = obligations({ ...src, accepts: l.cfg.accepts, today: day, days: WARN_DAYS });
  const r = coverage(list, l.have, l.cfg).rows.find((x) => x.state !== 'ok');
  if (!r) return null;
  const start = dueStatus(addDays(r.date, -LEAD_DAYS), day).days;
  return { kind: 'liquidity', key: `liquidity:${r.key}`, icon: 'swap', ...shortageText(r, currency), tone: r.days <= LEAD_DAYS || r.state === 'short' ? 'danger' : 'warn', days: Math.max(0, start), route: '/liquidity' };
}

// ---------- الربح بعد العمولة ----------
/**
 * صافي الربح لمدة بعد عمولة ما بقي منها بلا تحويل. flows: حركات المدة نفسها.
 * ما خرج كاشًا (بضاعة، مصاريف، مسحوبات) خرج بقيمته، وما حُوّل فعلًا عمولته مصروف في الربح أصلًا؛
 * فالعمولة هنا على ما بقي فقط. { profit, left, side, cost, real }
 */
export function realProfit(profit, flows, cfg) {
  const t = flowTotals(flows)[cfg.side];
  const left = Math.max(0, t.in - t.out);
  const cost = feeFrom(cfg.side, left, cfg);
  return { profit, left, side: cfg.side, cost, real: profit - cost };
}

/**
 * أصناف ربحها أقل من العمولة: تبيعها بالمال الأرخص وتشتريها بالآخر فتخسر فيها، الأسوأ أولًا.
 * products: من productsWithStock. ما يُباع بتكلفته أو أقل ليس من هنا (له تنبيهه في المخزون).
 * [{ product, cost, margin, fee, left (سالب: ما تخسره في الواحدة) }]
 */
export function thinMargins(products, cfg) {
  if (!cfg.bp) return [];
  const out = [];
  for (const p of products) {
    const cost = p.avg_cost || p.cost_price || 0;
    const margin = (p.sell_price || 0) - cost;
    if (p.deleted || !(cost > 0) || margin <= 0) continue;
    const fee = feeFrom(cfg.side, p.sell_price, cfg);
    if (margin < fee) out.push({ product: p, cost, margin, fee, left: margin - fee });
  }
  return out.sort((a, b) => a.left * b.product.sell_price - b.left * a.product.sell_price || a.left - b.left);
}

/** رسالة خطأ في تسجيل تحويل فعلي، أو null. gave: ما خرج، got: ما وصل. */
export function conversionProblem({ gave, got }) {
  if (!Number.isSafeInteger(gave) || gave <= 0) return 'اكتب كم أعطيت';
  if (!Number.isSafeInteger(got) || got <= 0) return 'اكتب كم وصلك';
  if (Math.abs(gave - got) * 2 > gave) return 'الفرق بين ما أعطيته وما وصلك كبير جدًا — تأكد من الرقمين';
  return null;
}
