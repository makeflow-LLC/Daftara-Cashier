// أجهزة الكاشير على هذا الجهاز: صفحة واحدة تجمعها وتقول حالة كل جهاز، وصفحات القارئ وشاشة الزبون وطابعة الملصقات.
// (طابعة الفواتير والدرج: printer.js. الميزان: scale.js.) كل إعداد هنا لهذا الجهاز وحده، لا يُزامن مع أجهزة المحل الأخرى.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, switchRow, section, field, input } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { listenKeyScanner } from '../../ui/keyscan.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { devices, liveScale } from '../../core/devices.js';
import { printer } from '../../core/printer.js';
import { labelPrinter, drawLabel } from '../../core/labels.js';
import { customerDisplay } from '../../core/display.js';
import { displayState } from '../../domain/display.js';
import { targetName, scannerVerdict, LABEL_SIZES, LABEL_LANGS, POLE_TYPES } from '../../domain/devices.js';
import { scaleSettings } from '../../domain/scale.js';
import { formatMoney } from '../../domain/currency.js';
import { targetPicker } from './target.js';

const fail = (e) => { feedback.error(); toast(e.message || 'تعذّر الاتصال', { kind: 'error', ms: 6000 }); };
const base = () => app.shop?.base_currency || 'ILS';

export async function renderDevices(el) {
  const page = h('div', { class: 'page cols-2' });
  el.append(header('أجهزة الكاشير', { back: true }), page);
  const [p, d, pole, wired, labels, desk] = await Promise.all([
    printer.settings(), devices.settings('display'), devices.settings('pole'), liveScale.ready(), labelPrinter.settings(), globalThis.cashierDesktop?.kiosk?.() || null,
  ]);
  const byLabel = scaleSettings(app.shop?.settings?.scale).enabled;
  const dev = (ic, title, on, sub, path) => h('button', { class: 'row row-tap dev-row', type: 'button', onclick: () => navigate(path) },
    h('span', { class: 'row-ic' }, icon(ic, 24)),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, title), h('span', { class: 'row-sub' }, sub)),
    h('span', { class: `dev-state ${on ? 'on' : ''}` }, on ? [icon('check', 16), 'جاهز'] : 'اضبطه'));
  const printerOn = !!p.target;
  fill(page,
    h('div', null,
      h('button', { class: 'acc-card acc-info dev-guide', type: 'button', onclick: () => navigate('/help/topic?id=devices') }, h('span', { class: 'acc-ic' }, icon('help', 30)),
        h('div', null, h('strong', null, 'الدليل المصوّر للأجهزة'), h('span', null, 'ماذا تشتري، وأين يوصل كل سلك، وكيف تجرّبه.'))),
      section('الأجهزة', h('div', { class: 'list' },
        dev('printer', 'طابعة الفواتير', printerOn, printerOn ? (p.target.kind === 'dialog' ? 'من نافذة الطباعة' : targetName(p.target)) : 'بلوتوث أو USB أو شبكة', '/settings/printer'),
        printer.drawerSupported ? dev('cash', 'درج النقد', p.drawer && !!printer.drawerOf(p), p.drawer ? 'يفتح مع البيع النقدي' : 'يفتح وحده مع كل بيع نقدي', '/settings/printer') : null,
        dev('scan', 'قارئ الباركود', !!(await app.meta.get('scanner:ok')), 'USB أو بلوتوث — يعمل فور وصله. افحصه من هنا', '/settings/scanner'),
        customerDisplay.mode || devices.kinds.includes('com') ? dev('eye', 'شاشة الزبون', !!(d.on || pole.on), d.on || pole.on ? 'مشغّلة' : 'شاشة ثانية تعرض للزبون أصنافه والمجموع فقط', '/settings/display') : null,
        dev('scale', 'الميزان', wired || byLabel, wired ? 'موصول بسلك — الوزن يُكتب وحده' : byLabel ? 'يقرأ ملصق الميزان' : 'يطبع ملصق باركود، أو موصول بسلك', '/settings/scale'),
        dev('tag', 'طابعة الملصقات', !!labels.target, labels.target ? `\u2066${labels.size.w}×${labels.size.h}\u2069 ملم` : 'ملصق باركود وسعر على الأصناف', '/settings/labels'))),
    ),
    h('div', null,
      desk ? section('هذا الحاسوب', h('div', { class: 'list' },
        switchRow({ title: 'افتح البرنامج مع ويندوز', sub: 'تشغّل الجهاز فيكون الكاشير جاهزًا', checked: desk.startup, onchange: (on) => globalThis.cashierDesktop.setKiosk({ startup: on }) }),
        switchRow({ title: 'ملء الشاشة', sub: 'بلا شريط ويندوز، فلا يخرج البائع من البرنامج بالخطأ', checked: desk.full, onchange: (on) => globalThis.cashierDesktop.setKiosk({ full: on }) }))) : null,
      devices.platform === 'web' ? h('div', { class: 'acc-card acc-warn' }, h('span', { class: 'acc-ic' }, icon('info', 28)),
        h('div', null, h('strong', null, 'أنت في نسخة المتصفح'), h('span', null, 'الدرج والطباعة بلا نافذة تحتاج برنامج ويندوز أو تطبيق أندرويد، والميزان الموصول برنامج ويندوز. القارئ وشاشة الزبون يعملان هنا.'))) : null,
      h('p', { class: 'muted small' }, 'كل إعداد هنا لهذا الجهاز وحده. عندك أكثر من كاشير؟ اضبط كل واحد من عنده.'),
    ));
}

