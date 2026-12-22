// الرسوم التوضيحية لأجهزة الكاشير في دليل الاستخدام: guide/hw-*.webp
//   npm run guide:art            كل الرسوم
//   npm run guide:art -- hw-ports رسم واحد
// رسوم لا صور: كل محل عنده طراز مختلف، والمهم أن يعرف القطعة وأين يوصل سلكها.
import { writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const W = 720, INK = '#1d2b27', BODY = '#2e3b37', MID = '#46564f', EDGE = '#c9d5d0', PALE = '#e6eeeb', GREEN = '#0e7a51', SOFT = '#dff2e8', BLUE = '#1c66ab', ORANGE = '#c26a0c', RED = '#c22745', MUTED = '#5b6a65';

// ---------- أدوات الرسم ----------
const g = (x, y, body, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})">${body}</g>`;
const r = (x, y, w, h, fill, rx = 6, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" ${extra}/>`;
const c = (x, y, rad, fill, extra = '') => `<circle cx="${x}" cy="${y}" r="${rad}" fill="${fill}" ${extra}/>`;
const t = (x, y, text, { size = 22, fill = INK, bold = true, anchor = 'middle' } = {}) => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${bold ? 700 : 500}" text-anchor="${anchor}" direction="${/[\u0600-\u06ff]/.test(text) ? 'rtl' : 'ltr'}">${text}</text>`;
const wire = (d, color = GREEN, w = 7) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="${w + 6}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const pill = (x, y, text, { color = GREEN, w = text.length * 11 + 34, size = 20 } = {}) => `${r(x - w / 2, y - 19, w, 38, '#fff', 19, `stroke="${color}" stroke-width="2.5"`)}${t(x, y + 7, text, { size, fill: color })}`;
const badge = (x, y, n, color = GREEN) => `${c(x, y, 17, color, 'stroke="#fff" stroke-width="3"')}${t(x, y + 7.5, String(n), { size: 21, fill: '#fff' })}`;
const yes = (x, y) => `${c(x, y, 20, GREEN)}<path d="M${x - 9} ${y}l6 7 12-14" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>`;
const no = (x, y) => `${c(x, y, 20, RED)}<path d="M${x - 7} ${y - 7}l14 14m0-14l-14 14" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round"/>`;
const panel = (x, y, w, h, color = EDGE) => r(x, y, w, h, '#fff', 20, `stroke="${color}" stroke-width="3"`);
const arrow = (x1, y1, x2, y2, color = MUTED) => { const a = Math.atan2(y2 - y1, x2 - x1), p = (d) => `${x2 - 15 * Math.cos(a + d)} ${y2 - 15 * Math.sin(a + d)}`; return `<path d="M${x1} ${y1}L${x2} ${y2}M${p(0.5)}L${x2} ${y2}L${p(-0.5)}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`; };
const bars = (x, y, w, h) => { let out = '', p = x; for (let i = 0; p < x + w - 4; i++) { const b = [2, 4, 2, 6, 3, 2, 5][i % 7]; out += r(p, y, Math.min(b, x + w - p), h, INK, 0); p += b + [3, 2, 4, 2, 3][i % 5]; } return out; };

// ---------- القطع ----------
const receipt = (x, y, w, h) => `${r(x, y, w, h, '#fff', 2, `stroke="${EDGE}" stroke-width="2"`)}${r(x + w * 0.25, y + 9, w * 0.5, 6, INK, 3)}${Array.from({ length: Math.max(0, Math.floor((h - 34) / 12)) }, (_, i) => r(x + 10, y + 24 + i * 12, w * 0.4, 4, '#9fb0aa', 2) + r(x + w - 30, y + 24 + i * 12, 20, 4, '#9fb0aa', 2)).join('')}`;
const printer = (paper = 60) => `${receipt(25, -paper, 80, paper + 6)}${r(0, 0, 130, 92, BODY, 14)}${r(0, 0, 130, 26, MID, 12)}${r(18, 4, 94, 7, '#141d1a', 3)}${c(108, 62, 6, '#4fe0a0')}${r(16, 57, 40, 10, MID, 5)}`;
const drawer = (open = 0) => `${r(0, 0, 250, 66, BODY, 8)}${r(8, 10 + open, 234, 48, MID, 6, 'stroke="#20302a" stroke-width="2"')}${c(125, 34 + open, 10, '#cfd9d5')}${r(123, 28 + open, 4, 12, BODY, 1)}`;
const lines = (w, rows, bold) => rows.map(([a, b], i) => `${t(w - 14, 52 + i * 26, a, { size: 17, anchor: 'start', fill: bold ? RED : INK })}${t(14, 52 + i * 26, b, { size: 17, anchor: 'start', fill: bold ? RED : INK })}`).join('');
const DEBTS = [['أحمد عليه', '120'], ['سامي عليه', '85'], ['أبو خالد عليه', '340']];
const GOODS = [['حليب', '6.50'], ['خبز', '5.00'], ['بندورة', '8.10']];
const screen = (w, h, inner) => `${r(0, 0, w, h, BODY, 12)}${r(7, 7, w - 14, h - 14, '#f7faf9', 7)}${inner}`;
const who = (name) => `${r(7, 7, 206, 24, GREEN, 5)}${t(110, 25, name, { size: 17, fill: '#fff' })}`;
const till = (inner) => `${screen(220, 146, inner)}${r(92, 146, 36, 24, MID, 0)}${r(56, 168, 108, 12, BODY, 6)}`;
const saleUi = `${r(7, 7, 206, 24, GREEN, 5)}${lines(220, GOODS)}${r(14, 112, 192, 22, GREEN, 6)}${t(110, 129, 'ادفع 19.60', { size: 16, fill: '#fff' })}`;
const scanner = `<path d="M8 18q0-18 20-18h54q20 0 20 18v14q0 16-20 16H60l12 62q2 12-10 12H44q-10 0-12-11L20 46Q8 44 8 32z" fill="${BODY}"/>${r(0, 8, 12, 32, RED, 4)}${r(40, 52, 14, 20, ORANGE, 5)}`;
const beam = (len) => `<path d="M0 24L${-len} -8M0 24L${-len} 56" stroke="${RED}" stroke-width="3" stroke-dasharray="7 6"/><path d="M0 24L${-len} 24" stroke="${RED}" stroke-width="4"/>`;
const scale = (kg) => `${r(0, 34, 170, 60, BODY, 12)}${r(-8, 18, 186, 16, '#b9c7c1', 6)}${r(26, 50, 118, 32, '#0b2018', 6)}${t(85, 74, kg, { size: 25, fill: '#5cf0ac' })}`;
const veg = `${c(48, 0, 20, '#d8392b')}${c(84, -3, 22, '#e14a35')}${c(118, 1, 19, '#cf3326')}${c(67, -26, 18, '#e85a40')}${c(101, -28, 18, '#d8392b')}${r(64, -46, 6, 8, '#3f8d45', 2)}${r(98, -48, 6, 8, '#3f8d45', 2)}`;
const label = (w, h) => `${r(0, 0, w, h, '#fff', 6, `stroke="${INK}" stroke-width="2"`)}${t(w / 2, h * 0.22, 'حليب 1 لتر', { size: h * 0.17 })}${bars(w * 0.12, h * 0.3, w * 0.76, h * 0.36)}${t(w / 2, h * 0.92, '6.50 ₪', { size: h * 0.2 })}`;
const labelPrinter = `${r(0, 0, 160, 112, BODY, 16)}${r(0, 66, 160, 46, MID, 12)}${r(26, 62, 108, 8, '#141d1a', 3)}${c(140, 96, 5, '#4fe0a0')}${g(36, 68, label(88, 58))}`;
const phone = (inner = '') => `${r(0, 0, 92, 172, BODY, 14)}${r(6, 14, 80, 144, '#f7faf9', 6)}${r(6, 14, 80, 20, GREEN, 4)}${inner}`;
const phoneUi = `${[48, 66, 84].map((y) => r(14, y, 40, 6, '#9fb0aa', 3) + r(64, y, 16, 6, '#9fb0aa', 3)).join('')}${r(14, 132, 64, 18, GREEN, 6)}`;
const router = `${r(0, 20, 130, 40, '#fff', 10, `stroke="${BODY}" stroke-width="4"`)}${r(18, -18, 7, 40, BODY, 3)}${r(105, -18, 7, 40, BODY, 3)}${[34, 52, 70].map((x) => c(x, 40, 5, GREEN)).join('')}`;
const bt = (x, y) => `${c(x, y, 21, BLUE)}<path d="M${x - 7} ${y - 6}l14 12-7 7v-26l7 7-14 12" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;
const usbPlug = (color = BODY) => `${r(0, 0, 30, 22, color, 4)}${r(30, 4, 18, 14, '#cfd9d5', 2, `stroke="${MID}" stroke-width="2"`)}`;

// ---------- الرسوم ----------
const ART = {
  // الطقم كامل: اسم كل قطعة فوقها
  'hw-setup': [470, `
    ${r(20, 418, 680, 16, '#b98a5a', 6)}${r(40, 434, 640, 26, '#a2764a', 4)}
    ${g(250, 350, drawer())}${g(265, 168, till(saleUi))}
    ${g(540, 326, printer(74))}
    ${r(141, 200, 12, 210, MID, 4)}${g(62, 96, screen(170, 108, `${r(7, 7, 156, 20, GREEN, 5)}${t(85, 58, 'المجموع', { size: 17, fill: MUTED })}${t(85, 88, '19.60', { size: 28, fill: GREEN })}`))}
    ${g(40, 324, scale('1.35'))}${g(40, 340, veg)}
    ${g(566, 92, scanner)}
    ${pill(147, 62, 'شاشة الزبون', { color: BLUE })}${pill(375, 136, 'الجهاز', { w: 110 })}${pill(618, 62, 'قارئ الباركود', { color: ORANGE })}
    ${pill(125, 446, 'الميزان', { w: 120 })}${pill(375, 446, 'درج النقد', { color: BLUE })}${pill(605, 446, 'طابعة الفواتير')}`],

  // ثلاث طرق لتوصيل الطابعة
  'hw-connect': [470, `
    ${[[484, 'سلك USB', 1], [252, 'شبكة', 2], [20, 'بلوتوث', 3]].map(([x, n, i]) => `${panel(x, 20, 216, 430)}${badge(x + 184, 54, i)}${t(x + 94, 61, n, { size: 24 })}`).join('')}
    ${g(537, 92, till(saleUi), 0.5)}${wire('M592 184V276', GREEN)}${g(546, 330, printer(46), 0.72)}
    ${t(592, 422, 'إلى الحاسوب مباشرة', { size: 18, fill: MUTED, bold: false })}
    ${g(305, 92, till(saleUi), 0.5)}${wire('M360 184V214', BLUE)}${g(301, 232, router, 0.9)}${wire('M360 288V312', BLUE)}${g(322, 350, printer(30), 0.6)}
    ${t(360, 432, 'الاثنان بنفس الراوتر', { size: 18, fill: MUTED, bold: false })}
    ${g(93, 88, phone(phoneUi), 0.76)}${bt(128, 250)}${g(82, 330, printer(46), 0.72)}
    ${t(128, 422, 'اقرنها ثم اخترها', { size: 18, fill: MUTED, bold: false })}`],

  // ظهر الطابعة: أي منفذ لأي سلك
  'hw-ports': [430, `
    ${t(360, 42, 'خلف طابعة الفواتير', { size: 25 })}
    ${r(50, 66, 620, 190, BODY, 22)}${r(70, 86, 580, 150, MID, 14)}
    ${c(580, 160, 30, '#141d1a', `stroke="#cfd9d5" stroke-width="4"`)}${[[-10, 6], [10, 6], [0, -11]].map(([x, y]) => c(580 + x, 160 + y, 4.5, '#cfd9d5')).join('')}
    ${r(414, 132, 58, 56, '#141d1a', 6, 'stroke="#cfd9d5" stroke-width="4"')}${r(429, 148, 28, 24, '#cfd9d5', 3)}
    ${r(238, 126, 92, 68, '#141d1a', 4, 'stroke="#cfd9d5" stroke-width="4"')}${Array.from({ length: 8 }, (_, i) => r(250 + i * 9, 132, 4, 18, '#e2b84b', 1)).join('')}${r(266, 178, 36, 16, MID, 2)}
    ${r(104, 134, 62, 52, '#141d1a', 4, `stroke="#5cf0ac" stroke-width="6"`)}${Array.from({ length: 6 }, (_, i) => r(114 + i * 7.6, 140, 3.4, 14, '#e2b84b', 1)).join('')}${r(121, 172, 28, 14, MID, 2)}
    ${t(580, 116, 'POWER', { size: 17, fill: '#fff' })}${t(443, 116, 'USB', { size: 17, fill: '#fff' })}${t(284, 112, 'LAN', { size: 17, fill: '#fff' })}${t(135, 116, 'DK', { size: 19, fill: '#5cf0ac' })}
    ${wire('M580 194V300', MUTED)}${wire('M443 192V300', BLUE)}${wire('M284 198V300', ORANGE)}${wire('M135 192V300', GREEN)}
    ${pill(580, 322, 'الكهرباء', { color: MUTED, w: 116 })}${pill(443, 322, 'الحاسوب', { color: BLUE, w: 122 })}${pill(284, 322, 'الراوتر', { color: ORANGE, w: 122 })}${pill(135, 322, 'درج النقد', { w: 136 })}
    ${r(40, 364, 640, 46, SOFT, 14)}${t(360, 394, 'منفذ الدرج DK أضيق من منفذ الشبكة LAN. لا تبدّل بينهما.', { size: 21, fill: '#085134' })}`],

  // اتجاه الورق
  'hw-paper': [400, `
    ${panel(376, 20, 324, 360, GREEN)}${panel(20, 20, 324, 360, RED)}${yes(538, 60)}${no(182, 60)}
    ${[[376, 1], [20, 0]].map(([x, ok]) => g(x, 0, `
      ${r(52, 210, 220, 110, BODY, 16)}${r(76, 196, 172, 26, '#141d1a', 8)}
      ${ok ? `<path d="M162 236Q80 238 74 150V108" fill="none" stroke="#fff" stroke-width="13"/><path d="M162 236Q80 238 74 150V108" fill="none" stroke="${EDGE}" stroke-width="2"/>` : ''}
      ${c(170, 178, 56, '#fff', `stroke="${EDGE}" stroke-width="3"`)}${c(170, 178, 40, 'none', `stroke="${EDGE}" stroke-width="2"`)}${c(170, 178, 17, '#d9b48a', 'stroke="#a2764a" stroke-width="3"')}
      ${ok ? '' : `<path d="M170 122H112Q78 122 74 150V108" fill="none" stroke="#fff" stroke-width="13" stroke-linejoin="round"/><path d="M170 122H112Q78 122 74 108" fill="none" stroke="${EDGE}" stroke-width="2"/>`}
      ${r(52, 246, 220, 74, BODY, 14)}${t(162, 356, ok ? 'الورق يخرج من أسفل الرول' : 'من أعلى الرول: تخرج الورقة بيضاء', { size: 20, fill: ok ? GREEN : RED })}`)).join('')}`],

  // الدرج: السلك من الطابعة لا من الحاسوب
  'hw-drawer': [430, `
    ${g(498, 60, till(saleUi), 0.9)}${g(296, 130, printer(62))}${g(40, 280, drawer())}
    ${wire('M497 176H436', BLUE)}${wire('M466 180V240', BLUE, 3)}${wire('M296 190H165V276', GREEN)}
    ${pill(466, 262, 'USB أو شبكة', { color: BLUE, w: 146 })}${pill(130, 176, 'سلك الدرج في DK', { w: 188 })}
    ${arrow(345, 330, 304, 318, ORANGE)}${t(505, 322, 'القفل على وضع العمل', { size: 21, fill: ORANGE })}${t(505, 352, 'لا يفتح؟ أدر المفتاح إلى وضع آخر وجرّب', { size: 18, fill: MUTED, bold: false })}
    ${r(40, 376, 640, 40, SOFT, 14)}${t(360, 403, 'بيع نقدي ← الطابعة ترسل الأمر ← الدرج يفتح', { size: 21, fill: '#085134' })}`],

  // القارئ: ثلاثة أنواع، كلها تكتب كلوحة مفاتيح
  'hw-scanner': [430, `
    ${[[484, 'بسلك USB', 1], [252, 'لاسلكي بقطعة', 2], [20, 'بلوتوث', 3]].map(([x, n, i]) => `${panel(x, 20, 216, 330)}${badge(x + 184, 54, i)}${t(x + 90, 61, n, { size: 21 })}`).join('')}
    ${g(566, 96, scanner, 0.95)}${wire('M620 208Q622 300 570 292', BODY, 6)}${g(520, 281, usbPlug())}
    ${g(326, 96, scanner, 0.95)}${g(322, 270, usbPlug(MID), 1.3)}${[16, 28, 40].map((a) => `<path d="M${352 - a * 0.7} ${258 - a * 0.2}Q352 ${236 - a} ${352 + a * 0.7} ${258 - a * 0.2}" fill="none" stroke="${GREEN}" stroke-width="4" stroke-linecap="round"/>`).join('')}
    ${g(112, 96, scanner, 0.95)}${g(50, 180, phone(phoneUi), 0.86)}${bt(170, 266)}
    ${r(20, 370, 680, 44, SOFT, 14)}${t(360, 399, 'لا تعريف ولا إعداد: يكتب الباركود كأنه لوحة مفاتيح', { size: 21, fill: '#085134' })}`],

  // نسخ أم توسيع: ماذا يرى الزبون
  'hw-screens': [560, `
    ${panel(20, 20, 680, 252, RED)}${no(660, 58)}${t(626, 66, 'نسخ (Duplicate): الزبون يرى الديون', { size: 22, fill: RED, anchor: 'start' })}
    ${panel(20, 290, 680, 252, GREEN)}${yes(660, 328)}${t(626, 336, 'توسيع (Extend): الزبون يرى فاتورته فقط', { size: 22, fill: GREEN, anchor: 'start' })}
    ${[[0, DEBTS, 1], [270, GOODS, 0]].map(([y, rows, bad]) => `
      ${g(420, 84 + y, till(`${who('شاشة البائع')}${lines(220, DEBTS)}`), 0.94)}
      ${g(80, 84 + y, till(bad ? `${who('شاشة الزبون')}${lines(220, rows, true)}` : `${who('شاشة الزبون')}${lines(220, rows)}${t(110, 134, 'المجموع 19.60', { size: 19, fill: GREEN })}`), 0.94)}`).join('')}
    ${[166, 436].map((y) => `${arrow(396, y, 320, y, MUTED)}`).join('')}`],

  // الميزان: بسلك، أو بملصق
  'hw-scale': [560, `
    ${panel(20, 20, 680, 252)}${badge(664, 56, 1)}${t(634, 64, 'ميزان بسلك: الوزن يدخل الفاتورة وحده', { size: 22, anchor: 'start' })}
    ${g(480, 148, scale('1.35'))}${g(480, 164, veg)}${wire('M476 216H400', GREEN)}${r(330, 200, 72, 32, BODY, 6)}${t(366, 222, 'RS232', { size: 16, fill: '#fff' })}${wire('M328 216H262', GREEN)}
    ${t(366, 190, 'محوّل إلى USB', { size: 17, fill: MUTED, bold: false })}
    ${g(48, 84, till(`${r(7, 7, 206, 24, GREEN, 5)}${t(110, 66, 'بندورة', { size: 20 })}${t(110, 104, '1.35 كغ', { size: 30, fill: GREEN })}`), 0.94)}
    ${panel(20, 290, 680, 252)}${badge(664, 326, 2)}${t(634, 334, 'ميزان يطبع ملصقًا: امسحه في البيع', { size: 22, anchor: 'start' })}
    ${g(500, 418, scale('1.35'), 0.94)}${g(500, 434, veg, 0.94)}${arrow(484, 470, 432, 470)}
    ${g(282, 410, `${r(0, 0, 138, 100, '#fff', 8, `stroke="${INK}" stroke-width="2.5"`)}${t(69, 26, 'بندورة 1.35 كغ', { size: 17 })}${bars(14, 36, 110, 38)}${t(69, 93, '2000152013500', { size: 14 })}`)}
    ${g(150, 414, `<g transform="scale(-1 1)">${beam(96)}</g>`)}${g(48, 414, `<g transform="translate(104 0) scale(-1 1)">${scanner}</g>`)}`],

  // الملصق: قسه قبل أن تختار مقاسه
  'hw-label': [430, `
    ${g(480, 110, labelPrinter, 1.2)}${t(576, 310, 'طابعة ملصقات', { size: 21 })}${t(576, 338, 'ورقها ملصقات متقطعة', { size: 18, fill: MUTED, bold: false })}
    ${r(96, 24, 224, 330, '#f6efe2', 6, 'stroke="#d9c7a5" stroke-width="2"')}${g(112, 40, label(192, 138))}${g(112, 200, label(192, 138))}
    ${wire('M112 366H304', BLUE, 4)}${pill(208, 392, 'العرض 40 ملم', { color: BLUE, w: 160 })}
    ${wire('M78 42V176', ORANGE, 4)}${g(48, 109, `<g transform="rotate(-90)">${t(0, 0, 'الارتفاع 30 ملم', { size: 20, fill: ORANGE })}</g>`)}
    ${arrow(400, 190, 330, 190, GREEN)}${pill(396, 156, 'الفراغ 2 ملم', { w: 140 })}`],

  // جهاز البنك مستقل عن التطبيق
  'hw-card': [330, `
    ${g(520, 60, `${r(0, 0, 120, 200, BODY, 18)}${r(14, 18, 92, 58, '#dff2e8', 8)}${t(60, 56, '19.60', { size: 24, fill: GREEN })}${Array.from({ length: 9 }, (_, i) => r(18 + (i % 3) * 30, 92 + Math.floor(i / 3) * 24, 24, 16, MID, 4)).join('')}${r(18, 168, 38, 16, RED, 4)}${r(64, 168, 38, 16, '#3aa76d', 4)}`)}
    ${g(424, 128, `${r(0, 0, 100, 64, BLUE, 8)}${r(0, 12, 100, 12, '#123f6b', 0)}${r(10, 40, 34, 10, '#cfe2f5', 3)}`)}
    ${arrow(400, 160, 322, 160)}${t(361, 140, 'وافق البنك', { size: 18, fill: MUTED })}
    ${g(70, 60, till(`${r(7, 7, 206, 24, GREEN, 5)}${t(110, 60, 'المطلوب 19.60', { size: 19 })}${r(16, 78, 90, 46, PALE, 8)}${t(61, 108, 'نقدًا', { size: 18 })}${r(114, 78, 90, 46, GREEN, 8)}${t(159, 108, 'فيزا', { size: 18, fill: '#fff' })}`))}
    ${badge(654, 60, 1)}${badge(54, 60, 2)}
    ${t(580, 300, 'مرّر البطاقة', { size: 21 })}${t(180, 300, 'اختر «فيزا» في التطبيق', { size: 21 })}`],

  // أجهزة أندرويد
  'hw-android': [430, `
    ${[[484, 'محمول بطابعة', 1], [252, 'بشاشتين', 2], [20, 'جوال وطابعة', 3]].map(([x, n, i]) => `${panel(x, 20, 216, 330)}${badge(x + 184, 54, i)}${t(x + 90, 61, n, { size: 21 })}`).join('')}
    ${g(546, 128, `${receipt(12, -34, 68, 44)}${phone(phoneUi)}${r(-6, -4, 104, 24, MID, 8)}`)}
    ${g(268, 120, till(saleUi), 0.56)}${g(384, 130, screen(76, 60, `${t(38, 28, 'المجموع', { size: 13, fill: MUTED })}${t(38, 48, '19.60', { size: 18, fill: GREEN })}`))}${g(312, 270, printer(36), 0.62)}
    ${g(42, 110, phone(phoneUi))}${bt(156, 170)}${g(144, 262, printer(40), 0.6)}
    ${r(20, 370, 680, 44, SOFT, 14)}${t(360, 399, 'نفس تطبيق أندرويد ونفس الحساب على كل جهاز', { size: 21, fill: '#085134' })}`],
};

const only = process.argv.slice(2);
const font = (w) => `@font-face{font-family:T;font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(resolve(root, `fonts/tajawal-arabic-${w}-normal.woff2`)).toString('base64')}) format("woff2");unicode-range:U+0600-06FF,U+200C-200E}`;
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: 600 }, deviceScaleFactor: 1.5 });
for (const [name, [h, body]] of Object.entries(ART)) {
  if (only.length && !only.includes(name)) continue;
  await page.setContent(`<style>${font(500)}${font(700)}body{margin:0}svg{display:block;font-family:T,Arial,sans-serif}</style><svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}">${r(0, 0, W, h, '#eff5f2', 0)}${body}</svg>`);
  await page.evaluate(() => document.fonts.ready);
  const png = await page.locator('svg').screenshot({ type: 'png' });
  const b64 = await page.evaluate(async (data) => {
    const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode();
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    cv.getContext('2d').drawImage(img, 0, 0);
    return cv.toDataURL('image/webp', 0.82).split(',')[1];
  }, png.toString('base64'));
  writeFileSync(resolve(root, `guide/${name}.webp`), Buffer.from(b64, 'base64'));
  console.log('art', name, Math.round(b64.length * 0.75 / 1024), 'KB');
}
await browser.close();
