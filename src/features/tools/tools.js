// أدوات الأصناف: نموذج الاستيراد من Excel (الاستيراد نفسه في migrate.js)، تصدير، تحديث الأسعار جماعيًا (مع معاينة وتراجع)،
// ملصقات الباركود A4، والنسخة الاحتياطية.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, row, button, input, field, emptyState, money, switchRow } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { bulkPrice, eanModules, labelPages } from '../../domain/tools.js';
import { pdfFromJpegs } from '../../domain/invoice.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { parseDecimal } from '../../domain/money.js';
import { formatQty, QTY_SCALE } from '../../domain/units.js';
import { isInternalBarcode } from '../../domain/product.js';
import { uuid } from '../../core/ids.js';
import { isModel, isVariant, variantLabel } from '../../domain/variants.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { exportBackup, checkBackup, restoreBackup } from '../../core/backup.js';
import { sendFile } from '../invoices/share.js';
import { labelPrinter } from '../../core/labels.js';
import { openExport, protectionCard } from './export.js';

const cur = () => app.shop?.base_currency || 'ILS';
const today = () => new Date().toLocaleDateString('en-CA');
const FONT = '"Noto Naskh Arabic","Noto Sans Arabic",system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif';

export function pickFile(accept) {
  return new Promise((resolve) => {
    const f = h('input', { type: 'file', accept, style: { display: 'none' } });
    f.addEventListener('change', () => { const file = f.files && f.files[0]; f.remove(); resolve(file || null); });
    document.body.append(f);
    f.click();
  });
}
export function loadXlsx() {
  return new Promise((resolve, reject) => {
    if (globalThis.Xlsx) { resolve(); return; }
    const s = document.createElement('script');
    s.src = 'vendor/xlsx.js'; s.onload = resolve; s.onerror = reject;
    document.head.append(s);
  });
}

// ============ القائمة ============
export function renderTools(el) {
  const go = (p) => () => navigate(p);
  const prot = app.can('settings') ? protectionCard() : null;
  el.append(header('أدوات', { back: true }), h('div', { class: 'page cols-2' },
    // النقل من برنامج آخر: لصاحب المحل (ينقل أصنافًا وأرصدة زبائن وموردين معًا)
    app.staff && !app.user?.owner ? null : h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'الانتقال من برنامج آخر'), h('div', { class: 'list' },
      row({ icon: 'swap', title: 'النقل من تطبيق دفترة', sub: 'زبائنك وديونهم وتجّارك وأصنافك، من ملف نسخة دفترة', onclick: go('/tools/daftara') }),
      row({ icon: 'swap', title: 'النقل من الأصيل الذهبي', sub: 'أصنافك وزبائنك ومورّدوك بأرصدتهم، من ملف Excel يصدّره الأصيل', onclick: go('/tools/migrate') }))),
    h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'الأصناف'), h('div', { class: 'list' },
      row({ icon: 'camera', title: 'صوّر الرف', sub: 'صورة للرف تُدخل أصنافه بأسمائها وصورها', onclick: go('/products/shelf') }),
      row({ icon: 'sparkles', title: 'أصناف جاهزة', sub: 'فواكه، خضار، بقالة، سوبرماركت، عطارة، قرطاسية… اختر ما تبيعه', onclick: go('/products/starter') }),
      row({ icon: 'clipboard', title: 'استيراد أصناف من Excel', sub: 'ارفع ملف أصنافك (‎.xlsx أو ‎.xls أو CSV) فتدخل كلها مرة واحدة', onclick: go('/tools/import') }),
      app.can('purchases') ? row({ icon: 'truck', title: 'فواتير المشتريات من Excel', sub: 'فواتير الشراء من برنامجك السابق، بكل الموردين في ملف واحد', onclick: go('/tools/purchases') }) : null,
      row({ icon: 'edit', title: 'أسعار اليوم', sub: 'ما تتغير تكلفته كل يوم: دجاج، لحوم، خضار', onclick: go('/products/today') }),
      row({ icon: 'tag', title: 'تحديث الأسعار', sub: 'رفع أو تخفيض بنسبة أو مبلغ، لتصنيف أو للكل', onclick: go('/tools/prices') }),
      app.feature('labels') ? row({ icon: 'scan', title: 'ملصقات الباركود', sub: 'ورقة A4 للطباعة للأصناف بلا باركود', onclick: go('/tools/labels') }) : null,
      row({ icon: 'receipt', title: 'تصدير الأصناف إلى Excel', sub: 'كل الأصناف بأسعارها ومخزونها', onclick: exportProducts }))),
    h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'تصدير البيانات'), h('div', { class: 'list' },
      row({ icon: 'receipt', title: 'تصدير إلى Excel', sub: 'الزبائن وديونهم، الفواتير، المشتريات، المصاريف… في ملف واحد', onclick: openExport }))),
    !prot ? null : h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'حماية البيانات والنسخة الاحتياطية'), h('div', { class: 'list' },
      prot.el,
      row({ icon: 'cloudUp', title: 'احفظ نسخة احتياطية', sub: 'ملف فيه كل بيانات المحل — أرسله لنفسك على واتساب أو البريد', onclick: async () => { if (await saveBackup()) prot.refresh(); } }),
      row({ icon: 'undo', title: 'استعادة نسخة', sub: 'تستبدل كل ما على هذا الجوال بما في الملف', onclick: () => restoreFromFile() }))),
  ));
}

