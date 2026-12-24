// إعداد التنبيهات على هذا الجهاز (core/notify.js): بطاقة في شاشة تقرير اليوم، ولافتة في الرئيسية
// تدعو لتفعيلها مرة واحدة على أندرويد (أندرويد 13 وما بعده يسأل المستخدم عن الإذن).
import { AR_DATE } from '../../domain/offers.js';
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, input, switchRow } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { app } from '../../core/app.js';

const ASKED = 'notify:asked';

function when(list) {
  if (!list.length) return 'لا شيء مجدول في الأيام السبعة القادمة';
  const x = list[0];
  const d = new Date(x.at);
  const day = d.toLocaleDateString(AR_DATE, { weekday: 'long' });
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `القادم: ${day} ${t} — ${x.title} (${list.length} مجدولة لأسبوع)`;
}

/** بطاقة الإعداد: تشغيل التنبيهات، تنبيه الصباح وساعته، وحال الإذن. */
export function notifyCard() {
  const box = h('div', { class: 'section' });
  const n = app.notify;
  if (!n) return box;
  async function paint() {
    const s = await n.settings();
    const perm = await n.permission();
    const native = n.native();
    const time = input({ type: 'time', dir: 'ltr', value: s.morningTime });
    time.addEventListener('change', async () => { if (time.value) { await n.save({ morningTime: time.value }); toast('حُفظ الموعد', { kind: 'ok' }); paint(); } });
    const status = h('p', { class: 'muted small' });
    const permRow = perm === 'granted' || perm === 'unsupported' ? null
      : h('div', { class: 'notify-perm' },
        h('span', null, perm === 'denied' ? 'التنبيهات ممنوعة لهذا التطبيق في إعدادات الجهاز — اسمح بها من إعدادات أندرويد ← التطبيقات ← دفترة كاشير ← الإشعارات.' : 'لم تسمح بالتنبيهات بعد على هذا الجهاز.'),
        perm === 'denied' ? null : button('اسمح بالتنبيهات', { icon: 'bell', onclick: async () => { const r = await n.request(); toast(r === 'granted' ? 'التنبيهات مفعّلة ✓' : 'لم يُسمح بالتنبيهات', { kind: r === 'granted' ? 'ok' : 'error' }); paint(); } }));
    fill(box,
      h('h2', { class: 'section-title' }, 'التنبيهات على هذا الجهاز'),
      h('div', { class: 'list' },
        switchRow({
          title: native ? 'نبّهني حتى والتطبيق مغلق' : 'نبّهني والتطبيق مفتوح',
          sub: native ? 'ملخص المساء في ساعة التقرير، ومواعيد الصباح — من الجوال نفسه بلا إنترنت' : 'تنبيه من الحاسوب بمواعيد الصباح (وتقرير المساء أعلاه)',
          checked: s.enabled, onchange: async (on) => { await n.save({ enabled: on }); paint(); },
        }),
        s.enabled ? switchRow({ title: 'مواعيد الصباح', sub: 'الأقساط والطلبيات والشيكات والرواتب ودفعات التجار التي حلّ موعدها', checked: s.morning, onchange: async (on) => { await n.save({ morning: on }); paint(); } }) : null,
        s.enabled && s.morning ? h('label', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'ساعة تنبيه الصباح')), time) : null),
      permRow, native && s.enabled && perm === 'granted' ? status : null);
    if (native && s.enabled && perm === 'granted') n.reschedule().then((list) => { status.textContent = when(list || []); }).catch(() => {});
  }
  paint().catch(() => {});
  return box;
}

/** لافتة الرئيسية (أندرويد فقط، مرة واحدة): «فعّل التنبيهات». */
export function notifyBanner() {
  const box = h('div');
  const n = app.notify;
  if (!n || !n.native() || !app.can('reports')) return box;
  (async () => {
    if (await app.meta.get(ASKED)) return;
    const s = await n.settings();
    if (!s.enabled || (await n.permission()) !== 'prompt') return;
    const close = async () => { await app.meta.set(ASKED, true); fill(box); };
    fill(box, h('div', { class: 'beta-banner notify-banner' },
      icon('bell', 26),
      h('span', { class: 'row-main' }, h('strong', null, 'فعّل التنبيهات 🔔'), h('span', null, 'ملخص المساء ومواعيد الأقساط والشيكات والرواتب تصلك حتى والتطبيق مغلق')),
      h('span', { class: 'notify-actions' },
        button('فعّل', { onclick: async () => { const r = await n.request(); await close(); toast(r === 'granted' ? 'التنبيهات مفعّلة ✓' : 'يمكنك تفعيلها لاحقًا من «تقرير اليوم»', { kind: r === 'granted' ? 'ok' : 'info', ms: 5000 }); } }),
        h('button', { class: 'btn btn-text', type: 'button', onclick: close }, 'لاحقًا'))));
  })().catch(() => {});
  return box;
}
