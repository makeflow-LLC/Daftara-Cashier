// منطق المخزون النقي: فاتورة الشراء، التنبيهات (نفد، منخفض، ينتهي قريبًا، راكد)، الجرد، ورسالة طلب البضاعة.
import { sum, divRound, assertInt, cappedReturn, allocate } from './money.js';
import { lineAmount, packToBase, QTY_SCALE } from './units.js';
import { signedQty, stockLevel, stockValue, stockCost, fineCost, costFields, knownCostFields, costValue, packCost, lineBaseCost, COST_SCALE, PURCHASE_VOID } from './stock.js';
import { formatInvoiceNumber } from './numbering.js';
import { returnableLines, lineRefund, buildNotes } from './cart.js';
import { serialLinesProblem, lineSerials } from './serials.js';
import { cleanDay, lineExpiry } from './lots.js';
import { isModel } from './variants.js';
import { DEFAULT_LOW_STOCK_THRESHOLD, EXPIRY_WARNING_DAYS, DEAD_STOCK_DAYS } from './features.js';
import { netOfTax, taxShare, taxOn } from './tax.js';

const DAY = 86400000;

// ---------- الشراء ----------
/** مفتاح سطر الشراء: الصنف نفسه بتاريخي انتهاء سطران. */
/** x24000: عبوة من فاتورة التاجر ليست من عبوات الصنف (بلا unit_id) — سطر غير سطر القطعة. */
export const purchaseKey = (l) => `${l.product_id}:${l.unit_id || (l.factor && l.factor !== QTY_SCALE ? `x${l.factor}` : '')}${l.expiry ? `:exp:${l.expiry}` : ''}`;

/** سطر شراء: الكمية بوحدة الشراء (قطعة أو كرتونة)، unit_cost تكلفة تلك الوحدة. expiry (اختياري): تاريخ انتهاء ما وصل. */
export function purchaseLine(product, { pack = null, qty = QTY_SCALE, unitCost = null } = {}) {
  const factor = pack ? pack.factor : QTY_SCALE;
  return {
    key: purchaseKey({ product_id: product.id, unit_id: pack ? pack.id : null, factor }), product_id: product.id, unit_id: pack ? pack.id : null,
    name: pack ? `${product.name} (${pack.name})` : product.name, unit: pack ? pack.name : product.unit,
    factor, qty, unit_cost: Number.isSafeInteger(unitCost) ? unitCost : divRound(packCost(fineCost(product.cost_price, product.cost_milli), factor), COST_SCALE),
  };
}

export function purchaseTotal(lines) {
  return sum(lines, (l) => lineAmount(l.unit_cost, l.qty));
}

/**
 * ضريبة فاتورة شراء. tax: { rate, mode } — mode: 'inclusive' أسعار فاتورة التاجر شاملة الضريبة، 'exclusive' قبلها، أو null بلا ضريبة.
 * agreed: مجموع السطور كما في دفتر التاجر (domain/shared.js agreedTotal) بدل ضرب تكلفة الوحدة المقرّبة بالكمية، فلا يفترق الدفتران بقروش.
 * يرجع { lines: السطور بتكلفة الوحدة قبل الضريبة, subtotal: قبل الضريبة, tax, total: ما يُدفع للتاجر }.
 */
export function purchaseTax(lines, tax = null, agreed = null) {
  const entered = Number.isSafeInteger(agreed) ? agreed : purchaseTotal(lines);
  if (!tax || !tax.rate || (tax.mode !== 'inclusive' && tax.mode !== 'exclusive')) return { lines, subtotal: entered, tax: 0, total: entered };
  if (tax.mode === 'exclusive') { const t = divRound(entered * tax.rate, 10000); return { lines, subtotal: entered, tax: t, total: entered + t }; }
  // الضريبة من إجمالي الفاتورة (لا من تقريب كل وحدة ثم ضربه بالكمية)؛ وتكلفة الوحدة قبل الضريبة لكل سطر
  const t = taxOn(entered, tax.rate, true);
  const net = lines.map((l) => ({ ...l, ...costFields(netOfTax(l.unit_cost * COST_SCALE, tax.rate)) }));
  return { lines: net, subtotal: t.net, tax: t.tax, total: entered };
}

