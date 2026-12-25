// حفظ البيع والمرتجع والسلال المعلّقة على الجهاز. كل بيع معاملة واحدة: الفاتورة وسطورها والدفعات
// وحركات المخزون وقيد دين الزبون — إما كلها أو لا شيء. رقم الفاتورة من عدّاد هذا الجهاز (A-0001…).
import { buildSale, buildReturn, returnableLines, creditLeft, buildVoid, voidProblem } from '../../domain/cart.js';
import { removedLog } from '../../domain/removed.js';
import { priorReturns } from '../../domain/tax.js';
import { uuid, derivedUuid } from '../../core/ids.js';
import { currentLines } from '../../core/links.js';
import { doubleEdits, invoiceArrived } from '../../domain/invoice.js';
import { openSessionId as sessionIdFor } from '../cash/session.js';

/** هل يُكمل هذا المرتجع كل ما بقي من الفاتورة؟ */
export function completesReturn(rows, picks) {
  const q = new Map(picks.map((p) => [p.line.id, p.qty]));
  return rows.every((r) => (q.get(r.line.id) || 0) === r.returnable);
}

/** loyalty: مستودع نقاط الولاء (اختياري) — نقاط الفاتورة تُكتب وتنعكس داخل معاملتها. transfers: إشعارات التحويل، وserials: أرقام الأجهزة، مثلها. */
export function createSaleRepo({ db, store, getContext, clock, loyalty = null, transfers = null, serials = null }) {
  async function nextSeq(type) {
    const key = `seq:${type}`;
    const seq = ((await db.meta.get(key))?.value || 0) + 1;
    await db.meta.put({ key, value: seq });
    return seq;
  }

  async function openSessionId() {
    return sessionIdFor(db, getContext(), { sameDevice: true });
  }

  async function writeAll(w, r) {
    await w.put('invoices', r.invoice);
    for (const l of r.lines) await w.append('invoice_lines', l);
    for (const p of r.payments) await w.append('payments', p);
    for (const m of r.movements) await w.append('movements', m);
    for (const e of r.customerEntries) await w.append('customer_entries', e);
  }

  /** الفاتورة وكل ما كُتب معها (للإلغاء): سطورها ودفعاتها وقيد دينها ومرتجعاتها. */
  async function invoiceData(invoiceId) {
    const invoice = await db.invoices.get(invoiceId);
    if (!invoice) return { invoice: null, lines: [], payments: [], entries: [], returns: [] };
    const [lines, payments, entries, returns] = await Promise.all([
      db.invoice_lines.where('invoice_id').equals(invoiceId).toArray(),
      db.payments.where('invoice_id').equals(invoiceId).toArray(),
      invoice.customer_id ? db.customer_entries.where('customer_id').equals(invoice.customer_id).toArray() : [],
      returnsOf(invoiceId),
    ]);
    const old = await backdatedLog(invoiceId);
    return {
      invoice, lines: await currentLines(db, lines.sort((a, b) => (a.position || 0) - (b.position || 0)), { enteredAt: old?.created_at, branchId: invoice.branch_id || null }), payments, entries: entries.filter((e) => e.invoice_id === invoiceId), returns,
      backdated: !!old,
    };
  }
  /** سطر «أُدخلت بتاريخ قديم» في سجل العمليات لهذه الفاتورة، أو null. */
  async function backdatedLog(invoiceId) {
    return (await db.audit_log.where('entity_id').equals(invoiceId).toArray()).find((a) => a.action === 'invoice_backdated' && a.entity === 'invoice') || null;
  }
  async function returnsOf(invoiceId) {
    return (await db.invoices.where('type').equals('sale_return').toArray()).filter((r) => r.original_invoice_id === invoiceId && !r.deleted && r.status !== 'void');
  }
  async function voidable(invoiceId) {
    const d = await invoiceData(invoiceId);
    const problem = voidProblem(d.invoice, d.returns);
    if (problem) throw new Error(problem);
    return d;
  }
  /** داخل معاملة: الحركات العكسية + الفاتورة تصير ملغاة + سطر في سجل العمليات (من ومتى). */
  async function writeVoid(w, d, { now, cashSessionId, action }) {
    // داخل المعاملة: نافذتان أو ضغطتان لا تلغيان الفاتورة مرتين (بضاعة ترجع مرتين ونقد يُرد مرتين)
    if ((await db.invoices.get(d.invoice.id))?.status === 'void') throw new Error('هذه الفاتورة ملغاة من قبل');
    // معرّف كل حركة عكسية مشتق من أصلها: جهازان ألغيا الفاتورة نفسها بلا إنترنت يكتبان الحركات نفسها لا ضعفها
    const v = buildVoid(d, { newId: (id) => derivedUuid(`void:${id}`), now, cashSessionId, at: d.backdated ? d.invoice.created_at : null });
    for (const p of v.payments) await w.appendOnce('payments', p);
    for (const m of v.movements) await w.appendOnce('movements', m);
    for (const e of v.customerEntries) await w.appendOnce('customer_entries', e);
    if (loyalty) await loyalty.onVoid(w, d.invoice);
    if (serials) await serials.onVoid(w, d.invoice, d.lines);
    const invoice = await w.patch('invoices', d.invoice.id, { status: 'void' });
    await w.appendOnce('audit_log', {
      // حسم التعديل المزدوج يكتبه كل جهاز وحده: سطر واحد في السجل
      id: action === 'invoice_duplicate' ? derivedUuid(`dup:${d.invoice.id}`) : uuid(),
      user_id: w.ctx.userId ?? null, action, entity: 'invoice', entity_id: d.invoice.id,
      data: { number: d.invoice.number, total: d.invoice.total, refund: v.refund, credit: v.credit }, created_at: now,
    });
    return { invoice, refund: v.refund, credit: v.credit };
  }

  const repo = {
    async paymentMethods() {
      return (await db.payment_methods.orderBy('sort').toArray()).filter((m) => !m.deleted && m.active);
    },

    /**
     * يحفظ البيع. يرجع { invoice, change, profit }.
     * sale.inTx(w, r): خطوة إضافية داخل المعاملة بعد كتابة الفاتورة (تسليم طلبية).
     * sale.removed = ما أُزيل من السلة قبل الدفع (domain/removed.js): سطر واحد في سجل العمليات مع الفاتورة.
     * sale.points = نقاط ولاء تُصرف على الفاتورة (قيمتها داخلة في sale.discount — domain/loyalty.js redeemPlan).
     * sale.gift = الفاتورة على بطاقة هدية: لا نقاط لها (domain/gifts.js). sale.coupon = رمز قسيمة الخصم.
     * sale.replaces = رقم فاتورة تُعدَّل: تُلغى الأصلية وتُحفظ هذه مكانها برقمها وتاريخها — في المعاملة نفسها.
     */
    async checkout(sale) {
      const ctx = getContext();
      const cashSessionId = await openSessionId();
      const old = sale.replaces ? await voidable(sale.replaces) : null;
      // فاتورة قديمة: sale.at (ISO قبل اليوم). تعديل فاتورة قديمة يبقى بتاريخها.
      const at = old ? (old.backdated ? old.invoice.created_at : null) : sale.at || null;
      if (at && !(at < new Date(new Date(clock()).setHours(0, 0, 0, 0)).toISOString())) throw new Error('تاريخ الفاتورة القديمة قبل اليوم');
      return store.write(async (w) => {
        const now = clock();
        const red = old && loyalty ? await loyalty.redeemedOn(old.invoice) : null;
        if (old) await writeVoid(w, old, { now, cashSessionId, action: 'invoice_edit' });
        const seq = old ? old.invoice.seq : await nextSeq('sale');
        const r = buildSale(sale, {
          newId: uuid, now, prefix: ctx.prefix || 'A', seq,
          currency: sale.currency || (old ? old.invoice.currency : 'ILS'), cashSessionId, deviceId: ctx.deviceId,
          replaces: old ? old.invoice : null, at,
          // المعدَّلة تبقى من مكانها الأول: مدير يصحّح فاتورة مندوب لا ينقل بضاعتها من المحل
          branchId: old ? old.invoice.branch_id || null : ctx.place || null,
        });
        await writeAll(w, r);
        if (serials) await serials.onSale(w, r.invoice, r.lines); // جهاز بِيع من قبل يلغي البيع كله
        if (transfers) {
          for (const n of r.notices) await transfers.write(w, n.id, n.notice);
          if (old) await transfers.carry(w, old.payments, r.payments, new Set(r.notices.map((n) => n.id)));
        }
        // تسليم طلبية من دفتر الطلبيات: تُغلق على هذه الفاتورة في المعاملة نفسها (فشلها يلغي البيع)
        if (sale.inTx) await sale.inTx(w, r);
        // نقاط الولاء: صرف sale.points (إن طُلب) وكسب هذه الفاتورة — نقاط لا تكفي تلغي البيع كله
        const points = loyalty && !sale.gift ? await loyalty.onSale(w, r.invoice, { redeem: sale.points || 0 }) : null;
        if (red) await loyalty.onEdit(w, old.invoice, r.invoice, red);
        if (at) {
          await w.append('audit_log', {
            user_id: w.ctx.userId ?? null, action: 'invoice_backdated', entity: 'invoice', entity_id: r.invoice.id,
            data: { number: r.invoice.number, total: r.invoice.total, at }, created_at: now,
          });
        }
        const gone = removedLog(sale.removed || [], { number: r.invoice.number });
        if (gone) await w.append('audit_log', { user_id: w.ctx.userId ?? null, action: 'cart_removed', entity: 'invoice', entity_id: r.invoice.id, data: gone, created_at: now });
        await db.meta.delete('cart:current');
        return { invoice: r.invoice, change: r.change, profit: r.profit, points };
      });
    },

    /** سلة أُفرغت كلها بلا بيع: ما كان فيها يُكتب في سجل العمليات. */
    async logRemoved(items) {
      const data = removedLog(items);
      return data ? store.append('audit_log', { user_id: getContext().userId ?? null, action: 'cart_removed', entity: 'cart', entity_id: null, data }) : null;
    },

    // ---------- إلغاء الفاتورة وتعديلها ----------
    /** ما يُعرض قبل الإلغاء أو التعديل: { problem (سبب المنع أو null), invoice, lines, refund, credit }. */
    async voidPreview(invoiceId) {
      const d = await invoiceData(invoiceId);
      const problem = voidProblem(d.invoice, d.returns);
      if (problem) return { problem, invoice: d.invoice, lines: d.lines, refund: 0, credit: 0 };
      const v = buildVoid(d, { newId: uuid, now: clock(), cashSessionId: null, at: d.backdated ? d.invoice.created_at : null });
      return { problem: null, invoice: d.invoice, lines: d.lines, refund: v.refund, credit: v.credit };
    },
    /** يلغي فاتورة بيع: البضاعة ترجع، ما دُفع يخرج من الصندوق، ودين الزبون ينزل. يرجع { invoice, refund, credit }. */
    async voidInvoice(invoiceId) {
      const d = await voidable(invoiceId);
      const cashSessionId = await openSessionId();
      return store.write((w) => writeVoid(w, d, { now: clock(), cashSessionId, action: 'invoice_void' }));
    },
    /**
     * بعد المزامنة: فاتورة عُدّلت على جهازين بلا إنترنت لها بديلان قائمان. يبقى آخر تعديل (كما في كل السجلات) ويُلغى
     * الآخر بإلغائه المعتاد: بضاعته ونقده ودينه ونقاطه ترجع، ويبقى في «الملغاة». كل جهاز يحسمها وحده بالنتيجة نفسها:
     * الترتيب من وقت سطورها (لا يتغير)، والحركات العكسية بمعرّفات مشتقة. لا يُحسم ما لم يصل كاملًا، ولا ما رُجع منه شيء.
     * يرجع أرقام الفواتير التي حُسمت.
     */
    async settleDoubleEdits() {
      const done = [];
      for (const group of doubleEdits(await db.invoices.where('type').equals('sale').toArray())) {
        const all = await Promise.all(group.map((i) => invoiceData(i.id)));
        if (all.some((d) => d.returns.length || !invoiceArrived(d))) continue;
        const key = (d) => `${d.lines.reduce((a, l) => (l.created_at > a ? l.created_at : a), '')}:${d.invoice.id}`;
        all.sort((a, b) => (key(a) < key(b) ? 1 : -1));
        const cashSessionId = await openSessionId();
        try {
          await store.write(async (w) => { for (const d of all.slice(1)) await writeVoid(w, d, { now: clock(), cashSessionId, action: 'invoice_duplicate' }); });
          done.push(all[0].invoice.number);
        } catch (err) {
          console.warn('settleDoubleEdits', err); // سنة مقفلة أو اشتراك منتهٍ: تبقى كما هي وتُجرَّب لاحقًا
        }
      }
      return done;
    },
    /** من ألغى الفاتورة أو عدّلها ومتى (من سجل العمليات): { action, user_id, created_at } أو null. */
    async voidInfo(invoiceId) {
      const rows = (await db.audit_log.where('entity_id').equals(invoiceId).toArray()).filter((a) => a.entity === 'invoice' && a.action !== 'invoice_backdated');
      return rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0] || null;
    },

    // ---------- السلة الحالية (تبقى لو أُغلق التطبيق فجأة) ----------
    async loadCurrent() { return (await db.meta.get('cart:current'))?.value || null; },
    saveCurrent(cart) { return cart && cart.lines.length ? db.meta.put({ key: 'cart:current', value: cart }) : db.meta.delete('cart:current'); },

    // ---------- السلال المعلّقة ----------
    async hold(cart, label = null) {
      const id = uuid();
      await db.held.put({ id, created_at: clock(), label, cart });
      return id;
    },
    async listHeld() { return db.held.orderBy('created_at').toArray(); },
    async takeHeld(id) {
      const h = await db.held.get(id);
      await db.held.delete(id);
      return h ? h.cart : null;
    },

    // ---------- الفواتير والمرتجع ----------
    async recentSales(limit = 50) {
      return (await db.invoices.orderBy('created_at').reverse().limit(limit * 3).toArray())
        .filter((i) => i.type === 'sale' && !i.deleted && i.status !== 'void').slice(0, limit);
    },
    /** فاتورة أُدخلت بتاريخ قديم: { at, entered: متى أُدخلت, user_id } أو null. */
    async backdated(invoiceId) {
      const a = await backdatedLog(invoiceId);
      return a ? { at: a.data?.at || null, entered: a.created_at, user_id: a.user_id ?? null } : null;
    },

    async invoice(id) {
      const inv = await db.invoices.get(id);
      if (!inv) return null;
      const lines = (await db.invoice_lines.where('invoice_id').equals(id).toArray()).sort((a, b) => (a.position || 0) - (b.position || 0));
      return { invoice: inv, lines };
    },
    /** سطور الفاتورة مع ما رُجع منها سابقًا وما يمكن إرجاعه. */
    async returnable(invoiceId) {
      const { invoice, lines: saved } = await repo.invoice(invoiceId);
      const lines = await currentLines(db, saved, { enteredAt: (await backdatedLog(invoiceId))?.created_at, branchId: invoice.branch_id || null });
      const returns = await returnsOf(invoiceId);
      let prev = [];
      for (const r of returns) prev.push(...(await db.invoice_lines.where('invoice_id').equals(r.id).toArray()));
      prev = await currentLines(db, prev);
      // creditLeft: ما بقي دينًا من هذه الفاتورة — المرتجع يُخصم منه أولًا (refund = 'auto')
      // prior: ما رُدّ في مرتجعاتها السابقة (لضريبة المرتجع التالي: تُحسب تراكميًا)
      // ولا يتجاوز دينه الحالي: من سدّد دين الفاتورة بسند قبض يُرد له نقدًا، لا رصيدًا دائنًا لم يطلبه
      let left = invoice.customer_id ? creditLeft(invoice, returns) : 0;
      if (left > 0) left = Math.min(left, Math.max(0, (await db.customer_entries.where('customer_id').equals(invoice.customer_id).toArray()).reduce((a, e) => a + e.amount, 0)));
      return { invoice, lines, rows: returnableLines(lines, prev), creditLeft: left, prior: priorReturns(returns) };
    },
    /** picks: [{ line, qty }] ؛ refund: 'auto' (كما دُفعت: من الدين أولًا) | 'cash' | 'credit' */
    async processReturn(invoiceId, picks, refund) {
      const ctx = getContext();
      const { invoice, lines, rows, creditLeft: left, prior } = await repo.returnable(invoiceId);
      for (const p of picks) {
        const row = rows.find((r) => r.line.id === p.line.id);
        if (!row || p.qty > row.returnable) throw new Error('الكمية أكبر مما يمكن إرجاعه');
      }
      const cashSessionId = await openSessionId();
      const cash = (await repo.paymentMethods()).find((m) => m.kind === 'cash');
      const before = (await returnsOf(invoiceId)).reduce((a, x) => a + x.total, 0);
      const completes = completesReturn(rows, picks);
      return store.write(async (w) => {
        const seq = await nextSeq('sale_return');
        const r = buildReturn(invoice, lines, picks.map((p) => ({ line: lines.find((l) => l.id === p.line.id), qty: p.qty })), refund, {
          newId: uuid, now: clock(), prefix: ctx.prefix || 'A', seq, cashSessionId, cashMethodId: cash?.id, deviceId: ctx.deviceId, creditLeft: left, prior, completes, rows,
          branchId: ctx.place || null,
        });
        await writeAll(w, r);
        if (serials) await serials.onReturn(w, invoice, r.invoice, r.lines);
        if (loyalty) await loyalty.onReturn(w, invoice, before + r.invoice.total, completes, r.invoice.number);
        return { invoice: r.invoice, total: r.total, credit: r.credit, cash: r.cash };
      });
    },
  };
  return repo;
}