export async function exportProducts() {
  try {
    const [ps, cats] = await Promise.all([app.products.list(), app.products.categories()]);
    const cn = new Map(cats.map((c) => [c.id, c.name]));
    const minor = 10 ** CURRENCIES[cur()].minor;
    const rows = [['الاسم', 'الباركود', 'سعر البيع', 'سعر التكلفة', 'الكمية', 'التصنيف'],
      ...ps.map((p) => [p.name, p.barcode || '', p.sell_price / minor, app.can('see_cost') ? p.cost_price / minor : '', p.qty / QTY_SCALE, cn.get(p.category_id) || ''])];
    await loadXlsx();
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    await sendFile({ blob: new Blob([globalThis.Xlsx.build([{ name: 'الأصناف', cols: [32, 18, 12, 12, 10, 16], rows }])], { type: mime }), name: `products-${today()}.xlsx`, mime }, '', 'أصناف المحل', { chooser: true });
  } catch (e) { console.error(e); feedback.error(); toast('تعذّر التصدير', { kind: 'error' }); }
}

/** يرجع true إن حُفظت النسخة. */
export async function saveBackup() {
  try {
    const data = await exportBackup(app.db);
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    await sendFile({ blob, name: `cashier-backup-${today()}.json`, mime: 'application/json' }, '', `نسخة احتياطية — ${app.shop.name}`, { chooser: true });
    await app.meta.set('lastBackupAt', new Date().toISOString());
    return true;
  } catch (e) { console.error(e); feedback.error(); toast('تعذّر حفظ النسخة', { kind: 'error' }); return false; }
}

/** يُستعمل من الأدوات ومن شاشة الإعداد الأول. */
export async function restoreFromFile() {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  let data, info;
  try { data = JSON.parse(await file.text()); info = checkBackup(data); }
  catch (e) { feedback.error(); toast(/نسخة|تالف|ناقص|أحدث/.test(e.message) ? e.message : 'الملف غير مقروء — اختر ملف cashier-backup-….json', { kind: 'error', ms: 5000 }); return; }
  const c = info.counts;
  openSheet((close) => h('div', null,
    h('div', { class: 'debt-card' }, h('div', { class: 'hero-label' }, 'نسخة محل'), h('div', { class: 'hero-value', style: { fontSize: '28px' } }, info.shopName),
      h('div', { class: 'hero-mini-label' }, `${c.products || 0} صنف · ${c.customers || 0} زبون · ${c.invoices || 0} فاتورة`)),
    h('p', null, h('strong', null, 'تنبيه: '), 'كل البيانات الموجودة الآن على هذا الجوال ستُستبدل بما في الملف.'),
    button('استعد هذه النسخة', { kind: 'danger', block: true, size: 'lg', icon: 'undo', onclick: async () => {
      try { await restoreBackup(app.db, data); feedback.ok(); close(); location.hash = '#/'; location.reload(); }
      catch (e) { console.error(e); feedback.error(); toast('تعذّرت الاستعادة — لم يتغيّر شيء', { kind: 'error' }); }
    } }),
    button('إلغاء', { kind: 'text', onclick: close }),
  ), { title: 'استعادة نسخة' });
}

