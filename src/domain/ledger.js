// دفتر الزبون (نقي): الرصيد = مجموع القيود (دين +، دفعة −، مرتجع −). كشف الحساب، رسائل واتساب،
// أرقام الجوال.
import { sum, assertInt } from './money.js';
import { formatMoney } from './currency.js';
import { formatQty } from './units.js';
import { derivedUuid } from '../core/ids.js';
import { invoiceMemo, lineNote } from './cart.js';

export const DEFAULT_COUNTRY_CODE = '970';

// ---------- التصحيح: القيود لا تُعدَّل ولا تُحذف (لا يضيع أثر)، بل يُضاف قيد عكسي ----------
// القيد العكسي ملاحظته «void:<رقم القيد الأصلي>». الرصيد = مجموع كل القيود كما هو دائمًا،
// والعرض يُخفي القيد العكسي ويُظهر الأصلي «ملغى». إلغاء الإلغاء (تراجع) يعيد الأصلي.
export const VOID_PREFIX = 'void:';
export const isVoidEntry = (e) => typeof e.note === 'string' && e.note.startsWith(VOID_PREFIX);

// ---------- حركات قديمة نُقلت من تطبيق دفترة بتاريخها وتفاصيلها ----------
// الزبون: قيد import. التاجر: قيد opening (لا نوع آخر له في الخادم). فهي مال كان قبل هذا التطبيق: لا تدخل المبيعات ولا الصندوق.
// ملاحظتها تبدأ بـ HISTORY_NOTE في سطر وحده، ثم التفاصيل كل صنف في سطر.
export const HISTORY_NOTE = 'من دفترة';
export const HISTORY_RETURN = 'من دفترة (مرتجع)';
const HISTORY_MAX = 2000;
export const isHistoryEntry = (e) => (e.type === 'import' || e.type === 'opening') && !e.invoice_id && !e.payment_id && typeof e.note === 'string'
  && [HISTORY_NOTE, HISTORY_RETURN].includes(e.note.split('\n', 1)[0]);
/** ملاحظة حركة منقولة كما تُحفظ. lines: أسطر التفاصيل. */
export const historyNote = (lines, { back = false } = {}) => [back ? HISTORY_RETURN : HISTORY_NOTE, ...lines].join('\n').slice(0, HISTORY_MAX).trim();
/** تعديل ملاحظتها من صفحة الحساب: العلامة الأولى تبقى فلا تصير «رصيدًا سابقًا». */
export const keepHistory = (entry, note) => (isHistoryEntry(entry) ? historyNote(String(note ?? '').split('\n').map((x) => x.trim()).filter(Boolean), { back: entry.note.startsWith(HISTORY_RETURN) }) : note);
const historyDetail = (e) => e.note.split('\n').slice(1).join('\n').trim() || null;

/**
 * قيد عكسي كتبه النقل نفسه حين بدّل رصيدًا مجملًا بحركاته: معرّفه مشتق من القيد الذي ألغاه.
 * ليس حذفًا فعله صاحب المحل، فلا يظهر الأصلي «ملغاة» ولا يُكتب في سجل التعديلات.
 */
export const swapId = (id) => derivedUuid(`swap:${id}`);
export const isSwapVoid = (e) => isVoidEntry(e) && e.id === swapId(e.note.slice(VOID_PREFIX.length));

export const ENTRY_LABELS = Object.freeze({
  opening: 'رصيد سابق', sale_credit: 'بيع آجل', payment: 'دفعة', return_credit: 'مرتجع',
  adjustment: 'دين', import: 'رصيد من دفترة',
});

// ---------- الخصم على الدين: «عليه 2710، دفع 2700 وخصمت له 10» ----------
// يُحفظ قيد adjustment بمبلغ سالب (ينقص الدين ولا يدخل الصندوق) — لا نوع جديد في الخادم.
// الدين اليدوي موجب دائمًا، وقيد إلغائه ملاحظته void:… فالسالب غير العكسي خصمٌ دائمًا.
export const DISCOUNT_NOTE = 'خصم';
export const isDiscountEntry = (e) => e.type === 'adjustment' && e.amount < 0 && !e.invoice_id && !isVoidEntry(e);
// ---------- صرف رصيد للزبون: «له عندي 210، دفعت له 50» ----------
// الزبون الذي دفع أكثر من دينه (أو رجّع بضاعة) له رصيد عند المحل. حين يأخذه نقدًا يُحفظ قيد adjustment موجب
// (ينقص رصيده) مع دفعة خارجة من الصندوق (payment_id)، وملاحظته تبدأ بـ PAYOUT_NOTE — لا نوع جديد في الخادم.
export const PAYOUT_NOTE = 'صرف رصيد';
export const isPayoutEntry = (e) => e.type === 'adjustment' && e.amount > 0 && !!e.payment_id && !e.invoice_id
  && typeof e.note === 'string' && e.note.startsWith(PAYOUT_NOTE);
