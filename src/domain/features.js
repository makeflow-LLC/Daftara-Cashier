// الميزات الاختيارية ونوع المحل. كل ميزة اختيارية تُفعَّل وتُطفأ من الإعدادات،
// وحين تُطفأ تختفي تمامًا من الواجهة. عند الإعداد الأول يختار صاحب المحل نوعه
// فنفعّل ما يناسبه فقط.

export const FEATURES = Object.freeze({
  units:        { name: 'البيع بالمتر والوزن والعبوات', hint: 'متر، كيلو، أوقية، غرام، لتر، وكرتونة = عدة قطع' },
  expiry:       { name: 'تواريخ الانتهاء', hint: 'تاريخ لكل دفعة تشتريها، وكم بقي من كل تاريخ، وتنبيه قبل الانتهاء بـ 30 يومًا' },
  images:       { name: 'صور الأصناف', hint: 'صورة للصنف تظهر في البيع والقوائم' },
  multiCurrency:{ name: 'عملات إضافية', hint: 'دولار ودينار بسعر صرف تحدده أنت' },
  splitPayment: { name: 'تقسيم الدفع', hint: 'جزء نقدًا وجزء تحويل أو آجل' },
  labels:       { name: 'ملصقات الباركود', hint: 'طباعة باركود داخلي للأصناف بلا باركود' },
  stockCount:   { name: 'جرد المخزون', hint: 'عدّ البضاعة ومقارنتها بالمسجّل' },
  quickItems:   { name: 'أزرار البيع السريع', hint: 'أصناف بلا باركود بضغطة واحدة' },
  wholesale:    { name: 'سعر الجملة', hint: 'سعر ثانٍ للصنف ولكرتونته، تبيع به لزبائن الجملة بضغطة أو لزبون معلَّم «زبون جملة»' },
  directSale:   { name: 'البيع المباشر (نقدًا بضغطة)', hint: 'زر «نقدًا» في شاشة البيع يحفظ الفاتورة فورًا: بلا نافذة دفع ولا انتظار — للزحمة' },
  quotes:       { name: 'عروض الأسعار', hint: 'احفظ السلة عرض سعر برقم ومدة، أرسله للزبون واتساب أو اطبعه، وحوّله فاتورة بضغطة حين يوافق' },
  installments: { name: 'التقسيط', hint: 'قسّط دين الزبون أقساطًا شهرية أو أسبوعية بمواعيد، مع تنبيه بالمتأخر وتذكير واتساب وجدول أقساط للزبون' },
  loyalty:      { name: 'نقاط الولاء', hint: 'الزبون يجمع نقاطًا مع كل شراء ويصرفها خصمًا' },
  orders:       { name: 'دفتر الطلبيات', hint: 'طلبية تُستلم الآن وتُسلَّم لاحقًا: تفاصيلها وعربونها وموعدها، ومتابعتها حتى التسليم — للمطابع والخياطة والصيانة' },
  serials:      { name: 'أرقام الأجهزة (IMEI والسيريال)', hint: 'رقم خاص لكل جهاز من الموديل نفسه: تعرف لمن بِيع ومتى وممّن اشتريته، ويُكتب مع الضمان على الفاتورة — للجوالات والأجهزة' },
  variants:     { name: 'المقاسات والألوان', hint: 'تيشيرت بثلاثة ألوان وأربعة مقاسات = موديل واحد، ولكل مقاس ولون كميته وباركوده — للملابس والأحذية' },
  auditor:      { name: 'المدقق المالي الذكي (تجريبي)', hint: 'يفحص آخر 90 يومًا ويقول أين ضاع مالك وبكم، ومع كل نتيجة زر يصلحها — لصاحب المحل وحده' },
  accounting:   { name: 'المحاسبة والصناديق والشيكات', hint: 'سندات قبض وصرف، خزنة وحسابات بنك، شيكات بمواعيدها، وميزان المراجعة للمحاسب' },
});

