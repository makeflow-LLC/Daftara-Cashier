// «محاسبك الافتراضي» في كل صفحة (نقي): ماذا يعرض في هذه الصفحة، ومتى يجوز له أن يعرض.
// الوجه نفسه دائم (features/ask/bubble.js). والاقتراح فقاعة صغيرة تخرج منه بعد ثوانٍ من الهدوء ثم تنطوي وحدها:
//   help شرح الصفحة | ask سؤال جاهز | task شيء يسجّله عنك | open «عندك استفسار؟» | live شيء رآه في دفاترك الآن
// ولا يخرج أبدًا إن انتهت أسئلة اليوم.
export const COACH_NAME = 'محاسبك الافتراضي';

/** wait: بعد فتح الصفحة. quiet: بلا لمس ولا كتابة. stay: تبقى ثم تنطوي. gap: بين اقتراحين. بالملّي ثانية. */
export const COACH = { wait: 5000, quiet: 2500, stay: 11000, gap: 45000, perDay: 8, misses: 6 };

const money = 'see_profit', debts = 'see_debts', buy = 'purchases', cash = 'cash';
/**
 * لكل موضوع في الدليل (domain/guide.js): ask أسئلة تُرسل كما هي، و task طلبات تُكتب ليعدّلها المستخدم ثم يرسلها.
 * عنصر من جزأين [النص، الصلاحية]: يظهر لمن يملكها فقط. صفحة ليست هنا: الشرح و«عندك استفسار؟» فقط.
 */
export const PAGES = {
  home: { ask: ['شو عندي مواعيد اليوم؟', ['كم بعت اليوم وكم ربحت؟', money], 'كيف المحل هذا الشهر؟'], task: [['سجّل مصروف كهربا 150', cash]] },
  more: { ask: ['شو بتقدر تعمل لي؟'], task: [['سجّل مصروف مواصلات 20', cash]] },
  sale: { ask: ['كيف أعمل خصم على فاتورة؟', 'كيف أقسّم الدفع بين نقد ودين؟'], task: ['بيع 2 سكر وكيلو بندورة نقدًا'] },
  returns: { ask: ['كيف أبدّل صنفًا بصنف؟'] },
  invoices: { ask: ['شو أكبر فواتير هذا الأسبوع؟', 'كم متوسط الفاتورة هذا الشهر؟'] },
  wallet: { ask: ['كم وصلني تحويلات اليوم؟'] },
  offers: { ask: ['أي أصناف راكدة تستاهل عرض؟', 'كيف أعمل عرض 3 بعشرة؟'] },
  products: { ask: ['شو الأكثر مبيعًا هذا الأسبوع؟', ['أي أصناف ربحها قليل؟', money]], task: ['ارفع أسعار المشروبات 5%', 'غيّر سعر السكر إلى 4.5'] },
  'product-form': { ask: ['كيف أبيع نفس الصنف بالحبة وبالكرتونة؟', 'كيف أضيف سعر جملة؟'] },
  rapid: { ask: ['كيف أضيف أصنافي بسرعة؟'] },
  prices: { task: ['ارفع أسعار المشروبات 5%'] },
  labels: { ask: ['كيف أطبع باركود لصنف بلا باركود؟'] },
  customers: { ask: [['مين أكثر زبون عليه دين؟', debts], ['حركة الديون هذا الأسبوع', debts]], task: ['أبو خالد دفع 200', 'سجّل على أم علي دين 35'] },
  customer: { ask: ['متى آخر مرة دفع هذا الزبون؟', 'اكتب له تذكيرًا لطيفًا على واتساب'], task: ['هذا الزبون دفع 100'] },
  remind: { ask: [['مين تأخر في الدفع أكثر من شهر؟', debts]] },
  aging: { ask: [['مين أقدم دين عندي؟', debts]] },
  installments: { ask: ['مين عليه قسط هذا الأسبوع؟'] },
  loyalty: { ask: ['كيف تشتغل نقاط الولاء؟'] },
  suppliers: { ask: [['كم عليّ للتجار كلهم؟', buy]], task: [['دفعت للتاجر 500', buy]] },
  supplier: { ask: [['كم اشتريت من هذا التاجر هذا الشهر؟', buy]], task: [['دفعت لهذا التاجر 300', buy]] },
  inventory: { ask: ['شو لازم أطلب؟', ['كم قيمة البضاعة عندي؟', money]], task: ['الموجود من السكر 12'] },
  purchase: { ask: ['كيف أدخل كرتونة وأبيع بالحبة؟'], task: ['اشتريت 10 سكر بـ 4 شيكل من التاجر'] },
  'purchase-return': { ask: ['كيف أرجّع بضاعة للتاجر؟'] },
  assistant: { ask: ['شو لازم أطلب هذا الأسبوع؟'] },
  count: { ask: ['كيف أعمل جرد بدون ما أسكّر المحل؟'], task: ['الموجود من السكر 12'] },
  warehouses: { ask: ['كيف أنقل بضاعة من المخزن للمحل؟'] },
  cash: { ask: ['كم لازم يكون في الدرج الآن؟', 'ليش الصندوق ناقص؟'], task: ['سكّر الصندوق، عدّيت 1250'] },
  transfers: { ask: ['كم وصلني تحويلات هذا الأسبوع؟'] },
  expenses: { ask: ['وين راحت مصاريفي هذا الشهر؟'], task: ['سجّل مصروف كهربا 150', 'سجّل إيجار المحل 1200'] },
  payroll: { ask: ['مين ما أخذ راتبه لهلأ؟'] },
  reports: { ask: ['قارن لي هذا الشهر بالشهر الماضي', 'أي يوم أقوى يوم بيع عندي؟', ['شو أربح أصناف عندي؟', money]] },
  daily: { ask: ['كيف كان اليوم مقارنة بأمس؟'] },
  health: { ask: ['شو أول شيء أصلّحه في محلي؟'] },
  accounting: { ask: ['كم عندي نقد وفي البنك؟', 'شو الشيكات القريبة؟'] },
  boxes: { ask: ['كم عندي نقد وفي البنك؟'] },
  vouchers: { ask: ['شو الفرق بين سند القبض وسند الصرف؟'] },
  cheques: { ask: ['شو الشيكات القريبة؟'] },
  statements: { ask: ['اشرح لي قائمة الدخل ببساطة'] },
  quotes: { ask: ['كيف أحوّل عرض السعر لفاتورة؟'] },
  orders: { ask: ['شو الطلبيات اللي لازم تتسلّم اليوم؟'] },
  staff: { ask: ['كيف أمنع الموظف من رؤية الربح؟', 'مين أكثر موظف باع هذا الشهر؟'] },
  devices: { ask: ['أي طابعة أشتري للفواتير؟'] },
  printer: { ask: ['الطابعة ما بتطبع، شو أعمل؟'] },
  settings: { ask: ['كيف أحمي بياناتي من الضياع؟'] },
  catalog: { ask: ['كيف أبعث أصنافي للزبائن على واتساب؟'] },
};

