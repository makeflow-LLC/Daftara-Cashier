// «هذا الاسم مسجّل عندك»: يُسأل قبل حفظ زبون أو تاجر جديد يحمل اسمًا أو جوالًا مسجّلًا (domain/same.js).
// لا يظهر الدين هنا: الورقة قد تُفتح والزبون واقف أمام الشاشة.
import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button } from '../../ui/components.js';
import { openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { phoneTail } from '../../domain/privacy.js';
import { sameText } from '../../domain/same.js';

/**
 * match: من customers.same() أو inventory.sameSupplier() (null = لا تكرار، فلا سؤال).
 * use: نص زر الموجود، keep: نص زر الحفظ رغم التشابه. يرجع 'use' | 'keep' | null (رجع ليعدّل).
 */
export function askSame(match, { use = 'افتح حسابه', keep = 'شخص آخر، احفظه', ic = 'user' } = {}) {
  if (!match) return Promise.resolve('keep');
  feedback.error();
  return new Promise((resolve) => {
    let answer = null;
    openSheet((close) => {
      const done = (v) => () => { answer = v; close(); };
      return h('div', { class: 'same-sheet' },
        h('div', { class: 'pay-cust' }, icon(ic, 18), h('span', null, match.row.name), match.row.phone ? h('span', { class: 'num muted small' }, phoneTail(match.row.phone)) : null),
        h('p', null, sameText(match)),
        button(use, { block: true, size: 'lg', icon: 'check', onclick: done('use') }),
        button(keep, { kind: 'outline', block: true, onclick: done('keep') }));
    }, { title: 'مسجّل من قبل', onClose: () => resolve(answer) });
  });
}
