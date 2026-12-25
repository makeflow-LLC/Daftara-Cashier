// «محاسبك الافتراضي» في كل صفحة (نقي): ماذا يعرض في هذه الصفحة، ومتى يجوز له أن يعرض.
// الوجه نفسه دائم (features/ask/bubble.js). والاقتراح فقاعة صغيرة تخرج منه بعد ثوانٍ من الهدوء ثم تنطوي وحدها:
//   help شرح الصفحة | ask سؤال جاهز | task شيء يسجّله عنك | open «عندك استفسار؟» | live شيء رآه في دفاترك الآن
// ولا يخرج أبدًا إن انتهت أسئلة اليوم.
export const COACH_NAME = 'محاسبك الافتراضي';

/** wait: بعد فتح الصفحة. quiet: بلا لمس ولا كتابة. stay: تبقى ثم تنطوي. gap: بين اقتراحين. بالملّي ثانية. */
export const COACH = { wait: 2500, quiet: 1500, stay: 9000, gap: 12000, perDay: 25, misses: 6 };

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
  dues: { ask: [['مين فات موعد سداده؟', debts]] },
  custprices: { ask: ['كيف أحفظ سعرًا خاصًا لزبون؟'] },
  installments: { ask: ['مين عليه قسط هذا الأسبوع؟'] },
  loyalty: { ask: ['كيف تشتغل نقاط الولاء؟'] },
  serials: { ask: ['كيف أعرف جوالًا بعته لمن بِيع؟'] },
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
  liquidity: { ask: ['ما الذي ينتظرني هذا الأسبوع؟', 'كيف أعرف كم أحوّل من الكاش إلى التطبيق؟'] },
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

/**
 * رسالته الخاصة بكل صفحة: أول ما يقوله حين تفتحها. { text، label، وواحد من: ask سؤال يُرسل | draft كلام يُكتب ليكمله المستخدم | route صفحة | لا شيء = شرح الصفحة }.
 * perm: لمن يملكها فقط. لا تتكرر رسالة بين صفحتين (tests/coach.test.mjs)، وكل موضوع له شاشة له رسالة.
 */
