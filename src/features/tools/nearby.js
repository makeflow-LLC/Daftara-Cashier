// «أجهزة معًا بلا إنترنت»: وصل جهازين للمحل بمسح رمزين، وحال الاتصال. الاتصال نفسه في core/nearby.js.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { openScanner } from '../../ui/scanner.js';
import { cameraStream } from '../../ui/detector.js';
import { loadQr, qrSvg } from '../../ui/qr.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';

const scanCode = (title) => new Promise((resolve) => { let got = null; openScanner({ title, qr: true, continuous: false, onCode: (c) => { got = c; }, onClose: () => resolve(got) }); });

/** المتصفح يكشف عنوان الجهاز على الشبكة لمن سُمح له بالكاميرا فقط، ونحتاجها للمسح على كل حال. */
async function cameraFirst() {
  if (globalThis.Capacitor?.isNativePlatform?.() || globalThis.cashierDesktop || !navigator.mediaDevices?.getUserMedia) return;
  try { (await cameraStream()).getTracks().forEach((t) => t.stop()); } catch { /* يمسح بقارئ أو يكتب */ }
}

export function renderNearby(el) {
  const body = h('div', { class: 'page' });
  el.append(header('أجهزة معًا بلا إنترنت', { back: true }), body);
  let step = null;           // null | 'host' | 'join'
  let code = '', busy = false, waiting = false, slow = null;

  const run = async (fn) => {
    if (busy) return;
    busy = true; paint();
    try { await fn(); } catch (e) { feedback.error(); toast(e.message || 'تعذّر الاتصال', { kind: 'error', ms: 6000 }); }
    finally { busy = false; paint(); }
  };
  const reset = () => { clearTimeout(slow); step = null; code = ''; waiting = false; };
  const start = () => run(async () => { await cameraFirst(); code = await app.nearby.host(); step = 'host'; });
  const joinIt = () => run(async () => {
    const c = await scanCode('امسح رمز الجهاز الأول');
    if (!c) return;
    code = await app.nearby.join(c); step = 'join';
  });
  const finish = () => run(async () => {
    const c = await scanCode('امسح رمز الجهاز الثاني');
    if (!c) return;
    await app.nearby.accept(c);
    waiting = true;
    clearTimeout(slow);
    slow = setTimeout(() => { if (!waiting || !el.isConnected) return; app.nearby.cancel(); reset(); paint(); feedback.error(); toast('لم يتصل الجهازان. تأكد أنهما على الشبكة نفسها ثم أعد المحاولة', { kind: 'error', ms: 7000 }); }, 25000);
  });

  function qrBox() {
    const box = h('div', { class: 'nearby-qr' });
    loadQr().then((make) => { box.innerHTML = qrSvg(make, code, 'رمز الاتصال'); }).catch(() => fill(box, 'تعذّر رسم الرمز'));
    return box;
  }
  const line = (n, text) => h('li', null, h('span', { class: 'nearby-n' }, num(String(n))), h('span', null, text));

  function paint() {
    const { links } = app.nearby.status;
    if (step === 'host') {
      fill(body, h('ol', { class: 'nearby-steps' }, line(1, 'على الجهاز الثاني افتح هذه الصفحة واضغط «امسح رمز الجهاز الأول».'), line(2, 'وجّه كاميرته إلى هذا الرمز، فيظهر عنده رمز.'), line(3, 'اضغط هنا «امسح رمزه» ووجّه الكاميرا إليه.')),
        qrBox(),
        waiting ? h('div', { class: 'remote-wait', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', null, 'جارٍ الاتصال…'))
          : button('امسح رمزه', { block: true, size: 'lg', icon: 'scan', onclick: finish }),
        button('إلغاء', { kind: 'text', block: true, onclick: () => { app.nearby.cancel(); reset(); paint(); } }));
      return;
    }
    if (step === 'join') {
      fill(body, h('p', { class: 'nearby-lead' }, 'اعرض هذا الرمز على كاميرا الجهاز الأول'), qrBox(),
        h('div', { class: 'remote-wait', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', null, 'ننتظر أن يمسحه الجهاز الأول')),
        button('إلغاء', { kind: 'text', block: true, onclick: () => { app.nearby.cancel(); reset(); paint(); } }));
      return;
    }
    const off = !app.nearby.supported();
    fill(body,
      links.length ? h('div', { class: 'balance-card clear' }, h('div', { class: 'hero-label' }, 'متصل الآن'), h('div', { class: 'hero-value' }, links.length === 1 ? 'جهاز واحد' : links.length === 2 ? 'جهازان' : `${links.length} أجهزة`),
        h('div', { class: 'hero-mini-label' }, 'ما يُحفظ على جهاز يصل إلى الآخر خلال لحظات')) : h('div', { class: 'nearby-top' }, icon('swap', 40), h('h2', null, 'انقطع الإنترنت وعندك صندوقان؟'),
        h('p', { class: 'muted' }, 'صِل الجهازين مباشرة، فيرى كل منهما بيع الآخر ومخزونه وديونه. يكفي أن يكونا على الراوتر نفسه ولو بلا إنترنت، أو أن يشغّل أحدهما نقطة اتصال ويتصل بها الثاني.')),
      links.length ? h('div', { class: 'list section' }, ...links.map((l) => h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('phone', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, l.name), h('span', { class: 'row-sub' }, 'وصل منه ', num(String(l.got)), ' · أُرسل إليه ', num(String(l.sent)))),
        button('افصل', { kind: 'outline', onclick: () => app.nearby.close(l.id) })))) : null,
      off ? h('p', { class: 'field-error' }, 'هذا الجهاز لا يدعم الاتصال المباشر. حدّث المتصفح أو «Android System WebView» من المتجر.') : [
        button(busy ? 'لحظة…' : links.length ? 'أضف جهازًا آخر' : 'ابدأ من هذا الجهاز', { block: true, size: 'lg', icon: 'plus', onclick: start }),
        button('امسح رمز الجهاز الأول', { kind: 'outline', block: true, size: 'lg', icon: 'scan', onclick: joinIt })],
      h('p', { class: 'muted small nearby-note' }, links.length ? 'أبقِ التطبيق مفتوحًا على الجهازين. إن انقطع الاتصال فأعد المسح، ولا يضيع شيء.' : 'لأجهزة المحل نفسه فقط. وحين يعود الإنترنت يُرفع كل شيء كالمعتاد.'));
  }
  paint();
  const offs = [
    bus.on('nearby', () => { if (!step) paint(); }),
    bus.on('nearby:open', () => { reset(); paint(); }),
    bus.on('nearby:closed', (e) => { if (!e.was && step) { reset(); paint(); } }),
  ];
  return () => { offs.forEach((f) => f()); clearTimeout(slow); if (step) app.nearby.cancel(); };
}

/** في كل الشاشات: اتصل، انقطع. */
export function watchNearby() {
  bus.on('nearby:open', (e) => { feedback.ok(); toast(`اتصل بـ${e.name}`, { kind: 'ok', ms: 4000 }); });
  bus.on('nearby:closed', (e) => {
    if (e.reason === 'user') { toast('فُصل الجهاز', { kind: 'info' }); return; }
    if (e.was) { feedback.error(); toast(`انقطع الاتصال بـ${e.name}. أعد المسح من «أجهزة معًا بلا إنترنت»`, { kind: 'error', ms: 7000 }); } else if (e.reason) { feedback.error(); toast(e.reason, { kind: 'error', ms: 7000 }); }
  });
}
