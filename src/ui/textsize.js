// حجم الخط (تفضيل لهذا الجهاز): يكبّر كل نصوص التطبيق دون أن يكبّر الشاشة نفسها، فلا يخرج شيء من عرضها.
// كل الأحجام في styles/app.css بالبكسل: نضربها في مكانها بدل كتابة الأنماط مرتين. من لم يغيّره لا يُحسب له شيء.
export const TEXT_SIZES = [
  { id: 1, label: 'عادي' },
  { id: 1.12, label: 'كبير' },
  { id: 1.25, label: 'كبير جدًا' },
];

/** الحجم الجديد (نقي): الصغير يكبر كاملًا ولا يقل عن 14، والأرقام الضخمة تكبر قليلًا فلا تخرج من بطاقاتها. */
export function scaledPx(px, factor) {
  if (!(factor > 1)) return px;
  const f = px > 22 ? 1 + (factor - 1) * 0.35 : factor;
  return Math.round(Math.max(px * f, Math.min(14, px * 1.5)) * 10) / 10;
}

let base = null; // [style, px, priority] كما كُتبت في الملف
function collect(rules) {
  for (const r of rules) {
    if (r.selectorText && r.selectorText.includes('.big-text')) continue; // حجمه مكتوب للخط الكبير أصلًا
    const v = r.style && r.style.fontSize;
    if (v && /^[\d.]+px$/.test(v)) base.push([r.style, parseFloat(v), r.style.getPropertyPriority('font-size')]);
    if (r.cssRules) collect(r.cssRules);
  }
}

export function applyTextSize(factor = 1) {
  const f = TEXT_SIZES.some((s) => s.id === factor) ? factor : 1;
  if (f === 1 && !base) return;
  if (!base) {
    base = [];
    for (const sheet of document.styleSheets) { try { collect(sheet.cssRules); } catch (e) { console.warn('text size', e); } }
  }
  for (const [style, px, priority] of base) style.setProperty('font-size', `${scaledPx(px, f)}px`, priority);
  document.documentElement.classList.toggle('big-text', f > 1);
}
