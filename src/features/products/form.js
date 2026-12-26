// بطاقة الصنف: إضافة وتعديل. الحقول الاختيارية (الوحدات، الصلاحية، الصور، الأزرار السريعة، العملة)
// تظهر فقط إن كانت ميزتها مفعّلة. الكمية تُحفظ كحركة مخزون، وتغيير السعر يُسجَّل في سجل الأسعار.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, field, input, button, switchRow, section, iconButton } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { scanOnce } from '../../ui/scanner.js';
import { parseMoney, formatMoney, CURRENCIES, shopCurrencies } from '../../domain/currency.js';
import { divRound, formatDecimal } from '../../domain/money.js';
import { COST_SCALE, fineCost, packCost } from '../../domain/stock.js';
import { parseQty, formatQty, qtyValue, UNITS, unit as unitOf, QTY_SCALE, mainPack, splitByPack, lineAmount } from '../../domain/units.js';
import { SPLIT_KINDS, buildSplit, splitOf, splitStock, partName } from '../../domain/split.js';
import { linkSheet, mergeFrom } from './link.js';
import { marginBp, normalizeBarcode, isInternalBarcode, packToPiece, upsertPack, packEntry, editedPack, ownPiecePrice, sameStock, extraCodes, isAcceptableBarcode } from '../../domain/product.js';
import { DEFAULT_LOW_STOCK_THRESHOLD } from '../../domain/features.js';
import { cleanWholesale } from '../../domain/wholesale.js';
import { uuid } from '../../core/ids.js';
import { pinFirstCosts } from './costs.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { compressImage, pickImage } from '../../core/media.js';
import { isModel, isVariant, variantLabel } from '../../domain/variants.js';
import { modelEditor } from './variants.js';
import { lotsBox } from '../inventory/expiry.js';

const moneyText = (minor, code = 'ILS') => (minor === null || minor === undefined ? '' : formatDecimal(minor, CURRENCIES[code].minor, { trim: true, group: false }));

