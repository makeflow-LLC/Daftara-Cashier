// الزبائن والديون: القائمة (الأكثر دينًا أولًا)، صفحة الزبون (دفعة / دين بضغطتين)، كشف الحساب،
// تذكير وكشف عبر واتساب، والاستيراد من دفترة.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { noteEl, noteInput, header, iconButton, emptyState, actionRow, button, money, secretMoney, input, field, dataTable, helpButton, switchRow } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal, parseDecimal } from '../../domain/money.js';
import { smsLink } from '../../domain/sms.js';
import { partyCard, offsetSheet, undoOffsetSheet } from './party.js';
import { entryLabel, entryNote, isDiscountEntry, isPayoutEntry, isOffsetEntry, isHistoryEntry, editableEntry, normalizePhone, whatsappLink, reminderText } from '../../domain/ledger.js';
import { askSame } from './same.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { showReceipt } from '../sale/receipt.js';
import { debtTabs } from './tabs.js';
import { showVoucher } from './voucher.js';
import { newChequeSheet, openCheque } from '../accounting/cheques.js';
import { statementSheet } from './statement.js';
import { readPrefs } from '../settings/settings.js';
import { noticeBar, noticeRequired, openNotice } from '../transfers/notice.js';
import { creditGate, limitLine } from './limit.js';
import { isWholesaleCustomer, setWholesaleCustomer } from '../../domain/wholesale.js';
import { duesLine, dueReminderText, setTerm } from '../../domain/terms.js';
import { dayText } from '../../domain/lots.js';
import { termPicker } from './dues.js';
import { planForm, openPlan } from '../installments/installments.js';
import { planLine } from '../../domain/installments.js';
import { pointsSheet } from '../loyalty/loyalty.js';
import { brokenCard } from '../tools/daftara.js';
import { brokenImport } from '../../domain/daftara.js';
import { pointsText, pointsValue } from '../../domain/loyalty.js';

const cur = () => app.shop?.base_currency || 'ILS';
// من يبيع أو يسجّل ديونًا يضيف زبونًا ويستلم دفعة؛ المراقب يرى فقط
const canWrite = () => app.canAny('sell', 'credit');
const dateText = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });

/** يفتح رابطًا خارجيًا (واتساب، اتصال): داخل التطبيق يسلّمه أندرويد للتطبيق المناسب. */
export function openLink(url) {
  const native = globalThis.Capacitor?.isNativePlatform?.();
  const w = native ? null : window.open(url, '_blank', 'noopener');
  if (!w) window.location.href = url;
}

/** علامات صغيرة بجانب اسم الزبون في القائمة: فوق حد دينه، زبون جملة. */
function custTags(c) {
  const over = Number.isSafeInteger(c.credit_limit) && c.balance > c.credit_limit;
  const wholesale = app.feature('wholesale') && isWholesaleCustomer(app.shop?.settings, c.id);
  if (!over && !wholesale) return null;
  return [over ? h('span', { class: 'tag-over' }, 'فوق الحد') : null, wholesale ? h('span', { class: 'tier-badge' }, 'جملة') : null];
}

