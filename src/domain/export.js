// تصدير بيانات المحل إلى Excel (نقي): مصنف واحد فيه ورقة لكل ما يهم صاحب المحل — الأصناف، الزبائن وأرصدتهم،
// حركات الديون، التجار، فواتير البيع وأصنافها، المشتريات، المصاريف. يُبنى صفوفًا لـ vendor/xlsx.js.
// المبالغ أرقام بالعملة (لا بالأغورة) فتُجمع في Excel مباشرة، والتواريخ تواريخ حقيقية.
// وحماية البيانات: متى ينبَّه صاحب المحل ليحفظ نسخة احتياطية (backupAdvice).
import { invoiceMemo } from './cart.js';
import { QTY_SCALE } from './units.js';
import { effectiveEntries } from './ledger.js';
import { categoryName } from './expenses.js';

/** الأوراق المتاحة بترتيبها في الملف. period: تتبع المدة المختارة. */
export const EXPORT_SHEETS = Object.freeze([
  { id: 'products', name: 'الأصناف', hint: 'الأسعار والمخزون' },
  { id: 'customers', name: 'الزبائن', hint: 'أرصدتهم (ما لك عندهم)' },
  { id: 'ledger', name: 'حركات الزبائن', hint: 'ديون ودفعات', period: true },
  { id: 'suppliers', name: 'التجار', hint: 'ما عليك لهم' },
  { id: 'sales', name: 'فواتير البيع', hint: 'مع المرتجعات', period: true },
  { id: 'lines', name: 'أصناف الفواتير', hint: 'ما بِيع في كل فاتورة', period: true },
  { id: 'purchases', name: 'المشتريات', hint: 'فواتير الشراء ومرتجعاتها', period: true },
  { id: 'expenses', name: 'المصاريف', hint: '', period: true },
]);

/** مدد التصدير: from/to نصوص ISO (to غير شاملة)، أو null = بلا حد. */
export function exportRange(id, now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth();
  const iso = (d) => d.toISOString();
  const end = iso(new Date(y, m, now.getDate() + 1));
  if (id === 'month') return { from: iso(new Date(y, m, 1)), to: end };
  if (id === '3months') return { from: iso(new Date(y, m - 2, 1)), to: end };
  if (id === 'year') return { from: iso(new Date(y, 0, 1)), to: end };
  return { from: null, to: null };
}
export const EXPORT_PERIODS = Object.freeze([
  { id: 'month', name: 'هذا الشهر' }, { id: '3months', name: 'آخر 3 أشهر' }, { id: 'year', name: 'هذه السنة' }, { id: 'all', name: 'كل المدة' },
]);

const TYPE_NAME = { sale: 'بيع', sale_return: 'مرتجع بيع', purchase: 'شراء', purchase_return: 'مرتجع شراء' };

/**
 * data: { products (مع qty), categories, customers و suppliers (مع balance), customerEntries, invoices, invoiceLines, expenses }
 * opts: { sheets: [ids]، from، to، minor: خانات العملة، showCost: تظهر التكلفة؟ }
 * يرجع [{ id, name, cols, rows }] — الصف الأول عناوين. الورقة الفارغة تبقى بعناوينها.
 */
