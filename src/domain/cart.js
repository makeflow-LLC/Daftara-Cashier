// منطق البيع النقي: السلة، الخصومات، الدفع المقسّم والرسوم، الباقي، الآجل، والمرتجع.
// كل المبالغ أعداد صحيحة بأصغر وحدة (أغورة)، والكميات بالألف. لا DOM ولا قاعدة بيانات.
import { divRound, percentOf, allocate, sum, assertInt, cappedReturn } from './money.js';
import { lineAmount, packToBase, QTY_SCALE } from './units.js';
import { signedQty, knownFine, fineCost, costFields, costValue, packCost, lineBaseCost } from './stock.js';
import { formatInvoiceNumber } from './numbering.js';
import { taxOn, returnTax } from './tax.js';
import { wholesaleOf } from './wholesale.js';
import { serialsOf, serialLinesProblem, lineSerials } from './serials.js';
import { expiryNotes } from './lots.js';
import { isDay } from './dues.js';

// ---------- السطور ----------
/**
 * سطر سلة من صنف (وعبوة اختيارية):
 *   factor     كم وحدة أساسية في الوحدة المباعة (بالألف): قطعة = 1000، كرتونة 24 = 24000
 *   unit_price سعر الوحدة المباعة، unit_cost تكلفتها (من متوسط التكلفة × factor) وcost_milli كسرها (stock.js)
 *   prices     { retail, wholesale } سعرا الوحدة المباعة: السلة تتحول بينهما (domain/wholesale.js)
 *   wholesale  true = السطر بسعر الجملة الآن
 * tier: 'wholesale' = فاتورة جملة: السطر بسعر جملته إن كان له سعر جملة، وإلا بسعر المفرق.
 */
export function makeLine(product, { pack = null, qty = QTY_SCALE, avgCost = null, avgFine = null, key = null, tier = 'retail' } = {}) {
  const factor = pack ? pack.factor : QTY_SCALE;
  // متوسط التكلفة صفر = غير معروف (صنف بِيع قبل تسجيل بضاعته): نأخذ تكلفة بطاقة الصنف
  const baseCost = knownFine({ avgCost, avgFine }, product);
  const unitPrice = pack
    ? (Number.isSafeInteger(pack.sell_price) ? pack.sell_price : lineAmount(product.sell_price, factor))
    : product.sell_price;
  const wholesale = wholesaleOf(product, pack);
  const useWholesale = tier === 'wholesale' && wholesale !== null;
  return {
    key: key || `${product.id}:${pack ? pack.id : ''}`,
    product_id: product.id,
    unit_id: pack ? pack.id : null,
    name: pack ? `${product.name} (${pack.name})` : product.name,
    unit: pack ? pack.name : product.unit,
    factor,
    qty,
    unit_price: useWholesale ? wholesale : unitPrice,
    ...costFields(packCost(baseCost, factor)),
    discount: 0,
    prices: { retail: unitPrice, wholesale },
    wholesale: useWholesale,
  };
}

export const CUSTOM_NAME = 'مبيعات متنوعة';

/**
 * سطر «مبلغ بلا صنف»: بيع فوري لخدمة أو شيء غير مسجّل (طباعة ورق بـ 5 شيكل) دون إضافة صنف.
 * لا صنف له فلا يمسّ المخزون. cost: تكلفة الواحدة إن كُتبت؛ صفر = غير معروفة فلا يدخل الربح (domain/costing.js). key فريد: كل مبلغ سطر مستقل.
 * qty (بالألف) لسطر الفاتورة اليدوية: «3 × 12» — amount سعر الواحدة.
 */
export function makeCustomLine({ name = '', amount, key, qty = QTY_SCALE, cost = 0 }) {
  assertInt(amount, 'amount');
  assertInt(cost, 'cost');
  assertInt(qty, 'qty');
  if (amount <= 0) throw new RangeError('amount must be > 0');
  if (qty <= 0) throw new RangeError('qty must be > 0');
  if (cost < 0) throw new RangeError('cost must be >= 0');
  const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60) || CUSTOM_NAME;
  return { key: `custom:${key}`, product_id: null, unit_id: null, name: n, unit: 'piece', factor: QTY_SCALE, qty, unit_price: amount, unit_cost: cost, discount: 0 };
}

