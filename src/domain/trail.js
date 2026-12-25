// سجل التعديلات (نقي): ماذا يُسجَّل حين يُعدَّل سجل أو يُحذف، وكيف يُعرض لصاحب المحل مع بقية ما يهمه مراجعته
// (تغيير الأسعار، إلغاء الفواتير وتعديلها، تصحيح المخزون، فتح الدرج، فروقات الصندوق).
// الكتابة من طبقة الكتابة نفسها (core/store.js) فلا تفلت شاشة. السجل إضافة فقط: لا يُعدَّل ولا يُحذف.
// لا يُسجَّل أبدًا: رموز الموظفين (ولا بصمتها)، ومفاتيح الربط، وسعر البيع والتكلفة (لهما price_history).
import { formatMoney } from './currency.js';
import { formatQty } from './units.js';
import { staffName, permsOf, PERMISSIONS } from './staff.js';
import { isVoidEntry, isSwapVoid, VOID_PREFIX } from './ledger.js';
import { drawerOf, OWNER_DRAWER } from './cash.js';
import { REVALUE_NOTE } from './stock.js';
import { categoryName } from './expenses.js';
import { countOf } from './ask.js';
import { removedLines } from './removed.js';

export const EDIT = 'edit', DELETE = 'delete', RESTORE = 'restore', BULK = 'bulk_edit', CREATE = 'create', BACKDATED = 'entry_backdated';
export const TRAIL_ACTIONS = [EDIT, DELETE, RESTORE, BULK, CREATE, BACKDATED];
/** أكثر من هذا في حفظ واحد (استيراد، نقل تصنيف…): سطر واحد يلخصها. */
export const BULK_LIMIT = 20;

// الحقول المتابَعة: [الاسم, نوع العرض]. ما ليس هنا لا يُسجَّل.
const T = 'text', M = 'money', B = 'bool', D = 'date';
export const WATCHED = Object.freeze({
  products: { entity: 'product', label: 'الصنف', fields: { name: ['الاسم', T], barcode: ['الباركود', T], extra_codes: ['باركودات أخرى', 'codes'], category_id: ['التصنيف', 'category'], unit: ['وحدة البيع', T], wholesale_price: ['سعر الجملة', M], track_serial: ['رقم لكل جهاز', B], warranty_months: ['أشهر الضمان', T], low_stock: ['حد التنبيه', 'qty'], expiry_date: ['تاريخ الانتهاء', D] } },
  product_units: { entity: 'product_unit', label: 'عبوة', fields: { name: ['اسم العبوة', T], factor: ['ما فيها', 'qty'], barcode: ['باركود العبوة', T], sell_price: ['سعر العبوة', M], wholesale_price: ['سعر جملة العبوة', M] } },
  customers: { entity: 'customer', label: 'الزبون', fields: { name: ['الاسم', T], phone: ['الجوال', T], credit_limit: ['حد الدين', M], note: ['الملاحظة', T] } },
  suppliers: { entity: 'supplier', label: 'التاجر', fields: { name: ['الاسم', T], phone: ['الجوال', T], note: ['الملاحظة', T] } },
  expenses: { entity: 'expense', label: 'مصروف', fields: { amount: ['المبلغ', M], category: ['البند', 'expense'], method_id: ['دُفع من', 'method'], spent_at: ['التاريخ', D], note: ['الملاحظة', T] } },
  payment_methods: { entity: 'payment_method', label: 'طريقة الدفع', fields: { name: ['الاسم', T], active: ['مفعّلة', B], fee_bp: ['العمولة', 'percent'] } },
  vouchers: { entity: 'voucher', label: 'سند', fields: { status: ['الحالة', 'status'], amount: ['المبلغ', M] } },
  cheques: { entity: 'cheque', label: 'شيك', fields: { status: ['الحالة', 'status'], amount: ['المبلغ', M], due_date: ['تاريخ الاستحقاق', D], party_name: ['صاحبه', T] } },
  orders: { entity: 'order', label: 'طلبية', fields: { total: ['المبلغ', M], due_date: ['موعد التسليم', D] } },
  categories: { entity: 'category', label: 'التصنيف', fields: { name: ['الاسم', T] } },
  branches: { entity: 'branch', label: 'المخزن', fields: { name: ['الاسم', T] } },
  shops: { entity: 'shop', label: 'المحل', fields: { name: ['اسم المحل', T], phone: ['الجوال', T], address: ['العنوان', T] } },
});
// إعدادات المحل: ما قيمته بسيطة تُكتب قيمته، والباقي يُكتب أنه تغيّر
const SETTINGS = Object.freeze({
  tax: 'الضريبة', features: 'الميزات', offers: 'العروض', loyalty: 'نقاط الولاء', wallets: 'محافظ الاستلام', closings: 'إقفال السنة المالية',
  boxes: 'الصناديق', payroll: 'رواتب الموظفين', customerDiscounts: 'خصومات الزبائن', wholesaleCustomers: 'زبائن الجملة', customerTerms: 'مدة سداد الزبائن', returnTerms: 'شروط إرجاع التجار', partners: 'الشركاء', partnerPlans: 'نسب الشركاء', transferAccounts: 'أرقام حسابات المحل',
  requireNotice: 'طلب فحص إشعار التحويل', cashierDrawers: 'صندوق لكل موظف', liquidity: 'ميزان الكاش والتطبيق',
});
const STATUS = Object.freeze({ final: 'قائم', void: 'ملغى', pending: 'بانتظار الصرف', cleared: 'صُرف', bounced: 'رجع', cancelled: 'ملغى', endorsed: 'مجيَّر' });

