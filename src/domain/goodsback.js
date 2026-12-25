// «هل أقدر أرجّع البضاعة؟» (نقي): كل تاجر وشرطه — يقبل الإرجاع خلال أيام من الشراء، أو قبل انتهاء الصلاحية بمدة، أو لا يقبل.
// من فواتير الشراء وما بقي على الرف نعرف ما يُرجَع وحتى متى، وما لن يُباع قبل موعده فالأفضل أن يُرجَع الآن.
// الشروط في settings.returnTerms: { [معرّف التاجر]: { mode, days?, before?, note? } } — تصل أجهزة المحل مع إعداداته.
import { QTY_SCALE, formatQty } from './units.js';
import { formatMoney } from './currency.js';
import { addDays } from './dues.js';
import { daysTo, dayText } from './lots.js';
import { localDay } from './offers.js';

export const TERM_MODES = Object.freeze([
  { id: 'days', label: 'خلال مدة من الشراء' },
  { id: 'any', label: 'في أي وقت' },
  { id: 'no', label: 'لا يرجّع' },
]);
export const DAY_CHOICES = [7, 14, 30, 60];
export const BEFORE_CHOICES = [7, 15, 30, 60];
/** قبل آخر موعد بكم يوم نذكّر. */
export const REMIND_DAYS = 3;
/** أقرب من هذا: يظهر الموعد بالبرتقالي. */
export const SOON_DAYS = 7;
const RATE_DAYS = 30;

