// تواريخ الصلاحية بالدفعات (نقي): علبة وصلت الشهر الماضي وأخرى وصلت اليوم — صنف واحد وتاريخان.
// التاريخ يُكتب على حركة دخول البضاعة (movements.expiry_date)، وما بقي من كل تاريخ يُحسب من الحركات نفسها،
// فيتطابق على كل الأجهزة بلا جدول جديد. البيع لا يسأل عن التاريخ: نفترض أن الأقرب انتهاءً يخرج أولًا (كما يُرتَّب الرف)،
// وإن خرج غيره يصحّحه صاحب المحل بضغطة (ref_type = expiry: كمية تنتقل من تاريخ إلى آخر).
import { byTime, REVALUE_NOTE } from './stock.js';
import { isLinkMovement } from './link.js';
import { EXPIRY_WARNING_DAYS } from './features.js';

/** ref_type لتصحيح التاريخ: خروج من تاريخ ودخول إلى آخر بالتكلفة نفسها. وعلى التالف: من البضاعة التي بلا تاريخ. */
export const EXPIRY_REF = 'expiry';

const localDay = (iso) => { const d = new Date(iso); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
/** تاريخ مكتوب صحيح 'YYYY-MM-DD' أو null. */
export function cleanDay(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw || '').trim());
  if (!m || +m[1] < 2000 || +m[1] > 2100) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? m[0] : null;
}

/**
 * من أي تاريخ تخرج الكمية؟ lots: [{ date (أو null), qty, at }]. الترتيب:
 *   بضاعة بلا تاريخ وصلت قبل أقرب دفعة مؤرخة، ثم الأقرب انتهاءً ممّا لم ينتهِ، ثم ما بلا تاريخ، ثم المنتهي.
 * first: 'expired' (تالف وجرد: المنتهي هو ما رُمي غالبًا) | 'undated' (نقل: ما له تاريخ يُنقل بتاريخه).
 * يرجع [{ date, qty }] ومجموعها ≤ qty.
 */
export function pickLots(lots, qty, { day, first = null } = {}) {
  const live = lots.filter((l) => l.qty > 0);
  const dated = live.filter((l) => l.date).sort((a, b) => (a.date < b.date ? -1 : 1));
  const fresh = dated.filter((l) => l.date >= day), old = dated.filter((l) => l.date < day);
  const none = live.filter((l) => !l.date);
  const early = first === 'undated' || (none[0] && (!fresh.length || (none[0].at || '') <= (fresh[0].at || '')));
  const order = [...(first === 'expired' ? old : []), ...(early ? none : []), ...fresh, ...(early ? [] : none), ...(first === 'expired' ? [] : old)];
  const out = [];
  let left = qty;
  for (const l of order) {
    if (left <= 0) break;
    const take = Math.min(left, l.qty);
    out.push({ date: l.date || null, qty: take });
    left -= take;
  }
  return out;
}

/** ما بقي من كل تاريخ لصنف واحد في مكان واحد (المحل أو مخزن): [{ date|null, qty, at }] — المؤرخ بالأقرب ثم ما بلا تاريخ. */
export function foldLots(movements) {
  const lots = new Map(); // تاريخ أو '' → { date, qty, at }
  let over = 0;           // بِيع أكثر من المسجّل: يُسدّ من أول دخول
  let last = '';          // آخر دفعة بِيع منها: المرتجع يعود إليها
  let link = null;        // «تحويل كرتونة إلى حبات»: الدفعات نفسها بعدد الحبات
  const add = (date, qty, at) => {
    const l = lots.get(date || '');
    if (l && l.qty > 0) l.qty += qty; else lots.set(date || '', { date: date || null, qty, at });
  };
  for (const m of [...movements].sort(byTime)) {
    if (m.note === REVALUE_NOTE && m.type === 'adjustment') continue; // خروج ودخول بالكمية نفسها لتغيير التكلفة
    let q = m.qty;
    const d = m.expiry_date || null;
    if (q > 0) {
      const pay = Math.min(over, q);
      over -= pay; q -= pay;
      if (!q) continue;
      if (link && isLinkMovement(m) && !d) {
        const by = m.qty / link.total;
        for (const l of link.lots) add(l.date, Math.round(l.qty * by), l.at);
        link = null;
      } else add(d || (m.type === 'sale_return' ? last : ''), q, m.created_at);
      continue;
    }
    let need = -q;
    const all = [...lots.values()].filter((l) => l.qty > 0);
    const total = all.reduce((a, l) => a + l.qty, 0);
    if (isLinkMovement(m) && total > 0 && need === total) link = { total, lots: all.map((l) => ({ ...l })) };
    const take = (key, n) => { const l = lots.get(key); const x = Math.min(l ? l.qty : 0, n); if (x > 0) { l.qty -= x; need -= x; } };
    if (d) take(d, need); else if (m.ref_type === EXPIRY_REF) take('', need);
    if (need > 0) {
      const first = m.type === 'damage' || m.type === 'adjustment' ? 'expired' : m.type === 'transfer_out' ? 'undated' : null;
      for (const p of pickLots([...lots.values()], need, { day: localDay(m.created_at), first })) {
        take(p.date || '', p.qty);
        if (m.type === 'sale') last = p.date || '';
      }
    }
    over += need;
  }
  return sortLots([...lots.values()].filter((l) => l.qty > 0));
}

