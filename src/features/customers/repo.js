// الزبائن على الجهاز. الرصيد لا يُحفظ أبدًا: مجموع قيود الزبون (دين +، دفعة −، مرتجع −).
import { isGift } from '../../domain/gifts.js';
import { normalizeArabic, normalizeBarcode } from '../../domain/product.js';
import { findSame } from '../../domain/same.js';
import { sum } from '../../domain/money.js';
import { keepHistory, oldestUnpaidAt, ledgerView, effectiveEntries, balanceOf, editableEntry, cancelledIds, isVoidEntry, isDiscountEntry, isPayoutEntry, payoutNote, PAYOUT_NOTE, VOID_PREFIX, DISCOUNT_NOTE, creditCheck, cleanCreditLimit, agingReport } from '../../domain/ledger.js';
import { unpaidEntries } from '../../domain/ledger.js';
import { customerDues, dueOf, withDue, dueProblem } from '../../domain/terms.js';
import { localDay } from '../../domain/offers.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';
import { uuid, derivedUuid } from '../../core/ids.js';
import { openSessionId as sessionIdFor } from '../cash/session.js';

export function createCustomerRepo({ db, store, getContext = () => ({}), transfers = null }) {
  function invalid(errors) { return Object.assign(new Error('invalid'), { errors }); }

  async function openSession() {
    const id = await sessionIdFor(db, getContext());
    return id ? { id } : null;
  }
  /** رقم سند القبض التالي من عدّاد هذا الجهاز (A-V0001) — داخل نفس معاملة الحفظ. */
  async function nextReceiptNumber() {
    const seq = ((await db.meta.get('seq:receipt'))?.value || 0) + 1;
    await db.meta.put({ key: 'seq:receipt', value: seq });
    const prefix = getContext().prefix;
    return formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', 'receipt', seq);
  }
  const cleanNote = (v) => { const t = String(v ?? '').trim().slice(0, 80); return t && !t.startsWith(VOID_PREFIX) ? t : null; };
  /** خصم الدفعة قيدٌ قبلها بجزء من الثانية: يظهر تحتها في الكشف، ورصيد السند بعده (الباقي بعد الدفعة والخصم). */
  const discountAt = (iso) => new Date(Date.parse(iso) - 1).toISOString();
  async function writePayment(w, { customerId, amount, method_id, kind, session, entryAt = null, number = null, note = null, planId = null, notice = null, from = null }) {
    const paymentId = uuid();
    const pay = await w.append('payments', {
      id: paymentId, customer_id: customerId, direction: 'in', method_id, method_kind: kind,
      amount, cash_session_id: kind === 'cash' && session ? session.id : null, note: 'دفعة من دين',
      number: number || await nextReceiptNumber(), // كل دفعة لها سند قبض برقم
    });
    if (transfers && kind === 'transfer') {
      if (notice) await transfers.write(w, paymentId, notice);
      else if (from) await transfers.carry(w, [from], [pay]);
    }
    return w.append('customer_entries', { customer_id: customerId, type: 'payment', amount: -amount, payment_id: paymentId, note, ...(planId ? { plan_id: planId } : {}), ...(entryAt ? { created_at: entryAt } : {}) });
  }
  /** صرف رصيد للزبون: دفعة خارجة من الصندوق (أو من طريقة التحويل) وقيد موجب ينقص رصيده عندنا. */
  async function writePayout(w, { customerId, amount, method_id, kind, session, note = null, entryAt = null }) {
    const paymentId = uuid();
    await w.append('payments', {
      id: paymentId, customer_id: customerId, direction: 'out', method_id, method_kind: kind,
      amount, cash_session_id: kind === 'cash' && session ? session.id : null, note: PAYOUT_NOTE,
    });
    return w.append('customer_entries', { customer_id: customerId, type: 'adjustment', amount, payment_id: paymentId, note: payoutNote(note), ...(entryAt ? { created_at: entryAt } : {}) });
  }
  async function writeVoid(w, entry, session) {
    if (!editableEntry(entry) && !String(entry.note || '').startsWith(VOID_PREFIX)) throw invalid({ amount: 'هذه الحركة من فاتورة — صحّحها بمرتجع من الفاتورة' });
    // قيد أُلغي من قبل (شاشة قديمة أو ضغطتان) لا يُلغى ثانية: وإلا خرجت دفعته من الدرج مرتين وخالف الرصيدُ الكشف
    const all = await db.customer_entries.where('customer_id').equals(entry.customer_id).toArray();
    if (cancelledIds(all).has(entry.id)) throw invalid({ amount: 'هذه الحركة ملغاة من قبل' });
    // معرّف مشتق (والرقم: كم مرة أُلغي ثم تُراجع عنه): جهازان ألغيا القيد نفسه يكتبان قيدًا عكسيًا واحدًا
    const voidId = derivedUuid(`void:${entry.id}:${all.filter((e) => e.note === `${VOID_PREFIX}${entry.id}`).length}`);
    let paymentId = null;
    if (entry.payment_id) {
      // الدفعة دخلت الدرج: نُخرجها منه (أو العكس عند التراجع)
      const orig = await db.payments.get(entry.payment_id);
      if (orig) {
        paymentId = derivedUuid(`pay:${voidId}`);
        const back = await w.appendOnce('payments', {
          id: paymentId, customer_id: entry.customer_id, direction: orig.direction === 'in' ? 'out' : 'in',
          method_id: orig.method_id, method_kind: orig.method_kind, amount: orig.amount,
          cash_session_id: orig.method_kind === 'cash' && session ? session.id : null, note: 'تصحيح دفعة',
        });
        // تراجع عن حذف دفعة بتحويل: إشعارها الأول يعود معها
        if (transfers && back.direction === 'in' && back.method_kind === 'transfer' && String(entry.note || '').startsWith(VOID_PREFIX)) {
          const first = await db.customer_entries.get(entry.note.slice(VOID_PREFIX.length));
          const paid = first && first.payment_id ? await db.payments.get(first.payment_id) : null;
          if (paid) await transfers.carry(w, [paid], [back]);
        }
      }
    }
    return w.append('customer_entries', {
      id: voidId, customer_id: entry.customer_id, type: entry.type, amount: -entry.amount, payment_id: paymentId, note: `${VOID_PREFIX}${entry.id}`,
      ...(entry.plan_id ? { plan_id: entry.plan_id } : {}),
    });
  }

  /** خصم سُجّل مع هذه الدفعة (قيده قبلها بجزء من الثانية) ولم يُلغَ، أو null. */
  const discountOf = (all, pay) => {
    const gone = cancelledIds(all);
    return all.find((x) => isDiscountEntry(x) && !gone.has(x.id) && x.created_at === discountAt(pay.created_at)) || null;
  };

  /** مواعيد سداد هذه الديون: Map(invoice_id → يوم). فاتورة قُسّطت: مواعيدها أقساطها لا موعدها الأول. */
  async function dueMap(unpaid) {
    const ids = [...new Set(unpaid.map((u) => u.entry.invoice_id).filter(Boolean))];
    if (!ids.length) return new Map();
    const [invoices, plans] = await Promise.all([db.invoices.bulkGet(ids), db.installment_plans.toArray()]);
    const planned = new Set(plans.filter((p) => !p.deleted && p.status !== 'cancelled' && p.invoice_id).map((p) => p.invoice_id));
    return new Map(invoices.filter((i) => i && dueOf(i) && !planned.has(i.id)).map((i) => [i.id, dueOf(i)]));
  }

  function limitOf(v) {
    if (v === undefined) return {};
    const r = cleanCreditLimit(v);
    if (r.error) throw invalid({ credit_limit: r.error });
    return { credit_limit: r.value };
  }

  const repo = {
    /** كل الزبائن مع أرصدتهم؛ الأكثر دينًا أولًا. */
    /** بطاقات الهدايا (domain/gifts.js) ليست زبائن: لا تظهر إلا بـ gifts (لأسماء الفواتير). */
    async list({ gifts = false } = {}) {
      const [cs, entries] = await Promise.all([db.customers.toArray(), db.customer_entries.toArray()]);
      const bal = new Map();
      for (const e of entries) bal.set(e.customer_id, (bal.get(e.customer_id) || 0) + e.amount);
      return cs.filter((c) => !c.deleted && (gifts || !isGift(c))).map((c) => ({ ...c, balance: bal.get(c.id) || 0 }))
        .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'ar'));
    },
    search(list, query) {
      const q = normalizeArabic(query);
      if (!q) return list;
      const digits = normalizeBarcode(query).replace(/\D/g, '').replace(/^0+/, '');
      return list.filter((c) => normalizeArabic(c.name).includes(q) || (digits && c.phone && c.phone.replace(/\D/g, '').includes(digits)));
    },
    /** الزبائن الذين عليهم دين، مع تاريخ أقدم دين غير مسدَّد (للتذكير الجماعي). */
    async debtors() {
      const [cs, entries] = await Promise.all([db.customers.toArray(), db.customer_entries.toArray()]);
      const by = new Map();
      for (const e of entries) { if (!by.has(e.customer_id)) by.set(e.customer_id, []); by.get(e.customer_id).push(e); }
      const out = [];
      for (const c of cs) {
        if (c.deleted) continue;
        const all = by.get(c.id) || [];
        const balance = balanceOf(all);
        if (balance <= 0) continue;
        out.push({ ...c, balance, oldestUnpaidAt: oldestUnpaidAt(effectiveEntries(all)) });
      }
      return out.sort((a, b) => b.balance - a.balance);
    },
    /** مجموع ما على الزبائن (الأرصدة الموجبة فقط) وعدد المدينين. */
    async totals() {
      const list = await repo.list();
      const owing = list.filter((c) => c.balance > 0);
      return { total: sum(owing, (c) => c.balance), count: owing.length, customers: list.length };
    },
    async balance(id) {
      return sum(await db.customer_entries.where('customer_id').equals(id).toArray(), (e) => e.amount);
    },
    /** الزبون مع كشف حسابه (الأحدث أولًا) ورصيده وتاريخ أقدم دين غير مسدَّد. */
    async get(id) {
      const c = await db.customers.get(id);
      if (!c || c.deleted) return null;
      const entries = await db.customer_entries.where('customer_id').equals(id).toArray();
      const effective = effectiveEntries(entries);
      return { ...c, balance: balanceOf(entries), entries: ledgerView(entries), raw: effective, oldestUnpaidAt: oldestUnpaidAt(effective) };
    },
    /** زبون مسجّل بالاسم أو الجوال نفسه، غير exceptId: { row, by } أو null (domain/same.js). */
    async same(data, exceptId = null) { return findSame(await repo.list(), data, exceptId); },
    // credit_limit: حد الدين بأصغر وحدة (null = بلا حد، 0 = لا آجل). غير مذكور (undefined) = لا يتغير
    async create({ name, phone = null, note = null, credit_limit = undefined }) {
      const n = String(name || '').trim();
      if (!n) throw invalid({ name: 'اكتب اسم الزبون' });
      return store.put('customers', { name: n, phone: phone ? normalizeBarcode(phone) : null, note: note ? String(note).trim() : null, ...limitOf(credit_limit) });
    },
    async update(id, { name, phone, note, credit_limit = undefined }) {
      const n = String(name || '').trim();
      if (!n) throw invalid({ name: 'اكتب اسم الزبون' });
      return store.patch('customers', id, { name: n, phone: phone ? normalizeBarcode(phone) : null, note: note ? String(note).trim() : null, ...limitOf(credit_limit) });
    },
    /**
     * حد دين الزبون الآن: { limit, balance, available, limited } — add (اختياري) ما سيُضاف عليه، فيرجع أيضًا after و over.
     * زبون غير موجود = بلا حد.
     */
    async creditInfo(id, add = 0) {
      const c = id ? await db.customers.get(id) : null;
      const limit = c && !c.deleted ? c.credit_limit ?? null : null;
      const balance = id ? await repo.balance(id) : 0;
      return { name: c ? c.name : '', limit, balance, ...creditCheck({ balance, limit, add }) };
    },
    /** أعمار الديون لكل الزبائن (domain/ledger.js agingReport). */
    async aging(now = Date.now()) {
      const [cs, entries] = await Promise.all([db.customers.toArray(), db.customer_entries.toArray()]);
      const by = new Map();
      for (const e of entries) { if (!by.has(e.customer_id)) by.set(e.customer_id, []); by.get(e.customer_id).push(e); }
      return agingReport(cs.filter((c) => !c.deleted).map((c) => ({ ...c, entries: by.get(c.id) || [] })), now);
    },
    // ---------- مواعيد السداد (domain/terms.js) ----------
    /** ما بقي من فواتير هذا الزبون الآجلة التي لها موعد: { items, late, lateCount, lateDays }. */
    async duesOf(id, today = localDay()) {
      const entries = await db.customer_entries.where('customer_id').equals(id).toArray();
      return customerDues(entries, await dueMap(unpaidEntries(entries)), today);
    },
    /** كل من عليه فاتورة لها موعد، الأقدم تأخيرًا أولًا: [{ id, name, phone, balance, dues }]. */
    async duesList(today = localDay()) {
      const [cs, entries] = await Promise.all([db.customers.toArray(), db.customer_entries.toArray()]);
      const by = new Map();
      for (const e of entries) { if (!by.has(e.customer_id)) by.set(e.customer_id, []); by.get(e.customer_id).push(e); }
      const owing = cs.filter((c) => !c.deleted).map((c) => ({ c, all: by.get(c.id) || [] })).map((x) => ({ ...x, balance: balanceOf(x.all) })).filter((x) => x.balance > 0);
      const map = await dueMap(owing.flatMap((x) => unpaidEntries(x.all)));
      if (!map.size) return [];
      return owing.map(({ c, all, balance }) => ({ id: c.id, name: c.name, phone: c.phone || null, balance, dues: customerDues(all, map, today) }))
        .filter((r) => r.dues.items.length)
        .sort((a, b) => a.dues.items[0].days - b.dues.items[0].days || b.dues.late - a.dues.late || a.name.localeCompare(b.name, 'ar'));
    },
    /** يغيّر موعد سداد فاتورة محفوظة أو يزيله (day = null). يُكتب في سجل التعديلات من غيّره ومن أي موعد. */
    async setDue(invoiceId, day) {
      const inv = await db.invoices.get(invoiceId);
      if (!inv || inv.type !== 'sale' || inv.status === 'void') throw new Error('هذه الفاتورة غير قائمة');
      if (day) { const err = dueProblem(day, localDay(new Date(inv.created_at))); if (err) throw new Error(err); }
      const from = dueOf(inv);
      if (from === (day || null)) return inv;
      return store.write(async (w) => {
        const saved = await w.patch('invoices', invoiceId, { notes: withDue(inv.notes, day || null) });
        await w.append('audit_log', { user_id: w.ctx.userId ?? null, action: 'invoice_due', entity: 'invoice', entity_id: invoiceId, data: { number: inv.number, from, to: day || null, customer: inv.customer_id } });
        return saved;
      });
    },

    remove(id) { return store.remove('customers', id); },
    restore(id) { return store.patch('customers', id, { deleted: false }); },

    /**
     * دفعة من الزبون: تنقص دينه، وتدخل الدرج إن كانت نقدًا.
     * discount (اختياري): خصم يتركه له التاجر فيُقفل الدين — «عليه 2710، دفع 2700 وخصمت 10» — ينقص الدين ولا يدخل الصندوق.
     * الخصم لا يتجاوز الباقي بعد الدفعة. دفعة 0 مع خصم = خصم وحده (يرجع قيد الخصم). note: ملاحظة على الدفعة.
     * planId: خطة تقسيط تُحسب منها الدفعة والخصم (domain/installments.js).
     */
    async recordPayment(customerId, amount, method = null, { discount = 0, note = null, planId = null, notice = null } = {}) {
      if (!Number.isSafeInteger(discount) || discount < 0) throw invalid({ discount: 'اكتب مبلغ الخصم' });
      if (!Number.isSafeInteger(amount) || amount < 0 || (amount === 0 && !discount)) throw invalid({ amount: 'اكتب مبلغ الدفعة' });
      if (discount) {
        const balance = await repo.balance(customerId);
        if (discount > balance - amount) throw invalid({ discount: balance - amount > 0 ? 'الخصم أكبر من الباقي بعد الدفعة' : 'لا باقٍ عليه بعد هذه الدفعة ليُخصم' });
      }
      const n = cleanNote(note);
      const session = await openSession();
      return store.write(async (w) => {
        const pay = amount ? await writePayment(w, { customerId, amount, method_id: method ? method.id : null, kind: method && method.kind === 'transfer' ? 'transfer' : 'cash', session, note: n, planId, notice }) : null;
        const disc = discount ? await w.append('customer_entries', {
          customer_id: customerId, type: 'adjustment', amount: -discount, note: amount ? DISCOUNT_NOTE : (n || DISCOUNT_NOTE),
          ...(planId ? { plan_id: planId } : {}),
          ...(pay ? { created_at: discountAt(pay.created_at) } : {}),
        }) : null;
        return pay || disc;
      });
    },

    /**
     * بيانات سند القبض لدفعة: { payment, customer, methodName, balanceAfter, entry, cancelled } أو null.
     * balanceAfter = رصيد الزبون بعد هذه الدفعة مباشرة (من كشف حسابه).
     */
    async receipt(paymentId) {
      const payment = await db.payments.get(paymentId);
      if (!payment || !payment.customer_id) return null;
      const [customer, entries, method] = await Promise.all([
        db.customers.get(payment.customer_id),
        db.customer_entries.where('customer_id').equals(payment.customer_id).toArray(),
        payment.method_id ? db.payment_methods.get(payment.method_id) : null,
      ]);
      const view = ledgerView(entries);
      const entry = view.find((e) => e.payment_id === paymentId) || null;
      // خصم مع الدفعة نفسها (قيده قبلها بجزء من الثانية) يظهر على السند
      const disc = entry && !entry.cancelled ? view.find((e) => !e.cancelled && isDiscountEntry(e) && Date.parse(e.created_at) === Date.parse(entry.created_at) - 1) : null;
      return {
        payment, customer: customer || null, methodName: method ? method.name : null, entry, discount: disc ? -disc.amount : 0,
        balanceAfter: entry && !entry.cancelled ? entry.balance : null, cancelled: !!(entry && entry.cancelled),
      };
    },
    /** سندات القبض (دفعات الزبائن من ديونهم) غير الملغاة، الأحدث أولًا: [{ payment, customerName }]. */
    async receipts(limit = 300) {
      const [payments, entries, customers] = await Promise.all([db.payments.toArray(), db.customer_entries.toArray(), db.customers.toArray()]);
      const gone = cancelledIds(entries); // دفعة حُذفت (قيد عكسي) لا سند لها
      const live = new Set(entries.filter((e) => e.type === 'payment' && e.payment_id && !isVoidEntry(e) && !gone.has(e.id)).map((e) => e.payment_id));
      const names = new Map(customers.map((c) => [c.id, c.name]));
      return payments.filter((p) => p.direction === 'in' && p.customer_id && !p.invoice_id && live.has(p.id))
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit)
        .map((payment) => ({ payment, customerName: names.get(payment.customer_id) || '' }));
    },

    /**
     * حذف قيد (دين أو دفعة): لا يُمحى شيء، بل يُضاف قيد عكسي، والدفعة النقدية تُصحَّح في الدرج أيضًا.
     * خصم سُجّل مع الدفعة نفسها (دفع 2700 وخصمت 10) يُلغى معها: الخصم كان لإقفال الدين بها.
     * يرجع القيد العكسي (لـ «تراجع»: voidEntry عليه يعيد الأصلي، وخصمه معه).
     */
    async voidEntry(entry) {
      const session = await openSession();
      return store.write(async (w) => {
        const all = await db.customer_entries.where('customer_id').equals(entry.customer_id).toArray();
        let mate = null;
        if (entry.type === 'payment' && editableEntry(entry)) mate = discountOf(all, entry);
        else if (isVoidEntry(entry) && entry.type === 'payment') {
          // تراجع: إلغاء الخصم الذي كُتب مع إلغاء الدفعة يُلغى معه
          const gone = cancelledIds(all);
          const pay = all.find((x) => x.id === entry.note.slice(VOID_PREFIX.length));
          const disc = pay && all.find((x) => isDiscountEntry(x) && x.created_at === discountAt(pay.created_at));
          mate = (disc && all.find((x) => x.note === `${VOID_PREFIX}${disc.id}` && !gone.has(x.id) && Math.abs(Date.parse(x.created_at) - Date.parse(entry.created_at)) < 1000)) || null;
        }
        const done = await writeVoid(w, entry, session);
        if (mate) await writeVoid(w, mate, session);
        return done;
      });
    },

    /** تعديل مبلغ قيد أو ملاحظته = إلغاؤه + قيد جديد مكانه (في نفس تاريخه بالكشف)، في معاملة واحدة. */
    async editEntry(entry, amount, note = null) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'اكتب المبلغ' });
      const session = await openSession();
      // صرف رصيد معدَّل: لا يُصرف أكثر مما له (كما في payOut) — رصيده قبل هذا الصرف
      if (isPayoutEntry(entry) && amount > entry.amount - (await repo.balance(entry.customer_id))) throw invalid({ amount: 'المبلغ أكبر من رصيده عندك' });
      return store.write(async (w) => {
        await writeVoid(w, entry, session);
        if (entry.type === 'payment') {
          const orig = entry.payment_id ? await db.payments.get(entry.payment_id) : null;
          return writePayment(w, {
            customerId: entry.customer_id, amount, method_id: orig ? orig.method_id : null,
            kind: orig && orig.method_kind === 'transfer' ? 'transfer' : 'cash', session, entryAt: entry.created_at,
            number: orig ? orig.number : null, // السند المعدَّل يحتفظ برقمه
            note: note === null ? cleanNote(entry.note) : cleanNote(note),
            planId: entry.plan_id || null, // دفعة قسط تبقى على خطتها
            from: orig, // وإشعار تحويلها يبقى معها
          });
        }
        if (isPayoutEntry(entry)) {
          // صرف رصيد معدَّل: دفعة خارجة جديدة بالمبلغ الصحيح (الأصلية صُحّحت في الصندوق بالإلغاء)
          const orig = await db.payments.get(entry.payment_id);
          const kept = entry.note.slice(PAYOUT_NOTE.length).replace(/^\s*·\s*/, '');
          return writePayout(w, {
            customerId: entry.customer_id, amount, method_id: orig ? orig.method_id : null,
            kind: orig && orig.method_kind === 'transfer' ? 'transfer' : 'cash', session, entryAt: entry.created_at,
            note: note === null ? kept : cleanNote(note),
          });
        }
        const sign = entry.amount < 0 ? -1 : 1;
        return w.append('customer_entries', {
          customer_id: entry.customer_id, type: entry.type, amount: sign * amount,
          note: note === null ? entry.note : (keepHistory(entry, String(note).trim()) || (isDiscountEntry(entry) ? DISCOUNT_NOTE : null)), created_at: entry.created_at,
          ...(entry.plan_id ? { plan_id: entry.plan_id } : {}),
        });
      });
    },
    /**
     * صرف رصيد للزبون: «له عندي 210، دفعت له 50». لا يُصرف أكثر مما له (غير ذلك دين جديد: addDebt).
     * نقدًا (الافتراضي) يخرج من الدرج؛ تحويل لا يمسّه.
     */
    async payOut(customerId, amount, method = null, { note = null } = {}) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'اكتب المبلغ' });
      const credit = -(await repo.balance(customerId));
      if (credit <= 0) throw invalid({ amount: 'لا رصيد له عندك ليُصرف' });
      if (amount > credit) throw invalid({ amount: 'المبلغ أكبر من رصيده عندك' });
      const session = await openSession();
      return store.write((w) => writePayout(w, { customerId, amount, method_id: method ? method.id : null, kind: method && method.kind === 'transfer' ? 'transfer' : 'cash', session, note: cleanNote(note) }));
    },
    /** دين يدوي بلا فاتورة (مثل دفتر الديون): «أخذ بـ 20 شيكل». */
    async addDebt(customerId, amount, note = null) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'اكتب مبلغ الدين' });
      return store.append('customer_entries', { customer_id: customerId, type: 'adjustment', amount, note: note ? String(note).trim() : null });
    },
  };
  return repo;
}
