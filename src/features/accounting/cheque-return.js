// شيك أعطيته ورجع من البنك: تدفعه نقدًا (كاملًا أو جزءًا) أو تقسّطه، ويبقى في «الراجعة» حتى يُسدَّد.
// الدفعة تخرج من الصندوق الذي تختاره. والأقساط مواعيد نذكّرك بها، لا تحرّك مالًا.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, input, field, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import { PERIODS, COUNTS, MAX_COUNT, buildSchedule, dueOf, dayText, suggestedPayment } from '../../domain/installments.js';
import { addDays, dueText } from '../../domain/dues.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { cur, amountInput, moneyPicker, plain, dateText } from './common.js';

const m = (v) => formatMoney(v, cur());
const failed = (err) => { feedback.error(); toast(err.errors?.amount || err.message || 'تعذّر الحفظ', { kind: 'error', ms: 4000 }); };
const countText = (n) => (n === 2 ? 'قسطان' : n <= 10 ? `${n} أقساط` : `${n} قسطًا`);
const whoOf = (r) => r.cheque.party_name || 'صاحب الشيك';
const STATE = { paid: ['مدفوع', 'ok'], partial: ['دُفع جزء', 'warn'], late: ['متأخر', 'bad'], today: ['اليوم', 'warn'], soon: ['قريبًا', ''], upcoming: ['', ''] };

/** حال الشيك الراجع في سطر: «رجع · القسط القادم بعد 5 أيام». */
export function returnedText(r) {
  if (!r.open) return r.remaining ? 'رجع' : 'رجع وسُدّد';
  if (r.progress?.next) return `رجع · قسط ${m(r.progress.next.left)} ${dueText(r.progress.next.days)}`;
  return r.paid ? `رجع · دُفع ${m(r.paid)}` : 'رجع · لم يُسدَّد';
}

/** تنبيه في صفحة التاجر: شيك أعطيته إياه ورجع. */
export const returnedNotice = (r, onclick) => h('button', { class: 'notice-row danger', type: 'button', onclick },
  icon('undo', 22),
  h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, `شيك راجع${r.cheque.number ? ` ${r.cheque.number}` : ''}`), h('span', { class: 'row-sub' }, r.progress?.next ? returnedText(r) : 'ادفعه نقدًا أو قسّطه من هنا')),
  money(r.remaining));

/** بعد «رجع الشيك» مباشرة: كيف يُسدَّد؟ box: الصندوق الذي عاد إليه ماله إن كان قد خُصم. undo: تراجع عن الرجوع. */
export function afterReturnSheet(r, changed, { box = null, undo = null } = {}) {
  if (!r || !r.open) return;
  openSheet((close) => h('div', null,
    box ? h('p', null, 'عاد ', num(m(r.cheque.amount)), ` إلى ${box}.`) : null,
    h('p', null, `بقي عليك لـ ${whoOf(r)} `, h('b', null, num(m(r.remaining))), '. كيف تسدّده؟'),
    button('أدفعه نقدًا الآن', { block: true, size: 'lg', icon: 'cash', onclick: () => { close(); payReturnedSheet(r, changed); } }),
    button('أقسّطه', { kind: 'outline', block: true, size: 'lg', icon: 'calendar', onclick: () => { close(); planReturnedSheet(r, changed); } }),
    button('لاحقًا — يبقى في «الراجعة»', { kind: 'text', onclick: close }),
    undo ? button('تراجع: الشيك لم يرجع', { kind: 'text', icon: 'undo', onclick: () => { close(); undo(); } }) : null,
  ), { title: 'رجع الشيك' });
}

