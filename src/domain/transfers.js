// التحويلات (نقي): فحص إشعار التحويل الذي يريه الزبون (مكرر؟ قديم؟ مبلغ ناقص؟ لغير محافظ المحل؟)،
// ثم مطابقة تحويلات المحل بكشف حساب البنك أو المحفظة. لا شيء هنا يغيّر الحسابات: العلامة تقول ما وصل وما لم يصل.
//
// الإشعار: { ref, sender, amount, currency, day, time, to, status, hash } — كلها اختيارية ما عدا أن يكون فيه شيء يُفحص.
//   amount بأصغر وحدة للعملة. day: YYYY-MM-DD، time: HH:MM. hash: بصمة ملف الصورة نفسها (SHA-256).
import { normalizeArabic } from './product.js';
import { formatMoney } from './currency.js';
import { WESTERN, cleanNumber, parseNumber, findHeaderRow, guessMapping } from './migrate.js';
import { dropCancelled } from './cash.js';

export const NOTICE = 'transfer_notice';
export const CONFIRM = 'transfer_confirm';
const MIN_REF = 4;

// ---------- التنظيف ----------
/** الرقم المرجعي للمقارنة: «REF: 1234-5678» و «١٢٣٤٥٦٧٨» ← 12345678. أقصر من 4 خانات لا يُعتد به (''). */
export function refKey(raw) {
  const s = WESTERN(String(raw ?? '')).toUpperCase().replace(/^\s*(REF(ERENCE)?|TRX|TXN|NO|ID)\b[\s.:#-]*/i, '').replace(/[^0-9A-Z]/g, '');
  return s.length >= MIN_REF && /\d/.test(s) ? s : '';
}

const nameOf = (s) => normalizeArabic(s).replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
const text = (v, max = 80) => { const t = String(v ?? '').replace(/[\u0000-\u001f\u200e\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); return t || null; };
const pad = (n) => String(n).padStart(2, '0');

/**
 * تاريخ من إشعار أو كشف: 2026-12-23، 23/12/2026، 23-12-26، «23 Dec 2026»، «23 ديسمبر 2026»، ومعه الوقت إن وُجد،
 * أو رقم تاريخ إكسل (46014). اليوم قبل الشهر كما يُكتب هنا، إلا إن استحال (12/23/2026).
 * يرجع { day, time } أو null.
 */
export function parseWhen(raw) {
  const s = normalizeArabic(WESTERN(String(raw ?? ''))).replace(/[\u200e\u200f]/g, '').trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n < 36526 || n > 73050) return null; // 2000 إلى 2099
    const d = new Date(Math.round((n - 25569) * 86400) * 1000);
    return { day: d.toISOString().slice(0, 10), time: /\./.test(s) ? d.toISOString().slice(11, 16) : null };
  }
  let y, m, d, x;
  if ((x = /(?:^|\D)(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?!\d)/.exec(s))) [y, m, d] = [x[1], x[2], x[3]].map(Number);
  else if ((x = /(?:^|\D)(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4}|\d{2})(?!\d)/.exec(s))) {
    [d, m, y] = [x[1], x[2], x[3]].map(Number);
    if (m > 12 && d <= 12) [d, m] = [m, d];
  } else if ((x = /(\d{1,2})\s*[- ]?\s*([a-z\u0621-\u064a]{2,}(?: [\u0621-\u064a]{3,})?)\s*[- ,]*\s*(\d{4})/.exec(s))) { d = Number(x[1]); m = monthOf(x[2]); y = Number(x[3]); }
  else if ((x = /([a-z\u0621-\u064a]{2,}(?: [\u0621-\u064a]{3,})?)\s+(\d{1,2})\s*,?\s+(\d{4})/.exec(s))) { d = Number(x[2]); m = monthOf(x[1]); y = Number(x[3]); }
  else return null;
  if (y < 100) y += 2000;
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (!m || y < 2000 || y > 2099 || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  return { day: `${y}-${pad(m)}-${pad(d)}`, time: parseTime(s) };
}

const MONTHS = [
  ['jan', 'يناير', 'كانون الثاني'], ['feb', 'فبراير', 'شباط'], ['mar', 'مارس', 'اذار'], ['apr', 'ابريل', 'نيسان'], ['may', 'مايو', 'ايار'], ['jun', 'يونيو', 'حزيران'],
  ['jul', 'يوليو', 'تموز'], ['aug', 'اغسطس', 'اب'], ['sep', 'سبتمبر', 'ايلول'], ['oct', 'اكتوبر', 'تشرين الاول'], ['nov', 'نوفمبر', 'تشرين الثاني'], ['dec', 'ديسمبر', 'كانون الاول'],
];
function monthOf(w) {
  return MONTHS.findIndex((names) => names.some((n, i) => (i === 0 ? w.startsWith(n) : w === normalizeArabic(n)))) + 1;
}

/** «2:05 PM» و «02:05 م» و «14:05:33» ← 14:05. null إن لا وقت. */
export function parseTime(raw) {
  const x = /(?:^|\D)(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm|ص|م|صباحا|مساء)?/i.exec(normalizeArabic(WESTERN(String(raw ?? ''))));
  if (!x) return null;
  let hh = Number(x[1]);
  const mm = Number(x[2]);
  if (hh > 23 || mm > 59) return null;
  const half = x[3] || '';
  if (/^(pm|م|مساء)$/i.test(half) && hh < 12) hh += 12;
  if (/^(am|ص|صباحا)$/i.test(half) && hh === 12) hh = 0;
  return `${pad(hh)}:${pad(mm)}`;
}

/** إشعار نظيف للحفظ، أو null إن لم يبقَ فيه ما يُفحص (لا رقم ولا مبلغ ولا صورة). */
export function cleanNotice(n) {
  if (!n) return null;
  const when = n.day && /^\d{4}-\d{2}-\d{2}$/.test(n.day) ? n.day : null;
  const out = {
    ref: text(n.ref, 40), sender: text(n.sender, 60), to: text(n.to, 60),
    amount: Number.isSafeInteger(n.amount) && n.amount > 0 ? n.amount : null,
    currency: /^[A-Z]{3}$/.test(n.currency || '') ? n.currency : null,
    day: when, time: /^\d{2}:\d{2}$/.test(n.time || '') ? n.time : null,
    status: ['done', 'pending', 'failed'].includes(n.status) ? n.status : null,
    hash: /^[0-9a-f]{64}$/.test(n.hash || '') ? n.hash : null,
  };
  for (const k of Object.keys(out)) if (out[k] === null) delete out[k];
  return out.ref || out.amount || out.hash ? out : null;
}

// ---------- الفحص ----------
/**
 * يفحص إشعارًا قبل قبوله. used: ما سُجّل من قبل [{ id, notice, at, label, amount, void }] (void = فاتورته أُلغيت).
 * ctx: { amount (المطلوب), currency, today (YYYY-MM-DD), numbers: أرقام محافظ المحل وحساباته, skip: معرّفات لا تُقارن }.
 * يرجع { level: 'stop' | 'warn' | 'ok', flags: [{ id, level, text, other? }] } — الأخطر أولًا.
 */
export function checkNotice(notice, used = [], { amount = null, currency = 'ILS', today = null, numbers = [], skip = [] } = {}) {
  const flags = [];
  const add = (level, id, msg, other = null) => flags.push({ level, id, text: msg, ...(other ? { other } : {}) });
  const key = refKey(notice.ref);
  const others = used.filter((u) => u.notice && !skip.includes(u.id));
  const same = others.filter((u) => (key && refKey(u.notice.ref) === key) || (notice.hash && u.notice.hash === notice.hash))
    .sort((a, b) => (!!a.void - !!b.void) || (a.at < b.at ? 1 : -1));
  if (same.length) {
    const o = same[0];
    if (o.void) add('warn', 'reused-void', `سُجّل هذا الإشعار من قبل على ${o.label}، وأُلغيت بعدها`, o);
    else add('stop', 'dup', `هذا الإشعار مستعمل من قبل: ${o.label}`, o);
  } else {
    const twin = others.find((u) => !u.void && isTwin(notice, u.notice, key));
    if (twin) add('warn', 'twin', `يشبه إشعارًا سُجّل من قبل (المبلغ والوقت أو المرسل نفسه): ${twin.label}`, twin);
  }
  if (notice.status === 'failed') add('stop', 'failed', 'الإشعار يقول إن التحويل لم ينجح');
  else if (notice.status === 'pending') add('warn', 'pending', 'الإشعار يقول إن التحويل قيد التنفيذ، ولم يكتمل بعد');
  if (notice.amount && amount !== null) {
    if (notice.currency && notice.currency !== currency) add('warn', 'currency', `الإشعار بعملة أخرى: ${formatMoney(notice.amount, notice.currency)}`);
    else if (notice.amount < amount) add('warn', 'short', `المبلغ في الإشعار أقل من المطلوب بـ ${formatMoney(amount - notice.amount, currency)}`);
    else if (notice.amount > amount) add('ok', 'more', `المبلغ في الإشعار أكثر من المطلوب بـ ${formatMoney(notice.amount - amount, currency)}`);
  }
  if (notice.day && today) {
    const days = Math.round((Date.parse(today) - Date.parse(notice.day)) / 86400000);
    if (days >= 1) add('warn', 'old', days === 1 ? 'تاريخ الإشعار أمس، لا اليوم' : days === 2 ? 'الإشعار قبل يومين' : `الإشعار قديم: قبل ${days} ${days <= 10 ? 'أيام' : 'يومًا'}`);
    else if (days < 0) add('warn', 'future', 'تاريخ الإشعار بعد اليوم — راجعه');
  }
  if (notice.to && numbers.length && !isOurs(notice.to, numbers)) add('warn', 'other-account', 'الرقم المحوَّل إليه ليس من أرقام محافظ المحل المسجّلة');
  if (!key) add('ok', 'noref', 'بلا رقم مرجعي: كشف التكرار أضعف، فاكتب الرقم إن كان ظاهرًا');
  const order = { stop: 0, warn: 1, ok: 2 };
  flags.sort((a, b) => order[a.level] - order[b.level]);
  return { level: flags[0] && flags[0].level !== 'ok' ? flags[0].level : 'ok', flags };
}

/** المبلغ نفسه، ومعه الدقيقة نفسها، أو المرسل واليوم نفسهما — ورقمان مرجعيان مختلفان يعنيان حوالتين. */
function isTwin(a, b, key) {
  if (!a.amount || a.amount !== b.amount || !a.day || a.day !== b.day) return false;
  if (key && refKey(b.ref)) return false;
  if (a.time && b.time) return a.time === b.time;
  return !!(a.sender && b.sender && nameOf(a.sender) === nameOf(b.sender));
}

/** هل «to» في الإشعار من أرقام المحل؟ إشعار بلا رقم (اسم فقط، أو رقم مخفي بنجوم) لا يُحكم عليه. */
function isOurs(to, numbers) {
  const s = WESTERN(String(to));
  if (/[*xX•●]{2,}/.test(s)) return true;
  const runs = s.replace(/[\s-]/g, '').match(/\d{6,}/g);
  if (!runs) return true;
  const tail = (x) => String(x).replace(/\D/g, '').slice(-8);
  return numbers.some((n) => { const t = tail(n); return t.length >= 6 && runs.some((r) => r.endsWith(t) || t.endsWith(r.slice(-8))); });
}

/** إشعارات حُملت من دفعة إلى أخرى (تعديل فاتورة أو دفعة): الأصل لا يُحسب استعمالًا ثانيًا. */
const carriedFrom = (logs) => new Set(logs.filter((a) => a.action === NOTICE && a.data?.from).map((a) => a.data.from));

// ---------- قائمة التحويلات ----------
/**
 * كل تحويل دخل على المحل ولم يُلغَ، مع إشعاره وحالته.
 * payments: الدفعات. logs: سجل العمليات. reverses: Map(حركة تصحيح ← دفعتها) كما في الصندوق.
 * labelOf(p): وصف الدفعة («فاتورة A-0012»). purchases: معرّفات فواتير الشراء (مرتجع الشراء ليس تحويلًا من زبون).
 * يرجع { rows: [...الأحدث أولًا], used: كل الإشعارات للمقارنة (ومنها ما أُلغيت فاتورته) }.
 */
export function transferList({ payments, logs, reverses = new Map(), labelOf = () => '' }) {
  const all = payments.filter((p) => p.method_kind === 'transfer');
  const live = new Set(dropCancelled(all, reverses).live.filter((p) => p.direction === 'in').map((p) => p.id));
  const byTime = [...logs].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  const notices = new Map(), states = new Map();
  for (const a of byTime) {
    if (a.action === NOTICE) notices.set(a.entity_id, a);
    else if (a.action === CONFIRM) states.set(a.entity_id, a);
  }
  const carried = carriedFrom(byTime);
  const byId = new Map(all.map((p) => [p.id, p]));
  const used = [...notices.values()].filter((a) => !carried.has(a.entity_id)).map((a) => {
    const p = byId.get(a.entity_id);
    return { id: a.entity_id, notice: a.data || {}, at: p?.created_at || a.created_at, amount: p?.amount ?? null, label: p ? labelOf(p) : 'دفعة سابقة', void: p ? !live.has(p.id) : false };
  });
  const rows = all.filter((p) => live.has(p.id)).map((p) => {
    const n = notices.get(p.id)?.data || null;
    const c = states.get(p.id);
    const state = c && ['arrived', 'missing'].includes(c.data?.state) ? c.data.state : null;
    return {
      id: p.id, at: p.created_at, amount: p.amount, fee: p.fee || 0,
      value: p.amount_currency ?? p.amount, currency: p.amount_currency ? p.currency : null,
      method_id: p.method_id, invoice_id: p.invoice_id || null, customer_id: p.customer_id || null, supplier_id: p.supplier_id || null, user_id: p.created_by ?? null,
      label: labelOf(p), notice: n, state, stateBy: c && state ? c.data.by || 'manual' : null, stateAt: c && state ? c.created_at : null, dup: [],
    };
  }).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  // المكرر بين ما سُجّل فعلًا: جهازان بلا إنترنت، أو قُبل رغم التنبيه
  const groups = new Map();
  for (const r of rows) for (const k of keysOf(r.notice)) groups.set(k, [...(groups.get(k) || []), r]);
  for (const g of groups.values()) if (g.length > 1) for (const r of g) for (const o of g) if (o !== r && !r.dup.includes(o.id)) r.dup.push(o.id);
  return { rows, used };
}
const keysOf = (n) => (n ? [refKey(n.ref) && `r:${refKey(n.ref)}`, n.hash && `h:${n.hash}`].filter(Boolean) : []);

/** مجاميع القائمة: { count, total, arrived, waiting, missing, dup }. */
export function transferTotals(rows) {
  const s = (f) => rows.filter(f).reduce((a, r) => a + r.amount, 0);
  return {
    count: rows.length, total: s(() => true), arrived: s((r) => r.state === 'arrived'), waiting: s((r) => !r.state), missing: s((r) => r.state === 'missing'),
    dup: rows.filter((r) => r.dup.length).length,
  };
}

// ---------- كشف الحساب ----------
const col = (key, label, hints, not = [], extra = {}) => Object.freeze({ key, label, hints: hints.map(normalizeArabic), not: not.map(normalizeArabic), ...extra });
export const STATEMENT_FIELDS = Object.freeze([
  col('date', 'التاريخ', ['تاريخ الحركة', 'تاريخ العملية', 'تاريخ المعاملة', 'تاريخ القيد', 'التاريخ', 'تاريخ', 'transaction date', 'posting date', 'trans date', 'date'], ['استحقاق', 'حق', 'value', 'due'], { required: true }),
  col('credit', 'الداخل (دائن)', ['دائن', 'ايداع', 'ايداعات', 'الوارد', 'وارد', 'المبلغ الدائن', 'له', 'credit', 'deposit', 'deposits', 'money in', 'paid in'], ['مدين', 'رصيد', 'balance', 'debit']),
  col('debit', 'الخارج (مدين)', ['مدين', 'سحب', 'سحوبات', 'الصادر', 'صادر', 'المبلغ المدين', 'عليه', 'debit', 'withdrawal', 'withdrawals', 'money out', 'paid out'], ['دائن', 'رصيد', 'balance', 'credit']),
  col('amount', 'المبلغ (عمود واحد)', ['مبلغ الحركة', 'مبلغ العملية', 'المبلغ', 'مبلغ', 'القيمة', 'قيمة', 'transaction amount', 'amount'], ['مدين', 'دائن', 'رصيد', 'عمول', 'رسوم', 'balance', 'debit', 'credit', 'fee']),
  col('ref', 'الرقم المرجعي', ['الرقم المرجعي', 'رقم المرجع', 'المرجع', 'مرجع', 'رقم الحركة', 'رقم العملية', 'رقم المعاملة', 'رقم المستند', 'رقم السند', 'transaction id', 'reference number', 'reference no', 'reference', 'trx id', 'ref no', 'ref'], ['حساب', 'account']),
  col('text', 'البيان', ['البيان', 'بيان', 'الوصف', 'وصف', 'التفاصيل', 'تفاصيل', 'شرح', 'المرسل', 'اسم المرسل', 'ملاحظات', 'description', 'details', 'narrative', 'narration', 'particulars', 'remarks', 'sender', 'from'], ['رقم', 'تاريخ']),
]);

/** يفهم أعمدة كشف الحساب: { headerRow, dataStart, headers, mapping, width }. ما لم يُعرف = ‎-1. */
export function analyzeStatement(rows, headerRow = null) {
  const width = rows.reduce((a, r) => Math.max(a, r.length), 0);
  const at = headerRow === null ? findHeaderRow(rows, STATEMENT_FIELDS) : headerRow;
  const headers = Array.from({ length: width }, (_, i) => (at >= 0 ? String((rows[at] || [])[i] ?? '').trim() : ''));
  const mapping = guessMapping(headers, STATEMENT_FIELDS);
  const dataStart = at + 1;
  // عمود تاريخ بلا عنوان نعرفه: الذي أكثر خلاياه تواريخ
  if (mapping.date < 0) {
    const sample = rows.slice(dataStart, dataStart + 40);
    let best = 0;
    for (let c = 0; c < width; c++) {
      const hits = sample.filter((r) => /[-/.]|[a-z\u0621-\u064a]/i.test(String(r[c] ?? '')) && parseWhen(r[c])).length;
      if (hits > best && hits >= Math.max(1, sample.length * 0.5) && !Object.values(mapping).includes(c)) { best = hits; mapping.date = c; }
    }
  }
  return { headerRow: at, dataStart, headers, mapping, width };
}

/** هل تكفي هذه الأعمدة للمطابقة؟ */
export const statementReady = (m) => m.date >= 0 && (m.credit >= 0 || m.amount >= 0);

/**
 * أسطر الداخل فقط من الكشف: [{ i, day, time, amount, ref, text }]. minor: خانات العملة العشرية.
 * عمود مبلغ واحد: السالب خارج. يرجع { lines, out: عدد الخارج, skipped: أسطر فيها مبلغ بلا تاريخ مفهوم, from, to }.
 */
export function statementLines(rows, mapping, { dataStart = 1, minor = 2 } = {}) {
  const cell = (r, k) => (mapping[k] >= 0 ? String(r[mapping[k]] ?? '').trim() : '');
  const lines = [];
  let out = 0, skipped = 0;
  rows.slice(dataStart).forEach((r, i) => {
    const credit = mapping.credit >= 0 ? parseNumber(cell(r, 'credit'), minor) : null;
    const debit = mapping.debit >= 0 ? parseNumber(cell(r, 'debit'), minor) : null;
    let amount = credit ? Math.abs(credit) : null;
    if (!amount && mapping.credit < 0) { const v = parseNumber(cell(r, 'amount'), minor); amount = v; if (debit) amount = -Math.abs(debit); }
    if (!amount) { if (debit) out++; return; }
    if (amount < 0) { out++; return; }
    const when = parseWhen(cell(r, 'date'));
    if (!when) { if (cleanNumber(cell(r, 'date')) === null) skipped++; return; }
    lines.push({ i, day: when.day, time: when.time, amount, ref: text(cell(r, 'ref'), 60), text: text(cell(r, 'text'), 160) });
  });
  const days = lines.map((l) => l.day).sort();
  return { lines, out, skipped, from: days[0] || null, to: days[days.length - 1] || null };
}

const dayDiff = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

/**
 * يطابق تحويلات المحل (rows من transferList) بأسطر الكشف، واحدًا لواحد:
 *   1) بالرقم المرجعي (في عمود المرجع أو داخل البيان) — ولو اختلف المبلغ، ويُذكر الفرق.
 *   2) بالمبلغ (أو المبلغ ناقص رسومه) في حدود days يومًا: من ذُكر اسمه في البيان أولًا، ثم الأقرب تاريخًا.
 * dayOf(iso) ← اليوم المحلي. يرجع { matched: [{ row, line, by, diff }], missing, early, extra }:
 *   missing: ضمن مدة الكشف ولم يظهر. early: خارج مدته أو في آخر يوم منه، فقد يصل بعده. extra: وصل البنك ولا يقابله شيء.
 */
export function matchStatement(rows, lines, { days = 3, dayOf = (iso) => iso.slice(0, 10), from = null, to = null } = {}) {
  const freeRows = new Set(rows), freeLines = new Set(lines);
  const matched = [];
  const take = (row, line, by) => { freeRows.delete(row); freeLines.delete(line); matched.push({ row, line, by, diff: line.amount - row.value }); };
  const okAmount = (r, l) => l.amount === r.value || (r.fee > 0 && l.amount === r.value - r.fee);
  const has = (l, key) => refKey(l.ref) === key || (key.length >= 6 && WESTERN(`${l.ref || ''} ${l.text || ''}`).toUpperCase().replace(/[^0-9A-Z\s]/g, '').split(/\s+/).includes(key));
  for (const r of rows) {
    const key = refKey(r.notice?.ref);
    if (!key) continue;
    const hits = [...freeLines].filter((l) => has(l, key));
    const l = hits.find((x) => okAmount(r, x)) || hits[0];
    if (l) take(r, l, 'ref');
  }
  // كل الأزواج الممكنة بالمبلغ، والأقوى أولًا: بهذا لا يأخذ تحويلٌ سطرَ غيره الأقرب إليه
  const pairs = [];
  for (const r of freeRows) {
    const day = r.notice?.day || dayOf(r.at);
    const who = [r.notice?.sender, r.customer].filter(Boolean).map(nameOf).filter((n) => n.length >= 3);
    for (const l of freeLines) {
      const gap = dayDiff(day, l.day);
      if (gap > days || !okAmount(r, l)) continue;
      // رقمان مرجعيان مختلفان ظاهران: حوالتان مختلفتان
      if (refKey(r.notice?.ref) && refKey(l.ref) && l.amount === r.value && refKey(r.notice.ref).length === refKey(l.ref).length) continue;
      const named = who.some((n) => nameOf(l.text || '').includes(n));
      pairs.push({ r, l, score: gap - (named ? 10 : 0) - (l.amount === r.value ? 0.5 : 0) });
    }
  }
  pairs.sort((a, b) => a.score - b.score || (a.r.at < b.r.at ? -1 : 1) || a.l.i - b.l.i);
  for (const p of pairs) if (freeRows.has(p.r) && freeLines.has(p.l)) take(p.r, p.l, 'amount');
  const lo = from || lines.reduce((a, l) => (!a || l.day < a ? l.day : a), null);
  const hi = to || lines.reduce((a, l) => (!a || l.day > a ? l.day : a), null);
  const missing = [], early = [];
  for (const r of rows) {
    if (!freeRows.has(r)) continue;
    const day = dayOf(r.at);
    if (lo && day >= lo && day < hi) missing.push(r); else early.push(r);
  }
  return { matched, missing, early, extra: lines.filter((l) => freeLines.has(l)), from: lo, to: hi };
}
