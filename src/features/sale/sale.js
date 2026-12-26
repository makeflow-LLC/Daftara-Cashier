// شاشة البيع: الكاميرا في الأعلى والسلة تحتها، بحث بالاسم، أزرار الأصناف السريعة، خصم السطر والفاتورة،
// مؤشر الربح (لصاحب المحل)، تعليق السلة لخدمة زبون آخر، والدفع. السلة تُحفظ لحظيًا: لو انطفأ الجوال تعود.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, iconButton, money, emptyState, input, button, field, switchRow } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { isGift, couponProblem, couponDiscount, couponValue } from '../../domain/gifts.js';
import { codeSheet } from '../offers/gifts.js';
import { startInlineScanner } from '../../ui/scanner.js';
import { listenKeyScanner, isDesktop } from '../../ui/keyscan.js';
import { pageShortcuts, kbd } from '../../ui/shortcuts.js';
import { makeLine, makeCustomLine, addLine, lineTotal, cartTotals, cartFromInvoice, weighedLine, fractionOf, cleanMemo, cleanLineNote, MEMO_MAX, LINE_NOTE_MAX } from '../../domain/cart.js';
import { uuid } from '../../core/ids.js';
import { trackSeen, removedFrom } from '../../domain/removed.js';
import { applyOffers, localDay } from '../../domain/offers.js';
import { normalizeBarcode, salesRank } from '../../domain/product.js';
import { formatQty, qtyValue, parseQty, lineAmount, unit as unitOf, QTY_SCALE } from '../../domain/units.js';
import { parseMoney, formatMoney, CURRENCIES, productInBase } from '../../domain/currency.js';
import { formatDecimal, parseDecimal } from '../../domain/money.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { productThumb } from '../products/thumb.js';
import { taxConfig } from '../../domain/tax.js';
import { openPay } from './pay.js';
import { openManual } from './manual.js';
import { productMenu } from '../products/menu.js';
import { pickVariant } from '../products/variants.js';
import { isModel, foldFamilies, searchFamilies, familyText } from '../../domain/variants.js';
import { dayText } from '../../domain/lots.js';
import { withPrice } from '../products/first-price.js';
import { needsPrice } from '../../domain/starter.js';
import { onLongPress } from '../../ui/longpress.js';
import { costBook, bookCost, typedEntry, withItemCost, cartProfit } from '../../domain/costing.js';
import { costInput } from './cost.js';
import { savePrices } from '../products/costs.js';
import { rememberManual, cleanManualName } from '../../domain/manual.js';
import { showReceipt, afterSale } from './receipt.js';
import { customerDisplay } from '../../core/display.js';
import { liveWeight } from './live-weight.js';
import { unknownBarcode } from '../products/link.js';
import { printer } from '../../core/printer.js';
import { readPrefs } from '../settings/settings.js';
import { wholesaleOf, wholesaleSaving, isWholesaleCustomer } from '../../domain/wholesale.js';
import { priceLines, specialFor } from '../../domain/custprices.js';
import { creditGate } from '../customers/limit.js';
import { todaySummary } from '../../core/queries.js';
import { saleNote } from '../../domain/pulse.js';
import { saveQuoteSheet, showQuoteCard } from '../quotes/quotes.js';
import { pickUnit } from '../serials/ui.js';
import { serialLine, normalizeSerial } from '../../domain/serials.js';
import { redeemPlan, maxRedeem, pointsValue, pointsText } from '../../domain/loyalty.js';

const PREF = 'cashier-sale-camera';

