// أجهزة الكاشير (نقي): أوامر الدرج وطابعات الملصقات وشاشة الأرقام، وقراءة ما يرسله الميزان، وعناوين الطابعات.
// لا اتصال هنا: core/devices.js يرسل البايتات (ويندوز، شبكة، بلوتوث، USB، منفذ COM).

/**
 * فتح الدرج: ESC p m t1 t2 — نبضة 50 ملث على السلكين (m=0 ثم m=1): الأدراج تختلف في أيهما تستعمل، والآخر بلا أثر.
 * الدرج موصول بالطابعة (منفذ DK)، أو بمحوّل USB/COM يفتحه عند وصول أي بايت.
 */
export const DRAWER_KICK = Object.freeze([0x1b, 0x70, 0x00, 0x19, 0xfa, 0x1b, 0x70, 0x01, 0x19, 0xfa]);

/** أمر الفتح لهذه الوجهة. طابعة Sunmi المدمجة (InnerPrinter) تفتح درجها بـ DLE DC4 لا بـ ESC p. */
export function drawerKick(target) {
  return /inner\s*printer/i.test(target?.name || '') ? joinBytes([0x10, 0x14, 0, 0, 0], DRAWER_KICK) : Uint8Array.from(DRAWER_KICK);
}

// ---------- عنوان طابعة الشبكة ----------
export const NET_PORT = 9100;

/** «192.168.1.50» أو «192.168.1.50:9100» ← { host, port }، أو null. يقبل الأرقام العربية. */
export function parseHost(text) {
  const t = String(text || '').trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?$/.exec(t);
  if (!m) return null;
  const port = m[5] ? Number(m[5]) : NET_PORT;
  if (m.slice(1, 5).some((x) => Number(x) > 255) || port < 1 || port > 65535) return null;
  return { host: m.slice(1, 5).map(Number).join('.'), port };
}

/** اسم الوجهة كما يراه صاحب المحل. target: { kind: 'win'|'net'|'bt'|'usb'|'com', … } */
export function targetName(t) {
  if (!t) return '';
  if (t.kind === 'net') return t.port && t.port !== NET_PORT ? `${t.host}:${t.port}` : t.host;
  if (t.kind === 'com') return t.path;
  return t.name || t.address || '';
}

/** الوجهتان جهاز واحد؟ (الدرج والفاتورة على الطابعة نفسها يُرسلان معًا في اتصال واحد) */
export function sameTarget(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  const id = (t) => (t.kind === 'net' ? `${t.host}:${t.port || NET_PORT}` : t.kind === 'bt' ? t.address : t.kind === 'usb' ? `${t.vendorId}:${t.productId}` : t.kind === 'com' ? t.path : t.name);
  return id(a) === id(b);
}

