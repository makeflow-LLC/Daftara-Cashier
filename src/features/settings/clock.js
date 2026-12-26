// «ساعة الجهاز غير مضبوطة»: لافتة في الرئيسية على الجهاز الغلط نفسه، وعلى جهاز سليم تصله فواتير بوقت لم يأتِ بعد.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button } from '../../ui/components.js';
import { openSheet } from '../../ui/overlay.js';
import { isDesktop } from '../../ui/keyscan.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { startOfDay } from '../../core/queries.js';
import { ownClock, aheadInvoices } from '../../domain/clock.js';

const PC = ['اضغط بزر الفأرة الأيمن على الساعة في أسفل الشاشة ← «ضبط التاريخ والوقت» (Adjust date and time).', 'في «المنطقة الزمنية» (Time zone) اختر بلدك: لفلسطين اختر السطر الذي فيه Hebron (الخليل).', 'شغّل «ضبط الوقت تلقائيًا» (Set time automatically) واضغط «المزامنة الآن» (Sync now)، وتأكد أن الساعة صارت مثل ساعة جوالك.'];
const PHONE = ['افتح إعدادات الجوال ← «التاريخ والوقت».', 'شغّل «تلقائي» للوقت وللمنطقة الزمنية، أو اختر بلدك بنفسك.'];

function zoneName() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}

function openFix(own, other) {
  const zone = own ? zoneName() : '';
  const list = (steps) => h('ol', { class: 'clock-steps' }, ...steps.map((s) => h('li', null, s)));
  openSheet((close) => h('div', null,
    h('p', null, own
      ? `وقت هذا الجهاز ${own.ahead ? 'متقدم' : 'متأخر'} ${own.gap} عن الوقت الصحيح. قد ترى الساعة صحيحة والغلط في المنطقة الزمنية.`
      : `${other.count === 1 ? 'فاتورة مسجّلة' : `${other.count} من الفواتير مسجّلة`} بوقت لم يأتِ بعد، من ${where(other)}. قد تظهر الساعة عليه صحيحة والغلط في المنطقة الزمنية.`),
    h('p', { class: 'muted' }, 'لهذا يختلف «مبيعات اليوم» بين أجهزتك: كل فاتورة تُحفظ بوقت الجهاز الذي سجّلها.'),
    zone ? h('p', { class: 'muted' }, 'المنطقة الزمنية المختارة الآن: ', h('bdi', { dir: 'ltr' }, zone)) : null,
    h('p', null, 'أغلق الصندوق أولًا، ثم على ', own ? 'هذا الجهاز' : 'ذلك الجهاز', ':'),
    own ? list(isDesktop() ? PC : PHONE) : [h('strong', null, 'حاسوب'), list(PC), h('strong', null, 'جوال'), list(PHONE)],
    // الإغلاق سُجّل بالوقت المتقدم: بلا فتح جديد لا يُحسب نقد بقية اليوم في الدرج (cash/repo.js: open → after)
    h('p', null, h('strong', null, 'بعد ضبطها أغلق التطبيق وافتحه، ثم افتح الصندوق من جديد بالمبلغ الموجود في الدرج.')),
    h('p', { class: 'muted small' }, 'الفواتير الجديدة تُسجَّل صحيحة، وما سُجّل قبلها يبقى بوقته القديم، ومبالغه سليمة. لذلك يصحّ رقم «مبيعات اليوم» من الغد.'),
    button('فهمت', { block: true, onclick: () => close() })), { title: own ? 'اضبط ساعة الجهاز' : 'جهاز ساعته غير مضبوطة' });
}

const where = (o) => (o.devices.length === 1 ? `الجهاز ${o.devices[0]}` : o.devices.length ? `الأجهزة ${o.devices.join(' و')}` : 'جهاز آخر');

export function clockBanner() {
  const box = h('div');
  let gone = false;
  const paint = async () => {
    const own = ownClock(app.clockSkew);
    const list = own ? [] : await app.db.invoices.where('created_at').aboveOrEqual(startOfDay().toISOString()).toArray();
    const other = own ? null : aheadInvoices(list.filter((i) => !i.deleted));
    if (gone) return;
    fill(box, own || other ? h('button', { class: 'lic-banner lic-warn clock-banner', type: 'button', onclick: () => openFix(own, other) },
      icon('clock', 26),
      h('span', { class: 'row-main' },
        h('strong', null, own ? 'ساعة هذا الجهاز غير مضبوطة' : `ساعة ${where(other)} غير مضبوطة`),
        h('span', null, own ? `${own.ahead ? 'متقدمة' : 'متأخرة'} ${own.gap}، فتختلف «مبيعات اليوم» بين أجهزتك` : 'فواتيره بوقت لم يأتِ بعد، فتختلف «مبيعات اليوم» بين أجهزتك')),
      icon('chevron', 20)) : null);
  };
  const safe = () => paint().catch((e) => console.warn('clock', e));
  safe();
  const offs = [bus.on('clock', safe), bus.on('data', (e) => { if (e.tables.includes('invoices')) safe(); })];
  box.cleanup = () => { gone = true; offs.forEach((f) => f()); };
  return box;
}
