// دفتر الطلبيات: طلبية تُستلم الآن وتُسلَّم لاحقًا (مطبعة، خياطة، صيانة…). بدل الدفتر الورقي:
// طلبية جديدة بكل تفاصيلها وعربونها ← متابعة حالتها حتى تجهز ← تسليمها بفاتورة بيع وقبض الباقي.
// وبطاقة للزبون برقم الطلبية (واتساب أو طباعة) يحضرها عند الاستلام.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money, emptyState, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import {
  ORDER_STATUS, ORDER_CHANNELS, channelName, isOpen, orderActions, orderDue, orderDueText, orderRemaining, filterOrders, orderCounts,
  orderDoc, orderReadyText, orderTakenText,
} from '../../domain/orders.js';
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
import { receiptElement, showReceipt } from '../sale/receipt.js';
import { renderInvoiceCanvas } from '../invoices/render.js';
import { sendFile } from '../invoices/share.js';
import { cur, amountInput } from '../accounting/common.js';

const openLink = (url) => { const native = globalThis.Capacitor?.isNativePlatform?.(); const w = native ? null : window.open(url, '_blank', 'noopener'); if (!w) window.location.href = url; };
const dayText = (d) => { const [y, m, dd] = String(d).split('-'); return `${dd}/${m}/${y}`; };
const KIND_ICON = { cash: 'cash', transfer: 'wallet' };
const STATUS_ICON = { new: 'clipboard', working: 'edit', ready: 'check', delivered: 'receipt', cancelled: 'x' };
const errText = (err) => (err.errors && Object.values(err.errors)[0]) || err.message || 'تعذّر الحفظ';

/** شرائح اختيار واحد: get() → المفتاح. */
function choice(items, selected, onchange = null) {
  let cur0 = selected;
  const el = h('div', { class: 'chips' });
  const paint = () => fill(el, ...items.map((it) => h('button', { class: `chip ${cur0 === it.key ? 'on' : ''}`, type: 'button', onclick: () => { cur0 = it.key; paint(); if (onchange) onchange(cur0); } },
    it.icon ? icon(it.icon, 16) : null, it.name)));
  paint();
  return { el, get: () => cur0 };
}

/** كيف دُفع العربون: طرق الدفع (نقدًا وتحويل، بلا آجل). get() → معرّف الطريقة أو null. */
async function methodPicker() {
  const methods = (await app.sales.paymentMethods()).filter((m) => m.kind !== 'credit');
  const c = choice(methods.map((m) => ({ key: m.id, name: m.name, icon: KIND_ICON[m.kind] })), methods[0] ? methods[0].id : null);
  return { el: c.el, get: c.get, name: () => (methods.find((m) => m.id === c.get()) || {}).name || '' };
}

/** بطاقة الزبون: تُعرض بشكل الفاتورة، وتُرسل صورة على واتساب أو تُطبع. */
export async function showOrderCard(order, { doneLabel = 'تم' } = {}) {
  const model = orderDoc(order, app.shop || {}, { paid: order.paid || 0, currency: cur() });
  const logoUrl = await app.media.logoUrl();
  const canPrint = await printer.ready();
  async function sendImage() {
    try {
      const canvas = await renderInvoiceCanvas(model, logoUrl);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
      await sendFile({ blob, name: `order-${model.number || 'x'}.jpg`, mime: 'image/jpeg' }, order.phone || '', `${model.title} ${model.number} — ${model.shopName}`);
    } catch (e) { console.error(e); feedback.error(); toast('تعذّر إرسال البطاقة', { kind: 'error' }); }
  }
  async function print() {
    try { await printer.printModel(model, logoUrl); feedback.ok(); } catch (e) { feedback.error(); toast(e.message || 'تعذّرت الطباعة', { kind: 'error', ms: 4500 }); }
  }
  return openSheet((close) => h('div', null, receiptElement(model, logoUrl),
    h('div', { class: 'rc-actions' },
      h('div', { class: 'rc-share' },
        h('button', { class: 'btn btn-wa', type: 'button', onclick: sendImage }, icon('receipt', 22), h('span', null, 'أرسل البطاقة واتساب')),
        canPrint ? h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'اطبع', onclick: print }, icon('printer', 22)) : null,
        h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'رسالة نصية', title: 'رسالة نصية', onclick: () => openLink(whatsappLink(order.phone, `${orderTakenText({ shopName: app.shop?.name, order, paid: order.paid || 0, currency: cur() })}\n——————\n${invoiceText(model)}`)) }, icon('chat', 22))),
      button(doneLabel, { block: true, size: 'lg', icon: 'check', onclick: close })),
  ), { title: null });
}