export const sortLots = (lots) => [...lots].sort((a, b) => (!a.date ? 1 : !b.date ? -1 : a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

/** حركات أصناف ← Map(product_id → Map(branch_id أو '' → دفعات)). */
export function lotsByPlace(movements) {
  const by = new Map();
  for (const m of movements) {
    if (!by.has(m.product_id)) by.set(m.product_id, new Map());
    const places = by.get(m.product_id), k = m.branch_id || '';
    if (!places.has(k)) places.set(k, []);
    places.get(k).push(m);
  }
  for (const places of by.values()) for (const [k, ms] of places) places.set(k, foldLots(ms));
  return by;
}

export const daysTo = (date, today) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
/** «انتهى منذ 3 أيام» / «ينتهي اليوم» / «ينتهي بعد 12 يومًا». */
export function expiryText(days) {
  const n = Math.abs(days);
  const t = n === 1 ? 'يوم' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يومًا`;
  return days < 0 ? `انتهى منذ ${t}` : days === 0 ? 'ينتهي اليوم' : days === 1 ? 'ينتهي غدًا' : `ينتهي بعد ${t}`;
}
export const dayText = (d) => String(d || '').split('-').reverse().join('/');

/**
 * كل ما له تاريخ وفيه كمية: [{ p, branch_id, date, qty, days, undated }]، الأقرب أولًا.
 * products: [{ id, expiry_date… }]، lots: من lotsByPlace، qty: [{ product_id, branch_id|null, qty }] لمن لا دفعات له.
 * البضاعة التي بلا تاريخ دفعة تأخذ التاريخ المكتوب في بطاقة الصنف (undated = true).
 */
export function expiryRows(products, { lots = new Map(), qty = [], today }) {
  const out = [];
  const prod = new Map(products.map((p) => [p.id, p]));
  const push = (p, branch, date, q, undated) => { if (date && q > 0) out.push({ p, branch_id: branch || null, date, qty: q, days: daysTo(date, today), undated }); };
  for (const [pid, places] of lots) { const p = prod.get(pid); if (p) for (const [branch, list] of places) for (const l of list) push(p, branch, l.date || p.expiry_date, l.qty, !l.date); }
  for (const s of qty) { const p = prod.get(s.product_id); if (p && p.expiry_date && !lots.has(p.id)) push(p, s.branch_id, p.expiry_date, s.qty, true); }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.p.name.localeCompare(b.p.name, 'ar')));
}

/** ما ينتهي قريبًا (أو انتهى) من صفوف expiryRows. */
export const expiringSoon = (rows, days = EXPIRY_WARNING_DAYS) => rows.filter((r) => r.days <= days);

/** لكل صنف: أقرب تاريخ فيه كمية، وكم منه في المحل انتهى وكم لم ينتهِ: Map(product_id → { date, expired, date_expired, rest }). */
export function expirySummary(rows, stock = new Map()) {
  const out = new Map();
  for (const r of rows) {
    const x = out.get(r.p.id) || { date: r.date, soon: 0, expired: 0, expired_date: null, rest: 0 };
    if (r.days <= EXPIRY_WARNING_DAYS) x.soon += r.qty;
    if (r.days < 0 && !r.branch_id) { x.expired += r.qty; x.expired_date = r.date; }
    out.set(r.p.id, x);
  }
  for (const [pid, x] of out) x.rest = Math.max(0, (stock.get(pid) || 0) - x.expired);
  return out;
}

// ---------- على الفاتورة ----------
/** سطور شراء عليها expiry ← { موضع السطر: 'YYYY-MM-DD' } أو null (تُحفظ في invoice.notes.expiry). */
export function expiryNotes(lines) {
  const out = {};
  lines.forEach((l, i) => { const d = cleanDay(l.expiry); if (d) out[i] = d; });
  return Object.keys(out).length ? out : null;
}
/** تاريخ انتهاء سطر محفوظ من فاتورته، أو null. */
export const lineExpiry = (invoice, line) => cleanDay(invoice?.notes?.expiry?.[line.position || 0]);