export const SAY = {
  home: { text: 'أراجع لك مواعيد اليوم: شيكات وأقساط وديون حان وقتها؟', label: 'راجعها', ask: 'شو عندي مواعيد اليوم؟' },
  more: { text: 'تبحث عن قسم معيّن؟ قل لي ماذا تريد أن تعمل، وأدلّك عليه.', label: 'دلّني', draft: 'أين أجد ' },
  sale: { text: 'مستعجل؟ قل لي ما باعه الزبون، وأجهّز لك الفاتورة لتراجعها.', label: 'جهّزها', draft: 'بيع ' },
  returns: { text: 'زبون يريد تبديل صنف بصنف؟ أشرح لك كيف يُحسب الفرق وحده.', label: 'اشرح لي', ask: 'كيف أبدّل صنفًا بصنف؟' },
  invoices: { text: 'أعرض لك أكبر فواتير هذا الأسبوع؟', label: 'اعرضها', ask: 'شو أكبر فواتير هذا الأسبوع؟' },
  wallet: { text: 'الزبون يمسح الرمز ويحوّل لك من محفظته. أريك كيف تجهّزه مرة واحدة؟', label: 'أرني' },
  offers: { text: 'عندك بضاعة واقفة؟ أبحث لك عن أصناف تستاهل عرضًا.', label: 'ابحث لي', ask: 'أي أصناف راكدة تستاهل عرض؟' },
  products: { text: 'تريد تغيير أسعار قسم كامل؟ قل لي القسم والنسبة، وأجهّزها لك.', label: 'جهّزها', draft: 'ارفع أسعار ' },
  'product-form': { text: 'تبيع الصنف بالحبة وبالكرتونة؟ أشرح لك كيف تضعهما في بطاقة واحدة.', label: 'اشرح لي', ask: 'كيف أبيع نفس الصنف بالحبة وبالكرتونة؟' },
  rapid: { text: 'امسح، اكتب الاسم والسعر، ثم امسح التالي. أريك أسرع طريقة لإدخال الرف كله؟', label: 'أرني' },
  categories: { text: 'التصنيفات تجعل البحث أسرع وتغيير الأسعار أسهل. أشرح لك كيف ترتّبها؟', label: 'اشرح لي' },
  tools: { text: 'عندك عمل على أصناف كثيرة؟ أدلّك على الأداة التي تختصره.', label: 'دلّني' },
  shelf: { text: 'عندك رف كامل لم تُدخله بعد؟ صورة واحدة تكفي. أشرح لك كيف تطلع القراءة أدق؟', label: 'اشرح لي' },
  starter: { text: 'لا تكتب الأسماء من الصفر: اختر نوع محلك وتدخل أصنافه جاهزة. أشرح لك؟', label: 'اشرح لي' },
  import: { text: 'ملف Excel جاهز عندك؟ أشرح لك كيف ترتّب أعمدته قبل رفعه.', label: 'اشرح لي' },
  daftara: { text: 'أنقل معك ديونك من تطبيق دفترة خطوة بخطوة. نبدأ من تنزيل الملف؟', label: 'نبدأ' },
  migrate: { text: 'تنتقل من الأصيل الذهبي؟ أشرح لك أي ملف تُخرجه منه وكيف ترفعه.', label: 'اشرح لي' },
  prices: { text: 'ارتفعت الأسعار عند التاجر؟ قل لي القسم والنسبة، وأحضّر التغيير لتراجعه.', label: 'حضّره', draft: 'ارفع أسعار المشروبات ' },
  labels: { text: 'صنف بلا باركود؟ أشرح لك كيف تطبع له ملصقًا وتمسحه بعدها.', label: 'اشرح لي', ask: 'كيف أطبع باركود لصنف بلا باركود؟' },
  customers: { text: 'زبون دفع لك الآن؟ قل لي اسمه والمبلغ، وأسجّلها بعد موافقتك.', label: 'سجّل دفعة', draft: 'دفعة من ' },
  'customers-import': { text: 'دفتر ديونك في ملف؟ أشرح لك كيف يدخل الزبائن بأرصدتهم مرة واحدة.', label: 'اشرح لي' },
  customer: { text: 'أكتب لك تذكيرًا لطيفًا لهذا الزبون يُرسل على واتساب؟', label: 'اكتبه', ask: 'اكتب له تذكيرًا لطيفًا على واتساب', perm: debts },
  remind: { text: 'من أين تبدأ؟ أقول لك من تأخر في الدفع أكثر من شهر.', label: 'قل لي', ask: 'مين تأخر في الدفع أكثر من شهر؟', perm: debts },
  aging: { text: 'أقدم دين هو الأصعب تحصيلًا. أريك لمن هو؟', label: 'أرني', ask: 'مين أقدم دين عندي؟', perm: debts },
  dues: { text: 'فاتورة آجلة بلا موعد تُنسى. أقول لك من حلّ موعده؟', label: 'قل لي', ask: 'مين فات موعد سداده؟', perm: debts },
  custprices: { text: 'زبون دائم يأخذ بسعر أقل؟ أشرح لك كيف يُحفظ سعره مرة فيُطبَّق وحده.', label: 'اشرح لي', ask: 'كيف أحفظ سعرًا خاصًا لزبون؟' },
  installments: { text: 'أعرف لك من عليه قسط هذا الأسبوع؟', label: 'اعرف لي', ask: 'مين عليه قسط هذا الأسبوع؟', perm: debts },
  serials: { text: 'رقم الجهاز يقول لمن بِيع ومتى. أشرح لك كيف تسجّل أرقام الموجود عندك؟', label: 'اشرح لي' },
  loyalty: { text: 'النقاط تُرجع الزبون إليك. أشرح لك كم تعطي وكم تخصم؟', label: 'اشرح لي' },
  suppliers: { text: 'أجمع لك كم عليك للتجار كلهم؟', label: 'اجمعها', ask: 'كم عليّ للتجار كلهم؟', perm: buy },
  supplier: { text: 'أحسب لك كم اشتريت من هذا التاجر هذا الشهر؟', label: 'احسبها', ask: 'كم اشتريت من هذا التاجر هذا الشهر؟', perm: buy },
  inventory: { text: 'أحضّر لك قائمة ما ينقصك لتطلبه من التاجر؟', label: 'حضّرها', route: '/inventory/assistant', perm: buy },
  purchase: { text: 'معك فاتورة التاجر؟ صوّرها، وأقرأ لك أصنافها وأسعارها.', label: 'صوّرها', route: '/inventory/purchase?photo=1', perm: buy },
  'purchase-return': { text: 'بضاعة تالفة أو زائدة؟ أشرح لك كيف ينزل ثمنها من حساب التاجر.', label: 'اشرح لي' },
  assistant: { text: 'لا تعرف كم تطلب؟ أحسبها لك من سرعة بيعك.', label: 'احسبها', ask: 'شو لازم أطلب هذا الأسبوع؟', perm: buy },
  count: { text: 'الجرد لا يحتاج إغلاق المحل. أشرح لك كيف تجرد رفًا كل يوم؟', label: 'اشرح لي', ask: 'كيف أعمل جرد بدون ما أسكّر المحل؟' },
  warehouses: { text: 'بضاعتك في أكثر من مكان؟ أشرح لك كيف تعرف ما في كل مخزن.', label: 'اشرح لي' },
  transfer: { text: 'تنقل بضاعة من المخزن إلى الرف؟ أشرح لك كيف تبقى الكميات صحيحة.', label: 'اشرح لي' },
  cash: { text: 'عددت النقد؟ قل لي كم في الدرج، وأغلق الصندوق بعد موافقتك.', label: 'أغلقه', draft: 'سكّر الصندوق، عدّيت ', perm: cash },
  transfers: { text: 'أجمع لك ما وصلك من تحويلات هذا الأسبوع؟', label: 'اجمعها', ask: 'كم وصلني تحويلات هذا الأسبوع؟', perm: cash },
  expenses: { text: 'دفعت كهرباء أو إيجارًا؟ قل لي المبلغ، وأسجّله عنك.', label: 'سجّل مصروفًا', draft: 'سجّل مصروف ', perm: cash },
  payroll: { text: 'أراجع لك من لم يأخذ راتبه بعد؟', label: 'راجع', ask: 'مين ما أخذ راتبه لهلأ؟', perm: 'owner' },
  reports: { text: 'أقارن لك هذا الشهر بالشهر الماضي وأقول لك ما تغيّر؟', label: 'قارن لي', ask: 'قارن لي هذا الشهر بالشهر الماضي', perm: 'reports' },
  daily: { text: 'هل كان اليوم أحسن من أمس؟ أقارنهما لك.', label: 'قارنهما', ask: 'كيف كان اليوم مقارنة بأمس؟', perm: 'reports' },
  ask: { text: 'اسألني بكلامك العادي، أو قل لي ما أسجّله.', label: 'أرني كيف' },
  health: { text: 'أقول لك أول شيء تصلحه في محلك؟', label: 'قل لي', ask: 'شو أول شيء أصلّحه في محلي؟', perm: 'reports' },
  liquidity: { text: 'الكاش غير رصيد التطبيق. أشرح لك كيف تعرف كم تحوّل ومتى؟', label: 'اشرح لي', ask: 'كيف أعرف كم أحوّل من الكاش إلى التطبيق؟', perm: 'owner' },
  accounting: { text: 'أين مالك الآن؟ أجمع لك النقد وما في البنك.', label: 'اجمعه', ask: 'كم عندي نقد وفي البنك؟', perm: cash },
  boxes: { text: 'عندك خزنة أو حساب بنك أو محفظة؟ أشرح لك كيف تضيفها وتنقل بينها.', label: 'اشرح لي' },
  vouchers: { text: 'سند قبض أم سند صرف؟ أوضّح لك متى تستعمل كل واحد.', label: 'وضّح لي', ask: 'شو الفرق بين سند القبض وسند الصرف؟' },
  cheques: { text: 'أنبّهك إلى الشيكات القريب موعدها؟', label: 'أرني', ask: 'شو الشيكات القريبة؟', perm: cash },
  trial: { text: 'مدين ودائن؟ أشرح لك ميزان المراجعة بكلام بسيط.', label: 'اشرح لي' },
  ledger: { text: 'تريد كشف حركة حساب واحد؟ أشرح لك كيف تقرأ دفتر الأستاذ.', label: 'اشرح لي' },
  journal: { text: 'القيود هنا تُكتب وحدها. أشرح لك ما يعنيه كل قيد؟', label: 'اشرح لي' },
  statements: { text: 'أشرح لك قائمة الدخل ببساطة: من أين جاء الربح وأين ذهب؟', label: 'اشرح لي', ask: 'اشرح لي قائمة الدخل ببساطة', perm: 'reports' },
  centers: { text: 'أي قسم في محلك يربح وأيها يخسر؟ أشرح لك كيف تعرف.', label: 'اشرح لي' },
  closing: { text: 'قبل أن تُقفل السنة: أشرح لك ما تراجعه، وما الذي لا يتغيّر بعدها.', label: 'اشرح لي' },
  tax: { text: 'مشتغل مرخّص؟ أشرح لك كيف تُحسب ضريبتك وما تدفعه للدائرة.', label: 'اشرح لي' },
  quotes: { text: 'وافق الزبون على العرض؟ أشرح لك كيف يصير فاتورة بضغطة.', label: 'اشرح لي', ask: 'كيف أحوّل عرض السعر لفاتورة؟' },
  orders: { text: 'أرتّب لك الطلبيات التي تُسلَّم اليوم؟', label: 'رتّبها', ask: 'شو الطلبيات اللي لازم تتسلّم اليوم؟' },
  staff: { text: 'لا تريد أن يرى الموظف أرباحك؟ أشرح لك كيف تخفيها عنه.', label: 'اشرح لي', ask: 'كيف أمنع الموظف من رؤية الربح؟' },
  trail: { text: 'تبحث عن حركة معيّنة؟ أشرح لك كيف تعرف من فعلها ومتى.', label: 'اشرح لي' },
  lock: { text: 'نسيت رمزك؟ أشرح لك ما تفعله.', label: 'اشرح لي' },
  chat: { text: 'تعميم واحد يصل كل موظفيك، وتعرف من قرأه. أشرح لك؟', label: 'اشرح لي' },
  devices: { text: 'تحتار أي جهاز تشتري؟ اسألني قبل أن تدفع.', label: 'انصحني', ask: 'أي طابعة أشتري للفواتير؟' },
  printer: { text: 'الطابعة لا تطبع؟ نفحصها معًا خطوة بخطوة.', label: 'نفحصها', ask: 'الطابعة ما بتطبع، شو أعمل؟' },
  scanner: { text: 'وصّل القارئ وامسح أي علبة هنا. لم يظهر شيء؟ أشرح لك السبب.', label: 'اشرح لي' },
  'customer-display': { text: 'جهازك بشاشتين؟ أشرح لك كيف يرى الزبون حسابه وحده.', label: 'اشرح لي' },
  scale: { text: 'تبيع بالوزن؟ أشرح لك كيف يدخل الوزن الفاتورة وحده.', label: 'اشرح لي' },
  'label-printer': { text: 'تريد السعر على كل قطعة؟ أشرح لك كيف تضبط مقاس الملصق.', label: 'اشرح لي' },
  account: { text: 'لو ضاع جوالك، هل ترجع بياناتك؟ أشرح لك كيف تطمئن.', label: 'اشرح لي' },
  subscribe: { text: 'عندك سؤال عن الاشتراك أو الدفع؟ أوضّحه لك.', label: 'وضّح لي' },
  settings: { text: 'أول إعداد يستحق وقتك: حماية بياناتك من الضياع. أشرح لك؟', label: 'اشرح لي', ask: 'كيف أحمي بياناتي من الضياع؟' },
  shop: { text: 'شعارك ورقمك يظهران أعلى كل فاتورة. أشرح لك كيف تضيفهما؟', label: 'اشرح لي' },
  features: { text: 'شاشات كثيرة لا تحتاجها؟ أشرح لك ما الذي تطفئه بأمان.', label: 'اشرح لي' },
  currencies: { text: 'زبون يدفع بالدولار أو الدينار؟ أشرح لك كيف يُحسب الباقي.', label: 'اشرح لي' },
  payments: { text: 'تقبض بمحفظة أو بنك؟ أشرح لك كيف تضيفهما إلى شاشة الدفع.', label: 'اشرح لي' },
  sms: { text: 'رسالة تصل الزبون بعد كل دين أو دفعة. أشرح لك كيف تشغّلها؟', label: 'اشرح لي' },
  catalog: { text: 'رابط واحد فيه أصنافك يصل زبائنك على واتساب. أشرح لك كيف؟', label: 'اشرح لي', ask: 'كيف أبعث أصنافي للزبائن على واتساب؟' },
  raff: { text: 'تريد أن تبيع على الإنترنت؟ أشرح لك كيف تنشر أصنافك على رفّ.', label: 'اشرح لي' },
  sync: { text: 'كل شيء محفوظ على الخادم؟ أشرح لك كيف تتأكد من هنا.', label: 'اشرح لي' },
  appearance: { text: 'تريد قفل التطبيق بالبصمة أو تغيير الأصوات؟ أدلّك على مكانها.', label: 'دلّني' },
  about: { text: 'تريد أن تعرف هل عندك آخر إصدار؟ أشرح لك كيف تحدّث.', label: 'اشرح لي' },
  help: { text: 'بدل البحث في الدليل، اكتب لي سؤالك وأجيبك مباشرة.', label: 'اسألني', draft: '' },
};

