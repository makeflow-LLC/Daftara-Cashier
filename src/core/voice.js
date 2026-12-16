// الكلام بدل الكتابة: على أندرويد نافذة التعرّف على الكلام في النظام (SpeechPlugin.java)،
// وفي المتصفح Web Speech (كروم). نسخة الحاسوب (Electron) لا تدعمه.
import { app } from './app.js';

const nativeSpeech = () => (globalThis.Capacitor?.isNativePlatform?.() ? globalThis.Capacitor.Plugins?.Speech || null : null);
const WebRec = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;

let can = null;
/** هل يمكن الإدخال بالصوت على هذا الجهاز؟ */
export async function canListen() {
  if (can !== null) return can;
  const n = nativeSpeech();
  if (n) { try { can = !!(await n.available()).available; } catch { can = false; } return can; }
  can = !!WebRec() && app.info?.flavor !== 'desktop';
  return can;
}

/** يستمع مرة ويرجع النص ('' إن لم يُقل شيء). يرمي { code: 'unavailable' } إن لم يتوفر. */
export async function listen({ prompt = 'تكلّم الآن…' } = {}) {
  const n = nativeSpeech();
  if (n) {
    try { return String((await n.listen({ lang: 'ar', prompt })).text || '').trim(); } catch { throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); }
  }
  const R = WebRec();
  if (!R) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
  return new Promise((resolve, reject) => {
    const r = new R();
    r.lang = 'ar'; r.interimResults = false; r.maxAlternatives = 1;
    let text = '';
    r.onresult = (e) => { text = e.results?.[0]?.[0]?.transcript || ''; };
    r.onerror = (e) => (e.error === 'no-speech' || e.error === 'aborted' ? resolve('') : reject(Object.assign(new Error(e.error), { code: e.error === 'not-allowed' ? 'denied' : 'unavailable' })));
    r.onend = () => resolve(text.trim());
    try { r.start(); } catch (e) { reject(Object.assign(e, { code: 'unavailable' })); }
  });
}