// ============ نموذج الاستيراد ============
// الاستيراد نفسه في migrate.js (renderExcelImport)؛ هنا النموذج الذي يملؤه صاحب المحل
export async function productsTemplate() {
  try {
    await loadXlsx();
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const rows = [['الاسم', 'الباركود', 'سعر البيع', 'سعر التكلفة', 'الكمية', 'التصنيف'],
      ['سكر 1 كغم', '6291003000017', 5, 4, 20, 'تموين'], ['صابون نابلسي', '', 3.5, 2.25, 48, 'منظفات']];
    await sendFile({ blob: new Blob([globalThis.Xlsx.build([{ name: 'الأصناف', cols: [32, 18, 12, 12, 10, 16], rows }])], { type: mime }), name: 'products-template.xlsx', mime }, '', 'نموذج أصناف دفترة كاشير', { chooser: true });
  } catch (e) { console.error(e); feedback.error(); toast('تعذّر تجهيز النموذج', { kind: 'error' }); }
}

export async function customersTemplate() {
  try {
    await loadXlsx();
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const rows = [['اسم الزبون', 'رقم الجوال', 'ما عليه (الدين)', 'ملاحظة'], ['أحمد سالم', '0599123456', 150, 'حي الرمال'], ['أم محمد', '', 42.5, '']];
    await sendFile({ blob: new Blob([globalThis.Xlsx.build([{ name: 'الزبائن', cols: [30, 16, 16, 26], rows }])], { type: mime }), name: 'customers-template.xlsx', mime }, '', 'نموذج زبائن دفترة كاشير', { chooser: true });
  } catch (e) { console.error(e); feedback.error(); toast('تعذّر تجهيز النموذج', { kind: 'error' }); }
}

// ============ تحديث الأسعار ============
export async function renderPrices(el) {
  // الموديل يتغير سعره مع مقاساته (يظهر في الكتالوج والمتجر) ولا يُعدّ صنفًا في المعاينة
  const [every, cats] = await Promise.all([app.products.list({ models: true }), app.products.categories()]);
  const models = new Set(every.filter(isModel).map((p) => p.id));
  const all = every.filter((p) => !models.has(p.id));
  let cat = '';
  let mode = 'percent';
  let dir = 1;
  let roundTo = 0;
  const val = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0' });
  const catChips = h('div', { class: 'chips chips-scroll' });
  const modeChips = h('div', { class: 'chips' });
  const roundChips = h('div', { class: 'chips' });
  const preview = h('div');
  const chip = (on, label, fn) => h('button', { class: `chip ${on ? 'on' : ''}`, type: 'button', onclick: fn }, label);

  function changes() {
    const v = mode === 'percent' ? parseDecimal(val.value || '', 2) : parseMoney(val.value || '', cur());
    if (!v || v <= 0) return [];
    return bulkPrice(cat ? every.filter((p) => p.category_id === cat) : every, { mode, value: dir * v, roundTo });
  }
  function paint() {
    fill(catChips, chip(!cat, `كل الأصناف (${all.length})`, () => { cat = ''; paint(); }), ...cats.map((c) => chip(cat === c.id, c.name, () => { cat = c.id; paint(); })));
    fill(modeChips, chip(dir === 1, 'رفع ⬆', () => { dir = 1; paint(); }), chip(dir === -1, 'تخفيض ⬇', () => { dir = -1; paint(); }),
      chip(mode === 'percent', 'نسبة %', () => { mode = 'percent'; paint(); }), chip(mode === 'amount', `مبلغ ${CURRENCIES[cur()].symbol}`, () => { mode = 'amount'; paint(); }));
    fill(roundChips, ...[[0, 'بلا تقريب'], [10, 'أقرب 0.10'], [50, 'أقرب 0.50'], [100, 'أقرب 1.00']].map(([r, l]) => chip(roundTo === r, l, () => { roundTo = r; paint(); })));
    const full = changes();
    const ch = full.filter((c) => !models.has(c.id));
    fill(preview, ch.length ? h('div', null,
      h('h2', { class: 'section-title' }, `المعاينة: ${ch.length} صنف يتغيّر سعره`),
      h('div', { class: 'list' }, ...ch.slice(0, 30).map((c) => h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, c.name)),
        h('span', { class: 'muted small' }, num(formatMoney(c.old, cur(), { symbol: false }))), icon('chevron', 16), h('strong', null, money(c.next))))),
      ch.length > 30 ? h('p', { class: 'muted small' }, `و ${ch.length - 30} صنف آخر…`) : null,
      h('div', { class: 'sticky-save' }, button(`طبّق على ${ch.length} صنف`, { block: true, size: 'lg', icon: 'check', onclick: () => apply(full, ch.length) })))
      : h('p', { class: 'muted' }, val.value.trim() ? 'لا صنف يتغيّر سعره بهذه القيمة.' : 'اكتب القيمة لترى الأسعار الجديدة قبل التطبيق.'));
  }
  async function write(list, pick) {
    const batch = uuid();
    await app.store.write(async (w) => {
      for (const c of list) {
        const p = await app.db.products.get(c.id);
        if (!p) continue;
        await w.put('products', { ...p, sell_price: pick(c) });
        await w.append('price_history', { product_id: p.id, old_sell: p.sell_price, new_sell: pick(c), old_cost: p.cost_price, new_cost: p.cost_price, reason: 'bulk', batch_id: batch });
      }
    });
  }
  async function apply(ch, n) {
    await write(ch, (c) => c.next);
    feedback.ok();
    history.back();
    toast(`تغيّر سعر ${n} صنف`, { kind: 'ok', ms: 8000, undo: async () => { await write(ch, (c) => c.old); toast('أُعيدت الأسعار السابقة', { kind: 'ok' }); } });
  }
  val.addEventListener('input', paint);
  el.append(header('تحديث الأسعار', { back: true }), h('div', { class: 'page product-form' },
    all.length ? h('div', null, catChips, modeChips, field('القيمة', val), h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'تقريب السعر الجديد'), roundChips), preview)
      : emptyState('tag', 'لا أصناف بعد', 'أضف أصنافًا أولًا.')));
  paint();
}

