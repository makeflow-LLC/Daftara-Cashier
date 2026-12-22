// طابعة الملصقات: ملصق لكل صنف (الاسم، الباركود، السعر) بمقاس الرول. الإعداد لكل جهاز: devices.settings('labels')
//   { target, lang: 'tspl'|'zpl', size: '40x30', gap } — target { kind: 'dialog' } = نافذة الطباعة بمقاس الملصق (أي طابعة لها تعريف).
import { eanModules } from '../domain/tools.js';
import { DOTS_PER_MM, LABEL_SIZES, tsplLabel, zplLabel, joinBytes } from '../domain/devices.js';
import { printPace } from '../domain/printer.js';
import { devices } from './devices.js';
import { canvasToMono, systemPrint } from './printer.js';

const FONT = 'Tajawal,"Noto Sans Arabic",system-ui,"Segoe UI",Tahoma,sans-serif';

export const labelPrinter = {
  async settings() {
    const s = await devices.settings('labels');
    const size = LABEL_SIZES.find((x) => x.id === s.size) || LABEL_SIZES[0];
    return { target: s.target || null, lang: s.lang === 'zpl' ? 'zpl' : 'tspl', size, gap: s.gap ?? 2 };
  },
  save: (patch) => devices.save('labels', patch),
  async ready() { const { target } = await labelPrinter.settings(); return !!target && (target.kind === 'dialog' || devices.can(target)); },

  /** items: [{ name, barcode, price, copies }] */
  async print(items) {
    const s = await labelPrinter.settings();
    if (!s.target) throw new Error('اختر طابعة الملصقات من الإعدادات أولًا');
    await document.fonts?.load?.(`700 20px Tajawal`, 'ا').catch(() => {});
    if (s.target.kind === 'dialog') {
      return systemPrint(items.flatMap((it) => { const url = drawLabel(it, s.size, 2).toDataURL('image/png'); return Array(it.copies || 1).fill(url); }), s.size);
    }
    const w = s.size.w * DOTS_PER_MM;
    const hh = s.size.h * DOTS_PER_MM;
    const make = s.lang === 'zpl' ? zplLabel : tsplLabel;
    const data = joinBytes(...items.map((it) => make(canvasToMono(drawLabel(it, s.size), w, hh, 150), { ...s.size, gap: s.gap, copies: it.copies || 1 })));
    return devices.send(s.target, data, printPace(w / 8));
  },
};

/** ملصق واحد على canvas بنقاط الطابعة (scale للطباعة من النافذة بدقة أعلى). خطوط الباركود بعرض صحيح من النقاط فتُقرأ. */
export function drawLabel({ name, barcode, price }, { w, h }, scale = 1) {
  const W = w * DOTS_PER_MM * scale;
  const H = h * DOTS_PER_MM * scale;
  const u = H / 100;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#000'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const text = (t, y, size, dir = 'rtl', weight = 700) => {
    g.direction = dir;
    let px = size * u;
    do { g.font = `${weight} ${px}px ${FONT}`; px -= 1; } while (g.measureText(t).width > W * 0.94 && px > 11 * scale);
    let s = t;
    while (g.measureText(s).width > W * 0.94 && s.length > 4) s = `${s.slice(0, -2)}…`;
    g.fillText(s, W / 2, y * u);
  };
  text(name, 13, 17);
  const m = eanModules(barcode);
  const mw = Math.max(1, Math.floor(W / (m.length + 14)));
  const x0 = Math.round((W - m.length * mw) / 2);
  for (let i = 0; i < m.length; i++) if (m[i] === '1') g.fillRect(x0 + i * mw, Math.round(25 * u), mw, Math.round(37 * u));
  text(barcode, 69, 11, 'ltr', 500);
  text(price, 87, 20);
  return c;
}
