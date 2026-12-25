// «اسأل دفترة» الذكي: منطق نقي بلا شبكة ولا قاعدة بيانات.
// نموذجان على الوسيط (site/ai/): «fast» رخيص وسريع يجيب أولًا، و«smart» أقوى يأخذ الطلب حين يتعثر الأول
// أو حين يبدو الطلب صعبًا من أوله. هنا: اختيار البداية، ومتى نحوّل، وتحويل المبالغ والكميات، ومطابقة الأسماء.
import { normalizeArabic } from './product.js';
import { findByName } from './ask.js';
import { effectiveEntries, isDiscountEntry, isPayoutEntry, entryLabel, entryNote } from './ledger.js';
import { TOPICS, topicText } from './guide.js';
import { FAQ } from './faq.js';
import { COACH_NAME } from './coach.js';

export const AI_URL = 'https://makeflow.tech/apps/cashier/ai/';
/** نسخة أدوات التطبيق: الوسيط يعرض على النموذج ما يعرف هذا التطبيق تنفيذه فقط (site/ai/index.php). */
export const TOOLS_VERSION = 5;
/** أقصى عدد جولات مع النموذج للسؤال الواحد. */
export const MAX_ROUNDS = 8;
/** جولات «fast» قبل أن نعدّه متعثرًا. */
export const FAST_ROUNDS = 5;

const NUMBER_WORDS = /(اتناش|احدعش|طعش|واحد|اثنين|اتنين|تنين|ثلاث|تلات|اربع|خمس|ست|سبع|ثمان|تمان|تسع|عشر|مي[هة]|مية|ميت|ميتين|الف|الفين|نص|ربع)/g;

/**
 * من أين نبدأ: «smart» مباشرة للطلب الطويل أو المليء بالأرقام أو المكتوب بحروف لاتينية
 * (Luna أخطأ في التجارب بالإنجليزية وفي الطلبات متعددة الأصناف والأرقام)، وإلا «fast».
 */
export function startTier(text) {
  const t = String(text || '');
  if (/[A-Za-z]{3,}/.test(t)) return 'smart';
  const words = t.trim().split(/\s+/).filter(Boolean).length;
  const nums = (t.match(/[0-9٠-٩]+([.,٫][0-9٠-٩]+)?/g) || []).length + (normalizeArabic(t).match(NUMBER_WORDS) || []).length;
  if (words > 24 || nums >= 5 || (nums >= 3 && words > 12)) return 'smart';
  return 'fast';
}

/**
 * هل نحوّل إلى «smart»؟ stats: { escalate, toolErrors, emptySearch, rounds, badArgs }.
 * يرجع سببًا قصيرًا أو null.
 */
export function escalateReason(stats) {
  if (stats.escalate) return 'asked';
  if (stats.badArgs) return 'bad-args';
  if (stats.emptySearch) return 'not-found';
  if (stats.toolErrors >= 2) return 'errors';
  if (stats.rounds >= FAST_ROUNDS) return 'rounds';
  return null;
}

// ---------- المبالغ والكميات ----------
/** 12.5 بعملة منزلتين → 1250. null إن لم يكن رقمًا موجبًا أو صفرًا. */
export function toMinor(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10 ** digits);
}
export function toMajor(minor, digits = 2) {
  return Number(((minor || 0) / 10 ** digits).toFixed(digits));
}
/** كمية بالوحدة (0.5 كيلو) → بالألف (500). null إن لم تكن موجبة. */
export function toMilli(qty) {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1000);
}

// ---------- مطابقة الأسماء ----------
/** «بو خالد» كما يكتبها الميكروفون ← «ابو خالد». */
function spoken(q) {
  return normalizeArabic(q).replace(/(^|\s)بو\s/g, '$1ابو ');
}
/**
 * يطابق اسمًا يكتبه النموذج مع قائمة: { item } إن كان واحدًا بلا لبس، { many: [...] } إن تشابه أكثر من واحد،
 * أو { none: true }. التطابق التام للاسم أو للمعرّف يحسم.
 */
