// دفتر الزبون (نقي): الرصيد = مجموع القيود (دين +، دفعة −، مرتجع −). كشف الحساب، رسائل واتساب،
// أرقام الجوال، وقراءة ملف نسخة «دفترة» للاستيراد.
import { sum, assertInt } from './money.js';
import { formatMoney } from './currency.js';
import { formatQty } from './units.js';

export const DEFAULT_COUNTRY_CODE = '970';

// ---------- التصحيح: القيود لا تُعدَّل ولا تُحذف (لا يضيع أثر)، بل يُضاف قيد عكسي ----------
// القيد العكسي ملاحظته «void:<رقم القيد الأصلي>». الرصيد = مجموع كل القيود كما هو دائمًا،
// والعرض يُخفي القيد العكسي ويُظهر الأصلي «ملغى». إلغاء الإلغاء (تراجع) يعيد الأصلي.
export const VOID_PREFIX = 'void:';
export const isVoidEntry = (e) => typeof e.note === 'string' && e.note.startsWith(VOID_PREFIX);

export const ENTRY_LABELS = Object.freeze({
  opening: 'رصيد سابق', sale_credit: 'بيع آجل', payment: 'دفعة', return_credit: 'مرتجع',
  adjustment: 'دين', import: 'رصيد من دفترة',
});

// ---------- الخصم على الدين: «عليه 2710، دفع 2700 وخصمت له 10» ----------
// يُحفظ قيد adjustment بمبلغ سالب (ينقص الدين ولا يدخل الصندوق) — لا نوع جديد في الخادم.
// الدين اليدوي موجب دائمًا، وقيد إلغائه ملاحظته void:… فالسالب غير العكسي خصمٌ دائمًا.
export const DISCOUNT_NOTE = 'خصم';
export const isDiscountEntry = (e) => e.type === 'adjustment' && e.amount < 0 && !e.invoice_id && !isVoidEntry(e);
/** اسم القيد في الكشف. */
export const entryLabel = (e) => (isDiscountEntry(e) ? 'خصم' : ENTRY_LABELS[e.type] || '');
/** ملاحظة القيد للعرض: «خصم» وحدها لا تُكرَّر بجانب اسم القيد. */
export const entryNote = (e) => (e.note && !(isDiscountEntry(e) && e.note === DISCOUNT_NOTE) ? e.note : null);

export function balanceOf(entries) {
  return sum(entries, (e) => e.amount);
}

/** كشف الحساب: القيود من الأقدم للأحدث مع الرصيد بعد كل قيد. */
export function statement(entries) {
  let run = 0;
  return [...entries]
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
    .map((e) => { run += assertInt(e.amount, 'amount'); return { ...e, balance: run }; });
}

/** أرقام القيود الملغاة فعلًا (قيد عكسي غير ملغى يشير إليها). */
export function cancelledIds(entries) {
  const voidsOf = new Map();
  for (const e of entries) if (isVoidEntry(e)) {
    const t = e.note.slice(VOID_PREFIX.length);
    if (!voidsOf.has(t)) voidsOf.set(t, []);
    voidsOf.get(t).push(e);
  }
  const memo = new Map();
  const cancelled = (id, depth = 0) => {
    if (memo.has(id)) return memo.get(id);
    if (depth > 50) return false;
    const r = (voidsOf.get(id) || []).some((v) => !cancelled(v.id, depth + 1));
    memo.set(id, r);
    return r;
  };
  return new Set(entries.filter((e) => cancelled(e.id)).map((e) => e.id));
}

/** القيود الفعلية: بلا القيود العكسية ولا ما ألغته. مجموعها = الرصيد نفسه. */
export function effectiveEntries(entries) {
  const gone = cancelledIds(entries);
  return entries.filter((e) => !isVoidEntry(e) && !gone.has(e.id));
}

