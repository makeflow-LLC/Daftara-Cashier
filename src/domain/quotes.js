// عروض الأسعار (نقي): «كم يكلّف هذا؟» — سلة تُحفظ بأسعارها وتُرسل للزبون (صورة واتساب أو طباعة) قبل أن يقرر.
//   العرض ليس بيعًا: لا مخزون ولا مال ولا دين. حين يوافق الزبون يتحول بضغطة إلى سلة بيع، فيدفع كأي فاتورة.
//   العرض صالح حتى تاريخ (valid_until). المفتوح يُحوَّل بأسعار العرض نفسها؛ والمنتهي يُعرض عليك: بأسعار اليوم أو بأسعار العرض.
//   سطور العرض محفوظة كما سُعّرت في السلة (بعد العروض والخصم اليدوي)، فلا تتغير إن تغيّر سعر الصنف بعدها.
import { formatMoney } from './currency.js';
import { addDays, daysBetween } from './dues.js';
import { dateTimeText } from './invoice.js';
import { cleanContact, cleanLineNote, lineTotal, makeCustomLine, makeLine } from './cart.js';
import { formatQty } from './units.js';
import { matchesInvoiceNumber } from './numbering.js';

export const QUOTE_STATUS = Object.freeze({ open: 'مفتوح', expired: 'انتهت مدته', accepted: 'صار فاتورة', cancelled: 'ملغى' });
export const VALID_DAYS = Object.freeze([3, 7, 15, 30]);
export const DEFAULT_VALID_DAYS = 7;

const text = (v, max) => String(v ?? '').trim().replace(/[ \t]+/g, ' ').slice(0, max).trim() || null;
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
const int = (v) => (Number.isSafeInteger(v) ? v : 0);
export const dayText = (d) => { const [y, m, dd] = String(d).split('-'); return `${dd}/${m}/${y}`; };

/** سطور السلة (مسعّرة بعد العروض) ← سطور العرض المحفوظة: ما يكفي لإعادة السلة وطباعة العرض. */
export function quoteLines(lines) {
  return (lines || []).map((l) => ({
    product_id: l.product_id || null, unit_id: l.unit_id || null, name: String(l.name || '').slice(0, 120), unit: l.unit || 'piece',
    factor: int(l.factor) || 1000, qty: int(l.qty), unit_price: int(l.unit_price), discount: int(l.discount),
    ...(cleanLineNote(l.note) ? { note: cleanLineNote(l.note) } : {}),
  })).filter((l) => l.qty > 0);
}

/** حقول العرض بعد التنظيف. totals: من cartTotals على سطور السلة نفسها. */
export function cleanQuote(q, totals, { today, validDays = DEFAULT_VALID_DAYS } = {}) {
  const contact = cleanContact({ phone: q.phone, address: null });
  const days = Number.isSafeInteger(validDays) && validDays > 0 && validDays <= 365 ? validDays : DEFAULT_VALID_DAYS;
  return {
    customer_id: q.customer_id || null,
    customer_name: text(q.customer_name, 60),
    phone: contact.phone,
    lines: quoteLines(q.lines),
    discount: q.discount && q.discount.value > 0 ? { type: q.discount.type === 'percent' ? 'percent' : 'amount', value: int(q.discount.value) } : null,
    subtotal: int(totals.subtotal), discount_total: int(totals.discount), tax: int(totals.tax), total: int(totals.total),
    valid_until: isDay(q.valid_until) ? q.valid_until : addDays(today, days),
    note: text(q.note, 300),
  };
}

/** رسالة خطأ أو null. */
export function quoteProblem(q) {
  if (!q.lines.length) return 'السلة فارغة — أضف ما في العرض';
  if (!q.customer_name) return 'اكتب اسم الزبون';
  if (q.total < 0) return 'المجموع غير صحيح';
  return null;
}

