// أدوات «اسأل دفترة» الذكي: تُنفَّذ على الجهاز من بيانات المحل، والنموذج يرى نتيجتها فقط.
// أدوات القراءة تحترم صلاحيات المستخدم. أدوات draft_ لا تحفظ شيئًا: تتحقق وتجهّز مسودة
// تظهر بطاقةً يضغط فيها المستخدم «تأكيد» (أو تُفتح في شاشة البيع/الشراء) — features/ask/drafts.js.
import { findSame, sameText } from '../../domain/same.js';
import { drawerName } from '../cash/names.js';
import { buildReport, periodRange, allUncosted } from '../../domain/reports.js';
import { CURRENCIES, formatMoney } from '../../domain/currency.js';
import { extraCodes } from '../../domain/product.js';
import { unit as unitOf } from '../../domain/units.js';
import { monthToDate } from '../../domain/health.js';
import { localDay } from '../../domain/offers.js';
import { matchesInvoiceNumber } from '../../domain/numbering.js';
import { findByName } from '../../domain/ask.js';
import { categoryName } from '../../domain/expenses.js';
import { specialFor } from '../../domain/custprices.js';
import { resolveOne, toMinor, toMajor, toMilli } from '../../domain/assistant.js';
import { app } from '../../core/app.js';
import { loadData } from '../reports/reports.js';
import { extraTools, UNIT_KEYS } from './tools-extra.js';

const NO = { error: 'لا صلاحية — ليس من صلاحيات هذا المستخدم' };
const DAY = 86400000;
const shift = (day, n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return localDay(d); };
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

/** المدة المطلوبة ومدة المقارنة بها. */
function periodOf(kind, now) {
  const today = localDay(now);
  const day = (d) => periodRange('custom', now, { from: d, to: d });
  switch (kind) {
    case 'yesterday': return { cur: day(shift(today, -1)), prev: day(shift(today, -2)), label: 'أمس' };
    case 'this_week': { const back = (now.getDay() + 1) % 7; const from = shift(today, -back); return { cur: periodRange('custom', now, { from, to: today }), prev: periodRange('custom', now, { from: shift(from, -7), to: shift(today, -7) }), label: 'هذا الأسبوع (من السبت)' }; }
    case 'last_7_days': return { cur: periodRange('week', now), prev: periodRange('custom', now, { from: shift(today, -13), to: shift(today, -7) }), label: 'آخر 7 أيام' };
    case 'this_month': return { cur: periodRange('month', now), prev: monthToDate(now).prev, label: 'هذا الشهر حتى اليوم', prevLabel: 'نفس الأيام من الشهر الماضي' };
    case 'last_month': return { cur: periodRange('lastMonth', now), prev: null, label: 'الشهر الماضي' };
    case 'this_year': return { cur: periodRange('year', now), prev: null, label: 'هذه السنة' };
    default: return { cur: day(today), prev: day(shift(today, -1)), label: 'اليوم', prevLabel: 'أمس' };
  }
}

/**
 * ctx: { now, drafts: [] } — المسودات المجهّزة تُضاف إلى ctx.drafts.
 * يرجع { names, run(name, args) }.
 */
