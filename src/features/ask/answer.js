// «اسأل دفترة»: يحسب الإجابة من بيانات المحل على الجهاز، حسب صلاحيات من يسأل.
// الفهم في domain/ask.js. الإجابة: { text, rows?: [{ title, sub, end }], route?, routeLabel? }.
import { drawerName } from '../cash/names.js';
import { understand, findByName, countOf, EXAMPLES } from '../../domain/ask.js';
import { buildReport, periodRange, allUncosted } from '../../domain/reports.js';
import { formatMoney } from '../../domain/currency.js';
import { formatQty, unit as unitOf } from '../../domain/units.js';
import { stockCost, stockValue } from '../../domain/stock.js';
import { pctChange, hourLabel } from '../../domain/daily.js';
import { monthToDate, rhythm, lapsedCustomers, HEALTH_WEEKS, LAPSE_LOOKBACK_DAYS } from '../../domain/health.js';
import { daysLeftText } from '../../domain/inventory.js';
import { normalizeArabic } from '../../domain/product.js';
import { staffName } from '../../domain/staff.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { loadData } from '../reports/reports.js';
import { loadHealth } from '../reports/health.js';

const DAY = 86400000;
const shiftDay = (day, n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return localDay(d); };

/** المدة ومدة المقارنة بها. */
function ranges(kind, now = new Date()) {
  const today = localDay(now);
  const day = (d) => periodRange('custom', now, { from: d, to: d });
  switch (kind) {
    case 'yesterday': return { cur: { ...day(shiftDay(today, -1)), label: 'أمس' }, prev: day(shiftDay(today, -2)), vs: 'عن أول أمس' };
    case 'week': return { cur: { ...periodRange('week', now), label: 'آخر 7 أيام' }, prev: periodRange('custom', now, { from: shiftDay(today, -13), to: shiftDay(today, -7) }), vs: 'عن الأسبوع الذي قبله' };
    case 'month': { const r = monthToDate(now); return { cur: { ...periodRange('month', now), label: 'هذا الشهر' }, prev: r.prev, vs: 'عن الفترة نفسها الشهر الماضي' }; }
    case 'lastMonth': return { cur: periodRange('lastMonth', now), prev: null };
    case 'year': return { cur: periodRange('year', now), prev: null };
    default: return { cur: { ...day(today), label: 'اليوم' }, prev: day(shiftDay(today, -1)), vs: 'عن أمس' };
  }
}

const NO = (what) => ({ text: `لا تملك صلاحية ${what} — اطلبها من صاحب المحل.` });