/**
 * سطر صنف يُوزن كما يكتبه تاجر الخضار: عدة أوزان (كرتونة بعد كرتونة) تُجمع في سطر واحد،
 * بسعر اليوم للكيلو وخصم بالمبلغ. weights بالألف، price و discount بأصغر وحدة للعملة.
 * السعر المغيَّر يُختم المفتاح بـ ‎:custom فلا تعيد العروض تسعيره. يرجع null إن لا وزن.
 */
export function weighedLine(line, { weights, price = line.unit_price, discount = 0, stamp = '' }) {
  const list = (weights || []).filter((w) => Number.isSafeInteger(w) && w > 0);
  const qty = sum(list, (w) => w);
  if (!qty) return null;
  assertInt(price, 'price');
  assertInt(discount, 'discount');
  if (price < 0 || discount < 0) throw new RangeError('price and discount must be >= 0');
  const custom = price !== line.unit_price && !String(line.key).endsWith(':custom');
  return {
    ...line, qty, unit_price: price,
    discount: Math.min(discount, lineAmount(price, qty)),
    key: `${line.key}${stamp === '' ? '' : `:${stamp}`}${custom ? ':custom' : ''}`,
  };
}

/** كسور المبلغ (الأغورات فوق الشيكل الصحيح): 101.70 ← 70. التاجر يتركها للزبون بضغطة. */
export function fractionOf(amount, minorDigits = 2) {
  const one = 10 ** minorDigits;
  return amount > 0 ? amount % one : 0;
}

/** إجمالي السطر بعد خصمه (لا يقل عن صفر). */
export function lineTotal(l) {
  return Math.max(0, lineAmount(l.unit_price, l.qty) - (l.discount || 0));
}

export function lineCost(l) {
  return costValue(l.qty, fineCost(l.unit_cost, l.cost_milli));
}

/** يضيف سطرًا أو يزيد كمية سطر مطابق (نفس الصنف والعبوة والسعر). يرجع قائمة جديدة. */
export function addLine(lines, line) {
  // سطر بملاحظة («بلا سكر») يبقى وحده: الحبة التالية بلا ملاحظة سطر آخر
  const i = lines.findIndex((l) => l.key === line.key && l.unit_price === line.unit_price && !l.discount && !l.note);
  if (i < 0) return [...lines, line];
  const next = lines.slice();
  next[i] = { ...next[i], qty: next[i].qty + line.qty };
  return next;
}

// ---------- الإجماليات ----------
/**
 * discount: { type: 'amount'|'percent', value } — percent بنقاط الأساس (1000 = 10%).
 * tax: إعداد الضريبة { rate, inclusive } أو null — الشاملة جزء من الإجمالي، والمضافة تُزاد عليه. ولا تدخل الربح.
 * يرجع { subtotal, discount, tax, total, cost, profit, count }.
 */
export function cartTotals(lines, discount = null, fees = 0, tax = null) {
  const subtotal = sum(lines, lineTotal);
  let d = 0;
  if (discount && discount.value > 0) {
    d = discount.type === 'percent' ? percentOf(subtotal, Math.min(discount.value, 10000)) : discount.value;
  }
  d = Math.min(Math.max(0, d), subtotal);
  const t = tax ? taxOn(subtotal - d, tax.rate, tax.inclusive !== false) : { tax: 0, gross: subtotal - d };
  const total = t.gross;
  const cost = sum(lines, lineCost);
  return { subtotal, discount: d, tax: t.tax, total, cost, profit: total - t.tax - cost - fees, count: lines.length };
}

// ---------- الدفع ----------
/**
 * دفعة: { method_id, kind: 'cash'|'transfer'|'credit', amount (بالعملة الأساسية), fee_bp,
 *         currency, amount_currency, rate }
 * cash قد يزيد عن المطلوب (الباقي يُرد للزبون).
 */