const val = (v) => (v === undefined || v === '' ? null : v);
const same = (a, b) => JSON.stringify(val(a)) === JSON.stringify(val(b));
const short = (v) => (typeof v === 'string' && v.length > 80 ? `${v.slice(0, 80)}…` : val(v));
const titleOf = (row) => row.name || row.number || row.party_name || row.title || null;

/** ما تغيّر في الموظفين — بلا رموزهم: [{ who, what }]. */
export function staffChanges(before, after) {
  const a = before || {}, b = after || {}, out = [];
  if (!!a.enabled !== !!b.enabled) out.push({ who: null, what: b.enabled ? 'فُعّل نظام الموظفين' : 'أُوقف نظام الموظفين' });
  if (a.owner && b.owner && a.owner.pin?.hash !== b.owner.pin?.hash) out.push({ who: b.owner.name || 'صاحب المحل', what: 'تغيّر الرمز' });
  const old = new Map((a.members || []).map((m) => [m.id, m]));
  const label = (k) => PERMISSIONS.find((p) => p.key === k)?.label || k;
  for (const m of b.members || []) {
    const o = old.get(m.id);
    old.delete(m.id);
    if (!o) { out.push({ who: m.name, what: 'موظف جديد' }); continue; }
    if (o.name !== m.name) out.push({ who: m.name, what: `كان اسمه ${o.name}` });
    if ((o.active !== false) !== (m.active !== false)) out.push({ who: m.name, what: m.active === false ? 'أُوقف' : 'أُعيد تفعيله' });
    if (o.pin?.hash !== m.pin?.hash) out.push({ who: m.name, what: 'تغيّر الرمز' });
    const was = new Set(permsOf(o)), now = new Set(permsOf(m));
    const more = [...now].filter((k) => !was.has(k)), less = [...was].filter((k) => !now.has(k));
    if (more.length) out.push({ who: m.name, what: `أُعطي: ${more.map(label).join('، ')}` });
    if (less.length) out.push({ who: m.name, what: `سُحب منه: ${less.map(label).join('، ')}` });
  }
  for (const m of old.values()) out.push({ who: m.name, what: 'حُذف' });
  return out;
}

/**
 * سطر السجل لهذا الحفظ، أو null إن لم يتغيّر ما يهم. before: السجل قبله (null = سجل جديد: لا يُسجَّل، فتاريخ إنشائه ومنشئه معه).
 * يرجع { action, entity, entity_id, data: { name, changes: { حقل: [قبل, بعد] }, settings?, staff? } }.
 */
