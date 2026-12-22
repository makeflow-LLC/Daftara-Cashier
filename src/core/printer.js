// طابعة الفواتير ودرج النقد. الإعداد لكل جهاز (meta 'printer'):
//   { target, paper, auto, drawer, drawerTarget } — target وجهة من core/devices.js، أو { kind: 'dialog' } = نافذة الطباعة.
// drawerTarget فارغ = الدرج موصول بطابعة الفواتير نفسها (الأشهر: سلك في منفذ DK خلفها).
import { PAPER, toMono, trimBottom, escposRaster, printPace } from '../domain/printer.js';
import { drawerKick, joinBytes, sameTarget, targetName } from '../domain/devices.js';
import { loadInvoiceData, renderInvoiceCanvas } from '../features/invoices/render.js';
import { devices } from './devices.js';
import { app } from './app.js';

const DIALOG = Object.freeze({ kind: 'dialog' });
const direct = (t) => !!t && t.kind !== 'dialog';

export const printer = {
  async settings() {
    const s = (await app.meta.get('printer')) || {};
    // إعداد محفوظ قبل 1.46: طابعة بلوتوث بعنوانها، ودرج على طابعة ويندوز باسمها. الحاسوب والمتصفح: نافذة الطباعة كما كان
    const target = s.target || (s.address ? { kind: 'bt', address: s.address, name: s.name } : devices.platform === 'android' ? null : DIALOG);
    const drawerTarget = s.drawerTarget || (s.drawerPrinter ? { kind: 'win', name: s.drawerPrinter } : null);
    return { target, paper: PAPER[s.paper] ? s.paper : 58, auto: !!s.auto, drawer: !!s.drawer, drawerTarget };
  },
  async save(patch) { await app.meta.set('printer', { ...(await printer.settings()), ...patch }); },
  /** جاهزة للطباعة؟ (نافذة الطباعة جاهزة دائمًا) */
  async ready() { const { target } = await printer.settings(); return !!target && (!direct(target) || devices.can(target)); },

  // ---------- الدرج ----------
  /** هل يستطيع هذا الجهاز فتح درج النقد؟ (ليس من المتصفح) */
  get drawerSupported() { return devices.kinds.length > 0; },
  /** الجهاز الذي يفتح الدرج، أو null. */
  drawerOf(s) { return s.drawerTarget || (direct(s.target) ? s.target : null); },
  async drawerReady() { const s = await printer.settings(); return s.drawer && devices.can(printer.drawerOf(s)); },
  /** يجهّز الطابعة والدرج عند فتح شاشة البيع حتى لا يتأخرا مع أول زبون. */
  async warm() { const s = await printer.settings(); await devices.warm(s.target, s.drawer ? printer.drawerOf(s) : null); },
  /** يفتح الدرج. يرمي خطأ مفهومًا. */
  async openDrawer() {
    const t = printer.drawerOf(await printer.settings());
    if (!devices.can(t)) throw new Error('اختر الطابعة الموصول بها الدرج من الإعدادات أولًا');
    await devices.send(t, drawerKick(t));
  },

  // ---------- الطباعة ----------
  /**
   * kick: افتح الدرج أيضًا. على بلوتوث و USB والدرج على الطابعة نفسها: الأمران في اتصال واحد (الاتصال وحده ثوانٍ).
   * الدرج يُفتح حتى لو فشل رسم الفاتورة.
   */
  async printInvoice(invoiceId, { kick = false } = {}) {
    const s = await printer.settings();
    const joined = kick && ['bt', 'usb'].includes(s.target?.kind) && sameTarget(s.target, printer.drawerOf(s));
    const opened = kick && !joined ? printer.openDrawer() : null;
    if (opened) opened.catch(() => {});
    let canvas = null;
    try {
      const { model, logoUrl } = await loadInvoiceData(invoiceId);
      canvas = await renderInvoiceCanvas(model, logoUrl);
    } catch (e) { if (joined) await printer.openDrawer(); throw e; }
    await printCanvas(canvas, joined ? drawerKick(s.target) : null);
    if (opened) await opened;
  },
  /** يطبع أي نموذج بشكل الفاتورة (سند القبض مثلًا). */
  async printModel(model, logoUrl = null) { return printCanvas(await renderInvoiceCanvas(model, logoUrl)); },
  async test() {
    const { target } = await printer.settings();
    const c = document.createElement('canvas');
    c.width = 720; c.height = direct(target) ? 420 : 300;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 720, c.height);
    g.fillStyle = '#000'; g.textAlign = 'center'; g.direction = 'rtl';
    g.font = '700 46px system-ui, sans-serif'; g.fillText(app.shop?.name || 'دفترة كاشير', 360, 90);
    g.font = '400 34px system-ui, sans-serif'; g.fillText('تجربة الطابعة — الطباعة تعمل ✓', 360, 170);
    g.fillText(new Date().toLocaleString('en-GB'), 360, 240);
    if (direct(target)) {
      g.font = '400 28px system-ui, sans-serif'; g.fillText(targetName(target), 360, 300);
      // الإطار يصل حافتي الورق: إن قُصّ أو بقي بياض عريض فعرض الورق المختار خطأ
      g.lineWidth = 4; g.strokeRect(2, 330, 716, 70); g.fillText('هل يظهر الإطار كاملًا؟', 360, 375);
    }
    return printCanvas(c);
  },
};

/** يصغّر الصورة إلى عرض الورق بالنقاط ثم أبيض/أسود. */
export function canvasToMono(src, width, height, threshold = 170) {
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, width, height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, width, height);
  return toMono(g.getImageData(0, 0, width, height).data, width, height, threshold);
}

async function printCanvas(src, before = null) {
  const s = await printer.settings();
  if (!s.target) throw new Error('اختر الطابعة من الإعدادات أولًا');
  if (!direct(s.target)) return systemPrint(src.toDataURL('image/png'));
  const width = PAPER[s.paper];
  const mono = trimBottom(canvasToMono(src, width, Math.round(src.height * (width / src.width))));
  // printPace (بلوتوث): تُرسل بسرعة الطباعة ولا يُغلق الاتصال قبل أن تُطبع كلها (الفواتير الطويلة كانت تنقطع)
  return devices.send(s.target, before ? joinBytes(before, escposRaster(mono)) : escposRaster(mono), printPace(mono.bytesPerRow));
}

/**
 * الحاسوب والمتصفح: صور في إطار مخفي ثم نافذة الطباعة، كل صورة صفحة.
 * size: مقاس الورقة بالملم ({ w, h }) لطابعة الملصقات؛ بدونه مقاس الطابعة.
 */
export function systemPrint(images, size = null) {
  return new Promise((resolve) => {
    const urls = [images].flat();
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
    document.body.append(f);
    const d = f.contentDocument;
    d.open();
    d.write(`<!doctype html><html><head><meta charset="utf-8"><style>@page{margin:0${size ? `;size:${size.w}mm ${size.h}mm` : ''}}html,body{margin:0}img{width:100%;display:block}img+img{break-before:page}</style></head><body>${urls.map((u) => `<img src="${u}">`).join('')}</body></html>`);
    d.close();
    const imgs = [...d.querySelectorAll('img')];
    Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; })))).then(() => setTimeout(() => {
      try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => { f.remove(); resolve(); }, 1000); }
    }, 50));
  });
}
