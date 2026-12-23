// شاشة الزبون: ما يشتريه والمجموع والباقي — ولا شيء عن زبون آخر (لا أسماء ولا ديون ولا أرباح: domain/display.js).
//  - شاشة ثانية: برنامج ويندوز (نافذة على الشاشة الأخرى)، أندرويد بشاشتين (CustomerDisplayPlugin)، المتصفح (نافذة تُسحب إليها)
//  - شاشة أرقام صغيرة على منفذ COM (ويندوز)
// الشاشات تستدعي customerDisplay.show(...) عند كل تغيير؛ إن لم تكن هناك شاشة لا يحدث شيء.
import { app } from './app.js';
import { devices } from './devices.js';
import { displayState } from '../domain/display.js';
import { poleBytes } from '../domain/devices.js';
import { CURRENCIES } from '../domain/currency.js';

const desk = () => (globalThis.cashierDesktop?.displayShow ? globalThis.cashierDesktop : null);
const plugin = () => (globalThis.Capacitor?.isNativePlatform?.() ? globalThis.Capacitor.Plugins.CustomerDisplay || null : null);

let on = false;        // الشاشة الثانية ظاهرة
let pole = null;       // { path, baud, type } أو null
let popup = null;      // نافذة المتصفح
let last = { kind: 'idle' };
let shop = null;       // { name, logo }
let channel = null;
let poleBusy = false;
let poleNext = null;

async function shopInfo() {
  let logo = null;
  try {
    const url = await app.media.logoUrl();
    // نسخة داخل الرسالة: عنوان blob لا يُفتح من نافذة أخرى
    if (url) logo = await fetch(url).then((r) => r.blob()).then((b) => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsDataURL(b); }));
  } catch { /* بلا شعار */ }
  shop = { name: app.shop?.name || '', logo };
}

function push() {
  if (!on || !shop) return;
  const msg = displayState(last, { shop, currency: app.shop?.base_currency || 'ILS' });
  if (plugin()) plugin().update({ state: JSON.stringify(msg) }).catch(() => {});
  else channel?.postMessage(msg);
}

// شاشة الأرقام بطيئة (9600): نرسل آخر حالة فقط ولا نراكم ما قبلها
async function pushPole() {
  if (!pole) return;
  poleNext = last;
  if (poleBusy) return;
  poleBusy = true;
  try {
    while (poleNext && pole) {
      const s = poleNext;
      poleNext = null;
      const digits = CURRENCIES[app.shop?.base_currency || 'ILS'].minor;
      const l = s.lines?.length ? s.lines[s.lines.length - 1] : null;
      await devices.send({ kind: 'com', path: pole.path, baud: pole.baud || 9600 }, poleBytes(pole.type, s.kind === 'idle' ? {} : { price: s.kind === 'cart' && l ? l.total : null, total: s.total, change: s.change || 0 }, digits));
    }
  } catch (e) { console.warn('pole display', e.message); } finally { poleBusy = false; }
}

export const customerDisplay = {
  /** كيف تُعرض شاشة ثانية على هذا الجهاز: 'screen' نافذة على شاشة أخرى، 'popup' نافذة تُسحب، null لا يستطيع. */
  get mode() { return desk() || plugin() ? 'screen' : globalThis.matchMedia?.('(min-width: 900px)').matches ? 'popup' : null; },
  get on() { return on; },
  /** عدد الشاشات الموصولة (1 = لا ثانية، أو أن الثانية نسخة من الأولى). */
  async screens() {
    if (desk()) return (await desk().displayInfo()).count;
    if (plugin()) return (await plugin().info()).count;
    return null;
  },
  /** يفتحها. يرجع false إن لم توجد شاشة ثانية. */
  async open() {
    if (!channel && typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel('cashier-display');
      channel.onmessage = (e) => { if (e.data === 'hello') push(); }; // الشاشة فُتحت الآن وتطلب ما يُعرض
    }
    await shopInfo();
    on = true;
    let shown = true;
    if (desk()) shown = await desk().displayShow();
    else if (plugin()) shown = (await plugin().show()).shown;
    else { popup = globalThis.open('display.html', 'cashier-display', 'width=900,height=600'); shown = !!popup; }
    push();
    return shown;
  },
  async close() {
    on = false;
    if (desk()) await desk().displayHide();
    else if (plugin()) await plugin().hide();
    else { popup?.close(); popup = null; }
  },
  /** يفصل الشاشتين في ويندوز (بدل أن تعرضا الشيء نفسه). يرمي خطأ مفهومًا. */
  get canExtend() { return devices.platform === 'windows'; },
  async extend() {
    const r = await desk().displayExtend();
    if (!r.ok || r.value < 2) throw new Error('لم يفصل ويندوز الشاشتين. اضغط Windows مع P واختر «توسيع» (Extend)، وتأكد من سلك الشاشة الثانية');
  },
  /** بعد الفصل قد يذهب اللمس إلى الشاشة الأخرى: يفتح أداة ويندوز التي تسأل أي شاشة هي شاشة اللمس، وينتظر إغلاقها. */
  get canFixTouch() { return devices.platform === 'windows' && !!desk()?.displayTouch; },
  async fixTouch() {
    const r = await desk().displayTouch();
    if (!r.ok) throw new Error({
      DENIED: 'لم يُفتح ضبط اللمس. اضغط الزر ثانية، وإن سألك ويندوز فاختر «نعم»',
      NOT_ASKED: 'ويندوز لم يجد شاشة لمس. تأكد من سلك USB للشاشة، أو أعد تشغيل الجهاز وجرّب ثانية',
    }[r.code] || 'أداة ضبط اللمس غير موجودة في ويندوز هذا الجهاز');
  },
  async setPole(p) { pole = p && p.on && p.path && devices.kinds.includes('com') ? p : null; await pushPole(); },
  async testPole(p) { await devices.send({ kind: 'com', path: p.path, baud: p.baud || 9600 }, poleBytes(p.type || 'vfd', { price: 1250, total: 12350 })); },

  /** عند بدء التطبيق: ما شُغّل على هذا الجهاز. النافذة المنبثقة في المتصفح تحتاج ضغطة فلا تُفتح وحدها. */
  async start() {
    const d = await devices.settings('display');
    if (d.on && customerDisplay.mode === 'screen') await customerDisplay.open();
    await customerDisplay.setPole(await devices.settings('pole'));
  },
  /** الشعار أو الاسم تغيّر. */
  async refresh() { if (on) { await shopInfo(); push(); } },

  /**
   * ما يراه الزبون الآن:
   *  { kind: 'idle' } · { kind: 'cart', lines, total, discount } · { kind: 'pay', total, due? } · { kind: 'qr', svg, amount, wallet, number }
   *  { kind: 'done', total, paid, change }
   */
  show(state) { last = state; push(); pushPole(); },
};
