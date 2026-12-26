// المخزون على الجهاز: الشراء (يحدّث المخزون ومتوسط التكلفة)، التجار (الموردون) وديونهم، الجرد، التالف، والتنبيهات.
// كل تغيير في الكمية حركة تُضاف — لا رقم يُعدَّل.
import { chequePayNote, chequeOfPayment } from '../../domain/cheques.js';
import { buildPurchase, buildPurchaseReturn, purchaseReturnable, purchaseVoidProblem, buildPurchaseVoid, buildTransfer, transferHistory, stockAlerts, countSummary, reorderPlan, deadStock, VELOCITY_DAYS } from '../../domain/inventory.js';
import { keepHistory, oldestUnpaidAt, ledgerView, effectiveEntries, balanceOf, editableEntry, cancelledIds, isVoidEntry, isOffsetEntry, VOID_PREFIX, OFFSET_NOTE, netPosition } from '../../domain/ledger.js';
import { signedQty, avgFields, costFields, costValue, fineCost, knownCostFields, knownFine } from '../../domain/stock.js';
import { normalizeArabic, normalizeBarcode } from '../../domain/product.js';
import { sum } from '../../domain/money.js';
import { formatQty } from '../../domain/units.js';
import { CARD_NAME, PAY_ONLY_SORT, isCardMethod, withCard } from '../../domain/features.js';
import { findSame } from '../../domain/same.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';
import { pocketLines } from '../../domain/liquidity.js';
import { uuid, derivedUuid } from '../../core/ids.js';
import { currentLines } from '../../core/links.js';
import { isModel, modelCost } from '../../domain/variants.js';
import { EXPIRY_REF, cleanDay, pickLots, lotsByPlace, sortLots, expiryRows, expiringSoon, expirySummary } from '../../domain/lots.js';
import { localDay } from '../../domain/offers.js';
import { rowsBy } from '../../core/db.js';
import { openSessionId as sessionIdFor } from '../cash/session.js';

