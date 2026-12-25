// أرقام الأجهزة (IMEI أو الرقم التسلسلي) — منطق نقي. الباركود يعرّف «الموديل»، والرقم يعرّف الجهاز نفسه: ممّن اشتُري، ولمن بِيع.
// كل ما يحدث لجهاز سطر يُضاف ولا يُعدَّل (serial_entries)، وحاله يُحسب من سطوره: فإن باعه جهازان بلا إنترنت بقي أثر البيعين وظهر الخطأ.
// ورقم الجهاز يُنسخ على الفاتورة نفسها (invoices.notes.serials) فيُطبع ويُبحث به ولو لم تصل سطوره.

export const SERIAL_MAX = 40;
export const SERIAL_NOTE_MAX = 200;

/** يوحّد الرقم المكتوب أو الممسوح: أرقام لاتينية بلا مسافات، حروف كبيرة، والأرقام الخالصة بلا فواصل. */
export function normalizeSerial(raw) {
  let s = String(raw ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[\s\u200e\u200f\u2066-\u2069]+/g, '').toUpperCase()
    .replace(/^(IMEI[12]?|S\/?N)[:.]+/, '');
  // ‎*#06#‎ في بعض الأجهزة يعرض IMEI ثم / ورقم نسخة البرنامج
  const sv = /^(\d{15})\/\d{2}$/.exec(s);
  if (sv) return sv[1];
  const bare = s.replace(/[-./]/g, '');
  if (/^\d+$/.test(bare)) s = bare;
  return s;
}

export const isSerial = (s) => /^[0-9A-Z\-./_]{4,40}$/.test(s);

