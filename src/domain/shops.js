// عدة محلات لصاحب واحد (نقي): قائمة محلات هذا الجهاز، وما يُنسخ إلى فرع جديد، وأرقام كل محل ومجموعها.
// كل محل له قاعدة بيانات مستقلة على الجهاز (core/db.js) وجلسة مستقلة على الخادم، فلا يختلط محلان أبدًا.
import { sum } from './money.js';
import { missingCosts } from './costing.js';

export const MAIN_DB = 'daftara-cashier';
export const SHOPS_KEY = 'cashier-shops';
const isDb = (name) => typeof name === 'string' && (name === MAIN_DB || name.startsWith(`${MAIN_DB}-`));

/** السجل المحفوظ على الجهاز ← { active, list: [{ db, shopId, name, type }] }. نص تالف أو غريب = القاعدة الأولى وحدها. */
export function parseRegistry(text) {
  let r = null;
  try { r = JSON.parse(text || 'null'); } catch { /* تالف */ }
  const seen = new Set();
  const list = (r && Array.isArray(r.list) ? r.list : []).filter((x) => x && isDb(x.db) && !seen.has(x.db) && seen.add(x.db))
    .map((x) => ({ db: x.db, shopId: x.shopId || null, name: String(x.name || ''), type: x.type || null }));
  const active = r && isDb(r.active) && (r.active === MAIN_DB || list.some((x) => x.db === r.active)) ? r.active : MAIN_DB;
  return { active, list };
}

/** يضيف محلًا أو يحدّث اسمه. */
export function putShop(reg, entry) {
  const cur = reg.list.find((x) => x.db === entry.db);
  if (cur && cur.shopId === entry.shopId && cur.name === entry.name && cur.type === entry.type) return reg;
  return { ...reg, list: cur ? reg.list.map((x) => (x.db === entry.db ? { ...x, ...entry } : x)) : [...reg.list, entry] };
}
/** يزيل محلًا من الجهاز؛ إن كان المفتوح فالذي يُفتح بعده أول الباقين. */
export function dropShop(reg, db) {
  const list = reg.list.filter((x) => x.db !== db);
  return { list, active: reg.active === db ? (list.length ? list[0].db : MAIN_DB) : reg.active };
}

/**
 * محلات صاحب المحل في قائمة واحدة: ما على هذا الجهاز، وما في مجموعته على الخادم.
 * remote: [{ id, name, type, currency, root, phone, active }] أو null (بلا إنترنت، أو المجموعة مقفلة).
 */
export function mergeShops(reg, remote = null) {
  const out = (remote || []).map((r) => ({ ...r, db: (reg.list.find((x) => x.shopId === r.id) || {}).db || null, linked: true }));
  for (const x of reg.list) {
    if (!x.shopId || out.some((o) => o.id === x.shopId)) continue;
    out.push({ id: x.shopId, name: x.name, type: x.type, currency: null, root: false, phone: null, active: true, db: x.db, linked: false });
  }
  return out.map((o) => ({ ...o, current: !!o.db && o.db === reg.active }));
}

// ---------- الفرع الجديد ----------
/** إعدادات تُنسخ إلى الفرع: ما يخص المتجر كله، لا ما يخص موظفًا أو زبونًا أو تاجرًا أو صندوقًا بعينه. */
export const COPY_SETTINGS = ['features', 'rates', 'currencies', 'tax', 'scale', 'loyalty', 'expenseCategories', 'requireNotice', 'dailyReport'];
export function branchSettings(settings = {}) {
  return Object.fromEntries(COPY_SETTINGS.filter((k) => settings[k] !== undefined).map((k) => [k, JSON.parse(JSON.stringify(settings[k]))]));
}

/**
 * ما يُنسخ من أصناف المحل: التصنيفات والأصناف والعبوات وطرق الدفع، بمعرّفات جديدة (المعرّف على الخادم لمحل واحد).
 * idOf(oldId) ← المعرّف الجديد. بلا كميات ولا صور ولا تواريخ صلاحية. يرجع [{ table, row }] بترتيب الحفظ.
 */
export function copyPlan({ categories = [], products = [], units = [], methods = [] }, idOf) {
  const live = (rows) => rows.filter((r) => !r.deleted);
  const clean = ({ shop_id, created_at, updated_at, server_seq, server_at, deleted, ...r }) => r; // eslint-disable-line no-unused-vars
  const cats = new Set(live(categories).map((c) => c.id));
  const prods = live(products);
  const have = new Set(prods.map((p) => p.id));
  const out = [];
  for (const m of live(methods)) out.push({ table: 'payment_methods', row: { ...clean(m), id: idOf(m.id) } });
  for (const c of live(categories)) out.push({ table: 'categories', row: { ...clean(c), id: idOf(c.id) } });
  // الموديل قبل مقاساته
  for (const p of [...prods.filter((x) => !x.parent_id), ...prods.filter((x) => x.parent_id && have.has(x.parent_id))]) {
    out.push({ table: 'products', row: { ...clean(p), id: idOf(p.id), category_id: cats.has(p.category_id) ? idOf(p.category_id) : null, parent_id: p.parent_id ? idOf(p.parent_id) : null, expiry_date: null } });
  }
  for (const u of live(units)) if (have.has(u.product_id)) out.push({ table: 'product_units', row: { ...clean(u), id: idOf(u.id), product_id: idOf(u.product_id) } });
  return out;
}

