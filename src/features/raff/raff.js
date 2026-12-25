// متجر رفّ: ربط المحل بمتجره الإلكتروني على رفّ (raffy.sbs).
//   /raff           الربط بكود، حالة النشر، واختيارات النشر (لصاحب المحل ومن له الإعدادات)
//   /raff/products  أي الأصناف تظهر في المتجر
//   /raff/orders    طلبات المتجر الجديدة ← فاتورة بضغطة (لكل من يبيع)
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, switchRow, emptyState, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { whatsappLink } from '../../domain/ledger.js';
import { searchProducts } from '../../domain/product.js';
import { isPicked, publicPrice, orderLabel, ago, toMinor } from '../../domain/raff.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { openLink } from '../customers/customers.js';
import { productThumb } from '../products/thumb.js';

const RAFF_APP = 'https://raffy.sbs/app/cashier';
const PAGE = 60;

// ============ الربط والحالة ============
export function renderRaff(el) {
  const body = h('div');
  el.append(header('متجر رفّ', { back: true }), h('div', { class: 'page' }, body));
  let busy = false;

  function paintUnlinked() {
    const code = input({ inputmode: 'numeric', dir: 'ltr', maxlength: 12, placeholder: '0000 0000', class: 'input input-xl raff-code', autocomplete: 'one-time-code' });
    const go = button('اربط متجري', { block: true, size: 'lg', icon: 'check', onclick: link });
    async function link() {
      if (busy) return;
      busy = true;
      go.disabled = true;
      try {
        const store = await app.raff.link(code.value);
        feedback.ok();
        toast(`رُبط بمتجر «${store.name}» — أصنافك تُنشر الآن`, { kind: 'ok', ms: 5000 });
        paint();
      } catch (e) {
        feedback.error();
        toast(e.message || 'تعذّر الربط', { kind: 'error', ms: 6000 });
      } finally { busy = false; go.disabled = false; }
    }
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') link(); });
    fill(body,
      h('div', { class: 'acc-card acc-info' }, h('span', { class: 'acc-ic' }, icon('store', 30)),
        h('div', null, h('strong', null, 'محلك يبيع على الإنترنت أيضًا'),
          h('span', null, 'رفّ متجر إلكتروني برابط واحد: الزبون يتصفح أصنافك ويطلب من جواله. اربطه بالكاشير مرة واحدة، والباقي يحدث وحده.'))),
      h('div', { class: 'list section' },
        h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('box', 22)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'أصنافك تُنشر بضغطة'), h('span', { class: 'row-sub' }, 'الاسم والسعر والصورة والتصنيف من الكاشير — بلا إدخال ثانٍ'))),
        h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('check', 22)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'المتوفر فقط يُطلب'), h('span', { class: 'row-sub' }, 'صنف نفد في المحل يصير «غير متوفر» في المتجر، ويعود حين تشتريه'))),
        h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('receipt', 22)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'الطلب يصير فاتورة'), h('span', { class: 'row-sub' }, 'طلب المتجر يظهر هنا وتحوّله إلى فاتورة بضغطة: المخزون والصندوق يتحدّثان')))),
      h('h2', { class: 'section-title' }, 'اربط الآن'),
      h('ol', { class: 'raff-steps' },
        h('li', null, 'افتح تطبيق رفّ ← المزيد ← «الربط مع دفترة كاشير».'),
        h('li', null, 'اضغط «اربط الكاشير» فيظهر كود من 8 أرقام.'),
        h('li', null, 'اكتب الكود هنا:')),
      field('كود الربط', code),
      go,
      h('p', { class: 'muted small center' }, 'ليس عندك متجر على رفّ؟ ',
        h('button', { class: 'link-btn', type: 'button', onclick: () => openLink('https://raffy.sbs/signup') }, 'أنشئه مجانًا في دقائق')),
    );
  }

  function statusCard() {
    const s = app.raff.status;
    const c = app.raff.config;
    const line = s.state === 'syncing' ? 'يُنشر الآن…'
      : s.state === 'offline' ? 'لا إنترنت — يُنشر حين يعود'
        : s.state === 'error' ? (s.error || 'تعذّر النشر — سنحاول من جديد')
          : s.lastAt ? `آخر نشر ${ago(s.lastAt)}` : 'جاهز';
    return h('div', { class: 'raff-card' },
      h('div', { class: 'raff-head' }, h('span', { class: 'acc-ic' }, icon('store', 28)),
        h('div', { class: 'row-main' }, h('strong', null, c.name || 'متجرك على رفّ'), h('span', { class: `raff-state ${s.state === 'error' ? 'bad' : ''}` }, line))),
      h('div', { class: 'raff-nums' },
        h('div', null, h('b', { class: 'num' }, String(s.published || 0)), h('span', null, 'صنف في المتجر')),
        h('div', null, h('b', { class: 'num' }, String(s.newOrders || 0)), h('span', null, 'طلب جديد'))),
      s.left > 0 ? h('div', { class: 'acc-card acc-warn raff-limit' }, icon('alert', 24), h('div', null,
        h('strong', null, `${s.left} صنف لم يُنشر`),
        h('span', null, `الباقة المجانية في رفّ تتسع لـ ${s.limit ?? 15} منتجًا. اختر أهم أصنافك من «أصناف المتجر»، أو افتح الباقة المدفوعة في تطبيق رفّ لنشرها كلها.`))) : null,
    );
  }

  function paintLinked() {
    const c = app.raff.config;
    fill(body,
      statusCard(),
      h('div', { class: 'product-actions' },
        button(`طلبات المتجر${app.raff.status.newOrders ? ` (${app.raff.status.newOrders})` : ''}`, { icon: 'receipt', onclick: () => navigate('/raff/orders') }),
        button('افتح المتجر', { kind: 'outline', icon: 'store', onclick: () => openLink(c.url) })),
      c.url ? h('div', { class: 'catalog-link num' }, c.url) : null,
      c.url ? h('div', { class: 'product-actions' },
        button('أرسل الرابط واتساب', { kind: 'outline', icon: 'chat', onclick: () => openLink(whatsappLink('', `تصفّح أصناف ${app.shop.name} وأسعارها واطلب من جوالك 👇\n${c.url}`)) }),
        button('انسخ الرابط', { kind: 'outline', icon: 'copy', onclick: copy })) : null,
      h('h2', { class: 'section-title' }, 'ما يُنشر'),
      h('div', { class: 'list section' },
        switchRow({
          title: '«متوفر» حسب المخزون',
          sub: c.stock ? 'صنف كميته صفر يظهر «غير متوفر» ولا يُطلب' : 'مطفأ — كل الأصناف متوفرة دائمًا',
          checked: c.stock,
          onchange: async (on) => { await app.raff.setOptions({ stock: on }); paint(); },
        }),
        h('button', { class: 'row row-tap', type: 'button', onclick: () => navigate('/raff/products') },
          h('span', { class: 'row-ic' }, icon('box', 22)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'أصناف المتجر'),
            h('span', { class: 'row-sub' }, c.publish === 'picked' ? `أصناف اخترتها (${c.ids.length})` : c.ids.length ? `كل الأصناف إلا ${c.ids.length}` : 'كل الأصناف التي لها سعر')),
          icon('chevron', 20, 'row-go')),
        switchRow({
          title: 'رمز QR للمتجر على الفاتورة',
          sub: 'كل فاتورة وسند قبض يحمل رمزًا يمسحه الزبون فيفتح متجرك ويطلب من جواله',
          checked: c.receiptQr,
          onchange: (on) => app.raff.setOptions({ receiptQr: on }),
        })),
      h('p', { class: 'muted small' }, 'الاسم والسعر والتصنيف والصورة تتحدّث وحدها بعد أي تغيير هنا. الوصف والعروض والصور الإضافية تضيفها من تطبيق رفّ.'),
      button('انشر الآن', { kind: 'outline', block: true, icon: 'cloud', onclick: async () => {
        if (navigator.onLine === false) { toast('لا إنترنت الآن', { kind: 'error' }); return; }
        await app.raff.run({ force: true });
        toast(app.raff.status.state === 'ok' ? 'المتجر محدَّث' : app.raff.status.error || 'تعذّر النشر', { kind: app.raff.status.state === 'ok' ? 'ok' : 'error' });
      } }),
      button('فك الربط', { kind: 'text', block: true, onclick: confirmUnlink }),
    );
  }

  function confirmUnlink() {
    openSheet((close) => h('div', null,
      h('p', null, 'يتوقف النشر والطلبات بين الكاشير والمتجر. الأصناف المنشورة تبقى في متجرك على رفّ كمنتجات عادية، لكنها لا تتحدّث وحدها.'),
      button('نعم، فك الربط', { kind: 'danger', block: true, onclick: async () => {
        try { await app.raff.unlink(); close(); toast('فُكّ الربط'); paint(); }
        catch (e) { toast(e.message, { kind: 'error' }); }
      } }),
      button('تراجع', { kind: 'text', block: true, onclick: close })), { title: 'فك الربط مع رفّ؟' });
  }

  async function copy() {
    const url = app.raff.config.url;
    try { await navigator.clipboard.writeText(url); feedback.ok(); toast('نُسخ الرابط', { kind: 'ok' }); }
    catch { toast(url, { ms: 8000 }); }
  }

  function paint() { if (app.raff.linked) paintLinked(); else paintUnlinked(); }
  paint();
  app.raff.probe({ force: true });
  let wasLinked = app.raff.linked;
  const off = bus.on('raff', () => {
    // لا نعيد رسم شاشة الربط والمستخدم يكتب الكود
    if (app.raff.linked || wasLinked) paint();
    wasLinked = app.raff.linked;
  });
  if (app.raff.linked) app.raff.run();
  return () => off();
}