/** ملاحظة قيد الصرف كما تُحفظ: «صرف رصيد» أو «صرف رصيد · ملاحظة». */
export const payoutNote = (note) => { const t = String(note ?? '').trim().slice(0, 60); return t ? `${PAYOUT_NOTE} · ${t}` : PAYOUT_NOTE; };
/** اسم القيد في الكشف. */
export const entryLabel = (e) => (isOffsetEntry(e) ? OFFSET_NOTE : isDiscountEntry(e) ? 'خصم' : isPayoutEntry(e) ? 'صرف رصيد له' : isHistoryEntry(e) ? (e.amount > 0 ? 'دين' : 'دفعة') : ENTRY_LABELS[e.type] || '');
/** ملاحظة القيد للعرض: «خصم» و«صرف رصيد» وحدهما لا تُكرَّران بجانب اسم القيد. */
export const entryNote = (e) => {
  if (!e.note) return null;
  if (isHistoryEntry(e)) return historyDetail(e);
  if (isOffsetEntry(e)) return e.note.slice(OFFSET_NOTE.length).trim() || null;
  if (isDiscountEntry(e) && e.note === DISCOUNT_NOTE) return null;
  if (isPayoutEntry(e)) return e.note.slice(PAYOUT_NOTE.length).replace(/^\s*·\s*/, '') || null;
  return e.note;
};

/** ملاحظة من عدة أسطر في سطر واحد. */
const oneLine = (note) => (note ? note.replace(/\s*\n\s*/g, '، ') : note);

export function balanceOf(entries) {
  return sum(entries, (e) => e.amount);
}

/** كشف الحساب: القيود من الأقدم للأحدث مع الرصيد بعد كل قيد. */
export function statement(entries) {
  let run = 0;
  return [...entries]
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
    .map((e) => { run += assertInt(e.amount, 'amount'); return { ...e, balance: run }; });
}

/** أرقام القيود الملغاة فعلًا (قيد عكسي غير ملغى يشير إليها). */
export function cancelledIds(entries) {
  const voidsOf = new Map();
  for (const e of entries) if (isVoidEntry(e)) {
    const t = e.note.slice(VOID_PREFIX.length);
    if (!voidsOf.has(t)) voidsOf.set(t, []);
    voidsOf.get(t).push(e);
  }
  const memo = new Map();
  const cancelled = (id, depth = 0) => {
    if (memo.has(id)) return memo.get(id);
    if (depth > 50) return false;
    const r = (voidsOf.get(id) || []).some((v) => !cancelled(v.id, depth + 1));
    memo.set(id, r);
    return r;
  };
  return new Set(entries.filter((e) => cancelled(e.id)).map((e) => e.id));
}

/** القيود الفعلية: بلا القيود العكسية ولا ما ألغته. مجموعها = الرصيد نفسه. */
export function effectiveEntries(entries) {
  const gone = cancelledIds(entries);
  return entries.filter((e) => !isVoidEntry(e) && !gone.has(e.id));
}

/**
 * القيود التي تسدّد فعلًا: بلا شيك استُلم ثم رجع (قيدان بـ payment_id نفسه مجموعهما صفر). الدين الذي غطّاه الشيك
 * لم يُسدَّد، فيبقى عمره من يومه لا من يوم رجوع الشيك.
 */
export function settlingEntries(entries) {
  const by = new Map();
  for (const e of entries) if (e.payment_id) by.set(e.payment_id, [...(by.get(e.payment_id) || []), e]);
  const gone = new Set();
  for (const list of by.values()) if (list.length > 1 && sum(list, (e) => e.amount) === 0) for (const e of list) gone.add(e);
  return gone.size ? entries.filter((e) => !gone.has(e)) : entries;
}