/**
 * يحوّل الشراء إلى سجلات: فاتورة شراء، سطورها، حركات دخول بتكلفة الوحدة الأساسية (تدخل في متوسط التكلفة)،
 * قيد على حساب المورّد، ودفعة خارجة إن دُفع. paid: 'cash' | 'credit' | 'transfer' (فيزا أو تحويل أو محفظة: env.methodId، لا يمس الدرج).
 */
export function buildPurchase({ lines: entered, supplierId = null, paid = 'cash', note = null, attachmentPath = null, branchId = null, tax = null, supplyId = null, sharedCode = null, agreed = null }, env) {
  if (!entered.length) throw new Error('أضف صنفًا واحدًا على الأقل');
  if (paid === 'credit' && !supplierId) throw new Error('اختر التاجر للشراء على الحساب');
  if (paid === 'transfer' && !env.methodId) throw new Error('اختر من أين دفعت');
  for (const l of entered) {
    if (!Number.isSafeInteger(l.qty) || l.qty <= 0) throw new Error(`كمية «${l.name}» غير صحيحة`);
    if (!Number.isSafeInteger(l.unit_cost) || l.unit_cost < 0) throw new Error(`تكلفة «${l.name}» غير صحيحة`);
    if (l.expiry && !cleanDay(l.expiry)) throw new Error(`تاريخ انتهاء «${l.name}» غير صحيح`);
  }
  const twice = serialLinesProblem(entered);
  if (twice) throw new Error(twice);
  // الضريبة: البضاعة تدخل المخزون بتكلفتها قبل الضريبة، والضريبة تُسترد من ضريبة المبيعات. total = ما يُدفع للتاجر
  const px = purchaseTax(entered, tax, agreed);
  const lines = px.lines;
  const subtotal = px.subtotal;
  const total = px.total;
  const invoiceId = env.newId();
  const invoice = {
    id: invoiceId, number: formatInvoiceNumber(env.prefix, 'purchase', env.seq), seq: env.seq, type: 'purchase', status: 'final',
    supplier_id: supplierId, branch_id: branchId || null, currency: env.currency || 'ILS', subtotal, discount: 0, total, tax: px.tax, cost_total: subtotal, fee_total: 0,
    paid: paid === 'credit' ? 0 : total, note, attachment_path: attachmentPath, device_id: env.deviceId ?? null, created_at: env.now,
    // supply: طلبية التاجر التي وصلت بها. shared: رمز فاتورة التاجر نفسها في دفتره (domain/shared.js)
    notes: supplyId || sharedCode ? { ...buildNotes(null, entered), ...(supplyId ? { supply: supplyId } : {}), ...(sharedCode ? { shared: sharedCode } : {}) } : buildNotes(null, entered),
  };
  // مجموع السطور = صافي الفاتورة تمامًا: في الأسعار الشاملة يُوزَّع الصافي على السطور (تقريب تكلفة الوحدة ثم ضربها
  // بالكمية يبتعد عنه)، فالمرتجع الجزئي يردّ حصته الصحيحة لا أكثر
  const raw = lines.map((l) => lineAmount(l.unit_cost, l.qty));
  const shares = sum(raw, (x) => x) === subtotal ? raw : allocate(subtotal, raw);
  const invoiceLines = lines.map((l, position) => ({
    id: env.newId(), invoice_id: invoiceId, position, product_id: l.product_id, unit_id: l.unit_id, name: l.name, unit: l.unit,
    unit_factor: l.factor, qty: l.qty, unit_price: l.unit_cost, discount: 0, total: shares[position], unit_cost: l.unit_cost, cost_milli: l.cost_milli ?? null, created_at: env.now,
  }));
  // الصنف نفسه على سطرين: لكل حركة وقتها (بفارق ميلي ثانية) فيبقى ترتيبهما، ومعه متوسط التكلفة، واحدًا على كل الأجهزة
  const nth = new Map();
  const movements = lines.map((l) => {
    const k = nth.get(l.product_id) || 0;
    nth.set(l.product_id, k + 1);
    return {
      id: env.newId(), product_id: l.product_id, branch_id: branchId || null, type: 'purchase', qty: signedQty('purchase', packToBase(l.qty, l.factor)),
      ...lineBaseCost(l), ref_type: 'invoice', ref_id: invoiceId, ...(l.expiry ? { expiry_date: l.expiry } : {}),
      created_at: k ? new Date(Date.parse(env.now) + k).toISOString() : env.now,
    };
  });
  const supplierEntries = [];
  const payments = [];
  if (supplierId) supplierEntries.push({ id: env.newId(), supplier_id: supplierId, type: 'purchase', amount: total, invoice_id: invoiceId, note: invoice.number, created_at: env.now });
  const app = paid === 'transfer';
  if (paid !== 'credit' && total > 0) {
    const pid = env.newId();
    payments.push({ id: pid, invoice_id: invoiceId, supplier_id: supplierId, cash_session_id: app ? null : env.cashSessionId ?? null, direction: 'out', method_id: app ? env.methodId : env.cashMethodId ?? null, method_kind: app ? 'transfer' : 'cash', amount: total, created_at: env.now });
    if (supplierId) supplierEntries.push({ id: env.newId(), supplier_id: supplierId, type: 'payment', amount: -total, invoice_id: invoiceId, payment_id: pid, created_at: env.now });
  }
  return { invoice, lines: invoiceLines, movements, supplierEntries, payments, total };
}

