// شراء بضاعة: امسح أو ابحث ← الكمية والتكلفة ← «نقدًا» أو «فيزا» أو تحويل أو «على الحساب». المخزون ومتوسط التكلفة يتحدّثان وحدهما.
// باركود جديد أثناء الشراء يُضاف كصنف بسطرين ويدخل الفاتورة مباشرة. المسودة تُحفظ لو أُغلق التطبيق.
import { listenKeyScanner, isDesktop } from '../../ui/keyscan.js';
import { pageShortcuts, kbd } from '../../ui/shortcuts.js';
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, iconButton, money, emptyState, input, button, field } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { startInlineScanner } from '../../ui/scanner.js';
import { purchaseLine, purchaseKey, purchaseTotal, purchaseTax } from '../../domain/inventory.js';
import { compareArrival, compareText } from '../../domain/supply.js';
import { sharedInvoice, receivedLines, agreedTotal, answerDiffs, diffText } from '../../domain/shared.js';
import { taxConfig, rateText } from '../../domain/tax.js';
import { normalizeBarcode } from '../../domain/product.js';
import { formatQty, qtyValue, parseQty, lineAmount, QTY_SCALE, packQtyText, unit as unitOf } from '../../domain/units.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { isModel, foldFamilies, searchFamilies, familyText } from '../../domain/variants.js';
import { cleanDay, dayText, daysTo } from '../../domain/lots.js';
import { askWay } from './way.js';
import { isCardMethod } from '../../domain/features.js';
import { variantGrid } from '../products/variants.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { compressImage, pickImage } from '../../core/media.js';
import { uuid } from '../../core/ids.js';
import { productThumb } from '../products/thumb.js';
import { pickSupplier, setSupplierDue } from './suppliers.js';
import { unknownBarcode } from '../products/link.js';
import { addDays } from '../../domain/dues.js';
import { localDay } from '../../domain/offers.js';
import { openPhotoReader } from '../ask/reader.js';
import { reviewInvoice, takeWaiting, INVOICE_READER } from './read-invoice.js';
import { showReceipt } from '../sale/receipt.js';
import { collectSerials } from '../serials/ui.js';
import { normalizeSerial } from '../../domain/serials.js';

