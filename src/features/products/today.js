// صفحة «أسعار اليوم»: تكلفة اليوم وسعر بيعه لما يتغير كل يوم، بلا فتح بطاقة كل صنف. بيع الأيام السابقة يبقى بتكلفته.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, button, input, row } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney, parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { unit as unitOf } from '../../domain/units.js';
import { searchProducts, marginBp } from '../../domain/product.js';
import { isModel } from '../../domain/variants.js';
import { dailyRows, dailyIds, dailyChanges, DAILY_MAX } from '../../domain/today.js';
import { app } from '../../core/app.js';
import { savePrices } from './costs.js';

const cur = () => app.shop?.base_currency || 'ILS';
const text = (v, c) => (v > 0 ? formatDecimal(v, CURRENCIES[c].minor, { trim: true, group: false }) : '');

export async function renderToday(el) {
  const seeCost = app.can('see_cost'), seeProfit = app.can('see_profit');
  const body = h('div'), foot = h('div', { class: 'sticky-save' });
  el.append(header('أسعار اليوم', { back: true }), h('div', { class: 'page product-form' }, body, foot));
  let rows = [], all = [];

  const read = (r) => ({ ...r.item, cost: r.cost ? parseMoney(r.cost.value || '', r.cur) : null, sell: r.sell ? parseMoney(r.sell.value || '', r.cur) : null });
  const changes = () => dailyChanges(rows.map(read));
  function paintFoot() {
    const c = changes(), n = c.products.length + c.hand.length;
    fill(foot, button(n ? `احفظ التغييرات (${n})` : 'احفظ أسعار اليوم', { block: true, size: 'lg', icon: 'check', disabled: !n, onclick: save }));
  }
  function line(item, name, c, unitName, onRemove) {
    const r = { item, cur: c };
    const hint = h('span', { class: 'td-hint' });
    const box = (value, label) => input({ class: 'input', dir: 'ltr', inputmode: 'decimal', enterkeyhint: 'next', placeholder: '؟', value: text(value, c), 'aria-label': `${label} — ${name}` });
    if (seeCost) r.cost = box(item.wasCost, 'كلّفك اليوم');
    if (item.id) r.sell = box(item.wasSell, 'سعر البيع');
    const el = h('div', { class: 'td-row' },
      h('div', { class: 'td-head' }, h('strong', null, name), unitName ? h('span', { class: 'muted small' }, unitName) : null, onRemove ? h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': `أزل ${name} من القائمة`, onclick: onRemove }, icon('x', 18)) : null),
      h('div', { class: 'td-boxes' },
        r.cost ? h('label', null, h('span', null, 'كلّفك اليوم'), r.cost) : null,
        r.sell ? h('label', null, h('span', null, 'سعر البيع'), r.sell) : null),
      hint);
    const paint = () => {
      const v = read(r);
      const changed = dailyChanges([v]);
      el.classList.toggle('is-changed', !!(changed.products.length || changed.hand.length));
      const m = seeCost && seeProfit && v.cost > 0 && v.sell > 0 ? marginBp(v.cost, v.sell) : null;
      hint.className = `td-hint ${m !== null && m < 0 ? 'bad' : ''}`;
      fill(hint, m === null ? (item.id ? null : 'تكتبه بيدك في «يدوي»') : [m < 0 ? 'خسارة ' : 'ربحك ', num(formatMoney(Math.abs(v.sell - v.cost), c)), ' (', num(`${formatDecimal(m, 2, { trim: true })}%`), ')']);
    };
    for (const x of [r.cost, r.sell]) if (x) { x.addEventListener('input', () => { paint(); paintFoot(); }); x.addEventListener('focus', () => x.select()); }
    paint();
    rows.push(r);
    return el;
  }

  // ما كُتب ولم يُحفظ يبقى حين تُعاد القائمة (إضافة صنف أو إزالته)
  async function load() {
    const typed = new Map(rows.map((r) => [r.item.id || r.item.name, [r.cost?.value, r.sell?.value]]));
    all = await app.products.list();
    const d = dailyRows(app.shop?.settings, all);
    rows = [];
    const list = d.products.map((p) => line({ id: p.id, wasCost: p.avg_cost, wasSell: p.sell_price }, p.name, p.currency || cur(), p.unit === 'piece' ? '' : `لكل ${unitOf(p.unit).name}`, () => setList(dailyIds(app.shop?.settings, all).filter((x) => x !== p.id))));
    const hand = seeCost ? d.hand.map((x) => line({ name: x.name, wasCost: x.cost }, x.name, cur(), '', null)) : [];
    fill(body,
      h('p', { class: 'muted' }, 'اكتب ما تغيّر فقط. يُحسب به ربح ما تبيعه من الآن، وما بعته من قبل يبقى بتكلفته.'),
      list.length || hand.length ? h('div', { class: 'td-list' }, ...list, ...hand) : emptyState('tag', 'اختر ما يتغير سعره كل يوم', 'دجاج، لحوم، خضار، فواكه… فتجدها هنا كل صباح.'),
      button('أضف صنفًا إلى القائمة', { kind: 'outline', block: true, icon: 'plus', onclick: pick }));
    for (const r of rows) { const t = typed.get(r.item.id || r.item.name); if (t) for (const [x, v] of [[r.cost, t[0]], [r.sell, t[1]]]) if (x && v !== undefined && v !== x.value) { x.value = v; x.dispatchEvent(new Event('input')); } }
    paintFoot();
  }
  async function setList(ids) { await app.updateShopSettings({ dailyItems: ids.slice(0, DAILY_MAX) }); await load(); }

  function pick() {
    const have = new Set(dailyIds(app.shop?.settings, all));
    if (have.size >= DAILY_MAX) { toast(`القائمة تتسع لـ ${DAILY_MAX} صنفًا`, { kind: 'error' }); return; }
    const q = input({ placeholder: 'ابحث عن صنف', autocomplete: 'off' }), out = h('div', { class: 'list' });
    openSheet((close) => {
      const paint = () => {
        const found = searchProducts(all.filter((p) => !isModel(p) && !have.has(p.id)), q.value, 30);
        fill(out, ...(found.length ? found.map((p) => row({ icon: 'plus', title: p.name, onclick: async () => { close(); await setList([...have, p.id]); } })) : [h('p', { class: 'muted' }, 'لا صنف بهذا الاسم.')]));
      };
      q.addEventListener('input', paint); paint();
      return h('div', null, q, out);
    }, { title: 'أضف إلى أسعار اليوم' });
  }

  let busy = false;
  async function save() {
    const bad = rows.map(read).findIndex((v, i) => (rows[i].cost?.value.trim() && !(v.cost >= 0 && v.cost !== null)) || (rows[i].sell?.value.trim() && !(v.sell > 0)));
    if (bad >= 0) { feedback.error(); toast('تحقق من السعر المكتوب', { kind: 'error' }); (rows[bad].sell || rows[bad].cost).focus(); return; }
    const c = changes();
    if (busy || !(c.products.length + c.hand.length)) return;
    busy = true;
    try {
      await savePrices(c);
      feedback.ok();
      toast('حُفظت أسعار اليوم', { kind: 'ok' });
      rows = [];
      await load();
    } catch (err) { console.error(err); feedback.error(); toast(err.message || 'تعذّر الحفظ', { kind: 'error' }); }
    busy = false;
  }
  await load();
}