// ---------- قارئ الباركود ----------
export function renderScannerTest(el) {
  let keys = [];
  let timer = null;
  const out = h('div', { class: 'acc-card acc-info' }, h('span', { class: 'acc-ic' }, icon('scan', 30)), h('div', null, h('strong', null, 'امسح أي باركود الآن'), h('span', null, 'علبة، زجاجة، أي منتج. لا تضغط شيئًا على الشاشة.')));
  el.append(header('قارئ الباركود', { back: true }), h('div', { class: 'page' }, out,
    section('إن لم يعمل', h('ul', { class: 'feature-list' },
      h('li', null, 'قارئ USB: وصّله مباشرة في الجهاز لا في موزّع، وانتظر الصفّارة. لا يحتاج تعريفًا.'),
      h('li', null, 'قارئ بلوتوث أو لاسلكي: وصّل قطعته الصغيرة في USB، أو اقرنه من إعدادات بلوتوث بوضع لوحة المفاتيح (HID).'),
      h('li', null, 'يضيء ولا يكتب: امسح من دفتره رمز «USB Keyboard» أو «HID». بعض القارئات تأتي مضبوطة على COM.'),
      h('li', null, 'يصفّر ولا يضيف الصنف في البيع: امسح من دفتره «Add Enter».'))),
  ));
  const done = () => {
    const v = scannerVerdict(keys);
    keys = [];
    if (v.ok) { app.meta.set('scanner:ok', true); feedback.ok(); } else feedback.error();
    out.className = `acc-card ${v.ok ? 'acc-ok' : 'acc-warn'}`;
    fill(out, h('span', { class: 'acc-ic' }, icon(v.ok ? 'check' : 'alert', 30)), h('div', null, h('strong', null, v.text), v.code ? h('span', null, 'وصل: ', num(v.code)) : null));
  };
  const onKey = (e) => {
    if (e.key.length !== 1 && e.key !== 'Enter') return;
    e.preventDefault();
    keys.push({ key: e.key, t: e.timeStamp });
    clearTimeout(timer);
    timer = setTimeout(done, e.key === 'Enter' ? 60 : 700);
  };
  const off = listenKeyScanner(() => {}); // لا تُفتح بطاقة صنف من فحص القارئ
  window.addEventListener('keydown', onKey, true);
  return () => { off(); clearTimeout(timer); window.removeEventListener('keydown', onKey, true); };
}

