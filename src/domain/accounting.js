// المحاسبة (نقي): دفاتر المحل تُشتق من عمله اليومي — لا أحد يكتب قيدًا ليبيع.
// كل فاتورة ودفعة ومصروف وشيك وسند يتحوّل هنا إلى قيد مزدوج متوازن (مدين = دائن)، ومنها:
//   قيود اليومية، دفتر الأستاذ لكل حساب، ميزان المراجعة، قائمة الدخل، والميزانية العمومية.
// الأرصدة لا تُحفظ في أي مكان: تُحسب من السجلات نفسها، فلا «ترحيل» ولا دفاتر تخرج عن الواقع.
// إقفال السنة المالية (domain/closing.js) تاريخ فقط: قيوده تُكتب هنا وحدها من أرصدة ذلك التاريخ.
//
// المطابقة مع باقي التطبيق (يتحقق منها tests/accounting.test.mjs):
//   حساب الزبائن  = مجموع كشوف الزبائن          حساب التجار = مجموع كشوف التجار
//   حساب الدرج    = «يجب أن يكون في الدرج الآن»   حساب البضاعة = قيمة المخزون بالتكلفة
//   شيكات برسم التحصيل = الشيكات الواردة التي لم تُصرف بعد
import { chequeVoucherKind } from './cheques.js';
import { byTime, costFields, costValue, fineCost, foldProduct, knownFine, REVALUE_NOTE } from './stock.js';
import { categoryName, EXPENSE_CATEGORIES } from './expenses.js';
import { isVoidEntry, isDiscountEntry, isPayoutEntry, isOffsetEntry, DISCOUNT_NOTE } from './ledger.js';
import { formatMoney } from './currency.js';
import { dateTimeText, replacedIds } from './invoice.js';
import { closingLabel } from './closing.js';
import { isLinkMovement } from './link.js';
import { splitDrawers } from './cash.js';
import { missingCosts } from './costing.js';

export const DRAWER = 'drawer';

export const ACCOUNT_TYPES = Object.freeze({
  asset: { name: 'الأصول', hint: 'ما يملكه المحل', debit: true },
  liability: { name: 'الالتزامات', hint: 'ما على المحل للغير', debit: false },
  equity: { name: 'حقوق الملكية', hint: 'ما لصاحب المحل', debit: false },
  income: { name: 'الإيرادات', hint: 'ما كسبه المحل', debit: false },
  expense: { name: 'المصاريف', hint: 'ما كلّف المحل', debit: true },
});
export const TYPE_ORDER = Object.freeze(['asset', 'liability', 'equity', 'income', 'expense']);

// الحسابات الثابتة: المفتاح ← [الرمز، الاسم، النوع]
const FIXED = Object.freeze({
  drawer: ['1101', 'الصندوق (الدرج)', 'asset'],
  bank_other: ['1199', 'تحويلات بطريقة غير محددة', 'asset'],
  ar: ['1201', 'الزبائن (لك عندهم)', 'asset'],
  cheques_in: ['1301', 'شيكات برسم التحصيل', 'asset'],
  inventory: ['1401', 'البضاعة (المخزون)', 'asset'],
  ap: ['2101', 'التجار (عليك لهم)', 'liability'],
  cheques_out: ['2201', 'شيكات عليك لم تُصرف', 'liability'],
  vat: ['2301', 'ضريبة القيمة المضافة (للدولة)', 'liability'],
  deposits: ['2401', 'عربون الطلبيات (مقدَّم من الزبائن)', 'liability'],
  capital: ['3101', 'رأس المال والأرصدة الافتتاحية', 'equity'],
  owner: ['3201', 'جاري صاحب المحل (مسحوبات وإيداعات)', 'equity'],
  // مقابل تكلفة ما بيع ولم يدخل المخزون بتكلفته (صنف كُتب باليد): حساب البضاعة لا يتغيّر
  unrecorded: ['3301', 'بضاعة بيعت ولم تُسجَّل في المخزون', 'equity'],
  suspense: ['3901', 'فروقات تحتاج مراجعة', 'equity'],
  sales: ['4101', 'المبيعات', 'income'],
  sales_returns: ['4102', 'مردودات المبيعات', 'income'],
  other_income: ['4201', 'إيرادات أخرى', 'income'],
  cogs: ['5101', 'تكلفة البضاعة المباعة', 'expense'],
  purchases_misc: ['5102', 'بضاعة بالدين بلا فاتورة أصناف', 'expense'],
  damage: ['5103', 'بضاعة تالفة', 'expense'],
  stock_diff: ['5104', 'فروقات الجرد وتقييم المخزون', 'expense'],
  uncosted: ['5105', 'مبيعات بلا تكلفة معروفة (لم تُحسب ربحًا)', 'expense'],
  fees: ['5201', 'رسوم التحويل', 'expense'],
  cash_diff: ['5202', 'عجز وزيادة الصندوق', 'expense'],
  other_expense: ['5299', 'مصاريف أخرى', 'expense'],
});
const CUSTOM_BASE = Object.freeze({ asset: 1900, liability: 2900, equity: 3900, income: 4900, expense: 5900 });

/** حسابات المحل الخاصة (settings.accounts) بعد التنظيف: [{ id, name, type }]. */
export function customAccounts(list) {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const name = String(a?.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!a || !a.id || !name || !ACCOUNT_TYPES[a.type] || a.deleted) continue;
    out.push({ id: String(a.id), name, type: a.type });
  }
  return out;
}

/** رسالة خطأ أو null. */
export function accountProblem({ name, type }, existing = []) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) return 'اكتب اسم الحساب';
  if (!ACCOUNT_TYPES[type]) return 'اختر نوع الحساب';
  if (existing.some((a) => a.name === n)) return 'يوجد حساب بهذا الاسم';
  return null;
}

/** صناديق المحل الإضافية (settings.boxes) بعد التنظيف: [{ id, name, kind: 'cash'|'bank', opening, since, active }]. */
export function shopBoxes(settings) {
  const list = settings && Array.isArray(settings.boxes) ? settings.boxes : [];
  const out = [];
  for (const b of list) {
    const name = String(b?.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!b || !b.id || !name) continue;
    out.push({
      id: String(b.id), name, kind: b.kind === 'bank' ? 'bank' : 'cash',
      opening: Number.isSafeInteger(b.opening) ? b.opening : 0, since: b.since || null, active: b.active !== false,
    });
  }
  return out;
}

/** رسالة خطأ أو null. */
export function boxProblem({ name, opening = 0 }, existing = [], exceptId = null) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) return 'اكتب اسم الصندوق';
  if (!Number.isSafeInteger(opening)) return 'الرصيد غير صحيح';
  if (existing.some((b) => b.id !== exceptId && b.active !== false && b.name === n)) return 'يوجد صندوق بهذا الاسم';
  return null;
}

/**
 * دليل الحسابات: الثابتة + حساب لكل طريقة دفع بالتحويل (بنك، محفظة) + الصناديق + بنود المصاريف + الحسابات الخاصة.
 * الرموز ثابتة ما دام ترتيب الإعداد ثابتًا (الجديد يأخذ الرقم التالي).
 * ctx: { methods: [payment_methods], boxes: shopBoxes(), accounts: customAccounts(), expenseCategories: [أسماء بنود المحل] }
 */