// ---------- مرتجع المشتريات: بضاعة تعيدها للتاجر ----------
/** ما اشتُري وما أُعيد من كل سطر: [{ line, bought, returned, returnable }]. previous: سطور مرتجعات الشراء السابقة. */
export function purchaseReturnable(originalLines, previousReturnLines = []) {
  // المطابقة نفسها كمرتجع البيع: الصنف على سطرين بسعرين يُحسب كل مرتجع على سطره
  return returnableLines(originalLines, previousReturnLines).map((r) => ({ line: r.line, bought: r.sold, returned: r.returned, returnable: r.returnable, refunded: r.refunded }));
}

/**
 * ضريبة مرتجع شراء صافيه net: حصته من ضريبة الفاتورة، تراكميًا مع مرتجعاتها السابقة (prior: { net, tax }).
 * الأساس صافي الفاتورة كما سُجّل (subtotal = total − الضريبة)؛ مجموع السطور قد يختلف عنه بقروش التقريب.
 */
export function purchaseBase(original, originalLines) {
  return original.subtotal || sum(originalLines, (l) => l.total);
}
export function purchaseReturnTax(original, originalLines, net, prior = {}) {
  const base = purchaseBase(original, originalLines);
  return Math.max(0, taxShare(original.tax || 0, (prior.net || 0) + net, base) - (prior.tax || 0));
}

/**
 * مرتجع شراء من فاتورة: picks = [{ line, qty, serials? }] (الكمية بالألف بوحدة السطر، وserials أرقام الأجهزة المعادة).
 * refund: 'credit' يُخصم مما عليك للتاجر (يلزم تاجر) | 'cash' ردّ لك ثمنها نقدًا (يدخل الدرج)
 * | 'transfer' رجع ثمنها إلى حيث دُفع (env.methodId: فيزا أو تحويل، لا يدخل الدرج).
 * البضاعة تخرج من حيث دخلت (المحل أو المخزن) بتكلفة شرائها. stockOf(product_id) → الموجود بالوحدة الأساسية (اختياري).
 * env: { newId, now, prefix, seq, cashSessionId, cashMethodId, deviceId, stockOf }
 */
