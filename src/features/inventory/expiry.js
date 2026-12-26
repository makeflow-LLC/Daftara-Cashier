// تواريخ الصلاحية بالدفعات: كم بقي من كل تاريخ، وما تفعله بما أوشك (تالف، مرتجع للتاجر، تصحيح التاريخ).
// الحساب في domain/lots.js: البيع يُخصم من الأقرب انتهاءً أولًا.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { input, field, button } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatQty, qtyValue, parseQty, unit as unitOf } from '../../domain/units.js';
import { cleanDay, daysTo, expiryText, dayText } from '../../domain/lots.js';
import { EXPIRY_WARNING_DAYS } from '../../domain/features.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { productThumb } from '../products/thumb.js';

const tone = (days) => (days < 0 ? 'stock-out' : days <= EXPIRY_WARNING_DAYS ? 'stock-low' : '');
const fail = (e) => { feedback.error(); toast(e.errors ? Object.values(e.errors)[0] : e.message || 'تعذّر الحفظ', { kind: 'error', ms: 5000 }); };

/** صف دفعة. x: { p, branch_id, date, qty, undated }، where: اسم المخزن أو null للمحل. */
export function lotRow(x, { where = null, thumb = true, onclick }) {
  const days = x.date ? daysTo(x.date, localDay()) : null;
  return h('button', { class: 'row row-tap lot-row', type: 'button', onclick },
    thumb ? productThumb(x.p, 40) : h('span', { class: 'row-ic' }, icon('calendar', 20)),
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, thumb ? x.p.name : x.date ? num(dayText(x.date)) : 'بلا تاريخ'),
      h('span', { class: 'row-sub' }, x.date ? expiryText(days) : 'لم يُكتب تاريخه عند الشراء', thumb && x.date ? [' · ', num(dayText(x.date))] : null, where ? ` · ${where}` : '')),
    h('span', { class: `stock-badge ${x.date ? tone(days) : ''}` }, h('span', { class: 'num' }, formatQty(x.qty)), h('small', null, unitOf(x.p.unit).short)));
}

/** ما تفعله بدفعة: تالف، مرتجع، تاريخ آخر. x كما في lotRow. */
export async function lotSheet(x, { where = null, onChanged = () => {} } = {}) {
  const from = x.undated ? null : x.date;
  const u = unitOf(x.p.unit);
  const [invoice, all] = await Promise.all([app.can('purchases') ? app.inventory.lotPurchase(x.p.id, from, x.branch_id) : null, app.inventory.productLots(x.p.id)]);
  const others = all.filter((l) => (l.branch_id || null) === (x.branch_id || null) && !l.undated && l.date !== from);
  const act = (ic, title, sub, fn, cls = '') => h('button', { class: `row row-tap pm-act ${cls}`.trim(), type: 'button', onclick: fn },
    h('span', { class: 'row-ic' }, icon(ic, 22)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, title), h('span', { class: 'row-sub' }, sub)));
  openSheet((close) => {
    const go = (fn) => () => { close(); fn(); };
    return h('div', null,
      h('p', { class: 'muted pm-info' }, num(formatQty(x.qty)), ` ${u.short}`, x.date ? [' · ', expiryText(daysTo(x.date, localDay())), ' (', num(dayText(x.date)), ')'] : ' · بلا تاريخ', where ? ` · ${where}` : ''),
      h('div', { class: 'list pm-list' },
        act('trash', 'رميتها أو تلفت', 'تخرج من المخزون وتُحسب خسارة', go(() => qtySheet({ x, title: 'كم رميت؟', label: 'سجّل التالف', run: async (qty) => {
          await app.inventory.damage(x.p.id, qty, x.date && daysTo(x.date, localDay()) < 0 ? 'منتهي الصلاحية' : 'قرب انتهاء الصلاحية', [], { date: from, branchId: x.branch_id });
          return `سُجّل تالف: ${formatQty(qty)} من «${x.p.name}»`;
        }, onChanged })), 'pm-danger'),
        invoice ? act('undo', 'أعِدها إلى التاجر', 'من فاتورة الشراء التي دخلت بها', go(async () => { const { purchaseReturnSheet } = await import('./purchase-return.js'); purchaseReturnSheet(invoice.id, onChanged); })) : null,
        act('edit', x.date ? 'التاريخ غير صحيح' : 'اكتب تاريخها', 'لكل الكمية أو بعضها', go(() => dateSheet(x, from, onChanged))),
        others.length ? act('check', 'ليست على الرف — بِيعت', 'الذي بقي عندك من تاريخ آخر', go(() => soldSheet(x, from, others, onChanged))) : null,
        act('box', 'افتح بطاقة الصنف', 'كل تواريخه وكمياته', go(() => navigate(`/products/edit?id=${x.p.id}`)))));
  }, { title: x.p.name });
}