export function makeChart({ methods = [], boxes = [], accounts = [], expenseCategories = [] } = {}) {
  const map = new Map();
  const put = (key, code, name, type, extra = {}) => map.set(key, { key, code, name, type, ...extra });
  for (const [key, [code, name, type]] of Object.entries(FIXED)) put(key, code, name, type);
  const order = (a, b) => (a.sort || 0) - (b.sort || 0) || String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.id).localeCompare(String(b.id));
  const cashMethods = new Set(methods.filter((m) => m.kind === 'cash').map((m) => m.id));
  methods.filter((m) => m.kind === 'transfer').sort(order).forEach((m, i) => put(`method:${m.id}`, String(1151 + i), m.name, 'asset', { money: 'bank', deleted: !!m.deleted }));
  boxes.filter((b) => b.kind === 'cash').forEach((b, i) => put(`box:${b.id}`, String(1111 + i), b.name, 'asset', { money: 'cash', closed: !b.active }));
  boxes.filter((b) => b.kind === 'bank').forEach((b, i) => put(`box:${b.id}`, String(1131 + i), b.name, 'asset', { money: 'bank', closed: !b.active }));
  EXPENSE_CATEGORIES.forEach((c, i) => put(`exp:${c.key}`, String(5301 + i), `مصاريف: ${c.name}`, 'expense'));
  expenseCategories.forEach((n, i) => { if (!map.has(`exp:${n}`)) put(`exp:${n}`, String(5351 + i), `مصاريف: ${n}`, 'expense'); });
  const counters = {};
  for (const a of accounts) {
    counters[a.type] = (counters[a.type] || 0) + 1;
    put(`acc:${a.id}`, String(CUSTOM_BASE[a.type] + counters[a.type]), a.name, a.type, { custom: true });
  }
  const boxIds = new Set(boxes.map((b) => b.id));
  let unknown = 0;
  const chart = {
    cashMethods, boxIds,
    /** معلومات حساب بمفتاحه؛ المفتاح غير المعروف (بند مصاريف قديم، طريقة دفع محذوفة) يأخذ اسمًا معقولًا ولا يضيع. */
    info(key) {
      if (map.has(key)) return map.get(key);
      const k = String(key);
      const made = k.startsWith('exp:') ? { key: k, code: String(5390 + (++unknown % 9)), name: `مصاريف: ${categoryName(k.slice(4))}`, type: 'expense' }
        : k.startsWith('method:') || k.startsWith('box:') ? { key: k, code: '1198', name: 'صندوق أو طريقة دفع محذوفة', type: 'asset', money: 'bank' }
          : { key: k, code: '3902', name: 'حساب محذوف', type: 'equity' };
      map.set(k, made);
      return made;
    },
    has: (key) => map.has(key),
    /** كل الحسابات مرتبة برمزها. */
    all: () => [...map.values()].sort((a, b) => a.code.localeCompare(b.code) || a.name.localeCompare(b.name, 'ar')),
    /**
     * مفتاح حساب الصندوق من معرّفه في السجلات: 'drawer' أو طريقة دفع نقدية ← الدرج، صندوق ← box:،
     * طريقة تحويل ← method:، وفارغ ← fallback.
     */
    money(id, fallback = 'bank_other') {
      if (!id) return fallback;
      if (id === DRAWER || cashMethods.has(id)) return DRAWER;
      if (boxIds.has(id)) return `box:${id}`;
      return `method:${id}`;
    },
  };
  return chart;
}

/** حساب المال لدفعة: نقدًا ← الدرج دائمًا؛ تحويل ← حساب طريقته (أو الصندوق إن كانت الطريقة صندوقًا). */
function paymentAccount(chart, p) {
  if (p.method_kind === 'cash') return DRAWER;
  return chart.money(p.method_id);
}

const costOf = (m) => costValue(Math.abs(m.qty), fineCost(m.unit_cost, m.cost_milli));
/** قيد يُبنى سطرًا سطرًا (dr مدين، cr دائن) ثم يُضاف إلى القائمة موزونًا (done). السجل نفسه بلا دوال: عشرات الآلاف منه تبقى خفيفة. */
class Draft {
  constructor(record, list) { this.e = record; this.list = list; }
  dr(account, v) {
    if (!v) return this;
    const { lines } = this.e, debit = v > 0;
    for (const l of lines) {
      if (l.account !== account || (debit ? l.debit <= 0 : l.credit <= 0)) continue;
      if (debit) l.debit += v; else l.credit -= v;
      return this;
    }
    lines.push(debit ? { account, debit: v, credit: 0 } : { account, debit: 0, credit: -v });
    return this;
  }
  cr(account, v) { return this.dr(account, -v); }
  done() {
    let diff = 0;
    for (const l of this.e.lines) diff += l.debit - l.credit;
    if (diff !== 0) this.cr('suspense', diff);
    if (this.e.lines.length) this.list.push(this.e);
  }
}
/** أصناف غُيّرت تكلفتها بحركة لا تحمل القديمة: حسابها يحتاج كل حركات الصنف (انظر revaluations). */
export const needsFullHistory = (movements) => [...new Set(movements.filter((m) => m.type === 'adjustment' && !m.ref_type && m.note === REVALUE_NOTE && m.qty < 0 && !Number.isSafeInteger(m.unit_cost)).map((m) => m.product_id))];
/**
 * حركات إعادة تقييم التكلفة: Map(id → { type: 'revalue' | 'opening', m: الحركة بتكلفتها }).
 * حركة الخروج المكتوبة قبل 1.43 لا تحمل التكلفة القديمة: تُحسب من حركات الصنف التي قبلها.
 */
function revaluations(movements) {
  const out = new Map();
  const byProduct = new Map();
  for (const m of movements) {
    if (m.type === 'adjustment' && !m.ref_type && m.note === REVALUE_NOTE) byProduct.set(m.product_id, []);
  }
  if (!byProduct.size) return out;
  for (const m of movements) if (!m.branch_id && byProduct.has(m.product_id)) byProduct.get(m.product_id).push(m);
  for (const list of byProduct.values()) {
    list.sort(byTime);
    list.forEach((m, i) => {
      if (m.note !== REVALUE_NOTE || m.type !== 'adjustment' || m.ref_type || m.qty >= 0) return;
      let was = m;
      if (!Number.isSafeInteger(m.unit_cost)) { const s = foldProduct(list.slice(0, i)); was = { ...m, ...costFields(fineCost(s.avgCost, s.avgFine)) }; }
      const type = fineCost(was.unit_cost, was.cost_milli) > 0 ? 'revalue' : 'opening';
      const back = list.slice(i + 1).find((x) => x.note === REVALUE_NOTE && x.qty === -m.qty && !out.has(x.id));
      out.set(m.id, { type, m: was });
      if (back) out.set(back.id, { type, m: back });
    });
  }
  return out;
}
const pad = (n) => String(n).padStart(2, '0');
/** يوم محلي 'YYYY-MM-DD' من وقت ISO. */
export function dayKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** أول لحظة من اليوم التالي لهذا الوقت (ISO). */
function nextDayStart(iso) {
  const d = new Date(iso);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).toISOString();
}

// ---------- ما يدخل الدرج ويخرج منه خارج البيع والدفعات: سندات وشيكات ----------
/** هل هذا السند قائم وله أثر مالي مباشر؟ (سند المصروف أثره في جدول المصاريف) */
export const liveVoucher = (v) => !v.deleted && v.status !== 'void' && !v.ref_table;

