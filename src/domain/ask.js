// «اسأل دفترة» (نقي): يفهم سؤالًا بالعربية (فصحى أو عامية) ويحدد المطلوب والمدة والاسم المقصود.
// كل شيء على الجهاز: لا إنترنت ولا خادم، وبيانات المحل لا تخرج منه. الإجابة تُحسب في features/ask.
import { normalizeArabic } from './product.js';

/** كلمات حشو تُحذف حين نستخرج اسم صنف أو زبون من السؤال. */
const FILLER = new Set(('كم قديش قديه اديش شو ايش ايه وش ماذا ما هو هي هل في فيه عندي عندنا عندك لي ليا الي الى على عليه عليها '
  + 'من مين عن او و يا لو سمحت بدي اريد اعرف اعطيني قلي قل لي خبرني اليوم امس امبارح هذا هذه الشهر الاسبوع السنه الماضي اللي فات '
  + 'باقي بقي ضايل ظايل متبقي موجود المخزون مخزون كميه الكميه سعر بكم ثمن حساب رصيد دين ديون الدين زبون الزبون صنف الصنف حبه حبات علبه كرتونه '
  + 'كيلو قطعه قطع المحل محل محلي بالمحل ايش فيه اكثر اقل احسن افضل اكبر الزبائن الزباين زباين واحد شخص').split(' ').map(normalizeArabic));

const has = (q, words) => words.some((w) => q.includes(normalizeArabic(w)));
/** كلمة بلا «ال» في أولها (السكر ← سكر) حين تبقى كلمة. */
const stem = (w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w);

/**
 * المدة من السؤال: { kind: today|yesterday|week|month|lastMonth|year, label } أو null إن لم تُذكر.
 */
export function parsePeriod(text) {
  const q = normalizeArabic(text);
  if (has(q, ['امس', 'امبارح', 'مبارح', 'البارحه'])) return { kind: 'yesterday', label: 'أمس' };
  if (has(q, ['الشهر الماضي', 'الشهر اللي فات', 'الشهر السابق', 'الشهر الفايت', 'الشهر المنصرم'])) return { kind: 'lastMonth', label: 'الشهر الماضي' };
  if (has(q, ['هذا الشهر', 'هالشهر', 'الشهر الحالي', 'من اول الشهر', 'هذا الشهر', 'بالشهر', 'الشهر'])) return { kind: 'month', label: 'هذا الشهر' };
  if (has(q, ['الاسبوع', 'هالاسبوع', 'جمعه', '7 ايام', 'سبع ايام', 'سبعه ايام'])) return { kind: 'week', label: 'آخر 7 أيام' };
  if (has(q, ['السنه', 'هالسنه', 'العام'])) return { kind: 'year', label: 'هذه السنة' };
  if (has(q, ['اليوم', 'هاليوم', 'النهارده', 'لهلا', 'لحد هلا', 'حتى الان'])) return { kind: 'today', label: 'اليوم' };
  return null;
}

/**
 * ما يمكن السؤال عنه. كل نية: id، كلمات تدل عليها (بعد التوحيد)، وزن، وهل تحتاج اسمًا (صنف/زبون).
 * الترتيب مهم عند التعادل: الأخص أولًا.
 */