export function paymentSummary(total, payments) {
  const paid = sum(payments, (p) => p.amount);
  const fees = sum(payments, (p) => (p.kind === 'transfer' ? percentOf(p.amount, p.fee_bp || 0) : 0));
  const credit = sum(payments.filter((p) => p.kind === 'credit'), (p) => p.amount);
  const cash = sum(payments.filter((p) => p.kind === 'cash'), (p) => p.amount);
  const over = paid - total;
  const change = over > 0 ? Math.min(over, cash) : 0;
  return { paid, fees, credit, cash, change, remaining: Math.max(0, total - paid), overpaidNonCash: over > cash ? over - cash : 0 };
}

/** يرجع رسالة خطأ بالعربية أو null إن كان الدفع صالحًا. */
export function validatePayment(total, payments, customerId) {
  if (!payments.length) return 'اختر طريقة الدفع';
  for (const p of payments) {
    if (!Number.isSafeInteger(p.amount) || p.amount <= 0) return 'مبلغ الدفع غير صحيح';
  }
  const s = paymentSummary(total, payments);
  if (s.remaining > 0) return 'المبلغ المدفوع أقل من الإجمالي';
  if (s.overpaidNonCash > 0) return 'المدفوع بالتحويل أو الآجل أكثر من المطلوب';
  if (s.credit > 0 && !customerId) return 'اختر الزبون للبيع بالآجل';
  return null;
}

/** اسم يُكتب على فاتورة زبون عابر (بلا حساب): نص قصير نظيف أو null. */
export function cleanNote(v) {
  const n = String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  return n || null;
}

/**
 * جوال الزبون وعنوانه على فاتورة البيع (اختياريان): لفاتورة التوصيل يأخذها المندوب بدل ورقة ثانية.
 * يُكتبان على الفاتورة نفسها ولا يغيّران بطاقة الزبون. يرجع { phone, address } (كلٌّ نص أو null).
 * الجوال: أرقام (العربية والفارسية تصير لاتينية) و+ في أوله ومسافات وشرطات، حتى 20 خانة.
 */
export function cleanContact(c) {
  const digits = (s) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
  const raw = digits(String(c?.phone ?? '')).replace(/[^\d+\- ]/g, '').replace(/(?!^)\+/g, '').replace(/\s+/g, ' ').trim().slice(0, 20).trim();
  const phone = /\d/.test(raw) ? raw : null;
  const address = String(c?.address ?? '').trim().replace(/\s+/g, ' ').slice(0, 120).trim() || null;
  return { phone, address };
}

// ---------- الملاحظات: على الفاتورة كلها، وعلى كل صنف فيها ----------
export const MEMO_MAX = 200;
export const LINE_NOTE_MAX = 100;
const tidy = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max).trim() || null;
export const cleanMemo = (v) => tidy(v, MEMO_MAX);
export const cleanLineNote = (v) => tidy(v, LINE_NOTE_MAX);
/**
 * ما يُحفظ في invoices.notes: { memo?, lines?: { موضع السطر: ملاحظته }, serials?: { موضع السطر: [أجهزته] }, due?: موعد السداد,
 * bal?: ما دُفع منها من رصيد الزبون عندنا, coupon?: رمز قسيمة الخصم } أو null.
 * at: وقت البيع، يُحسب منه انتهاء ضمان الجهاز (domain/serials.js).
 */
export function buildNotes(memo, lines, at = null, due = null, fromBalance = 0, coupon = null) {
  const m = cleanMemo(memo);
  const by = {};
  lines.forEach((l, i) => { const n = cleanLineNote(l.note); if (n) by[i] = n; });
  const has = Object.keys(by).length > 0;
  const serials = serialsOf(lines, at);
  const expiry = expiryNotes(lines); // فاتورة شراء: تاريخ انتهاء ما وصل
  return m || has || serials || expiry || due || fromBalance > 0 || coupon ? { ...(m ? { memo: m } : {}), ...(has ? { lines: by } : {}), ...(serials ? { serials } : {}), ...(expiry ? { expiry } : {}), ...(due ? { due } : {}), ...(fromBalance > 0 ? { bal: fromBalance } : {}), ...(coupon ? { coupon } : {}) } : null;
}
export const invoiceMemo = (invoice) => cleanMemo(invoice?.notes?.memo);
/** ملاحظة سطر محفوظ من فاتورته، أو null. */
export const lineNote = (invoice, line) => cleanLineNote(invoice?.notes?.lines?.[line.position || 0]);