/** نموذج طلبية جديدة، أو تعديل طلبية جارية (order). onSaved(order). */
export async function orderForm({ order = null, onSaved = null } = {}) {
  const editing = !!order;
  let customer = order && order.customer_id ? { id: order.customer_id, name: order.customer_name } : null;
  const name = input({ value: order?.customer_name || '', maxlength: 60, placeholder: 'اسم الزبون', autocomplete: 'off' });
  const phone = input({ type: 'tel', dir: 'ltr', inputmode: 'tel', value: order?.phone || '', maxlength: 20, placeholder: '059…', autocomplete: 'off' });
  const title = input({ value: order?.title || '', maxlength: 60, placeholder: 'مثال: كروت شخصية 1000، دفتر فواتير، بنر 2×1', autocomplete: 'off' });
  const details = h('textarea', { class: 'input textarea', rows: 3, maxlength: 1000, placeholder: 'المقاس، الورق، الألوان، العدد، النص المطلوب…' });
  details.value = order?.details || '';
  const due = input({ type: 'date', dir: 'ltr', value: order?.due_date || addDays(localDay(), 1), min: editing ? undefined : localDay() });
  const quick = h('div', { class: 'chips pay-quick' }, ...[[0, 'اليوم'], [1, 'غدًا'], [3, 'بعد 3 أيام'], [7, 'بعد أسبوع']].map(([n, label]) =>
    h('button', { class: 'chip', type: 'button', onclick: () => { due.value = addDays(localDay(), n); } }, label)));
  const address = input({ value: order?.address || '', maxlength: 120, placeholder: 'المنطقة، الشارع، أقرب معلم', autocomplete: 'off' });
  const addressField = field('عنوان التوصيل', address);
  const channel = choice(ORDER_CHANNELS, order?.channel || 'shop');
  const delivery = choice([{ key: 'pickup', name: 'من المحل', icon: 'store' }, { key: 'delivery', name: 'توصيل', icon: 'truck' }], order?.delivery || 'pickup', (k) => { addressField.hidden = k !== 'delivery'; });
  addressField.hidden = delivery.get() !== 'delivery';
  const total = amountInput(order?.total || null);
  total.el.classList.remove('input-xl');
  const deposit = amountInput(null);
  deposit.el.classList.remove('input-xl');
  const note = input({ value: order?.note || '', maxlength: 200, placeholder: 'ملاحظة للمحل (اختياري)', autocomplete: 'off' });
  const methods = editing ? null : await methodPicker();
  const methodBox = methods ? h('div', { class: 'field', hidden: true }, h('span', { class: 'field-label' }, 'كيف دُفع العربون؟'), methods.el) : null;
  if (methodBox) deposit.el.addEventListener('input', () => { methodBox.hidden = !(deposit.get() > 0); });
  const custRow = h('div');
  const paintCust = () => fill(custRow, customer
    ? h('div', { class: 'pay-cust' }, icon('user', 18), h('span', null, customer.name, ' — له حساب'),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { customer = null; paintCust(); } }, 'إزالة'))
    : h('button', { class: 'link-btn pay-date-link', type: 'button', onclick: async () => {
      const c = await pickCustomer({ title: 'زبون له حساب' });
      if (!c) return;
      customer = { id: c.id, name: c.name };
      name.value = c.name;
      if (!phone.value && c.phone) phone.value = c.phone;
      paintCust();
    } }, icon('user', 16), ' زبون له حساب عندك؟ اختره'));
  paintCust();
  let busy = false;
  openSheet((close) => h('form', {
    class: 'order-form',
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      try {
        const fields = {
          id: order?.id || null, customer_id: customer ? customer.id : null, customer_name: name.value, phone: phone.value,
          address: delivery.get() === 'delivery' ? address.value : '', channel: channel.get(), title: title.value, details: details.value,
          due_date: due.value, delivery: delivery.get(), total: total.get(), note: note.value,
        };
        const r = await app.orders.save(fields, { deposit: methods && deposit.get() > 0 ? { amount: deposit.get(), account: methods.get() } : null });
        feedback.ok(); close();
        if (onSaved) onSaved(r.order);
        if (editing) { toast('حُفظ التعديل', { kind: 'ok' }); return; }
        toast(`سُجّلت الطلبية ${r.order.number}${r.voucher ? ` — عربون ${formatMoney(r.voucher.amount, cur())} دخل ${methods.name()}` : ''}`, { kind: 'ok', ms: 4000 });
        // بطاقة الزبون فورًا: أرسلها له أو اطبعها
        showOrderCard(await app.orders.get(r.order.id));
      } catch (err) { busy = false; feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); }
    },
  },
    field('اسم الزبون', name), custRow,
    field('رقم الجوال', phone),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'من أين جاء الطلب؟'), channel.el),
    field('نوع الطلبية', title),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'تفاصيل الطلبية'), details),
    field('موعد التسليم', due), quick,
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الاستلام'), delivery.el),
    addressField,
    editing ? field('السعر', total.el) : h('div', { class: 'grid-2' }, field('السعر', total.el), field('العربون (المدفوع الآن)', deposit.el)),
    methodBox,
    field('ملاحظات', note),
    editing ? null : h('p', { class: 'muted small' }, 'الطلبية ليست بيعًا بعد: العربون يدخل الصندوق الآن، والبيع يُسجَّل يوم التسليم بفاتورة فيها العربون والباقي.'),
    button(editing ? 'احفظ التعديل' : 'احفظ الطلبية', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: editing ? `تعديل ${order.number}` : 'طلبية جديدة' });
  if (!editing) setTimeout(() => name.focus(), 150);
}