/** رسالة الصفحة اقتراحًا جاهزًا، أو null لمن لا يملك صلاحيتها. */
export function pageSay(topicId, can = () => true) {
  const s = SAY[topicId];
  if (!s || (s.perm && !can(s.perm))) return null;
  const base = { say: true, text: s.text, label: s.label };
  if (s.ask) return { ...base, kind: 'ask', value: s.ask };
  if (s.draft !== undefined) return { ...base, kind: 'task', value: s.draft };
  if (s.route) return { ...base, kind: 'route', route: s.route };
  return { ...base, kind: 'help' };
}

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
export const INTRO = { kind: 'open', text: `أهلًا، أنا ${COACH_NAME}. اسألني عن محلك، أو قل لي ما أسجّله عنك.`, label: 'جرّبني' };

/**
 * أي اقتراح الآن؟ ما رآه في الدفاتر أولًا، ثم رسالة الصفحة الخاصة بها، ثم نوع مختلف كل زيارة (سؤال، مهمة، شرح، استفسار).
 * turn: كم اقتراحًا عُرض على هذا الجهاز من قبل. seen: كم مرة تكلّم في هذه الصفحة نفسها.
 */
export function pickHint(topic, turn, { seen = turn - 1, ...opts } = {}) {
  if (turn === 0) return INTRO;
  const all = pageHints(topic, opts);
  if (all[0].kind === 'live') return all[0];
  const say = pageSay(topic.id, opts.can);
  if (say && seen % 5 === 0) return say; // ثم ترجع بعد أن يقول غيرها
  const at = say ? seen - Math.floor(seen / 5) - 1 : seen;
  const order = ['ask', 'task', 'help', 'open'];
  for (let i = 0; i < order.length; i++) {
    const same = all.filter((x) => x.kind === order[(at + i) % order.length]);
    if (same.length) return same[Math.floor(at / order.length) % same.length];
  }
  return INTRO;
}

