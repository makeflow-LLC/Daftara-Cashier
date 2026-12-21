// دفتر الطلبيات (نقي): طلبية تُستلم الآن — من المحل أو واتساب أو فيسبوك — وتُسلَّم لاحقًا بعد تجهيزها.
// مطبعة، مكتبة، خياطة، صيانة، حلويات: بدل دفتر ورقي بكعب للمحل وبطاقة للزبون.
//   الطلبية ليست بيعًا: لا مخزون ولا إيراد حتى تُسلَّم، فتصير فاتورة بيع عادية.
//   العربون مال دخل الصندوق مقابل التزام («عربون الطلبيات»): سند قبض، وعند التسليم يخرج بسند صرف ويُسجَّل في
//   الفاتورة بطريقته نفسها — فالدرج والدفاتر صحيحة في اليومين. المدفوع يُحسب من السندات القائمة، لا من رقم محفوظ.
import { formatMoney } from './currency.js';
import { daysBetween, dueText } from './dues.js';
import { dateTimeText } from './invoice.js';
import { cleanContact, makeCustomLine } from './cart.js';
import { matchesInvoiceNumber } from './numbering.js';

export const ORDER_STATUS = Object.freeze({ new: 'جديدة', working: 'قيد التجهيز', ready: 'جاهزة للتسليم', delivered: 'سُلّمت', cancelled: 'ملغاة' });
export const OPEN_STATUSES = Object.freeze(['new', 'working', 'ready']);
export const ORDER_CHANNELS = Object.freeze([
  { key: 'shop', name: 'المحل' }, { key: 'whatsapp', name: 'واتساب' }, { key: 'facebook', name: 'فيسبوك' },
  { key: 'instagram', name: 'إنستغرام' }, { key: 'other', name: 'غير ذلك' },
]);
export const channelName = (key) => (ORDER_CHANNELS.find((c) => c.key === key) || {}).name || '';
export const DEPOSITS = 'deposits'; // الحساب المقابل لسندات العربون (domain/accounting.js)

const text = (v, max) => String(v ?? '').trim().replace(/[ \t]+/g, ' ').slice(0, max).trim() || null;
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
export const isOpen = (o) => OPEN_STATUSES.includes(o.status);

/** حقول الطلبية بعد التنظيف (ما يكتبه البائع في النموذج). */
export function cleanOrder(o) {
  const contact = cleanContact({ phone: o.phone, address: o.address });
  return {
    customer_id: o.customer_id || null,
    customer_name: text(o.customer_name, 60),
    phone: contact.phone, address: contact.address,
    channel: ORDER_CHANNELS.some((c) => c.key === o.channel) ? o.channel : 'shop',
    title: text(o.title, 60),
    details: String(o.details ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000) || null,
    due_date: isDay(o.due_date) ? o.due_date : null,
    delivery: o.delivery === 'delivery' ? 'delivery' : 'pickup',
    total: o.total || 0,
    note: text(o.note, 200),
  };
}

/** رسالة خطأ أو null. deposit: العربون المدفوع الآن (طلبية جديدة). */
export function orderProblem(o, deposit = 0) {
  if (!o.customer_name) return 'اكتب اسم الزبون';
  if (!o.title && !o.details) return 'اكتب ما الطلبية';
  if (!Number.isSafeInteger(o.total) || o.total < 0) return 'السعر غير صحيح';
  if (!Number.isSafeInteger(deposit) || deposit < 0) return 'العربون غير صحيح';
  if (o.total > 0 && deposit > o.total) return 'العربون أكثر من السعر';
  if (o.delivery === 'delivery' && !o.address) return 'اكتب عنوان التوصيل';
  return null;
}

/**
 * ما دفعه الزبون من الطلبية حتى الآن: سندات القبض القائمة ناقص سندات الصرف القائمة (ردّ، أو خروجه إلى فاتورة التسليم).
 * vouchers: Map(id → سند). يرجع { paid, parts: [{ account, amount }] } — parts ما زال محجوزًا في كل صندوق.
 * سند أُلغي من شاشة السندات لا يُحسب؛ وسند لم يصل هذا الجهاز بعد يُحسب بمبلغه المحفوظ في الطلبية.
 */
export function orderPaid(order, vouchers = new Map()) {
  const by = new Map();
  for (const d of Array.isArray(order.deposits) ? order.deposits : []) {
    if (!d || !d.voucher_id) continue;
    const v = vouchers.get(d.voucher_id);
    if (v && (v.deleted || v.status === 'void')) continue;
    const amount = v ? v.amount : d.amount;
    if (!Number.isSafeInteger(amount) || amount <= 0) continue;
    const account = (v ? v.account : d.account) || 'drawer';
    by.set(account, (by.get(account) || 0) + (d.dir === 'out' ? -amount : amount));
  }
  const parts = [...by].filter(([, a]) => a > 0).map(([account, amount]) => ({ account, amount }));
  return { paid: Math.max(0, [...by.values()].reduce((a, b) => a + b, 0)), parts };
}

