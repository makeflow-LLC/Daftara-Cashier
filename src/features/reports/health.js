// صحة المحل: هذا الشهر مقابل الشهر الماضي (للفترة نفسها)، ماذا أفعل الآن (توصيات)، أيام وساعات الذروة،
// الزبائن المعتادون الذين غابوا، البضاعة الراكدة، والأصناف الأربح والأضعف ربحًا. الحساب في domain/health.js.
import { isGift } from '../../domain/gifts.js';
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, money, row } from '../../ui/components.js';
import { buildReport } from '../../domain/reports.js';
import { formatMoney } from '../../domain/currency.js';
import { hourLabel } from '../../domain/daily.js';
import { monthToDate, monthCompare, rhythm, lapsedCustomers, margins, healthTips, pctText, HEALTH_WEEKS, LAPSE_LOOKBACK_DAYS } from '../../domain/health.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { loadData, sliceData } from './reports.js';

const DAY = 86400000;

/** كل ما تحتاجه الشاشة (ويستعمله «اسأل دفترة» أيضًا). */
export async function loadHealth(now = new Date()) {
  const showProfit = app.can('see_profit');
  const r = monthToDate(now);
  const both = await loadData({ from: r.prev.from, to: r.cur.to }); // الشهر الماضي يسبق هذا الشهر: قراءة واحدة تكفيهما
  const [cur, prev] = [sliceData(both, r.cur), sliceData(both, r.prev)];
  const curR = buildReport(cur), prevR = buildReport(prev);
  const customers = (await app.db.customers.toArray()).filter((c) => !isGift(c));
  const inRange = (c, x) => !c.deleted && c.created_at >= x.from && c.created_at < x.to;
  const newCustomers = [customers.filter((c) => inRange(c, r.cur)).length, customers.filter((c) => inRange(c, r.prev)).length];
  const since = new Date(now.getTime() - Math.max(HEALTH_WEEKS * 7, LAPSE_LOOKBACK_DAYS) * DAY).toISOString();
  const invoices = await app.db.invoices.where('created_at').between(since, now.toISOString(), true, true).toArray();
  const rh = rhythm(invoices, { now: now.getTime() });
  const lapsed = lapsedCustomers(invoices, customers, { now: now.getTime() });
  const dead = app.can('purchases') ? (await app.inventory.assistant({ now: now.getTime() })).dead : [];
  const mg = showProfit ? margins(curR.best) : { best: [], thin: [] };
  const compare = monthCompare(curR, prevR, { newCustomers, showProfit });
  const tips = healthTips({ compare, rhythm: rh, lapsed, dead, margins: mg, uncosted: curR.uncosted, showProfit }, { currency: app.shop?.base_currency || 'ILS' });
  return { compare, rhythm: rh, lapsed, dead, margins: mg, tips, showProfit, cur: curR, prev: prevR };
}

const tipIcon = { up: 'chart', down: 'alert', warn: 'bulb', info: 'info' };

