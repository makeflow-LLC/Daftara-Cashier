// الكلام بدل الكتابة (متصل: لا يقطع عند أول سكتة، بل حين تضغط الميكروفون ثانية أو تسكت طويلًا). على أندرويد: الاستماع داخل التطبيق نفسه (SpeechPlugin.java start) — الكلام يظهر مكتوبًا
// وأنت تتكلم، بلا نافذة فوق التطبيق — وإن لم يعمل على الجهاز نرجع لنافذة التعرّف على الكلام في النظام (listen).
// في المتصفح Web Speech (كروم) مع النص الحي. نسخة الحاسوب (Electron) لا تدعمه.
import { app } from './app.js';

const nativeSpeech = () => (globalThis.Capacitor?.isNativePlatform?.() ? globalThis.Capacitor.Plugins?.Speech || null : null);
const WebRec = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
const err = (code) => Object.assign(new Error(code), { code });

/** لهجة التعرّف من عملة المحل: «بندورة، قديش، شيكل» تُفهم أحسن بلهجة البلد. */
const LOCALES = { ILS: 'ar-PS', JOD: 'ar-JO', EGP: 'ar-EG', SAR: 'ar-SA', AED: 'ar-AE', IQD: 'ar-IQ', SYP: 'ar-SY', LBP: 'ar-LB', KWD: 'ar-KW', QAR: 'ar-QA', BHD: 'ar-BH', OMR: 'ar-OM', LYD: 'ar-LY', TND: 'ar-TN', DZD: 'ar-DZ', MAD: 'ar-MA', YER: 'ar-YE' };
export const speechLocale = (currency) => LOCALES[currency] || 'ar';

let can = null, live = false, liveBroken = false;
/** هل يمكن الإدخال بالصوت على هذا الجهاز؟ */
export async function canListen() {
  if (can !== null) return can;
  const n = nativeSpeech();
  if (n) {
    try { const r = await n.available(); live = !!r.live; can = !!r.available || live; } catch { can = false; }
    return can;
  }
  can = !!WebRec() && app.info?.flavor !== 'desktop';
  return can;
}
/** هل يظهر الكلام مكتوبًا أثناء النطق (استماع داخل التطبيق)؟ */
export const liveListening = () => (nativeSpeech() ? live && !liveBroken : !!WebRec());

let stopCurrent = null;
/** أنهِ الاستماع الجاري الآن وخذ ما سُمع (الضغطة الثانية على الميكروفون). */
export function stopListening() { if (stopCurrent) stopCurrent(); }

/** استماع داخل التطبيق على أندرويد. يرمي { code } — 'fallback' تعني: جرّب نافذة النظام. */
async function listenLive(n, { lang, onPartial, onState }) {
  // إذن الميكروفون أولًا (مرة واحدة): قد يتأخر المستخدم في الرد، فلا نحسبه من مهلة الخدمة
  try {
    const p = await n.checkPermissions();
    if (p?.mic !== 'granted') { const r = await n.requestPermissions({ permissions: ['mic'] }); if (r?.mic !== 'granted') throw err('denied'); }
  } catch (e) { if (e.code === 'denied') throw e; /* نسخة قديمة من الإضافة: start يطلب الإذن */ }
  const subs = [];
  let woke = false;
  const on = async (ev, fn) => { try { subs.push(await n.addListener(ev, fn)); } catch { /* بلا أحداث: نكمل */ } };
  await on('partial', (e) => { woke = true; onPartial(String(e?.text || '')); });
  await on('state', (e) => { woke = true; onState(e?.state || ''); });
  await on('level', (e) => { woke = true; onState('level', Number(e?.value) || 0); });
  stopCurrent = () => { n.stop().catch(() => {}); };
  // لم يصل أي حدث خلال ثوانٍ (خدمة لا ترد): ألغِ وارجع لنافذة النظام
  let dead = false;
  const guard = setTimeout(() => { if (!woke) { dead = true; n.cancel().catch(() => {}); } }, 8000);
  try {
    const r = await n.start({ lang, continuous: true });
    if (dead) throw err('fallback');
    return { text: String(r?.text || '').trim(), alternatives: Array.isArray(r?.alternatives) ? r.alternatives.map(String) : [] };
  } catch (e) {
    const code = e?.code || e?.message || '';
    if (code === 'denied' || code === 'network' || code === 'lang') throw err(code);
    throw err('fallback');
  } finally {
    clearTimeout(guard); stopCurrent = null;
    for (const s of subs) { try { s.remove(); } catch { /* */ } }
  }
}

/**
 * يستمع مرة ويرجع النص ('' إن لم يُقل شيء). onPartial(text): النص وهو يُقال. onState(state, level).
 * يرمي { code: 'unavailable' | 'denied' | 'network' }.
 */
export async function listen({ prompt = 'تكلّم الآن…', onPartial = () => {}, onState = () => {} } = {}) {
  const lang = speechLocale(app.shop?.base_currency);
  const n = nativeSpeech();
  if (n) {
    await canListen();
    if (live && !liveBroken) {
      try { return (await listenLive(n, { lang, onPartial, onState })).text; } catch (e) {
        if (e.code === 'denied' || e.code === 'network') throw e;
        // لهجة البلد غير منزّلة على الجهاز: العربية العامة
        if (e.code === 'lang') { try { return (await listenLive(n, { lang: 'ar', onPartial, onState })).text; } catch (e2) { if (e2.code === 'denied' || e2.code === 'network') throw e2; } }
        liveBroken = true; // هذا الجهاز لا يستمع داخل التطبيق: نافذة النظام من الآن
      }
    }
    try { return String((await n.listen({ lang, prompt })).text || '').trim(); } catch { throw err('unavailable'); }
  }
  const R = WebRec();
  if (!R) throw err('unavailable');
  return new Promise((resolve, reject) => {
    const r = new R();
    // متصل: لا ينتهي عند أول سكتة. ننهي بضغطة الميكروفون، أو بعد سكتة طويلة بعد الكلام (أو بلا كلام أصلًا)
    r.lang = lang; r.interimResults = true; r.maxAlternatives = 1; r.continuous = true;
    let text = '', quiet = null;
    const hush = (ms) => { clearTimeout(quiet); quiet = setTimeout(() => { try { r.stop(); } catch { /* */ } }, ms); };
    hush(8000);
    r.onstart = () => onState('ready');
    r.onresult = (e) => {
      text = Array.from(e.results || []).map((x) => x[0]?.transcript || '').join(' ').trim();
      onPartial(text);
      hush(3000);
    };
    r.onerror = (e) => (e.error === 'no-speech' || e.error === 'aborted' ? resolve('') : reject(err(e.error === 'not-allowed' ? 'denied' : e.error === 'network' ? 'network' : 'unavailable')));
    r.onend = () => { clearTimeout(quiet); stopCurrent = null; resolve(text.trim()); };
    stopCurrent = () => { try { r.stop(); } catch { /* */ } };
    try { r.start(); } catch (e) { stopCurrent = null; reject(Object.assign(e, { code: 'unavailable' })); }
  });
}
