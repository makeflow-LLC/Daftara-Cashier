// صفحة «أرقام الأجهزة»: امسح رقمًا فتعرف هل الجهاز من عندك ولمن بِيع ومتى وضمانه؛ وتحتها الموجود والمباع وما بِيع مرتين.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, emptyState, input } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { scanOnce } from '../../ui/scanner.js';
import { listenKeyScanner } from '../../ui/keyscan.js';
import { normalizeSerial } from '../../domain/serials.js';
import { formatQty, QTY_SCALE } from '../../domain/units.js';
import { dateTimeText } from '../../domain/invoice.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { pickProduct } from '../inventory/hub.js';
import { openSerial, unitCard, statusText, registerSerials, ensureTracked } from './ui.js';

export function renderSerials(el, params = {}) {
  let tab = 'products', units = [], products = [], names = new Map(), sales = new Map(), only = params.product || null, alive = true;
  const canEdit = app.can('products') && !app.license.compute().readOnly;
  const q = input({ type: 'search', dir: 'ltr', class: 'input serial-input', placeholder: 'IMEI أو S/N', autocomplete: 'off', autocapitalize: 'characters', enterkeyhint: 'search', 'aria-label': 'رقم الجهاز' });
  const tabsEl = h('div', { class: 'chips' });
  const list = h('div');
  const check = (raw) => { q.value = ''; paint(); return openSerial(raw, { onChanged: load }); };

  async function load() {
    const [u, p] = await Promise.all([app.serials.all(), app.serials.products()]);
    const [ps, inv] = await Promise.all([app.db.products.toArray(), app.db.invoices.bulkGet([...new Set(u.filter((x) => x.sale).map((x) => x.sale.invoice_id))])]);
    const customers = new Map((await app.db.customers.toArray()).map((c) => [c.id, c.name]));
    if (!alive) return;
    units = u; products = p;
    names = new Map(ps.map((x) => [x.id, x.name]));
    sales = new Map(inv.filter(Boolean).map((i) => [i.id, { at: i.created_at, who: customers.get(i.customer_id) || i.note || '' }]));
    paint();
  }

  const unitRow = (u) => {
    const s = u.sale && sales.get(u.sale.invoice_id);
    return h('button', { class: 'row row-tap', type: 'button', onclick: () => unitCard(u, { onChanged: load }) },
      h('span', { class: 'row-ic' }, icon(u.conflict ? 'alert' : u.status === 'sold' ? 'check' : 'phone', 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, names.get(u.product_id) || 'صنف محذوف'),
        h('span', { class: 'row-sub' }, num(u.serial), s ? [' — ', s.who || 'بلا اسم', ' · ', num(dateTimeText(s.at))] : u.note ? ` — ${u.note}` : '')),
      h('span', { class: `dt-tag ${u.conflict ? 'bad' : u.status === 'sold' ? 'alt' : u.status === 'gone' ? 'warn' : ''}` }, statusText(u)));
  };

  function paint() {
    const v = normalizeSerial(q.value);
    const pool = only ? units.filter((u) => u.product_id === only) : units;
    const by = { in: pool.filter((u) => u.status === 'in'), sold: pool.filter((u) => u.status === 'sold'), twice: units.filter((u) => u.conflict) };
    const chip = (id, label, n = null) => h('button', { class: `chip ${tab === id ? 'on' : ''}`, type: 'button', onclick: () => { tab = id; paint(); } }, label, n === null ? null : [' ', num(String(n))]);
    fill(tabsEl, only ? h('button', { class: 'chip on', type: 'button', onclick: () => { only = null; paint(); } }, names.get(only) || 'صنف', icon('x', 14)) : chip('products', 'الأصناف'),
      chip('in', 'في المحل', by.in.length), chip('sold', 'المباعة', by.sold.length), by.twice.length ? chip('twice', 'بِيعت مرتين', by.twice.length) : null);
    if (v.length >= 3) {
      const hits = units.filter((u) => u.serial.includes(v) || (u.serial2 && u.serial2.includes(v))).slice(0, 50);
      fill(list, hits.length ? h('div', { class: 'list' }, ...hits.map(unitRow)) : h('p', { class: 'muted' }, 'اضغط «افحص» للبحث في كل الفواتير'));
      return;
    }
    const at = only && tab === 'products' ? 'in' : tab;
    if (at === 'products') { fill(list, productList()); return; }
    const rows = by[at] || [];
    fill(list,
      only && canEdit && at === 'in' ? button('سجّل أرقامًا', { kind: 'outline', block: true, icon: 'plus', onclick: () => add(only) }) : null,
      rows.length ? h('div', { class: 'list' }, ...rows.slice(0, 200).map(unitRow)) : emptyState('phone', at === 'sold' ? 'لا أجهزة مباعة بأرقامها بعد' : 'لا أجهزة مسجّلة', at === 'sold' ? 'حين تبيع جهازًا برقمه يظهر هنا مع اسم من اشتراه.' : 'امسح أرقام الأجهزة عند شرائها، أو سجّل أرقام الموجود عندك.'));
  }

  function productList() {
    if (!products.length) {
      return emptyState('phone', 'لكل جهاز رقمه', 'اختر موديلًا تبيعه بأرقام (جوال، لابتوب، سماعة) وسجّل أرقام الموجود منه عندك.',
        canEdit ? button('اختر صنفًا', { icon: 'plus', onclick: start }) : null);
    }
    return h('div', null,
      h('div', { class: 'list' }, ...products.map(({ product: p, qty, inStock }) => {
        const miss = Math.round(qty / QTY_SCALE) - inStock;
        return h('button', { class: 'row row-tap', type: 'button', onclick: () => { only = p.id; tab = 'in'; paint(); } },
          h('span', { class: 'row-ic' }, icon('phone', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name),
            h('span', { class: 'row-sub' }, 'المخزون ', num(formatQty(qty)), ' — بأرقامها ', num(String(inStock)))),
          miss > 0 ? h('span', { class: 'dt-tag warn' }, `${miss} بلا رقم`) : miss < 0 ? h('span', { class: 'dt-tag bad' }, `${-miss} رقم زائد`) : icon('check', 20));
      })),
      canEdit ? button('صنف آخر بأرقام', { kind: 'outline', block: true, icon: 'plus', onclick: start }) : null);
  }

  async function add(id) {
    const row = products.find((x) => x.product.id === id);
    const p = row ? row.product : await app.products.get(id);
    if (p && await registerSerials(p, { want: row ? Math.max(0, Math.round(row.qty / QTY_SCALE) - row.inStock) : 0 })) load();
  }
  async function start() {
    const p = await pickProduct({ title: 'أي صنف له أرقام؟' });
    if (!p) return;
    try { await ensureTracked(p); } catch (e) { toast(e.message, { kind: 'error', ms: 5000 }); return; }
    await load();
    only = p.id; tab = 'in'; paint();
    add(p.id);
  }

  q.addEventListener('input', paint);
  el.append(header('أرقام الأجهزة', { back: true }), h('div', { class: 'page serials-page' },
    h('form', { class: 'serial-check', onsubmit: (e) => { e.preventDefault(); check(q.value); } },
      h('strong', null, 'هل هذا الجهاز من عندي؟ ولمن بِيع؟'),
      h('div', { class: 'input-row' }, q, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'امسح بالكاميرا', onclick: async () => { const c = await scanOnce('امسح رقم الجهاز'); if (c) check(c); } }, icon('scan'))),
      button('افحص', { type: 'submit', block: true, icon: 'search' })),
    tabsEl, list));
  load();
  if (params.check) { history.replaceState(null, '', '#/serials'); check(params.check); }
  const offKeys = listenKeyScanner(check);
  const offBus = bus.on('data', (e) => { if (e.tables && e.tables.some((t) => ['serial_entries', 'products', 'invoices'].includes(t))) load(); });
  if (!app.feature('serials')) list.before(h('p', { class: 'muted' }, 'الميزة مطفأة: ', button('الميزات', { kind: 'text', onclick: () => navigate('/settings/features') })));
  return () => { alive = false; offKeys(); if (typeof offBus === 'function') offBus(); };
}