/** دفعة عن شيك راجع: المبلغ (القسط المستحق أو كل الباقي) ومن أي صندوق. */
export async function payReturnedSheet(r, changed) {
  const amount = amountInput(r.progress ? Math.min(r.remaining, suggestedPayment(r.progress) || r.remaining) : r.remaining);
  const pick = moneyPicker(await app.accounting.moneyChoices());
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      try {
        const v = amount.get();
        const box = pick.get();
        const now = await app.accounting.payReturned(r.cheque.id, v, box);
        feedback.ok(); close();
        const old = new Set(r.pays.map((p) => p.id));
        const mine = now.pays.find((p) => !old.has(p.id));
        toast(now.remaining ? `دُفع ${m(v)} من ${box.name} — بقي ${m(now.remaining)}` : `دُفع ${m(v)} من ${box.name} — سُدّد الشيك كاملًا ✓`, {
          kind: 'ok', ms: 4500, undo: mine ? async () => { try { await app.accounting.removeReturnedPay(mine); changed(); } catch (err) { failed(err); } } : undefined,
        });
        changed();
      } catch (err) { busy = false; failed(err); }
    },
  },
    h('p', { class: 'muted' }, 'الباقي على الشيك ', num(m(r.remaining)), r.paid ? [' من ', num(m(r.cheque.amount))] : null),
    field('كم دفعت؟', amount.el),
    h('div', { class: 'chips pay-quick' }, h('button', { class: 'chip', type: 'button', onclick: () => { amount.el.value = plain(r.remaining); } }, 'كل الباقي ', num(m(r.remaining)))),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'من أين دفعت؟'), pick.el),
    button('حفظ الدفعة', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: `دفعة عن شيك راجع — ${whoOf(r)}` });
  amount.focus();
}

/** تقسيط الباقي على شيك راجع: كم قسطًا، كل كم، ومتى الأول. */
export function planReturnedSheet(r, changed) {
  const unit = app.installments.unit();
  let count = 3;
  let period = 'month';
  const countIn = input({ dir: 'ltr', inputmode: 'numeric', placeholder: 'عدد آخر', maxlength: 2, class: 'input count-in' });
  const countEl = h('div', { class: 'chips pay-quick' });
  const periodEl = h('div', { class: 'chips' });
  const first = input({ type: 'date', dir: 'ltr', value: dueOf(localDay(), 'month', 1), min: localDay() });
  const preview = h('div', { class: 'plan-preview' });
  function paint() {
    fill(countEl, ...[2, ...COUNTS].map((n) => h('button', { class: `chip ${count === n && !countIn.value ? 'on' : ''}`, type: 'button', onclick: () => { count = n; countIn.value = ''; paint(); } }, countText(n))), countIn);
    fill(periodEl, ...Object.entries(PERIODS).map(([k, name]) => h('button', { class: `chip ${period === k ? 'on' : ''}`, type: 'button', onclick: () => {
      period = k; first.value = k === 'week' ? addDays(localDay(), 7) : dueOf(localDay(), 'month', 1); paint();
    } }, name)));
    const list = buildSchedule({ total: r.remaining, count, first_due: first.value, period }, unit);
    const shown = list.length <= 4 ? list : [list[0], list[1], null, list[list.length - 1]];
    fill(preview, h('div', { class: 'plan-rows' }, ...shown.map((s, i) => (s
      ? h('div', { class: 'rc-kv' }, h('span', null, `القسط ${i === shown.length - 1 ? list.length : i + 1}`), h('span', null, num(dayText(s.due)), ' — ', num(m(s.amount)))) : h('div', { class: 'rc-kv muted' }, h('span', null, '…'))))));
  }
  countIn.addEventListener('input', () => { const n = Number(countIn.value); if (Number.isInteger(n) && n >= 2 && n <= MAX_COUNT) count = n; paint(); countIn.focus(); });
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
        await app.accounting.planReturned(r.cheque.id, { count, period, first_due: first.value }, unit);
        feedback.ok(); close();
        toast(`قُسّط الشيك: ${countText(count)}، ونذكّرك قبل كل قسط`, { kind: 'ok', ms: 4000 });
        changed();
      } catch (err) { busy = false; failed(err); }
    },
  },
    h('p', { class: 'muted' }, 'المبلغ المقسَّط ', num(m(r.remaining))),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'عدد الأقساط'), countEl),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'كل كم؟'), periodEl),
    field('موعد القسط الأول', first),
    preview,
    button('احفظ الأقساط', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: `تقسيط الشيك — ${whoOf(r)}` });
}

