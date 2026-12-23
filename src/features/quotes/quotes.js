// عروض الأسعار: «كم يكلّف هذا؟» — من شاشة البيع تُحفظ السلة عرضًا برقم ومدة، ويُرسل للزبون صورة واتساب أو يُطبع.
// حين يوافق: «حوّله فاتورة» يفتحه في شاشة البيع بأسعاره، ويدفع الزبون كأي فاتورة. العرض لا يمسّ المخزون ولا المال.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money, emptyState, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import {
  QUOTE_STATUS, VALID_DAYS, DEFAULT_VALID_DAYS, quoteState, quoteValidText, quoteActions, quoteDaysLeft, filterQuotes, quoteCounts,
  quoteDoc, quoteMessage, dayText,
} from '../../domain/quotes.js';
import { addDays } from '../../domain/dues.js';
import { invoiceText } from '../../domain/invoice.js';
import { whatsappLink } from '../../domain/ledger.js';
import { normalizeArabic } from '../../domain/product.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { printer } from '../../core/printer.js';
import { receiptElement, showReceipt } from '../sale/receipt.js';
import { renderInvoiceCanvas } from '../invoices/render.js';
import { sendFile } from '../invoices/share.js';
import { cur } from '../accounting/common.js';

const openLink = (url) => { const native = globalThis.Capacitor?.isNativePlatform?.(); const w = native ? null : window.open(url, '_blank', 'noopener'); if (!w) window.location.href = url; };
const errText = (err) => (err.errors && Object.values(err.errors)[0]) || err.message || 'تعذّر الحفظ';
const STATE_ICON = { open: 'receipt', expired: 'calendar', accepted: 'check', cancelled: 'x' };

/** العرض كما يراه الزبون: إرسال صورة واتساب، طباعة، أو نص. extra: أزرار إضافية تحت المشاركة. */
export async function showQuoteCard(quote, { doneLabel = 'تم', extra = null, title = null } = {}) {
  const model = quoteDoc(quote, app.shop || {}, { currency: cur(), today: localDay() });
  const logoUrl = await app.media.logoUrl();
  const canPrint = await printer.ready();
  async function sendImage() {
    try {
      const canvas = await renderInvoiceCanvas(model, logoUrl);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
      await sendFile({ blob, name: `quote-${model.number || 'x'}.jpg`, mime: 'image/jpeg' }, quote.phone || '', quoteMessage({ shopName: app.shop?.name, quote, currency: cur() }));
    } catch (e) { console.error(e); feedback.error(); toast('تعذّر إرسال العرض', { kind: 'error' }); }
  }
  async function print() {
    try { await printer.printModel(model, logoUrl); feedback.ok(); } catch (e) { feedback.error(); toast(e.message || 'تعذّرت الطباعة', { kind: 'error', ms: 4500 }); }
  }
  return openSheet((close) => h('div', null, receiptElement(model, logoUrl),
    h('div', { class: 'rc-actions' },
      h('div', { class: 'rc-share' },
        h('button', { class: 'btn btn-wa', type: 'button', onclick: sendImage }, icon('receipt', 22), h('span', null, 'أرسل العرض واتساب')),
        canPrint ? h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'اطبع', onclick: print }, icon('printer', 22)) : null,
        h('button', { class: 'btn btn-outline rc-more', type: 'button', 'aria-label': 'رسالة نصية', title: 'رسالة نصية', onclick: () => openLink(whatsappLink(quote.phone, `${quoteMessage({ shopName: app.shop?.name, quote, currency: cur() })}\n——————\n${invoiceText(model)}`)) }, icon('chat', 22))),
      ...(extra ? extra(close) : []),
      button(doneLabel, { block: true, size: 'lg', icon: 'check', onclick: close })),
  ), { title });
}

/**
 * نافذة «احفظها عرض سعر» من شاشة البيع. cart: { lines (مسعّرة), discount, customer, name, contact, quote }، totals من cartTotals.
 * يرجع العرض المحفوظ أو null.
 */
