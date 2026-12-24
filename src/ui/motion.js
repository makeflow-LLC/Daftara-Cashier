// حركة قليلة عند اللزوم فقط: رقم تبدّل فتراه العين. لا حركة عند فتح الصفحات ولا مع كل لمسة، حتى تبقى الأجهزة الضعيفة خفيفة.
// ولا حركة لمن أطفأها في جهازه، والرقم الصحيح مكتوب في النهاية دائمًا.
export const calm = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** يبدّل نص el من رقم إلى رقم خلال ms. format(n) → نص. */
export function rollNumber(el, from, to, format, ms = 650) {
  const done = () => { el.textContent = format(to); };
  if (from === to || calm() || document.hidden || typeof requestAnimationFrame !== 'function') { done(); return; }
  const t0 = performance.now();
  let over = false;
  const end = () => { if (!over) { over = true; done(); } };
  setTimeout(end, ms + 60); // الشاشة أُغفلت أثناء الحركة: الرقم النهائي لا ينتظرها
  const step = (t) => {
    if (over) return;
    const p = Math.min(1, Math.max(0, (t - t0) / ms));
    if (p >= 1) { end(); return; }
    el.textContent = format(Math.round(from + (to - from) * (1 - (1 - p) ** 3)));
    requestAnimationFrame(step);
  };
  el.textContent = format(from);
  requestAnimationFrame(step);
}
