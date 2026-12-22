// «الزبون تاجر أيضًا»: الشخص نفسه تبيعه وتشتري منه (جهاز مستعمل مثلًا). له حساب زبون وحساب تاجر مرتبطان؛
// هنا البطاقة التي تُظهر الحساب الآخر والصافي بينهما في صفحة كلٍّ منهما، ونافذة «المقاصّة» بينهما.
import { h, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, input, field, switchRow } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { netPosition } from '../../domain/ledger.js';
import { app } from '../../core/app.js';

const cur = () => app.shop?.base_currency || 'ILS';
const m = (v) => num(formatMoney(Math.abs(v), cur()));

/**
 * بطاقة الحساب الآخر. side: 'customer' (نحن في صفحة الزبون، والآخر حسابه كتاجر) أو 'supplier'.
 * owes ما عليه لك كزبون، owed ما عليك له كتاجر. onOpen يفتح الحساب الآخر، onOffset (اختياري) يفتح المقاصّة.
 */
export function partyCard({ side, owes, owed, onOpen, onOffset = null }) {
  const p = netPosition(owes, owed);
  const other = side === 'customer'
    ? ['هو تاجر عندك أيضًا: ', owed > 0 ? ['عليك له ', m(owed)] : owed < 0 ? ['لك عنده ', m(owed)] : 'لا شيء عليك له']
    : ['هو زبون عندك أيضًا: ', owes > 0 ? ['عليه لك ', m(owes)] : owes < 0 ? ['له عندك ', m(owes)] : 'لا شيء عليه'];
  return h('div', { class: 'party-card' },
    h('div', { class: 'party-line' }, icon(side === 'customer' ? 'truck' : 'users', 18), h('span', null, ...other.flat())),
    h('div', { class: `party-net ${p.side}` }, 'الصافي بينكما: ', p.side === 'theirs' ? ['لك عنده ', m(p.net)] : p.side === 'yours' ? ['له عندك ', m(p.net)] : 'متعادلان'),
    h('div', { class: 'party-acts' },
      onOffset && p.offset > 0 ? h('button', { class: 'chip on', type: 'button', onclick: onOffset }, 'مقاصّة ', m(p.offset)) : null,
      h('button', { class: 'chip', type: 'button', onclick: onOpen }, side === 'customer' ? 'حسابه كتاجر' : 'حسابه كزبون')));
}

/**
 * نافذة المقاصّة: تخصم المبلغ مما عليه لك ومما عليك له معًا، بلا نقد.
 * plans: خطط تقسيطه (من app.installments.forCustomer) — إن كانت له خطة جارية تُحسب المقاصّة من أقساطها.
 */
export function offsetSheet({ customerId, name, owes, owed, plans = [], onDone }) {
  const max = netPosition(owes, owed).offset;
  const minor = CURRENCIES[cur()].minor;
  const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', value: formatDecimal(max, minor, { trim: true, group: false }) });
  const plan = plans.find((r) => r.progress.status === 'active' && r.progress.remaining > 0) || null;
  let onPlan = !!plan;
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (busy) return;
      const v = parseMoney(amt.value || '', cur());
      if (!v || v <= 0) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
      busy = true;
      try {
        const done = await app.inventory.offsetAccounts(customerId, v, plan && onPlan ? { planId: plan.plan.id, planLeft: plan.progress.remaining } : {});
        feedback.ok(); close(); await onDone();
        toast(`تمت المقاصّة مع ${name}`, { undo: async () => { await app.inventory.undoOffset(done); await onDone(); } });
      } catch (err) { busy = false; feedback.error(); toast(err.errors?.amount || 'تعذّر الحفظ', { kind: 'error' }); }
    },
  },
    h('p', { class: 'muted' }, 'عليه لك ', m(owes), ' وعليك له ', m(owed), '. المقاصّة تخصم المبلغ من الحسابين معًا، بلا نقد يدخل الصندوق أو يخرج منه.'),
    field('مبلغ المقاصّة', amt, ['أقصاه ', m(max)]),
    plan ? h('div', { class: 'list' }, switchRow({ title: 'احسبها من أقساطه', sub: `خطة ${plan.plan.number || ''} — الباقي عليها ${formatMoney(plan.progress.remaining, cur())}`, checked: true, onchange: (v) => { onPlan = v; } })) : null,
    button('نفّذ المقاصّة', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: `مقاصّة مع ${name}` });
  setTimeout(() => { amt.focus(); amt.select(); }, 150);
}

/** إلغاء مقاصّة سابقة من كشف الزبون أو التاجر: ترجع كما كانت في الحسابين معًا. entry: قيدها في أي منهما. */
export async function undoOffsetSheet(entry, side, onDone) {
  const r = await app.inventory.offsetOf(entry, side);
  if (!r) { feedback.error(); toast('تعذّر إيجاد الطرف الآخر من هذه المقاصّة', { kind: 'error' }); return; }
  let busy = false;
  openSheet((close) => h('div', null,
    h('p', { class: 'muted' }, 'مقاصّة بمبلغ ', m(r.supplier.amount), '. إلغاؤها يعيد المبلغ إلى حسابه كزبون وحسابه كتاجر معًا، بلا نقد.'),
    button('إلغاء المقاصّة', { block: true, size: 'lg', icon: 'x', kind: 'danger', onclick: async () => {
      if (busy) return;
      busy = true;
      try { await app.inventory.undoOffset(r); feedback.ok(); close(); await onDone(); toast('أُلغيت المقاصّة من الحسابين', { kind: 'ok' }); } catch (err) { busy = false; feedback.error(); toast(err.errors?.amount || err.message || 'تعذّر الحفظ', { kind: 'error' }); }
    } }),
  ), { title: 'مقاصّة' });
}
