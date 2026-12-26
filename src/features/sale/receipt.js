// الفاتورة كما يراها الزبون: تظهر مباشرة بعد كل بيع، وتُفتح من سجل الفواتير وكشوف الحساب.
// لا تكلفة ولا ربح هنا أبدًا (الشاشة قد يراها الزبون). تحتها: «أرسل واتساب» بضغطة (اختياري)، ثم الزر الرئيسي.
// ومن سجل الفواتير وكشف الزبون (manage): «عدّل الفاتورة» و«ألغِ الفاتورة» لمن له الصلاحية.
// فاتورة الشراء لا تُعدَّل: «مرتجع للتاجر» لجزء من البضاعة، و«ألغِ الفاتورة» (بسبب) للخطأ الكامل ثم تُدخل من جديد.
import { h, fill, num } from '../../ui/dom.js';
import { isWide } from '../../ui/wide.js';
import { icon } from '../../ui/icons.js';
import { button, input, field } from '../../ui/components.js';
import { openSheet } from '../../ui/overlay.js';
import { loadInvoiceData } from '../invoices/render.js';
import { isWholesaleCustomer } from '../../domain/wholesale.js';
import { sendInvoice, moreShareOptions, toBook } from '../invoices/share.js';
import { printer } from '../../core/printer.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney, CURRENCIES } from '../../domain/currency.js';
import { billsFor } from '../../domain/pulse.js';
import { keptNote } from '../../domain/ledger.js';
import { pickCustomer } from '../customers/picker.js';
import { dueOf } from '../../domain/terms.js';
import { localDay } from '../../domain/offers.js';
import { dateTimeText } from '../../domain/invoice.js';
import { needsDrawer } from '../../domain/printer.js';
import { staffName } from '../../domain/staff.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { loadQr, qrSvg } from '../../ui/qr.js';

/** يطبع الفاتورة ويُظهر الخطأ بلغة مفهومة. */
export async function printReceipt(invoiceId) {
  try { await printer.printInvoice(invoiceId); feedback.ok(); } catch (e) { feedback.error(); toast(e.message || 'تعذّرت الطباعة', { kind: 'error', ms: 4500 }); }
}

/**
 * بعد البيع: يطبع الفاتورة إن كانت الطباعة تلقائية على هذا الجهاز، ويفتح الدرج إن دخله أو خرج منه نقد.
 * معًا في أمر واحد حين يكون الدرج على الطابعة نفسها. البيع محفوظ أصلًا: الخطأ تنبيه فقط.
 * before: { prior, exchange } كما في needsDrawer. at: فاتورة قديمة — لا طباعة ولا درج.
 */
export async function afterSale(invoiceId, payments, before = {}, at = null) {
  if (at) return;
  try {
    const kick = needsDrawer(payments, before) && (await printer.drawerReady());
    if ((await printer.settings()).auto && (await printer.ready())) { await printer.printInvoice(invoiceId, { kick }); feedback.ok(); } else if (kick) await printer.openDrawer();
  } catch (e) { feedback.error(); toast(e.message || 'تعذّرت الطباعة', { kind: 'error', ms: 5000 }); }
}