export function buildPurchaseReturn(original, originalLines, picks, refund, env) {
  const chosen = picks.filter((p) => p.qty > 0);
  if (!chosen.length) throw new Error('اختر ما تعيده للتاجر');
  if (!original || original.type !== 'purchase' || original.deleted) throw new Error('المرتجع يكون من فاتورة شراء');
  if (original.status === 'void') throw new Error('هذه الفاتورة ملغاة');
  if (refund === 'credit' && !original.supplier_id) throw new Error('الفاتورة بلا تاجر: المرتجع نقدًا فقط');
  if (refund === 'transfer' && !env.methodId) throw new Error('اختر أين رجع ثمنها');
  const invoiceId = env.newId();
  const need = new Map();
  const lines = chosen.map((p, position) => {
    if (!originalLines.includes(p.line)) throw new Error('سطر غير موجود في الفاتورة');
    if (!Number.isSafeInteger(p.qty) || p.qty > p.line.qty) throw new Error('الكمية أكبر من المشتراة');
    const total = lineRefund(p.line.total, p.line, p.qty, (env.rows || []).find((r) => r.line === p.line));
    need.set(p.line.product_id, (need.get(p.line.product_id) || 0) + packToBase(p.qty, p.line.unit_factor));
    return {
      id: env.newId(), invoice_id: invoiceId, position: p.line.position ?? position, product_id: p.line.product_id, unit_id: p.line.unit_id, name: p.line.name, unit: p.line.unit,
      unit_factor: p.line.unit_factor, qty: p.qty, unit_price: p.line.unit_price, discount: 0, total, unit_cost: p.line.unit_cost, cost_milli: p.line.cost_milli ?? null, created_at: env.now,
    };
  });
  // لا يُعاد ما بِيع: الموجود في مكانه يجب أن يكفي
  if (env.stockOf) for (const l of lines) if (need.get(l.product_id) > env.stockOf(l.product_id)) throw new Error(`«${l.name}»: الموجود أقل مما تعيده`);
  // ضريبة الشراء تعود بحصة ما أُعيد: التاجر يردّ ثمن البضاعة مع ضريبتها
  // المرتجعات الجزئية المتتالية لا تردّ أكثر من الفاتورة، والأخير يأخذ الباقي تمامًا (فرق القرش على آخر سطر)
  const raw = sum(lines, (l) => l.total);
  const net = env.prior ? cappedReturn(raw, purchaseBase(original, originalLines), env.prior.net, !!env.completes) : raw;
  if (net !== raw) lines[lines.length - 1].total = Math.max(0, lines[lines.length - 1].total + net - raw);
  const tax = purchaseReturnTax(original, originalLines, net, env.prior || {});
  const total = net + tax;
  const cash = refund === 'cash' ? total : 0;
  const back = refund === 'transfer' ? total : 0;
  const invoice = {
    id: invoiceId, number: formatInvoiceNumber(env.prefix, 'purchase_return', env.seq), seq: env.seq, type: 'purchase_return', status: 'final',
    supplier_id: original.supplier_id || null, branch_id: original.branch_id || null, original_invoice_id: original.id, currency: original.currency || 'ILS',
    subtotal: net, discount: 0, total, tax, cost_total: net, fee_total: 0, paid: cash + back,
    note: `مرتجع من ${original.number}`, device_id: env.deviceId ?? null, created_at: env.now,
  };
  // الأجهزة المعادة بأرقامها: من أرقام هذا السطر، ولا أكثر من كميته
  const serials = {};
  chosen.forEach((p, i) => {
    if (!p.serials || !p.serials.length) return;
    const mine = lineSerials(original, p.line);
    const list = p.serials.map((n) => mine.find((u) => u.n === n));
    if (list.some((u) => !u) || list.length * QTY_SCALE > p.qty) throw new Error(`«${p.line.name}»: أرقام الأجهزة لا تطابق ما تعيده`);
    serials[lines[i].position] = list;
  });
  // ما له تاريخ انتهاء يخرج من دفعته نفسها
  const expiry = {};
  chosen.forEach((p, i) => { const d = lineExpiry(original, p.line); if (d) expiry[lines[i].position] = d; });
  if (Object.keys(serials).length || Object.keys(expiry).length) invoice.notes = { ...(Object.keys(serials).length ? { serials } : {}), ...(Object.keys(expiry).length ? { expiry } : {}) };
  const movements = lines.map((l) => ({
    id: env.newId(), product_id: l.product_id, branch_id: original.branch_id || null, type: 'purchase_return', qty: signedQty('purchase_return', packToBase(l.qty, l.unit_factor)),
    ...lineBaseCost(l), ref_type: 'invoice', ref_id: invoiceId, ...(expiry[l.position] ? { expiry_date: expiry[l.position] } : {}), created_at: env.now,
  }));
  // على الحساب: ينزل مما عليك له. نقدًا: دخل الدرج، وكشفه لا يتغير (ما عليك من الفاتورة باقٍ كما هو)
  const supplierEntries = refund === 'credit' ? [{ id: env.newId(), supplier_id: original.supplier_id, type: 'return', amount: -total, invoice_id: invoiceId, note: invoice.number, created_at: env.now }] : [];
  const payments = cash + back > 0 ? [{
    id: env.newId(), invoice_id: invoiceId, supplier_id: original.supplier_id || null, cash_session_id: back ? null : env.cashSessionId ?? null,
    direction: 'in', method_id: back ? env.methodId : env.cashMethodId ?? null, method_kind: back ? 'transfer' : 'cash', amount: cash + back, created_at: env.now,
  }] : [];
  return { invoice, lines, movements, supplierEntries, payments, total, credit: refund === 'credit' ? total : 0, cash, back };
}