/** حركات الدرج من السندات والشيكات: [{ at, delta, source, by }]. من صرف الشيك لا يُحفظ معه: نقده في صندوق صاحب المحل. */
export function drawerExtraFlows({ vouchers = [], cheques = [] }, chart) {
  const out = [];
  for (const v of vouchers) {
    if (!liveVoucher(v)) continue;
    if (v.type === 'journal') {
      // قيد يدوي على حساب الدرج: مدينه نقد دخل، ودائنه نقد خرج
      const delta = (Array.isArray(v.lines) ? v.lines : []).reduce((a, l) => a + (l.account === DRAWER ? (l.debit || 0) - (l.credit || 0) : 0), 0);
      if (delta) out.push({ at: v.created_at, delta, source: 'journal', by: v.created_by });
      continue;
    }
    const from = chart.money(v.account, null);
    const to = v.type === 'transfer' ? chart.money(v.to_account, null) : null;
    if (v.type === 'receipt' && from === DRAWER) out.push({ at: v.created_at, delta: v.amount, source: 'voucher', by: v.created_by });
    if (v.type === 'payment' && from === DRAWER) out.push({ at: v.created_at, delta: -v.amount, source: 'voucher', by: v.created_by });
    if (v.type === 'transfer' && from !== to) {
      if (from === DRAWER) out.push({ at: v.created_at, delta: -v.amount, source: 'transfer', by: v.created_by });
      if (to === DRAWER) out.push({ at: v.created_at, delta: v.amount, source: 'transfer', by: v.created_by });
    }
  }
  for (const c of cheques) {
    if (c.deleted || c.status !== 'cleared' || chart.money(c.account, null) !== DRAWER) continue;
    out.push({ at: c.status_at || c.updated_at, delta: c.direction === 'in' ? c.amount : -c.amount, source: 'cheque' });
  }
  return out;
}

/** مجموع ما دخل الدرج وخرج منه بالسندات والشيكات منذ since: { in, out }. mine(by, at): حركات درج واحد فقط. */
export function drawerExtras(data, chart, since, mine = null) {
  let i = 0, o = 0;
  for (const f of drawerExtraFlows(data, chart)) {
    if (f.at < since || (mine && !mine(f.by, f.at))) continue;
    if (f.delta > 0) i += f.delta; else o -= f.delta;
  }
  return { in: i, out: o };
}

/**
 * يحاكي الدرج كما تحسبه شاشة الصندوق: بلا وردية مفتوحة يبدأ كل يوم من صفر، والوردية تبدأ بنقدها الافتتاحي،
 * والإغلاق يقارن المعدود بالمتوقع ثم يُسلَّم النقد لصاحب المحل. يرجع { steps, balance }:
 *   steps: [{ at, kind: 'open'|'close'|'day', before, opening?, counted?, session? }]
 */
export function simulateDrawer({ flows, sessions = [], now }) {
  const ev = [];
  for (const f of flows) ev.push({ at: f.at, order: 3, flow: f.delta });
  for (const s of sessions) {
    if (s.deleted || !s.opened_at) continue;
    // فتح تلا إغلاقًا من جهاز ساعته متقدمة: مكانه بعد ذلك الإغلاق
    const after = s.expected?.after ? sessions.find((c) => c.id === s.expected.after) : null;
    ev.push({ at: after && after.closed_at > s.opened_at ? after.closed_at : s.opened_at, order: 2, open: s });
    if (s.closed_at) ev.push({ at: s.closed_at, order: 1, close: s });
  }
  ev.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
  const steps = [];
  // درج واحد للمحل: الإغلاق ينهي كل ما فُتح قبله (domain/cash.js openSessions). وإغلاق ثانٍ لفترة أُغلقت من جهاز آخر
  // عدّ النقد نفسه مرة ثانية: لا زيادة ولا عجز منه
  let bal = 0, open = 0, last = null, lastClose = null;
  const newDay = (at) => {
    if (open === 0 && last !== null && bal !== 0 && dayKey(at) !== dayKey(last)) {
      steps.push({ at: nextDayStart(last), kind: 'day', before: bal });
      bal = 0;
    }
  };
  for (const e of ev) {
    newDay(e.at);
    if (e.open) {
      const opening = Number.isSafeInteger(e.open.opening_cash) ? e.open.opening_cash : 0;
      if (opening !== bal) steps.push({ at: e.at, kind: 'open', before: bal, opening, session: e.open.id });
      bal = opening; open += 1;
    } else if (e.close) {
      const again = lastClose && e.close.opened_at < lastClose.closed_at && e.close.expected?.after !== lastClose.id;
      const c = !again && e.close.counted && Number.isSafeInteger(e.close.counted.cash) ? e.close.counted.cash : bal;
      if (bal !== 0 || c !== 0) steps.push({ at: e.at, kind: 'close', before: bal, counted: c, session: e.close.id });
      bal = 0; open = 0; lastClose = e.close;
    } else bal += e.flow;
    last = e.at;
  }
  if (now && (last === null || now > last)) newDay(now);
  return { steps, balance: bal };
}

/** بيان قيد شيك في كشف زبون أو تاجر: استلام، رجوع، تجيير، إصدار، إلغاء. */
function chequeMemo(c, entry, name, supplierSide = false) {
  const label = `شيك ${c.number || ''}`.trim();
  if (isVoidEntry(entry)) return `تصحيح ${label} — ${name}`;
  if (c.direction === 'in') {
    if (supplierSide) return entry.amount < 0 ? `تجيير ${label} إلى ${name}` : `رجوع ${label} المجيَّر إلى ${name}`;
    return entry.amount < 0 ? `استلام ${label} من ${name}` : `رجوع ${label} من ${name}`;
  }
  return entry.amount < 0 ? `إصدار ${label} إلى ${name}` : `${c.status === 'bounced' ? 'رجوع' : 'إلغاء'} ${label} إلى ${name}`;
}

// ---------- بناء قيود اليومية ----------
/**
 * data: { invoices, payments, customerEntries, supplierEntries, movements, expenses, sessions, vouchers, cheques,
 *         boxes, stockValue (قيمة المخزون الآن بالتكلفة، أو null), now (ISO),
 *         closings: إقفالات السنة المالية من shopClosings() — [{ id, date, end }],
 *         backdated: Set معرّفات فواتير البيع التي أُدخلت بتاريخ قديم (سجل العمليات invoice_backdated)،
 *         customerNames / supplierNames: Map(id → اسم) لبيان القيد (اختياري)، userNames(مفتاح الدرج) → اسم صاحبه }
 * يرجع القيود مرتبة بالتاريخ: [{ id, date, kind, memo, number, ref: { type, id } | null, lines: [{ account, debit, credit }] }]
 * كل قيد متوازن دائمًا: ما لا يجد مقابله (سجل لم يصل من جهاز آخر بعد) يذهب إلى «فروقات تحتاج مراجعة».
 */
