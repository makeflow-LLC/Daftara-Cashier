// المحاسبة على الجهاز: الصناديق، السندات (قبض، صرف، تحويل، قيد)، الشيكات، والدفاتر المحسوبة من سجلات المحل.
// لا رصيد يُحفظ: الدفاتر تُبنى من الفواتير والدفعات والمصاريف والشيكات والسندات (domain/accounting.js)،
// وتُحفظ نتيجتها في الذاكرة حتى يتغيّر شيء.
import { isCardMethod, isPayOnly } from '../../domain/features.js';
import {
  makeChart, shopBoxes, customAccounts, buildJournal, boxProblem, accountProblem, voucherProblem, position, moneyAccounts,
  balances, liveVoucher, DRAWER, VOUCHER_TITLES, contraChoices, needsFullHistory,
} from '../../domain/accounting.js';
import {
  chequeProblem, chequeEntries, chequeUndoEntry, chequesDue, chequeActions, chequeLabel, chequePayments, chequePlan, chequeVoucherKind, returnState,
} from '../../domain/cheques.js';
import { cancelledIds, isVoidEntry } from '../../domain/ledger.js';
import { customCategories, expenseProblem, categoryName, CONVERT_FEE } from '../../domain/expenses.js';
import { conversionProblem, moneyFlows, pocketLines } from '../../domain/liquidity.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';
import { stockCost } from '../../domain/stock.js';
import { openSessions, OWNER_DRAWER } from '../../domain/cash.js';
import { staffName } from '../../domain/staff.js';
import { costBook } from '../../domain/costing.js';
import { costCenters, centerProblem, centerReport } from '../../domain/centers.js';
import { shopClosings, closingProblem, closingFigures, closingDrift, dayEnd } from '../../domain/closing.js';
import { localDay } from '../../domain/offers.js';
import { uuid } from '../../core/ids.js';
import { rowsBy } from '../../core/db.js';
import { openSessionId as sessionIdFor } from '../cash/session.js';

/**
 * getSettings: إعدادات المحل الحالية. saveSettings(patch): يحفظها (دمج سطحي).
 * inventory / customers: مستودعا المخزون والزبائن (قيمة البضاعة، دفعات التجار والزبائن).
 */