// ---------- شاشة الزبون ----------
const SAMPLE = {
  cart: { kind: 'cart', total: 4550, discount: 200, lines: [
    { name: 'حليب كامل الدسم 1 لتر', qty: 2000, unit: 'piece', unit_price: 650, total: 1300 }, { name: 'خبز طابون', qty: 5000, unit: 'piece', unit_price: 100, total: 500 },
    { name: 'بندورة', qty: 1350, unit: 'kg', unit_price: 600, total: 810 }, { name: 'زيت ذرة 1.8 لتر', qty: 1000, unit: 'piece', unit_price: 2140, total: 1940 }] },
  done: { kind: 'done', total: 4550, paid: 5000, change: 450 },
};
const TOUCH_STEPS = [
  'اضغط الزر، وإن سألك ويندوز فاختر «نعم». تظهر كتابة على إحدى الشاشتين.',
  'ظهرت على شاشة الزبون؟ لا تلمسها، واضغط Enter.',
  'ظهرت على شاشتك؟ المسها بإصبعك. وإن بقيت كتابة بعدها فاضغط Enter حتى تختفي.',
];
export function renderDisplaySettings(el) {
  const body = h('div');
  el.append(header('شاشة الزبون', { back: true }), h('div', { class: 'page' }, body));
  const frame = h('iframe', { class: 'display-preview', src: 'display.html?preview', title: 'هكذا يراها الزبون', tabindex: '-1' });
  let sample = 'cart';
  const logo = null;
  const preview = () => { try { frame.contentWindow.cashierDisplay(displayState(SAMPLE[sample] || { kind: 'idle' }, { shop: { name: app.shop?.name || '', logo }, currency: base() })); } catch { /* لم تُحمَّل بعد */ } };
  frame.addEventListener('load', preview);

  async function paint() {
    const [d, pole] = [await devices.settings('display'), await devices.settings('pole')];
    const n = customerDisplay.mode === 'screen' ? await customerDisplay.screens() : null;
    fill(body,
      customerDisplay.mode ? screenSection(d, n) : null,
      section('هكذا يراها الزبون',
        h('div', { class: 'chips' }, ...[['cart', 'أثناء البيع'], ['done', 'بعد الدفع'], ['idle', 'بين زبون وآخر']].map(([k, t]) => h('button', { class: `chip ${sample === k ? 'on' : ''}`, type: 'button', onclick: () => { sample = k; paintChips(); preview(); } }, t))),
        frame,
        h('p', { class: 'muted small' }, 'لا تعرض اسم أي زبون ولا دينه ولا ربحك.')),
      devices.kinds.includes('com') ? poleSection(pole) : null);
  }
  const paintChips = () => { [...body.querySelectorAll('.chips .chip')].forEach((c) => { const t = { 'أثناء البيع': 'cart', 'بعد الدفع': 'done', 'بين زبون وآخر': 'idle' }[c.textContent]; if (t) c.classList.toggle('on', t === sample); }); };

  function screenSection(d, n) {
    const popup = customerDisplay.mode === 'popup';
    const single = d.on && n !== null && n < 2;
    return h('div', null,
      h('div', { class: 'list' }, switchRow({
        title: 'شغّل شاشة الزبون', sub: popup ? 'تُفتح نافذة: اسحبها إلى الشاشة الثانية واضغط F11' : 'تُفتح وحدها على الشاشة الثانية كلما فتحت البرنامج', checked: !!d.on,
        onchange: async (on) => {
          await devices.save('display', { on });
          if (!on) await customerDisplay.close();
          else { const shown = await customerDisplay.open().catch((e) => { fail(e); return true; }); if (popup && !shown) toast('المتصفح منع النافذة — اسمح بالنوافذ المنبثقة لهذا الموقع', { kind: 'error', ms: 6000 }); }
          paint();
        },
      })),
      single ? h('div', { class: 'acc-card acc-warn section' }, h('span', { class: 'acc-ic' }, icon('alert', 30)),
        h('div', null, h('strong', null, 'الجهاز يرى شاشة واحدة'),
          h('span', null, customerDisplay.canExtend ? 'إن كانت الشاشة الثانية تعرض نفس ما تراه أنت فهي في وضع «النسخ». افصلهما.' : 'تأكد أن الشاشة الثانية موصولة ومشغّلة.'))) : null,
      single && customerDisplay.canExtend ? button('افصل الشاشتين', { block: true, size: 'lg', icon: 'swap', onclick: extend }) : null,
      d.on && !popup && !single ? h('div', { class: 'acc-card acc-ok section' }, h('span', { class: 'acc-ic' }, icon('check', 30)), h('div', null, h('strong', null, 'شاشة الزبون تعمل'), h('span', null, 'افتح «بيع» وأضف صنفًا: يظهر عليها فورًا.'))) : null,
      d.on && !single && customerDisplay.canFixTouch ? section('اللمس لا يعمل على شاشتك؟',
        h('p', { class: 'muted' }, 'بعد فصل الشاشتين قد يرسل ويندوز اللمس إلى شاشة الزبون. يُضبط مرة واحدة، وتحتاج ماوس ولوحة مفاتيح.'),
        h('ol', { class: 'steps' }, ...TOUCH_STEPS.map((t) => h('li', null, t))),
        button('أصلح اللمس', { block: true, icon: 'phone', onclick: touch })) : null);
  }
  async function touch() {
    try { await customerDisplay.fixTouch(); feedback.ok(); toast('المس شاشتك الآن. إن لم تستجب فأعد تشغيل الجهاز وكرّر', { kind: 'ok', ms: 8000 }); } catch (e) { fail(e); }
  }
  async function extend() {
    try { await customerDisplay.extend(); await customerDisplay.open(); feedback.ok(); toast('فُصلت الشاشتان. جرّب لمس شاشتك', { kind: 'ok', ms: 6000 }); } catch (e) { fail(e); }
    paint();
  }

  function poleSection(pole) {
    const save = async (patch) => { await devices.save('pole', patch); await customerDisplay.setPole(await devices.settings('pole')); paint(); };
    return section('شاشة أرقام صغيرة (عمود)',
      h('div', { class: 'list' }, switchRow({ title: 'عندي شاشة أرقام على منفذ COM', sub: 'تعرض السعر والمجموع والباقي بالأرقام', checked: !!pole.on, onchange: (on) => save({ on }) })),
      pole.on ? h('div', null,
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'المنفذ'), targetPicker({ kinds: ['com'], value: pole.path ? { kind: 'com', path: pole.path } : null, onpick: (t) => save({ path: t.path }) })),
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'نوعها'), h('div', { class: 'chips' }, ...POLE_TYPES.map((t) => h('button', { class: `chip ${(pole.type || 'vfd') === t.id ? 'on' : ''}`, type: 'button', onclick: () => save({ type: t.id }) }, t.name)))),
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'السرعة'), h('div', { class: 'chips' }, ...[9600, 2400, 4800, 19200].map((b) => h('button', { class: `chip num ${(pole.baud || 9600) === b ? 'on' : ''}`, type: 'button', onclick: () => save({ baud: b }) }, String(b))))),
        pole.path ? button('جرّب: يجب أن تعرض 123.50', { kind: 'outline', block: true, icon: 'check', onclick: () => customerDisplay.testPole({ ...pole }).then(() => feedback.ok(), fail) }) : null) : null);
  }
  // وُصلت الشاشة أو فُصلت والصفحة مفتوحة: الحالة تتغيّر أمامه
  let seen = null;
  paint();
  const watch = setInterval(async () => {
    if (customerDisplay.mode !== 'screen') return;
    const n = await customerDisplay.screens();
    if (seen !== null && n !== seen && el.isConnected) paint();
    seen = n;
  }, 2000);
  return () => clearInterval(watch);
}