export function trailRow(table, before, after) {
  const w = WATCHED[table];
  if (!w || !before) return null;
  const base = { entity: w.entity, entity_id: after.id };
  const about = { name: short(titleOf(after)), ...(after.product_id ? { product_id: after.product_id } : {}), ...(Number.isSafeInteger(after.amount) ? { amount: after.amount } : {}), ...(table === 'expenses' ? { category: after.category } : {}), ...(table === 'vouchers' || table === 'cheques' ? { type: after.type || after.direction } : {}) };
  if (!!before.deleted !== !!after.deleted) return { ...base, action: after.deleted ? DELETE : RESTORE, data: about };
  if (after.deleted) return null;
  const changes = {};
  for (const k of Object.keys(w.fields)) if (!same(before[k], after[k])) changes[k] = [short(before[k]) ?? null, short(after[k]) ?? null];
  const extra = {};
  if (table === 'shops') {
    const a = before.settings || {}, b = after.settings || {};
    const keys = Object.keys(SETTINGS).filter((k) => !same(a[k], b[k]));
    const plain = (v) => (typeof v === 'boolean' || typeof v === 'number' ? v : undefined);
    if (keys.length) extra.settings = keys.map((k) => (plain(b[k]) === undefined ? { k } : { k, to: plain(b[k]) }));
    const staff = staffChanges(a.staff, b.staff);
    if (staff.length) extra.staff = staff;
  }
  if (!Object.keys(changes).length && !extra.settings && !extra.staff) return null;
  return { ...base, action: EDIT, data: { ...about, ...(Object.keys(changes).length ? { changes } : {}), ...extra } };
}

const BORN = Object.freeze({ products: 'product', customers: 'customer', suppliers: 'supplier' });
/**
 * سطر لسجل جديد، أو null: صنف أو زبون أو تاجر أُضيف (لا عمود في جداولهم يقول من أضافهم)،
 * أو قيد دين كُتب اليوم بتاريخ قديم (وإلا لم يظهر يوم كتابته). now: وقت الجهاز ISO.
 */
export function bornRow(table, row, now) {
  if (BORN[table]) return row.deleted ? null : { action: CREATE, entity: BORN[table], entity_id: row.id, data: { name: short(titleOf(row)) } };
  if ((table === 'customer_entries' || table === 'supplier_entries') && !row.invoice_id && !isVoidEntry(row) && Date.parse(now) - Date.parse(row.created_at) > 86400000) {
    const party = row.customer_id || row.supplier_id;
    return { action: BACKDATED, entity: table === 'customer_entries' ? 'customer' : 'supplier', entity_id: party, data: { amount: row.amount, at: row.created_at } };
  }
  return null;
}