export { RAFF_APP };

// ============ أصناف المتجر ============
export function renderRaffProducts(el) {
  let all = [];
  let query = '';
  let shown = PAGE;
  const base = app.shop?.base_currency || 'ILS';
  const rates = app.shop?.settings?.rates || {};
  const search = input({ type: 'search', placeholder: 'ابحث باسم الصنف', oninput: (e) => { query = e.target.value; shown = PAGE; paintList(); } });
  const modeBox = h('div');
  const count = h('div', { class: 'list-count muted small' });
  const list = h('div', { class: 'list' });
  const more = h('div');
  el.append(header('أصناف المتجر', { back: true }), h('div', { class: 'page' },
    modeBox, h('div', { class: 'search-row' }, icon('search', 20), search), count, list, more));

  const publishable = (p) => !p.parent_id && publicPrice(p, { base, rates }) !== null;

  function paintMode() {
    const c = app.raff.config;
    const chip = (id, label) => h('button', { class: `chip ${c.publish === id ? 'on' : ''}`, type: 'button', onclick: async () => {
      if (c.publish === id) return;
      // تبديل الطريقة يبدأ من صفحة بيضاء: «الكل» بلا استثناء، أو «ما أختاره» بلا شيء
      await app.raff.setOptions({ publish: id, ids: [] });
      paintMode(); paintList();
    } }, label);
    fill(modeBox, h('div', { class: 'chips' }, chip('all', 'كل الأصناف'), chip('picked', 'ما أختاره فقط')),
      h('p', { class: 'muted small' }, c.publish === 'all'
        ? 'كل صنف له سعر يظهر في المتجر. أطفئ ما لا تريد عرضه.'
        : 'لا يظهر في المتجر إلا ما تشغّله هنا — مناسب للباقة المجانية في رفّ (15 منتجًا).'));
  }

  function paintList() {
    const c = app.raff.config;
    const rows = searchProducts(all, query);
    const on = all.filter((p) => isPicked(c, p.id)).length;
    count.textContent = `${on} من ${all.length} في المتجر`;
    fill(list, ...rows.slice(0, shown).map((p) => {
      const sw = h('input', { type: 'checkbox', class: 'switch-input', checked: isPicked(c, p.id), onchange: async (e) => {
        await app.raff.setPicked(p.id, e.target.checked);
        const cc = app.raff.config;
        count.textContent = `${all.filter((x) => isPicked(cc, x.id)).length} من ${all.length} في المتجر`;
      } });
      return h('label', { class: 'row row-tap switch-row' }, productThumb(p, 40),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name),
          h('span', { class: 'row-sub' }, money(p.sell_price, p.currency), p.qty > 0 ? null : h('span', { class: 'raff-out' }, ' · الكمية صفر'))),
        sw, h('span', { class: 'switch', 'aria-hidden': 'true' }));
    }));
    if (!rows.length) fill(list, emptyState('box', all.length ? 'لا صنف بهذا الاسم' : 'لا أصناف لها سعر بعد', all.length ? '' : 'أضف أصنافك وأسعارها أولًا، فتظهر هنا.'));
    fill(more, rows.length > shown ? button(`اعرض المزيد (${rows.length - shown})`, { kind: 'outline', block: true, onclick: () => { shown += PAGE; paintList(); } }) : null);
  }

  app.products.list({ families: true }).then((l) => { all = l.filter(publishable); paintMode(); paintList(); });
}