export function saveQuoteSheet(cart, totals) {
  return new Promise((resolve) => {
    let saved = null;
    let existing = null;
    const editing = cart.quote && cart.quote.id;
    const name = input({ value: cart.customer ? cart.customer.name : cart.name || '', maxlength: 60, placeholder: 'اسم الزبون أو الشركة', autocomplete: 'off', disabled: !!cart.customer });
    const phone = input({ type: 'tel', dir: 'ltr', inputmode: 'tel', value: cart.customer ? cart.customer.phone || '' : cart.contact?.phone || '', maxlength: 20, placeholder: '059…', autocomplete: 'off' });
    const note = input({ value: cart.memo || '', maxlength: 200, placeholder: 'مثال: السعر يشمل التركيب، التوصيل على حسابكم (اختياري)', autocomplete: 'off' });
    let days = DEFAULT_VALID_DAYS;
    const daysEl = h('div', { class: 'chips pay-quick' });
    const paintDays = () => fill(daysEl, ...VALID_DAYS.map((d) => h('button', { class: `chip ${days === d ? 'on' : ''}`, type: 'button', onclick: () => { days = d; paintDays(); } },
      d === 7 ? 'أسبوع' : d === 30 ? 'شهر' : `${d} أيام`.replace('15 أيام', '15 يومًا'))));
    paintDays();
    const until = h('p', { class: 'muted small' });
    const paintUntil = () => fill(until, 'العرض صالح حتى ', num(dayText(addDays(localDay(), days))), ' — بعدها تختار: بأسعار العرض أو بأسعار اليوم.');
    daysEl.addEventListener('click', paintUntil);
    paintUntil();
    if (editing) app.quotes.get(cart.quote.id).then((q) => { existing = q; if (q && q.note && !cart.memo) note.value = q.note; });
    let busy = false;
    openSheet((close) => h('form', {
      class: 'order-form',
      onsubmit: async (e) => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        try {
          const keepDate = editing && existing && existing.status === 'open' && quoteState(existing, localDay()) === 'open' && days === DEFAULT_VALID_DAYS ? existing.valid_until : addDays(localDay(), days);
          saved = await app.quotes.save({
            id: editing ? cart.quote.id : null, lines: cart.lines, discount: cart.discount,
            customer_id: cart.customer ? cart.customer.id : null, customer_name: cart.customer ? cart.customer.name : name.value, phone: phone.value,
            valid_until: keepDate, note: note.value,
          }, totals);
          feedback.ok();
          close();
        } catch (err) { busy = false; feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); }
      },
    },
      h('div', { class: 'pay-total' }, h('span', null, `${totals.count} صنف — الإجمالي`), money(totals.total)),
      field('لمن العرض؟', name),
      field('رقم الجوال (لإرساله واتساب)', phone),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'مدة العرض'), daysEl), until,
      field('ملاحظة على العرض', note),
      h('p', { class: 'muted small' }, 'العرض ليس بيعًا: لا ينقص المخزون ولا يدخل الصندوق. حين يوافق الزبون افتحه وحوّله فاتورة.'),
      button(editing ? `احفظ تعديل ${cart.quote.number}` : 'احفظ عرض السعر', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ), { title: editing ? `تعديل عرض ${cart.quote.number}` : 'عرض سعر', onClose: () => resolve(saved) });
    if (!cart.customer) setTimeout(() => name.focus(), 150);
  });
}

/** يفتح عرضًا: الورقة نفسها وما يمكن فعله به الآن. */
export async function openQuote(id, onChanged = null) {
  const q = await app.quotes.get(id);
  if (!q) { toast('العرض غير موجود', { kind: 'error' }); return; }
  const today = localDay();
  const state = quoteState(q, today);
  const actions = quoteActions(q, today);
  const canSell = app.can('sell');
  const changed = () => { if (onChanged) onChanged(); };
  const run = async (close, fn, message) => {
    try { await fn(); feedback.ok(); close(); toast(message, { kind: 'ok', ms: 3500 }); changed(); } catch (err) { feedback.error(); toast(errText(err), { kind: 'error', ms: 4000 }); }
  };
  showQuoteCard(q, {
    doneLabel: 'إغلاق',
    title: `${QUOTE_STATUS[state]} — ${quoteValidText(q, today)}`,
    extra: (close) => [
      actions.includes('sell') && canSell ? button(state === 'expired' ? 'حوّله فاتورة بأسعار العرض' : 'حوّله فاتورة (افتحه في البيع)', { block: true, size: 'lg', icon: 'cart', onclick: () => { close(); navigate(`/sale?quote=${q.id}`); } }) : null,
      actions.includes('sell_fresh') && canSell ? button('حوّله فاتورة بأسعار اليوم', { kind: 'outline', block: true, icon: 'cart', onclick: () => { close(); navigate(`/sale?quote=${q.id}&fresh=1`); } }) : null,
      actions.includes('renew') && canSell ? button('مدّد العرض أسبوعًا من اليوم', { kind: 'outline', block: true, icon: 'calendar', onclick: () => run(close, () => app.quotes.renew(q.id, 7), `مُدّد العرض ${q.number} حتى ${dayText(addDays(today, 7))}`) }) : null,
      state === 'accepted' && q.invoice_id ? button('افتح الفاتورة', { kind: 'outline', block: true, icon: 'receipt', onclick: () => { close(); showReceipt(q.invoice_id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true, onChanged: changed }); } }) : null,
      actions.includes('reopen') && canSell ? button('أعده عرضًا مفتوحًا', { kind: 'text', onclick: () => run(close, () => app.quotes.reopen(q.id), 'عاد العرض مفتوحًا') }) : null,
      actions.includes('cancel') && canSell ? h('button', { class: 'btn btn-text btn-block btn-danger-text', type: 'button', onclick: () => run(close, () => app.quotes.cancel(q.id), `أُلغي العرض ${q.number} — تجده في «الملغاة»`) }, icon('x', 20), h('span', null, 'ألغِ العرض (لم يوافق الزبون)')) : null,
    ].filter(Boolean),
  });
}