// ---------- فاتورة قديمة (تُدخل الآن بتاريخها) ----------
export const BACKDATE_MIN = '2000-01-01';

/**
 * وقت الفاتورة القديمة: اليوم المختار (YYYY-MM-DD بتوقيت الجهاز) مع ساعة الإدخال الآن، فتبقى فواتير اليوم الواحد
 * بترتيب إدخالها. يرجع { at } (ISO) أو { error }. اليوم أو ما بعده ليس قديمًا.
 */
export function backdateAt(day, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || '').trim());
  if (!m) return { error: 'اختر تاريخ الفاتورة' };
  const d = new Date(+m[1], +m[2] - 1, +m[3], now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
  if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return { error: 'التاريخ غير صحيح' };
  if (String(day) < BACKDATE_MIN) return { error: 'التاريخ قديم جدًا' };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d >= today) return { error: 'تاريخ الفاتورة القديمة قبل اليوم — فاتورة اليوم تُحفظ بلا تاريخ' };
  return { at: d.toISOString() };
}

// ---------- بناء الفاتورة ----------
/**
 * يحوّل السلة والدفع إلى سجلات جاهزة للحفظ في معاملة واحدة (نقي: المعرّفات والوقت من الخارج).
 * env: { newId, now, prefix, seq, currency, cashSessionId, deviceId, userId }
 * env.branchId: من أين خرجت البضاعة — مخزن أو سيارة مندوب، وبدونه المحل.
 * env.at: فاتورة قديمة تُدخل الآن بتاريخها (backdateProblem) — كل سجلاتها بهذا التاريخ، فلا تدخل درج اليوم
 * ولا تقاريره، ولا حركات مخزون لها (البضاعة خرجت قبل جرد المحل في التطبيق).
 */
