// جولة سريعة لمن أرادها: تضيء أهم ما في الرئيسية واحدًا واحدًا وتقول ما يفعله. تُفتح من «ابدأ من هنا» و«المزيد» و«المساعدة».
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { pushLayer } from '../../ui/overlay.js';
import { calm } from '../../ui/motion.js';
import { navigate } from '../../core/router.js';
import { app } from '../../core/app.js';

// at: أول عنصر ظاهر من هذه المحددات (الجوال ثم الحاسوب). ما لا يظهر لهذا المستخدم يُتخطى.
const STEPS = [
  { at: ['.hero-main'], icon: 'chart', title: 'مبيعات اليوم', text: 'كم بعت اليوم، وهل هو أعلى من الأسبوع الماضي. اضغط أي رقم لتفاصيله.' },
  { at: ['.fab', '.side-sale'], icon: 'scan', title: 'البيع من هنا', text: 'امسح الباركود أو اكتب اسم الصنف، ثم «ادفع»: نقدًا، تحويل، أو دين على زبون.' },
  { at: ['.tab[data-tab=products]', '.side-item[data-path="/products"]'], icon: 'box', title: 'الأصناف', text: 'أضف أصنافك بالمسح، أو من ملف Excel، أو من الأصناف الجاهزة. وعدّل السعر متى شئت.' },
  { at: ['.tab[data-tab=customers]', '.side-item[data-path="/customers"]'], icon: 'users', title: 'الديون', text: 'ما لك عند الزبائن وما عليك للتجار. سجّل دفعة، وأرسل كشف الحساب على واتساب.' },
  { at: ['.omni'], icon: 'search', title: 'ابحث عن أي شيء', text: 'زبون، صنف، رقم فاتورة، أو اسم أي صفحة. تصل إليه من هنا بلا تنقّل.' },
  { at: ['.askhero-card'], icon: 'bulb', title: 'محاسبك الافتراضي', text: 'اسأله كتابة أو بصوتك: «كم ربحت اليوم؟» أو «سجّل دفعة 50 من أبو أحمد».' },
  { at: ['.quick-pins'], icon: 'star', title: 'اختصاراتك', text: 'أكثر ما تعمله كل يوم. اضغط «غيّرها» لتختارها وترتّبها.' },
  { at: ['.tab[data-tab=settings]', '.side-items'], icon: 'more', title: 'كل الأقسام', text: 'التقارير، الصندوق، المصاريف، الموظفون، سجل الحركات، والإعدادات.' },
  { at: ['.home-badges .help-btn'], icon: 'help', title: 'تحتاج شرحًا؟', text: 'علامة ؟ في كل صفحة تشرحها لك بالخطوات والصور. وتعيد هذه الجولة من «المساعدة».' },
];
const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
const find = (s) => s.at.map((q) => document.querySelector(q)).find((el) => el && shown(el)) || null;
const PAD = 6;

let open = null;
/** يفتح الجولة على الرئيسية (وينتقل إليها إن لزم). */
export async function startTour() {
  if (open) return;
  if ((location.hash || '#/') !== '#/') navigate('/');
  for (let i = 0; i < 20 && !document.querySelector('.hero-main'); i++) await new Promise((r) => setTimeout(r, 60));
  const steps = STEPS.filter(find);
  if (!steps.length) return;
  let at = 0;
  const back = document.activeElement;
  const hole = h('div', { class: 'tour-hole' });
  const card = h('div', { class: 'tour-card' });
  const wrap = h('div', { class: 'tour', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'جولة سريعة' }, hole, card);
  const layer = pushLayer(close);
  function close() {
    if (!open) return;
    open = null;
    layer.remove();
    removeEventListener('resize', place); removeEventListener('hashchange', close); document.removeEventListener('keydown', keys);
    wrap.classList.remove('show');
    setTimeout(() => wrap.remove(), calm() ? 0 : 200);
    app.meta.set('tourDone', true).catch(() => {});
    scrollTo(0, 0);
    if (back && back.isConnected) back.focus({ preventScroll: true });
  }
  function place() {
    const el = find(steps[at]);
    if (!el) return;
    const fixed = !!el.closest('.tabbar,.fab,.sidebar');
    if (!fixed) { const r0 = el.getBoundingClientRect(); scrollTo(0, Math.max(0, scrollY + r0.top - Math.max(24, Math.min(innerHeight / 4, (innerHeight - r0.height - card.offsetHeight - 40) / 2)))); }
    const r = el.getBoundingClientRect();
    const top = Math.max(4, r.top - PAD), low = Math.min(innerHeight - 4, r.bottom + PAD), left = Math.max(4, r.left - PAD), right = Math.min(innerWidth - 4, r.right + PAD);
    // المضاء أطول من أن تسعه الشاشة مع البطاقة: يُضاء أوله وتبقى البطاقة تحته
    const room = innerHeight - card.offsetHeight - 28;
    const bottom = !fixed && low > room && top < card.offsetHeight + 16 ? Math.max(top + 80, room) : low;
    Object.assign(hole.style, { top: `${top}px`, left: `${left}px`, width: `${right - left}px`, height: `${bottom - top}px` });
    // البطاقة حيث المكان أوسع: تحت المضاء أو فوقه
    const below = innerHeight - bottom, tall = card.offsetHeight + 16;
    const y = below >= tall ? bottom + 12 : top >= tall ? top - tall + 4 : Math.max(12, innerHeight - tall - 8);
    card.style.top = `${y}px`;
    // بجانب القائمة على الحاسوب، لا فوقها
    const w = card.offsetWidth, mid = Math.min(innerWidth - w - 12, Math.max(12, (left + right) / 2 - w / 2));
    card.style.left = `${el.closest('.sidebar') ? Math.max(12, left - w - 16) : mid}px`;
  }
  function paint() {
    const s = steps[at], last = at === steps.length - 1;
    const next = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go(1) }, last ? 'ابدأ العمل' : 'التالي');
    fill(card,
      h('div', { class: 'tour-head' }, h('span', { class: 'tour-ic' }, icon(s.icon, 24)), h('strong', null, s.title), h('span', { class: 'tour-n' }, num(`${at + 1}/${steps.length}`))),
      h('p', null, s.text),
      h('div', { class: 'tour-dots', 'aria-hidden': 'true' }, ...steps.map((_, i) => h('i', { class: i === at ? 'on' : i < at ? 'past' : '' }))),
      h('div', { class: 'tour-acts' }, next,
        at ? h('button', { class: 'btn btn-outline', type: 'button', onclick: () => go(-1) }, 'السابق') : null,
        last ? null : h('button', { class: 'btn btn-text', type: 'button', onclick: close }, 'تخطَّ')));
    place();
    next.focus({ preventScroll: true });
  }
  function go(by) {
    if (at + by >= steps.length) { close(); return; }
    at = Math.max(0, at + by);
    paint();
  }
  const keys = (e) => {
    if (e.key === 'ArrowLeft') go(1); else if (e.key === 'ArrowRight') go(-1);
    else if (e.key === 'Tab') { const b = [...card.querySelectorAll('button')], i = b.indexOf(document.activeElement); e.preventDefault(); b[(i + (e.shiftKey ? -1 : 1) + b.length) % b.length].focus(); }
  };
  open = { close };
  document.body.append(wrap);
  addEventListener('resize', place); addEventListener('hashchange', close); document.addEventListener('keydown', keys);
  paint();
  requestAnimationFrame(() => wrap.classList.add('show'));
}
