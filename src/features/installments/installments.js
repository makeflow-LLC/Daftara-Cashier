// التقسيط: دين الزبون (من بيع آجل غالبًا) يُقسَم أقساطًا بمواعيد. الشاشة تُظهر المتأخر والقريب،
// والدفعة عن الخطة سند قبض عادي من دين الزبون. جدول الأقساط يُرسل للزبون صورة واتساب أو يُطبع.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money, emptyState, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import {
  PERIODS, COUNTS, MAX_COUNT, PLAN_STATUS, buildSchedule, dueOf, planLine, planCounts, planDoc, suggestedPayment, installmentReminderText, dayText,
} from '../../domain/installments.js';
import { addDays } from '../../domain/dues.js';
import { invoiceText } from '../../domain/invoice.js';
import { whatsappLink, normalizePhone } from '../../domain/ledger.js';
import { normalizeArabic } from '../../domain/product.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { printer } from '../../core/printer.js';
import { pickCustomer } from '../customers/picker.js';
import { showVoucher } from '../customers/voucher.js';
import { receiptElement } from '../sale/receipt.js';
import { renderInvoiceCanvas } from '../invoices/render.js';
import { sendFile } from '../invoices/share.js';
import { cur, amountInput, plain } from '../accounting/common.js';

const openLink = (url) => { const native = globalThis.Capacitor?.isNativePlatform?.(); const w = native ? null : window.open(url, '_blank', 'noopener'); if (!w) window.location.href = url; };
const errText = (err) => (err.errors && Object.values(err.errors)[0]) || err.message || 'تعذّر الحفظ';
const STATE_TAG = { paid: ['مدفوع', 'ok'], partial: ['دُفع جزء', 'warn'], late: ['متأخر', 'bad'], today: ['اليوم', 'warn'], soon: ['قريبًا', ''], upcoming: ['', ''] };
const countText = (n) => (n === 2 ? 'قسطان' : n <= 10 ? `${n} أقساط` : `${n} قسطًا`);

/** جدول الأقساط كما يراه الزبون: صورة واتساب أو طباعة. */
export async function showPlanCard(row) {
  const { plan, progress, customer } = row;
  const model = planDoc(plan, progress, app.shop || {}, { customerName: customer?.name || '', currency: cur() });
  const logoUrl = await app.media.logoUrl();
  const canPrint = await printer.ready();
  const phone = customer?.phone || '';
  async function sendImage() {
    try {
      const canvas = await renderInvoiceCanvas(model, logoUrl);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
      await sendFile({ blob, name: `plan-${model.number || 'x'}.jpg`, mime: 'image/jpeg' }, phone, `${model.title} ${model.number} — ${model.shopName}`);
    } catch (e) { console.error(e); feedback.error(); toast('تعذّر الإرسال', { kind: 'error' }); }
  }
  async function print() {
    try { await printer.printModel(model, logoUrl); feedback.ok(); } catch (e) { feedback.error(); toast(e.message || 'تعذّرت الطباعة', { kind: 'error', ms: 4500 }); }
  }
  return openSheet((close) => h('div', null, receiptElement(model, logoUrl),
    h('div', { class: 'rc-actions' },
      h('div', { class: 'rc-share' },
        h('button', { class: 'btn btn-wa', type: 'button', onclick: sendImage }, icon('receipt', 22), h('span', null, 'أرسل الجدول واتساب')),
        canPrint ? h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'اطبع', onclick: print }, icon('printer', 22)) : null,
        h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'رسالة نصية', title: 'رسالة نصية', onclick: () => openLink(whatsappLink(phone, invoiceText(model))) }, icon('chat', 22))),
      button('تم', { block: true, size: 'lg', icon: 'check', onclick: close })),
  ), { title: null });
}

/**
 * خطة تقسيط جديدة. customer: { id, name } (أو null فيختاره البائع)، amount: المبلغ المقترح (آجل فاتورة)، invoiceId: الفاتورة.
 * onSaved(plan).
 */
