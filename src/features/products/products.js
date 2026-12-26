// قائمة الأصناف: بحث فوري من أول حرف بالعربية أو بالباركود، تصفية بالتصنيف وبالحالة (ناقص، نفد، بلا باركود…)، المخزون والسعر، والإضافة السريعة بالمسح.
// تُرسم على دفعات (50 صنفًا) حتى تبقى سريعة مع مئات الأصناف على جوال رخيص.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, iconButton, emptyState, actionRow, button, money, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { listenKeyScanner } from '../../ui/keyscan.js';
import { toast } from '../../ui/overlay.js';
import { scanOnce } from '../../ui/scanner.js';
import { filterProducts, PRODUCT_FILTERS } from '../../domain/product.js';
import { searchFamilies, familyText } from '../../domain/variants.js';
import { formatQty, unit, splitByPack } from '../../domain/units.js';
import { stockLevel } from '../../domain/stock.js';
import { DEFAULT_LOW_STOCK_THRESHOLD } from '../../domain/features.js';
import { QTY_SCALE } from '../../domain/units.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { productThumb } from './thumb.js';
import { productMenu } from './menu.js';
import { shootInvoice } from '../inventory/read-invoice.js';
import { onLongPress } from '../../ui/longpress.js';

const PAGE = 50;