/** حالة العرض اليوم: open | expired | accepted | cancelled. */
export function quoteState(q, today) {
  if (q.status === 'accepted' || q.status === 'cancelled') return q.status;
  return q.valid_until && daysBetween(today, q.valid_until) < 0 ? 'expired' : 'open';
}
/** كم يومًا بقي على العرض المفتوح (0 = آخر يوم)، أو null. */
export function quoteDaysLeft(q, today) {
  return quoteState(q, today) === 'open' && q.valid_until ? daysBetween(today, q.valid_until) : null;
}
/** نص المدة: «صالح حتى 22/12/2026 (6 أيام)» … */
export function quoteValidText(q, today) {
  const s = quoteState(q, today);
  if (s === 'accepted') return 'صار فاتورة';
  if (s === 'cancelled') return 'ملغى';
  if (!q.valid_until) return '';
  if (s === 'expired') return `انتهى في ${dayText(q.valid_until)}`;
  const d = daysBetween(today, q.valid_until);
  return `صالح حتى ${dayText(q.valid_until)}${d === 0 ? ' (آخر يوم)' : d === 1 ? ' (يوم واحد)' : d === 2 ? ' (يومان)' : ` (${d} ${d <= 10 ? 'أيام' : 'يومًا'})`}`;
}

/** ما يمكن فعله بالعرض الآن. */
export function quoteActions(q, today) {
  const s = quoteState(q, today);
  if (s === 'open') return ['sell', 'edit', 'share', 'cancel'];
  if (s === 'expired') return ['sell', 'sell_fresh', 'renew', 'share', 'cancel'];
  if (s === 'cancelled') return ['reopen', 'share'];
  return ['share'];
}

/**
 * القائمة. tab: 'open' المفتوحة والمنتهية حديثًا (الأقرب انتهاءً أولًا)، 'accepted'، 'cancelled'، 'all'.
 * البحث: الاسم، الجوال، الرقم، أسماء الأصناف. normalize: توحيد الحروف العربية.
 */
export function filterQuotes(quotes, { tab = 'open', query = '', today } = {}, normalize = (s) => String(s || '')) {
  const q = normalize(query).trim();
  const digits = String(query).replace(/\D/g, '');
  const hit = (x) => !q || matchesInvoiceNumber(x.number || '', query)
    || [x.customer_name, x.note, ...(x.lines || []).map((l) => l.name)].some((s) => s && normalize(s).includes(q))
    || (digits.length >= 3 && x.phone && String(x.phone).replace(/\D/g, '').includes(digits));
  const inTab = (x) => {
    const s = quoteState(x, today);
    if (tab === 'all') return true;
    if (tab === 'open') return s === 'open' || s === 'expired';
    return s === tab;
  };
  const list = quotes.filter((x) => !x.deleted && inTab(x) && hit(x));
  if (tab === 'open') {
    // المفتوحة بمواعيد انتهائها، ثم المنتهية (الأحدث انتهاءً أولًا)
    const rank = (x) => (quoteState(x, today) === 'open' ? 0 : 1);
    return list.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.valid_until.localeCompare(b.valid_until) : b.valid_until.localeCompare(a.valid_until)));
  }
  return list.sort((a, b) => ((a.status_at || a.created_at || '') < (b.status_at || b.created_at || '') ? 1 : -1));
}

/** أعداد أعلى الصفحة: { open, expiring (خلال يومين), expired, accepted, openTotal }. */
export function quoteCounts(quotes, today) {
  const c = { open: 0, expiring: 0, expired: 0, accepted: 0, openTotal: 0 };
  for (const x of quotes) {
    if (x.deleted) continue;
    const s = quoteState(x, today);
    if (s === 'open') { c.open += 1; c.openTotal += x.total || 0; if (daysBetween(today, x.valid_until) <= 2) c.expiring += 1; }
    if (s === 'expired') c.expired += 1;
    if (s === 'accepted') c.accepted += 1;
  }
  return c;
}