export function buildSale({ lines, discount = null, payments, customerId = null, note = null, memo = null, tax = null, contact = null, due = null, fromBalance = 0, coupon = null }, env) {
  // env.replaces: فاتورة تُعدَّل — الجديدة تأخذ رقمها وتاريخها وتشير إليها (الأصلية تُلغى في المعاملة نفسها)
  const replaces = env.replaces || null;
  const at = env.at || null;
  const stamp = at || env.now;
  if (!lines.length) throw new Error('السلة فارغة');
  for (const l of lines) {
    assertInt(l.qty, 'qty'); assertInt(l.unit_price, 'unit_price'); assertInt(l.discount || 0, 'discount');
    if (l.qty <= 0 || l.unit_price < 0 || (l.discount || 0) < 0) throw new Error(`سطر «${l.name}» غير صحيح`);
  }
  const twice = serialLinesProblem(lines);
  if (twice) throw new Error(twice);
  if (discount && discount.value) assertInt(discount.value, 'discount');
  const pre = cartTotals(lines, discount, 0, tax);
  const err = validatePayment(pre.total, payments, customerId);
  if (err) throw new Error(err);
  const pay = paymentSummary(pre.total, payments);
  const totals = cartTotals(lines, discount, pay.fees, tax);
  const invoiceId = env.newId();
  const invoice = {
    id: invoiceId,
    number: replaces ? replaces.number : formatInvoiceNumber(env.prefix, 'sale', env.seq),
    seq: replaces ? replaces.seq : env.seq,
    type: 'sale',
    status: 'final',
    customer_id: customerId,
    original_invoice_id: replaces ? replaces.id : null,
    currency: env.currency || 'ILS',
    subtotal: totals.subtotal,
    discount: totals.discount,
    total: totals.total,
    tax: totals.tax,
    cost_total: totals.cost,
    fee_total: pay.fees,
    paid: totals.total - pay.credit,
    note: cleanNote(note),
    contact_phone: cleanContact(contact).phone,
    contact_address: cleanContact(contact).address,
    // موعد السداد (domain/terms.js) لما بقي على الحساب فقط: فاتورة دُفعت كلها لا موعد لها
    notes: buildNotes(memo, lines, replaces ? replaces.created_at : stamp, pay.credit > 0 && isDay(due) ? due : null, Math.min(fromBalance || 0, pay.credit), totals.discount > 0 ? coupon : null),
    device_id: env.deviceId ?? null,
    ...(env.branchId ? { branch_id: env.branchId } : {}),
    created_at: replaces ? replaces.created_at : stamp,
    // المعدَّلة تبقى باسم من باعها (تقرير «حسب الموظف»)؛ من عدّلها مكتوب في سجل العمليات
    ...(replaces ? { created_by: replaces.created_by ?? null } : {}),
  };
  const invoiceLines = lines.map((l, position) => ({
    id: env.newId(), invoice_id: invoiceId, position, product_id: l.product_id, unit_id: l.unit_id, name: l.name, unit: l.unit,
    unit_factor: l.factor, qty: l.qty, unit_price: l.unit_price, discount: l.discount || 0, total: lineTotal(l), unit_cost: l.unit_cost, cost_milli: l.cost_milli ?? null,
    created_at: stamp,
  }));
  // الباقي يُخصم من النقد: المحفوظ هو ما دخل الدرج فعلًا
  let changeLeft = pay.change;
  const notices = []; // إشعار التحويل المعروض مع الدفعة (domain/transfers.js): يُحفظ في سجل العمليات لا في الدفعة
  const paymentRows = payments.map((p) => {
    let amount = p.amount;
    if (p.kind === 'cash' && changeLeft > 0) {
      const take = Math.min(changeLeft, amount);
      amount -= take;
      changeLeft -= take;
    }
    const id = env.newId();
    if (p.notice && p.kind === 'transfer') notices.push({ id, notice: p.notice });
    return {
      id, invoice_id: invoiceId, customer_id: p.kind === 'credit' ? customerId : null,
      cash_session_id: p.kind === 'cash' && !at ? env.cashSessionId ?? null : null,
      direction: 'in', method_id: p.method_id ?? null, method_kind: p.kind, amount,
      fee: p.kind === 'transfer' ? percentOf(p.amount, p.fee_bp || 0) : 0,
      currency: p.currency || env.currency || 'ILS', amount_currency: p.amount_currency ?? null, rate: p.rate ?? null,
      created_at: stamp,
    };
  }).filter((p) => p.amount > 0);
  // سطر بلا صنف (مبلغ فوري) لا حركة مخزون له
  const movements = at ? [] : lines.filter((l) => l.product_id).map((l) => ({
    id: env.newId(), ...(env.branchId ? { branch_id: env.branchId } : {}), product_id: l.product_id, type: 'sale', qty: signedQty('sale', packToBase(l.qty, l.factor)),
    ...lineBaseCost(l), ref_type: 'invoice', ref_id: invoiceId, created_at: env.now,
  }));
  const customerEntries = pay.credit > 0 ? [{
    id: env.newId(), customer_id: customerId, type: 'sale_credit', amount: pay.credit, invoice_id: invoiceId,
    note: invoice.number, created_at: invoice.created_at,
  }] : [];
  return { invoice, lines: invoiceLines, payments: paymentRows, notices, movements, customerEntries, change: pay.change, profit: totals.profit };
}

// ---------- المرتجع ----------
/**
 * مبلغ إرجاع qty من سطر صافيه net، تراكميًا مع ما رُجع منه: ثلاث حبات بعشرة تُرجع حبة حبة تردّ عشرة لا 9.99.
 * row: سطره من returnableLines (returned، refunded).
 */
export function lineRefund(net, line, qty, row = null) {
  const returned = row ? row.returned : 0;
  const due = returned + qty === line.qty ? net : divRound(net * (returned + qty), line.qty);
  return Math.max(0, due - (row ? row.refunded || 0 : 0));
}