// ============ ملصقات الباركود ============
/** على الملصق الضيق: المقاس واللون أولًا حتى لا يُقصّا مع آخر الاسم. */
const labelName = (p) => (isVariant(p) ? `${variantLabel(p.variant)} — ${p.name.split(' — ').slice(0, -1).join(' — ') || p.name}` : p.name);
function drawLabelPage(labels) {
  const W = 1240, H = 1754, COLS = 3, ROWS = 8, MX = 40, MY = 50;
  const cw = (W - MX * 2) / COLS, chh = (H - MY * 2) / ROWS;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.textBaseline = 'top';
  labels.forEach((lb, i) => {
    const x0 = MX + (i % COLS) * cw, y0 = MY + Math.floor(i / COLS) * chh;
    g.strokeStyle = '#d7d3d3'; g.lineWidth = 1; g.setLineDash([6, 6]); g.strokeRect(x0 + 4, y0 + 4, cw - 8, chh - 8); g.setLineDash([]);
    g.fillStyle = '#000'; g.textAlign = 'center'; g.direction = 'rtl'; g.font = `700 26px ${FONT}`;
    let name = lb.name;
    while (g.measureText(name).width > cw - 40 && name.length > 4) name = `${name.slice(0, -2)}…`;
    g.fillText(name, x0 + cw / 2, y0 + 20);
    const m = eanModules(lb.barcode);
    const mw = 3, bw = m.length * mw, bx = x0 + (cw - bw) / 2, by = y0 + 62, bh = 78;
    for (let k = 0; k < m.length; k++) if (m[k] === '1') g.fillRect(bx + k * mw, by, mw, bh);
    g.direction = 'ltr'; g.font = '600 22px monospace';
    g.fillText(lb.barcode, x0 + cw / 2, by + bh + 4);
    g.font = `700 26px ${FONT}`;
    g.fillText(lb.price, x0 + cw / 2, by + bh + 32);
  });
  return c;
}