export async function planForm({ customer = null, amount = null, invoiceId = null, onSaved = null } = {}) {
  if (!app.can('credit')) { toast('التقسيط لمن له صلاحية البيع بالآجل', { kind: 'error' }); return; }
  let cust = customer;
  if (!cust) {
    const c = await pickCustomer({ title: 'قسّط دين أي زبون؟' });
    if (!c) return;
    cust = { id: c.id, name: c.name };
  }
  const room = await app.installments.room(cust.id);
  if (room.room <= 0) {
    toast(room.balance <= 0 ? `لا دين على ${cust.name} ليُقسَّط — بِع له آجلًا أولًا` : `كل دين ${cust.name} مقسَّط في خطط جارية`, { kind: 'error', ms: 4500 });
    return;
  }
  const unit = app.installments.unit();
  const total = amountInput(Math.min(amount && amount > 0 ? amount : room.room, room.room));
  total.el.classList.remove('input-xl');
  let count = 6;
  let period = 'month';
  const countIn = input({ dir: 'ltr', inputmode: 'numeric', value: '', placeholder: 'عدد آخر', maxlength: 2, class: 'input count-in' });
  const countEl = h('div', { class: 'chips pay-quick' });
  const periodEl = h('div', { class: 'chips' });
  const first = input({ type: 'date', dir: 'ltr', value: dueOf(localDay(), 'month', 1), min: localDay() });
  const note = input({ maxlength: 200, placeholder: 'مثال: جوال سامسونج A55 (اختياري)', autocomplete: 'off' });
  const preview = h('div', { class: 'plan-preview' });
  const paintCount = () => fill(countEl, ...COUNTS.map((n) => h('button', { class: `chip ${count === n && !countIn.value ? 'on' : ''}`, type: 'button', onclick: () => { count = n; countIn.value = ''; paint(); } }, countText(n))), countIn);
  const paintPeriod = () => fill(periodEl, ...Object.entries(PERIODS).map(([k, name]) => h('button', { class: `chip ${period === k ? 'on' : ''}`, type: 'button', onclick: () => {
    period = k; first.value = k === 'week' ? addDays(localDay(), 7) : dueOf(localDay(), 'month', 1); paint();
  } }, name)));
  function paint() {
    paintCount();
    paintPeriod();
    const sched = buildSchedule({ total: total.get(), count, first_due: first.value, period }, unit);
    if (!sched.length) { fill(preview, h('p', { class: 'muted small' }, 'اكتب المبلغ وموعد القسط الأول لترى الجدول')); return; }
    const same = sched.every((s) => s.amount === sched[0].amount);
    const shown = sched.length <= 4 ? sched : [sched[0], sched[1], null, sched[sched.length - 1]];
    fill(preview,
      h('div', { class: 'plan-head' }, same ? [countText(count), ' × ', num(formatMoney(sched[0].amount, cur()))] : [countText(count), ': ', num(formatMoney(sched[0].amount, cur())), ' والأخير ', num(formatMoney(sched[sched.length - 1].amount, cur()))]),
      h('div', { class: 'plan-rows' }, ...shown.map((s, i) => (s
        ? h('div', { class: 'rc-kv' }, h('span', null, `القسط ${i === shown.length - 1 ? sched.length : i + 1}`), h('span', null, num(dayText(s.due)), ' — ', num(formatMoney(s.amount, cur())))) : h('div', { class: 'rc-kv muted' }, h('span', null, '…'), h('span', null, ''))))),
      h('p', { class: 'muted small' }, 'آخر قسط ', num(dayText(sched[sched.length - 1].due)), '.'));
  }
  countIn.addEventListener('input', () => { const n = Number(countIn.value); if (Number.isInteger(n) && n >= 2 && n <= MAX_COUNT) count = n; paint(); countIn.focus(); });
  total.el.addEventListener('input', paint);
  first.addEventListener('change', paint);
  paint();
  let busy = false;
  openSheet((close) => h('form', {
    class: 'order-form',
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      try {
        const plan = await app.installments.create({ customer_id: cust.id, invoice_id: invoiceId, total: total.get(), count, period, first_due: first.value, note: note.value });
        feedback.ok(); close();
        toast(`قُسِّط ${formatMoney(plan.total, cur())} على ${cust.name}: ${countText(plan.count)} — الخطة ${plan.number}`, { kind: 'ok', ms: 4500 });
        if (onSaved) onSaved(plan);
        const row = await app.installments.get(plan.id);
        if (row) showPlanCard(row);
      } catch (err) { busy = false; feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); }
    },
  },
    h('div', { class: 'pay-cust' }, icon('user', 18), h('span', null, cust.name, ' — عليه ', num(formatMoney(room.balance, cur())), room.planned ? [' (منه ', num(formatMoney(room.planned, cur())), ' في خطط جارية)'] : null)),
    field('المبلغ المقسَّط', total.el),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'عدد الأقساط'), countEl),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'كل كم؟'), periodEl),
    field('موعد القسط الأول', first),
    preview,
    field('ملاحظة', note),
    h('p', { class: 'muted small' }, 'التقسيط لا يغيّر دين الزبون: الدين على حسابه كما هو، والخطة مواعيد سداده. كل دفعة عنها سند قبض عادي.'),
    button('احفظ خطة التقسيط', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: `تقسيط — ${cust.name}` });
}