export async function renderHealth(el) {
  const body = h('div', { class: 'page health-page' }, h('p', { class: 'muted' }, 'جارٍ فحص المحل…'));
  el.append(header('صحة المحل', { back: true }), body);
  let d;
  try { d = await loadHealth(); } catch (e) { console.error(e); fill(body, h('p', { class: 'form-error' }, 'تعذّر تجهيز التقرير')); return; }
  const cur = app.shop?.base_currency || 'ILS';
  const m = (v) => formatMoney(v, cur);
  if (!d.cur.invoiceCount && !d.prev.invoiceCount && !d.rhythm.total) {
    fill(body, emptyState('pulse', 'لا مبيعات كافية بعد', 'بعد أسابيع من البيع يظهر هنا ما يجري في محلك وماذا تفعل.'));
    return;
  }
  const pct = (p, good = true) => (p === null ? h('span', { class: 'muted small' }, '—')
    : h('span', { class: `hc-pct ${p === 0 ? '' : (p > 0) === good ? 'up' : 'down'}` }, `${p > 0 ? '▲' : p < 0 ? '▼' : '='} ${Math.abs(p)}%`));
  const maxDay = Math.max(1, ...d.rhythm.weekdays.map((x) => x.avg));
  const hrs = d.rhythm.hours.map((v, i) => ({ v, i })).filter((x) => x.v > 0);
  const maxHr = Math.max(1, ...d.rhythm.hours);
  const hFrom = Math.min(8, ...hrs.map((x) => x.i)), hTo = Math.max(22, ...hrs.map((x) => x.i));

  fill(body,
    // ماذا أفعل الآن
    d.tips.length ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'ماذا يعني هذا؟'),
      h('div', { class: 'list' }, ...d.tips.map((t) => row({ icon: tipIcon[t.tone] || 'info', title: t.text, tone: t.tone === 'down' ? 'danger' : t.tone === 'warn' ? 'warn' : '', onclick: t.route ? () => navigate(t.route) : null })))) : null,

    // هذا الشهر مقابل الماضي
    h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'هذا الشهر مقابل الشهر الماضي'),
      h('p', { class: 'muted small' }, 'من أول الشهر حتى اليوم، مقابل الأيام نفسها من الشهر الماضي'),
      h('div', { class: 'card hc-table' },
        ...d.compare.map((r) => h('div', { class: 'hc-row' },
          h('span', { class: 'hc-label' }, h('strong', null, r.label), h('span', { class: 'muted small' }, 'الشهر الماضي ', r.money ? num(m(r.prev)) : num(String(r.prev)))),
          h('span', { class: 'hc-val' }, r.money ? money(r.cur) : num(String(r.cur)), pct(r.pct)))))),

    // الإيقاع
    d.rhythm.total ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'متى يشتري الناس منك؟'),
      h('p', { class: 'muted small' }, `متوسط المبيعات في آخر ${HEALTH_WEEKS} أسابيع`),
      h('div', { class: 'card' }, h('div', { class: 'hc-sub' }, 'أيام الأسبوع'),
        h('div', { class: 'bars hc-bars' }, ...d.rhythm.weekdays.map((x) => h('div', { class: 'bar-col', title: m(x.avg) },
          h('div', { class: `bar ${d.rhythm.best && x.day === d.rhythm.best.day ? '' : 'bar-soft'}`, style: { height: `${Math.max(3, Math.round((Math.max(0, x.avg) / maxDay) * 100))}%` } }),
          h('span', { class: 'bar-label' }, x.label.replace('ال', '')))))),
      hrs.length ? h('div', { class: 'card' }, h('div', { class: 'hc-sub' }, `الساعات — الذروة ${d.rhythm.peakHours.slice(0, 2).map(hourLabel).join(' و')}`),
        h('div', { class: 'bars hc-bars' }, ...Array.from({ length: hTo - hFrom + 1 }, (_, k) => hFrom + k).map((i) => h('div', { class: 'bar-col', title: `${hourLabel(i)}: ${m(d.rhythm.hours[i])}` },
          h('div', { class: `bar ${d.rhythm.peakHours.includes(i) ? '' : 'bar-soft'}`, style: { height: `${Math.max(3, Math.round((Math.max(0, d.rhythm.hours[i]) / maxHr) * 100))}%` } }),
          h('span', { class: 'bar-label num' }, i % 2 === 0 ? String(i) : ''))))) : null) : null,

    // الأربح والأضعف
    d.showProfit && d.margins.best.length ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'الأصناف الأربح هذا الشهر'),
      h('div', { class: 'list' }, ...d.margins.best.map((x) => row({ icon: 'star', title: x.name, sub: `هامش ${pctText(x.margin)} · مبيعات ${m(x.amount)}`, end: money(x.profit) })))) : null,
    d.showProfit && d.margins.thin.length ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'ربحها ضعيف أو تُباع بخسارة'),
      h('div', { class: 'list' }, ...d.margins.thin.map((x) => row({ icon: 'alert', tone: x.profit < 0 ? 'danger' : 'warn', title: x.name, sub: `هامش ${pctText(x.margin)} · مبيعات ${m(x.amount)}`, end: money(x.profit, cur, x.profit < 0 ? 'neg' : ''), onclick: x.product_id ? () => navigate(`/products/edit?id=${x.product_id}`) : null })))) : null,

    // الزبائن الغائبون
    d.lapsed.length ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'زبائن معتادون غابوا'),
      h('p', { class: 'muted small' }, 'اشتروا 3 مرات على الأقل في آخر 6 أشهر ثم انقطعوا — رسالة قصيرة تعيدهم'),
      h('div', { class: 'list' }, ...d.lapsed.slice(0, 10).map((x) => row({ icon: 'user', title: x.customer.name, sub: `آخر شراء قبل ${x.daysSince} يومًا · كان يأتي كل ${x.gap} ${x.gap <= 10 ? 'أيام' : 'يومًا'} تقريبًا · ${x.visits} زيارات`, end: money(x.spent), onclick: () => navigate(`/customers/view?id=${x.customer.id}`) })))) : null,

    // الراكد
    d.dead.length ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'بضاعة راكدة'),
      h('p', { class: 'muted small' }, `لم تُبع منذ شهرين — فيها ${m(d.dead.reduce((a, x) => a + x.value, 0))} من رأس مالك`),
      h('div', { class: 'list' }, ...d.dead.slice(0, 8).map((x) => row({ icon: 'box', title: x.p.name, sub: `بلا بيع منذ ${x.days} يومًا`, end: money(x.value), onclick: () => navigate('/inventory/assistant') })))) : null,
  );
}

/** زر «صحة المحل» في صفحة التقارير. */
export function healthBanner() {
  return h('button', { class: 'beta-banner daily-banner', type: 'button', onclick: () => navigate('/reports/health') },
    icon('pulse', 26), h('span', { class: 'row-main' }, h('strong', null, 'صحة المحل'), h('span', null, 'مقارنة بالشهر الماضي، الذروة، الزبائن الغائبون، الراكد، وماذا تفعل')), icon('chevron', 20));
}