/** يفتح طلبية: تفاصيلها وما يمكن فعله بها الآن. */
export async function openOrder(id, onChanged = null) {
  const o = await app.orders.get(id);
  if (!o) { toast('الطلبية غير موجودة', { kind: 'error' }); return; }
  const actions = orderActions(o);
  const today = localDay();
  const due = orderDue(o, today);
  const left = orderRemaining(o, o.paid);
  const changed = () => { if (onChanged) onChanged(); };
  const kv = (label, value) => (value ? h('div', { class: 'rc-kv' }, h('span', null, label), h('span', null, value)) : null);
  const voided = o.status === 'delivered' && (!o.invoice || o.invoice.status === 'void');
  let acting = false;
  const run = async (close, fn, message) => {
    if (acting) return;
    acting = true;
    try { await fn(); feedback.ok(); close(); if (message) toast(message, { kind: 'ok', ms: 3500 }); changed(); return true; }
    catch (err) { acting = false; feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); return false; }
  };
  const wa = (text) => { if (!normalizePhone(o.phone)) toast('لا رقم جوال على الطلبية — اختر جهة الاتصال من واتساب'); openLink(whatsappLink(o.phone, text)); };

  openSheet((close) => {
    async function takeDeposit() {
      const amount = amountInput(null);
      const methods = await methodPicker();
      let busy = false;
      openSheet((close2) => h('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          if (busy) return;
          busy = true;
          try {
            await app.orders.addDeposit(o.id, { amount: amount.get(), account: methods.get() });
            feedback.ok(); close2(); close();
            toast(`استُلمت دفعة ${formatMoney(amount.get(), cur())} من طلبية ${o.number} — دخلت ${methods.name()}`, { kind: 'ok', ms: 4000 });
            changed();
            openOrder(o.id, onChanged);
          } catch (err) { busy = false; feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); }
        },
      },
        o.total > 0 ? h('p', { class: 'muted' }, 'الباقي على الطلبية: ', num(formatMoney(left, cur()))) : null,
        field('المبلغ المستلم', amount.el),
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'كيف دُفع؟'), methods.el),
        button('استلمت الدفعة', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      ), { title: 'دفعة من الطلبية' });
      amount.focus();
    }
    function cancel() {
      openSheet((close2) => h('div', null,
        h('p', null, `إلغاء الطلبية ${o.number}${o.customer_name ? ` — ${o.customer_name}` : ''}. تبقى في تبويب «الملغاة» ولا تُمحى.`),
        o.paid > 0 ? h('p', { class: 'muted' }, 'دفع الزبون عربونًا: ', num(formatMoney(o.paid, cur())), '. ماذا تفعل به؟') : null,
        o.paid > 0 ? button(`رددته للزبون (${formatMoney(o.paid, cur())})`, { block: true, size: 'lg', icon: 'undo', onclick: () => { close2(); run(close, () => app.orders.cancel(o.id, { refund: true }), `أُلغيت الطلبية ورُدّ العربون ${formatMoney(o.paid, cur())}`); } }) : null,
        o.paid > 0 ? button('العربون يبقى للمحل', { kind: 'outline', block: true, onclick: () => { close2(); run(close, () => app.orders.cancel(o.id, { refund: false }), 'أُلغيت الطلبية وبقي العربون إيرادًا للمحل'); } }) : null,
        o.paid > 0 ? null : button('ألغِ الطلبية', { block: true, size: 'lg', icon: 'x', onclick: () => { close2(); run(close, () => app.orders.cancel(o.id), 'أُلغيت الطلبية'); } }),
        button('تراجع', { kind: 'text', onclick: close2 }),
      ), { title: 'إلغاء الطلبية' });
    }
    const heroTone = o.status === 'cancelled' || (due && due.state === 'late') ? 'owed' : 'clear';
    return h('div', null,
      h('div', { class: `balance-card ${heroTone}` },
        h('div', { class: 'hero-label' }, `${ORDER_STATUS[o.status]}${voided ? ' — فاتورتها أُلغيت' : ''}`, due ? [' · ', orderDueText(o, today)] : null),
        h('div', { class: 'hero-value' }, o.total > 0 ? money(o.total) : 'بلا سعر بعد'),
        h('div', { class: 'hero-mini-label' }, isOpen(o)
          ? (o.paid > 0 ? ['دُفع ', num(formatMoney(o.paid, cur())), o.total > 0 ? [' — الباقي ', num(formatMoney(left, cur()))] : null] : 'لم يُدفع شيء بعد')
          : o.status === 'delivered' && o.invoice ? ['فاتورة ', num(o.invoice.number)] : '')),
      h('div', { class: 'card' },
        kv('الزبون', o.customer_name), kv('الجوال', o.phone ? num(o.phone) : null), kv('جاء من', channelName(o.channel)),
        kv('نوع الطلبية', o.title),
        o.details ? h('div', { class: 'order-details' }, o.details) : null,
        kv('موعد التسليم', o.due_date ? num(dayText(o.due_date)) : null),
        kv('الاستلام', o.delivery === 'delivery' ? 'توصيل' : 'من المحل'), kv('العنوان', o.delivery === 'delivery' ? o.address : null),
        kv('ملاحظات', o.note)),
      actions.includes('deliver') && app.can('sell') ? button(left > 0 || !o.total ? 'سلّمها واقبض الباقي' : 'سلّمها (مدفوعة كاملة)', { block: true, size: 'lg', icon: 'check', onclick: () => { close(); navigate(`/sale?order=${o.id}`); } }) : null,
      actions.includes('ready') ? button('صارت جاهزة للتسليم', { kind: 'outline', block: true, icon: 'check', onclick: async () => { if (await run(close, () => app.orders.setStatus(o.id, 'ready'), `الطلبية ${o.number} جاهزة — أخبر الزبون`)) openOrder(o.id, onChanged); } }) : null,
      actions.includes('working') ? button('بدأنا تجهيزها', { kind: 'outline', block: true, icon: 'edit', onclick: () => run(close, () => app.orders.setStatus(o.id, 'working'), `الطلبية ${o.number} قيد التجهيز`) }) : null,
      o.status === 'ready' ? button('أخبره واتساب: طلبيتك جاهزة', { kind: 'outline', block: true, icon: 'chat', onclick: () => wa(orderReadyText({ shopName: app.shop?.name, order: o, paid: o.paid, currency: cur() })) }) : null,
      actions.includes('deposit') && app.can('sell') && (!o.total || left > 0) ? button('استلمت دفعة', { kind: 'outline', block: true, icon: 'cash', onclick: takeDeposit }) : null,
      button('بطاقة الزبون (واتساب أو طباعة)', { kind: 'outline', block: true, icon: 'receipt', onclick: () => showOrderCard(o) }),
      o.status === 'delivered' && o.invoice ? button(`افتح الفاتورة ${o.invoice.number}`, { kind: 'outline', block: true, icon: 'receipt', onclick: () => { close(); showReceipt(o.invoice.id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true, onChanged: changed }); } }) : null,
      voided || actions.includes('reopen') ? button(voided ? 'أعدها «جاهزة للتسليم»' : 'أعدها طلبية جارية', { kind: 'text', onclick: () => run(close, () => app.orders.reopen(o.id), 'عادت الطلبية جارية') }) : null,
      actions.includes('edit') ? button('عدّل الطلبية', { kind: 'text', onclick: () => { close(); orderForm({ order: o, onSaved: changed }); } }) : null,
      actions.includes('cancel') ? h('button', { class: 'btn btn-text btn-block btn-danger-text', type: 'button', onclick: cancel }, icon('x', 20), h('span', null, 'إلغاء الطلبية')) : null,
    );
  }, { title: `طلبية ${o.number}` });
}

