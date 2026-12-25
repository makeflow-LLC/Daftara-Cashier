// المخزون: الأفعال الأربعة (شراء، موردون، جرد، تالف) والتنبيهات (نفد، منخفض، ينتهي قريبًا، راكد)
// مع «اطلب من المورّد»: رسالة واتساب جاهزة بالأصناف والكميات.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, button, input, field, money, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { scanOnce } from '../../ui/scanner.js';
import { suggestedOrderQty, reorderText, stockWorth } from '../../domain/inventory.js';
import { searchProducts } from '../../domain/product.js';
import { isModel, searchFamilies, familyText } from '../../domain/variants.js';
import { dayText } from '../../domain/lots.js';
import { EXPIRY_WARNING_DAYS } from '../../domain/features.js';
import { pickVariant } from '../products/variants.js';
import { lotRow, lotSheet } from './expiry.js';
import { formatQty, parseQty, unit as unitOf, QTY_SCALE } from '../../domain/units.js';
import { stockCost } from '../../domain/stock.js';
import { whatsappLink } from '../../domain/ledger.js';
import { formatMoney } from '../../domain/currency.js';
import { unitChips } from '../serials/ui.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { productThumb } from '../products/thumb.js';
import { openLink } from '../customers/customers.js';
import { pickSupplier } from './suppliers.js';
import { shootInvoice } from './read-invoice.js';

const TABS = [
  { key: 'all', label: 'كل الأصناف', hint: '' },
  { key: 'out', label: 'نفد', hint: 'نفدت من المخزون' },
  { key: 'low', label: 'منخفض', hint: 'أوشكت على النفاد' },
  { key: 'expiring', label: 'ينتهي قريبًا', hint: 'تنتهي صلاحيتها خلال 30 يومًا', feature: 'expiry' },
  { key: 'dead', label: 'راكد', hint: 'لم يُبع منها شيء منذ 60 يومًا' },
];

/** اختيار صنف بالبحث أو المسح (للتالف والجرد والمخزن…). الموديل يسأل بعده: أي مقاس؟ */
export function pickProduct({ title = 'اختر الصنف' } = {}) {
  return new Promise((resolve) => {
    let chosen = null;
    let all = [];
    const q = input({ type: 'search', placeholder: 'ابحث بالاسم', autocomplete: 'off' });
    const list = h('div', { class: 'list picker-list' });
    openSheet((close) => {
      const pick = (p) => { chosen = p; close(); };
      const paint = () => fill(list, ...searchFamilies(all, q.value, 30).map((p) => h('button', { class: 'row row-tap', type: 'button', onclick: () => pick(p) },
        productThumb(p, 36), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), p.kids ? h('span', { class: 'row-sub' }, familyText(p)) : null), h('span', { class: 'muted small' }, num(formatQty(p.qty))))));
      q.addEventListener('input', paint);
      app.products.list({ families: true }).then((l) => { all = l; paint(); });
      return h('div', null,
        h('div', { class: 'input-row sheet-search' }, h('div', { class: 'search-row', style: { flex: '1' } }, icon('search', 20), q),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'امسح', onclick: async () => { const c = await scanOnce(); const hit = c && await app.products.findByCode(c); if (hit) pick({ ...hit.product, qty: (await app.db.stock.get(hit.product.id))?.qty ?? 0 }); else if (c) toast('باركود غير مسجّل', { kind: 'error' }); } }, icon('scan'))),
        list);
    }, { title, onClose: async () => resolve(chosen && isModel(chosen) ? await pickVariant(chosen, { price: false }) : chosen) });
  });
}