export function createInventoryRepo({ db, store, getContext, clock, serials = null }) {
  function invalid(errors) { return Object.assign(new Error(Object.values(errors)[0]), { errors }); }
  async function nextSeq(type) {
    const key = `seq:${type}`;
    const seq = ((await db.meta.get(key))?.value || 0) + 1;
    await db.meta.put({ key, value: seq });
    return seq;
  }
  async function openSessionId() {
    return sessionIdFor(db, getContext());
  }
  async function cashMethodId() {
    return (await db.payment_methods.toArray()).find((m) => m.kind === 'cash' && !m.deleted)?.id || null;
  }

  /**
   * معرّف طريقة الدفع لهذه الدفعة. «فيزا»، أو طريقة كتب اسمها الآن ({ add: true, name })، التي لم تُضف بعد تُضاف الآن داخل المعاملة، موقوفة: للشراء والدفع فقط ولا تظهر في
   * شاشة البيع حتى يفعّلها صاحب المحل. معرّفها مشتق من المحل: جهازان أضافاها قبل أن يتزامنا يكتبان الطريقة نفسها.
   */
  async function methodIdOf(w, method) {
    if (!method || method.id || !(method.card || method.add)) return method ? method.id : null;
    const name = method.card ? CARD_NAME : String(method.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const key = normalizeArabic(name);
    if (!key) throw invalid({ method: 'اكتب اسم طريقة الدفع' });
    // الاسم نفسه مسجّل: هي نفسها، بلا طريقة مكررة
    const found = (await db.payment_methods.toArray()).find((m) => !m.deleted && m.kind === 'transfer' && (method.card ? isCardMethod(m) : normalizeArabic(m.name) === key));
    if (found) return found.id;
    return (await w.put('payment_methods', { id: derivedUuid(method.card ? `card:${getContext().shopId}` : `way:${getContext().shopId}:${key}`), name, kind: 'transfer', fee_bp: 0, active: false, sort: PAY_ONLY_SORT })).id;
  }

  /** رقم سند الصرف التالي من عدّاد هذا الجهاز (A-S0001) — داخل نفس معاملة الحفظ. */
  async function nextPaymentNumber() {
    const seq = await nextSeq('payment');
    const prefix = getContext().prefix;
    return formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', 'payment', seq);
  }
  /**
   * دفعة من كاش عند صاحب المحل لا من الدرج: الدفعة نقد كغيرها، ومعها سند يُدخل مبلغها الدرج من صاحب المحل،
   * فيبقى الدرج كما عُدّ. معرّفه مشتق من الدفعة: إلغاؤها يجده ويعكسه. back: الدفعة ملغاة، فيخرج المبلغ من الدرج إليه.
   */
  const coverId = (paymentId) => derivedUuid(`cover:${paymentId}`);
  async function writeCover(w, { paymentId, amount, back = false }) {
    const type = back ? 'payment' : 'receipt';
    const seq = await nextSeq(type);
    const prefix = getContext().prefix;
    return w.put('vouchers', {
      id: coverId(paymentId), type, seq, number: formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', type, seq),
      status: 'final', voucher_at: clock(), amount, account: 'drawer', to_account: null, contra: 'owner', party_name: null, lines: pocketLines(back ? amount : -amount),
      note: back ? 'إلغاء دفعة لتاجر من كاش عندي' : 'كاش عندي لدفعة تاجر', cost_center: null, device_id: getContext().deviceId ?? null,
    });
  }
  async function coverOf(paymentId) {
    const v = paymentId ? await db.vouchers.get(coverId(paymentId)) : null;
    return v && !v.deleted && v.status !== 'void' ? v : null;
  }
  async function writeSupplierPayment(w, { supplierId, amount, method, note, cashSessionId, cashId, entryAt = null, number = null, chequeId = null }) {
    const transfer = !!method && method.kind === 'transfer';
    const pid = uuid();
    if (method && method.pocket) await writeCover(w, { paymentId: pid, amount });
    await w.append('payments', {
      id: pid, supplier_id: supplierId, direction: 'out', method_id: transfer ? await methodIdOf(w, method) : cashId, method_kind: transfer ? 'transfer' : 'cash',
      amount, cash_session_id: transfer ? null : cashSessionId, note: chequePayNote('دفعة لتاجر', chequeId),
      number: number || await nextPaymentNumber(), // كل دفعة لتاجر لها سند صرف برقم
    });
    return w.append('supplier_entries', {
      supplier_id: supplierId, type: 'payment', amount: -amount, payment_id: pid,
      note: note ? String(note).trim() || null : null, ...(entryAt ? { created_at: entryAt } : {}),
    });
  }
  async function writeSupplierVoid(w, entry, cashSessionId) {
    if (!editableEntry(entry) && !String(entry.note || '').startsWith(VOID_PREFIX)) throw invalid({ amount: 'هذه الحركة من فاتورة شراء — لا تُعدَّل من هنا' });
    // قيد أُلغي من قبل لا يُلغى ثانية: وإلا رجعت دفعته إلى الدرج مرتين
    const all = await db.supplier_entries.where('supplier_id').equals(entry.supplier_id).toArray();
    if (cancelledIds(all).has(entry.id)) throw invalid({ amount: 'هذه الحركة ملغاة من قبل' });
    const voidId = derivedUuid(`void:${entry.id}:${all.filter((e) => e.note === `${VOID_PREFIX}${entry.id}`).length}`);
    let paymentId = null;
    if (entry.payment_id) {
      // الدفعة خرجت من الدرج: نعيدها إليه (أو العكس عند التراجع)
      const orig = await db.payments.get(entry.payment_id);
      if (orig) {
        paymentId = derivedUuid(`pay:${voidId}`);
        await w.appendOnce('payments', {
          id: paymentId, supplier_id: entry.supplier_id, direction: orig.direction === 'out' ? 'in' : 'out',
          method_id: orig.method_id, method_kind: orig.method_kind, amount: orig.amount,
          cash_session_id: orig.method_kind === 'cash' ? cashSessionId : null, note: 'تصحيح دفعة لتاجر',
        });
        const cover = await coverOf(orig.id);
        if (cover) await writeCover(w, { paymentId, amount: orig.amount, back: cover.type === 'receipt' });
      }
    }
    return w.append('supplier_entries', { id: voidId, supplier_id: entry.supplier_id, type: entry.type, amount: -entry.amount, payment_id: paymentId, note: `${VOID_PREFIX}${entry.id}` });
  }

  /** فاتورة الشراء وكل ما كُتب معها، وسبب يمنع إلغاءها (أو null). */
  async function voidData(invoiceId) {
    const invoice = await db.invoices.get(invoiceId);
    if (!invoice || invoice.deleted) return { problem: 'الفاتورة غير موجودة', invoice: null, lines: [], supplier: null };
    const [saved, payments, entries, returns] = await Promise.all([
      db.invoice_lines.where('invoice_id').equals(invoiceId).toArray(),
      db.payments.where('invoice_id').equals(invoiceId).toArray(),
      invoice.supplier_id ? db.supplier_entries.where('supplier_id').equals(invoice.supplier_id).toArray() : [],
      db.invoices.where('type').equals('purchase_return').toArray(),
    ]);
    const lines = await currentLines(db, saved.sort((a, b) => (a.position || 0) - (b.position || 0)), { branchId: invoice.branch_id });
    const stock = new Map();
    for (const l of lines) {
      if (!l.product_id || stock.has(l.product_id)) continue;
      const s = invoice.branch_id ? await db.wh_stock.get([invoice.branch_id, l.product_id]) : await db.stock.get(l.product_id);
      stock.set(l.product_id, s ? Math.max(0, s.qty) : 0);
    }
    const live = returns.filter((r) => r.original_invoice_id === invoiceId && !r.deleted && r.status !== 'void');
    return {
      invoice, lines, payments, entries: entries.filter((e) => e.invoice_id === invoiceId),
      supplier: invoice.supplier_id ? await db.suppliers.get(invoice.supplier_id) : null,
      problem: purchaseVoidProblem(invoice, lines, live, (pid) => stock.get(pid) || 0) || (serials ? await serials.purchaseVoidProblem(invoice, lines) : null),
    };
  }

  const repo = {
    // ---------- الشراء ----------
    /** list: طرق الدفع المعروضة؛ ومعها «فيزا» دائمًا (domain/features.js withCard). */
    async payChoices(list) { return withCard(list, await db.payment_methods.toArray()); },
    /** purchase.method: من payChoices()، مع paid = 'transfer'. يحفظ الشراء، ويجعل تكلفة كل صنف = متوسط التكلفة المرجّح الجديد (مع سجل الأسعار). */
    async savePurchase(purchase) {
      const ctx = getContext();
      const [cashSessionId, cashId] = await Promise.all([openSessionId(), cashMethodId()]);
      return store.write(async (w) => {
        const seq = await nextSeq('purchase');
        const r = buildPurchase(purchase, { newId: uuid, now: clock(), prefix: ctx.prefix || 'A', seq, cashSessionId, cashMethodId: cashId, methodId: purchase.paid === 'transfer' ? await methodIdOf(w, purchase.method) : null, deviceId: ctx.deviceId });
        await w.put('invoices', r.invoice);
        for (const l of r.lines) await w.append('invoice_lines', l);
        for (const m of r.movements) await w.append('movements', m);
        for (const p of r.payments) await w.append('payments', p);
        for (const e of r.supplierEntries) await w.append('supplier_entries', e);
        if (serials) await serials.onPurchase(w, r.invoice, r.lines);
        for (const pid of new Set(r.movements.map((m) => m.product_id))) {
          // البضاعة دخلت المحل أو مخزنًا خارجيًا: متوسط التكلفة من مكان دخولها
          const [p, s] = await Promise.all([db.products.get(pid), purchase.branchId ? db.wh_stock.get([purchase.branchId, pid]) : db.stock.get(pid)]);
          const cost = p && s ? costFields(fineCost(s.avgCost, s.avgFine), 'cost_price') : null;
          if (cost && (cost.cost_price > 0 || cost.cost_milli) && (cost.cost_price !== p.cost_price || cost.cost_milli !== (p.cost_milli ?? null))) {
            if (cost.cost_price !== p.cost_price) await w.append('price_history', { product_id: pid, old_sell: p.sell_price, new_sell: p.sell_price, old_cost: p.cost_price, new_cost: cost.cost_price, reason: 'purchase' });
            await w.put('products', { ...p, ...cost });
          }
          // مقاس من موديل: تكلفته هي المقترحة للمقاسات التي تُضاف بعده
          const model = cost && p.parent_id ? await db.products.get(p.parent_id) : null;
          if (model && !model.deleted && cost.cost_price > 0 && model.cost_price !== cost.cost_price) await w.put('products', { ...model, ...modelCost(cost) });
        }
        await db.meta.delete('purchase:current');
        return { invoice: r.invoice, total: r.total };
      });
    },
    // ---------- مرتجع المشتريات ----------
    /** فواتير الشراء القائمة، الأحدث أولًا (لاختيار ما يُعاد منه). */
    async recentPurchases(limit = 100) {
      return (await db.invoices.where('type').equals('purchase').toArray()).filter((i) => !i.deleted && i.status !== 'void')
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
    },
    /** سطور فاتورة شراء مع ما أُعيد منها سابقًا وما يمكن إعادته والموجود منه الآن في مكانه. */
    async purchaseReturnable(invoiceId) {
      const invoice = await db.invoices.get(invoiceId);
      if (!invoice || invoice.deleted) throw invalid({ invoice: 'الفاتورة غير موجودة' });
      const saved = (await db.invoice_lines.where('invoice_id').equals(invoiceId).toArray()).sort((a, b) => (a.position || 0) - (b.position || 0));
      const lines = await currentLines(db, saved, { branchId: invoice.branch_id });
      const returns = (await db.invoices.where('type').equals('purchase_return').toArray()).filter((r) => r.original_invoice_id === invoiceId && !r.deleted && r.status !== 'void');
      let prev = [];
      for (const r of returns) prev.push(...(await db.invoice_lines.where('invoice_id').equals(r.id).toArray()));
      prev = await currentLines(db, prev, { branchId: invoice.branch_id });
      const stock = new Map();
      for (const l of lines) {
        const s = invoice.branch_id ? await db.wh_stock.get([invoice.branch_id, l.product_id]) : await db.stock.get(l.product_id);
        stock.set(l.product_id, s ? Math.max(0, s.qty) : 0);
      }
      const supplier = invoice.supplier_id ? await db.suppliers.get(invoice.supplier_id) : null;
      // prior: صافي وضريبة مرتجعاتها السابقة (ضريبة المرتجع التالي تُحسب تراكميًا)
      const prior = { net: returns.reduce((a, r) => a + (r.subtotal || 0), 0), tax: returns.reduce((a, r) => a + (r.tax || 0), 0) };
      // دُفعت بفيزا أو تحويل: ثمن المرتجع يرجع إليها لا إلى الدرج
      const paidBy = (await db.payments.where('invoice_id').equals(invoiceId).toArray()).find((p) => p.direction === 'out' && p.method_kind === 'transfer')?.method_id || null;
      return { invoice, lines, rows: purchaseReturnable(lines, prev), stock, supplier, prior, paidBy };
    },
    /** picks: [{ line, qty, serials? }] ؛ refund: 'credit' (ينزل مما عليك له) | 'cash' (ردّ ثمنها نقدًا) | 'transfer' (رجع إلى الفيزا أو التحويل الذي دُفعت به). */
    async returnPurchase(invoiceId, picks, refund) {
      const ctx = getContext();
      const { invoice, lines, rows, stock, prior, paidBy } = await repo.purchaseReturnable(invoiceId);
      for (const p of picks) {
        const row = rows.find((r) => r.line.id === p.line.id);
        if (!row || p.qty > row.returnable) throw invalid({ qty: 'الكمية أكبر مما يمكن إعادته' });
      }
      const [cashSessionId, cashId] = await Promise.all([openSessionId(), cashMethodId()]);
      try {
        return await store.write(async (w) => {
          const seq = await nextSeq('purchase_return');
          const done = new Map(picks.map((p) => [p.line.id, p.qty]));
          const r = buildPurchaseReturn(invoice, lines, picks.map((p) => ({ line: lines.find((l) => l.id === p.line.id), qty: p.qty, serials: p.serials })), refund, {
            newId: uuid, now: clock(), prefix: ctx.prefix || 'A', seq, cashSessionId, cashMethodId: cashId, methodId: paidBy, deviceId: ctx.deviceId,
            stockOf: (pid) => stock.get(pid) || 0, prior, rows, completes: rows.every((x) => (done.get(x.line.id) || 0) === x.returnable),
          });
          await w.put('invoices', r.invoice);
          for (const l of r.lines) await w.append('invoice_lines', l);
          for (const m of r.movements) await w.append('movements', m);
          for (const p of r.payments) await w.append('payments', p);
          for (const e of r.supplierEntries) await w.append('supplier_entries', e);
          if (serials) await serials.onReturn(w, invoice, r.invoice, r.lines);
          return { invoice: r.invoice, total: r.total, credit: r.credit, cash: r.cash, back: r.back };
        });
      } catch (e) { throw e.errors ? e : invalid({ qty: e.message }); }
    },

    // ---------- إلغاء فاتورة الشراء ----------
    /** ما يُعرض قبل الإلغاء: { problem (سبب المنع أو null), invoice, lines, supplier, refund, debt }. */
    async purchaseVoidPreview(invoiceId) {
      const d = await voidData(invoiceId);
      if (d.problem) return { problem: d.problem, invoice: d.invoice, lines: d.lines, supplier: d.supplier, refund: 0, other: 0, debt: 0 };
      const v = buildPurchaseVoid(d, { newId: uuid, now: clock(), cashSessionId: null });
      return { problem: null, invoice: d.invoice, lines: d.lines, supplier: d.supplier, refund: v.refund, other: v.other, methodId: d.payments.find((p) => p.direction === 'out' && p.method_kind !== 'cash')?.method_id || null, debt: v.debt };
    },
    /**
     * يلغي فاتورة شراء (لا تُحذف ولا تُعدَّل): البضاعة تخرج ومتوسط التكلفة يعود، ما دُفع نقدًا يرجع للدرج،
     * وقيدها في كشف التاجر يُلغى. reason إلزامي ويُحفظ مع من ألغى ومتى في سجل العمليات. يرجع { invoice, refund, debt }.
     */
    async voidPurchase(invoiceId, reason) {
      const why = String(reason || '').trim();
      if (!why) throw invalid({ reason: 'اكتب سبب الإلغاء' });
      const d = await voidData(invoiceId);
      if (d.problem) throw invalid({ invoice: d.problem });
      const cashSessionId = await openSessionId();
      return store.write(async (w) => {
        if ((await db.invoices.get(invoiceId))?.status === 'void') throw invalid({ invoice: 'هذه الفاتورة ملغاة من قبل' });
        const now = clock();
        // معرّفات مشتقة: جهازان ألغياها قبل أن يتزامنا لا يُخرجان البضاعة مرتين
        const v = buildPurchaseVoid(d, { newId: (id) => derivedUuid(`void:${id}`), now, cashSessionId });
        for (const m of v.movements) await w.appendOnce('movements', m);
        for (const p of v.payments) await w.appendOnce('payments', p);
        for (const e of v.supplierEntries) await w.appendOnce('supplier_entries', e);
        if (serials) await serials.onPurchaseVoid(w, d.invoice, d.lines);
        // تكلفة الصنف تعود إلى متوسطه بعد خروج بضاعة الفاتورة
        for (const pid of new Set(v.movements.map((m) => m.product_id))) {
          const [p, s] = await Promise.all([db.products.get(pid), d.invoice.branch_id ? db.wh_stock.get([d.invoice.branch_id, pid]) : db.stock.get(pid)]);
          const cost = p && s ? costFields(fineCost(s.avgCost, s.avgFine), 'cost_price') : null;
          if (cost && (cost.cost_price > 0 || cost.cost_milli) && (cost.cost_price !== p.cost_price || cost.cost_milli !== (p.cost_milli ?? null))) {
            if (cost.cost_price !== p.cost_price) await w.append('price_history', { product_id: pid, old_sell: p.sell_price, new_sell: p.sell_price, old_cost: p.cost_price, new_cost: cost.cost_price, reason: 'purchase_void' });
            await w.put('products', { ...p, ...cost });
          }
        }
        const invoice = await w.patch('invoices', d.invoice.id, { status: 'void' });
        await w.append('audit_log', {
          user_id: w.ctx.userId ?? null, action: 'purchase_void', entity: 'invoice', entity_id: d.invoice.id,
          data: { number: d.invoice.number, total: d.invoice.total, refund: v.refund, ...(v.other ? { other: v.other } : {}), debt: v.debt, reason: why }, created_at: now,
        });
        return { invoice, refund: v.refund, other: v.other, debt: v.debt };
      });
    },

    async loadDraft() { return (await db.meta.get('purchase:current'))?.value || null; },
    saveDraft(d) { return d && d.lines.length ? db.meta.put({ key: 'purchase:current', value: d }) : db.meta.delete('purchase:current'); },

    // ---------- التجار (الموردون) وما عليك لهم ----------
    // الرصيد لا يُحفظ: مجموع قيود التاجر (بضاعة بالدين +، رصيد سابق +، دفعة له −، مرتجع −).
    async suppliers() {
      const [ss, entries] = await Promise.all([db.suppliers.toArray(), db.supplier_entries.toArray()]);
      const by = new Map();
      for (const e of entries) { if (!by.has(e.supplier_id)) by.set(e.supplier_id, []); by.get(e.supplier_id).push(e); }
      return ss.filter((s) => !s.deleted).map((s) => {
        const all = by.get(s.id) || [];
        const balance = balanceOf(all);
        return { ...s, balance, oldestUnpaidAt: balance > 0 ? oldestUnpaidAt(effectiveEntries(all)) : null };
      }).sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'ar'));
    },
    searchSuppliers(list, query) {
      const q = normalizeArabic(query);
      if (!q) return list;
      const digits = normalizeBarcode(query).replace(/\D/g, '').replace(/^0+/, '');
      return list.filter((s) => normalizeArabic(s.name).includes(q) || (digits && s.phone && s.phone.replace(/\D/g, '').includes(digits)));
    },
    /** total: مجموع ما عليك للتجار، count: عددهم، credit: ما لك عندهم (دفعت أكثر أو مرتجع)، suppliers: عدد التجار كلهم. */
    async supplierTotals() {
      const all = await repo.suppliers();
      const owing = all.filter((s) => s.balance > 0);
      return { total: sum(owing, (s) => s.balance), count: owing.length, credit: sum(all.filter((s) => s.balance < 0), (s) => -s.balance), suppliers: all.length };
    },
    /** التاجر مع كشف حسابه (الأحدث أولًا، الملغى بعلامة) ورصيده وتاريخ أقدم دين لم تسدّده. */
    async supplier(id) {
      const s = await db.suppliers.get(id);
      if (!s || s.deleted) return null;
      const entries = await db.supplier_entries.where('supplier_id').equals(id).toArray();
      const effective = effectiveEntries(entries);
      return { ...s, balance: balanceOf(entries), entries: ledgerView(entries), raw: effective, oldestUnpaidAt: oldestUnpaidAt(effective) };
    },
    /** تاجر مسجّل بالاسم أو الجوال نفسه، غير exceptId: { row, by } أو null (domain/same.js). */
    async sameSupplier(data, exceptId = null) { return findSame(await repo.suppliers(), data, exceptId); },
    /**
     * تاجر جديد أو تعديله. opening (للجديد فقط): ما عليك له الآن من دفترك القديم — يُسجَّل «رصيد سابق».
     */
    async saveSupplier({ id, name, phone = null, note = null, opening = 0, customer_id = undefined }) {
      const n = String(name || '').trim();
      if (!n) throw invalid({ name: 'اكتب اسم التاجر' });
      if (!Number.isSafeInteger(opening) || opening < 0) throw invalid({ opening: 'الرصيد السابق غير صحيح' });
      const data = { name: n, phone: phone ? normalizeBarcode(phone) : null, note: note ? String(note).trim() : null, ...(customer_id !== undefined ? { customer_id } : {}) };
      if (id) return store.patch('suppliers', id, data);
      return store.write(async (w) => {
        const row = await w.put('suppliers', data);
        if (opening > 0) await w.append('supplier_entries', { supplier_id: row.id, type: 'opening', amount: opening });
        return row;
      });
    },
    // ---------- الزبون تاجر أيضًا ----------
    /** حساب التاجر المرتبط بهذا الزبون (برصيده) أو null. create: ينشئه باسمه ورقمه إن لم يوجد. */
    async supplierOfCustomer(customerId, { create = false } = {}) {
      const found = (await db.suppliers.toArray()).find((x) => x.customer_id === customerId && !x.deleted);
      if (found) return { ...found, balance: balanceOf(await db.supplier_entries.where('supplier_id').equals(found.id).toArray()) };
      if (!create) return null;
      const c = await db.customers.get(customerId);
      if (!c || c.deleted) throw invalid({ name: 'الزبون غير موجود' });
      const row = await repo.saveSupplier({ name: c.name, phone: c.phone, customer_id: c.id });
      return { ...row, balance: 0 };
    },
    /** الزبون المرتبط بهذا التاجر (برصيده) أو null. */
    async customerOfSupplier(supplier) {
      const c = supplier && supplier.customer_id ? await db.customers.get(supplier.customer_id) : null;
      if (!c || c.deleted) return null;
      return { ...c, balance: balanceOf(await db.customer_entries.where('customer_id').equals(c.id).toArray()) };
    },
    /**
     * مقاصّة بين حسابي الشخص: تخصم amount مما عليه لك ومما عليك له معًا، بلا نقد.
     * planId (اختياري): تُحسب من أقساط خطته — ما زاد على باقي الخطة يُخصم من دينه العام.
     * يرجع القيود المكتوبة { customer: [...], supplier } (لـ «تراجع»: undoOffset).
     */
    async offsetAccounts(customerId, amount, { planId = null, planLeft = 0 } = {}) {
      const sup = await repo.supplierOfCustomer(customerId);
      if (!sup) throw invalid({ amount: 'لا حساب تاجر مرتبط بهذا الزبون' });
      const owes = balanceOf(await db.customer_entries.where('customer_id').equals(customerId).toArray());
      const max = netPosition(owes, sup.balance).offset;
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'اكتب مبلغ المقاصّة' });
      if (amount > max) throw invalid({ amount: 'المبلغ أكبر مما يمكن مقاصّته' });
      const onPlan = planId ? Math.min(amount, Math.max(0, planLeft)) : 0;
      return store.write(async (w) => {
        const customer = [];
        if (onPlan > 0) customer.push(await w.append('customer_entries', { customer_id: customerId, type: 'payment', amount: -onPlan, note: `${OFFSET_NOTE} مع حسابه كتاجر (قسط)`, plan_id: planId }));
        if (amount - onPlan > 0) customer.push(await w.append('customer_entries', { customer_id: customerId, type: 'payment', amount: -(amount - onPlan), note: `${OFFSET_NOTE} مع حسابه كتاجر` }));
        const supplier = await w.append('supplier_entries', { supplier_id: sup.id, type: 'payment', amount: -amount, note: `${OFFSET_NOTE} مع حسابه كزبون` });
        return { customer, supplier };
      });
    },
    /**
     * المقاصّة كاملة من قيد أحد طرفيها: { customer: [...], supplier } أو null (أُلغيت، أو لم يُعرف طرفها الآخر).
     * القيود كُتبت معًا على جهاز واحد: وقتها متتالٍ ومجموع الطرفين متساوٍ.
     */
    async offsetOf(entry, side) {
      const near = (e) => Math.abs(Date.parse(e.created_at) - Date.parse(entry.created_at)) < 1000 && (e.device_id || null) === (entry.device_id || null);
      const pick = async (table) => { const all = await db.table(table).filter((e) => isOffsetEntry(e) || isVoidEntry(e)).toArray(); const gone = cancelledIds(all); return all.filter((e) => isOffsetEntry(e) && !gone.has(e.id)); };
      const [customers, suppliers] = [await pick('customer_entries'), (await pick('supplier_entries')).filter(near)];
      const linked = new Map((await db.suppliers.toArray()).map((s) => [s.id, s.customer_id]));
      for (const sup of suppliers) {
        if (side === 'supplier' ? sup.id !== entry.id : linked.get(sup.supplier_id) !== entry.customer_id) continue;
        const mine = customers.filter((e) => near(e) && e.customer_id === linked.get(sup.supplier_id));
        if (mine.length && sum(mine, (e) => e.amount) === sup.amount && (side === 'supplier' || mine.some((e) => e.id === entry.id))) return { customer: mine, supplier: sup };
      }
      return null;
    },
    /** تراجع عن مقاصّة: قيد عكسي لكل قيد منها، فتظهر «ملغاة» في الكشفين. */
    async undoOffset(r) {
      return store.write(async (w) => {
        if (cancelledIds(await db.supplier_entries.where('supplier_id').equals(r.supplier.supplier_id).toArray()).has(r.supplier.id)) throw invalid({ amount: 'هذه المقاصّة ملغاة من قبل' });
        // الرقم في المعرّف: كم مرة أُلغي من قبل ثم تُراجع عن إلغائه (كما في إلغاء القيد)
        const voidId = async (table, id) => derivedUuid(`void:${id}:${await db.table(table).filter((x) => x.note === `${VOID_PREFIX}${id}`).count()}`);
        for (const e of r.customer) await w.appendOnce('customer_entries', { id: await voidId('customer_entries', e.id), customer_id: e.customer_id, type: e.type, amount: -e.amount, note: `${VOID_PREFIX}${e.id}`, ...(e.plan_id ? { plan_id: e.plan_id } : {}) });
        await w.appendOnce('supplier_entries', { id: await voidId('supplier_entries', r.supplier.id), supplier_id: r.supplier.supplier_id, type: r.supplier.type, amount: -r.supplier.amount, note: `${VOID_PREFIX}${r.supplier.id}` });
      });
    },
    removeSupplier(id) { return store.remove('suppliers', id); },
    restoreSupplier(id) { return store.patch('suppliers', id, { deleted: false }); },

    /** دين جديد عليك للتاجر بلا فاتورة أصناف («أخذت بضاعة بـ 800»). لا يغيّر المخزون. */
    async addSupplierDebt(supplierId, amount, note = null, { at = null } = {}) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'اكتب مبلغ الدين' });
      return store.append('supplier_entries', { supplier_id: supplierId, type: 'adjustment', amount, note: note ? String(note).trim() || null : null, ...(at ? { created_at: at } : {}) });
    },

    /**
     * دفعة للتاجر: تنقص ما عليك له. نقدًا (الافتراضي) تخرج من الدرج؛ تحويل أو محفظة لا يمسّان الدرج.
     * chequeId: الشيك الراجع الذي تسدّده هذه الدفعة (domain/cheques.js). method: طريقة الدفع { id, kind } أو null = نقدًا. at: تاريخ الدفعة في كشف التاجر إن دُفعت في يوم سابق (null = الآن).
     */
    async paySupplier(supplierId, amount, { method = null, note = null, at = null, chequeId = null } = {}) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'اكتب مبلغ الدفعة' });
      const [cashSessionId, cashId] = await Promise.all([openSessionId(), cashMethodId()]);
      return store.write((w) => writeSupplierPayment(w, { supplierId, amount, method, note, cashSessionId, cashId, entryAt: at, chequeId }));
    },

    /**
     * حذف قيد يدوي (دين أو دفعة أو رصيد سابق): لا يُمحى شيء، بل يُضاف قيد عكسي، والدفعة تُصحَّح في الدرج أيضًا.
     * يرجع القيد العكسي (لـ «تراجع»: voidSupplierEntry عليه يعيد الأصلي).
     */
    async voidSupplierEntry(entry) {
      const cashSessionId = await openSessionId();
      return store.write((w) => writeSupplierVoid(w, entry, cashSessionId));
    },

    /**
     * تعديل مبلغ قيد يدوي أو ملاحظته أو تاريخه = إلغاؤه + قيد جديد مكانه، في معاملة واحدة.
     * at: التاريخ الجديد في الكشف (null = يبقى تاريخه الأصلي).
     */
    async editSupplierEntry(entry, amount, note = null, { at = null } = {}) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'اكتب المبلغ' });
      const entryAt = at || entry.created_at;
      const [cashSessionId, cashId] = await Promise.all([openSessionId(), cashMethodId()]);
      const cleanNote = note === null ? entry.note : (keepHistory(entry, String(note).trim()) || null);
      return store.write(async (w) => {
        const covered = !!(await coverOf(entry.payment_id));
        await writeSupplierVoid(w, entry, cashSessionId);
        if (entry.type === 'payment') {
          const orig = entry.payment_id ? await db.payments.get(entry.payment_id) : null;
          const method = orig && orig.method_kind === 'transfer' ? { id: orig.method_id, kind: 'transfer' } : covered ? { kind: 'cash', pocket: true } : null;
          // السند المعدَّل يحتفظ برقمه
          return writeSupplierPayment(w, { supplierId: entry.supplier_id, amount, method, note: cleanNote, cashSessionId, cashId, entryAt, number: orig ? orig.number : null, chequeId: chequeOfPayment(orig) });
        }
        const sign = entry.amount < 0 ? -1 : 1;
        return w.append('supplier_entries', { supplier_id: entry.supplier_id, type: entry.type, amount: sign * amount, note: cleanNote, created_at: entryAt });
      });
    },

    // ---------- التنبيهات ----------
    async productsWithStock() {
      const [products, stock] = await Promise.all([db.products.toArray(), db.stock.toArray()]);
      const st = new Map(stock.map((s) => [s.product_id, s]));
      // الموديل ليس بضاعة: مقاساته هي الأصناف. يظهر فقط إن بقيت عليه كمية (باعه جهاز بإصدار أقدم) حتى تُصحَّح
      return products.filter((p) => !p.deleted && !(isModel(p) && !st.get(p.id)?.qty)).map((p) => ({ ...p, qty: st.get(p.id)?.qty ?? 0, tracked: st.has(p.id), ...avgFields(st.get(p.id), p), last_sale_at: st.get(p.id)?.last_sale_at ?? null }));
    },
    /** المباع من كل صنف منذ تاريخ (بالوحدة الأساسية وبالألف، بعد طرح المرتجع): Map(product_id → qty) */
    async soldSince(fromIso) {
      const ms = await db.movements.where('created_at').aboveOrEqual(fromIso).toArray();
      const out = new Map();
      for (const m of ms) {
        if (m.type !== 'sale' && m.type !== 'sale_return') continue;
        out.set(m.product_id, (out.get(m.product_id) || 0) - m.qty);
      }
      return out;
    },
    /** المساعد: ما يخلص قريبًا (بسرعة البيع) والراكد (بقيمته). */
    async assistant({ now = Date.now() } = {}) {
      const products = await repo.productsWithStock();
      const sold = await repo.soldSince(new Date(now - VELOCITY_DAYS * 86400000).toISOString());
      return { soon: reorderPlan(products, sold, { now }), dead: deadStock(products, { now }) };
    },
    async alerts({ expiry = true } = {}) {
      const products = await repo.productsWithStock();
      if (!expiry) return stockAlerts(products, { expiry });
      // أقرب تاريخ من الدفعات (المحل والمخازن)، لا تاريخ البطاقة وحده؛ expiring_qty = ما ينتهي قريبًا منه
      const near = expirySummary(await repo.expiries({ products }));
      const dated = products.map((p) => { const x = near.get(p.id); return { ...p, expiry_date: x ? x.date : null, expiring_qty: x ? x.soon : 0 }; });
      return stockAlerts(dated, { expiry });
    },

    // ---------- تواريخ الصلاحية بالدفعات (domain/lots.js) ----------
    /** دفعات الأصناف التي لها حركات مؤرخة: Map(product_id → Map(branch_id أو '' → [{ date, qty, at }])). productId لصنف واحد. */
    async lots(productId = null) {
      const dated = productId
        ? await db.movements.where('product_id').equals(productId).toArray()
        : await db.movements.where('expiry_date').above('').toArray();
      if (productId) return lotsByPlace(dated.some((m) => m.expiry_date) ? dated : []);
      const ids = [...new Set(dated.map((m) => m.product_id))];
      return ids.length ? lotsByPlace(await rowsBy(db, 'movements', 'product_id', ids)) : new Map();
    },
    /** كل ما له تاريخ وفيه كمية، الأقرب أولًا: [{ p, branch_id, date, qty, days, undated }]. days: ما ينتهي خلالها فقط. */
    async expiries({ products = null, days = null } = {}) {
      const [ps, lots, shop, wh, branches] = await Promise.all([
        products || repo.productsWithStock(), repo.lots(), db.stock.toArray(), db.wh_stock.toArray(), db.branches.toArray()]);
      const gone = new Set(branches.filter((b) => b.deleted).map((b) => b.id));
      const rows = expiryRows(ps, { lots, qty: [...shop, ...wh], today: localDay(new Date(clock())) }).filter((r) => !gone.has(r.branch_id));
      return days === null ? rows : expiringSoon(rows, days);
    },
    /** ملخص صنف لشاشة البيع: Map(product_id → { date, expired (في المحل), expired_date, rest }). */
    async expiryState() {
      const stock = new Map((await db.stock.toArray()).map((s) => [s.product_id, s.qty]));
      return expirySummary(await repo.expiries(), stock);
    },
    /** دفعات صنف واحد في كل أماكنه: [{ branch_id, date, qty, undated }]. بلا حركات مؤرخة: كميته بتاريخ بطاقته إن كُتب. */
    async productLots(productId) {
      const p = await db.products.get(productId);
      const places = (await repo.lots(productId)).get(productId);
      const out = [];
      if (places) for (const [b, list] of places) for (const l of sortLots(list)) out.push({ branch_id: b || null, date: l.date || p.expiry_date || null, qty: l.qty, undated: !l.date });
      else {
        const [s, wh] = await Promise.all([db.stock.get(productId), db.wh_stock.where('product_id').equals(productId).toArray()]);
        for (const x of [{ ...s, branch_id: null }, ...wh]) if (x.qty > 0) out.push({ branch_id: x.branch_id || null, date: p.expiry_date || null, qty: x.qty, undated: true });
      }
      return out;
    },
    /** كم بقي من تاريخ (date = null: ما بلا تاريخ) في مكان. */
    async lotQty(productId, branchId, date) {
      const places = (await repo.lots(productId)).get(productId);
      if (places) return (places.get(branchId || '') || []).find((l) => (l.date || null) === (date || null))?.qty || 0;
      if (date) return 0;
      const s = branchId ? await db.wh_stock.get([branchId, productId]) : await db.stock.get(productId);
      return s ? Math.max(0, s.qty) : 0;
    },
    /**
     * تصحيح تاريخ كمية: من تاريخ إلى آخر (null = بلا تاريخ). خروج ودخول بالكمية والتكلفة نفسيهما، فلا يتغير المخزون ولا الدفاتر.
     * يُستعمل أيضًا حين «ليست على الرف»: ما بِيع فعلًا كان من هذا التاريخ لا من غيره.
     */
    async redate(productId, { from = null, to = null, qty, branchId = null }) {
      const a = from ? cleanDay(from) : null, b = to ? cleanDay(to) : null;
      if ((from && !a) || (to && !b)) throw invalid({ date: 'التاريخ غير صحيح' });
      if (a === b) throw invalid({ date: 'هذا هو التاريخ نفسه' });
      if (!Number.isSafeInteger(qty) || qty <= 0) throw invalid({ qty: 'اكتب الكمية' });
      const have = await repo.lotQty(productId, branchId, a);
      if (qty > have) throw invalid({ qty: `الموجود بهذا التاريخ ${formatQty(have)} فقط` });
      const [p, s] = await Promise.all([db.products.get(productId), branchId ? db.wh_stock.get([branchId, productId]) : db.stock.get(productId)]);
      const now = clock(), ref = uuid();
      const base = { product_id: productId, branch_id: branchId || null, ...knownCostFields(knownFine(s, p)), ref_type: EXPIRY_REF, ref_id: ref, note: 'تصحيح تاريخ الصلاحية' };
      return store.write(async (w) => {
        await w.append('movements', { ...base, type: 'transfer_out', qty: -qty, expiry_date: a, created_at: now });
        await w.append('movements', { ...base, type: 'transfer_in', qty, expiry_date: b, created_at: new Date(Date.parse(now) + 1).toISOString() });
        return ref;
      });
    },
    /** فاتورة الشراء التي دخلت بها هذه الدفعة (الأحدث)، للمرتجع إلى التاجر. */
    async lotPurchase(productId, date, branchId = null) {
      const ms = (await db.movements.where('product_id').equals(productId).toArray())
        .filter((m) => m.type === 'purchase' && m.ref_type === 'invoice' && (m.expiry_date || null) === (date || null) && (m.branch_id || null) === (branchId || null))
        .sort((x, y) => (x.created_at < y.created_at ? 1 : -1));
      for (const m of ms) { const i = await db.invoices.get(m.ref_id); if (i && !i.deleted && i.status !== 'void') return i; }
      return null;
    },

    // ---------- التالف ----------
    /** units: أجهزة تالفة بأرقامها (domain/serials.js) — تخرج مع كميتها. */
    async damage(productId, qty, note = null, units = [], { date = undefined, branchId = null } = {}) {
      if (!Number.isSafeInteger(qty) || qty <= 0) throw invalid({ qty: 'اكتب الكمية التالفة' });
      const s = branchId ? await db.wh_stock.get([branchId, productId]) : await db.stock.get(productId);
      const p = await db.products.get(productId);
      // date: من دفعة بعينها (null = ممّا بلا تاريخ). بلا تحديد: المنتهي أولًا (domain/lots.js)
      const lot = date === undefined ? {} : { expiry_date: date || null, ...(date ? {} : { ref_type: EXPIRY_REF }) };
      if (date !== undefined) { const have = await repo.lotQty(productId, branchId, date); if (qty > have) throw invalid({ qty: `الموجود بهذا التاريخ ${formatQty(have)} فقط` }); }
      // «9» بدل «5»: التالف لا يزيد على الموجود. محل لا يتابع كمية الصنف (صفر أو أقل) يسجّل ما تلف كما هو
      if (s && s.qty > 0 && qty > s.qty) throw invalid({ qty: `الموجود ${formatQty(s.qty)} فقط — صحّح الكمية بالجرد إن كان أكثر` });
      if (units.length * 1000 > qty) throw invalid({ qty: 'الأجهزة المختارة أكثر من الكمية' });
      if (serials && units.length) return serials.damage(productId, units, qty, note);
      return store.append('movements', { product_id: productId, type: 'damage', qty: signedQty('damage', qty), ...knownCostFields(knownFine(s, p)), ...lot, branch_id: branchId || null, note });
    },

    // ---------- المخازن الخارجية ----------
    // المخزن سجل في branches (غير الرئيسي). حركاته تحمل branch_id، فلا تدخل في مخزون المحل الذي يُباع منه.
    async warehouses() {
      const [branches, stock, products] = await Promise.all([db.branches.toArray(), db.wh_stock.toArray(), db.products.toArray()]);
      const prod = new Map(products.filter((p) => !p.deleted).map((p) => [p.id, p]));
      return branches.filter((b) => !b.deleted && !b.is_main).map((b) => {
        const rows = stock.filter((s) => s.branch_id === b.id && s.qty > 0 && prod.has(s.product_id));
        return { ...b, items: rows.length, value: rows.reduce((a, s) => a + costValue(s.qty, knownFine(s, prod.get(s.product_id))), 0) };
      }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    },
    async saveWarehouse({ id = null, name }) {
      const n = String(name || '').trim();
      if (!n) throw invalid({ name: 'اكتب اسم المخزن' });
      const same = (await db.branches.toArray()).find((b) => !b.deleted && !b.is_main && b.name === n && b.id !== id);
      if (same) throw invalid({ name: 'يوجد مخزن بهذا الاسم' });
      return id ? store.patch('branches', id, { name: n }) : store.put('branches', { name: n, is_main: false });
    },
    /** لا يُحذف مخزن فيه بضاعة: انقلها أو صفّرها أولًا. */
    async removeWarehouse(id) {
      if ((await db.wh_stock.where('branch_id').equals(id).toArray()).some((s) => s.qty > 0)) throw invalid({ name: 'في المخزن بضاعة — انقلها إلى المحل أولًا' });
      return store.remove('branches', id);
    },
    /** أصناف مكان مع كمياتها: branchId = مخزن، أو null = المحل. كل الأصناف (حتى ما كميته صفر) للاختيار منها. */
    async stockAt(branchId = null) {
      if (!branchId) return repo.productsWithStock();
      const [products, stock] = await Promise.all([db.products.toArray(), db.wh_stock.where('branch_id').equals(branchId).toArray()]);
      const st = new Map(stock.map((s) => [s.product_id, s]));
      return products.filter((p) => !p.deleted && !(isModel(p) && !st.get(p.id)?.qty)).map((p) => ({ ...p, qty: st.get(p.id)?.qty ?? 0, ...avgFields(st.get(p.id), p) }));
    },
    /** كمية صنف وتكلفته حيث يبيع من يستعمل الجهاز: سيارته إن كان مندوبًا، وإلا المحل. */
    async stockHere(productId) {
      const place = getContext().place;
      const s = await db.stock.get(productId);
      if (!place) return s;
      const w = await db.wh_stock.get([place, productId]);
      return { ...(s || {}), ...(w && w.avgCost ? { avgCost: w.avgCost, avgFine: w.avgFine ?? null } : {}), product_id: productId, qty: w ? w.qty : 0 };
    },
    /** كمية كل صنف في المخازن كلها: Map(product_id → [{ branch_id, qty }]) — لعرض «في المخزن 40» بجانب مخزون المحل. */
    async warehouseQty() {
      const out = new Map();
      for (const s of await db.wh_stock.toArray()) {
        if (s.qty <= 0) continue;
        if (!out.has(s.product_id)) out.set(s.product_id, []);
        out.get(s.product_id).push({ branch_id: s.branch_id, qty: s.qty });
      }
      return out;
    },
    /**
     * يضبط الكمية الموجودة فعلًا من صنف في مخزن (بضاعة موجودة من قبل، أو تصحيح): حركة بالفرق.
     * أول إدخال = رصيد افتتاحي بتكلفة الصنف.
     */
    async setWarehouseQty(branchId, productId, actual) {
      if (!Number.isSafeInteger(actual) || actual < 0) throw invalid({ qty: 'اكتب الكمية الموجودة في المخزن' });
      const [p, s] = await Promise.all([db.products.get(productId), db.wh_stock.get([branchId, productId])]);
      if (!p || p.deleted) throw invalid({ qty: 'الصنف غير موجود' });
      const diff = actual - (s ? s.qty : 0);
      if (diff === 0) return null;
      const first = !s;
      return store.append('movements', {
        branch_id: branchId, product_id: productId, type: first ? 'opening' : 'adjustment', qty: first ? signedQty('opening', diff) : diff,
        ...knownCostFields(knownFine(s, p)), note: first ? 'بضاعة موجودة في المخزن' : 'تصحيح كمية المخزن',
      });
    },
    /**
     * نقل بضاعة: from / to = معرّف مخزن أو null للمحل. lines: [{ product_id, name, qty }].
     * لا يُنقل أكثر من الموجود في المصدر. يرجع { transferId, count }.
     */
    async transfer({ from = null, to = null, lines, note = null }) {
      const full = [];
      for (const l of lines) {
        const [p, s] = await Promise.all([db.products.get(l.product_id), from ? db.wh_stock.get([from, l.product_id]) : db.stock.get(l.product_id)]);
        const available = s ? Math.max(0, s.qty) : 0;
        const row = { ...l, available, ...costFields(knownFine(s, p)) };
        // بضاعة لها تواريخ: تُنقل بتواريخها، الأقرب انتهاءً أولًا
        const lots = l.qty <= available ? (await repo.lots(l.product_id)).get(l.product_id)?.get(from || '') || [] : [];
        const parts = pickLots(lots, l.qty, { day: localDay(new Date(clock())) }).filter((x) => x.date);
        for (const x of parts) full.push({ ...row, qty: x.qty, expiry_date: x.date });
        const rest = l.qty - parts.reduce((a, x) => a + x.qty, 0);
        if (rest || !parts.length) full.push({ ...row, qty: rest });
      }
      const r = buildTransfer({ lines: full, from, to, note: note ? String(note).trim() || null : null }, { newId: uuid, now: clock() });
      await store.write(async (w) => { for (const m of r.movements) await w.append('movements', m); });
      return { transferId: r.transferId, count: new Set(full.map((l) => l.product_id)).size };
    },
    /** آخر عمليات النقل، مع أسماء الأصناف. */
    async transfers(limit = 30) {
      const [ms, products] = await Promise.all([db.movements.where('[ref_type+ref_id]').between(['transfer', ''], ['transfer', '\uffff']).toArray(), db.products.toArray()]);
      const names = new Map(products.map((p) => [p.id, p]));
      return transferHistory(ms).slice(0, limit).map((t) => ({ ...t, items: t.items.map((i) => ({ ...i, name: names.get(i.product_id)?.name || 'صنف محذوف', unit: names.get(i.product_id)?.unit || 'piece' })) }));
    },

    // ---------- الجرد ----------
    /**
     * counted: [{ product_id, name, recorded, actual, unit_cost, at }] — ينشئ حركات تسوية بالفروق ويحفظ سجل الجرد.
     * at: وقت العدّ. ما بيع أو دخل بعده ليس فرقًا: عُدّ 9 ثم بيع 3 ← الموجود 6 لا 9.
     */
    async applyCount(counted) {
      // المسجّل وقت العدّ = الموجود الآن − حركاته بعد العدّ (ويشمل ما بيع قبله ووصل من جهاز آخر بعده)
      const fresh = [];
      for (const c of counted) {
        const s = await db.stock.get(c.product_id);
        const after = c.at ? sum((await db.movements.where('product_id').equals(c.product_id).toArray()).filter((m) => !m.branch_id && m.created_at > c.at), (m) => m.qty) : 0;
        // متوسط صفر (بِيع قبل أن يُسجَّل له مخزون): تكلفة البطاقة، فلا تُقيَّد الزيادة بلا قيمة
        fresh.push({ ...c, recorded: (s ? s.qty : 0) - after, ...costFields(knownFine(s, { cost_price: c.unit_cost, cost_milli: c.cost_milli })) });
      }
      const sm = countSummary(fresh);
      return store.write(async (w) => {
        const count = await w.put('stock_counts', { status: 'applied', diff_value: sm.diffValue, applied_at: clock(), note: `${sm.rows.length} صنف` });
        for (const r of sm.changed) {
          await w.append('movements', { product_id: r.product_id, type: 'adjustment', qty: r.diff, unit_cost: r.unit_cost, cost_milli: r.cost_milli, ref_type: 'stock_count', ref_id: count.id, note: 'جرد' });
        }
        await db.meta.delete('count:current');
        return { diffValue: sm.diffValue, changed: sm.changed.length, counted: sm.rows.length };
      });
    },
    async loadCount() { return (await db.meta.get('count:current'))?.value || []; },
    saveCount(items) { return items.length ? db.meta.put({ key: 'count:current', value: items }) : db.meta.delete('count:current'); },
  };
  return repo;
}
