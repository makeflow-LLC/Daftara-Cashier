// منطق الأصناف النقي: الباركود، الباركود الداخلي، البحث بالعربية، التحقق من الحقول، هامش الربح.
import { divRound } from './money.js';
import { COST_SCALE } from './stock.js';

/** ينظّف الباركود كما تقرؤه الكاميرا أو يكتبه البائع: أرقام عربية → غربية، بلا مسافات. */
export function normalizeBarcode(raw) {
  return String(raw ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\s+/g, '')
    .trim();
}

/** رقم التحقق لـ EAN-8 / EAN-13 / UPC-A (لأي طول، على الأرقام قبل الأخير). */
export function checkDigit(digits) {
  let s = 0;
  const n = digits.length;
  for (let i = 0; i < n; i++) {
    const d = Number(digits[n - 1 - i]);
    s += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (s % 10)) % 10;
}

/** هل هو باركود EAN/UPC صحيح؟ (يكشف الأخطاء في الكتابة اليدوية) */
export function isValidEan(code) {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  return checkDigit(code.slice(0, -1)) === Number(code[code.length - 1]);
}

/** باركود قابل للحفظ: 4 إلى 64 حرفًا/رقمًا (يقبل CODE128 و QR القصير أيضًا). */
export function isAcceptableBarcode(code) {
  return /^[0-9A-Za-z\-.]{4,64}$/.test(code);
}

// الباركود الداخلي للأصناف بلا باركود: EAN-13 يبدأ بـ 2 (نطاق مخصّص للاستعمال داخل المحل، لا يتعارض
// مع أي منتج تجاري). 2 + حرف الجهاز (رقمين) + تسلسل 9 أرقام + رقم تحقق — فريد حتى بين جهازين بلا إنترنت.
export const INTERNAL_PREFIX = '2';

export function internalBarcode(devicePrefix, seq) {
  const dev = String(devicePrefix.split('').reduce((a, c) => a * 26 + (c.charCodeAt(0) - 64), 0) % 100).padStart(2, '0');
  const body = INTERNAL_PREFIX + dev + String(seq % 1e9).padStart(9, '0');
  return body + checkDigit(body);
}

export function isInternalBarcode(code) {
  return code.length === 13 && code[0] === INTERNAL_PREFIX && isValidEan(code);
}

/** باركود يُشارك في الكتالوج المشترك؟ (الحقيقي فقط: لا الداخلي ولا القصير) */
export function isShareableBarcode(code) {
  return isAcceptableBarcode(code) && !isInternalBarcode(code) && /^\d{8,14}$/.test(code);
}