/** دفعة عن الخطة: المبلغ المقترح (المتأخر أو القسط القادم)، وطريقة الدفع. */
async function payPlan(row, after) {
  const { plan, progress, customer } = row;
  const amount = amountInput(suggestedPayment(progress));
  const methods = [...(await app.sales.paymentMethods()).filter((m) => m.kind !== 'credit'), ...(app.feature('accounting') ? (await app.accounting.moneyChoices()).filter((m) => m.box) : [])];
  let method = methods.find((m) => m.kind === 'cash') || methods[0] || null;
  const chips = h('div', { class: 'chips' });
  const paintChips = () => fill(chips, ...methods.map((m) => h('button', { class: `chip ${method === m ? 'on' : ''}`, type: 'button', onclick: () => { method = m; paintChips(); } }, m.name)));
  paintChips();
  const quick = h('div', { class: 'chips pay-quick' },
    progress.overdue > 0 ? h('button', { class: 'chip', type: 'button', onclick: () => { amount.el.value = plain(progress.overdue); } }, 'المستحق ', num(formatMoney(progress.overdue, cur()))) : null,
    progress.next && progress.next.left !== progress.overdue ? h('button', { class: 'chip', type: 'button', onclick: () => { amount.el.value = plain(progress.next.left); } }, 'القسط ', num(String(progress.next.n)), ' ', num(formatMoney(progress.next.left, cur()))) : null,
    h('button', { class: 'chip', type: 'button', onclick: () => { amount.el.value = plain(progress.remaining); } }, 'كل الباقي ', num(formatMoney(progress.remaining, cur()))));
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const v = amount.get();
      if (!v || v <= 0) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); return; }
      busy = true;
      try {
        const entry = await app.installments.pay(plan.id, v, method);
        if (customer) app.sms.notify('payment', customer, v);
        feedback.ok(); close();
        toast(`استُلمت ${formatMoney(v, cur())} عن الخطة ${plan.number} — الباقي ${formatMoney(Math.max(0, progress.remaining - v), cur())}`, { kind: 'ok', ms: 4000 });
        if (after) after();
        if (entry && entry.payment_id) showVoucher(entry.payment_id);
      } catch (err) { busy = false; feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); }
    },
  },
    h('p', { class: 'muted' }, planLine(progress, cur())),
    field('المبلغ المستلم', amount.el), quick,
    methods.length > 1 ? h('div', { class: 'field' }, chips) : null,
    button('استلمت القسط', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: `قسط — ${customer?.name || plan.number}` });
  amount.focus();
}