export const INTENTS = [
  { id: 'help', words: ['شو بتعرف', 'ماذا تعرف', 'ساعدني', 'مساعده', 'شو اسال', 'ماذا اسال', 'امثله', 'شو بقدر اسال'] },
  { id: 'agenda', words: ['مواعيد', 'موعد', 'ينتظرني', 'شو عندي اليوم', 'مستحق', 'مستحقه', 'اقساط', 'قسط', 'شيكات', 'شيك', 'رواتب', 'راتب', 'طلبيات', 'طلبيه', 'لازم ادفع', 'شو علي اليوم'] },
  { id: 'lapsed', words: ['غابوا', 'غاب', 'انقطعوا', 'انقطع', 'ما رجعوا', 'ما عاد', 'بطلوا ييجوا', 'زبائن قدامى', 'ما اجوا'] },
  { id: 'peak', words: ['اي يوم', 'اي ساعه', 'اي وقت', 'اقوى', 'اضعف', 'ذروه', 'احسن يوم', 'افضل يوم', 'اقوى يوم', 'اضعف يوم', 'احسن ساعه', 'افضل وقت', 'اقوى ساعه', 'امتى ببيع', 'متى ابيع', 'زحمه', 'وقت البيع'] },
  { id: 'staff', words: ['موظف', 'موظفين', 'الموظفين', 'مين باع', 'من باع', 'الكاشير', 'العمال', 'عامل'] },
  { id: 'dead', words: ['راكد', 'راكده', 'نايم', 'نايمه', 'ما بيبيع', 'ما بتبيع', 'ما بينباع', 'لا يباع', 'ما انباع', 'بضاعه واقفه', 'الاقل مبيعا', 'اقل مبيع'] },
  { id: 'reorder', words: ['خلص', 'خلصت', 'نفد', 'نفذ', 'نواقص', 'ناقص', 'نقص', 'لازم اطلب', 'اطلب', 'شو اشتري', 'يخلص', 'قرب يخلص', 'منخفض'] },
  { id: 'best', words: ['اكثر صنف', 'الاكثر مبيعا', 'اكثر مبيعا', 'اكثر شي', 'بيمشي', 'ماشي', 'افضل صنف', 'احسن صنف', 'شو بيبيع', 'الاصناف الاكثر', 'افضل الاصناف', 'اكثر الاصناف'] },
  { id: 'supplierDebt', words: ['للتجار', 'التجار', 'التاجر', 'للتاجر', 'المورد', 'الموردين', 'للموردين', 'كم علي', 'شو علي', 'ديوني', 'المطلوب مني'] },
  { id: 'customerDebt', words: ['عليه دين', 'عليهم دين', 'اكثر زبون', 'الديون', 'دين', 'ديون', 'لي عند', 'لي على', 'مدين', 'المديونين', 'الذمم', 'الاجل', 'اجل', 'كم على', 'حساب', 'رصيد'] },
  { id: 'cash', words: ['الدرج', 'بالدرج', 'الصندوق', 'بالصندوق', 'الكاش', 'كاش', 'النقد', 'نقدي', 'نقدا', 'الخزنه', 'بالخزنه'] },
  { id: 'stockValue', words: ['قيمه البضاعه', 'قيمه المخزون', 'راس المال', 'راس مالي', 'بضاعه بكم', 'كم حق البضاعه', 'البضاعه كلها'] },
  { id: 'stock', words: ['باقي', 'بقي', 'ضايل', 'ظايل', 'متبقي', 'مخزون', 'كميه', 'كم حبه', 'كم علبه', 'كم كرتونه', 'موجود', 'عندي من', 'كم عندي'], needsName: true },
  { id: 'price', words: ['سعر', 'بكم', 'ثمن', 'قديش حق', 'كم حق'], needsName: true },
  { id: 'expenses', words: ['مصاريف', 'مصروف', 'المصاريف', 'صرفت', 'مصروفات', 'نفقات'] },
  { id: 'profit', words: ['ربح', 'ربحت', 'ارباح', 'الربح', 'خسرت', 'خساره', 'خسران', 'كسبت', 'مكسب', 'صافي', 'طلعت'] },
  { id: 'avg', words: ['متوسط الفاتوره', 'متوسط', 'معدل الفاتوره', 'معدل'] },
  { id: 'compare', words: ['مقارنه', 'قارن', 'احسن من الشهر', 'افضل من الشهر', 'صحه المحل', 'وضع المحل', 'كيف المحل', 'كيف الشغل', 'كيف الحال بالمحل'] },
  { id: 'sales', words: ['بعت', 'مبيعات', 'المبيعات', 'بيع', 'دخل', 'الدخل', 'غله', 'الغله', 'الايراد', 'ايراد', 'فواتير', 'فاتوره', 'كم فاتوره'] },
];