// ---------- إلغاء فاتورة الشراء ----------
// الفاتورة المحفوظة لا تُعدَّل. الخطأ الكامل (تاجر خطأ، أسعار خطأ) يُصحَّح بإلغائها ثم إدخالها من جديد:
// لا شيء يُمحى — الفاتورة تصير status = void (تخرج من التقارير والدفاتر)، وتُضاف حركات عكسية:
// البضاعة تخرج من حيث دخلت ومتوسط التكلفة يعود كما كان، وما دُفع نقدًا يرجع للدرج، وقيدها في كشف التاجر يُلغى.

/**
 * سطر من فاتورة استُوردت وكميته مكتوبة في المحل من قبل (features/tools/purchases-repo.js): لم يزد المخزون، فلا يُنقصه إلغاؤها.
 * notes.counted: true لكل السطور، أو قائمة بمواضعها.
 */
export const wasCounted = (invoice, line) => { const c = invoice.notes?.counted; return c === true || (Array.isArray(c) && c.includes(line.position)); };

/** المجموع بالوحدة الأساسية لكل صنف في سطور فاتورة: Map(product_id → qty). */
export function purchaseNeeds(lines) {
  const need = new Map();
  for (const l of lines) if (l.product_id) need.set(l.product_id, (need.get(l.product_id) || 0) + packToBase(l.qty, l.unit_factor));
  return need;
}

/**
 * سبب يمنع إلغاء فاتورة الشراء، أو null. returns: مرتجعاتها القائمة. stockOf(product_id): الموجود الآن في مكان دخولها.
 * ما بِيع لا يخرج: إن نقص الموجود عما دخل بالفاتورة، يُعاد الموجود بـ «مرتجع للتاجر» بدل الإلغاء.
 */
export function purchaseVoidProblem(invoice, lines = [], returns = [], stockOf = null) {
  if (!invoice || invoice.deleted) return 'الفاتورة غير موجودة';
  if (invoice.type !== 'purchase') return 'الإلغاء هنا لفواتير الشراء فقط';
  if (invoice.status === 'void') return 'هذه الفاتورة ملغاة من قبل';
  if (returns.length) return 'أُعيدت بضاعة من هذه الفاتورة — أعِد الباقي من «مرتجع للتاجر» بدل الإلغاء';
  if (stockOf) {
    for (const [pid, qty] of purchaseNeeds(lines.filter((l) => !wasCounted(invoice, l)))) {
      if (qty > stockOf(pid)) {
        const name = (lines.find((l) => l.product_id === pid) || {}).name || 'صنف';
        return `«${name}»: بِيع منه بعد الشراء والموجود أقل مما دخل بالفاتورة — أعِد الموجود من «مرتجع للتاجر» بدل الإلغاء`;
      }
    }
  }
  return null;
}