export function buildWorkbook(data, { sheets = EXPORT_SHEETS.map((s) => s.id), from = null, to = null, minor = 2, showCost = true } = {}) {
  const unit = 10 ** minor;
  const amt = (v) => (Number.isFinite(v) ? v / unit : '');
  const qty = (v) => (Number.isFinite(v) ? v / QTY_SCALE : '');
  const at = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : ''; };
  const inRange = (v) => !!v && (!from || v >= from) && (!to || v < to);
  const live = (list) => (list || []).filter((x) => x && !x.deleted);
  const byTime = (a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);
  const cat = new Map(live(data.categories).map((c) => [c.id, c.name]));
  const cust = new Map((data.customers || []).map((c) => [c.id, c.name]));
  const supp = new Map((data.suppliers || []).map((s) => [s.id, s.name]));
  const invoices = live(data.invoices);

  const make = {
    products: () => ({ cols: [32, 18, 16, 12, 12, 10], rows: [
      ['الاسم', 'الباركود', 'التصنيف', 'سعر البيع', 'سعر التكلفة', 'الكمية'],
      ...live(data.products).map((p) => [p.name, p.barcode || '', cat.get(p.category_id) || '', amt(p.sell_price), showCost ? amt(p.cost_price) : '', qty(p.qty)]),
    ] }),
    customers: () => ({ cols: [28, 16, 14, 30], rows: [
      ['الاسم', 'الجوال', 'الرصيد (عليه)', 'ملاحظة'],
      ...live(data.customers).map((c) => [c.name, c.phone || '', amt(c.balance || 0), c.note || '']),
    ] }),
    ledger: () => {
      const by = new Map();
      for (const e of data.customerEntries || []) { if (!by.has(e.customer_id)) by.set(e.customer_id, []); by.get(e.customer_id).push(e); }
      const rows = [];
      for (const [id, all] of by) {
        if (!cust.has(id)) continue;
        for (const e of effectiveEntries(all)) if (inRange(e.created_at)) rows.push(e);
      }
      return { cols: [18, 28, 12, 12, 30], rows: [
        ['التاريخ', 'الزبون', 'دين عليه', 'دفع', 'البيان'],
        ...rows.sort(byTime).map((e) => [at(e.created_at), cust.get(e.customer_id), e.amount > 0 ? amt(e.amount) : '', e.amount < 0 ? amt(-e.amount) : '', e.note || '']),
      ] };
    },
    suppliers: () => ({ cols: [28, 16, 16, 30], rows: [
      ['الاسم', 'الجوال', 'الرصيد (عليك له)', 'ملاحظة'],
      ...live(data.suppliers).map((s) => [s.name, s.phone || '', amt(s.balance || 0), s.note || '']),
    ] }),
    sales: () => ({ cols: [12, 18, 12, 24, 12, 10, 12, 12, 10, 24], rows: [
      ['الرقم', 'التاريخ', 'النوع', 'الزبون', 'الإجمالي', 'الخصم', 'المدفوع', 'الآجل', 'الحالة', 'ملاحظة'],
      ...invoices.filter((i) => (i.type === 'sale' || i.type === 'sale_return') && inRange(i.created_at)).sort(byTime).map((i) => [
        i.number, at(i.created_at), TYPE_NAME[i.type], cust.get(i.customer_id) || '', amt(i.total), amt(i.discount || 0),
        i.type === 'sale' ? amt(i.paid ?? i.total) : '', i.type === 'sale' ? amt(Math.max(0, i.total - (i.paid ?? i.total))) : '',
        i.status === 'void' ? 'ملغاة' : '', [i.note, invoiceMemo(i)].filter(Boolean).join(' — ')]),
    ] }),
    lines: () => {
      const inv = new Map(invoices.filter((i) => (i.type === 'sale' || i.type === 'sale_return') && i.status !== 'void' && inRange(i.created_at)).map((i) => [i.id, i]));
      const rows = live(data.invoiceLines).filter((l) => inv.has(l.invoice_id))
        .sort((a, b) => byTime(inv.get(a.invoice_id), inv.get(b.invoice_id)) || (a.position || 0) - (b.position || 0));
      return { cols: [12, 18, 12, 32, 10, 12, 10, 12], rows: [
        ['رقم الفاتورة', 'التاريخ', 'النوع', 'الصنف', 'الكمية', 'السعر', 'الخصم', 'الإجمالي'],
        ...rows.map((l) => { const i = inv.get(l.invoice_id); return [i.number, at(i.created_at), TYPE_NAME[i.type], l.name, qty(l.qty), amt(l.unit_price), amt(l.discount || 0), amt(l.total)]; }),
      ] };
    },
    purchases: () => ({ cols: [12, 18, 14, 24, 12, 12, 12, 10], rows: [
      ['الرقم', 'التاريخ', 'النوع', 'التاجر', 'الإجمالي', 'المدفوع', 'الباقي عليك', 'الحالة'],
      ...invoices.filter((i) => (i.type === 'purchase' || i.type === 'purchase_return') && inRange(i.created_at)).sort(byTime).map((i) => [
        i.number, at(i.created_at), TYPE_NAME[i.type], supp.get(i.supplier_id) || '', amt(i.total),
        i.type === 'purchase' ? amt(i.paid ?? i.total) : '', i.type === 'purchase' ? amt(Math.max(0, i.total - (i.paid ?? i.total))) : '',
        i.status === 'void' ? 'ملغاة' : '']),
    ] }),
    expenses: () => ({ cols: [18, 20, 12, 34], rows: [
      ['التاريخ', 'البند', 'المبلغ', 'ملاحظة'],
      ...live(data.expenses).filter((e) => inRange(e.spent_at)).sort((a, b) => (a.spent_at < b.spent_at ? -1 : 1)).map((e) => [at(e.spent_at), categoryName(e.category), amt(e.amount), e.note || '']),
    ] }),
  };
  return EXPORT_SHEETS.filter((s) => sheets.includes(s.id)).map((s) => ({ id: s.id, name: s.name, ...make[s.id]() }));
}

// ---------- حماية البيانات ----------
const DAY = 86400000;
/** أيام منذ آخر نسخة احتياطية (null = لم تُحفظ قط). */
export function daysSince(iso, now = new Date()) {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((now.getTime() - t) / DAY));
}

/**
 * هل ينبَّه صاحب المحل ليحفظ نسخة احتياطية؟ يرجع null أو { level: 'warn' | 'info', title, text }.
 *   - محل بلا حساب (بياناته على الجهاز فقط): تنبيه إن لم يحفظ نسخة قط أو مرّ أسبوع.
 *   - محل له حساب (بياناته على الخادم): تذكير شهري بنسخة خارج الخادم.
 *   - محل لم يبع بعد، أو أجّل التنبيه قبل أقل من 3 أيام: لا شيء.
 */
export function backupAdvice({ lastBackupAt = null, hasAccount = false, sales = 0, snoozedAt = null, now = new Date() } = {}) {
  if (!sales) return null;
  const snooze = daysSince(snoozedAt, now);
  if (snooze !== null && snooze < 3) return null;
  const days = daysSince(lastBackupAt, now);
  const ago = days === null ? 'لم تحفظ نسخة احتياطية بعد' : `آخر نسخة احتياطية قبل ${days} يومًا`;
  if (!hasAccount) {
    if (days !== null && days < 7) return null;
    return { level: 'warn', title: 'بياناتك على هذا الجهاز فقط', text: ago };
  }
  if (days !== null && days < 30) return null;
  return { level: 'info', title: 'احفظ نسخة احتياطية عندك', text: ago };
}

/** نص «آخر نسخة» للعرض. */
export function backupAgeText(lastBackupAt, now = new Date()) {
  const d = daysSince(lastBackupAt, now);
  return d === null ? 'لم تُحفظ نسخة بعد' : d === 0 ? 'آخر نسخة: اليوم' : d === 1 ? 'آخر نسخة: أمس' : `آخر نسخة: قبل ${d} يومًا`;
}
