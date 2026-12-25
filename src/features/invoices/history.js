// سجل الفواتير: بحث برقم الفاتورة أو اسم الزبون/المورّد أو اسم صنف، وتصفية بالنوع والتاريخ. الضغط يفتح الفاتورة.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, input, money, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { filterInvoices, INVOICE_TITLES, dateTimeText, invoiceName, isVoid, replacedIds } from '../../domain/invoice.js';
import { normalizeArabic } from '../../domain/product.js';
import { app } from '../../core/app.js';
import { staffName } from '../../domain/staff.js';
import { bus } from '../../core/bus.js';
import { startOfDay } from '../../core/queries.js';
import { showReceipt } from '../sale/receipt.js';
import { showVoucher } from '../customers/voucher.js';
import { matchesInvoiceNumber } from '../../domain/numbering.js';

const TYPES = [['', 'الكل'], ['sale', 'بيع'], ['sale_return', 'مرتجع'], ['purchase', 'شراء'], ['purchase_return', 'مرتجع شراء'], ['receipt', 'سندات القبض'], ['void', 'الملغاة']];
const RANGES = [['today', 'اليوم'], ['week', 'آخر 7 أيام'], ['month', 'آخر 30 يومًا'], ['all', 'كل الوقت']];
const ICON = { sale: 'receipt', sale_return: 'undo', purchase: 'truck', purchase_return: 'undo' };