export async function answer(question, now = new Date()) {
  const cur = app.shop?.base_currency || 'ILS';
  const m = (v) => formatMoney(v, cur);
  const [products, customers, suppliers] = await Promise.all([app.inventory.productsWithStock(), app.db.customers.toArray(), app.db.suppliers.toArray()]);
  const live = (xs) => xs.filter((x) => !x.deleted);
  const names = {
    products: live(products).map((p) => normalizeArabic(p.name)),
    customers: live(customers).map((c) => normalizeArabic(c.name)),
    suppliers: live(suppliers).map((s) => normalizeArabic(s.name)),
  };
  const u = understand(question, names);
  const r = ranges(u.period?.kind, now);
  const label = r.cur.label;
  const report = async (x) => buildReport(await loadData(x));
  const change = (a, b) => { const p = pctChange(a, b); return p === null || !r.vs ? '' : p === 0 ? ` — مثل ${r.vs.replace('عن ', '')}` : ` — ${p > 0 ? 'أعلى' : 'أقل'} بـ ${Math.abs(p)}% ${r.vs}`; };
  const findProduct = () => findByName(live(products), u.name);

  switch (u.intent) {
    case 'help':
      return { text: 'أجيبك من دفاتر محلك مباشرة، بلا إنترنت. جرّب مثلًا:', rows: EXAMPLES.slice(0, 8).map((e) => ({ title: e, ask: true })) };

    case 'sales': case 'avg': case 'profit': {
      if (u.intent === 'profit' && !app.can('see_profit')) return NO('رؤية الأرباح');
      const [a, b] = await Promise.all([report(r.cur), r.prev ? report(r.prev) : null]);
      if (u.name) {
        const hit = findProduct()[0];
        const it = hit && a.best.find((x) => x.product_id === hit.id);
        if (!hit) return { text: `لم أجد صنفًا اسمه «${u.name}».` };
        if (!it) return { text: `لم يُبع شيء من «${hit.name}» ${label}.` };
        if (u.intent === 'profit' && allUncosted(it)) return { text: `بعت من «${hit.name}» ${label} بـ ${m(it.amount)}، ولا أعرف ربحها: لا تكلفة مسجّلة لهذا الصنف. حدّدها فيُحسب.`, route: '/reports/costs', routeLabel: 'مبيعات بلا تكلفة' };
        return u.intent === 'profit'
          ? { text: `ربحك من «${hit.name}» ${label}: ${m(it.profit)} من مبيعات ${m(it.amount)} (${formatQty(it.qty)} ${unitOf(it.unit).short}).` }
          : { text: `بعت من «${hit.name}» ${label}: ${formatQty(it.qty)} ${unitOf(it.unit).short} بـ ${m(it.amount)}.` };
      }
      if (u.intent === 'avg') return { text: `متوسط الفاتورة ${label}: ${m(a.avgInvoice)} من ${countOf(a.invoiceCount, 'فاتورة')}${b ? change(a.avgInvoice, b.avgInvoice) : ''}.` };
      if (u.intent === 'profit') {
        const net = a.netProfit;
        return {
          text: `ربح البضاعة ${label}: ${m(a.profit)}${b ? change(a.profit, b.profit) : ''}. بعد المصاريف (${m(a.expensesTotal)})${a.damageTotal ? ` والتالف (${m(a.damageTotal)})` : ''}: ${net < 0 ? 'صافي خسارة' : 'صافي ربح'} ${m(Math.abs(net))}.${a.uncosted > 0 ? ` وبعت بـ ${m(a.uncosted)} بلا تكلفة مسجّلة، فلم أحسبها ربحًا.` : ''}`,
          ...(a.uncosted > 0 ? { route: '/reports/costs', routeLabel: 'حدّد تكلفتها' } : { route: '/reports', routeLabel: 'التقارير' }),
        };
      }
      if (!a.invoiceCount && !a.returnCount) return { text: `لا مبيعات مسجّلة ${label}.` };
      return {
        text: `بعت ${label} بـ ${m(a.net)} صافي في ${countOf(a.invoiceCount, 'فاتورة')}${b ? change(a.net, b.net) : ''}.${a.returnsTotal ? ` المرتجع ${m(a.returnsTotal)}.` : ''}`,
        rows: a.best.slice(0, 3).map((x) => ({ title: x.name, sub: `${formatQty(x.qty)} ${unitOf(x.unit).short}`, end: m(x.amount) })),
        route: u.period?.kind === 'today' || !u.period ? '/reports/daily' : '/reports', routeLabel: u.period?.kind === 'today' || !u.period ? 'تقرير اليوم' : 'التقارير',
      };
    }

    case 'expenses': {
      if (!app.can('reports')) return NO('التقارير');
      const rr = u.period ? r : ranges('month', now);
      const a = await report(rr.cur);
      if (!a.expensesTotal) return { text: `لا مصاريف مسجّلة ${rr.cur.label}.`, route: '/expenses', routeLabel: 'المصاريف' };
      return { text: `مصاريف ${rr.cur.label}: ${m(a.expensesTotal)}.`, rows: a.expensesByCategory.slice(0, 6).map((c) => ({ title: c.name, sub: `${c.count} مرة`, end: m(c.total) })), route: '/expenses', routeLabel: 'المصاريف' };
    }

    case 'best': {
      const rr = u.period ? r : ranges('week', now);
      const a = await report(rr.cur);
      if (!a.best.length) return { text: `لا مبيعات ${rr.cur.label}.` };
      return { text: `الأكثر مبيعًا ${rr.cur.label}: «${a.best[0].name}» بـ ${m(a.best[0].amount)}.`, rows: a.best.slice(0, 6).map((x, i) => ({ title: `${i + 1}. ${x.name}`, sub: `${formatQty(x.qty)} ${unitOf(x.unit).short}`, end: m(x.amount) })) };
    }

    case 'dead': {
      if (!app.can('purchases')) return NO('المشتريات والمخزون');
      const dead = (await app.inventory.assistant({ now: now.getTime() })).dead;
      if (!dead.length) return { text: 'لا بضاعة راكدة: كل صنف عندك انباع منه شيء في آخر شهرين ✓' };
      return { text: `${countOf(dead.length, 'صنف')} بلا بيع منذ شهرين، فيها ${m(dead.reduce((s, x) => s + x.value, 0))} من رأس مالك. اعمل عليها عرضًا أو أرجعها للتاجر.`, rows: dead.slice(0, 6).map((x) => ({ title: x.p.name, sub: `بلا بيع منذ ${x.days} يومًا`, end: m(x.value) })), route: '/offers', routeLabel: 'العروض' };
    }

    case 'reorder': {
      const [as, alerts] = await Promise.all([app.can('purchases') ? app.inventory.assistant({ now: now.getTime() }) : { soon: [] }, app.inventory.alerts({ expiry: false })]);
      const soon = as.soon.filter((x) => x.p.qty > 0);
      const rows = [
        ...alerts.out.slice(0, 5).map((p) => ({ title: p.name, sub: 'نفد', tone: 'danger' })),
        ...soon.slice(0, 6).map((x) => ({ title: x.p.name, sub: `${daysLeftText(x.daysLeft)} — اطلب ${formatQty(x.qty)}` })),
      ];
      if (!rows.length) return { text: 'لا شيء نفد ولا شيء يخلص قريبًا ✓' };
      return { text: `${alerts.out.length ? `نفد ${countOf(alerts.out.length, 'صنف')}` : ''}${alerts.out.length && soon.length ? '، و' : ''}${soon.length ? `${countOf(soon.length, 'صنف')} يخلص قريبًا حسب سرعة البيع` : ''}.`, rows, route: '/inventory/assistant', routeLabel: 'مساعد الطلب' };
    }

    case 'customerDebt': {
      if (!app.can('see_debts')) return NO('رؤية الديون');
      const list = await app.customers.list();
      if (u.name) {
        const hit = findByName(list, u.name);
        if (!hit.length) return { text: `لم أجد زبونًا اسمه «${u.name}».` };
        const c = hit[0];
        const more = hit.length > 1 ? ` (وجدت أيضًا: ${hit.slice(1, 3).map((x) => x.name).join('، ')})` : '';
        const t = c.balance > 0 ? `على ${c.name}: ${m(c.balance)}` : c.balance < 0 ? `لـ ${c.name} عندك: ${m(-c.balance)}` : `حساب ${c.name} صافٍ، لا دين عليه`;
        return { text: `${t}.${more}`, route: `/customers/view?id=${c.id}`, routeLabel: 'حساب الزبون' };
      }
      const owing = list.filter((c) => c.balance > 0);
      if (!owing.length) return { text: 'لا ديون لك عند أحد ✓' };
      const total = owing.reduce((s, c) => s + c.balance, 0);
      return { text: `ديون الزبائن لك: ${m(total)} (${countOf(owing.length, 'زبون')}). أكثرهم: ${owing[0].name} (${m(owing[0].balance)}).`, rows: owing.slice(0, 6).map((c) => ({ title: c.name, end: m(c.balance), route: `/customers/view?id=${c.id}` })), route: '/customers', routeLabel: 'الزبائن' };
    }

    case 'supplierDebt': {
      if (!app.can('purchases')) return NO('المشتريات');
      const list = await app.inventory.suppliers();
      if (u.name) {
        const hit = findByName(list, u.name)[0];
        if (!hit) return { text: `لم أجد تاجرًا اسمه «${u.name}».` };
        return { text: hit.balance > 0 ? `عليك لـ ${hit.name}: ${m(hit.balance)}.` : hit.balance < 0 ? `لك عند ${hit.name}: ${m(-hit.balance)}.` : `حسابك مع ${hit.name} صافٍ.`, route: `/suppliers/view?id=${hit.id}`, routeLabel: 'حساب التاجر' };
      }
      const owing = list.filter((s) => s.balance > 0);
      if (!owing.length) return { text: 'لا شيء عليك للتجار ✓' };
      return { text: `مجموع ما عليك للتجار: ${m(owing.reduce((s, x) => s + x.balance, 0))} (${countOf(owing.length, 'تاجر')}).`, rows: owing.slice(0, 6).map((s) => ({ title: s.name, end: m(s.balance), route: `/suppliers/view?id=${s.id}` })), route: '/suppliers', routeLabel: 'التجار' };
    }

    case 'cash': {
      if (!app.can('cash')) return NO('الصندوق');
      if (app.ctx.drawer) {
        const all = await app.cash.overview();
        const rows = all.drawers.filter((d) => d.session || d.expectedCash).map((d) => ({ title: drawerName(d.key), end: m(d.expectedCash), route: `/cash?who=${d.key}` }));
        return { text: `المتوقع في كل الأدراج الآن: ${m(all.total)}.`, rows, route: '/cash', routeLabel: 'الصناديق' };
      }
      const s = await app.cash.summary();
      return { text: `المتوقع في الدرج الآن: ${m(s.expectedCash)}.`, route: '/cash', routeLabel: 'الصندوق' };
    }

    case 'stockValue': {
      if (!app.can('purchases')) return NO('المشتريات والمخزون');
      const ps = live(products);
      const cost = ps.reduce((s, p) => s + stockCost(p), 0), sell = ps.reduce((s, p) => s + stockValue(p.qty, p.sell_price), 0);
      return { text: `بضاعتك الآن بسعر التكلفة ${m(cost)}، وبسعر البيع ${m(sell)}.`, route: '/inventory', routeLabel: 'المخزون' };
    }

    case 'stock': case 'price': {
      if (!u.name) return { text: u.intent === 'price' ? 'سعر أي صنف؟ اكتب اسمه، مثل: «بكم السكر؟»' : 'أي صنف؟ اكتب اسمه، مثل: «كم باقي من السكر؟»' };
      const hit = findProduct();
      if (!hit.length) return { text: `لم أجد صنفًا اسمه «${u.name}».` };
      const rows = hit.slice(0, 5).map((p) => ({
        title: p.name,
        sub: u.intent === 'price' ? `${formatQty(p.qty)} ${unitOf(p.unit).short} في المخزون` : `السعر ${m(p.sell_price)}`,
        end: u.intent === 'price' ? m(p.sell_price) : `${formatQty(p.qty)} ${unitOf(p.unit).short}`,
        route: `/products/edit?id=${p.id}`,
      }));
      const p = hit[0];
      const text = u.intent === 'price' ? `«${p.name}» بـ ${m(p.sell_price)}.` : p.qty > 0 ? `باقي من «${p.name}»: ${formatQty(p.qty)} ${unitOf(p.unit).short}.` : `«${p.name}» نفد من المخزون.`;
      return { text, rows: rows.length > 1 ? rows : undefined, route: `/products/edit?id=${p.id}`, routeLabel: 'بطاقة الصنف' };
    }

    case 'agenda': {
      const items = await app.agenda.on(localDay(now), { perGroup: 5 });
      const money = items.filter((x) => x.days !== null);
      if (!items.length) return { text: 'لا مواعيد ولا تنبيهات اليوم ✓' };
      return { text: money.length ? `عندك ${countOf(money.length, 'موعد')} حلّ أو اقترب${items.length > money.length ? `، و${countOf(items.length - money.length, 'تنبيه')} للمخزون` : ''}.` : `لا مواعيد مالية اليوم، و${countOf(items.length, 'تنبيه')} للمخزون.`, rows: items.slice(0, 8).map((x) => ({ title: x.title, sub: x.sub, tone: x.tone, route: x.route })) };
    }

    case 'lapsed': {
      const since = new Date(now.getTime() - LAPSE_LOOKBACK_DAYS * DAY).toISOString();
      const inv = await app.db.invoices.where('created_at').between(since, now.toISOString(), true, true).toArray();
      const list = lapsedCustomers(inv, customers, { now: now.getTime() });
      if (!list.length) return { text: 'زبائنك المعتادون كلهم ما زالوا يشترون ✓' };
      return { text: `${list.length === 1 ? 'زبون معتاد واحد انقطع' : `${countOf(list.length, 'زبون')} معتادين انقطعوا`} عن الشراء. رسالة قصيرة تعيدهم.`, rows: list.slice(0, 6).map((x) => ({ title: x.customer.name, sub: `آخر شراء قبل ${x.daysSince} يومًا · ${x.visits} زيارات`, end: m(x.spent), route: `/customers/view?id=${x.customer.id}` })), route: '/reports/health', routeLabel: 'صحة المحل' };
    }

    case 'peak': {
      const since = new Date(now.getTime() - HEALTH_WEEKS * 7 * DAY).toISOString();
      const rh = rhythm(await app.db.invoices.where('created_at').between(since, now.toISOString(), true, true).toArray(), { now: now.getTime() });
      if (!rh.best) return { text: 'لا مبيعات كافية بعد لمعرفة أيام الذروة.' };
      return { text: `أقوى أيامك ${rh.best.label} (${m(rh.best.avg)} في المتوسط)${rh.worst ? `، وأضعفها ${rh.worst.label} (${m(rh.worst.avg)})` : ''}. ${rh.peakHours.length ? `الذروة: ${rh.peakHours.slice(0, 2).map(hourLabel).join(' و')}.` : ''}`, route: '/reports/health', routeLabel: 'صحة المحل' };
    }

    case 'staff': {
      const rr = u.period ? r : ranges('month', now);
      const a = await report(rr.cur);
      const st = app.shop?.settings?.staff;
      const rows = (a.byStaff || []).filter((x) => x.count).map((x) => ({ title: st ? staffName(st, x.id) : (x.id ? 'موظف' : 'صاحب المحل'), sub: countOf(x.count, 'فاتورة'), end: m(x.sales) }));
      if (!rows.length) return { text: `لا مبيعات ${rr.cur.label}.` };
      return { text: `الأكثر بيعًا ${rr.cur.label}: ${rows[0].title} بـ ${rows[0].end}.`, rows };
    }

    case 'compare': {
      const d = await loadHealth(now);
      return {
        text: d.tips.slice(0, 2).map((t) => t.text).join(' ') || 'هذا الشهر مقابل الفترة نفسها من الشهر الماضي:',
        rows: d.compare.map((x) => ({ title: x.label, sub: `الماضي ${x.money ? m(x.prev) : x.prev}`, end: `${x.money ? m(x.cur) : x.cur}${x.pct === null ? '' : ` (${x.pct > 0 ? '▲' : x.pct < 0 ? '▼' : '='}${Math.abs(x.pct)}%)`}` })),
        route: '/reports/health', routeLabel: 'صحة المحل',
      };
    }

    default:
      return { text: 'لم أفهم السؤال بعد. أفهم أسئلة المبيعات والأرباح والديون والمخزون والمواعيد — جرّب واحدًا من هذه:', rows: EXAMPLES.slice(0, 6).map((e) => ({ title: e, ask: true })), unknown: true };
  }
}