export async function renderPurchase(el, params) {
  const base = app.shop?.base_currency || 'ILS';
  const minor = CURRENCIES[base].minor;
  const blank = () => ({ lines: [], supplier: null, supply: null, shared: null });
  let draft = blank(); // supply: { id, number } طلبية التاجر التي وصلت. shared: { code, links, nets } فاتورته كما وصلت من دفتره
  let sent = null;             // تلك الفاتورة: { code, from, doc }
  let order = null;            // الطلبية بما وصل منها قبل هذه الفاتورة
  let waiting = [];            // طلبيات التاجر المفتوحة حين لا تكون الفاتورة مرتبطة بطلبية
  let products = [];           // كل الأصناف ومعها الموديلات
  const expiryOn = app.feature('expiry');
  let scanner = null;
  let photo = null;
  let alive = true;
  let finishing = false; // نافذة الدفع تُجهَّز: ضغطتان لا تفتحان نافذتين
  // أرقام الأجهزة (IMEI): الصنف المعلَّم تُمسح أرقام ما وصل منه بعد كميته، وتُحفظ مع الفاتورة
  const serialsOn = app.feature('serials');
  const isTracked = (l) => serialsOn && !l.unit_id && !!products.find((p) => p.id === l.product_id)?.track_serial;
  const sheetCam = { off: async () => { if (scanner) { await scanner.stop(); scanner = null; } }, on: () => { if (alive) startCam(); } };
  const missing = () => draft.lines.reduce((a, l) => a + (isTracked(l) ? Math.max(0, Math.round(l.qty / QTY_SCALE) - (l.serials || []).length) : 0), 0);
  // أين تدخل البضاعة: المحل (null) أو مخزن خارجي — يظهر الاختيار فقط إن كان للمحل مخازن
  const warehouses = await app.inventory.warehouses();
  let dest = params.to && warehouses.some((w) => w.id === params.to) ? params.to : null;

  const scanBox = h('div', { class: 'scan-box sale-cam' }, h('span', { class: 'scan-laser' }));
  const camStatus = h('div', { class: 'cam-status' });
  const search = input({ type: 'search', placeholder: 'ابحث بالاسم أو اكتب الباركود', enterkeyhint: 'search', autocomplete: 'off' });
  const results = h('div', { class: 'search-results', hidden: true });
  const supEl = h('div');
  // فاتورة كاملة بصورة بدل صنف صنف. بعد أول سطر تصغر حتى لا تزاحم القائمة
  const readBox = h('button', { class: 'read-box', type: 'button', onclick: () => readFromPhoto() }, h('span', { class: 'read-ic' }, icon('camera', 26)),
    h('span', { class: 'row-main' }, h('strong', null, 'صوّر الفاتورة'), h('span', null, 'تُقرأ أصنافها كلها مرة واحدة: ورقة أو صورة من الجوال')), icon('chevron', 20));
  const listEl = h('div', { class: 'cart' });
  const totalEl = h('div', { class: 'paybar-total' });
  const saveBtn = h('button', { class: 'btn btn-primary btn-lg paybtn', type: 'button', onclick: finish }, icon('check', 22), h('span', null, 'حفظ'), kbd('F10'));
  const photoBtn = iconButton('camera', 'صورة فاتورة التاجر', takePhoto, 'pb-icon');

  el.append(h('div', { class: 'sale' },
    header('شراء بضاعة', { back: true }),
    scanBox, camStatus,
    h('div', { class: 'sale-search' }, h('div', { class: 'search-row' }, icon('search', 20), search), results),
    supEl, readBox, listEl,
    h('div', { class: 'paybar' }, totalEl, h('div', { class: 'paybar-actions' }, photoBtn, iconButton('truck', 'التاجر', chooseSupplier, 'pb-icon'), saveBtn))));

  function changed() { paint(); app.inventory.saveDraft({ lines: draft.lines, supplier: draft.supplier, supply: draft.supply, shared: draft.shared }); }

  function paint() {
    fill(supEl, draft.supplier ? h('div', { class: 'cust-chip' }, icon('truck', 16), h('span', null, draft.supplier.name),
      h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إزالة التاجر', onclick: () => { draft.supplier = null; draft.supply = null; order = null; waiting = []; changed(); } }, icon('x', 16))) : null, sentBar(), supplyBar());
    fill(listEl, draft.lines.length ? h('div', { class: 'list cart-list' }, ...draft.lines.map((l, i) => h('button', { class: 'row row-tap cart-line', type: 'button', onclick: () => editLine(i) },
      h('span', { class: 'cl-main' }, h('span', { class: 'row-title' }, l.name),
        h('span', { class: 'row-sub' }, num(formatQty(l.qty)), ' × ', num(formatMoney(l.unit_cost, base))),
        l.expiry ? h('span', { class: 'cl-note' }, icon('calendar', 13), 'ينتهي ', num(dayText(l.expiry))) : null,
        isTracked(l) || (l.serials && l.serials.length) ? h('span', { class: 'cl-note' }, icon('phone', 13), `الأرقام ${(l.serials || []).length} من ${formatQty(l.qty)}`) : null),
      h('span', { class: 'cl-total' }, money(lineAmount(l.unit_cost, l.qty), base)))))
      : emptyState('truck', 'امسح البضاعة التي وصلت', 'لكل صنف: الكمية وتكلفة الشراء. المخزون يزيد تلقائيًا.',
        button('فواتير كثيرة في ملف Excel؟', { kind: 'text', icon: 'clipboard', onclick: () => navigate('/tools/purchases') })));
    fill(totalEl, h('div', { class: 'pt-main' }, money(agreed() ?? purchaseTotal(draft.lines), base)), h('div', { class: 'pt-sub' }, `${draft.lines.length} صنف`));
    saveBtn.disabled = !draft.lines.length;
    readBox.classList.toggle('small', !!draft.lines.length);
    photoBtn.classList.toggle('on', !!photo);
  }

  // الطلبية: ما بقي منها مقابل ما في الفاتورة الآن
  const diffs = () => (order ? compareArrival(order.progress, draft.lines) : []);
  function supplyBar() {
    if (order) {
      const d = diffs();
      return h('div', { class: `supply-bar ${d.length ? 'diff' : 'ok'}` }, icon(d.length ? 'clipboard' : 'check', 20),
        h('button', { class: 'supply-bar-main', type: 'button', onclick: () => compareSheet() }, h('strong', null, 'طلبية ', num(order.number)),
          h('span', null, !d.length ? 'مطابقة لما طلبت' : draft.lines.length ? `${d.length === 1 ? 'فرق واحد' : d.length === 2 ? 'فرقان' : `${d.length} ${d.length > 10 ? 'فرقًا' : 'فروق'}`} عما طلبت — اعرضها` : `تنتظر ${order.progress.missing} من ${order.progress.ordered} أصناف`)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'افصل الفاتورة عن الطلبية', onclick: () => { draft.supply = null; order = null; changed(); findWaiting(); } }, icon('x', 16)));
    }
    if (!waiting.length) return null;
    return h('div', { class: 'supply-bar' }, icon('clipboard', 20), h('button', { class: 'supply-bar-main', type: 'button', onclick: () => linkOrder(waiting[0].id) },
      h('strong', null, 'له طلبية لم تصل ', num(waiting[0].number)), h('span', null, 'اضغط لتقارن هذه الفاتورة بها')));
  }
  // فاتورة التاجر من دفتره: ما فيها مقابل ما كتبته أنه وصل
  const received = () => receivedLines(sent.doc, draft.shared.links, draft.lines);
  const agreed = () => (sent ? agreedTotal(sent.doc, draft.shared.links, draft.shared.nets, draft.lines) : null); // المجموع كما في دفتر التاجر
  const sentDiffs = () => (sent ? answerDiffs(sent.doc, { lines: received() }) : []);
  const sentRows = (list) => h('div', { class: 'list supply-diff' }, ...list.map((d) => h('div', { class: `row supply-${d.kind}` },
    h('span', { class: 'row-ic' }, icon(d.kind === 'none' ? 'x' : d.kind === 'less' ? 'minus' : 'plus', 18)),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, d.name), h('span', { class: 'row-sub' }, diffText(d))))));
  function sentBar() {
    if (!sent) return null;
    const d = sentDiffs();
    return h('div', { class: `supply-bar ${d.length ? 'diff' : 'ok'}` }, icon(d.length ? 'clipboard' : 'check', 20),
      h('button', { class: 'supply-bar-main', type: 'button', onclick: () => {
        if (scanner) scanner.pause();
        openSheet(() => h('div', null, d.length ? sentRows(d) : emptyState('check', 'كما في فاتورة التاجر', 'عدّل كمية أي صنف نقص، فيعرف التاجر بما وصل.')), { title: `فاتورة ${sent.doc.from.name}`, onClose: () => { if (scanner) scanner.resume(); } });
      } }, h('strong', null, 'فاتورة التاجر ', num(sent.doc.number)), h('span', null, d.length ? `${d.length === 1 ? 'صنف واحد يختلف' : `${d.length} أصناف تختلف`} — سيعرف التاجر` : 'كل ما فيها وصل؟ وإلا عدّل الكمية')),
      h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'افصل الشراء عن فاتورة التاجر', onclick: () => { draft.shared = null; sent = null; changed(); } }, icon('x', 16)));
  }
  /** فاتورة وصلت من دفتر التاجر ← مراجعة أصنافها ← سطورها في المسودة. */
  async function openShared(code) {
    const back = () => history.back();
    const row = await app.shared.one(code);
    if (!row || row.status === 'cancelled') { toast(row ? 'ألغى التاجر هذه الفاتورة' : 'لم نجد هذه الفاتورة', { kind: 'error' }); back(); return; }
    if (row.invoice) { toast('هذه الفاتورة في دفترك', { kind: 'info' }); back(); return; }
    const doc = row.doc, byCode = new Map();
    for (const c of new Set(doc.lines.flatMap((l) => [l.b, l.pb]).filter(Boolean))) { const hit = await app.products.findByCode(c); if (hit) byCode.set(c, { product: products.find((p) => p.id === hit.product.id) || hit.product, pack: hit.pack || null }); }
    const known = await app.shared.supplierOf(row.from);
    let added = false, nets = null;
    await reviewInvoice({
      shared: { currency: doc.currency, supplier: known ? { id: known.id, name: known.name } : null, make: (how) => { const inv = sharedInvoice(doc, { ...how, byCode }); nets = inv.lines.map((l) => l.total); return inv; } },
      onClose: () => { if (!added) back(); },
      onAdd: async ({ lines, supplier, links }) => {
        added = true;
        sent = row;
        draft = { ...blank(), lines, supplier, shared: { code, links, nets } };
        products = await app.products.list({ models: true });
        changed(); findWaiting();
        if (alive && !isDesktop()) startCam();
      },
    });
  }
  const diffRows = (list) => h('div', { class: 'list supply-diff' }, ...list.map((r) => h('div', { class: `row supply-${r.kind}` },
    h('span', { class: 'row-ic' }, icon(r.kind === 'none' ? 'x' : r.kind === 'less' ? 'minus' : 'plus', 18)),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.name), h('span', { class: 'row-sub' }, compareText(r))))));
  function compareSheet() {
    const list = diffs();
    if (scanner) scanner.pause();
    openSheet(() => h('div', null, list.length ? diffRows(list) : emptyState('check', 'كل شيء مطابق', 'الأصناف والكميات كما طلبتها.')), { title: `الفاتورة مقابل الطلبية ${order.number}`, onClose: () => { if (scanner) scanner.resume(); } });
  }
  async function findWaiting() {
    const id = draft.supplier && !draft.supply ? draft.supplier.id : null;
    waiting = id ? await app.supply.openFor(id) : [];
    if (alive) paint();
  }
  /** يربط الفاتورة بطلبية. fill: يضيف ما بقي منها إلى الفاتورة كأنه وصل كله. */
  async function linkOrder(id, { fillLines = false } = {}) {
    const o = await app.supply.get(id);
    if (!o || !o.progress.open) { draft.supply = null; order = null; if (o) toast('هذه الطلبية وصلت أو أُغلقت', { kind: 'info' }); return false; }
    order = o; waiting = [];
    draft.supply = { id: o.id, number: o.number };
    const s = o.supplier_id && await app.inventory.supplier(o.supplier_id);
    if (s) draft.supplier = { id: s.id, name: s.name };
    if (fillLines) {
      for (const r of o.progress.rows) {
        const p = r.left > 0 && products.find((x) => x.id === r.item.product_id);
        if (!p) continue;
        const pack = r.item.unit_id ? (p.pack && p.pack.id === r.item.unit_id ? p.pack : { id: r.item.unit_id, name: r.item.unit, factor: r.item.factor }) : null;
        const line = purchaseLine(p, { pack, qty: r.left });
        line.unit_cost = withTax(line.unit_cost);
        if (!draft.lines.some((l) => l.key === line.key)) draft.lines = [...draft.lines, line];
      }
    }
    changed();
    return true;
  }

  /** يمسح أرقام أجهزة السطر. أرقام أكثر من الكمية ← الكمية تصير بعددها. */
  async function scanSerials(key) {
    const l = draft.lines.find((x) => x.key === key);
    if (!l) return;
    const others = new Set(draft.lines.filter((x) => x.key !== key).flatMap((x) => (x.serials || []).flatMap((u) => [u.n, u.n2])));
    const list = await collectSerials({ ...products.find((p) => p.id === l.product_id), name: l.name }, { want: Math.round(l.qty / QTY_SCALE), have: l.serials || [], cam: sheetCam });
    if (!list) return;
    const twice = list.find((u) => others.has(u.n) || (u.n2 && others.has(u.n2)));
    if (twice) { feedback.error(); toast(`الرقم ${twice.n} في سطر آخر من الفاتورة — لم يُضف`, { kind: 'error', ms: 5000 }); }
    const ok = list.filter((u) => u !== twice);
    draft.lines = draft.lines.map((x) => (x.key === key ? { ...x, serials: ok, qty: Math.max(x.qty, ok.length * QTY_SCALE) } : x));
    changed();
  }

  function editLine(i, isNew = false) {
    const l = draft.lines[i];
    const packed = l.factor && l.factor !== QTY_SCALE;
    const q = input({ value: isNew ? '' : qtyValue(l.qty), dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '1' });
    const c = input({ value: l.unit_cost ? formatDecimal(l.unit_cost, minor, { trim: true, group: false }) : '', dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0.00' });
    const d = expiryOn ? input({ type: 'date', dir: 'ltr', value: l.expiry || '' }) : null;
    let again = null; // «وصل منه بتاريخ آخر»: سطر ثانٍ للصنف نفسه
    if (scanner) scanner.pause();
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const qty = parseQty(q.value || '1');
        const cost = parseMoney(c.value || '0', base);
        if (!qty || qty <= 0 || cost === null || cost < 0) { feedback.error(); toast('تحقق من الكمية والتكلفة', { kind: 'error' }); return; }
        const day = d ? cleanDay(d.value) : l.expiry || null;
        if (d && d.value && !day) { feedback.error(); toast('تاريخ الانتهاء غير صحيح', { kind: 'error' }); return; }
        if (again && !day) { again = null; feedback.error(); toast('اكتب تاريخ هذه الكمية أولًا', { kind: 'error' }); d.focus(); return; }
        const next = { ...l, qty, unit_cost: cost, expiry: day };
        next.key = purchaseKey(next);
        // التاريخ نفسه مكتوب في سطر آخر للصنف: يُجمعان
        const twin = draft.lines.findIndex((x, j) => j !== i && x.key === next.key);
        if (twin >= 0) {
          draft.lines = draft.lines.map((x, j) => (j === twin ? { ...x, qty: x.qty + qty, unit_cost: cost, serials: [...(x.serials || []), ...(l.serials || [])] } : x)).filter((_, j) => j !== i);
        } else draft.lines = draft.lines.map((x, j) => (j === i ? next : x));
        close(); changed();
        if (day && daysTo(day, localDay()) < 0) toast(`انتبه: ${dayText(day)} تاريخ مضى`, { kind: 'error', ms: 5000 });
        if (again) {
          const { serials, ...rest } = next;
          const fresh = { ...rest, qty: QTY_SCALE, expiry: null };
          fresh.key = purchaseKey(fresh);
          let at = draft.lines.findIndex((x) => x.key === fresh.key);
          if (at < 0) { draft.lines = [...draft.lines, fresh]; at = draft.lines.length - 1; changed(); }
          editLine(at, true);
          return;
        }
        const now = draft.lines.find((x) => x.key === next.key);
        const have = (now.serials || []).length * QTY_SCALE;
        if (have > qty) toast('الأرقام أكثر من الكمية — احذف رقم ما لم يصل', { kind: 'info', ms: 4500 });
        if (isTracked(now) && (isNew || have > qty || (qty !== l.qty && have < qty))) scanSerials(now.key);
      },
    },
      h('div', { class: 'grid-2' }, field(packed ? `كم ${l.unit}؟` : 'الكمية', q), field(packed ? `تكلفة ${l.unit.startsWith('ال') ? l.unit : `ال${l.unit}`}` : 'تكلفة الواحدة', c)),
      packed ? h('p', { class: 'muted small' }, `${l.unit} = ${formatQty(l.factor)} ${unitOf('piece').short} — المخزون يزيد بالقطع تلقائيًا`) : null,
      d ? field('تاريخ الانتهاء (اختياري)', d, 'كما هو مطبوع على العلبة') : null,
      button('تم', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      d ? button('وصل منه بتاريخ آخر أيضًا', { type: 'submit', kind: 'outline', block: true, icon: 'plus', onclick: () => { again = true; } }) : null,
      isTracked(l) && !isNew ? button(`أرقام الأجهزة (${(l.serials || []).length})`, { kind: 'outline', block: true, icon: 'phone', onclick: () => { close(); scanSerials(l.key); } }) : null,
      button('أزل من الفاتورة', { kind: 'text', onclick: () => { draft.lines = draft.lines.filter((_, j) => j !== i); close(); changed(); } }),
    ), { title: l.name, onClose: () => { if (scanner) scanner.resume(); } });
    setTimeout(() => q.focus(), 150);
  }

  // موديل: كميات كل مقاساته وألوانه في شبكة واحدة بتكلفة واحدة
  async function addModel(model) {
    if (scanner) scanner.pause();
    const r = await variantGrid(model, { cost: withTax(model.cost_price || 0), currency: base });
    if (scanner) scanner.resume();
    if (!r) return;
    for (const { p, qty } of r.rows) {
      const line = purchaseLine(p, { qty, unitCost: r.cost });
      const i = draft.lines.findIndex((l) => l.key === line.key);
      draft.lines = i >= 0 ? draft.lines.map((l, j) => (j === i ? { ...l, qty: l.qty + qty, unit_cost: r.cost } : l)) : [...draft.lines, line];
    }
    feedback.ok(); changed();
  }

  const withTax = (cost) => {
    const tx = taxConfig(app.shop?.settings);
    return tx && (localStorage.getItem('cashier-purchase-tax') || 'inclusive') === 'inclusive' ? Math.round((cost * (10000 + tx.rate)) / 10000) : cost;
  };

  function addProduct(product, pack = null) {
    if (isModel(product)) { addModel(product); return; }
    const line = purchaseLine(product, { pack });
    // تكلفة الصنف محفوظة قبل الضريبة؛ وفاتورة التاجر «شاملة الضريبة» تُكتب أسعارها بها: نقترح السعر الشامل حتى لا تُخصم الضريبة مرتين
    line.unit_cost = withTax(line.unit_cost);
    // الصنف في الفاتورة (ولو بتاريخ): نفتح سطره
    let i = draft.lines.findIndex((l) => l.key === line.key);
    if (i < 0) i = draft.lines.findIndex((l) => l.product_id === line.product_id && (l.unit_id || null) === (line.unit_id || null));
    if (i >= 0) { editLine(i); return; }
    draft.lines = [...draft.lines, line];
    changed();
    editLine(draft.lines.length - 1, true);
  }

  async function onCode(raw) {
    const code = normalizeBarcode(raw);
    const hit = await app.products.findByCode(code);
    if (hit) return addProduct(hit.product, hit.pack);
    // باركود غير مسجّل: غالبًا كرتونة لصنف مسجّل بالحبة (أو العكس) — نسأل قبل إنشاء صنف مكرر
    if (products.length) {
      unknownBarcode(code, { context: 'purchase', onNew: () => newProduct(code), onDone: async () => { products = await app.products.list({ models: true }); onCode(code); }, onSerial: serialsOn ? (p) => addSerial(p, code) : null });
      return;
    }
    newProduct(code);
  }

  /** مُسح رقم جهاز قبل صنفه: يدخل سطر صنفه (أو يزيده واحدًا) ومعه رقمه. */
  async function addSerial(product, code) {
    products = await app.products.list({ models: true });
    const n = normalizeSerial(code);
    if ((await app.serials.find(n)).some((u) => u.status === 'in')) { feedback.error(); toast(`الرقم ${n} مسجّل لجهاز في المحل`, { kind: 'error', ms: 4500 }); return; }
    if (draft.lines.some((l) => (l.serials || []).some((u) => u.n === n || u.n2 === n))) { feedback.error(); toast('هذا الرقم في الفاتورة', { kind: 'error' }); return; }
    const line = purchaseLine(product, {});
    const i = draft.lines.findIndex((l) => l.key === line.key);
    if (i < 0) { addProduct(product); draft.lines = draft.lines.map((l) => (l.key === line.key ? { ...l, serials: [{ n }] } : l)); } else {
      draft.lines = draft.lines.map((l, j) => (j === i ? { ...l, serials: [...(l.serials || []), { n }], qty: Math.max(l.qty, ((l.serials || []).length + 1) * QTY_SCALE) } : l));
    }
    changed();
  }

  function newProduct(code) {
    // صنف جديد وصل مع البضاعة: اسم وسعر بيع، ثم يدخل الفاتورة
    const name = input({ maxlength: 120, placeholder: 'اسم الصنف' });
    const sell = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0.00' });
    if (scanner) scanner.pause();
    let added = false;
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const price = parseMoney(sell.value || '', base);
        if (!name.value.trim() || price === null) { feedback.error(); toast('اكتب الاسم وسعر البيع', { kind: 'error' }); return; }
        try {
          const { product } = await app.products.save({ name: name.value, barcode: code, sell_price: price, cost_price: 0 });
          products = await app.products.list({ models: true });
          added = true; close(); addProduct(product);
        } catch (err) { feedback.error(); toast(err.errors ? Object.values(err.errors)[0] : 'تعذّر الحفظ', { kind: 'error' }); }
      },
    }, h('div', { class: 'rapid-code' }, icon('scan', 18), num(code)), field('اسم الصنف الجديد', name), field('سعر البيع', sell),
      button('أضف للفاتورة', { type: 'submit', block: true, size: 'lg', icon: 'plus' })), { title: 'صنف جديد', onClose: () => { if (!added && scanner) scanner.resume(); } });
    setTimeout(() => name.focus(), 150);
    app.catalogLookup(code).then((n) => { if (n && !name.value.trim()) name.value = n; });
  }

  function paintResults() {
    const q = search.value.trim();
    if (!q) { results.hidden = true; return; }
    const hits = searchFamilies(foldFamilies(products), q, 8);
    results.hidden = false;
    const pick = (p, pack = null) => { search.value = ''; results.hidden = true; addProduct(p, pack); };
    // صنف بكرتونة: البضاعة تصل كراتين — «كرتونة» أولًا، و«قطعة» إن اشترى قطعًا
    fill(results, hits.length ? hits.map((p) => (p.pack
      ? h('div', { class: 'row pick-row' }, productThumb(p, 36),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), h('span', { class: 'row-sub' }, 'عندك ', packQtyText(p.qty, p.pack, p.unit))),
        h('button', { class: 'pick-btn', type: 'button', onclick: () => pick(p) }, h('small', null, 'شراء بـ'), unitOf(p.unit).name),
        h('button', { class: 'pick-btn pick-pack', type: 'button', onclick: () => pick(p, p.pack) }, h('small', null, 'شراء بـ'), p.pack.name))
      : h('button', { class: 'row row-tap', type: 'button', onclick: () => pick(p) },
        productThumb(p, 36), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), p.kids ? h('span', { class: 'row-sub' }, familyText(p)) : null), h('span', { class: 'muted small' }, 'مخزون ', num(formatQty(p.qty))))))
      : h('div', { class: 'row muted' }, 'لا نتائج — امسح الباركود لإضافته كصنف جديد'));
  }
  search.addEventListener('input', paintResults);
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = search.value.trim();
    if (/^\d{4,}$/.test(normalizeBarcode(q))) { search.value = ''; results.hidden = true; onCode(q); }
  });
  search.addEventListener('blur', () => setTimeout(() => { results.hidden = true; }, 200));

  async function chooseSupplier() {
    const s = await pickSupplier({ title: 'ممّن تشتري؟', customers: true });
    if (!s) return;
    if (order && order.supplier_id !== s.id) { draft.supply = null; order = null; }
    draft.supplier = { id: s.id, name: s.name }; changed(); findWaiting();
  }

  async function takePhoto() {
    if (scanner) await scanner.stop();
    scanner = null; scanBox.hidden = true;
    const file = await pickImage({ camera: true });
    if (file) { try { photo = await compressImage(file); toast('أُرفقت صورة الفاتورة', { kind: 'ok' }); } catch { toast('تعذّرت قراءة الصورة', { kind: 'error' }); } }
    paint();
    startCam();
  }

  /** صورة فاتورة ← مراجعة ← سطورها في المسودة، والصورة تُرفق بالشراء. */
  async function readFromPhoto(ready = null) {
    if (scanner) await scanner.stop();
    scanner = null; scanBox.hidden = true;
    const again = () => { if (alive) startCam(); };
    const review = ({ reading, files }) => reviewInvoice({ reading, onClose: again, onAdd: async ({ lines, supplier }) => {
      for (const l of lines) {
        const i = draft.lines.findIndex((x) => x.key === l.key);
        draft.lines = i >= 0 ? draft.lines.map((x, j) => (j === i ? l : x)) : [...draft.lines, l];
      }
      if (supplier && !order) draft.supplier = supplier;
      products = await app.products.list({ models: true });
      if (files && files[0]) { try { photo = await compressImage(files[0]); } catch { /* تبقى بلا صورة */ } }
      changed();
      if (!order) findWaiting();
      again();
    } });
    if (ready) review(ready); else openPhotoReader({ ...INVOICE_READER, onRead: review, onClose: again });
  }

  async function finish() {
    if (!draft.lines.length || finishing) return;
    finishing = true;
    if (scanner) scanner.pause();
    let busy = false;
    // ما لا يخرج من الدرج: الفيزا دائمًا بزرها، وبقية الحسابات (بنك، محافظ، صناديق) خلف زر واحد
    let ways = [];
    try { ways = await app.inventory.payChoices(app.feature('accounting') ? (await app.accounting.moneyChoices()).filter((m) => !m.drawer) : (await app.sales.paymentMethods()).filter((m) => m.kind === 'transfer')); }
    finally { finishing = false; }
    if (!alive) return;
    const cardWay = ways.find(isCardMethod);
    const others = ways.filter((m) => m !== cardWay);
    // الضريبة (لمن يعمل بها): أسعار فاتورة التاجر شاملة الضريبة، قبلها، أو بلا ضريبة. البضاعة تدخل بتكلفتها قبل الضريبة
    const taxCfg = taxConfig(app.shop?.settings);
    let taxMode = taxCfg ? (localStorage.getItem('cashier-purchase-tax') || 'inclusive') : 'none';
    const taxOf = () => (taxCfg && taxMode !== 'none' ? { rate: taxCfg.rate, mode: taxMode } : null);
    const totalBox = h('div');
    const taxChips = h('div', { class: 'chips due-chips' });
    const paintTax = () => {
      const px = purchaseTax(draft.lines, taxOf(), agreed());
      fill(totalBox,
        h('div', { class: 'pay-total' }, h('span', null, 'إجمالي الشراء'), money(px.total, base)),
        px.tax ? h('div', { class: 'rc-kv' }, h('span', null, `منها ${taxCfg.name} ${rateText(taxCfg.rate)} (تُسترد)`), money(px.tax, base)) : null);
      if (taxCfg) fill(taxChips, h('span', { class: 'muted small' }, 'أسعار فاتورة التاجر:'),
        ...[['inclusive', 'شاملة الضريبة'], ['exclusive', 'قبل الضريبة'], ['none', 'بلا ضريبة']].map(([k, l]) => h('button', { class: `chip ${taxMode === k ? 'on' : ''}`, type: 'button', onclick: () => { taxMode = k; try { localStorage.setItem('cashier-purchase-tax', k); } catch { /* */ } paintTax(); } }, l)));
    };
    paintTax();
    let dueDays = null; // «على الحساب»: متى تدفع (اختياري)
    const dueChips = h('div', { class: 'chips due-chips' });
    const paintDue = () => fill(dueChips, h('span', { class: 'muted small' }, 'موعد الدفع:'),
      ...[[null, 'بلا'], [7, 'أسبوع'], [14, 'أسبوعين'], [30, 'شهر']].map(([n, l]) => h('button', { class: `chip ${dueDays === n ? 'on' : ''}`, type: 'button', onclick: () => { dueDays = n; paintDue(); } }, l)));
    paintDue();
    const destChips = h('div', { class: 'chips due-chips' });
    const paintDest = () => fill(destChips, h('span', { class: 'muted small' }, 'تدخل البضاعة إلى:'),
      ...[{ id: null, name: 'المحل' }, ...warehouses].map((w) => h('button', { class: `chip ${dest === w.id ? 'on' : ''}`, type: 'button', onclick: () => { dest = w.id; paintDest(); } }, w.name)));
    if (warehouses.length) paintDest();
    const lack = missing();
    // مرتبطة بطلبية: ما الفرق، وهل ننتظر الباقي؟
    const gaps = diffs();
    const unlike = sentDiffs();
    const short = gaps.some((r) => r.kind === 'none' || r.kind === 'less');
    let restComes = true;
    const restChips = h('div', { class: 'chips due-chips' });
    const paintRest = () => fill(restChips, h('span', { class: 'muted small' }, 'الباقي من الطلبية:'),
      ...[[true, 'ننتظره'], [false, 'لن يصل']].map(([v, l]) => h('button', { class: `chip ${restComes === v ? 'on' : ''}`, type: 'button', onclick: () => { restComes = v; paintRest(); } }, l)));
    if (short) paintRest();
    openSheet((close) => {
      async function save(paid, method = null) {
        if (busy) return;
        if (paid === 'credit' && !draft.supplier) { const s = await pickSupplier({ title: 'على حساب مَن؟', customers: true }); if (!s) return; draft.supplier = { id: s.id, name: s.name }; }
        busy = true;
        try {
          let attachmentPath = null;
          if (photo) {
            const id = uuid();
            attachmentPath = `${app.ctx.shopId}/purchases/${id}.webp`;
            await app.db.files.put({ id, kind: 'purchase', path: attachmentPath, blob: photo.blob, thumb: photo.thumb, state: 'pending' });
          }
          const r = await app.inventory.savePurchase({ lines: draft.lines, supplierId: draft.supplier ? draft.supplier.id : null, paid, method, attachmentPath, branchId: dest, tax: taxOf(), supplyId: draft.supply ? draft.supply.id : null, sharedCode: sent ? sent.code : null, agreed: agreed() });
          if (sent) {
            if (draft.supplier) await app.shared.setSupplier(sent.from, draft.supplier.id);
            app.shared.answer(sent.code, { v: 1, by: app.shop.name, at: new Date().toISOString(), lines: received() }).catch((e) => console.warn('shared answer', e));
          }
          if (draft.supply && short && !restComes) await app.supply.close(draft.supply.id);
          if (paid === 'credit' && draft.supplier && dueDays) await setSupplierDue(draft.supplier.id, addDays(localDay(), dueDays));
          draft = blank(); order = null; sent = null; photo = null;
          feedback.ok(); close(); paint();
          showReceipt(r.invoice.id, { doneLabel: 'تم', doneIcon: 'check', onClose: () => history.back() });
        } catch (e) { busy = false; feedback.error(); toast(e.message || 'تعذّر الحفظ', { kind: 'error' }); }
      }
      /** من أي حساب دفعت: البنك، محفظة، أو صندوق. */
      const newWay = async () => { const w = await askWay(); if (w) save('transfer', w); };
      const pickWay = () => openSheet((shut) => h('div', { class: 'list' }, ...others.map((m) => h('button', { class: 'row row-tap', type: 'button', onclick: () => { shut(); save('transfer', m); } },
        h('span', { class: 'row-ic' }, icon(m.box ? 'bank' : 'wallet', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, m.name)))),
        h('button', { class: 'row row-tap row-add', type: 'button', onclick: () => { shut(); newWay(); } }, h('span', { class: 'row-ic' }, icon('plus', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'طريقة أخرى'), h('span', { class: 'row-sub' }, 'اكتب اسمها وتبقى لك')))), { title: 'من أين دفعت؟' });
      return h('div', null,
        totalBox, taxCfg ? taxChips : null,
        sent ? h('div', { class: 'supply-check' }, h('strong', null, unlike.length ? 'سيصل التاجر أن هذا اختلف عن فاتورته' : 'مطابق لفاتورة التاجر — سيصله تأكيدك'), unlike.length ? sentRows(unlike) : null,
          sent.doc.paid ? h('p', { class: 'muted small' }, sent.doc.paid >= sent.doc.total ? 'في دفتره: مدفوعة كلها' : ['في دفتره: مدفوع منها ', money(sent.doc.paid, sent.doc.currency)]) : null) : null,
        order ? h('div', { class: 'supply-check' }, h('strong', null, gaps.length ? `فرق عن الطلبية ${order.number}` : `مطابق للطلبية ${order.number}`), gaps.length ? diffRows(gaps) : null, short ? restChips : null) : null,
        draft.supplier ? h('div', { class: 'pay-cust' }, icon('truck', 18), h('span', null, draft.supplier.name)) : null,
        warehouses.length ? destChips : null,
        lack ? h('p', { class: 'muted small' }, `${lack === 1 ? 'جهاز واحد' : `${lack} من الأجهزة`} بلا رقم — احفظ الآن إن شئت، وسجّل الرقم لاحقًا من «أرقام الأجهزة».`) : null,
        h('div', { class: 'pay-methods' },
          h('button', { class: 'pay-method pay-cash', type: 'button', onclick: () => save('cash') }, icon('cash', 26), h('span', null, 'دفعت نقدًا')),
          h('button', { class: 'pay-method pay-transfer pay-card', type: 'button', onclick: () => save('transfer', cardWay) }, icon('wallet', 26), h('span', null, cardWay.name)),
          h('button', { class: 'pay-method pay-transfer pay-other', type: 'button', onclick: () => (others.length ? pickWay() : newWay()) }, icon('bank', 26), h('span', null, others.length ? 'تحويل أو غيره' : 'طريقة أخرى')),
          h('button', { class: 'pay-method pay-credit', type: 'button', onclick: () => save('credit') }, icon('truck', 26), h('span', null, 'على الحساب'))),
        dueChips);
    }, { title: 'كيف دفعت؟', onClose: () => { if (scanner) scanner.resume(); } });
  }

  /** في الشاشة فاتورة لم تُحفظ: هل نتركها ونبدأ بالطلبية؟ */
  const replaceDraft = (label = 'امسحها وابدأ بالطلبية') => new Promise((resolve) => {
    let yes = false;
    openSheet((close) => h('div', null,
      h('p', { class: 'muted' }, `هنا فاتورة شراء لم تُحفظ فيها ${draft.lines.length} ${draft.lines.length > 10 ? 'صنفًا' : 'أصناف'}${draft.supplier ? ` من ${draft.supplier.name}` : ''}.`),
      button(label, { block: true, size: 'lg', icon: 'truck', onclick: () => { yes = true; close(); } }),
      button('أكمل الفاتورة المفتوحة', { kind: 'outline', block: true, onclick: close })), { title: 'فاتورة لم تُحفظ', onClose: () => resolve(yes) });
  });

  async function startCam() {
    if (isDesktop()) return;
    scanBox.hidden = false;
    scanner = await startInlineScanner({ box: scanBox, onCode, onStatus: (m) => { camStatus.textContent = m; } });
    if (!scanner) scanBox.hidden = true;
  }

  const saved = await app.inventory.loadDraft();
  if (saved && saved.lines.length) draft = { lines: saved.lines, supplier: saved.supplier || null, supply: saved.supply || null, shared: saved.shared || null };
  if (draft.shared) { const r = await app.shared.one(draft.shared.code); if (r && !r.invoice && r.status !== 'cancelled') sent = r; else draft.shared = null; }
  if (params.supplier) { const s = await app.inventory.supplier(params.supplier); if (s) draft.supplier = { id: s.id, name: s.name }; }
  products = await app.products.list({ models: true });
  if (params.order && draft.supply?.id !== params.order) {
    if (draft.lines.length && !(await replaceDraft())) { /* يكمل المسودة كما هي */ } else { draft = blank(); sent = null; await linkOrder(params.order, { fillLines: !params.scan }); }
  } else if (draft.supply) await linkOrder(draft.supply.id);
  else if (draft.supplier) findWaiting();
  paint();
  const ready = takeWaiting(); // فاتورة قُرئت في محادثة المساعد
  if (params.shared && draft.shared?.code !== params.shared && (!draft.lines.length || await replaceDraft('امسحها وابدأ بفاتورة التاجر'))) openShared(params.shared);
  else if (ready || params.photo) readFromPhoto(ready); else if (isDesktop()) setTimeout(() => search.focus(), 50); else startCam();
  const offKeys = listenKeyScanner(onCode);
  const offShortcuts = pageShortcuts([{ key: 'F10', label: 'احفظ الشراء', run: () => { if (!saveBtn.disabled) finish(); } }]);
  return () => { alive = false; offKeys(); offShortcuts(); if (scanner) scanner.stop(); };
}