export const SHOP_TYPES = Object.freeze({
  grocery:     { name: 'بقالة وسوبرماركت', icon: 'basket',
                 on: ['units', 'expiry', 'images', 'splitPayment', 'labels', 'stockCount', 'quickItems', 'accounting', 'wholesale', 'loyalty'] },
  clothing:    { name: 'ملابس وأحذية', icon: 'shirt',
                 on: ['images', 'splitPayment', 'labels', 'stockCount', 'accounting', 'orders', 'installments', 'loyalty', 'variants'] },
  fabrics:     { name: 'أقمشة', icon: 'ruler',
                 on: ['units', 'images', 'splitPayment', 'labels', 'stockCount', 'quickItems', 'accounting', 'orders', 'quotes'] },
  accessories: { name: 'جوالات وإكسسوارات', icon: 'phone',
                 on: ['images', 'multiCurrency', 'splitPayment', 'labels', 'stockCount', 'accounting', 'orders', 'quotes', 'installments', 'serials'] },
  pharmacy:    { name: 'صيدلية', icon: 'pill',
                 on: ['units', 'expiry', 'splitPayment', 'stockCount', 'accounting', 'loyalty'] },
  other:       { name: 'محل آخر', icon: 'store',
                 on: ['units', 'images', 'splitPayment', 'labels', 'stockCount', 'quickItems', 'accounting', 'orders', 'wholesale', 'quotes', 'installments', 'loyalty'] },
});

/** خريطة الميزات الافتراضية لنوع محل: { units: true, expiry: false, ... } */
export function presetFor(shopType) {
  const t = SHOP_TYPES[shopType] || SHOP_TYPES.other;
  const out = {};
  for (const key of Object.keys(FEATURES)) out[key] = t.on.includes(key);
  return out;
}

/** يدمج إعدادات محفوظة مع الافتراضي (ميزة جديدة تُضاف في نسخة لاحقة تأخذ قيمة نوع المحل). */
export function resolveFeatures(shopType, saved = {}) {
  const base = presetFor(shopType);
  for (const key of Object.keys(base)) if (typeof saved[key] === 'boolean') base[key] = saved[key];
  return base;
}

/** طرق الدفع الافتراضية لمحل جديد. fee_bp رسوم بنقاط الأساس (100 = 1%). */
export function defaultPaymentMethods() {
  return [
    { key: 'cash', name: 'نقدًا', kind: 'cash', fee_bp: 0 },
    { key: 'bank', name: 'تحويل بنكي', kind: 'transfer', fee_bp: 0 },
    ...KNOWN_WALLETS.map((name, i) => ({ key: `wallet${i + 1}`, name, kind: 'transfer', fee_bp: 0 })),
    { key: 'credit', name: 'آجل (دين)', kind: 'credit', fee_bp: 0 },
  ];
}

/** البطاقة (فيزا، ماستركارد): طريقة دفع للشراء حتى لو كانت موقوفة في البيع أو لم تُضف بعد. */
export const CARD_NAME = 'فيزا';
export const isCardMethod = (m) => !!m && m.kind === 'transfer' && /فيزا|بطاق[ةه]|ماستر|visa|master|credit card/i.test(m.name || '');
/**
 * طريقة كتبها صاحب المحل وهو يدفع («طريقة أخرى»): موقوفة في البيع ومعروضة في الشراء ودفعات التجار.
 * ترتيبها الثابت يميّزها عن طريقة أوقفها بنفسه، فتلك لا تعود.
 */
export const PAY_ONLY_SORT = 40;
export const isPayOnly = (m) => !!m && m.kind === 'transfer' && !m.active && m.sort === PAY_ONLY_SORT;
/**
 * طرق دفع صاحب المحل ومعها ما كتبه بنفسه والبطاقة: المفعّلة أولًا، ثم الموقوفة، ثم { card: true } بلا معرّف (تُضاف عند أول دفعة بها).
 * list: الطرق المعروضة، all: كل طرق المحل.
 */
export function withCard(list, all = list) {
  const own = all.filter((m) => !m.deleted && isPayOnly(m) && !isCardMethod(m) && !list.some((x) => x.id === m.id));
  if (own.length) list = [...list, ...own];
  if (list.some(isCardMethod)) return list;
  const off = all.find((m) => !m.deleted && isCardMethod(m));
  return [...list, off ? { ...off, card: true } : { id: null, name: CARD_NAME, kind: 'transfer', card: true }];
}

/** محافظ إلكترونية معروفة تُضاف بضغطة من شاشة طرق الدفع. */
export const KNOWN_WALLETS = Object.freeze(['محفظة بال باي', 'جوال باي', 'مالتشات', 'رفلكت']);

/** المحافظ المعروفة التي لم تُضف بعد (المقارنة بالاسم بعد حذف المسافات الزائدة). */
export function missingWallets(methods) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const have = new Set(methods.filter((m) => !m.deleted).map((m) => norm(m.name)));
  return KNOWN_WALLETS.filter((w) => !have.has(norm(w)));
}

export const DEFAULT_LOW_STOCK_THRESHOLD = 5;
export const EXPIRY_WARNING_DAYS = 30;
export const DEAD_STOCK_DAYS = 60;
export const TRIAL_DAYS = 30; // المرجع: domain/license.js