// ---------- متى؟ ----------
/** حال الاقتراحات على هذا الجهاز ليوم day. turn يبقى بين الأيام، والباقي يبدأ من جديد كل يوم. */
export function hintState(raw, day) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const turn = Number.isInteger(r.turn) && r.turn >= 0 ? r.turn : 0;
  const seen = r.seen && typeof r.seen === 'object' && !Array.isArray(r.seen) ? r.seen : {};
  if (r.day !== day) return { day, turn, seen, count: 0, misses: 0, last: 0, shown: [] };
  return { day, turn, seen, count: r.count || 0, misses: r.misses || 0, last: r.last || 0, shown: Array.isArray(r.shown) ? r.shown : [] };
}

/** كم ننتظر قبل أن يجوز اقتراح في هذه الصفحة؟ 0 = الآن، null = ليس اليوم. */
export function hintDelay(st, topicId, now) {
  if (st.count >= COACH.perDay || st.misses >= COACH.misses || st.shown.includes(topicId)) return null;
  return Math.max(0, Math.min(COACH.gap, st.last + COACH.gap - now));
}

/** intro: عرّف بنفسه ولم يقل رسالة الصفحة بعد، فلا تُحسب لها. */
export function hintShown(st, topicId, now, intro = false) {
  if (intro) return { ...st, turn: st.turn + 1, count: st.count + 1, last: now };
  return { ...st, seen: { ...st.seen, [topicId]: (st.seen?.[topicId] || 0) + 1 }, turn: st.turn + 1, count: st.count + 1, last: now, shown: [...st.shown, topicId] };
}

/** كيف انتهى؟ used: استعمله فيبقى مرحّبًا به. closed: أغلقه بيده (ثلاث مرات متتالية = كفى اليوم). ignored: انطوى وحده، ولكل صفحة رسالة مختلفة فلا يُحسب عليه. */
export function hintEnded(st, how) {
  return { ...st, misses: how === 'used' ? 0 : st.misses + (how === 'closed' ? 2 : 0) };
}

/** انتهت أسئلة اليوم؟ q: آخر ما قاله الوسيط اليوم أو null. unlimited: المساعد في الاشتراك (وقد يكون فُعّل بعد أن انتهت المجانية). */
export function quotaSpent(q, unlimited = false) {
  if (!q || !(q.left <= 0)) return false;
  return !(unlimited && !q.ai);
}
