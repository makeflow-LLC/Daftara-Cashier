// «افحص إشعار التحويل»: الزبون يُري البائع إشعارًا على جواله أو على ورق — صوّره أو اكتب رقمه المرجعي، فنقول فورًا
// هل استُعمل من قبل، وهل المبلغ والتاريخ صحيحان. الإشعار صورة يمكن تزويرها: التأكد النهائي من حساب المحل نفسه.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, input, field, money } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { cleanNotice, refKey } from '../../domain/transfers.js';
import { readNotice } from '../../domain/reading.js';
import { app } from '../../core/app.js';
import { photoButtons, readPhotos, readingLine } from '../ask/reader.js';
import { askApproval } from '../staff/approve.js';

const FLAG_ICON = { stop: 'alert', warn: 'alert', ok: 'info' };
const base = () => app.shop?.base_currency || 'ILS';

/** أسطر الفحص: أحمر يوقف، أصفر ينبّه، رمادي للعلم. */
export function flagList(flags) {
  return h('div', { class: 'notice-flags' }, ...flags.map((f) => h('div', { class: `notice-flag ${f.level}` }, icon(FLAG_ICON[f.level], 18), h('span', null, f.text))));
}

/** ملخص إشعار في سطر: «رقم 123456 · أحمد · 50 ₪». */
export function noticeLine(n) {
  if (!n) return null;
  const parts = [n.ref ? ['رقم ', num(n.ref)] : null, n.sender || null, n.amount ? money(n.amount, n.currency || base()) : null].filter(Boolean);
  if (!parts.length) return 'صورة الإشعار محفوظة البصمة';
  return parts.flatMap((p, i) => (i ? [' · ', p] : [p])).flat();
}

/** هل يُطلب إشعار لكل تحويل في هذا المحل؟ */
export const noticeRequired = () => app.shop?.settings?.requireNotice === true;

/** شريط في ورقة الدفع: زر الفحص، أو الإشعار المفحوص مع إزالته. get/set يحملان الإشعار. */
export function noticeBar({ get, set, amount = () => null, currency = () => base(), others = () => [], label = 'افحص إشعار التحويل', link = false }) {
  const el = h('div', { class: 'notice-bar' });
  const open = () => openNotice({ amount: amount(), currency: currency(), others: others(), onSave: (x) => { set(x); paint(); } });
  const paint = () => {
    const n = get();
    fill(el, n
      ? h('div', { class: `notice-chip ${n.forced ? 'forced' : ''}` }, icon(n.forced ? 'alert' : 'check', 18), h('span', null, n.forced ? 'قُبل رغم التنبيه: ' : 'إشعار مفحوص: ', noticeLine(n)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'أزل الإشعار', onclick: () => { set(null); paint(); } }, icon('x', 16)))
      : link ? h('button', { class: 'link-btn pay-date-link', type: 'button', onclick: open }, icon('scan', 16), ` ${label}`)
        : button(label, { kind: 'outline', icon: 'scan', block: true, onclick: open }));
  };
  paint();
  el.repaint = paint;
  return el;
}

/**
 * ورقة الفحص. amount: المطلوب (للمقارنة) أو null. skip: معرّف دفعة لا تُقارن (تصحيح إشعارها). value: إشعار محفوظ يُعدَّل.
 * others: إشعارات دفعات أخرى في الفاتورة نفسها لم تُحفظ بعد. onSave(notice)، و onSkip لمن يُسمح له بالحفظ بلا إشعار.
 */