export function buildJournal(data, chart) {
  const {
    invoices = [], payments = [], customerEntries = [], supplierEntries = [], movements = [], expenses = [],
    sessions = [], vouchers = [], cheques = [], boxes = [], stockValue = null, now = null, closings = [], backdated = new Set(),
    customerNames = new Map(), supplierNames = new Map(), userNames = () => 'موظف', uncosted = null,
  } = data;
  const cn = (id) => customerNames.get(id) || 'زبون';
  const sn = (id) => supplierNames.get(id) || 'تاجر';
  const entries = [];
  const entry = (id, date, kind, memo, { number = null, ref = null } = {}) => new Draft({ id, date, kind, memo, number, ref, lines: [] }, entries);

  const invById = new Map(invoices.filter((i) => !i.deleted).map((i) => [i.id, i]));
  const chequeById = new Map(cheques.filter((c) => !c.deleted).map((c) => [c.id, c]));
  // شيك حُذف (سُجّل خطأ): قيوده وقيودها العكسية تبقى في كشف الزبون، ومقابلها حساب الشيكات نفسه فتتصافى
  const chequeAny = new Map(cheques.map((c) => [c.id, c]));
  const paysOf = new Map();   // invoice_id → دفعات (غير الآجل)
  const loose = [];           // دفعات بلا فاتورة
  for (const p of payments) {
    if (p.method_kind === 'credit') continue; // الآجل ليس مالًا: أثره في كشف الزبون
    if (p.invoice_id && invById.has(p.invoice_id)) { if (!paysOf.has(p.invoice_id)) paysOf.set(p.invoice_id, []); paysOf.get(p.invoice_id).push(p); } else loose.push(p);
  }
  const payIds = new Set(loose.map((p) => p.id));
  const group = (rows) => {
    const byInvoice = new Map(), byPayment = new Map(), rest = [];
    for (const e of rows) {
      if (e.invoice_id && invById.has(e.invoice_id)) { if (!byInvoice.has(e.invoice_id)) byInvoice.set(e.invoice_id, []); byInvoice.get(e.invoice_id).push(e); }
      else if (e.payment_id && payIds.has(e.payment_id)) { if (!byPayment.has(e.payment_id)) byPayment.set(e.payment_id, []); byPayment.get(e.payment_id).push(e); }
      else rest.push(e);
    }
    return { byInvoice, byPayment, rest };
  };
  const cust = group(customerEntries);
  const supp = group(supplierEntries);
  const money = (e, p, fee = 0) => { const acc = paymentAccount(chart, p); const v = p.amount - fee; if (p.direction === 'in') e.dr(acc, v); else e.cr(acc, v); };
  // فاتورة قديمة أُدخلت بتاريخها: نقدها أخذه صاحب المحل يومها ولم يدخل درج التطبيق، وبضاعتها خرجت قبل جرد أول المدة
  const oldMoney = (e, p, fee = 0) => { if (p.method_kind !== 'cash') return money(e, p, fee); const v = p.amount - fee; if (p.direction === 'in') e.dr('owner', v); else e.cr('owner', v); };
  const replaced = replacedIds(invoices);
  const last = (rows, fallback) => rows.reduce((m, r) => (r.created_at > m ? r.created_at : m), '') || fallback;

  // ما بيع بلا تكلفة (domain/costing.js): تكلفته من بطاقته أو مما حدّده صاحب المحل، وغير المعروف حساب وحده فلا يصير ربحًا.
  // سنة أُقفلت قبل هذا الحساب (صورتها بلا حسابه) تبقى أرقامها كما أُقفلت
  const missing = uncosted ? missingCosts({ invoices: [...invById.values()], ...uncosted }).byInvoice : new Map();
  const frozen = (inv) => { const c = closings.find((x) => inv.created_at < x.end); return !!c && !c.snap?.unrecorded; };
  const extraCost = (e, inv, sign) => {
    const x = missing.get(inv.id);
    if (!x || frozen(inv)) return;
    e.dr('cogs', sign * (x.cost - x.unknown)).dr('uncosted', sign * x.unknown).cr('unrecorded', sign * x.cost);
  };

  // ----- الفواتير -----
  for (const inv of invById.values()) {
    const pays = paysOf.get(inv.id) || [];
    const ce = cust.byInvoice.get(inv.id) || [];
    const se = supp.byInvoice.get(inv.id) || [];
    const ref = { type: 'invoice', id: inv.id };
    if (inv.type === 'sale') {
      const normal = pays.filter((p) => p.direction === 'in');
      const back = pays.filter((p) => p.direction !== 'in');
      const e = entry(`inv:${inv.id}`, inv.created_at, 'sale', `فاتورة بيع ${inv.number}`, { number: inv.number, ref });
      const [put, stock] = backdated.has(inv.id) ? [oldMoney, 'capital'] : [money, 'inventory'];
      const tax = inv.tax || 0; // الضريبة ليست إيرادًا: تُحصَّل للدولة
      e.cr('sales', inv.total - tax).cr('vat', tax);
      const feeOf = new Map();
      for (const p of normal) { put(e, p, p.fee || 0); e.dr('fees', p.fee || 0); if (p.fee) feeOf.set(p.method_id, (feeOf.get(p.method_id) || 0) + p.fee); }
      for (const x of ce) if (!isVoidEntry(x)) e.dr('ar', x.amount);
      e.dr('cogs', inv.cost_total || 0).cr(stock, inv.cost_total || 0);
      extraCost(e, inv, 1);
      e.done();
      const undo = ce.filter(isVoidEntry);
      if (inv.status === 'void' || back.length || undo.length) {
        // المعدَّلة حلّت مكانها فاتورة بتاريخها هي: إلغاؤها بالتاريخ نفسه، وإلا تضاعفت مبيعات ذلك الشهر وضريبته ونقصت من شهر التعديل
        const at = replaced.has(inv.id) ? inv.created_at : last([...back, ...undo], inv.updated_at || inv.created_at);
        const v = entry(`inv:${inv.id}:void`, at, 'void', `${replaced.has(inv.id) ? 'تعديل' : 'إلغاء'} فاتورة ${inv.number}`, { number: inv.number, ref });
        if (inv.status === 'void') { v.dr('sales', inv.total - tax).dr('vat', tax); v.dr(stock, inv.cost_total || 0).cr('cogs', inv.cost_total || 0); extraCost(v, inv, -1); }
        for (const p of back) {
          const fee = Math.min(feeOf.get(p.method_id) || 0, p.amount);
          if (fee) feeOf.set(p.method_id, feeOf.get(p.method_id) - fee);
          put(v, p, fee); v.cr('fees', fee);
        }
        for (const x of undo) v.dr('ar', x.amount);
        v.done();
      }
    } else if (inv.type === 'sale_return') {
      if (inv.status === 'void') continue;
      const e = entry(`inv:${inv.id}`, inv.created_at, 'sale_return', `مرتجع ${inv.number}`, { number: inv.number, ref });
      e.dr('sales_returns', inv.total - (inv.tax || 0)).dr('vat', inv.tax || 0);
      for (const p of pays) money(e, p);
      for (const x of ce) e.dr('ar', x.amount);
      e.dr('inventory', inv.cost_total || 0).cr('cogs', inv.cost_total || 0);
      extraCost(e, inv, -1);
      e.done();
    } else if (inv.type === 'purchase' || inv.type === 'purchase_return') {
      const buy = inv.type === 'purchase';
      const isVoid = inv.status === 'void';
      if (isVoid && !buy) continue;
      // شراء أُلغي: قيده يبقى في شهره، وإلغاؤه قيد بتاريخه — دفاتر الشهر السابق لا تتغير
      const undoPays = isVoid ? pays.filter((p) => p.direction === 'in') : [];
      const undo = isVoid ? se.filter(isVoidEntry) : [];
      const e = entry(`inv:${inv.id}`, inv.created_at, inv.type, `${buy ? 'فاتورة شراء' : 'مرتجع شراء'} ${inv.number}`, { number: inv.number, ref });
      // ضريبة المشتريات تُسترد: تنقص ما على المحل للدولة، والبضاعة تدخل بتكلفتها قبل الضريبة
      const tax = inv.tax || 0;
      if (buy) e.dr('inventory', inv.total - tax).dr('vat', tax); else e.cr('inventory', inv.total - tax).cr('vat', tax);
      for (const p of pays) if (!undoPays.includes(p)) money(e, p);
      for (const x of se) if (!undo.includes(x)) e.cr('ap', x.amount);
      e.done();
      if (isVoid) {
        const v = entry(`inv:${inv.id}:void`, last([...undoPays, ...undo], inv.updated_at || inv.created_at), 'void', `إلغاء فاتورة شراء ${inv.number}`, { number: inv.number, ref });
        v.cr('inventory', inv.total - tax).cr('vat', tax);
        for (const p of undoPays) money(v, p);
        for (const x of undo) v.cr('ap', x.amount);
        v.done();
      }
    }
  }

  // ----- دفعات الزبائن والتجار (بلا فاتورة) -----
  for (const p of loose) {
    const ce = cust.byPayment.get(p.id) || [];
    const se = supp.byPayment.get(p.id) || [];
    const who = ce.length || p.customer_id ? 'customer' : se.length || p.supplier_id ? 'supplier' : null;
    const fix = [...ce, ...se].some(isVoidEntry);
    const cid = p.customer_id || ce[0]?.customer_id, sid = p.supplier_id || se[0]?.supplier_id;
    const payout = ce.some((x) => isPayoutEntry(x));
    const memo = who === 'customer' ? (payout ? `صرف رصيد لـ ${cn(cid)}` : `${fix ? 'تصحيح دفعة' : 'دفعة'} من ${cn(cid)}`) : who === 'supplier' ? `${fix ? 'تصحيح دفعة' : 'دفعة'} إلى ${sn(sid)}` : p.direction === 'in' ? 'استلام بلا فاتورة (محفظة)' : 'دفعة بلا مرجع';
    const e = entry(`pay:${p.id}`, p.created_at, who === 'supplier' ? 'supplier_payment' : who === 'customer' ? 'customer_payment' : 'payment', memo,
      { number: p.number || null, ref: who === 'customer' ? { type: 'customer', id: p.customer_id || ce[0]?.customer_id } : who === 'supplier' ? { type: 'supplier', id: p.supplier_id || se[0]?.supplier_id } : null });
    money(e, p, p.fee || 0);
    e.dr('fees', p.fee || 0);
    for (const x of ce) e.dr('ar', x.amount);
    for (const x of se) e.cr('ap', x.amount);
    // استلام حر بالمحفظة (بلا فاتورة ولا زبون): إيراد
    if (!who && p.direction === 'in') e.cr('other_income', p.amount);
    e.done();
  }

  // ----- قيود الزبائن والتجار بلا فاتورة ولا دفعة: شيك، رصيد سابق، دين يدوي -----
  for (const x of cust.rest) {
    const cheque = x.payment_id ? chequeAny.get(x.payment_id) : null;
    const contra = cheque ? (cheque.direction === 'in' ? 'cheques_in' : 'cheques_out')
      : x.type === 'opening' || x.type === 'import' ? 'capital' : x.type === 'adjustment' && !x.invoice_id ? 'sales' : 'suspense';
    const memo = cheque ? chequeMemo(cheque, x, cn(x.customer_id)) : x.type === 'opening' ? `رصيد سابق على ${cn(x.customer_id)}` : x.type === 'import' ? `رصيد مستورد من دفترة: ${cn(x.customer_id)}`
      : x.type === 'adjustment' && isDiscountEntry(x) ? `خصم على دين ${cn(x.customer_id)}${x.note && x.note !== DISCOUNT_NOTE ? ` (${x.note})` : ''}` // ينقص المبيعات
      : x.type === 'adjustment' ? `${isVoidEntry(x) ? 'تصحيح دين' : 'دين بلا فاتورة'} على ${cn(x.customer_id)}${x.note && !isVoidEntry(x) ? ` (${x.note})` : ''}` : isOffsetEntry(x) ? `مقاصّة مع حسابه كتاجر: ${cn(x.customer_id)}` : `قيد على ${cn(x.customer_id)}`;
    const e = entry(`ce:${x.id}`, x.created_at, cheque ? 'cheque' : 'customer_entry', memo, { ref: cheque ? { type: 'cheque', id: cheque.id } : { type: 'customer', id: x.customer_id } });
    e.dr('ar', x.amount).cr(contra, x.amount);
    e.done();
  }
  for (const x of supp.rest) {
    const cheque = x.payment_id ? chequeAny.get(x.payment_id) : null;
    const contra = cheque ? (cheque.direction === 'in' ? 'cheques_in' : 'cheques_out')
      : x.type === 'opening' ? 'capital' : x.type === 'adjustment' && !x.invoice_id ? 'purchases_misc' : 'suspense';
    const memo = cheque ? chequeMemo(cheque, x, sn(x.supplier_id), true) : x.type === 'opening' ? `رصيد سابق لـ ${sn(x.supplier_id)}`
      : x.type === 'adjustment' ? `${isVoidEntry(x) ? 'تصحيح دين' : 'بضاعة بالدين بلا فاتورة'} — ${sn(x.supplier_id)}${x.note && !isVoidEntry(x) ? ` (${x.note})` : ''}` : isOffsetEntry(x) ? `مقاصّة مع حسابه كزبون: ${sn(x.supplier_id)}` : `قيد لـ ${sn(x.supplier_id)}`;
    const e = entry(`se:${x.id}`, x.created_at, cheque ? 'cheque' : 'supplier_entry', memo, { ref: cheque ? { type: 'cheque', id: cheque.id } : { type: 'supplier', id: x.supplier_id } });
    e.cr('ap', x.amount).dr(contra, x.amount);
    e.done();
  }

  // ----- المخزون خارج الفواتير: رصيد افتتاحي، جرد وتعديل، تالف — قيد واحد لكل يوم ونوع -----
  const stockDays = new Map();
  const cards = new Map((uncosted?.products || []).map((p) => [p.id, p]));
  // إعادة تقييم التكلفة (غُيّرت من بطاقة الصنف): خروج بالتكلفة القديمة ثم دخول بالجديدة، بالكمية نفسها. لا بضاعة دخلت
  // ولا خرجت، فالقيد فرق القيمة وحده. وصنف لم تكن له تكلفة ثم كُتبت: بضاعة أول المدة عُرفت قيمتها، لا ربح.
  const revalued = revaluations(movements);
  for (const m of movements) {
    if (m.ref_type === 'invoice' || isLinkMovement(m) || !['opening', 'adjustment', 'damage'].includes(m.type)) continue;
    // كمية كُتبت في بطاقة الصنف (لا جرد): بضاعة دخلت بلا فاتورة = بضاعة أول المدة، لا ربح
    const type = revalued.get(m.id)?.type || (m.type === 'adjustment' && m.qty > 0 && m.ref_type !== 'stock_count' ? 'opening' : m.type);
    const key = `${dayKey(m.created_at)}:${type}`;
    const g = stockDays.get(key) || { type, at: m.created_at, value: 0, bare: 0, count: 0 };
    const v = costOf(revalued.get(m.id)?.m || m);
    g.value += m.type === 'damage' ? -v : m.qty >= 0 ? v : -v;
    // تلف قبل أن تُكتب تكلفته: خسارته بتكلفة بطاقته كما في التقارير
    if (m.type === 'damage' && !fineCost(m.unit_cost, m.cost_milli) && !frozen(m)) g.bare += costValue(Math.abs(m.qty), knownFine(null, cards.get(m.product_id)));
    if (type !== 'revalue' || m.qty > 0) g.count += 1;
    if (m.created_at > g.at) g.at = m.created_at;
    stockDays.set(key, g);
  }
  for (const [key, g] of stockDays) {
    const contra = g.type === 'opening' ? 'capital' : g.type === 'damage' ? 'damage' : 'stock_diff';
    const memo = g.type === 'opening' ? 'بضاعة أول المدة (أُدخلت بلا فاتورة شراء)' : g.type === 'damage' ? 'بضاعة تالفة' : g.type === 'revalue' ? 'تغيير تكلفة بضاعة موجودة' : 'جرد وتعديل كميات';
    const e = entry(`stock:${key}`, g.at, 'stock', `${memo} (${g.count} صنف)`);
    e.dr('inventory', g.value).cr(contra, g.value);
    e.dr('damage', g.bare).cr('unrecorded', g.bare);
    e.done();
  }

  // ----- المصاريف -----
  for (const x of expenses) {
    if (x.deleted) continue;
    const paid = x.method_id ? chart.money(x.method_id) : 'owner'; // «من خارج الصندوق» = من جيب صاحب المحل
    const e = entry(`exp:${x.id}`, x.spent_at || x.created_at, 'expense', `${categoryName(x.category)}${x.note ? ` — ${x.note}` : ''}`, { ref: { type: 'expense', id: x.id } });
    e.dr(`exp:${x.category || 'other'}`, x.amount).cr(paid, x.amount);
    e.done();
  }

  // ----- الصناديق: رصيدها عند إضافتها -----
  for (const b of boxes) {
    if (!b.opening) continue;
    const e = entry(`box:${b.id}:open`, b.since || '1970-01-01T00:00:00.000Z', 'opening', `رصيد أول المدة: ${b.name}`, { ref: { type: 'box', id: b.id } });
    e.dr(`box:${b.id}`, b.opening).cr('capital', b.opening);
    e.done();
  }

  // ----- السندات -----
  const settled = new Map(); // شيك صادر لغير تاجر ← ما دُفع عنه بعد أن رجع
  for (const v of vouchers) {
    if (!liveVoucher(v)) continue;
    const onCheque = chequeVoucherKind(v);
    if (onCheque === 'settle') settled.set(v.ref_id, (settled.get(v.ref_id) || 0) + v.amount);
    const ref = onCheque ? { type: 'cheque', id: v.ref_id } : { type: 'voucher', id: v.id };
    const date = v.voucher_at || v.created_at;
    if (v.type === 'journal') {
      const e = entry(`v:${v.id}`, date, 'journal', v.note || 'قيد يومية', { number: v.number, ref });
      for (const l of Array.isArray(v.lines) ? v.lines : []) { e.dr(l.account, l.debit || 0); e.cr(l.account, l.credit || 0); }
      e.done();
    } else if (v.type === 'transfer') {
      const e = entry(`v:${v.id}`, date, 'transfer', v.note || 'تحويل بين الصناديق', { number: v.number, ref });
      e.dr(chart.money(v.to_account), v.amount).cr(chart.money(v.account), v.amount);
      e.done();
    } else {
      const inn = v.type === 'receipt';
      const who = v.party_name ? ` — ${v.party_name}` : '';
      const e = entry(`v:${v.id}`, date, v.type, `${inn ? 'سند قبض' : 'سند صرف'}${who}${v.note ? ` (${v.note})` : ''}`, { number: v.number, ref });
      const contra = v.contra || (inn ? 'other_income' : 'other_expense');
      if (inn) e.dr(chart.money(v.account), v.amount).cr(contra, v.amount); else e.dr(contra, v.amount).cr(chart.money(v.account), v.amount);
      e.done();
    }
  }

  // ----- الشيكات: ما ليس له كشف زبون أو تاجر، وصرف الشيك -----
  for (const c of chequeById.values()) {
    const acc = c.direction === 'in' ? 'cheques_in' : 'cheques_out';
    const ref = { type: 'cheque', id: c.id };
    const label = `شيك ${c.number || ''}${c.party_name ? ` — ${c.party_name}` : ''}`.replace(/\s+/g, ' ').trim();
    if (c.party_type === 'other' || !c.party_id) {
      const e = entry(`chq:${c.id}`, c.created_at, 'cheque', c.direction === 'in' ? `استلام ${label}` : `إصدار ${label}`, { ref });
      if (c.direction === 'in') e.dr(acc, c.amount).cr('other_income', c.amount); else e.dr('other_expense', c.amount).cr(acc, c.amount);
      e.done();
      // شيك أعطيته ورجع يبقى عليك (في «شيكات عليك») حتى تسدّده؛ وإن أُلغي بعد دفع جزء منه فالملغى ما بقي
      const back = c.direction === 'out' ? (c.status === 'cancelled' ? c.amount - (settled.get(c.id) || 0) : 0) : c.status === 'bounced' || c.status === 'cancelled' ? c.amount : 0;
      if (back > 0) {
        const u = entry(`chq:${c.id}:back`, c.status_at || c.updated_at, 'cheque', `${c.status === 'bounced' ? 'رجوع' : 'إلغاء'} ${label}`, { ref });
        if (c.direction === 'in') u.dr('other_income', back).cr(acc, back); else u.dr(acc, back).cr('other_expense', back);
        u.done();
      }
    }
    if (c.status === 'cleared') {
      const e = entry(`chq:${c.id}:clear`, c.status_at || c.updated_at, 'cheque', `صرف ${label}`, { ref });
      const m = chart.money(c.account || DRAWER);
      if (c.direction === 'in') e.dr(m, c.amount).cr(acc, c.amount); else e.dr(acc, c.amount).cr(m, c.amount);
      e.done();
    }
  }

  // ----- الدرج: بداية اليوم، الإغلاق، ونهاية يوم بلا إغلاق -----
  const flows = [];
  for (const p of payments) if (p.method_kind === 'cash' && !backdated.has(p.invoice_id)) flows.push({ at: p.created_at, delta: p.direction === 'in' ? p.amount : -p.amount, by: p.created_by });
  for (const x of expenses) if (!x.deleted && x.method_id && chart.money(x.method_id) === DRAWER) flows.push({ at: x.created_at, delta: -x.amount, by: x.created_by });
  flows.push(...drawerExtraFlows({ vouchers, cheques }, chart));
  // صندوق لكل كاشير: كل درج يُحسب وحده بجلساته، ومجموعها حساب الدرج (domain/cash.js splitDrawers)
  const steps = splitDrawers(flows, sessions).flatMap((d) => simulateDrawer({ ...d, now }).steps.map((s) => ({ ...s, who: d.key })));
  steps.forEach((s, i) => {
    const who = s.who ? ` — ${userNames(s.who)}` : '';
    const id = `drawer:${s.kind}:${s.session || s.at}:${i}`;
    if (s.kind === 'open') {
      const e = entry(id, s.at, 'drawer', `بداية اليوم: نقد في الدرج${who}`, { ref: { type: 'drawer' } });
      e.dr(DRAWER, s.opening - s.before).cr('owner', s.opening - s.before);
      e.done();
    } else if (s.kind === 'close') {
      const diff = s.counted - s.before;
      const e = entry(id, s.at, 'drawer', `إغلاق الصندوق: ${diff === 0 ? 'مطابق' : diff > 0 ? 'زيادة' : 'عجز'}${who}`, { ref: { type: 'drawer' } });
      e.cr(DRAWER, s.before).dr('owner', s.counted).cr('cash_diff', diff);
      e.done();
    } else {
      const e = entry(id, s.at, 'drawer', `نقد نهاية يوم بلا إغلاق للصندوق${who}`, { ref: { type: 'drawer' } });
      e.cr(DRAWER, s.before).dr('owner', s.before);
      e.done();
    }
  });

  // ----- تقييم المخزون: الدفاتر تُطابَق بقيمة البضاعة الفعلية الآن (تغيّر تكلفة، تقريب، بيع قبل تسجيل التكلفة) -----
  if (Number.isSafeInteger(stockValue)) {
    let book = 0;
    for (const e of entries) for (const l of e.lines) if (l.account === 'inventory') book += l.debit - l.credit;
    if (book !== stockValue) {
      const e = entry('stock:revalue', now || new Date().toISOString(), 'stock', 'مطابقة قيمة البضاعة بالتكلفة الحالية');
      e.dr('inventory', stockValue - book).cr('stock_diff', stockValue - book);
      e.done();
    }
  }

  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1);
  entries.sort(byDate);

  // ----- إقفال السنة المالية: في آخر لحظة من يوم الإقفال تُصفَّر الإيرادات والمصاريف وجاري صاحب المحل في رأس المال -----
  // كل إقفال يرى ما قبله (ومنه قيود الإقفالات الأسبق)، فالسنة الجديدة تبدأ أرباحها من صفر.
  for (const c of [...closings].sort((a, b) => (a.end < b.end ? -1 : 1))) {
    const bal = balances(entries, c.end);
    const at = new Date(Date.parse(c.end) - 1).toISOString();
    const label = closingLabel(c.date);
    let net = 0; // مدين موجب: خسارة
    const pl = [];
    for (const [key, v] of bal) { const t = chart.info(key).type; if (v && (t === 'income' || t === 'expense')) { pl.push([key, v]); net += v; } }
    const e = entry(`close:${c.id}:1`, at, 'closing', `قيد إقفال ${label}: ترحيل ${net > 0 ? 'الخسارة' : 'الربح'} إلى رأس المال`);
    for (const [key, v] of pl) e.cr(key, v);
    e.dr('capital', net);
    e.done();
    const own = bal.get('owner') || 0;
    const o = entry(`close:${c.id}:2`, at, 'closing', `قيد إقفال ${label}: جاري صاحب المحل (مسحوبات وإيداعات) إلى رأس المال`);
    o.cr('owner', own).dr('capital', own);
    o.done();
    entries.sort(byDate);
  }
  return entries;
}