/** الباقي على الزبون عند التسليم. */
export const orderRemaining = (order, paid) => Math.max(0, (order.total || 0) - paid);

/** موعد التسليم لطلبية جارية: { days, state: 'late' | 'today' | 'soon' | 'later' } أو null (بلا موعد أو منتهية). */
export function orderDue(order, today) {
  if (!isOpen(order) || !order.due_date) return null;
  const days = daysBetween(today, order.due_date);
  return { days, state: days < 0 ? 'late' : days === 0 ? 'today' : days <= 2 ? 'soon' : 'later' };
}
/** نص الموعد: «التسليم اليوم»، «متأخرة 3 أيام»… */
export function orderDueText(order, today) {
  const d = orderDue(order, today);
  if (!d) return '';
  return d.state === 'late' ? dueText(d.days).replace('متأخر', 'متأخرة') : `التسليم ${dueText(d.days)}`;
}

/** ما يمكن فعله بالطلبية الآن. */
export function orderActions(order) {
  if (order.status === 'new') return ['working', 'ready', 'deliver', 'deposit', 'edit', 'cancel'];
  if (order.status === 'working') return ['ready', 'deliver', 'deposit', 'edit', 'cancel'];
  if (order.status === 'ready') return ['deliver', 'deposit', 'edit', 'cancel'];
  if (order.status === 'cancelled') return ['reopen'];
  return [];
}

/**
 * قائمة الطلبيات. tab: 'open' الجارية (غير الجاهزة أولًا بموعدها)، 'ready'، 'delivered'، 'cancelled'.
 * البحث: الاسم، الجوال، نوع الطلبية وتفاصيلها، رقمها. normalize: توحيد الحروف العربية.
 */
export function filterOrders(orders, { tab = 'open', query = '' } = {}, normalize = (s) => String(s || '')) {
  const q = normalize(query).trim();
  const digits = String(query).replace(/\D/g, '');
  const hit = (o) => !q || matchesInvoiceNumber(o.number || '', query)
    || [o.customer_name, o.title, o.details, o.address].some((x) => x && normalize(x).includes(q))
    || (digits.length >= 3 && o.phone && String(o.phone).replace(/\D/g, '').includes(digits));
  const inTab = (o) => (tab === 'open' ? isOpen(o) : o.status === tab);
  const list = orders.filter((o) => !o.deleted && inTab(o) && hit(o));
  const FAR = '9999-12-31';
  if (tab === 'open' || tab === 'ready') return list.sort((a, b) => (a.due_date || FAR).localeCompare(b.due_date || FAR) || (a.created_at < b.created_at ? -1 : 1));
  return list.sort((a, b) => ((a.status_at || a.updated_at || '') < (b.status_at || b.updated_at || '') ? 1 : -1));
}

/** أعداد أعلى الصفحة وتنبيهات الرئيسية: { open, ready, late, today }. */
export function orderCounts(orders, today) {
  const c = { open: 0, ready: 0, late: 0, today: 0 };
  for (const o of orders) {
    if (o.deleted || !isOpen(o)) continue;
    c.open += 1;
    if (o.status === 'ready') c.ready += 1;
    const d = orderDue(o, today);
    if (d && d.state === 'late') c.late += 1;
    if (d && d.state === 'today') c.today += 1;
  }
  return c;
}

/** ما يحتاج انتباهًا في الرئيسية: الجارية المتأخرة ثم التي موعدها اليوم أو خلال يومين (غير الجاهزة أولًا). */
export function ordersDue(orders, today) {
  return orders.filter((o) => !o.deleted && isOpen(o)).map((o) => ({ order: o, due: orderDue(o, today) }))
    .filter((x) => x.due && x.due.state !== 'later')
    .sort((a, b) => a.due.days - b.due.days || (a.order.status === 'ready') - (b.order.status === 'ready'));
}

const dayText = (d) => { const [y, m, dd] = String(d).split('-'); return `${dd}/${m}/${y}`; };

/**
 * بطاقة الزبون (وكعب المحل): بشكل الفاتورة نفسه — شاشة، صورة واتساب، طباعة. يحملها الزبون ويحضرها عند الاستلام.
 * paid: ما دفعه حتى الآن.
 */
