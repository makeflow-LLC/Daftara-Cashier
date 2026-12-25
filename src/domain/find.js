// البحث الشامل (نقي): خانة واحدة تجد الزبون والتاجر والصنف والفاتورة والشاشة. الواجهة في features/search/search.js.
import { normalizeArabic, searchProducts } from './product.js';
import { ACTIONS, allowedAction } from './actions.js';
import { matchesInvoiceNumber } from './numbering.js';
import { normalizeSerial, invoiceSerials } from './serials.js';

const words = (q) => normalizeArabic(q).split(' ').filter(Boolean);
const digitsOf = (s) => normalizeArabic(s).replace(/\D/g, '').replace(/^0+/, '');
/** «ال» التعريف لا تفرّق: «مصاريف» تجد «المصاريف». */
const bare = (w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w);

/** 0 لا يطابق، 1 في الوسط، 2 أول كلمة منه، 3 يبدأ به، 4 هو نفسه. */
export function nameScore(query, name) {
  const q = normalizeArabic(query), n = normalizeArabic(name);
  if (!q || !n) return 0;
  if (n === q) return 4;
  if (n.startsWith(q)) return 3;
  const ws = words(query), nw = n.split(' ');
  if (!ws.every((w) => n.includes(w))) return 0;
  return ws.every((w) => nw.some((x) => x.startsWith(w) || bare(x).startsWith(w))) ? 2 : 1;
}

/** زبائن أو تجار بالاسم أو برقم الجوال (3 أرقام فأكثر). */
export function findPeople(list, query, limit = 5) {
  const d = digitsOf(query);
  return list.map((p) => [Math.max(nameScore(query, p.name), d.length >= 3 && p.phone && p.phone.replace(/\D/g, '').includes(d) ? 2 : 0), p])
    .filter(([s]) => s > 0).sort((a, b) => b[0] - a[0] || (b[1].balance || 0) - (a[1].balance || 0) || a[1].name.localeCompare(b[1].name, 'ar')).slice(0, limit).map(([, p]) => p);
}

/** الشاشات والأعمال: بالاسم ثم بالكلمات التي يكتبها الناس (keys). */
export function findActions(query, ctx, limit = 5) {
  const ws = words(query).map(bare);
  if (!ws.length) return [];
  return ACTIONS.filter((a) => allowedAction(a, ctx)).map((a, i) => {
    const label = normalizeArabic(`${a.label} ${a.long || ''}`), all = `${label} ${a.keys || ''}`;
    const by = (text) => ws.every((w) => text.split(' ').some((x) => x.startsWith(w) || bare(x).startsWith(w)));
    return { a, i, s: by(label) ? 2 : by(all) ? 1 : 0 };
  }).filter((x) => x.s).sort((x, y) => y.s - x.s || x.i - y.i).slice(0, limit).map((x) => x.a);
}

/**
 * كل النتائج مرتبة في مجموعات: [{ kind, items }]، والأقرب للسؤال أولًا.
 * data: { customers, suppliers, products, invoices } (الناقص = لا صلاحية). ctx: كما في allowedAction.
 */
export function findAll(query, data = {}, ctx = {}, limit = 5) {
  const q = normalizeArabic(query);
  if (!q) return [];
  const best = (items, name) => (items.length ? Math.max(...items.map((x) => nameScore(query, name(x)))) : 0);
  const customers = findPeople(data.customers || [], query, limit);
  const suppliers = findPeople(data.suppliers || [], query, limit);
  const products = searchProducts(data.products || [], query, limit);
  const actions = findActions(query, ctx, limit);
  // رقم فاتورة: فيه رقم، ولا يشبه رقم جوال أو باركود
  const invoices = /\d/.test(q) && q.replace(/\D/g, '').length <= 7 ? (data.invoices || []).filter((i) => i.number && matchesInvoiceNumber(i.number, query)).slice(0, limit) : [];
  // رقم جهاز (IMEI) كُتب كله أو آخره: من أرقام الفواتير نفسها
  const sn = normalizeSerial(query);
  const devices = [];
  if (sn.length >= 5 && /\d/.test(sn)) {
    const seen = new Set();
    for (const i of data.invoices || []) for (const u of invoiceSerials(i)) if (!seen.has(u.n) && (u.n.includes(sn) || (u.n2 && u.n2.includes(sn)))) { seen.add(u.n); devices.push({ id: u.n, serial: u.n, serial2: u.n2 || null }); }
  }
  return [
    { kind: 'serial', items: devices.slice(0, limit), s: 5 },
    { kind: 'action', items: actions, s: best(actions, (a) => a.label) },
    { kind: 'customer', items: customers, s: best(customers, (c) => c.name) + 0.4 },
    { kind: 'supplier', items: suppliers, s: best(suppliers, (c) => c.name) + 0.3 },
    { kind: 'product', items: products, s: best(products, (p) => p.name) + 0.2 },
    { kind: 'invoice', items: invoices, s: 1 },
  ].filter((g) => g.items.length).sort((a, b) => b.s - a.s).map(({ kind, items }) => ({ kind, items }));
}

export const RECENT_MAX = 6;
/** آخر ما فُتح من البحث، الأحدث أولًا وبلا تكرار: [{ kind, id, title }]. */
export function pushRecent(list, item) {
  return [item, ...(Array.isArray(list) ? list : []).filter((x) => x && !(x.kind === item.kind && x.id === item.id))].slice(0, RECENT_MAX);
}
