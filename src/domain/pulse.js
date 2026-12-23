// نبض المبيعات في رأس الرئيسية (نقي): أعمدة آخر 7 أيام، ومقارنة عادلة باليوم نفسه من الأسبوع الماضي حتى هذه الساعة.
import { localDay } from './offers.js';

const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
export const PULSE_DAYS = 31;

const back = (now, n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, now.getHours(), now.getMinutes(), now.getSeconds());
const net = (i) => (i.type === 'sale' ? i.total : i.type === 'sale_return' ? -i.total : 0);

/**
 * invoices: الفواتير النهائية من آخر PULSE_DAYS يومًا.
 * يرجع { days: [{ day, name, total, today }], base: مبيعات اليوم نفسه من الأسبوع الماضي حتى هذه الساعة, best: أعلى يوم سابق }.
 */
export function salesPulse(invoices, now = new Date()) {
  const byDay = new Map();
  const weekAgo = back(now, 7), weekDay = localDay(weekAgo), cut = weekAgo.getTime();
  let base = 0;
  for (const i of invoices) {
    const at = new Date(i.created_at), day = localDay(at), v = net(i);
    byDay.set(day, (byDay.get(day) || 0) + v);
    if (day === weekDay && at.getTime() <= cut) base += v;
  }
  const today = localDay(now);
  const days = Array.from({ length: 7 }, (_, k) => {
    const d = back(now, 6 - k), day = localDay(d);
    return { day, name: DAY_NAMES[d.getDay()], total: Math.max(0, byDay.get(day) || 0), today: day === today };
  });
  let best = 0, active = 0; // active: كم يومًا قبل اليوم فيه بيع
  for (const [day, total] of byDay) if (day !== today && total > 0) { active++; best = Math.max(best, total); }
  return { days, base: Math.max(0, base), best, active };
}

/**
 * سطر واحد تحت رقم اليوم: { text, tone: 'up' | 'down' | 'best' } أو null إن لم يكن ما يُقارَن به.
 * النزول يُقال بهدوء، ولا يُقال قبل أن يبدأ البيع.
 */
export function pulseLine(pulse, todayTotal, now = new Date()) {
  if (!pulse || todayTotal <= 0) return null;
  if (pulse.active >= 5 && todayTotal > pulse.best) return { text: 'أعلى يوم بيع منذ شهر 🎉', tone: 'best' };
  if (pulse.base <= 0) return null;
  const pct = Math.round((todayTotal / pulse.base - 1) * 100), name = DAY_NAMES[now.getDay()];
  if (Math.abs(pct) < 3) return { text: `مثل ${name} الماضي لهذا الوقت`, tone: 'up' };
  if (pct > 300) return { text: `أعلى بكثير من ${name} الماضي`, tone: 'up' };
  return { text: `${pct > 0 ? 'أعلى' : 'أقل'} ${Math.abs(pct)}% من ${name} الماضي لهذا الوقت`, tone: pct > 0 ? 'up' : 'down' };
}

/** ما يُقال بعد البيع: { text, party }. count: فواتير البيع اليوم ومعها هذه. party: احتفال صغير عند الأرقام المستديرة. */
export function saleCheer(count) {
  if (!(count > 0)) return { text: 'بالبركة', party: false };
  if (count === 1) return { text: 'أول بيعة اليوم — استفتاح مبارك', party: false };
  if ([10, 25, 50, 75, 100, 150, 200, 300, 400, 500].includes(count)) return { text: `الفاتورة ${count} اليوم 🎉`, party: true };
  return { text: `الفاتورة ${count} اليوم`, party: false };
}

/** أوراق النقد التي قد يعطيها الزبون لمبلغ total (بأصغر وحدة): ما يكفي ويزيد، من الأقرب. أربعة على الأكثر. minor: خانات العملة. */
const BILLS = { ILS: [10, 20, 50, 100, 200], USD: [5, 10, 20, 50, 100], EUR: [5, 10, 20, 50, 100], JOD: [1, 5, 10, 20, 50], EGP: [10, 20, 50, 100, 200] };
export function billsFor(total, currency = 'ILS', minor = 2) {
  const bills = BILLS[currency];
  if (!bills || !(total > 0)) return [];
  const one = 10 ** minor;
  return [...new Set(bills.map((b) => Math.ceil(total / (b * one)) * b * one))].filter((x) => x > total).sort((a, b) => a - b).slice(0, 4);
}