const int = (v, max) => (Number.isSafeInteger(v) && v > 0 && v <= max ? v : null);
/** شرط مكتوب ← شرط صالح للحفظ، أو { error }. */
export function cleanTerms({ mode, days = null, before = null, note = null } = {}) {
  const n = String(note || '').trim().slice(0, 120);
  const more = n ? { note: n } : {};
  if (mode === 'no') return { value: { mode, ...more } };
  if (mode !== 'any' && mode !== 'days') return { error: 'اختر: هل يقبل التاجر الإرجاع؟' };
  if (before !== null && !int(before, 720)) return { error: 'أيام الصلاحية غير صحيحة' };
  const b = before ? { before } : {};
  if (mode === 'any') return { value: { mode, ...b, ...more } };
  return int(days, 730) ? { value: { mode, days, ...b, ...more } } : { error: 'اكتب خلال كم يوم يقبل الإرجاع' };
}
export const termsOf = (settings, supplierId) => {
  const t = supplierId ? settings?.returnTerms?.[supplierId] : null;
  return t ? cleanTerms(t).value || null : null;
};
const daysWord = (n) => (n === 1 ? 'يوم واحد' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يومًا`);
export function termsText(t) {
  if (!t) return 'لم تكتب شرطه بعد';
  if (t.mode === 'no') return 'لا يقبل الإرجاع';
  const a = t.mode === 'any' ? 'يقبل الإرجاع في أي وقت' : `يقبل الإرجاع خلال ${daysWord(t.days)} من الشراء`;
  return t.before ? `${a}، وقبل انتهاء الصلاحية بـ ${daysWord(t.before)}` : a;
}

/**
 * ما بقي عندك من كل سطر شراء. الأقدم يُباع أولًا: الموجود الآن يُنسب إلى أحدث المشتريات.
 * سطر له تاريخ صلاحية: ما بقي من تاريخه نفسه (lots من domain/lots.js).
 * المكان (المحل أو مخزن) يُحسب وحده: key = `الصنف|المخزن`، وبضاعة المخزن تُرجَع منه.
 * buys: [{ key, product_id, invoice_id, number, supplier_id, at, qty (بالوحدة الأساسية: ما اشتُري ولم يُرجَع), value (تكلفته), expiry|null }]
 * stock: Map(key → الموجود)، lots: Map(key → [{ date, qty }]).
 * يرجع السطور التي بقي منها شيء، ومعها left و worth (قيمة ما بقي).
 */
export function leftFromBuys(buys, stock, lots = new Map()) {
  const by = new Map();
  for (const b of buys) { if (!by.has(b.key)) by.set(b.key, []); by.get(b.key).push(b); }
  const out = [];
  for (const [key, list] of by) {
    let rest = Math.max(0, stock.get(key) || 0);
    const dated = new Map((lots.get(key) || []).filter((l) => l.date).map((l) => [l.date, l.qty]));
    list.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const take = (b, max) => {
      const left = Math.min(b.qty, max);
      if (left <= 0) return;
      rest -= left;
      out.push({ ...b, left, worth: b.qty > 0 ? Math.round((b.value * left) / b.qty) : 0 });
    };
    for (const b of list) if (b.expiry && dated.has(b.expiry)) { const q = dated.get(b.expiry); const before = rest; take(b, Math.min(rest, q)); dated.set(b.expiry, q - (before - rest)); }
    for (const b of list) if (!(b.expiry && dated.has(b.expiry))) take(b, rest);
  }
  return out;
}

/**
 * هل يُرجَع؟ { state, deadline, days, why }:
 *   ask  لم يُكتب شرط التاجر · no لا يقبل · late فات الموعد · soon خلال أسبوع · ok
 */
export function verdict(row, terms, today) {
  if (!terms) return { state: 'ask', deadline: null, days: null, why: 'لم تكتب شرط هذا التاجر' };
  if (terms.mode === 'no') return { state: 'no', deadline: null, days: null, why: 'لا يقبل الإرجاع' };
  const ends = [];
  if (terms.mode === 'days') ends.push({ d: addDays(localDay(new Date(row.at)), terms.days), why: `${daysWord(terms.days)} من الشراء` });
  if (terms.before && row.expiry) ends.push({ d: addDays(row.expiry, -terms.before), why: `قبل انتهاء الصلاحية بـ ${daysWord(terms.before)}` });
  if (!ends.length) return { state: 'ok', deadline: null, days: null, why: 'في أي وقت' };
  ends.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  const { d, why } = ends[0];
  const days = daysTo(d, today);
  return { state: days < 0 ? 'late' : days <= SOON_DAYS ? 'soon' : 'ok', deadline: d, days, why };
}

/** «آخر يوم اليوم» / «باقي 4 أيام (حتى 03/01/2027)». */
export function deadlineText(v) {
  if (v.state === 'ask' || v.state === 'no') return v.why;
  if (!v.deadline) return 'يُرجَع في أي وقت';
  if (v.days < 0) return `فات الموعد (${dayText(v.deadline)})`;
  return v.days === 0 ? 'اليوم آخر يوم' : v.days === 1 ? 'غدًا آخر يوم' : `باقي ${daysWord(v.days)} (حتى ${dayText(v.deadline)})`;
}

/**
 * كم الأفضل أن يُرجَع قبل الموعد؟ ما يزيد عمّا سيُباع حتى ذلك اليوم بسرعة بيع آخر 30 يومًا.
 * onHand: كل الموجود من الصنف، sold: ما بِيع منه في 30 يومًا، since: أيام منذ أول شراء (صنف جديد: بيعه على عمره لا على شهر).
 * صنف دخل قبل أقل من أسبوع ولم يُبَع: لا نقترح إرجاعه بعد، إلا أن يحلّ موعده.
 */
export function surplus({ left, days, onHand, sold, since }) {
  if (days === null || days < 0 || left <= 0) return 0;
  if (since < 7 && days > REMIND_DAYS) return 0;
  const willSell = (sold / Math.max(1, Math.min(RATE_DAYS, since))) * (days + 1);
  const extra = Math.min(left, onHand - willSell);
  if (extra <= 0) return 0;
  return left % QTY_SCALE === 0 ? Math.floor(extra / QTY_SCALE) * QTY_SCALE : Math.floor(extra);
}

/**
 * كل ما بقي من المشتريات مع حكمه: [{ ...سطر, p, supplier, terms, v, extra, extraWorth }]، الأقرب موعدًا أولًا.
 * products/suppliers: Map بالمعرّف، total: Map(product_id → الموجود في كل الأماكن)، sold: Map(product_id → مبيع 30 يومًا)، first: Map(product_id → أول شراء ISO).
 */
export function goodsBack({ buys, stock, lots, products, suppliers, settings, sold = new Map(), first = new Map(), total = new Map(), today }) {
  const rows = [];
  for (const r of leftFromBuys(buys, stock, lots)) {
    const p = products.get(r.product_id), supplier = suppliers.get(r.supplier_id);
    if (!p || !supplier) continue;
    const terms = termsOf(settings, r.supplier_id);
    const v = verdict(r, terms, today);
    rows.push({ ...r, p, supplier, terms, v, extra: 0, extraWorth: 0 });
  }
  const rank = { soon: 0, ok: 1, ask: 2, late: 3, no: 4 };
  rows.sort((a, b) => rank[a.v.state] - rank[b.v.state] || (a.v.days ?? 1e6) - (b.v.days ?? 1e6) || b.worth - a.worth);
  // الأقرب موعدًا أولًا؛ وما اقتُرح إرجاعه من فاتورة لا يُحسب ثانية في فاتورة أخرى للصنف نفسه
  const gone = new Map();
  for (const r of rows) {
    if (!canReturn(r)) continue;
    const pid = r.product_id;
    const since = Math.max(1, daysTo(today, localDay(new Date(first.get(pid) || r.at))));
    r.extra = surplus({ left: r.left, days: r.v.days, onHand: (total.get(pid) || 0) - (gone.get(pid) || 0), sold: sold.get(pid) || 0, since });
    r.extraWorth = r.left > 0 ? Math.round((r.worth * r.extra) / r.left) : 0;
    gone.set(pid, (gone.get(pid) || 0) + r.extra);
  }
  return rows;
}

export const canReturn = (r) => r.v.state === 'ok' || r.v.state === 'soon';
/** ما لن يُباع قبل موعده: الأَولى بالإرجاع الآن. */
export const worthReturning = (rows) => rows.filter((r) => r.extra > 0);

/** تجار بقي من بضاعتهم شيء ولم تُكتب شروطهم: [{ supplier, count, worth }]، الأكبر قيمة أولًا. */
export function missingTerms(rows) {
  const by = new Map();
  for (const r of rows) if (r.v.state === 'ask') { const x = by.get(r.supplier.id) || { supplier: r.supplier, count: 0, worth: 0 }; x.count++; x.worth += r.worth; by.set(r.supplier.id, x); }
  return [...by.values()].sort((a, b) => b.worth - a.worth);
}

/** عناصر «ما ينتظرك»: سطر لكل تاجر اقترب آخر موعد إرجاع بضاعته التي لن تُباع. */
export function goodsAgenda(rows, day, currency = 'ILS') {
  const by = new Map();
  for (const r of worthReturning(rows)) {
    const days = r.v.deadline ? daysTo(r.v.deadline, day) : null;
    if (days === null || days < 0 || days > REMIND_DAYS) continue;
    const x = by.get(r.supplier.id) || { supplier: r.supplier, days, count: 0, worth: 0, deadline: r.v.deadline };
    if (days < x.days) { x.days = days; x.deadline = r.v.deadline; }
    x.count++; x.worth += r.extraWorth; by.set(r.supplier.id, x);
  }
  return [...by.values()].sort((a, b) => a.days - b.days).map((x) => ({
    kind: 'goodsback', key: `goodsback:${x.supplier.id}:${x.deadline}`, icon: 'undo',
    title: `أرجِع لـ ${x.supplier.name} قبل فوات الموعد`,
    sub: `${x.count === 1 ? 'صنف' : x.count === 2 ? 'صنفان' : `${x.count} أصناف`}${x.worth ? ` بـ ${formatMoney(x.worth, currency)}` : ''} — ${x.days === 0 ? 'اليوم آخر يوم' : x.days === 1 ? 'غدًا آخر يوم' : `باقي ${daysWord(x.days)}`}`,
    // اليوم الذي يُذكَّر فيه هو موعد العمل نفسه (لا بعد فواته)
    tone: x.days <= 1 ? 'danger' : 'warn', days: 0, route: '/inventory/goodsback',
  }));
}

/** رسالة للتاجر: هل تستردّ هذه البضاعة؟ */
export function askSupplierText({ shopName, supplierName, items }) {
  return [`مرحبًا ${supplierName}،`, 'هل تستردّ هذه البضاعة؟', ...items.map((r) => `- ${r.p.name}: ${formatQty(r.qty)}${r.number ? ` (فاتورة ${r.number})` : ''}`), shopName].filter(Boolean).join('\n');
}
