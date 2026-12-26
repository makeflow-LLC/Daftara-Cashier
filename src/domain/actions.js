// كل ما يُفتح أو يُعمل في التطبيق بضغطة (نقي): منه اختصارات الرئيسية (features/home) والبحث الشامل (features/search).
// path: شاشة. run: عمل يبدأ في مكانه (features/actions.js). perm وfeature كما في features/index.js. owner: لصاحب المحل فقط.
// keys: كلمات يكتبها الناس حين يبحثون عنه. pin: يصلح اختصارًا في الرئيسية.
export const ACTIONS = [
  { id: 'collect', label: 'قبض دفعة', long: 'استلمت دفعة من زبون', icon: 'cash', tone: 'green', run: 'collect', perm: ['sell', 'credit'], pin: true, keys: 'سداد دفع زبون استلام قبض تسديد دين' },
  { id: 'debt', label: 'دين جديد', long: 'سجّل دينًا على زبون', icon: 'plus', tone: 'pink', run: 'debt', perm: ['credit'], pin: true, keys: 'دين اجل عليه سجل زبون' },
  { id: 'purchase', label: 'شراء بضاعة', icon: 'truck', tone: 'blue', path: '/inventory/purchase', perm: ['purchases'], pin: true, keys: 'مشتريات توريد فاتوره شراء تاجر' },
  { id: 'photo', label: 'صوّر فاتورة', long: 'صوّر فاتورة التاجر', icon: 'camera', tone: 'violet', path: '/inventory/purchase?photo=1', perm: ['purchases'], pin: true, keys: 'صوره كاميرا قراءه فاتوره تاجر' },
  { id: 'expense', label: 'مصروف', long: 'سجّل مصروفًا', icon: 'coins', tone: 'amber', run: 'expense', perm: ['cash'], pin: true, keys: 'مصاريف كهرباء ايجار راتب سجل' },
  { id: 'inventory', label: 'المخزون', icon: 'box', tone: 'teal', path: '/inventory', perm: ['purchases'], pin: true, keys: 'بضاعه كميات نفد ناقص' },
  { id: 'invoices', label: 'الفواتير', icon: 'receipt', tone: 'blue', path: '/invoices', pin: true, keys: 'فاتوره قديمه سابقه مبيعات' },
  { id: 'wallet', label: 'استلام QR', long: 'استلام بالمحفظة (QR)', icon: 'wallet', tone: 'green', path: '/wallet', perm: ['sell'], pin: true, keys: 'جوال باي بال باي محفظه رمز تحويل' },
  { id: 'sale', label: 'بيع جديد', icon: 'scan', tone: 'green', path: '/sale', perm: ['sell'], pin: true, keys: 'بيع كاشير سله فاتوره جديده' },
  { id: 'manual', label: 'فاتورة يدوية', icon: 'edit', tone: 'teal', path: '/sale?manual=1', perm: ['sell'], pin: true, keys: 'يدوي بلا باركود اكتب' },
  { id: 'returns', label: 'مرتجع وتبديل', icon: 'undo', tone: 'amber', path: '/sale/returns', perm: ['returns'], pin: true, keys: 'ارجاع استبدال رجع' },
  { id: 'cash', label: 'الصندوق', icon: 'cash', tone: 'amber', path: '/cash', perm: ['drawer'], pin: true, keys: 'درج اغلاق نقد ورديه' },
  { id: 'reports', label: 'التقارير', icon: 'chart', tone: 'green', path: '/reports', perm: ['reports'], pin: true, keys: 'ربح مبيعات ارقام احصائيات' },
  { id: 'daily', label: 'تقرير اليوم', icon: 'chart', tone: 'teal', path: '/reports/daily', perm: ['reports'], pin: true, keys: 'ملخص اليوم' },
  { id: 'health', label: 'صحة المحل', icon: 'pulse', tone: 'pink', path: '/reports/health', perm: ['reports'], pin: true, keys: 'مقارنه ذروه راكد' },
  { id: 'auditor', label: 'المدقق المالي', long: 'المدقق المالي: أين ضاع مالي؟', icon: 'search', tone: 'green', path: '/auditor', owner: true, feature: 'auditor', pin: true, keys: 'تدقيق خساره خسائر ضاع نقص اخطاء تسريب مراجعه فحص تكلفه غلط' },
  { id: 'product', label: 'صنف جديد', icon: 'plus', tone: 'blue', path: '/products/edit', perm: ['products'], pin: true, keys: 'اضافه صنف منتج' },
  { id: 'shelf', label: 'صوّر الرف', long: 'أدخل أصناف الرف من صورة', icon: 'camera', tone: 'violet', path: '/products/shelf', perm: ['products'], pin: true, keys: 'صوره كاميرا رفوف ثلاجه ادخال اصناف بضاعه' },
  { id: 'rapid', label: 'إضافة بالمسح', long: 'إضافة أصناف سريعة بالمسح', icon: 'scan', tone: 'teal', path: '/products/rapid', perm: ['products'], pin: true, keys: 'باركود سريع اصناف' },
  { id: 'count', label: 'جرد', icon: 'clipboard', tone: 'pink', path: '/inventory/count', perm: ['purchases'], pin: true, keys: 'جرد عد كميات' },
  { id: 'reorder', label: 'ماذا أطلب؟', icon: 'sparkles', tone: 'violet', path: '/inventory/assistant', perm: ['purchases'], pin: true, keys: 'طلب بضاعه يخلص قريبا راكد' },
  { id: 'remind', label: 'ذكّر الزبائن', long: 'ذكّر الزبائن بديونهم', icon: 'chat', tone: 'green', path: '/customers/remind', perm: ['see_debts'], pin: true, keys: 'واتساب رسائل تذكير ديون' },
  { id: 'aging', label: 'أعمار الديون', icon: 'chart', tone: 'violet', path: '/customers/aging', perm: ['see_debts'], pin: true, keys: 'قديم متاخر ديون' },
  { id: 'dues', label: 'مواعيد السداد', icon: 'calendar', tone: 'amber', path: '/customers/dues', perm: ['see_debts'], pin: true, keys: 'موعد استحقاق فاتورة اجلة متاخر' },
  { id: 'customers', label: 'الزبائن', long: 'الزبائن وديونهم', icon: 'users', tone: 'pink', path: '/customers', keys: 'ديون لك عندهم' },
  { id: 'suppliers', label: 'التجار', long: 'ديون التجار', icon: 'truck', tone: 'teal', path: '/suppliers', perm: ['purchases'], pin: true, keys: 'مورد موردين عليك لهم' },
  { id: 'products', label: 'الأصناف', icon: 'box', tone: 'blue', path: '/products', keys: 'منتجات اسعار' },
  { id: 'goodsback', label: 'ماذا أرجّع؟', icon: 'undo', tone: 'amber', path: '/inventory/goodsback', perm: ['purchases'], pin: true, keys: 'ارجاع بضاعه تاجر مرتجع شراء راكد موعد' },
  { id: 'gifts', label: 'القسائم والهدايا', icon: 'tag', tone: 'amber', path: '/gifts', pin: true, keys: 'بطاقه هديه كوبون قسيمه كود خصم رصيد' },
  { id: 'nearby', label: 'أجهزة معًا بلا إنترنت', icon: 'swap', tone: 'blue', path: '/nearby', pin: true, keys: 'جهازان كاشيران صندوقان راوتر واي فاي نقطه اتصال انقطع النت مزامنه' },
  { id: 'partners', label: 'الشركاء', icon: 'users', tone: 'teal', path: '/partners', perm: ['owner'], pin: true, keys: 'شريك نصيب تقسيم الربح سحب نسبه' },
  { id: 'supply', label: 'طلبيات التجار', icon: 'clipboard', tone: 'violet', path: '/inventory/orders', perm: ['purchases'], pin: true, keys: 'طلبيه تاجر مورد امر شراء طلب بضاعه وصول ناقص' },
  { id: 'orders', label: 'الطلبيات', icon: 'clipboard', tone: 'teal', path: '/orders', feature: 'orders', pin: true, keys: 'حجز تسليم عربون' },
  { id: 'quotes', label: 'عروض الأسعار', icon: 'receipt', tone: 'blue', path: '/quotes', perm: ['sell'], feature: 'quotes', pin: true, keys: 'عرض سعر تسعيره' },
  { id: 'installments', label: 'التقسيط', icon: 'calendar', tone: 'pink', path: '/installments', perm: ['see_debts'], feature: 'installments', pin: true, keys: 'اقساط قسط' },
  { id: 'serials', label: 'أرقام الأجهزة', long: 'فحص جهاز برقمه (IMEI)', icon: 'phone', tone: 'violet', path: '/serials', feature: 'serials', pin: true, keys: 'imei سيريال تسلسلي جوال لمن بعته ضمان كفاله رقم جهاز' },
  { id: 'loyalty', label: 'نقاط الولاء', icon: 'star', tone: 'amber', path: '/loyalty', perm: ['reports'], feature: 'loyalty', keys: 'نقاط مكافات' },
  { id: 'transfers', label: 'التحويلات', long: 'التحويلات والمطابقة', icon: 'swap', tone: 'teal', path: '/transfers', perm: ['cash'], pin: true, keys: 'بنك حواله اشعار كشف مطابقه' },
  { id: 'expenses', label: 'المصاريف', icon: 'coins', tone: 'pink', path: '/expenses', perm: ['cash'], keys: 'مصروف' },
  { id: 'payroll', label: 'الرواتب', icon: 'users', tone: 'violet', path: '/payroll', owner: true, pin: true, keys: 'راتب موظف سلفه' },
  { id: 'liquidity', label: 'الكاش والتطبيق', long: 'ميزان الكاش والتطبيق', icon: 'swap', tone: 'teal', path: '/liquidity', owner: true, pin: true, keys: 'عموله تحويل سيوله تكييش رصيد بنك محفظه سعر الكاش' },
  { id: 'accounting', label: 'المحاسبة', long: 'المحاسبة والشيكات', icon: 'scale', tone: 'green', path: '/accounting', perm: ['cash'], feature: 'accounting', keys: 'شيك سند صناديق قائمه دخل' },
  { id: 'warehouses', label: 'المخازن', long: 'المخازن والنقل', icon: 'warehouse', tone: 'blue', path: '/inventory/warehouses', perm: ['purchases'], keys: 'مستودع نقل' },
  { id: 'offers', label: 'العروض', long: 'العروض والخصومات', icon: 'tag', tone: 'green', path: '/offers', perm: ['products'], pin: true, keys: 'خصم تخفيض' },
  { id: 'today-prices', label: 'أسعار اليوم', icon: 'edit', tone: 'amber', path: '/products/today', perm: ['products'], pin: true, keys: 'دجاج لحوم لحمه خضار فواكه سمك تكلفه يوميه سعر متغير بورصه' },
  { id: 'prices', label: 'تحديث الأسعار', icon: 'tag', tone: 'pink', path: '/tools/prices', perm: ['products'], keys: 'رفع تخفيض نسبه' },
  { id: 'labels', label: 'ملصقات الباركود', icon: 'scan', tone: 'violet', path: '/tools/labels', perm: ['products'], keys: 'طباعه ليبل ستيكر' },
  { id: 'import', label: 'استيراد من Excel', icon: 'clipboard', tone: 'blue', path: '/tools/import', perm: ['products'], keys: 'اكسل ملف نقل اصناف' },
  { id: 'import-purchases', label: 'فواتير من Excel', long: 'فواتير المشتريات من Excel', icon: 'truck', tone: 'amber', path: '/tools/purchases', perm: ['purchases'], keys: 'اكسل ملف مشتريات فواتير شراء موردين شركات نقل برنامج قديم' },
  { id: 'chat', label: 'المحادثة', long: 'المحادثة والتعميمات', icon: 'chat', tone: 'pink', path: '/chat', keys: 'رسائل موظفين تعميم' },
  { id: 'shared', label: 'فواتير التجار', icon: 'truck', tone: 'blue', path: '/shared', perm: ['purchases', 'see_debts'], pin: true, keys: 'فاتوره واحده دفترين وصلتني رابط رمز تاجر استلام تاكيد مورد ارسلتها' },
  { id: 'shops', label: 'محلاتي', long: 'محلاتي وفروعي', icon: 'store', tone: 'violet', path: '/shops', owner: true, pin: true, keys: 'فرع فروع محل اخر ثاني مجموعه تبديل كل المحلات' },
  { id: 'reps', label: 'المندوبون', long: 'المندوبون وبضاعة سياراتهم', icon: 'truck', tone: 'green', path: '/reps', perm: ['reports'], pin: true, keys: 'مندوب مبيعات سياره توزيع خارج المحل يسلم' },
  { id: 'staff', label: 'الموظفون', long: 'الموظفون والصلاحيات', icon: 'lock', tone: 'blue', path: '/settings/staff', owner: true, keys: 'موظف صلاحيه رمز' },
  { id: 'printer', label: 'الطابعة', long: 'طابعة الفواتير', icon: 'printer', tone: 'violet', path: '/settings/printer', perm: ['settings'], keys: 'طباعه فاتوره ورق بلوتوث' },
  { id: 'textsize', label: 'حجم الخط', icon: 'eye', tone: 'teal', run: 'textsize', keys: 'تكبير تصغير كبير صغير نظر عرض كتابه' },
  { id: 'look', label: 'القفل والأصوات', long: 'القفل والأصوات وشاشة البيع', icon: 'lock', tone: 'violet', path: '/settings/appearance', perm: ['settings'], keys: 'بصمه صوت اهتزاز ربح خصوصيه' },
  { id: 'settings', label: 'الإعدادات', icon: 'sliders', tone: 'teal', path: '/settings', perm: ['settings'], keys: 'ضبط خيارات شعار عمله' },
  { id: 'backup', label: 'نسخة احتياطية', icon: 'cloud', tone: 'green', path: '/settings/sync', perm: ['settings'], keys: 'حفظ مزامنه نسخ استعاده' },
  { id: 'help', label: 'المساعدة', icon: 'help', tone: 'blue', path: '/help', keys: 'دليل شرح دعم' },
];

const BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));
export const actionById = (id) => BY_ID.get(id) || null;

/** ctx: { can(perm), feature(name), owner }. perm قائمة: تكفي واحدة منها. */
export function allowedAction(a, { can = () => true, feature = () => true, owner = true } = {}) {
  return (!a.perm || a.perm.some(can)) && (!a.feature || feature(a.feature)) && (!a.owner || owner);
}

export const PIN_MAX = 8;
/** اختصارات الرئيسية بترتيبها: ما اختاره المستخدم، وإلا فالأنسب لصلاحياته (ACTIONS مرتبة بالأكثر استعمالًا). */
export function pinnedActions(chosen, ctx) {
  const ok = (a) => a && a.pin && allowedAction(a, ctx);
  if (Array.isArray(chosen) && chosen.length) {
    const list = [...new Set(chosen)].map(actionById).filter(ok).slice(0, PIN_MAX);
    if (list.length) return list;
  }
  return ACTIONS.filter(ok).slice(0, PIN_MAX);
}