/** ما بيع وما رُجع من كل سطر: [{ line, sold, returned, returnable, refunded (ما رُدّ عنه) }]. */
export function returnableLines(originalLines, previousReturnLines = []) {
  // سطر بلا صنف يُعرف باسمه وسعره
  const key = (l) => (l.product_id ? `${l.product_id}:${l.unit_id || ''}` : `custom:${l.name}:${l.unit_price}`);
  // الصنف نفسه قد يكون على سطرين (واحد بخصم وواحد بلا خصم، أو وزنان): سطر المرتجع يحمل موضع سطره الأصلي
  // (buildReturn)، فيُحسب عليه هو. ما لا يطابق موضعه (مرتجعات قديمة) يُحسب على أول سطر للصنف كما كان.
  const got = originalLines.map(() => 0);
  const money = originalLines.map(() => 0); // ما رُدّ عن السطر
  const loose = new Map(), looseMoney = new Map();
  const part = (total, n, of) => (n === of ? total : divRound((total || 0) * n, of));
  for (const r of previousReturnLines) {
    const i = originalLines.findIndex((l) => (l.position || 0) === (r.position || 0) && key(l) === key(r));
    const room = i < 0 ? 0 : Math.min(r.qty, originalLines[i].qty - got[i]);
    if (room > 0) { got[i] += room; money[i] += part(r.total || 0, room, r.qty); }
    if (r.qty - room > 0) {
      loose.set(key(r), (loose.get(key(r)) || 0) + r.qty - room);
      looseMoney.set(key(r), (looseMoney.get(key(r)) || 0) + part(r.total || 0, r.qty - room, r.qty));
    }
  }
  const out = [];
  originalLines.forEach((l, i) => {
    const k = key(l);
    const extra = Math.min(l.qty - got[i], loose.get(k) || 0);
    if (extra > 0) {
      const m = part(looseMoney.get(k), extra, loose.get(k));
      money[i] += m; looseMoney.set(k, looseMoney.get(k) - m);
      loose.set(k, loose.get(k) - extra);
    }
    const already = got[i] + extra;
    out.push({ line: l, sold: l.qty, returned: already, returnable: l.qty - already, refunded: money[i] });
  });
  return out;
}

/** صافي كل سطر بعد توزيع خصم الفاتورة عليه (بلا ضياع أغورة). */
export function netLineTotals(invoice, lines) {
  const shares = allocate(invoice.discount || 0, lines.map((l) => l.total));
  return lines.map((l, i) => l.total - shares[i]);
}

/**
 * ما بقي دينًا على الزبون من هذه الفاتورة: ما بيع آجلًا − ما خُصم من دينه في مرتجعاتها السابقة.
 * previousReturns: فواتير المرتجع السابقة لها (total − paid = ما خُصم من الدين).
 */
export function creditLeft(original, previousReturns = []) {
  const sold = Math.max(0, (original.total || 0) - (original.paid || 0));
  return Math.max(0, sold - sum(previousReturns, (r) => Math.max(0, (r.total || 0) - (r.paid || 0))));
}

/** كيف يُرد مبلغ مرتجع: { credit: يُخصم من الدين, cash: يُرد نقدًا }. auto = كما دُفعت الفاتورة: الآجل أولًا. */
export function refundSplit(total, refund, left = 0) {
  if (refund === 'credit') return { credit: total, cash: 0 };
  if (refund === 'auto') { const credit = Math.min(total, Math.max(0, left)); return { credit, cash: total - credit }; }
  return { credit: 0, cash: total };
}

/**
 * مرتجع من فاتورة: picks = [{ line, qty }] (الكمية بالألف بوحدة السطر).
 * refund: 'cash' يُرد نقدًا، 'credit' يُخصم من دين الزبون،
 *         'auto' كما دُفعت: يُخصم من دينه ما بقي آجلًا من هذه الفاتورة (env.creditLeft) والباقي يُرد نقدًا.
 */