// ---------- الدفاتر ----------
/** رصيد كل حساب (مدين موجب) حتى تاريخ (غير شامل) أو كل القيود. */
export function balances(entries, until = null) {
  const out = new Map();
  for (const e of entries) {
    if (until && e.date >= until) continue;
    for (const l of e.lines) out.set(l.account, (out.get(l.account) || 0) + l.debit - l.credit);
  }
  return out;
}

/**
 * ميزان المراجعة لفترة [from, to) — to غير شاملة، وكلاهما اختياري.
 * closing: false = قبل قيود الإقفال التي داخل الفترة (ما قبل الفترة يدخل دائمًا في الرصيد السابق).
 * rows: [{ key, code, name, type, opening, debit, credit, closing }] (opening و closing: مدين موجب، دائن سالب)
 * totals: { debit, credit, closingDebit, closingCredit, openingDebit, openingCredit }, balanced
 */
export function trialBalance(entries, chart, { from = null, to = null, closing = true } = {}) {
  const acc = new Map();
  const row = (k) => { if (!acc.has(k)) acc.set(k, { opening: 0, debit: 0, credit: 0 }); return acc.get(k); };
  for (const e of entries) {
    if (to && e.date >= to) continue;
    const before = from && e.date < from;
    if (!closing && !before && e.kind === 'closing') continue;
    for (const l of e.lines) {
      const r = row(l.account);
      if (before) r.opening += l.debit - l.credit; else { r.debit += l.debit; r.credit += l.credit; }
    }
  }
  const rows = [];
  for (const [key, r] of acc) {
    if (!r.opening && !r.debit && !r.credit) continue;
    rows.push({ ...chart.info(key), ...r, closing: r.opening + r.debit - r.credit });
  }
  rows.sort((a, b) => a.code.localeCompare(b.code) || a.name.localeCompare(b.name, 'ar'));
  const t = { debit: 0, credit: 0, closingDebit: 0, closingCredit: 0, openingDebit: 0, openingCredit: 0 };
  for (const r of rows) {
    t.debit += r.debit; t.credit += r.credit;
    if (r.closing > 0) t.closingDebit += r.closing; else t.closingCredit -= r.closing;
    if (r.opening > 0) t.openingDebit += r.opening; else t.openingCredit -= r.opening;
  }
  return { rows, totals: t, balanced: t.debit === t.credit && t.closingDebit === t.closingCredit && t.openingDebit === t.openingCredit };
}