// ============ القائمة ============
export function renderCustomers(el) {
  let all = [];
  // «أخفِ ديون الزبائن» (الإعدادات ← القفل والأصوات وشاشة البيع): نجوم حتى تُضغط العين، وتعود مخفية عند كل فتح للصفحة
  const hides = readPrefs().hideDebts === true;
  let hidden = hides;
  const eye = hides ? iconButton('eye', 'أظهر الديون', () => { hidden = !hidden; fill(eye, icon(hidden ? 'eye' : 'eyeOff')); eye.setAttribute('aria-label', hidden ? 'أظهر الديون' : 'أخفِ الديون'); paint(); }) : null;
  const stars = () => h('span', { class: 'secret-stars muted', 'aria-label': 'مخفي' }, '••••');
  let query = '';
  const search = input({ type: 'search', placeholder: 'ابحث بالاسم أو رقم الجوال', autocomplete: 'off', oninput: (e) => { query = e.target.value; paint(); } });
  const totalEl = h('div');
  const body = h('div');
  const brokenEl = h('div');
  const tabs = debtTabs('customers');
  const tools = h('div');
  // من يراقب فقط (لا يبيع ولا يسجّل ديونًا) يرى القائمة ولا يضيف
  const paintTools = () => {
    const credit = canWrite() && app.can('credit');
    const add = canWrite() ? { label: 'زبون جديد', icon: 'plus', onclick: () => editCustomer(null, (c) => navigate(`/customers/view?id=${c.id}`)) } : null;
    const bring = [
      credit ? { label: 'نقل من دفترة', sub: 'زبائنك وديونهم وحركاتهم بملف واحد', icon: 'swap', onclick: () => navigate('/tools/daftara') } : null,
      credit ? { label: 'استيراد الزبائن من ملف Excel', sub: 'كل الزبائن وديونهم مرة واحدة', icon: 'clipboard', onclick: () => navigate('/customers/import') } : null,
    ];
    const see = app.can('see_debts') ? [
      { label: 'ذكّر الزبائن', tone: 'teal', sub: 'واتساب لكل من عليه دين', icon: 'chat', onclick: () => navigate('/customers/remind') },
      { label: 'أعمار الديون', tone: 'amber', sub: 'من تأخر ومنذ متى', icon: 'chart', onclick: () => navigate('/customers/aging') },
      { label: 'مواعيد السداد', sub: 'فواتير آجلة حلّ موعدها أو اقترب', icon: 'calendar', onclick: () => navigate('/customers/dues') },
      app.feature('installments') ? { label: 'التقسيط', icon: 'calendar', onclick: () => navigate('/installments') } : null,
    ] : [];
    // محل بلا زبائن: النقل والاستيراد ظاهران. بعدها: الإضافة والتذكير، والباقي في «المزيد»
    fill(tools, all.length ? actionRow([add, ...see, ...bring], { title: 'المزيد للديون', lead: see.length ? 3 : 1 }) : actionRow([add, ...bring], { all: true }));
  };

  el.append(
    header('الزبائن', { actions: [eye] }),
    h('div', { class: 'page' },
      tabs.el,
      brokenEl,
      totalEl,
      h('div', { class: 'search-row' }, icon('search', 20), search),
      tools,
      body,
    ),
  );

  function paint() {
    const owing = all.filter((c) => c.balance > 0);
    const total = owing.reduce((a, c) => a + c.balance, 0);
    // المجموع لمن له صلاحية «يرى مجموع الديون»؛ رصيد كل زبون يبقى ظاهرًا ليُخدم
    // فوقها مفتاح «الزبائن / التجار» بمجموع كل منهما: لا نكرّره في بطاقة ثانية
    const count = `${owing.length} زبون عليه دين من ${all.length}`;
    fill(totalEl, !all.length || !app.can('see_debts') ? null : tabs.el ? h('p', { class: 'debt-note' }, count) : h('div', { class: 'debt-card' },
      h('div', { class: 'hero-label' }, 'لك عند الزبائن'),
      h('div', { class: 'hero-value' }, secretMoney(total)),
      h('div', { class: 'hero-mini-label' }, count)));
    if (!all.length) {
      fill(body, emptyState('users', 'لا زبائن بعد', 'أضف زبونًا، أو ارفع ملف Excel فيه زبائنك وديونهم فيدخلون كلهم مرة واحدة، أو انقلهم من تطبيق دفترة بضغطة.',
        canWrite() && app.can('credit') ? button('انقل من دفترة', { icon: 'swap', onclick: () => navigate('/tools/daftara') }) : null));
      return;
    }
    const items = app.customers.search(all, query);
    if (isWide() && items.length) {
      fill(body, dataTable({
        rows: items,
        onRow: (c) => navigate(`/customers/view?id=${c.id}`),
        columns: [
          { key: 'name', label: 'الزبون', grow: true, by: (c) => c.name, cell: (c) => h('span', { class: 'dt-name' }, h('span', { class: `avatar ${!hidden && c.balance > 0 ? 'owed' : ''}` }, c.name.trim().charAt(0)), h('span', null, c.name, hidden ? null : custTags(c))) },
          { key: 'phone', label: 'الجوال', by: (c) => c.phone || '', cell: (c) => (c.phone ? h('span', { class: 'num' }, c.phone) : h('span', { class: 'muted' }, '—')) },
          { key: 'note', label: 'ملاحظة', cell: (c) => c.note || '' },
          { key: 'balance', label: 'عليه', num: true, by: (c) => c.balance, cell: (c) => (hidden ? stars() : c.balance ? h('span', { class: c.balance > 0 ? 'owed' : 'credit' }, money(c.balance)) : h('span', { class: 'muted' }, 'لا دين')) },
        ],
      }));
      return;
    }
    fill(body, items.length ? h('div', { class: 'list soft-list' }, ...items.slice(0, 200).map((c) => h('button', {
      class: 'row row-tap', type: 'button', onclick: () => navigate(`/customers/view?id=${c.id}`),
    }, h('span', { class: `avatar ${!hidden && c.balance > 0 ? 'owed' : ''}` }, c.name.trim().charAt(0)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, c.name, hidden ? null : custTags(c)), c.phone ? h('span', { class: 'row-sub num' }, c.phone) : null),
      hidden ? h('span', { class: 'row-end' }, stars()) : c.balance ? h('span', { class: `row-end ${c.balance > 0 ? 'owed' : 'credit'}` }, money(c.balance)) : h('span', { class: 'row-end muted small' }, 'لا دين'))))
      : emptyState('search', 'لا نتائج', `لا زبون يطابق «${query}»`));
  }

  async function load() {
    all = await app.customers.list();
    const broken = canWrite() && app.can('credit') ? brokenImport(all).length : 0;
    fill(brokenEl, broken ? brokenCard(broken) : null);
    paintTools(); paint(); tabs.refresh();
  }
  load();
  return bus.on('data', (e) => { if (e.tables.includes('customers') || e.tables.includes('customer_entries')) load(); });
}