/** عنصر الفاتورة على الشاشة من نموذجها. */
export function receiptElement(model, logoUrl = null) {
  // دعوة المتجر على رفّ: الرمز يُرسم بعد تحميل مكتبته (لا يؤخر ظهور الفاتورة)
  let promo = null;
  if (model.promo) {
    const box = h('div', { class: 'rc-qr' });
    promo = h('div', { class: 'rc-promo' }, h('div', null, model.promo.text), box, h('div', { class: 'rc-sub num' }, model.promo.short));
    loadQr().then((make) => { box.innerHTML = qrSvg(make, model.promo.url, 'رمز QR لمتجر المحل'); }).catch(() => { box.remove(); });
  }
  return h('div', { class: 'receipt' },
    h('div', { class: 'rc-head' },
      logoUrl ? h('img', { class: 'rc-logo', src: logoUrl, alt: '' }) : null,
      h('div', { class: 'rc-shop' }, model.shopName),
      model.shopPhone ? h('div', { class: 'rc-sub num' }, model.shopPhone) : null,
      model.shopAddress ? h('div', { class: 'rc-sub' }, model.shopAddress) : null),
    model.voided ? h('div', { class: 'rc-void' }, 'ملغاة') : null,
    h('div', { class: 'rc-meta' }, h('span', null, model.title, ' ', num(model.number)), num(model.date)),
    model.party ? h('div', { class: 'rc-cust' }, model.party) : null,
    ...(model.contact || []).map((c) => h('div', { class: 'rc-cust rc-contact' }, `${c.label}: `, c.ltr ? num(c.value) : c.value)),
    // سند القبض بلا سطور أصناف: خط فاصل واحد
    h('div', { class: 'rc-lines' }, ...model.rows.map((r) => h('div', { class: 'rc-line' },
      h('div', { class: r.plain ? 'rc-detail' : 'rc-name' }, r.name),
      r.note ? h('div', { class: 'rc-note' }, r.note) : null,
      // سطر وصف بلا حساب (تفاصيل طلبية): الاسم وحده
      r.calc || r.total ? h('div', { class: 'rc-calc' }, num(r.calc), num(r.total)) : null))),
    h('div', { class: 'rc-totals' }, ...model.totals.map((t) => h('div', { class: `rc-kv ${t.strong ? 'rc-total' : ''}` }, h('span', null, t.label), num(t.value)))),
    model.memo ? h('div', { class: 'rc-memo' }, h('strong', null, 'ملاحظة: '), model.memo) : null,
    model.foot ? h('div', { class: 'rc-foot' }, model.foot) : null,
    promo,
  );
}

/**
 * يسأل ثم يلغي فاتورة بيع: يقول بوضوح ما سيحدث للبضاعة والمال ودين الزبون قبل الضغط. onDone بعد الإلغاء.
 * لا شيء يُمحى: الفاتورة تبقى في «الملغاة» ولا تدخل في التقارير.
 */
export async function confirmVoid(invoiceId, onDone = null) {
  const pv = await app.sales.voidPreview(invoiceId);
  if (pv.problem) { feedback.error(); toast(pv.problem, { kind: 'error', ms: 5000 }); return; }
  const inv = pv.invoice;
  const cur = inv.currency;
  const cust = inv.customer_id ? await app.db.customers.get(inv.customer_id) : null;
  const stocked = pv.lines.some((l) => l.product_id);
  let busy = false;
  openSheet((close) => h('div', null,
    h('p', null, 'ستُلغى الفاتورة ', h('strong', { class: 'num' }, inv.number), ' بمبلغ ', h('strong', null, num(formatMoney(inv.total, cur))), ':'),
    h('ul', { class: 'feature-list' },
      stocked ? h('li', null, 'ترجع بضاعتها إلى المخزون') : null,
      pv.credit ? h('li', null, `ينزل من دين ${cust ? cust.name : 'الزبون'} `, num(formatMoney(pv.credit, cur))) : null,
      pv.refund ? h('li', null, 'يُرد للزبون ', num(formatMoney(pv.refund, cur)), ' ويخرج من الصندوق بطريقة الدفع نفسها') : null,
      h('li', null, 'تخرج من المبيعات والتقارير، وتبقى محفوظة في «الملغاة»')),
    h('button', {
      class: 'btn btn-danger btn-block btn-lg', type: 'button',
      onclick: async () => {
        if (busy) return;
        busy = true;
        try {
          const r = await app.sales.voidInvoice(invoiceId);
          feedback.ok(); close();
          toast(`أُلغيت الفاتورة ${inv.number}${r.credit ? ` — نزل من دينه ${formatMoney(r.credit, cur)}` : ''}${r.refund ? ` — رُدّ له ${formatMoney(r.refund, cur)}` : ''}`, { kind: 'ok', ms: 5000 });
          if (onDone) onDone();
        } catch (e) { busy = false; feedback.error(); toast(e.message || 'تعذّر الإلغاء', { kind: 'error', ms: 4500 }); }
      },
    }, icon('trash', 22), h('span', null, 'نعم، ألغِ الفاتورة')),
    button('لا، أبقِها', { kind: 'text', block: true, onclick: close }),
  ), { title: 'إلغاء الفاتورة' });
}

