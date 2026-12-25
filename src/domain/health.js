// صحة المحل (نقي): نظرة شهرية على ما يجري — هذا الشهر مقابل الشهر الماضي (للفترة نفسها)، أيام وساعات
// الذروة، الزبائن المعتادون الذين غابوا، البضاعة الراكدة، الأصناف الأربح والأضعف ربحًا، وتوصيات بالعربية.
// الشاشة في features/reports/health.js.
import { formatMoney } from './currency.js';
import { pctChange, hourLabel } from './daily.js';

export const HEALTH_WEEKS = 8;
export const LAPSE_DAYS = 30;
export const LAPSE_LOOKBACK_DAYS = 180;
export const THIN_MARGIN_BP = 500; // ربح أقل من 5% من سعر البيع
const DAY = 86400000;
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const isSale = (i) => !i.deleted && i.status === 'final' && i.type === 'sale';
const isSaleOrReturn = (i) => !i.deleted && i.status === 'final' && (i.type === 'sale' || i.type === 'sale_return');

/**
 * المدتان: من أول هذا الشهر حتى الآن، ومن أول الشهر الماضي حتى اليوم والساعة نفسيهما (أو آخره إن كان أقصر).
 * يرجع { cur: {from, to}, prev: {from, to} } بصيغة ISO.
 */
export function monthToDate(now = new Date()) {
  const curFrom = new Date(now.getFullYear(), now.getMonth(), 1);
  const prevFrom = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevLen = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  const prevTo = new Date(prevFrom.getFullYear(), prevFrom.getMonth(), Math.min(now.getDate(), prevLen), now.getHours(), now.getMinutes(), now.getSeconds());
  return { cur: { from: curFrom.toISOString(), to: now.toISOString() }, prev: { from: prevFrom.toISOString(), to: prevTo.toISOString() } };
}

/**
 * مقارنة الشهرين: cur/prev نتيجتا buildReport، newCustomers [هذا, الماضي].
 * يرجع صفوفًا { key, label, cur, prev, pct, money, good (هل الارتفاع جيد) }.
 */
export function monthCompare(cur, prev, { newCustomers = [0, 0], showProfit = true } = {}) {
  const row = (key, label, a, b, money = true) => ({ key, label, cur: a, prev: b, pct: pctChange(a, b), money });
  return [
    row('net', 'صافي المبيعات', cur.net, prev.net),
    ...(showProfit ? [row('profit', 'ربح البضاعة', cur.profit, prev.profit)] : []),
    row('count', 'عدد الفواتير', cur.invoiceCount, prev.invoiceCount, false),
    row('avg', 'متوسط الفاتورة', cur.avgInvoice, prev.avgInvoice),
    row('newCustomers', 'زبائن جدد', newCustomers[0] || 0, newCustomers[1] || 0, false),
  ];
}

/**
 * إيقاع المحل في آخر weeks أسابيع: متوسط مبيعات كل يوم من أيام الأسبوع، ومتوسط كل ساعة في اليوم.
 * invoices: فواتير المدة (البيع والمرتجع). now: نهاية المدة.
 */
