// الاتصال بأجهزة الكاشير على هذا الجهاز: يرسل بايتات جاهزة إلى وجهة (طابعة، درج، شاشة أرقام)، ويقرأ الميزان الموصول.
// الوجهة target: { kind: 'win', name } طابعة ويندوز · { kind: 'net', host, port } طابعة شبكة · { kind: 'com', path, baud } منفذ COM
//                { kind: 'bt', address, name } بلوتوث أندرويد · { kind: 'usb', vendorId, productId, name } سلك USB في أندرويد.
// ويندوز: برنامج الحاسوب (desktop/*.js عبر window.cashierDesktop). أندرويد: ThermalPrinterPlugin. المتصفح: لا شيء من هذا.
import { app } from './app.js';
import { targetName, parseScaleText } from '../domain/devices.js';
import { toBase64 } from '../domain/printer.js';

const desk = () => (globalThis.cashierDesktop?.send ? globalThis.cashierDesktop : null);
const plugin = () => (globalThis.Capacitor?.isNativePlatform?.() ? globalThis.Capacitor.Plugins.ThermalPrinter || null : null);

const err = (code, text) => Object.assign(new Error(text), { code });

function friendly(code, target) {
  const c = String(code || '');
  const name = targetName(target);
  if (c === 'NO_PRINTER') return err(c, `الطابعة «${name}» لم تعد في ويندوز — اخترها من جديد من الإعدادات`);
  if (c === 'BT_OFF') return err(c, 'شغّل البلوتوث في الجهاز ثم حاول');
  if (c === 'NO_BT') return err(c, 'هذا الجهاز بلا بلوتوث');
  if (c === 'PERMISSION' || /permission/i.test(c)) return err('PERMISSION', target?.kind === 'usb' ? 'اسمح للتطبيق باستعمال طابعة USB حين يسألك الجهاز' : 'اسمح للتطبيق بالاتصال بأجهزة بلوتوث القريبة');
  if (c === 'NO_USB') return err(c, 'لم نجد الطابعة على سلك USB — تأكد من السلك وأنها مشغّلة');
  if (c === 'NOT_LOCAL') return err(c, 'هذا العنوان ليس على شبكة المحل');
  if (target?.kind === 'com' && !name) return err(c, `تعذّر عرض المنافذ (${c})`);
  if (target?.kind === 'com') return err(c, /ACCESS|denied|lock/i.test(c) ? `المنفذ ${name} يستعمله برنامج آخر — أغلقه ثم حاول` : `لم نصل إلى المنفذ ${name} — تأكد من السلك (${c})`);
  if (target?.kind === 'net') return err(c, `لم نصل إلى الطابعة ${name} — تأكد أنها مشغّلة وعلى نفس الشبكة`);
  if (target?.kind === 'win') return err(c, `لم تستلم الطابعة «${name}» الأمر — تأكد أنها مشغّلة وموصولة (${c})`);
  return err(c || 'PRINT_FAILED', 'لم نصل إلى الطابعة — تأكد أنها مشغّلة وقريبة');
}

// كل جهاز طلب واحد في الوقت نفسه: اتصالان معًا ببلوتوث أو USB يُسقطان بعضهما
const queues = new Map();
function inTurn(target, work) {
  const id = `${target.kind}:${targetName(target)}:${target.address || target.productId || ''}`;
  const r = (queues.get(id) || Promise.resolve()).then(work);
  queues.set(id, r.catch(() => {}));
  return r;
}

