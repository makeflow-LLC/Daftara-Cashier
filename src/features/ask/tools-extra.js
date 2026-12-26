// أدوات «اسأل دفترة» الإضافية (نسخة الأدوات 2): كشوف الحساب وحركة الديون، تفاصيل الصنف والمخزون،
// قوائم الفواتير، الموظفون، الشيكات والأقساط والطلبيات والعروض، «كيف أعمل كذا؟»، فتح الشاشات،
// ومسودات: صرف رصيد زبون، دين يدوي، تعديل زبون أو صنف، تاجر جديد، جرد وتالف، الصندوق، واتساب، أسعار مجموعة.
// كلها تُنفَّذ على الجهاز، تحترم صلاحيات المستخدم، والمسودات لا تُحفظ قبل أن يضغط «تأكيد».
import { findSame, sameText } from '../../domain/same.js';
import { stockWorth } from '../../domain/inventory.js';
import { unit as unitOf, UNITS } from '../../domain/units.js';
import { localDay } from '../../domain/offers.js';
import { normalizeArabic } from '../../domain/product.js';
import { reminderText, statementText, supplierEntryLabel, supplierEntryNote, normalizePhone } from '../../domain/ledger.js';
import { staffName } from '../../domain/staff.js';
import { hourLabel } from '../../domain/daily.js';
import { quoteState, QUOTE_STATUS } from '../../domain/quotes.js';
import { ORDER_STATUS, isOpen as orderOpen } from '../../domain/orders.js';
import { chequeTotals, chequeLabel } from '../../domain/cheques.js';
import { findByName } from '../../domain/ask.js';
import { debtActivity, statementRow, bulkPrice, searchHelp, SCREENS, toMilli } from '../../domain/assistant.js';
import { app } from '../../core/app.js';
import { rowsBy } from '../../core/db.js';
import { loadHealth } from '../reports/health.js';
import { deadlineText, worthReturning, canReturn, missingTerms } from '../../domain/goodsback.js';
import { AUDIT_KINDS } from '../../domain/auditor.js';
import { couponText, couponValue } from '../../domain/gifts.js';
import { SUPPLY_STATE } from '../../domain/supply.js';
import { inboxState, diffText, missingValue } from '../../domain/shared.js';
import { removedByPerson } from '../../domain/removed.js';
import { groupTotals, quietDays } from '../../domain/shops.js';

const INVOICE_TYPE = { sale: 'بيع', sale_return: 'مرتجع بيع', purchase: 'شراء', purchase_return: 'مرتجع شراء' };