/**
 * إلغاء فاتورة شراء: الفاتورة المحفوظة لا تُعدَّل، والخطأ الكامل يُصحَّح بإلغائها ثم إدخالها من جديد.
 * السبب إلزامي ويبقى مع الفاتورة الملغاة (من ألغاها ومتى ولماذا).
 */
export async function confirmPurchaseVoid(invoiceId, onDone = null) {
  const pv = await app.inventory.purchaseVoidPreview(invoiceId);
  if (pv.problem) { feedback.error(); toast(pv.problem, { kind: 'error', ms: 6000 }); return; }
  const inv = pv.invoice;
  const cur = inv.currency;
  const who = pv.supplier ? pv.supplier.name : 'التاجر';
  const way = pv.other ? await app.accounting.moneyName(pv.methodId) : null; // دُفعت بفيزا أو تحويل
  const reason = input({ maxlength: 200, placeholder: 'مثال: التاجر خطأ، أو الأسعار خطأ' });
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!reason.value.trim()) { feedback.error(); toast('اكتب سبب الإلغاء', { kind: 'error' }); reason.focus(); return; }
      busy = true;
      try {
        const r = await app.inventory.voidPurchase(invoiceId, reason.value);
        feedback.ok(); close();
        toast(`أُلغيت فاتورة الشراء ${inv.number}${r.debt ? ` — نزل مما عليك ${formatMoney(r.debt, cur)}` : ''}${r.refund ? ` — رجع للدرج ${formatMoney(r.refund, cur)}` : ''}${r.other ? ` — رجع إلى «${way}» ${formatMoney(r.other, cur)}` : ''}`, { kind: 'ok', ms: 5000 });
        if (onDone) onDone(r);
      } catch (err) { busy = false; feedback.error(); toast(err.message || 'تعذّر الإلغاء', { kind: 'error', ms: 5000 }); }
    },
  },
    h('p', null, 'ستُلغى فاتورة الشراء ', h('strong', { class: 'num' }, inv.number), ' بمبلغ ', h('strong', null, num(formatMoney(inv.total, cur))), ':'),
    h('ul', { class: 'feature-list' },
      pv.lines.some((l) => l.product_id) ? h('li', null, 'تخرج بضاعتها من المخزون وتعود تكلفة الأصناف كما كانت قبلها') : null,
      pv.debt ? h('li', null, `ينزل مما عليك لـ ${who} `, num(formatMoney(pv.debt, cur))) : null,
      pv.refund ? h('li', null, 'ما دفعته نقدًا ', num(formatMoney(pv.refund, cur)), ' يرجع إلى الدرج') : null,
      pv.other ? h('li', null, 'ما دفعته ', num(formatMoney(pv.other, cur)), ` يرجع إلى «${way}»`) : null,
      h('li', null, 'تخرج من المشتريات والتقارير، وتبقى محفوظة في «الملغاة» برقمها وسبب إلغائها')),
    h('p', { class: 'muted small' }, 'لتصحيحها: ألغِها ثم أدخل الفاتورة الصحيحة من «شراء بضاعة». ولإعادة جزء من البضاعة استعمل «مرتجع للتاجر».'),
    field('سبب الإلغاء', reason),
    h('button', { class: 'btn btn-danger btn-block btn-lg', type: 'submit' }, icon('trash', 22), h('span', null, 'نعم، ألغِ فاتورة الشراء')),
    button('لا، أبقِها', { kind: 'text', block: true, onclick: close }),
  ), { title: 'إلغاء فاتورة الشراء' });
  setTimeout(() => reason.focus(), 150);
}

/**
 * يعرض الفاتورة في ورقة: إرسال واتساب (اختياري) والزر الرئيسي للمتابعة.
 * manage: يُظهر «عدّل» و«ألغِ» لفاتورة بيع قائمة (صلاحية invoices). onChanged: بعد إلغائها (لتُحدَّث الشاشة تحتها).
 */