/** يضمّ مصفوفات بايتات في واحدة. */
export function joinBytes(...parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

// ---------- طابعة الملصقات ----------
/** نقاط الملم على رأس 203 dpi (الأشهر). */
export const DOTS_PER_MM = 8;
export const LABEL_SIZES = Object.freeze([
  { id: '40x30', w: 40, h: 30 }, { id: '50x30', w: 50, h: 30 }, { id: '58x40', w: 58, h: 40 },
  { id: '40x25', w: 40, h: 25 }, { id: '40x20', w: 40, h: 20 }, { id: '30x20', w: 30, h: 20 },
]);
export const LABEL_LANGS = Object.freeze([
  { id: 'tspl', name: 'Xprinter, TSC, Gprinter…', hint: 'أغلب طابعات الملصقات (لغة TSPL)' },
  { id: 'zpl', name: 'Zebra', hint: 'لغة ZPL' },
]);

/**
 * ملصق واحد بلغة TSPL. mono: { bytesPerRow, height, bits } (1 = أسود، من domain/printer.js). في TSPL البت 0 هو الأسود.
 */
export function tsplLabel(mono, { w, h, gap = 2, copies = 1 }) {
  const inv = mono.bits.map((b) => b ^ 0xff);
  return joinBytes(
    ascii(`\r\nSIZE ${w} mm,${h} mm\r\nGAP ${gap} mm,0 mm\r\nDIRECTION 1\r\nCLS\r\nBITMAP 0,0,${mono.bytesPerRow},${mono.height},0,`),
    inv, ascii(`\r\nPRINT 1,${copies}\r\n`));
}

/** ملصق واحد بلغة ZPL (Zebra): الصورة سداسية عشرية في ^GFA. */
export function zplLabel(mono, { w, h, copies = 1 }) {
  const total = mono.bytesPerRow * mono.height;
  let hex = '';
  for (const b of mono.bits) hex += (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
  return ascii(`^XA^PW${w * DOTS_PER_MM}^LL${h * DOTS_PER_MM}^FO0,0^GFA,${total},${total},${mono.bytesPerRow},${hex}^FS^PQ${copies}^XZ\r\n`);
}

// ---------- شاشة الأرقام الصغيرة للزبون (عمود) ----------
export const POLE_TYPES = Object.freeze([
  { id: 'vfd', name: 'سطران (حروف وأرقام)' },
  { id: 'led', name: 'أرقام فقط' },
]);
const money2 = (minor, digits) => (minor / 10 ** digits).toFixed(digits);

/**
 * ما تعرضه شاشة العمود. state: { price?, total?, change? } بأصغر وحدة للعملة. لا عربية فيها (جداول حروفها تختلف).
 * vfd: سطران × 20 حرفًا (CD5220 / ESC-POS). led: أرقام فقط (ESC Q A … CR)، و ESC s يضيء «السعر/المجموع/الباقي».
 */
export function poleBytes(type, state, digits = 2) {
  const idle = state.total === undefined || state.total === null;
  if (type === 'led') {
    const [mode, v] = idle ? [0, 0] : state.change > 0 ? [4, state.change] : state.price !== undefined && state.price !== null ? [1, state.price] : [2, state.total];
    return joinBytes([0x1b, 0x73, 0x30 + mode], [0x1b, 0x51, 0x41], ascii(money2(v, digits).slice(0, 9)), [0x0d]);
  }
  const line = (label, v) => { const n = money2(v, digits); return (label.slice(0, Math.max(0, 19 - n.length)).padEnd(20 - n.length) + n).slice(-20); };
  const rows = idle ? [' '.repeat(20), ' '.repeat(20)]
    : state.change > 0 ? [line('TOTAL', state.total), line('CHANGE', state.change)]
      : [state.price !== undefined && state.price !== null ? line(state.qty ? `${state.qty} x` : 'PRICE', state.price) : ' '.repeat(20), line('TOTAL', state.total)];
  return joinBytes([0x1b, 0x40, 0x0c], ascii(rows[0] + rows[1]));
}

// ---------- الميزان الموصول بسلك (COM / USB) ----------
export const SCALE_BAUDS = Object.freeze([9600, 4800, 2400, 19200, 1200]);
/** ما يُرسل للميزان ليردّ بالوزن. '' = يرسل وحده طوال الوقت. */
export const SCALE_POLLS = Object.freeze(['', 'W\r', '\x05', '$', 'S\r\n', 'P\r\n']);

/**
 * يقرأ آخر وزن في نص الميزان: { grams, stable } أو null. stable: true/false كما يقول الميزان، أو null إن لم يقل.
 * يفهم الأشكال الشائعة: «ST,GS,+  1.234kg» و«S S 1.234 kg» و«1.234» و«   850 g»، وإطار Yaohua ‏(STX + ستة أرقام + خانات).
 */
export function parseScaleText(text) {
  const t = String(text || '');
  const frames = [...t.matchAll(/\x02([+-])(\d{6})([0-4])[0-9A-F]{2}\x03/g)];
  if (frames.length) {
    const [, sign, digits, dec] = frames[frames.length - 1];
    return { grams: Math.round((sign === '-' ? -1 : 1) * Number(digits) * 1000 / 10 ** Number(dec)), stable: null };
  }
  // السطر الأخير قد يكون ناقصًا (وصل نصفه): نأخذ الأسطر المكتملة، وإلا النص كله
  const parts = t.split(/[\r\n\x02\x03]+/);
  const whole = (/[\r\n\x03]\s*$/.test(t) ? parts : parts.slice(0, -1)).filter((x) => /\d/.test(x));
  for (const line of (whole.length ? whole : parts).slice().reverse()) {
    const hits = [...line.matchAll(/([+-]?)\s*(\d+(?:\.\d+)?)\s*(kg|g|lb)?(?![\w.])/gi)].filter((m) => m[3] || m[2].includes('.'));
    if (!hits.length) continue;
    const m = hits.find((x) => x[3]) || hits[hits.length - 1];
    const u = (m[3] || 'kg').toLowerCase();
    const v = Number(m[2]) * (u === 'kg' ? 1000 : u === 'lb' ? 453.59237 : 1) * (m[1] === '-' ? -1 : 1);
    return { grams: Math.round(v), stable: /(^|[^A-Z])(ST|S S)([^A-Z]|$)/i.test(line) ? true : /(^|[^A-Z])(US|S D|SD)([^A-Z]|$)/i.test(line) ? false : null };
  }
  return null;
}

/** وزن الميزان ← كمية بوحدة الصنف (بالألف): كيلو، أوقية (250 غ)، غرام. null لما لا يوزن. */
export function gramsToQty(grams, unit) {
  return unit && unit.grams && grams > 0 ? Math.round(grams * 1000 / unit.grams) : null;
}

/**
 * يستقر الوزن؟ يأخذ القراءات واحدة بعد أخرى، ويرجع true حين يقول الميزان «ثابت»، أو تتكرر القراءة نفسها ثلاث مرات.
 */
export function createSettle(times = 3) {
  let last = null;
  let n = 0;
  return (r) => {
    if (!r) { last = null; n = 0; return false; }
    n = r.grams === last ? n + 1 : 1;
    last = r.grams;
    return r.stable === true || (r.stable === null && n >= times);
  };
}

// ---------- فحص قارئ الباركود ----------
/** keys: [{ key, t }] ما كتبه القارئ. يقول هل ضبطه سليم، وما الذي يُصلَح. */
export function scannerVerdict(keys) {
  const chars = keys.filter((k) => k.key.length === 1);
  if (chars.length < 3) return { ok: false, code: '', text: 'لم يصل باركود. تأكد أن القارئ موصول وصفّر عند المسح.' };
  const code = chars.map((k) => k.key).join('');
  const gap = (chars[chars.length - 1].t - chars[0].t) / (chars.length - 1);
  if (gap > 60) return { ok: false, code, text: 'هذه كتابة بطيئة. امسح بالقارئ لا بلوحة المفاتيح. إن كان مسحًا فقلّل تأخير القارئ (Inter-character delay) من دفتره.' };
  if (/[\u0600-\u065f\u066a-\u06ff]/.test(code)) return { ok: false, code, text: 'وصلت حروف عربية: لغة لوحة المفاتيح عربية والباركود فيه حروف إنجليزية. بدّل اللغة إلى English (‏Alt + Shift).' };
  if (!keys.some((k) => k.key === 'Enter')) return { ok: false, code, text: 'القارئ لا يرسل Enter بعد الباركود. امسح من دفتره رمز «Add Enter / CR suffix».' };
  return { ok: true, code, text: 'القارئ يعمل ✓ مضبوط كما يجب.' };
}