/** كشف للعرض: الأحدث أولًا، الملغى يظهر بعلامة cancelled ولا يدخل في الرصيد الجاري. */
export function ledgerView(entries) {
  const gone = cancelledIds(entries);
  const swapped = new Set(entries.filter((e) => isSwapVoid(e) && !gone.has(e.id)).map((e) => e.note.slice(VOID_PREFIX.length)));
  let run = 0;
  return [...entries]
    .filter((e) => !isVoidEntry(e) && !swapped.has(e.id))
    // نفس الوقت (قيد مُعدَّل حلّ مكان الأصلي): الملغى قبله، فيظهر المعدَّل فوقه
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : (gone.has(b.id) ? 1 : 0) - (gone.has(a.id) ? 1 : 0)))
    .map((e) => {
      if (gone.has(e.id)) return { ...e, cancelled: true, balance: run };
      run += assertInt(e.amount, 'amount');
      return { ...e, cancelled: false, balance: run };
    })
    .reverse();
}

// ---------- الزبون تاجر أيضًا: حسابان مرتبطان ومقاصّة بينهما ----------
// الشخص نفسه قد يشتري منك ويبيعك (تشتري منه جهازًا مستعملًا مثلًا). يبقى له حساب زبون (ما لك عنده) وحساب تاجر
// (ما عليك له) مرتبطان (suppliers.customer_id). «المقاصّة» تخصم الأقل منهما من الحسابين معًا بلا نقد:
// قيد payment سالب في كل حساب بلا payment_id، ملاحظته تبدأ بـ OFFSET_NOTE — لا نوع جديد في الخادم.
export const OFFSET_NOTE = 'مقاصّة';
export const isOffsetEntry = (e) => e.type === 'payment' && !e.payment_id && !e.invoice_id
  && typeof e.note === 'string' && e.note.startsWith(OFFSET_NOTE);
/**
 * صافي الحسابين: owes ما على الزبون لك، owed ما عليك له كتاجر.
 * يرجع { net (موجب = لك عنده، سالب = له عندك), side: 'theirs' | 'yours' | 'even', offset: ما يمكن مقاصّته الآن }.
 */
export function netPosition(owes, owed) {
  const net = (owes || 0) - (owed || 0);
  return { net, side: net > 0 ? 'theirs' : net < 0 ? 'yours' : 'even', offset: Math.max(0, Math.min(owes || 0, owed || 0)) };
}

/** قيد يُعدَّل من كشف الزبون؟ (قيود الفواتير تُصحَّح بالمرتجع من الفاتورة نفسها، والمقاصّة تُلغى من الحسابين معًا) */
export const editableEntry = (e) => !e.invoice_id && !isVoidEntry(e) && !e.cancelled && !isOffsetEntry(e);

/** عمر أقدم دين لم يُسدَّد (الدفعات تسدّد الأقدم أولًا). null إن لم يكن عليه شيء. */
export function oldestUnpaidAt(entries) {
  const rows = statement(settlingEntries(entries));
  let credit = -sum(rows.filter((e) => e.amount < 0), (e) => e.amount);
  for (const e of rows) {
    if (e.amount <= 0) continue;
    if (credit >= e.amount) { credit -= e.amount; continue; }
    return e.created_at;
  }
  return null;
}

// ---------- حد الدين ----------
/**
 * حد دين الزبون (customers.credit_limit بأصغر وحدة): null = بلا حد، 0 = لا يُباع له آجلًا أبدًا.
 * add = ما سيُضاف على حسابه الآن (بيع آجل أو دين يدوي). يرجع:
 *   limited   للزبون حد
 *   available كم يمكن أن يأخذ آجلًا بعد (null = بلا حد)
 *   after     رصيده بعد هذه العملية
 *   over      بكم يتجاوز الحد بعدها (0 = ضمن الحد)
 */
export function creditCheck({ balance = 0, limit = null, add = 0 } = {}) {
  const after = balance + Math.max(0, add);
  if (!Number.isSafeInteger(limit) || limit < 0) return { limited: false, available: null, after, over: 0 };
  return { limited: true, available: Math.max(0, limit - balance), after, over: add > 0 ? Math.max(0, after - limit) : 0 };
}