/** داخل ورقة الشيك الراجع: الدفع والتقسيط، جدول الأقساط، وما دُفع. reopen: يعيد فتح الورقة بعد التغيير. */
export function returnedBody(r, { close, changed, reopen, canWrite }) {
  const again = () => { changed(); reopen(); };
  const removePay = (p) => openSheet((close2) => h('div', null,
    h('p', null, 'حذف دفعة ', num(m(p.amount)), ' بتاريخ ', num(dateText(p.at)), '؟ يعود مالها إلى صندوقها، ويعود المبلغ باقيًا على الشيك.'),
    button('احذف الدفعة', { block: true, size: 'lg', icon: 'trash', onclick: async () => {
      try { await app.accounting.removeReturnedPay(p); feedback.ok(); close2(); close(); toast('حُذفت الدفعة', { kind: 'ok' }); again(); } catch (err) { failed(err); }
    } }),
    button('لا، أبقِها', { kind: 'text', onclick: close2 })), { title: 'حذف دفعة' });
  return h('div', null,
    r.open && canWrite ? button(r.progress?.overdue ? `ادفع القسط المستحق (${m(Math.min(r.remaining, r.progress.overdue))})` : 'ادفع نقدًا (كله أو جزءًا منه)', { block: true, size: 'lg', icon: 'cash', onclick: () => { close(); payReturnedSheet(r, changed); } }) : null,
    r.open && canWrite ? button(r.plan ? 'غيّر الأقساط' : 'قسّطه', { kind: 'outline', block: true, size: r.plan ? undefined : 'lg', icon: 'calendar', onclick: () => { close(); planReturnedSheet(r, changed); } }) : null,
    r.progress ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'الأقساط'), h('div', { class: 'list plan-items' }, ...r.progress.items.map((it) => {
      const [tag, tone] = STATE[it.state];
      return h('div', { class: `row ${it.state === 'late' ? 'row-danger' : ''}` },
        h('span', { class: 'row-ic' }, num(String(it.n))),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, num(dayText(it.due))), it.state === 'partial' ? h('span', { class: 'row-sub' }, 'الباقي ', num(m(it.left))) : null),
        h('span', { class: 'row-end' }, money(it.amount), tag ? h('span', { class: `dt-tag ${tone}` }, tag) : null));
    }))) : null,
    r.pays.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, `دُفع منه ${m(r.paid)}`), h('div', { class: 'list' }, ...r.pays.map((p) => {
      const tap = canWrite && app.can('delete') ? () => removePay(p) : null;
      return h(tap ? 'button' : 'div', { class: `row ${tap ? 'row-tap' : ''}`, type: tap ? 'button' : null, onclick: tap },
        h('span', { class: 'row-ic' }, icon('check', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, num(dateText(p.at))), tap ? h('span', { class: 'row-sub' }, 'اضغط لحذفها') : null),
        h('span', { class: 'row-end strong' }, money(p.amount)));
    }))) : null,
    r.open && canWrite ? button('سدّدته من قبل — أخرجه من الراجعة', { kind: 'text', onclick: () => openSheet((close2) => h('div', null,
      h('p', null, r.cheque.party_type === 'supplier' ? 'يخرج الشيك من «الراجعة» بلا حركة مال. وما عليك للتاجر يبقى كما هو في كشف حسابه.' : 'يخرج الشيك من «الراجعة» بلا حركة مال، ولا يبقى عليك منه شيء.'),
      button('نعم، أخرجه', { block: true, size: 'lg', icon: 'check', onclick: async () => { try { await app.accounting.closeReturned(r.cheque.id); feedback.ok(); close2(); close(); toast('خرج الشيك من الراجعة', { kind: 'ok' }); changed(); } catch (err) { failed(err); } } }),
      button('لا', { kind: 'text', onclick: close2 })), { title: 'سدّدته من قبل؟' }) }) : null);
}