/** يفتح خطة: حالها وجدولها وما يمكن فعله بها. */
export async function openPlan(id, onChanged = null) {
  const row = await app.installments.get(id);
  if (!row) { toast('الخطة غير موجودة', { kind: 'error' }); return; }
  const { plan, progress, customer } = row;
  const changed = () => { if (onChanged) onChanged(); };
  const active = progress.status === 'active';
  const canPay = app.can('credit') || app.can('sell');
  const reopenMe = () => openPlan(id, onChanged);
  const run = async (close, fn, message) => {
    try { await fn(); feedback.ok(); close(); toast(message, { kind: 'ok', ms: 3500 }); changed(); } catch (err) { feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); }
  };
  const remind = () => {
    if (!normalizePhone(customer?.phone)) toast('لا رقم جوال للزبون — اختر جهة الاتصال من واتساب');
    openLink(whatsappLink(customer?.phone, installmentReminderText({ shopName: app.shop?.name, customerName: customer?.name, plan, progress, currency: cur() })));
  };
  openSheet((close) => h('div', null,
    h('div', { class: `balance-card ${progress.lateCount ? 'owed' : 'clear'}` },
      h('div', { class: 'hero-label' }, `${PLAN_STATUS[progress.status]} · ${customer?.name || ''}`),
      h('div', { class: 'hero-value' }, money(progress.remaining)),
      h('div', { class: 'hero-mini-label' }, 'الباقي من ', num(formatMoney(progress.paid + progress.remaining, cur())), ' — ', planLine(progress, cur()))),
    h('div', { class: 'list plan-items' }, ...progress.items.map((it) => {
      const [tag, tone] = STATE_TAG[it.state];
      return h('div', { class: `row ${it.state === 'late' ? 'row-danger' : ''}` },
        h('span', { class: 'row-ic' }, num(String(it.n))),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, num(dayText(it.due))),
          it.state === 'partial' ? h('span', { class: 'row-sub' }, 'دُفع ', num(formatMoney(it.paid, cur())), '، الباقي ', num(formatMoney(it.left, cur()))) : null),
        h('span', { class: 'row-end' }, money(it.amount), tag ? h('span', { class: `dt-tag ${tone}` }, tag) : null));
    })),
    active && canPay ? button(progress.overdue > 0 ? `استلمت قسطًا (المستحق ${formatMoney(progress.overdue, cur())})` : 'استلمت قسطًا', { block: true, size: 'lg', icon: 'cash', onclick: () => { close(); payPlan(row, () => { changed(); reopenMe(); }); } }) : null,
    active ? button('ذكّره واتساب', { kind: 'outline', block: true, icon: 'chat', onclick: remind }) : null,
    button('جدول الأقساط للزبون (واتساب أو طباعة)', { kind: 'outline', block: true, icon: 'receipt', onclick: () => showPlanCard(row) }),
    customer ? button(`حساب ${customer.name}`, { kind: 'outline', block: true, icon: 'user', onclick: () => { close(); navigate(`/customers/view?id=${customer.id}`); } }) : null,
    plan.note ? h('p', { class: 'muted small' }, plan.note) : null,
    progress.status === 'cancelled' && app.can('credit') ? button('أعدها خطة جارية', { kind: 'text', onclick: () => run(close, () => app.installments.reopen(plan.id), 'عادت الخطة جارية') }) : null,
    active && app.can('credit') ? h('button', { class: 'btn btn-text btn-block btn-danger-text', type: 'button', onclick: () => {
      openSheet((close2) => h('div', null,
        h('p', null, `إلغاء الخطة ${plan.number}: تتوقف مواعيد الأقساط وتنبيهاتها. الدين نفسه يبقى على حساب ${customer?.name || 'الزبون'} كما هو، والدفعات السابقة محسوبة.`),
        button('ألغِ الخطة', { block: true, size: 'lg', icon: 'x', onclick: () => { close2(); run(close, () => app.installments.cancel(plan.id), `أُلغيت الخطة ${plan.number}`); } }),
        button('تراجع', { kind: 'text', onclick: close2 }),
      ), { title: 'إلغاء خطة التقسيط' });
    } }, icon('x', 20), h('span', null, 'إلغاء الخطة')) : null,
  ), { title: `خطة تقسيط ${plan.number} — ${countText(plan.count)} ${PERIODS[plan.period]}` });
}

