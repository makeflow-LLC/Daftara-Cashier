// الضغط المطوّل: إصبع ثابت نصف ثانية (أو زر الفأرة الأيمن على الحاسوب) يستدعي fn بدل ضغطة العنصر العادية.
// التمرير أو رفع الإصبع قبلها يلغيه، فلا يتعارض مع الضغطة ولا مع سحب القائمة.
import { feedback } from './feedback.js';

const HOLD_MS = 480;
const MOVE_PX = 10;

/** يربط الضغط المطوّل بعنصر. يرجع العنصر نفسه (للسلسلة). */
export function onLongPress(el, fn) {
  let timer = null;
  let firedAt = 0;
  let x = 0, y = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const fire = (e) => { firedAt = Date.now(); feedback.tap(); fn(e); };
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    x = e.clientX; y = e.clientY;
    cancel();
    timer = setTimeout(() => { timer = null; fire(e); }, HOLD_MS);
  });
  el.addEventListener('pointermove', (e) => { if (timer && (Math.abs(e.clientX - x) > MOVE_PX || Math.abs(e.clientY - y) > MOVE_PX)) cancel(); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, cancel);
  // الضغطة التي تلي الضغط المطوّل (عند رفع الإصبع) لا تُحسب ضغطة
  el.addEventListener('click', (e) => { if (Date.now() - firedAt < 700) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  // قائمة النظام (ضغط مطوّل في أندرويد، زر أيمن في الحاسوب): تُمنع، والزر الأيمن يفتح قائمتنا
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); cancel(); if (Date.now() - firedAt > 700) fire(e); });
  el.classList.add('lp');
  return el;
}