// ============ صفحة الزبون ============
export async function renderCustomer(el, params) {
  let c = await app.customers.get(params.id);
  if (!c) { navigate('/customers', { replace: true }); return undefined; }
  // قيود الشيكات (payment_id = رقم الشيك) تُفتح على الشيك نفسه ولا تُعدَّل من الكشف
  let chequeIds = await app.accounting.chequeIds();
  // خطط التقسيط على هذا الزبون (الإعدادات ← الميزات ← التقسيط)
  const plansOn = app.feature('installments') && app.can('see_debts');
  let plans = plansOn ? await app.installments.forCustomer(c.id) : [];
  // نقاط الولاء (الإعدادات ← الميزات): رصيده يظهر حين يعمل البرنامج أو له نقاط من قبل
  const loyaltyOn = app.feature('loyalty');
  let points = loyaltyOn ? await app.loyalty.balance(c.id) : 0;
  // هو تاجر عندك أيضًا؟ (تشتري منه كما تبيعه) — حساب التاجر المرتبط به
  let sup = await app.inventory.supplierOfCustomer(c.id);
  // مواعيد سداد فواتيره الآجلة (domain/terms.js)
  let dues = await app.customers.duesOf(c.id);
  // كم سعرًا خاصًا له (domain/custprices.js)
  let prices = await app.custPrices.count(c.id);
  const top = h('div');
  const list = h('div');
  const titleEl = h('h1', null, c.name);

  el.append(
    h('header', { class: 'topbar' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'رجوع', onclick: () => history.back() }, icon('back')),
      h('div', { class: 'topbar-title' }, titleEl),
      h('div', { class: 'topbar-actions' }, canWrite() ? iconButton('edit', 'تعديل الزبون', () => editCustomer(c, load, !app.can('delete') ? null : async () => {
        await app.customers.remove(c.id);
        history.back();
        toast(`حُذف «${c.name}»`, { undo: () => app.customers.restore(c.id) });
      })) : null, helpButton()),
    ),
    h('div', { class: 'page split' }, top, list),
  );

  function paint() {
    titleEl.textContent = c.name;
    const owes = c.balance > 0;
    const phone = normalizePhone(c.phone);
    const line = duesLine(dues, cur());
    const dueAt = new Map(dues.items.map((x) => [x.invoice_id, x]));
    // سطر فاتورة لم تُسدَّد بعد: موعدها بجانب تاريخها
    const dueOn = (e) => { const x = e.type === 'sale_credit' && !e.cancelled ? dueAt.get(e.invoice_id) : null; return x ? [' · ', h('span', { class: x.state === 'overdue' ? 'owed' : '' }, 'موعدها ', num(dayText(x.date)))] : null; };
    const days = c.oldestUnpaidAt ? Math.floor((Date.now() - Date.parse(c.oldestUnpaidAt)) / 86400000) : 0;
    fill(top,
      h('div', { class: `balance-card ${owes ? 'owed' : 'clear'}` },
        h('div', { class: 'hero-label' }, owes ? 'عليه' : c.balance < 0 ? 'له عندك' : 'لا شيء عليه'),
        h('div', { class: 'hero-value' }, money(Math.abs(c.balance))),
        owes && days >= 1 ? h('div', { class: 'hero-mini-label' }, `أقدم دين منذ ${days} يوم`) : null,
        c.note ? h('div', { class: 'hero-mini-label' }, c.note) : null),
      // حد الدين (من بطاقته) ومتاحه، وعلامة زبون الجملة
      h('div', { class: 'cust-tags' },
        c.credit_limit !== null && c.credit_limit !== undefined ? limitLine({ limited: true, limit: c.credit_limit, balance: c.balance, available: Math.max(0, c.credit_limit - c.balance) }) : null,
        line ? h('div', { class: `limit-line ${line.tone}` }, icon('calendar', 15), h('span', null, line.text)) : null,
        app.feature('wholesale') && isWholesaleCustomer(app.shop?.settings, c.id) ? h('div', { class: 'limit-line tier' }, icon('box', 15), h('span', null, 'زبون جملة: فواتيره بسعر الجملة')) : null),
      sup ? partyCard({ side: 'customer', owes: c.balance, owed: sup.balance, onOpen: () => navigate(`/suppliers/view?id=${sup.id}`),
        onOffset: canWrite() ? () => offsetSheet({ customerId: c.id, name: c.name, owes: c.balance, owed: sup.balance, plans, onDone: load }) : null }) : null,
      canWrite() ? h('div', { class: 'big-actions' },
        h('button', { class: 'big-btn pay', type: 'button', onclick: () => amountSheet('payment') }, icon('cash', 26), h('span', null, 'استلمت دفعة')),
        app.can('credit') ? h('button', { class: 'big-btn debt', type: 'button', onclick: () => amountSheet('debt') }, icon('plus', 26), h('span', null, 'دين جديد')) : null) : null,
      // له رصيد عندك (دفع أكثر من دينه أو رجّع بضاعة): يأخذه نقدًا فيخرج من الصندوق
      canWrite() && c.balance < 0 && app.can('cash') ? button('صرفت له من رصيده', { kind: 'outline', block: true, icon: 'cash', onclick: () => payoutSheet() }) : null,
      h('div', { class: 'mini-actions' },
        miniBtn('alert', 'تذكير واتساب', () => send(dues.items.some((x) => x.days <= 0) ? dueReminderText({ shopName: app.shop.name, customerName: c.name, dues, balance: c.balance, currency: cur() }) : reminderText({ shopName: app.shop.name, customerName: c.name, balance: c.balance, currency: cur() })), !owes),
        miniBtn('receipt', 'كشف حساب', () => statementSheet(c, { openLink }), !c.entries.length),
        miniBtn('phone', 'اتصال', () => openLink(`tel:+${phone}`), !phone),
        miniBtn('chat', 'رسالة SMS', async () => openLink(smsLink(phone, await app.sms.text('reminder', c))), !phone),
        app.can('discount') ? miniBtn('tag', prices ? `أسعاره الخاصة (${prices})` : 'أسعار خاصة', () => navigate(`/customers/prices?id=${c.id}`)) : null,
        // تشتري منه (جهاز مستعمل، بضاعة…): فاتورة شراء على حسابه كتاجر — يُنشأ الحساب مرتبطًا به أول مرة
        app.can('purchases') ? miniBtn('truck', 'شراء منه', async () => { const x = await app.inventory.supplierOfCustomer(c.id, { create: true }); navigate(`/inventory/purchase?supplier=${x.id}`); }) : null),
      pointsRow(),
      plansSection(owes),
    );
    // دفعة: الضغط يفتح سند القبض (ومنه التعديل والحذف لمن يملك الصلاحية)
    const tapOf = (e) => {
      if (e.cancelled) return null;
      if (e.payment_id && chequeIds.has(e.payment_id)) return () => openCheque(e.payment_id, load);
      const canEdit = editableEntry(e) && app.can('delete');
      return e.invoice_id ? () => showReceipt(e.invoice_id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true, onChanged: load })
        : e.type === 'payment' && e.payment_id ? () => showVoucher(e.payment_id, { doneLabel: 'إغلاق', onEdit: canEdit ? () => entrySheet(e) : null })
          : canEdit ? () => entrySheet(e) : isOffsetEntry(e) && app.can('delete') ? () => undoOffsetSheet(e, 'customer', load) : null;
    };
    if (isWide() && c.entries.length) {
      // الحاسوب: كشف حساب بأعمدة (عليه / دفع / الرصيد) كدفتر الأستاذ
      const amt = (v) => num(formatMoney(v, cur(), { symbol: false }));
      fill(list, h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'كشف الحساب'), dataTable({
        rows: c.entries,
        onRow: (e) => { const t = tapOf(e); if (t) t(); },
        rowClass: (e) => (e.cancelled ? 'dt-cancelled' : ''),
        columns: [
          { key: 'date', label: 'التاريخ', by: (e) => e.created_at, cell: (e) => [num(dateText(e.created_at)), dueOn(e)] },
          { key: 'what', label: 'البيان', grow: true, cell: (e) => [entryLabel(e), e.cancelled ? [' ', h('span', { class: 'tag-cancelled' }, 'ملغاة')] : null, noteEl(entryNote(e))] },
          { key: 'debit', label: 'عليه', num: true, by: (e) => Math.max(0, e.amount), cell: (e) => (e.amount > 0 ? h('span', { class: e.cancelled ? '' : 'owed' }, amt(e.amount)) : '') },
          { key: 'credit', label: 'دفع', num: true, by: (e) => Math.max(0, -e.amount), cell: (e) => (e.amount < 0 ? h('span', { class: e.cancelled ? '' : 'credit' }, amt(-e.amount)) : '') },
          { key: 'balance', label: 'الرصيد', num: true, cell: (e) => (e.cancelled ? '' : amt(e.balance)) },
        ],
      })));
      return;
    }
    fill(list, c.entries.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'كشف الحساب'),
      h('div', { class: 'list' }, ...c.entries.map((e) => {
        const tap = tapOf(e);
        if (e.cancelled) {
          return h('div', { class: 'row entry-cancelled' },
            h('span', { class: 'row-ic' }, icon('x', 20)),
            h('span', { class: 'row-main' },
              h('span', { class: 'row-title' }, entryLabel(e), ' ', h('span', { class: 'tag-cancelled' }, 'ملغاة')),
              h('span', { class: 'row-sub' }, num(dateText(e.created_at)))),
            h('span', { class: 'row-end' }, num(formatMoney(Math.abs(e.amount), cur(), { symbol: false }))));
        }
        return h(tap ? 'button' : 'div', { class: `row ${tap ? 'row-tap' : ''}`, type: tap ? 'button' : null, onclick: tap },
          h('span', { class: `row-ic ${e.amount > 0 ? 'ic-debt' : ''}` }, icon(e.amount > 0 ? 'plus' : isDiscountEntry(e) ? 'tag' : 'check', 20)),
          h('span', { class: 'row-main' },
            h('span', { class: 'row-title' }, entryLabel(e), noteEl(entryNote(e))),
            h('span', { class: 'row-sub' }, num(dateText(e.created_at)), ' · الرصيد ', num(formatMoney(e.balance, cur())), dueOn(e))),
          h('span', { class: `row-end ${e.amount > 0 ? 'owed' : 'credit'}` }, num(`${e.amount > 0 ? '+' : '−'}${formatMoney(Math.abs(e.amount), cur(), { symbol: false })}`)));
      })))
      : emptyState('receipt', 'لا حركات بعد', 'سجّل دينًا أو دفعة، أو بِع له بالآجل من شاشة البيع.'));
  }

  // تعديل أو حذف دين/دفعة: يُضاف قيد تصحيح (والدرج يُصحَّح للدفعات النقدية)، والأصلية تظهر «ملغاة»
  function entrySheet(e) {
    const isPay = e.type === 'payment';
    const isDisc = isDiscountEntry(e);
    const what = isPay ? 'الدفعة' : isDisc ? 'الخصم' : 'الحركة';
    const minor = CURRENCIES[cur()].minor;
    const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', value: formatDecimal(Math.abs(e.amount), minor, { trim: true, group: false }) });
    const note = noteInput(entryNote(e), isHistoryEntry(e));
    let busy = false;
    openSheet((close) => h('form', {
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (busy) return;
        const v = parseMoney(amt.value || '', cur());
        if (!v || v <= 0) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
        if (v === Math.abs(e.amount) && (note.value.trim() || null) === entryNote(e)) { close(); return; }
        busy = true;
        // زيادة دين يدوي تمرّ من حد الدين كأنها دين جديد بالفرق
        if (e.amount > 0 && v > e.amount && !isPayoutEntry(e) && !(await creditGate(c.id, v - e.amount, { what: 'تعديل دين' }))) { busy = false; return; }
        try {
          await app.customers.editEntry(e, v, note.value);
          feedback.ok(); close(); await load();
          toast(`${isDisc ? 'عُدّل الخصم' : `عُدّلت ${what}`} — الرصيد الآن ${formatMoney(c.balance, cur())}`, { kind: 'ok', ms: 3500 });
        } catch (err) { busy = false; feedback.error(); toast(err.errors?.amount || 'تعذّر الحفظ', { kind: 'error' }); }
      },
    },
      h('p', { class: 'muted' }, `${entryLabel(e)} بتاريخ `, num(dateText(e.created_at))),
      field(isPay ? 'مبلغ الدفعة' : isDisc ? 'مبلغ الخصم' : 'المبلغ', amt),
      field('ملاحظة', note),
      button('حفظ التعديل', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      h('button', {
        class: 'btn btn-text btn-block btn-danger-text', type: 'button',
        onclick: async () => {
          if (busy) return;
          busy = true;
          try {
            const undo = await app.customers.voidEntry(e);
            feedback.ok(); close(); await load();
            toast(isDisc ? 'حُذف الخصم' : `حُذفت ${what}`, { undo: async () => { await app.customers.voidEntry(undo); await load(); } });
          } catch (err) { busy = false; feedback.error(); toast(err.errors?.amount || 'تعذّر الحذف', { kind: 'error' }); }
        },
      }, icon('trash', 20), h('span', null, `حذف ${isDisc ? 'هذا' : 'هذه'} ${what}`)),
      isPay ? h('p', { class: 'muted small' }, 'إن كانت نقدًا يُصحَّح الصندوق تلقائيًا.') : null,
    ), { title: `تعديل ${what}` });
    setTimeout(() => { amt.focus(); amt.select(); }, 150);
  }

  // صرف رصيد الزبون: «له عندي 210، دفعت له 50» — ينقص رصيده ويخرج من الصندوق
  function payoutSheet() {
    const minor = CURRENCIES[cur()].minor;
    const credit = -c.balance;
    const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0' });
    const note = input({ maxlength: 60, placeholder: 'ملاحظة (اختياري)' });
    let busy = false;
    openSheet((close) => h('form', {
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (busy) return;
        const v = parseMoney(amt.value || '', cur());
        if (!v || v <= 0) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
        busy = true;
        try {
          const cash = (await app.sales.paymentMethods()).find((m) => m.kind === 'cash') || null;
          await app.customers.payOut(c.id, v, cash, { note: note.value });
          feedback.ok(); close(); await load();
          toast(c.balance < 0 ? `صُرف له ${formatMoney(v, cur())} — الباقي له ${formatMoney(-c.balance, cur())}` : `صُرف له ${formatMoney(v, cur())} — لم يبقَ له شيء`, { kind: 'ok', ms: 3500 });
        } catch (err) { busy = false; feedback.error(); toast(err.errors?.amount || 'تعذّر الحفظ', { kind: 'error' }); }
      },
    },
      h('p', { class: 'muted' }, 'له عندك ', num(formatMoney(credit, cur())), '. ما تصرفه له يخرج من الصندوق نقدًا.'),
      field('المبلغ الذي أخذه', amt),
      h('div', { class: 'chips pay-quick' }, h('button', { class: 'chip', type: 'button', onclick: () => { amt.value = formatDecimal(credit, minor, { trim: true, group: false }); } }, 'كل رصيده ', num(formatMoney(credit, cur())))),
      field('ملاحظة', note),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ), { title: `صرف رصيد لـ ${c.name}` });
    setTimeout(() => amt.focus(), 150);
  }

  function miniBtn(ic, label, onclick, disabled) {
    return h('button', { class: 'mini-btn', type: 'button', onclick, disabled: !!disabled }, icon(ic, 20), h('span', null, label));
  }

  function send(text) {
    if (!normalizePhone(c.phone)) toast('لا رقم جوال لهذا الزبون — اختر جهة الاتصال من واتساب');
    openLink(whatsappLink(c.phone, text));
  }

  // نقاط الولاء: رصيده وقيمته، والضغط يفتح حركاته (وهدية أو خصم نقاط لمن له الصلاحية)
  function pointsRow() {
    const rules = loyaltyOn ? app.loyalty.rules() : null;
    if (!loyaltyOn || (!rules && !points)) return null;
    const v = pointsValue(Math.max(0, points), rules);
    return h('div', { class: 'cust-plans' }, h('button', { class: 'row row-tap', type: 'button', onclick: () => pointsSheet({ id: c.id, name: c.name, phone: c.phone }, load) },
      h('span', { class: 'row-ic' }, icon('star', 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'نقاطه: ', num(pointsText(points))),
        h('span', { class: 'row-sub' }, !rules ? 'برنامج النقاط متوقف' : points >= rules.min ? ['تساوي ', num(formatMoney(v, cur())), ' خصمًا'] : points > 0 ? ['يصرفها حين تصل ', num(pointsText(rules.min))] : 'يكسب مع كل فاتورة باسمه')),
      icon('chevron', 20, 'row-go')));
  }

  // التقسيط: الخطط الجارية (والمنتهية حديثًا) بحالها، و«قسّط دينه» لمن يبيع بالآجل
  function plansSection(owes) {
    if (!plansOn) return null;
    const shown = plans.filter((r) => r.progress.status === 'active');
    const room = c.balance - shown.reduce((a, r) => a + r.progress.remaining, 0);
    const canPlan = owes && app.can('credit') && room > 0;
    if (!shown.length && !canPlan) return null;
    return h('div', { class: 'cust-plans' },
      ...shown.map((r) => h('button', { class: `row row-tap ${r.progress.lateCount ? 'row-danger' : ''}`, type: 'button', onclick: () => openPlan(r.plan.id, load) },
        h('span', { class: 'row-ic' }, icon('calendar', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'تقسيط ', num(r.plan.number), ' — الباقي ', num(formatMoney(r.progress.remaining, cur()))),
          h('span', { class: 'row-sub' }, planLine(r.progress, cur()))))),
      canPlan ? button(shown.length ? 'قسّط باقي دينه' : 'قسّط دينه', { kind: 'outline', block: true, icon: 'calendar', onclick: () => planForm({ customer: { id: c.id, name: c.name }, onSaved: load }) }) : null);
  }

  // مبلغ بضغطتين: اكتب الرقم ← حفظ. للدفعة زر «كامل المبلغ»، وخانة «خصم» تُقفل الدين بأقل منه.
  async function amountSheet(kind) {
    const isPay = kind === 'payment';
    const minor = CURRENCIES[cur()].minor;
    const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0' });
    const note = input({ maxlength: 80, placeholder: isPay ? 'مثال: دفعة شهر 11، حوّلها ابنه (اختياري)' : 'مثال: خضار، سجائر (اختياري)' });
    // الخصم: «عليه 2710، دفع 2700 وخصمت له 10» — ينقص الدين ولا يدخل الصندوق. لمن له صلاحية الخصم.
    const canDisc = isPay && c.balance > 0 && app.can('discount');
    const disc = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0' });
    const discHint = h('span', { class: 'field-hint' });
    const discQuick = h('div', { class: 'chips pay-quick' });
    const fmt = (v) => formatDecimal(v, minor, { trim: true, group: false });
    const read = (el) => (el.value.trim() ? parseMoney(el.value, cur()) : 0);
    function paintDisc() {
      if (!canDisc) return;
      const v = read(amt), d = read(disc);
      const left = v === null ? null : c.balance - v;
      // دفع أقل من الدين: ضغطة تخصم له الباقي فيُقفل الدين
      fill(discQuick, left > 0 && !d ? h('button', { class: 'chip', type: 'button', onclick: () => { disc.value = fmt(left); paintDisc(); } }, 'اخصم له الباقي ', num(formatMoney(left, cur()))) : null);
      discHint.className = 'field-hint';
      if (!d || v === null || d === null) { discHint.textContent = 'الخصم ينقص الدين ولا يدخل الصندوق — مثلًا عليه 2710 ودفع 2700: اخصم له 10 فيُقفل الدين.'; return; }
      const after = c.balance - v - d;
      if (after < 0) { discHint.className = 'field-hint bad'; discHint.textContent = left > 0 ? `الخصم أكبر من الباقي — أقصاه ${formatMoney(left, cur())}` : 'لا باقٍ عليه بعد هذه الدفعة ليُخصم'; return; }
      discHint.className = 'field-hint ok';
      discHint.textContent = after === 0 ? `يُخصم له ${formatMoney(d, cur())} ويُقفل الدين` : `يُخصم له ${formatMoney(d, cur())} — الباقي عليه ${formatMoney(after, cur())}`;
    }
    amt.addEventListener('input', paintDisc);
    disc.addEventListener('input', paintDisc);
    paintDisc();
    // طرق الدفع، ومعها صناديق المحل الإضافية (خزنة، حساب بنك) إن وُجدت: الدفعة تدخل حيث وُضعت
    const methods = isPay ? [...(await app.sales.paymentMethods()).filter((m) => m.kind !== 'credit'), ...(app.feature('accounting') ? (await app.accounting.moneyChoices()).filter((m) => m.box) : [])] : [];
    let method = methods.find((m) => m.kind === 'cash') || methods[0] || null;
    const chips = h('div', { class: 'chips' });
    // دفع بحوالة: إشعارها يُفحص (مكرر؟ ناقص؟) ويُحفظ مع الدفعة
    let notice = null;
    const nBar = isPay ? noticeBar({ get: () => notice, set: (n) => { notice = n; }, amount: () => read(amt) || null }) : null;
    const paintChips = () => {
      fill(chips, ...methods.map((m) => h('button', { class: `chip ${method === m ? 'on' : ''}`, type: 'button', onclick: () => { method = m; paintChips(); } }, m.name)));
      if (nBar) nBar.hidden = method?.kind !== 'transfer';
    };
    paintChips();
    // دفعة من زبون عليه خطة تقسيط جارية: تُحسب من أقساطها (يُلغى بضغطة إن كانت عن دين آخر)
    const activePlans = isPay ? plans.filter((r) => r.progress.status === 'active') : [];
    let planPick = activePlans[0] || null;
    const planBox = h('div', { class: 'field' });
    const paintPlan = () => fill(planBox, activePlans.length ? h('div', { class: 'chips' },
      ...activePlans.map((r) => h('button', { class: `chip ${planPick === r ? 'on' : ''}`, type: 'button', onclick: () => { planPick = r; paintPlan(); } }, 'عن التقسيط ', num(r.plan.number))),
      h('button', { class: `chip ${planPick ? '' : 'on'}`, type: 'button', onclick: () => { planPick = null; paintPlan(); } }, 'دفعة عامة')) : null,
    planPick ? h('span', { class: 'field-hint' }, planLine(planPick.progress, cur())) : null);
    paintPlan();
    let busy = false;
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (busy) return;
        const v = amt.value.trim() ? parseMoney(amt.value, cur()) : 0;
        const d = canDisc ? read(disc) : 0;
        if (d === null || d < 0) { feedback.error(); toast('اكتب مبلغ الخصم', { kind: 'error' }); disc.focus(); return; }
        if (v === null || v < 0 || (!v && !d)) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
        if (isPay && v && method?.kind === 'transfer' && !notice && noticeRequired()) {
          const form = e.target;
          openNotice({ amount: v, saveLabel: 'اعتمد واحفظ الدفعة', onSave: (n) => { notice = n; nBar.repaint(); form.requestSubmit(); }, onSkip: () => { notice = {}; form.requestSubmit(); } });
          return;
        }
        busy = true;
        // حد دين الزبون: دين يدوي فوقه يحتاج تأكيدًا أو موافقة
        if (!isPay && !(await creditGate(c.id, v, { what: 'دين' }))) { busy = false; return; }
        try {
          if (planPick && v + d > planPick.progress.remaining) throw Object.assign(new Error('x'), { errors: { amount: `المبلغ أكبر من الباقي على خطة التقسيط (${formatMoney(planPick.progress.remaining, cur())}) — اختر «دفعة عامة»` } });
          const entry = isPay ? await app.customers.recordPayment(c.id, v, method, { discount: d, note: note.value, planId: planPick ? planPick.plan.id : null, notice: method?.kind === 'transfer' ? notice : null }) : await app.customers.addDebt(c.id, v, note.value);
          if (v) app.sms.notify(isPay ? 'payment' : 'debt', c, v); // رسالة SMS تلقائية إن شغّلها صاحب المحل
          feedback.ok();
          close();
          await load();
          const left = `الباقي عليه ${formatMoney(Math.max(0, c.balance), cur())}`;
          toast(!isPay ? `سُجّل دين ${formatMoney(v, cur())}`
            : d && v ? `استُلمت ${formatMoney(v, cur())} وخُصم ${formatMoney(d, cur())} — ${c.balance > 0 ? left : 'أُقفل الدين'}`
              : d ? `خُصم ${formatMoney(d, cur())} — ${c.balance > 0 ? left : 'أُقفل الدين'}`
                : `استُلمت ${formatMoney(v, cur())} — ${left}`, { kind: 'ok', ms: 3500 });
          // سند قبض بالدفعة: يُرسل للزبون واتساب أو يُطبع
          if (isPay && entry && entry.payment_id) showVoucher(entry.payment_id);
        } catch (err) { busy = false; feedback.error(); toast(err.errors?.amount || err.errors?.discount || 'تعذّر الحفظ', { kind: 'error' }); }
      },
    },
      field(isPay ? 'المبلغ المستلم' : 'مبلغ الدين', amt),
      isPay && c.balance > 0 ? h('div', { class: 'chips pay-quick' }, h('button', { class: 'chip', type: 'button', onclick: () => { amt.value = fmt(c.balance); disc.value = ''; paintDisc(); } }, 'كامل المبلغ ', num(formatMoney(c.balance, cur())))) : null,
      isPay && methods.length > 1 ? h('div', { class: 'field' }, chips) : null,
      nBar,
      activePlans.length ? planBox : null,
      canDisc ? h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'خصم (اختياري)'), disc, discHint) : null,
      canDisc ? discQuick : null,
      field('ملاحظة', note),
      button(isPay ? 'حفظ الدفعة' : 'حفظ الدين', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      // دفع بشيك: دينه ينزل الآن، والمال يدخل حين يُصرف الشيك (المحاسبة ← الشيكات)
      isPay && app.feature('accounting') && app.can('cash') ? button('استلمت شيكًا', { kind: 'outline', block: true, icon: 'cheque', onclick: () => {
        const v = parseMoney(amt.value || '', cur());
        close();
        newChequeSheet({ direction: 'in', party: c, partyType: 'customer', amount: v > 0 ? v : null, onSaved: load });
      } }) : null,
      // الزبون يدفع من محفظته: رمز QR بالمبلغ المكتوب، والدفعة تُسجَّل على حسابه بعد التأكد من وصولها
      isPay ? button('ادفع بالمحفظة (QR)', { kind: 'outline', block: true, icon: 'wallet', onclick: () => {
        const v = parseMoney(amt.value || '', cur());
        close();
        navigate(`/wallet?customer=${c.id}${v > 0 ? `&amount=${fmt(v)}` : ''}`);
      } }) : null,
    ), { title: isPay ? `دفعة من ${c.name}` : `دين على ${c.name}` });
    setTimeout(() => amt.focus(), 150);
  }

  async function load() {
    const next = await app.customers.get(params.id);
    chequeIds = await app.accounting.chequeIds();
    if (plansOn) plans = await app.installments.forCustomer(params.id);
    if (loyaltyOn) points = await app.loyalty.balance(params.id);
    sup = await app.inventory.supplierOfCustomer(params.id);
    dues = await app.customers.duesOf(params.id);
    prices = await app.custPrices.count(params.id);
    if (next) { c = next; paint(); }
  }
  paint();
  // قادم من «قبض دفعة» أو «دين جديد» (الرئيسية والبحث): ورقته تُفتح فوق صفحته. تُمسح من العنوان حتى لا تتكرر عند الرجوع
  if (params.do) {
    history.replaceState(null, '', `#/customers/view?id=${c.id}`);
    if (canWrite() && (params.do === 'payment' || (params.do === 'debt' && app.can('credit')))) amountSheet(params.do);
  }
  return bus.on('data', (e) => { if ((e.source === 'remote' && (e.tables.includes('customers') || e.tables.includes('customer_entries'))) || e.tables.includes('installment_plans') || e.tables.includes('loyalty_entries')) load(); });
}

