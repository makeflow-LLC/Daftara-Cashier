// العملات وأسعار الصرف. سعر الصرف عدد صحيح بالمليون (RATE_SCALE):
// 1 دولار = 3.65 شيكل → 3650000. لا float.
import { divRound, formatDecimal, parseDecimal, assertInt } from './money.js';
import { costFields, fineCost } from './stock.js';

export const RATE_SCALE = 1_000_000;

// العملات المعروفة: الأساسية (شيكل) والدولار والدينار، ثم عملات شائعة يضيفها صاحب المحل بضغطة.
const BUILTIN = [
  { code: 'ILS', symbol: '₪', name: 'شيكل', minor: 2 },
  { code: 'USD', symbol: '$', name: 'دولار', minor: 2 },
  { code: 'JOD', symbol: 'د.أ', name: 'دينار', minor: 3 },
];
export const PRESET_CURRENCIES = Object.freeze([
  { code: 'EUR', symbol: '€', name: 'يورو', minor: 2 },
  { code: 'EGP', symbol: 'ج.م', name: 'جنيه مصري', minor: 2 },
  { code: 'SAR', symbol: 'ر.س', name: 'ريال سعودي', minor: 2 },
  { code: 'AED', symbol: 'د.إ', name: 'درهم إماراتي', minor: 2 },
  { code: 'QAR', symbol: 'ر.ق', name: 'ريال قطري', minor: 2 },
  { code: 'KWD', symbol: 'د.ك', name: 'دينار كويتي', minor: 3 },
  { code: 'BHD', symbol: 'د.ب', name: 'دينار بحريني', minor: 3 },
  { code: 'OMR', symbol: 'ر.ع', name: 'ريال عماني', minor: 3 },
  { code: 'GBP', symbol: '£', name: 'جنيه إسترليني', minor: 2 },
  { code: 'TRY', symbol: '₺', name: 'ليرة تركية', minor: 2 },
  { code: 'IQD', symbol: 'د.ع', name: 'دينار عراقي', minor: 0 },
  { code: 'LBP', symbol: 'ل.ل', name: 'ليرة لبنانية', minor: 0 },
  { code: 'SYP', symbol: 'ل.س', name: 'ليرة سورية', minor: 0 },
].map((c) => Object.freeze(c)));

/**
 * سجل العملات: المعروفة دائمًا، وما عرّفه صاحب المحل بنفسه (settings.currencies) يُضاف عند تحميل المحل
 * (setShopCurrencies). CURRENCIES[code] يبقى صالحًا لكل عملة ظهرت في أي سجل، حتى بعد إخفائها.
 */
export const CURRENCIES = {};
for (const c of [...BUILTIN, ...PRESET_CURRENCIES]) CURRENCIES[c.code] = Object.freeze({ ...c });
const KNOWN = new Set(Object.keys(CURRENCIES));

export const DEFAULT_CURRENCY = 'ILS';
/** العملات الإضافية حين لم يختر صاحب المحل غيرها (كما كانت قبل إضافة العملات). */
export const EXTRA_CURRENCIES = ['USD', 'JOD'];
export const MAX_SHOP_CURRENCIES = 12;

