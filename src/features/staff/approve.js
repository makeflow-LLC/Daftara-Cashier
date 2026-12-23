// موافقة من يملك صلاحية، بكتابة رمزه على الجهاز نفسه: الموظف يبقى داخلًا باسمه، والموافقة تُسجَّل باسم من وافق.
import { h } from '../../ui/dom.js';
import { button, input, field } from '../../ui/components.js';
import { openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { whoHasPin, allowed, PIN_MAX } from '../../domain/staff.js';
import { app } from '../../core/app.js';

/** يرجع اسم من وافق، أو null إن تراجع. من يملك الصلاحية نفسها لا يُسأل عن رمز (يؤكد في شاشته). */
export function askApproval({ perm, title, text, hint = 'صاحب المحل أو من أعطاه هذه الصلاحية' }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const pin = input({ type: 'password', inputmode: 'numeric', dir: 'ltr', maxlength: PIN_MAX, class: 'input input-xl', autocomplete: 'off', placeholder: '••••' });
    const err = h('span', { class: 'field-error', role: 'alert', hidden: true });
    openSheet((close) => h('form', {
      class: 'limit-gate',
      onsubmit: (e) => {
        e.preventDefault();
        const who = whoHasPin(app.staff, pin.value.trim());
        if (!who || !allowed(who, perm)) {
          feedback.error(); err.hidden = false; err.textContent = who ? `${who.name} لا يملك هذه الموافقة` : 'الرمز غير صحيح';
          pin.value = ''; pin.focus(); return;
        }
        feedback.ok(); finish(who.name); close();
      },
    },
      h('p', null, text), field('موافقة المدير: يكتب رمزه هنا', pin, hint), err,
      button('موافقة', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      button('تراجع', { block: true, kind: 'text', onclick: () => close() })), { title, onClose: () => finish(null) });
    setTimeout(() => pin.focus(), 150);
  });
}