/**
 * الحركات العكسية لإلغاء فاتورة شراء (نقي). data: { invoice, lines, payments, entries } كما حُفظت.
 * env: { newId(معرّف السجل الأصلي), now, cashSessionId }. يرجع { movements, payments, supplierEntries, refund: ما يرجع للدرج, other: ما يرجع إلى فيزا أو تحويل, debt: ما نزل مما عليك للتاجر }.
 */
export function buildPurchaseVoid({ invoice, lines, payments = [], entries = [] }, env) {
  const note = `إلغاء ${invoice.number}`;
  const movements = lines.filter((l) => l.product_id).map((l) => ({
    id: env.newId(l.id), product_id: l.product_id, branch_id: invoice.branch_id || null, type: 'purchase_return',
    qty: signedQty('purchase_return', packToBase(l.qty, l.unit_factor)), ...lineBaseCost(l),
    ref_type: PURCHASE_VOID, ref_id: invoice.id, ...(lineExpiry(invoice, l) ? { expiry_date: lineExpiry(invoice, l) } : {}), note, created_at: env.now,
  }));
  lines.filter((l) => l.product_id).forEach((l, i) => {
    if (wasCounted(invoice, l)) movements.push({ ...movements[i], id: env.newId(`${l.id}:counted`), type: 'opening', qty: -movements[i].qty, created_at: new Date(Date.parse(env.now) + 1).toISOString() });
  });
  const paidBack = new Map();
  const back = payments.filter((p) => p.invoice_id === invoice.id && p.direction === 'out' && p.amount > 0).map((p) => {
    const id = env.newId(p.id);
    paidBack.set(p.id, id);
    return {
      id, invoice_id: invoice.id, supplier_id: p.supplier_id ?? null, cash_session_id: p.method_kind === 'cash' ? env.cashSessionId ?? null : null,
      direction: 'in', method_id: p.method_id ?? null, method_kind: p.method_kind, amount: p.amount, note, created_at: env.now,
    };
  });
  const supplierEntries = entries.filter((e) => e.invoice_id === invoice.id && !String(e.note || '').startsWith('void:') && e.amount !== 0).map((e) => ({
    id: env.newId(e.id), supplier_id: e.supplier_id, type: e.type, amount: -e.amount, invoice_id: invoice.id,
    payment_id: e.payment_id ? paidBack.get(e.payment_id) || null : null, note: `void:${e.id}`, created_at: env.now,
  }));
  return {
    movements, payments: back, supplierEntries,
    refund: sum(back.filter((p) => p.method_kind === 'cash'), (p) => p.amount),
    other: sum(back.filter((p) => p.method_kind !== 'cash'), (p) => p.amount),
    debt: sum(supplierEntries, (e) => -e.amount),
  };
}

// ---------- النقل بين المخزن والمحل ----------
/**
 * نقل بضاعة من مكان إلى مكان: null = المحل (ما يُباع منه)، أو معرّف مخزن خارجي.
 * lines: [{ product_id, name, qty (بالوحدة الأساسية وبالألف), unit_cost, available }]
 * لكل صنف حركتان: خروج من المصدر ودخول إلى الوجهة بنفس التكلفة، يجمعهما ref_id واحد.
 */
export function buildTransfer({ lines, from = null, to = null, note = null }, env) {
  if ((from || null) === (to || null)) throw new Error('اختر مكانين مختلفين للنقل');
  if (!lines || !lines.length) throw new Error('أضف صنفًا واحدًا على الأقل');
  const transferId = env.newId();
  const movements = [];
  for (const l of lines) {
    if (!Number.isSafeInteger(l.qty) || l.qty <= 0) throw new Error(`كمية «${l.name}» غير صحيحة`);
    if (Number.isSafeInteger(l.available) && l.qty > l.available) throw new Error(`«${l.name}»: الكمية أكبر من الموجود`);
    const fine = fineCost(l.unit_cost, l.cost_milli);
    const base = { product_id: l.product_id, ...knownCostFields(fine), ...(l.expiry_date ? { expiry_date: l.expiry_date } : {}), ref_type: 'transfer', ref_id: transferId, note: note || null, created_at: env.now };
    movements.push({ ...base, id: env.newId(), branch_id: from || null, type: 'transfer_out', qty: signedQty('transfer_out', l.qty) });
    movements.push({ ...base, id: env.newId(), branch_id: to || null, type: 'transfer_in', qty: signedQty('transfer_in', l.qty) });
  }
  return { transferId, movements };
}

