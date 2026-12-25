// أسعار زبون الخاصة: «أبو علي يأخذ الزيت بـ 24 والباقون بـ 26». تُكتب هنا (أو من سطر السلة) مرة، وتُطبَّق وحدها حين يُختار
// في البيع (domain/custprices.js). ومن هنا تُنسخ أسعار زبون إلى آخر مثله.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, emptyState, button, input, field, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { formatMoney, parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { searchProducts } from '../../domain/product.js';
import { lineAmount, unit as unitOf } from '../../domain/units.js';
import { wholesaleOf } from '../../domain/wholesale.js';
import { priceMap, priceKey, specialNote } from '../../domain/custprices.js';
import { pickCustomer } from './picker.js';

const cur = () => app.shop?.base_currency || 'ILS';
const canWrite = () => app.can('discount');
const normalOf = (p, u) => (u ? (Number.isSafeInteger(u.sell_price) ? u.sell_price : lineAmount(p.sell_price, u.factor)) : p.sell_price);
const costOf = (p, u, avg) => { const c = avg || p.cost_price; return c > 0 ? (u ? lineAmount(c, u.factor) : c) : null; };

export async function renderCustomerPrices(el, params) {
  const c = await app.customers.get(params.id);
  if (!c) { navigate('/customers', { replace: true }); return undefined; }
  let rows = [], products = [];
  const body = h('div');
  const search = input({ type: 'search', placeholder: 'ابحث عن صنف لتكتب سعره الخاص', autocomplete: 'off', oninput: () => paint() });
  el.append(header(`أسعار ${c.name}`, { back: true }), h('div', { class: 'page' },
    h('p', { class: 'muted' }, 'السعر الخاص يُطبَّق وحده حين تختار هذا الزبون في البيع. وتكتبه أيضًا من السلة: اضغط على الصنف، غيّر سعره، ثم «احفظه سعرًا خاصًا».'),
    canWrite() ? h('div', { class: 'search-row' }, icon('search', 20), search) : null, body));

  const symbol = (code) => CURRENCIES[code]?.symbol || code;
  function noteOf(r) {
    const n = specialNote({ price: r.price, normal: (r.product.currency || cur()) === r.currency ? normalOf(r.product, r.unit) : null, cost: app.can('see_cost') && (r.product.currency || cur()) === r.currency ? costOf(r.product, r.unit, r.currency === cur() ? r.avgCost : null) : null });
    return n === 'loss' ? h('span', { class: 'state-chip bad' }, 'تحت التكلفة') : n === 'above' ? h('span', { class: 'state-chip info' }, 'ليس أقل من العادي') : null;
  }

  function paint() {
    const q = search.value.trim();
    if (q) {
      const map = priceMap(rows);
      const hits = searchProducts(products, q, 30);
      fill(body, hits.length ? h('div', { class: 'list' }, ...hits.map((p) => {
        const own = map.get(priceKey(p.id));
        return h('button', { class: 'row row-tap', type: 'button', onclick: () => edit(p, null) }, h('span', { class: 'row-ic' }, icon('box', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), own ? h('span', { class: 'row-sub' }, 'له سعر خاص: ', num(formatMoney(own.price, own.currency))) : null),
          h('span', { class: 'row-end' }, money(p.sell_price, p.currency)));
      })) : emptyState('search', 'لا نتائج', `لا صنف يطابق «${q}»`));
      return;
    }
    if (!rows.length) {
      fill(body, emptyState('tag', 'لا أسعار خاصة له', 'ابحث عن الصنف فوق واكتب سعره لهذا الزبون.',
        canWrite() ? button('انسخ أسعار زبون آخر', { kind: 'outline', icon: 'users', onclick: copyFrom }) : null));
      return;
    }
    const tap = (r) => edit(r.product, r.unit);
    fill(body, isWide() ? dataTable({
      rows, onRow: tap,
      columns: [
        { key: 'name', label: 'الصنف', grow: true, by: (r) => r.name, cell: (r) => h('strong', null, r.name) },
        { key: 'normal', label: 'السعر العادي', num: true, by: (r) => normalOf(r.product, r.unit), cell: (r) => money(normalOf(r.product, r.unit), r.product.currency) },
        { key: 'price', label: 'سعره الخاص', num: true, by: (r) => r.price, cell: (r) => h('strong', null, money(r.price, r.currency)) },
        { key: 'note', label: '', cell: (r) => noteOf(r) },
      ],
    }) : h('div', { class: 'list' }, ...rows.map((r) => h('button', { class: 'row row-tap', type: 'button', onclick: () => tap(r) }, h('span', { class: 'row-ic' }, icon('tag', 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.name), h('span', { class: 'row-sub' }, 'العادي ', num(formatMoney(normalOf(r.product, r.unit), r.product.currency || cur())), ' ', noteOf(r))),
      h('span', { class: 'row-end' }, money(r.price, r.currency))))),
    canWrite() ? button('انسخ أسعار زبون آخر', { kind: 'text', icon: 'users', onclick: copyFrom }) : null);
  }

  async function edit(product, unit) {
    if (!canWrite()) return;
    const p = await app.products.get(product.id);
    if (!p) return;
    const code = p.currency || cur(), minor = CURRENCIES[code]?.minor ?? 2;
    const units = p.units.filter((u) => u.factor > 0);
    const map = await app.custPrices.mapOf(c.id);
    let u = unit ? units.find((x) => x.id === unit.id) || null : null;
    const v = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl' });
    const chips = h('div', { class: 'chips' }), facts = h('div');
    const own = () => map.get(priceKey(p.id, u?.id));
    const note = () => {
      const price = parseMoney(v.value || '', code), n = price > 0 ? specialNote({ price, normal: normalOf(p, u), cost: app.can('see_cost') ? costOf(p, u, code === cur() ? p.avg_cost : null) : null }) : null;
      noteEl.className = `pay-change ${n ? 'bad' : 'ok'}`;
      noteEl.hidden = !(price > 0);
      fill(noteEl, n === 'loss' ? h('span', null, 'هذا السعر تحت التكلفة') : n === 'above' ? h('span', null, 'ليس أقل من السعر العادي') : [h('span', null, 'أقل من العادي بـ'), money(normalOf(p, u) - (price || 0), code)]);
    };
    const noteEl = h('div', { class: 'pay-change ok', hidden: true });
    function paintUnit() {
      fill(chips, ...(units.length ? [null, ...units].map((x) => h('button', { class: `chip ${(x?.id || null) === (u?.id || null) ? 'on' : ''}`, type: 'button', onclick: () => { u = x; paintUnit(); v.focus(); } }, x ? x.name : unitOf(p.unit).name)) : []));
      v.value = own() ? formatDecimal(own().price, minor, { trim: true, group: false }) : '';
      const w = wholesaleOf(p, u);
      fill(facts, h('div', { class: 'rc-kv' }, h('span', null, 'السعر العادي'), money(normalOf(p, u), code)),
        app.feature('wholesale') && w !== null ? h('div', { class: 'rc-kv' }, h('span', null, 'سعر الجملة'), money(w, code)) : null,
        app.can('see_cost') && costOf(p, u, code === cur() ? p.avg_cost : null) ? h('div', { class: 'rc-kv' }, h('span', null, 'التكلفة'), money(costOf(p, u, code === cur() ? p.avg_cost : null), code)) : null);
      app.custPrices.lastSold(c.id, p.id, u?.id || null).then((x) => { if (x) facts.append(h('div', { class: 'rc-kv' }, h('span', null, 'أخذه آخر مرة ', num(new Date(x.at).toLocaleDateString('en-GB'))), money(x.price))); }).catch(() => {});
      note();
    }
    v.addEventListener('input', note);
    paintUnit();
    const done = async (msg, undo = null) => { feedback.ok(); search.value = ''; await load(); toast(msg, { kind: 'ok', undo }); };
    openSheet((close) => h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const price = parseMoney(v.value || '', code);
      if (!(price > 0)) { feedback.error(); toast('اكتب السعر الخاص', { kind: 'error' }); v.focus(); return; }
      try { await app.custPrices.set(c.id, { productId: p.id, unitId: u?.id || null, price, currency: code }); close(); await done(`حُفظ — ${c.name} يأخذه بـ ${formatMoney(price, code)}`); }
      catch (err) { feedback.error(); toast(err.errors?.price || 'تعذّر الحفظ', { kind: 'error' }); }
    } },
      units.length ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'السعر لـ'), chips) : null,
      facts, field(`سعره الخاص (${symbol(code)})`, v), noteEl,
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      map.size ? h('button', { class: 'btn btn-text btn-block btn-danger-text', type: 'button', onclick: async () => {
        const was = own();
        if (!was) { toast('لا سعر خاص لهذه الوحدة'); return; }
        await app.custPrices.remove(c.id, { productId: p.id, unitId: u?.id || null });
        close();
        await done('حُذف السعر الخاص — يأخذه بالسعر العادي', async () => { await app.custPrices.set(c.id, { productId: p.id, unitId: was.unit_id, price: was.price, currency: was.currency }); load(); });
      } }, 'احذف السعر الخاص') : null,
    ), { title: p.name });
    setTimeout(() => { v.focus(); v.select(); }, 150);
  }

  async function copyFrom() {
    const from = await pickCustomer({ title: 'انسخ أسعار من؟' });
    if (!from || from.id === c.id) return;
    const n = await app.custPrices.copy(from.id, c.id);
    if (n) feedback.ok();
    await load();
    toast(n ? `نُسخت أسعار ${from.name}: ${n}. ما له سعر خاص هنا بقي كما هو.` : `لا أسعار جديدة عند ${from.name}`, { kind: n ? 'ok' : 'info', ms: 4000 });
  }

  async function load() {
    [rows, products] = await Promise.all([app.custPrices.list(c.id), app.products.list()]);
    paint();
  }
  await load();
  return bus.on('data', (e) => { if (e.source === 'remote' && (e.tables.includes('customer_prices') || e.tables.includes('products'))) load(); });
}