// ============ طلبات المتجر ============
export function renderRaffOrders(el) {
  const body = h('div');
  const refresh = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'تحديث', onclick: () => load() }, icon('refresh', 22));
  el.append(header('طلبات المتجر', { back: true, actions: [refresh] }), h('div', { class: 'page' }, body));
  const base = app.shop?.base_currency || 'ILS';
  let orders = [];

  function paint(loading = false) {
    if (!app.raff.linked) {
      fill(body, emptyState('store', 'المحل غير مربوط بمتجر', 'اربط محلك بمتجره على رفّ فتصلك طلبات الزبائن هنا.',
        app.raff.canManage ? button('اربط متجري', { onclick: () => navigate('/raff') }) : null));
      return;
    }
    if (!orders.length) {
      fill(body, loading ? h('p', { class: 'muted center' }, 'نجلب الطلبات…')
        : emptyState('receipt', 'لا طلبات جديدة', navigator.onLine === false ? 'لا إنترنت الآن — تظهر الطلبات حين يعود.' : 'حين يطلب زبون من متجرك على رفّ يظهر طلبه هنا.'));
      return;
    }
    fill(body, ...orders.map((o) => h('div', { class: 'raff-order' },
      h('div', { class: 'raff-order-head' }, h('strong', null, orderLabel(o)), h('span', { class: 'muted small' }, ago(o.at))),
      h('ul', { class: 'raff-items' }, ...o.items.map((it) => h('li', null,
        h('span', null, num(String(it.qty)), ' × ', it.name),
        it.total == null ? h('span', { class: 'muted' }, 'السعر عند الطلب') : money(toMinor(it.total, base), base)))),
      h('div', { class: 'muted small' },
        o.fulfillment === 'delivery' ? `توصيل إلى ${o.area || ''} — رسوم ${o.fee}` : 'استلام من المحل',
        o.discount ? h('div', null, 'خصم كوبون: ', money(toMinor(o.discount, base), base)) : null,
        o.phone ? h('div', null, 'جوال الزبون: ', num(`+${o.phone}`)) : null,
        o.note ? h('div', null, `ملاحظة: ${o.note}`) : null),
      h('div', { class: 'raff-order-foot' }, h('b', null, money(toMinor(o.total, base), base)),
        h('div', { class: 'raff-order-btns' },
          button('ألغِ', { kind: 'text', onclick: () => cancel(o) }),
          app.can('sell') ? button('حوّله إلى فاتورة', { icon: 'check', onclick: () => navigate(`/sale?raff=${o.id}`) }) : null)),
    )));
  }

  function cancel(o) {
    openSheet((close) => h('div', null,
      h('p', null, 'يُسجَّل الطلب «ملغيًا» في المتجر ويختفي من هنا. لا فاتورة ولا تغيير في المخزون.'),
      button('نعم، ألغِ الطلب', { kind: 'danger', block: true, onclick: async () => { await app.raff.closeOrder(o.id, 'cancelled'); close(); toast('أُلغي الطلب'); load(true); } }),
      button('تراجع', { kind: 'text', block: true, onclick: close })), { title: `إلغاء ${orderLabel(o)}؟` });
  }

  async function load(cached = false) {
    orders = await app.raff.orders({ cached: true });
    paint(!cached && !orders.length);
    if (cached) return;
    orders = await app.raff.orders();
    paint();
  }
  load();
  const t = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, 45_000);
  return () => clearInterval(t);
}

/** لافتة الرئيسية: «طلبات جديدة من متجرك» — تظهر لمن يبيع ما دام هناك طلب لم يُخدَم. */
export function raffBanner() {
  const box = h('div');
  const paint = () => {
    const n = app.raff && app.raff.linked ? app.raff.status.newOrders : 0;
    fill(box, n && app.can('sell') ? h('button', { class: 'lic-banner lic-info', type: 'button', onclick: () => navigate('/raff/orders') },
      icon('store', 26),
      h('span', { class: 'row-main' }, h('strong', null, n === 1 ? 'طلب جديد من متجرك على رفّ' : `${n} طلبات جديدة من متجرك على رفّ`), h('span', null, 'حوّله إلى فاتورة بضغطة')),
      h('span', { class: 'lic-cta' }, 'افتح')) : null);
  };
  paint();
  app.bus.on('raff', paint);
  return box;
}