/** يقرأ حد الدين من خانة: فارغة (null) = بلا حد، وإلا مبلغ صحيح ≥ 0. يرجع { value } أو { error }. */
export function cleanCreditLimit(v) {
  if (v === null || v === undefined) return { value: null };
  if (!Number.isSafeInteger(v) || v < 0) return { error: 'حد الدين غير صحيح' };
  return { value: v };
}

/** ملاحظة قيد «احفظ له الباقي» على فاتورته. */
export const keptNote = (number) => `باقي الفاتورة ${number || ''}`.trim();

// ---------- أعمار الديون ----------
// ما بقي على الزبون مقسومًا حسب عمر كل دين: الدفعات والمرتجعات والخصومات تسدّد الأقدم أولًا (كما في oldestUnpaidAt)،
// فما يبقى هو الأحدث، ويُعدّ عمره من يوم تسجيله.
export const AGING_BUCKETS = Object.freeze([
  { key: 'd30', label: 'حتى 30 يومًا', short: '0–30', max: 30 },
  { key: 'd60', label: '31 إلى 60 يومًا', short: '31–60', max: 60 },
  { key: 'd90', label: '61 إلى 90 يومًا', short: '61–90', max: 90 },
  { key: 'old', label: 'أكثر من 90 يومًا', short: '+90', max: Infinity },
]);
const DAY_MS = 86400000;

/** كم يومًا مرّ على هذا التاريخ (0 لليوم نفسه وللمستقبل). */
export function daysSince(iso, now = Date.now()) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY_MS)) : 0;
}

/** رقم فترة العمر (فهرس في AGING_BUCKETS) لعدد أيام. */
export function bucketOf(days) {
  return AGING_BUCKETS.findIndex((b) => days <= b.max);
}

/**
 * أعمار دين زبون من قيوده (كل القيود: العكسية والملغاة تُستبعد هنا). يرجع
 * { total, buckets: [مبلغ كل فترة], oldestAt, oldestDays, advance: رصيد له عندك إن دفع أكثر }.
 * مجموع buckets = رصيده إن كان عليه دين، وصفر إن لم يكن.
 */
export function agingOf(entries, now = Date.now()) {
  const { list, credit } = settle(entries);
  const buckets = AGING_BUCKETS.map(() => 0);
  for (const { entry, left } of list) buckets[bucketOf(daysSince(entry.created_at, now))] += left;
  const oldestAt = list.length ? list[0].entry.created_at : null;
  return { total: sum(buckets, (x) => x), buckets, oldestAt, oldestDays: oldestAt ? daysSince(oldestAt, now) : 0, advance: credit };
}

/** الدفعات تسدّد الأقدم أولًا: { list: [{ entry, left }] ما بقي من كل دين بترتيبه, credit: ما زاد من الدفعات }. */
function settle(entries) {
  const rows = statement(settlingEntries(effectiveEntries(entries)));
  let credit = -sum(rows.filter((e) => e.amount < 0), (e) => e.amount);
  const list = [];
  for (const entry of rows) {
    if (entry.amount <= 0) continue;
    const paid = Math.min(credit, entry.amount);
    credit -= paid;
    if (entry.amount > paid) list.push({ entry, left: entry.amount - paid });
  }
  return { list, credit };
}
/** ما بقي غير مسدَّد من ديون زبون (كل قيوده)، الأقدم أولًا: [{ entry, left }]. */
export const unpaidEntries = (entries) => settle(entries).list;

/**
 * تقرير أعمار الديون. list = [{ id, name, phone, credit_limit, entries }].
 * rows: من عليه دين فقط، الأقدم دينًا أولًا. totals: مجموع كل فترة. total: مجموع الديون.
 */
export function agingReport(list, now = Date.now()) {
  const rows = [];
  for (const c of list) {
    const a = agingOf(c.entries || [], now);
    if (a.total > 0) rows.push({ id: c.id, name: c.name, phone: c.phone || null, credit_limit: c.credit_limit ?? null, ...a });
  }
  rows.sort((a, b) => b.oldestDays - a.oldestDays || b.total - a.total || a.name.localeCompare(b.name, 'ar'));
  const totals = AGING_BUCKETS.map((_, i) => sum(rows, (r) => r.buckets[i]));
  return { rows, totals, total: sum(totals, (x) => x) };
}