// طلبية للمورّد: كل الأصناف محددة والكمية مقترحة؛ عدّل بسرعة ثم اختر المورّد وأرسل على واتساب.
// items: [{ p, qty }]
export function openReorder(list) {
  const items = list.map((x) => ({ p: x.p, on: true, qty: x.qty }));
  const rows = h('div', { class: 'list picker-list' });
  const paintRows = () => fill(rows, ...items.map((it) => h('div', { class: `row ${it.on ? '' : 'row-muted'}` },
    h('button', { class: `check ${it.on ? 'on' : ''}`, type: 'button', 'aria-label': 'تحديد', onclick: () => { it.on = !it.on; paintRows(); } }, it.on ? icon('check', 18) : null),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, it.p.name), h('span', { class: 'row-sub' }, 'عندك ', num(formatQty(it.p.qty)))),
    h('div', { class: 'stepper' },
      h('button', { type: 'button', 'aria-label': 'إنقاص', onclick: () => { it.qty = Math.max(QTY_SCALE, it.qty - QTY_SCALE); paintRows(); } }, icon('minus', 18)),
      h('span', { class: 'stepper-val num' }, formatQty(it.qty)),
      h('button', { type: 'button', 'aria-label': 'زيادة', onclick: () => { it.qty += QTY_SCALE; paintRows(); } }, icon('plus', 18))))));
  paintRows();
  openSheet((close) => h('div', null, rows, h('div', { class: 'rc-actions' }, button('اختر التاجر وأرسل', {
    block: true, size: 'lg', icon: 'truck',
    onclick: async () => {
      const chosen = items.filter((it) => it.on);
      if (!chosen.length) { feedback.error(); return; }
      const s = await pickSupplier({ title: 'أرسل الطلبية إلى…' });
      if (!s) return;
      close();
      openLink(whatsappLink(s.phone, reorderText({ shopName: app.shop.name, supplierName: s.name, items: chosen.map((it) => ({ name: it.p.name, unit: it.p.unit, qty: it.qty })) })));
    },
  }))), { title: 'طلبية للتاجر' });
}