/**
 * سجل النقل من الحركات: كل عملية نقل (ref_id) مرة واحدة، الأحدث أولًا:
 * [{ id, at, from, to, items: [{ product_id, qty }], note }]
 */
export function transferHistory(movements) {
  const by = new Map();
  for (const m of movements) {
    if (m.ref_type !== 'transfer' || !m.ref_id) continue;
    const t = by.get(m.ref_id) || { id: m.ref_id, at: m.created_at, from: null, to: null, items: [], note: m.note || null };
    if (m.type === 'transfer_out') t.from = m.branch_id || null;
    if (m.type === 'transfer_in') { t.to = m.branch_id || null; const same = t.items.find((x) => x.product_id === m.product_id); if (same) same.qty += m.qty; else t.items.push({ product_id: m.product_id, qty: m.qty }); }
    by.set(m.ref_id, t);
  }
  return [...by.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
}

// ---------- التنبيهات ----------
export function thresholdOf(p) {
  return p.low_stock ?? DEFAULT_LOW_STOCK_THRESHOLD * QTY_SCALE;
}

/**
 * products: [{..., qty, last_sale_at}]. يرجع { out, low, expiring, dead } — كل صنف في قائمة واحدة على الأكثر
 * من (out, low)، وقد يظهر أيضًا في expiring أو dead.
 */
export function stockAlerts(products, { now = Date.now(), expiry = true } = {}) {
  const out = [], low = [], expiring = [], dead = [];
  const soon = new Date(now + EXPIRY_WARNING_DAYS * DAY).toISOString().slice(0, 10);
  const deadBefore = new Date(now - DEAD_STOCK_DAYS * DAY).toISOString();
  for (const p of products) {
    if (p.deleted) continue;
    const lvl = stockLevel(p.qty, thresholdOf(p));
    // صنف لم تدخل منه بضاعة ولم يُبَع قط (من الأصناف الجاهزة مثلًا) لم «ينفد»: لا ينبَّه عنه
    if (lvl === 'out') { if (p.tracked !== false) out.push(p); } else if (lvl === 'low') low.push(p);
    if (expiry && p.expiry_date && (p.expiring_qty ?? p.qty) > 0 && p.expiry_date <= soon) expiring.push(p);
    if (p.qty > 0 && p.created_at < deadBefore && (!p.last_sale_at || p.last_sale_at < deadBefore)) dead.push(p);
  }
  expiring.sort((a, b) => (a.expiry_date < b.expiry_date ? -1 : 1));
  return { out, low, expiring, dead };
}

/**
 * قيمة المخزون بالتكلفة وبسعر البيع، والأصناف التي تجعل التكلفة أكبر: كل صنف عليه كمية
 * وقيمته بتكلفته (qty × avg_cost) أكبر من قيمته بسعر بيعه (qty × sell_price) — سعر بيع صفر،
 * تكلفة كرتونة كُتبت للقطعة، أو صنف يُباع بخسارة. الأكبر فرقًا أولًا.
 * products: [{..., qty, avg_cost, sell_price}]. يرجع { cost, sell, above: [{ p, cost, sell, gap }] }.
 */
export function stockWorth(products) {
  let cost = 0, sell = 0;
  const above = [];
  for (const p of products) {
    if (p.deleted) continue;
    const c = stockCost(p);
    const s = stockValue(p.qty, p.sell_price || 0);
    cost += c; sell += s;
    if (c > s) above.push({ p, cost: c, sell: s, gap: c - s });
  }
  above.sort((a, b) => b.gap - a.gap || a.p.name.localeCompare(b.p.name, 'ar'));
  return { cost, sell, above };
}

/** كمية مقترحة للطلب: حتى ضعف حدّ التنبيه (بوحدات كاملة). */
export function suggestedOrderQty(p) {
  const t = Math.max(thresholdOf(p), QTY_SCALE);
  const want = t * 2 - Math.max(0, p.qty);
  return Math.max(QTY_SCALE, Math.ceil(want / QTY_SCALE) * QTY_SCALE);
}

// ---------- الجرد ----------
/**
 * counted: [{ product_id, name, recorded (بالألف), actual (بالألف), unit_cost }]
 * يرجع السطور بالفرق وقيمته، وصافي قيمة الفرق (سالب = نقص).
 */
export function countSummary(counted) {
  const rows = counted.map((c) => {
    const diff = assertInt(c.actual, 'actual') - assertInt(c.recorded, 'recorded');
    return { ...c, diff, value: costValue(diff, fineCost(c.unit_cost, c.cost_milli)) };
  });
  return { rows, changed: rows.filter((r) => r.diff !== 0), diffValue: sum(rows, (r) => r.value) };
}

// ---------- المساعد: متى يخلص كل صنف وكم تطلب ----------
export const VELOCITY_DAYS = 30; // نحسب سرعة البيع من آخر 30 يومًا
export const COVER_DAYS = 14;    // الطلبية تكفي أسبوعين
export const SOON_DAYS = 7;      // ننبّه إن كان يخلص خلال أسبوع

/**
 * sold: Map(product_id → الكمية المباعة بالوحدة الأساسية وبالألف في آخر windowDays، بعد طرح المرتجع).
 * يرجع [{ p, perDay (بالألف يوميًا), daysLeft, qty (المقترح بقطع كاملة) }] للأصناف التي تخلص خلال soonDays، الأقرب أولًا.
 * الصنف الجديد (أحدث من windowDays) تُحسب سرعته من عمره (7 أيام على الأقل) فلا تتضخم.
 */
export function reorderPlan(products, sold, { now = Date.now(), windowDays = VELOCITY_DAYS, coverDays = COVER_DAYS, soonDays = SOON_DAYS } = {}) {
  const out = [];
  for (const p of products) {
    if (p.deleted || isModel(p)) continue;
    const s = sold.get(p.id) || 0;
    if (s <= 0) continue;
    const age = p.created_at ? (now - Date.parse(p.created_at)) / DAY : windowDays;
    const days = Math.min(windowDays, Math.max(7, age));
    const perDay = s / days;
    const have = Math.max(0, p.qty || 0);
    const daysLeft = Math.floor(have / perDay);
    if (daysLeft > soonDays) continue;
    const want = Math.max(QTY_SCALE, Math.ceil((perDay * coverDays - have) / QTY_SCALE) * QTY_SCALE);
    out.push({ p, perDay: Math.round(perDay), daysLeft, qty: want });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft || b.perDay - a.perDay);
}

/** البضاعة الراكدة مرتبة بقيمتها (المال المحبوس فيها): [{ p, value, days }] */
export function deadStock(products, { now = Date.now(), days = DEAD_STOCK_DAYS } = {}) {
  const before = new Date(now - days * DAY).toISOString();
  return products
    .filter((p) => !p.deleted && !isModel(p) && p.qty > 0 && p.created_at < before && (!p.last_sale_at || p.last_sale_at < before))
    .map((p) => ({ p, value: stockCost(p), days: Math.floor((now - Date.parse(p.last_sale_at || p.created_at)) / DAY) }))
    .sort((a, b) => b.value - a.value);
}

/** نص قصير: «يخلص خلال 3 أيام» / «نفد» / «يخلص اليوم». */
export function daysLeftText(d) {
  if (d <= 0) return 'نفد أو يخلص اليوم';
  if (d === 1) return 'يخلص غدًا';
  if (d === 2) return 'يخلص خلال يومين';
  return `يخلص خلال ${d} أيام`;
}