// ---------- طابعة الملصقات ----------
export async function renderLabelPrinter(el) {
  const body = h('div');
  el.append(header('طابعة الملصقات', { back: true }), h('div', { class: 'page' }, body));
  const sample = { name: 'حليب كامل الدسم 1 لتر', barcode: '6291003000010', price: formatMoney(650, base()), copies: 1 };
  async function paint() {
    const s = await labelPrinter.settings();
    const direct = s.target && s.target.kind !== 'dialog';
    const save = async (patch) => { await labelPrinter.save(patch); paint(); };
    const pic = drawLabel(sample, s.size, 2);
    pic.className = 'label-preview';
    const gap = input({ dir: 'ltr', inputmode: 'numeric', value: String(s.gap), onchange: () => { const v = Number(gap.value); if (v >= 0 && v <= 10) save({ gap: v }); } });
    fill(body,
      section('كيف وصّلت الطابعة؟', targetPicker({
        kinds: devices.platform === 'android' ? ['usb', 'bt', 'net'] : devices.kinds.length ? ['win', 'net', 'dialog'] : ['dialog'], value: s.target, onpick: (t) => save({ target: t }),
        dialogHint: 'تطبع من نافذة الطباعة بمقاس الملصق: اختر طابعة الملصقات هناك، وتأكد أن مقاس الورق في تعريفها هو نفس المقاس هنا.',
      }), !s.target && !devices.kinds.length ? button('استعمل نافذة الطباعة', { block: true, onclick: () => save({ target: { kind: 'dialog' } }) }) : null),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'مقاس الملصق (ملم): العرض × الارتفاع'),
        h('div', { class: 'chips' }, ...LABEL_SIZES.map((z) => h('button', { class: `chip num ${z.id === s.size.id ? 'on' : ''}`, type: 'button', onclick: () => save({ size: z.id }) }, `${z.w}×${z.h}`)))),
      direct ? h('div', null,
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'نوع الطابعة'), h('div', { class: 'chips' }, ...LABEL_LANGS.map((l) => h('button', { class: `chip ${l.id === s.lang ? 'on' : ''}`, type: 'button', onclick: () => save({ lang: l.id }) }, l.name)))),
        s.lang === 'tspl' ? field('الفراغ بين ملصق وآخر (ملم)', gap, 'غالبًا 2. إن زحفت الطباعة من ملصق إلى الذي بعده فعدّله.') : null) : null,
      h('div', { class: 'label-stage' }, pic),
      s.target ? button('اطبع ملصق تجربة', { block: true, size: 'lg', icon: 'printer', onclick: () => labelPrinter.print([sample]).then(() => feedback.ok(), fail) }) : null,
      button('ملصقات الأصناف', { kind: 'outline', block: true, icon: 'tag', onclick: () => navigate('/tools/labels') }));
  }
  await paint();
}