export async function renderProductForm(el, params) {
  const editing = params.id ? await app.products.get(params.id) : null;
  if (params.id && !editing) { toast('الصنف غير موجود', { kind: 'error' }); navigate('/products', { replace: true }); return; }
  const f = app.features;
  const base = app.shop?.base_currency || 'ILS';
  const p = editing || {
    id: null, name: params.name || '', barcode: params.barcode || null, category_id: params.category || null, unit: 'piece',
    cost_price: 0, sell_price: null, currency: base, low_stock: null, track_expiry: false, expiry_date: null,
    is_quick: params.quick === '1', note: null, qty: 0, units: [], images: [], scale_code: null,
  };
  let unitId = p.unit;
  let catId = p.category_id;
  let currency = p.currency || base;
  let packs = (p.units || []).map((u) => ({ ...u }));
  const newImages = [];     // صور صنف جديد تُحفظ بعد إنشائه
  const errs = {};

  // ---------- الحقول ----------
  const name = input({ value: p.name, maxlength: 120, placeholder: 'مثال: حليب نيدو 400 غ', enterkeyhint: 'next' });
  const barcode = input({ value: p.barcode || '', dir: 'ltr', inputmode: 'numeric', placeholder: 'اختياري' });
  const sell = input({ value: moneyText(p.sell_price, currency), dir: 'ltr', inputmode: 'decimal', placeholder: '0.00' });
  const cost = input({ value: p.cost_price ? moneyText(p.cost_price, currency) : '', dir: 'ltr', inputmode: 'decimal', placeholder: '0.00' });
  // سعر الجملة (الإعدادات ← الميزات): للقطعة، أو للعبوة حين يُكتب السعر للكرتونة. فارغ = يُباع بسعر المفرق في فاتورة الجملة
  const wsOn = !!f.wholesale;
  const whole = input({ value: p.wholesale_price ? moneyText(p.wholesale_price, currency) : '', dir: 'ltr', inputmode: 'decimal', placeholder: 'اختياري' });
  const wholeLabel = h('span', { class: 'field-label' });
  const qty = input({ value: qtyValue(p.qty || 0), dir: 'ltr', inputmode: 'decimal' });
  const low = input({ value: qtyValue(p.low_stock ?? DEFAULT_LOW_STOCK_THRESHOLD * QTY_SCALE), dir: 'ltr', inputmode: 'decimal' });
  const expiry = input({ type: 'date', value: p.expiry_date || '', dir: 'ltr' });
  const note = input({ value: p.note || '', maxlength: 200 });
  // رقم لكل جهاز (IMEI) وأشهر ضمانه: للجوالات والأجهزة (الإعدادات ← الميزات)
  let trackSerial = !!p.track_serial;
  const warranty = input({ value: p.warranty_months ? String(p.warranty_months) : '', dir: 'ltr', inputmode: 'numeric', maxlength: 3, placeholder: 'بلا ضمان' });
  const warrantyField = field('أشهر الضمان', warranty, 'يُكتب على فاتورة الجهاز تاريخ انتهاء ضمانه.');
  warrantyField.hidden = !trackSerial;
  const scaleOn = !!app.shop?.settings?.scale?.enabled;
  const scaleCode = input({ value: p.scale_code || '', dir: 'ltr', inputmode: 'numeric', maxlength: 6, placeholder: 'مثال: 123' });
  const margin = h('div', { class: 'field-hint margin-hint' });
  const catalogHint = h('div', { class: 'field-hint' });
  let isQuick = !!p.is_quick;
  // المقاسات والألوان: الموديل بلا كمية ولا عبوات، ومقاساته أصناف تحته (domain/variants.js)
  const parent = editing && isVariant(editing) ? editing.parent || null : null;
  let modelOn = !!editing && isModel(editing);
  const canModel = !parent && (modelOn || (!!f.variants && (!editing || !(await app.products.modelBlocked(editing.id)))));
  const variants = canModel ? modelEditor({ model: modelOn ? editing : null, kids: editing?.kids || [], have: modelOn ? 0 : Math.max(0, editing?.qty || 0) }) : null;
  if (parent) name.readOnly = true;

  // ---------- السعر لـ: قطعة أو عبوة (التاجر يفكر غالبًا بسعر الكرتونة) ----------
  const PACK_MODES = [
    { id: 'piece', name: 'قطعة' },
    { id: 'كرتونة', name: 'كرتونة', count: '' },
    { id: 'دستة', name: 'دستة', count: '12' },
    { id: 'ربطة', name: 'ربطة', count: '' },
    { id: 'other', name: 'أخرى' },
  ];
  let mode = 'piece';
  let initialPackCost = null;
  let qtyTouched = false; // كتب في خانة الكمية
  let split = null;       // «كاملًا ومجزأً» كما طُبّق الآن: { sell, cost, costFine } — كسر التكلفة لا يظهر في خانتها
  const openUnit = p.unit;
  const modeChips = h('div', { class: 'chips price-mode' });
  const countIn = input({ dir: 'ltr', inputmode: 'numeric', placeholder: 'مثال: 24' });
  const otherName = input({ maxlength: 30, placeholder: 'مثال: شوال، صندوق، علبة' });
  const countLabel = h('span', { class: 'field-label' });
  // القطعة المنفردة داخل العبوة: لها باركود غير باركود الكرتونة، وقد يختلف سعرها عن سعر الكرتونة ÷ العدد.
  // تظهر فور كتابة عدد القطع، فيُعرف الصنف سواء مُسحت كرتونته أو قطعة منه.
  const pieceCode = input({ dir: 'ltr', inputmode: 'numeric', placeholder: 'امسح قطعة واحدة' });
  const pieceSell = input({ dir: 'ltr', inputmode: 'decimal', placeholder: 'يُحسب وحده' });
  const pieceTitle = h('span', { class: 'field-label' });
  const pieceNote = h('div', { class: 'field-hint' });
  const pieceSellLabel = h('span', { class: 'field-label' });
  const pieceBox = h('div', { class: 'pack-piece', hidden: true },
    // خانة باركود القطعة المنفردة للصنف الجديد فقط؛ عند التعديل يبقى الباركود كما سُجّل
    editing ? null : h('div', { class: 'field' }, pieceTitle,
      h('div', { class: 'input-row' }, pieceCode,
        iconButton('scan', 'امسح باركود القطعة المنفردة', async () => { const c = await scanOnce('امسح باركود القطعة المنفردة'); if (c) { pieceCode.value = c; paintMode(); } })),
      pieceNote),
    h('label', { class: 'field' }, pieceSellLabel, pieceSell));
  const packBox = h('div', { class: 'pack-box', hidden: true },
    h('label', { class: 'field pack-other', hidden: true }, h('span', { class: 'field-label' }, 'اسم العبوة'), otherName),
    h('label', { class: 'field' }, countLabel, countIn),
    pieceBox);
  const barcodeLabel = h('span', { class: 'field-label' }, 'الباركود');
  // باركودات أخرى للصنف نفسه: تُمسح أو تُكتب، وكل واحد يُزال بضغطة
  let extras = [...extraCodes(p)];
  const extraBox = h('div', { class: 'no-model' });
  function addExtra(raw) {
    const c = normalizeBarcode(raw);
    if (!c) return;
    if (c === normalizeBarcode(barcode.value) || extras.includes(c)) { toast('هذا الباركود مكتوب لهذا الصنف', { kind: 'info' }); return; }
    if (!isAcceptableBarcode(c)) { feedback.error(); toast('الباركود غير صحيح', { kind: 'error' }); return; }
    if (!normalizeBarcode(barcode.value)) barcode.value = c; else extras.push(c);
    feedback.ok(); paintExtras();
  }
  function extraSheet() {
    const code = input({ dir: 'ltr', inputmode: 'numeric', placeholder: 'امسحه أو اكتبه' });
    openSheet((close) => h('form', { onsubmit: (e) => { e.preventDefault(); addExtra(code.value); close(); } },
      h('p', { class: 'muted' }, 'الصنف نفسه بباركود مختلف: عبوة بتصميم جديد أو من مصنع آخر. أي واحد تمسحه يبيع الصنف نفسه بسعره ومخزونه.'),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الباركود الآخر'), h('div', { class: 'input-row' }, code,
        iconButton('scan', 'امسح الباركود', async () => { const c = await scanOnce(); if (c) { addExtra(c); close(); } }))),
      button('أضفه', { type: 'submit', block: true, icon: 'plus' })), { title: 'باركود آخر لنفس الصنف' });
    setTimeout(() => code.focus(), 200);
  }
  function paintExtras() {
    fill(extraBox,
      extras.length ? h('div', { class: 'chips code-chips' }, ...extras.map((c, i) => h('button', { class: 'chip', type: 'button', 'aria-label': `أزل الباركود ${c}`, onclick: () => { extras.splice(i, 1); paintExtras(); } }, num(c), icon('x', 16)))) : null,
      h('button', { class: 'link-btn', type: 'button', onclick: extraSheet }, extras.length ? 'أضف باركودًا آخر' : 'له أكثر من باركود؟ أضف باركودًا آخر'));
  }
  paintExtras();
  let packCodeStash = ''; // باركود العبوة حين يعود التاجر إلى «قطعة» ثم يرجع
  const pieceHint = h('div', { class: 'field-hint piece-hint' });
  const sellLabel = h('span', { class: 'field-label' });
  const costLabel = h('span', { class: 'field-label' });
  const qtyLabel = h('span', { class: 'field-label' });
  // بالكرتونة: «كم كرتونة؟» و«وكم قطعة زيادة؟» — 46 قطعة = 1 كرتونة و22 قطعة، لا «1.917 كرتونة»
  const loose = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0' });
  const looseLabel = h('span', { class: 'field-label' });
  const looseField = h('div', { hidden: true }, h('label', { class: 'field' }, looseLabel, loose));
  const packName = () => (mode === 'other' ? otherName.value.trim() : mode);
  const packCount = () => { const c = parseQty(countIn.value || ''); return c && c > QTY_SCALE ? c : null; };
  // اختيار «السعر لـ»: unit يغيّر وحدة الصنف معه (شريحة «كيلو» = يُباع بالكيلو وسعره للكيلو)
  function pickMode(m, unit = null) {
    const was = mode;
    // عند التعديل: نحوّل الأرقام المكتوبة بين الكرتونة والقطعة (80 للكرتونة لا تصير 80 للقطعة)
    if (editing && m.id !== mode) convertFields(mode, m.id);
    mode = m.id;
    if (unit && unit !== unitId) { unitId = unit; paintUnits(); paintPacks(); }
    if (errs.sell_price) errs.sell_price.hidden = true; // خطأ «كم قطعة في الكرتونة» لا يبقى بعد تغيير الاختيار
    // الأرقام المكتوبة تبقى كما هي: نفهمها الآن سعر العبوة (هكذا كتبها التاجر أصلًا)
    const existing = (packs || []).find((x) => x.name === packName());
    // والباركود كذلك: الممسوح يُفهم باركود العبوة، وباركود القطعة المنفردة يُمسح في خانته
    if (!editing && was === 'piece' && m.id !== 'piece') {
      const known = existing?.barcode || packCodeStash;
      if (known && known !== normalizeBarcode(barcode.value)) {
        if (!pieceCode.value.trim()) pieceCode.value = barcode.value;
        barcode.value = known;
      }
    } else if (!editing && was !== 'piece' && m.id === 'piece') {
      packCodeStash = '';
      if (pieceCode.value.trim()) { packCodeStash = normalizeBarcode(barcode.value); barcode.value = pieceCode.value; pieceCode.value = ''; }
    }
    if (m.id !== 'piece') countIn.value = existing ? qtyValue(existing.factor) : (m.count || countIn.value);
    paintMode();
    if (m.id === 'other') otherName.focus(); else if (m.id !== 'piece' && !countIn.value) countIn.focus();
  }
  function paintMode() {
    const chip = (label, on, onclick) => h('button', { class: `chip ${on ? 'on' : ''}`, type: 'button', onclick }, label);
    const single = PACK_MODES[0];
    // تاجر الخضار يسعّر بالكيلو وكراتينه كل واحدة بوزنها: «كيلو» بجانب «قطعة» بدل أن يبحث عنها في «خيارات إضافية»
    // (الصنف المسعّر بوحدة أخرى — أوقية، متر… — تظهر وحدته مكان «قطعة»)
    const weighed = unitId !== 'piece' && unitId !== 'kg';
    fill(modeChips,
      chip(weighed ? unitOf(unitId).name : single.name, mode === 'piece' && unitId !== 'kg', () => pickMode(single, unitId === 'kg' ? 'piece' : null)),
      f.units ? chip(UNITS.kg.name, mode === 'piece' && unitId === 'kg', () => pickMode(single, 'kg')) : null,
      ...PACK_MODES.slice(1).map((m) => chip(m.name, mode === m.id, () => pickMode(m))));
    paintSplit();
    const u = unitOf(unitId);
    const pk = mode !== 'piece';
    const nm = packName() || 'العبوة';
    const the = nm.startsWith('ال') ? nm : `ال${nm}`;
    packBox.hidden = !pk;
    packBox.querySelector('.pack-other').hidden = mode !== 'other';
    const one = u.name === 'قطعة' ? 'القطعة' : `ال${u.name}`;
    pieceBox.hidden = !pk || !packCount();
    barcodeLabel.textContent = pk && !editing ? `باركود ${the}` : 'الباركود';
    pieceTitle.textContent = `باركود ${one} المنفردة`;
    pieceSellLabel.textContent = `سعر بيع ${one} المنفردة (اختياري)`;
    const same = pk && normalizeBarcode(pieceCode.value) && normalizeBarcode(pieceCode.value) === normalizeBarcode(barcode.value);
    pieceNote.className = `field-hint ${same ? 'bad' : ''}`;
    pieceNote.textContent = same ? `هذا باركود ${the} نفسه — امسح قطعة واحدة من داخلها` : `امسح قطعة واحدة من داخل ${the}: فيعرفها التطبيق عند بيعها مفردة ولا يحسبها صنفًا جديدًا`;
    countLabel.textContent = `كم ${u.name} في ${the}؟`;
    sellLabel.textContent = pk ? `سعر بيع ${the}` : `سعر البيع${unitId !== 'piece' ? ` لكل ${u.name}` : ''}`;
    costLabel.textContent = pk ? `تكلفة ${the}` : 'سعر التكلفة';
    wholeLabel.textContent = pk ? `سعر جملة ${the}` : `سعر الجملة${unitId !== 'piece' ? ` لكل ${u.name}` : ''}`;
    qtyLabel.textContent = pk ? `كم ${nm} كاملة عندك؟` : (editing ? 'الكمية الموجودة الآن' : 'الكمية الموجودة (اختياري)');
    looseField.hidden = !pk;
    if (looseField.parentElement) looseField.parentElement.classList.toggle('grid-2', pk);
    looseLabel.textContent = `و${u.id === 'piece' ? 'كم قطعة' : `كم ${u.name}`} زيادة؟`;
    paintMargin();
  }
  // ---------- يُباع كاملًا ومجزأً: لتر بسعر و50 مل منه بسعر، من صنف واحد (domain/split.js) ----------
  const splitBox = h('div', { class: 'split-box no-model' });
  function paintSplit() {
    const now = mode === 'piece' && unitId !== 'piece' ? splitOf(unitId, packs) : null;
    const price = (pk) => (Number.isSafeInteger(pk.sell_price) ? ` بـ ${formatMoney(pk.sell_price, currency)}` : '');
    fill(splitBox, h('button', { class: 'row row-tap', type: 'button', onclick: splitSheet },
      h('span', { class: 'row-ic' }, icon('swap', 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, now ? 'يُباع كاملًا ومجزأً' : 'تبيعه كاملًا ومجزأً؟'),
        h('span', { class: 'row-sub' }, now ? [`${now.whole.name}${price(now.whole)}`, now.part ? ` · ${now.part.name}${price(now.part)}` : ` · ${unitOf(unitId).name} بـ ${sell.value || '0'}`] : 'لتر بسعر و50 مل منه بسعر، أو شوال وكيلو — صنف واحد ومخزون واحد')),
      icon('chevron', 20)));
  }
  function splitSheet() {
    const was = splitOf(unitId, packs);
    const see = app.can('see_cost');
    let kind = was ? was.kind : SPLIT_KINDS.find((k) => k.unit === unitId && k.unit !== 'piece') || SPLIT_KINDS[0];
    const nameIn = input({ maxlength: 30 });
    const dec = (extra = {}) => input({ dir: 'ltr', inputmode: 'decimal', ...extra });
    const sizeIn = dec(), wholeIn = dec({ placeholder: '0.00' }), costIn = dec({ placeholder: '0.00' }), partIn = dec(), partSellIn = dec({ placeholder: '0.00' }), wholesIn = dec({ placeholder: '0' }), restIn = dec({ placeholder: '0' });
    const labels = Object.fromEntries(['size', 'whole', 'cost', 'part', 'partSell', 'wholes', 'rest'].map((k) => [k, h('span', { class: 'field-label' })]));
    const kinds = h('div', { class: 'chips' });
    const preview = h('p', { class: 'field-hint' });
    const err = h('span', { class: 'field-error', role: 'alert', hidden: true });
    const labelled = (k, el) => h('label', { class: 'field' }, labels[k], el);
    let stockTyped = false;
    const opened = editing ? Math.max(0, editing.qty || 0) : 0;
    // ثمن القطعة كما كُتب في البطاقة وثمن الكامل كما كُتب هنا: بالتكلفة إن عُرفت، وإلا بسعر البيع
    const worth = () => {
      const v = (el) => parseMoney(el.value || '', currency) || 0;
      const a = mode === 'piece' ? [[v(cost), v(costIn)], [v(sell), v(wholeIn)]].find(([x, y]) => x > 0 && y > 0) : null;
      return a ? { was: a[0], whole: a[1] } : {};
    };
    // الموجود المكتوب في البطاقة ← كم كامل وكم زيادة، ما لم يكتبه صاحب المحل هنا
    const fillStock = () => {
      if (stockTyped) return;
      const have = mode === 'piece' ? parseQty(qty.value || '0') || 0 : Math.round(((parseQty(qty.value || '0') || 0) * (packCount() || QTY_SCALE)) / QTY_SCALE) + (parseQty(loose.value || '0') || 0);
      const size = parseQty(sizeIn.value || '');
      const s = size > QTY_SCALE ? splitStock(have, { from: unitId, to: kind.unit, size, ...worth() }) : { wholes: 0, rest: 0 };
      wholesIn.value = s.wholes ? qtyValue(s.wholes) : '';
      restIn.value = s.rest ? qtyValue(s.rest) : '';
    };
    const read = () => {
      const money0 = (el) => (el.value.trim() ? parseMoney(el.value, currency) ?? -1 : 0);
      return buildSplit({
        kind, wholeName: nameIn.value, size: parseQty(sizeIn.value || ''), part: parseQty(partIn.value || ''), wholeSell: money0(wholeIn), wholeCost: money0(costIn), partSell: money0(partSellIn),
        wholes: parseQty(wholesIn.value || '0') ?? -1, rest: parseQty(restIn.value || '0') ?? -1, packs, old: was, makeId: uuid,
      });
    };
    const paint = () => {
      fill(kinds, ...SPLIT_KINDS.map((k) => h('button', { class: `chip ${kind === k ? 'on' : ''}`, type: 'button', onclick: () => pick(k) }, k.label)));
      const u = unitOf(kind.unit).name, nm = nameIn.value.trim() || 'الكامل', part = parseQty(partIn.value || '');
      labels.size.textContent = `كم ${u} في ${nm}؟`;
      labels.whole.textContent = `سعر بيع ${nm} كامل`;
      labels.cost.textContent = `تكلفة ${nm} كامل`;
      labels.part.textContent = `أبيع منه كل كم ${u}؟`;
      labels.partSell.textContent = part > 0 ? `سعر بيع ${partName(part, kind.unit)}` : 'سعر بيع الجزء';
      labels.wholes.textContent = `كم ${nm} عندك الآن؟`;
      labels.rest.textContent = `وكم ${u} زيادة؟`;
      const r = read();
      err.hidden = true;
      preview.textContent = r.error ? '' : `ال${u} بـ ${formatMoney(r.sell, currency)} لمن يطلب كمية أخرى${see && r.costFine ? ` · تكلفته ${formatDecimal(divRound(r.costFine, 10), CURRENCIES[currency].minor + 2, { trim: true })}` : ''} · المخزون ${formatQty(r.qty)} ${u}`;
    };
    function pick(k) {
      kind = k;
      const from = was && was.kind === k ? was : null;
      nameIn.value = from ? from.whole.name : k.whole;
      sizeIn.value = qtyValue(from ? from.whole.factor : k.size);
      partIn.value = qtyValue(from ? from.part?.factor ?? QTY_SCALE : k.part);
      if (from) {
        wholeIn.value = moneyText(from.whole.sell_price, currency);
        partSellIn.value = moneyText(from.part ? from.part.sell_price : parseMoney(sell.value || '', currency), currency);
        const fine = split ? split.costFine : fineCost(p.cost_price, p.cost_milli);
        costIn.value = fine ? moneyText(divRound(packCost(fine, from.whole.factor), COST_SCALE), currency) : '';
      }
      fillStock();
      paint();
    }
    for (const x of [nameIn, partIn, partSellIn]) x.addEventListener('input', paint);
    for (const x of [wholeIn, costIn]) x.addEventListener('input', () => { fillStock(); paint(); });
    sizeIn.addEventListener('input', () => { fillStock(); paint(); });
    for (const x of [wholesIn, restIn]) x.addEventListener('input', () => { stockTyped = true; paint(); });
    openSheet((close) => h('form', { onsubmit: (e) => {
      e.preventDefault();
      const r = read();
      if (r.error) { err.textContent = r.error; err.hidden = false; feedback.error(); return; }
      if (mode !== 'piece') { mode = 'piece'; loose.value = ''; }
      packs = r.packs;
      unitId = r.unit;
      sell.value = moneyText(r.sell, currency);
      cost.value = r.cost || r.costFine ? moneyText(r.cost, currency) : '';
      split = { cost: cost.value, costFine: r.costFine };
      if (!editing || stockTyped || unitId !== openUnit || r.qty !== opened) { if (qty.value !== qtyValue(r.qty)) { qty.value = qtyValue(r.qty); qtyTouched = true; } }
      // «نبّهني عند 3» بالقطعة تعني 3 مل: ننبه حين يبقى أقل من عبوة كاملة
      if (unitId !== openUnit && !low.dataset.typed && (p.low_stock ?? null) === null) { low.value = qtyValue(parseQty(sizeIn.value)); low.dataset.typed = '1'; }
      close();
      paintUnits(); paintPacks(); paintMode();
      toast('راجع الأرقام ثم احفظ الصنف', { kind: 'info' });
    } },
      kinds,
      h('div', { class: 'grid-2' }, field('اسم العبوة الكاملة', nameIn), labelled('size', sizeIn)),
      h('div', { class: 'grid-2' }, labelled('whole', wholeIn), see ? labelled('cost', costIn) : null),
      h('div', { class: 'grid-2' }, labelled('part', partIn), labelled('partSell', partSellIn)),
      h('div', { class: 'grid-2' }, labelled('wholes', wholesIn), labelled('rest', restIn)),
      preview, err,
      button('تم', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'يُباع كاملًا ومجزأً' });
    pick(kind);
    setTimeout(() => wholeIn.focus(), 200);
  }
  function setModel(on) {
    if (on && mode !== 'piece') pickMode(PACK_MODES[0]);
    modelOn = on;
    form.classList.toggle('is-model', on);
    variants.el.hidden = !on;
    errorEl('variants').hidden = true;
    // حدّ التنبيه لكل مقاس وحده: خمس قطع من كل مقاس كثير على محل ملابس
    if (!editing && !low.dataset.typed) low.value = on ? '0' : qtyValue(DEFAULT_LOW_STOCK_THRESHOLD * QTY_SCALE);
  }
  low.addEventListener('input', () => { low.dataset.typed = '1'; });
  function convertFields(from, to) {
    const n = from !== 'piece' ? packCount() : null;
    const s = parseMoney(sell.value || '', currency), c = parseMoney(cost.value || '', currency);
    if (from !== 'piece' && to === 'piece' && n) {
      const r = packToPiece({ count: n, sell: s, cost: c || 0, qty: parseQty(qty.value || '0') || 0 });
      const own = pieceSell.value.trim() ? parseMoney(pieceSell.value, currency) : null;
      if (s !== null) sell.value = moneyText(own ?? r.sell, currency);
      pieceSell.value = '';
      if (c) cost.value = moneyText(r.cost, currency);
      const w = parseMoney(whole.value || '', currency);
      if (w) whole.value = moneyText(Math.round((w * QTY_SCALE) / n), currency);
      qty.value = qtyValue(r.qty + (parseQty(loose.value || '0') || 0));
      loose.value = '';
    } else if (from === 'piece' && to !== 'piece') {
      const existing = (packs || []).find((x) => x.name === (to === 'other' ? otherName.value.trim() : to));
      const f = existing ? existing.factor : null;
      if (!f) return; // عبوة جديدة: التاجر يكتب سعرها بنفسه
      pieceSell.value = moneyText(ownPiecePrice(s, existing), currency);
      if (s !== null) sell.value = moneyText(Number.isSafeInteger(existing.sell_price) ? existing.sell_price : lineAmount(s, f), currency);
      if (c) cost.value = moneyText(lineAmount(c, f), currency);
      const w = parseMoney(whole.value || '', currency);
      if (w || existing.wholesale_price) whole.value = moneyText(existing.wholesale_price || lineAmount(w, f), currency);
      const sp = splitByPack(parseQty(qty.value || '0') || 0, f);
      qty.value = String(sp.packs);
      loose.value = sp.rest ? qtyValue(sp.rest) : '';
    }
    initialPackCost = null;
  }
  countIn.addEventListener('input', () => paintMode());
  pieceCode.addEventListener('input', () => paintMode());
  barcode.addEventListener('input', () => { if (mode !== 'piece') paintMode(); });
  pieceSell.addEventListener('input', () => paintMargin());
  otherName.addEventListener('input', () => paintMode());

  function errorEl(key) {
    return errs[key] || (errs[key] = h('span', { class: 'field-error', role: 'alert', hidden: true }));
  }
  function showErrors(map) {
    for (const [k, e] of Object.entries(errs)) { e.hidden = !map[k]; e.textContent = map[k] || ''; }
  }

  function paintMargin() {
    const s = parseMoney(sell.value || '0', currency);
    const c = parseMoney(cost.value || '0', currency);
    if (mode !== 'piece') {
      const n = packCount();
      const r0 = n && s !== null && c !== null ? packToPiece({ count: n, sell: s, cost: c, qty: parseQty(qty.value || '0') || 0 }) : null;
      const r = r0 ? { ...r0, qty: r0.qty + (parseQty(loose.value || '0') || 0) } : null;
      const own = pieceSell.value.trim() ? parseMoney(pieceSell.value, currency) : null;
      if (r && own !== null) r.sell = own;
      const u = unitOf(unitId);
      pieceHint.textContent = r ? `يعني ${u.name === 'قطعة' ? 'القطعة' : `ال${u.name}`}: بيع ${formatMoney(r.sell, currency)}${app.can('see_cost') && c ? ` — تكلفة ${formatMoney(r.cost, currency)}` : ''}${r.qty ? ` — المخزون ${formatQty(r.qty)} ${u.short}` : ''}` : 'اكتب كم قطعة فيها، والتطبيق يحسب سعر القطعة وحده';
    } else pieceHint.textContent = '';
    const m = marginBp(c, s);
    if (m === null || !app.can('see_profit')) {
      margin.className = 'field-hint margin-hint';
      margin.textContent = app.can('see_cost') && s > 0 && !c ? 'بلا تكلفة لا يُعرف ربحه: مبيعاته تظهر في التقارير «بلا تكلفة»' : '';
      return;
    }
    margin.className = `field-hint margin-hint ${m < 0 ? 'bad' : 'ok'}`;
    margin.textContent = `الربح في ${mode === 'piece' ? `ال${unitOf(unitId).name.replace(/^ال/, '')}` : (packName() || 'العبوة').replace(/^(?!ال)/, 'ال')} ${formatMoney(s - c, currency)} — هامش ${formatDecimal(m, 2, { trim: true })}%`;
  }
  sell.addEventListener('input', paintMargin);
  cost.addEventListener('input', paintMargin);
  for (const x of [qty, loose]) x.addEventListener('input', () => { qtyTouched = true; paintMargin(); });

  // اسم مقترح من الكتالوج المشترك لباركود جديد
  async function suggestName(code) {
    if (!code || name.value.trim()) return;
    catalogHint.textContent = 'نبحث عن اسم هذا الباركود…';
    const n = await app.catalogLookup(code);
    if (n && !name.value.trim()) {
      name.value = n;
      catalogHint.textContent = 'الاسم من الكتالوج المشترك — عدّله إن شئت';
    } else catalogHint.textContent = '';
  }

  // ---------- الوحدة ----------
  const unitChips = h('div', { class: 'chips' });
  function paintUnits() {
    fill(unitChips, ...Object.values(UNITS).map((u) => h('button', {
      class: `chip ${unitId === u.id ? 'on' : ''}`, type: 'button', onclick: () => { unitId = u.id; paintUnits(); paintPacks(); paintMode(); },
    }, u.name)));
  }

  // ---------- التصنيف ----------
  const catChips = h('div', { class: 'chips' });
  async function paintCats() {
    const cats = await app.products.categories();
    fill(catChips,
      h('button', { class: `chip ${!catId ? 'on' : ''}`, type: 'button', onclick: () => { catId = null; paintCats(); } }, 'بلا تصنيف'),
      ...cats.map((c) => h('button', { class: `chip ${catId === c.id ? 'on' : ''}`, type: 'button', onclick: () => { catId = c.id; paintCats(); } }, c.name)),
      h('button', { class: 'chip chip-ghost', type: 'button', onclick: addCategory }, icon('plus', 16), 'تصنيف'),
    );
  }
  function addCategory() {
    const inp = input({ maxlength: 40, placeholder: 'مثال: ألبان' });
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        try { const c = await app.products.addCategory(inp.value); catId = c.id; close(); paintCats(); }
        catch (err) { feedback.error(); toast(err.errors?.name || 'تعذّر الحفظ', { kind: 'error' }); }
      },
    }, field('اسم التصنيف', inp), button('أضف', { type: 'submit', block: true, icon: 'check' })), { title: 'تصنيف جديد' });
    setTimeout(() => inp.focus(), 200);
  }

  // ---------- العبوات ----------
  const packList = h('div', { class: 'list' });
  function paintPacks() {
    const u = unitOf(unitId);
    fill(packList, ...packs.map((pk, i) => h('button', { class: 'row row-tap', type: 'button', onclick: () => editPack(i) },
      h('span', { class: 'row-ic' }, icon('box', 20)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, pk.name),
        h('span', { class: 'row-sub' }, `= ${formatQty(pk.factor)} ${u.short}`, pk.sell_price ? ` — ${formatMoney(pk.sell_price, currency)}` : '', wsOn && pk.wholesale_price ? ` — جملة ${formatMoney(pk.wholesale_price, currency)}` : '', pk.barcode ? ` — ${pk.barcode}` : ''),
      ),
    )), h('button', { class: 'row row-tap row-add', type: 'button', onclick: () => editPack(-1) }, h('span', { class: 'row-ic' }, icon('plus', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'أضف عبوة (كرتونة، علبة، دزينة…)'))));
  }
  function editPack(i) {
    const pk = i >= 0 ? packs[i] : { id: uuid(), name: 'كرتونة', factor: 12000, barcode: null, sell_price: null };
    const pn = input({ value: pk.name, maxlength: 30 });
    const pf = input({ value: qtyValue(pk.factor), dir: 'ltr', inputmode: 'decimal' });
    const pb = input({ value: pk.barcode || '', dir: 'ltr', inputmode: 'numeric', placeholder: 'اختياري' });
    const ps = input({ value: moneyText(pk.sell_price, currency), dir: 'ltr', inputmode: 'decimal', placeholder: 'اختياري' });
    const pw = input({ value: pk.wholesale_price ? moneyText(pk.wholesale_price, currency) : '', dir: 'ltr', inputmode: 'decimal', placeholder: 'اختياري' });
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const factor = parseQty(pf.value);
        const next = { ...pk, name: pn.value.trim(), factor: factor ?? 0, barcode: normalizeBarcode(pb.value) || null, sell_price: ps.value.trim() ? parseMoney(ps.value, currency) : null };
        if (wsOn) {
          const w = pw.value.trim() ? cleanWholesale(parseMoney(pw.value, currency) ?? -1) : { value: null };
          if (w.error) { feedback.error(); toast('سعر جملة العبوة غير صحيح', { kind: 'error' }); return; }
          next.wholesale_price = w.value;
        }
        if (!next.name || !(next.factor > QTY_SCALE)) { feedback.error(); toast('اكتب اسم العبوة وعدد القطع فيها (أكثر من 1)', { kind: 'error' }); return; }
        if (i >= 0) packs[i] = next; else packs.push(next);
        close(); paintPacks();
      },
    },
      field('اسم العبوة', pn),
      field(`كم ${unitOf(unitId).name} فيها؟`, pf),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'باركود العبوة'),
        h('div', { class: 'input-row' }, pb, iconButton('scan', 'امسح', async () => { const c = await scanOnce('امسح باركود العبوة'); if (c) pb.value = c; }))),
      field('سعر بيع العبوة', ps, 'اتركه فارغًا ليُحسب من سعر القطعة'),
      wsOn ? field('سعر جملة العبوة', pw, 'اتركه فارغًا ليُحسب من سعر جملة القطعة') : null,
      button('حفظ العبوة', { type: 'submit', block: true, icon: 'check' }),
      i >= 0 ? button('حذف العبوة', { kind: 'text', onclick: () => { packs.splice(i, 1); close(); paintPacks(); } }) : null,
    ), { title: i >= 0 ? 'تعديل العبوة' : 'عبوة جديدة' });
  }

  // ---------- الصور ----------
  const imgRow = h('div', { class: 'img-row' });
  async function paintImages() {
    const tiles = [];
    const current = editing ? (await app.products.get(editing.id)).images : [];
    for (const img of current) {
      const url = (await app.media.url(img.id, { full: true })) || (app.mediaSync && (await app.mediaSync.fetch(img, { full: true })) && (await app.media.url(img.id, { full: true })));
      tiles.push(imgTile(url, async () => {
        await app.media.removeProductImage(img.id);
        paintImages();
        toast('حُذفت الصورة');
      }));
    }
    newImages.forEach((c, i) => tiles.push(imgTile(URL.createObjectURL(c.thumb), () => { newImages.splice(i, 1); paintImages(); })));
    if (current.length + newImages.length < 3) {
      tiles.push(h('button', { class: 'img-tile img-add', type: 'button', onclick: addImage }, icon('camera', 26), h('span', null, 'صورة')));
    }
    fill(imgRow, ...tiles);
  }
  function imgTile(url, onRemove) {
    return h('div', { class: 'img-tile', style: url ? { backgroundImage: `url("${url}")` } : null },
      h('button', { class: 'img-remove', type: 'button', 'aria-label': 'حذف الصورة', onclick: onRemove }, icon('x', 16)));
  }
  function addImage() {
    openSheet((close) => h('div', null,
      button('الكاميرا', { icon: 'camera', block: true, onclick: () => { close(); takeImage(true); } }),
      button('من المعرض', { kind: 'outline', icon: 'box', block: true, onclick: () => { close(); takeImage(false); } }),
    ), { title: 'صورة الصنف' });
  }
  async function takeImage(camera) {
    const file = await pickImage({ camera });
    if (!file) return;
    try {
      if (editing) await app.media.addProductImage(editing.id, file);
      else newImages.push(await compressImage(file));
      paintImages();
    } catch (e) {
      feedback.error();
      toast(e.message || 'تعذّرت إضافة الصورة', { kind: 'error' });
    }
  }

  // ---------- الحفظ ----------
  let saving = false;
  async function save(e) {
    e?.preventDefault();
    if (saving) return;
    const sellV = sell.value.trim() === '' ? null : parseMoney(sell.value, currency);
    const costV = cost.value.trim() === '' ? 0 : parseMoney(cost.value, currency);
    const qtyV = parseQty(qty.value || '0');
    const lowV = parseQty(low.value || '0');
    const local = {};
    if (sellV === null) local.sell_price = 'اكتب سعر البيع';
    if (costV === null) local.cost_price = 'سعر التكلفة غير صحيح';
    if (qtyV === null) local.qty = 'الكمية غير صحيحة';
    const months = warranty.value.trim() ? Number(normalizeBarcode(warranty.value)) : null;
    if (f.serials && trackSerial && months !== null && !(Number.isSafeInteger(months) && months >= 0 && months <= 120)) { feedback.error(); toast('أشهر الضمان رقم حتى 120', { kind: 'error' }); warranty.focus(); return; }
    if (f.serials && trackSerial && unitId !== 'piece') { feedback.error(); toast('«رقم لكل جهاز» لصنف يُباع بالقطعة', { kind: 'error', ms: 4500 }); return; }
    const wholeR = wsOn ? (whole.value.trim() ? cleanWholesale(parseMoney(whole.value, currency) ?? -1) : { value: null }) : null;
    if (wholeR && wholeR.error) local.wholesale_price = wholeR.error;
    let sellP = sellV, costP = costV, costFineP = null, qtyP = qtyV, packsOut = f.units ? packs : null;
    if (mode === 'piece' && split && cost.value === split.cost) costFineP = split.costFine;
    // سعر الجملة للقطعة؛ بالعبوة: سعر جملة العبوة يُحفظ لها كما كُتب، وللقطعة حصتها (undefined = الميزة مطفأة، لا تغيير)
    if (mode === 'piece' && editing && !split && costV === editing.cost_price) costFineP = editing.cost_milli ?? null; // لم تُغيَّر: كسرها باقٍ
    let wholeP = wholeR ? wholeR.value : undefined;
    let codeP = normalizeBarcode(barcode.value) || null;
    if (mode !== 'piece' && !Object.keys(local).length) {
      const n = packCount();
      const own = pieceSell.value.trim() ? parseMoney(pieceSell.value, currency) : null;
      if (!packName()) local.sell_price = 'اكتب اسم العبوة';
      else if (!n) local.sell_price = `اكتب كم قطعة في ${packName()} (أكثر من 1)${f.units ? ' — وإن كانت كل واحدة بوزنها فاختر «كيلو» واكتب سعر الكيلو' : ''}`;
      else if (pieceSell.value.trim() && own === null) local.sell_price = 'سعر القطعة المنفردة غير صحيح';
      else {
        const looseV = parseQty(loose.value || '0');
        if (looseV === null || looseV < 0) local.qty = 'عدد القطع الزائدة غير صحيح';
        if (editing) {
          // التعديل: الباركود يبقى كما سُجّل (باركود القطعة يُضاف من «امسح باركود الحبة» أدناه)
          const r = packToPiece({ count: n, sell: sellV, cost: costV, qty: qtyV });
          const opened = (editing.units || []).find((x) => x.name.trim() === packName());
          const piece = editedPack({ pack: opened, wholesale: editing.wholesale_price ?? null, count: n, sell: sellV, own, whole: wholeR ? wholeR.value : null });
          sellP = piece.sell; costP = r.cost; costFineP = r.costFine; qtyP = r.qty + (looseV || 0);
          // التكلفة كما هي إن لم يغيّرها (لا فرق أغورة من التحويل ذهابًا وإيابًا)
          if (cost.value === initialPackCost) { costP = editing.cost_price; costFineP = editing.cost_milli ?? null; }
          // العبوة تُحفظ بسعرها: بيع كرتونة في شاشة البيع = 80 بالضبط، لا 24 × 3.33
          packsOut = upsertPack(packs, { name: packName(), count: n, sell: sellV, makeId: uuid });
          if (wholeR) {
            wholeP = piece.wholesale;
            if (!opened || wholeP !== (editing.wholesale_price ?? null)) packsOut = packWholesale(packsOut, packName(), n, wholeR.value).packs;
          }
        } else {
          // صنف جديد بعبوته: الممسوح باركود الكرتونة فيُحفظ لها (مسحها = كرتونة بـ 80 بالضبط)، وباركود القطعة
          // المنفردة للصنف نفسه — فلا تُحسب القطعة صنفًا جديدًا عند بيعها
          const r = packEntry({ packs, name: packName(), count: n, sell: sellV, cost: costV, qty: qtyV, packBarcode: barcode.value, pieceBarcode: pieceCode.value, pieceSell: own, makeId: uuid });
          if (r.error) local.barcode = r.error;
          else {
            sellP = r.sell; costP = r.cost; costFineP = r.costFine; qtyP = r.qty + (looseV || 0); packsOut = r.packs; codeP = r.barcode;
            if (wholeR) ({ packs: packsOut, piece: wholeP } = packWholesale(packsOut, packName(), n, wholeR.value));
          }
        }
      }
    }
    const vr = modelOn ? variants.read() : null;
    if (vr && vr.error) local.variants = vr.error;
    if (Object.keys(local).length) { showErrors(local); feedback.error(); toast(Object.values(local)[0], { kind: 'error' }); return; }
    saving = true;
    try {
      const data = {
        ...(editing ? stripDerived(editing) : {}),
        id: editing?.id || undefined,
        name: name.value, barcode: codeP,
        ...(modelOn ? {} : { extra_codes: extras.length ? extras.filter((c) => c !== codeP) : null }),
        internal_code: !!codeP && isInternalBarcode(codeP),
        sell_price: sellP, cost_price: costP, cost_milli: costFineP, currency, unit: unitId, category_id: catId,
        ...(wholeP === undefined ? {} : { wholesale_price: wholeP }),
        low_stock: lowV, track_expiry: !!(f.expiry && expiry.value), expiry_date: f.expiry && expiry.value ? expiry.value : null,
        is_quick: isQuick, note: note.value.trim() || null,
        ...(f.serials ? { track_serial: trackSerial, warranty_months: trackSerial ? months || null : null } : {}),
        ...(scaleOn || editing?.scale_code ? { scale_code: scaleCode.value.trim() || null } : {}),
      };
      const { product, warnings, added = 0, lost = 0 } = modelOn
        ? await app.products.saveModel(data, { ...vr, was: editing })
        : await app.products.save(data, { qty: editing && sameStock(qtyP, editing.qty || 0, qtyTouched) ? null : qtyP, packs: packsOut, was: editing, rescale: !!split && unitId !== openUnit });
      if (editing && !modelOn && !editing.cost_price && costP > 0 && !costFineP && currency === base) await pinFirstCosts([{ id: product.id, name: product.name, cost: costP }]);
      for (const c of newImages) await app.media.addProductImage(product.id, c);
      feedback.ok();
      toast(`${editing ? 'حُفظ الصنف' : `أُضيف «${product.name}»`}${added ? ` — ${added} من المقاسات والألوان الجديدة` : ''}${lost ? ` — ${formatQty(lost)} لم تُوزَّع فسُجّلت نقصًا` : ''}`, { kind: 'ok', ms: lost ? 6000 : undefined });
      if (warnings[0]) setTimeout(() => toast(warnings[0], { kind: 'error' }), 2700);
      history.back();
    } catch (err) {
      saving = false;
      feedback.error();
      if (err.errors) { showErrors(err.errors); toast(Object.values(err.errors)[0], { kind: 'error' }); }
      else { console.error(err); toast('تعذّر الحفظ', { kind: 'error' }); }
    }
  }

  async function remove() {
    await app.products.remove(editing.id);
    history.back();
    toast(`حُذف «${editing.name}»`, { undo: () => app.products.restore(editing.id) });
  }

  // ---------- خيارات إضافية (مطوية للصنف الجديد: الأساس اسم وسعر فقط) ----------
  const hasAdvanced = params.quick === '1' || !!(editing && (editing.scale_code || editing.category_id || editing.units.length || editing.expiry_date || editing.is_quick || editing.note || editing.unit !== 'piece' || editing.low_stock !== null));
  const adv = h('div', { class: 'adv', hidden: !hasAdvanced },
    f.multiCurrency ? currencyPicker(() => currency, (c) => { currency = c; paintMargin(); }) : null,
    f.units ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'يُباع بـ'), unitChips) : null,
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'التصنيف'), catChips),
    scaleOn || editing?.scale_code ? h('div', { class: 'no-model' }, field('رقم الصنف في الميزان', scaleCode, 'نفس الرقم (PLU) المبرمج في الميزان: ملصق الميزان يُقرأ بوزنه أو سعره'), errorEl('scale_code')) : null,
    field('نبّهني عندما تقل الكمية عن', low, parent ? null : canModel && modelOn ? 'لكل مقاس ولون وحده' : null),
    f.units ? h('div', { class: 'no-model' }, section('العبوات', packList, h('p', { class: 'muted small' }, 'المخزون يبقى بالوحدة الصغيرة: بيع كرتونة ينقص 24 قطعة، وبيع لتر ينقص 1000 مل.'), errorEl('packs'))) : null,
    f.expiry ? h('div', { class: 'no-model' }, field('تاريخ انتهاء الصلاحية', expiry, 'لما عندك الآن بلا تاريخ. وما تشتريه بعد اليوم يُكتب تاريخه في فاتورة شرائه. ننبهك قبل الانتهاء بـ 30 يومًا')) : null,
    f.quickItems ? h('div', { class: 'list' }, switchRow({ title: 'زر في شاشة البيع', sub: 'للأصناف بلا باركود: خبز، أكياس، فكّة…', checked: isQuick, onchange: (v) => { isQuick = v; } })) : null,
    field('ملاحظة', note));
  // الحبة والكرتونة صنف واحد: ربط باركود الحبة، أو دمج صنف مكرر (أُدخلت الكرتونة والحبة صنفين)
  const linkBox = editing && unitId === 'piece' && !parent ? h('div', { class: 'list section link-box no-model' },
    h('button', { class: 'row row-tap', type: 'button', onclick: async () => { const code = await scanOnce('امسح باركود الحبة التي داخل الكرتونة'); if (code) linkSheet({ carton: editing, pieceBarcode: code, onDone: () => history.back() }); } },
      h('span', { class: 'row-ic' }, icon('scan', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'هذا كرتونة؟ اربط باركود الحبة التي بداخلها'), h('span', { class: 'row-sub' }, 'فيُباع بالحبة وبالكرتونة من صنف واحد')), icon('chevron', 20)),
    h('button', { class: 'row row-tap', type: 'button', onclick: () => mergeFrom(editing, () => history.back()) },
      h('span', { class: 'row-ic' }, icon('copy', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'مكرر؟ ادمج الحبة والكرتونة'), h('span', { class: 'row-sub' }, 'أُدخلت الكرتونة صنفًا والحبة صنفًا آخر')), icon('chevron', 20))) : null;
  const advToggle = h('button', { class: 'adv-toggle', type: 'button', onclick: () => { adv.hidden = !adv.hidden; advToggle.classList.toggle('open', !adv.hidden); } },
    icon('sliders', 20), h('span', null, 'خيارات إضافية'), h('small', null, [f.units ? 'الوحدة والعبوات' : null, 'التصنيف', f.expiry ? 'الصلاحية' : null, 'التنبيه'].filter(Boolean).join('، ')), icon('chevron', 18));
  if (hasAdvanced) advToggle.classList.add('open');

  // ---------- الرسم ----------
  const form = h('form', { class: 'page product-form', onsubmit: save });
  el.append(
    header(editing ? 'تعديل الصنف' : 'صنف جديد', { back: true, actions: editing ? [iconButton('trash', 'حذف الصنف', remove)] : [] }),
    form);
  form.append(...[
      f.images ? section(null, imgRow) : null,
      parent ? h('button', { class: 'beta-banner helper-banner', type: 'button', onclick: () => navigate(`/products/edit?id=${parent.id}`) }, icon('tag', 24),
        h('span', { class: 'row-main' }, h('strong', null, `${variantLabel(editing.variant)} من «${parent.name}»`), h('span', null, 'الاسم والتصنيف من الموديل — افتحه لبقية المقاسات')), icon('chevron', 20)) : null,
      field('اسم الصنف', name, null), errorEl('name'), catalogHint,
      h('div', { class: 'field' }, barcodeLabel,
        h('div', { class: 'input-row' }, barcode,
          iconButton('scan', 'امسح الباركود', async () => { const c = await scanOnce(); if (c) { barcode.value = c; suggestName(c); } }),
        ),
        errorEl('barcode'),
        h('button', { class: 'link-btn', type: 'button', onclick: async () => { barcode.value = await app.products.nextInternalBarcode(); } }, 'لا باركود له؟ ولّد باركودًا داخليًا'),
        extraBox,
      ),
      canModel && !(editing && isModel(editing)) ? h('div', { class: 'list' }, switchRow({ title: 'له مقاسات أو ألوان', sub: 'ملابس وأحذية: كمية وباركود لكل مقاس ولون', checked: false, onchange: setModel })) : null,
      variants ? variants.el : null, errorEl('variants'),
      h('div', { class: 'field price-for no-model' }, h('span', { class: 'field-label' }, 'السعر الذي ستكتبه لـ'), modeChips),
      f.units ? h('div', { class: 'list no-model' }, splitBox) : null,
      packBox,
      h('div', { class: 'grid-2' },
        h('div', null, h('label', { class: 'field' }, sellLabel, sell), errorEl('sell_price')),
        app.can('see_cost') ? h('div', null, h('label', { class: 'field' }, costLabel, cost), errorEl('cost_price')) : null,
      ),
      margin,
      wsOn ? h('div', null, h('label', { class: 'field' }, wholeLabel, whole), errorEl('wholesale_price'),
        h('div', { class: 'field-hint' }, 'فاتورة الجملة تبيعه بهذا السعر. فارغ = بسعر المفرق')) : null,
      h('div', { class: 'qty-pair no-model' }, h('div', null, h('label', { class: 'field' }, qtyLabel, qty), errorEl('qty')), looseField),
      f.expiry && editing && !isModel(editing) ? lotsBox(editing) : null,
      pieceHint,
      f.serials ? h('div', null, h('div', { class: 'list' }, switchRow({ title: 'رقم خاص لكل جهاز (IMEI أو S/N)', sub: 'للجوالات والأجهزة: تعرف كل جهاز لمن بِيع ومتى', checked: trackSerial, onchange: (v) => { trackSerial = v; warrantyField.hidden = !v; } })),
        warrantyField,
        editing && editing.track_serial ? button('أرقام الأجهزة الموجودة', { kind: 'outline', block: true, icon: 'phone', onclick: () => navigate(`/serials?product=${editing.id}`) }) : null) : null,
      linkBox,
      advToggle,
      adv,
      h('div', { class: 'sticky-save' }, button(editing ? 'حفظ التعديل' : 'حفظ الصنف', { type: 'submit', block: true, size: 'lg', icon: 'check' })),
  ].filter(Boolean));
  if (variants) { variants.el.hidden = !modelOn; form.classList.toggle('is-model', modelOn); }
  // صنف سعّره التاجر بالكرتونة: يُفتح كما أدخله (سعر الكرتونة، وكم كرتونة وكم قطعة)، لا بسعر القطعة 3.33 وكمية 22
  if (editing) {
    const pk0 = mainPack(p.units);
    if (pk0 && Number.isSafeInteger(pk0.sell_price) && unitId === 'piece') {
      const known = PACK_MODES.find((m) => m.id === pk0.name);
      mode = known ? known.id : 'other';
      if (!known) otherName.value = pk0.name;
      countIn.value = qtyValue(pk0.factor);
      sell.value = moneyText(pk0.sell_price, currency);
      pieceSell.value = moneyText(ownPiecePrice(p.sell_price, pk0), currency); // سعر خاص للقطعة: ظاهر، ولا يُعاد حسابه
      whole.value = pk0.wholesale_price ? moneyText(pk0.wholesale_price, currency) : p.wholesale_price ? moneyText(lineAmount(p.wholesale_price, pk0.factor), currency) : '';
      cost.value = p.cost_price ? moneyText(divRound(packCost(fineCost(p.cost_price, p.cost_milli), pk0.factor), COST_SCALE), currency) : '';
      initialPackCost = cost.value;
      const sp = splitByPack(Math.max(0, p.qty || 0), pk0.factor);
      qty.value = String(sp.packs);
      loose.value = sp.rest ? qtyValue(sp.rest) : '';
    }
  }
  paintUnits();
  paintCats();
  paintPacks();
  paintMode();
  if (f.images) paintImages();
  if (!editing && p.barcode) suggestName(p.barcode);
  if (!editing) setTimeout(() => (p.name ? sell : name).focus(), 80);
}