export function buildReturn(original, originalLines, picks, refund, env) {
  const chosen = picks.filter((p) => p.qty > 0);
  if (!chosen.length) throw new Error('اختر ما يُرجع');
  if (refund === 'credit' && !original.customer_id) throw new Error('الفاتورة بلا زبون: الإرجاع نقدًا فقط');
  if (original.status === 'void') throw new Error('هذه الفاتورة ملغاة');
  const nets = netLineTotals(original, originalLines);
  const invoiceId = env.newId();
  const lines = chosen.map((p, position) => {
    const i = originalLines.indexOf(p.line);
    if (i < 0) throw new Error('سطر غير موجود في الفاتورة');
    if (p.qty > p.line.qty) throw new Error('الكمية أكبر من المباع');
    const total = lineRefund(nets[i], p.line, p.qty, (env.rows || []).find((r) => r.line === p.line));
    return {
      // position = موضع السطر الأصلي: به يُعرف أي سطر رُجع حين يتكرر الصنف في الفاتورة (returnableLines)
      id: env.newId(), invoice_id: invoiceId, position: p.line.position ?? position, product_id: p.line.product_id, unit_id: p.line.unit_id, name: p.line.name, unit: p.line.unit,
      unit_factor: p.line.unit_factor, qty: p.qty, unit_price: p.line.unit_price, discount: 0, total, unit_cost: p.line.unit_cost, cost_milli: p.line.cost_milli ?? null,
      created_at: env.now,
    };
  });
  // ضريبة الفاتورة الأصلية تعود بحصة ما رُجع: الشاملة جزء من المبلغ، والمضافة تُرد فوقه
  // المرتجعات الجزئية المتتالية لا تردّ أكثر من الفاتورة، والأخير يأخذ الباقي تمامًا (فرق القرش على آخر سطر)
  const base = (original.subtotal || 0) - (original.discount || 0);
  const raw = sum(lines, (l) => l.total);
  const net = env.prior ? cappedReturn(raw, base, env.prior.net, !!env.completes) : raw;
  if (net !== raw) lines[lines.length - 1].total = Math.max(0, lines[lines.length - 1].total + net - raw);
  const rt = returnTax(original, base, net, env.prior || {});
  const tax = rt.tax;
  const total = rt.total;
  const cost = sum(lines, lineCost);
  const split = refundSplit(total, refund, original.customer_id ? env.creditLeft || 0 : 0);
  const invoice = {
    id: invoiceId, number: formatInvoiceNumber(env.prefix, 'sale_return', env.seq), seq: env.seq, type: 'sale_return', status: 'final',
    customer_id: original.customer_id || null, original_invoice_id: original.id, currency: original.currency,
    subtotal: net, discount: 0, total, tax, cost_total: cost, fee_total: 0, paid: split.cash,
    note: `مرتجع من ${original.number}`, device_id: env.deviceId ?? null, ...(env.branchId ? { branch_id: env.branchId } : {}), created_at: env.now,
  };
  // أرقام الأجهزة المرتجعة تنتقل إلى فاتورة المرتجع
  const back = lines.filter((l) => lineSerials(original, l).length);
  if (back.length) invoice.notes = { serials: Object.fromEntries(back.map((l) => [l.position, lineSerials(original, l)])) };
  const movements = lines.filter((l) => l.product_id).map((l) => ({
    // البضاعة ترجع إلى من استلمها: سيارة المندوب، أو المحل
    id: env.newId(), ...(env.branchId ? { branch_id: env.branchId } : {}), product_id: l.product_id, type: 'sale_return', qty: signedQty('sale_return', packToBase(l.qty, l.unit_factor)),
    ...lineBaseCost(l), ref_type: 'invoice', ref_id: invoiceId, created_at: env.now,
  }));
  const payments = split.cash > 0 ? [{
    id: env.newId(), invoice_id: invoiceId, customer_id: original.customer_id || null, cash_session_id: env.cashSessionId ?? null,
    direction: 'out', method_id: env.cashMethodId ?? null, method_kind: 'cash', amount: split.cash, fee: 0, currency: original.currency, created_at: env.now,
  }] : [];
  const customerEntries = split.credit > 0 ? [{
    id: env.newId(), customer_id: original.customer_id, type: 'return_credit', amount: -split.credit, invoice_id: invoiceId,
    note: invoice.number, created_at: env.now,
  }] : [];
  return { invoice, lines, movements, payments, customerEntries, total, credit: split.credit, cash: split.cash };
}

// ---------- إلغاء الفاتورة وتعديلها ----------
// لا شيء يُمحى: الفاتورة تصير status = void (فتخرج من التقارير كأنها لم تكن)، وتُضاف حركات عكسية:
// البضاعة ترجع للمخزون، وما دُفع يخرج بطريقته نفسها، وقيد الدين يُلغى في كشف الزبون (void:<القيد>).
// التعديل = إلغاء + فاتورة جديدة بالرقم نفسه في معاملة واحدة (buildSale مع env.replaces).