export function renderInventory(el, params) {
  let alerts = { all: [], out: [], low: [], expiring: [], dead: [] };
  // «كل الأصناف» أولًا: من أضاف بضاعة يجدها هنا بكميتها (لا في التنبيهات فقط). ?tab=alerts يفتح أول تنبيه فيه أصناف
  let tab = params.tab === 'expiring' && app.feature('expiry') ? 'expiring' : params.tab === 'alerts' || params.reorder ? 'out' : 'all';
  let query = '';
  let lots = [];               // دفعات تنتهي قريبًا: الصنف بتاريخين سطران
  let whQty = new Map();
  let whNames = new Map();
  const search = input({ type: 'search', placeholder: 'ابحث في المخزون بالاسم أو الباركود', autocomplete: 'off', oninput: (e) => { query = e.target.value; paint(); } });
  const searchRow = h('div', { class: 'search-row' }, icon('search', 20), search);
  const actions = h('div', { class: 'quick inv-actions' });
  const valueEl = h('div');
  const chips = h('div', { class: 'chips chips-scroll' });
  const body = h('div');
  const tabs = TABS.filter((t) => !t.feature || app.feature(t.feature));

  const helper = h('div');
  el.append(header('المخزون', { back: true }), h('div', { class: 'page' }, actions, helper, valueEl, h('h2', { class: 'section-title' }, 'البضاعة والتنبيهات'), chips, searchRow, body));
  const act = (ic, label, fn, tone = '') => h('button', { class: `quick-btn ${tone}`, type: 'button', onclick: fn }, icon(ic, 26), h('span', null, label));
  fill(actions,
    act('truck', 'شراء بضاعة', () => navigate('/inventory/purchase'), 'quick-brand'),
    act('camera', 'صوّر فاتورة', () => shootInvoice()),
    act('users', 'ديون التجار', () => navigate('/suppliers')),
    app.feature('stockCount') ? act('clipboard', 'جرد', () => navigate('/inventory/count')) : null,
    act('trash', 'تالف', damage),
    act('undo', 'مرتجع للتاجر', () => navigate('/inventory/purchase-return')),
    act('warehouse', 'المخازن والنقل', () => navigate('/inventory/warehouses')));

  function paint() {
    fill(chips, ...tabs.map((t) => h('button', { class: `chip ${tab === t.key ? 'on' : ''}`, type: 'button', onclick: () => { tab = t.key; paint(); } }, t.label, ' ', num(String((t.key === 'expiring' ? lots : alerts[t.key]).length)))));
    requestAnimationFrame(() => { if (tab !== 'all') chips.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' }); });
    searchRow.hidden = tab !== 'all';
    if (tab === 'all') { paintAll(); return; }
    if (tab === 'expiring') {
      fill(body, lots.length ? h('div', null, h('p', { class: 'muted small' }, 'تنتهي خلال 30 يومًا أو انتهت. اضغط الدفعة: ارمها، أعِدها للتاجر، أو صحّح تاريخها.'),
        h('div', { class: 'list section' }, ...lots.map((x) => { const where = x.branch_id ? whNames.get(x.branch_id) || 'مخزن' : null; return lotRow(x, { where, onclick: () => lotSheet(x, { where, onChanged: load }) }); })))
        : emptyState('check', 'لا شيء ينتهي قريبًا', 'اكتب تاريخ الانتهاء حين تشتري البضاعة، فننبهك قبله بـ 30 يومًا.'));
      return;
    }
    const items = alerts[tab];
    const t = tabs.find((x) => x.key === tab);
    const canOrder = (tab === 'out' || tab === 'low') && items.length;
    fill(body,
      items.length ? h('p', { class: 'muted small' }, t.hint) : null,
      canOrder ? button('اطلب من التاجر عبر واتساب', { icon: 'truck', block: true, onclick: () => reorder([...alerts.out, ...alerts.low]) }) : null,
      items.length && isWide() ? stockTable(items, tab) : items.length ? h('div', { class: 'list section' }, ...items.map((p) => h('button', { class: 'row row-tap', type: 'button', onclick: () => navigate(`/products/edit?id=${p.id}`) },
        productThumb(p, 40),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name)),
        h('span', { class: `stock-badge ${tab === 'out' ? 'stock-out' : tab === 'low' ? 'stock-low' : ''}` }, h('span', { class: 'num' }, formatQty(p.qty)), h('small', null, unitOf(p.unit).short)))))
        : emptyState('check', 'لا شيء هنا', 'كل شيء على ما يرام في هذا القسم.'));
  }

  // كل الأصناف بكمياتها في المحل (وما في المخازن الخارجية إن وُجد)، مع بحث
  // الحاسوب: جدول المخزون — في المحل، في المخازن، التكلفة وقيمة الموجود (لمن يرى الأرباح)
  function stockTable(items, kind) {
    const seeCost = app.can('see_profit');
    const whText = (p) => (whQty.get(p.id) || []).map((x) => `${whNames.get(x.branch_id) || 'مخزن'}: ${formatQty(x.qty)}`).join(' · ');
    const value = (p) => stockCost(p);
    const lvl = (p) => (kind === 'low' ? 'low' : p.qty <= 0 ? 'out' : '');
    return h('div', { class: 'section' }, dataTable({
      rows: items,
      onRow: (p) => navigate(`/products/edit?id=${p.id}`),
      columns: [
        { key: 'name', label: 'الصنف', grow: true, by: (p) => p.name, cell: (p) => h('span', { class: 'dt-name' }, productThumb(p, 36), h('span', null, p.name)) },
        { key: 'barcode', label: 'الباركود', by: (p) => p.barcode || '', cell: (p) => (p.barcode ? num(p.barcode) : h('span', { class: 'muted' }, '—')) },
        whNames.size ? { key: 'wh', label: 'في المخازن', cell: (p) => whText(p) || h('span', { class: 'muted' }, '—') } : null,
        seeCost ? { key: 'cost', label: 'التكلفة', num: true, by: (p) => p.avg_cost || 0, cell: (p) => (p.avg_cost ? money(p.avg_cost, p.currency) : h('span', { class: 'muted' }, '—')) } : null,
        seeCost ? { key: 'value', label: 'قيمة الموجود', num: true, by: value, cell: (p) => (value(p) ? money(value(p), p.currency) : h('span', { class: 'muted' }, '—')) } : null,
        { key: 'qty', label: 'في المحل', num: true, by: (p) => p.qty, cell: (p) => h('span', { class: `stock-badge ${lvl(p) ? `stock-${lvl(p)}` : ''}` }, h('span', { class: 'num' }, formatQty(p.qty)), h('small', null, unitOf(p.unit).short)) },
      ].filter(Boolean),
    }));
  }

  function paintAll() {
    const items = searchProducts(alerts.all, query, isWide() ? 2000 : 150);
    if (isWide() && items.length) { fill(body, stockTable(items, 'all')); return; }
    fill(body, items.length ? h('div', { class: 'list section' }, ...items.map((p) => {
      const inWh = whQty.get(p.id) || [];
      const lvl = p.qty <= 0 ? 'out' : '';
      return h('button', { class: 'row row-tap', type: 'button', onclick: () => navigate(`/products/edit?id=${p.id}`) },
        productThumb(p, 40),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name),
          inWh.length ? h('span', { class: 'row-sub' }, inWh.map((x) => `${whNames.get(x.branch_id) || 'مخزن'}: ${formatQty(x.qty)}`).join(' · ')) : null),
        h('span', { class: `stock-badge ${lvl ? `stock-${lvl}` : ''}` }, h('span', { class: 'num' }, formatQty(p.qty)), h('small', null, unitOf(p.unit).short)));
    }), alerts.all.length > items.length && !query.trim() ? h('p', { class: 'muted small' }, `تظهر أول ${items.length} — ابحث لتجد الباقي.`) : null)
      : alerts.all.length ? emptyState('search', 'لا نتائج', `لا صنف يطابق «${query}»`)
        : emptyState('box', 'لا أصناف بعد', 'أضف أصنافك من «الأصناف»، أو استلم بضاعة من «شراء بضاعة».'));
  }

  // طلبية: الكمية من سرعة البيع إن عُرفت (المساعد)، وإلا ضعف حدّ التنبيه
  async function reorder(list) {
    const plan = new Map((await app.inventory.assistant()).soon.map((x) => [x.p.id, x.qty]));
    openReorder(list.map((p) => ({ p, qty: plan.get(p.id) || suggestedOrderQty(p) })));
  }

  // الأصناف التي تجعل «قيمة المخزون بالتكلفة» أكبر من «قيمته بسعر البيع»: لكل صنف تكلفة الوحدة المحسوبة
  // (متوسط المشتريات) وسعر بيعها، والفرق في قيمة الموجود منه. الضغط يفتح الصنف لتصحيحه.
  function costAbove(above) {
    const unitText = (p) => unitOf(p.unit).short;
    openSheet((close) => h('div', null,
      h('p', { class: 'muted small' }, 'قيمتها بالتكلفة أكبر من قيمتها بسعر البيع. غالبًا: سعر البيع صفر، أو تكلفة كرتونة كُتبت للقطعة، أو شراء سُجّل بسعر خطأ، أو صنف يُباع فعلًا بأقل من تكلفته. اضغط الصنف لتصحيحه.'),
      h('div', { class: 'list picker-list' }, ...above.map(({ p, gap: g }) => h('button', { class: 'row row-tap', type: 'button', onclick: () => { close(); navigate(`/products/edit?id=${p.id}`); } },
        productThumb(p, 36),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name),
          h('span', { class: 'row-sub' }, 'عندك ', num(formatQty(p.qty)), ' ', unitText(p), ' · التكلفة ', money(p.avg_cost, p.currency), ' · البيع ',
            p.sell_price ? money(p.sell_price, p.currency) : h('strong', null, 'بلا سعر'),
            p.cost_price && p.cost_price !== p.avg_cost ? [' · في البطاقة ', money(p.cost_price, p.currency)] : null)),
        h('span', { class: 'row-end' }, money(g, p.currency)))))),
    { title: 'تكلفته أعلى من سعر بيعه' });
  }

  async function damage() {
    const p = await pickProduct({ title: 'أي صنف تلف؟' });
    if (!p) return;
    const q = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '1' });
    const note = input({ maxlength: 80, placeholder: 'مكسور، منتهي… (اختياري)' });
    // صنف بأرقام أجهزة: أي جهاز تلف؟
    const units = app.feature('serials') ? await app.serials.ofProduct(p.id, { only: 'in' }) : [];
    const pick = units.length ? unitChips(units, (set) => { q.value = String(set.size || 1); }) : null;
    // صنف منه تاريخان أو أكثر: من أيهما؟ (بلا اختيار: المنتهي أولًا)
    const dates = app.feature('expiry') ? (await app.inventory.productLots(p.id)).filter((l) => !l.branch_id) : [];
    let date; // undefined = وحده
    const dateChips = dates.length > 1 ? h('div', { class: 'chips' }) : null;
    const paintDates = () => { if (dateChips) fill(dateChips, ...[{ auto: true }, ...dates].map((l) => { const v = l.auto ? undefined : l.undated ? null : l.date; return h('button', { class: `chip ${date === v ? 'on' : ''}`, type: 'button', onclick: () => { date = v; paintDates(); } }, l.auto ? 'الأقرب انتهاءً' : l.undated ? 'بلا تاريخ' : dayText(l.date), l.auto ? null : num(` (${formatQty(l.qty)})`)); })); };
    paintDates();
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const qty = parseQty(q.value || '1');
        if (!qty || qty <= 0) { feedback.error(); return; }
        try { await app.inventory.damage(p.id, qty, note.value.trim() || null, pick ? units.filter((u) => pick.chosen.has(u.serial)) : [], { date }); } catch (err) { feedback.error(); toast(err.message || 'تعذّر الحفظ', { kind: 'error', ms: 5000 }); return; }
        feedback.ok(); close();
        toast(`سُجّل تالف: ${formatQty(qty)} من «${p.name}»`, { kind: 'ok' });
      },
    }, pick ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'أي جهاز تلف؟'), pick.el) : null, dateChips ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'ينتهي في'), dateChips) : null, field(`الكمية التالفة (${unitOf(p.unit).name})`, q), field('السبب', note), button('سجّل التالف', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: p.name });
    setTimeout(() => q.focus(), 150);
  }

  async function load() {
    const products = await app.inventory.productsWithStock();
    alerts = { ...(await app.inventory.alerts({ expiry: app.feature('expiry') })), all: [...products].sort((a, b) => a.name.localeCompare(b.name, 'ar')) };
    lots = app.feature('expiry') ? await app.inventory.expiries({ products, days: EXPIRY_WARNING_DAYS }) : [];
    const whs = await app.inventory.warehouses();
    whNames = new Map(whs.map((w) => [w.id, w.name]));
    whQty = whs.length ? await app.inventory.warehouseQty() : new Map();
    if (tab !== 'all' && tab !== 'expiring' && !alerts[tab].length) tab = (tabs.find((t) => t.key !== 'all' && alerts[t.key].length) || tabs[0]).key;
    const { cost, sell, above } = stockWorth(products);
    const gap = above.reduce((a, x) => a + x.gap, 0);
    fill(valueEl, app.can('see_cost') ? h('div', { class: 'stats inv-value' },
      h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'قيمة المخزون بالتكلفة'), h('div', { class: 'stat-value' }, money(cost))),
      h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'قيمته بسعر البيع'), h('div', { class: 'stat-value' }, money(sell)))) : null,
      app.can('see_cost') && above.length ? h('button', { class: 'beta-banner helper-banner', type: 'button', onclick: () => costAbove(above) },
        icon('alert', 26),
        h('span', { class: 'row-main' }, h('strong', null, `${above.length} صنف تكلفته أعلى من سعر بيعه`),
          h('span', null, 'تزيد قيمة التكلفة ', num(formatMoney(gap, app.shop?.base_currency || 'ILS')), ' — راجعها')),
        icon('chevron', 20)) : null,
      whs.length ? h('button', { class: 'beta-banner helper-banner', type: 'button', onclick: () => navigate('/inventory/warehouses') },
        icon('warehouse', 26),
        h('span', { class: 'row-main' }, h('strong', null, whs.length === 1 ? whs[0].name : `${whs.length} مخازن`),
          h('span', null, app.can('see_cost') ? ['بضاعة بقيمة ', num(formatMoney(whs.reduce((a, w) => a + w.value, 0), app.shop?.base_currency || 'ILS')), ' — انقل منها إلى المحل'] : 'انقل منها إلى المحل')),
        icon('chevron', 20)) : null);
    const as = await app.inventory.assistant();
    fill(helper, as.soon.length || as.dead.length ? h('button', { class: 'beta-banner helper-banner', type: 'button', onclick: () => navigate('/inventory/assistant') },
      icon('bulb', 26),
      h('span', { class: 'row-main' }, h('strong', null, 'المساعد'),
        h('span', null, [as.soon.length ? `${as.soon.length} صنف يخلص خلال أسبوع` : '', as.dead.length ? `${as.dead.length} صنف راكد` : ''].filter(Boolean).join(' · '))),
      icon('chevron', 20)) : null);
    paint();
    if (params.reorder && (alerts.out.length || alerts.low.length)) { params.reorder = null; reorder([...alerts.out, ...alerts.low]); }
  }
  load();
  return bus.on('data', (e) => { if (e.tables.includes('movements') || e.tables.includes('products') || e.tables.includes('branches')) load(); });
}