// ---------- الأرقام ----------
/**
 * أرقام محل في فترة من سجلاته (كما يحسبها الخادم في cashier_group_summary): لمحل بياناته على هذا الجهاز ولا إنترنت.
 * customers و suppliers: معرّفات غير المحذوفين (Set).
 */
export function shopNumbers({ invoices = [], payments = [], expenses = [], customerEntries = [], supplierEntries = [], customers = new Set(), suppliers = new Set(), lines = [], products = [], book, from, to }) {
  const inside = (at) => at >= from && at < to;
  const live = invoices.filter((i) => !i.deleted && i.status === 'final' && inside(i.created_at));
  const sales = live.filter((i) => i.type === 'sale'), back = live.filter((i) => i.type === 'sale_return');
  const pays = payments.filter((p) => !p.supplier_id && inside(p.created_at));
  const net = (kind) => sum(pays.filter((p) => p.method_kind === kind), (p) => (p.direction === 'in' ? p.amount : -p.amount));
  const owed = (rows, key, ids) => {
    const by = new Map();
    for (const e of rows) if (ids.has(e[key])) by.set(e[key], (by.get(e[key]) || 0) + e.amount);
    return sum([...by.values()], (v) => Math.max(0, v));
  };
  const missing = missingCosts({ invoices: live, lines, products, book }).byInvoice; // ما بيع بلا تكلفة لا يُحسب كله ربحًا
  const gain = (i) => i.total - (i.tax || 0) - (i.cost_total || 0) - (missing.get(i.id)?.cost || 0);
  const unknown = (i) => missing.get(i.id)?.unknown || 0;
  return {
    sales: sum(sales, (i) => i.total), returns: sum(back, (i) => i.total), count: sales.length,
    profit: sum(sales, (i) => gain(i) - (i.fee_total || 0)) - sum(back, gain),
    uncosted: sum(sales, unknown) - sum(back, unknown),
    credit: sum(sales, (i) => i.total - i.paid) - sum(back, (i) => i.total - i.paid),
    cash: net('cash'), app: net('transfer'),
    expenses: sum(expenses.filter((e) => !e.deleted && inside(e.spent_at)), (e) => e.amount),
    owed: owed(customerEntries, 'customer_id', customers), owing: owed(supplierEntries, 'supplier_id', suppliers),
    last_sale: invoices.filter((i) => i.type === 'sale' && !i.deleted).reduce((a, i) => (!a || i.created_at > a ? i.created_at : a), null),
  };
}

const KEYS = ['sales', 'returns', 'count', 'profit', 'uncosted', 'credit', 'cash', 'app', 'expenses', 'owed', 'owing'];
/** مجموع المحلات، كل عملة وحدها (لا يُجمع شيكل مع دينار): [{ currency, shops, net, left (الربح بعد المصاريف), ... }]. */
export function groupTotals(rows) {
  const by = new Map();
  for (const r of rows) {
    const c = r.currency || 'ILS';
    if (!by.has(c)) by.set(c, { currency: c, shops: 0, ...Object.fromEntries(KEYS.map((k) => [k, 0])) });
    const t = by.get(c);
    t.shops += 1;
    for (const k of KEYS) t[k] += Number(r[k]) || 0;
  }
  return [...by.values()].map((t) => ({ ...t, net: t.sales - t.returns, left: t.profit - t.expenses })).sort((a, b) => b.shops - a.shops || b.net - a.net);
}

/** محل لم يبع منذ يومين أو أكثر: عدد الأيام، أو null. (محل لم يبع قط: null) */
export function quietDays(row, now = Date.now()) {
  if (!row.last_sale) return null;
  const d = Math.floor((now - Date.parse(row.last_sale)) / 86400000);
  return d >= 2 ? d : null;
}

/** رسالة خطأ من ردود cashier_group_*. */
export function groupProblem(r) {
  const x = r && r.reason;
  if (x === 'no_account') return 'المحل الرئيسي بلا حساب — أنشئ له رقمًا وكلمة سر من «حسابي» أولًا';
  if (x === 'locked') return `محاولات خاطئة كثيرة — انتظر ${Math.max(1, Math.ceil((Number(r.wait) || 60) / 60))} دقيقة`;
  if (x === 'bad') return 'كلمة السر غير صحيحة — اكتب كلمة سر محلك الرئيسي';
  if (x === 'other_group') return 'هذا المحل ضمن مجموعة محلات أخرى';
  if (x === 'full') return 'بلغت أكبر عدد من المحلات في مجموعة واحدة';
  if (x === 'frozen') return 'حساب هذا المحل مجمّد — تواصل مع MakeFlow';
  if (x === 'root') return 'المحل الرئيسي لا يُفصل عن مجموعته';
  return 'لم يتم، حاول مرة أخرى';
}