export function renderSale(el, params = {}) {
  const t0 = performance.now();
  const base = app.shop?.base_currency || 'ILS';
  // الربح خاص بصاحب المحل: لا يظهر في شاشة البيع إلا إن فعّله من الإعدادات (الزبون قد يرى الشاشة)
  const showProfit = app.can('see_profit') && readPrefs().saleProfit === true;
  // الضريبة (الإعدادات ← الضريبة): شاملة في السعر أو تُضاف فوق الإجمالي. null = المحل لا يعمل بها
  const tax = taxConfig(app.shop?.settings);
  // exchange: تبديل — { amount, number } رصيد مرتجع يُخصم مما يدفعه الزبون في هذه الفاتورة
  // name: اسم زبون عابر يُكتب على الفاتورة (بلا حساب). edit: فاتورة تُعدَّل { id, number, total, prior, credit, customerId }
  // raff: طلب من متجر رفّ يُباع الآن { id, number } — بعد الحفظ يُغلق الطلب في المتجر برقم الفاتورة
  // tier: 'wholesale' = فاتورة جملة (كل صنف بسعر جملته إن كان له). tierAuto: حوّلها اختيار زبون جملة (فتعود مفرقًا بإزالته)
  // due: موعد سداد الآجل — undefined = حسب مدة الزبون، null = بلا موعد، أو 'YYYY-MM-DD' (domain/terms.js)
  // seen: أعلى كمية وصل إليها كل صنف في هذه السلة، ليُكتب ما أُزيل قبل الدفع (domain/removed.js)
  const empty = () => ({ due: undefined, seen: null, lines: [], discount: null, customer: null, exchange: null, name: null, contact: null, memo: null, edit: null, raff: null, order: null, quote: null, tier: null, tierAuto: false, points: 0, pointsFor: null });
  let cart = empty();
  let paidShown = false;        // شاشة الزبون تعرض «الباقي لك» لآخر بيع
  const fromSaved = (c) => ({ ...empty(), due: c.due, seen: c.seen || null, lines: c.lines || [], discount: c.discount || null, customer: c.customer || null, exchange: c.exchange || null, name: c.name || null, contact: c.contact || null, memo: c.memo || null, edit: c.edit || null, raff: c.raff || null, order: c.order || null, quote: c.quote || null, tier: c.tier === 'wholesale' ? 'wholesale' : null, tierAuto: !!c.tierAuto , points: c.points || 0, pointsFor: c.pointsFor || null });
  // سعر الجملة (الإعدادات ← الميزات): الفاتورة تتحول جملة بضغطة (لمن يعطي خصمًا) أو باختيار زبون جملة
  const wholesaleOn = app.feature('wholesale');
  // أرقام الأجهزة (IMEI): الصنف المعلَّم «رقم لكل جهاز» يُسأل عنه أي جهاز يُباع، ومسح الرقم نفسه يضيف الجهاز
  const serialsOn = app.feature('serials');
  const tracked = (id) => serialsOn && !!byId.get(id)?.track_serial;
  const takenSerials = () => new Set(cart.lines.flatMap((l) => (l.serial ? [l.serial.n, l.serial.n2].filter(Boolean) : [])));
  // كاميرا الورقة وكاميرا البيع لا تعملان معًا
  const sheetCam = { off: async () => { if (scanner) { await scanner.stop(); scanner = null; } }, on: () => { if (cameraOn && el.isConnected) startCam(); } };
  let products = null;          // كما تُعرض (الموديل سطر وتحته kids). تُحمَّل بعد الرسم (لا تؤخر فتح الشاشة)
  let flat = [];                // ما يُباع فعلًا: كل مقاس صنف
  let expiry = new Map();       // تواريخ الصلاحية: Map(product_id → ملخص دفعاته في المحل)
  const warned = new Set();
  let byId = new Map();         // للعروض على التصنيفات
  let scanner = null;
  let cameraOn = readPref();

  // ---------- العناصر ----------
  const scanBox = h('div', { class: 'scan-box sale-cam' }, h('span', { class: 'scan-laser' }));
  const camStatus = h('div', { class: 'cam-status' });
  const search = input({ type: 'search', placeholder: 'ابحث عن صنف', 'aria-label': 'ابحث بالاسم أو اكتب الباركود', enterkeyhint: 'search', autocomplete: 'off' });
  const results = h('div', { class: 'search-results', hidden: true });
  const quick = h('div', { class: 'quick-grid' });
  const quickCats = h('div', { class: 'chips quick-cats', hidden: true });
  const quickWrap = h('div', { class: 'quick-wrap' }, quickCats, quick);
  let quickCat = null;          // تصنيف أزرار البيع السريع المختار (الشاشة العريضة)
  const custEl = h('div', { class: 'sale-cust' });
  const cartEl = h('div', { class: 'cart' });
  const totalEl = h('div', { class: 'paybar-total' });
  // أزرار بأيقونة واسم ظاهر: لا تخمين
  const labeled = (ic, short, aria, fn, cls = '', key = null) => h('button', { class: `lbl-btn ${cls}`.trim(), type: 'button', 'aria-label': aria, onclick: fn }, icon(ic, 22), h('span', null, short), key ? kbd(key) : null);
  const heldBtn = labeled('cart', 'معلّقة', 'السلال المعلّقة', openHeld, '', 'F9');
  const camBtn = labeled('scan', 'الكاميرا', 'الكاميرا', toggleCamera);
  const payLabel = h('span', null, 'ادفع');
  const payBtn = h('button', { class: 'btn btn-primary btn-lg paybtn', type: 'button', onclick: pay }, icon('check', 22), payLabel, kbd('F10'));
  // البيع المباشر (الإعدادات ← الميزات): «نقدًا» يحفظ الفاتورة بالمبلغ كاملًا فورًا، بلا نافذة دفع ولا فاتورة تُغلق
  const direct = app.feature('directSale');
  const cashBtn = h('button', { class: 'btn btn-outline btn-lg cashbtn', type: 'button', 'aria-label': 'بيع نقدًا مباشرة', onclick: directCash }, icon('cash', 22), h('span', null, 'نقدًا'), kbd('F5'));
  cashBtn.hidden = !direct;
  const lastEl = h('div', { class: 'sale-last' });
  // فاتورة يدوية: تُكتب سطرًا سطرًا بلا باركود (features/sale/manual.js)
  const manualBtn = h('button', { class: 'manual-btn', type: 'button', 'aria-label': 'فاتورة يدوية: اكتب الأصناف بيدك', onclick: () => openManualSheet() }, icon('edit', 20), h('span', null, 'يدوي'), kbd('Ctrl+M'));

  el.append(h('div', { class: 'sale' },
    header('بيع', { back: true, actions: [camBtn, heldBtn, app.can('returns') ? labeled('undo', 'مرتجع', 'مرتجع', () => navigate('/sale/returns')) : null].filter(Boolean) }),
    scanBox, camStatus,
    h('div', { class: 'sale-search' }, h('div', { class: 'sale-search-line' }, h('div', { class: 'search-row' }, icon('search', 20), search), manualBtn), results),
    quickWrap, custEl, lastEl, cartEl,
    h('div', { class: 'paybar paybar-2' },
      h('div', { class: 'paybar-tools' },
        // مبلغ حر = سعر يكتبه البائع: لمن يملك صلاحية «يعطي خصمًا ويغيّر السعر» (وصاحب المحل والمحل بلا موظفين)
        app.can('discount') ? labeled('coins', 'مبلغ', 'مبلغ بلا صنف', openCustom, 'pill', 'F7') : null,
        app.can('discount') ? labeled('tag', 'خصم', 'خصم على الفاتورة', openDiscount, 'pill', 'F4')
          : labeled('tag', 'قسيمة', 'قسيمة أو بطاقة هدية', openCode, 'pill'),
        labeled('user', 'زبون', 'الزبون', chooseCustomer, 'pill', 'F6'),
        labeled('clipboard', 'علّق', 'علّق السلة', holdCart, 'pill', 'F8')),
      h('div', { class: 'paybar-main' }, totalEl, cashBtn, payBtn)),
  ));

  // ---------- السلة ----------
  let saveTimer = null;
  // ما أُزيل قبل الدفع يُكتب مع الفاتورة. سلة أُفرغت كلها بلا بيع: يُكتب بعد مهلة «تراجع»، أو حين يبدأ زبون جديد
  let emptied = null, emptiedTimer = null;
  function trackCart() {
    if (cart.edit) { cart.seen = null; return; } // تعديل فاتورة له سطره في السجل
    if (cart.lines.length) {
      if (emptied) flushEmptied();
      cart.seen = trackSeen(cart.seen, cart.lines);
    } else if (cart.seen) {
      emptied = cart.seen;
      cart.seen = null;
      app.meta.set('cart:emptied', emptied).catch(() => {});
      clearTimeout(emptiedTimer);
      emptiedTimer = setTimeout(flushEmptied, 7000);
    }
  }
  function flushEmptied() {
    clearTimeout(emptiedTimer);
    const was = emptied;
    emptied = null;
    if (was) app.sales.logRemoved(removedFrom(was, [])).then(() => app.meta.set('cart:emptied', null)).catch(() => {});
  }
  function changed() {
    trackCart();
    paint();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => app.sales.saveCurrent(serialize()), 300);
  }
  function serialize() {
    return { due: cart.due, seen: cart.seen || null, lines: cart.lines, discount: cart.discount, exchange: cart.exchange || null, name: cart.name || null, contact: cart.contact || null, memo: cart.memo || null, edit: cart.edit || null, raff: cart.raff || null, order: cart.order || null, quote: cart.quote || null, tier: cart.tier, tierAuto: cart.tierAuto, points: cart.points || 0, pointsFor: cart.pointsFor || null, customer: cart.customer ? { id: cart.customer.id, name: cart.customer.name, phone: cart.customer.phone } : null };
  }

  // نقاط الولاء: رصيد زبون السلة يُقرأ حين يُختار، والنقاط المصروفة (cart.points) تدخل خصمًا على الفاتورة
  let pts = { id: null, balance: 0, loading: false };
  function syncPoints() {
    const id = cart.customer ? cart.customer.id : null;
    if (cart.points && cart.pointsFor !== id) { cart.points = 0; cart.pointsFor = null; }
    if (!id || !app.loyalty.rules()) { pts = { id: null, balance: 0, loading: false }; return; }
    if (pts.id === id) return;
    pts = { id, balance: 0, loading: true };
    app.loyalty.balance(id).then((b) => { if (pts.id === id) { pts = { id, balance: b, loading: false }; paint(); } }).catch(() => {});
  }
  // تعديل فاتورة صُرفت عليها نقاط: نقاطها ترجع لرصيده عند الحفظ، فتُحسب له من الآن
  const pointsAvail = () => pts.balance + (cart.edit && cart.customer && cart.edit.customerId === cart.customer.id ? cart.edit.points || 0 : 0);
  /** السلة بعد صرف النقاط: { totals, discount, points, value } (domain/loyalty.js). */
  function plan(pr) {
    const rules = app.loyalty.rules();
    const want = rules && cart.customer && cart.points > 0 && cart.pointsFor === cart.customer.id ? (pts.loading ? cart.points : Math.min(cart.points, pointsAvail())) : 0;
    return redeemPlan(pr.lines, cart.discount, want, rules, tax);
  }
  function pointsChip(pl) {
    const rules = app.loyalty.rules();
    if (!rules || !cart.customer || cart.customer.gift || pts.loading || pts.id !== cart.customer.id) return null;
    if (pl.points > 0) {
      return h('div', { class: 'cust-chip points-chip' }, icon('star', 16),
        h('span', null, 'نقاط: ', num(pointsText(pl.points)), ' = خصم ', money(pl.value)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'لا تصرف النقاط', onclick: () => { cart.points = 0; cart.pointsFor = null; changed(); } }, icon('x', 16)));
    }
    const have = pointsAvail();
    if (have <= 0) return null;
    const mx = maxRedeem(have, pl.totals.subtotal - pl.totals.discount, rules);
    if (mx <= 0) return h('div', { class: 'cust-chip points-chip muted' }, icon('star', 16), h('span', null, 'له ', num(pointsText(have)), have < rules.min ? [' — يصرفها حين تصل ', num(pointsText(rules.min))] : null));
    return h('button', { class: 'chip chip-ghost points-btn', type: 'button', onclick: () => openPoints(mx, have) }, icon('star', 16),
      h('span', null, 'له ', num(pointsText(have)), ' — اصرفها (', num(formatMoney(pointsValue(mx, rules), base)), ')'));
  }
  function openPoints(mx, have) {
    const rules = app.loyalty.rules();
    const v = input({ dir: 'ltr', inputmode: 'numeric', class: 'input input-xl', value: String(mx) });
    const worth = h('div', { class: 'pay-change ok' });
    const read = () => (/^[0-9]+$/.test(v.value.trim()) ? Number(v.value.trim()) : null);
    const paintWorth = () => {
      const n = read();
      const ok = n !== null && n > 0 && n <= mx;
      worth.className = `pay-change ${ok ? 'ok' : 'bad'}`;
      fill(worth, ...(ok ? [h('span', null, 'خصم على هذه الفاتورة'), money(pointsValue(n, rules))] : [h('span', null, n !== null && n > mx ? `أكثر ما يُصرف هنا ${pointsText(mx)}` : 'اكتب عدد النقاط')]));
    };
    v.addEventListener('input', paintWorth);
    paintWorth();
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const n = read();
        if (n === null || n <= 0 || n > mx) { feedback.error(); v.focus(); return; }
        cart.points = n; cart.pointsFor = cart.customer.id;
        close(); changed(); feedback.ok();
      },
    },
      h('p', { class: 'muted' }, 'رصيد ', cart.customer.name, ': ', num(pointsText(have)), ' = ', num(formatMoney(pointsValue(have, rules), base))),
      field('كم نقطة يصرف الآن؟', v),
      worth,
      button('اصرف النقاط', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ), { title: 'صرف نقاط الزبون' });
    setTimeout(() => { v.focus(); v.select(); }, 150);
  }

  // العروض تُحسب من جديد مع كل تغيير: السطور كما في السلة + خصم العرض (domain/offers.js)
  function priced() {
    return applyOffers(cart.lines, app.shop?.settings?.offers, { today: localDay(), categoryOf: (id) => byId.get(id)?.category_id || null, parentOf: (id) => byId.get(id)?.parent_id || null, currency: base });
  }

  function paint() {
    syncPoints();
    const pr = priced();
    const pl = plan(pr);
    const t = pl.totals;
    const gain = showProfit ? cartProfit(pr.lines, t, { products: byId, book: costBook(app.shop?.settings) }) : null;
    if (!cart.lines.length) {
      fill(cartEl, emptyState('cart', 'السلة فارغة', cameraOn ? 'امسح باركود الصنف بالكاميرا أو ابحث باسمه.' : 'ابحث باسم الصنف أو اكتب الباركود.',
        button('اكتب الفاتورة بيدك', { kind: 'outline', icon: 'edit', onclick: () => openManualSheet() })));
    } else {
      fill(cartEl, h('div', { class: 'list cart-list' }, ...pr.lines.map((l, i) => lineRow(l, i))));
    }
    fill(custEl,
      // تعديل فاتورة: شريط ظاهر حتى تُحفظ — والخروج منه بضغطة يُبقي الفاتورة كما كانت
      cart.edit ? h('div', { class: 'cust-chip edit-chip' }, icon('edit', 16),
        h('span', null, 'تعديل الفاتورة ', num(cart.edit.number), ' — كانت ', money(cart.edit.total)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إلغاء التعديل', onclick: () => { cart = empty(); changed(); toast('أُلغي التعديل — الفاتورة كما كانت', { kind: 'info', ms: 3500 }); } }, icon('x', 16))) : null,
      // طلب من متجر رفّ: شريط ظاهر حتى يُدفع — إزالته تُبقي الطلب في «طلبات المتجر»
      cart.raff ? h('div', { class: 'cust-chip raff-chip' }, icon('store', 16), h('span', null, 'طلب رفّ ', num(String(cart.raff.number))),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'فصل الطلب عن السلة', onclick: () => { cart.raff = null; changed(); toast('فُصل الطلب عن السلة — يبقى في «طلبات المتجر»', { kind: 'info', ms: 3500 }); } }, icon('x', 16))) : null,
      // تسليم طلبية من دفتر الطلبيات: شريط ظاهر حتى تُدفع — إزالته تُبقي الطلبية جارية في الدفتر
      cart.order ? h('div', { class: 'cust-chip raff-chip' }, icon('clipboard', 16), h('span', null, 'تسليم طلبية ', num(String(cart.order.number))),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'فصل الطلبية عن السلة', onclick: () => { cart.order = null; changed(); toast('فُصلت الطلبية عن السلة — تبقى جارية في دفتر الطلبيات', { kind: 'info', ms: 3500 }); } }, icon('x', 16))) : null,
      cart.customer ? h('div', { class: 'cust-chip' }, icon('user', 16), h('span', null, cart.customer.name),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إزالة الزبون', onclick: () => { cart.customer = null; customerDiscount(); changed(); customerPrices(); } }, icon('x', 16))) : null,
      !cart.customer && cart.name ? h('div', { class: 'cust-chip' }, icon('edit', 16), h('span', null, 'على الفاتورة: ', cart.name),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إزالة الاسم', onclick: () => { cart.name = null; changed(); } }, icon('x', 16))) : null,
      // فاتورة توصيل (سلة معلّقة أو فاتورة تُعدَّل): الجوال والعنوان ظاهران قبل الدفع
      cart.contact && (cart.contact.phone || cart.contact.address) ? h('div', { class: 'cust-chip' }, icon('truck', 16),
        h('span', null, cart.contact.address ? 'توصيل: ' : 'جواله: ', cart.contact.phone ? num(cart.contact.phone) : null, cart.contact.phone && cart.contact.address ? ' — ' : null, cart.contact.address || null),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إزالة الجوال والعنوان', onclick: () => { cart.contact = null; changed(); } }, icon('x', 16))) : null,
      // تبديل: رصيد المرتجع ظاهر حتى تُدفع الفاتورة (الإلغاء = رُدّ له المبلغ نقدًا كما في فاتورة المرتجع)
      cart.exchange ? h('div', { class: 'cust-chip exchange-chip' }, icon('swap', 16),
        h('span', null, 'تبديل: للزبون ', money(cart.exchange.amount), cart.exchange.number ? [' من المرتجع ', num(cart.exchange.number)] : null),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إلغاء التبديل', onclick: () => { cart.exchange = null; changed(); toast('أُلغي التبديل — رُدّ للزبون مبلغ المرتجع نقدًا', { kind: 'info', ms: 4000 }); } }, icon('x', 16))) : null,
      // المندوب يبيع من سيارته لا من المحل
      app.place ? h('div', { class: 'cust-chip place-chip' }, icon('truck', 16), h('span', null, 'من بضاعة ', app.place.name)) : null,
      cart.discount?.coupon ? h('div', { class: 'cust-chip' }, icon('tag', 16), h('span', null, 'قسيمة ', num(cart.discount.coupon)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إزالة القسيمة', onclick: () => { cart.discount = null; customerDiscount(); changed(); } }, icon('x', 16))) : null,
      buyerChip(),
      h('div', { class: 'sale-offers' }, tierChip(), pointsChip(pl), quoteChip(t), memoChip()));
    fill(totalEl,
      h('div', { class: 'pt-main' }, money(t.total)),
      h('div', { class: 'pt-sub' },
        h('span', null, `${t.count} صنف`),
        t.discount ? h('span', null, ' · خصم ', num(formatMoney(t.discount, base))) : null,
        t.tax ? h('span', null, tax.inclusive ? ' · منها ضريبة ' : ' · + ضريبة ', num(formatMoney(t.tax, base))) : null,
        pr.saved ? h('span', { class: 'pt-saved' }, ' · العروض وفّرت ', num(formatMoney(pr.saved, base))) : null,
        gain && t.count ? h('span', { class: `pt-profit ${gain.profit < 0 ? 'neg' : ''}` }, ' · ربح ', num(formatMoney(gain.profit, base)), gain.unknown ? [' · بلا تكلفة ', num(formatMoney(gain.unknown, base))] : null) : null,
      ));
    payBtn.disabled = !cart.lines.length;
    // شاشة الزبون: أصنافه ومجموعه فقط. السلة فرغت بعد الدفع ← تبقى شاشة «الباقي لك» حتى أول صنف جديد
    if (cart.lines.length) customerDisplay.show({ kind: 'cart', total: t.total, discount: t.discount + (pr.saved || 0), lines: pr.lines.map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, unit_price: l.unit_price, total: lineTotal(l) })) });
    else if (!paidShown) customerDisplay.show({ kind: 'idle' });
    if (cart.lines.length) paidShown = false;
    payLabel.textContent = cart.edit ? 'احفظ التعديل' : 'ادفع';
  }

  // فاتورة الجملة: شريط ظاهر بما وفّره الزبون، و× يعيدها مفرقًا. وفاتورة مفرق فيها صنف له سعر جملة: زر يحوّلها
  // عرض سعر (الإعدادات ← الميزات): السلة تُحفظ عرضًا للزبون، والعرض المفتوح في السلة يُحفظ تعديله أو يصير فاتورة بالدفع
  const quotesOn = app.feature('quotes') && app.can('sell');
  function quoteChip(t) {
    if (cart.quote) {
      return h('div', { class: 'cust-chip raff-chip' }, icon('receipt', 16), h('span', null, 'عرض سعر ', num(String(cart.quote.number)), ' — ادفع لتحويله فاتورة'),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'احفظ تعديل العرض', title: 'احفظ تعديل العرض', onclick: () => saveQuote(t) }, icon('check', 16)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'فصل العرض عن السلة', onclick: () => { cart.quote = null; changed(); toast('فُصل العرض عن السلة — يبقى مفتوحًا في عروض الأسعار', { kind: 'info', ms: 3500 }); } }, icon('x', 16)));
    }
    if (!quotesOn || !cart.lines.length || cart.edit || cart.order || cart.exchange || cart.raff) return null;
    return h('button', { class: 'cust-chip tier-off', type: 'button', onclick: () => saveQuote(t) }, icon('receipt', 16), h('span', null, 'احفظها عرض سعر'));
  }

  /** «احفظها عرض سعر»: السلة كما هي (بأسعارها بعد العروض) ← عرض برقم ومدة، ثم ورقته للزبون. السلة تُفرَّغ. */
  async function saveQuote() {
    const pr = priced();
    const t = cartTotals(pr.lines, cart.discount, 0, tax);
    if (!t.count) return;
    const q = await saveQuoteSheet({ ...cart, lines: pr.lines }, t);
    if (!q) return;
    const edited = !!cart.quote;
    cart = empty();
    changed();
    toast(edited ? `حُفظ تعديل العرض ${q.number}` : `حُفظ عرض السعر ${q.number} — تجده في «عروض الأسعار»`, { kind: 'ok', ms: 4000 });
    showQuoteCard(q, { title: null });
  }

  // ملاحظة على الفاتورة كلها: زر صغير فوق السلة، وبعد كتابتها شريط بنصها (ضغطة تعدّلها)
  function memoChip() {
    if (cart.memo) {
      return h('div', { class: 'cust-chip memo-chip' }, icon('edit', 16),
        h('button', { class: 'memo-text', type: 'button', 'aria-label': 'عدّل ملاحظة الفاتورة', onclick: openMemo }, 'ملاحظة: ', cart.memo),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إزالة الملاحظة', onclick: () => { cart.memo = null; changed(); } }, icon('x', 16)));
    }
    if (!cart.lines.length) return null;
    return h('button', { class: 'cust-chip tier-off', type: 'button', onclick: openMemo }, icon('edit', 16), h('span', null, 'ملاحظة على الفاتورة'));
  }
  function openMemo() {
    const v = input({ value: cart.memo || '', maxlength: MEMO_MAX, placeholder: 'مثال: التسليم الخميس، الضمان سنة', autocomplete: 'off', enterkeyhint: 'done' });
    openSheet((close) => h('form', { onsubmit: (e) => { e.preventDefault(); cart.memo = cleanMemo(v.value); close(); changed(); } },
      field('الملاحظة', v, 'تظهر أسفل الفاتورة ويراها الزبون. لملاحظة على صنف واحد اضغط على سطره في السلة.'),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ), { title: 'ملاحظة على الفاتورة' });
    setTimeout(() => v.focus(), 150);
  }

  function tierChip() {
    if (cart.tier === 'wholesale') {
      const saved = wholesaleSaving(cart.lines);
      return h('div', { class: 'cust-chip tier-chip' }, icon('box', 16),
        h('span', null, 'فاتورة جملة', saved ? [' — وفّر ', num(formatMoney(saved, base))] : null),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'رجوع لسعر المفرق', onclick: () => { setTier(null); toast('عادت الفاتورة بسعر المفرق', { kind: 'info', ms: 2500 }); } }, icon('x', 16)));
    }
    if (!wholesaleOn || !app.can('discount') || cart.edit || !cart.lines.some((l) => l.prices && Number.isSafeInteger(l.prices.wholesale) && !String(l.key).endsWith(':custom'))) return null;
    return h('button', { class: 'cust-chip tier-off', type: 'button', onclick: () => { setTier('wholesale'); feedback.tap(); } }, icon('box', 16), h('span', null, 'بِع بسعر الجملة'));
  }

  /** يحوّل الفاتورة جملة أو مفرقًا: سطور الأصناف تأخذ السعر المقابل (ما غيّر البائع سعره يبقى). */
  function setTier(tier, auto = false) {
    cart.tier = tier === 'wholesale' ? 'wholesale' : null;
    cart.tierAuto = !!(cart.tier && auto);
    cart.lines = priceLines(cart.lines, priceEnv());
    changed();
    paintQuick();
  }

  // أسعار الزبون الخاصة (من صفحته): تُقرأ حين يُختار، وتُطبَّق على ما في السلة وما يُضاف بعده (domain/custprices.js)
  let specials = { id: null, map: null };
  const priceEnv = () => ({ map: specials.map, tier: cart.tier || 'retail', base, rates: app.shop?.settings?.rates || {} });
  async function loadSpecials(fresh = false) {
    const id = cart.customer ? cart.customer.id : null;
    if (specials.id === id && !fresh) return;
    const map = id ? await app.custPrices.mapOf(id) : null;
    if ((cart.customer ? cart.customer.id : null) === id) specials = { id, map: map && map.size ? map : null };
  }
  /** سطر جديد بسعر زبون السلة. */
  async function atPrice(line) { await loadSpecials(); return priceLines([line], priceEnv())[0]; }
  /** تغيّر زبون السلة: أسعاره الخاصة ونوع فاتورته. */
  async function customerPrices() {
    await loadSpecials();
    const next = priceLines(cart.lines, priceEnv());
    if (next !== cart.lines) { cart.lines = next; changed(); }
    paintQuick();
    customerTier();
  }

  // زبون الجملة (من بطاقته): اختياره يحوّل الفاتورة جملة، وإزالته تعيدها مفرقًا إن كان هو من حوّلها
  function customerTier() {
    if (!wholesaleOn) return;
    const w = !!cart.customer && isWholesaleCustomer(app.shop?.settings, cart.customer.id);
    if (w && cart.tier !== 'wholesale') setTier('wholesale', true);
    else if (!w && cart.tier === 'wholesale' && cart.tierAuto) setTier(null);
  }

  /** السعر الظاهر في البحث والأزرار: سعر الجملة في فاتورة الجملة إن كان للصنف سعر جملة. */
  function shownPrice(p, pack = null) {
    const w = cart.tier === 'wholesale' ? wholesaleOf(p, pack) : null;
    const normal = w !== null ? w : pack ? pack.sell_price : p.sell_price;
    // السعر الخاص بعملة الصنف نفسها كما تُعرض هنا (وإلا يبقى السعر العادي ظاهرًا، والسلة تحسبه)
    const s = specialFor(specials.map, { product_id: p.id, unit_id: pack ? pack.id : null, factor: pack ? pack.factor : QTY_SCALE }, normal, { base: p.currency || base });
    return s !== null ? s : normal;
  }

  /** السعر على زر البيع وفي نتائج البحث؛ وصنف لم يُكتب سعره بعد يقول ذلك بدل «0.00». */
  const priceTag = (p) => (p.kids && p.sell_min !== p.sell_max ? h('span', null, 'من ', money(p.sell_min, p.currency)) : needsPrice(p) && !shownPrice(p) ? h('span', { class: 'muted small' }, 'اكتب سعره') : money(shownPrice(p), p.currency));

  function lineRow(l, i) {
    const measured = unitOf(l.unit).measured && !l.unit_id;
    // ضغطة على السطر تعدّل كميته وسعره، وضغط مطوّل يفتح قائمته: إزالة من السلة، وتعديل الصنف نفسه أو حذفه
    const menu = () => productMenu(l.product_id, { onChanged: loadProducts, extra: [
      { icon: 'edit', title: 'عدّل السطر', sub: 'الكمية والسعر والخصم والملاحظة في هذه الفاتورة فقط', run: () => editLine(i) },
      { icon: 'x', title: 'أزل من السلة', sub: 'يخرج من هذه الفاتورة فقط', run: () => removeLine(i) },
    ] });
    return h('div', { class: 'row cart-line' },
      onLongPress(h('button', { class: 'cl-main', type: 'button', onclick: () => editLine(i) },
        h('span', { class: 'row-title' }, l.name),
        h('span', { class: 'row-sub' }, num(formatQty(l.qty)), ` ${measured ? unitOf(l.unit).short : ''} × `, num(formatMoney(l.unit_price, base)), l.wholesale ? h('span', { class: 'tier-badge' }, 'جملة') : l.special ? h('span', { class: 'tier-badge' }, 'سعر خاص') : null,
          l.discount ? h('span', { class: 'cl-disc' }, ' − ', num(formatMoney(l.discount, base))) : null,
          l.offer ? h('span', { class: 'offer-badge' }, icon('tag', 13), l.offer) : null),
        l.serial ? h('span', { class: 'cl-note' }, icon('phone', 13), h('span', { class: 'num' }, l.serial.n)) : null,
        l.note ? h('span', { class: 'cl-note' }, icon('edit', 13), l.note) : null), menu),
      !l.serial && !l.unit_id && tracked(l.product_id) ? h('button', { class: 'chip serial-ask', type: 'button', onclick: () => assignSerial(i) }, icon('phone', 16), 'اختر الرقم') : null,
      l.serial ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'أزل الجهاز', onclick: () => removeLine(i) }, icon('trash', 18)) : measured ? null : h('div', { class: 'stepper' },
        h('button', { type: 'button', 'aria-label': 'إنقاص', onclick: () => step(i, -1) }, icon(l.qty <= QTY_SCALE ? 'trash' : 'minus', 18)),
        h('button', { type: 'button', 'aria-label': 'زيادة', onclick: () => step(i, +1) }, icon('plus', 18))),
      h('span', { class: 'cl-total' }, money(lineTotal(l), base)),
    );
  }

  // بِيع جهاز برقمه بلا اسم: بعد شهر لن يُعرف لمن بِيع — يُطلب الاسم هنا، ولا يمنع البيع
  function buyerChip() {
    if (cart.customer || cart.name || !cart.lines.some((l) => l.serial)) return null;
    return h('button', { class: 'cust-chip buyer-chip', type: 'button', onclick: askBuyer }, icon('user', 16), h('span', null, 'لمن هذا الجهاز؟ اكتب اسم المشتري'));
  }
  function askBuyer() {
    const nm = input({ maxlength: 60, placeholder: 'اسم المشتري' });
    const ph = input({ dir: 'ltr', inputmode: 'tel', maxlength: 20, placeholder: 'اختياري', value: cart.contact?.phone || '' });
    openSheet((close) => h('form', { onsubmit: (e) => {
      e.preventDefault();
      if (!nm.value.trim()) { feedback.error(); nm.focus(); return; }
      cart.name = nm.value.trim();
      if (ph.value.trim() || cart.contact) cart.contact = { ...(cart.contact || {}), phone: ph.value.trim() || null };
      close(); changed();
    } },
      field('الاسم', nm, 'يُكتب على الفاتورة وفي سجل الجهاز، فتعرف لاحقًا لمن بِيع.'), field('جواله', ph),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      button('زبون له حساب عندي', { kind: 'outline', block: true, icon: 'user', onclick: () => { close(); chooseCustomer(); } })), { title: 'لمن هذا الجهاز؟' });
    setTimeout(() => nm.focus(), 150);
  }

  /** سطر أُضيف بلا رقم: يُختار رقمه الآن. الكمية أكثر من واحد ← يخرج منها جهاز واحد في سطر وحده. */
  async function assignSerial(i) {
    const l = cart.lines[i];
    const product = byId.get(l.product_id);
    const r = await pickUnit(product, { taken: takenSerials(), editing: cart.edit?.id || null, cam: sheetCam, plain: false });
    if (!r || !r.unit || cart.lines[i] !== l) return;
    if (l.qty < QTY_SCALE) return;
    let next = serialLine(l, { ...r.unit, price: String(l.key).endsWith(':custom') ? 0 : r.unit.price }, { months: product.warranty_months || 0 });
    if (String(l.key).endsWith(':custom')) next = { ...next, key: `${next.key}:custom` };
    const rest = l.qty - QTY_SCALE;
    // خصم السطر يبقى مع ما بقي بلا رقم
    if (rest > 0) next = { ...next, discount: 0 };
    cart.lines = cart.lines.flatMap((x, j) => (j === i ? [...(rest > 0 ? [{ ...x, qty: rest }] : []), next] : [x]));
    changed();
  }

  function step(i, d) {
    const l = cart.lines[i];
    const q = l.qty + d * QTY_SCALE;
    feedback.tap();
    if (q <= 0) return removeLine(i);
    cart.lines = cart.lines.map((x, j) => (j === i ? { ...x, qty: q } : x));
    changed();
  }

  function removeLine(i) {
    const removed = cart.lines[i];
    cart.lines = cart.lines.filter((_, j) => j !== i);
    changed();
    toast(`أُزيل «${removed.name}»`, { undo: () => {
      if (emptied) { cart.seen = emptied; emptied = null; clearTimeout(emptiedTimer); app.meta.set('cart:emptied', null).catch(() => {}); }
      cart.lines.splice(i, 0, removed); changed();
    } });
  }

  /**
   * خانة الكمية لصنف يُوزن: تكتب وزنًا وتضغط «وزن آخر» فيُحفظ وتكتب التالي، والمجموع سطر واحد
   * (5 كراتين بندورة كل واحدة بوزنها). يرجع { el, input, weights(): كل الأوزان بالألف، أو null إن في الخانة خطأ }.
   */
  function weightEntry(u, { value = '', presets = [], onchange = () => {} } = {}) {
    let saved = [];
    const q = input({ value, dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0', oninput: () => onchange() });
    const listEl = h('div', { class: 'weigh-list' });
    const paintList = () => fill(listEl, saved.length ? [
      h('div', { class: 'chips' }, ...saved.map((w, i) => h('button', { class: 'chip weigh-chip', type: 'button', 'aria-label': `احذف الوزن ${formatQty(w)}`, onclick: () => { saved = saved.filter((_, j) => j !== i); paintList(); onchange(); } },
        num(formatQty(w)), icon('x', 14)))),
      h('p', { class: 'muted weigh-sum' }, `${saved.length} ${saved.length === 1 ? 'وزن محفوظ' : 'أوزان محفوظة'} · مجموعها `, num(formatQty(saved.reduce((a, b) => a + b, 0))), ` ${u.short}`),
    ] : null);
    const push = () => {
      const v = parseQty(q.value);
      if (!v || v <= 0) { feedback.error(); toast('اكتب الوزن أولًا', { kind: 'error' }); q.focus(); return; }
      saved = [...saved, v]; q.value = ''; paintList(); onchange(); q.focus();
    };
    const weights = () => {
      if (!q.value.trim()) return saved.slice();
      const v = parseQty(q.value);
      return v && v > 0 ? [...saved, v] : null;
    };
    const el = h('div', { class: 'weigh' },
      field(`الكمية (${u.name})`, q),
      liveWeight(u, q, onchange), // ميزان موصول: يكتب الوزن في الخانة
      listEl,
      h('div', { class: 'chips' },
        h('button', { class: 'chip chip-ghost', type: 'button', onclick: push }, icon('plus', 16), ['ml', 'liter', 'meter'].includes(u.id) ? 'كمية أخرى' : 'وزن آخر'),
        ...presets.map((v) => h('button', { class: 'chip', type: 'button', onclick: () => { q.value = v; onchange(); } }, v))));
    return { el, input: q, weights };
  }

  function editLine(i) {
    const l = cart.lines[i];
    const minor = CURRENCIES[base].minor;
    const weighed = unitOf(l.unit).measured && !l.unit_id;
    const we = weighed ? weightEntry(unitOf(l.unit), { value: qtyValue(l.qty) }) : null;
    const q = we ? we.input : input({ value: qtyValue(l.qty), dir: 'ltr', inputmode: 'decimal', class: 'input input-xl' });
    const p = input({ value: formatDecimal(l.unit_price, minor, { trim: true, group: false }), dir: 'ltr', inputmode: 'decimal' });
    const d = input({ value: l.discount ? formatDecimal(l.discount, minor, { trim: true, group: false }) : '', dir: 'ltr', inputmode: 'decimal', placeholder: '0' });
    const noteIn = input({ value: l.note || '', maxlength: LINE_NOTE_MAX, placeholder: 'مثال: اللون أزرق، بلا سكر (اختياري)', autocomplete: 'off' });
    // سطر مكتوب باليد (بلا صنف): اسمه يُعدَّل هنا
    const nm = !l.product_id && app.can('discount') ? input({ value: l.name, maxlength: 60 }) : null;
    // زبون السلة: بكم أخذه آخر مرة، ومفتاح يحفظ السعر له دائمًا
    let keepPrice = false;
    // وتكلفته أيضًا: بها يُحسب ربحه
    const cost = nm ? costInput({ base, canCost: app.can('see_cost'), name: () => nm.value, price: () => parseMoney(p.value || '', base), costOf: (n, pr) => bookCost(costBook(app.shop?.settings), n, pr), value: l.unit_cost > 0 ? l.unit_cost : null }) : null;
    if (cost) for (const x of [nm, p]) x.addEventListener('input', cost.sync);
    // صنف مسجّل تتغير تكلفته كل يوم (دجاج، خضار): تُكتب تكلفة اليوم وهو يبيع، فتُحفظ في بطاقته
    const prod = l.product_id && !l.unit_id && !l.serial && !cart.edit && app.can('see_cost') && app.can('products') ? byId.get(l.product_id) : null;
    const todayCost = prod && (prod.currency || base) === base ? costInput({ base, canCost: true, name: () => l.name, price: () => parseMoney(p.value || '', base), costOf: () => null, value: l.unit_cost > 0 ? l.unit_cost : null }) : null;
    if (todayCost) p.addEventListener('input', todayCost.sync);
    const canKeep = !!(cart.customer && l.product_id && l.prices && !l.serial && !cart.edit && app.can('discount'));
    const lastEl2 = h('p', { class: 'muted small' });
    if (cart.customer && l.product_id && app.can('discount')) {
      app.custPrices.lastSold(cart.customer.id, l.product_id, l.unit_id).then((x) => { if (x) fill(lastEl2, `آخر مرة أخذه ${cart.customer.name} بـ `, num(formatMoney(x.price, base)), ' يوم ', num(new Date(x.at).toLocaleDateString('en-GB'))); }).catch(() => {});
    }
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const ws = we ? we.weights() : null;
        const qty = we ? (ws ? ws.reduce((a, b) => a + b, 0) : null) : parseQty(q.value);
        const price = parseMoney(p.value, base);
        const disc = d.value.trim() ? parseMoney(d.value, base) : 0;
        if (!qty || qty <= 0 || price === null || price < 0 || disc === null || disc < 0) { feedback.error(); toast('تحقق من الكمية والسعر', { kind: 'error' }); return; }
        const name = nm ? cleanManualName(nm.value) || l.name : l.name;
        const c = cost ? cost.read() : null;
        if (c && c.error) { feedback.error(); toast(c.error, { kind: 'error' }); cost.input.focus(); return; }
        const tc = todayCost ? todayCost.read() : null;
        if (tc && tc.error) { feedback.error(); toast(tc.error, { kind: 'error' }); todayCost.input.focus(); return; }
        const newCost = tc && tc.cost > 0 && tc.cost !== l.unit_cost ? tc.cost : null;
        if (newCost) savePrices({ products: [{ id: l.product_id, cost: newCost }] }).catch((err) => { console.error(err); toast('تعذّر حفظ التكلفة في بطاقة الصنف', { kind: 'error' }); });
        if (c) rememberCosts([{ name, price, cost: c.cost }]).catch((err) => console.error(err));
        if (keepPrice && price > 0) {
          // السعر الجديد يُحفظ لهذا الزبون، والسطر يصير بسعره الخاص (لا سعرًا كُتب باليد لهذه الفاتورة وحدها)
          app.custPrices.set(cart.customer.id, { productId: l.product_id, unitId: l.unit_id, price, currency: base }).then(() => loadSpecials(true)).then(paintQuick).catch((err) => toast(err.message || 'تعذّر حفظ السعر الخاص', { kind: 'error' }));
          const key = String(l.key).replace(/(:custom)+$/, '');
          cart.lines = cart.lines.map((x, j) => (j === i ? { ...x, name, qty, unit_price: price, discount: disc, note: cleanLineNote(noteIn.value), key, wholesale: false, special: true, prices: { ...x.prices, special: price } } : x));
          close(); changed();
          toast(`حُفظ سعر «${l.name}» لـ ${cart.customer.name} — يُطبَّق وحده كل مرة`, { kind: 'ok', ms: 3500 });
          return;
        }
        cart.lines = cart.lines.map((x, j) => (j === i ? { ...x, name, qty, unit_price: price, discount: disc, note: cleanLineNote(noteIn.value), key: price !== l.unit_price ? `${x.key}:custom` : x.key, ...(c && app.can('see_cost') ? { unit_cost: c.cost || 0, cost_milli: null } : {}), ...(newCost ? { unit_cost: newCost, cost_milli: null } : {}) } : x));
        close(); changed();
      },
    },
      nm ? field('الاسم', nm) : null,
      l.serial ? h('div', { class: 'rapid-code' }, icon('phone', 18), num(l.serial.n)) : we ? we.el : field('الكمية', q),
      app.can('discount') ? h('div', { class: 'grid-2' }, field(weighed ? `السعر (لكل ${unitOf(l.unit).name})` : 'السعر', p), field('خصم على السطر', d)) : null,
      cost ? cost.el : null,
      todayCost ? todayCost.el : null,
      lastEl2,
      canKeep ? switchRow({ title: `احفظه سعرًا خاصًا لـ ${cart.customer.name}`, sub: 'يأخذ هذا الصنف بهذا السعر كل مرة', checked: false, onchange: (v) => { keepPrice = v; } }) : null,
      field('ملاحظة على الصنف', noteIn, 'تظهر تحت الصنف في الفاتورة.'),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      button('أزل من السلة', { kind: 'text', onclick: () => { close(); removeLine(i); } }),
    ), { title: l.name });
    setTimeout(() => { const f = l.serial ? p : q; f.focus(); f.select(); }, 150);
  }

  // ---------- الإضافة ----------
  /** صنف مسعّر بعملة أخرى (دولار…): يدخل السلة بسعره بالعملة الأساسية حسب سعر الصرف. null = لا سعر صرف له. */
  function inBase(product, pack = null) {
    const r = productInBase(product, { base, rates: app.shop?.settings?.rates, pack });
    if (r.error) { feedback.error(); toast(r.error, { kind: 'error', ms: 5000 }); return null; }
    return r;
  }

  /** المكتوب في المخزون أقل من المبيع: تنبيه لا يمنع البيع. المندوب: ما في سيارته. */
  function short(p, qty) {
    toast(app.place ? `تنبيه: ${qty > 0 ? `في ${app.place.name} ${formatQty(qty)} فقط` : `ليس في ${app.place.name}`} من «${p.name}»` : `تنبيه: مخزون «${p.name}» لا يكفي`, { kind: 'info' });
  }

  /** known: جهاز مُسح رقمه نفسه { serial… }، فلا يُسأل عنه. */
  async function addProduct(found, pack0 = null, known = null) {
    // موديل (تيشيرت): أي مقاس ولون؟ ثم يُباع كأي صنف
    if (isModel(found)) { const v = await pickVariant(found); if (v) addProduct(v, null, known); return; }
    expiryNote(found);
    const product0 = await withPrice(found, pack0); // صنف بلا سعر: يُسأل عنه مرة ويُحفظ
    if (!product0) return;
    if (product0.sell_price !== found.sell_price) loadProducts();
    const conv = inBase(product0, pack0);
    if (!conv) return;
    const { product, pack } = conv;
    const s = await app.inventory.stockHere(product.id);
    const line = await atPrice(makeLine(product, { pack, avgCost: s ? s.avgCost : null, avgFine: s?.avgFine ?? null, tier: cart.tier || 'retail' }));
    if (unitOf(product.unit).measured && !pack) return askQty(line, found);
    if (known || (serialsOn && product0.track_serial && !pack)) {
      const r = known ? { unit: known } : await pickUnit(product0, { taken: takenSerials(), editing: cart.edit?.id || null, cam: sheetCam });
      if (!r) return;
      if (r.unit) {
        cart.lines = [...cart.lines, serialLine(line, r.unit, { months: product0.warranty_months || 0 })];
        changed();
        if (s && s.qty < QTY_SCALE) short(product, s.qty);
        return;
      }
    }
    cart.lines = addLine(cart.lines, line);
    changed();
    if (s && s.qty - (pack ? pack.factor : QTY_SCALE) < 0) short(product, s.qty);
  }

  /** ما على الرف منتهٍ؟ تنبيه واحد لكل صنف (لا يمنع البيع: قد يكون التاريخ كُتب خطأ). */
  function expiryNote(p) {
    const x = expiry.get(p.id);
    if (!x || !(x.expired > 0) || warned.has(p.id)) return;
    warned.add(p.id);
    if (x.rest <= 0) feedback.error();
    toast(x.rest <= 0 ? `انتبه: «${p.name}» انتهت صلاحيته في ${dayText(x.expired_date)}` : `انتبه: ${formatQty(x.expired)} من «${p.name}» انتهت في ${dayText(x.expired_date)} — تأكد من التاريخ`, { kind: x.rest <= 0 ? 'error' : 'info', ms: 5000 });
  }

  // صنف يُوزن: الوزن (أو عدة أوزان تُجمع)، وسعر اليوم للوحدة، وخصم بالمبلغ — والمجموع يُحسب وأنت تكتب
  // له عبوات بسعرها (لتر كامل بـ 75 و50 مل بـ 15)؟ أزرارها أولًا: ضغطة تكفي، والوزن لمن يطلب كمية أخرى
  async function askQty(line, found) {
    const full = await app.products.get(line.product_id);
    const ready = ((full && full.units) || []).filter((k) => !k.deleted && k.sell_price > 0).sort((a, b) => b.factor - a.factor);
    const u = unitOf(line.unit);
    const minor = CURRENCIES[base].minor;
    const canPrice = app.can('discount');
    const presets = u.id === 'kg' ? ['0.25', '0.5', '1', '2'] : u.id === 'ounce' ? ['0.5', '1', '2', '4'] : u.id === 'meter' ? ['0.5', '1', '1.5', '2', '3'] : u.id === 'ml' ? ['5', '10', '50', '100'] : u.id === 'gram' ? ['50', '100', '250', '500'] : ['0.5', '1', '2'];
    const totalEl = h('div', { class: 'weigh-total' });
    // null = في خانة خطأ
    const read = () => {
      const ws = we.weights();
      const price = canPrice ? parseMoney(p.value, base) : line.unit_price;
      const disc = canPrice && d.value.trim() ? parseMoney(d.value, base) : 0;
      if (!ws || price === null || price < 0 || disc === null || disc < 0) return null;
      return { weights: ws, price, discount: disc };
    };
    const update = () => {
      const r = read();
      const qty = r ? r.weights.reduce((a, b) => a + b, 0) : 0;
      if (!r || !qty) return fill(totalEl, null);
      const gross = lineAmount(r.price, qty);
      const net = Math.max(0, gross - r.discount);
      const frac = canPrice ? fractionOf(net, minor) : 0;
      fill(totalEl,
        h('div', { class: 'weigh-calc' },
          h('span', { class: 'muted' }, num(formatQty(qty)), ` ${u.short} × `, num(formatMoney(r.price, base, { symbol: false })),
            r.discount ? [' − ', num(formatMoney(r.discount, base, { symbol: false }))] : null, ' = '),
          h('strong', null, money(net))),
        // التاجر يترك الكسور للزبون (101.70 ← 101): تُكتب خصمًا على السطر
        frac ? h('button', { class: 'chip chip-ghost', type: 'button', onclick: () => { d.value = formatDecimal(r.discount + frac, minor, { trim: true, group: false }); update(); } },
          'احذف الكسور: ', num(formatMoney(frac, base, { symbol: false }))) : null);
    };
    const we = weightEntry(u, { presets, onchange: update });
    const p = input({ value: formatDecimal(line.unit_price, minor, { trim: true, group: false }), dir: 'ltr', inputmode: 'decimal', oninput: update });
    const d = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0', oninput: update });
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const r = read();
        const next = r ? weighedLine(line, { ...r, stamp: Date.now() }) : null;
        if (!next) { feedback.error(); toast('تحقق من الوزن والسعر', { kind: 'error' }); return; }
        cart.lines = addLine(cart.lines, next);
        close(); changed();
      },
    },
      ready.length ? h('div', { class: 'pack-pick' }, ...ready.map((k) => h('button', { class: 'btn btn-outline', type: 'button', onclick: () => { close(); addProduct(found, k); } },
        h('span', null, k.name), h('strong', null, money(inBase(found, k)?.pack.sell_price ?? k.sell_price))))) : null,
      we.el,
      canPrice
        ? h('div', { class: 'grid-2' }, field(`السعر (لكل ${u.name})`, p), field('خصم (مبلغ)', d))
        : h('p', { class: 'muted' }, `السعر: ${formatMoney(line.unit_price, base)} لكل ${u.name}`),
      totalEl,
      button('أضف', { type: 'submit', block: true, size: 'lg', icon: 'plus' }),
    ), { title: line.name });
    setTimeout(() => we.input.focus(), 150);
  }

  async function onCode(raw) {
    const code = normalizeBarcode(raw);
    const hit = await app.products.resolveScan(code, app.shop?.settings?.scale);
    if (hit && hit.scale) return addScaled(hit, code);
    if (!hit && await addBySerial(code)) return;
    if (!hit && await applyCode(code, true)) return;
    if (!hit) {
      feedback.error();
      offerNew(code); // الورقة نفسها تقول «غير مسجّل» وتسأل ما هو
      return;
    }
    await addProduct(hit.product, hit.pack);
  }

  /**
   * رمز بطاقة هدية: تصير الفاتورة عليها وتُدفع من رصيدها. أو رمز قسيمة: خصمها على الفاتورة (domain/gifts.js).
   * quiet: لا يقول «غير معروف» (المسح يكمل إلى «غير مسجّل»). يرجع true إن كان رمزًا نعرفه.
   */
  async function applyCode(raw, quiet = false) {
    const say = (m) => { feedback.error(); toast(m, { kind: 'error', ms: 4500 }); return true; };
    const card = await app.gifts.find(raw);
    if (card) {
      if (cart.edit || cart.order || cart.quote || cart.raff || cart.exchange) return say('بطاقة الهدية لبيع عادي — ليست لتعديل فاتورة أو تبديل أو طلبية');
      if (!card.left) return say('انتهى رصيد هذه البطاقة');
      cart.customer = card; cart.name = null; cart.due = undefined;
      customerDiscount(); changed(); customerPrices(); feedback.ok();
      toast(`بطاقة هدية فيها ${formatMoney(card.left, base)} — تُخصم عند الدفع`, { kind: 'ok', ms: 4000 });
      return true;
    }
    const c = await app.gifts.coupon(raw);
    if (!c) { if (!quiet) say('رمز غير معروف'); return false; }
    if (!cart.lines.length) return say('أضف الأصناف أولًا ثم القسيمة');
    if (cart.edit) return say('القسيمة لبيع جديد — لا تُضاف إلى فاتورة تُعدَّل');
    const sub = cartTotals(priced().lines, null, 0, tax).subtotal;
    const bad = couponProblem(c, { subtotal: sub, today: localDay(), used: c.used, currency: base });
    if (bad) return say(bad);
    cart.discount = couponDiscount(c, sub);
    changed(); feedback.ok();
    toast(`طُبّقت القسيمة ${c.code}: خصم ${couponValue(c, base)}`, { kind: 'ok' });
    return true;
  }
  /** قبل الدفع: السلة تغيّرت بعد القسيمة أو استُعملت في مكان آخر ← تُزال ويُقال السبب. يرجع true إن بقيت صالحة. */
  async function couponStillOk(subtotal) {
    const code = cart.discount?.coupon;
    if (!code || cart.edit) return true;
    const c = await app.gifts.coupon(code);
    const bad = c ? couponProblem(c, { subtotal, today: localDay(), used: c.used, currency: base }) : 'هذه القسيمة متوقفة';
    if (!bad) return true;
    cart.discount = null; customerDiscount(); changed();
    feedback.error(); toast(`أُزيلت القسيمة ${code}: ${bad}`, { kind: 'error', ms: 5000 });
    return false;
  }

  /** مسح رقم جهاز (IMEI): الموجود يدخل السلة مباشرة، والمباع تُفتح بطاقته (لمن بِيع ومتى). false = رقم غير معروف. */
  async function addBySerial(code, productId = null) {
    if (!serialsOn) return false;
    const units = await app.serials.find(code, productId);
    if (!units.length) return false;
    const free = units.filter((u) => u.status === 'in' || (cart.edit && u.status === 'sold' && u.sale.invoice_id === cart.edit.id));
    if (!free.length) {
      feedback.error();
      const { unitCard } = await import('../serials/ui.js');
      unitCard(units[0]);
      return true;
    }
    const taken = takenSerials();
    const unit = free.find((u) => !taken.has(u.serial));
    if (!unit) { feedback.error(); toast('هذا الجهاز في السلة', { kind: 'info' }); return true; }
    const product = await app.products.get(unit.product_id);
    if (!product) return false;
    await addProduct(product, null, unit);
    return true;
  }

  // ملصق الميزان: الوزن (أو السعر) من الباركود نفسه، سطر مستقل لكل ملصق
  async function addScaled(hit, code) {
    if (!hit.product) {
      feedback.error();
      toast(`ملصق ميزان: لا صنف برقم ${hit.scale.code}`, { kind: 'error', ms: 4000 });
      return;
    }
    if (hit.invalid) {
      feedback.error();
      toast(`«${hit.product.name}» بلا سعر بيع — اكتب سعره في بطاقة الصنف`, { kind: 'error', ms: 4000 });
      return;
    }
    const conv = inBase(hit.product);
    if (!conv) return;
    const s = await app.inventory.stockHere(hit.product.id);
    const line = makeLine(conv.product, { qty: hit.qty, avgCost: s ? s.avgCost : null, avgFine: s?.avgFine ?? null, key: `${hit.product.id}:scale:${code}:${Date.now()}` });
    // ملصق الميزان بسعر المفرق دائمًا: وزنه أو سعره مطبوع عليه
    cart.lines = addLine(cart.lines, { ...line, prices: null, discount: hit.discount || 0 });
    changed();
  }

  // باركود غير مسجّل: قد يكون حبة من كرتونة مسجّلة — نسأل بدل إنشاء صنف مكرر
  function offerNew(code) {
    if (!app.can('products')) { toast('باركود غير مسجّل — اطلب من صاحب المحل إضافته', { kind: 'error', ms: 4000 }); return; }
    unknownBarcode(code, {
      context: 'sale',
      onNew: () => navigate(`/products/edit?barcode=${encodeURIComponent(code)}`),
      onDone: async () => { await loadProducts(); onCode(code); },
      // رقم جهاز لم يُسجَّل بعد: يُختار موديله فيُباع برقمه (ويُسجَّل مع البيع)
      onSerial: serialsOn ? async (product) => { await loadProducts(); addProduct(product, null, { product_id: product.id, serial: normalizeSerial(code) }); } : null,
    });
  }

  // ---------- البحث ----------
  // النتائج تظهر من أول حرف، الأكثر مبيعًا أولًا. ضغطة على خانة البحث (أو السهم ↓) تفتح الأصناف كلها
  // للتصفح بلا كتابة، وشريط التصنيفات فوقها يصفّي — مع البحث أو بدونه.
  let browse = false;           // القائمة مفتوحة بلا نص بحث
  let resCat = null;            // تصنيف التصفية في قائمة النتائج
  let cats = [];                // تصنيفات فيها أصناف
  let sold = null;              // Map(product_id → مرات بيعه في 60 يومًا) للترتيب
  let sel = -1;                 // السطر المحدد بالأسهم (الحاسوب)
  let touchedAt = 0;            // آخر لمسة داخل القائمة: لا تُغلق بخروج المؤشر من الخانة
  // مقاسات الموديل تُجمع مبيعاتها له (searchFamilies)
  const rank = (p) => (sold ? sold.get(p.id) || 0 : 0);
  const keep = (e) => e.preventDefault(); // الضغط على شريط التصنيفات لا يُخرج المؤشر من البحث (لوحة المفاتيح تبقى)
  const closeResults = () => { results.hidden = true; browse = false; sel = -1; };
  function paintResults() {
    const q = search.value.trim();
    if (!products || (!q && !browse)) { results.hidden = true; return; }
    if (resCat && !cats.some((c) => c.id === resCat)) resCat = null;
    const pool = resCat ? products.filter((p) => p.category_id === resCat) : products;
    const hits = searchFamilies(pool, q, 40, rank);
    results.hidden = false;
    const pick = (p, pack = null) => { search.value = ''; closeResults(); addProduct(p, pack); };
    const chip = (id, label) => h('button', { class: `chip ${resCat === id ? 'on' : ''}`, type: 'button', onpointerdown: keep, onmousedown: keep, onclick: () => { resCat = id; sel = -1; paintResults(); search.focus(); } }, label);
    if (sel >= hits.length) sel = hits.length - 1;
    fill(results,
      cats.length > 1 ? h('div', { class: 'res-chips' }, chip(null, 'الكل'), ...cats.map((c) => chip(c.id, c.name))) : null,
      // صنف بكرتونة: زرّان واضحان — قطعة أو كرتونة كاملة
      hits.length ? hits.map((p, n) => onLongPress(p.pack && Number.isSafeInteger(p.pack.sell_price)
        ? h('div', { class: `row pick-row ${n === sel ? 'on' : ''}`, dataset: { hit: '1' } }, productThumb(p, 36), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name)),
          h('button', { class: 'pick-btn', type: 'button', onclick: () => pick(p) }, h('small', null, unitOf(p.unit).name), money(shownPrice(p), p.currency)),
          h('button', { class: 'pick-btn pick-pack', type: 'button', onclick: () => pick(p, p.pack) }, h('small', null, p.pack.name), money(shownPrice(p, p.pack), p.currency)))
        : h('button', { class: `row row-tap ${n === sel ? 'on' : ''}`, type: 'button', dataset: { hit: '1' }, onclick: () => pick(p) },
          productThumb(p, 36), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), p.kids ? h('span', { class: 'row-sub' }, familyText(p)) : null), priceTag(p)),
      () => { closeResults(); search.blur(); productMenu(p.id, { onChanged: loadProducts }); }))
        : null,
      // لا صنف بهذا الاسم: يدخل الفاتورة بيدك باسمه (اكتب سعره فقط)
      !hits.length && q && app.can('discount') ? h('button', { class: 'row row-tap manual-hit', type: 'button', onclick: () => { search.value = ''; closeResults(); openManualSheet(q); } },
        h('span', { class: 'row-ic' }, icon('edit', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, `أضف «${q}» بيدك`), h('span', { class: 'row-sub' }, resCat ? 'ليس في هذا التصنيف — اكتب سعره ويدخل الفاتورة' : 'ليس في أصنافك — اكتب سعره ويدخل الفاتورة')), icon('chevron', 20)) : null,
      !hits.length && !(q && app.can('discount')) ? h('div', { class: 'row muted' }, resCat ? 'لا أصناف في هذا التصنيف' : 'لا نتائج') : null);
    if (sel >= 0) results.querySelectorAll('[data-hit]')[sel]?.scrollIntoView?.({ block: 'nearest' });
  }
  results.addEventListener('pointerdown', () => { touchedAt = Date.now(); });
  search.addEventListener('input', () => { sel = -1; paintResults(); });
  // ضغطة على الخانة وهي فارغة: الأصناف كلها تحتها للتصفح
  search.addEventListener('click', () => { if (!search.value.trim() && !browse) { browse = true; paintResults(); } });
  search.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!products) return;
      e.preventDefault();
      if (results.hidden) { browse = true; sel = -1; }
      const n = results.hidden ? 0 : results.querySelectorAll('[data-hit]').length;
      sel = e.key === 'ArrowDown' ? Math.min(sel + 1, Math.max(n - 1, 0)) : Math.max(sel - 1, -1);
      paintResults();
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // سطر محدد بالأسهم: Enter يضيفه
    const chosen = sel >= 0 && !results.hidden ? results.querySelectorAll('[data-hit]')[sel] : null;
    if (chosen) { (chosen.matches('button') ? chosen : chosen.querySelector('button')).click(); return; }
    const q = search.value.trim();
    if (!q) return;
    if (/^\d{4,}$/.test(normalizeBarcode(q))) { search.value = ''; closeResults(); return onCode(q); }
    // رقم تسلسلي فيه حروف (S/N)
    if (serialsOn && /\d/.test(q) && /^[0-9A-Za-z\-./]{4,}$/.test(q) && await addBySerial(q)) { search.value = ''; closeResults(); return; }
    const pool = resCat && products ? products.filter((p) => p.category_id === resCat) : products;
    const hits = pool ? searchFamilies(pool, q, 1, rank) : [];
    if (hits[0]) { search.value = ''; closeResults(); addProduct(hits[0]); }
    else if (products && app.can('discount')) { search.value = ''; closeResults(); openManualSheet(q); }
  });
  search.addEventListener('blur', () => setTimeout(() => { if (Date.now() - touchedAt < 600 && document.activeElement === search) return; if (document.activeElement !== search) closeResults(); }, 250));
  search.addEventListener('focus', paintResults);

  async function loadProducts() {
    const list = await app.products.list({ models: true });
    byId = new Map(list.map((p) => [p.id, p]));
    flat = list.filter((p) => !isModel(p));
    products = foldFamilies(list);
    if (app.feature('expiry')) app.inventory.expiryState().then((m) => { expiry = m; }).catch(() => {});
    const used = new Set(list.map((p) => p.category_id).filter(Boolean));
    cats = used.size ? (await app.products.categories()).filter((c) => used.has(c.id)) : [];
    paintQuick();
    paint();
    // الأكثر مبيعًا (حركات 60 يومًا) يُحسب مرة عند فتح الشاشة، بعد الرسم
    if (!sold) {
      const since = new Date(Date.now() - 60 * 86400000).toISOString();
      app.db.movements.where('created_at').above(since).toArray().then((ms) => { sold = salesRank(ms); }).catch(() => { sold = new Map(); });
    }
  }

  // أزرار البيع السريع: الأصناف بلا باركود (خبز، أكياس، فلافل…) بضغطة. على الحاسوب والشاشة العريضة
  // تصير شبكة كبيرة بجانب السلة، مع تصنيفات للتصفية. الزر الأخير يضيف زرًا جديدًا.
  async function paintQuick() {
    if (!app.feature('quickItems') || !products) { quickWrap.hidden = true; return; }
    const all = products.flatMap((p) => [p, ...(p.kids || [])]).filter((p) => p.is_quick).sort((a, b) => (a.quick_sort - b.quick_sort) || a.name.localeCompare(b.name, 'ar'));
    const catIds = [...new Set(all.map((p) => p.category_id).filter(Boolean))];
    const cats = catIds.length ? (await app.products.categories()).filter((c) => catIds.includes(c.id)) : [];
    if (quickCat && !cats.some((c) => c.id === quickCat)) quickCat = null;
    const shown = quickCat ? all.filter((p) => p.category_id === quickCat) : all;
    quickWrap.hidden = false;
    quickWrap.classList.toggle('empty', !all.length);
    quickCats.hidden = cats.length < 1 || all.length < 6;
    const chip = (id, label) => h('button', { class: `chip ${quickCat === id ? 'on' : ''}`, type: 'button', onclick: () => { quickCat = id; paintQuick(); } }, label);
    fill(quickCats, chip(null, 'الكل'), ...cats.map((c) => chip(c.id, c.name)));
    // ضغطة تبيع، وضغط مطوّل يفتح قائمة الصنف: تعديل، تغيير السعر، إزالة الزر، حذف
    fill(quick, ...shown.map((p) => onLongPress(h('button', { class: 'quick-item', type: 'button', title: p.name, onclick: () => { feedback.tap(); addProduct(p); } },
      productThumb(p, 44), h('span', { class: 'qi-name' }, p.name), h('span', { class: 'qi-price' }, priceTag(p))), () => productMenu(p.id, { onChanged: loadProducts }))),
    h('button', { class: 'quick-item quick-add', type: 'button', title: 'زر بيع سريع لصنف بلا باركود', onclick: () => navigate('/products/edit?quick=1') },
      icon('plus', 26), h('span', { class: 'qi-name' }, all.length ? 'زر جديد' : 'أضف زرًا لصنف بلا باركود')));
  }

  // ---------- الكاميرا ----------
  async function startCam() {
    scanBox.hidden = false;
    camStatus.textContent = '';
    scanner = await startInlineScanner({ box: scanBox, onCode, onStatus: (m) => { camStatus.textContent = m; } });
    if (!scanner) scanBox.hidden = true;
    camBtn.classList.toggle('on', !!scanner);
  }
  async function stopCam() {
    if (scanner) await scanner.stop();
    scanner = null;
    scanBox.hidden = true;
    camBtn.classList.remove('on');
  }
  function toggleCamera() {
    cameraOn = !cameraOn;
    writePref(cameraOn);
    if (cameraOn) startCam(); else { stopCam(); camStatus.textContent = ''; }
  }

  // ---------- فاتورة يدوية ----------
  // الأصناف تُكتب سطرًا سطرًا: صنف مسجّل (بسعره ومخزونه) أو اسم وسعر من عند البائع (لا يمسّ المخزون).
  async function openManualSheet(prefill = '') {
    if (!products) flat = await app.products.list();
    const memory = (await app.meta.get('sale:manualItems', [])) || [];
    const priceOf = (p) => {
      const r = productInBase(p, { base, rates: app.shop?.settings?.rates });
      if (r.error) return null;
      const w = cart.tier === 'wholesale' ? wholesaleOf(r.product) : null;
      const special = specialFor(specials.map, { product_id: p.id }, null, priceEnv());
      return special !== null ? special : w !== null ? w : r.product.sell_price;
    };
    await loadSpecials();
    if (scanner) scanner.pause();
    openManual({
      base, products: flat, memory, priceOf, prefill, canPrice: app.can('discount'), canCost: app.can('see_cost'),
      costOf: (name, price) => bookCost(costBook(app.shop?.settings), name, price),
      onAdd: async (items) => {
        let lines = cart.lines;
        for (const it of items) {
          if (it.product) {
            const conv = productInBase(it.product, { base, rates: app.shop?.settings?.rates });
            if (conv.error) throw new Error(conv.error);
            const s = await app.inventory.stockHere(conv.product.id);
            let line = await atPrice(makeLine(conv.product, { qty: it.qty, avgCost: s ? s.avgCost : null, avgFine: s?.avgFine ?? null, tier: cart.tier || 'retail' }));
            if (it.price !== line.unit_price) line = { ...line, unit_price: it.price, key: `${line.key}:custom` };
            lines = addLine(lines, line);
          } else {
            lines = [...lines, makeCustomLine({ name: it.name, amount: it.price, qty: it.qty, key: uuid(), cost: it.cost || 0 })];
          }
        }
        cart.lines = lines;
        const typed = items.filter((it) => !it.product);
        if (typed.length) await app.meta.set('sale:manualItems', rememberManual(memory, typed));
        await rememberCosts(typed);
        feedback.ok(); changed();
        toast(items.length === 1 ? `أُضيف «${items[0].name}»` : `أُضيف ${items.length} أصناف إلى الفاتورة`, { kind: 'ok', ms: 2200 });
      },
      onClose: () => { if (scanner) scanner.resume(); },
    });
  }

  /** التكلفة المكتوبة مع الاسم تُحفظ للمحل كله: تُقترح في المرة القادمة، ويُحسب بها ما بيع بهذا الاسم بلا تكلفة. */
  async function rememberCosts(items) {
    if (!app.can('see_cost')) return;
    const was = app.shop?.settings || {};
    let itemCosts = null;
    for (const it of items) {
      const settings = { ...was, itemCosts: itemCosts || was.itemCosts };
      const entry = typedEntry(costBook(settings), it.name, it.price, it.cost ?? null);
      if (entry) itemCosts = withItemCost(settings, { product_id: null, name: it.name }, entry, localDay());
    }
    if (itemCosts) await app.updateShopSettings({ itemCosts });
  }

  // ---------- مبلغ بلا صنف ----------
  // بيع فوري لخدمة أو شيء غير مسجّل (طباعة، تصوير، تغليف…): المبلغ ثم Enter. الوصف اختياري،
  // وآخر ما كُتب يبقى أزرارًا على هذا الجهاز لضغطة واحدة في المرة القادمة.
  async function openCustom() {
    const recent = (await app.meta.get('sale:customNames', [])) || [];
    const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0' });
    const name = input({ maxlength: 60, placeholder: 'مثال: طباعة ورق (اختياري)' });
    const cost = costInput({ base, canCost: app.can('see_cost'), name: () => name.value, price: () => parseMoney(amt.value || '', base), costOf: (n, p) => bookCost(costBook(app.shop?.settings), n, p) });
    for (const x of [amt, name]) x.addEventListener('input', cost.sync);
    if (scanner) scanner.pause();
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const v = parseMoney(amt.value || '', base);
        if (!v || v <= 0) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
        const c = cost.read();
        if (c.error) { feedback.error(); toast(c.error, { kind: 'error' }); cost.input.focus(); return; }
        const line = makeCustomLine({ name: name.value, amount: v, key: uuid(), cost: c.cost || 0 });
        await rememberCosts([{ name: line.name, price: v, cost: c.cost }]);
        cart.lines = [...cart.lines, line];
        const typed = name.value.trim();
        if (typed) await app.meta.set('sale:customNames', [typed, ...recent.filter((x) => x !== typed)].slice(0, 6));
        feedback.ok(); close(); changed();
      },
    },
      field('المبلغ', amt),
      field('ما هو؟', name, 'يظهر في الفاتورة والتقارير. بلا وصف يُكتب «مبيعات متنوعة».'),
      recent.length ? h('div', { class: 'chips pay-quick' }, ...recent.map((n) => h('button', { class: 'chip', type: 'button', onclick: () => { name.value = n; cost.sync(); amt.focus(); } }, n))) : null,
      cost.el,
      button('أضف إلى الفاتورة', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      h('p', { class: 'muted small' }, 'لا يغيّر المخزون. عدة أصناف بكمياتها؟ استعمل «يدوي» بجانب البحث. شيء تبيعه كثيرًا بسعر ثابت؟ اجعله زرًّا من «زر جديد».'),
    ), { title: 'مبلغ بلا صنف', onClose: () => { if (scanner) scanner.resume(); } });
    setTimeout(() => amt.focus(), 150);
  }

  // ---------- الخصم والزبون والتعليق ----------
  const openCode = () => codeSheet((v) => applyCode(v));
  function openDiscount() {
    const t = cartTotals(cart.lines);
    if (!t.count) return;
    let type = cart.discount?.type || 'amount';
    const v = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', value: cart.discount ? (cart.discount.type === 'percent' ? formatDecimal(cart.discount.value, 2, { trim: true, group: false }) : formatDecimal(cart.discount.value, CURRENCIES[base].minor, { trim: true, group: false })) : '' });
    const chips = h('div', { class: 'chips' });
    const paintChips = () => fill(chips,
      h('button', { class: `chip ${type === 'amount' ? 'on' : ''}`, type: 'button', onclick: () => { type = 'amount'; paintChips(); } }, `مبلغ ${CURRENCIES[base].symbol}`),
      h('button', { class: `chip ${type === 'percent' ? 'on' : ''}`, type: 'button', onclick: () => { type = 'percent'; paintChips(); } }, 'نسبة %'),
      ...['5', '10'].map((p) => h('button', { class: 'chip', type: 'button', onclick: () => { type = 'percent'; v.value = p; paintChips(); } }, `${p}%`)));
    paintChips();
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        if (!v.value.trim()) { cart.discount = null; close(); return changed(); }
        const val = type === 'percent' ? parseDecimal(v.value, 2) : parseMoney(v.value, base);
        if (val === null || val < 0 || (type === 'percent' && val > 10000)) { feedback.error(); return; }
        cart.discount = val ? { type, value: val } : null;
        close(); changed();
      },
    }, h('p', { class: 'muted' }, 'الإجمالي قبل الخصم: ', num(formatMoney(t.subtotal, base))), chips, field('الخصم', v),
      button('طبّق الخصم', { type: 'submit', block: true, icon: 'check' }),
      button('معه قسيمة أو بطاقة هدية؟', { kind: 'text', onclick: () => { close(); openCode(); } }),
      cart.discount ? button('بلا خصم', { kind: 'text', onclick: () => { cart.discount = null; close(); changed(); } }) : null,
    ), { title: 'خصم على الفاتورة' });
    setTimeout(() => v.focus(), 150);
  }

  async function chooseCustomer() {
    const { pickCustomer } = await import('../customers/picker.js');
    const c = await pickCustomer({ title: 'زبون هذه الفاتورة (له حساب)' });
    if (!c) return;
    cart.customer = c; cart.name = null;
    customerDiscount(); changed(); await customerPrices();
  }

  // خصم دائم للزبون (من بطاقته): يُطبَّق على الفاتورة حين يُختار، ولا يغيّر خصمًا كتبه الكاشير
  function customerDiscount() {
    const bp = cart.customer ? (app.shop?.settings?.customerDiscounts || {})[cart.customer.id] : 0;
    if (bp > 0 && (!cart.discount || cart.discount.auto)) cart.discount = { type: 'percent', value: bp, auto: true };
    else if (!bp && cart.discount && cart.discount.auto) cart.discount = null;
  }

  async function holdCart() {
    if (!cart.lines.length) { toast('السلة فارغة'); return; }
    const label = cart.edit ? `تعديل ${cart.edit.number}` : cart.customer ? cart.customer.name : cart.name || null;
    await app.sales.hold(serialize(), label);
    cart = empty();
    changed();
    paintHeld();
    feedback.ok();
    toast('عُلّقت السلة — خدم الزبون التالي');
  }

  async function paintHeld() {
    const n = (await app.sales.listHeld()).length;
    heldBtn.dataset.badge = n ? String(n) : '';
    heldBtn.classList.toggle('has-badge', !!n);
  }

  async function openHeld() {
    const held = await app.sales.listHeld();
    if (!held.length) { toast('لا سلال معلّقة'); return; }
    openSheet((close) => h('div', { class: 'list' }, ...held.map((hd) => {
      const t = cartTotals(hd.cart.lines, hd.cart.discount, 0, tax);
      return h('button', {
        class: 'row row-tap', type: 'button',
        onclick: async () => {
          if (cart.lines.length) await app.sales.hold(serialize(), cart.edit ? `تعديل ${cart.edit.number}` : cart.customer ? cart.customer.name : cart.name || null);
          const c = await app.sales.takeHeld(hd.id);
          cart = fromSaved(c);
          close(); changed(); paintHeld(); loadSpecials().then(paintQuick);
        },
      }, h('span', { class: 'row-ic' }, icon('cart', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, hd.label || `${t.count} صنف`),
          h('span', { class: 'row-sub num' }, new Date(hd.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }))),
        money(t.total, base));
    })), { title: 'السلال المعلّقة' });
  }

  /** شاشة الزبون بعد الدفع: المجموع وما دفعه والباقي له. */
  function showPaid(total, payments) {
    paidShown = true;
    customerDisplay.show({ kind: 'done', total, paid: paidOf(payments), change: changeOf(total, payments) });
  }
  const paidOf = (payments) => payments.filter((p) => p.kind !== 'credit').reduce((a, p) => a + p.amount, 0);
  const changeOf = (total, payments) => Math.max(0, paidOf(payments) - total);

  // ---------- الدفع ----------
  async function pay() {
    const pr = priced();
    const pl = plan(pr);
    const t = pl.totals;
    if (!t.count) return;
    if (!(await couponStillOk(t.subtotal))) return;
    const edit = cart.edit;
    const raffOrder = cart.raff;
    // تسليم طلبية: عربونها (بحاله الآن) يُسجَّل في الفاتورة والزبون يدفع الباقي. لم تعد جارية ← تُفصل عن السلة
    const order = edit ? null : cart.order;
    // عرض سعر في السلة: يُقبل داخل معاملة الفاتورة. أُغلق من جهاز آخر ← يُفصل والسلة بيع عادي
    const quote = edit || order ? null : cart.quote;
    if (quote) {
      const q = await app.quotes.get(quote.id);
      if (!q || q.status !== 'open') { cart.quote = null; changed(); feedback.error(); toast(`العرض ${quote.number} لم يعد مفتوحًا — السلة صارت بيعًا عاديًّا`, { kind: 'error', ms: 5000 }); return; }
    }
    let deposit = null;
    if (order) {
      deposit = await app.orders.prior(order.id);
      if (!deposit) { cart.order = null; changed(); feedback.error(); toast(`الطلبية ${order.number} لم تعد جارية — السلة صارت بيعًا عاديًّا`, { kind: 'error', ms: 5000 }); return; }
    }
    if (scanner) scanner.pause();
    customerDisplay.show({ kind: 'pay', total: t.total });
    // contact غير مذكور (تعديل فاتورة آجلة بلا نافذة دفع): يبقى ما على السلة
    const save = async ({ payments, customer, name = null, contact = cart.contact, memo = cart.memo, at = null, due = cart.due || null, fromBalance = 0 }) => {
      // حد دين الزبون: ما يزيد على حسابه الآن (تعديل فاتورة آجلة لنفس الزبون = الفرق فقط)
      const credit = payments.filter((p) => p.kind === 'credit').reduce((a, p) => a + p.amount, 0);
      const add = credit - (edit && customer && edit.customerId === customer.id ? edit.credit : 0);
      // بطاقة هدية: لا يُسجَّل عليها أكثر من رصيدها (قد يكون صُرف على صندوق آخر منذ مُسحت)
      if (customer?.gift && add > 0 && add > Math.max(0, -(await app.customers.balance(customer.id)))) throw new Error('رصيد البطاقة لا يكفي — أعد مسحها');
      if (customer && add > 0 && !(await creditGate(customer.id, add))) throw new Error('لم يُحفظ — فوق حد دين الزبون');
      // النقاط لزبون السلة: تغيّر الزبون في نافذة الدفع ← تُزال النقاط أولًا (الإجمالي يتغير)
      if (pl.points > 0 && !(customer && cart.customer && customer.id === cart.customer.id)) throw new Error('النقاط المصروفة لزبون آخر — أزل النقاط من السلة أو أعد اختيار زبونها');
      const r = await app.sales.checkout({
        lines: pr.lines, discount: pl.discount, points: pl.points, payments, customerId: customer ? customer.id : null, currency: base, tax, fromBalance, gift: !!customer?.gift, coupon: cart.discount?.coupon || null,
        note: customer ? null : name, contact, memo, due, removed: edit ? null : removedFrom(cart.seen, cart.lines), replaces: edit ? edit.id : null, at: edit ? null : at,
        inTx: order ? (w, res) => app.orders.settle(w, order.id, res.invoice) : quote ? (w, res) => app.quotes.accept(w, quote.id, res.invoice) : null,
      });
      const exchanged = cart.exchange ? cart.exchange.amount : 0;
      afterSale(r.invoice.id, payments, { prior: edit ? edit.prior : deposit, exchange: exchanged }, at);
      if (!at && !edit) showPaid(r.invoice.total, payments);
      if (raffOrder && !edit && !at) app.raff.closeOrder(raffOrder.id, 'done', r.invoice.number).catch(() => {});
      if (edit) {
        cart = empty();
        changed();
        feedback.ok();
        const diff = r.invoice.total - edit.total;
        toast(`عُدّلت الفاتورة ${r.invoice.number}${diff ? ` — ${diff > 0 ? 'زادت' : 'نقصت'} ${formatMoney(Math.abs(diff), base)}` : ''}`, { kind: 'ok', ms: 4500 });
        done(r, { doneLabel: 'تم', doneIcon: 'check' });
        return;
      }
      if (at) {
        // فاتورة قديمة من دفتر سابق: لا رسالة للزبون، ولا طلب أونلاين يُغلق بها
        cart = empty();
        changed();
        feedback.ok();
        toast(`حُفظت الفاتورة ${r.invoice.number} بتاريخ ${new Date(at).toLocaleDateString('en-GB')}`, { kind: 'ok', ms: 4500 });
        done(r, { doneLabel: 'تم', doneIcon: 'check' });
        return;
      }
      if (customer) {
        // بيع بالآجل: رسالة SMS للزبون إن شغّلها صاحب المحل
        const credit = (await app.db.customer_entries.where('customer_id').equals(customer.id).toArray())
          .filter((e) => e.invoice_id === r.invoice.id).reduce((t, e) => t + e.amount, 0);
        if (credit > fromBalance) app.sms.notify('sale_credit', customer, credit - fromBalance);
      }
      cart = empty();
      changed();
      feedback.ok();
      const today = await todaySummary(app.db, costBook(app.shop?.settings)).catch(() => null);
      const total = r.invoice.total;
      done(r, { won: {
        change: changeOf(total, payments), note: saleNote(today ? today.invoiceCount : 0),
        // كله نقدًا بعملة المحل وبلا عربون ولا تبديل: يسأل «كم أعطاك؟»، والباقي يظهر أيضًا على شاشة الزبون
        cash: !exchanged && !deposit && payments.every((p) => p.kind === 'cash' && (!p.currency || p.currency === base)) ? total : 0,
        onGiven: (paid, change) => customerDisplay.show({ kind: 'done', total, paid, change }),
      } });
    };
    const onClose = () => { if (scanner) scanner.resume(); if (cart.lines.length) paint(); };
    // فاتورة آجلة كلها وزبونها لم يتغير: لا أسئلة دفع — الفرق ينزل أو يزيد على حسابه مباشرة
    if (edit && !edit.prior.length && edit.credit > 0 && cart.customer && cart.customer.id === edit.customerId) return confirmCreditEdit(t.total, save, onClose);
    openPay({
      total: t.total,
      credit: cart.exchange ? cart.exchange.amount : 0,
      prior: edit && edit.prior.length ? edit.prior : deposit && deposit.length ? deposit : null,
      order: !!order,
      customer: cart.customer,
      name: cart.name,
      contact: cart.contact,
      memo: cart.memo || '',
      payBy: cart.due,
      backdate: !edit && !cart.exchange && !raffOrder && !order && app.can('invoices'),
      // اختير الزبون من نافذة الدفع: إن غيّرت أسعاره الخاصة أو خصمه أو سعر الجملة الإجماليَّ تُفتح النافذة من جديد بالمجموع الصحيح
      onPick: edit || order || quote || raffOrder || cart.exchange ? null : async (c) => {
        cart.customer = c; cart.name = null;
        customerDiscount(); changed(); await customerPrices();
        if (plan(priced()).totals.total === t.total) return false;
        toast(`طُبّقت أسعار ${c.name} — راجع المجموع ثم ادفع`, { kind: 'info', ms: 4500 });
        setTimeout(pay, 250);
        return true;
      },
      onConfirm: save,
      onClose,
    });
  }

  // البيع المباشر: نقدًا بالمبلغ كاملًا بضغطة. التبديل والتعديل والمبلغ صفر تمر بنافذة الدفع كالمعتاد.
  let directBusy = false;
  async function directCash() {
    if (!direct || directBusy) return;
    const pr = priced();
    const pl = plan(pr);
    const t = pl.totals;
    if (!t.count) return;
    if (cart.edit || cart.exchange || cart.order || cart.quote || cart.customer?.gift || t.total <= 0) { pay(); return; }
    directBusy = true;
    try {
      if (!(await couponStillOk(t.subtotal))) return;
      const cash = (await app.sales.paymentMethods()).find((m) => m.kind === 'cash');
      const customer = cart.customer;
      const raffOrder = cart.raff;
      const payments = [{ kind: 'cash', method_id: cash ? cash.id : null, amount: t.total }];
      const r = await app.sales.checkout({
        lines: pr.lines, discount: pl.discount, points: pl.points, payments,
        customerId: customer ? customer.id : null, currency: base, tax, coupon: cart.discount?.coupon || null, note: customer ? null : cart.name, contact: cart.contact, memo: cart.memo, removed: removedFrom(cart.seen, cart.lines),
      });
      afterSale(r.invoice.id, payments);
      showPaid(r.invoice.total, payments);
      if (raffOrder) app.raff.closeOrder(raffOrder.id, 'done', r.invoice.number).catch(() => {});
      cart = empty();
      changed();
      feedback.ok();
      // لا نافذة تُغلق: إشعار قصير، وسطر «آخر بيع» يفتح الفاتورة لمن يريدها (واتساب، طباعة، إلغاء)
      const open = () => showReceipt(r.invoice.id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true, onChanged: () => fill(lastEl) });
      fill(lastEl, h('button', { class: 'cust-chip last-chip', type: 'button', onclick: open }, icon('receipt', 16),
        h('span', null, 'آخر بيع ', num(r.invoice.number), ': ', money(r.invoice.total), ' — اضغط للفاتورة')));
      toast(`بِيع نقدًا ${formatMoney(r.invoice.total, base)} — ${r.invoice.number}${r.points && r.points.earned ? ` · كسب ${pointsText(r.points.earned)}` : ''}`, { kind: 'ok', ms: 2200 });
      search.focus();
    } catch (e) { feedback.error(); toast(e.message || 'تعذّر الحفظ', { kind: 'error' }); } finally { directBusy = false; }
  }

  // تعديل فاتورة آجلة: سطران يقولان ما سيحدث لحساب الزبون، وزر واحد
  async function confirmCreditEdit(total, save, onClose) {
    const edit = cart.edit;
    const customer = cart.customer;
    const m = (await app.sales.paymentMethods()).find((x) => x.kind === 'credit');
    const diff = total - edit.credit;
    let busy = false;
    openSheet((close) => h('div', { class: 'pay' },
      h('div', { class: 'pay-total' }, h('span', null, 'الإجمالي بعد التعديل'), money(total)),
      h('div', { class: 'rc-kv' }, h('span', null, 'كانت'), money(edit.total)),
      h('div', { class: 'pay-cust' }, icon('user', 18), h('span', null, customer.name, ' — آجل على حسابه')),
      h('div', { class: `pay-change ${diff > 0 ? 'bad' : 'ok'}` },
        h('span', null, diff > 0 ? 'يزيد على حسابه' : diff < 0 ? 'ينزل من حسابه' : 'حسابه لا يتغير'), money(Math.abs(diff))),
      button('احفظ التعديل', { block: true, size: 'lg', icon: 'check', onclick: async () => {
        if (busy) return;
        busy = true;
        try { await save({ payments: [{ method_id: m ? m.id : null, kind: 'credit', amount: total, fee_bp: 0, currency: base }], customer }); close(); }
        catch (e) { busy = false; feedback.error(); toast(e.message || 'تعذّر الحفظ', { kind: 'error' }); }
      } }),
      h('p', { class: 'muted small' }, 'الفاتورة تبقى برقمها نفسه، والمخزون يتصحح وحده.'),
    ), { title: `حفظ تعديل ${edit.number}`, onClose });
  }

  // يفتح فاتورة محفوظة للتعديل: سطورها كما بيعت تدخل السلة، والسلة الجارية (إن وُجدت) تُعلَّق
  async function startEdit(id) {
    if (!app.can('invoices')) { toast('تعديل الفواتير لمن له الصلاحية', { kind: 'error' }); return; }
    if (cart.edit && cart.edit.id === id) return;
    const pv = await app.sales.voidPreview(id);
    if (pv.problem) { feedback.error(); toast(pv.problem, { kind: 'error', ms: 5000 }); return; }
    if (cart.lines.length) { await app.sales.hold(serialize(), cart.customer ? cart.customer.name : cart.name || null); paintHeld(); toast('عُلّقت السلة الجارية — تجدها في «معلّقة»', { kind: 'info', ms: 3500 }); }
    const inv = pv.invoice;
    const cu = inv.customer_id ? await app.db.customers.get(inv.customer_id) : null;
    const prior = (await app.db.payments.where('invoice_id').equals(id).toArray())
      .filter((p) => p.direction === 'in' && p.method_kind !== 'credit' && p.amount > 0)
      .map((p) => ({ method_id: p.method_id, kind: p.method_kind, amount: p.amount, ...(p.amount_currency ? { currency: p.currency, amount_currency: p.amount_currency, rate: p.rate } : {}) }));
    cart = {
      ...empty(), ...cartFromInvoice(inv, pv.lines),
      customer: cu && !cu.deleted ? { id: cu.id, name: cu.name, phone: cu.phone, ...(isGift(cu) ? { gift: true } : {}) } : null,
      name: cu ? null : inv.note || null,
      contact: inv.contact_phone || inv.contact_address ? { phone: inv.contact_phone || null, address: inv.contact_address || null } : null,
      edit: { id: inv.id, number: inv.number, total: inv.total, prior, credit: pv.credit, customerId: inv.customer_id || null },
    };
    // نقاط صُرفت على الفاتورة: تبقى مصروفة عليها (قيمتها تخرج من خصمها وتُحسب نقاطًا من جديد)
    const red = app.loyalty.rules() && cart.customer ? await app.loyalty.redeemedOn(inv) : { points: 0, value: 0 };
    if (red.points > 0) {
      cart.points = red.points; cart.pointsFor = cart.customer.id; cart.edit.points = red.points;
      cart.discount = inv.discount - red.value > 0 ? { type: 'amount', value: inv.discount - red.value, ...(inv.notes?.coupon ? { coupon: inv.notes.coupon } : {}) } : null;
    }
    changed();
  }

  // طلبية من دفتر الطلبيات ← سلة للتسليم: سطر بسعرها، واسم الزبون وجواله وعنوانه. السلة الجارية (إن وُجدت) تُعلَّق
  async function startOrder(id) {
    if (cart.order && cart.order.id === id) return;
    const c = await app.orders.cartFor(id);
    if (!c) { toast('الطلبية لم تعد جارية — افتح دفتر الطلبيات', { kind: 'error', ms: 4500 }); return; }
    if (cart.lines.length) { await app.sales.hold(serialize(), cart.customer ? cart.customer.name : cart.name || null); paintHeld(); toast('عُلّقت السلة الجارية — تجدها في «معلّقة»', { kind: 'info', ms: 3500 }); }
    cart = { ...empty(), lines: c.lines, name: c.customer ? null : c.name, contact: c.contact, customer: c.customer, order: c.order };
    changed(); // السعر متفق عليه: خصم الزبون الدائم لا يُطبَّق وحده
    if (!c.lines.length) toast('الطلبية بلا سعر — أضف ما تبيعه ثم ادفع', { kind: 'info', ms: 5000 });
  }

  // عرض سعر ← سلة: أصنافه بأسعار العرض (أو بأسعار اليوم: fresh)، والزبون أو اسمه. السلة الجارية (إن وُجدت) تُعلَّق
  async function startQuote(id, fresh = false) {
    if (cart.quote && cart.quote.id === id && !fresh) return;
    const c = await app.quotes.cartFor(id, { fresh });
    if (!c) { toast('العرض لم يعد مفتوحًا — افتح عروض الأسعار', { kind: 'error', ms: 4500 }); return; }
    if (cart.lines.length) { await app.sales.hold(serialize(), cart.customer ? cart.customer.name : cart.name || null); paintHeld(); toast('عُلّقت السلة الجارية — تجدها في «معلّقة»', { kind: 'info', ms: 3500 }); }
    cart = { ...empty(), lines: c.lines, discount: c.discount, name: c.customer ? null : c.name, contact: c.contact, customer: c.customer, quote: c.quote };
    changed();
    toast(fresh ? 'العرض في السلة بأسعار اليوم — راجعه ثم ادفع' : c.state === 'expired' ? 'العرض منتهٍ — في السلة بأسعاره كما عُرضت' : 'العرض في السلة بأسعاره — ادفع لتحويله فاتورة', { kind: 'info', ms: 4000 });
  }

  // طلب من متجر رفّ ← سلة: أصنافه بأسعار الطلب، واسم الزبون على الفاتورة. السلة الجارية (إن وُجدت) تُعلَّق
  async function startRaffOrder(id) {
    if (cart.raff && cart.raff.id === id) return;
    const c = await app.raff.cartFor(id);
    if (!c) { toast('الطلب لم يعد موجودًا — حدّث «طلبات المتجر»', { kind: 'error', ms: 4500 }); return; }
    if (!c.lines.length) { toast('لا أصناف مسعّرة في هذا الطلب — أضفها بيدك', { kind: 'info', ms: 4500 }); }
    if (cart.lines.length) { await app.sales.hold(serialize(), cart.customer ? cart.customer.name : cart.name || null); paintHeld(); toast('عُلّقت السلة الجارية — تجدها في «معلّقة»', { kind: 'info', ms: 3500 }); }
    cart = { ...empty(), lines: c.lines, name: c.name, raff: c.raff, discount: c.discount };
    changed();
    // موديل بمقاسات: المتجر لا يذكر المقاس — نسأل، والسعر كما رآه الزبون
    for (const [i, x] of (c.choose || []).entries()) {
      const p = await app.db.products.get(x.product_id);
      const k = p && await pickVariant(p, { title: `${x.name} × ${formatQty(x.qty)} — أي مقاس؟` });
      const conv = k && inBase(k);
      if (!conv) { toast(`«${x.name}» لم يُضف — اسأل الزبون عن مقاسه ثم أضفه`, { kind: 'info', ms: 6000 }); continue; }
      const s = await app.inventory.stockHere(k.id);
      const line = makeLine(conv.product, { qty: x.qty, avgCost: s ? s.avgCost : null, avgFine: s?.avgFine ?? null });
      cart.lines = [...cart.lines, { ...line, unit_price: x.price, key: `${k.id}:raffv${i}:custom` }];
      changed();
    }
    if (c.unpriced.length) toast(`«${c.unpriced[0]}»${c.unpriced.length > 1 ? ` و${c.unpriced.length - 1} غيره` : ''}: سعره عند الطلب — أضفه بسعره`, { kind: 'info', ms: 6000 });
  }

  // بعد الدفع: الفاتورة نفسها (بلا ربح — قد يراها الزبون)، وزر واحد لبيع جديد
  function done(r, opts = {}) {
    if (scanner) scanner.pause();
    showReceipt(r.invoice.id, { ...opts, onClose: () => { if (scanner) scanner.resume(); search.blur(); } });
  }

  // ---------- البدء ----------
  printer.warm().catch(() => {});
  paint();
  paintHeld();
  app.sales.loadCurrent().then(async (c) => {
    if (c && c.lines.length && !cart.lines.length) cart = fromSaved(c);
    if (cart.customer) loadSpecials().then(paintQuick);
    // أُغلق التطبيق قبل أن يُكتب ما أُزيل من سلة أُفرغت
    const left = await app.meta.get('cart:emptied', null);
    if (left && !emptied) { emptied = left; flushEmptied(); }
    // قادم من «بدّل ببضاعة أخرى» في المرتجع: رصيد المرتجع وزبونه. نمسحهما من العنوان حتى لا يتكررا عند إعادة الفتح
    const amount = Number(params.exchange);
    if (Number.isSafeInteger(amount) && amount > 0) cart.exchange = { amount, number: params.ref || null };
    if (params.customer) { const cu = await app.db.customers.get(params.customer); if (cu && !cu.deleted) { cart.customer = { id: cu.id, name: cu.name, phone: cu.phone }; await customerPrices(); } }
    if (params.exchange || params.customer) { history.replaceState(null, '', '#/sale'); app.sales.saveCurrent(serialize()); }
    // قادم من «عدّل الفاتورة» في سجل الفواتير أو كشف الزبون
    if (params.edit) { history.replaceState(null, '', '#/sale'); await startEdit(params.edit); }
    // قادم من «حوّله إلى فاتورة» في طلبات متجر رفّ
    if (params.raff) { history.replaceState(null, '', '#/sale'); await startRaffOrder(params.raff); }
    // قادم من «سلّمها واقبض الباقي» في دفتر الطلبيات
    if (params.order) { history.replaceState(null, '', '#/sale'); await startOrder(params.order); }
    if (params.quote) { history.replaceState(null, '', '#/sale'); await startQuote(params.quote, params.fresh === '1'); }
    paint();
  });
  setTimeout(async () => {
    await loadProducts();
    // قادم من مسح القارئ في شاشة أخرى («بِعه الآن»): الصنف يدخل السلة مباشرة
    if (params.scan) { history.replaceState(null, '', '#/sale'); onCode(params.scan); }
    // قادم من بطاقة الجهاز («بِعه الآن»)
    if (params.serial) { history.replaceState(null, '', '#/sale'); addBySerial(params.serial, params.product || null); }
    // قادم من البحث الشامل («بِعه»): الصنف يدخل السلة مباشرة
    if (params.add) { history.replaceState(null, '', '#/sale'); const p = byId.get(params.add); if (p) addProduct(p); }
    if (params.manual) { history.replaceState(null, '', '#/sale'); openManualSheet(); }
  }, 0);
  // الحاسوب: قارئ باركود USB بدل الكاميرا، والمؤشر في البحث جاهز للكتابة
  if (isDesktop()) { cameraOn = false; camBtn.hidden = true; setTimeout(() => search.focus(), 50); }
  if (cameraOn) startCam(); else scanBox.hidden = true;
  const offKeys = listenKeyScanner(onCode);
  // لوحة المفاتيح (الحاسوب): البيع كله بلا فأرة
  const offShortcuts = pageShortcuts([
    { key: 'F10', label: 'ادفع', run: pay },
    ...(direct ? [{ key: 'F5', label: 'بيع نقدًا مباشرة', run: directCash }] : []),
    ...(app.can('discount') ? [{ key: 'F4', label: 'خصم على الفاتورة', run: openDiscount }] : []),
    { key: 'F6', label: 'اختر الزبون', run: chooseCustomer },
    ...(app.can('discount') ? [{ key: 'F7', label: 'مبلغ بلا صنف', run: openCustom }] : []),
    { key: 'Ctrl+M', label: 'فاتورة يدوية (اكتب الأصناف بيدك)', run: () => openManualSheet() },
    { key: 'F8', label: 'علّق السلة', run: holdCart },
    { key: 'F9', label: 'السلال المعلّقة', run: openHeld },
    { key: 'Escape', run: () => { search.value = ''; closeResults(); search.focus(); } },
  ]);
  const off = bus.on('data', (e) => { if (e.tables.includes('products') || e.tables.includes('movements')) loadProducts(); if (e.tables.includes('customer_prices')) loadSpecials(true).then(paintQuick); });
  el.dataset.openMs = String(Math.round(performance.now() - t0));
  return () => { if (!paidShown) customerDisplay.show({ kind: 'idle' }); off(); offKeys(); offShortcuts(); stopCam(); clearTimeout(saveTimer); flushEmptied(); app.sales.saveCurrent(serialize()); };
}

function readPref() {
  // نسخة الويب على حاسوب (فأرة): الكاميرا مطفأة حتى يشغّلها، فالقارئ USB هو المعتاد
  const pc = (globalThis.CASHIER_CONFIG || {}).flavor === 'web' && globalThis.matchMedia?.('(pointer:fine)').matches;
  try { const v = localStorage.getItem(PREF); return v ? v !== 'off' : !pc; } catch { return !pc; }
}
function writePref(on) {
  try { localStorage.setItem(PREF, on ? 'on' : 'off'); } catch { /* */ }
}
