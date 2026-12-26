// «طريقة أخرى»: دفع بما ليس في القائمة (بنك آخر، محفظة، بطاقة شركة)، فيكتب اسمها وهو يدفع وتبقى له للمرة القادمة.
import { h } from '../../ui/dom.js';
import { button, field, input } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { normalizeArabic } from '../../domain/product.js';

const CASH = new Set(['نقدا', 'نقد', 'كاش', 'cash']);
const DEBT = new Set(['اجل', 'دين', 'على الحساب', 'علي الحساب']);

/** يسأل عن الاسم. يرجع { add: true, name, kind } (تُحفظ مع الدفعة نفسها) أو null. */
export function askWay({ save = 'احفظ وادفع بها' } = {}) {
  return new Promise((resolve) => {
    let way = null;
    const name = input({ maxlength: 40, placeholder: 'مثال: بنك فلسطين، بطاقة الشركة' });
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const v = name.value.replace(/\s+/g, ' ').trim(), key = normalizeArabic(v);
        const no = !key ? 'اكتب اسم طريقة الدفع' : CASH.has(key) ? 'للنقد اختر «نقدًا»: يخرج من الدرج' : DEBT.has(key) ? 'للدين اختر «على الحساب»' : null;
        if (no) { feedback.error(); toast(no, { kind: 'error' }); name.focus(); return; }
        way = { id: null, add: true, name: v, kind: 'transfer' };
        close();
      },
    }, field('اسم طريقة الدفع', name, 'لا تخرج من نقد الدرج، وتجدها جاهزة في المرة القادمة.'),
      button(save, { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'طريقة دفع أخرى', onClose: () => resolve(way) });
    setTimeout(() => name.focus(), 200);
  });
}
