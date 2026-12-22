// إعداد طابعة الفواتير لهذا الجهاز: كيف هي موصولة (ويندوز، USB، شبكة، بلوتوث، أو نافذة الطباعة)، عرض الورق،
// طباعة تلقائية، وتجربة. وتحتها درج النقد: موصول بالطابعة نفسها أو بجهاز آخر.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, switchRow, section } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { printer } from '../../core/printer.js';
import { devices } from '../../core/devices.js';
import { targetName } from '../../domain/devices.js';
import { targetPicker } from './target.js';

const DIALOG_HINT = 'تطبع على أي طابعة في الجهاز (ومنها A4) من نافذة الطباعة. لطابعة الفواتير الحرارية اختر طريقة أخرى: تطبع فورًا بلا نافذة، وتقصّ الورقة، وتفتح الدرج.';

export async function renderPrinterSettings(el) {
  const body = h('div');
  el.append(header('طابعة الفواتير', { back: true }), h('div', { class: 'page' }, body));
  const can = devices.kinds;

  async function paint() {
    const s = await printer.settings();
    const direct = s.target && s.target.kind !== 'dialog';
    fill(body,
      h('div', { class: `acc-card ${s.target ? 'acc-ok' : 'acc-info'}` }, h('span', { class: 'acc-ic' }, icon('printer', 30)),
        h('div', null, h('strong', null, !s.target ? 'لم تختر طابعة بعد' : direct ? `الطابعة: ${targetName(s.target)}` : 'الطباعة من نافذة الطباعة'),
          h('span', null, !s.target ? 'اختر كيف وصّلت الطابعة، ثم اخترها، ثم اطبع ورقة تجربة.' : direct ? 'تطبع مباشرة بلا نافذة.' : can.length ? 'عندك طابعة فواتير حرارية؟ اخترها تحت فتطبع فورًا بلا نافذة.' : 'اختر طابعة الفواتير المعرّفة في الجهاز مرة واحدة، ثم «اطبع» من الفاتورة.'))),
      can.length ? section('كيف وصّلت الطابعة؟', targetPicker({
        kinds: devices.platform === 'android' ? ['bt', 'usb', 'net'] : ['win', 'net', 'dialog'], value: s.target, dialogHint: DIALOG_HINT,
        onpick: async (t) => { await printer.save({ target: t }); paint(); },
      })) : null,
      direct ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'عرض الورق'),
        h('div', { class: 'chips' }, ...[58, 80].map((w) => h('button', { class: `chip ${s.paper === w ? 'on' : ''}`, type: 'button', onclick: async () => { await printer.save({ paper: w }); paint(); } }, `${w} ملم`)))) : null,
      h('div', { class: 'list section' },
        switchRow({ title: 'اطبع كل فاتورة بيع تلقائيًا', sub: 'بعد الدفع مباشرة، بلا ضغطة', checked: s.auto, onchange: (on) => printer.save({ auto: on }) })),
      s.target ? button('اطبع ورقة تجربة', { block: true, size: 'lg', icon: 'printer', onclick: test }) : null,
      printer.drawerSupported ? drawerSection(s) : null);
  }

  let other = false; // «جهاز آخر» اختير ولم يُختر الجهاز بعد
  function drawerSection(s) {
    const direct = s.target && s.target.kind !== 'dialog';
    const separate = other || !!s.drawerTarget || !direct;
    const save = async (patch) => { await printer.save(patch); paint(); };
    return section('درج النقد',
      h('div', { class: 'list' }, switchRow({
        title: 'افتح الدرج مع البيع النقدي', sub: 'الدرج موصول بسلك في منفذ DK خلف طابعة الفواتير', checked: s.drawer,
        onchange: (on) => save({ drawer: on }),
      })),
      s.drawer && direct ? h('div', { class: 'chips' },
        h('button', { class: `chip ${separate ? '' : 'on'}`, type: 'button', onclick: () => { other = false; save({ drawerTarget: null }); } }, 'على طابعة الفواتير نفسها'),
        h('button', { class: `chip ${separate ? 'on' : ''}`, type: 'button', onclick: () => { other = true; paint(); } }, 'على جهاز آخر')) : null,
      s.drawer && separate ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الجهاز الموصول به الدرج'),
        targetPicker({ kinds: devices.platform === 'android' ? ['bt', 'usb', 'net'] : ['win', 'net', 'com'], value: s.drawerTarget, onpick: (t) => save({ drawerTarget: t }) })) : null,
      s.drawer && printer.drawerOf(s) ? button('جرّب الدرج', { kind: 'outline', block: true, icon: 'cash', onclick: testDrawer }) : null,
      s.drawer && devices.platform === 'windows' ? h('p', { class: 'muted small' }, 'إن كان تعريف الطابعة يفتح الدرج مع كل طباعة (خيار Cash Drawer) فأطفئه هناك.') : null);
  }

  async function test() {
    try { await printer.test(); feedback.ok(); } catch (e) { feedback.error(); toast(e.message, { kind: 'error', ms: 5000 }); }
  }
  async function testDrawer() {
    try { await printer.openDrawer(); feedback.ok(); toast('أُرسل أمر الفتح. لم يفتح؟ تأكد من السلك في منفذ DK وأن قفل الدرج مفتوح', { kind: 'ok', ms: 6000 }); } catch (e) { feedback.error(); toast(e.message, { kind: 'error', ms: 5000 }); }
  }
  paint();
}
