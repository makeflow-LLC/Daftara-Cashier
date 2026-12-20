// «تصدير إلى Excel»: ملف واحد فيه ما يهم صاحب المحل (أصناف، زبائن وديونهم، تجار، فواتير، مشتريات، مصاريف)،
// وحالة حماية البيانات: آخر نسخة احتياطية، وهل البيانات محفوظة على الخادم، ولافتة تذكّر بالنسخة على الرئيسية.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { row, button, switchRow } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { EXPORT_SHEETS, EXPORT_PERIODS, exportRange, buildWorkbook, backupAdvice, backupAgeText } from '../../domain/export.js';
import { CURRENCIES } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { sendFile } from '../invoices/share.js';
import { loadXlsx, saveBackup } from './tools.js';

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** الأوراق التي يحق لهذا المستخدم تصديرها. */
function allowedSheets() {
  const debts = app.can('see_debts'), inv = app.can('invoices'), buy = app.can('purchases'), own = app.can('settings');
  const ok = { products: true, customers: debts, ledger: debts, suppliers: buy, sales: inv, lines: inv, purchases: buy, expenses: own };
  return EXPORT_SHEETS.filter((s) => ok[s.id]);
}

async function loadData(ids) {
  const db = app.db, has = (...k) => k.some((x) => ids.includes(x));
  const [products, categories, customers, customerEntries, suppliers, invoices, invoiceLines, expenses] = await Promise.all([
    has('products') ? app.products.list() : [], has('products') ? app.products.categories() : [],
    has('customers', 'ledger', 'sales') ? app.customers.list() : [], has('ledger') ? db.customer_entries.toArray() : [],
    has('suppliers', 'purchases') ? app.inventory.suppliers() : [],
    has('sales', 'lines', 'purchases') ? db.invoices.toArray() : [], has('lines') ? db.invoice_lines.toArray() : [],
    has('expenses') ? db.expenses.toArray() : [],
  ]);
  return { products, categories, customers, customerEntries, suppliers, invoices, invoiceLines, expenses };
}

export function openExport() {
  const sheets = allowedSheets();
  const on = new Set(sheets.map((s) => s.id));
  let period = 'year';
  openSheet((close) => {
    const periods = h('div', { class: 'chips' });
    const paintPeriods = () => fill(periods, ...EXPORT_PERIODS.map((p) =>
      h('button', { class: `chip ${p.id === period ? 'on' : ''}`, type: 'button', onclick: () => { period = p.id; paintPeriods(); } }, p.name)));
    paintPeriods();
    const go = button('صدّر الملف', { block: true, size: 'lg', icon: 'receipt', onclick: async () => {
      if (!on.size) { toast('اختر شيئًا واحدًا على الأقل', { kind: 'error' }); return; }
      go.disabled = true;
      try {
        const ids = [...on];
        const book = buildWorkbook(await loadData(ids), { sheets: ids, ...exportRange(period), minor: CURRENCIES[app.shop?.base_currency || 'ILS'].minor, showCost: app.can('see_cost') });
        await loadXlsx();
        const blob = new Blob([globalThis.Xlsx.build(book.map(({ name, cols, rows }) => ({ name, cols, rows })))], { type: MIME });
        const rows = book.reduce((t, s) => t + s.rows.length - 1, 0);
        await sendFile({ blob, name: `daftara-${new Date().toLocaleDateString('en-CA')}.xlsx`, mime: MIME }, '', `بيانات ${app.shop?.name || 'المحل'}`, { chooser: true });
        feedback.ok(); toast(`صُدّر ${rows} سطرًا في ${book.length} ورقة`); close();
      } catch (e) { console.error(e); feedback.error(); toast('تعذّر التصدير', { kind: 'error' }); go.disabled = false; }
    } });
    return h('div', { class: 'xp' },
      h('p', { class: 'xp-note' }, 'ملف Excel واحد، لكل اختيار ورقة. تفتحه على الجوال أو الحاسوب، وتعطيه للمحاسب.'),
      h('div', { class: 'list' }, ...sheets.map((s) => switchRow({ title: s.name, sub: s.hint || null, checked: true, onchange: (v) => { if (v) on.add(s.id); else on.delete(s.id); } }))),
      h('h3', { class: 'xp-h' }, 'المدة (للفواتير والحركات والمصاريف)'), periods, go);
  }, { title: 'تصدير إلى Excel' });
}

async function protection() {
  const [lastBackupAt, snoozedAt, phone, sales] = await Promise.all([
    app.meta.get('lastBackupAt'), app.meta.get('backupSnoozedAt'),
    app.config.syncEnabled ? app.account.phone().catch(() => null) : null, app.db.invoices.count(),
  ]);
  return { lastBackupAt, snoozedAt, hasAccount: !!phone, sales };
}

/** بطاقة حالة الحماية في «الأدوات»: أين بياناتك الآن، ومتى آخر نسخة. */
export function protectionCard() {
  const box = h('div');
  const paint = async () => {
    const p = await protection();
    const st = app.sync?.status || {};
    const server = !p.hasAccount ? { tone: 'warn', title: 'بياناتك على هذا الجهاز فقط', sub: 'احمها برقم هاتفك فتُحفظ على الخادم وتعود إن ضاع الجوال', go: () => { location.hash = '#/account'; } }
      : st.pending ? { tone: 'info', title: 'محفوظة على الخادم', sub: `${st.pending} تغيير ينتظر الإنترنت ليُرفع` }
        : { tone: 'ok', title: 'محفوظة على الخادم', sub: st.lastSyncAt ? `آخر رفع: ${new Date(st.lastSyncAt).toLocaleString('en-GB', { hour12: false })}` : 'تُرفع تلقائيًا كلما اتصل الجهاز' };
    fill(box,
      row({ icon: p.hasAccount ? 'check' : 'lock', title: server.title, sub: server.sub, onclick: server.go || null, end: server.go ? null : '' }),
      row({ icon: 'cloudUp', title: 'النسخة الاحتياطية عندك', sub: backupAgeText(p.lastBackupAt), end: '' }));
  };
  paint();
  return { el: box, refresh: paint };
}

/** لافتة الرئيسية: تذكّر صاحب المحل بحفظ نسخة احتياطية (أسبوعيًا بلا حساب، شهريًا مع حساب). */
export function backupBanner() {
  const box = h('div');
  if (!app.can('settings')) return box;
  const paint = async () => {
    const a = backupAdvice(await protection());
    fill(box, a ? h('div', { class: `lic-banner bk-banner ${a.level === 'warn' ? 'lic-warn' : 'lic-info'}` },
      icon('cloudUp', 26),
      h('span', { class: 'row-main' }, h('strong', null, a.title), h('span', null, a.text)),
      h('button', { class: 'lic-cta', type: 'button', onclick: async () => { if (await saveBackup()) paint(); } }, 'احفظ نسخة'),
      h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'لاحقًا', onclick: async () => { await app.meta.set('backupSnoozedAt', new Date().toISOString()); paint(); } }, icon('x', 18))) : null);
  };
  paint().catch(() => {});
  return box;
}