export function createAccountingRepo({ db, store, getContext, clock, getSettings = () => ({}), saveSettings = async () => {}, inventory = null, customers = null }) {
  function invalid(message, field = 'amount') { return Object.assign(new Error(message), { errors: { [field]: message } }); }
  let cache = null;

  async function nextNumber(type) {
    const key = `seq:${type}`;
    const seq = ((await db.meta.get(key))?.value || 0) + 1;
    await db.meta.put({ key, value: seq });
    const prefix = getContext().prefix;
    return { seq, number: formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', type, seq) };
  }
  async function openSessionId() {
    return sessionIdFor(db, getContext());
  }
  /** ما تحتاجه الدفاتر من حركات المخزون: الجرد والتالف وبضاعة أول المدة (البيع والشراء قيودهما من الفواتير). */
  async function stockMoves() {
    const own = await rowsBy(db, 'movements', 'type', ['opening', 'adjustment', 'damage']);
    const old = needsFullHistory(own);
    if (!old.length) return own;
    const full = new Set(old);
    return [...own.filter((m) => !full.has(m.product_id)), ...(await rowsBy(db, 'movements', 'product_id', old))];
  }
  async function stockNow() {
    if (!inventory) return null;
    const [ps, whs] = await Promise.all([inventory.productsWithStock(), inventory.warehouses()]);
    return ps.reduce((a, p) => a + stockCost(p), 0) + whs.reduce((a, w) => a + w.value, 0);
  }

  /** مصروف ومعه سند صرف برقمه، داخل حفظ مفتوح. يرجع السند. */
  async function writeExpense(w, exp, { session = null, party = null } = {}) {
    const e = await w.put('expenses', { ...exp, cash_session_id: session });
    const { seq, number } = await nextNumber('payment');
    return w.put('vouchers', {
      type: 'payment', seq, number, status: 'final', amount: exp.amount, account: exp.method_id, contra: `exp:${exp.category}`,
      party_name: party ? String(party).trim().slice(0, 80) || null : null, note: exp.note, voucher_at: exp.spent_at,
      ref_table: 'expenses', ref_id: e.id, cost_center: exp.cost_center, device_id: getContext().deviceId ?? null,
    });
  }

  const repo = {
    /** يُنادى عند أي تغيّر في البيانات أو إعدادات المحل: الدفاتر تُعاد حسابها عند الطلب التالي. */
    invalidate() { cache = null; },

    boxes: () => shopBoxes(getSettings()),
    accounts: () => customAccounts(getSettings().accounts),
    async chart() {
      const s = getSettings();
      return makeChart({ methods: await db.payment_methods.toArray(), boxes: shopBoxes(s), accounts: customAccounts(s.accounts), expenseCategories: customCategories(s.expenseCategories) });
    },

    /** سطور الفواتير التي فيها ما بيع بلا تكلفة، وأصنافها (domain/costing.js). */
    async uncosted() {
      const bare = await db.invoice_lines.where('unit_cost').equals(0).toArray();
      const [lines, products] = await Promise.all([rowsBy(db, 'invoice_lines', 'invoice_id', bare.map((l) => l.invoice_id)), db.products.toArray()]);
      return { lines, products, book: costBook(getSettings()) };
    },

    /** الدفاتر كلها: { entries, chart, at }. تُحسب مرة وتبقى حتى invalidate(). */
    async books() {
      if (cache) return cache;
      const [invoices, payments, customerEntries, supplierEntries, movements, expenses, sessions, vouchers, cheques, chart, stock, cs, ss, old, uncosted] = await Promise.all([
        db.invoices.toArray(), db.payments.toArray(), db.customer_entries.toArray(), db.supplier_entries.toArray(), stockMoves(),
        db.expenses.toArray(), db.cash_sessions.toArray(), db.vouchers.toArray(), db.cheques.toArray(), repo.chart(), stockNow(),
        db.customers.toArray(), db.suppliers.toArray(), db.audit_log.where('action').equals('invoice_backdated').toArray(), repo.uncosted(),
      ]);
      const now = clock(); // ساعة التطبيق (لا تسبقها سجلاته أبدًا)
      const entries = buildJournal({
        invoices, payments, customerEntries, supplierEntries, movements, expenses, sessions, vouchers, cheques, uncosted,
        userNames: (key) => staffName(getSettings().staff, key === OWNER_DRAWER ? null : key), boxes: repo.boxes(), stockValue: stock, now, closings: shopClosings(getSettings()), backdated: new Set(old.map((a) => a.entity_id)), customerNames: new Map(cs.map((c) => [c.id, c.name])), supplierNames: new Map(ss.map((s) => [s.id, s.name])),
      }, chart);
      cache = { entries, chart, at: now };
      return cache;
    },
    /** أين مال المحل الآن (domain position). */
    async position() { const b = await repo.books(); return position(b.entries, b.chart); },
    /** الصناديق والبنوك والمحافظ بأرصدتها. */
    async money() { const b = await repo.books(); return moneyAccounts(b.entries, b.chart); },

    /**
     * ما يُختار منه «من أين دُفع / أين دخل»: الدرج، ثم طرق التحويل (بنك، محافظ)، ثم الصناديق الإضافية.
     * كل عنصر { id, name, kind: 'cash'|'transfer', drawer, box, side: 'cash' (نقد في اليد)|'app' (بنك أو محفظة) } — يصلح أن يُمرَّر كطريقة دفع لدفعات الزبائن والتجار والمصاريف.
     */
    async moneyChoices() {
      const methods = (await db.payment_methods.orderBy('sort').toArray()).filter((m) => !m.deleted && (m.active || isCardMethod(m) || isPayOnly(m)) && m.kind !== 'credit');
      // طريقة «نقدًا» مطفأة من شاشة البيع: الدرج باقٍ وهي معرّفه في السجلات
      const cash = methods.find((m) => m.kind === 'cash') || (await db.payment_methods.orderBy('sort').toArray()).find((m) => m.kind === 'cash');
      return [
        { id: cash ? cash.id : DRAWER, name: 'الدرج (نقدًا)', kind: 'cash', drawer: true, box: false, side: 'cash' },
        ...methods.filter((m) => m.kind === 'transfer').map((m) => ({ id: m.id, name: m.name, kind: 'transfer', drawer: false, box: false, side: 'app' })),
        ...repo.boxes().filter((b) => b.active).map((b) => ({ id: b.id, name: b.name, kind: 'transfer', drawer: false, box: true, side: b.kind === 'cash' ? 'cash' : 'app' })),
      ];
    },
    /** اسم صندوق أو طريقة دفع من معرّفه (للعرض في السندات والكشوف). */
    async moneyName(id) {
      if (!id || id === DRAWER) return 'الدرج';
      const box = repo.boxes().find((b) => b.id === id);
      if (box) return box.name;
      const m = await db.payment_methods.get(id);
      return m ? (m.kind === 'cash' ? 'الدرج' : m.name) : 'تحويل';
    },

    // ---------- إقفال السنة المالية ----------
    /**
     * الإقفالات من الأقدم، كل واحد بأرقامه قبل قيود الإقفال وبما تغيّر فيه منذ أُقفل:
     * [{ id, date, end, from, closed_at, by, figures: closingFigures(), drift: closingDrift(), last }]
     */
    async closings() {
      const list = shopClosings(getSettings());
      const b = await repo.books();
      return list.map((c, i) => {
        const from = i ? list[i - 1].end : null;
        const figures = closingFigures(b.entries, b.chart, { from, end: c.end, id: c.id });
        return { ...c, from, figures, drift: closingDrift(c.snap, figures.snap, b.chart), last: i === list.length - 1 };
      });
    },
    /** معاينة إقفال حتى date قبل تنفيذه: { problem, figures, openSession }. */
    async closingPreview(date) {
      const list = shopClosings(getSettings());
      const problem = closingProblem({ date }, list, localDay(new Date(clock())));
      if (problem) return { problem, figures: null };
      const b = await repo.books();
      const end = dayEnd(date);
      const open = openSessions(await db.cash_sessions.toArray()).some((x) => x.opened_at < end);
      return { problem: open ? 'في تلك الفترة صندوق مفتوح لم يُغلق — أغلق الصندوق أولًا ثم أقفل السنة' : null, figures: closingFigures(b.entries, b.chart, { from: list.length ? list[list.length - 1].end : null, end }) };
    },
    /** يقفل السنة المالية حتى date (آخر يوم فيها): ما قبله لا يُعدَّل بعدها، وقيود الإقفال تُكتب وحدها. */
    async closeYear(date) {
      const pre = await repo.closingPreview(date);
      if (pre.problem) throw invalid(pre.problem, 'date');
      const raw = Array.isArray(getSettings().closings) ? getSettings().closings : [];
      const c = { id: uuid(), date, closed_at: clock(), by: getContext().userId ?? null, snap: pre.figures.snap };
      await saveSettings({ closings: [...raw, c] });
      repo.invalidate();
      return c;
    },
    /** يعيد فتح آخر سنة مقفلة (الأقدم لا يُفتح قبل الأحدث): يزول القفل وقيود الإقفال. */
    async reopenYear(id) {
      const list = shopClosings(getSettings());
      const last = list[list.length - 1];
      if (!last || last.id !== id) throw invalid('يُعاد فتح آخر إقفال فقط', 'date');
      await saveSettings({ closings: (getSettings().closings || []).filter((c) => c && c.id !== id) });
      repo.invalidate();
    },
    /** بعد مراجعة ما تغيّر في سنة مقفلة: اعتماد أرقامها الحالية صورةً جديدة. */
    async acceptClosing(id) {
      const c = (await repo.closings()).find((x) => x.id === id);
      if (!c) return;
      await saveSettings({ closings: (getSettings().closings || []).map((x) => (x && x.id === id ? { ...x, snap: c.figures.snap } : x)) });
      repo.invalidate();
    },

    // ---------- الصناديق ----------
    /** صندوق جديد (خزنة، حساب بنك…) برصيده الآن، أو تعديل اسمه ونوعه. */
    async saveBox({ id = null, name, kind = 'cash', opening = 0 }) {
      const list = repo.boxes();
      const err = boxProblem({ name, opening }, list, id);
      if (err) throw invalid(err, 'name');
      const clean = String(name).trim().replace(/\s+/g, ' ').slice(0, 40);
      const next = id
        ? list.map((b) => (b.id === id ? { ...b, name: clean, kind: kind === 'bank' ? 'bank' : 'cash' } : b))
        : [...list, { id: uuid(), name: clean, kind: kind === 'bank' ? 'bank' : 'cash', opening, since: clock(), active: true }];
      await saveSettings({ boxes: next });
      repo.invalidate();
      return next.find((b) => (id ? b.id === id : b.name === clean));
    },
    /** إغلاق صندوق: لا يُغلق وفيه رصيد (حوّله أولًا). الصندوق المغلق يختفي من القوائم وتبقى حركاته في الدفاتر. */
    async closeBox(id) {
      const m = (await repo.money()).find((x) => x.id === id && x.custom);
      if (m && m.balance !== 0) throw invalid('في الصندوق رصيد — حوّله إلى صندوق آخر أولًا', 'name');
      await saveSettings({ boxes: repo.boxes().map((b) => (b.id === id ? { ...b, active: false } : b)) });
      repo.invalidate();
    },
    async reopenBox(id) {
      await saveSettings({ boxes: repo.boxes().map((b) => (b.id === id ? { ...b, active: true } : b)) });
      repo.invalidate();
    },

    // ---------- الحسابات الخاصة (قرض، أثاث ومعدات، شريك…) ----------
    async saveAccount({ name, type }) {
      const list = repo.accounts();
      const err = accountProblem({ name, type }, list);
      if (err) throw invalid(err, 'name');
      const acc = { id: uuid(), name: String(name).trim().replace(/\s+/g, ' ').slice(0, 40), type };
      await saveSettings({ accounts: [...list, acc] });
      repo.invalidate();
      return acc;
    },
    /** لا يُحذف حساب عليه حركة: تبقى الدفاتر متماسكة. */
    async removeAccount(id) {
      const b = await repo.books();
      if (b.entries.some((e) => e.lines.some((l) => l.account === `acc:${id}`))) throw invalid('على هذا الحساب حركات — لا يُحذف', 'name');
      await saveSettings({ accounts: repo.accounts().filter((a) => a.id !== id) });
      repo.invalidate();
    },

    // ---------- مراكز التكلفة ----------
    centers: () => costCenters(getSettings()),
    /** مركز جديد أو تعديله: الاسم والتصنيفات المربوطة به (تصنيف لمركز واحد: يُنزع من غيره). */
    async saveCenter({ id = null, name, categories = [] }) {
      const list = costCenters(getSettings());
      const err = centerProblem({ name }, list, id);
      if (err) throw invalid(err, 'name');
      const clean = String(name).trim().replace(/\s+/g, ' ').slice(0, 40);
      const mine = new Set(categories);
      const others = list.filter((c) => c.id !== id).map((c) => ({ ...c, categories: c.categories.filter((x) => !mine.has(x)) }));
      const center = { id: id || uuid(), name: clean, categories: [...mine], active: id ? list.find((c) => c.id === id)?.active !== false : true };
      const next = id ? list.map((c) => (c.id === id ? center : others.find((o) => o.id === c.id))) : [...others, center];
      await saveSettings({ costCenters: next });
      return center;
    },
    /** إغلاق مركز: يختفي من الخيارات، وحركاته السابقة تبقى في تقريره. */
    async closeCenter(id, active = false) {
      await saveSettings({ costCenters: costCenters(getSettings()).map((c) => (c.id === id ? { ...c, active } : c)) });
    },
    /** ربح كل مركز في مدة. */
    async centerReport(range = {}) {
      const [invoices, lines, products, expenses, vouchers, movements] = await Promise.all([
        db.invoices.toArray(), db.invoice_lines.toArray(), db.products.toArray(), db.expenses.toArray(), db.vouchers.toArray(), db.movements.toArray(),
      ]);
      const accountTypes = new Map(repo.accounts().map((a) => [`acc:${a.id}`, a.type]));
      return centerReport({ invoices, lines, products, expenses, vouchers, movements, accountTypes, book: costBook(getSettings()) }, repo.centers(), range);
    },

    // ---------- السندات ----------
    /**
     * سند قبض أو صرف (بلا زبون ولا تاجر)، تحويل بين صندوقين، أو قيد يومية يدوي.
     * v: { type, amount, account, to_account, contra, party_name, note, date (ISO أو null = الآن), lines }
     */
    async saveVoucher(v) {
      const row = {
        type: v.type, amount: v.type === 'journal' ? (v.lines || []).reduce((a, l) => a + (l.debit || 0), 0) : v.amount,
        account: v.account || null, to_account: v.type === 'transfer' ? v.to_account || null : null,
        contra: v.type === 'receipt' || v.type === 'payment' ? v.contra || null : null,
        party_name: v.party_name ? String(v.party_name).trim().slice(0, 80) || null : null,
        note: v.note ? String(v.note).trim().slice(0, 200) || null : null,
        voucher_at: v.date || clock(),
        lines: v.type === 'journal' ? (v.lines || []).map((l) => ({ account: l.account, debit: l.debit || 0, credit: l.credit || 0 })) : null,
        cost_center: v.cost_center || null,
      };
      const err = voucherProblem(row);
      if (err) throw invalid(err);
      const saved = await store.write(async (w) => {
        const { seq, number } = await nextNumber(v.type);
        return w.put('vouchers', { ...row, seq, number, status: 'final', device_id: getContext().deviceId ?? null });
      });
      repo.invalidate();
      return saved;
    },
    /**
     * سند صرف لمصروف: يُسجَّل المصروف في المصاريف (فيدخل التقارير وصافي الربح كأي مصروف) ومعه سند برقمه.
     * method: من moneyChoices() أو null = من خارج الصندوق.
     */
    async saveExpenseVoucher({ category, amount, method = null, note = null, party_name = null, date = null, cost_center = null }) {
      const exp = {
        category: String(category || '').trim() || null, amount, method_id: method ? method.id : null, cost_center: cost_center || null,
        note: note ? String(note).trim().slice(0, 200) || null : null, spent_at: date || clock(),
      };
      const err = expenseProblem(exp);
      if (err) throw invalid(err);
      const session = method && method.kind === 'cash' ? await openSessionId() : null;
      const saved = await store.write((w) => writeExpense(w, exp, { session, party: party_name }));
      repo.invalidate();
      return saved;
    },
    /**
     * تحويل كاش إلى رصيد في التطبيق (أو العكس) بعمولته، في حفظ واحد: gave خرج من from، وgot وصل إلى to
     * (من moneyChoices()، أو POCKET: كاش مع صاحب المحل خارج الدرج — مقابله في الدفاتر حساب صاحب المحل).
     * المال نفسه سند، والعمولة مصروف «عمولة تحويل»؛ وإن وصل أكثر مما خرج فالزيادة إيراد. يرجع معرّفات السندات (للتراجع).
     */
    async saveConversion({ from, to, gave, got, note = null, date = null }) {
      const err = conversionProblem({ gave, got }) || (!from || !to || from.side === to.side ? 'اختر من أين وإلى أين' : null);
      if (err) throw invalid(err);
      const at = date || clock();
      const clean = (note ? String(note).trim().slice(0, 200) : '') || (from.side === 'cash' ? 'تحويل كاش إلى رصيد التطبيق' : 'سحب رصيد التطبيق كاشًا');
      const base = { status: 'final', voucher_at: at, to_account: null, contra: null, party_name: null, lines: null, note: clean, cost_center: null, device_id: getContext().deviceId ?? null };
      const same = Math.min(gave, got), fee = gave - same, gain = got - same;
      const session = from.drawer ? await openSessionId() : null;
      const saved = await store.write(async (w) => {
        const put = async (v) => w.put('vouchers', { ...base, ...(await nextNumber(v.type)), ...v });
        const list = [await put(from.pocket ? { type: 'receipt', amount: same, account: to.id, contra: 'owner', lines: pocketLines(-same) }
          : to.pocket ? { type: 'payment', amount: same, account: from.id, contra: 'owner', lines: pocketLines(got) }
            : { type: 'transfer', amount: same, account: from.id, to_account: to.id })];
        if (fee) list.push(await writeExpense(w, { category: CONVERT_FEE, amount: fee, method_id: from.pocket ? null : from.id, cost_center: null, note: clean, spent_at: at }, { session }));
        if (gain) {
          list.push(await put(to.pocket ? { type: 'journal', amount: gain, account: null, lines: [{ account: 'owner', debit: gain, credit: 0 }, { account: 'other_income', debit: 0, credit: gain }] }
            : { type: 'receipt', amount: gain, account: to.id, contra: 'other_income' }));
        }
        return list.map((v) => v.id);
      });
      repo.invalidate();
      return saved;
    },
    /**
     * حركات الكاش والتطبيق (domain/liquidity.js) من وقت إلى وقت (ISO، to غير شاملة أو null = حتى الآن).
     * only: 'payments' الدفعات وحدها، أو 'rest' ما عداها (المصاريف والسندات والشيكات).
     */
    async flows(from, to = null, only = null) {
      const range = (table, key) => (to ? db[table].where(key).between(from, to, true, false) : db[table].where(key).aboveOrEqual(from)).toArray();
      const [chart, payments] = await Promise.all([repo.chart(), only === 'rest' ? [] : range('payments', 'created_at')]);
      // رسوم فاتورة قبل المدة أُلغيت فيها: تعود ناقصة رسومها، فنحتاج دفعتها الأولى
      const back = [...new Set(payments.filter((p) => p.direction === 'out' && p.invoice_id && p.method_kind === 'transfer').map((p) => p.invoice_id))];
      const older = (await rowsBy(db, 'payments', 'invoice_id', back)).filter((p) => p.created_at < from);
      const [expenses, vouchers, cheques] = only === 'payments' ? [] : await Promise.all([range('expenses', 'spent_at'), db.vouchers.toArray(), db.cheques.toArray()]);
      return moneyFlows({ payments: [...older.sort((x, y) => (x.created_at < y.created_at ? -1 : 1)), ...payments], expenses, vouchers, cheques }, chart)
        .filter((f) => f.at >= from && (!to || f.at < to));
    },
    /** إلغاء سند: يبقى في السجل «ملغى» ولا يدخل الدفاتر. سند المصروف يُحذف معه مصروفه. */
    async voidVoucher(id) {
      const v = await db.vouchers.get(id);
      if (!v || v.deleted) throw invalid('السند غير موجود');
      if (['cleared', 'returned'].includes(chequeVoucherKind(v))) throw invalid('هذا السند من شيك رجع — تراجع عنه من الشيك نفسه');
      await store.write(async (w) => {
        await w.patch('vouchers', id, { status: 'void' });
        if (v.ref_table === 'expenses' && v.ref_id && await db.expenses.get(v.ref_id)) await w.patch('expenses', v.ref_id, { deleted: true });
      });
      repo.invalidate();
    },
    async restoreVoucher(id) {
      const v = await db.vouchers.get(id);
      if (!v) return;
      await store.write(async (w) => {
        await w.patch('vouchers', id, { status: 'final' });
        if (v.ref_table === 'expenses' && v.ref_id && await db.expenses.get(v.ref_id)) await w.patch('expenses', v.ref_id, { deleted: false });
      });
      repo.invalidate();
    },

    /**
     * كل السندات في قائمة واحدة، الأحدث أولًا: سندات القبض والصرف من جدول السندات، ودفعات الزبائن (سند قبض)
     * ودفعات التجار (سند صرف) من الدفعات. كل عنصر:
     * { key, source: 'voucher'|'customer'|'supplier', id, type, number, date, amount, party, accountId, contra, note, cancelled, partyId }
     */
    async vouchers({ limit = 500 } = {}) {
      const [vs, payments, ce, se, cs, ss, exps] = await Promise.all([
        db.vouchers.toArray(), db.payments.toArray(), db.customer_entries.toArray(), db.supplier_entries.toArray(),
        db.customers.toArray(), db.suppliers.toArray(), db.expenses.toArray(),
      ]);
      const cName = new Map(cs.map((c) => [c.id, c.name]));
      const sName = new Map(ss.map((s) => [s.id, s.name]));
      const liveOf = (entries) => {
        const gone = cancelledIds(entries);
        return new Set(entries.filter((e) => e.type === 'payment' && e.payment_id && !isVoidEntry(e) && !gone.has(e.id)).map((e) => e.payment_id));
      };
      const liveC = liveOf(ce), liveS = liveOf(se);
      const deadExp = new Set(exps.filter((e) => e.deleted).map((e) => e.id));
      const expById = new Map(exps.map((e) => [e.id, e]));
      const out = [];
      for (const v of vs) {
        if (v.deleted) continue;
        // سند مصروف: المبلغ والبند والصندوق من المصروف نفسه كما هو الآن (قد عُدّل من صفحة المصاريف)
        const x = v.ref_table === 'expenses' ? expById.get(v.ref_id) : null;
        out.push({
          key: `v:${v.id}`, source: 'voucher', id: v.id, type: v.type, number: v.number, date: x ? x.spent_at : v.voucher_at || v.created_at, amount: x ? x.amount : v.amount,
          party: v.party_name || null, accountId: x ? x.method_id : v.account, toId: v.to_account, contra: x ? `exp:${x.category}` : v.contra, note: x ? x.note : v.note, lines: v.lines, ref_table: v.ref_table, chequeId: chequeVoucherKind(v) ? v.ref_id : null,
          cancelled: v.status === 'void' || (v.ref_table === 'expenses' && deadExp.has(v.ref_id)), partyId: null,
        });
      }
      for (const p of payments) {
        if (p.invoice_id || p.method_kind === 'credit' || !p.number) continue;
        if (p.direction === 'in' && p.customer_id && liveC.has(p.id)) {
          out.push({ key: `p:${p.id}`, source: 'customer', id: p.id, type: 'receipt', number: p.number, date: p.created_at, amount: p.amount, party: cName.get(p.customer_id) || '', accountId: p.method_kind === 'cash' ? DRAWER : p.method_id, contra: 'customer', note: null, cancelled: false, partyId: p.customer_id });
        } else if (p.direction === 'out' && p.supplier_id && liveS.has(p.id)) {
          out.push({ key: `p:${p.id}`, source: 'supplier', id: p.id, type: 'payment', number: p.number, date: p.created_at, amount: p.amount, party: sName.get(p.supplier_id) || '', accountId: p.method_kind === 'cash' ? DRAWER : p.method_id, contra: 'supplier', note: null, cancelled: false, partyId: p.supplier_id });
        }
      }
      return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, limit);
    },
    /** اسم الحساب المقابل لسند: «مسحوبات صاحب المحل»، «إيراد آخر»، بند المصروف، أو الحساب الخاص. */
    contraName(type, contra) {
      if (!contra) return null;
      if (contra === 'customer') return 'دفعة من دين زبون';
      if (contra === 'supplier') return 'دفعة لتاجر';
      if (contra === 'deposits') return 'عربون طلبية';
      if (contra === 'cheques_out') return type === 'receipt' ? 'شيك رجع' : 'شيك أعطيته';
      if (contra === 'capital') return 'رصيد كان موجودًا (أول المدة)';
      if (contra.startsWith('exp:')) return `مصروف: ${categoryName(contra.slice(4))}`;
      const c = contraChoices(type, repo.accounts(), { tax: true }).find((x) => x.key === contra);
      return c ? c.label : null;
    },

    // ---------- الشيكات ----------
    async cheques() {
      return (await db.cheques.toArray()).filter((c) => !c.deleted);
    },
    /** أرقام الشيكات كلها: قيد في كشف زبون أو تاجر يحمل payment_id منها لا يُعدَّل من الكشف بل من الشيك. */
    async chequeIds() {
      return new Set(await db.cheques.toCollection().primaryKeys());
    },
    async cheque(id) {
      const c = await db.cheques.get(id);
      return c && !c.deleted ? c : null;
    },
    /**
     * شيك جديد: استلمته (in) من زبون أو أعطيته (out) لتاجر — دينه ينزل فورًا، والمال يتحرك حين يُصرف الشيك.
     * c: { direction, number, bank, amount, due_date, party_type, party_id, party_name, note }
     */
    async saveCheque(c) {
      const row = {
        id: uuid(), direction: c.direction, number: c.number ? String(c.number).trim().slice(0, 30) || null : null,
        bank: c.bank ? String(c.bank).trim().slice(0, 40) || null : null, amount: c.amount, due_date: c.due_date,
        party_type: c.party_type === 'customer' || c.party_type === 'supplier' ? c.party_type : 'other',
        party_id: c.party_type === 'customer' || c.party_type === 'supplier' ? c.party_id || null : null,
        party_name: c.party_name ? String(c.party_name).trim().slice(0, 80) || null : null,
        note: c.note ? String(c.note).trim().slice(0, 200) || null : null, status: 'pending',
      };
      const err = chequeProblem(row);
      if (err) throw invalid(err);
      const ent = chequeEntries('record', row);
      const saved = await store.write(async (w) => {
        const ch = await w.put('cheques', { ...row, device_id: getContext().deviceId ?? null });
        for (const e of ent.customer) await w.append('customer_entries', e);
        for (const e of ent.supplier) await w.append('supplier_entries', e);
        return ch;
      });
      repo.invalidate();
      return saved;
    },
    /**
     * حدث على شيك: clear (صُرف: accountId = الصندوق) | bounce (رجع) | endorse (جُيّر: supplierId, supplierName) | cancel (أُلغي)
     * | reopen (ملغى يُنقل إلى الراجعة). شيك أعطيته وخُصم ثم رجع: يعود المال إلى الصندوق الذي خرج منه.
     */
    async chequeAction(id, action, { accountId = null, supplierId = null, supplierName = null } = {}) {
      if (action === 'clear' && !accountId) throw invalid('اختر الصندوق');
      if (action === 'endorse' && !supplierId) throw invalid('اختر التاجر');
      const now = clock();
      const patch = action === 'clear' ? { status: 'cleared', account: accountId }
        : action === 'bounce' ? { status: 'bounced' }
          : action === 'endorse' ? { status: 'endorsed', endorsed_to: supplierId, endorsed_name: supplierName || null }
            : action === 'reopen' ? { status: 'bounced' } : { status: 'cancelled' };
      const saved = await store.write(async (w) => {
        // الحالة تُقرأ داخل المعاملة: ضغطتان سريعتان لا تكتبان الحدث مرتين
        const c = await db.cheques.get(id);
        if (!c || c.deleted) throw invalid('الشيك غير موجود');
        if (!chequeActions(c).includes(action) || action === 'remove') throw invalid('لا يصح هذا مع حالة الشيك الآن');
        if (action === 'bounce' && c.status === 'cleared') {
          await writeReturn(w, c, now);
          patch.account = null;
        }
        const ent = action === 'clear' || action === 'reopen' ? { customer: [], supplier: [] } : chequeEntries(action, c, { supplierId });
        for (const e of ent.customer) await w.append('customer_entries', e);
        for (const e of ent.supplier) await w.append('supplier_entries', e);
        return w.patch('cheques', id, { ...patch, status_at: now });
      });
      repo.invalidate();
      return saved;
    },
    /** تراجع عن آخر حدث: يعود الشيك «بانتظار الصرف»، وتُلغى القيود التي كتبها ذلك الحدث (يبقى قيد الاستلام الأول). */
    async chequeUndo(id) {
      await store.write(async (w) => {
        const c = await db.cheques.get(id);
        if (!c || c.deleted || c.status === 'pending') return;
        // شيك مجيَّر ثم رجع: التراجع يلغي الرجوع وحده ويعيده «مجيَّرًا» (التجيير باقٍ)
        if (c.status === 'bounced' && c.endorsed_to) {
          await undoEntries(w, c, false, (e) => e.amount > 0);
          await w.patch('cheques', id, { status: 'endorsed' });
          return;
        }
        if (c.direction === 'out' && ['bounced', 'cancelled'].includes(c.status) && (await paymentsOf([c])).get(id)?.length) throw invalid('دفعت من هذا الشيك — احذف دفعاته أولًا');
        // خُصم ثم رجع: التراجع يلغي الرجوع وحده، فيعود «صُرف» من صندوقه وفي يومه
        const pair = c.direction === 'out' && c.status === 'bounced' ? (await db.vouchers.toArray()).filter((v) => v.ref_id === id && liveVoucher(v)) : [];
        const paidOut = pair.filter((v) => chequeVoucherKind(v) === 'cleared').sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))[0];
        if (paidOut) {
          for (const v of pair) if (['cleared', 'returned'].includes(chequeVoucherKind(v))) await w.patch('vouchers', v.id, { status: 'void' });
          await undoEntries(w, c, false);
          await w.patch('cheques', id, { status: 'cleared', account: paidOut.account, status_at: paidOut.voucher_at });
          return;
        }
        await undoEntries(w, c, false);
        await w.patch('cheques', id, { status: 'pending', status_at: null, account: null, endorsed_to: null, endorsed_name: null });
      });
      repo.invalidate();
      return repo.cheque(id);
    },
    /** شيك سُجّل خطأ (ولم يُصرف): يُحذف ويُلغى أثره من كشف الزبون أو التاجر. */
    async removeCheque(id) {
      await store.write(async (w) => {
        const c = await db.cheques.get(id);
        if (!c || c.deleted) return;
        if (c.status !== 'pending') throw invalid('الشيك لم يعد بانتظار الصرف');
        await undoEntries(w, c, true);
        await w.patch('cheques', id, { deleted: true });
      });
      repo.invalidate();
    },
    // ---------- شيكاتك التي رجعت ----------
    /** شيكاتك الراجعة وما دُفع منها وما بقي (domain returnState)، المفتوحة أولًا. supplierId: لتاجر واحد. */
    async returned({ supplierId = null, today = localDay(new Date(clock())) } = {}) {
      const list = (await db.cheques.toArray()).filter((c) => !c.deleted && c.direction === 'out' && c.status === 'bounced' && (!supplierId || c.party_id === supplierId));
      const pays = await paymentsOf(list);
      const plans = getSettings().chequePlans || {};
      return list.map((c) => returnState(c, pays.get(c.id), plans[c.id], today))
        .sort((a, b) => (a.open !== b.open ? (a.open ? -1 : 1) : String(b.cheque.status_at || '').localeCompare(String(a.cheque.status_at || ''))));
    },
    async returnedOne(id) { return (await repo.returned()).find((r) => r.cheque.id === id) || null; },
    /** دفعة عن شيك راجع من صندوق (moneyChoices)، كاملة أو جزء. لتاجر: تنزل مما عليك له؛ ولغيره: سند صرف. */
    async payReturned(id, amount, method = null) {
      const r = await repo.returnedOne(id);
      if (!r || !r.open) throw invalid('لم يبقَ شيء على هذا الشيك');
      if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid('اكتب المبلغ');
      if (amount > r.remaining) throw invalid('المبلغ أكبر من الباقي على الشيك');
      const c = r.cheque;
      const note = `دفعة عن ${chequeLabel(c)} الراجع`;
      if (c.party_type === 'supplier' && c.party_id) await inventory.paySupplier(c.party_id, amount, { method, note, chequeId: id });
      else {
        await store.write(async (w) => w.put('vouchers', {
          ...(await nextNumber('payment')), type: 'payment', status: 'final', amount, account: method ? method.id : DRAWER, contra: 'cheques_out', voucher_at: clock(),
          ref_id: id, lines: [{ cheque: 'settle' }], party_name: c.party_name, note, device_id: getContext().deviceId ?? null,
        }));
      }
      repo.invalidate();
      return repo.returnedOne(id);
    },
    /** حذف دفعة عن شيك راجع: يعود مالها إلى صندوقها ويعود الباقي على الشيك. pay: من returnState().pays. */
    async removeReturnedPay(pay) {
      if (pay.source === 'supplier') await inventory.voidSupplierEntry(pay.entry);
      else await repo.voidVoucher(pay.id);
      repo.invalidate();
    },
    /** يقسّط الباقي على شيك راجع بمواعيد { count, period, first_due }، أو يلغي التقسيط (null). المواعيد لا تحرّك مالًا. */
    async planReturned(id, input, unit = 100) {
      const all = await repo.returned();
      const r = all.find((x) => x.cheque.id === id);
      if (!r) throw invalid('الشيك ليس بين الراجعة');
      const { plan, problem } = input ? chequePlan(input, { remaining: r.remaining, paid: r.paid, unit }) : { plan: null };
      if (problem) throw invalid(problem);
      // تبقى خطط الشيكات المفتوحة وحدها، فتبقى الإعدادات صغيرة
      const next = Object.fromEntries(all.filter((x) => x.open && x.plan && x.cheque.id !== id).map((x) => [x.cheque.id, x.plan]));
      if (plan) next[id] = plan;
      await saveSettings({ chequePlans: next });
      return repo.returnedOne(id);
    },
    /** سُدّد خارج هذه الصفحة أو تنازل عنه صاحبه: يخرج من الراجعة بلا حركة مال، وما عليك للتاجر يبقى كما في كشفه. */
    async closeReturned(id) {
      await store.write(async (w) => {
        const c = await db.cheques.get(id);
        if (!c || c.deleted || c.direction !== 'out' || c.status !== 'bounced') throw invalid('الشيك ليس بين الراجعة');
        await w.patch('cheques', id, { status: 'cancelled', status_at: clock() });
      });
      repo.invalidate();
    },
    /** آخر صندوق خُصم منه شيك أعطيته (ليُقترح للتالي)، أو null. */
    async lastChequeAccount() {
      const done = (await repo.cheques()).filter((c) => c.direction === 'out' && c.status === 'cleared' && c.account);
      return done.sort((a, b) => String(b.status_at || '').localeCompare(String(a.status_at || '')))[0]?.account || null;
    },

    /** الشيكات التي حان موعدها أو اقترب. */
    async chequesDue(today) {
      return chequesDue(await repo.cheques(), today);
    },

    /**
     * تصحيح رصيد صندوق أو حساب بنك برقم واحد: «كم فيه فعلًا الآن؟» — يُكتب سند قبض أو صرف بالفرق.
     * reason: 'opening' رصيد كان موجودًا قبل استعمال التطبيق (رأس مال) | 'diff' رسوم بنك أو فرق (مصروف/إيراد آخر).
     * يرجع السند، أو null إن كان الرصيد مطابقًا.
     */
    async correctBalance(accountId, actual, reason = 'opening') {
      if (!Number.isSafeInteger(actual)) throw invalid('اكتب الرصيد الموجود فعلًا');
      const m = (await repo.money()).find((x) => x.id === accountId);
      if (!m || m.kind === 'drawer') throw invalid('الدرج يُصحَّح بإغلاق الصندوق');
      const diff = actual - m.balance;
      if (diff === 0) return null;
      return repo.saveVoucher({
        type: diff > 0 ? 'receipt' : 'payment', amount: Math.abs(diff), account: accountId,
        contra: reason === 'opening' ? 'capital' : diff > 0 ? 'other_income' : 'other_expense', note: 'تصحيح الرصيد',
      });
    },

    /** رصيد حساب واحد الآن (مدين موجب). */
    async balanceOf(key) { const b = await repo.books(); return balances(b.entries).get(key) || 0; },
    titles: VOUCHER_TITLES,
    liveVoucher,
  };

  /** ما دُفع عن هذه الشيكات الراجعة (domain chequePayments). */
  async function paymentsOf(list) {
    if (!list.length) return new Map();
    const ids = [...new Set(list.filter((c) => c.party_type === 'supplier' && c.party_id).map((c) => c.party_id))];
    const [entries, vouchers] = await Promise.all([rowsBy(db, 'supplier_entries', 'supplier_id', ids), db.vouchers.toArray()]);
    const payments = (await db.payments.bulkGet([...new Set(entries.map((e) => e.payment_id).filter(Boolean))])).filter(Boolean);
    return chequePayments({ entries, payments, vouchers });
  }
  /**
   * شيك خُصم ثم أعاده البنك: سند بما خرج يوم صرفه، وسند بما عاد الآن، إلى الصندوق نفسه. فيبقى رصيد كل يوم كما كان،
   * ولا يتغيّر درج أُغلق وعُدّ. بلا اسم موظف: مال الشيك في صندوق صاحب المحل (domain drawerExtraFlows).
   */
  async function writeReturn(w, c, now) {
    const base = {
      status: 'final', amount: c.amount, account: c.account || DRAWER, contra: 'cheques_out', ref_id: c.id, party_name: c.party_name,
      device_id: getContext().deviceId ?? null, created_by: null,
    };
    const paidAt = c.status_at || c.updated_at;
    await w.put('vouchers', { ...base, ...(await nextNumber('payment')), type: 'payment', voucher_at: paidAt, created_at: paidAt, lines: [{ cheque: 'cleared' }], note: `${chequeLabel(c)} خُصم` });
    await w.put('vouchers', { ...base, ...(await nextNumber('receipt')), type: 'receipt', voucher_at: now, created_at: now, lines: [{ cheque: 'returned' }], note: `${chequeLabel(c)} رجع` });
  }

  /** يلغي قيود الشيك في كشوف الزبائن والتجار: كلها (all) أو ما بعد قيد الاستلام الأول فقط. */
  async function undoEntries(w, c, all, only = null) {
    for (const table of ['customer_entries', 'supplier_entries']) {
      const rows = (await db.table(table).toArray()).filter((e) => e.payment_id === c.id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      const gone = cancelledIds(rows);
      const live = rows.filter((e) => !isVoidEntry(e) && !gone.has(e.id));
      // قيد الاستلام (الأول، سالب) يبقى عند التراجع عن حدث؛ وكل ما بعده يُلغى
      const first = live.find((e) => e.amount < 0 && ((table === 'customer_entries' && c.direction === 'in') || (table === 'supplier_entries' && c.direction === 'out')));
      for (const e of live) {
        if (!all && e === first) continue;
        if (only && !only(e)) continue;
        await w.append(table, chequeUndoEntry(e));
      }
    }
  }

  return repo;
}
