// فاتورة واحدة في دفترين (نقي): فاتورة بيع التاجر تصل زبونه صاحب المحل جاهزة، فتدخل دفتره شراءً، ويعرف التاجر ما وصل فعلًا.
// doc ما يُرسل: ما على الفاتورة المطبوعة فقط، بلا تكلفة ولا ربح. answer جواب من استلم: كم وصله من كل سطر.
// ما يأتي من الخادم كتبه محل آخر: يُنظَّف بـ cleanDoc و cleanAnswer قبل أي استعمال.
import { allocate, sum } from './money.js';
import { formatMoney, CURRENCIES } from './currency.js';
import { formatQty, lineAmount, QTY_SCALE, UNITS } from './units.js';
import { unitText, supplyProgress } from './supply.js';
import { matchItem, itemKey } from './reading.js';

export const SHARE_BASE = 'https://makeflow.tech/apps/cashier/app/receive.html';
export const MAX_SHARED = 300;

const int = (v, max = 1e13) => (Number.isSafeInteger(v) && v >= 0 && v <= max ? v : null);
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u200e\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const has = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
const digits = (v) => (/^[0-9A-Za-z-]{3,40}$/.test(String(v || '')) ? String(v) : null);

// ---------- الرمز ----------
/** الرمز كما يُقرأ: ABCD-EFGH-JKMN. */
export const codeText = (code) => String(code || '').replace(/(.{4})(?=.)/g, '$1-');
/** رمز من نص مكتوب أو رابط ملصق أو رسالة واتساب كاملة. null إن لم يوجد. */
export function parseCode(raw) {
  const s = String(raw || '').toUpperCase();
  const link = s.match(/[?&]C=([0-9A-Z-]{12,14})/);
  const loose = link ? link[1] : (s.match(/(?:^|[^0-9A-Z])([2-9A-HJKMNP-TV-Z]{4}[- ]?[2-9A-HJKMNP-TV-Z]{4}[- ]?[2-9A-HJKMNP-TV-Z]{4})(?![0-9A-Z])/) || [])[1];
  const c = String(loose || '').replace(/[- ]/g, '');
  return /^[2-9A-HJKMNP-TV-Z]{12}$/.test(c) ? c : null;
}
export const shareUrl = (code, base = SHARE_BASE) => `${base}?c=${code}`;

// ---------- ما يُرسل ----------
/**
 * فاتورة بيع ← doc. products/packs: Map بالمعرّف (للباركود ووحدة القطعة). balance: ما على الزبون في دفتر التاجر بعدها.
 * سطر: { n الاسم، q الكمية، u وحدتها، f كم وحدة أساسية فيها، bu الوحدة الأساسية، b باركود ما بِيع، pb باركود القطعة، p السعر، t المجموع }
 */
export function shareDoc({ shop, invoice, lines, products = new Map(), packs = new Map(), customer = null, balance = null }) {
  return {
    v: 1, from: { name: text(shop?.name, 80), phone: text(shop?.phone, 30) || null }, to: text(customer?.name, 80) || null,
    number: text(invoice.number, 30), at: invoice.created_at, currency: invoice.currency || shop?.base_currency || 'ILS',
    subtotal: invoice.subtotal, discount: invoice.discount || 0, tax: invoice.tax || 0, total: invoice.total, paid: Math.min(invoice.paid || 0, invoice.total),
    ...(Number.isSafeInteger(balance) ? { balance } : {}),
    lines: lines.map((l) => {
      const p = products.get(l.product_id), pk = l.unit_id ? packs.get(l.unit_id) : null, f = l.unit_factor || QTY_SCALE;
      return {
        n: text(p ? p.name : l.name, 120), q: l.qty, u: text(l.unit, 30) || null, f, bu: p && has(UNITS, p.unit) ? p.unit : null,
        b: digits(f === QTY_SCALE ? p?.barcode : pk?.barcode), pb: digits(p?.barcode), p: l.unit_price, t: l.total,
      };
    }),
  };
}

