// المندوبون: كل من يبيع خارج المحل — ما حُمّل في سيارته، وما باع وحصّل، والنقد الذي يسلّمه، وما بقي معه.
// صاحب المحل (ومن له التقارير) يرى الكل، والمندوب يرى يومه هو فقط. الحساب في domain/reps.js.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, emptyState, button, input, dataTable } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { isWide } from '../../ui/wide.js';
import { periodRange } from '../../domain/reports.js';
import { localDay } from '../../domain/offers.js';
import { addDays } from '../../domain/dues.js';
import { dayText } from '../../domain/lots.js';
import { formatQty, unit as unitOf } from '../../domain/units.js';
import { whatsappLink } from '../../domain/ledger.js';
import { repsOf, repText } from '../../domain/reps.js';
import { openLink } from '../customers/customers.js';
import { productThumb } from '../products/thumb.js';

const seesAll = () => app.can('reports');
const seesPlace = () => app.can('purchases');

function dayRange(day) {
  const r = periodRange('custom', new Date(), { from: day, to: day });
  const today = localDay();
  return { ...r, label: day === today ? 'اليوم' : day === addDays(today, -1) ? 'أمس' : dayText(day) };
}

/** شريط اختيار اليوم: السابق، التاريخ، التالي. */
function dayBar(day, onPick) {
  const today = localDay();
  const date = input({ type: 'date', dir: 'ltr', value: day, max: today, class: 'input rep-date', 'aria-label': 'اليوم' });
  date.addEventListener('change', () => { if (date.value && date.value <= today) onPick(date.value); });
  return h('div', { class: 'rep-days' },
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'اليوم السابق', onclick: () => onPick(addDays(day, -1)) }, icon('chevron', 20)),
    date,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'اليوم التالي', disabled: day >= today, onclick: () => onPick(addDays(day, 1)) }, icon('chevron', 20)));
}

export function renderReps(el, params) {
  const mine = app.user && !app.user.owner && repsOf(app.shop?.settings?.staff).find((m) => m.id === app.user.id);
  if (!seesAll()) {
    if (!mine) { navigate('/', { replace: true }); return undefined; }
    return renderRep(el, mine, params);
  }
  if (params.id) {
    const m = repsOf(app.shop?.settings?.staff).find((x) => x.id === params.id);
    if (!m) { navigate('/reps', { replace: true }); return undefined; }
    return renderRep(el, m, params);
  }
  return renderList(el);
}

// ============ كل المندوبين ============
function renderList(el) {
  let day = localDay();
  const body = h('div');
  const bar = h('div');
  el.append(header('المندوبون', { back: true }), h('div', { class: 'page' }, bar, body));
  const owner = !app.staff || !!app.user?.owner;

  async function load() {
    const members = app.reps.list();
    fill(bar, members.length ? dayBar(day, (d) => { day = d; load(); }) : null);
    if (!members.length) {
      fill(body, emptyState('truck', 'لا مندوبين بعد', 'المندوب يبيع خارج المحل من بضاعة سيارته، ويحصّل الديون، وأنت ترى يومه هنا.'),
        h('ul', { class: 'feature-list' },
          h('li', null, 'أضف موظفًا دوره «مندوب مبيعات»، وتُنشأ سيارته مخزنًا باسمه'),
          h('li', null, 'حمّل سيارته من المحل، ويبيع من جواله حتى بلا إنترنت'),
          h('li', null, 'آخر النهار: كم باع، وكم نقدًا يسلّمك، وماذا بقي معه')),
        owner ? button('أضف مندوبًا', { block: true, size: 'lg', icon: 'plus', onclick: () => navigate('/settings/staff?new=rep') }) : null);
      return;
    }
    const range = dayRange(day);
    const days = await app.reps.days(members, range);
    const rows = members.map((m) => ({ m, d: days.get(m.id) })).sort((a, b) => b.d.net - a.d.net);
    const total = (k) => rows.reduce((a, r) => a + r.d[k], 0);
    fill(body,
      h('div', { class: 'balance-card clear' },
        h('div', { class: 'hero-label' }, `باع المندوبون — ${range.label}`), h('div', { class: 'hero-value' }, money(total('net'))),
        h('div', { class: 'hero-mini-label' }, 'نقدًا معهم ', money(total('handover')), ' · على الحساب ', money(total('credit')))),
      h('div', { class: 'list' }, ...rows.map(({ m, d }) => h('button', { class: 'row row-tap', type: 'button', onclick: () => navigate(`/reps?id=${m.id}&day=${day}`) },
        h('span', { class: 'person-av sm' }, m.name.charAt(0)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, m.name),
          h('span', { class: 'row-sub' }, d.count ? `${d.count} فاتورة` : 'لم يبع', d.handover ? [' · يسلّم ', money(d.handover)] : null, m.place ? ` · ${d.left} صنف في سيارته` : ' · يبيع من المحل')),
        h('span', { class: 'row-end' }, money(d.net)), icon('chevron', 20)))),
      owner ? button('أضف مندوبًا', { kind: 'outline', block: true, icon: 'plus', onclick: () => navigate('/settings/staff?new=rep') }) : null);
  }
  load();
  return bus.on('data', (e) => { if (['invoices', 'payments', 'movements', 'shops'].some((t) => e.tables.includes(t))) load(); });
}

