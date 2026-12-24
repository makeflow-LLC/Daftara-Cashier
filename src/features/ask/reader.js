// قراءة صورة بالمساعد الذكي: صوّر ورقة أو شاشة جوال، أو اختر لقطة من المعرض ← ما فيها جاهز للمراجعة.
// فاتورة تاجر (inventory/read-invoice.js)، إشعار تحويل (transfers/notice.js)، كشف حساب (transfers/match.js).
// بلا إنترنت أو والمساعد متوقف: الشاشات كلها تعمل بالكتابة، ونقول لماذا لم تُقرأ الصورة.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { pickImage, readableImage } from '../../core/media.js';
import { parseReading } from '../../domain/reading.js';
import { app } from '../../core/app.js';
import { readImages, readOff, errorText, spentToday } from './agent.js';

const NAMES = { invoice: 'فاتورة', notice: 'إشعار تحويل', statement: 'كشف حساب', other: 'شيء آخر' };
const READ_OFF = {
  off: 'المساعد الذكي متوقف — شغّله من «محاسبك الافتراضي» لتُقرأ الصور، أو اكتب البيانات بيدك',
  offline: 'لم تصل الصورة إلى المساعد — تأكد من الإنترنت وجرّب مرة أخرى، أو اكتب البيانات بيدك',
};

/** زران: «صوّر» و«من الصور». onFile(file) لكل صورة تُختار. */
export function photoButtons(onFile, { shoot = 'صوّر', pick = 'من الصور' } = {}) {
  const open = (camera) => async () => { const f = await pickImage({ camera }); if (f) onFile(f); };
  return h('div', { class: 'photo-btns' },
    button(shoot, { icon: 'camera', onclick: open(true) }),
    button(pick, { kind: 'outline', icon: 'copy', onclick: open(false) }));
}

/**
 * يقرأ صورًا. want: ما تنتظره الشاشة، أو 'auto'. يرجع { reading, images } — reading = null إن تعذّرت القراءة
 * (وقيل للمستخدم لماذا)، و images فيها البصمات فيبقى كشف الصورة المكررة ممكنًا بلا إنترنت.
 */
export async function readPhotos(files, want = 'auto', { quiet = false } = {}) {
  let images;
  try { images = await Promise.all(files.map(readableImage)); }
  catch { feedback.error(); toast('تعذّرت قراءة ملف الصورة', { kind: 'error' }); return { reading: null, images: [], error: 'file' }; }
  const fail = (error, msg) => { if (!quiet) { feedback.error(); toast(msg, { kind: 'error', ms: 5000 }); } return { reading: null, images, error, message: msg }; };
  if (await readOff()) return fail('off', READ_OFF.off);
  let reading = null;
  try { reading = parseReading(await readImages(images.map((i) => i.url), want)); }
  catch (e) { console.warn(e); return fail(e.code, e.code === 'network' ? READ_OFF.offline : errorText(e.code, e.shop)); }
  if (!reading) return fail('unclear', 'لم تُفهم الصورة — صوّرها أقرب وبإضاءة أوضح');
  if (want !== 'auto' && reading.kind !== want) return { ...fail('kind', reading.kind === 'other' ? `لم أجد ${NAMES[want]} في الصورة — ${reading.problem || 'صوّرها كاملة وواضحة'}` : `هذه ${NAMES[reading.kind]}، والمطلوب هنا ${NAMES[want]}`), other: reading };
  return { reading, images };
}

/** سطر «أقرأ الصورة…» أثناء العمل. */
export const readingLine = (text = 'أقرأ الصورة… لحظات') => h('div', { class: 'reading-line', role: 'status' }, h('span', { class: 'ask-dots' }, h('i'), h('i'), h('i')), h('span', null, text));

/**
 * ورقة تجمع صفحات ثم تقرؤها (فاتورة أو كشف من أكثر من صورة، حتى 4). onRead({ reading, images, files }).
 */
export function openPhotoReader({ want, title, hint, first = null, onRead, onClose = null }) {
  let files = first ? [first] : [];
  let busy = false, done = false, spent = false;
  const body = h('div', { class: 'photo-reader' });
  const urls = [];
  const sheet = openSheet((close) => {
    async function go() {
      if (busy || !files.length) return;
      busy = true; paint();
      const r = await readPhotos(files, want);
      busy = false;
      if (!r.reading) { paint(); return; }
      feedback.ok(); done = true; close();
      onRead({ ...r, files });
    }
    const add = (f) => { files = [...files, f].slice(0, 4); if (files.length === 1) go(); else paint(); };
    function paint() {
      urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
      fill(body,
        // قبل أن يصوّر، لا بعده
        spent && !busy ? h('p', { class: 'notice-note' }, `انتهت أسئلة المساعد المجانية لليوم، وقراءة الصورة سؤال منها. ترجع غدًا${app.license?.hasBilling ? '' : '، أو فعّل المساعد من «الاشتراك»'}.`) : null,
        files.length ? h('div', { class: 'photo-pages' }, ...files.map((f, i) => { const u = URL.createObjectURL(f); urls.push(u);
          return h('div', { class: 'photo-page' }, h('img', { src: u, alt: `صفحة ${i + 1}` }),
            busy ? null : h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': `أزل صفحة ${i + 1}`, onclick: () => { files = files.filter((_, j) => j !== i); paint(); } }, icon('x', 16))); })) : null,
        busy ? readingLine(files.length > 1 ? `أقرأ ${files.length} صور… قد تأخذ نصف دقيقة` : 'أقرأ الصورة… قد تأخذ نصف دقيقة') : [
          files.length ? button('اقرأها', { block: true, size: 'lg', icon: 'sparkles', onclick: go }) : null,
          files.length < 4 ? photoButtons(add, files.length ? { shoot: 'صوّر صفحة أخرى', pick: 'صفحة من الصور' } : {}) : null,
        ],
        h('p', { class: 'muted small' }, hint),
        h('p', { class: 'muted small' }, 'تُرسل الصورة عبر الإنترنت إلى المساعد الذكي ليقرأها، وتُحسب سؤالًا واحدًا من أسئلة اليوم. لا يُحفظ شيء قبل أن تراجعه.'));
    }
    paint();
    spentToday().then((v) => { if (v) { spent = true; paint(); } });
    if (first) go();
    return body;
  }, { title, onClose: () => { urls.forEach((u) => URL.revokeObjectURL(u)); if (onClose && !done) onClose(); } });
  return sheet;
}
