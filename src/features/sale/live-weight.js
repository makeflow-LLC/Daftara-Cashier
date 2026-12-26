// الوزن من الميزان الموصول داخل نافذة الكمية: يظهر الوزن وهو يتغيّر، ويُكتب في الخانة وحده حين يستقر.
// لا يلمس ما كتبه البائع بيده: يكتب في خانة فارغة أو فوق ما كتبه الميزان نفسه فقط. وبعد «وزن آخر» ينتظر رفع البضاعة.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { liveScale } from '../../core/devices.js';
import { gramsToQty, createSettle } from '../../domain/devices.js';
import { formatQty, qtyValue } from '../../domain/units.js';

export function liveWeight(unit, input, onchange) {
  if (!unit.grams || !liveScale.supported) return null;
  const el = h('div', { class: 'live-weight', hidden: true });
  const settled = createSettle();
  let auto = null;    // ما كتبه الميزان آخر مرة
  let armed = true;   // الميزان فرغ منذ آخر وزن أُخذ
  let last = null;
  let stop = null;
  let ended = false;

  const write = (text) => { input.value = text; auto = text; armed = false; onchange(); };
  function paint(note = null) {
    const q = last ? gramsToQty(last.grams, unit) : null;
    fill(el, icon('scale', 22), h('span', { class: 'lw-val' }, note || [num(q ? formatQty(q) : '0'), ` ${unit.short}`]),
      q ? h('button', { class: 'chip', type: 'button', onclick: () => write(qtyValue(q)) }, 'خذ هذا الوزن') : null);
  }
  function onReading(r) {
    if (!el.isConnected) { finish(); return; }
    last = r;
    if (!r) { paint('فُصل الميزان — اكتب الوزن بيدك'); return; }
    if (r.grams <= 5) armed = true;
    const q = settled(r) ? gramsToQty(r.grams, unit) : null;
    if (q && r.grams > 5 && ((!input.value && armed) || (auto && input.value === auto))) { if (qtyValue(q) !== input.value) write(qtyValue(q)); }
    paint();
  }
  function finish() { ended = true; clearInterval(watch); if (stop) stop(); stop = null; }
  // النافذة أُغلقت والميزان ساكت: لا قراءة تنبّهنا، فنفحص كل ثانية
  let seen = false;
  const watch = setInterval(() => { if (el.isConnected) seen = true; else if (seen) finish(); }, 1000);

  liveScale.ready().then(async (ok) => {
    if (!ok) { finish(); return; }
    el.hidden = false;
    paint('الميزان…');
    try { const s = await liveScale.start(onReading); if (ended) s(); else stop = s; } catch (e) { paint(e.message); }
  });
  return el;
}