export function resolveOne(list, query) {
  const q = String(query || '').trim();
  if (!q) return { none: true };
  const byId = list.find((x) => x.id === q);
  if (byId) return { item: byId };
  const n = spoken(q);
  const exact = list.filter((x) => normalizeArabic(x.name) === n);
  if (exact.length === 1) return { item: exact[0] };
  const hits = findByName(list, n, 6);
  if (!hits.length) return { none: true };
  if (hits.length === 1) return { item: hits[0] };
  return { many: hits };
}

// ---------- الرد من الوسيط ----------
/** نص رسالة النموذج من مخرجات Responses API. */
export function textOf(output = []) {
  return output.filter((o) => o.type === 'message')
    .flatMap((o) => (o.content || []).filter((c) => c.type === 'output_text' || c.type === 'text').map((c) => c.text || ''))
    .join('\n').trim();
}
/** نداءات الأدوات: [{ id, name, args, bad }]. */
export function callsOf(output = []) {
  return output.filter((o) => o.type === 'function_call').map((o) => {
    let args = {}, bad = false;
    try { args = JSON.parse(o.arguments || '{}') || {}; } catch { bad = true; }
    return { id: o.call_id, name: o.name, args, bad };
  });
}

/** اسم زبون أو تاجر كما يدخل سطر السياق: سطر واحد قصير بلا علامات تنصيص. */
const inLine = (s) => String(s || '').replace(/[\s«»"]+/g, ' ').trim().slice(0, 60);

/**
 * سطور السياق التي تُضاف للتعليمات: التاريخ واسم المحل والعملة وصلاحيات المستخدم.
 * page: { title, subject } — الصفحة التي سأل منها، وصاحبها إن كانت لزبون أو تاجر، فيفهم «هذه الصفحة» و«كم عليه؟».
 */
export function contextText({ now = new Date(), shop = '', currency = '₪', role = 'owner', can = () => true, features = [], voice = false, page = null } = {}) {
  const days = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const two = (x) => String(x).padStart(2, '0');
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const no = [['see_profit', 'الربح والتكلفة'], ['see_debts', 'ديون الزبائن'], ['purchases', 'المشتريات والتجار'], ['sell', 'البيع'], ['products', 'تعديل الأصناف'], ['cash', 'الصندوق والمصاريف']]
    .filter(([p]) => !can(p)).map(([, t]) => t);
  return [
    `اليوم: ${days[now.getDay()]} ${day}، الساعة ${two(now.getHours())}:${two(now.getMinutes())}. الأسبوع يبدأ السبت.`,
    shop ? `المحل: ${shop}.` : '',
    `العملة: ${currency}.`,
    role === 'owner' ? 'المستخدم: صاحب المحل.' : `المستخدم: موظف.${no.length ? ` ليس له صلاحية: ${no.join('، ')} — لا تذكر له أرقامها.` : ''}`,
    `اسمك الذي يراه المستخدم: «${COACH_NAME}».`,
    page && page.title ? `يسأل وهو في صفحة «${inLine(page.title)}»${inLine(page.subject) ? ` لـ«${inLine(page.subject)}»: إن قال «هذا» أو «عليه» أو «له» بلا اسم فهو المقصود` : ''}.` : '',
    features.length ? `ميزات مفعّلة في المحل: ${features.join('، ')}.` : '',
    voice ? 'هذا السؤال قيل بالميكروفون: قد تكون فيه كلمات سُمعت خطأ — طابقها مع أسماء المحل.' : '',
  ].filter(Boolean).join('\n');
}

// ---------- متابعة الحديث ----------
/** ما يراه النموذج من جواب سابق: نصه وما جُهّز معه من مسودات وحالها («لا، خليها 180» تحتاج أن يعرف ما كانت). */
export function pastText(a) {
  const drafts = (a.drafts || []).map((d) => `${d.title} (${d.state === 'done' ? 'أكّدها المستخدم وحُفظت' : d.state === 'cancelled' ? 'ألغاها المستخدم' : 'مسودة لم تُؤكَّد بعد'})`);
  return [a.text || '', drafts.length ? `[مسودات جهّزتها: ${drafts.join('؛ ')}]` : ''].filter(Boolean).join('\n');
}

/**
 * آخر سطر في جواب النموذج قد يكون اقتراحات للمتابعة: «>> اقتراح | اقتراح».
 * يرجع { text: الجواب بلا السطر, suggestions: [حتى 3] }.
 */
export function splitSuggestions(text) {
  const lines = String(text || '').split('\n');
  const i = lines.findIndex((l) => /^\s*(>>|»»)/.test(l));
  if (i < 0) return { text: String(text || '').trim(), suggestions: [] };
  const suggestions = lines.slice(i).join(' ').replace(/>>|»»/g, ' ').split('|')
    .map((x) => x.replace(/[«»"]/g, '').trim()).filter((x) => x.length > 1 && x.length <= 60).slice(0, 3);
  return { text: lines.slice(0, i).join('\n').trim(), suggestions };
}

const YES = ['اكد', 'اكدها', 'اكده', 'تاكيد', 'اكيد', 'نعم', 'ايوه', 'ايوا', 'اه', 'تمام', 'موافق', 'احفظ', 'احفظها', 'احفظه', 'سجل', 'سجلها', 'سجله', 'ماشي', 'يلا', 'اوكي', 'اوك', 'ok', 'yes', 'صح', 'مزبوط', 'مضبوط', 'افتحها', 'افتح'];
const NO_WORDS = ['الغ', 'الغي', 'الغيها', 'الغاء', 'لا', 'لا تحفظ', 'بلاش', 'خلص بلاش', 'امسحها', 'cancel', 'no', 'تراجع'];
/**
 * هل كلام المستخدم مجرد تأكيد أو إلغاء للمسودة المعروضة؟ 'yes' | 'no' | null.
 * كلمة أو كلمتان فقط: «أكّد»، «نعم احفظها»، «لا» — وأي كلام أطول يذهب للمساعد.
 */
export function confirmWord(text) {
  const q = normalizeArabic(String(text || '').replace(/[.!؟?،,]/g, ' ')).trim();
  if (!q || q.split(/\s+/).length > 3) return null;
  const words = q.split(/\s+/);
  if (NO_WORDS.includes(q) || (words[0] === 'لا' && words.length <= 2 && !YES.includes(words[1] || ''))) return 'no';
  if (words.every((w) => YES.includes(w) || w === 'يا' || w === 'ريت')) return 'yes';
  return null;
}

// ---------- حركة الديون في فترة ----------
/**
 * entries: كل قيود الزبائن. يرجع ما جرى بين from و to (ISO، to غير داخل):
 * { newDebt, collected, discounts, returned, paidOut, rows: [{ customer_id, newDebt, collected, discounts, returned, paidOut, moves }] }
 * الملغى وقيده العكسي لا يُحسبان. الأكثر دينًا جديدًا أولًا.
 */
export function debtActivity(entries, from, to) {
  const by = new Map();
  const total = { newDebt: 0, collected: 0, discounts: 0, returned: 0, paidOut: 0 };
  for (const e of effectiveEntries(entries)) {
    if (e.created_at < from || e.created_at >= to) continue;
    const r = by.get(e.customer_id) || { customer_id: e.customer_id, newDebt: 0, collected: 0, discounts: 0, returned: 0, paidOut: 0, moves: 0 };
    let k;
    if (e.type === 'payment') k = 'collected';
    else if (e.type === 'return_credit') k = 'returned';
    else if (isDiscountEntry(e)) k = 'discounts';
    else if (isPayoutEntry(e)) k = 'paidOut';
    else if (e.type === 'opening' || e.type === 'import') continue; // رصيد منقول، ليس حركة يوم
    else k = 'newDebt';
    const v = k === 'newDebt' || k === 'paidOut' ? e.amount : -e.amount;
    r[k] += v; total[k] += v; r.moves += 1;
    by.set(e.customer_id, r);
  }
  return { ...total, rows: [...by.values()].sort((a, b) => b.newDebt - a.newDebt || b.collected - a.collected) };
}

/** سطر من كشف حساب زبون كما يراه النموذج (المبالغ بأصغر وحدة). */
export function statementRow(e) {
  return { date: String(e.created_at).slice(0, 10), what: entryLabel(e) || 'قيد', note: entryNote(e)?.slice(0, 400) || null, amount: e.amount, balance: e.balance };
}

// ---------- تغيير أسعار مجموعة ----------
/**
 * السعر الجديد بعد نسبة (percent) أو مبلغ (amount بأصغر وحدة)، مقرَّبًا لأقرب step (بأصغر وحدة، 10 = عُشر).
 * لا ينزل عن step واحد.
 */
export function bulkPrice(price, { percent = 0, amount = 0, step = 10 } = {}) {
  const raw = price * (1 + percent / 100) + amount;
  const st = Math.max(1, Math.round(step));
  return Math.max(st, Math.round(raw / st) * st);
}

// ---------- «كيف أعمل كذا؟»: بحث في دليل التطبيق والأسئلة الشائعة ----------
const HELP_FILLER = new Set(['كيف', 'كيفيه', 'طريقه', 'اعمل', 'اسوي', 'بدي', 'اريد', 'ممكن', 'وين', 'اين', 'من', 'في', 'على', 'عن', 'الى', 'هل', 'شو', 'ما', 'هو', 'هي', 'او', 'ان', 'لو', 'انا', 'التطبيق', 'بالتطبيق', 'دفتره', 'زر', 'شاشه', 'صفحه'].map(normalizeArabic));
const strip = (w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w);
/**
 * أقرب مواضيع الدليل والأسئلة الشائعة لسؤال: { topics: [{ id, title, why, steps, tips, route }], faq: [{ q, a, route }] }.
 */
export function searchHelp(question, { topics = TOPICS, faq = FAQ, max = 2 } = {}) {
  const words = [...new Set(normalizeArabic(question).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !HELP_FILLER.has(w)).map(strip))];
  if (!words.length) return { topics: [], faq: [] };
  const score = (title, body) => {
    const t = normalizeArabic(title), b = normalizeArabic(body);
    let s = 0;
    for (const w of words) { if (t.includes(w)) s += 3; else if (b.includes(w)) s += 1; }
    return s;
  };
  const need = Math.max(1, Math.ceil(words.length / 2));
  const ts = topics.map((t) => ({ t, s: score(`${t.title} ${t.keys || ''}`, topicText(t)) })).filter((x) => x.s >= need + 1)
    .sort((a, b) => b.s - a.s).slice(0, max)
    .map(({ t }) => ({ id: t.id, title: t.title, why: t.why, steps: t.steps, tips: (t.tips || []).slice(0, 3), route: (t.routes || [])[0] || null }));
  const hits = faq.flatMap((g) => g.items).map((it) => ({ it, s: score(it.q, it.a) })).filter((x) => x.s >= need + 1).sort((a, b) => b.s - a.s);
  // «شو الجديد؟»: كل كلمات السؤال في عنوان سؤال قائم بذاته (alone) — جوابه وحده، بلا مواضيع فيها كلمة «جديد»
  const alone = hits[0] && hits[0].it.alone && hits[0].s >= words.length * 3 ? hits[0].it : null;
  if (alone) return { topics: [], faq: [{ q: alone.q, a: alone.a, route: alone.go ? alone.go[0] : null }] };
  const fs = hits.slice(0, max + 1)
    .map(({ it }) => ({ q: it.q, a: it.a, route: it.go ? it.go[0] : null }));
  return { topics: ts, faq: fs };
}

// ---------- الشاشات التي يستطيع المساعد أن يفتحها بزر ----------
/** key → { route, label, perm?, feature? }. الصفحات التي تحتاج اسمًا (زبون، تاجر، صنف) تُحلّ في features/ask. */
export const SCREENS = Object.freeze({
  home: { route: '/', label: 'الرئيسية' },
  sale: { route: '/sale', label: 'البيع', perm: 'sell' },
  returns: { route: '/sale/returns', label: 'المرتجع', perm: 'returns' },
  invoices: { route: '/invoices', label: 'الفواتير' },
  products: { route: '/products', label: 'الأصناف' },
  new_product: { route: '/products/edit', label: 'صنف جديد', perm: 'products' },
  quick_add: { route: '/products/rapid', label: 'إضافة سريعة بالمسح', perm: 'products' },
  offers: { route: '/offers', label: 'العروض', perm: 'products' },
  price_update: { route: '/tools/prices', label: 'تحديث الأسعار', perm: 'products' },
  labels: { route: '/tools/labels', label: 'طباعة الملصقات', perm: 'products' },
  import_excel: { route: '/tools/import', label: 'استيراد من Excel', perm: 'products' },
  customers: { route: '/customers', label: 'الزبائن والديون' },
  debt_reminders: { route: '/customers/remind', label: 'تذكير المدينين', perm: 'see_debts' },
  debt_aging: { route: '/customers/aging', label: 'أعمار الديون', perm: 'see_debts' },
  debt_dues: { route: '/customers/dues', label: 'مواعيد السداد', perm: 'see_debts' },
  supplier_orders: { route: '/inventory/orders', label: 'طلبيات التجار', perm: 'purchases' },
  shared_invoices: { route: '/shared', label: 'فواتير التجار' },
  goods_back: { route: '/inventory/goodsback', label: 'ماذا أرجّع؟', perm: 'purchases' },
  auditor: { route: '/auditor', label: 'المدقق المالي', perm: 'owner', feature: 'auditor' },
  gift_cards: { route: '/gifts', label: 'القسائم والهدايا' },
  nearby: { route: '/nearby', label: 'أجهزة معًا بلا إنترنت' },
  partners: { route: '/partners', label: 'الشركاء', perm: 'owner' },
  shops: { route: '/shops', label: 'محلاتي وفروعي', perm: 'owner' },
  reps: { route: '/reps', label: 'المندوبون' },
  cash_app_balance: { route: '/liquidity', label: 'ميزان الكاش والتطبيق', perm: 'owner' },
  suppliers: { route: '/suppliers', label: 'التجار', perm: 'purchases' },
  inventory: { route: '/inventory', label: 'المخزون', perm: 'purchases' },
  purchase: { route: '/inventory/purchase', label: 'فاتورة شراء', perm: 'purchases' },
  stock_count: { route: '/inventory/count', label: 'الجرد', perm: 'purchases' },
  reorder: { route: '/inventory/assistant', label: 'ماذا أطلب', perm: 'purchases' },
  reports: { route: '/reports', label: 'التقارير', perm: 'reports' },
  daily_report: { route: '/reports/daily', label: 'تقرير اليوم', perm: 'reports' },
  health: { route: '/reports/health', label: 'صحة المحل', perm: 'reports' },
  cash: { route: '/cash', label: 'الصندوق', perm: 'drawer' },
  expenses: { route: '/expenses', label: 'المصاريف', perm: 'cash' },
  payroll: { route: '/payroll', label: 'الرواتب', perm: 'owner' },
  orders: { route: '/orders', label: 'الطلبيات', feature: 'orders' },
  quotes: { route: '/quotes', label: 'عروض الأسعار', perm: 'sell', feature: 'quotes' },
  installments: { route: '/installments', label: 'التقسيط', perm: 'see_debts', feature: 'installments' },
  loyalty: { route: '/loyalty', label: 'نقاط الولاء', perm: 'reports', feature: 'loyalty' },
  cheques: { route: '/accounting/cheques', label: 'الشيكات', perm: 'cash', feature: 'accounting' },
  accounting: { route: '/accounting', label: 'المحاسبة', perm: 'cash', feature: 'accounting' },
  settings: { route: '/settings', label: 'الإعدادات', perm: 'settings' },
  staff: { route: '/settings/staff', label: 'الموظفون والصلاحيات', perm: 'owner' },
  change_log: { route: '/trail', label: 'سجل الحركات', perm: 'owner' },
  printer: { route: '/settings/printer', label: 'الطابعة', perm: 'settings' },
  features: { route: '/settings/features', label: 'الميزات', perm: 'settings' },
  backup: { route: '/account', label: 'حسابي والنسخ الاحتياطي', perm: 'settings' },
  subscribe: { route: '/subscribe', label: 'الاشتراك' },
  help: { route: '/help', label: 'دليل الاستخدام' },
  support: { route: '/chat', label: 'الدعم الفني' },
});