/**
 * أقسام التصدير (domain/reports.js reportSheets و PDF التقارير). fmt(مبلغ) ← نص.
 * full = Excel (كل الفترات أعمدة)؛ وإلا PDF (أعمدة أقل لتتسع الصفحة) مع ملخص الفترات.
 */
export function agingSections(report, { fmt, full = false }) {
  const summary = {
    title: 'الملخص',
    head: ['عمر الدين', 'المبلغ', 'من الديون'],
    rows: [
      ...AGING_BUCKETS.map((b, i) => [b.label, fmt(report.totals[i]), `${report.total ? Math.round((report.totals[i] * 100) / report.total) : 0}%`]),
      ['المجموع', fmt(report.total), report.total ? '100%' : '0%'],
    ],
  };
  const detail = full
    ? {
      title: 'الزبائن',
      head: ['الزبون', 'الجوال', ...AGING_BUCKETS.map((b) => `${b.short} يوم`), 'المجموع', 'أقدم دين (يوم)'],
      rows: report.rows.map((r) => [r.name, r.phone || '', ...r.buckets.map(fmt), fmt(r.total), String(r.oldestDays)]),
    }
    : {
      title: 'الزبائن (الأقدم دينًا أولًا)',
      head: ['الزبون', 'عليه', 'فوق 90 يومًا', 'أقدم دين (يوم)'],
      rows: report.rows.map((r) => [r.name, fmt(r.total), fmt(r.buckets[AGING_BUCKETS.length - 1]), String(r.oldestDays)]),
    };
  return [summary, detail];
}

/** رقم واتساب دولي بلا +: 0599123456 → 970599123456. يرجع '' إن لم يصلح. */
export function normalizePhone(raw, cc = DEFAULT_COUNTRY_CODE) {
  const s = String(raw || '').trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  let intl = /^\+/.test(s);
  let d = s.replace(/\D/g, '');
  if (!d) return '';
  if (!intl && d.startsWith('00')) { d = d.slice(2); intl = true; }
  if (intl) {
    d = d.replace(/^0+/, '');
    return d.startsWith(cc) || d.length >= 10 ? d : cc + d;
  }
  if (d.startsWith(cc)) return d;
  d = d.replace(/^0+/, '');
  if (d.length < 7) return '';
  return d.length >= 11 ? d : cc + d;
}