export function renderOrders(el, params) {
  let all = [];
  let tab = params && ORDER_STATUS[params.tab] ? params.tab : 'open';
  let query = '';
  const summary = h('div', { class: 'stats order-stats' });
  const chips = h('div', { class: 'chips acc-filter' });
  const body = h('div');
  const search = input({ type: 'search', placeholder: 'ابحث بالاسم أو الجوال أو نوع الطلبية أو رقمها', autocomplete: 'off', oninput: (e) => { query = e.target.value; paint(); } });
  const canWrite = app.can('sell');

  el.append(header('دفتر الطلبيات', { back: true }), h('div', { class: 'page' },
    summary,
    canWrite ? button('طلبية جديدة', { block: true, size: 'lg', icon: 'plus', onclick: () => orderForm({ onSaved: load }) }) : null,
    h('div', { class: 'search-row' }, icon('search', 20), search), chips, body));

  function paint() {
    const today = localDay();
    const c = orderCounts(all, today);
    const leftTotal = all.filter(isOpen).reduce((a, o) => a + orderRemaining(o, o.paid), 0);
    const st = (label, value, tone = '') => h('div', { class: `stat ${tone}` }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
    fill(summary,
      st('طلبيات جارية', num(String(c.open))),
      st('جاهزة للتسليم', num(String(c.ready))),
      c.late ? st('متأخرة', num(String(c.late)), 'stat-danger') : st('موعدها اليوم', num(String(c.today))),
      st('باقٍ عند الزبائن', money(leftTotal)));
    fill(chips, ...[['open', 'الجارية'], ['ready', 'الجاهزة'], ['delivered', 'المُسلَّمة'], ['cancelled', 'الملغاة']].map(([k, label]) =>
      h('button', { class: `chip ${tab === k ? 'on' : ''}`, type: 'button', onclick: () => { tab = k; paint(); } }, label)));
    const list = filterOrders(all, { tab, query }, normalizeArabic);
    if (!list.length) {
      fill(body, emptyState('clipboard', query ? 'لا طلبية تطابق البحث' : tab === 'open' ? 'لا طلبيات جارية' : tab === 'ready' ? 'لا طلبيات جاهزة الآن' : tab === 'delivered' ? 'لا طلبيات مُسلَّمة بعد' : 'لا طلبيات ملغاة',
        query || tab !== 'open' ? '' : 'جاءك طلب على واتساب أو في المحل وستسلّمه لاحقًا؟ سجّله هنا بتفاصيله وعربونه وموعده، وتابعه حتى التسليم.'));
      return;
    }
    const when = (o) => (isOpen(o) ? orderDueText(o, today) || 'بلا موعد' : o.status === 'delivered' ? 'سُلّمت' : 'ملغاة');
    const tone = (o) => { const d = orderDue(o, today); return !d ? '' : d.state === 'late' ? 'danger' : d.state === 'today' ? 'warn' : ''; };
    const amount = (o) => (isOpen(o) ? orderRemaining(o, o.paid) : o.total);
    const open = (o) => openOrder(o.id, load);
    if (isWide()) {
      fill(body, dataTable({
        rows: list, onRow: open,
        columns: [
          { key: 'number', label: 'الرقم', by: (o) => o.seq, cell: (o) => num(o.number) },
          { key: 'who', label: 'الزبون', grow: true, by: (o) => o.customer_name || '', cell: (o) => o.customer_name || '—' },
          { key: 'title', label: 'الطلبية', grow: true, by: (o) => o.title || '', cell: (o) => o.title || (o.details || '').split('\n')[0] },
          { key: 'phone', label: 'الجوال', by: (o) => o.phone || '', cell: (o) => num(o.phone || '') },
          { key: 'state', label: 'الحالة', by: (o) => o.status, cell: (o) => h('span', { class: `dt-tag ${o.status === 'cancelled' ? 'bad' : o.status === 'ready' ? '' : 'warn'}` }, ORDER_STATUS[o.status]) },
          { key: 'due', label: 'التسليم', by: (o) => o.due_date || '', cell: (o) => (isOpen(o) ? h('span', { class: `dt-tag ${tone(o) === 'danger' ? 'bad' : tone(o)}` }, when(o)) : o.due_date ? num(dayText(o.due_date)) : '') },
          { key: 'total', label: 'السعر', num: true, by: (o) => o.total, cell: (o) => money(o.total) },
          { key: 'left', label: tab === 'open' || tab === 'ready' ? 'الباقي' : 'المدفوع', num: true, by: (o) => (isOpen(o) ? amount(o) : o.paid), cell: (o) => money(isOpen(o) ? amount(o) : o.status === 'delivered' ? o.total : o.paid) },
        ],
      }));
      return;
    }
    fill(body, h('div', { class: 'list' }, ...list.map((o) => h('button', { class: `row row-tap ${tone(o) ? `row-${tone(o)}` : ''}`, type: 'button', onclick: () => open(o) },
      h('span', { class: 'row-ic' }, icon(STATUS_ICON[o.status], 22)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, o.customer_name || '—', o.title ? ` · ${o.title}` : ''),
        h('span', { class: 'row-sub' }, num(o.number), ' · ', isOpen(o) ? `${ORDER_STATUS[o.status]} · ` : '', when(o))),
      h('span', { class: 'row-end strong' }, money(amount(o)), isOpen(o) && o.total > 0 ? h('span', { class: 'muted small order-left' }, amount(o) > 0 ? 'الباقي' : 'مدفوعة') : null)))));
  }
  async function load() { all = await app.orders.list(); paint(); }
  load();
  // قادم من تنبيه في الرئيسية: الطلبية تُفتح مباشرة
  if (params && params.id) { history.replaceState(null, '', '#/orders'); openOrder(params.id, load); }
  return bus.on('data', (e) => { if (e.tables.includes('orders') || e.tables.includes('vouchers')) load(); });
}
