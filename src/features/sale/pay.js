// ورقة الدفع: ضغطة واحدة على طريقة الدفع = تم الدفع. لا مبلغ مستلم ولا خيارات (المحلات تعتمد على السرعة).
// آجل: على زبون. وتقسيم الدفع بين عدة طرق إن فُعّلت ميزته.
import { h, fill, num } from '../../ui/dom.js';
import { lockOf } from '../../domain/closing.js';
import { kbd } from '../../ui/shortcuts.js';
import { icon } from '../../ui/icons.js';
import { button, money, input, field } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { paymentSummary, validatePayment, backdateAt, MEMO_MAX } from '../../domain/cart.js';
import { localDay } from '../../domain/offers.js';
import { parseMoney, formatMoney, CURRENCIES, shopCurrencies, convertToBase, dueInCurrency, rateText } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { app } from '../../core/app.js';
import { pickCustomer } from '../customers/picker.js';
import { limitLine } from '../customers/limit.js';
import { TERM_CHOICES, afterText, defaultDue, duesLine } from '../../domain/terms.js';
import { addDays } from '../../domain/dues.js';
import { dayText } from '../../domain/lots.js';
import { noticeBar, noticeRequired, openNotice } from '../transfers/notice.js';

const KIND_ICON = { cash: 'cash', transfer: 'wallet', credit: 'user' };
// آخر تاريخ اختير لفاتورة قديمة: يُقترح عند «غيّر تاريخها» التالية (من يدخل دفترًا قديمًا يدخل فواتير متتالية)
let lastDay = '';

/** يفتح ورقة الدفع. onConfirm({ payments, customer }) يحفظ البيع. */
/**
 * credit: رصيد مرتجع للتبديل (رُدّ للزبون في فاتورة المرتجع) — يدفع الزبون الفرق فقط، أو يُرد له الباقي.
 * في السجلات: المرتجع أخرج المبلغ نقدًا من الدرج، والبيع الجديد يُدخله نقدًا، فالصافي = الفرق الفعلي.
 */
/**
 * prior (تعديل فاتورة): ما دُفع في الفاتورة الأصلية [{ method_id, kind, amount }] — أُخرج عند إلغائها بطريقته نفسها،
 * فيُسجَّل هنا من جديد بالطريقة نفسها، ويدفع الزبون الفرق فقط (أو يُرد له الباقي نقدًا).
 */
/**
 * name: الاسم على الفاتورة لزبون عابر — خانة مستقلة هنا، اختيارية، لا تنشئ حسابًا ولا تظهر في الديون.
 * تُخفى حين يُختار زبون له حساب (اسمه هو ما يُكتب). تصل onConfirm في name.
 */
/**
 * order (تسليم طلبية): prior هو عربونها — نفس الحساب (يُسجَّل بطريقته والزبون يدفع الباقي) بكلمات التسليم لا التعديل.
 */
/**
 * contact: { phone, address } جوال الزبون وعنوانه على الفاتورة (اختياريان، لفاتورة التوصيل) — يُفتحان بضغطة حتى لا
 * يزحما البيع العادي، ويظهران لزبون عابر ولزبون له حساب (جواله من بطاقته يُكتب وحده). يصلان onConfirm في contact.
 */
/**
 * memo: ملاحظة على الفاتورة كلها (تُطبع أسفلها) — رابط صغير يفتح خانتها. تصل onConfirm في memo.
 */
/**
 * backdate: يُسمح بفاتورة قديمة (لمن يعدّل الفواتير، بيع جديد بلا تبديل). «تاريخ الفاتورة» يصل onConfirm في at
 * (ISO) أو null لفاتورة اليوم.
 */
/**
 * payBy: موعد سداد ما يبقى على الحساب — undefined = حسب مدة الزبون (من بطاقته أو مدة المحل)، null = بلا موعد، أو يوم.
 * يظهر حين يُختار زبون له حساب، ويصل onConfirm في due.
 */