const allowed = (list, can) => (list || []).map((x) => (Array.isArray(x) ? x : [x, null])).filter(([, p]) => !p || can(p)).map(([t]) => t);

/** أزرار المحادثة في هذه الصفحة: [{ kind: 'ask' | 'task', text }]، حتى 4. */
export function pageChips(topicId, can = () => true) {
  const p = PAGES[topicId];
  if (!p) return [];
  return [...allowed(p.ask, can).map((text) => ({ kind: 'ask', text })), ...allowed(p.task, can).map((text) => ({ kind: 'task', text }))].slice(0, 4);
}

/**
 * كل ما يمكن أن يعرضه في هذه الصفحة: [{ kind, text, label, value?, route?, draft? }].
 * topic: موضوع الدليل. live: ما رآه في الدفاتر الآن (liveHintFor) أو null.
 */
export function pageHints(topic, { can = () => true, live = null } = {}) {
  const p = PAGES[topic.id] || {};
  const out = [];
  for (const q of allowed(p.ask, can)) out.push({ kind: 'ask', text: `اسألني مثلًا: «${q}»`, label: 'أجبني', value: q });
  for (const t of allowed(p.task, can)) out.push({ kind: 'task', text: `قل لي «${t}» وأنا أسجّلها عنك.`, label: 'اكتبها لي', value: t });
  out.push({ kind: 'help', text: `أول مرة في «${topic.title}»؟ أشرحها لك بخطوات قصيرة.`, label: 'اشرح لي' });
  out.push({ kind: 'open', text: 'عندك أي استفسار؟ اكتب أو تكلّم، وأنا أجيبك.', label: 'اسأل' });
  return live ? [{ kind: 'live', ...live }, ...out] : out;
}

