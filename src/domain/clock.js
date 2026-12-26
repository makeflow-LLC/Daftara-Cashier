// ساعة الجهاز (نقي): كل فاتورة تُحفظ بوقت جهازها، فجهاز ساعته أو منطقته الزمنية غلط يُدخل بيع أمس في «اليوم» على
// بقية أجهزة المحل. أشهرها حاسوب يعرض الساعة الصحيحة ومنطقته الزمنية بلد آخر: يبدو سليمًا عليه، ومتقدمًا ساعات على غيره.
import { parseInvoiceNumber } from './numbering.js';

/** أقل فرق ننبّه عليه: دقائق قليلة لا تغيّر يوم الفاتورة. */
export const CLOCK_SLACK_MS = 10 * 60000;
/** طلب أبطأ من هذا لا يُقاس به: لا نعرف متى كتب الخادم وقته. */
const SLOW_MS = 15000;

/** فرق ساعة الجهاز عن الخادم (+ = الجهاز متقدم)، أو null إن لم يصلح القياس. dateHeader: ترويسة Date؛ sent وgot بساعة الجهاز. */
export function clockSkew(dateHeader, sent, got) {
  const at = Date.parse(dateHeader || '');
  if (!Number.isFinite(at) || got < sent || got - sent > SLOW_MS) return null;
  return Math.round((sent + got) / 2 - at);
}

/** «10 ساعات» و«35 دقيقة» و«3 أيام»: تقريبي يكفي ليعرف حجم الفرق. */
export function gapText(ms) {
  const min = Math.round(Math.abs(ms) / 60000);
  const say = (n, one, two, few, many) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);
  if (min < 60) return say(min, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة');
  const hours = Math.round(min / 60);
  if (hours < 48) return say(hours, 'ساعة', 'ساعتين', 'ساعات', 'ساعة');
  return say(Math.round(hours / 24), 'يوم', 'يومين', 'أيام', 'يومًا');
}

/** تنبيه لهذا الجهاز نفسه: { ahead, gap } أو null إن كانت ساعته مضبوطة أو لم تُقس بعد. */
export function ownClock(skew) {
  if (!Number.isFinite(skew) || Math.abs(skew) < CLOCK_SLACK_MS) return null;
  return { ahead: skew > 0, gap: gapText(skew) };
}

/**
 * فواتير بوقت لم يأتِ بعد: جهاز آخر في المحل ساعته متقدمة. يرجع { count, devices: حروف الأجهزة } أو null.
 * invoices: فواتير اليوم فما بعده. يُسأل عنه فقط حين لا تكون ساعة هذا الجهاز هي الغلط (ownClock).
 */
export function aheadInvoices(invoices, now = Date.now()) {
  const late = invoices.filter((i) => Date.parse(i.created_at) - now >= CLOCK_SLACK_MS);
  if (!late.length) return null;
  const devices = [...new Set(late.map((i) => parseInvoiceNumber(i.number)?.prefix).filter(Boolean))].sort();
  return { count: late.length, devices };
}