/**
 * دفتر الأستاذ لحساب: الرصيد السابق ثم كل حركة برصيدها الجاري.
 * يرجع { opening, rows: [{ entry, date, memo, number, ref, debit, credit, balance }], debit, credit, closing }
 */
export function accountLedger(entries, key, { from = null, to = null } = {}) {
  let opening = 0, run = 0, debit = 0, credit = 0;
  const rows = [];
  for (const e of entries) {
    if (to && e.date >= to) continue;
    let d = 0, c = 0;
    for (const l of e.lines) if (l.account === key) { d += l.debit; c += l.credit; }
    if (!d && !c) continue;
    if (from && e.date < from) { opening += d - c; continue; }
    rows.push({ entry: e, date: e.date, memo: e.memo, number: e.number, ref: e.ref, debit: d, credit: c });
    debit += d; credit += c;
  }
  run = opening;
  for (const r of rows) { run += r.debit - r.credit; r.balance = run; }
  return { opening, rows, debit, credit, closing: run };
}

/** قائمة الدخل لفترة (قبل قيود الإقفال، وإلا ظهرت السنة المقفلة صفرًا): { income: [{…, amount}], expenses: [{…, amount}], totalIncome, totalExpenses, net }. */
export function incomeStatement(entries, chart, range = {}) {
  const tb = trialBalance(entries, chart, { ...range, closing: false });
  const income = tb.rows.filter((r) => r.type === 'income').map((r) => ({ ...r, amount: r.credit - r.debit })).filter((r) => r.amount);
  const expenses = tb.rows.filter((r) => r.type === 'expense').map((r) => ({ ...r, amount: r.debit - r.credit })).filter((r) => r.amount);
  const totalIncome = income.reduce((a, r) => a + r.amount, 0);
  const totalExpenses = expenses.reduce((a, r) => a + r.amount, 0);
  return { income, expenses, totalIncome, totalExpenses, net: totalIncome - totalExpenses };
}