export function createTools(ctx) {
  const now = ctx.now || new Date();
  ctx.links = ctx.links || []; // أزرار «افتح الشاشة» التي تظهر مع الجواب
  const code = app.shop?.base_currency || 'ILS';
  const digits = CURRENCIES[code]?.minor ?? 2;
  const money = (v) => toMajor(v, digits);
  const minor = (v) => toMinor(v, digits);
  const fm = (v) => formatMoney(v, code);
  const qty = (milli) => Number(((milli || 0) / 1000).toFixed(3));
  const can = (p) => app.can(p);
  const report = async (range) => buildReport(await loadData(range));
  let cache = null;
  async function data() {
    if (!cache) {
      const [products, customers, suppliers] = await Promise.all([app.inventory.productsWithStock(), app.customers.list(), app.inventory.suppliers()]);
      cache = { products: products.filter((p) => !p.deleted), customers, suppliers: suppliers.filter((s) => !s.deleted) };
    }
    return cache;
  }
  const productView = (p) => ({
    id: p.id, name: p.name, price: money(p.sell_price), unit: unitOf(p.unit).name, stock: qty(p.qty),
    ...(can('see_cost') ? { cost: money(p.avg_cost || p.cost_price) } : {}),
    ...(p.barcode ? { barcode: p.barcode } : {}),
    ...(extraCodes(p).length ? { other_barcodes: extraCodes(p) } : {}),
  });
  const summary = (a, profit) => ({
    sales: money(a.net), invoices: a.invoiceCount, avg_invoice: money(a.avgInvoice),
    ...(a.returnsTotal ? { returns: money(a.returnsTotal) } : {}),
    ...(profit ? { profit: money(a.profit), expenses: money(a.expensesTotal), net_profit_after_expenses: money(a.netProfit),
      // المستخدم يسأل «ليش الربح هيك؟»: ما بيع بلا تكلفة خارج الربح، وصفحته تحدّدها
      ...(a.uncosted > 0 ? { sales_without_cost: money(a.uncosted), sales_without_cost_items: a.uncostedItems.slice(0, 5).map((x) => x.name), sales_without_cost_note: 'مبيعات لا تُعرف تكلفتها (صنف كُتب يدويًا أو بلا سعر تكلفة): ليست في الربح. تُحدَّد تكلفتها من التقارير ← «مبيعات بلا تكلفة»' } : {}) } : {}),
  });
  /** مدة باسمها (period) أو بين تاريخين (from, to بصيغة YYYY-MM-DD). */
  const rangeOf = (a = {}) => (isDay(a.from) && isDay(a.to) && a.from <= a.to
    ? { cur: periodRange('custom', now, { from: a.from, to: a.to }), prev: null, label: a.from === a.to ? a.from : `من ${a.from} إلى ${a.to}` }
    : periodOf(a.period, now));
  // مسودة واحدة لكل شيء بعينه (key): «150… لا لا خليه 180» تبقى الأخيرة، و«كهربا 150 ومي 80» تبقيان معًا
  const draft = (d) => { ctx.drafts = ctx.drafts.filter((x) => !(x.kind === d.kind && (x.key ?? null) === (d.key ?? null))); ctx.drafts.push(d); return { status: 'draft_ready', summary: d.title, note: d.kind === 'sale' ? 'المسودة ظاهرة بزر «افتح في البيع»: يفتحها المستخدم في شاشة البيع ويكمل الدفع هناك' : d.kind === 'purchase' ? 'المسودة ظاهرة بزر «افتح في الشراء»: يراجعها المستخدم ويحفظها هناك' : d.kind === 'whatsapp' ? 'الرسالة ظاهرة للمستخدم بزر «افتح واتساب»: يرسلها هو بنفسه' : 'المسودة ظاهرة للمستخدم ولن تُحفظ حتى يضغط «تأكيد»', ...(d.warnings.length ? { warnings: d.warnings } : {}) }; };
  async function product(name) {
    const { products } = await data();
    const r = resolveOne(products, name);
    if (r.item) return { p: r.item };
    if (r.many) return { error: `«${name}» يطابق أكثر من صنف — اسأل المستخدم أيها`, candidates: r.many.map((x) => x.name) };
    return { error: `لا صنف باسم «${name}» — ابحث بـ find_products` };
  }
  async function person(kind, name) {
    const list = (await data())[kind];
    const r = resolveOne(list, name);
    if (r.item) return { c: r.item };
    if (r.many) return { error: 'أكثر من اسم يطابق — اسأل المستخدم أيهم', candidates: r.many.map((x) => x.name) };
    return { error: kind === 'customers' ? `لا زبون باسم «${name}» — يمكن إضافته بـ draft_customer` : `لا تاجر باسم «${name}»` };
  }

  const tools = {
    async get_sales_summary(args = {}) {
      if (!can('reports')) return NO;
      const r = rangeOf(args);
      const profit = can('see_profit');
      const [a, b] = await Promise.all([report(r.cur), r.prev ? report(r.prev) : null]);
      return { period: r.label, from: localDay(new Date(r.cur.from)), to: localDay(new Date(Math.min(Date.parse(r.cur.to) - 1, now.getTime()))), currency: code, ...summary(a, profit),
        ...(a.byMethod.length ? { paid_by: a.byMethod.map((x) => ({ method: x.name, total: money(x.total) })) } : {}),
        ...(a.byCategory.length > 1 ? { by_category: a.byCategory.slice(0, 8).map((x) => ({ category: x.name, sales: money(x.amount), ...(profit ? { profit: money(x.profit) } : {}) })) } : {}),
        ...(can('purchases') && a.purchasesTotal ? { purchases: money(a.purchasesTotal) } : {}),
        ...(b ? { previous: { label: r.prevLabel || 'الفترة السابقة بنفس الطول', ...summary(b, profit) } } : {}) };
    },
    async get_daily_sales({ from, to }) {
      if (!can('reports')) return NO;
      if (!isDay(from) || !isDay(to) || from > to) return { error: 'اكتب التاريخين هكذا: YYYY-MM-DD' };
      const days = [];
      for (let d = from; d <= to && days.length < 31; d = shift(d, 1)) days.push(d);
      const profit = can('see_profit');
      const names = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
      const rows = [];
      for (const d of days) {
        const a = await report(periodRange('custom', now, { from: d, to: d }));
        rows.push({ date: d, weekday: names[new Date(`${d}T12:00:00`).getDay()], sales: money(a.net), invoices: a.invoiceCount, ...(profit ? { profit: money(a.profit) } : {}) });
      }
      return { currency: code, days: rows };
    },
    async get_customer_debts({ name } = {}) {
      if (!can('see_debts')) return NO;
      const { customers } = await data();
      const view = (c) => ({ name: c.name, debt: money(Math.max(0, c.balance)), ...(c.balance < 0 ? { credit_for_customer: money(-c.balance) } : {}), ...(c.balance > 0 && c.oldestUnpaidAt ? { oldest_unpaid_days: Math.floor((now.getTime() - Date.parse(c.oldestUnpaidAt)) / DAY) } : {}), ...(c.credit_limit != null ? { credit_limit: money(c.credit_limit) } : {}), ...(c.phone ? { has_phone: true } : {}) });
      if (name) {
        const hit = findByName(customers, String(name).replace(/(^|\s)بو\s/, '$1أبو '), 5);
        return hit.length ? { currency: code, customers: hit.map(view) } : { customers: [], note: `لا زبون باسم «${name}»` };
      }
      const owing = customers.filter((c) => c.balance > 0);
      const credit = customers.filter((c) => c.balance < 0);
      return {
        currency: code, total: money(owing.reduce((s, c) => s + c.balance, 0)), count: owing.length, top: owing.slice(0, 15).map(view),
        // زبائن لهم رصيد عند المحل (دفعوا أكثر أو رجّعوا): ليسوا مدينين، والمحل مدين لهم
        ...(credit.length ? { customers_with_credit: { total: money(-credit.reduce((s, c) => s + c.balance, 0)), list: credit.slice(-10).reverse().map(view) } } : {}),
      };
    },
    async get_supplier_debts({ name } = {}) {
      if (!can('purchases')) return NO;
      const { suppliers } = await data();
      const view = (s) => ({ name: s.name, we_owe: money(Math.max(0, s.balance)), ...(s.balance < 0 ? { they_owe_us: money(-s.balance) } : {}) });
      if (name) { const hit = findByName(suppliers, name, 5); return hit.length ? { currency: code, suppliers: hit.map(view) } : { suppliers: [], note: `لا تاجر باسم «${name}»` }; }
      const owing = suppliers.filter((s) => s.balance > 0).sort((a, b) => b.balance - a.balance);
      return { currency: code, total: money(owing.reduce((s, x) => s + x.balance, 0)), suppliers: owing.slice(0, 15).map(view) };
    },
    async find_products({ query }) {
      const { products } = await data();
      const q = String(query || '').trim();
      const byCode = q.replace(/\D/g, '').length >= 6 ? products.filter((p) => p.barcode && p.barcode.includes(q.replace(/\D/g, ''))) : [];
      const hits = byCode.length ? byCode : findByName(products, q, 8);
      return hits.length ? { currency: code, products: hits.map(productView) } : { products: [], note: `لا صنف يطابق «${q}». جرّب كلمة أخرى (بالعربية) أو اسأل المستخدم.` };
    },
    async get_low_stock() {
      const [alerts, as] = await Promise.all([app.inventory.alerts({ expiry: false }), can('purchases') ? app.inventory.assistant({ now: now.getTime() }) : { soon: [] }]);
      return {
        out_of_stock: alerts.out.slice(0, 20).map((p) => p.name),
        running_low: as.soon.filter((x) => x.p.qty > 0).slice(0, 15).map((x) => ({ name: x.p.name, stock: qty(x.p.qty), days_left: x.daysLeft, suggested_order: qty(x.qty) })),
      };
    },
    async get_top_products(args = {}) {
      if (!can('reports')) return NO;
      const r = rangeOf(args);
      const a = await report(r.cur);
      const profit = can('see_profit');
      const rows = a.best.slice(0, 10).map((x) => ({ name: x.name, qty: qty(x.qty), sales: money(x.amount), ...(profit ? (allUncosted(x) ? { profit: null, cost_unknown: true } : { profit: money(x.profit) }) : {}) }));
      return { period: r.label, currency: code, by_sales: rows, ...(profit ? { by_profit: rows.filter((x) => !x.cost_unknown).sort((x, y) => y.profit - x.profit).slice(0, 5) } : {}),
        ...(args.include_least ? { least_sold: a.least.slice(0, 8).map((x) => ({ name: x.name, qty: qty(x.qty), sales: money(x.amount) })) } : {}) };
    },
    async get_expenses(args = {}) {
      if (!can('reports') || !can('cash')) return NO;
      const r = rangeOf(args);
      const [a, list] = await Promise.all([report(r.cur), args.details ? app.expenses.list(r.cur.from, r.cur.to) : []]);
      return { period: r.label, currency: code, total: money(a.expensesTotal), by_category: a.expensesByCategory.map((c) => ({ category: c.name, total: money(c.total), times: c.count })),
        ...(args.details ? { items_newest_first: list.slice(0, 25).map((e) => ({ date: String(e.spent_at).slice(0, 10), category: categoryName(e.category), amount: money(e.amount), ...(e.note ? { note: e.note } : {}) })) } : {}) };
    },
    async get_agenda() {
      const items = await app.agenda.on(localDay(now), { perGroup: 6, within: 7 });
      return { today: localDay(now), items: items.slice(0, 20).map((x) => ({ what: x.title, detail: x.sub, ...(x.days !== null && x.days !== undefined ? { days_from_today: x.days } : {}) })) };
    },
    async get_invoice({ number }) {
      if (!can('invoices') && !can('reports')) return NO;
      const q = String(number || '').toUpperCase().replace(/\s/g, '');
      if (!q) return { error: 'رقم الفاتورة؟' };
      const since = new Date(now.getTime() - 400 * DAY).toISOString();
      const list = await app.db.invoices.where('created_at').above(since).filter((i) => !i.deleted && matchesInvoiceNumber(i.number, q)).limit(5).toArray();
      if (!list.length) return { error: `لا فاتورة برقم ${number}` };
      const { customers } = await data();
      const out = [];
      for (const inv of list) {
        const lines = (await app.sales.invoice(inv.id))?.lines || [];
        out.push({ number: inv.number, type: inv.type, date: localDay(new Date(inv.created_at)), total: money(inv.total), customer: customers.find((c) => c.id === inv.customer_id)?.name || null, voided: inv.status === 'void', items: lines.slice(0, 20).map((l) => ({ name: l.name, qty: qty(l.qty), price: money(l.unit_price) })) });
      }
      return { currency: code, invoices: out };
    },
    async get_cash_drawer() {
      if (!can('cash')) return NO;
      if (app.ctx.drawer) {
        const all = await app.cash.overview();
        return { currency: code, each_employee_has_own_drawer: true, expected_in_all_drawers: money(all.total), drawers: all.drawers.map((d) => ({ person: drawerName(d.key), is_open: !!d.session, since: d.since, cash_in: money(d.cashIn), cash_out: money(d.cashOut), expected_in_drawer: money(d.expectedCash) })) };
      }
      const s = await app.cash.summary();
      return {
        currency: code, drawer_is_open: !!s.session, since: s.since, opening_cash: money(s.opening), cash_in: money(s.cashIn), cash_in_from_sales: money(s.cashSales), cash_in_from_customer_debt_payments: money(s.cashDebts), cash_out: money(s.cashOut),
        ...(s.cancelled ? { cancelled_or_corrected_not_counted: money(s.cancelled) } : {}),
        ...(s.expenses ? { expenses_from_drawer: money(s.expenses) } : {}), expected_in_drawer: money(s.expectedCash),
        ...(s.methods.length ? { transfers: s.methods.map((x) => ({ method: x.name, total: money(x.total) })) } : {}), ...(s.credit ? { sold_on_credit: money(s.credit) } : {}),
      };
    },

    // ---------- المسودات ----------
    async draft_expense({ amount, category, note }) {
      if (!can('cash')) return NO;
      const a = minor(amount);
      if (!a) return { error: 'مبلغ المصروف؟' };
      const cat = String(category || '').trim().slice(0, 40);
      if (!cat) return { error: 'بند المصروف؟ (كهرباء، إيجار، نقل…)' };
      return draft({ kind: 'expense', key: cat, title: `مصروف ${cat}: ${fm(a)}`, warnings: [], data: { amount: a, category: cat, note: note ? String(note).slice(0, 200) : null } });
    },
    async draft_customer_payment({ customer, amount, discount }) {
      if (!can('sell')) return NO;
      const r = await person('customers', customer); if (r.error) return r;
      const a = minor(amount); if (!a && !discount) return { error: 'مبلغ الدفعة؟' };
      const disc = discount ? minor(discount) : 0;
      if (disc && !can('discount')) return NO;
      if (disc && disc > r.c.balance - (a || 0)) return { error: `الخصم أكبر من الباقي عليه بعد الدفعة (${money(Math.max(0, r.c.balance - (a || 0)))})` };
      const warnings = [];
      if (a > r.c.balance) warnings.push(r.c.balance > 0 ? `الدفعة أكبر من دينه (${money(r.c.balance)})` : 'لا دين عليه — الدفعة تصير رصيدًا له');
      const after = r.c.balance - (a || 0) - disc;
      return draft({ kind: 'customer_payment', key: r.c.id, title: `دفعة من ${r.c.name}: ${fm(a || 0)}${disc ? ` وخصم ${fm(disc)}` : ''}`, warnings, facts: [['عليه الآن', fm(Math.max(0, r.c.balance))], [after >= 0 ? 'يبقى عليه' : 'يصير له عندك', fm(Math.abs(after))]], data: { customerId: r.c.id, name: r.c.name, amount: a || 0, discount: disc, balance: r.c.balance } });
    },
    async draft_supplier_payment({ supplier, amount }) {
      if (!can('purchases')) return NO;
      const r = await person('suppliers', supplier); if (r.error) return r;
      const a = minor(amount); if (!a) return { error: 'مبلغ الدفعة؟' };
      const warnings = a > r.c.balance ? [r.c.balance > 0 ? `أكبر مما عليك له (${money(r.c.balance)})` : 'لا شيء عليك له الآن'] : [];
      return draft({ kind: 'supplier_payment', key: r.c.id, title: `دفعة لـ ${r.c.name}: ${fm(a)}`, warnings, facts: [['عليك له الآن', fm(Math.max(0, r.c.balance))], ['يبقى عليك له', fm(Math.max(0, r.c.balance - a))]], data: { supplierId: r.c.id, name: r.c.name, amount: a } });
    },
    async draft_customer({ name, phone, credit_limit }) {
      if (!can('sell') && !can('credit')) return NO;
      const n = String(name || '').trim(); if (!n) return { error: 'اسم الزبون؟' };
      const { customers } = await data();
      const warnings = findSame(customers, { name: n, phone }) ? [sameText(findSame(customers, { name: n, phone }))] : [];
      const limit = credit_limit !== undefined && credit_limit !== null && can('over_limit') ? minor(credit_limit) : undefined;
      return draft({ kind: 'customer', key: n, title: `زبون جديد: ${n}${phone ? ` — ${phone}` : ''}`, warnings, facts: limit !== undefined && limit !== null ? [['حد الدين', fm(limit)]] : [], data: { name: n, phone: phone ? String(phone).trim() : null, ...(limit !== undefined && limit !== null ? { credit_limit: limit } : {}) } });
    },
    async draft_product({ name, price, cost, barcode, unit, stock, category, wholesale_price }) {
      if (!can('products')) return NO;
      const n = String(name || '').trim(); if (!n) return { error: 'اسم الصنف؟' };
      const p = minor(price); if (p === null) return { error: 'سعر البيع؟' };
      const c = cost === undefined || cost === null ? 0 : minor(cost);
      const warnings = [];
      const { products } = await data();
      if (products.some((x) => x.name.trim() === n)) warnings.push('يوجد صنف بنفس الاسم');
      if (barcode && await app.products.findByCode(String(barcode))) warnings.push('الباركود مسجّل لصنف آخر');
      if (c && p < c) warnings.push('سعر البيع أقل من التكلفة');
      const u = UNIT_KEYS.includes(unit) ? unit : 'piece';
      const st = stock !== undefined && stock !== null && can('purchases') ? Math.round(Number(stock) * 1000) : null;
      if (st !== null && (!Number.isFinite(st) || st < 0)) return { error: 'الكمية الموجودة؟' };
      let cat = null;
      if (category) { const hit = findByName(await app.products.categories(), category, 1)[0]; if (hit) cat = { id: hit.id, name: hit.name }; }
      const w = wholesale_price ? minor(wholesale_price) : null;
      const facts = [...(c ? [['التكلفة', fm(c)]] : []), ...(w ? [['سعر الجملة', fm(w)]] : []), ['الوحدة', unitOf(u).name], ...(st ? [['الكمية الموجودة', String(st / 1000)]] : []), ...(cat ? [['التصنيف', cat.name]] : []), ...(barcode ? [['الباركود', String(barcode)]] : [])];
      return draft({ kind: 'product', key: n, title: `صنف جديد: ${n} بـ ${fm(p)}`, warnings, facts, data: { name: n, sell_price: p, cost_price: c || 0, barcode: barcode ? String(barcode).replace(/\D/g, '') || null : null, unit: u, qty: st, category_id: cat ? cat.id : null, wholesale_price: w } });
    },
    async draft_price_change({ product: name, new_price }) {
      if (!can('products')) return NO;
      const r = await product(name); if (r.error) return r;
      const p = minor(new_price); if (!p) return { error: 'السعر الجديد؟' };
      const warnings = [];
      const cost = r.p.avg_cost || r.p.cost_price;
      if (cost && p < cost) warnings.push(`أقل من التكلفة (${money(cost)})`);
      if (r.p.sell_price && (p > r.p.sell_price * 2 || p < r.p.sell_price / 2)) warnings.push(`فرق كبير عن السعر الحالي (${money(r.p.sell_price)})`);
      return draft({ kind: 'price', key: r.p.id, title: `سعر ${r.p.name}: ${fm(r.p.sell_price)} ← ${fm(p)}`, warnings, data: { productId: r.p.id, name: r.p.name, from: r.p.sell_price, to: p } });
    },
    async draft_sale({ items, customer, payment, discount, wholesale }) {
      if (!can('sell')) return NO;
      let cust = null;
      if (customer) { const r = await person('customers', customer); if (r.error) return r; cust = r.c; }
      // سعره الخاص: شاشة البيع تطبّقه حين تُفتح المسودة، فيُقال المجموع به
      const own = cust ? await app.custPrices.mapOf(cust.id) : null;
      const lines = [], warnings = [];
      for (const it of items || []) {
        const r = await product(it.product); if (r.error) return r;
        const q = toMilli(it.qty); if (!q) return { error: `كمية «${r.p.name}»؟` };
        if (q % 1000 && !unitOf(r.p.unit).measured) return { error: `«${r.p.name}» يُباع بالحبة — الكمية ${it.qty}؟` };
        if (r.p.qty < q) warnings.push(`المتوفر من ${r.p.name}: ${qty(r.p.qty)}`);
        const normal = wholesale && r.p.wholesale_price != null ? r.p.wholesale_price : r.p.sell_price;
        let price = specialFor(own, { product_id: r.p.id }, normal, { base: code, rates: app.shop?.settings?.rates || {} }) ?? normal, custom = false;
        if (it.price !== undefined && it.price !== null) {
          // سعر قاله المستخدم لهذه الفاتورة («3 كيلو بندورة بـ 10»): لمن له صلاحية تغيير السعر
          const v = minor(it.price);
          if (v && v !== price) {
            if (!can('discount')) return { error: 'لا صلاحية — تغيير السعر في البيع ليس من صلاحيات هذا المستخدم' };
            const cost = r.p.avg_cost || r.p.cost_price;
            if (cost && v < cost) warnings.push(`سعر ${r.p.name} (${money(v)}) أقل من تكلفته`);
            price = v; custom = true;
          }
        }
        lines.push({ productId: r.p.id, name: r.p.name, qty: q, price, ...(custom ? { custom: true } : {}) });
      }
      if (!lines.length) return { error: 'أي أصناف؟' };
      if (payment === 'debt' && !cust) return { error: 'البيع على الحساب يحتاج اسم الزبون' };
      if (payment === 'debt' && !can('credit')) return NO;
      const subtotal = lines.reduce((s, l) => s + Math.round((l.price * l.qty) / 1000), 0);
      const disc = discount ? minor(discount) : 0;
      if (disc && !can('discount')) return NO;
      if (disc > subtotal) return { error: 'الخصم أكبر من الفاتورة' };
      const total = subtotal - disc;
      if (cust && payment === 'debt' && cust.credit_limit != null && cust.balance + total > cust.credit_limit) warnings.push(`يتجاوز حد دين ${cust.name}: عليه ${money(cust.balance)} والحد ${money(cust.credit_limit)}`);
      return draft({ kind: 'sale', title: `فاتورة بيع ${payment === 'debt' ? `على حساب ${cust.name}` : cust ? `لـ ${cust.name}` : 'نقدًا'}: ${fm(total)}`, warnings, data: { lines, customer: cust ? { id: cust.id, name: cust.name, phone: cust.phone || null } : null, payment: payment === 'debt' ? 'debt' : 'cash', discount: disc, total, wholesale: !!wholesale } });
    },
    async draft_purchase({ supplier, items }) {
      if (!can('purchases')) return NO;
      let sup = null;
      if (supplier) { const r = await person('suppliers', supplier); if (r.error) return r; sup = r.c; }
      const lines = [], warnings = [];
      for (const it of items || []) {
        const r = await product(it.product); if (r.error) return r;
        const q = toMilli(it.qty); if (!q) return { error: `كمية «${r.p.name}»؟` };
        const c = it.cost === undefined || it.cost === null ? null : minor(it.cost);
        const known = r.p.avg_cost || r.p.cost_price;
        if (c !== null && known && (c > known * 1.6 || c < known * 0.6)) warnings.push(`تكلفة ${r.p.name} ${money(c)} بعيدة عن المسجلة (${money(known)}) — تأكد منها`);
        lines.push({ productId: r.p.id, name: r.p.name, qty: q, cost: c });
      }
      if (!lines.length) return { error: 'أي أصناف؟' };
      const total = lines.reduce((s, l) => s + (l.cost === null ? 0 : Math.round((l.cost * l.qty) / 1000)), 0);
      return draft({ kind: 'purchase', title: `شراء${sup ? ` من ${sup.name}` : ''}: ${lines.length} صنف${total ? ` بـ ${fm(total)}` : ''}`, warnings, data: { lines, supplier: sup ? { id: sup.id, name: sup.name } : null, total } });
    },
  };
  Object.assign(tools, extraTools({ ctx, now, code, money, minor, fm, qty, can, report, data, product, person, draft, productView, rangeOf, NO }));
  return {
    names: Object.keys(tools),
    async run(name, args) {
      const f = tools[name];
      if (!f) return { error: `أداة غير معروفة: ${name}` };
      try { return await f(args || {}); } catch (e) { console.error(e); return { error: 'تعذّر تنفيذ الأداة' }; }
    },
  };
}