const NORM = INTENTS.map((i) => ({ ...i, words: i.words.map(normalizeArabic) }));
const intentWords = (id) => NORM.find((i) => i.id === id)?.words || [];

/** الاسم المقصود في السؤال بعد حذف كلمات النية والمدة والحشو: «كم باقي من سكر الأسرة» ← «سكر الاسره». */
export function extractName(text, intent = null) {
  let q = ` ${normalizeArabic(text).replace(/[؟?!.,،:]/g, ' ')} `;
  const words = intent ? intentWords(intent) : [];
  for (const w of [...words].sort((a, b) => b.length - a.length)) q = q.split(` ${w} `).join(' ');
  return q.split(/\s+/).filter(Boolean)
    .map((w) => (w.length > 3 && (w.startsWith('بال') || w.startsWith('لل')) ? w.slice(w.startsWith('بال') ? 3 : 2) : w))
    .map((w) => (/^ل(ابو|ام|بيت|محل)/.test(w) ? w.slice(1) : w))
    .filter((w) => !FILLER.has(w)).join(' ').trim();
}

/**
 * يفهم السؤال: { intent, period, name } أو { intent: null } إن لم نفهم.
 * names: { products: [normalized names], customers: [...] } لترجيح «كم على أحمد» (زبون) على «كم باقي من…».
 */
export function understand(text, names = {}) {
  const q = ` ${normalizeArabic(text).replace(/[؟?!.,،:]/g, ' ')} `;
  if (!q.trim()) return { intent: null };
  const scores = new Map();
  for (const it of NORM) {
    let score = 0;
    for (const w of it.words) if (q.includes(` ${w} `) || (w.includes(' ') && q.includes(w)) || (w.length >= 4 && q.includes(w))) score += w.includes(' ') ? 3 : 2;
    if (score) scores.set(it.id, score);
  }
  let intent = null, top = 0;
  for (const [id, sc] of scores) if (sc > top) { intent = id; top = sc; }
  const period = parsePeriod(text);
  const known = (list, n) => !!n && (list || []).some((x) => x.includes(n) || x.includes(stem(n)));
  let name = intent && NORM.find((i) => i.id === intent)?.needsName ? extractName(text, intent) : '';

  // الديون: «كم على أحمد» (زبون) أو «كم عليّ لأبو خالد» (تاجر) — «على» و«عليّ» تُكتبان واحدًا، فالاسم يحسم
  if (intent === 'customerDebt' || intent === 'supplierDebt') {
    const n = extractName(text, intent) || extractName(text, intent === 'customerDebt' ? 'supplierDebt' : 'customerDebt');
    if (n && known(names.customers, n)) { intent = 'customerDebt'; name = n; }
    else if (n && known(names.suppliers, n)) { intent = 'supplierDebt'; name = n; }
    else if (n && intent === 'customerDebt' && !scores.has('supplierDebt')) name = n;
  }
  // سؤال باسم صنف أو زبون فقط («سكر؟»)
  if (!intent) {
    const n = extractName(text);
    if (known(names.products, n)) { intent = 'stock'; name = n; }
    else if (known(names.customers, n)) { intent = 'customerDebt'; name = n; }
  }
  // «كم ربحت من الدخان» / «كم بعت من السكر»: صنف بعينه
  if (intent === 'profit' || intent === 'sales') {
    const n = extractName(text, intent);
    if (known(names.products, n)) name = n;
  }
  return { intent, period, name: name || '' };
}

/**
 * أقرب الأسماء لما كُتب: يطابق الكلمات كلها أولًا ثم بعضها. list: [{ id, name }]. يرجع حتى max عناصر.
 */