/** كشف للعرض: الأحدث أولًا، الملغى يظهر بعلامة cancelled ولا يدخل في الرصيد الجاري. */
export function ledgerView(entries) {
  const gone = cancelledIds(entries);
  let run = 0;
  return [...entries]
    .filter((e) => !isVoidEntry(e))
    // نفس الوقت (قيد مُعدَّل حلّ مكان الأصلي): الملغى قبله، فيظهر المعدَّل فوقه
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : (gone.has(b.id) ? 1 : 0) - (gone.has(a.id) ? 1 : 0)))
    .map((e) => {
      if (gone.has(e.id)) return { ...e, cancelled: true, balance: run };
      run += assertInt(e.amount, 'amount');
      return { ...e, cancelled: false, balance: run };
    })
    .reverse();
}

/** قيد يُعدَّل من كشف الزبون؟ (قيود الفواتير تُصحَّح بالمرتجع من الفاتورة نفسها) */
export const editableEntry = (e) => !e.invoice_id && !isVoidEntry(e) && !e.cancelled;

/** عمر أقدم دين لم يُسدَّد (الدفعات تسدّد الأقدم أولًا). null إن لم يكن عليه شيء. */
export function oldestUnpaidAt(entries) {
  const rows = statement(entries);
  let credit = -sum(rows.filter((e) => e.amount < 0), (e) => e.amount);
  for (const e of rows) {
    if (e.amount <= 0) continue;
    if (credit >= e.amount) { credit -= e.amount; continue; }
    return e.created_at;
  }
  return null;
}

/** رقم واتساب دولي بلا +: 0599123456 → 970599123456. يرجع '' إن لم يصلح. */
export function normalizePhone(raw, cc = DEFAULT_COUNTRY_CODE) {
  const s = String(raw || '').trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  let intl = /^\+/.test(s);
  let d = s.replace(/\D/g, '');
  if (!d) return '';
  if (!intl && d.startsWith('00')) { d = d.slice(2); intl = true; }
  if (intl) {
    d = d.replace(/^0+/, '');
    return d.startsWith(cc) || d.length >= 10 ? d : cc + d;
  }
  if (d.startsWith(cc)) return d;
  d = d.replace(/^0+/, '');
  if (d.length < 7) return '';
  return d.length >= 11 ? d : cc + d;
}