export async function renderLabels(el) {
  const body = h('div');
  let onlyInternal = true;
  let toPrinter = false; // طابعة ملصقات مضبوطة على هذا الجهاز
  labelPrinter.ready().then((ok) => { toPrinter = ok; if (rows.length) load(); });
  let rows = [];
  el.append(header('ملصقات الباركود', { back: true }), h('div', { class: 'page product-form' }, body));

  async function load() {
    const all = await app.products.list();
    const none = all.filter((p) => !p.barcode);
    const printable = all.filter((p) => p.barcode && eanModules(p.barcode));
    const prev = new Map(rows.map((r) => [r.p.id, r]));
    rows = printable.map((p) => prev.get(p.id) || { p, on: isInternalBarcode(p.barcode), copies: 1 });
    paint(none);
  }
  function paint(none) {
    const list = rows.filter((r) => !onlyInternal || isInternalBarcode(r.p.barcode));
    const chosen = rows.filter((r) => r.on && (!onlyInternal || isInternalBarcode(r.p.barcode)));
    const total = chosen.reduce((a, r) => a + r.copies, 0);
    fill(body,
      none.length ? h('div', { class: 'card' }, h('p', null, num(String(none.length)), ' صنف بلا باركود.'),
        button('ولّد لها باركودًا داخليًا', { kind: 'outline', icon: 'scan', block: true, onclick: async () => {
          for (const p of none) { const full = await app.db.products.get(p.id); await app.products.save({ ...full, barcode: await app.products.nextInternalBarcode(), internal_code: true }); }
          feedback.ok(); toast(`وُلّد باركود لـ ${none.length} صنف`, { kind: 'ok' }); load();
        } })) : null,
      h('div', { class: 'chips' },
        h('button', { class: `chip ${onlyInternal ? 'on' : ''}`, type: 'button', onclick: () => { onlyInternal = true; paint(none); } }, 'الباركود الداخلي فقط'),
        h('button', { class: `chip ${!onlyInternal ? 'on' : ''}`, type: 'button', onclick: () => { onlyInternal = false; paint(none); } }, 'كل الأصناف')),
      list.length ? h('div', { class: 'list section' }, ...list.map((r) => h('div', { class: `row ${r.on ? '' : 'row-muted'}` },
        h('button', { class: `check ${r.on ? 'on' : ''}`, type: 'button', 'aria-label': 'تحديد', onclick: () => { r.on = !r.on; paint(none); } }, r.on ? icon('check', 18) : null),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.p.name), h('span', { class: 'row-sub num' }, r.p.barcode)),
        h('div', { class: 'stepper' },
          h('button', { type: 'button', 'aria-label': 'إنقاص', onclick: () => { r.copies = Math.max(1, r.copies - 1); paint(none); } }, icon('minus', 18)),
          h('span', { class: 'stepper-val num' }, String(r.copies)),
          h('button', { type: 'button', 'aria-label': 'زيادة', onclick: () => { r.copies += 1; r.on = true; paint(none); } }, icon('plus', 18))))))
        : emptyState('scan', 'لا ملصقات هنا', onlyInternal ? 'لا أصناف بباركود داخلي بعد. ولّد باركودًا للأصناف بلا باركود، أو اختر «كل الأصناف».' : 'لا أصناف بباركود قابل للطباعة.'),
      toPrinter ? null : row({ icon: 'printer', title: 'عندك طابعة ملصقات؟', sub: 'اضبطها فتطبع مباشرة على الرول بدل ورق A4', onclick: () => navigate('/settings/labels') }),
      total ? h('div', { class: 'sticky-save' },
        toPrinter ? button(`اطبع ${total} ملصق`, { block: true, size: 'lg', icon: 'printer', onclick: () => send(chosen) }) : null,
        button(`ملف PDF — ${total} ملصق (${Math.ceil(total / 24)} صفحة)`, { block: true, size: toPrinter ? '' : 'lg', kind: toPrinter ? 'outline' : 'primary', icon: 'receipt', onclick: () => make(chosen) })) : null);
  }
  const items = (chosen) => chosen.map((r) => ({ name: labelName(r.p), barcode: r.p.barcode, price: formatMoney(r.p.sell_price, r.p.currency || cur()), copies: r.copies }));
  let sending = false;
  async function send(chosen) {
    if (sending) return;
    sending = true;
    try { await labelPrinter.print(items(chosen)); feedback.ok(); toast('أُرسلت الملصقات إلى الطابعة', { kind: 'ok' }); } catch (e) { feedback.error(); toast(e.message || 'تعذّرت الطباعة', { kind: 'error', ms: 5000 }); } finally { sending = false; }
  }
  async function make(chosen) {
    try {
      const pages = labelPages(items(chosen));
      const out = [];
      for (const pg of pages) {
        const canvas = drawLabelPage(pg);
        const jpeg = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
        out.push({ jpeg: new Uint8Array(await jpeg.arrayBuffer()), width: canvas.width, height: canvas.height });
        canvas.width = canvas.height = 0;
      }
      const blob = new Blob([pdfFromJpegs(out, 1240 / 595)], { type: 'application/pdf' });
      await sendFile({ blob, name: `labels-${today()}.pdf`, mime: 'application/pdf' }, '', 'ملصقات الباركود', { chooser: true });
    } catch (e) { console.error(e); feedback.error(); toast('تعذّر إنشاء الملف', { kind: 'error' }); }
  }
  load();
}
