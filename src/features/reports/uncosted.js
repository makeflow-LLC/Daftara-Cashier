// «مبيعات بلا تكلفة»: ما بيع ولا يُعرف كم كلّف (صنف كُتب باليد، مبلغ بلا صنف، صنف مسجّل بلا سعر تكلفة). لا يدخل الربح
// حتى تُحدَّد تكلفته هنا مرة واحدة: كم كلّفت الواحدة، أو نسبة الربح، أو «خدمة». فيُحسب ربح ما بيع منه من قبل ومن بعد.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, button, input, field, money, row } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney, parseMoney, CURRENCIES } from '../../domain/currency.js';
import { parseDecimal, formatDecimal } from '../../domain/money.js';
import { formatQty, unit as unitOf } from '../../domain/units.js';
import { buildReport, periodRange } from '../../domain/reports.js';
import { costBook, withItemCost, ALL_PROFIT } from '../../domain/costing.js';
import { CUSTOM_NAME } from '../../domain/cart.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { loadData } from './reports.js';

const cur = () => app.shop?.base_currency || 'ILS';
const PERIODS = [['today', 'اليوم'], ['week', '7 أيام'], ['month', 'هذا الشهر'], ['lastMonth', 'الشهر الماضي'], ['year', 'هذه السنة'], ['lastYear', 'السنة الماضية']];

/** سطر في الرئيسية. */
export function uncostedRow(amount, path) {
  return row({ icon: 'alert', tone: 'warn', title: ['مبيعات بـ ', num(formatMoney(amount, cur())), ' ليست في الربح'], sub: 'لا تكلفة مسجّلة لها — اضغط وحدّدها مرة واحدة', onclick: () => navigate(path) });
}
/** شريط في التقارير، أو null إن كان لكل ما بيع تكلفة. */
export function uncostedNotice(amount, path) {
  if (!(amount > 0)) return null;
  return h('button', { class: 'notice-row warn', type: 'button', onclick: () => navigate(path) }, icon('alert', 22),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'مبيعات بـ ', num(formatMoney(amount, cur())), ' بلا تكلفة'),
      h('span', { class: 'row-sub' }, 'لا يُعرف كم كلّفتك، فلم تُحسب ربحًا. حدّد تكلفتها مرة واحدة')), icon('chevron', 18));
}

const pct = (bp) => `${formatDecimal(bp, 2, { trim: true })}%`;

/** ورقة تحديد التكلفة. it: { product_id, name, qty?, amount? }، entry: المحدَّد من قبل. */
function costSheet(it, entry = null) {
  const product = !!it.product_id;
  const mixed = !product && it.name === CUSTOM_NAME; // أشياء مختلفة باسم واحد: لا تكلفة واحدة لها
  const canCost = !mixed && (!product || (app.can('products') && (!it.currency || it.currency === cur())));
  let how = entry ? (entry.c ? 'cost' : entry.m === ALL_PROFIT ? 'service' : 'margin') : canCost ? 'cost' : 'margin';
  const cost = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0', value: entry?.c ? formatDecimal(entry.c, CURRENCIES[cur()].minor, { trim: true, group: false }) : '' });
  const margin = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '15', value: entry && !entry.c && entry.m !== ALL_PROFIT ? formatDecimal(entry.m, 2, { trim: true, group: false }) : '' });
  let past = !entry; // ما حُدّد من قبل: التغيير من اليوم (تغيّر السعر) أو تصحيح لكل ما سبق
  const when = h('div', { class: 'chips cost-box' });
  const chips = h('div', { class: 'chips' }), box = h('div', { class: 'cost-box' });
  const paint = () => {
    const opt = (k, label) => h('button', { class: `chip ${how === k ? 'on' : ''}`, type: 'button', onclick: () => { how = k; paint(); } }, label);
    fill(chips, canCost ? opt('cost', 'أعرف التكلفة') : null, opt('margin', 'نسبة الربح'), opt('service', 'خدمة: كله ربح'));
    if (entry) fill(when, ...[[false, 'تغيّرت من اليوم'], [true, 'صحّح كل ما سبق']].map(([v, label]) => h('button', { class: `chip ${past === v ? 'on' : ''}`, type: 'button', onclick: () => { past = v; paint(); } }, label)));
    fill(box, how === 'cost' ? field(product ? `كم كلّفك ${unitOf(it.unit).name} واحد؟` : 'كم كلّفتك الواحدة؟', cost, product ? 'تُحفظ في بطاقة الصنف.' : 'تُقترح وحدها حين تكتب الاسم نفسه، وتغيّرها وأنت تبيع متى شئت.')
      : how === 'margin' ? field('كم ربحك من كل 100؟ (%)', margin, 'تقريبًا: بعت بـ 100 وكلّفتك 85 ← اكتب 15.')
        : h('p', { class: 'muted' }, 'شيء لا تشتريه لتبيعه: طباعة، صيانة، حلاقة، توصيل. ثمنه كله ربح.'));
  };
  paint();
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const bad = (el, text) => { feedback.error(); toast(text, { kind: 'error' }); el.focus(); };
      const c = how === 'cost' ? parseMoney(cost.value || '', cur()) : null;
      const m = how === 'service' ? ALL_PROFIT : how === 'margin' ? parseDecimal(margin.value || '', 2) : null;
      if (how === 'cost' && !(c > 0)) return bad(cost, 'اكتب التكلفة');
      if (how === 'margin' && !(margin.value.trim() && m >= 0 && m < ALL_PROFIT)) return bad(margin, 'اكتب نسبة بين 0 و 99');
      busy = true;
      try {
        if (product && c) {
          const p = await app.db.products.get(it.product_id);
          if (!p || p.deleted) throw new Error('الصنف محذوف — اكتب نسبة الربح بدل التكلفة');
          await app.products.setToday([{ id: p.id, cost: c }]);
        }
        await app.updateShopSettings({ itemCosts: withItemCost(app.shop.settings, it, c ? { c } : { m }, past ? null : localDay()) });
        feedback.ok(); close();
        toast(`حُسب ربح «${it.name}»`, { kind: 'ok' });
      } catch (err) { busy = false; feedback.error(); toast(err.errors ? Object.values(err.errors)[0] : err.message || 'تعذّر الحفظ', { kind: 'error', ms: 4500 }); }
    },
  },
    it.amount ? h('p', { class: 'muted' }, 'بعت منه ', num(formatQty(it.qty)), ' بـ ', num(formatMoney(it.amount, cur()))) : null,
    chips, box, entry ? when : null,
    button(entry ? 'احفظ' : 'احسب الربح', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    entry ? button('أزل ما حدّدته', { kind: 'text', onclick: async () => { await app.updateShopSettings({ itemCosts: withItemCost(app.shop.settings, it, null) }); close(); toast('أُزيل — ما بيع منه بلا تكلفة لا يُحسب ربحًا', { kind: 'info' }); } }) : null,
  ), { title: it.name });
}