export function renderQuotes(el, params) {
  let all = [];
  let tab = params && ['open', 'accepted', 'cancelled'].includes(params.tab) ? params.tab : 'open';
  let query = '';
  const summary = h('div', { class: 'stats order-stats' });
  const chips = h('div', { class: 'chips acc-filter' });
  const body = h('div');
  const search = input({ type: 'search', placeholder: 'ابحث بالاسم أو الجوال أو الصنف أو رقم العرض', autocomplete: 'off', oninput: (e) => { query = e.target.value; paint(); } });

  el.append(header('عروض الأسعار', { back: true }), h('div', { class: 'page' },
    summary,
    app.can('sell') ? button('عرض سعر جديد', { block: true, size: 'lg', icon: 'plus', onclick: () => { toast('أضف الأصناف في السلة ثم اضغط «احفظها عرض سعر»', { kind: 'info', ms: 4500 }); navigate('/sale'); } }) : null,
    h('div', { class: 'search-row' }, icon('search', 20), search), chips, body));

  function paint() {
    const today = localDay();
    const c = quoteCounts(all, today);
    const st = (label, value, tone = '') => h('div', { class: `stat ${tone}` }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
    fill(summary,
      st('عروض مفتوحة', num(String(c.open))),
      st('قيمتها', money(c.openTotal)),
      c.expiring ? st('تنتهي خلال يومين', num(String(c.expiring)), 'stat-danger') : st('انتهت مدتها', num(String(c.expired))),
      st('صارت فواتير', num(String(c.accepted))));
    fill(chips, ...[['open', 'المفتوحة'], ['accepted', 'صارت فواتير'], ['cancelled', 'الملغاة']].map(([k, label]) =>
      h('button', { class: `chip ${tab === k ? 'on' : ''}`, type: 'button', onclick: () => { tab = k; paint(); } }, label)));
    const list = filterQuotes(all, { tab, query, today }, normalizeArabic);
    if (!list.length) {
      fill(body, emptyState('receipt', query ? 'لا عرض يطابق البحث' : tab === 'open' ? 'لا عروض أسعار مفتوحة' : tab === 'accepted' ? 'لم يتحول عرض إلى فاتورة بعد' : 'لا عروض ملغاة',
        query || tab !== 'open' ? '' : 'زبون يسأل «كم يكلّف هذا؟» — أضف الأصناف في شاشة البيع ثم «احفظها عرض سعر»، وأرسله له واتساب. حين يوافق حوّله فاتورة بضغطة.'));
      return;
    }
    const tone = (q) => { const s = quoteState(q, today); if (s === 'expired') return 'danger'; const d = quoteDaysLeft(q, today); return d !== null && d <= 1 ? 'warn' : ''; };
    const open = (q) => openQuote(q.id, load);
    const items = (q) => (q.lines || []).map((l) => l.name).slice(0, 2).join('، ') + ((q.lines || []).length > 2 ? ` و${q.lines.length - 2} غيرها` : '');
    if (isWide()) {
      fill(body, dataTable({
        rows: list, onRow: open,
        columns: [
          { key: 'number', label: 'الرقم', by: (q) => q.seq, cell: (q) => num(q.number) },
          { key: 'who', label: 'الزبون', grow: true, by: (q) => q.customer_name || '', cell: (q) => q.customer_name || '—' },
          { key: 'items', label: 'الأصناف', grow: true, by: (q) => (q.lines || []).length, cell: items },
          { key: 'state', label: 'المدة', by: (q) => q.valid_until || '', cell: (q) => h('span', { class: `dt-tag ${tone(q) === 'danger' ? 'bad' : tone(q)}` }, quoteValidText(q, today)) },
          { key: 'total', label: 'الإجمالي', num: true, by: (q) => q.total, cell: (q) => money(q.total) },
        ],
      }));
      return;
    }
    fill(body, h('div', { class: 'list' }, ...list.map((q) => h('button', { class: `row row-tap ${tone(q) ? `row-${tone(q)}` : ''}`, type: 'button', onclick: () => open(q) },
      h('span', { class: 'row-ic' }, icon(STATE_ICON[quoteState(q, today)], 22)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, q.customer_name || '—'),
        h('span', { class: 'row-sub' }, num(q.number), ' · ', quoteValidText(q, today)),
        h('span', { class: 'row-sub' }, items(q))),
      h('span', { class: 'row-end strong' }, money(q.total))))));
  }
  async function load() { all = await app.quotes.list(); paint(); }
  load();
  if (params && params.id) { history.replaceState(null, '', '#/quotes'); openQuote(params.id, load); }
  return bus.on('data', (e) => { if (e.tables.includes('quotes')) load(); });
}

/** للنص: «عرض سعر A-E0004 بـ 1,250 ₪». */
export const quoteLabel = (q) => `عرض سعر ${q.number} بـ ${formatMoney(q.total, cur())}`;