/** تعريف عملة صالح: { code, symbol, name, minor } أو null. */
export function cleanCurrency(c) {
  if (!c || typeof c !== 'object') return null;
  const code = String(c.code || '').trim().toUpperCase();
  const name = String(c.name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  const symbol = String(c.symbol || '').trim().slice(0, 6);
  const minor = Number(c.minor);
  if (!/^[A-Z][A-Z0-9]{2,5}$/.test(code) || !name || !symbol || ![0, 1, 2, 3].includes(minor)) return null;
  return { code, symbol, name, minor };
}

/**
 * عملات المحل الإضافية (غير الأساسية) كما في الإعدادات: settings.currencies = [{ code, symbol, name, minor, off }].
 * لم تُحفظ بعد ← الدولار والدينار. off: أخفاها صاحب المحل (تبقى معرّفة لتُقرأ السجلات القديمة).
 * يرجع { active: [عملة], all: [عملة] } بلا الأساسية.
 */
export function shopCurrencies(settings, base = DEFAULT_CURRENCY) {
  const saved = settings && Array.isArray(settings.currencies) ? settings.currencies : null;
  const list = saved
    ? saved.map((c) => { const x = cleanCurrency(KNOWN.has(String(c && c.code)) ? { ...CURRENCIES[c.code], ...c, code: c.code, minor: CURRENCIES[c.code].minor } : c); return x ? { ...x, off: !!c.off } : null; }).filter(Boolean)
    : EXTRA_CURRENCIES.map((code) => ({ ...CURRENCIES[code], off: false }));
  const seen = new Set([base]);
  const all = list.filter((c) => !seen.has(c.code) && seen.add(c.code));
  return { all, active: all.filter((c) => !c.off) };
}

/** يسجّل عملات المحل التي عرّفها بنفسه، فتُقرأ وتُكتب بها المبالغ في كل مكان. */
export function setShopCurrencies(settings, base = DEFAULT_CURRENCY) {
  for (const code of Object.keys(CURRENCIES)) if (!KNOWN.has(code)) delete CURRENCIES[code];
  for (const c of shopCurrencies(settings, base).all) {
    if (!KNOWN.has(c.code)) CURRENCIES[c.code] = Object.freeze({ code: c.code, symbol: c.symbol, name: c.name, minor: c.minor });
  }
}

/** رمز لعملة يعرّفها صاحب المحل بنفسه (اسم ورمز من عنده): X01، X02… لا يتكرر. */
export function customCode(existing) {
  const used = new Set(existing.map((c) => c.code));
  for (let i = 1; i < 1000; i++) {
    const code = `X${String(i).padStart(2, '0')}`;
    if (!used.has(code) && !KNOWN.has(code)) return code;
  }
  return null;
}

/**
 * سعر الصنف بالعملة الأساسية: صنف مسعّر بالدولار (10$) يُباع بالشيكل بسعر الصرف (36.50 ₪).
 * يرجع { product, pack } بنسخ أسعار البيع والتكلفة فيها محوّلة (currency = الأساسية، وprice_currency عملته الأصلية)،
 * أو { error } حين لا سعر صرف لعملته. صنف بالعملة الأساسية يرجع كما هو.
 */
export function productInBase(product, { base = DEFAULT_CURRENCY, rates = {}, pack = null } = {}) {
  const cur = product.currency || base;
  if (cur === base) return { product, pack };
  const rate = rates ? rates[cur] : null;
  const c = CURRENCIES[cur];
  if (!c) return { error: `عملة الصنف «${product.name}» غير معروفة` };
  if (!Number.isSafeInteger(rate) || rate <= 0) return { error: `«${product.name}» مسعّر بالـ${c.name}: اكتب سعر صرفه أولًا (الإعدادات ← العملات وأسعار الصرف)` };
  const conv = (v) => (Number.isSafeInteger(v) ? convertToBase(v, cur, rate, base) : v);
  const cost = Number.isSafeInteger(product.cost_price) ? costFields(conv(fineCost(product.cost_price, product.cost_milli)), 'cost_price') : {};
  return {
    product: { ...product, currency: base, sell_price: conv(product.sell_price), wholesale_price: conv(product.wholesale_price), ...cost, price_currency: cur },
    pack: pack ? { ...pack, sell_price: conv(pack.sell_price), wholesale_price: conv(pack.wholesale_price) } : pack,
  };
}

export function currency(code) {
  const c = CURRENCIES[code];
  if (!c) throw new RangeError(`unknown currency ${code}`);
  return c;
}

/** تعريف عملة للعرض: عملة لم تعد معرّفة (حُذف تعريفها) تُعرض برمزها بدل أن يتعطل العرض. */
export function currencyOrCode(code) {
  return CURRENCIES[code] || { code: String(code || ''), symbol: String(code || ''), name: String(code || ''), minor: 2 };
}

/** "12.5" بالعملة code → أصغر وحدة (1250 أغورة). */
export function parseMoney(text, code = DEFAULT_CURRENCY) {
  return parseDecimal(text, currency(code).minor);
}

/** 1250 → "12.50 ₪" (أرقام غربية دائمًا). */
export function formatMoney(minor, code = DEFAULT_CURRENCY, { symbol = true, trim = false } = {}) {
  const c = currencyOrCode(code);
  const s = formatDecimal(minor, c.minor, { trim });
  return symbol ? `${s} ${c.symbol}` : s;
}

/** "3.65" → 3650000 */
export function parseRate(text) {
  const r = parseDecimal(text, 6);
  return r && r > 0 ? r : null;
}

/**
 * يحوّل مبلغًا (بأصغر وحدة) من عملة إلى العملة الأساسية بسعر صرف (عدد العملة الأساسية لكل 1 من العملة).
 * convertToBase(1000 سنت = 10$, 'USD', 3650000, 'ILS') → 3650 أغورة.
 */
export function convertToBase(amountMinor, fromCode, rate, baseCode = DEFAULT_CURRENCY) {
  assertInt(amountMinor); assertInt(rate, 'rate');
  if (fromCode === baseCode) return amountMinor;
  const from = currency(fromCode), base = currency(baseCode);
  const num = BigInt(amountMinor) * BigInt(rate) * 10n ** BigInt(base.minor);
  const den = 10n ** BigInt(from.minor) * BigInt(RATE_SCALE);
  return Number(divRound(num, den));
}

/** العكس: مبلغ بالعملة الأساسية → العملة الأخرى. */
export function convertFromBase(baseMinor, toCode, rate, baseCode = DEFAULT_CURRENCY) {
  assertInt(baseMinor); assertInt(rate, 'rate');
  if (toCode === baseCode) return baseMinor;
  const to = currency(toCode), base = currency(baseCode);
  const num = BigInt(baseMinor) * BigInt(RATE_SCALE) * 10n ** BigInt(to.minor);
  const den = BigInt(rate) * 10n ** BigInt(base.minor);
  return Number(divRound(num, den));
}

/**
 * المطلوب بعملة أخرى: أقل مبلغ بها يغطي baseMinor (يُقرَّب للأعلى بأصغر وحدة فيها، فلا ينقص الإجمالي).
 * 150 ₪ بسعر 3.65 → 41.10 $ (41.0958… للأعلى).
 */
export function dueInCurrency(baseMinor, code, rate, baseCode = DEFAULT_CURRENCY) {
  assertInt(baseMinor); assertInt(rate, 'rate');
  if (code === baseCode) return baseMinor;
  const to = currency(code), base = currency(baseCode);
  const num = BigInt(baseMinor) * BigInt(RATE_SCALE) * 10n ** BigInt(to.minor);
  const den = BigInt(rate) * 10n ** BigInt(base.minor);
  let q = num / den;
  if (q * den < num) q += 1n;
  // التقريب للأعلى قد لا يكفي بعد تقريب التحويل العكسي: نتأكد أنه يغطي المطلوب
  let v = Number(q);
  while (convertToBase(v, code, rate, baseCode) < baseMinor) v += 1;
  return v;
}

/** سعر الصرف نصًا: 3650000 → «3.65». */
export function rateText(rate) {
  return formatDecimal(rate, 6, { trim: true, group: false });
}
