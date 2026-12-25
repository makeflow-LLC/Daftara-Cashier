// موعد سداد الفاتورة الآجلة (نقي): «ادفع بعد 30 يومًا». الموعد مع الفاتورة نفسها (invoices.notes.due = 'YYYY-MM-DD')،
// فيُطبع عليها ويتزامن معها بلا عمود جديد. مدة السداد المعتادة في settings.customerTerms للمحل:
//   { all: أيام لكل الزبائن, [معرّف الزبون]: أيام له وحده (0 = بلا موعد وإن كان للكل موعد) }
// الدفعات تسدّد الأقدم أولًا (كما في أعمار الديون): ما بقي من كل فاتورة هو ما يُطالَب به في موعدها.
import { unpaidEntries } from './ledger.js';
import { formatMoney } from './currency.js';
import { isDay, addDays, dueStatus, dueText } from './dues.js';

export const TERM_CHOICES = Object.freeze([7, 14, 30, 60]);
export const TERM_MAX = 365;

const okDays = (n) => Number.isInteger(n) && n > 0 && n <= TERM_MAX;
export const termText = (n) => (n === 7 ? 'أسبوع' : n === 14 ? 'أسبوعان' : n === 30 ? 'شهر' : n === 60 ? 'شهران' : n === 1 ? 'يوم' : n === 2 ? 'يومان' : `${n} ${n <= 10 ? 'أيام' : 'يومًا'}`);
/** «بعد شهرين»: المدة بعد «بعد» أو «خلال». */
export const afterText = (n) => `بعد ${termText(n).replace('أسبوعان', 'أسبوعين').replace('شهران', 'شهرين').replace('يومان', 'يومين')}`;

/** موعد سداد الفاتورة، أو null. */
export const dueOf = (invoice) => (isDay(invoice?.notes?.due) ? invoice.notes.due : null);

/** ملاحظات الفاتورة بعد تحديد موعدها (أو إزالته: day = null). null إن لم يبقَ فيها شيء. */
export function withDue(notes, day) {
  if (day !== null && !isDay(day)) throw new Error('التاريخ غير صحيح');
  const { due, ...rest } = notes || {};
  const next = day ? { ...rest, due: day } : rest;
  return Object.keys(next).length ? next : null;
}

/** مدة السداد لهذا الزبون بالأيام، أو null (بلا موعد). مدته هو قبل مدة المحل. */
export function termOf(settings, id) {
  const map = settings?.customerTerms || {};
  if (id && id in map) return okDays(map[id]) ? map[id] : null;
  return okDays(map.all) ? map.all : null;
}

/** نسخة جديدة من المدد بعد تغيير مدة زبون (key = معرّفه) أو كل المحل (key = 'all'). days: عدد، أو 0 = بلا موعد، أو null = كما للكل. */
export function setTerm(map, key, days) {
  const next = { ...(map || {}) };
  if (days === null || days === undefined || (key === 'all' && !days)) { delete next[key]; return next; }
  if (days !== 0 && !okDays(days)) throw new Error(`المدة بين يوم و${TERM_MAX} يومًا`);
  next[key] = days;
  return next;
}

/** موعد بيع اليوم لهذا الزبون حسب مدته، أو null. from: يوم الفاتورة. */
export function defaultDue(settings, id, from) {
  const n = termOf(settings, id);
  return n ? addDays(from, n) : null;
}

/** رسالة خطأ لموعد يُكتب لفاتورة يومها from، أو null. */
export function dueProblem(day, from) {
  if (!isDay(day)) return 'اختر تاريخ السداد';
  if (day < from) return 'موعد السداد قبل تاريخ الفاتورة';
  return null;
}

/**
 * ما بقي من فواتير زبون لها موعد. entries: كل قيوده. dues: Map(invoice_id → يوم السداد).
 * يرجع { items: [{ invoice_id, number, date, left, days, state }] الأقرب موعدًا أولًا, late: مجموع ما فات موعده, lateCount, lateDays: أقدم تأخير }.
 */
export function customerDues(entries, dues, today, { soonDays = 3 } = {}) {
  const items = [];
  for (const { entry, left } of unpaidEntries(entries)) {
    const date = entry.invoice_id ? dues.get(entry.invoice_id) : null;
    if (!date) continue;
    items.push({ invoice_id: entry.invoice_id, number: entry.note || '', date, left, ...dueStatus(date, today, soonDays) });
  }
  items.sort((a, b) => a.days - b.days || (a.number < b.number ? -1 : 1));
  const over = items.filter((x) => x.state === 'overdue');
  return { items, late: over.reduce((a, x) => a + x.left, 0), lateCount: over.length, lateDays: over.length ? -over[0].days : 0 };
}

/** «فاتورة / فاتورتان / 3 فواتير». */
export const invoicesText = (n) => (n === 1 ? 'فاتورة واحدة' : n === 2 ? 'فاتورتان' : `${n} ${n <= 10 ? 'فواتير' : 'فاتورة'}`);

/** سطر واحد عن حال الزبون: ما فات موعده، وإلا أقرب موعد. null إن لا مواعيد. */
export function duesLine(d, currency = 'ILS') {
  if (!d || !d.items.length) return null;
  if (d.late) return { tone: 'bad', text: `فات موعد ${formatMoney(d.late, currency)} (${invoicesText(d.lateCount)}) — ${dueText(d.items[0].days)}` };
  const n = d.items[0];
  return { tone: n.state === 'later' ? '' : 'warn', text: `موعد سداد ${formatMoney(n.left, currency)}: ${dueText(n.days)}` };
}

/** من فواتيره حلّت في ذلك اليوم أو قبله: [{ customer, amount, count, date (أقدمها), days }]، الأقدم أولًا. rows من customers.duesList. */
export function creditsDue(rows, day) {
  const out = [];
  for (const r of rows) {
    const list = r.dues.items.filter((x) => x.date <= day);
    if (list.length) out.push({ customer: { id: r.id, name: r.name }, amount: list.reduce((a, x) => a + x.left, 0), count: list.length, date: list[0].date, days: dueStatus(list[0].date, day).days });
  }
  return out.sort((a, b) => a.days - b.days || b.amount - a.amount);
}

/** تذكير لبق فيه أرقام الفواتير التي فات موعدها أو حلّ (حتى 5)، ثم الرصيد كله. */
export function dueReminderText({ shopName, customerName, dues, balance, currency = 'ILS' }) {
  const due = dues.items.filter((x) => x.days <= 0);
  const list = due.length ? due : dues.items.slice(0, 1);
  const day = (d) => d.split('-').reverse().join('/');
  const out = [`مرحبًا ${customerName}،`, due.length ? 'نذكّرك بفواتير حلّ موعد سدادها:' : 'نذكّرك بموعد سداد قريب:'];
  for (const x of list.slice(0, 5)) out.push(`• ${x.number ? `${x.number} — ` : ''}${formatMoney(x.left, currency)} — موعدها ${day(x.date)}`);
  if (list.length > 5) out.push(`• و${invoicesText(list.length - 5)} غيرها`);
  const sum = list.reduce((a, x) => a + x.left, 0);
  if (list.length > 1) out.push(`المجموع: ${formatMoney(sum, currency)}`);
  if (balance > sum) out.push(`رصيدك كله لدى ${shopName}: ${formatMoney(balance, currency)}`);
  out.push(balance > sum ? 'شكرًا لك.' : `شكرًا لك — ${shopName}`);
  return out.join('\n');
}