// ============ يوم مندوب ============
function renderRep(el, m, params) {
  let day = /^\d{4}-\d{2}-\d{2}$/.test(params.day || '') && params.day <= localDay() ? params.day : localDay();
  const self = app.user?.id === m.id;
  const bar = h('div');
  const body = h('div');
  el.append(header(self ? 'يومي وسيارتي' : m.name, { back: true }), h('div', { class: 'page' }, bar, body));

  async function load() {
    fill(bar, dayBar(day, (d) => { day = d; load(); }));
    const range = dayRange(day);
    const [days, products, car] = await Promise.all([app.reps.days([m], range), app.db.products.toArray(), m.place ? app.db.branches.get(m.place) : null]);
    const d = days.get(m.id);
    const prod = new Map(products.map((p) => [p.id, p]));
    const now = day === localDay();
    const kv = (label, v, cls = '') => h('div', { class: `rc-kv ${cls}` }, h('span', null, label), money(v));
    const share = () => openLink(whatsappLink(self ? app.shop.phone : '', repText({
      shopName: app.shop.name, name: m.name, label: range.label, day: d, names: new Map(products.map((p) => [p.id, p.name])), currency: app.shop?.base_currency || 'ILS',
    })));
    fill(body,
      h('div', { class: 'balance-card clear' },
        h('div', { class: 'hero-label' }, self ? `نقدًا معك من بيع ${range.label}` : `نقدًا يسلّمه — ${range.label}`), h('div', { class: 'hero-value' }, money(d.handover)),
        h('div', { class: 'hero-mini-label' } , self ? 'بعت ' : 'باع ', money(d.net), ` في ${d.count} فاتورة`)),
      h('div', { class: 'card rep-sum' },
        kv('المبيعات', d.sales), d.returns ? kv('مرتجعات', -d.returns) : null,
        kv(self ? 'قبضته نقدًا' : 'قبضه نقدًا', d.cash), d.app ? kv('تحويل ومحفظة', d.app) : null, d.credit ? kv('على حساب الزبائن', d.credit) : null,
        d.collected ? kv(self ? 'ديون حصّلتها (ضمن ما قبضته)' : 'ديون حصّلها (ضمن ما قبضه)', d.collected) : null, d.spent ? kv('مصروف من النقد', -d.spent) : null,
        kv(self ? 'تسلّمه نقدًا' : 'يسلّمه نقدًا', d.handover, 'strong')),
      car && !car.deleted ? h('div', { class: 'section' },
        h('h2', { class: 'section-title' }, `بضاعة ${car.name}`),
        seesPlace() && now ? h('div', { class: 'product-actions' },
          button('حمّل السيارة', { icon: 'truck', onclick: () => navigate(`/inventory/transfer?to=${car.id}`) }),
          d.left ? button('رجّع الباقي للمحل', { kind: 'outline', icon: 'store', onclick: () => unload(car) }) : null,
          button('عُدّ ما فيها', { kind: 'outline', icon: 'clipboard', onclick: () => navigate(`/inventory/warehouse?id=${car.id}`) })) : null,
        d.items.length ? carTable(d, prod) : emptyState('box', 'السيارة فارغة', seesPlace() ? 'اضغط «حمّل السيارة» وانقل إليها بضاعة من المحل.' : 'اطلب من صاحب المحل أن يحمّل سيارتك من التطبيق.'))
        : h('p', { class: 'muted' }, self ? 'تبيع من بضاعة المحل.' : 'يبيع من بضاعة المحل. لتتابع بضاعة سيارته، اختر له سيارة من بطاقته في «الموظفون».'),
      h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: share }, icon('receipt', 22), h('span', null, self ? 'أرسل يومك لصاحب المحل' : 'أرسل الملخص على واتساب')),
      app.can('reports') ? button('فواتيره', { kind: 'text', block: true, icon: 'receipt', onclick: () => navigate(`/invoices?staff=${m.id}`) }) : null);
  }

  /** ما حُمّل وبيع ورجع وبقي، سطرًا لكل صنف. */
  function carTable(d, prod) {
    const rows = d.items.map((r) => ({ ...r, p: prod.get(r.product_id) })).filter((r) => r.p);
    const q = (v) => (v ? h('span', { class: 'num' }, formatQty(v)) : h('span', { class: 'muted' }, '—'));
    if (isWide()) {
      const col = (key, label) => ({ key, label, num: true, by: (r) => r[key], cell: (r) => q(r[key]) });
      return dataTable({ rows, columns: [
        { key: 'name', label: 'الصنف', grow: true, by: (r) => r.p.name, cell: (r) => h('span', { class: 'dt-name' }, productThumb(r.p, 36), h('span', null, r.p.name)) },
        col('start', 'كان فيها'), col('loaded', 'حُمّل'), col('sold', 'باع'), col('back', 'رجع للمحل'), col('left', 'بقي')] });
    }
    return h('div', { class: 'list' }, ...rows.slice(0, 300).map((r) => h('div', { class: 'row' },
      productThumb(r.p, 40),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.p.name),
        h('span', { class: 'row-sub' }, [r.start ? `كان ${formatQty(r.start)}` : null, r.loaded ? `حُمّل ${formatQty(r.loaded)}` : null, r.sold ? `باع ${formatQty(r.sold)}` : null, r.back ? `رجع ${formatQty(r.back)}` : null, r.other ? `تصحيح ${formatQty(r.other)}` : null].filter(Boolean).join(' · '))),
      h('span', { class: `stock-badge ${r.left < 0 ? 'low' : ''}` }, num(formatQty(r.left)), h('small', null, unitOf(r.p.unit).short)))));
  }

  async function unload(car) {
    const lines = await app.reps.carLines(car.id);
    if (!lines.length) { toast('لا شيء في السيارة', { kind: 'info' }); return; }
    let busy = false;
    const all = async (close) => {
      if (busy) return;
      busy = true;
      try { const r = await app.inventory.transfer({ from: car.id, to: null, lines, note: `رجع من ${car.name}` }); feedback.ok(); close(); toast(`رجع ${r.count} صنف إلى المحل`, { kind: 'ok' }); }
      catch (err) { busy = false; feedback.error(); toast(err.message || 'تعذّر النقل', { kind: 'error', ms: 4000 }); }
    };
    openSheet((close) => h('div', null,
      h('p', { class: 'muted' }, `كل ما في «${car.name}» (${lines.length} صنف) يرجع إلى مخزون المحل. ناقص عن المكتوب؟ «عُدّ ما فيها» أولًا، فيظهر النقص عليه لا على المحل.`),
      button(`رجّع ${lines.length} صنف`, { block: true, size: 'lg', icon: 'store', onclick: () => all(close) }),
      button('اختر ما يرجع', { kind: 'outline', block: true, onclick: () => { close(); navigate(`/inventory/transfer?from=${car.id}`); } })), { title: 'رجّع الباقي للمحل' });
  }

  load();
  return bus.on('data', (e) => { if (['invoices', 'payments', 'movements', 'expenses', 'branches'].some((t) => e.tables.includes(t))) load(); });
}