/**
 * «تم البيع»: المبلغ ورقم الفاتورة اليوم، والباقي للزبون كبيرًا (أهم رقم في تلك اللحظة).
 * دُفع نقدًا بضغطة ولم يُكتب المستلم؟ «كم أعطاك؟»: ورقة النقد بضغطة فيظهر الباقي (للحساب فقط، لا يغيّر الفاتورة).
 * won: { change, note: saleNote(), cash: المبلغ إن دُفع كله نقدًا بعملة المحل, onGiven(المستلم، الباقي) }.
 */
function wonCard(won, invoice) {
  const cur = app.shop?.base_currency || 'ILS';
  const change = h('div', { class: 'won-change', 'aria-live': 'polite' });
  // لا فكة في الدرج؟ «احفظ له الباقي»: يُسجَّل دفعة على حساب الزبون فيصير رصيدًا له، والنقد كله في الدرج
  const keepBox = h('div', { class: 'won-keep' });
  const canKeep = won.keep !== false && app.can('credit') && invoice.type === 'sale';
  let kept = null, busy = false, left = 0;
  const show = (v) => {
    left = v; change.hidden = !(v > 0) || !!kept;
    fill(change, h('span', null, icon('cash', 24), 'رجّع للزبون'), h('b', null, num(formatMoney(v, cur))));
    fill(keepBox, canKeep && v > 0 && !kept ? h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => keep(v) }, icon('wallet', 20), h('span', null, 'لا فكة؟ احفظ له الباقي')) : null);
  };
  async function keep(amount) {
    if (busy || kept) return;
    busy = true;
    try {
      const c = invoice.customer_id ? await app.db.customers.get(invoice.customer_id) : await pickCustomer({ title: `احفظ ${formatMoney(amount, cur)} لمن؟` });
      if (!c || left !== amount) return;
      const cash = (await app.sales.paymentMethods()).find((m) => m.kind === 'cash') || null;
      kept = await app.customers.recordPayment(c.id, amount, cash, { note: keptNote(invoice.number) });
      const bal = -(await app.customers.balance(c.id));
      feedback.ok(); show(amount);
      for (const x of chips) x.disabled = true;
      if (won.onGiven && won.change > 0) won.onGiven(invoice.total, 0);
      fill(keepBox, h('div', { class: 'won-kept' }, h('span', null, icon('check', 20), h('b', null, `حُفظ ${formatMoney(amount, cur)} لـ ${c.name}`),
        h('small', null, bal > 0 ? ` صار له عندك ${formatMoney(bal, cur)}` : bal < 0 ? ' نزل من حسابه' : ' وسُدّد حسابه')),
      h('button', { class: 'link-btn', type: 'button', onclick: async () => {
        try { await app.customers.voidEntry(kept); kept = null; for (const x of chips) x.disabled = false; show(amount); toast('أُلغي الحفظ — رجّع له الباقي نقدًا', { kind: 'ok' }); } catch (e) { feedback.error(); toast(e.message || 'تعذّر التراجع', { kind: 'error' }); }
      } }, 'تراجع')));
    } catch (e) { feedback.error(); toast(e.errors ? Object.values(e.errors)[0] : e.message || 'تعذّر الحفظ', { kind: 'error', ms: 4500 }); } finally { busy = false; }
  }
  const chips = [];
  show(won.change);
  const bills = won.cash > 0 && !(won.change > 0) ? billsFor(won.cash, cur, CURRENCIES[cur]?.minor ?? 2) : [];
  // «المبلغ كامل» مختار من البداية: من دفع بالضبط لا يحتاج أي ضغطة، ومن ضغط ورقة خطأ يعود إليه
  const chip = (given, cls, ...label) => { const c = h('button', { class: `won-bill ${cls}`.trim(), type: 'button', 'aria-pressed': given === won.cash ? 'true' : 'false', onclick: () => {
    feedback.tap(); show(given - won.cash);
    for (const x of chips) x.setAttribute('aria-pressed', x === c ? 'true' : 'false');
    if (won.onGiven) won.onGiven(given, given - won.cash);
  } }, ...label); chips.push(c); };
  if (bills.length) chip(won.cash, 'exact', icon('check', 18), 'المبلغ كامل');
  for (const b of bills) if (b !== won.cash) chip(b, '', num((b / 10 ** (CURRENCIES[cur]?.minor ?? 2)).toLocaleString('en-US')));
  return h('div', { class: 'won' },
    h('span', { class: 'won-ic' }, icon('check', 34)),
    h('div', { class: 'won-main', role: 'status' }, h('strong', null, 'تم البيع'), h('span', null, won.note)),
    h('b', { class: 'won-total' }, num(formatMoney(invoice.total, invoice.currency || cur))),
    chips.length ? h('div', { class: 'won-bills', role: 'group', 'aria-label': 'كم أعطاك الزبون؟' }, h('span', { class: 'won-ask' }, 'كم أعطاك الزبون؟'), h('div', { class: 'won-notes' }, ...chips)) : null,
    change, keepBox);
}