export function whatsappLink(phone, text) {
  const p = normalizePhone(phone);
  return p ? `https://wa.me/${p}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** رسالة تذكير قصيرة ومهذبة. */
export function reminderText({ shopName, customerName, balance, currency = 'ILS' }) {
  return `مرحبًا ${customerName}،\nنذكّرك بأن رصيدك المستحق لدى ${shopName} هو ${formatMoney(balance, currency)}.\nشكرًا لك.`;
}

/** كشف حساب نصي (آخر limit قيدًا) للإرسال على واتساب. */
export function statementText({ shopName, customerName, entries, currency = 'ILS', limit = 15, formatDate = (iso) => iso.slice(0, 10) }) {
  const rows = statement(entries);
  const shown = rows.slice(-limit);
  const lines = [`كشف حساب ${customerName} — ${shopName}`];
  if (rows.length > shown.length) lines.push(`رصيد سابق: ${formatMoney(rows[rows.length - shown.length - 1].balance, currency)}`);
  for (const e of shown) {
    const sign = e.amount >= 0 ? '+' : '−';
    const note = oneLine(entryNote(e));
    lines.push(`${formatDate(e.created_at)}  ${entryLabel(e)}${note ? ` (${note})` : ''}  ${sign}${formatMoney(Math.abs(e.amount), currency, { symbol: false })}`);
  }
  const bal = rows.length ? rows[rows.length - 1].balance : 0;
  lines.push(`الرصيد المستحق: ${formatMoney(bal, currency)}`);
  return lines.join('\n');
}

// ---------- كشف الحساب المفصّل (PDF وصورة ونص): فترة، رصيد سابق، وأصناف كل فاتورة ----------
export const STATEMENT_PERIODS = Object.freeze({
  open: 'منذ آخر تسديد كامل', d7: 'آخر 7 أيام', d30: 'آخر 30 يومًا', month: 'هذا الشهر', all: 'كل الحركات',
});

/**
 * بداية الفترة (ISO) أو null = من البداية. entries: القيود الفعلية. now: بالميلي ثانية (توقيت الجهاز).
 * open: بعد آخر مرة صار فيها الحساب صفرًا أو له (فيظهر الدين المفتوح كله)؛ إن لم يُسدَّد قط فمن البداية.
 */
export function periodStart(kind, entries, now) {
  const d = new Date(now);
  if (kind === 'd7' || kind === 'd30') return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (kind === 'd7' ? 6 : 29)).toISOString();
  if (kind === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).toISOString();
  if (kind === 'open') {
    const rows = statement(entries);
    let at = null;
    for (let i = 0; i < rows.length - 1; i++) if (rows[i].balance <= 0) at = rows[i + 1].created_at;
    return at;
  }
  return null;
}

/**
 * نموذج كشف الحساب المفصّل (نقي).
 * entries: القيود الفعلية (بلا الملغاة)، docs: Map(invoice_id → { invoice, lines }) لفواتير البيع الآجل والمرتجع،
 * payNames: Map(payment_id → اسم طريقة الدفع)، from: ISO أو null.
 * يرجع { opening, rows: [{ at, label, ref, note, details: [أسطر الملاحظة إن طالت], method, amount, balance, items, paidNow }], debit, credit, closing }.
 * المبالغ أعداد صحيحة بأصغر وحدة؛ items: [{ name, qty, price, discount, total }].
 */
export function statementModel({ entries, docs = new Map(), payNames = new Map(), from = null }) {
  const all = statement(entries);
  const before = from ? all.filter((e) => e.created_at < from) : [];
  const shown = from ? all.filter((e) => e.created_at >= from) : all;
  const opening = before.length ? before[before.length - 1].balance : 0;
  const rows = shown.map((e) => {
    const doc = e.invoice_id ? docs.get(e.invoice_id) : null;
    const inv = doc && doc.invoice;
    const ref = inv && inv.number ? inv.number : null;
    const full = entryNote(e), note = oneLine(full);
    // ملاحظة طويلة أو من عدة أسطر (أصناف حركة نُقلت من دفترة): أسطر تحت الحركة لا كلمة مقطوعة بجانبها
    const details = full && full !== ref && (full.includes('\n') || full.length > 40) ? full.split('\n').map((x) => x.trim()).filter(Boolean) : [];
    if (invoiceMemo(inv)) details.push(`ملاحظة: ${invoiceMemo(inv)}`);
    if (inv?.notes?.due && e.type === 'sale_credit') details.push(`موعد السداد: ${String(inv.notes.due).split('-').reverse().join('/')}`);
    const items = doc && Array.isArray(doc.lines)
      ? [...doc.lines].sort((a, b) => (a.position || 0) - (b.position || 0)).map((l) => ({ name: lineNote(inv, l) ? `${l.name} (${lineNote(inv, l)})` : l.name, qty: l.qty, price: l.unit_price, discount: l.discount || 0, total: l.total }))
      : [];
    // بيع دُفع جزء منه عند الشراء: الآجل هو الباقي فقط
    const paidNow = inv && e.type === 'sale_credit' && inv.total > e.amount ? inv.total - e.amount : 0;
    return {
      at: e.created_at, type: e.type, label: entryLabel(e), ref,
      note: note && note !== ref ? note : null, details,
      method: e.payment_id ? payNames.get(e.payment_id) || null : null,
      amount: e.amount, balance: e.balance, items, paidNow, invoiceDiscount: inv && inv.discount ? inv.discount : 0,
    };
  });
  return {
    opening, rows,
    debit: sum(rows.filter((r) => r.amount > 0), (r) => r.amount),
    credit: -sum(rows.filter((r) => r.amount < 0), (r) => r.amount),
    closing: all.length ? all[all.length - 1].balance : 0,
  };
}

/** سطر صنف في الكشف: «بطاقة A5 · 2 × 3.00 = 6.00». */
export function itemText(it, currency = 'ILS') {
  const m = (v) => formatMoney(v, currency, { symbol: false, trim: true });
  return `${it.name} · ${formatQty(it.qty)} × ${m(it.price)}${it.discount ? ` − ${m(it.discount)}` : ''} = ${m(it.total)}`;
}

/** كشف الحساب المفصّل نصًا لواتساب: كل حركة بتاريخها، وتحت كل فاتورة أصنافها. */
export function statementDetailText({ shopName, customerName, model, currency = 'ILS', period = '', items = true, formatDate = (iso) => iso.slice(0, 10) }) {
  const m = (v) => formatMoney(v, currency, { trim: true });
  const out = [`*${shopName} — كشف حساب*`, '', `الزبون: ${customerName}`];
  if (period) out.push(`الفترة: ${period}`);
  out.push('');
  if (model.opening) out.push(`رصيد سابق: ${m(model.opening)}`);
  for (const r of model.rows) {
    const sign = r.amount >= 0 ? '+' : '−';
    const what = [r.label, r.ref ? `(${r.ref})` : '', r.method ? `· ${r.method}` : '', r.note && !(items && r.details.length) ? `· ${r.note}` : ''].filter(Boolean).join(' ');
    out.push(`• ${formatDate(r.at)} — ${what} — ${sign}${m(Math.abs(r.amount))}`);
    if (items) {
      for (const t of r.details) out.push(`    ${t}`);
      for (const it of r.items) out.push(`    ${itemText(it, currency)}`);
      if (r.invoiceDiscount) out.push(`    خصم الفاتورة: −${m(r.invoiceDiscount)}`);
      if (r.paidNow) out.push(`    دُفع عند الشراء: ${m(r.paidNow)}`);
    }
  }
  if (!model.rows.length) out.push('لا حركات في هذه الفترة');
  out.push('', model.closing >= 0 ? `*الرصيد المستحق: ${m(model.closing)}*` : `*له عندنا: ${m(-model.closing)}*`);
  return out.join('\n');
}

// ---------- دفتر التاجر (ما على المحل لتجار الجملة والموردين): نفس القيود بإشارة معكوسة المعنى ----------
// amount موجب = يزيد ما عليك للتاجر (بضاعة بالدين، رصيد سابق)، سالب = ينقصه (دفعة له، مرتجع).
export const SUPPLIER_ENTRY_LABELS = Object.freeze({
  opening: 'رصيد سابق', purchase: 'فاتورة شراء', payment: 'دفعة له', return: 'مرتجع له', adjustment: 'بضاعة بالدين',
});
/** اسم قيد التاجر وملاحظته للعرض (المقاصّة تُسمّى باسمها لا «دفعة له»). */
export const supplierEntryLabel = (e) => (isOffsetEntry(e) ? OFFSET_NOTE
  : isHistoryEntry(e) ? SUPPLIER_ENTRY_LABELS[e.amount > 0 ? 'adjustment' : e.note.startsWith(HISTORY_RETURN) ? 'return' : 'payment'] : SUPPLIER_ENTRY_LABELS[e.type] || '');
export const supplierEntryNote = (e) => (isOffsetEntry(e) ? e.note.slice(OFFSET_NOTE.length).trim() || null : isHistoryEntry(e) ? historyDetail(e) : e.note || null);

/** كشف حسابك عند التاجر نصًا (آخر limit قيدًا) لترسله له على واتساب وتطابقا الحساب. */
export function supplierStatementText({ shopName, supplierName, entries, currency = 'ILS', limit = 15, formatDate = (iso) => iso.slice(0, 10) }) {
  const rows = statement(entries);
  const shown = rows.slice(-limit);
  const lines = [`مرحبًا ${supplierName}،`, `كشف حساب ${shopName} عندك حسب دفاتري:`];
  if (rows.length > shown.length) lines.push(`رصيد سابق: ${formatMoney(rows[rows.length - shown.length - 1].balance, currency)}`);
  for (const e of shown) {
    const sign = e.amount >= 0 ? '+' : '−';
    lines.push(`${formatDate(e.created_at)}  ${supplierEntryLabel(e)}${supplierEntryNote(e) ? ` (${oneLine(supplierEntryNote(e))})` : ''}  ${sign}${formatMoney(Math.abs(e.amount), currency, { symbol: false })}`);
  }
  const bal = rows.length ? rows[rows.length - 1].balance : 0;
  lines.push(bal >= 0 ? `الباقي لك عندي: ${formatMoney(bal, currency)}` : `لي عندك: ${formatMoney(-bal, currency)}`);
  lines.push('إن كان عندك رقم مختلف أخبرني لنطابق الحساب.');
  return lines.join('\n');
}