/** ورقة العرض للزبون: بشكل الفاتورة نفسه (شاشة، صورة واتساب، طباعة). */
export function quoteDoc(q, shop = {}, { currency = 'ILS', today = null } = {}) {
  const m = (v) => formatMoney(v, currency);
  const totals = [];
  if (q.discount_total > 0) {
    totals.push({ label: 'المجموع', value: m(q.subtotal) });
    totals.push({ label: 'خصم', value: m(q.discount_total) });
  }
  const taxLabel = (shop.settings && shop.settings.tax && String(shop.settings.tax.name || '').trim()) || 'ضريبة القيمة المضافة';
  const onTop = q.tax > 0 && q.total > q.subtotal - q.discount_total;
  if (onTop) {
    totals.push({ label: 'قبل الضريبة', value: m(q.total - q.tax) });
    totals.push({ label: taxLabel, value: m(q.tax) });
  }
  totals.push({ label: 'الإجمالي', value: m(q.total), strong: true });
  if (q.tax > 0 && !onTop) totals.push({ label: `منها ${taxLabel}`, value: m(q.tax) });
  if (q.valid_until) totals.push({ label: 'العرض صالح حتى', value: dayText(q.valid_until) });
  if (q.note) totals.push({ label: 'ملاحظة', value: q.note });
  const state = today ? quoteState(q, today) : q.status;
  const cancelled = state === 'cancelled';
  return {
    shopName: shop.name || '', shopPhone: shop.phone || '', shopAddress: shop.address || '',
    title: `عرض سعر${cancelled ? ' ملغى' : ''}`, number: q.number || '', date: dateTimeText(q.created_at),
    voided: cancelled,
    party: q.customer_name ? `السادة: ${q.customer_name}` : '',
    contact: q.phone ? [{ label: 'الجوال', value: q.phone, ltr: true }] : [],
    rows: (q.lines || []).map((l) => ({
      name: l.name,
      calc: `${formatQty(l.qty)} × ${formatMoney(l.unit_price, currency, { symbol: false })}${l.discount ? ` − ${formatMoney(l.discount, currency, { symbol: false })}` : ''}`,
      total: m(lineTotal(l)),
      note: l.note || null,
    })),
    totals,
    foot: cancelled ? '' : 'هذا عرض سعر وليس فاتورة — الأسعار ثابتة حتى نهاية مدة العرض',
    promo: null,
  };
}

/** رسالة واتساب قصيرة مع العرض. */
export function quoteMessage({ shopName, quote, currency = 'ILS' }) {
  const out = [`مرحبًا ${quote.customer_name || ''}،`.replace(' ،', '،'), `عرض السعر رقم ${quote.number}: الإجمالي ${formatMoney(quote.total, currency)}.`];
  if (quote.valid_until) out.push(`العرض صالح حتى ${dayText(quote.valid_until)}.`);
  out.push(shopName || '');
  return out.filter(Boolean).join('\n');
}

/**
 * العرض ← سطور سلة بيع. find(line) → { product, pack, avgCost } للصنف كما هو اليوم (بالعملة الأساسية)، أو null إن حُذف.
 * fresh = false: بأسعار العرض نفسها (المفتاح يُختم ‎:custom فلا تعيد العروض والجملة تسعيره)، والتكلفة من اليوم.
 * fresh = true: بأسعار اليوم (سطر عادي تُطبَّق عليه العروض). الصنف المحذوف يبقى سطرًا بلا صنف بسعر العرض.
 */
export function quoteCartLines(quote, find, { fresh = false } = {}) {
  return (quote.lines || []).map((l, i) => {
    const hit = l.product_id ? find(l) : null;
    const note = l.note ? { note: l.note } : {};
    if (!hit) return { ...makeCustomLine({ name: l.name, amount: Math.max(1, lineTotal(l)), key: `quote:${quote.id}:${i}:custom` }), ...note };
    const line = makeLine(hit.product, { pack: hit.pack || null, qty: l.qty, avgCost: hit.avgCost ?? null, avgFine: hit.avgFine ?? null });
    if (fresh) return { ...line, ...note };
    return { ...line, ...note, key: `${line.key}:quote:${i}:custom`, unit_price: l.unit_price, discount: l.discount, wholesale: false, prices: null };
  });
}

/** العرض ← سلة بيع كاملة: السطور، الخصم العام، والزبون أو الاسم. */
export function quoteCart(quote, find, { fresh = false } = {}) {
  return {
    lines: quoteCartLines(quote, find, { fresh }),
    discount: quote.discount && quote.discount.value > 0 ? { ...quote.discount } : null,
    name: quote.customer_id ? null : quote.customer_name || null,
    contact: quote.phone && !quote.customer_id ? { phone: quote.phone, address: null } : null,
    quote: { id: quote.id, number: quote.number },
  };
}
