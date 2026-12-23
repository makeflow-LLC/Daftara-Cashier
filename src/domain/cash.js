// إغلاق الصندوق (نقي): المتوقع في الدرج = نقد أول اليوم + النقد الداخل − النقد الخارج، ومقارنته بالمعدود فعلًا.
// وباقي طرق الدفع (تحويل، محافظ، آجل) تُعرض مجاميعها للمراجعة.
import { sum } from './money.js';
import { formatMoney, convertToBase, currencyOrCode } from './currency.js';
import { dateTimeText } from './invoice.js';

/**
 * payments: دفعات الفترة. methodNames: Map(id → اسم).
 * expenses: مجموع المصاريف التي دُفعت نقدًا من الدرج في الفترة (domain/expenses.js).
 * reverses: أي دفعة صحّحتها كل حركة «تصحيح دفعة» (dropCancelled).
 * purchases: معرّفات فواتير الشراء ومرتجعاتها (نقدها الداخل ليس بيعًا).
 * cashIn = cashSales (بيع) + cashDebts (دفعات زبائن عن ديونهم) + cashOther (ردّ من تاجر).
 * يرجع { opening, cashIn, cashSales, cashDebts, cashOther, cashOut, expenses, extraIn, extraOut, expectedCash, methods: [{ key, name, kind, total }], credit }.
 */
export function sessionSummary({ opening = 0, payments = [], methodNames = new Map(), expenses = 0, extraIn = 0, extraOut = 0, baseCurrency = 'ILS', reverses = new Map(), purchases = new Set() }) {
  // الملغى والمصحَّح لا يُعدّ دخلًا ولا خرجًا: فاتورة أُلغيت أو عُدّلت، ودفعة صُحّحت، خرجت كما دخلت
  const { live: cash, cancelled } = dropCancelled(payments.filter((p) => p.method_kind === 'cash'), reverses);
  const cashIn = sum(cash.filter((p) => p.direction === 'in'), (p) => p.amount);
  const into = (test) => sum(cash.filter((p) => p.direction === 'in' && test(p)), (p) => p.amount);
  const cashSales = into((p) => p.invoice_id && !p.supplier_id && !purchases.has(p.invoice_id));
  const cashDebts = into((p) => !p.invoice_id && p.customer_id);
  const cashOther = cashIn - cashSales - cashDebts;
  const cashOut = sum(cash.filter((p) => p.direction === 'out'), (p) => p.amount);
  const by = new Map();
  for (const p of payments) {
    if (p.method_kind !== 'transfer') continue;
    const key = p.method_id || 'transfer';
    const row = by.get(key) || { key, name: methodNames.get(p.method_id) || 'تحويل', kind: 'transfer', total: 0 };
    row.total += p.direction === 'in' ? p.amount : -p.amount;
    by.set(key, row);
  }
  // الآجل صافيًا: فاتورة آجلة أُلغيت أو عُدّلت تخرج بدفعة عكسية
  const credit = Math.max(0, sum(payments.filter((p) => p.method_kind === 'credit'), (p) => (p.direction === 'in' ? p.amount : -p.amount)));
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
  return { opening, cashIn, cashSales, cashDebts, cashOther, cashOut, cancelled, expenses, extraIn, extraOut, expectedCash, methods: [...by.values()], credit,
    foreign, expectedBaseCash: expectedCash - sum(foreign, (r) => r.base) };
}

/**
 * يُسقط من دفعات الفترة كل دفعة أُلغيت مع الحركة العكسية التي ألغتها (نقي).
 * الإلغاء لا يمحو شيئًا: إلغاء فاتورة أو تعديلها يكتب دفعة عكسية «إلغاء <رقمها>» على الفاتورة نفسها،
 * وتصحيح دفعة زبون أو تاجر يكتب «تصحيح دفعة…» على صاحبها. لو عُدّت الحركتان لتضخّم «دخل نقدًا» و«خرج نقدًا»
 * معًا بما لم يدخل الدرج ولم يخرج منه. العكسية التي أصلها قبل الفترة تبقى: نقدها خرج من الدرج (أو دخله) فعلًا فيها.
 * reverses: Map(معرّف حركة التصحيح → معرّف الدفعة التي صحّحتها). ما عُرف أصله يُقرن به وحده: تصحيح دفعة من الأسبوع
 * الماضي لا يُسقط دفعة أخرى بالمبلغ نفسه دفعها الزبون اليوم. وما لم يُعرف يُقرن بالمبلغ وصاحبه.
 * يرجع { live: ما يُعدّ, cancelled: مجموع ما أُلغي (مرة واحدة لكل زوج) }.
 */
