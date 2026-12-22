// اختيار جهاز (طابعة، درج، طابعة ملصقات): كيف هو موصول، ثم أي واحد. تستعمله صفحات أجهزة الكاشير كلها.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, input, field } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { devices } from '../../core/devices.js';
import { parseHost, sameTarget } from '../../domain/devices.js';

const KINDS = {
  win: { name: 'معرّفة في ويندوز', icon: 'printer', none: 'لا طابعات في ويندوز. وصّل الطابعة وثبّت تعريفها ثم حدّث القائمة.' },
  usb: { name: 'سلك USB', icon: 'printer', none: 'لا طابعة على سلك USB. وصّلها (قد تحتاج وصلة OTG) وشغّلها ثم حدّث القائمة.' },
  bt: { name: 'بلوتوث', icon: 'printer', none: 'لا أجهزة مقترنة. شغّل الطابعة واقرنها من إعدادات بلوتوث في الجهاز (الرمز غالبًا 0000 أو 1234) ثم حدّث القائمة.' },
  net: { name: 'شبكة (LAN / Wi-Fi)', icon: 'cloud', none: 'لم نجد طابعة على الشبكة. تأكد أنها موصولة بنفس الراوتر، أو اكتب عنوانها بيدك.' },
  com: { name: 'منفذ COM', icon: 'sliders', none: 'لا منافذ COM. وصّل الجهاز (أو محوّل USB إلى Serial) وثبّت تعريفه ثم حدّث القائمة.' },
  dialog: { name: 'نافذة الطباعة', icon: 'printer' },
};

/**
 * kinds: الوصلات المعروضة (مما يستطيعه الجهاز). value: المختار الآن. onpick(target).
 * dialogHint: نص خيار «نافذة الطباعة» إن كان في kinds.
 */
export function targetPicker({ kinds, value, onpick, dialogHint = '' }) {
  const shown = kinds.filter((k) => k === 'dialog' || devices.kinds.includes(k));
  let kind = value && shown.includes(value.kind) ? value.kind : shown[0];
  const found = {}; // kind → قائمة بعد التحميل
  let loading = false;
  const el = h('div', { class: 'target-pick' });

  const pick = (t) => { feedback.ok(); onpick(t); };
  async function load() {
    const k = kind;
    loading = true; paint();
    try { found[k] = await devices.list(k); } catch (e) { feedback.error(); toast(e.message, { kind: 'error', ms: 5000 }); found[k] = null; }
    loading = false; paint();
  }
  const item = (it) => {
    const on = sameTarget(it.target, value);
    return h('button', { class: `row row-tap ${on ? 'row-on' : ''}`, type: 'button', onclick: () => pick(it.target) },
      h('span', { class: 'row-ic' }, icon(on ? 'check' : KINDS[kind].icon, 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, it.label), it.sub ? h('span', { class: 'row-sub num' }, it.sub) : null));
  };

  function manualHost() {
    const ip = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '192.168.1.100', value: value?.kind === 'net' ? value.host + (value.port !== 9100 ? `:${value.port}` : '') : '' });
    const ok = () => { const a = parseHost(ip.value); if (!a) { feedback.error(); toast('اكتب العنوان مثل 192.168.1.100', { kind: 'error' }); return; } pick({ kind: 'net', ...a }); };
    ip.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    return h('div', { class: 'grid-2 target-ip' }, field('عنوان الطابعة (IP)', ip, 'تجده في ورقة الفحص: أطفئ الطابعة، ثم شغّلها وأنت تضغط زر FEED'), button('استعمل هذا العنوان', { kind: 'outline', onclick: ok }));
  }

  function paint() {
    const list = found[kind];
    // الطابعة المحفوظة تظهر ولو لم تُحمَّل القائمة بعد أو كانت مطفأة
    const items = kind === 'dialog' ? [] : list || (value?.kind === kind ? [{ label: value.name || value.host || value.path, target: value }] : []);
    fill(el,
      shown.length > 1 ? h('div', { class: 'chips' }, ...shown.map((k) => h('button', { class: `chip ${k === kind ? 'on' : ''}`, type: 'button', onclick: () => { feedback.tap(); kind = k; if (k === 'dialog') pick({ kind: 'dialog' }); else if (['win', 'com'].includes(k) && !found[k]) load(); else paint(); } }, KINDS[k].name))) : null,
      kind === 'dialog' ? h('p', { class: 'muted small' }, dialogHint) : [
        items.length ? h('div', { class: 'list' }, ...items.map(item)) : list && !loading ? h('p', { class: 'muted small' }, KINDS[kind].none) : null,
        button(loading ? (kind === 'net' ? 'نبحث في الشبكة… (10 ثوانٍ)' : 'لحظة…') : kind === 'net' ? 'ابحث عن الطابعة في الشبكة' : list ? 'حدّث القائمة' : 'اعرض الأجهزة', { kind: 'outline', icon: 'refresh', block: true, onclick: () => { if (!loading) load(); } }),
        kind === 'net' ? manualHost() : null,
      ]);
  }
  paint();
  if (['win', 'com'].includes(kind)) load(); // بلا إذن ولا انتظار
  return el;
}