/** doc من الخادم ← doc سليم، أو null إن لم يُفهم. */
export function cleanDoc(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.lines)) return null;
  const lines = raw.lines.slice(0, MAX_SHARED).map((l) => ({
    n: text(l?.n, 120) || 'صنف', q: int(l?.q, 1e10), u: text(l?.u, 30) || null, f: int(l?.f, 1e9) || QTY_SCALE, bu: has(UNITS, l?.bu) ? l.bu : null,
    b: digits(l?.b), pb: digits(l?.pb), p: int(l?.p) ?? 0, t: int(l?.t) ?? 0,
  }));
  const total = int(raw.total);
  if (!lines.length || lines.some((l) => !l.q) || total === null || Number.isNaN(Date.parse(raw.at))) return null;
  return {
    v: 1, from: { name: text(raw.from?.name, 80) || 'تاجر', phone: text(raw.from?.phone, 30) || null }, to: text(raw.to, 80) || null,
    number: text(raw.number, 30), at: new Date(raw.at).toISOString(), currency: has(CURRENCIES, raw.currency) ? raw.currency : 'ILS',
    subtotal: int(raw.subtotal) ?? total, discount: int(raw.discount) || 0, tax: int(raw.tax) || 0, total, paid: Math.min(int(raw.paid) || 0, total),
    balance: Number.isSafeInteger(raw.balance) ? raw.balance : null, lines,
  };
}

/** رسالة واتساب مع الرابط. */
export function shareText({ doc, code, base }) {
  return [`${doc.from.name}: فاتورة ${doc.number}`, `المجموع ${formatMoney(doc.total, doc.currency)}${doc.total > doc.paid ? `، الباقي عليك منها ${formatMoney(doc.total - doc.paid, doc.currency)}` : ' (مدفوعة)'}`,
    '', 'افتح الرابط وأكّد ما وصلك من البضاعة:', shareUrl(code, base), '',
    'عندك دفترة كاشير؟ من «فواتير التجار» الصق الرابط أو اكتب الرمز فتدخل دفترك وحدها:', codeText(code)].join('\n');
}

/** ما يُدفع فعلًا في كل سطر: خصم الفاتورة وضريبتها موزّعان على السطور، فمجموعها مجموع الفاتورة. */
export function lineNets(doc) {
  const weights = doc.lines.map((l) => l.t);
  return sum(weights, (x) => x) > 0 ? allocate(doc.total, weights) : weights;
}

// ---------- عند من وصلته ----------
/** عبوة السطر على صنف المحل: كرتونته إن كانت بالعدد نفسه، وإلا عبوة لهذا السطر وحده (المخزون يزيد بالقطع). */
export function linePack(l, product) {
  if (l.f === QTY_SCALE) return null;
  if (product?.pack && product.pack.factor === l.f) return product.pack;
  return { id: null, name: unitText(l.u) || 'عبوة', factor: l.f };
}
/**
 * صنف السطر في هذا المحل: { product, pack, sure } أو null. byCode: Map(باركود → { product, pack }).
 * الباركود أولًا، ثم ما اختاره المستخدم من قبل لهذا الاسم (memory)، ثم الاسم.
 */
export function matchShared(l, { products = [], byCode = new Map(), memory = {} } = {}) {
  const own = l.b && byCode.get(l.b);
  if (own) return { product: own.product, pack: own.pack || null, sure: true };
  const piece = l.pb && byCode.get(l.pb);
  if (piece && !piece.pack) return { product: piece.product, pack: linePack(l, piece.product), sure: true };
  const m = matchItem(l.n, null, products, memory);
  return m ? { product: m.product, pack: linePack(l, m.product), sure: m.sure } : null;
}
/**
 * doc ← فاتورة شراء للمراجعة، بشكل readInvoice نفسه (domain/reading.js). تكلفة كل سطر ما يُدفع فيه فعلًا:
 * خصم الفاتورة وضريبتها موزّعان عليه، فيساوي مجموعُ الشراء مجموعَ الفاتورة.
 */