export function dropCancelled(payments, reverses = new Map()) {
  const isReversal = (p) => { const n = String(p.note || ''); return p.invoice_id ? n.startsWith('إلغاء ') : n.startsWith('تصحيح دفعة'); };
  const sorted = payments.map((p, i) => ({ p, i })).sort((a, b) => (a.p.created_at === b.p.created_at ? a.i - b.i : (a.p.created_at || '') < (b.p.created_at || '') ? -1 : 1));
  const gone = new Set();
  let cancelled = 0;
  for (const { p: r } of sorted) {
    if (gone.has(r) || !isReversal(r)) continue;
    const known = reverses.get(r.id);
    const orig = sorted.find(({ p }) => p !== r && !gone.has(p) && (known ? p.id === known : true) && p.direction !== r.direction && p.amount === r.amount
      && !((p.created_at || '') > (r.created_at || ''))
      && (r.invoice_id ? p.invoice_id === r.invoice_id
        : !p.invoice_id && (p.customer_id || null) === (r.customer_id || null) && (p.supplier_id || null) === (r.supplier_id || null)));
    if (!orig) continue;
    gone.add(orig.p); gone.add(r);
    cancelled += r.amount;
  }
  return { live: payments.filter((p) => !gone.has(p)), cancelled };
}

// ---------- صندوق لكل كاشير ----------
// الأصل درج واحد للمحل كله. وحين يُشغَّل «صندوق لكل موظف» (settings.cashierDrawers) لكل شخص درجه:
// جلسته تحمل expected.user = 'owner' أو معرّف الموظف. جلسة بلا user = درج المحل المشترك.
export const OWNER_DRAWER = 'owner';
/** صاحب هذه الجلسة، أو null لدرج المحل المشترك. */
export const drawerOf = (session) => session.expected?.user || null;
/** صندوق من سجّل الحركة (created_by: null = صاحب المحل). */
export const drawerKey = (createdBy) => createdBy || OWNER_DRAWER;

/**
 * متى انتهت الجلسة؟ وقت (ISO)، أو null إن كانت مفتوحة فعلًا (نقي).
 * في الدرج الواحد: إغلاقه من أي جهاز يغلق كل جلسة فُتحت قبله ولو لم يُكتب لها إغلاق (جهازان فتحاه بلا إنترنت).
 * وبين النظامين: جلسة مشتركة تنتهي حين يبدأ أحد صندوقه الخاص بعدها، والعكس.
 * expected.after: رقم الإغلاق الذي فُتحت بعده وإن بدا وقته أحدث منها (ساعة جهاز متقدمة).
 */
export function sessionEnd(s, sessions) {
  if (s.closed_at) return s.closed_at;
  const key = drawerOf(s);
  let end = null;
  const at = (t) => { if (t && t > s.opened_at && (!end || t < end)) end = t; };
  for (const c of sessions) {
    if (c === s || c.id === s.id || c.deleted || s.expected?.after === c.id) continue;
    if (drawerOf(c) === key) at(c.closed_at);
    else if (!key || !drawerOf(c)) at(c.opened_at > s.opened_at ? c.opened_at : c.closed_at);
  }
  return end;
}

/** الجلسات المفتوحة فعلًا في كل الأدراج، الأحدث أولًا (نقي). أكثر من واحدة لدرج واحد: الأحدث هي المعتمدة. */
export function openSessions(sessions) {
  const live = sessions.filter((s) => !s.deleted);
  return live.filter((s) => !s.closed_at && !sessionEnd(s, live))
    .sort((a, b) => (a.opened_at < b.opened_at ? 1 : a.opened_at > b.opened_at ? -1 : a.id < b.id ? 1 : -1));
}

/**
 * لأي درج هذه الحركة النقدية؟ يرجع دالة (created_by, at) → مفتاح الدرج، أو null للمشترك.
 * الحركة لدرج صاحبها إن وقعت في جلسة له؛ وإلا فهي في المشترك (وما لم يُغلق بعد يُحسب لصاحبه في شاشته، وحين يغلق صندوقه يصير له).
 */