export function renderUncosted(el, params = {}) {
  let kind = PERIODS.some(([k]) => k === params.period) ? params.period : 'month';
  const chips = h('div', { class: 'chips chips-scroll' }), body = h('div');
  el.append(header('مبيعات بلا تكلفة', { back: true }), h('div', { class: 'page' }, chips, body));
  if (!app.can('see_profit')) { chips.hidden = true; fill(body, emptyState('lock', 'هذه الصفحة لمن يرى الأرباح', 'اطلب الصلاحية من صاحب المحل.')); return; }
  let run = 0;
  async function load() {
    const mine = ++run;
    fill(chips, ...PERIODS.map(([k, l]) => h('button', { class: `chip ${kind === k ? 'on' : ''}`, type: 'button', onclick: () => { kind = k; load(); } }, l)));
    const r = buildReport(await loadData(periodRange(kind)));
    if (mine !== run) return;
    const saved = [...costBook(app.shop?.settings)].reverse();
    fill(body,
      r.uncostedItems.length ? h('div', { class: 'section' },
        h('p', { class: 'muted' }, 'بعتها ولا يعرف التطبيق كم كلّفتك، فلم يحسبها ربحًا. اضغط كل واحدة وحدّد تكلفتها: يُحسب ربح ما بعته منها من قبل أيضًا.'),
        h('div', { class: 'list' }, ...r.uncostedItems.map((it) => row({
          icon: it.product_id ? 'box' : 'edit', title: it.name, sub: [num(formatQty(it.qty)), ' ', unitOf(it.unit).short, it.product_id ? ' · صنف بلا سعر تكلفة' : ' · كُتب باليد'],
          end: money(it.amount), onclick: () => costSheet(it),
        })))) : emptyState('check', 'لكل ما بعته تكلفة', 'ربح هذه المدة محسوب كاملًا.'),
      saved.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'ما حدّدته'),
        h('div', { class: 'list' }, ...saved.map(([key, e]) => row({
          icon: 'check', title: e.name || '—', sub: e.c ? ['تكلفة الواحدة ', num(formatMoney(e.c, cur()))] : e.m === ALL_PROFIT ? 'خدمة: كله ربح' : ['ربحك ', num(pct(e.m)), ' من ثمنه'],
          onclick: () => costSheet({ product_id: key.startsWith('p:') ? key.slice(2) : null, name: e.name || '' }, e),
        })))) : null);
  }
  load();
  const off = [bus.on('data', (e) => { if (e.tables.some((t) => ['invoices', 'products', 'shops'].includes(t))) load(); }), bus.on('shop', load)];
  return () => off.forEach((f) => f());
}