export function orderDoc(order, shop = {}, { paid = 0, currency = 'ILS' } = {}) {
  const m = (v) => formatMoney(v, currency);
  const contact = [];
  if (order.phone) contact.push({ label: 'الجوال', value: order.phone, ltr: true });
  if (order.delivery === 'delivery' && order.address) contact.push({ label: 'العنوان', value: order.address, ltr: false });
  const rows = [];
  const body = [order.title, ...(order.details ? order.details.split('\n') : [])].map((s) => String(s || '').trim()).filter(Boolean);
  body.forEach((line, i) => rows.push({ name: line, calc: '', total: '', plain: i > 0 || !order.title }));
  const totals = [];
  if (order.total > 0) {
    totals.push({ label: 'السعر', value: m(order.total), strong: true });
    if (paid > 0) totals.push({ label: 'المدفوع (عربون)', value: m(paid) });
    totals.push({ label: order.status === 'delivered' ? 'الباقي' : 'الباقي عند الاستلام', value: m(orderRemaining(order, paid)) });
  } else if (paid > 0) totals.push({ label: 'المدفوع (عربون)', value: m(paid), strong: true });
  if (order.due_date) totals.push({ label: 'موعد التسليم', value: dayText(order.due_date) });
  totals.push({ label: 'الاستلام', value: order.delivery === 'delivery' ? 'توصيل' : 'من المحل' });
  if (order.status !== 'new') totals.push({ label: 'الحالة', value: ORDER_STATUS[order.status] });
  const cancelled = order.status === 'cancelled';
  return {
    shopName: shop.name || '', shopPhone: shop.phone || '', shopAddress: shop.address || '',
    title: `طلبية${cancelled ? ' ملغاة' : ''}`, number: order.number || '', date: dateTimeText(order.created_at),
    voided: cancelled,
    party: order.customer_name ? `الزبون: ${order.customer_name}` : '',
    contact, rows, totals,
    foot: cancelled || order.status === 'delivered' ? '' : 'أحضر هذه البطاقة عند الاستلام — شكرًا لاختياركم لنا',
    promo: null,
  };
}

/** رسالة واتساب: طلبيتك جاهزة. */
export function orderReadyText({ shopName, order, paid = 0, currency = 'ILS' }) {
  const left = orderRemaining(order, paid);
  const out = [`مرحبًا ${order.customer_name || ''}،`.replace(' ،', '،'), `طلبيتك ${order.title ? `(${order.title}) ` : ''}رقم ${order.number} جاهزة${order.delivery === 'delivery' ? ' وسنوصلها لك' : ' للاستلام'}.`];
  if (order.total > 0) out.push(left > 0 ? `الباقي: ${formatMoney(left, currency)}` : 'المبلغ مدفوع كاملًا.');
  out.push(shopName || '');
  return out.filter(Boolean).join('\n');
}

/** رسالة واتساب: استلمنا طلبيتك (بطاقة الزبون نصًّا). */
export function orderTakenText({ shopName, order, paid = 0, currency = 'ILS' }) {
  const out = [`*${shopName || ''}*`.replace('**', ''), `استلمنا طلبيتك رقم ${order.number}${order.title ? `: ${order.title}` : ''}`];
  if (order.total > 0) out.push(`السعر: ${formatMoney(order.total, currency)}`);
  if (paid > 0) out.push(`المدفوع: ${formatMoney(paid, currency)} — الباقي: ${formatMoney(orderRemaining(order, paid), currency)}`);
  if (order.due_date) out.push(`موعد التسليم: ${dayText(order.due_date)}`);
  return out.filter(Boolean).join('\n');
}

/**
 * الطلبية ← سلة بيع عند التسليم: سطر «مبلغ» باسمها وسعرها (يُعدَّل ويُضاف إليه في شاشة البيع كأي سلة)،
 * واسم الزبون وجواله وعنوانه على الفاتورة. بلا سعر: سلة فارغة يملؤها البائع.
 */
export function orderCart(order) {
  const lines = order.total > 0 ? [makeCustomLine({ name: order.title || `طلبية ${order.number}`, amount: order.total, key: `order:${order.id}:custom` })] : [];
  const contact = order.phone || (order.delivery === 'delivery' && order.address)
    ? { phone: order.phone || null, address: order.delivery === 'delivery' ? order.address || null : null } : null;
  return { lines, name: order.customer_name || null, contact, order: { id: order.id, number: order.number } };
}

/**
 * عربون الطلبية كدفعات سابقة في نافذة الدفع (تُسجَّل في الفاتورة بطريقتها نفسها، والزبون يدفع الباقي).
 * parts من orderPaid. methods: طرق الدفع. صندوق ليس طريقة دفع ← يُسجَّل تحويلًا بمعرّفه (الدفاتر تعرفه).
 */
export function orderPrior(parts, methods = []) {
  const byId = new Map(methods.map((m) => [m.id, m]));
  return parts.map((p) => {
    const m = byId.get(p.account);
    const cash = p.account === 'drawer' || (m && m.kind === 'cash');
    return { method_id: cash ? (m ? m.id : (methods.find((x) => x.kind === 'cash') || {}).id ?? null) : p.account, kind: cash ? 'cash' : 'transfer', amount: p.amount };
  });
}