export function drawerFinder(sessions) {
  const live = sessions.filter((s) => !s.deleted && s.opened_at);
  // ما باعه قبل أن يفتح صندوقه في اليوم نفسه يدخل صندوقه أيضًا (الفتح يعدّ ما في الدرج كله)، إلا ما أُغلق عليه الدرج المشترك قبله
  const shared = live.filter((s) => !drawerOf(s)).map((s) => sessionEnd(s, live)).filter(Boolean).sort();
  const startOf = (at) => {
    const d = new Date(at);
    let from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
    let lo = 0, hi = shared.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (shared[mid] <= at) lo = mid + 1; else hi = mid; }
    if (lo && shared[lo - 1] > from) from = shared[lo - 1];
    return from < at ? from : at;
  };
  const by = new Map();
  for (const s of live) {
    const key = drawerOf(s);
    if (!key) continue;
    if (!by.has(key)) by.set(key, []);
    by.get(key).push([startOf(s.opened_at), sessionEnd(s, live)]);
  }
  for (const [key, list] of by) {
    list.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const out = [];
    for (const [from, to] of list) {
      const last = out[out.length - 1];
      if (last && (last[1] === null || last[1] >= from)) { if (last[1] !== null && (to === null || to > last[1])) last[1] = to; } else out.push([from, to]);
    }
    by.set(key, out);
  }
  return (createdBy, at) => {
    const key = drawerKey(createdBy);
    const list = by.get(key);
    if (!list) return null;
    let lo = 0, hi = list.length - 1, hit = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid][0] <= at) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
    return hit >= 0 && (list[hit][1] === null || at < list[hit][1]) ? key : null;
  };
}

/**
 * يقسم حركات النقد وجلساته على الأدراج: [{ key, flows, sessions }]، والمشترك (key = null) أولًا دائمًا.
 * flows: [{ at, delta, by }]. جلسة أنهاها الانتقال إلى النظام الآخر تُغلق على ما فيها.
 */
export function splitDrawers(flows, sessions) {
  const live = sessions.filter((s) => !s.deleted);
  const out = new Map([[null, { key: null, flows: [], sessions: [] }]]);
  const of = (key) => { if (!out.has(key)) out.set(key, { key, flows: [], sessions: [] }); return out.get(key); };
  if (!live.some(drawerOf)) return [{ key: null, flows, sessions }];
  const find = drawerFinder(live);
  for (const f of flows) of(find(f.by, f.at)).flows.push(f);
  for (const s of live) {
    const key = drawerOf(s);
    const end = s.closed_at ? null : sessionEnd(s, live.filter((x) => x === s || drawerOf(x) !== key));
    of(key).sessions.push(end ? { ...s, closed_at: end, counted: null } : s);
  }
  return [...out.values()];
}

/** تفصيل «دخل نقدًا»: [[الاسم, المبلغ]]، أو [] حين كله بيع (لا شيء يُفصَّل). */
export function cashInParts(s) {
  if (!s.cashDebts && !s.cashOther) return [];
  return [['من البيع', s.cashSales], ['دفعات زبائن عن ديونهم', s.cashDebts], ['ردّ من تجار', s.cashOther]].filter(([, v]) => v);
}

/** نتيجة العدّ: الفرق موجب = زيادة، سالب = عجز. */
export function closingResult(expectedCash, counted) {
  const difference = counted - expectedCash;
  return { difference, state: difference === 0 ? 'match' : difference > 0 ? 'over' : 'short' };
}

export const STATE_LABEL = Object.freeze({ match: 'الصندوق مطابق', over: 'زيادة في الصندوق', short: 'عجز في الصندوق' });

/** ملخص الإغلاق نصًا (يرسله الكاشير لصاحب المحل على واتساب). */
export function closingText({ shopName, session, summary, currency = 'ILS', who = null }) {
  const m = (v) => formatMoney(v, currency);
  const r = closingResult(summary.expectedCash, session.counted_cash);
  const out = [`*إغلاق صندوق ${shopName}*`, ...(who ? [`صندوق: ${who}`] : []), `من ${dateTimeText(session.opened_at)} إلى ${dateTimeText(session.closed_at)}`,
    `نقد أول اليوم: ${m(summary.opening)}`, `دخل نقدًا: ${m(summary.cashIn)}`,
    ...cashInParts(summary).map(([label, v]) => `- ${label}: ${m(v)}`), `خرج نقدًا: ${m(summary.cashOut)}`,
    ...(summary.cancelled ? [`أُلغي أو صُحّح (غير محسوب في الدخل والخرج): ${m(summary.cancelled)}`] : []),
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