// ---------- البحث بالعربية ----------
/** يوحّد الكتابة: بلا تشكيل، أ إ آ ← ا، ة ← ه، ى ← ي، ؤ ← و، ئ ← ي، أرقام غربية، حروف صغيرة. */
export function normalizeArabic(s) {
  return String(s ?? '')
    .replace(/[ً-ٰٟـ]/g, '') // التشكيل والتطويل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** «السكر» ← «سكر»: البحث لا يفرّق بين الاسم بأل التعريف وبدونها (الكلمة القصيرة تبقى كما هي). */
const bare = (w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w);

/**
 * يطابق كل كلمة من البحث مع الاسم (بأي ترتيب)، أو الباركود. يرجع درجة (0 = لا تطابق) للترتيب:
 * بداية الاسم أعلى من بداية كلمة فيه، وهذه أعلى من وسط كلمة. يكفي حرف واحد.
 *   - «سكر» تجد «السكر الأبيض»، و«السكر» تجد «سكر ناعم» (أل التعريف لا تهم).
 *   - «كوكاكولا» تجد «كوكا كولا» والعكس (المسافات لا تهم إن لم تطابق الكلمات).
 */
export function matchScore(query, product) {
  const q = normalizeArabic(query);
  if (!q) return 1;
  const digits = q.replace(/\s/g, '');
  if (product.barcode && product.barcode.includes(digits)) return 50;
  if (extraCodes(product).some((c) => c.includes(digits))) return 50;
  const name = normalizeArabic(product.name);
  const tokens = name.split(' ');
  const bares = tokens.map(bare);
  let score = 0;
  for (const w of q.split(' ')) {
    const b = bare(w);
    let best = 0;
    if (name.startsWith(w) || bares[0].startsWith(b)) best = 10;
    else if (tokens.some((t) => t.startsWith(w)) || bares.some((t) => t.startsWith(b))) best = 6;
    else if (name.includes(w) || name.includes(b)) best = 2;
    if (!best) { score = 0; break; }
    score += best;
  }
  if (score) return score;
  // لا تطابق بالكلمات: نقارن بلا مسافات («كوكاكولا» / «كوكا كولا»)
  const flat = name.replace(/ /g, '');
  const i = digits.length >= 2 ? flat.indexOf(digits) : -1;
  return i < 0 ? 0 : i === 0 ? 3 : 1;
}

/**
 * يرتّب ويرشّح قائمة أصناف حسب البحث. rank(product) اختياري: رقم أكبر = أولًا عند تساوي الدرجة
 * (الأكثر مبيعًا)، وبلا نص بحث يرتّب به القائمة كلها.
 */
export function searchProducts(products, query, limit = Infinity, rank = null) {
  const byRank = (a, b) => (rank ? rank(b) - rank(a) : 0) || a.name.localeCompare(b.name, 'ar');
  if (!normalizeArabic(query)) return (rank ? products.slice().sort(byRank) : products).slice(0, limit);
  return products
    .map((p) => [matchScore(query, p), p])
    .filter(([s]) => s > 0)
    .sort((a, b) => b[0] - a[0] || byRank(a[1], b[1]))
    .slice(0, limit)
    .map(([, p]) => p);
}

// ---------- تصفية القائمة ----------
/** تصفيات قائمة الأصناف (فوق التصنيف والبحث). test(product, level): level = 'out' | 'low' | null من المخزون. */
export const PRODUCT_FILTERS = [
  { id: 'low', label: 'ناقص', test: (p, level) => level === 'low' },
  { id: 'out', label: 'نفد', test: (p, level) => level === 'out' },
  { id: 'nobarcode', label: 'بلا باركود', test: (p) => !p.barcode },
  { id: 'quick', label: 'أزرار البيع', test: (p) => !!p.is_quick },
  { id: 'noprice', label: 'بلا سعر', test: (p) => !(p.sell_price > 0) },
  { id: 'nocost', label: 'بلا تكلفة', test: (p) => !(p.cost_price > 0) },
];

/** يطبّق تصنيفًا وتصفية على القائمة. levelOf(product) يرجع مستوى المخزون. counts: عدد كل تصفية داخل التصنيف. */
export function filterProducts(products, { category = '', filter = '', levelOf = () => null } = {}) {
  const inCat = category ? products.filter((p) => p.category_id === category) : products;
  const counts = {};
  for (const f of PRODUCT_FILTERS) counts[f.id] = 0;
  for (const p of inCat) { const lv = levelOf(p); for (const f of PRODUCT_FILTERS) if (f.test(p, lv)) counts[f.id] += 1; }
  const f = PRODUCT_FILTERS.find((x) => x.id === filter);
  return { rows: f ? inCat.filter((p) => f.test(p, levelOf(p))) : inCat, counts, total: inCat.length };
}

/** عدد ما بِيع من كل صنف من حركات المخزون (type = 'sale'): Map(product_id → عدد مرات البيع). للترتيب «الأكثر مبيعًا أولًا». */
export function salesRank(movements) {
  const m = new Map();
  for (const x of movements) if (x.type === 'sale' && x.product_id) m.set(x.product_id, (m.get(x.product_id) || 0) + 1);
  return m;
}

// ---------- باركودات أخرى للصنف نفسه ----------
// العلبة نفسها تأتي بباركودين (مصنع آخر، تصميم جديد، عرض): products.extra_codes قائمة أرقام غير باركوده الأول، أو null.
export const EXTRA_CODES_MAX = 20;
export const extraCodes = (p) => (p && Array.isArray(p.extra_codes) ? p.extra_codes : []);
/** { barcode, extra_codes } بلا تكرار ولا فراغ. صنف بلا باركود أول: أول ما في القائمة يصير هو. */
export function splitCodes(main, extras) {
  const list = [...new Set([main, ...(Array.isArray(extras) ? extras : [])].map((c) => (c ? normalizeBarcode(c) : '')).filter(Boolean))];
  return { barcode: list[0] || null, extra_codes: list.length > 1 ? list.slice(1) : null };
}

// ---------- التحقق ----------
/** يرجع قائمة أخطاء بالعربية (فارغة = صالح) وتحذيرات لا تمنع الحفظ. */
export function validateProduct(p) {
  const errors = {};
  const warnings = [];
  if (!p.name || !String(p.name).trim()) errors.name = 'اكتب اسم الصنف';
  else if (String(p.name).trim().length > 120) errors.name = 'الاسم طويل جدًا';
  if (p.sell_price === null || p.sell_price === undefined || !Number.isSafeInteger(p.sell_price) || p.sell_price < 0) errors.sell_price = 'سعر البيع غير صحيح';
  if (!Number.isSafeInteger(p.cost_price) || p.cost_price < 0) errors.cost_price = 'سعر التكلفة غير صحيح';
  if (p.barcode && !isAcceptableBarcode(p.barcode)) errors.barcode = 'الباركود غير صحيح';
  const bad = extraCodes(p).find((c) => !isAcceptableBarcode(c));
  if (bad) errors.barcode = `الباركود الآخر «${bad}» غير صحيح`;
  else if (extraCodes(p).length > EXTRA_CODES_MAX) errors.barcode = `حتى ${EXTRA_CODES_MAX} باركودًا آخر للصنف الواحد`;
  if (!errors.sell_price && !errors.cost_price && p.cost_price > 0 && p.sell_price > 0 && p.sell_price < p.cost_price) {
    warnings.push('سعر البيع أقل من التكلفة — ستبيع بخسارة');
  }
  // سعر الجملة اختياري (null)؛ إن كُتب فمبلغ صحيح، والعادة أن يكون بين التكلفة وسعر المفرق
  const w = p.wholesale_price;
  if (w !== null && w !== undefined && (!Number.isSafeInteger(w) || w < 0)) errors.wholesale_price = 'سعر الجملة غير صحيح';
  else if (w > 0 && !errors.sell_price) {
    if (p.sell_price > 0 && w > p.sell_price) warnings.push('سعر الجملة أعلى من سعر المفرق — راجعه');
    else if (p.cost_price > 0 && w < p.cost_price) warnings.push('سعر الجملة أقل من التكلفة — ستبيع الجملة بخسارة');
  }
  return { ok: Object.keys(errors).length === 0, errors, warnings };
}

/** هامش الربح بنقاط الأساس من سعر البيع (2500 = 25%). null إن لم يُعرف. */
export function marginBp(cost, sell) {
  if (!sell || !cost) return null;
  return divRound((sell - cost) * 10000, sell);
}

/** يتحقق من عبوة: اسم ومعامل أكبر من 1 (كرتونة = 24 قطعة). */
export function validatePack(u) {
  if (!u.name || !String(u.name).trim()) return 'اكتب اسم العبوة';
  if (!Number.isSafeInteger(u.factor) || u.factor <= 1000) return 'عدد القطع في العبوة يجب أن يكون أكثر من 1';
  if (u.barcode && !isAcceptableBarcode(u.barcode)) return 'باركود العبوة غير صحيح';
  if (u.wholesale_price !== null && u.wholesale_price !== undefined && (!Number.isSafeInteger(u.wholesale_price) || u.wholesale_price < 0)) return 'سعر جملة العبوة غير صحيح';
  return null;
}

/**
 * أسعار «بالكرتونة»: التاجر يكتب سعر العبوة (بيع وتكلفة) وكميتها، والتطبيق يقسم.
 * count و qty بالألف (QTY_SCALE)، والأسعار بأصغر وحدة. يرجع سعر القطعة وتكلفتها والكمية بالقطع.
 */
export function packToPiece({ count, sell, cost = 0, qty = 0 }) {
  if (!(count > 1000)) return null;
  const per = (v) => Math.round((v * 1000) / count);
  return {
    sell: sell === null || sell === undefined ? null : per(sell),
    cost: per(cost || 0),
    // بأجزاء الأغورة: 5.00 ÷ 144 = 3.472 (stock.js fineCost)
    costFine: Math.round(((cost || 0) * 1000 * COST_SCALE) / count),
    qty: Math.round(((qty || 0) * count) / 1000),
  };
}

/**
 * تعديل صنف مفتوح بسعر عبوته: سعر القطعة وسعر جملتها بعد الحفظ (نقي).
 * الصنف كما فُتح: pack عبوته، piece سعر القطعة، wholesale سعر جملتها. وما في الخانات الآن: count، sell سعر العبوة،
 * own سعر القطعة المنفردة (null = فارغة: يُحسب من العبوة)، whole سعر جملة العبوة.
 * سعر القطعة الخاص لا يُعاد حسابه من سعر العبوة: كان حفظ أي تعديل (ملاحظة، تصنيف) يغيّر 4.00 إلى 3.33.
 */
export function editedPack({ pack, wholesale = null, count, sell, own = null, whole = null }) {
  const shown = pack ? pack.wholesale_price || (wholesale ? Math.round((wholesale * pack.factor) / 1000) : null) : null;
  const same = !!pack && pack.factor === count && (whole || null) === shown;
  return {
    sell: Number.isSafeInteger(own) ? own : packToPiece({ count, sell }).sell,
    wholesale: same ? wholesale : whole ? Math.round((whole * 1000) / count) : null,
  };
}

/** سعر القطعة إن كان خاصًا (لا سعر العبوة ÷ العدد)، وإلا null. */
export function ownPiecePrice(sell, pack) {
  if (!pack || !Number.isSafeInteger(pack.sell_price) || !Number.isSafeInteger(sell)) return null;
  return packToPiece({ count: pack.factor, sell: pack.sell_price }).sell === sell ? null : sell;
}

/**
 * هل بقيت الكمية في بطاقة الصنف كما فُتحت؟ عندها لا تُكتب: ما بيع والبطاقة مفتوحة (هنا أو على جهاز آخر) كان يرجع
 * إلى المخزون. touched: كتب في خانتها. بطاقة الكرتونة تعرض السالب صفرًا.
 */
export function sameStock(qty, opened, touched) {
  return qty === opened || (!touched && qty === Math.max(0, opened));
}

/** يضيف العبوة إلى قائمة عبوات الصنف أو يحدّثها إن وُجدت بنفس الاسم (لتُباع بسعرها). barcode: undefined = لا تغيير. */
export function upsertPack(packs, { name, count, sell, barcode, makeId }) {
  const list = (packs || []).map((p) => ({ ...p }));
  const i = list.findIndex((p) => p.name.trim() === name.trim());
  const code = barcode === undefined ? undefined : (normalizeBarcode(barcode) || null);
  if (i >= 0) list[i] = { ...list[i], factor: count, sell_price: sell, ...(code === undefined ? {} : { barcode: code }) };
  else list.push({ id: makeId(), name: name.trim(), factor: count, barcode: code ?? null, sell_price: sell });
  return list;
}

/**
 * صنف يُدخَل بعبوته (كرتونة فيها 24 قطعة، كروز فيه 10 علب): للعبوة باركودها وللقطعة المنفردة باركود آخر.
 * الممسوح أولًا هو باركود العبوة فيُحفظ للعبوة، وباركود القطعة يُحفظ للصنف نفسه — فيُعرف الاثنان عند البيع:
 * مسح الكرتونة يبيع كرتونة بسعرها، ومسح القطعة يبيع قطعة من نفس الصنف والمخزون.
 * pieceSell (اختياري): سعر القطعة المنفردة إن اختلف عن سعر العبوة ÷ العدد.
 * يرجع { sell, cost, qty, barcode, packs } بالقطعة، أو { error } بالعربية.
 */
export function packEntry({ packs = [], name, count, sell, cost = 0, qty = 0, packBarcode = null, pieceBarcode = null, pieceSell = null, makeId }) {
  const per = packToPiece({ count, sell, cost, qty });
  if (!per) return { error: 'اكتب كم قطعة في العبوة (أكثر من 1)' };
  const packCode = normalizeBarcode(packBarcode) || null;
  const pieceCode = normalizeBarcode(pieceBarcode) || null;
  if (packCode && pieceCode && packCode === pieceCode) return { error: 'باركود القطعة المنفردة هو نفسه باركود العبوة — امسح قطعة واحدة من داخلها' };
  return {
    sell: Number.isSafeInteger(pieceSell) && pieceSell >= 0 ? pieceSell : per.sell,
    cost: per.cost,
    costFine: per.costFine,
    qty: per.qty,
    barcode: pieceCode,
    packs: upsertPack(packs, { name, count, sell, barcode: packCode, makeId }),
  };
}