export function findByName(list, query, max = 5) {
  const q = stem(normalizeArabic(query));
  if (!q) return [];
  const words = q.split(' ').filter((w) => w.length > 1).map(stem);
  const scored = [];
  for (const x of list) {
    const n = normalizeArabic(x.name);
    let s = 0;
    if (n === q) s = 100;
    else if (n.split(' ').map(stem).includes(q)) s = 90;
    else if (n.startsWith(q)) s = 80;
    else if (n.includes(q)) s = 60;
    else {
      const hit = words.filter((w) => n.includes(w)).length;
      if (hit) s = Math.round((hit / words.length) * 40);
    }
    if (s >= 20) scored.push({ x, s });
  }
  scored.sort((a, b) => b.s - a.s || a.x.name.length - b.x.name.length);
  // تطابق تام أو قريب منه: لا نُغرق الإجابة بأسماء تشاركه كلمة واحدة فقط
  const top = scored.length ? scored[0].s : 0;
  return scored.filter((y) => y.s >= (top >= 60 ? top - 30 : top * 0.75)).slice(0, max).map((y) => y.x);
}

const COUNT = {
  فاتورة: ['فاتورة واحدة', 'فاتورتان', 'فواتير', 'فاتورة'],
  زبون: ['زبون واحد', 'زبونان', 'زبائن', 'زبونًا'],
  تاجر: ['تاجر واحد', 'تاجران', 'تجار', 'تاجرًا'],
  صنف: ['صنف واحد', 'صنفان', 'أصناف', 'صنفًا'],
  موعد: ['موعد واحد', 'موعدان', 'مواعيد', 'موعدًا'],
  تحويل: ['تحويل واحد', 'تحويلان', 'تحويلات', 'تحويلًا'],
  تنبيه: ['تنبيه واحد', 'تنبيهان', 'تنبيهات', 'تنبيهًا'],
};
/** العدد مع المعدود بالعربية: «فاتورة واحدة»، «فاتورتان»، «5 فواتير»، «12 فاتورة». */
export function countOf(n, word) {
  const f = COUNT[word];
  if (!f) return `${n} ${word}`;
  if (n === 1) return f[0];
  if (n === 2) return f[1];
  return n >= 3 && n <= 10 ? `${n} ${f[2]}` : `${n} ${f[3]}`;
}

/** أمثلة تظهر كأزرار جاهزة. */
export const EXAMPLES = [
  'كم بعت اليوم؟',
  'كم ربحت هذا الشهر؟',
  'مين أكثر زبون عليه دين؟',
  'شو الأكثر مبيعًا هذا الأسبوع؟',
  'شو لازم أطلب؟',
  'كم في الدرج؟',
  'شو عندي مواعيد اليوم؟',
  'كم عليّ للتجار؟',
  'مين من الزبائن غاب؟',
  'أي يوم أقوى بالبيع؟',
  'كم المصاريف هذا الشهر؟',
  'قارن هذا الشهر بالماضي',
];

/** أمثلة لما ينفّذه المساعد الذكي (مع الإنترنت): مجموعات تظهر أزرارًا. */
export const AI_EXAMPLES = [
  { title: 'اسأل', items: ['كم بعت اليوم وكم ربحت؟', 'حركة الديون اليوم', 'كشف حساب آخر زبون دفع', 'شو لازم أطلب؟', 'كيف المحل هذا الشهر؟'] },
  { title: 'سجّل', items: ['سجّل مصروف كهربا 150', 'أبو خالد دفع 200', 'دفعت للتاجر 500', 'سكّر الصندوق، عدّيت 1250'] },
  { title: 'نفّذ', items: ['بيع 2 سكر وكيلو بندورة نقدًا', 'ارفع أسعار المشروبات 5%', 'ذكّر المدينين واتساب', 'كيف أعمل مرتجع؟'] },
];

/** نص «جملة واحدة» للقراءة بالصوت: بلا رموز ولا أسطر. */
export function speakable(text) {
  return String(text || '').replace(/[•▲▼✓📊🗓⭐💰📈🧾⏰📒↩️—]/g, ' ').replace(/\s+/g, ' ').trim();
}