export const devices = {
  get platform() { return desk() && app.info.os === 'win32' ? 'windows' : desk() ? 'desktop' : plugin() ? 'android' : 'web'; },
  /** الوصلات التي يستطيعها هذا الجهاز. */
  get kinds() {
    if (desk()) return devices.platform === 'windows' ? ['win', 'net', 'com'] : ['net', 'com'];
    if (plugin()) return ['bt', ...(plugin().usbList ? ['usb', 'net'] : [])];
    return [];
  },
  can(target) { return !!target && devices.kinds.includes(target.kind); },

  /** يرسل بايتات. pace: { rate, lead } لبلوتوث. يرمي خطأ مفهومًا. */
  async send(target, bytes, pace = {}) {
    if (!devices.can(target)) throw err('NO_TARGET', 'اختر الجهاز من الإعدادات أولًا');
    const data = toBase64(bytes);
    return inTurn(target, async () => {
      if (desk()) {
        const r = await desk().send(target, data);
        if (!r.ok) throw friendly(r.code, target);
        return;
      }
      const p = plugin();
      try {
        if (target.kind === 'bt') await p.print({ address: target.address, data, ...pace });
        else if (target.kind === 'usb') await p.usbPrint({ vendorId: target.vendorId, productId: target.productId, data });
        else await p.netPrint({ host: target.host, port: target.port || 9100, data });
      } catch (e) { throw friendly(e?.code || e?.message, target); }
    });
  },

  /** الأجهزة الموجودة من نوع: [{ label, sub?, target }]. يرمي خطأ مفهومًا. */
  async list(kind) {
    try {
      if (kind === 'win') return (await desk().printers()).map((p) => ({ label: p.label, target: { kind, name: p.name } }));
      if (kind === 'com') {
        const r = await desk().ports();
        if (!r.ok) throw Object.assign(new Error(r.code), { code: r.code });
        return r.value.map((p) => ({ label: p.label, target: { kind, path: p.path, baud: 9600 } }));
      }
      if (kind === 'net') {
        const hosts = desk() ? await desk().scanNet().then((r) => (r.ok ? r.value : [])) : (await plugin().netScan()).hosts || [];
        return hosts.map((host) => ({ label: 'طابعة على الشبكة', sub: host, target: { kind, host, port: 9100 } }));
      }
      if (kind === 'bt') return ((await plugin().list()).devices || []).map((d) => ({ label: d.name, sub: d.address, target: { kind, address: d.address, name: d.name } }));
      if (kind === 'usb') return ((await plugin().usbList()).devices || []).map((d) => ({ label: d.name, target: { kind, vendorId: d.vendorId, productId: d.productId, name: d.name } }));
    } catch (e) { throw friendly(e?.code || e?.message, { kind }); }
    return [];
  },

  /** أول أمر على ويندوز يأخذ ثواني: نجهّزه عند فتح شاشة البيع. */
  async warm(...targets) { if (desk() && targets.some((t) => t?.kind === 'win')) await desk().warm(); },

  /** إعداد جهاز لهذا الجهاز وحده: 'scale' | 'pole' | 'display' | 'labels' */
  async settings(name) { return ((await app.meta.get('devices')) || {})[name] || {}; },
  async save(name, patch) {
    const all = (await app.meta.get('devices')) || {};
    await app.meta.set('devices', { ...all, [name]: { ...all[name], ...patch } });
  },
};

// ---------- الميزان الموصول ----------
let live = null; // قراءة واحدة في الوقت نفسه: المنفذ لا يفتحه اثنان
export const liveScale = {
  get supported() { return !!desk()?.scaleStart; },
  async ready() { const s = await devices.settings('scale'); return liveScale.supported && !!s.on && !!s.path; },
  /**
   * يبدأ القراءة: onReading({ grams, stable } | null). يرجع دالة الإيقاف. يرمي خطأ مفهومًا إن لم يُفتح المنفذ.
   * settings: لتجربة ضبط قبل حفظه.
   */
  async start(onReading, settings = null, onRaw = null) {
    const s = settings || await devices.settings('scale');
    const me = {};
    live = me;
    let buf = '';
    const r = await desk().scaleStart({ path: s.path, baud: s.baud || 9600, poll: s.poll || '' }, (text) => {
      if (live !== me) return;
      if (onRaw) onRaw(text);
      buf = (buf + text).slice(-200);
      const v = parseScaleText(buf);
      if (v) onReading(v);
    }, () => { if (live === me) onReading(null); });
    if (!r.ok) { if (live === me) live = null; throw friendly(r.code, { kind: 'com', path: s.path }); }
    return () => { if (live === me) { live = null; desk().scaleStop(); } };
  },
};