/**
 * الميزانية العمومية حتى تاريخ (غير شامل؛ null = الآن): الأصول = الالتزامات + حقوق الملكية.
 * أرباح ما لم يُقفل تدخل في حقوق الملكية سطرًا واحدًا: «الأرباح المتراكمة»، وبعد إقفال سنة «ربح الفترة الحالية» (ربح المقفل صار في رأس المال).
 */
export function balanceSheet(entries, chart, to = null) {
  const bal = balances(entries, to);
  const pick = (type, sign) => {
    const rows = [];
    for (const [key, v] of bal) { const a = chart.info(key); if (a.type === type && v) rows.push({ ...a, amount: sign * v }); }
    return rows.sort((a, b) => a.code.localeCompare(b.code));
  };
  const assets = pick('asset', 1);
  const liabilities = pick('liability', -1);
  const equity = pick('equity', -1);
  let profit = 0;
  for (const [key, v] of bal) { const t = chart.info(key).type; if (t === 'income' || t === 'expense') profit -= v; }
  const closed = entries.some((e) => e.kind === 'closing' && (!to || e.date < to));
  const pname = closed ? (profit >= 0 ? 'ربح الفترة الحالية (لم تُقفل بعد)' : 'خسارة الفترة الحالية (لم تُقفل بعد)') : profit >= 0 ? 'الأرباح المتراكمة' : 'الخسائر المتراكمة';
  if (profit) equity.push({ key: 'profit', code: '3999', name: pname, type: 'equity', amount: profit, computed: true });
  const total = (rows) => rows.reduce((a, r) => a + r.amount, 0);
  const totals = { assets: total(assets), liabilities: total(liabilities), equity: total(equity) };
  return { assets, liabilities, equity, totals, balanced: totals.assets === totals.liabilities + totals.equity };
}

/** أين مال المحل الآن: صناديقه وما له وما عليه. net = صافي ما يملكه المحل. */
export function position(entries, chart) {
  const bal = balances(entries);
  const get = (k) => bal.get(k) || 0;
  const money = moneyAccounts(entries, chart, bal);
  const cash = money.reduce((a, m) => a + m.balance, 0);
  const p = {
    cash, receivables: get('ar'), chequesIn: get('cheques_in'), inventory: get('inventory'),
    payables: -get('ap'), chequesOut: -get('cheques_out'), tax: -get('vat'), other: 0,
  };
  for (const [key, v] of bal) {
    const a = chart.info(key);
    if (a.custom && a.type === 'asset') p.other += v;
    if (a.custom && a.type === 'liability') p.other += v;
  }
  // الضريبة المحصَّلة ليست للمحل: تُطرح (وإن كانت له عند الدائرة تُضاف)
  p.net = p.cash + p.receivables + p.chequesIn + p.inventory + p.other - p.payables - p.chequesOut - p.tax;
  return { ...p, money };
}