function qtySheet({ x, title, label, extra = null, run, onChanged }) {
  const q = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', value: qtyValue(x.qty) });
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const qty = parseQty(q.value || '');
      if (busy) return;
      if (!qty || qty <= 0) { feedback.error(); q.focus(); return; }
      busy = true;
      try { const msg = await run(qty); feedback.ok(); close(); toast(msg, { kind: 'ok' }); onChanged(); } catch (err) { busy = false; fail(err); }
    },
  }, extra, field(`الكمية (${unitOf(x.p.unit).name})`, q), button(label, { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title });
}

function dateSheet(x, from, onChanged) {
  const d = input({ type: 'date', dir: 'ltr', value: x.date || '' });
  qtySheet({ x, title: 'تاريخ الانتهاء الصحيح', label: 'احفظ التاريخ', extra: field('تاريخ الانتهاء', d), onChanged, run: async (qty) => {
    const to = cleanDay(d.value);
    if (!to) throw new Error('اختر التاريخ');
    await app.inventory.redate(x.p.id, { from, to, qty, branchId: x.branch_id });
    return `${formatQty(qty)} من «${x.p.name}» تنتهي ${dayText(to)}`;
  } });
}

function soldSheet(x, from, others, onChanged) {
  let to = others[0].date;
  const chips = h('div', { class: 'chips' });
  const paint = () => fill(chips, ...others.map((l) => h('button', { class: `chip num ${to === l.date ? 'on' : ''}`, type: 'button', onclick: () => { to = l.date; paint(); } }, dayText(l.date))));
  paint();
  qtySheet({ x, title: 'كم منها ليس على الرف؟', label: 'صحّح', extra: h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الموجود فعلًا تاريخه'), chips), onChanged, run: async (qty) => {
    await app.inventory.redate(x.p.id, { from, to, qty, branchId: x.branch_id });
    return 'صُحّحت التواريخ — الكمية كما هي';
  } });
}

/** قائمة دفعات صنف في بطاقته. ترجع عنصرًا يرسم نفسه (مخفيّ إن لم يكن له ما يُعرض). */
export function lotsBox(product) {
  const list = h('div', { class: 'list' });
  const el = h('div', { class: 'field', hidden: true }, h('span', { class: 'field-label' }, 'الموجود حسب تاريخ الانتهاء'), list);
  async function load() {
    const [lots, whs] = await Promise.all([app.inventory.productLots(product.id), app.inventory.warehouses()]);
    const names = new Map(whs.map((w) => [w.id, w.name]));
    const rows = lots.filter((l) => !l.branch_id || names.has(l.branch_id)).map((l) => ({ ...l, p: product }));
    el.hidden = !rows.length;
    fill(list, ...rows.map((x) => lotRow(x, { thumb: false, where: x.branch_id ? names.get(x.branch_id) : whs.length ? 'المحل' : null, onclick: () => lotSheet(x, { where: names.get(x.branch_id) || null, onChanged: load }) })));
  }
  load();
  return el;
}