export function renderProducts(el) {
  let all = [];                 // ما يُباع: كل مقاس صنف
  let families = [];            // كما يُعرض: الموديل سطر واحد بمجموع مقاساته
  let cats = [];
  let query = '';
  let cat = '';
  let flt = '';                 // تصفية فوق التصنيف: ناقص، نفد، بلا باركود…
  let shown = 0;
  let filtered = [];

  const search = h('input', { class: 'input', type: 'search', placeholder: 'ابحث بالاسم أو الباركود', autocomplete: 'off', oninput: (e) => { query = e.target.value; apply(); } });
  const chips = h('div', { class: 'chips chips-scroll' });
  const filters = h('div', { class: 'chips chips-scroll prod-filter' });
  const level1 = (p) => stockLevel(p.qty, p.low_stock ?? DEFAULT_LOW_STOCK_THRESHOLD * QTY_SCALE);
  // الموديل: نفد إن نفد كله، ومنخفض إن نفد أو قلّ أحد مقاساته
  const levelOf = (p) => (!p.kids ? level1(p) : p.qty <= 0 ? 'out' : p.kids.some(level1) ? 'low' : null);
  const priceOf = (p) => (p.kids && p.sell_min !== p.sell_max ? ['من ', money(p.sell_min, p.currency)] : money(p.kids ? p.sell_max : p.sell_price, p.currency));
  const count = h('div', { class: 'list-count muted small' });
  const list = h('div', { class: 'list soft-list' });
  // لون واحد لكل تصنيف: العين تميّز المجموعة قبل قراءة الاسم
  const TONES = ['green', 'blue', 'violet', 'amber', 'teal', 'pink'];
  const toneOf = (p) => { const i = cats.findIndex((c) => c.id === p.category_id); return i < 0 ? 'gray' : TONES[i % TONES.length]; };
  const sentinel = h('div', { class: 'sentinel' });
  const body = h('div');
  const tools = h('div');
  const go = (p) => () => navigate(p);
  const paintTools = () => fill(tools, app.can('products') ? actionRow([
    { label: 'صنف جديد', icon: 'plus', onclick: go('/products/edit') },
    { label: 'أضف بالمسح', tone: 'blue', icon: 'scan', onclick: go('/products/rapid') },
    { label: 'صوّر الرف', sub: 'تدخل أصنافه بأسمائها وصورها', icon: 'camera', onclick: go('/products/shelf'), tone: 'violet' },
    app.can('purchases') ? { label: 'صوّر فاتورة', sub: 'تدخل أصنافها وكمياتها وأسعارها', icon: 'receipt', onclick: () => shootInvoice(), tone: 'green' } : null,
    { label: 'أصناف جاهزة', sub: 'فواكه، خضار، بقالة، عطارة…', icon: 'sparkles', onclick: go('/products/starter'), tone: 'amber' },
    { label: 'استيراد أصناف من ملف Excel', sub: 'كل أصنافك مرة واحدة', icon: 'clipboard', onclick: go('/tools/import') },
    { label: 'أسعار اليوم', sub: 'دجاج ولحوم وخضار: تكلفة اليوم وسعره', icon: 'edit', onclick: go('/products/today'), tone: 'pink' },
    { label: 'تحديث الأسعار', sub: 'ارفع أو خفّض مجموعة أصناف معًا', icon: 'tag', onclick: go('/tools/prices') },
    { label: 'ملصقات الباركود', icon: 'printer', onclick: go('/tools/labels') },
    { label: 'التصنيفات', icon: 'edit', onclick: go('/settings/categories') },
    { label: 'حذف أصناف كثيرة', sub: 'المكررة، أو تصنيف، أو كلها', icon: 'trash', onclick: go('/products/delete') },
    { label: 'كل الأدوات', icon: 'sliders', onclick: go('/tools') },
  ], { title: 'أدوات الأصناف' }) : null);

  el.append(
    header('الأصناف'),
    h('div', { class: 'page' },
      h('div', { class: 'search-row' }, icon('search', 20), search, iconButton('scan', 'ابحث بالمسح', findByScan)),
      tools,
      chips,
      filters,
      body,
    ),
  );

  async function load() {
    [families, cats] = await Promise.all([app.products.list({ families: true }), app.products.categories()]);
    all = families.flatMap((p) => p.kids || [p]);
    paintTools();
    paintChips();
    apply();
  }

  function paintChips() {
    if (!cats.length) { fill(chips); chips.hidden = true; return; }
    chips.hidden = false;
    const chip = (id, label) => h('button', { class: `chip ${cat === id ? 'on' : ''}`, type: 'button', onclick: () => { cat = id; paintChips(); apply(); } }, label);
    fill(chips, chip('', 'الكل'), ...cats.map((c) => chip(c.id, c.name)),
      h('button', { class: 'chip chip-ghost', type: 'button', onclick: () => navigate('/settings/categories') }, icon('edit', 16), 'التصنيفات'));
  }

  // التصفيات بعدد أصنافها داخل التصنيف المختار؛ ما عدده صفر لا يظهر (إلا المختارة)
  function paintFilters(counts) {
    const shownF = PRODUCT_FILTERS.filter((f) => counts[f.id] > 0 || f.id === flt);
    filters.hidden = !shownF.length;
    fill(filters, ...shownF.map((f) => h('button', { class: `chip flt-${f.id} ${flt === f.id ? 'on' : ''}`, type: 'button', onclick: () => { flt = flt === f.id ? '' : f.id; apply(); } }, f.label, num(String(counts[f.id])))));
  }

  function apply() {
    const fp = filterProducts(all, { category: cat, filter: flt, levelOf });
    paintFilters(fp.counts);
    // التصفية (نفد، بلا باركود…) تعرض المقاس نفسه، وبلا تصفية يظهر موديله
    filtered = searchFamilies(flt ? fp.rows : families.filter((p) => !cat || p.category_id === cat), query);
    shown = 0;
    fill(list);
    if (!families.length) {
      fill(body, emptyState('box', 'لا أصناف بعد', 'اختر نوع بضاعتك فتدخل أصنافها جاهزة بأسمائها. أصنافك في ملف Excel؟ ارفعه فتدخل كلها مرة واحدة. أو «أضف بالمسح»: امسح الباركود، اكتب الاسم والسعر، وانتقل للتالي.',
        h('div', { class: 'empty-actions' },
          app.can('products') ? button('أصناف جاهزة', { icon: 'sparkles', onclick: () => navigate('/products/starter') }) : null,
          app.can('products') ? button('صوّر الرف فتدخل أصنافه بصورها', { kind: 'outline', icon: 'camera', onclick: () => navigate('/products/shelf') }) : null,
          app.can('products') && app.can('purchases') ? button('صوّر فاتورة تاجر فتدخل أصنافها', { kind: 'outline', icon: 'camera', onclick: () => shootInvoice() }) : null,
          app.can('products') ? button('ارفع ملف Excel', { kind: 'outline', icon: 'clipboard', onclick: () => navigate('/tools/import') }) : null,
          !app.staff || app.user?.owner ? button('انقل أصنافك من الأصيل الذهبي', { kind: 'outline', icon: 'swap', onclick: () => navigate('/tools/migrate?kind=items') }) : null)));
      return;
    }
    if (!filtered.length) {
      fill(body, emptyState('search', 'لا نتائج', query ? `لا صنف يطابق «${query}»${cat || flt ? ' في هذه التصفية' : ''}` : flt ? 'لا أصناف بهذه التصفية' : 'لا أصناف في هذا التصنيف',
        cat || flt ? button('اعرض كل الأصناف', { kind: 'outline', onclick: () => { cat = ''; flt = ''; paintChips(); apply(); } }) : null));
      return;
    }
    count.textContent = `${filtered.length} صنف${app.can('products') && !isWide() ? ' · اضغط مطولًا على الصنف لتعديله أو حذفه' : ''}`;
    if (isWide()) { fill(body, count, table()); return; }
    fill(body, count, list, sentinel);
    more();
  }

  // الحاسوب: جدول بأعمدة يُرتَّب بالضغط على رأس العمود
  function table() {
    const catName = new Map(cats.map((c) => [c.id, c.name]));
    const low = levelOf;
    const seeCost = app.can('see_profit');
    return dataTable({
      rows: filtered,
      onRow: (p) => navigate(`/products/edit?id=${p.id}`),
      columns: [
        { key: 'name', label: 'الصنف', grow: true, by: (p) => p.name, cell: (p) => h('span', { class: 'dt-name' }, productThumb(p, 36), h('span', null, p.name, p.kids ? h('small', { class: 'muted' }, ` · ${familyText(p)}`) : null)) },
        { key: 'barcode', label: 'الباركود', by: (p) => p.barcode || '', cell: (p) => (p.barcode ? num(p.barcode) : h('span', { class: 'muted' }, '—')) },
        { key: 'cat', label: 'التصنيف', by: (p) => catName.get(p.category_id) || '', cell: (p) => catName.get(p.category_id) || h('span', { class: 'muted' }, '—') },
        { key: 'sell', label: 'سعر البيع', num: true, by: (p) => p.sell_min ?? p.sell_price, cell: priceOf },
        seeCost ? { key: 'cost', label: 'التكلفة', num: true, by: (p) => p.cost_price, cell: (p) => (p.cost_price ? money(p.cost_price, p.currency) : h('span', { class: 'muted' }, '—')) } : null,
        { key: 'qty', label: 'الموجود', num: true, by: (p) => p.qty, cell: (p) => h('span', { class: `stock-badge ${low(p) ? `stock-${low(p)}` : ''}` }, h('span', { class: 'num' }, formatQty(p.qty)), h('small', null, unit(p.unit).short)) },
      ].filter(Boolean),
    });
  }

  function more() {
    const next = filtered.slice(shown, shown + PAGE);
    list.append(...next.map(rowFor));
    shown += next.length;
    sentinel.hidden = shown >= filtered.length;
  }

  function rowFor(p) {
    const u = unit(p.unit);
    const lvl = levelOf(p);
    // ضغطة تفتح بطاقة الصنف، وضغط مطوّل يفتح قائمته: تعديل، تغيير السعر، حذف
    return onLongPress(h('button', { class: `row row-tap product-row q-${toneOf(p)}`, type: 'button', onclick: () => navigate(`/products/edit?id=${p.id}`) },
      productThumb(p, 48),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, p.name),
        // صنف بكرتونة: السعران معًا، والمخزون كراتين وقطع (لا «22 قطعة» وحدها ولا «0.9 كرتونة»)
        p.pack && Number.isSafeInteger(p.pack.sell_price)
          ? h('span', { class: 'row-sub' }, `${p.pack.name} `, money(p.pack.sell_price, p.currency), ` · ${u.name} `, money(p.sell_price, p.currency))
          : h('span', { class: 'row-sub' }, priceOf(p), p.kids ? ` · ${familyText(p)}` : '', u.id !== 'piece' ? ` / ${u.short}` : ''),
      ),
      p.pack && p.qty >= p.pack.factor
        ? h('span', { class: `stock-badge stock-pack ${lvl ? `stock-${lvl}` : ''}` },
          h('span', { class: 'num' }, String(splitByPack(p.qty, p.pack.factor).packs)), h('small', null, p.pack.name),
          splitByPack(p.qty, p.pack.factor).rest ? h('small', { class: 'pack-rest' }, '+', h('span', { class: 'num' }, formatQty(splitByPack(p.qty, p.pack.factor).rest)), ` ${u.short}`) : null)
        : h('span', { class: `stock-badge ${lvl ? `stock-${lvl}` : ''}` },
          h('span', { class: 'num' }, formatQty(p.qty)), h('small', null, u.short)),
    ), () => productMenu(p.id, { onChanged: load }));
  }

  async function findByScan() {
    const code = await scanOnce('امسح لتجد الصنف');
    if (code) openByCode(code);
  }

  async function openByCode(code) {
    const hit = await app.products.resolveScan(code, app.shop?.settings?.scale);
    if (hit && hit.product) navigate(`/products/edit?id=${hit.product.id}`);
    else if (hit && hit.scale) toast(`ملصق ميزان: لا صنف برقم ${hit.scale.code} — اكتبه في «رقم الصنف في الميزان»`, { kind: 'info', ms: 4000 });
    else {
      toast('باركود غير مسجّل — أضفه الآن', { kind: 'info' });
      navigate(`/products/edit?barcode=${encodeURIComponent(code)}`);
    }
  }

  const io = 'IntersectionObserver' in window ? new IntersectionObserver((e) => { if (e[0].isIntersecting && shown < filtered.length) more(); }, { rootMargin: '400px' }) : null;
  if (io) io.observe(sentinel);

  load();
  const off = bus.on('data', (e) => {
    if (e.tables.some((t) => ['products', 'movements', 'categories', 'product_images'].includes(t))) load();
  });
  const offKeys = listenKeyScanner(openByCode); // القارئ الخارجي: يفتح بطاقة الصنف، أو يضيفه إن لم يكن مسجّلًا
  return () => { off(); offKeys(); if (io) io.disconnect(); };
}