/** الصناديق وحسابات البنوك والمحافظ بأرصدتها: [{ key, id, name, kind: 'drawer'|'cash'|'bank', balance, custom, closed }]. */
export function moneyAccounts(entries, chart, bal = balances(entries)) {
  const out = [{ key: DRAWER, id: DRAWER, name: 'الدرج (صندوق البيع)', kind: 'drawer', balance: bal.get(DRAWER) || 0, custom: false, closed: false }];
  for (const a of chart.all()) {
    if (!a.money) continue;
    const balance = bal.get(a.key) || 0;
    const box = a.key.startsWith('box:');
    if ((a.deleted || a.closed) && !balance) continue; // طريقة محذوفة أو صندوق مغلق بلا رصيد لا يظهر
    if (!box && !balance && !bal.has(a.key)) continue;  // محفظة لم تُستعمل قط لا تزحم القائمة
    out.push({ key: a.key, id: a.key.slice(a.key.indexOf(':') + 1), name: a.name, kind: a.money, balance, custom: box, closed: !!a.closed });
  }
  for (const [key, balance] of bal) {
    if (key !== 'bank_other' && !(key.startsWith('method:') && !chart.has(key))) continue;
    if (balance) out.push({ key, id: null, name: chart.info(key).name, kind: 'bank', balance, custom: false, closed: true });
  }
  return out;
}

// ---------- السندات ----------
export const VOUCHER_TITLES = Object.freeze({ receipt: 'سند قبض', payment: 'سند صرف', transfer: 'تحويل بين الصناديق', journal: 'قيد يومية' });

/** لمن / ممن: الحسابات المقابلة الجاهزة لسند بلا زبون ولا تاجر. */
export function contraChoices(type, accounts = [], { tax = false } = {}) {
  const base = type === 'receipt'
    ? [{ key: 'owner', label: 'من صاحب المحل', hint: 'وضع مالًا من جيبه في المحل' }, { key: 'other_income', label: 'إيراد آخر', hint: 'إيجار رفّ، عمولة، خدمة…' }]
    : [{ key: 'owner', label: 'لصاحب المحل', hint: 'مسحوبات شخصية: أخذ مالًا لنفسه أو لبيته' }, { key: 'other_expense', label: 'صرف آخر', hint: 'ما ليس مصروفًا له بند' },
      ...(tax ? [{ key: 'vat', label: 'ضريبة للدائرة', hint: 'دفع ضريبة القيمة المضافة المستحقة' }] : [])];
  return [...base, ...accounts.map((a) => ({ key: `acc:${a.id}`, label: a.name, hint: ACCOUNT_TYPES[a.type].name, custom: true }))];
}

/** رسالة خطأ أو null. */
export function voucherProblem(v) {
  if (!VOUCHER_TITLES[v.type]) return 'نوع السند غير معروف';
  if (v.type === 'journal') return journalProblem(v.lines);
  if (!Number.isSafeInteger(v.amount) || v.amount <= 0) return 'اكتب المبلغ';
  if (!v.account) return 'اختر الصندوق';
  if (v.type === 'transfer') {
    if (!v.to_account) return 'اختر الصندوق المستلم';
    if (v.to_account === v.account) return 'اختر صندوقين مختلفين';
    return null;
  }
  if (!v.ref_table && !v.contra) return v.type === 'receipt' ? 'اختر ممّن استلمت' : 'اختر لمن صرفت';
  return null;
}

/** قيد اليومية اليدوي: سطران على الأقل، كل سطر مدين أو دائن، والمجموعان متساويان. رسالة خطأ أو null. */
export function journalProblem(lines) {
  const list = Array.isArray(lines) ? lines : [];
  if (list.length < 2) return 'القيد يحتاج سطرين على الأقل';
  let d = 0, c = 0;
  for (const l of list) {
    if (!l.account) return 'اختر الحساب في كل سطر';
    const deb = l.debit || 0, cre = l.credit || 0;
    if (!Number.isSafeInteger(deb) || !Number.isSafeInteger(cre) || deb < 0 || cre < 0) return 'مبلغ غير صحيح';
    if ((deb > 0) === (cre > 0)) return 'كل سطر إما مدين أو دائن';
    d += deb; c += cre;
  }
  if (d !== c) return 'القيد غير متوازن: مجموع المدين لا يساوي مجموع الدائن';
  return null;
}

/** مجموعا قيد يدوي والفرق بينهما (للعرض الحي أثناء الكتابة). */
export function journalTotals(lines) {
  let debit = 0, credit = 0;
  for (const l of lines || []) { debit += l.debit || 0; credit += l.credit || 0; }
  return { debit, credit, diff: debit - credit };
}

/**
 * نموذج السند للعرض والطباعة والإرسال (نفس شكل نموذج الفاتورة: يرسمه receiptElement و renderInvoiceCanvas).
 * v: { type, number, date, amount, party, accountName, toName, contraName, note, cancelled }
 */
export function voucherDoc(v, shop = {}, currency = 'ILS') {
  const m = (x) => formatMoney(x, currency);
  const totals = [{ label: v.type === 'receipt' ? 'المبلغ المستلم' : v.type === 'payment' ? 'المبلغ المصروف' : 'المبلغ المحوَّل', value: m(v.amount), strong: true }];
  if (v.accountName) totals.push({ label: v.type === 'receipt' ? 'دخل إلى' : v.type === 'payment' ? 'صُرف من' : 'من', value: v.accountName });
  if (v.type === 'transfer' && v.toName) totals.push({ label: 'إلى', value: v.toName });
  if (v.contraName) totals.push({ label: 'البيان', value: v.contraName });
  if (v.note) totals.push({ label: 'ملاحظة', value: v.note });
  if (Number.isSafeInteger(v.balanceAfter)) totals.push({ label: v.balanceLabel || 'الباقي', value: m(Math.abs(v.balanceAfter)) });
  return {
    shopName: shop.name || '', shopPhone: shop.phone || '', shopAddress: shop.address || '',
    title: `${VOUCHER_TITLES[v.type] || 'سند'}${v.cancelled ? ' (ملغى)' : ''}`, number: v.number || '', date: dateTimeText(v.date),
    party: v.party ? `${v.type === 'receipt' ? 'استلمنا من' : 'صرفنا إلى'}: ${v.party}` : '',
    rows: [], totals,
    foot: v.type === 'payment' ? 'توقيع المستلم: ________________' : v.type === 'receipt' ? 'شكرًا لكم' : '',
  };
}

/**
 * تقرير الضريبة لفترة [from, to): ضريبة المبيعات (بعد المرتجعات)، ضريبة المشتريات (بعد مرتجعاتها)، وما دُفع للدائرة.
 * يرجع { output, input, net: المستحق عن الفترة, paid, balance: ما على المحل للدولة الآن (كل المدة) , months: [{ month, output, input, net }] }.
 */
export function taxReport(entries, { from = null, to = null } = {}) {
  const r = { output: 0, input: 0, paid: 0, balance: 0, months: [] };
  const months = new Map();
  for (const e of entries) {
    let d = 0, c = 0;
    for (const l of e.lines) if (l.account === 'vat') { d += l.debit; c += l.credit; }
    if (!d && !c) continue;
    r.balance += c - d;
    if ((from && e.date < from) || (to && e.date >= to)) continue;
    const key = dayKey(e.date).slice(0, 7);
    const m = months.get(key) || { month: key, output: 0, input: 0, net: 0 };
    if (e.kind === 'sale' || e.kind === 'void' || e.kind === 'sale_return') { r.output += c - d; m.output += c - d; }
    else if (e.kind === 'purchase' || e.kind === 'purchase_return') { r.input += d - c; m.input += d - c; }
    else r.paid += d - c;
    m.net = m.output - m.input;
    months.set(key, m);
  }
  r.net = r.output - r.input;
  r.months = [...months.values()].sort((a, b) => (a.month < b.month ? -1 : 1));
  return r;
}