export function sharedInvoice(doc, { products = [], byCode = new Map(), memory = {}, base = 'ILS', convert = null } = {}) {
  const foreign = doc.currency !== base;
  const conv = foreign && convert ? (v) => convert(v, doc.currency) : (v) => v;
  const net = lineNets(doc);
  const lines = doc.lines.map((l, i) => {
    const total = conv(net[i]);
    return { name: l.n, qty: l.q, unit: unitText(l.u) || null, cost: Math.round((total * QTY_SCALE) / l.q), total, odd: false, share: i, src: l, match: matchShared(l, { products, byCode, memory }) };
  });
  const total = conv(doc.total);
  return { supplier: doc.from.name, number: doc.number || null, day: doc.at.slice(0, 10), currency: doc.currency, converted: foreign && !!convert, foreign, lines, sum: total, total, discount: 0, tax: 0, diff: 0 };
}

/** ما في الشراء من سطور الفاتورة المشتركة: [{ i, q }] بوحدة كل سطر. links: [{ i, product_id, unit_id, factor }]، وما لم يُربط لم يصل. */
export function receivedLines(doc, links, draftLines) {
  const by = new Map(links.map((x) => [x.i, x]));
  const got = new Map();
  // سطران للصنف نفسه: الأول يأخذ كفايته ثم الثاني
  const items = links.map((x) => ({ product_id: x.product_id, unit_id: `${x.unit_id || ''}#${x.i}`, name: '', unit: '', factor: x.factor, qty: doc.lines[x.i].q }));
  supplyProgress({ items }, draftLines).rows.forEach((r, n) => got.set(links[n].i, r.got));
  return doc.lines.map((l, i) => ({ i, q: by.has(i) ? got.get(i) || 0 : 0 }));
}

/**
 * ما يستحقه التاجر عمّا وصل، بحساب فاتورته هو: صافي كل سطر × (ما وصل ÷ ما فيها)، ومعه ما أضافه المحل من خارجها.
 * nets: صافي كل سطر بعملة المحل (sharedInvoice lines[].total). null إن غيّر المحل تكلفة سطر: الحساب حينها حسابه.
 */
export function agreedTotal(doc, links, nets, draftLines) {
  if (!links || !nets || nets.length !== doc.lines.length) return null;
  const cost = new Map(links.map((x) => [`${x.product_id}:${x.factor}`, Math.round((nets[x.i] * QTY_SCALE) / doc.lines[x.i].q)]));
  const ours = new Set(links.map((x) => x.product_id));
  let total = 0;
  for (const l of draftLines) {
    if (!ours.has(l.product_id)) total += lineAmount(l.unit_cost, l.qty);
    else if (cost.get(`${l.product_id}:${l.factor}`) !== l.unit_cost) return null;
  }
  for (const { i, q } of receivedLines(doc, links, draftLines)) total += Math.round((nets[i] * q) / doc.lines[i].q);
  return total;
}

// ---------- الجواب ----------
export function cleanAnswer(raw, doc) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.lines)) return null;
  const q = new Map(raw.lines.slice(0, MAX_SHARED).filter((x) => x && Number.isSafeInteger(x.i)).map((x) => [x.i, int(x.q, 1e10)]));
  return { by: text(raw.by, 60) || null, note: text(raw.note, 300) || null, lines: doc.lines.map((l, i) => ({ i, q: q.get(i) ?? l.q })) };
}
/** الفروق بين الفاتورة وما وصل: [{ i, kind: 'none'|'less'|'more', name, unit, want, got, value (ثمن الفرق بعد خصم الفاتورة) }]. */
export function answerDiffs(doc, answer) {
  const out = [], nets = lineNets(doc);
  for (const { i, q } of answer ? answer.lines : []) {
    const l = doc.lines[i];
    if (!l || q === l.q) continue;
    out.push({ i, kind: !q ? 'none' : q < l.q ? 'less' : 'more', name: l.n, unit: l.u, want: l.q, got: q, value: Math.round((nets[i] * Math.abs(l.q - q)) / l.q) });
  }
  return out;
}
const qtyText = (q, u) => `${formatQty(q)}${u ? ` ${unitText(u)}` : ''}`;
export const lineQtyText = (l) => qtyText(l.q, l.u);
export function diffText(d) {
  if (d.kind === 'none') return `لم يصل — في الفاتورة ${qtyText(d.want, d.unit)}`;
  return `في الفاتورة ${qtyText(d.want, d.unit)}، ووصل ${formatQty(d.got)}: ${d.kind === 'less' ? 'ناقص' : 'زيادة'} ${formatQty(Math.abs(d.want - d.got))}`;
}
/** ثمن ما نقص. */
export const missingValue = (diffs) => sum(diffs.filter((d) => d.kind !== 'more'), (d) => d.value);
const count = (n) => (n === 1 ? 'صنف' : n === 2 ? 'صنفان' : n <= 10 ? `${n} أصناف` : `${n} صنفًا`);