/**
 * onPick(customer): الزبون اختير من هنا (بيع بالآجل بلا زبون). يرجع true إن تغيّر المجموع وستُفتح النافذة من جديد.
 */
export function openPay({ total, customer, credit = 0, prior = null, order = false, name = '', contact = null, memo = '', payBy = undefined, backdate = false, onPick = null, onConfirm, onClose = null }) {
  if (prior) credit = prior.reduce((a, p) => a + p.amount, 0);
  const base = app.shop?.base_currency || 'ILS';
  let methods = [];
  let every = [];         // كل الطرق كما هي، و methods ما يُعرض منها لهذا الزبون
  let creditMethod = null;
  /** بطاقة الهدية: من رصيدها ثم نقدًا أو تحويلًا — لا دين عليها، ومن لا يبيع بالآجل يبيع بها. */
  const useMethods = () => {
    const c = every.find((x) => x.kind === 'credit') || null;
    methods = every.filter((x) => x.kind !== 'credit' || (app.can('credit') && !cust?.gift));
    creditMethod = c && (cust?.gift || app.can('credit')) ? c : null;
  };
  let cust = customer;
  let custInfo = null;    // حد دين الزبون المختار ومتاحه (يظهر تحت اسمه لمن يبيع بالآجل)
  let own = 0;            // رصيد له عندنا (باقٍ محفوظ أو دفعة زائدة)، و useOwn: يُخصم من هذه الفاتورة
  let useOwn = !!customer?.gift; // بطاقة هدية: ثمن الفاتورة منها أولًا
  let late = null;        // ما فات موعده من فواتيره (domain/terms.js)
  let termOpen = false;
  let split = false;
  let rows = [];          // للتقسيم: [{name, p}]
  let busy = false;
  let offDigit = () => {};
  let day = '';           // فاتورة قديمة: YYYY-MM-DD، أو '' لفاتورة اليوم
  let dayOpen = false;
  let notice = null;      // إشعار التحويل الذي فُحص لهذه الفاتورة (transfers/notice.js)
  // الدفع بعملة أخرى (دولار، دينار…): عملات المحل التي لها سعر صرف. الباقي يُرد بالعملة الأساسية.
  const rates = app.shop?.settings?.rates || {};
  const foreign = app.feature('multiCurrency') && !prior
    ? shopCurrencies(app.shop?.settings, base).active.filter((c) => Number.isSafeInteger(rates[c.code]) && rates[c.code] > 0)
    : [];
  let payCur = base;
  const curChips = (onPick) => h('div', { class: 'chips pay-currencies' },
    ...[CURRENCIES[base], ...foreign].map((c) => h('button', { class: `chip ${payCur === c.code ? 'on' : ''}`, type: 'button', onclick: () => { payCur = c.code; onPick(); } }, `${c.name} ${c.symbol}`)));
  /**
   * دفعة بعملة أخرى: received بأصغر وحدة فيها، baseLeft ما بقي بالعملة الأساسية.
   * نقدًا: يُقبل أكثر من المطلوب (الباقي يُرد بالأساسية). تحويل: لا يزيد عن المطلوب، ويُسجَّل بالمطلوب نفسه (فروق التقريب).
   */
  function foreignPay(m, received, baseLeft) {
    const rate = rates[payCur];
    const c = CURRENCIES[payCur];
    if (!Number.isSafeInteger(received) || received <= 0) return { error: 'المبلغ غير صحيح' };
    const need = dueInCurrency(baseLeft, payCur, rate, base);
    let amount = convertToBase(received, payCur, rate, base);
    if (m.kind !== 'cash' && received > need) return { error: `المحوَّل أكثر من المطلوب (${formatMoney(need, payCur)})` };
    if (amount > baseLeft) amount = m.kind === 'cash' ? amount : baseLeft;
    if (received >= need && amount < baseLeft) amount = baseLeft; // تقريب: المطلوب كاملًا بالعملة الأخرى = دفع كامل
    return { p: { method_id: m.id, kind: m.kind, amount, fee_bp: 0, currency: payCur, amount_currency: received, rate }, name: `${m.name} (${c.name})` };
  }
  const body = h('div', { class: 'pay' });
  const nameInput = input({ value: name || '', maxlength: 60, placeholder: 'اكتب اسمه لتجد الفاتورة لاحقًا', autocomplete: 'off', enterkeyhint: 'done' });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nameInput.blur(); } });
  const nameField = h('label', { class: 'field pay-name' }, h('span', { class: 'field-label' }, 'الاسم على الفاتورة (اختياري — بلا حساب ولا دين)'), nameInput);
  // فاتورة توصيل: جوال الزبون وعنوانه يُطبعان عليها للمندوب
  const blurOnEnter = (el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } });
  const phoneInput = input({ type: 'tel', dir: 'ltr', inputmode: 'tel', value: contact?.phone || '', maxlength: 20, placeholder: '059…', autocomplete: 'off', enterkeyhint: 'next' });
  const addressInput = input({ value: contact?.address || '', maxlength: 120, placeholder: 'المنطقة، الشارع، أقرب معلم', autocomplete: 'off', enterkeyhint: 'done' });
  blurOnEnter(addressInput);
  phoneInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addressInput.focus(); } });
  let contactOpen = !!(contact && (contact.phone || contact.address));
  const memoInput = input({ value: memo || '', maxlength: MEMO_MAX, placeholder: 'مثال: التسليم الخميس، الضمان سنة', autocomplete: 'off', enterkeyhint: 'done' });
  blurOnEnter(memoInput);
  let memoOpen = !!memo;
  const contactNow = () => (contactOpen ? { phone: phoneInput.value, address: addressInput.value } : null);

  const sheet = openSheet((close) => {
    async function confirm(payments) {
      if (busy) return;
      const when = day ? backdateAt(day) : { at: null };
      if (when.error) { feedback.error(); toast(when.error, { kind: 'error' }); return; }
      const err = validatePayment(total, payments, cust?.id);
      if (err) {
        if (err.startsWith('اختر الزبون')) { const c = await pickCustomer({ title: 'البيع بالآجل على…' }); if (!c) return; cust = c; if (onPick && await onPick(c)) { close(); return; } return confirm(payments); }
        feedback.error(); toast(err, { kind: 'error' }); return;
      }
      // إشعار التحويل يُحفظ مع أول تحويل جديد. ومحل يطلبه لكل تحويل: يُسأل عنه هنا قبل الحفظ (لا لفاتورة قديمة، ولا لما دُفع قبل التعديل)
      if (!when.at && !prior) {
        const bare = payments.find((p) => p.kind === 'transfer' && !p.notice && !p.noNotice);
        if (bare && notice) bare.notice = notice;
        else if (bare && noticeRequired()) {
          openNotice({ amount: bare.amount_currency ?? bare.amount, currency: bare.currency || base, others: payments.map((p) => p.notice).filter(Boolean), saveLabel: 'اعتمد واحفظ البيع',
            onSave: (n) => { bare.notice = n; confirm(payments); }, onSkip: () => { bare.noNotice = true; confirm(payments); } });
          return;
        }
      } else if (prior && notice && !when.at) { const t = payments.find((p) => p.kind === 'transfer'); if (t) t.notice = notice; }
      busy = true;
      const change = paymentSummary(total, payments).change;
      try {
        await onConfirm({ payments, customer: cust, name: cust ? null : nameInput.value, contact: contactNow(), memo: memoInput.value, at: when.at, due: payments.some((p) => p.kind === 'credit' && p.amount > (p.own || 0)) ? payByNow() : null, fromBalance: payments.reduce((a, p) => a + (p.own || 0), 0) });
        close();
        // دُفع بعملة أخرى أكثر من المطلوب: الباقي بالعملة الأساسية واضحًا أمام البائع
        if (change > 0 && !when.at && payments.some((p) => p.currency && p.currency !== base)) toast(`رُدّ للزبون الباقي: ${formatMoney(change, base)}`, { kind: 'ok', ms: 8000 });
      }
      catch (e) { busy = false; feedback.error(); toast(e.message || 'تعذّر الحفظ', { kind: 'error' }); }
    }

    const pay = (m, amount) => ({ method_id: m.id, kind: m.kind, amount, fee_bp: 0, currency: base });
    const due = Math.max(0, total - credit);       // ما يدفعه الزبون فعلًا
    const back = Math.max(0, credit - total);      // ما يُرد له إن أخذ بأقل من المرتجع
    // مع رصيد المرتجع: الجزء المقابل له نقدًا (يعادل ما أخرجه المرتجع من الدرج)، والفرق بالطريقة المختارة
    // ما دُفع سابقًا يُعاد تسجيله بطرقه (التحويل أولًا: الفرق المردود يخرج من النقد)، بحد أقصى max
    function priorRows(max) {
      const out = [];
      let left = max;
      for (const p of [...prior].sort((a, b) => (a.kind === 'cash') - (b.kind === 'cash'))) {
        const a = Math.min(p.amount, left);
        if (a > 0) { out.push({ method_id: p.method_id ?? null, kind: p.kind, amount: a, fee_bp: 0, currency: base, ...(p.amount_currency ? { currency: p.currency, amount_currency: p.amount_currency, rate: p.rate } : {}) }); left -= a; } // دولار الزبون يبقى دولارًا في الدرج
      }
      return out;
    }
    function build(m) {
      if (prior) {
        if (due <= 0) return priorRows(total);
        // الفرق بنفس طريقة ما دُفع سابقًا ← سطر واحد في الفاتورة (نقدًا 15 لا نقدًا 10 + نقدًا 5)
        const rows = priorRows(credit);
        const same = rows.find((r) => !r.amount_currency && r.kind === m.kind && (r.method_id ?? null) === (m.id ?? null));
        if (same) same.amount += due; else rows.push(pay(m, due));
        return rows;
      }
      const o = ownUsed();
      if (o) {
        const creditM = creditMethod;
        if (m.kind === 'credit') return [{ ...pay(creditM, total), own: o }]; // كلها على حسابه: رصيده يغطي منها ما يغطي
        return [{ ...pay(creditM, o), own: o }, ...(total > o ? [pay(m, total - o)] : [])];
      }
      const cashM = methods.find((x) => x.kind === 'cash') || m;
      if (!credit || m === cashM) return [pay(m, total)];
      return due > 0 ? [pay(cashM, Math.min(credit, total)), pay(m, due)] : [pay(cashM, total)];
    }

    /** ما يُخصم من رصيده الآن: فقط لبيع عادي اليوم بعملة المحل، ولمن يبيع على الحساب. */
    const canOwn = () => own > 0 && cust && !credit && !prior && !day && payCur === base && !!creditMethod;
    const ownUsed = () => (useOwn && canOwn() ? Math.min(own, total) : 0);
    function ownRow() {
      if (!canOwn()) return null;
      const o = ownUsed();
      return h('div', { class: `pay-own ${o ? 'on' : ''}` },
        h('span', null, icon('wallet', 20), o ? [cust.gift ? 'من البطاقة ' : 'من رصيده ', money(o), total > o ? [' · يدفع ', money(total - o)] : cust.gift ? [' · يبقى فيها ', money(own - o)] : ' · لا يدفع شيئًا'] : ['له عندك ', money(own)]),
        cust.gift ? null : h('button', { class: 'btn btn-outline', type: 'button', onclick: () => { useOwn = !useOwn; feedback.tap(); paintMain(); } }, o ? 'لا تخصم' : 'اخصمه الآن'));
    }

    // تاريخ الفاتورة: اليوم، أو فاتورة قديمة من دفتر سابق تُدخل الآن بتاريخها
    function dateRow(repaint) {
      if (!backdate || cust?.gift) return null;
      if (!dayOpen && !day) {
        return h('button', { class: 'link-btn pay-date-link', type: 'button', onclick: () => { dayOpen = true; day = lastDay; repaint(); } }, icon('calendar', 16), ' فاتورة قديمة؟ غيّر تاريخها');
      }
      const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
      const inp = input({ type: 'date', dir: 'ltr', value: day, max: localDay(yesterday), min: lockOf(app.shop?.settings) ? localDay(new Date(lockOf(app.shop.settings).end)) : '2000-01-01' });
      inp.addEventListener('change', () => { day = inp.value || ''; if (day) lastDay = day; repaint(); });
      if (!day) setTimeout(() => { try { inp.showPicker?.(); } catch { /* المتصفح لا يدعمها */ } }, 80);
      return h('div', { class: `pay-date ${day ? 'on' : ''}` },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'تاريخ الفاتورة'), inp),
        day ? h('p', { class: 'small' }, 'فاتورة قديمة: تُحفظ بهذا التاريخ في كشف الزبون والتقارير. لا تدخل درج اليوم ولا تنقص المخزون.') : null,
        h('button', { class: 'link-btn', type: 'button', onclick: () => { day = ''; dayOpen = false; repaint(); } }, 'فاتورة اليوم'));
    }

    // جوال الزبون وعنوانه: رابط صغير يفتح الخانتين. زبون له حساب: جواله من بطاقته يُكتب وحده (ويُعدَّل هنا)
    function contactRow(repaint) {
      if (!contactOpen) {
        return h('button', { class: 'link-btn pay-date-link', type: 'button', onclick: () => {
          contactOpen = true;
          if (!phoneInput.value && cust && cust.phone) phoneInput.value = cust.phone;
          repaint();
          setTimeout(() => (phoneInput.value ? addressInput : phoneInput).focus(), 80);
        } }, icon('truck', 16), ' توصيل؟ اكتب الجوال والعنوان على الفاتورة');
      }
      return h('div', { class: 'pay-date pay-contact' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'جوال الزبون (اختياري)'), phoneInput),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'العنوان (اختياري)'), addressInput),
        h('button', { class: 'link-btn', type: 'button', onclick: () => { contactOpen = false; repaint(); } }, 'بلا جوال ولا عنوان'));
    }

    // موعد سداد ما يُسجَّل على حسابه: من مدة الزبون وحده، ويُغيَّر لهذه الفاتورة بضغطة
    const saleDay = () => day || localDay();
    const payByNow = () => (!cust ? null : payBy === undefined ? defaultDue(app.shop?.settings, cust.id, saleDay()) : payBy);
    function termRow(repaint) {
      if (!cust || cust.gift || !app.can('credit')) return null;
      const now = payByNow();
      if (!termOpen) {
        return h('button', { class: `link-btn pay-date-link ${now ? 'on' : ''}`, type: 'button', onclick: () => { termOpen = true; repaint(); } }, icon('calendar', 16),
          now ? [' إن بقي عليه شيء يسدّده حتى ', num(dayText(now)), ' — غيّر'] : ' بالدين؟ حدّد موعد السداد');
      }
      const inp = input({ type: 'date', dir: 'ltr', value: now || '', min: saleDay() });
      inp.addEventListener('change', () => { payBy = inp.value || null; repaint(); });
      const pick = (v) => { payBy = v; feedback.tap(); repaint(); };
      return h('div', { class: `pay-date ${now ? 'on' : ''}` },
        h('span', { class: 'field-label' }, 'متى يسدّد ما يُسجَّل على حسابه؟'),
        h('div', { class: 'chips' }, ...TERM_CHOICES.map((n) => h('button', { class: `chip ${now === addDays(saleDay(), n) ? 'on' : ''}`, type: 'button', onclick: () => pick(addDays(saleDay(), n)) }, afterText(n))),
          h('button', { class: `chip ${now ? '' : 'on'}`, type: 'button', onclick: () => pick(null) }, 'بلا موعد')),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'أو اختر التاريخ'), inp),
        h('p', { class: 'small muted' }, 'يُكتب على الفاتورة، ونذكّرك حين يحلّ. لا أثر له إن دُفعت كلها الآن.'));
    }
    /** زبون عليه فواتير فات موعدها: يُقال للبائع قبل أن يبيعه دينًا جديدًا. */
    const lateLine = () => (cust && late && late.id === cust.id && late.late ? h('div', { class: 'limit-line bad' }, icon('alert', 15), h('span', null, duesLine(late, base).text)) : null);

    // ملاحظة على الفاتورة: رابط صغير يفتح الخانة
    function memoRow(repaint) {
      if (memoOpen) return h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'ملاحظة على الفاتورة (اختياري)'), memoInput);
      return h('button', { class: 'link-btn pay-date-link', type: 'button', onclick: () => { memoOpen = true; repaint(); setTimeout(() => memoInput.focus(), 80); } }, icon('edit', 16), ' اكتب ملاحظة على الفاتورة');
    }

    // الزبون دفع بحوالة وأرى البائع إشعارها: يُفحص قبل تسليم البضاعة
    const hasTransfer = () => methods.some((m) => m.kind === 'transfer');
    const mainNotice = () => (hasTransfer() && !day && (due > 0 || !credit) ? noticeBar({
      get: () => notice, set: (n) => { notice = n; },
      amount: () => (payCur !== base && !credit ? dueInCurrency(total, payCur, rates[payCur], base) : due), currency: () => (credit ? base : payCur), link: true, label: 'دفع بحوالة؟ افحص إشعارها أولًا',
    }) : null);

    function paintMain() {
      fill(body,
        h('div', { class: 'pay-total' }, h('span', null, order ? 'سعر الطلبية' : prior ? 'الإجمالي بعد التعديل' : credit ? 'ثمن البضاعة الجديدة' : 'المطلوب'), money(total)),
        credit ? h('div', { class: 'rc-kv' }, h('span', null, order ? 'العربون المدفوع' : prior ? 'دفعه الزبون من قبل' : 'رصيد المرتجع'), money(-credit)) : null,
        credit ? h('div', { class: `pay-change ${back ? 'bad' : 'ok'}` }, h('span', null, back ? 'رُدّ للزبون الفرق' : due ? (order ? 'يدفع الزبون الباقي' : 'يدفع الزبون الفرق') : order ? 'مدفوعة كاملة — لا باقي' : 'متساويان — لا فرق'), money(back || due)) : null,
        cust ? h('div', { class: 'pay-cust' }, icon('user', 18), h('span', null, cust.name),
          h('button', { class: 'link-btn', type: 'button', onclick: () => { cust = null; custInfo = null; own = 0; useOwn = false; useMethods(); paintMain(); } }, 'إزالة')) : nameField,
        ownRow(),
        cust && !cust.gift && custInfo && custInfo.id === cust.id && app.can('credit') ? limitLine(custInfo) : null,
        lateLine(),
        termRow(paintMain),
        contactRow(paintMain),
        memoRow(paintMain),
        dateRow(paintMain),
        mainNotice(),
        foreign.length && !credit ? curChips(paintMain) : null,
        payCur !== base && !credit ? foreignPanel() : credit && !due
          ? button(order ? 'سلّم الطلبية' : prior ? 'احفظ التعديل' : 'تم التبديل', { block: true, size: 'lg', icon: 'check', onclick: () => { const m = methods.find((x) => x.kind === 'cash') || methods[0]; if (m || prior) confirm(build(m)); } })
          : ownUsed() === total && total > 0 ? button(cust.gift ? 'ادفع من البطاقة' : 'ادفع من رصيده', { block: true, size: 'lg', icon: 'check', onclick: () => confirm(build(creditMethod)) })
          : h('div', { class: 'pay-methods' }, ...methods.map((m, i) => h('button', {
            class: `pay-method pay-${m.kind}`, type: 'button', onclick: () => confirm(build(m)),
          }, i < 9 ? kbd(String(i + 1)) : null, icon(KIND_ICON[m.kind], 26), h('span', null, m.name)))),
        app.feature('splitPayment') && !credit && !cust?.gift ? button('تقسيم الدفع على أكثر من طريقة', { kind: 'text', onclick: () => { split = true; rows = []; notice = null; paintSplit(); } }) : null,
      );
    }

    // الدفع كله بعملة أخرى: المطلوب بها، والمستلم، والباقي للزبون بالعملة الأساسية
    function foreignPanel() {
      const c = CURRENCIES[payCur];
      const rate = rates[payCur];
      const need = dueInCurrency(total, payCur, rate, base);
      const got = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: formatDecimal(need, c.minor, { trim: true, group: false }) });
      const backEl = h('div', { class: 'pay-change ok' });
      const paintBack = () => {
        const v = got.value.trim() ? parseMoney(got.value, payCur) : need;
        if (v === null || v <= 0) { fill(backEl, h('span', null, 'المبلغ غير صحيح')); backEl.className = 'pay-change bad'; return; }
        const diff = convertToBase(v, payCur, rate, base) - total;
        backEl.className = `pay-change ${v < need ? 'bad' : 'ok'}`;
        fill(backEl, ...(v < need
          ? [h('span', null, 'ناقص'), money(need - v, payCur)]
          : [h('span', null, 'الباقي للزبون'), money(Math.max(0, diff), base)]));
      };
      got.addEventListener('input', paintBack);
      paintBack();
      setTimeout(() => got.focus(), 60);
      const go = (m) => {
        const v = got.value.trim() ? parseMoney(got.value, payCur) : need;
        if (v !== null && v < need) { feedback.error(); toast(`المستلم أقل من المطلوب (${formatMoney(need, payCur)})${app.feature('splitPayment') ? ' — للباقي بطريقة أخرى: «تقسيم الدفع»' : ''}`, { kind: 'error', ms: 5000 }); return; }
        const r = foreignPay(m, v, total);
        if (r.error) { feedback.error(); toast(r.error, { kind: 'error' }); return; }
        confirm([r.p]);
      };
      return h('div', { class: 'pay-foreign' },
        h('div', { class: 'rc-kv' }, h('span', null, `المطلوب بالـ${c.name} (سعر ${rateText(rate)})`), money(need, payCur)),
        field(`المستلم من الزبون (${c.symbol})`, got),
        backEl,
        h('div', { class: 'pay-methods' }, ...methods.filter((m) => m.kind !== 'credit').map((m, i) => h('button', {
          class: `pay-method pay-${m.kind}`, type: 'button', onclick: () => go(m),
        }, i < 9 ? kbd(String(i + 1)) : null, icon(KIND_ICON[m.kind], 26), h('span', null, m.name)))));
    }

    function paintSplit() {
      const s = paymentSummary(total, rows.map((r) => r.p));
      const inCur = payCur !== base && s.remaining ? dueInCurrency(s.remaining, payCur, rates[payCur], base) : s.remaining;
      const amt = input({ dir: 'ltr', inputmode: 'decimal', value: s.remaining ? formatDecimal(inCur, CURRENCIES[payCur].minor, { trim: true, group: false }) : '' });
      fill(body,
        h('div', { class: 'pay-total' }, h('span', null, 'المطلوب'), money(total)),
        day ? dateRow(paintSplit) : null,
        rows.length ? h('div', { class: 'list' }, ...rows.map((r, i) => h('div', { class: 'row' },
          h('span', { class: 'row-ic' }, icon(KIND_ICON[r.p.kind], 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.name)),
          r.p.currency && r.p.currency !== base ? h('span', { class: 'row-end' }, money(r.p.amount_currency, r.p.currency), h('small', { class: 'muted' }, ' = ', money(r.p.amount))) : money(r.p.amount),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'حذف', onclick: () => { rows.splice(i, 1); paintSplit(); } }, icon('x', 18)),
        ))) : null,
        ...(day ? [] : rows.filter((r) => r.p.kind === 'transfer').map((r, i, all) => noticeBar({
          get: () => r.p.notice || null, set: (n) => { if (n) r.p.notice = n; else delete r.p.notice; },
          amount: () => r.p.amount_currency ?? r.p.amount, currency: () => r.p.currency || base,
          others: () => all.filter((o) => o !== r).map((o) => o.p.notice).filter(Boolean),
          label: all.length > 1 ? `افحص إشعار ${r.name}` : 'افحص إشعار التحويل',
        }))),
        h('div', { class: `pay-remaining ${s.remaining ? 'bad' : 'ok'}` }, h('span', null, s.remaining ? 'المتبقي' : 'اكتمل الدفع'), money(s.remaining)),
        s.remaining ? h('div', null,
          foreign.length ? curChips(paintSplit) : null,
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, payCur === base ? 'المبلغ ثم اختر الطريقة' : `المبلغ بالـ${CURRENCIES[payCur].name} (${CURRENCIES[payCur].symbol}) ثم اختر الطريقة`), amt),
          h('div', { class: 'pay-methods pay-methods-sm' }, ...methods.filter((m) => payCur === base || m.kind !== 'credit').map((m) => h('button', {
            class: `pay-method pay-${m.kind}`, type: 'button',
            onclick: () => {
              const v = parseMoney(amt.value, payCur);
              if (payCur !== base) {
                const r = foreignPay(m, v, s.remaining);
                if (r.error) { feedback.error(); toast(r.error, { kind: 'error' }); return; }
                rows.push(r);
                paintSplit();
                return;
              }
              if (!v || v <= 0 || v > s.remaining) { feedback.error(); toast('المبلغ أكبر من المتبقي أو غير صحيح', { kind: 'error' }); return; }
              rows.push({ name: m.name, p: pay(m, v) });
              paintSplit();
            },
          }, icon(KIND_ICON[m.kind], 22), h('span', null, m.name)))),
        ) : button('تم الدفع', { block: true, size: 'lg', icon: 'check', onclick: () => confirm(rows.map((r) => r.p)) }),
        button('رجوع', { kind: 'text', onclick: () => { split = false; payCur = base; paintMain(); } }),
      );
    }

    if (cust && app.can('credit')) app.customers.duesOf(cust.id).then((d) => { late = { ...d, id: cust?.id }; if (!split && d.late) paintMain(); }).catch(() => {});
    if (cust && (cust.gift || app.can('credit'))) app.customers.creditInfo(cust.id).then((i) => { if (!cust) return; custInfo = { ...i, id: cust.id }; own = Math.max(0, -i.balance); if (!split && (i.limited || own)) paintMain(); });
    // البيع بالآجل لمن يملك صلاحيته فقط
    app.sales.paymentMethods().then((m) => { every = m; useMethods(); if (!split) paintMain(); });
    paintMain();
    // الحاسوب: رقم طريقة الدفع على لوحة المفاتيح (1 = الأولى…) والمؤشر ليس في حقل
    const onDigit = (e) => {
      if (split || e.ctrlKey || e.altKey || e.metaKey || !/^[1-9]$/.test(e.key)) return;
      const t = document.activeElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (document.querySelectorAll('.sheet').length > 1) return; // فوقها نافذة أخرى (اختيار الزبون)
      const btn = body.querySelectorAll('.pay-methods .pay-method')[Number(e.key) - 1];
      if (btn) { e.preventDefault(); btn.click(); }
    };
    document.addEventListener('keydown', onDigit);
    offDigit = () => document.removeEventListener('keydown', onDigit);
    return body;
  }, { title: order ? 'تسليم الطلبية' : prior ? 'حفظ التعديل' : 'الدفع', onClose: () => { offDigit(); if (onClose) onClose(); } });
  return sheet;
}
