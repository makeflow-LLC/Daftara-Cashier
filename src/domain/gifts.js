// بطاقات الهدايا وقسائم الخصم (نقي).
// بطاقة الهدية: حساب زبون خاص (source = 'gift'، ورمزها في external_ref) دُفع فيه ثمنها مقدّمًا: رصيدها رصيد له عندنا،
// فيُصرف في البيع كأي رصيد، ويعود إليها ما يُرجَع، ويدخل الدفاتر دينًا على المحل حتى يُصرف. لا جدول جديد ولا حساب آخر.
// القسيمة: رمز يعطي خصمًا على الفاتورة: settings.coupons = [{ id, code, type: 'percent'|'amount', value, min, until, limit, active }].
// ما استُعمل منها يُعدّ من الفواتير (invoice.notes.coupon = الرمز).
import { checkDigit, normalizeBarcode } from './product.js';
import { percentOf } from './money.js';
import { formatMoney } from './currency.js';
import { isDay } from './dues.js';
import { dayText } from './lots.js';

export const GIFT = 'gift';
export const isGift = (c) => !!c && c.source === GIFT;
// 99: بادئة القسائم في الباركود العالمي — لا يحملها صنف ولا ملصق ميزان
const PREFIX = '99';
export const GIFT_NAME = 'بطاقة هدية';
/** رمز بطاقة جديد من أرقام عشوائية (random: دالة ترجع 0..9): لا يُخمَّن، ولا يتكرر بين جهازين بلا إنترنت. */
export function giftCode(random) {
  let body = PREFIX;
  for (let i = 0; i < 10; i++) body += random();
  return body + checkDigit(body);
}
/** الاسم على الفاتورة: آخر أربعة أرقام فقط، فمن رأى الفاتورة لا يعرف رمز البطاقة. */
export const giftName = (code) => `${GIFT_NAME} ${String(code).slice(-4)}`;
export const giftText = ({ shopName, code, amount, currency = 'ILS' }) => [`🎁 بطاقة هدية من ${shopName}`, `قيمتها: ${formatMoney(amount, currency)}`, `رمزها: ${code}`, '', 'أرِ هذا الرمز للبائع عند الشراء. ما لا تصرفه الآن يبقى فيها.'].join('\n');

// ---------- القسائم ----------
export const cleanCode = (v) => normalizeBarcode(v).toUpperCase();
export function couponsOf(settings) {
  const list = settings && Array.isArray(settings.coupons) ? settings.coupons : [];
  return list.filter((c) => c && c.id && c.code && (c.type === 'percent' || c.type === 'amount') && Number.isSafeInteger(c.value) && c.value > 0);
}
const posOrNull = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
/** { value } أو { error }. existing: القسائم الأخرى. */
export function cleanCoupon(c, existing = []) {
  const code = cleanCode(c.code);
  if (!/^[0-9A-Z\u0621-\u064A\-.]{3,20}$/.test(code)) return { error: 'الرمز من 3 إلى 20 حرفًا أو رقمًا بلا مسافات' };
  if (existing.some((x) => x.id !== c.id && x.code === code && x.active !== false)) return { error: 'يوجد قسيمة بهذا الرمز' };
  if (c.type !== 'percent' && c.type !== 'amount') return { error: 'اختر نوع الخصم' };
  if (!posOrNull(c.value) || (c.type === 'percent' && c.value > 10000)) return { error: 'اكتب قيمة الخصم' };
  if (c.until && !isDay(c.until)) return { error: 'التاريخ غير صحيح' };
  return { value: { id: c.id, code, type: c.type, value: c.value, min: posOrNull(c.min), until: c.until || null, limit: posOrNull(c.limit), active: c.active !== false } };
}
export const findCoupon = (settings, code) => { const k = cleanCode(code); return k ? couponsOf(settings).find((c) => c.code === k && c.active !== false) || null : null; };
export const couponValue = (c, currency) => (c.type === 'percent' ? `${Number((c.value / 100).toFixed(2))}%` : formatMoney(c.value, currency));
/** سبب رفض القسيمة على هذه السلة، أو null. used: كم مرة استُعملت. */
export function couponProblem(c, { subtotal, today, used = 0, currency = 'ILS' }) {
  if (!c || c.active === false) return 'هذه القسيمة متوقفة';
  if (c.until && today > c.until) return `انتهت هذه القسيمة في ${dayText(c.until)}`;
  if (c.limit && used >= c.limit) return c.limit === 1 ? 'استُعملت هذه القسيمة من قبل' : `استُعملت هذه القسيمة ${used} مرة، وهذا حدّها`;
  if (c.min && subtotal < c.min) return `القسيمة للمشتريات من ${formatMoney(c.min, currency)} فأكثر`;
  return null;
}
/** خصم السلة من القسيمة. مبلغها لا يزيد على ثمن البضاعة. */
export const couponDiscount = (c, subtotal) => ({ type: c.type, value: c.type === 'amount' ? Math.min(c.value, subtotal) : c.value, coupon: c.code });
export function couponText(c, currency = 'ILS') {
  return [c.min ? `للمشتريات من ${formatMoney(c.min, currency)}` : null, c.until ? `حتى ${dayText(c.until)}` : 'بلا تاريخ انتهاء', c.limit ? (c.limit === 1 ? 'مرة واحدة' : `${c.limit} مرات`) : null].filter(Boolean).join(' · ');
}
/** كم فاتورة قائمة استعملت كل رمز، وبكم خصمت: Map(code → { count, discount, total }). */
export function couponUse(invoices) {
  const out = new Map();
  for (const i of invoices) {
    const code = i.notes && i.notes.coupon;
    if (!code || i.type !== 'sale' || i.status !== 'final' || i.deleted) continue;
    const x = out.get(code) || { count: 0, discount: 0, total: 0 };
    x.count++; x.discount += i.discount || 0; x.total += i.total || 0; out.set(code, x);
  }
  return out;
}
export const couponWorth = (c, subtotal) => (c.type === 'percent' ? percentOf(subtotal, c.value) : Math.min(c.value, subtotal));