/** حال فاتورة وصلت: 'cancelled' ألغاها التاجر، 'entered' دخلت الدفتر، 'refused' قيل إنها لم تصل، 'new' تنتظر. row: { status, answer, invoice, doc }. */
export function inboxState(row) {
  if (row.status === 'cancelled') return 'cancelled';
  if (row.invoice) return 'entered';
  const a = row.status === 'answered' ? cleanAnswer(row.answer, row.doc) : null;
  return a && a.lines.every((l) => l.q === 0) ? 'refused' : 'new';
}

/** حال فاتورة أرسلها التاجر: { tone, text, diffs }. row: { status, answer, linked }. doc: لحساب الفروق. */
export function sentState(row, doc) {
  if (row.status === 'cancelled') return { tone: 'muted', text: 'أُلغيت', diffs: [] };
  if (row.status !== 'answered') return { tone: 'info', text: row.linked ? 'في دفتره، ولم يؤكد الاستلام بعد' : 'أُرسل الرابط، ولم يؤكد بعد', diffs: [] };
  const diffs = answerDiffs(doc, cleanAnswer(row.answer, doc));
  const less = diffs.filter((d) => d.kind !== 'more').length, more = diffs.length - less;
  if (!diffs.length) return { tone: 'ok', text: 'أكّد أنها وصلت كاملة', diffs };
  return { tone: 'warn', text: [less ? `نقص ${count(less)}` : null, more ? `زاد ${count(more)}` : null].filter(Boolean).join('، '), diffs };
}

/** رصيد المحل في دفتر التاجر ورصيده في دفتره: null إن لم يُعرف، وإلا { theirs, mine, diff, same }. قروش التقريب لا تُعدّ فرقًا. */
export function compareBalances(theirs, mine) {
  if (!Number.isSafeInteger(theirs) || !Number.isSafeInteger(mine)) return null;
  const diff = mine - theirs;
  return { theirs, mine, diff, same: Math.abs(diff) < 100 };
}

/** ما ينتظر صاحب المحل من الفواتير المشتركة (الرئيسية): وصلت ولم تُدخل، وأُرسلت ونقص منها شيء. */
export function sharedAgenda({ inbox = [], short = [] } = {}) {
  return [
    ...inbox.map((r) => ({ kind: 'arrived', key: `shared:${r.code}`, icon: 'truck', title: `فاتورة من ${r.doc.from.name}: ${formatMoney(r.doc.total, r.doc.currency)}`, sub: `${count(r.doc.lines.length)} — أدخلها دفترك بضغطة`, tone: 'info', days: null, route: `/shared?code=${r.code}` })),
    ...short.map((r) => ({ kind: 'short', key: `short:${r.invoice_id}`, icon: 'alert', title: `${r.name || 'زبون'}: ${r.text}`, sub: `من فاتورة ${r.number} — راجعها معه`, tone: 'warn', days: null, route: `/shared?sent=${r.invoice_id}` })),
  ];
}
export function shareProblem(r) {
  const x = r && r.reason;
  if (x === 'none') return 'لم نجد فاتورة بهذا الرمز — تأكد منه';
  if (x === 'own') return 'هذه فاتورة أرسلتها أنت';
  if (x === 'taken') return 'أدخلها محل آخر من قبل';
  if (x === 'cancelled') return 'ألغى التاجر هذه الفاتورة';
  if (x === 'answered') return 'أُكّد استلام هذه الفاتورة من قبل';
  if (x === 'many') return 'أرسلت فواتير كثيرة اليوم — أكمل غدًا';
  return 'لم يتم، حاول مرة أخرى';
}
export { itemKey };