// ============ إضافة / تعديل ============
/** onSaved(الزبون): المحفوظ، أو المسجّل من قبل إن اختاره صاحب المحل بدل التكرار. */
export function editCustomer(c, onSaved, onDelete = null) {
  let busy = false;
  const name = input({ value: c ? c.name : '', maxlength: 60, placeholder: 'اسم الزبون' });
  const phone = input({ value: c ? c.phone || '' : '', type: 'tel', inputmode: 'tel', dir: 'ltr', placeholder: '059xxxxxxx' });
  const note = input({ value: c ? c.note || '' : '', maxlength: 120, placeholder: 'اختياري' });
  // خصم دائم لهذا الزبون (زبون جملة أو قريب): يُطبَّق على فاتورته تلقائيًا حين يُختار في البيع
  const discs = app.shop?.settings?.customerDiscounts || {};
  const disc = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0', value: c && discs[c.id] ? formatDecimal(discs[c.id], 2, { trim: true, group: false }) : '' });
  // حد الدين: لمن يملك «يتجاوز حد دين الزبون» (صاحب المحل والمدير). فارغ = بلا حد، 0 = لا آجل له أبدًا
  const canLimit = app.can('over_limit') && app.can('credit');
  const limit = input({ dir: 'ltr', inputmode: 'decimal', placeholder: 'بلا حد', value: c && Number.isSafeInteger(c.credit_limit) ? formatDecimal(c.credit_limit, CURRENCIES[cur()].minor, { trim: true, group: false }) : '' });
  // زبون جملة: فواتيره بسعر الجملة وحدها (settings.wholesaleCustomers). لمن يعطي خصمًا
  const canTier = app.feature('wholesale') && app.can('discount');
  let wholesale = !!c && isWholesaleCustomer(app.shop?.settings, c.id);
  // مدة سداد فواتيره الآجلة: null = كما للكل، 0 = بلا موعد (settings.customerTerms)
  const terms = app.shop?.settings?.customerTerms || {};
  const termWas = c && c.id in terms ? terms[c.id] : null;
  let term = termWas;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      try {
        const data = { name: name.value, phone: phone.value, note: note.value };
        const bp = disc.value.trim() ? parseDecimal(disc.value, 2) : 0;
        if (bp === null || bp < 0 || bp >= 10000) { feedback.error(); toast('الخصم بين 0% و 99%', { kind: 'error' }); return; }
        if (canLimit) {
          const lv = limit.value.trim() ? parseMoney(limit.value, cur()) : null;
          if (limit.value.trim() && (lv === null || lv < 0)) { feedback.error(); toast('حد الدين غير صحيح', { kind: 'error' }); limit.focus(); return; }
          data.credit_limit = lv;
        }
        // الاسم أو الجوال نفسه مسجّل (نقل من الدفتر مرتين): نسأل قبل أن يصير له حسابان
        if (!c || name.value.trim() !== c.name || phone.value.trim() !== (c.phone || '')) {
          const match = await app.customers.same(data, c ? c.id : null);
          const pick = await askSame(match, c ? { use: 'افتح حسابه الآخر', keep: 'احفظ التعديل رغم ذلك' } : {});
          if (!pick) return;
          if (pick === 'use') { close(); if (c) navigate(`/customers/view?id=${match.row.id}`); else if (onSaved) onSaved(match.row); return; }
        }
        const saved = c ? await app.customers.update(c.id, data) : await app.customers.create(data);
        if (canTier && wholesale !== isWholesaleCustomer(app.shop?.settings, saved.id)) {
          await app.updateShopSettings({ wholesaleCustomers: setWholesaleCustomer(app.shop?.settings?.wholesaleCustomers, saved.id, wholesale) });
        }
        if (canLimit && term !== termWas) await app.updateShopSettings({ customerTerms: setTerm(app.shop?.settings?.customerTerms, saved.id, term) });
        if (app.can('discount') && (bp || 0) !== (discs[saved.id] || 0)) {
          const next = { ...(app.shop?.settings?.customerDiscounts || {}) };
          if (bp) next[saved.id] = bp; else delete next[saved.id];
          await app.updateShopSettings({ customerDiscounts: next });
        }
        feedback.ok();
        close();
        if (onSaved) onSaved(saved);
      } catch (err) { feedback.error(); toast(err.errors?.name || err.errors?.credit_limit || 'تعذّر الحفظ', { kind: 'error' }); } finally { busy = false; }
    },
  },
    field('الاسم', name), field('رقم الجوال (للتذكير وإرسال الفواتير على واتساب)', phone), field('ملاحظة', note),
    canLimit ? field('حد الدين (اختياري)', limit, 'أقصى ما يكون عليه. فوقه يحتاج البيع بالآجل موافقتك. فارغ = بلا حد، 0 = لا يُباع له بالآجل') : null,
    canLimit ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'يسدّد فواتيره الآجلة خلال'), termPicker({ value: term, shared: terms.all || null, onChange: (v) => { term = v; } })) : null,
    canTier ? h('div', { class: 'list' }, switchRow({ title: 'زبون جملة', sub: 'فواتيره بسعر الجملة تلقائيًا حين يُختار في البيع', checked: wholesale, onchange: (v) => { wholesale = v; } })) : null,
    app.can('discount') ? field('خصم دائم لهذا الزبون %', disc, 'يُطبَّق على فواتيره تلقائيًا') : null,
    button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    c && onDelete ? button('حذف الزبون', { kind: 'text', onclick: () => { close(); onDelete(); } }) : null,
  ), { title: c ? 'تعديل الزبون' : 'زبون جديد' });
  setTimeout(() => { if (!c) name.focus(); }, 200);
}