/** سطور حفظ واحد: الكثير المتشابه (الجدول والإجراء) يصير سطرًا واحدًا بعدده وأسماء أوله. */
export function foldRows(rows, limit = BULK_LIMIT) {
  // السجل نفسه عُدّل مرتين في الحفظ الواحد: سطر واحد من أول قيمة إلى آخرها
  const once = new Map(), list = [];
  for (const r of rows) {
    const k = `${r.entity}|${r.entity_id}`, was = r.action === EDIT ? once.get(k) : null;
    if (was) {
      const changes = { ...was.data.changes };
      for (const [f, [x, y]] of Object.entries(r.data.changes || {})) changes[f] = [changes[f] ? changes[f][0] : x, y];
      was.data = { ...was.data, ...r.data, ...(Object.keys(changes).length ? { changes } : {}) };
      continue;
    }
    const copy = { ...r, data: { ...r.data } };
    if (r.action === EDIT) once.set(k, copy);
    list.push(copy);
  }
  const groups = new Map();
  for (const r of list) { const k = `${r.entity}|${r.action}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  return [...groups.values()].flatMap((g) => (g.length <= limit ? g : [{
    action: BULK, entity: g[0].entity, entity_id: null,
    data: { of: g[0].action, count: g.length, names: g.slice(0, 5).map((r) => r.data.name).filter(Boolean), fields: [...new Set(g.flatMap((r) => Object.keys(r.data.changes || {})))] },
  }]));
}

// ---------- العرض ----------
export const KINDS = Object.freeze([
  ['all', 'الكل'], ['delete', 'حذف وإلغاء'], ['cart', 'حُذف قبل الدفع'], ['price', 'الأسعار'], ['invoice', 'الفواتير'], ['edit', 'تعديلات'], ['stock', 'المخزون'], ['cash', 'الصندوق والدرج'], ['transfer', 'التحويلات'], ['settings', 'الإعدادات والموظفون'],
]);
const byEntity = Object.fromEntries(Object.values(WATCHED).map((w) => [w.entity, w]));
const NOUN = Object.freeze({ product: 'صنف', customer: 'زبون', supplier: 'تاجر' });
const REASON = Object.freeze({ manual: null, bulk: 'تحديث أسعار جماعي', purchase: 'من فاتورة شراء', purchase_void: 'من إلغاء فاتورة شراء', import: 'من ملف مستورد', link: 'من ربط الحبة بالكرتونة' });

/**
 * كل ما يراجعه صاحب المحل، الأحدث أولًا.
 * data: { audit, prices, movements, customerEntries, supplierEntries, sessions } للمدة المطلوبة.
 * ctx: { currency, staff (settings.staff), products/customers/suppliers/categories/methods: Map(id → اسم), entries: Map(id → قيد) لأصل القيد المحذوف }
 * يرجع [{ id, at, by (معرّف أو null لصاحب المحل), kind, tone: ''|'warn'|'danger', icon, title, lines: [نص], to: مسار أو null, invoice: معرّف أو null }].
 */
export function trailEvents(data, ctx) {
  const cur = ctx.currency || 'ILS';
  const m = (v) => formatMoney(v || 0, cur);
  const q = (v) => formatQty(v);
  const nameIn = (map, id) => (map && map.get(id)) || null;
  const day = (v) => String(v).slice(0, 10).split('-').reverse().join('/');
  const who = (key) => staffName(ctx.staff, key === OWNER_DRAWER ? null : key);
  const show = (type, v) => {
    if (type === 'method' && !v) return 'خارج الصندوق';
    if (v === null || v === undefined || v === '') return 'فارغ';
    switch (type) {
      case M: return m(v);
      case B: return v ? 'نعم' : 'لا';
      case D: return day(v);
      case 'qty': return q(v);
      case 'codes': return Array.isArray(v) ? v.join('، ') : String(v);
      case 'percent': return `${v / 100}%`;
      case 'category': return nameIn(ctx.categories, v) || 'تصنيف محذوف';
      case 'method': return v === 'drawer' ? 'الدرج' : nameIn(ctx.methods, v) || 'صندوق آخر';
      case 'expense': return categoryName(v);
      case 'status': return STATUS[v] || String(v);
      default: return `«${v}»`;
    }
  };
  const out = [];
  const add = (e) => out.push({ tone: '', lines: [], to: null, invoice: null, ...e, lines: (e.lines || []).filter(Boolean) });

  for (const a of data.audit || []) {
    const d = a.data || {}, base = { id: a.id, at: a.created_at, by: a.user_id || null };
    const inv = `فاتورة ${d.number || ''}`.trim();
    switch (a.action) {
      case 'invoice_void': add({ ...base, kind: 'delete', tone: 'danger', icon: 'undo', title: `أُلغيت ${inv}`, lines: [m(d.total), d.refund ? `رُدّ للزبون ${m(d.refund)}` : null], invoice: a.entity_id }); break;
      case 'purchase_void': add({ ...base, kind: 'delete', tone: 'danger', icon: 'undo', title: `أُلغيت فاتورة شراء ${d.number || ''}`.trim(), lines: [m(d.total), d.reason ? `السبب: ${d.reason}` : null] }); break;
      case 'invoice_edit': add({ ...base, kind: 'invoice', tone: 'warn', icon: 'edit', title: `عُدّلت ${inv}`, lines: [`كان إجماليها ${m(d.total)}`], invoice: a.entity_id }); break;
      case 'invoice_duplicate': add({ ...base, kind: 'invoice', icon: 'edit', title: `${inv} عُدّلت على جهازين`, lines: ['بقي آخر تعديل'], invoice: a.entity_id }); break;
      case 'invoice_backdated': add({ ...base, kind: 'invoice', tone: 'warn', icon: 'calendar', title: `${inv} أُدخلت بتاريخ قديم`, lines: [m(d.total), d.at ? `تاريخها ${day(new Date(d.at).toLocaleDateString('en-CA'))}` : null], invoice: a.entity_id }); break;
      // حُذف من السلة قبل الدفع: خطأ مسح في الغالب، لكنه لا يترك أثرًا في الفواتير
      case 'cart_removed': add({ ...base, kind: 'cart', tone: 'warn', icon: 'cart', amount: d.value, dir: '', title: d.number ? `حُذف من السلة قبل ${inv}` : 'سلة أُفرغت بلا بيع', lines: removedLines(d, cur), invoice: a.entity === 'invoice' ? a.entity_id : null }); break;
      // سعر خاص لزبون: كُتب أو تغيّر أو حُذف (features/customers/prices-repo.js)
      case 'customer_price': add({ ...base, kind: 'price', icon: 'tag', to: `/customers/prices?id=${d.customer}`,
        title: d.source ? `أسعار خاصة منسوخة (${d.count}) لـ ${nameIn(ctx.customers, d.customer) || 'زبون'}` : `${d.to === null ? 'حُذف السعر الخاص' : 'سعر خاص'} لـ ${nameIn(ctx.customers, d.customer) || 'زبون'}`,
        lines: d.source ? [`نُسخت من ${nameIn(ctx.customers, d.source) || 'زبون آخر'}`] : [d.name, d.from ? `${formatMoney(d.from, d.currency || cur)} ← ${d.to === null ? 'بلا سعر خاص' : formatMoney(d.to, d.currency || cur)}` : formatMoney(d.to, d.currency || cur)] }); break;
      case 'invoice_due': add({ ...base, kind: 'invoice', tone: d.from && (!d.to || d.to > d.from) ? 'warn' : '', icon: 'calendar', title: `موعد سداد ${inv}`, lines: [nameIn(ctx.customers, d.customer), `${d.from ? day(d.from) : 'بلا موعد'} ← ${d.to ? day(d.to) : 'بلا موعد'}`], invoice: a.entity_id }); break;
      case 'credit_over_limit': add({ ...base, kind: 'edit', tone: 'warn', icon: 'alert', title: `دين فوق الحد: ${nameIn(ctx.customers, a.entity_id) || 'زبون'}`, lines: [`${m(d.amount)} — حدّه ${m(d.limit)}`, d.approved_by ? `وافق ${d.approved_by}` : null], to: `/customers/view?id=${a.entity_id}` }); break;
      case 'drawer_open': add({ ...base, kind: 'cash', tone: 'warn', icon: 'cash', title: 'فُتح الدرج بلا بيع' }); break;
      case 'link_piece': add({ ...base, kind: 'edit', icon: 'box', title: `رُبطت الحبة بالكرتونة: ${nameIn(ctx.products, a.entity_id) || 'صنف'}`, to: `/products/edit?id=${a.entity_id}` }); break;
      case 'transfer_notice': if (d.forced && !d.from) add({ ...base, kind: 'transfer', tone: 'danger', icon: 'alert', title: 'قُبل إشعار تحويل رغم التنبيه', lines: [d.ref ? `رقمه ${d.ref}` : null, d.forced.by ? `وافق ${d.forced.by}` : null], to: '/transfers' }); break;
      case 'transfer_confirm': if (d.state === 'missing') add({ ...base, kind: 'transfer', tone: 'warn', icon: 'wallet', title: 'تحويل عُلّم أنه لم يصل', to: '/transfers?state=missing' }); break;
      case BULK: {
        const verb = d.of === DELETE ? 'حُذف' : d.of === RESTORE ? 'أُعيد' : d.of === CREATE ? 'أُضيف' : d.of === BACKDATED ? 'قيود بتاريخ قديم' : 'عُدّل';
        const noun = NOUN[a.entity];
        add({ ...base, kind: d.of === DELETE ? 'delete' : d.of === CREATE ? 'add' : 'edit', tone: d.of === DELETE ? 'danger' : '', icon: d.of === DELETE ? 'trash' : d.of === CREATE ? 'plus' : 'edit', title: `${verb}${d.of === BACKDATED ? '' : ' معًا'}: ${d.of === BACKDATED ? d.count : noun ? countOf(d.count, noun) : `${d.count} (${byEntity[a.entity]?.label || 'سجل'})`}`, lines: [(d.names || []).length ? `${d.names.slice(0, 3).join('، ')}…` : null] });
        break;
      }
      case CREATE: add({ ...base, kind: 'add', icon: 'plus', title: `${NOUN[a.entity] || 'سجل'} جديد: ${d.name || ''}`.trim(), to: a.entity === 'product' ? `/products/edit?id=${a.entity_id}` : a.entity === 'customer' ? `/customers/view?id=${a.entity_id}` : `/suppliers/view?id=${a.entity_id}` }); break;
      case BACKDATED: add({ ...base, kind: 'edit', tone: 'warn', icon: 'calendar', title: `${d.amount > 0 ? 'دين' : 'دفعة'} بتاريخ قديم: ${nameIn(a.entity === 'customer' ? ctx.customers : ctx.suppliers, a.entity_id) || NOUN[a.entity]}`, lines: [m(Math.abs(d.amount)), d.at ? `بتاريخ ${day(new Date(d.at).toLocaleDateString('en-CA'))}` : null], to: `${a.entity === 'customer' ? '/customers' : '/suppliers'}/view?id=${a.entity_id}` }); break;
      case EDIT: case DELETE: case RESTORE: {
        const w = byEntity[a.entity];
        if (!w) break;
        const setting = a.entity === 'shop';
        const of = a.entity === 'expense' ? `${categoryName(d.category)}${d.amount ? ` ${m(d.amount)}` : ''}`
          : a.entity === 'product_unit' ? `${d.name || ''}${nameIn(ctx.products, d.product_id) ? ` — ${nameIn(ctx.products, d.product_id)}` : ''}`
            : `${d.name || ''}${(a.entity === 'voucher' || a.entity === 'cheque') && d.amount ? ` ${m(d.amount)}` : ''}`;
        const voided = d.changes?.status && ['void', 'cancelled', 'bounced'].includes(d.changes.status[1]);
        const lines = Object.entries(d.changes || {}).filter(([k]) => w.fields[k]).map(([k, [x, y]]) => `${w.fields[k][0]}: ${show(w.fields[k][1], x)} ← ${show(w.fields[k][1], y)}`);
        for (const s of d.settings || []) if (SETTINGS[s.k]) lines.push(typeof s.to === 'boolean' ? `${SETTINGS[s.k]}: ${s.to ? 'شُغّل' : 'أُطفئ'}` : s.to !== undefined ? `${SETTINGS[s.k]}: ${s.to}` : `تغيّر: ${SETTINGS[s.k]}`);
        for (const s of d.staff || []) lines.push(s.who ? `${s.who}: ${s.what}` : s.what);
        const fields = Object.keys(d.changes || {});
        const pricing = a.action === EDIT && fields.length > 0 && fields.every((k) => k === 'sell_price' || k === 'wholesale_price');
        const verb = a.action === DELETE ? 'حُذف' : a.action === RESTORE ? 'أُعيد بعد الحذف' : 'تعديل';
        add({
          ...base, kind: a.action === DELETE || voided ? 'delete' : setting || a.entity === 'payment_method' ? 'settings' : pricing ? 'price' : 'edit', tone: a.action === DELETE || voided ? 'danger' : '',
          icon: a.action === DELETE ? 'trash' : setting ? (d.staff && !d.settings && !d.changes ? 'users' : 'sliders') : 'edit',
          title: setting ? (d.staff && !d.settings && !d.changes ? 'الموظفون والصلاحيات' : 'إعدادات المحل') : `${verb}: ${w.label} ${of}`.trim(), lines,
          to: a.action === DELETE ? null : a.entity === 'product' ? `/products/edit?id=${a.entity_id}` : a.entity === 'customer' ? `/customers/view?id=${a.entity_id}` : a.entity === 'supplier' ? `/suppliers/view?id=${a.entity_id}` : null,
        });
        break;
      }
      default:
    }
  }

  // الأسعار: تحديث جماعي = سطر واحد؛ وتكلفة تغيّرت وحدها من فاتورة شراء حدث عادي لا يُعرض
  const batches = new Map();
  for (const p of data.prices || []) {
    if (p.batch_id) { if (!batches.has(p.batch_id)) batches.set(p.batch_id, []); batches.get(p.batch_id).push(p); continue; }
    const sell = p.old_sell !== p.new_sell, cost = p.old_cost !== p.new_cost;
    if (!sell && (p.reason === 'purchase' || p.reason === 'purchase_void' || !cost)) continue;
    add({ id: p.id, at: p.created_at, by: p.created_by || null, kind: 'price', tone: sell && p.new_sell < p.old_sell ? 'warn' : '', icon: 'tag', title: nameIn(ctx.products, p.product_id) || 'صنف محذوف',
      lines: [sell ? `السعر: ${m(p.old_sell)} ← ${m(p.new_sell)}` : null, cost ? `التكلفة: ${m(p.old_cost)} ← ${m(p.new_cost)}` : null, REASON[p.reason] || null], to: `/products/edit?id=${p.product_id}` });
  }
  for (const [id, list] of batches) {
    const first = list[0];
    add({ id: `batch:${id}`, at: first.created_at, by: first.created_by || null, kind: 'price', icon: 'tag', title: `تحديث أسعار جماعي: ${countOf(list.length, 'صنف')}`,
      lines: list.slice(0, 3).map((p) => `${nameIn(ctx.products, p.product_id) || 'صنف'}: ${m(p.old_sell)} ← ${m(p.new_sell)}`) });
  }

  // المخزون: ما غيّره شخص بيده (تعديل من البطاقة، تالف، جرد) — لا حركات البيع والشراء والإلغاء
  const counts = new Map();
  for (const x of data.movements || []) {
    if (x.type === 'damage') { add({ id: x.id, at: x.created_at, by: x.created_by || null, kind: 'stock', tone: 'warn', icon: 'box', title: `تالف: ${nameIn(ctx.products, x.product_id) || 'صنف'}`, lines: [q(Math.abs(x.qty)), x.note], to: `/products/edit?id=${x.product_id}` }); continue; }
    if (x.type !== 'adjustment' || x.note === REVALUE_NOTE) continue;
    if (x.ref_type === 'stock_count') { if (!counts.has(x.ref_id)) counts.set(x.ref_id, []); counts.get(x.ref_id).push(x); continue; }
    if (x.ref_type) continue;
    add({ id: x.id, at: x.created_at, by: x.created_by || null, kind: 'stock', tone: x.qty < 0 ? 'warn' : '', icon: 'box', title: `كمية ${nameIn(ctx.products, x.product_id) || 'صنف'}`, lines: [`${x.qty > 0 ? 'زادت' : 'نقصت'} ${q(Math.abs(x.qty))}`, x.note], to: `/products/edit?id=${x.product_id}` });
  }
  for (const [id, list] of counts) add({ id: `count:${id}`, at: list[0].created_at, by: list[0].created_by || null, kind: 'stock', icon: 'clipboard', title: `جرد صحّح ${countOf(list.length, 'صنف')}`, lines: list.slice(0, 3).map((x) => `${nameIn(ctx.products, x.product_id) || 'صنف'}: ${x.qty > 0 ? '+' : '−'}${q(Math.abs(x.qty))}`) });

  // حركة حُذفت من حساب زبون أو تاجر
  for (const [list, names, label, path] of [[data.customerEntries, ctx.customers, 'الزبون', '/customers/view'], [data.supplierEntries, ctx.suppliers, 'التاجر', '/suppliers/view']]) {
    for (const e of list || []) {
      if (!isVoidEntry(e) || e.invoice_id || isSwapVoid(e)) continue; // إلغاء فاتورة: له سطره، وتبديل النقل ليس حذفًا
      const party = e.customer_id || e.supplier_id;
      const orig = ctx.entries?.get(e.note.slice(VOID_PREFIX.length));
      if (orig && isVoidEntry(orig)) continue; // تراجع عن الحذف
      add({ id: e.id, at: e.created_at, by: e.created_by || null, kind: 'delete', tone: 'danger', icon: 'trash', title: `حُذف ${e.amount > 0 ? 'دفعة' : 'دين'} من حساب ${label} ${nameIn(names, party) || ''}`.trim(), lines: [m(Math.abs(e.amount)), orig ? `كان بتاريخ ${day(new Date(orig.created_at).toLocaleDateString('en-CA'))}` : null], to: `${path}?id=${party}` });
    }
  }

  // إغلاقات الصندوق بفرق
  for (const s of data.sessions || []) {
    if (s.deleted || !s.closed_at || !s.difference) continue;
    const key = drawerOf(s);
    add({ id: s.id, at: s.closed_at, by: s.closed_by || null, kind: 'cash', tone: s.difference < 0 ? 'danger' : 'warn', icon: 'cash', title: `${s.difference < 0 ? 'عجز' : 'زيادة'} في الصندوق ${m(Math.abs(s.difference))}`, lines: [key ? `صندوق ${who(key)}` : null, `المتوقع ${m(s.expected?.cash)} — المعدود ${m(s.counted?.cash)}`], to: '/cash' });
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1));
}

/** تصفية: النوع، ومن فعلها (undefined = الكل، null = صاحب المحل)، وكلمة بحث. */
export function filterTrail(events, { kind = 'all', by = undefined, text = '', fold = (s) => s } = {}) {
  const t = fold(String(text || '').trim());
  return events.filter((e) => (kind === 'all' || e.kind === kind) && (by === undefined || (e.by || null) === by) && (!t || fold(`${e.title} ${e.lines.join(' ')}`).includes(t)));
}