export function rhythm(invoices, { now = Date.now(), weeks = HEALTH_WEEKS } = {}) {
  const from = now - weeks * 7 * DAY;
  const days = new Array(7).fill(0);
  const hours = new Array(24).fill(0);
  let total = 0;
  for (const i of invoices) {
    if (!isSaleOrReturn(i)) continue;
    const t = Date.parse(i.created_at);
    if (t < from || t >= now) continue;
    const d = new Date(t);
    const v = (i.type === 'sale' ? 1 : -1) * i.total;
    days[d.getDay()] += v;
    hours[d.getHours()] += v;
    total += v;
  }
  const weekdays = days.map((v, k) => ({ day: k, label: AR_DAYS[k], avg: Math.round(v / weeks) }));
  const open = weekdays.filter((d) => d.avg > 0);
  const best = open.length ? open.reduce((a, b) => (b.avg > a.avg ? b : a)) : null;
  const worst = open.length > 1 ? open.reduce((a, b) => (b.avg < a.avg ? b : a)) : null;
  const perHour = hours.map((v) => Math.round(v / (weeks * 7)));
  const ranked = perHour.map((v, h) => ({ h, v })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  return { weekdays, hours: perHour, best, worst, peakHours: ranked.slice(0, 3).map((x) => x.h), total, weeks };
}

/**
 * الزبائن المعتادون الذين غابوا: اشتروا في minVisits أيام مختلفة على الأقل خلال آخر 6 أشهر، ومضى على آخر
 * زيارة lapseDays يومًا أو ضعف عادتهم (أيهما أكثر). الأعلى إنفاقًا أولًا.
 * يرجع [{ customer, visits, spent, lastAt, daysSince, gap }].
 */
export function lapsedCustomers(invoices, customers, { now = Date.now(), minVisits = 3, lapseDays = LAPSE_DAYS, lookback = LAPSE_LOOKBACK_DAYS } = {}) {
  const from = now - lookback * DAY;
  const byC = new Map();
  for (const i of invoices) {
    if (!isSale(i) || !i.customer_id) continue;
    const t = Date.parse(i.created_at);
    if (t < from || t > now) continue;
    const c = byC.get(i.customer_id) || { days: new Set(), spent: 0, first: t, last: t };
    c.days.add(new Date(t).toDateString());
    c.spent += i.total;
    c.first = Math.min(c.first, t); c.last = Math.max(c.last, t);
    byC.set(i.customer_id, c);
  }
  const cmap = new Map(customers.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const out = [];
  for (const [id, c] of byC) {
    const customer = cmap.get(id);
    if (!customer || c.days.size < minVisits) continue;
    const gap = Math.max(1, Math.round((c.last - c.first) / DAY / (c.days.size - 1)));
    const daysSince = Math.floor((now - c.last) / DAY);
    if (daysSince < Math.max(lapseDays, gap * 2)) continue;
    out.push({ customer, visits: c.days.size, spent: c.spent, lastAt: new Date(c.last).toISOString(), daysSince, gap });
  }
  return out.sort((a, b) => b.spent - a.spent);
}

/** هامش الربح بنقاط الأساس (10000 = 100%) أو null. */
export const marginBp = (it) => { const known = it.amount - (it.uncosted || 0); return known > 0 ? Math.round((it.profit / known) * 10000) : null; }; // بلا ما لا تُعرف تكلفته

/**
 * الأصناف من buildReport(...).best: الأربح (بالمبلغ) والأضعف ربحًا (هامش تحت 5% أو خسارة) بين ما يُباع فعلًا.
 */
export function margins(items, { top = 5 } = {}) {
  const sold = items.filter((x) => x.amount > 0);
  const best = [...sold].filter((x) => x.profit > 0).sort((a, b) => b.profit - a.profit).slice(0, top).map((x) => ({ ...x, margin: marginBp(x) }));
  const thin = sold.map((x) => ({ ...x, margin: marginBp(x) })).filter((x) => x.margin !== null && x.margin < THIN_MARGIN_BP)
    .sort((a, b) => b.amount - a.amount).slice(0, top);
  return { best, thin };
}

export const pctText = (bp) => `${Math.round(bp / 100)}%`;

const days = (n) => (n === 1 ? 'يومًا واحدًا' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يومًا`);
const customersText = (n) => (n === 1 ? 'زبون معتاد' : n === 2 ? 'زبونان معتادان' : n <= 10 ? `${n} زبائن معتادين` : `${n} زبونًا معتادًا`);
const itemsText = (n) => (n === 1 ? 'صنف واحد' : n === 2 ? 'صنفان' : n <= 10 ? `${n} أصناف` : `${n} صنفًا`);

/**
 * التوصيات: جمل قصيرة مرتبة بالأهمية، كل واحدة { tone: up|down|warn|info, text, route? }.
 * h: { compare, rhythm, lapsed, dead: [{p, value, days}], margins, showProfit }
 */
export function healthTips(h, { currency = 'ILS' } = {}) {
  const m = (v) => formatMoney(v, currency);
  const tips = [];
  const row = (k) => (h.compare || []).find((r) => r.key === k);
  const net = row('net');
  if (net && net.pct !== null && Math.abs(net.pct) >= 5) {
    tips.push(net.pct > 0
      ? { tone: 'up', text: `مبيعاتك هذا الشهر أعلى بـ ${net.pct}% من الفترة نفسها الشهر الماضي — استمر.` }
      : { tone: 'down', text: `مبيعاتك هذا الشهر أقل بـ ${-net.pct}% من الفترة نفسها الشهر الماضي.` });
  } else if (net && !net.prev && net.cur) tips.push({ tone: 'info', text: 'هذا أول شهر فيه مبيعات مسجّلة — المقارنة تبدأ الشهر القادم.' });
  const avg = row('avg');
  if (avg && avg.pct !== null && avg.pct <= -10) tips.push({ tone: 'warn', text: `متوسط الفاتورة نزل ${-avg.pct}% (${m(avg.cur)} بدل ${m(avg.prev)}) — اعرض صنفًا مكمّلًا عند الدفع أو عرض «اثنين بسعر».`, route: '/offers' });
  if (h.showProfit && h.margins && h.margins.thin.length) {
    const x = h.margins.thin[0];
    tips.push({ tone: 'warn', text: x.profit < 0 ? `«${x.name}» يُباع بخسارة (${m(x.profit)} هذا الشهر) — راجع سعره أو تكلفته.` : `«${x.name}» ربحه ${pctText(x.margin)} فقط من سعره — راجع سعر البيع.`, route: '/products' });
  }
  if (h.showProfit && h.uncosted > 0) tips.push({ tone: 'warn', text: `مبيعات بـ ${m(h.uncosted)} هذا الشهر بلا تكلفة مسجّلة، فلم تُحسب في الربح — حدّد تكلفتها.`, route: '/reports/costs' });
  if (h.dead && h.dead.length) {
    const value = h.dead.reduce((a, d) => a + d.value, 0);
    tips.push({ tone: 'warn', text: `${itemsText(h.dead.length)} لم تُبع منذ شهرين وفيها ${m(value)} من رأس مالك — اعمل عليها عرضًا أو أرجعها للتاجر.`, route: '/offers' });
  }
  if (h.lapsed && h.lapsed.length) {
    const top = h.lapsed[0];
    tips.push({ tone: 'warn', text: `${customersText(h.lapsed.length)} انقطعوا عن الشراء — أوّلهم ${top.customer.name} منذ ${days(top.daysSince)}. رسالة قصيرة تعيدهم.`, route: '/customers' });
  }
  const r = h.rhythm;
  if (r && r.best && r.worst && r.best.day !== r.worst.day && r.worst.avg < r.best.avg * 0.6) {
    tips.push({ tone: 'info', text: `أقوى أيامك ${r.best.label} (${m(r.best.avg)} في المتوسط) وأضعفها ${r.worst.label} (${m(r.worst.avg)}) — ${r.worst.label} وقت مناسب لعرض خاص.` });
  } else if (r && r.best) tips.push({ tone: 'info', text: `أقوى أيامك ${r.best.label} بمتوسط ${m(r.best.avg)}.` });
  if (r && r.peakHours.length) tips.push({ tone: 'info', text: `الذروة: ${r.peakHours.slice(0, 2).map(hourLabel).join(' و')} — جهّز البضاعة والموظفين قبلها.` });
  const nc = row('newCustomers');
  if (nc && nc.cur > 0) tips.push({ tone: 'up', text: `${nc.cur === 1 ? 'زبون جديد واحد' : `${nc.cur} زبائن جدد`} هذا الشهر${nc.prev ? ` (الشهر الماضي ${nc.prev})` : ''}.` });
  return tips;
}