const shareTile = (tone, ic, label, onclick) => h('button', { class: `quick-btn q-${tone}`, type: 'button', onclick }, icon(ic, 26), h('span', null, label));

export async function showReceipt(invoiceId, { won = null, doneLabel = 'بيع جديد', doneIcon = 'scan', onClose = null, manage = false, onChanged = null } = {}) {
  const { model, logoUrl, invoice } = await loadInvoiceData(invoiceId);
  const canManage = manage && invoice.type === 'sale' && invoice.status !== 'void' && app.can('invoices');
  // الملغاة: من ألغاها أو عدّلها ومتى (يراه صاحب المحل)
  const info = invoice.status === 'void' ? await app.sales.voidInfo(invoiceId) : null;
  const infoLine = invoice.status !== 'void' ? null : h('p', { class: 'muted small rc-void-info' },
    info ? [info.action === 'invoice_edit' ? 'عُدّلت' : info.action === 'invoice_duplicate' ? 'عُدّلت الفاتورة على جهازين وبقي آخر تعديل، فأُلغيت هذه' : 'أُلغيت', ' ', num(dateTimeText(info.created_at)), app.staff ? ` — ${staffName(app.staff, info.user_id)}` : '', info.data?.reason ? ` — السبب: ${info.data.reason}` : ''] : 'ملغاة',
    ' · لا تدخل في التقارير');
  // فاتورة قديمة أُدخلت لاحقًا من دفتر سابق: متى أُدخلت ومن أدخلها
  const back = invoice.type === 'sale' && invoice.status !== 'void' ? await app.sales.backdated(invoiceId) : null;
  const backLine = back ? h('p', { class: 'muted small rc-void-info' },
    'فاتورة قديمة أُدخلت في ', num(dateTimeText(back.entered)), app.staff ? ` — ${staffName(app.staff, back.user_id)}` : '', ' · لم تُنقص المخزون ولم تدخل درج يومها') : null;
  // زر الطباعة: يظهر حين تكون الطابعة جاهزة (بلوتوث مختارة، أو حاسوب/متصفح)
  const printBtn = (await printer.ready()) ? h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'اطبع', onclick: () => printReceipt(invoiceId) }, icon('printer', 22)) : null;
  // بيع آجل لزبون: «قسّطه» يفتح خطة تقسيط بالمبلغ الآجل من هذه الفاتورة (ما لم تُقسَّط بعد)
  let creditLeft = 0;
  if (invoice.type === 'sale' && invoice.status !== 'void' && invoice.customer_id && app.feature('installments') && app.can('credit')) {
    const [entries, plans] = await Promise.all([
      app.db.customer_entries.where('customer_id').equals(invoice.customer_id).toArray(),
      app.db.installment_plans.where('customer_id').equals(invoice.customer_id).toArray(),
    ]);
    if (!plans.some((p) => !p.deleted && p.invoice_id === invoiceId)) creditLeft = entries.filter((e) => e.invoice_id === invoiceId).reduce((a, e) => a + e.amount, 0);
  }
  // فاتورة آجلة لم تُسدَّد كلها: موعد سدادها يُحدَّد أو يُغيَّر من هنا
  const openDue = manage && invoice.type === 'sale' && invoice.status !== 'void' && invoice.customer_id && app.can('credit') && invoice.paid < invoice.total;
  const dueBtn = (close) => (openDue ? button(dueOf(invoice) ? 'غيّر موعد السداد' : 'حدّد موعد السداد', { kind: 'outline', block: true, icon: 'calendar', onclick: async () => {
    close();
    const { dueSheet } = await import('../customers/dues.js');
    dueSheet({ invoiceId, number: invoice.number, from: localDay(new Date(invoice.created_at)), value: dueOf(invoice) }, onChanged);
  } }) : null);
  // فاتورة واحدة في دفترين: تُرسل إلى دفتر الزبون صاحب المحل، ويظهر هنا ما أكده
  const shareable = invoice.type === 'sale' && invoice.status !== 'void' && !!app.shared?.available;
  const bookLine = invoice.type === 'sale' && app.shared ? await import('../inventory/shared.js').then((m) => m.sentLine(invoiceId)) : null;
  const toBookNow = shareable && !!invoice.customer_id && app.feature('wholesale') && isWholesaleCustomer(app.shop?.settings, invoice.customer_id);
  const planBtn = (close) => (creditLeft > 0 ? button(`قسّط المبلغ الآجل (${formatMoney(creditLeft, invoice.currency || app.shop?.base_currency || 'ILS')})`, { kind: 'outline', block: true, icon: 'calendar', onclick: async () => {
    close();
    const { planForm } = await import('../installments/installments.js');
    const c = await app.db.customers.get(invoice.customer_id);
    planForm({ customer: { id: c.id, name: c.name }, amount: creditLeft, invoiceId });
  } }) : null);
  const done = (close) => { const b = button(doneLabel, { block: true, size: 'lg', icon: doneIcon, onclick: close }); if (isWide()) setTimeout(() => b.focus(), 220); return b; }; // الحاسوب: Enter يكمل
  return openSheet((close) => h('div', null, won ? wonCard(won, invoice) : null, receiptElement(model, logoUrl), infoLine, backLine,
    h('div', { class: 'rc-actions' },
      won ? h('div', { class: `quick quick-pins act-tiles won-acts n${printBtn ? 3 : 2}` },
        shareTile('green', 'send', 'أرسل واتساب', () => sendInvoice(invoiceId, 'image')),
        printBtn ? shareTile('blue', 'printer', 'اطبع', () => printReceipt(invoiceId)) : null,
        shareTile('gray', 'dots', 'خيارات أخرى', () => moreShareOptions(invoiceId, { sale: shareable }))) : h('div', { class: 'rc-share' },
        h('button', { class: 'btn btn-wa', type: 'button', onclick: () => sendInvoice(invoiceId, 'image') }, icon('receipt', 22), h('span', null, 'أرسل واتساب')),
        printBtn,
        h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'خيارات الإرسال', onclick: () => moreShareOptions(invoiceId, { sale: shareable }) }, icon('more', 22))),
      done(close),
      bookLine || (toBookNow ? button('أرسلها إلى دفتر المحل', { kind: 'outline', block: true, icon: 'store', onclick: () => { close(); toBook(invoiceId); } }) : null),
      dueBtn(close),
      planBtn(close),
      invoice.type === 'purchase' && invoice.status !== 'void' && app.can('purchases') ? h('div', { class: 'rc-manage' },
        button('مرتجع للتاجر', { kind: 'outline', icon: 'undo', onclick: () => { close(); navigate(`/inventory/purchase-return?id=${invoiceId}`); } }),
        app.can('invoices') ? h('button', { class: 'btn btn-outline btn-danger-text', type: 'button', onclick: () => { close(); confirmPurchaseVoid(invoiceId, onChanged); } }, icon('trash', 22), h('span', null, 'ألغِ الفاتورة')) : null) : null,
      canManage ? h('div', { class: 'rc-manage' },
        button('عدّل الفاتورة', { kind: 'outline', icon: 'edit', onclick: () => { close(); navigate(`/sale?edit=${invoiceId}`); } }),
        h('button', { class: 'btn btn-outline btn-danger-text', type: 'button', onclick: () => { close(); confirmVoid(invoiceId, onChanged); } }, icon('trash', 22), h('span', null, 'ألغِ الفاتورة'))) : null),
  ), { title: null, onClose });
}
