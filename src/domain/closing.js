// إقفال السنة المالية (نقي): تاريخ الإقفال يقفل ما قبله، وقيود الإقفال تُرحّل الربح والمسحوبات إلى رأس المال.
// الإقفالات تُحفظ في إعدادات المحل (settings.closings) فتصل كل الأجهزة:
//   [{ id, date: 'YYYY-MM-DD' (آخر يوم مقفل), closed_at, by, snap: { مفتاح الحساب: رصيده قبل قيود الإقفال } }]
// لا رصيد يُحفظ ليُستعمل: الدفاتر تبقى محسوبة من السجلات، و snap صورة للمقارنة فقط («هل تغيّر شيء بعد الإقفال؟»).
import { balances, trialBalance, incomeStatement } from './accounting.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** أول لحظة بعد يوم الإقفال (ISO، بتوقيت الجهاز): كل ما تاريخه قبلها مقفل. */
export function dayEnd(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d + 1).toISOString();
}

/** إقفالات المحل بعد التنظيف، مرتبة من الأقدم: [{ id, date, end, closed_at, by, snap }]. */
export function shopClosings(settings) {
  const list = settings && Array.isArray(settings.closings) ? settings.closings : [];
  const out = [];
  for (const c of list) {
    if (!c || !c.id || !DAY.test(String(c.date || ''))) continue;
    out.push({ id: String(c.id), date: c.date, end: dayEnd(c.date), closed_at: c.closed_at || null, by: c.by || null, snap: c.snap && typeof c.snap === 'object' ? c.snap : null });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** حدّ القفل: { day, end } لآخر إقفال، أو null إن لم يُقفل شيء. */
export function lockOf(settings) {
  const list = shopClosings(settings);
  const last = list[list.length - 1];
  return last ? { day: last.date, end: last.end } : null;
}

/** «31/12/2026» */
export const dayText = (date) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;
/** اسم الفترة المقفلة: «سنة 2026» إن انتهت آخر السنة، وإلا «الفترة حتى 30/06/2026». */
export const closingLabel = (date) => (date.endsWith('-12-31') ? `سنة ${date.slice(0, 4)}` : `الفترة حتى ${dayText(date)}`);

/** رسالة خطأ أو null. today: 'YYYY-MM-DD'. */
export function closingProblem({ date }, closings = [], today = null) {
  if (!DAY.test(String(date || ''))) return 'اختر تاريخ آخر يوم في السنة المالية';
  if (today && date >= today) return 'يُقفل حتى يوم مضى: اختر تاريخًا قبل اليوم';
  const last = closings[closings.length - 1];
  if (last && date <= last.date) return `مقفل من قبل حتى ${dayText(last.date)} — اختر تاريخًا بعده`;
  return null;
}

export const lockMessage = (day) => `السنة المالية مقفلة حتى ${dayText(day)}: لا يُسجَّل ولا يُعدَّل ولا يُلغى شيء بتاريخ قبله. صحّحه بحركة بتاريخ اليوم، أو أعد فتح السنة من «المحاسبة ← إقفال السنة المالية».`;

/** خطأ يحمل الرسالة في كل مكان تبحث فيه الشاشات (message و errors.أي_حقل). */
export function lockedError(day) {
  const message = lockMessage(day);
  return Object.assign(new Error(message), { locked: true, errors: new Proxy({}, { get: () => message }) });
}

const same = (a, b) => (a === b) || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const changed = (a, b, fields) => fields.some((f) => !same(a[f], b[f]));
// الجداول التي تاريخها يدخل الدفاتر: تاريخ السجل، والحقول التي يغيّر تعديلها قيدًا كُتب
const DATED = {
  invoices: { at: (r) => r.created_at, fields: ['status', 'total', 'tax', 'cost_total', 'type', 'deleted', 'created_at'] },
  expenses: { at: (r) => r.spent_at || r.created_at, fields: ['amount', 'category', 'method_id', 'deleted', 'spent_at'] },
  vouchers: { at: (r) => r.voucher_at || r.created_at, fields: ['amount', 'status', 'deleted', 'account', 'to_account', 'contra', 'lines', 'type', 'voucher_at', 'ref_table'] },
  payments: { at: (r) => r.created_at },
  customer_entries: { at: (r) => r.created_at },
  supplier_entries: { at: (r) => r.created_at },
  movements: { at: (r) => r.created_at },
};
const SETTLED = ['cleared', 'bounced', 'cancelled'];

/**
 * هل تمسّ هذه الكتابة فترة مقفلة؟ row: السجل كما سيُحفظ، existing: ما قبله (أو null لسجل جديد)، end: حدّ القفل (ISO).
 * سجل جديد بتاريخ مقفل ممنوع، وتعديل سجل قديم ممنوع إن غيّر ما كُتب في الدفاتر (مبلغ، حالة، حذف) — وما عداه (ملاحظة، هاتف) يمرّ.
 */
export function touchesLocked(table, row, existing, end) {
  if (!end) return false;
  const inside = (iso) => !!iso && iso < end;
  if (table === 'cheques') {
    if (!existing) return inside(row.created_at);
    if (inside(existing.created_at) && changed(existing, row, ['amount', 'direction', 'deleted', 'party_type', 'party_id', 'created_at'])) return true;
    if (!same(existing.status, row.status) || !same(existing.status_at, row.status_at) || !same(existing.account, row.account)) {
      // شيك صُرف أو رجع في سنة مقفلة لا يُتراجع عنه، وحالة جديدة لا تُؤرَّخ في سنة مقفلة
      if (SETTLED.includes(existing.status) && inside(existing.status_at || existing.updated_at)) return true;
      if (SETTLED.includes(row.status) && inside(row.status_at)) return true;
    }
    return false;
  }
  if (table === 'cash_sessions') {
    if (!existing) return inside(row.opened_at);
    if (inside(existing.closed_at) && changed(existing, row, ['opening_cash', 'counted', 'closed_at', 'opened_at', 'deleted'])) return true;
    if (inside(existing.opened_at) && changed(existing, row, ['opening_cash', 'opened_at', 'deleted'])) return true;
    return !existing.closed_at && inside(row.closed_at);
  }
  const t = DATED[table];
  if (!t) return false;
  if (!existing) return inside(t.at(row));
  return (inside(t.at(existing)) || inside(t.at(row))) && changed(existing, row, t.fields || []);
}

/**
 * أرقام فترة قبل قيود إقفالها: from (حدّ الإقفال السابق أو null) إلى end.
 * يرجع { snap: { مفتاح: رصيد (مدين موجب) }, income, expenses, net, drawings (مسحوبات صاحب المحل الصافية؛ سالب = أودع أكثر مما سحب),
 *         capitalBefore, capitalAfter (دائن موجب) }.
 * id: معرّف إقفال موجود (تُستثنى قيوده) أو null لمعاينة إقفال جديد.
 */
export function closingFigures(entries, chart, { from = null, end, id = null }) {
  const own = id ? `close:${id}:` : null;
  const list = own ? entries.filter((e) => !e.id.startsWith(own)) : entries;
  const bal = balances(list, end);
  const snap = {};
  for (const [k, v] of bal) if (v) snap[k] = v;
  const inc = incomeStatement(list, chart, { from, to: end });
  const drawings = bal.get('owner') || 0;
  const capitalBefore = -(bal.get('capital') || 0);
  return { snap, income: inc.totalIncome, expenses: inc.totalExpenses, net: inc.net, drawings, capitalBefore, capitalAfter: capitalBefore + inc.net - drawings };
}

/** ما تغيّر في فترة مقفلة منذ إقفالها: [{ key, name, code, was, now }] (فارغة = لم يتغيّر شيء). */
export function closingDrift(snap, current, chart) {
  if (!snap) return [];
  const out = [];
  for (const key of new Set([...Object.keys(snap), ...Object.keys(current)])) {
    const was = snap[key] || 0, now = current[key] || 0;
    if (was !== now) { const a = chart.info(key); out.push({ key, name: a.name, code: a.code, was, now }); }
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * نسخة المدقق لفترة مقفلة: أقسام جاهزة للتصدير (عنوان + رأس + صفوف نصية).
 * fmt(v): مبلغ نصًا. journal: أضف قيود اليومية كلها سطرًا سطرًا (لملف Excel؛ طويلة على PDF).
 */
export function auditSections(entries, chart, { from = null, end, id }, { fmt, dateText, journal = false }) {
  const own = `close:${id}:`;
  const pre = entries.filter((e) => !e.id.startsWith(own));
  const tb = trialBalance(pre, chart, { from, to: end, closing: false });
  const inc = incomeStatement(pre, chart, { from, to: end });
  const after = balances(entries, end);
  const pick = (type, sign) => {
    const rows = [];
    for (const [key, v] of after) { const a = chart.info(key); if (a.type === type && v) rows.push({ ...a, amount: sign * v }); }
    return rows.sort((a, b) => a.code.localeCompare(b.code));
  };
  const sum = (rows) => rows.reduce((a, r) => a + r.amount, 0);
  const two = (rows) => rows.map((r) => [`${r.code} ${r.name}`, fmt(r.amount)]);
  const assets = pick('asset', 1), liabilities = pick('liability', -1), equity = pick('equity', -1);
  const t = tb.totals;
  const sideOf = (v) => (v > 0 ? ' مدين' : v < 0 ? ' دائن' : '');
  const sections = [
    { title: 'ميزان المراجعة قبل الإقفال', head: ['الحساب', 'رصيد سابق', 'مدين', 'دائن', 'رصيد مدين', 'رصيد دائن'], rows: [
      ...tb.rows.map((r) => [`${r.code} ${r.name}`, r.opening ? `${fmt(Math.abs(r.opening))}${sideOf(r.opening)}` : '', fmt(r.debit), fmt(r.credit), r.closing > 0 ? fmt(r.closing) : '', r.closing < 0 ? fmt(-r.closing) : '']),
      ['المجموع', '', fmt(t.debit), fmt(t.credit), fmt(t.closingDebit), fmt(t.closingCredit)]] },
    { title: 'قائمة الدخل', head: ['البند', 'المبلغ'], rows: [
      ...inc.income.map((r) => [`${r.code} ${r.name}`, fmt(r.amount)]), ['مجموع الإيرادات', fmt(inc.totalIncome)],
      ...inc.expenses.map((r) => [`${r.code} ${r.name}`, fmt(r.amount)]), ['مجموع التكاليف والمصاريف', fmt(inc.totalExpenses)],
      [inc.net < 0 ? 'صافي الخسارة' : 'صافي الربح', fmt(Math.abs(inc.net))]] },
    { title: 'الميزانية بعد الإقفال: الأصول', head: ['الحساب', 'المبلغ'], rows: [...two(assets), ['مجموع الأصول', fmt(sum(assets))]] },
    { title: 'الميزانية بعد الإقفال: الالتزامات', head: ['الحساب', 'المبلغ'], rows: [...two(liabilities), ['مجموع الالتزامات', fmt(sum(liabilities))]] },
    { title: 'الميزانية بعد الإقفال: حقوق الملكية', head: ['الحساب', 'المبلغ'], rows: [...two(equity), ['مجموع حقوق الملكية', fmt(sum(equity))], ['الالتزامات + حقوق الملكية', fmt(sum(liabilities) + sum(equity))]] },
  ];
  const lines = (list) => list.flatMap((e) => e.lines.map((l) => [`${dateText(e.date)} ${e.number ? `${e.number} ` : ''}${e.memo}`, chart.info(l.account).name, l.debit ? fmt(l.debit) : '', l.credit ? fmt(l.credit) : '']));
  const closing = entries.filter((e) => e.id.startsWith(own));
  if (closing.length) sections.push({ title: 'قيود الإقفال', head: ['البيان', 'الحساب', 'مدين', 'دائن'], rows: lines(closing) });
  if (journal) sections.push({ title: 'قيود اليومية', head: ['البيان', 'الحساب', 'مدين', 'دائن'], rows: lines(pre.filter((e) => (!from || e.date >= from) && e.date < end)) });
  return sections;
}