/** سبب يمنع إلغاء الفاتورة أو تعديلها، أو null. returns: مرتجعاتها السابقة. */
export function voidProblem(invoice, returns = []) {
  if (!invoice || invoice.deleted) return 'الفاتورة غير موجودة';
  if (invoice.type !== 'sale') return 'الإلغاء والتعديل لفواتير البيع فقط';
  if (invoice.status === 'void') return 'هذه الفاتورة ملغاة من قبل';
  if (returns.length) return 'رُجعت بضاعة من هذه الفاتورة — أرجِع الباقي من «مرتجع وتبديل»';
  return null;
}

/**
 * الحركات العكسية لإلغاء فاتورة بيع (نقي). data: { invoice, lines, payments, entries } كما حُفظت.
 * env: { newId(معرّف السجل الأصلي), now, cashSessionId }. env.at: فاتورة أُدخلت بتاريخ قديم — العكس بتاريخها، بلا حركات مخزون ولا درج اليوم.
 * يرجع { movements, payments, customerEntries, refund: ما يُرد للزبون (نقدًا وتحويلًا), credit: ما نزل من دينه }.
 */
export function buildVoid({ invoice, lines, payments = [], entries = [] }, env) {
  const at = env.at || null;
  const stamp = at || env.now;
  const movements = at ? [] : lines.filter((l) => l.product_id).map((l) => ({
    id: env.newId(l.id), ...(invoice.branch_id ? { branch_id: invoice.branch_id } : {}), product_id: l.product_id, type: 'sale_return', qty: signedQty('sale_return', packToBase(l.qty, l.unit_factor)),
    ...lineBaseCost(l), ref_type: 'invoice', ref_id: invoice.id, note: `إلغاء ${invoice.number}`, created_at: stamp,
  }));
  const back = payments.filter((p) => p.direction === 'in' && p.amount > 0).map((p) => ({
    id: env.newId(p.id), invoice_id: invoice.id, customer_id: p.customer_id ?? null,
    cash_session_id: p.method_kind === 'cash' && !at ? env.cashSessionId ?? null : null,
    direction: 'out', method_id: p.method_id ?? null, method_kind: p.method_kind, amount: p.amount, fee: 0,
    currency: p.currency || invoice.currency, amount_currency: p.amount_currency ?? null, rate: p.rate ?? null, note: `إلغاء ${invoice.number}`, created_at: stamp,
  }));
  const customerEntries = entries.filter((e) => e.invoice_id === invoice.id && e.type === 'sale_credit' && e.amount > 0).map((e) => ({
    id: env.newId(e.id), customer_id: e.customer_id, type: e.type, amount: -e.amount, invoice_id: invoice.id,
    note: `void:${e.id}`, created_at: stamp,
  }));
  return {
    movements, payments: back, customerEntries,
    refund: sum(back.filter((p) => p.method_kind !== 'credit'), (p) => p.amount),
    credit: sum(customerEntries, (e) => -e.amount),
  };
}

/** سطور فاتورة محفوظة ← سطور سلة (لتعديل الفاتورة): بالأسعار والخصومات والتكلفة كما بيعت. */
export function cartFromInvoice(invoice, lines) {
  return {
    lines: lines.map((l, i) => ({
      // ‎:custom في آخر المفتاح: العروض لا تغيّر سعر سطر بيع من قبل (domain/offers.js)
      key: `${l.product_id ? `${l.product_id}:${l.unit_id || ''}` : 'custom'}:edit${i}:custom`,
      product_id: l.product_id, unit_id: l.unit_id, name: l.name, unit: l.unit || 'piece',
      factor: l.unit_factor || QTY_SCALE, qty: l.qty, unit_price: l.unit_price, unit_cost: l.unit_cost || 0, cost_milli: l.cost_milli ?? null, discount: l.discount || 0,
      ...(lineNote(invoice, l) ? { note: lineNote(invoice, l) } : {}),
      ...(lineSerials(invoice, l).length ? { serial: lineSerials(invoice, l)[0] } : {}),
    })),
    discount: invoice.discount > 0 ? { type: 'amount', value: invoice.discount, ...(invoice.notes?.coupon ? { coupon: invoice.notes.coupon } : {}) } : null,
    memo: invoiceMemo(invoice),
    due: isDay(invoice?.notes?.due) ? invoice.notes.due : null,
  };
}
