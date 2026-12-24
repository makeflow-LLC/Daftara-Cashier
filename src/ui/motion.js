// حركة خفيفة لها معنى: رقم يتبدّل فتراه العين، ولمسة يظهر أثرها حيث ضغطت، ومحتوى الشاشة يصل متتابعًا.
// لا حركة لمن أطفأها في جهازه (تقليل الحركة)، ولا تؤخر شيئًا: الرقم الصحيح مكتوب في النهاية دائمًا.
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

const TOUCHABLE = '.hub-tile,.quick-btn,.btn,.row-tap,.stat-tap,.seg-btn,.won-bill';
/** أثر اللمس: دائرة خفيفة تنتشر من مكان الإصبع. مستمع واحد للتطبيق كله. */
export function touchRipple(root = document) {
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest?.(TOUCHABLE);
    if (!el || el.disabled || calm()) return;
    const r = el.getBoundingClientRect(), size = Math.max(r.width, r.height) * 2;
    const box = document.createElement('span'), dot = document.createElement('i');
    box.className = 'ripple'; box.setAttribute('aria-hidden', 'true');
    dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
    box.append(dot); el.append(box);
    setTimeout(() => box.remove(), 520);
  }, { passive: true });
}

/** محتوى الشاشة يصل متتابعًا عند فتحها فقط، لا عند كل إعادة رسم داخلها. */
let entering = null;
export function enterScreen(view) {
  clearTimeout(entering);
  view.classList.remove('entering');
  if (calm()) return;
  void view.offsetWidth;
  view.classList.add('entering');
  entering = setTimeout(() => view.classList.remove('entering'), 900);
}