function currencyPicker(get, set) {
  const chips = h('div', { class: 'chips' });
  const baseCode = app.shop?.base_currency || 'ILS';
  const start = get();
  // الأساسية وعملات المحل المفعّلة (والعملة الحالية للصنف وإن أُخفيت)
  const options = () => [CURRENCIES[baseCode], ...shopCurrencies(app.shop?.settings, baseCode).all.filter((c) => !c.off || c.code === start)].filter(Boolean);
  const paint = () => fill(chips, ...options().map((c) => h('button', { class: `chip ${get() === c.code ? 'on' : ''}`, type: 'button', onclick: () => { set(c.code); paint(); } }, `${c.name} ${c.symbol}`)));
  paint();
  return h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'عملة السعر'), chips);
}

/** سعر جملة كُتب للعبوة: يُحفظ للعبوة كما هو، وللقطعة حصتها (سعر العبوة ÷ عدد القطع). */
function packWholesale(packs, name, count, value) {
  return {
    packs: packs.map((pk) => (pk.name.trim() === name.trim() ? { ...pk, wholesale_price: value } : pk)),
    piece: value === null ? null : Math.round((value * QTY_SCALE) / count),
  };
}

function stripDerived(p) {
  const { qty, avg_cost, avg_fine, units, images, kids, parent, ...rest } = p;
  return rest;
}