/** 15 رقمًا = IMEI، ورقمه الأخير رقم تحقق (Luhn): يكشف خطأ الكتابة باليد. */
export const looksImei = (s) => /^\d{15}$/.test(s);
export function validImei(s) {
  if (!looksImei(s)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let d = Number(s[i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** يفحص رقمًا أُدخل: { serial, error?, warning? }. التحذير لا يمنع (أجهزة برقم غير قياسي موجودة). */
export function checkSerial(raw) {
  const serial = normalizeSerial(raw);
  if (!serial) return { serial, error: 'اكتب رقم الجهاز' };
  if (serial.length < 4) return { serial, error: 'رقم الجهاز 4 خانات على الأقل' };
  if (!isSerial(serial)) return { serial, error: 'رقم الجهاز حروف إنجليزية وأرقام فقط' };
  if (looksImei(serial) && !validImei(serial)) return { serial, warning: 'رقم IMEI هذا فيه خطأ على الأغلب — راجعه' };
  return { serial };
}

/** ما يُكتب في السلة والفاتورة: { n, n2?, w? (نهاية الضمان), m? (أشهر الضمان، قبل الحفظ) }، أو null. */
export function cleanUnit(u) {
  const n = normalizeSerial(typeof u === 'string' ? u : u?.n);
  if (!isSerial(n)) return null;
  const n2 = normalizeSerial(u?.n2);
  return { n, ...(isSerial(n2) && n2 !== n ? { n2 } : {}), ...(/^\d{4}-\d{2}-\d{2}$/.test(u?.w || '') ? { w: u.w } : {}) };
}

/** يوم انتهاء ضمان أشهره months لما بِيع في at (بتوقيت الجهاز): آخر الشهر يبقى آخره. */
export function warrantyEnd(at, months) {
  if (!Number.isSafeInteger(months) || months <= 0) return null;
  const d = new Date(at);
  const last = new Date(d.getFullYear(), d.getMonth() + months + 1, 0);
  const day = Math.min(d.getDate(), last.getDate());
  return `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** الباقي من الضمان بالأيام (سالب = انتهى)، أو null بلا ضمان. today: YYYY-MM-DD. */
export function warrantyLeft(until, today) {
  if (!until) return null;
  return Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}

// ---------- الأرقام على الفاتورة ----------
/** سطور فيها serial (بيع: جهاز واحد) أو serials (شراء: عدة أجهزة) ← { موضع السطر: [{ n, n2?, w? }] } أو null. */
export function serialsOf(lines, at = null) {
  const out = {};
  lines.forEach((l, i) => {
    const list = (l.serials || (l.serial ? [l.serial] : [])).map((u) => {
      const c = cleanUnit(u);
      if (c && !c.w && at && u.m) { const w = warrantyEnd(at, u.m); if (w) c.w = w; }
      return c;
    }).filter(Boolean);
    if (list.length) out[i] = list;
  });
  return Object.keys(out).length ? out : null;
}

/** أجهزة سطر محفوظ من فاتورته: [{ n, n2?, w? }]. */
export const lineSerials = (invoice, line) => (invoice?.notes?.serials?.[line.position || 0] || []).filter((u) => u && u.n);
/** كل أجهزة الفاتورة: [{ position, n, n2?, w? }]. */
export const invoiceSerials = (invoice) => Object.entries(invoice?.notes?.serials || {}).flatMap(([p, list]) => (list || []).filter((u) => u && u.n).map((u) => ({ position: Number(p), ...u })));

const dayText = (d) => String(d).split('-').reverse().join('/');
export const serialText = (u) => `${looksImei(u.n) ? 'IMEI' : 'رقم الجهاز'}: ${u.n}${u.n2 ? ` ، ${u.n2}` : ''}`;
/** سطر الفاتورة المطبوع تحت اسم الصنف، أو ''. */
export function serialsLine(list) {
  if (!list.length) return '';
  const w = list.find((u) => u.w)?.w;
  const text = list.length === 1 ? serialText(list[0]) : `أرقام الأجهزة: ${list.map((u) => u.n).join(' ، ')}`;
  return w ? `${text} — الضمان حتى ${dayText(w)}` : text;
}

/** سبب يمنع حفظ سطور فيها أرقام أجهزة، أو null: الجهاز سطر وحده بكمية واحدة، ولا يتكرر رقم في الفاتورة. */
export function serialLinesProblem(lines) {
  const seen = new Map();
  for (const l of lines) {
    const list = l.serials || (l.serial ? [l.serial] : []);
    if (!list.length) continue;
    if (l.unit_id) return `«${l.name}»: أرقام الأجهزة للقطعة لا للعبوة`;
    if (l.serial && l.qty !== 1000) return `«${l.name}»: الجهاز صاحب الرقم ${l.serial.n} يُباع وحده`;
    if (list.length * 1000 > l.qty) return `«${l.name}»: الأرقام أكثر من الكمية`;
    for (const u of list) {
      for (const n of [u.n, u.n2]) {
        if (!n) continue;
        if (seen.has(n) && seen.get(n) !== u) return `الرقم ${n} مكرر في الفاتورة`;
        seen.set(n, u);
      }
    }
  }
  return null;
}

/** عنصر الجهاز في السلة: سعره الخاص إن حُدد، وتكلفته هو لا متوسط الموديل. unit من foldUnit أو { serial }. */
export function serialLine(line, unit, { months = 0 } = {}) {
  const priced = unit.price > 0 && unit.price !== line.unit_price;
  const cost = unit.cost > 0 && unit.cost !== line.unit_cost ? { unit_cost: unit.cost, cost_milli: null } : {};
  return {
    ...line, ...cost, qty: 1000,
    ...(priced ? { unit_price: unit.price, prices: null, wholesale: false } : {}),
    key: `${line.product_id}:sn:${unit.serial}${priced ? ':custom' : ''}`,
    serial: { n: unit.serial, ...(unit.serial2 ? { n2: unit.serial2 } : {}), ...(months > 0 ? { m: months } : {}) },
  };
}

// ---------- حال الجهاز من سطوره ----------
// opening: رقم سُجّل لبضاعة موجودة. info: تعديل سعره أو تكلفته أو ملاحظته أو رقمه الثاني. sale_void وpurchase_void: إلغاء الفاتورة.
export const ENTRY_TYPES = ['opening', 'purchase', 'sale', 'sale_return', 'sale_void', 'purchase_return', 'purchase_void', 'damage', 'remove', 'info'];
const RANK = { opening: 0, purchase: 0, info: 1, sale_void: 2, purchase_void: 2, sale_return: 2, sale: 3, purchase_return: 3, damage: 3, remove: 3 };
const byTime = (a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : RANK[a.type] - RANK[b.type] || (a.id < b.id ? -1 : 1));

export const unitKey = (e) => `${e.product_id}:${e.serial}`;

/**
 * جهاز واحد من سطوره (بأي ترتيب):
 *   status 'in' في المحل | 'sold' عند زبون | 'gone' خرج (تالف، مرتجع للتاجر، أُزيل، أُلغي شراؤه: reason)
 *   sales   البيوع القائمة (سطور sale)؛ أكثر من واحد = بِيع مرتين (conflict)
 *   buy     آخر دخول له (opening أو purchase)، cost/price/note/serial2 آخر ما كُتب لكل منها
 */
export function foldUnit(entries) {
  const list = [...entries].sort(byTime);
  const voidedSales = new Set(), voidedBuys = new Set();
  for (const e of list) { if (e.type === 'sale_void') voidedSales.add(e.ref_id); if (e.type === 'purchase_void') voidedBuys.add(e.ref_id); }
  const u = { product_id: list[0].product_id, serial: list[0].serial, serial2: null, cost: null, price: null, note: null, status: 'gone', reason: null, sales: [], buy: null, at: null, entries: list };
  for (const e of list) {
    if (e.serial2) u.serial2 = e.serial2;
    if (e.note && (e.type === 'info' || e.type === 'opening' || e.type === 'purchase')) u.note = e.note;
    if (e.type === 'info') {
      if (e.note === '') u.note = null;
      if (Number.isSafeInteger(e.cost)) u.cost = e.cost;
      if (Number.isSafeInteger(e.price)) u.price = e.price;
      continue;
    }
    if ((e.type === 'sale' && voidedSales.has(e.invoice_id)) || (e.type === 'purchase' && voidedBuys.has(e.invoice_id))) continue;
    if (e.type === 'sale_void') continue;
    if (e.type === 'purchase_void') { if (!u.buy) { u.reason = 'purchase_void'; u.at = e.created_at; } continue; }
    u.at = e.created_at;
    if (e.type === 'opening' || e.type === 'purchase') {
      // دخل من جديد (شراؤه من زبون مثلًا): البيع السابق تاريخ لا بيع قائم
      if (u.status !== 'in') { u.cost = null; u.price = null; }
      u.sales = []; u.buy = e; u.status = 'in'; u.reason = null;
      if (Number.isSafeInteger(e.cost)) u.cost = e.cost;
      if (Number.isSafeInteger(e.price)) u.price = e.price;
    } else if (e.type === 'sale') {
      u.sales.push(e); u.status = 'sold'; u.reason = null;
    } else if (e.type === 'sale_return') {
      u.sales = u.sales.filter((s) => s.invoice_id !== e.ref_id);
      if (!u.sales.length) { u.status = 'in'; u.reason = null; }
    } else {
      if (!u.sales.length) { u.status = 'gone'; u.reason = e.type; }
    }
  }
  u.conflict = u.sales.length > 1;
  u.sale = u.sales[u.sales.length - 1] || null;
  return u;
}

/** كل الأجهزة من سطور مختلطة. */
export function foldUnits(entries) {
  const by = new Map();
  for (const e of entries) { const k = unitKey(e); if (!by.has(k)) by.set(k, []); by.get(k).push(e); }
  return [...by.values()].map(foldUnit);
}

export const GONE_TEXT = Object.freeze({ purchase_return: 'أُعيد للتاجر', purchase_void: 'أُلغيت فاتورة شرائه', damage: 'سُجّل تالفًا', remove: 'أُزيل رقمه من السجل' });

/** سطور كأنها سُجّلت، من أرقام الفواتير نفسها: لرقم لم تصل سطوره بعد (جهاز آخر، أو خادم لم يُحدَّث). linesOf(id) → سطور الفاتورة. */
export function entriesFromInvoices(invoices, linesOf) {
  const out = [];
  const TYPE = { sale: 'sale', sale_return: 'sale_return', purchase: 'purchase', purchase_return: 'purchase_return' };
  for (const i of invoices) {
    if (i.deleted || !TYPE[i.type]) continue;
    const lines = linesOf(i.id) || [];
    for (const u of invoiceSerials(i)) {
      const l = lines.find((x) => (x.position || 0) === u.position);
      if (!l || !l.product_id) continue;
      const base = { product_id: l.product_id, serial: u.n, serial2: u.n2 || null, position: u.position, created_at: i.created_at, warranty_until: u.w || null, created_by: i.created_by ?? null };
      const back = i.type === 'sale_return' || i.type === 'purchase_return';
      out.push({ ...base, id: `${i.id}:${u.n}`, type: TYPE[i.type], invoice_id: i.id, ref_id: back ? i.original_invoice_id : null, cost: i.type === 'purchase' ? l.unit_cost : null });
      if (i.status === 'void') out.push({ ...base, id: `${i.id}:${u.n}:void`, type: i.type.startsWith('purchase') ? 'purchase_void' : 'sale_void', invoice_id: i.id, ref_id: i.id });
    }
  }
  return out;
}