export function whatsappLink(phone, text) {
  const p = normalizePhone(phone);
  return p ? `https://wa.me/${p}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** رسالة تذكير قصيرة ومهذبة. */
export function reminderText({ shopName, customerName, balance, currency = 'ILS' }) {
  return `مرحبًا ${customerName}،\nنذكّرك بأن رصيدك المستحق لدى ${shopName} هو ${formatMoney(balance, currency)}.\nشكرًا لك.`;
}

/** كشف حساب نصي (آخر limit قيدًا) للإرسال على واتساب. */
export function statementText({ shopName, customerName, entries, currency = 'ILS', limit = 15, formatDate = (iso) => iso.slice(0, 10) }) {
  const rows = statement(entries);
  const shown = rows.slice(-limit);
  const lines = [`كشف حساب ${customerName} — ${shopName}`];
  if (rows.length > shown.length) lines.push(`رصيد سابق: ${formatMoney(rows[rows.length - shown.length - 1].balance, currency)}`);
  for (const e of shown) {
    const sign = e.amount >= 0 ? '+' : '−';
    const note = entryNote(e);
    lines.push(`${formatDate(e.created_at)}  ${entryLabel(e)}${note ? ` (${note})` : ''}  ${sign}${formatMoney(Math.abs(e.amount), currency, { symbol: false })}`);
  }
  const bal = rows.length ? rows[rows.length - 1].balance : 0;
  lines.push(`الرصيد المستحق: ${formatMoney(bal, currency)}`);
  return lines.join('\n');
}

// ---------- كشف الحساب المفصّل (PDF وصورة ونص): فترة، رصيد سابق، وأصناف كل فاتورة ----------
export const STATEMENT_PERIODS = Object.freeze({
  open: 'منذ آخر تسديد كامل', d7: 'آخر 7 أيام', d30: 'آخر 30 يومًا', month: 'هذا الشهر', all: 'كل الحركات',
});

/**
 * بداية الفترة (ISO) أو null = من البداية. entries: القيود الفعلية. now: بالميلي ثانية (توقيت الجهاز).
 * open: بعد آخر مرة صار فيها الحساب صفرًا أو له (فيظهر الدين المفتوح كله)؛ إن لم يُسدَّد قط فمن البداية.
 */
export function periodStart(kind, entries, now) {
  const d = new Date(now);
  if (kind === 'd7' || kind === 'd30') return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (kind === 'd7' ? 6 : 29)).toISOString();
  if (kind === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).toISOString();
  if (kind === 'open') {
    const rows = statement(entries);
    let at = null;
    for (let i = 0; i < rows.length - 1; i++) if (rows[i].balance <= 0) at = rows[i + 1].created_at;
    return at;
  }
  return null;
}

/**
 * نموذج كشف الحساب المفصّل (نقي).
 * entries: القيود الفعلية (بلا الملغاة)، docs: Map(invoice_id → { invoice, lines }) لفواتير البيع الآجل والمرتجع،
 * payNames: Map(payment_id → اسم طريقة الدفع)، from: ISO أو null.
 * يرجع { opening, rows: [{ at, label, ref, note, method, amount, balance, items, paidNow }], debit, credit, closing }.
 * المبالغ أعداد صحيحة بأصغر وحدة؛ items: [{ name, qty, price, discount, total }].
 */
export function statementModel({ entries, docs = new Map(), payNames = new Map(), from = null }) {
  const all = statement(entries);
  const before = from ? all.filter((e) => e.created_at < from) : [];
  const shown = from ? all.filter((e) => e.created_at >= from) : all;
  const opening = before.length ? before[before.length - 1].balance : 0;
  const rows = shown.map((e) => {
    const doc = e.invoice_id ? docs.get(e.invoice_id) : null;
    const inv = doc && doc.invoice;
    const ref = inv && inv.number ? inv.number : null;
    const note = entryNote(e);
    const items = doc && Array.isArray(doc.lines)
      ? [...doc.lines].sort((a, b) => (a.position || 0) - (b.position || 0)).map((l) => ({ name: l.name, qty: l.qty, price: l.unit_price, discount: l.discount || 0, total: l.total }))
      : [];
    // بيع دُفع جزء منه عند الشراء: الآجل هو الباقي فقط
    const paidNow = inv && e.type === 'sale_credit' && inv.total > e.amount ? inv.total - e.amount : 0;
    return {
      at: e.created_at, type: e.type, label: entryLabel(e), ref,
      note: note && note !== ref ? note : null,
      method: e.payment_id ? payNames.get(e.payment_id) || null : null,
      amount: e.amount, balance: e.balance, items, paidNow, invoiceDiscount: inv && inv.discount ? inv.discount : 0,
    };
  });
  return {
    opening, rows,
    debit: sum(rows.filter((r) => r.amount > 0), (r) => r.amount),
    credit: -sum(rows.filter((r) => r.amount < 0), (r) => r.amount),
    closing: all.length ? all[all.length - 1].balance : 0,
  };
}

/** سطر صنف في الكشف: «بطاقة A5 · 2 × 3.00 = 6.00». */
export function itemText(it, currency = 'ILS') {
  const m = (v) => formatMoney(v, currency, { symbol: false, trim: true });
  return `${it.name} · ${formatQty(it.qty)} × ${m(it.price)}${it.discount ? ` − ${m(it.discount)}` : ''} = ${m(it.total)}`;
}

/** كشف الحساب المفصّل نصًا لواتساب: كل حركة بتاريخها، وتحت كل فاتورة أصنافها. */
export function statementDetailText({ shopName, customerName, model, currency = 'ILS', period = '', items = true, formatDate = (iso) => iso.slice(0, 10) }) {
  const m = (v) => formatMoney(v, currency, { trim: true });
  const out = [`*${shopName} — كشف حساب*`, '', `الزبون: ${customerName}`];
  if (period) out.push(`الفترة: ${period}`);
  out.push('');
  if (model.opening) out.push(`رصيد سابق: ${m(model.opening)}`);
  for (const r of model.rows) {
    const sign = r.amount >= 0 ? '+' : '−';
    const what = [r.label, r.ref ? `(${r.ref})` : '', r.method ? `· ${r.method}` : '', r.note ? `· ${r.note}` : ''].filter(Boolean).join(' ');
    out.push(`• ${formatDate(r.at)} — ${what} — ${sign}${m(Math.abs(r.amount))}`);
    if (items) {
      for (const it of r.items) out.push(`    ${itemText(it, currency)}`);
      if (r.invoiceDiscount) out.push(`    خصم الفاتورة: −${m(r.invoiceDiscount)}`);
      if (r.paidNow) out.push(`    دُفع عند الشراء: ${m(r.paidNow)}`);
    }
  }
  if (!model.rows.length) out.push('لا حركات في هذه الفترة');
  out.push('', model.closing >= 0 ? `*الرصيد المستحق: ${m(model.closing)}*` : `*له عندنا: ${m(-model.closing)}*`);
  return out.join('\n');
}

// ---------- دفتر التاجر (ما على المحل لتجار الجملة والموردين): نفس القيود بإشارة معكوسة المعنى ----------
// amount موجب = يزيد ما عليك للتاجر (بضاعة بالدين، رصيد سابق)، سالب = ينقصه (دفعة له، مرتجع).
export const SUPPLIER_ENTRY_LABELS = Object.freeze({
  opening: 'رصيد سابق', purchase: 'فاتورة شراء', payment: 'دفعة له', return: 'مرتجع له', adjustment: 'بضاعة بالدين',
});

/** كشف حسابك عند التاجر نصًا (آخر limit قيدًا) لترسله له على واتساب وتطابقا الحساب. */
export function supplierStatementText({ shopName, supplierName, entries, currency = 'ILS', limit = 15, formatDate = (iso) => iso.slice(0, 10) }) {
  const rows = statement(entries);
  const shown = rows.slice(-limit);
  const lines = [`مرحبًا ${supplierName}،`, `كشف حساب ${shopName} عندك حسب دفاتري:`];
  if (rows.length > shown.length) lines.push(`رصيد سابق: ${formatMoney(rows[rows.length - shown.length - 1].balance, currency)}`);
  for (const e of shown) {
    const sign = e.amount >= 0 ? '+' : '−';
    lines.push(`${formatDate(e.created_at)}  ${SUPPLIER_ENTRY_LABELS[e.type] || ''}${e.note ? ` (${e.note})` : ''}  ${sign}${formatMoney(Math.abs(e.amount), currency, { symbol: false })}`);
  }
  const bal = rows.length ? rows[rows.length - 1].balance : 0;
  lines.push(bal >= 0 ? `الباقي لك عندي: ${formatMoney(bal, currency)}` : `لي عندك: ${formatMoney(-bal, currency)}`);
  lines.push('إن كان عندك رقم مختلف أخبرني لنطابق الحساب.');
  return lines.join('\n');
}

/**
 * يقرأ ملف نسخة «دفترة» (daftara-backup-*.json): الزبائن وأرصدتهم (ديون − دفعات).
 * مبالغ دفترة بالشيكل كأرقام عشرية؛ نحوّلها إلى أغورات صحيحة. يرمي خطأ بالعربية إن لم يكن الملف ملف دفترة.
 */
export function parseDaftaraBackup(data) {
  if (!data || typeof data !== 'object' || data.app !== 'daftara' || !Array.isArray(data.customers) || !Array.isArray(data.transactions)) {
    throw new Error('هذا ليس ملف نسخة من دفترة');
  }
  const toMinor = (v) => Math.round(Number(v) * 100);
  const bal = new Map();
  const keyOf = (t) => t.customerUid || `id:${t.customerId}`;
  for (const t of data.transactions) {
    if (t.deleted || !Number.isFinite(Number(t.amount))) continue;
    const m = toMinor(t.amount);
    bal.set(keyOf(t), (bal.get(keyOf(t)) || 0) + (t.type === 'payment' ? -m : m));
  }
  const out = [];
  for (const c of data.customers) {
    if (c.deleted || !c.name || !String(c.name).trim()) continue;
    const balance = (bal.get(c.uid) || 0) + (bal.get(`id:${c.id}`) || 0);
    out.push({ ref: c.uid || `id:${c.id}`, name: String(c.name).trim(), phone: c.phone ? String(c.phone).trim() : null, note: c.note ? String(c.note).trim() : null, balance });
  }
  return out;
}