/**
 * شيء رآه في الدفاتر الآن ويستحق أن يُقال في هذه الصفحة، أو null. أعداد فقط: الشاشة قد يراها زبون.
 * facts: { soon أصناف تخلص قريبًا, late زبائن دينهم أقدم من شهر, oldDrawer صندوق مفتوح من يوم سابق, noCost أصناف بلا تكلفة }.
 */
export function liveHintFor(topicId, facts = {}) {
  if ((topicId === 'home' || topicId === 'inventory') && facts.soon >= 2) return { text: `بضاعة تخلص قريبًا حسب سرعة بيعك (${facts.soon}). أعرض لك كم تطلب منها؟`, label: 'اعرضها', route: '/inventory/assistant' };
  if (topicId === 'customers' && facts.late >= 1) return { text: `زبائن مضى على ديونهم أكثر من شهر (${facts.late}). نذكّرهم برسالة واتساب؟`, label: 'نذكّرهم', route: '/customers/remind' };
  if (topicId === 'cash' && facts.oldDrawer) return { text: 'الصندوق مفتوح من يوم سابق. عدّ النقد وقل لي كم، فأغلقه عنك.', label: 'نغلقه الآن', draft: 'سكّر الصندوق، عدّيت ' };
  if (topicId === 'products' && facts.noCost >= 5) return { text: `أصناف بلا سعر تكلفة (${facts.noCost})، فلا يُحسب ربحها. صوّر فاتورة التاجر فأقرأ التكلفة منها.`, label: 'صوّر فاتورة', route: '/inventory/purchase?photo=1' };
  return null;
}

/** أول مرة على الإطلاق: يعرّف بنفسه قبل أي اقتراح. */
export const INTRO = { kind: 'open', text: `أهلًا 👋 أنا ${COACH_NAME}. اسألني عن محلك، أو قل لي ما أسجّله عنك.`, label: 'جرّبني' };

/**
 * أي اقتراح الآن؟ ما رآه في الدفاتر أولًا، ثم نوع مختلف كل مرة (سؤال، مهمة، شرح، استفسار) حتى لا يتكرر الكلام.
 * turn: كم اقتراحًا عُرض على هذا الجهاز من قبل.
 */
export function pickHint(topic, turn, opts = {}) {
  if (turn === 0) return INTRO;
  const all = pageHints(topic, opts);
  if (all[0].kind === 'live') return all[0];
  const order = ['ask', 'task', 'help', 'open'];
  for (let i = 0; i < order.length; i++) {
    const same = all.filter((x) => x.kind === order[(turn - 1 + i) % order.length]);
    if (same.length) return same[Math.floor((turn - 1) / order.length) % same.length];
  }
  return INTRO;
}

// ---------- متى؟ ----------
/** حال الاقتراحات على هذا الجهاز ليوم day. turn يبقى بين الأيام، والباقي يبدأ من جديد كل يوم. */
export function hintState(raw, day) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const turn = Number.isInteger(r.turn) && r.turn >= 0 ? r.turn : 0;
  if (r.day !== day) return { day, turn, count: 0, misses: 0, last: 0, shown: [] };
  return { day, turn, count: r.count || 0, misses: r.misses || 0, last: r.last || 0, shown: Array.isArray(r.shown) ? r.shown : [] };
}

/** كم ننتظر قبل أن يجوز اقتراح في هذه الصفحة؟ 0 = الآن، null = ليس اليوم. */
export function hintDelay(st, topicId, now) {
  if (st.count >= COACH.perDay || st.misses >= COACH.misses || st.shown.includes(topicId)) return null;
  return Math.max(0, Math.min(COACH.gap, st.last + COACH.gap - now));
}

export function hintShown(st, topicId, now) {
  return { ...st, turn: st.turn + 1, count: st.count + 1, last: now, shown: [...st.shown, topicId] };
}

/** كيف انتهى؟ used: استعمله فيبقى مرحّبًا به. closed: أغلقه بيده. ignored: انطوى وحده. */
export function hintEnded(st, how) {
  return { ...st, misses: how === 'used' ? 0 : st.misses + (how === 'closed' ? 2 : 1) };
}

/** انتهت أسئلة اليوم؟ q: آخر ما قاله الوسيط اليوم أو null. unlimited: المساعد في الاشتراك (وقد يكون فُعّل بعد أن انتهت المجانية). */
export function quotaSpent(q, unlimited = false) {
  if (!q || !(q.left <= 0)) return false;
  return !(unlimited && !q.ai);
}