export function renderInvoices(el, params) {
  let all = [];
  let lines = null;
  let receipts = [];
  let names = { customerNames: new Map(), supplierNames: new Map() };
  let replaced = new Set();
  const partyOf = (i) => names.customerNames.get(i.customer_id) || names.supplierNames.get(i.supplier_id) || invoiceName(i);
  const voidTag = (i) => (isVoid(i) ? h('span', { class: 'tag-cancelled' }, replaced.has(i.id) ? 'عُدّلت' : 'ملغاة') : null);
  const open = (i) => showReceipt(i.id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true });
  let type = params.type || '';
  let range = params.range || 'week';
  let staff = params.staff || '';   // فواتير موظف واحد (من صفحة المندوب)
  const q = input({ type: 'search', placeholder: 'رقم الفاتورة أو السند، الاسم، أو اسم صنف', autocomplete: 'off' });
  const typeChips = h('div', { class: 'chips chips-scroll' });
  const rangeChips = h('div', { class: 'chips chips-scroll' });
  const body = h('div');
  el.append(header('الفواتير', { back: true }), h('div', { class: 'page' }, h('div', { class: 'search-row' }, icon('search', 20), q), h('div', { class: 'inv-filters' }, typeChips, rangeChips), body));

  function from() {
    const d = startOfDay();
    if (range === 'week') d.setDate(d.getDate() - 6);
    if (range === 'month') d.setDate(d.getDate() - 29);
    return range === 'all' ? null : d.toISOString();
  }

  async function paint() {
    fill(typeChips, ...TYPES.map(([k, l]) => h('button', { class: `chip ${type === k ? 'on' : ''}`, type: 'button', onclick: () => { type = k; paint(); } }, l)));
    fill(rangeChips, staff ? h('button', { class: 'chip on', type: 'button', onclick: () => { staff = ''; paint(); } }, icon('user', 16), staffName(app.shop?.settings?.staff, staff), icon('x', 14)) : null, ...RANGES.map(([k, l]) => h('button', { class: `chip ${range === k ? 'on' : ''}`, type: 'button', onclick: () => { range = k; paint(); } }, l)));
    const query = q.value.trim();
    if (type === 'receipt') { paintReceipts(query); return; }
    let productHits = new Set();
    const nq = normalizeArabic(query);
    if (nq && !/^\d+$/.test(nq)) {
      if (!lines) lines = await app.db.invoice_lines.toArray();   // تُحمَّل مرة واحدة عند أول بحث باسم
      productHits = new Set(lines.filter((l) => normalizeArabic(l.name).includes(nq)).map((l) => l.invoice_id));
    }
    const items = filterInvoices(staff ? all.filter((i) => i.created_by === staff) : all, { query, type, from: from() }, { ...names, productHits });
    const total = items.filter((i) => i.type === 'sale').reduce((a, i) => a + i.total, 0);
    fill(body, items.length ? h('div', null,
      h('div', { class: 'list-count muted small' }, `${items.length} فاتورة`, type === 'sale' || !type ? [' — مبيعات ', money(total)] : null,
        type === 'void' ? ' — ملغاة أو عُدّلت: لا تدخل في التقارير، وبضاعتها ومالها رجعا' : null),
      isWide() ? invoiceTable(items) : h('div', { class: 'list' }, ...items.slice(0, 150).map((i) => {
        const party = partyOf(i);
        return h('button', { class: `row row-tap ${isVoid(i) ? 'entry-cancelled' : ''}`, type: 'button', onclick: () => open(i) },
          h('span', { class: `row-ic ${i.type === 'sale' ? '' : 'ic-debt'}` }, icon(isVoid(i) ? 'x' : ICON[i.type], 20)),
          h('span', { class: 'row-main' },
            h('span', { class: 'row-title' }, INVOICE_TITLES[i.type].replace('فاتورة ', ''), ' ', num(i.number), voidTag(i) ? [' ', voidTag(i)] : null, party ? h('span', { class: 'muted' }, ` · ${party}`) : null),
            h('span', { class: 'row-sub' }, num(dateTimeText(i.created_at)), i.type === 'sale' && i.paid < i.total ? ' · آجل' : i.type === 'sale_return' && i.paid < i.total ? ' · نزل من دينه' : '')),
          money(i.total, i.currency));
      })),
      !isWide() && items.length > 150 ? h('p', { class: 'muted small' }, 'تظهر أحدث 150 فاتورة — ضيّق البحث لرؤية الأقدم.') : null)
      : emptyState('receipt', 'لا فواتير', query ? `لا فاتورة تطابق «${query}»` : 'لا فواتير في هذه المدة — جرّب «كل الوقت».'));
  }

  function invoiceTable(items) {
    return dataTable({
      rows: items,
      onRow: open,
      rowClass: (i) => (isVoid(i) ? 'dt-cancelled' : ''),
      columns: [
        { key: 'number', label: 'الرقم', by: (i) => i.created_at, cell: (i) => h('strong', null, num(i.number)) },
        { key: 'type', label: 'النوع', by: (i) => i.type, cell: (i) => [h('span', { class: `dt-tag ${i.type === 'sale' ? '' : 'alt'}` }, INVOICE_TITLES[i.type].replace('فاتورة ', '')), voidTag(i) ? [' ', voidTag(i)] : null] },
        { key: 'party', label: 'الاسم', grow: true, by: partyOf, cell: (i) => partyOf(i) || h('span', { class: 'muted' }, '—') },
        { key: 'date', label: 'التاريخ', by: (i) => i.created_at, cell: (i) => num(dateTimeText(i.created_at)) },
        { key: 'pay', label: 'الدفع', by: (i) => (i.paid < i.total ? 1 : 0), cell: (i) => (i.type === 'sale_return' ? (i.paid < i.total ? h('span', { class: 'dt-tag warn' }, 'نزل من دينه') : 'رُدّ نقدًا')
          : i.paid < i.total ? h('span', { class: 'dt-tag warn' }, i.type === 'purchase' ? 'على الحساب' : 'آجل') : 'مدفوعة') },
        { key: 'total', label: 'الإجمالي', num: true, by: (i) => i.total, cell: (i) => money(i.total, i.currency) },
      ],
    });
  }

  // سندات القبض: دفعات الزبائن من ديونهم (ليست فواتير، لكن صاحب المحل يبحث عنها هنا)
  function paintReceipts(query) {
    const f = from();
    const nq = normalizeArabic(query);
    const items = receipts.filter((r) => (!f || r.payment.created_at >= f)
      && (!nq || normalizeArabic(r.customerName).includes(nq) || (r.payment.number && matchesInvoiceNumber(r.payment.number, query))));
    const total = items.reduce((a, r) => a + r.payment.amount, 0);
    fill(body, items.length ? h('div', null,
      h('div', { class: 'list-count muted small' }, `${items.length} سند — المجموع `, money(total)),
      h('div', { class: 'list' }, ...items.slice(0, 150).map((r) => h('button', { class: 'row row-tap', type: 'button', onclick: () => showVoucher(r.payment.id, { doneLabel: 'إغلاق' }) },
        h('span', { class: 'row-ic' }, icon('cash', 20)),
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, 'سند قبض ', r.payment.number ? num(r.payment.number) : null, r.customerName ? h('span', { class: 'muted' }, ` · ${r.customerName}`) : null),
          h('span', { class: 'row-sub' }, num(dateTimeText(r.payment.created_at)))),
        money(r.payment.amount, r.payment.currency)))))
      : emptyState('cash', 'لا سندات قبض', query ? `لا سند يطابق «${query}»` : 'حين يدفع زبون من دينه يُحفظ له سند قبض هنا — جرّب «كل الوقت».'));
  }

  async function load() {
    receipts = await app.customers.receipts();
    const [inv, cs, ss] = await Promise.all([app.db.invoices.toArray(), app.db.customers.toArray(), app.db.suppliers.toArray()]);
    all = inv;
    replaced = replacedIds(inv);
    lines = null;
    names = { customerNames: new Map(cs.map((c) => [c.id, c.name])), supplierNames: new Map(ss.map((s) => [s.id, s.name])) };
    paint();
  }
  let t = null;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(paint, 150); });
  load();
  return bus.on('data', (e) => { if (e.tables.includes('invoices') || e.tables.includes('customer_entries') || e.tables.includes('customers')) load(); });
}