/** env: ما تشاركه مع tools.js — { ctx, now, code, money, minor, fm, qty, can, report, data, product, person, draft, productView, rangeOf, NO }. */
export function extraTools(env) {
  const { ctx, now, code, money, minor, fm, qty, can, report, data, product, person, draft, productView, rangeOf, NO } = env;
  const today = localDay(now);
  const seesCustomer = () => can('see_debts') || can('credit');
  const link = (route, label) => { if (!ctx.links.some((l) => l.route === route)) ctx.links.push({ route, label }); };
  const daysSince = (iso) => (iso ? Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 86400000)) : null);

  return {
    // ---------- الزبائن ----------
    async list_customers({ query } = {}) {
      if (!can('sell') && !seesCustomer()) return NO;
      const { customers } = await data();
      const hits = query ? app.customers.search(customers, String(query)) : customers;
      const rows = (hits.length || !query ? hits : findByName(customers, query, 10)).slice(0, 25);
      return { count: hits.length, customers: rows.map((c) => ({ name: c.name, ...(c.phone ? { phone: c.phone } : {}), ...(seesCustomer() ? { debt: money(Math.max(0, c.balance)), ...(c.balance < 0 ? { credit_for_customer: money(-c.balance) } : {}) } : {}) })) };
    },
    async get_customer_statement({ customer, limit }) {
      if (!seesCustomer()) return NO;
      const r = await person('customers', customer); if (r.error) return r;
      const c = await app.customers.get(r.c.id);
      if (!c) return { error: 'الزبون لم يعد موجودًا' };
      const rows = c.entries.filter((e) => !e.cancelled).slice(0, Math.min(40, Math.max(5, Number(limit) || 15)));
      const invs = new Map((await app.db.invoices.bulkGet(rows.map((e) => e.invoice_id).filter(Boolean))).filter(Boolean).map((i) => [i.id, i.number]));
      const plans = app.feature('installments') ? (await app.installments.forCustomer(c.id)).filter((p) => p.progress.status === 'active') : [];
      link(`/customers/view?id=${c.id}`, `صفحة ${c.name}`);
      return {
        currency: code, name: c.name, ...(c.phone ? { phone: c.phone } : {}),
        debt: money(Math.max(0, c.balance)), ...(c.balance < 0 ? { credit_for_customer: money(-c.balance), note: 'له رصيد عند المحل (دفع أكثر من دينه أو رجّع بضاعة)' } : {}),
        ...(c.credit_limit != null ? { credit_limit: money(c.credit_limit) } : {}),
        ...(c.balance > 0 && c.oldestUnpaidAt ? { oldest_unpaid_days: daysSince(c.oldestUnpaidAt) } : {}),
        entries_newest_first: rows.map((e) => { const x = statementRow(e); return { date: x.date, what: x.what, ...(x.note ? { note: x.note } : {}), ...(e.invoice_id && invs.get(e.invoice_id) ? { invoice: invs.get(e.invoice_id) } : {}), [e.amount >= 0 ? 'added_to_debt' : 'reduced_debt']: money(Math.abs(e.amount)), balance_after: money(e.balance) }; }),
        total_entries: c.entries.filter((e) => !e.cancelled).length,
        ...(plans.length ? { installment_plans: plans.map((p) => ({ number: p.plan.number, remaining: money(p.progress.remaining), overdue: money(p.progress.overdue), next_due: p.progress.next ? p.progress.next.due : null })) } : {}),
      };
    },
    async get_debt_activity(args = {}) {
      if (!can('see_debts')) return NO;
      const r = rangeOf(args);
      const [{ customers }, entries] = await Promise.all([data(), app.db.customer_entries.toArray()]);
      const a = debtActivity(entries, r.cur.from, r.cur.to);
      const by = new Map(customers.map((c) => [c.id, c]));
      const owing = customers.filter((c) => c.balance > 0);
      return {
        period: r.label, currency: code,
        new_debts: money(a.newDebt), collected_from_debts: money(a.collected),
        ...(a.discounts ? { discounts_on_debts: money(a.discounts) } : {}), ...(a.returned ? { returns_reducing_debts: money(a.returned) } : {}), ...(a.paidOut ? { credit_paid_out_to_customers: money(a.paidOut) } : {}),
        customers: a.rows.slice(0, 25).map((x) => ({ name: by.get(x.customer_id)?.name || 'زبون محذوف', ...(x.newDebt ? { new_debt: money(x.newDebt) } : {}), ...(x.collected ? { paid: money(x.collected) } : {}), ...(x.discounts ? { discount: money(x.discounts) } : {}), ...(x.returned ? { returned: money(x.returned) } : {}), ...(x.paidOut ? { credit_paid_out: money(x.paidOut) } : {}), balance_now: money(by.get(x.customer_id)?.balance || 0) })),
        ...(a.rows.length ? {} : { note: 'لا حركة على ديون الزبائن في هذه الفترة' }),
        all_debts_now: { total: money(owing.reduce((s, c) => s + c.balance, 0)), customers: owing.length },
      };
    },

    // ---------- التجار ----------
    async get_supplier_statement({ supplier, limit }) {
      if (!can('purchases')) return NO;
      const r = await person('suppliers', supplier); if (r.error) return r;
      const s = await app.inventory.supplier(r.c.id);
      if (!s) return { error: 'التاجر لم يعد موجودًا' };
      const rows = s.entries.filter((e) => !e.cancelled).slice(0, Math.min(40, Math.max(5, Number(limit) || 15)));
      link(`/suppliers/view?id=${s.id}`, `حساب ${s.name}`);
      return {
        currency: code, name: s.name, ...(s.phone ? { phone: s.phone } : {}), we_owe: money(Math.max(0, s.balance)), ...(s.balance < 0 ? { they_owe_us: money(-s.balance) } : {}),
        entries_newest_first: rows.map((e) => ({ date: String(e.created_at).slice(0, 10), what: supplierEntryLabel(e) || 'قيد', ...(supplierEntryNote(e) ? { note: supplierEntryNote(e).slice(0, 400) } : {}), [e.amount >= 0 ? 'added_to_what_we_owe' : 'reduced_what_we_owe']: money(Math.abs(e.amount)), balance_after: money(e.balance) })),
      };
    },

    // ---------- الأصناف والمخزون ----------
    async get_product_details({ product: name }) {
      const r = await product(name); if (r.error) return r;
      const p = r.p;
      const [packs, cats, sold, moves] = await Promise.all([
        app.db.product_units.where('product_id').equals(p.id).toArray(), app.products.categories(),
        app.inventory.soldSince(new Date(now.getTime() - 30 * 86400000).toISOString()),
        can('purchases') ? app.db.movements.where('product_id').equals(p.id).toArray() : [],
      ]);
      const dated = (await app.inventory.productLots(p.id)).filter((l) => l.date);
      const lastBuy = moves.filter((m) => m.type === 'purchase').sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
      link(`/products/edit?id=${p.id}`, `بطاقة ${p.name}`);
      return {
        currency: code, ...productView(p),
        ...(p.wholesale_price != null ? { wholesale_price: money(p.wholesale_price) } : {}),
        ...(p.category_id ? { category: cats.find((c) => c.id === p.category_id)?.name || null } : {}),
        ...(dated.length ? { expiry_date: dated.reduce((a, l) => (l.date < a ? l.date : a), dated[0].date), batches: dated.map((l) => ({ expires: l.date, qty: qty(l.qty), ...(l.branch_id ? { in_warehouse: true } : {}) })) } : {}),
        ...(p.low_stock != null ? { low_stock_alert_at: qty(p.low_stock) } : {}),
        sold_last_30_days: qty(sold.get(p.id) || 0),
        ...(p.last_sale_at ? { last_sale: String(p.last_sale_at).slice(0, 10) } : {}),
        ...(lastBuy && can('see_cost') ? { last_purchase: { date: String(lastBuy.created_at).slice(0, 10), qty: qty(Math.abs(lastBuy.qty)), ...(lastBuy.unit_cost ? { unit_cost: money(lastBuy.unit_cost) } : {}) } } : {}),
        ...(packs.filter((u) => !u.deleted).length ? { packs: packs.filter((u) => !u.deleted).map((u) => ({ name: u.name, contains: qty(u.factor), ...(u.sell_price != null ? { price: money(u.sell_price) } : {}), ...(u.barcode ? { barcode: u.barcode } : {}) })) } : {}),
      };
    },
    async get_stock_overview() {
      if (!can('purchases') && !can('reports')) return NO;
      const { products } = await data();
      const [alerts, worth] = [await app.inventory.alerts(), stockWorth(products)];
      return {
        currency: code, products: products.length, in_stock: products.filter((p) => p.qty > 0).length,
        ...(can('see_cost') ? { stock_value_at_cost: money(worth.cost) } : {}), stock_value_at_sell_price: money(worth.sell),
        out_of_stock: alerts.out.length, low: alerts.low.length,
        expiring_soon: alerts.expiring.slice(0, 12).map((p) => ({ name: p.name, expiry_date: p.expiry_date, stock: qty(p.qty) })),
        not_sold_for_two_months: alerts.dead.length,
        ...(alerts.dead.length ? { slowest: alerts.dead.slice(0, 8).map((p) => ({ name: p.name, stock: qty(p.qty) })) } : {}),
      };
    },

    // ---------- الفواتير ----------
    async list_invoices(args = {}) {
      const r = rangeOf(args.period || args.from ? args : { period: 'today' });
      const type = INVOICE_TYPE[args.type] ? args.type : null;
      if ((type || '').startsWith('purchase') && !can('purchases')) return NO;
      let cust = null;
      if (args.customer) { const x = await person('customers', args.customer); if (x.error) return x; cust = x.c; }
      const all = (await app.db.invoices.where('created_at').between(r.cur.from, r.cur.to, true, false).toArray())
        .filter((i) => !i.deleted && (type ? i.type === type : (i.type === 'sale' || i.type === 'sale_return' || can('purchases'))) && (!cust || i.customer_id === cust.id))
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      const shown = all.slice(0, Math.min(30, Math.max(1, Number(args.limit) || 15)));
      const pays = await rowsBy(app.db, 'payments', 'invoice_id', shown.map((i) => i.id));
      const { customers, suppliers } = await data();
      const cn = new Map(customers.map((c) => [c.id, c.name])), sn = new Map(suppliers.map((s) => [s.id, s.name]));
      const paid = (id) => { const k = new Set(pays.filter((p) => p.invoice_id === id && p.direction === 'in').map((p) => (p.method_kind === 'credit' ? 'آجل' : p.method_kind === 'cash' ? 'نقدًا' : 'تحويل'))); return [...k].join(' + ') || null; };
      link('/invoices', 'الفواتير');
      return {
        period: r.label, currency: code, count: all.length,
        ...(can('reports') ? { total_of_final: money(all.filter((i) => i.status === 'final').reduce((s, i) => s + (i.type === 'sale' || i.type === 'purchase' ? i.total : -i.total), 0)) } : {}),
        invoices: shown.map((i) => ({ number: i.number, type: INVOICE_TYPE[i.type] || i.type, date: localDay(new Date(i.created_at)), time: new Date(i.created_at).toTimeString().slice(0, 5), total: money(i.total), ...(i.customer_id ? { customer: cn.get(i.customer_id) || null } : {}), ...(i.supplier_id ? { supplier: sn.get(i.supplier_id) || null } : {}), ...(i.type === 'sale' && paid(i.id) ? { paid_by: paid(i.id) } : {}), ...(i.status === 'void' ? { voided: true } : {}) })),
      };
    },

    // ---------- الموظفون وصحة المحل ----------
    async get_staff_sales(args = {}) {
      if (!can('reports')) return NO;
      const r = rangeOf(args);
      const a = await report(r.cur);
      const st = app.shop?.settings?.staff;
      return { period: r.label, currency: code, staff: a.byStaff.map((x) => ({ name: st ? staffName(st, x.id) : (x.id ? 'موظف' : 'صاحب المحل'), sales: money(x.sales), invoices: x.count, ...(x.discount ? { discounts_given: money(x.discount) } : {}) })) };
    },
    async get_shop_health() {
      if (!can('reports')) return NO;
      const h = await loadHealth(now);
      link('/reports/health', 'صحة المحل');
      return {
        currency: code, advice: h.tips.map((t) => t.text || t.title).filter(Boolean).slice(0, 6),
        best_weekday: h.rhythm.best ? { day: h.rhythm.best.label, avg_sales: money(h.rhythm.best.avg) } : null,
        weakest_weekday: h.rhythm.worst ? { day: h.rhythm.worst.label, avg_sales: money(h.rhythm.worst.avg) } : null,
        peak_hours: h.rhythm.peakHours.map((x) => hourLabel(x)),
        regular_customers_who_stopped_coming: h.lapsed.slice(0, 8).map((x) => ({ name: x.customer.name, days_since_last_visit: x.daysSince, spent: money(x.spent) })),
        ...(h.showProfit ? { most_profitable: h.margins.best.slice(0, 5).map((x) => x.name), thin_margin: h.margins.thin.slice(0, 5).map((x) => x.name) } : {}),
      };
    },

    // ---------- شيكات، أقساط، طلبيات، عروض أسعار ----------
    async get_records({ kind }) {
      if (kind === 'cheques') {
        if (!app.feature('accounting')) return { error: 'ميزة المحاسبة (الشيكات) غير مفعّلة — الإعدادات ← الميزات' };
        if (!can('cash')) return NO;
        const list = (await app.accounting.cheques()).filter((c) => !c.deleted);
        const t = chequeTotals(list);
        const back = (await app.accounting.returned()).filter((r) => r.open);
        link('/accounting/cheques', 'الشيكات');
        return { currency: code, pending_to_collect: { total: money(t.inTotal), count: t.inCount }, pending_to_pay: { total: money(t.outTotal), count: t.outCount },
          returned_unpaid_by_us: back.slice(0, 20).map((r) => ({ label: chequeLabel(r.cheque), party: r.cheque.party_name || null, amount: money(r.cheque.amount), paid: money(r.paid), remaining: money(r.remaining), next_installment: r.progress?.next ? { date: r.progress.next.due, amount: money(r.progress.next.left) } : null })),
          pending: list.filter((c) => c.status === 'pending').sort((a, b) => (a.due_date < b.due_date ? -1 : 1)).slice(0, 20).map((c) => ({ label: chequeLabel(c), direction: c.direction === 'in' ? 'لنا' : 'علينا', party: c.party_name || null, amount: money(c.amount), due_date: c.due_date })) };
      }
      if (kind === 'installments') {
        if (!app.feature('installments')) return { error: 'ميزة التقسيط غير مفعّلة — الإعدادات ← الميزات' };
        if (!can('see_debts')) return NO;
        const [rows, { customers }] = await Promise.all([app.installments.list(), data()]);
        const cn = new Map(customers.map((c) => [c.id, c.name]));
        link('/installments', 'التقسيط');
        return { currency: code, plans: rows.filter((r) => r.progress.status === 'active').slice(0, 20).map((r) => ({ number: r.plan.number, customer: cn.get(r.plan.customer_id) || null, remaining: money(r.progress.remaining), overdue: money(r.progress.overdue), late_installments: r.progress.lateCount, next_due: r.progress.next ? { date: r.progress.next.due, amount: money(r.progress.next.left) } : null })) };
      }
      if (kind === 'orders') {
        if (!app.feature('orders')) return { error: 'ميزة الطلبيات غير مفعّلة — الإعدادات ← الميزات' };
        const list = (await app.orders.list()).filter(orderOpen);
        link('/orders', 'الطلبيات');
        return { currency: code, open_orders: list.slice(0, 20).map((o) => ({ number: o.number || null, title: o.title, customer: o.customer_name || null, status: ORDER_STATUS[o.status] || o.status, due_date: o.due_date || null, total: money(o.total || 0), delivery: o.delivery === 'delivery' ? 'توصيل' : 'استلام من المحل' })), count: list.length };
      }
      if (kind === 'quotes') {
        if (!app.feature('quotes')) return { error: 'ميزة عروض الأسعار غير مفعّلة — الإعدادات ← الميزات' };
        if (!can('sell')) return NO;
        const list = (await app.quotes.list()).filter((q) => quoteState(q, today) === 'open' || quoteState(q, today) === 'expired').sort((a, b) => (a.valid_until < b.valid_until ? -1 : 1));
        link('/quotes', 'عروض الأسعار');
        return { currency: code, quotes: list.slice(0, 20).map((q) => ({ number: q.number || null, customer: q.customer_name || null, total: money(q.total), status: QUOTE_STATUS[quoteState(q, today)], valid_until: q.valid_until })), count: list.length };
      }
      return { error: 'kind: cheques | installments | orders | quotes' };
    },

    // ---------- مواعيد السداد، الأسعار الخاصة، طلبيات التجار، الفواتير المشتركة، المحلات، المندوبون، الميزان ----------
    async get_more_records({ kind, name, period, from, to }) {
      const owner = !app.staff || !!app.user?.owner;
      if (kind === 'credit_dues') {
        if (!can('see_debts')) return NO;
        const all = await app.customers.duesList(today);
        link('/customers/dues', 'مواعيد السداد');
        const hit = name ? findByName(all, String(name), 20) : all;
        return { currency: code, overdue_total: money(all.reduce((a, r) => a + r.dues.late, 0)), overdue_customers: all.filter((r) => r.dues.late).length,
          customers: hit.slice(0, 20).map((r) => ({ name: r.name, debt: money(r.balance), overdue: money(r.dues.late), invoices: r.dues.items.slice(0, 6).map((x) => ({ number: x.number || null, due_date: x.date, left: money(x.left), ...(x.days < 0 ? { days_late: -x.days } : { days_left: x.days }) })) })),
          ...(all.length ? {} : { note: 'لا فواتير آجلة لها موعد سداد. الموعد يُكتب عند الدفع بالدين، أو مدة ثابتة لكل زبون.' }) };
      }
      if (kind === 'special_prices') {
        if (!can('discount')) return NO;
        if (!name) return { error: 'أسعار أي زبون؟' };
        const r = await person('customers', String(name)); if (r.error) return r;
        const rows = await app.custPrices.list(r.c.id);
        link(`/customers/prices?id=${r.c.id}`, `أسعار ${r.c.name}`);
        return { customer: r.c.name, count: rows.length, prices: rows.slice(0, 40).map((x) => ({ product: x.name, special_price: money(x.price), currency: x.currency, normal_price: money(x.unit ? x.unit.sell_price || 0 : x.product.sell_price) })) };
      }
      if (kind === 'supplier_orders') {
        if (!can('purchases')) return NO;
        const all = await app.supply.list();
        const list = name ? all.filter((o) => findByName([{ id: o.id, name: o.supplier_name || '' }], String(name), 1).length) : all.filter((o) => o.progress.open);
        link('/inventory/orders', 'طلبيات التجار');
        const amount = (v, u) => `${qty(v)} ${UNITS[u] ? unitOf(u).name : u}`; // وحدة الصنف أو اسم العبوة (كرتونة)
        return { orders: list.slice(0, 12).map((o) => ({ number: o.number || null, supplier: o.supplier_name || null, state: SUPPLY_STATE[o.progress.state], expected_date: o.due_date || null, items: o.progress.ordered, arrived_complete: o.progress.complete,
          ...(o.progress.missing && o.progress.state !== 'waiting' ? { missing: o.progress.rows.filter((x) => x.left > 0).slice(0, 12).map((x) => ({ product: x.item.name, missing: amount(x.left, x.item.unit), ordered: amount(x.item.qty, x.item.unit) })) } : {}) })), count: list.length };
      }
      if (kind === 'shared_invoices') {
        const [seesIn, seesOut] = [can('purchases'), can('see_debts')];
        if (!seesIn && !seesOut) return NO;
        const [inbox, sent] = await Promise.all([seesIn ? app.shared.inbox() : [], seesOut ? app.shared.sentList() : []]);
        const IN = { new: 'تنتظر أن تُدخل', entered: 'دخلت المشتريات', refused: 'قلت إنها لم تصل', cancelled: 'ألغاها التاجر' };
        link('/shared', 'فواتير التجار');
        return { received: inbox.slice(0, 12).map((x) => ({ from: x.doc.from.name, number: x.doc.number || null, total: money(x.doc.total), currency: x.doc.currency, state: IN[inboxState(x)] })),
          sent: sent.slice(0, 15).map((x) => ({ customer: x.name, invoice: x.invoice.number, total: money(x.invoice.total), state: x.text, ...(x.diffs.length ? { differences: x.diffs.slice(0, 10).map((d) => `${d.name}: ${diffText(d)}`), missing_value: money(missingValue(x.diffs)) } : {}) })) };
      }
      if (kind === 'shops') {
        if (!owner) return NO;
        const r = rangeOf(from || to || period ? { period, from, to } : { period: 'today' });
        const state = await app.shops.state();
        const { rows } = await app.shops.summary(state, { from: r.cur.from, to: r.cur.to, key: `ask:${r.cur.from}:${r.cur.to}` });
        link('/shops', 'محلاتي وفروعي');
        const view = (x) => ({ sales: money(x.sales), returns: money(x.returns), profit: money(x.profit), expenses: money(x.expenses), currency: x.currency });
        const known = rows.filter((x) => x.source !== 'none');
        return { period: r.label, shops: rows.map((x) => (x.source === 'none' ? { name: x.name, note: 'أرقامه غير معروفة على هذا الجهاز الآن' } : { name: x.name, ...view(x), ...(quietDays(x, now.getTime()) ? { days_without_sale: quietDays(x, now.getTime()) } : {}) })),
          ...(known.length > 1 ? { total: groupTotals(known).map((x) => ({ shops: x.shops, ...view(x) })) } : {}), ...(rows.length < 2 ? { note: 'محل واحد فقط. إضافة فرع أو محل آخر من «محلاتي وفروعي».' } : {}) };
      }
      if (kind === 'reps') {
        const all = app.reps.list();
        const mine = !owner && !can('reports') ? all.filter((m) => m.id === app.user?.id) : all;
        if (!mine.length && all.length) return NO;
        link('/reps', 'المندوبون');
        if (!all.length) return { reps: [], note: 'لا مندوبين بعد. المندوب موظف دوره «مندوب مبيعات» وله سيارة.' };
        const r = rangeOf(from || to || period ? { period, from, to } : { period: 'today' });
        const days = await app.reps.days(mine, { from: r.cur.from, to: r.cur.to });
        return { period: r.label, currency: code, reps: mine.map((m) => { const d = days.get(m.id); return { name: m.name, sales: money(d.net), invoices: d.count, debts_collected: money(d.collected), sold_on_debt: money(d.credit), cash_to_hand_over: money(d.handover), by_transfer: money(d.app), products_left_in_car: d.left }; }) };
      }
      if (kind === 'cash_app_balance') {
        if (!owner) return NO;
        link('/liquidity', 'ميزان الكاش والتطبيق');
        const plan = await app.liquidity.plan();
        if (!plan) return { note: 'الميزان غير مشغّل. يفتح الشاشة ويكتب عمولة التحويل وكم معه كاش وكم بالتطبيق مرة واحدة.' };
        return { currency: code, cash_now: money(plan.have.cash), app_now: money(plan.have.app), convert_cash_to_app: money(plan.totals.app.convert), app_fee: money(plan.totals.app.cost), convert_app_to_cash: money(plan.totals.cash.convert), cash_fee: money(plan.totals.cash.cost),
          payments: plan.rows.slice(0, 12).map((x) => ({ to: x.name, due_date: x.date, amount: money(x.amount), accepts: x.pay === 'app' ? 'تطبيق فقط' : x.pay === 'cash' ? 'كاش فقط' : 'الاثنان', ...(x.convert ? { convert: money(x.convert) } : {}), ...(x.short ? { still_short: money(x.short) } : {}) })) };
      }
      if (kind === 'removed_items') {
        if (!owner) return NO;
        const r = rangeOf(from || to || period ? { period, from, to } : { period: 'last_7_days' });
        const events = (await app.trail.events(r.cur.from)).filter((e) => e.at < r.cur.to);
        const st = app.shop?.settings?.staff || null;
        link('/trail?kind=cart', 'سجل الحركات');
        return { period: r.label, currency: code, note: 'أصناف أُزيلت من السلة قبل حفظ الفاتورة. أغلبها أخطاء مسح: لا تتهم أحدًا.', people: removedByPerson(events).slice(0, 12).map((p) => ({ name: staffName(st, p.by), times: p.times, value: money(p.value) })),
          latest: events.filter((e) => e.kind === 'cart').slice(0, 10).map((e) => ({ at: `${localDay(new Date(e.at))} ${new Date(e.at).toTimeString().slice(0, 5)}`, by: staffName(st, e.by), items: e.lines.slice(0, 4) })) };
      }
      if (kind === 'auditor') {
        if (!owner) return NO;
        if (!app.feature('auditor')) return { error: '«المدقق المالي» ميزة غير مفعّلة — تُفعَّل من الإعدادات ← الميزات' };
        link('/auditor', 'المدقق المالي');
        const r = await app.auditor.report();
        return { period: `آخر ${r.days} يومًا`, currency: code, confirmed_loss: money(r.totals.lost), missed_or_to_review: money(r.totals.check), stuck_money: money(r.totals.stuck),
          findings: r.findings.slice(0, 10).map((f) => ({ kind: AUDIT_KINDS[f.kind].label, title: f.title, amount: f.amount ? money(f.amount) : null, details: f.text })),
          could_not_check: r.coverage.map((x) => x.title), note: 'لا تجمع الأنواع الثلاثة معًا. ما يخص موظفًا «يحتاج مراجعة» لا اتهام.' };
      }
      if (kind === 'goods_back') {
        if (!can('purchases')) return NO;
        const rows = await app.goodsBack.list();
        const hit = name ? new Set(findByName([...new Map(rows.map((r) => [r.supplier.id, r.supplier])).values()], String(name), 1).map((x) => x.id)) : null;
        const list = hit ? rows.filter((r) => hit.has(r.supplier.id)) : rows;
        link('/inventory/goodsback', 'ماذا أرجّع؟');
        const view = (r) => ({ product: r.p.name, supplier: r.supplier.name, invoice: r.number, left: qty(r.left), value: money(r.worth), return_state: deadlineText(r.v), ...(r.extra ? { will_not_sell_before_deadline: qty(r.extra), money_back: money(r.extraWorth) } : {}) });
        return { currency: code, return_now: worthReturning(list).slice(0, 12).map(view), can_return: list.filter((r) => canReturn(r) && !r.extra).slice(0, 12).map(view),
          suppliers_without_terms: missingTerms(list).slice(0, 8).map((x) => x.supplier.name), note: 'will_not_sell_before_deadline تقدير من سرعة البيع في آخر 30 يومًا.' };
      }
      if (kind === 'partners') {
        if (!owner) return NO;
        link('/partners', 'الشركاء');
        const r = rangeOf(from || to || period ? { period, from, to } : { period: 'this_month' });
        const rep = await app.partners.report({ from: r.cur.from, to: r.cur.to });
        if (!rep.since) return { note: 'لم يكتب الشركاء ونسبهم بعد. يفتح «الشركاء» ويضيفهم مرة واحدة.' };
        return { period: r.label, currency: code, split_since: rep.since, net_profit: money(rep.net), partners: rep.rows.map((x) => ({ name: x.partner.name, percent: x.bp / 100, share: money(x.profit), withdrew: money(x.out), deposited: money(x.in), balance_until_today: money(x.balance) })) };
      }
      if (kind === 'gift_cards') {
        const [cards, use] = await Promise.all([app.gifts.list(), app.gifts.usage()]);
        link('/gifts', 'القسائم والهدايا');
        const open = cards.filter((c) => c.left > 0);
        // الرمز لا يُرسل: من يعرفه يشتري به
        return { currency: code, open_cards: open.length, money_left_in_cards: money(open.reduce((a, c) => a + c.left, 0)), cards: open.slice(0, 15).map((c) => ({ card: c.name, sold_for: money(c.sold), left: money(c.left), sold_on: localDay(new Date(c.created_at)) })),
          coupons: app.gifts.coupons().map((c) => ({ code: c.code, discount: couponValue(c, code), conditions: couponText(c, code), stopped: c.active === false, invoices: use.get(c.code)?.count || 0, sales: money(use.get(c.code)?.total || 0) })) };
      }
      return { error: 'kind: auditor | goods_back | partners | gift_cards | credit_dues | special_prices | supplier_orders | shared_invoices | shops | reps | cash_app_balance | removed_items' };
    },

    // ---------- شرح التطبيق وفتح الشاشات ----------
    async how_to({ question }) {
      const r = searchHelp(question);
      if (!r.topics.length && !r.faq.length) { link('/help', 'دليل الاستخدام'); return { found: false, note: 'لا شرح مطابق في الدليل. اشرح مما تعرفه عن أدواتك فقط، واقترح فتح «دليل الاستخدام» أو «الدعم الفني».' }; }
      if (r.topics[0]) link(`/help/topic?id=${r.topics[0].id}`, `شرح: ${r.topics[0].title}`);
      const go = r.topics[0]?.route || r.faq[0]?.route;
      if (go) link(go, 'افتح الشاشة');
      return { found: true, topics: r.topics.map(({ title, why, steps, tips }) => ({ title, why, steps, tips })), faq: r.faq.map(({ q, a }) => ({ q, a })), note: 'اشرح للمستخدم الخطوات باختصار كما هي هنا. ظهر له زر يفتح الشرح والشاشة.' };
    },
    async open_screen({ screen, name }) {
      const n = String(name || '').trim();
      if (screen === 'customer' || screen === 'supplier' || screen === 'product') {
        if (!n) return { error: 'اسم من؟' };
        if (screen === 'product') { const r = await product(n); if (r.error) return r; if (!can('products')) return NO; link(`/products/edit?id=${r.p.id}`, `بطاقة ${r.p.name}`); return { ok: true, note: 'ظهر للمستخدم زر يفتحها' }; }
        if (screen === 'supplier' && !can('purchases')) return NO;
        const r = await person(screen === 'customer' ? 'customers' : 'suppliers', n); if (r.error) return r;
        link(`/${screen === 'customer' ? 'customers' : 'suppliers'}/view?id=${r.c.id}`, screen === 'customer' ? `صفحة ${r.c.name}` : `حساب ${r.c.name}`);
        return { ok: true, note: 'ظهر للمستخدم زر يفتحها' };
      }
      const s = SCREENS[screen];
      if (!s) return { error: `شاشة غير معروفة. المتاح: ${Object.keys(SCREENS).join(', ')}, customer, supplier, product` };
      if (s.feature && !app.feature(s.feature)) return { error: `«${s.label}» ميزة غير مفعّلة — تُفعَّل من الإعدادات ← الميزات` };
      if (s.perm && !(s.perm === 'owner' ? (!app.staff || app.user?.owner) : can(s.perm))) return NO;
      link(s.route, s.label);
      return { ok: true, note: `ظهر للمستخدم زر «افتح ${s.label}» — لا تفتح الشاشة وحدها` };
    },

    // ---------- مسودات إضافية ----------
    async draft_customer_refund({ customer, amount, note }) {
      if (!can('cash') || !(can('credit') || can('sell'))) return NO;
      const r = await person('customers', customer); if (r.error) return r;
      const a = minor(amount); if (!a) return { error: 'كم دفعت له؟' };
      const credit = -r.c.balance;
      if (credit <= 0) return { error: r.c.balance > 0 ? `ليس لـ ${r.c.name} رصيد عند المحل — بل عليه ${money(r.c.balance)}. إن كان المقصود أنه هو دفع فاستعمل draft_customer_payment، وإن أخذ مالًا دينًا فاستعمل draft_customer_debt` : `حساب ${r.c.name} صافٍ: لا رصيد له ليُصرف. إن أخذ مالًا دينًا فاستعمل draft_customer_debt` };
      if (a > credit) return { error: `رصيده عند المحل ${money(credit)} فقط — لا يُصرف له أكثر منه (الزائد يُسجَّل دينًا بـ draft_customer_debt)` };
      return draft({ kind: 'customer_refund', key: r.c.id, title: `صرف رصيد لـ ${r.c.name}: ${fm(a)}`, warnings: [], facts: [['له عندك الآن', fm(credit)], ['يبقى له بعدها', fm(credit - a)], ['يخرج من', 'الصندوق نقدًا']], data: { customerId: r.c.id, name: r.c.name, amount: a, note: note ? String(note).slice(0, 60) : null } });
    },
    async draft_customer_debt({ customer, amount, note }) {
      if (!can('credit')) return NO;
      const r = await person('customers', customer); if (r.error) return r;
      const a = minor(amount); if (!a) return { error: 'مبلغ الدين؟' };
      const info = await app.customers.creditInfo(r.c.id, a);
      if (info.over && !can('over_limit')) return { error: `يتجاوز حد دين ${r.c.name} (${money(info.limit)}) — يحتاج موافقة المدير: يُسجَّل من صفحة الزبون` };
      return draft({ kind: 'customer_debt', key: r.c.id, title: `دين على ${r.c.name}: ${fm(a)}`, warnings: info.over ? [`يتجاوز حد دينه (${fm(info.limit)})`] : [], facts: [['عليه الآن', fm(Math.max(0, r.c.balance))], ['يصير عليه', fm(r.c.balance + a)]], data: { customerId: r.c.id, name: r.c.name, amount: a, note: note ? String(note).slice(0, 80) : null } });
    },
    async draft_customer_update({ customer, new_name, phone, credit_limit, note }) {
      if (!can('credit') && !can('sell')) return NO;
      const r = await person('customers', customer); if (r.error) return r;
      const ch = {}, facts = [];
      if (new_name && String(new_name).trim() !== r.c.name) { ch.name = String(new_name).trim().slice(0, 60); facts.push(['الاسم', ch.name]); }
      if (phone !== undefined && phone !== null) { ch.phone = String(phone).trim() || null; facts.push(['الجوال', ch.phone || 'بلا رقم']); }
      if (note !== undefined && note !== null) { ch.note = String(note).trim().slice(0, 200) || null; facts.push(['ملاحظة', ch.note || '—']); }
      if (credit_limit !== undefined && credit_limit !== null) {
        if (!can('over_limit')) return { error: 'لا صلاحية — تحديد حد الدين ليس من صلاحيات هذا المستخدم' };
        const l = Number(credit_limit) < 0 ? null : minor(credit_limit);
        ch.credit_limit = l; facts.push(['حد الدين', l === null ? 'بلا حد' : fm(l)]);
      }
      if (!facts.length) return { error: 'ماذا أغيّر؟ (الاسم، الجوال، حد الدين، ملاحظة)' };
      return draft({ kind: 'customer_update', key: r.c.id, title: `تعديل بيانات ${r.c.name}`, warnings: [], facts, data: { customerId: r.c.id, name: r.c.name, changes: ch } });
    },
    async draft_supplier({ name, phone, opening_balance }) {
      if (!can('purchases')) return NO;
      const n = String(name || '').trim(); if (!n) return { error: 'اسم التاجر؟' };
      const { suppliers } = await data();
      const open = opening_balance ? minor(opening_balance) : 0;
      if (open === null) return { error: 'الرصيد السابق غير مفهوم' };
      return draft({ kind: 'supplier', key: n, title: `تاجر جديد: ${n}`, warnings: findSame(suppliers, { name: n, phone }) ? [sameText(findSame(suppliers, { name: n, phone }))] : [], facts: [...(phone ? [['الجوال', String(phone)]] : []), ...(open ? [['عليك له الآن', fm(open)]] : [])], data: { name: n, phone: phone ? String(phone).trim() : null, opening: open || 0 } });
    },
    async draft_supplier_debt({ supplier, amount, note }) {
      if (!can('purchases')) return NO;
      const r = await person('suppliers', supplier); if (r.error) return r;
      const a = minor(amount); if (!a) return { error: 'المبلغ؟' };
      return draft({ kind: 'supplier_debt', key: r.c.id, title: `بضاعة بالدين من ${r.c.name}: ${fm(a)}`, warnings: ['لا يغيّر المخزون — لإدخال أصناف استعمل فاتورة شراء'], facts: [['عليك له الآن', fm(Math.max(0, r.c.balance))], ['يصير عليك له', fm(r.c.balance + a)]], data: { supplierId: r.c.id, name: r.c.name, amount: a, note: note ? String(note).slice(0, 80) : null } });
    },
    async draft_product_update({ product: name, new_name, price, cost, wholesale_price, barcode, low_stock_alert, expiry_date }) {
      if (!can('products')) return NO;
      const r = await product(name); if (r.error) return r;
      const p = r.p, ch = {}, facts = [], warnings = [];
      if (new_name && String(new_name).trim() !== p.name) { ch.name = String(new_name).trim().slice(0, 80); facts.push(['الاسم', ch.name]); }
      if (price !== undefined && price !== null) { const v = minor(price); if (!v) return { error: 'السعر الجديد؟' }; ch.sell_price = v; facts.push(['سعر البيع', `${fm(p.sell_price)} ← ${fm(v)}`]); }
      if (cost !== undefined && cost !== null) { if (!can('see_cost')) return NO; const v = minor(cost); if (v === null) return { error: 'التكلفة؟' }; ch.cost_price = v; facts.push(['التكلفة', `${fm(p.cost_price || 0)} ← ${fm(v)}`]); }
      if (wholesale_price !== undefined && wholesale_price !== null) { const v = Number(wholesale_price) <= 0 ? null : minor(wholesale_price); ch.wholesale_price = v; facts.push(['سعر الجملة', v === null ? 'بلا سعر جملة' : fm(v)]); }
      if (barcode !== undefined && barcode !== null) { const b = String(barcode).replace(/\D/g, '') || null; if (b) { const dup = await app.products.findByCode(b); if (dup && dup.product.id !== p.id) return { error: `الباركود مسجّل لـ «${dup.product.name}»` }; } ch.barcode = b; facts.push(['الباركود', b || 'بلا باركود']); }
      if (low_stock_alert !== undefined && low_stock_alert !== null) { const v = Number(low_stock_alert) > 0 ? toMilli(low_stock_alert) : null; ch.low_stock = v; facts.push(['نبّهني حين يصل', v === null ? 'الافتراضي' : String(qty(v))]); }
      if (expiry_date !== undefined && expiry_date !== null) { const d = /^\d{4}-\d{2}-\d{2}$/.test(String(expiry_date)) ? String(expiry_date) : null; if (!d && expiry_date) return { error: 'تاريخ الصلاحية هكذا: YYYY-MM-DD' }; ch.expiry_date = d; facts.push(['الصلاحية', d || 'بلا تاريخ']); }
      if (!facts.length) return { error: 'ماذا أغيّر في الصنف؟' };
      const newPrice = ch.sell_price ?? p.sell_price, newCost = ch.cost_price ?? (p.avg_cost || p.cost_price);
      if (newCost && newPrice < newCost) warnings.push('سعر البيع أقل من التكلفة');
      if (ch.sell_price && p.sell_price && (ch.sell_price > p.sell_price * 2 || ch.sell_price < p.sell_price / 2)) warnings.push('فرق كبير عن السعر الحالي');
      return draft({ kind: 'product_update', key: p.id, title: `تعديل «${p.name}»`, warnings, facts, data: { productId: p.id, name: p.name, changes: ch } });
    },
    async draft_bulk_price_change({ category, query, percent, amount, round_to }) {
      if (!can('products')) return NO;
      const pct = Number(percent) || 0, n = Number(amount) || 0, add = n ? (n < 0 ? -minor(-n) : minor(n)) : 0;
      if (!pct && !add) return { error: 'كم النسبة أو المبلغ؟ (مثال: percent: 5 أو amount: 0.5)' };
      if (Math.abs(pct) > 90) return { error: 'النسبة كبيرة جدًا — تأكد منها' };
      const { products } = await data();
      let list = products, what = 'كل الأصناف';
      if (category) {
        const cats = await app.products.categories();
        const hit = findByName(cats, category, 3);
        if (!hit.length) return { error: `لا تصنيف باسم «${category}»`, categories: cats.map((c) => c.name).slice(0, 30) };
        if (hit.length > 1 && normalizeArabic(hit[0].name) !== normalizeArabic(category)) return { error: 'أكثر من تصنيف يطابق — اسأل المستخدم أيها', candidates: hit.map((c) => c.name) };
        list = products.filter((p) => p.category_id === hit[0].id); what = `تصنيف «${hit[0].name}»`;
      } else if (query) {
        const q = normalizeArabic(query);
        list = products.filter((p) => normalizeArabic(p.name).includes(q)); what = `الأصناف التي في اسمها «${query}»`;
      }
      list = list.filter((p) => p.sell_price > 0);
      if (!list.length) return { error: `لا أصناف في ${what}` };
      if (list.length > 400) return { error: `${list.length} صنفًا — كثير على مرة واحدة. حدّد تصنيفًا، أو استعمل الأصناف ← أدوات ← «تحديث الأسعار»` };
      const step = Math.max(1, minor(Number(round_to) > 0 ? Number(round_to) : 0.1) || 1);
      const lines = list.map((p) => ({ productId: p.id, name: p.name, from: p.sell_price, to: bulkPrice(p.sell_price, { percent: pct, amount: add, step }), cost: p.avg_cost || p.cost_price || 0 })).filter((l) => l.to !== l.from);
      if (!lines.length) return { error: 'لا يتغير أي سعر بهذا التقريب' };
      const below = lines.filter((l) => l.cost && l.to < l.cost).length;
      const how = `${pct ? `${pct > 0 ? '+' : ''}${pct}%` : ''}${pct && add ? ' و' : ''}${add ? `${add > 0 ? '+' : '−'}${fm(Math.abs(add))}` : ''}`;
      return draft({ kind: 'bulk_price', key: 'bulk', title: `${pct + add >= 0 ? 'رفع' : 'تخفيض'} أسعار ${what} (${how}): ${lines.length} صنف`, warnings: below ? [`${below} صنف يصير سعره أقل من تكلفته`] : [], facts: lines.slice(0, 6).map((l) => [l.name, `${fm(l.from)} ← ${fm(l.to)}`]).concat(lines.length > 6 ? [[`و${lines.length - 6} صنفًا آخر`, '']] : []), data: { lines: lines.map(({ productId, name, from, to }) => ({ productId, name, from, to })) } });
    },
    async draft_stock_adjust({ product: name, actual_qty, damaged_qty, note }) {
      if (!can('purchases')) return NO;
      const r = await product(name); if (r.error) return r;
      const p = r.p, u = unitOf(p.unit);
      if (damaged_qty !== undefined && damaged_qty !== null) {
        const q = toMilli(damaged_qty); if (!q) return { error: 'كم التالف؟' };
        if (q % 1000 && !u.measured) return { error: `«${p.name}» يُعدّ بالحبة` };
        return draft({ kind: 'damage', key: p.id, title: `تالف من «${p.name}»: ${qty(q)} ${u.short}`, warnings: q > p.qty ? [`أكثر من الموجود (${qty(p.qty)})`] : [], facts: [['الموجود الآن', `${qty(p.qty)} ${u.short}`], ['يصير', `${qty(p.qty - q)} ${u.short}`]], data: { productId: p.id, name: p.name, qty: q, note: note ? String(note).slice(0, 80) : null } });
      }
      const n = Number(actual_qty);
      if (!Number.isFinite(n) || n < 0) return { error: 'كم الموجود فعلًا؟ (actual_qty) أو كم التالف؟ (damaged_qty)' };
      const a = Math.round(n * 1000);
      if (a % 1000 && !u.measured) return { error: `«${p.name}» يُعدّ بالحبة` };
      if (a === p.qty) return { error: `المسجّل أصلًا ${qty(p.qty)} — لا فرق` };
      const warnings = Math.abs(a - p.qty) > Math.max(20000, Math.abs(p.qty)) ? ['فرق كبير عن المسجّل — تأكد من العدد'] : [];
      return draft({ kind: 'stock_count', key: p.id, title: `جرد «${p.name}»: الموجود ${qty(a)} ${u.short}`, warnings, facts: [['المسجّل في التطبيق', `${qty(p.qty)} ${u.short}`], ['الفرق', `${a > p.qty ? '+' : '−'}${qty(Math.abs(a - p.qty))} ${u.short}`]], data: { productId: p.id, name: p.name, recorded: p.qty, actual: a, unit_cost: p.avg_cost || p.cost_price || 0 } });
    },
    async draft_cash({ action, amount }) {
      if (!can('cash')) return NO;
      const a = minor(amount); if (a === null) return { error: action === 'open' ? 'كم في الدرج الآن؟' : 'كم عددت في الدرج؟' };
      const s = await app.cash.summary(); // «صندوق لكل موظف»: صندوق من يسأل وحده
      const name = app.ctx.drawer ? 'صندوقك' : 'الصندوق';
      if (action === 'open') {
        if (s.session) return { error: `${name} مفتوح من قبل` };
        return draft({ kind: 'cash_open', key: 'cash', title: `فتح ${name} بـ ${fm(a)}`, warnings: [], facts: [], data: { amount: a } });
      }
      const diff = a - s.expectedCash;
      return draft({ kind: 'cash_close', key: 'cash', title: `إغلاق ${name}: عددت ${fm(a)}`, warnings: diff ? [diff > 0 ? `زيادة ${fm(diff)} عن المتوقع` : `عجز ${fm(-diff)} عن المتوقع`] : [], facts: [['المتوقع في الدرج', fm(s.expectedCash)], ['المعدود', fm(a)], ['النتيجة', diff === 0 ? 'مطابق ✓' : diff > 0 ? `زيادة ${fm(diff)}` : `عجز ${fm(-diff)}`]], data: { counted: a } });
    },
    async draft_whatsapp({ customer, kind, text }) {
      if (!seesCustomer()) return NO;
      const r = await person('customers', customer); if (r.error) return r;
      const c = r.c, shopName = app.shop?.name || '';
      let msg;
      if (kind === 'statement') {
        const full = await app.customers.get(c.id);
        msg = statementText({ shopName, customerName: c.name, entries: full.raw, currency: code });
      } else if (kind === 'custom') {
        msg = String(text || '').trim().slice(0, 800);
        if (!msg) return { error: 'نص الرسالة؟' };
      } else {
        if (c.balance <= 0) return { error: `لا دين على ${c.name} ليُذكَّر به` };
        msg = reminderText({ shopName, customerName: c.name, balance: c.balance, currency: code });
      }
      const has = !!normalizePhone(c.phone);
      return draft({ kind: 'whatsapp', key: `${c.id}:${kind || 'reminder'}`, title: `${kind === 'statement' ? 'كشف حساب' : kind === 'custom' ? 'رسالة' : 'تذكير بالدين'} على واتساب إلى ${c.name}`, warnings: has ? [] : ['لا رقم جوال له — ستختار جهة الاتصال من واتساب'], facts: [], preview: msg, data: { phone: c.phone || null, text: msg, name: c.name } });
    },
  };
}

export const UNIT_KEYS = Object.keys(UNITS);