export function renderInstallments(el, params) {
  let rows = [];
  let tab = 'active';
  let query = '';
  const summary = h('div', { class: 'stats order-stats' });
  const chips = h('div', { class: 'chips acc-filter' });
  const body = h('div');
  const search = input({ type: 'search', placeholder: 'ابحث باسم الزبون أو رقم الخطة', autocomplete: 'off', oninput: (e) => { query = e.target.value; paint(); } });

  el.append(header('التقسيط', { back: true }), h('div', { class: 'page' },
    summary,
    app.can('credit') ? button('خطة تقسيط جديدة', { block: true, size: 'lg', icon: 'plus', onclick: () => planForm({ onSaved: load }) }) : null,
    h('div', { class: 'search-row' }, icon('search', 20), search), chips, body));

  function paint() {
    const today = localDay();
    const c = planCounts(rows, today);
    const st = (label, value, tone = '') => h('div', { class: `stat ${tone}` }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
    fill(summary,
      st('خطط جارية', num(String(c.active))),
      c.late ? st(`متأخر (${c.late} ${c.late === 1 ? 'زبون' : 'زبائن'})`, money(c.lateAmount), 'stat-danger') : st('متأخر', money(0)),
      st('مستحق خلال أسبوع', money(c.weekAmount)),
      st('باقٍ في الخطط', money(c.remaining)));
    fill(chips, ...[['active', 'الجارية'], ['late', 'المتأخرة'], ['week', 'هذا الأسبوع'], ['closed', 'المسدّدة والملغاة']].map(([k, label]) =>
      h('button', { class: `chip ${tab === k ? 'on' : ''}`, type: 'button', onclick: () => { tab = k; paint(); } }, label)));
    const q = normalizeArabic(query).trim();
    const list = rows.filter((r) => {
      const s = r.progress.status;
      if (tab === 'active' && s !== 'active') return false;
      if (tab === 'late' && !(s === 'active' && r.progress.lateCount)) return false;
      if (tab === 'week' && !(s === 'active' && r.progress.next && r.progress.next.days <= 7)) return false;
      if (tab === 'closed' && s === 'active') return false;
      return !q || normalizeArabic(r.customer?.name || '').includes(q) || String(r.plan.number).toUpperCase().includes(query.trim().toUpperCase());
    });
    if (!list.length) {
      fill(body, emptyState('calendar', query ? 'لا خطة تطابق البحث' : tab === 'late' ? 'لا أقساط متأخرة' : tab === 'week' ? 'لا أقساط هذا الأسبوع' : tab === 'closed' ? 'لا خطط مسدّدة أو ملغاة بعد' : 'لا خطط تقسيط',
        query || tab !== 'active' ? '' : 'بعت جوالًا أو غسالة بالآجل؟ قسّط المبلغ أقساطًا شهرية: من «خطة تقسيط جديدة» هنا، أو من صفحة الزبون، أو من الفاتورة بعد البيع.'));
      return;
    }
    const tone = (r) => (r.progress.lateCount ? 'danger' : r.progress.next && r.progress.next.days <= 0 ? 'warn' : '');
    const open = (r) => openPlan(r.plan.id, load);
    if (isWide()) {
      fill(body, dataTable({
        rows: list, onRow: open,
        columns: [
          { key: 'number', label: 'الرقم', by: (r) => r.plan.seq, cell: (r) => num(r.plan.number) },
          { key: 'who', label: 'الزبون', grow: true, by: (r) => r.customer?.name || '', cell: (r) => r.customer?.name || '—' },
          { key: 'plan', label: 'الخطة', by: (r) => r.plan.count, cell: (r) => `${countText(r.plan.count)} ${PERIODS[r.plan.period]}` },
          { key: 'state', label: 'الحال', grow: true, by: (r) => (r.progress.next ? r.progress.next.due : '9'), cell: (r) => h('span', { class: `dt-tag ${tone(r) === 'danger' ? 'bad' : tone(r)}` }, planLine(r.progress, cur())) },
          { key: 'left', label: 'الباقي', num: true, by: (r) => r.progress.remaining, cell: (r) => money(r.progress.remaining) },
        ],
      }));
      return;
    }
    fill(body, h('div', { class: 'list' }, ...list.map((r) => h('button', { class: `row row-tap ${tone(r) ? `row-${tone(r)}` : ''}`, type: 'button', onclick: () => open(r) },
      h('span', { class: 'row-ic' }, icon('calendar', 22)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, r.customer?.name || '—'),
        h('span', { class: 'row-sub' }, num(r.plan.number), ' · ', planLine(r.progress, cur()))),
      h('span', { class: 'row-end strong' }, money(r.progress.remaining))))));
  }
  async function load() { rows = await app.installments.list(); paint(); }
  load();
  if (params && params.id) { history.replaceState(null, '', '#/installments'); openPlan(params.id, load); }
  if (params && params.tab && ['active', 'late', 'week', 'closed'].includes(params.tab)) tab = params.tab;
  return bus.on('data', (e) => { if (e.tables.includes('installment_plans') || e.tables.includes('customer_entries')) load(); });
}