export function openNotice({ amount = null, currency = base(), skip = [], others = [], value = null, saveLabel = 'اعتمد الإشعار', onSave, onSkip = null, onClose = null }) {
  const minor = CURRENCIES[currency]?.minor ?? 2;
  let read = value ? { ...value } : {};
  let result = null, busy = false, turn = 0, finished = false;
  const ref = input({ dir: 'ltr', maxlength: 40, value: value?.ref || '', placeholder: 'مثال: 100234567', enterkeyhint: 'done', class: 'input input-xl' });
  const amt = input({ dir: 'ltr', inputmode: 'decimal', value: value?.amount ? formatDecimal(value.amount, CURRENCIES[value.currency]?.minor ?? minor, { trim: true, group: false }) : '', placeholder: 'اختياري' });
  const sender = input({ maxlength: 60, value: value?.sender || '', placeholder: 'اختياري' });
  const photoBox = h('div'), out = h('div'), act = h('div');
  const current = () => cleanNotice({ ...read, ref: ref.value, sender: sender.value, amount: amt.value.trim() ? parseMoney(amt.value, read.currency || currency) : null, currency: read.currency || currency });
  const key = (n) => JSON.stringify(n);

  async function check() {
    const mine = ++turn;
    const n = current();
    if (!n || (!refKey(n.ref) && !n.hash && !n.amount)) { result = null; paint(); return null; }
    const extra = others.map((o, i) => ({ id: `new${i}`, at: '9', label: 'دفعة أخرى في الفاتورة نفسها', notice: o }));
    const r = await app.transfers.check(n, { amount, currency, skip, extra });
    if (mine !== turn) return null;
    result = { ...r, notice: n, key: key(n) };
    paint();
    return result;
  }

  let closeSheet = () => {};
  async function save() {
    if (busy) return;
    busy = true;
    try {
      const r = await check();
      if (!r) { feedback.error(); toast('اكتب الرقم المرجعي أو صوّر الإشعار', { kind: 'error' }); ref.focus(); return; }
      let forced = null;
      if (r.level === 'stop') {
        const stops = r.flags.filter((f) => f.level === 'stop');
        const own = app.can('cash');
        const by = own ? (app.user ? app.user.name : null) : await askApproval({ perm: 'cash', title: 'إشعار مرفوض', text: stops.map((f) => f.text).join('. '), hint: 'صاحب المحل أو من له صلاحية الصندوق' });
        if (!own && !by) return;
        forced = { by, flags: stops.map((f) => f.id) };
      }
      feedback.ok(); finished = true; closeSheet();
      onSave({ ...r.notice, ...(forced ? { forced } : {}) });
    } finally { busy = false; }
  }

  async function onPhoto(file) {
    fill(photoBox, readingLine('أقرأ الإشعار…'));
    const { reading, images, message } = await readPhotos([file], 'notice', { quiet: true });
    const hash = images[0]?.hash || null;
    const n = reading ? readNotice(reading.notice, { base: base(), hash }) : null;
    if (n) {
      read = n;
      ref.value = n.ref || ''; sender.value = n.sender || '';
      amt.value = n.amount ? formatDecimal(n.amount, CURRENCIES[n.currency]?.minor ?? minor, { trim: true, group: false }) : '';
    } else read = { ...read, hash };
    paintPhoto();
    const note = n ? (reading.problem ? `انتبه: ${reading.problem}` : null) : message || 'لم يُقرأ الإشعار — اكتب رقمه المرجعي';
    if (note) photoBox.append(h('p', { class: 'notice-note' }, note));
    if (n) feedback.ok(); else { feedback.error(); ref.focus(); }
    const r = await check();
    if (r && r.level === 'stop') feedback.error();
  }
  const paintPhoto = () => fill(photoBox, photoButtons(onPhoto, { shoot: 'صوّره', pick: 'من الصور' }));

  function paint() {
    const stop = result?.level === 'stop';
    fill(out, result ? [
      result.level === 'ok' ? h('div', { class: 'notice-flag good' }, icon('check', 18), h('span', null, refKey(result.notice.ref) || result.notice.hash ? 'لم يُستعمل من قبل في هذا المحل' : 'لا شيء يلفت الانتباه')) : null,
      flagList(result.flags),
      result.notice.day || result.notice.to ? h('p', { class: 'muted small' }, result.notice.day ? ['تاريخ الإشعار ', num(`${result.notice.day.split('-').reverse().join('/')}${result.notice.time ? ` ${result.notice.time}` : ''}`)] : null, result.notice.to ? [' · إلى ', h('bdi', null, result.notice.to)] : null) : null,
    ] : null);
    fill(act,
      button(stop ? 'اقبله رغم التنبيه' : saveLabel, { block: true, size: 'lg', kind: stop ? 'danger' : 'primary', icon: stop ? 'alert' : 'check', onclick: save }),
      onSkip && app.can('cash') ? button('سجّل التحويل بلا إشعار', { kind: 'text', block: true, onclick: () => { finished = true; closeSheet(); onSkip(); } }) : null);
  }

  let timer = null;
  for (const x of [ref, amt, sender]) x.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 250); });
  ref.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  paintPhoto(); paint();
  const sheet = openSheet((close) => {
    closeSheet = close;
    return h('div', { class: 'notice-sheet' },
      amount ? h('div', { class: 'pay-total' }, h('span', null, 'المطلوب تحويله'), money(amount, currency)) : null,
      photoBox,
      field('أو اكتب الرقم المرجعي (رقم العملية)', ref),
      h('div', { class: 'grid-2' }, field('المبلغ في الإشعار', amt), field('اسم المرسل', sender)),
      out, act,
      h('p', { class: 'muted small' }, 'الإشعار صورة، والصورة تُزوَّر: تأكد من وصول المبلغ في حسابك أو محفظتك، ثم علّمه «وصل» في صفحة التحويلات.'));
  }, { title: 'فحص إشعار التحويل', onClose: () => { clearTimeout(timer); if (!finished && onClose) onClose(); } });
  if (value) check();
  return sheet;
}
