// حد دين الزبون في الواجهة: يُسأل قبل كل بيع آجل وكل دين يدوي. ضمن الحد يمر بلا سؤال.
// فوق الحد: من يملك «يتجاوز حد دين الزبون» يؤكد بضغطة، وغيره يطلب موافقة من يملكها — يكتب رمزه على الجهاز نفسه،
// أو يوافق من جواله وهو بعيد (features/staff/remote.js).
// كل تجاوز يُكتب في سجل العمليات: من باع، ومن وافق، وبكم تجاوز.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, money, input, field } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import { whoHasPin, allowed, PIN_MAX } from '../../domain/staff.js';
import { app } from '../../core/app.js';
import { remoteApproval } from '../staff/remote.js';

const cur = () => app.shop?.base_currency || 'ILS';

/** سطر صغير بحد الزبون ومتاحه (لورقة الدفع وصفحة الزبون)، أو null إن لا حد له. */
export function limitLine(info) {
  if (!info || !info.limited) return null;
  const over = info.balance - info.limit;
  return h('div', { class: `limit-line ${over > 0 ? 'bad' : info.available === 0 ? 'warn' : ''}` }, icon('alert', 15),
    h('span', null, info.limit === 0 ? 'لا يُباع له بالآجل (حد الدين صفر)'
      : over > 0 ? ['فوق حد الدين بـ ', num(formatMoney(over, cur()))]
        : ['حد الدين ', num(formatMoney(info.limit, cur())), ' · المتاح ', num(formatMoney(info.available, cur()))]));
}

/**
 * يسأل قبل إضافة add على حساب الزبون. يرجع true (يمضي) أو false (تراجع).
 * what: ما يُسجَّل («بيع آجل»، «دين») — في النص وسجل العمليات.
 */
export async function creditGate(customerId, add, { what = 'بيع آجل' } = {}) {
  if (!customerId || !(add > 0)) return true;
  const info = await app.customers.creditInfo(customerId, add);
  if (!info.over) return true;
  const can = app.can('over_limit');
  return new Promise((resolve) => {
    let done = false;
    let remote = null;
    const finish = (ok, approver = null, far = false) => {
      if (done) return;
      done = true;
      if (remote) remote.stop();
      resolve(ok);
      if (ok) {
        app.store.append('audit_log', {
          user_id: app.ctx.userId ?? null, action: 'credit_over_limit', entity: 'customer', entity_id: customerId,
          data: { what, amount: add, limit: info.limit, balance: info.balance, over: info.over, by: app.user ? app.user.name : null, approved_by: approver, ...(far ? { remote: true } : {}) },
        }).catch(() => {});
      }
    };
    const pin = input({ type: 'password', inputmode: 'numeric', dir: 'ltr', maxlength: PIN_MAX, class: 'input input-xl', autocomplete: 'off', placeholder: '••••' });
    const err = h('span', { class: 'field-error', role: 'alert', hidden: true });
    const sheet = openSheet((close) => {
      const approve = () => {
        const who = whoHasPin(app.staff, pin.value.trim());
        if (!who || !allowed(who, 'over_limit')) {
          feedback.error();
          err.hidden = false;
          err.textContent = who ? `${who.name} لا يملك الموافقة على تجاوز الحد` : 'الرمز غير صحيح';
          pin.value = '';
          pin.focus();
          return;
        }
        feedback.ok();
        finish(true, who.name);
        close();
        toast(`وافق ${who.name} على تجاوز حد الدين`, { kind: 'ok', ms: 3000 });
      };
      if (!can) {
        const m = (v) => formatMoney(v, cur());
        remote = remoteApproval({ perm: 'over_limit', title: 'تجاوز حد الدين', lines: [['الزبون', info.name], [what === 'دين' ? 'دين جديد' : what, m(add)], ['حد الدين', m(info.limit)], ['عليه الآن', m(info.balance)], ['يصبح عليه', m(info.after)]] }, (by) => {
          finish(true, by, true);
          close();
          toast(`وافق ${by} من جواله`, { kind: 'ok', ms: 3000 });
        });
      }
      const body = h('div', { class: 'limit-gate' });
      fill(body,
        h('div', { class: 'pay-change bad' }, h('span', null, 'فوق حد الدين بـ'), money(info.over)),
        h('div', { class: 'rc-kv' }, h('span', null, `حد دين ${info.name}`), money(info.limit)),
        h('div', { class: 'rc-kv' }, h('span', null, 'عليه الآن'), money(info.balance)),
        h('div', { class: 'rc-kv' }, h('span', null, `بعد هذا ${what === 'دين' ? 'الدين' : 'البيع'}`), money(info.after)),
        can
          ? button(what === 'دين' ? 'سجّل الدين رغم الحد' : 'بِع بالآجل رغم الحد', { block: true, size: 'lg', kind: 'danger', icon: 'check', onclick: () => { finish(true); close(); } })
          : h('form', { onsubmit: (e) => { e.preventDefault(); approve(); } },
            field('موافقة المدير: يكتب رمزه هنا', pin, 'صاحب المحل أو من أعطاه «يتجاوز حد دين الزبون»'), err,
            button('موافقة', { type: 'submit', block: true, size: 'lg', icon: 'check' }), remote.el),
        button('تراجع', { block: true, kind: 'text', onclick: () => close() }),
        h('p', { class: 'muted small' }, info.limit === 0
          ? 'هذا الزبون لا يُباع له بالآجل. ادفع نقدًا أو بتحويل، أو غيّر حده من بطاقته.'
          : 'ليبقى ضمن الحد: اقبض جزءًا نقدًا («تقسيم الدفع»)، أو استلم منه دفعة أولًا.'));
      if (!can) setTimeout(() => pin.focus(), 150);
      return body;
    }, { title: 'تجاوز حد الدين', onClose: () => finish(false) });
    return sheet;
  });
}
