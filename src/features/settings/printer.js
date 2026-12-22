// إعداد طابعة الفواتير لهذا الجهاز: أندرويد ← اختر طابعة بلوتوث مقترنة، عرض الورق، طباعة تلقائية، وتجربة.
// الحاسوب والمتصفح ← نافذة الطباعة (أي طابعة في النظام، ومنها طابعات الفواتير USB).
// برنامج ويندوز: درج النقد الموصول بالطابعة — يُفتح مع البيع النقدي، وزر «جرّب الدرج».
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, switchRow, emptyState } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { printer } from '../../core/printer.js';

export async function renderPrinterSettings(el) {
  const body = h('div');
  el.append(header('طابعة الفواتير', { back: true }), h('div', { class: 'page' }, body));
  let devices = null;
  let winPrinters = [];
  if (printer.drawerSupported) { try { winPrinters = await printer.systemPrinters(); } catch { /* تظهر القائمة فارغة */ } }

  async function paint() {
    const s = await printer.settings();
    const paper = h('div', { class: 'chips' }, ...[58, 80].map((w) => h('button', { class: `chip ${s.paper === w ? 'on' : ''}`, type: 'button', onclick: async () => { await printer.save({ paper: w }); paint(); } }, `${w} ملم`)));
    fill(body,
      printer.bluetooth
        ? h('div', { class: `acc-card ${s.address ? 'acc-ok' : 'acc-info'}` }, h('span', { class: 'acc-ic' }, icon('printer', 30)),
          h('div', null, h('strong', null, s.address ? `الطابعة: ${s.name}` : 'لم تختر طابعة بعد'),
            h('span', null, 'طابعة حرارية بلوتوث (58 أو 80 ملم). اقرنها أولًا من إعدادات بلوتوث في الجوال — الرمز غالبًا 0000 أو 1234.')))
        : h('div', { class: 'acc-card acc-info' }, h('span', { class: 'acc-ic' }, icon('printer', 30)),
          h('div', null, h('strong', null, 'الطباعة من نافذة الطباعة'), h('span', null, 'اختر طابعة الفواتير (USB أو شبكة) المعرّفة في الجهاز مرة واحدة، ثم «اطبع» من الفاتورة.'))),
      printer.bluetooth ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'الطابعات المقترنة'), deviceList(s)) : null,
      printer.bluetooth ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'عرض الورق'), paper) : null,
      h('div', { class: 'list section' },
        switchRow({ title: 'اطبع كل فاتورة بيع تلقائيًا', sub: 'بعد الدفع مباشرة، بلا ضغطة', checked: s.auto, onchange: (on) => printer.save({ auto: on }) })),
      button('اطبع ورقة تجربة', { block: true, size: 'lg', icon: 'printer', onclick: test }),
      printer.drawerSupported ? drawerSection(s) : null);
  }

  function drawerSection(s) {
    const pick = async (p) => { await printer.save({ drawerPrinter: p.name }); feedback.ok(); paint(); };
    return h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'درج النقد'),
      h('div', { class: 'list' }, switchRow({
        title: 'افتح الدرج مع البيع النقدي', sub: 'الدرج موصول بسلك في منفذ DK خلف طابعة الفواتير', checked: s.drawer,
        onchange: async (on) => { await printer.save({ drawer: on, ...(on && !s.drawerPrinter && winPrinters.length === 1 ? { drawerPrinter: winPrinters[0].name } : {}) }); paint(); },
      })),
      s.drawer ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الطابعة الموصول بها الدرج'),
        winPrinters.length ? h('div', { class: 'list' }, ...winPrinters.map((p) => h('button', { class: `row row-tap ${p.name === s.drawerPrinter ? 'row-on' : ''}`, type: 'button', onclick: () => pick(p) },
          h('span', { class: 'row-ic' }, icon(p.name === s.drawerPrinter ? 'check' : 'printer', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.label))))) : h('p', { class: 'muted small' }, 'لا طابعات في ويندوز. ثبّت تعريف طابعة الفواتير ثم ارجع هنا.')) : null,
      s.drawer && s.drawerPrinter ? button('جرّب الدرج', { kind: 'outline', block: true, icon: 'cash', onclick: testDrawer }) : null,
      s.drawer ? h('p', { class: 'muted small' }, 'إن كان تعريف الطابعة يفتح الدرج مع كل طباعة (خيار Cash Drawer) فأطفئه هناك.') : null);
  }

  function deviceList(s) {
    if (devices === null) return button('اعرض الطابعات المقترنة', { kind: 'outline', icon: 'refresh', block: true, onclick: load });
    if (!devices.length) return emptyState('printer', 'لا أجهزة مقترنة', 'شغّل الطابعة، واقرنها من إعدادات بلوتوث في الجوال، ثم ارجع هنا.', button('حدّث القائمة', { kind: 'outline', onclick: load }));
    const pick = async (d) => { await printer.save({ address: d.address, name: d.name }); feedback.ok(); paint(); };
    return h('div', { class: 'list' }, ...devices.map((d) => h('button', { class: `row row-tap ${d.address === s.address ? 'row-on' : ''}`, type: 'button', onclick: () => pick(d) },
      h('span', { class: 'row-ic' }, icon(d.address === s.address ? 'check' : 'printer', 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, d.name), h('span', { class: 'row-sub num' }, d.address)))));
  }

  async function load() {
    try { devices = await printer.paired(); } catch (e) { feedback.error(); toast(e.message, { kind: 'error', ms: 4500 }); devices = null; }
    paint();
  }
  async function test() {
    try { await printer.test(); feedback.ok(); } catch (e) { feedback.error(); toast(e.message, { kind: 'error', ms: 4500 }); }
  }
  async function testDrawer() {
    try { await printer.openDrawer(); feedback.ok(); toast('أُرسل أمر الفتح. لم يفتح؟ تأكد من السلك في منفذ DK وأن قفل الدرج مفتوح', { kind: 'ok', ms: 6000 }); } catch (e) { feedback.error(); toast(e.message, { kind: 'error', ms: 4500 }); }
  }
  paint();
}
