// أصناف جاهزة: يختار صاحب المحل ما يبيعه (فواكه، خضار، بقالة، عطارة…) فتظهر أصنافه بأسمائها ووحداتها،
// يزيل ما لا يبيعه، ويكتب السعر لمن أراد الآن. الباقي بلا سعر، وتسأل شاشة البيع عنه أول مرة يُباع.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { PACKS, PRESETS, packItems, markExisting, suggestedPacks } from '../../domain/starter.js';
import { parseMoney, CURRENCIES } from '../../domain/currency.js';
import { unit } from '../../domain/units.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';

const itemsText = (n) => (n === 1 ? 'صنف واحد' : n === 2 ? 'صنفان' : n <= 10 ? `${n} أصناف` : `${n} صنفًا`);

export async function renderStarter(el, params = {}) {
  const cur = app.shop?.base_currency || 'ILS';
  const picked = new Set(params.packs ? params.packs.split(',') : suggestedPacks(app.shop?.shop_type));
  const off = new Set();          // ما أزال علامته
  const prices = new Map();       // key → النص المكتوب
  const opened = new Set();
  let items = [];
  let busy = false;

  const presets = h('div', { class: 'chips' });
  const tiles = h('div', { class: 'st-packs' });
  const groups = h('div');
  const foot = h('div', { class: 'st-foot' });
  el.append(header('أصناف جاهزة', { back: true }), h('div', { class: 'page' },
    h('p', { class: 'muted' }, 'اختر ما تبيعه، فتدخل أصنافه بأسمائها. تقدر تختار أكثر من نوع.'),
    presets, tiles, groups, foot));

  const products = await app.products.list({ models: true });
  const same = (ids) => ids.length === picked.size && ids.every((x) => picked.has(x));
  const chosen = () => items.filter((it) => !it.have && !off.has(it.key));

  function paintPacks() {
    fill(presets, ...PRESETS.map((p) => h('button', {
      class: `chip ${same(p.packs) ? 'on' : ''}`, type: 'button', dataset: { preset: p.id },
      onclick: () => { const on = same(p.packs); picked.clear(); if (!on) for (const id of p.packs) picked.add(id); refresh(); },
    }, p.name)));
    fill(tiles, ...PACKS.map((p) => h('button', {
      class: `st-pack ${picked.has(p.id) ? 'on' : ''}`, type: 'button', 'aria-pressed': picked.has(p.id) ? 'true' : 'false', dataset: { pack: p.id },
      onclick: () => { if (picked.has(p.id)) picked.delete(p.id); else picked.add(p.id); refresh(); },
    }, h('span', { class: 'st-check' }, icon('check', 16)), p.name)));
  }

  function refresh() {
    items = markExisting(packItems(PACKS.filter((p) => picked.has(p.id)).map((p) => p.id)), products);
    paintPacks();
    paintGroups();
  }

  function paintGroups() {
    const byCat = new Map();
    for (const it of items) byCat.set(it.category, [...(byCat.get(it.category) || []), it]);
    // قائمة أو اثنتان: مفتوحة. سوبرماركت بعشرين تصنيفًا: مطوية، يفتح منها ما يريد
    const few = byCat.size <= 2;
    fill(groups, ...[...byCat].map(([cat, list]) => group(cat, list, few)));
    paintFoot();
  }

  function group(cat, list, few) {
    const fresh = list.filter((it) => !it.have);
    const countEl = num('');
    const body = h('div');
    const all = h('button', { class: 'chip chip-ghost', type: 'button' });
    const paintHead = () => {
      const on = fresh.filter((it) => !off.has(it.key)).length;
      countEl.textContent = `${on} / ${list.length}`;
      all.textContent = on ? 'أزل الكل' : 'اختر الكل';
      all.hidden = !fresh.length;
      paintFoot();
    };
    all.onclick = () => {
      const on = fresh.some((it) => !off.has(it.key));
      for (const it of fresh) if (on) off.add(it.key); else off.delete(it.key);
      paintRows(); paintHead();
    };
    const paintRows = () => fill(body, h('div', { class: 'st-tools' }, all), ...list.map((it) => line(it, paintHead)));
    const det = h('details', { class: 'st-group', open: few || opened.has(cat) },
      h('summary', null, h('strong', null, cat), countEl, icon('chevron', 18)), body);
    // الأسطر تُرسم عند فتح التصنيف فقط: مئتا خانة سعر دفعة واحدة تُبطئ الجوال الرخيص
    det.addEventListener('toggle', () => { if (det.open) { opened.add(cat); if (!body.firstChild) paintRows(); } else opened.delete(cat); });
    if (few || opened.has(cat)) paintRows();
    paintHead();
    return det;
  }

  function line(it, changed) {
    if (it.have) return h('div', { class: 'st-line have' }, h('span', { class: 'st-box' }, icon('check', 16)), h('span', { class: 'st-name' }, it.name), h('span', { class: 'muted small' }, 'عندك'));
    const u = unit(it.unit);
    const box = h('input', { type: 'checkbox', checked: !off.has(it.key), onchange: () => { if (box.checked) off.delete(it.key); else off.add(it.key); row.classList.toggle('off', !box.checked); changed(); } });
    const price = input({
      class: 'input st-price', dir: 'ltr', inputmode: 'decimal', placeholder: 'السعر', 'aria-label': `سعر ${it.name}`, value: prices.get(it.key) || '',
      oninput: () => {
        prices.set(it.key, price.value);
        price.classList.toggle('bad', !!price.value.trim() && !(parseMoney(price.value, cur) >= 0));
        if (price.value.trim() && off.has(it.key)) { off.delete(it.key); box.checked = true; row.classList.remove('off'); changed(); }
      },
    });
    const row = h('div', { class: `st-line ${off.has(it.key) ? 'off' : ''}` },
      h('label', { class: 'st-pick' }, box, h('span', { class: 'st-name' }, it.name)),
      price, h('span', { class: 'st-unit muted small' }, `${CURRENCIES[cur].symbol} / ${u.short}`));
    return row;
  }

  function paintFoot() {
    const n = chosen().length;
    foot.hidden = !items.length;
    fill(foot, button(n ? `أضف ${n === 2 ? 'صنفين' : itemsText(n)}` : 'اختر صنفًا واحدًا على الأقل', { block: true, size: 'lg', icon: 'check', onclick: save }),
      h('p', { class: 'muted small' }, 'السعر اختياري: ما تتركه فارغًا تسألك عنه شاشة البيع أول مرة تبيعه، ثم تحفظه.'));
  }

  async function save() {
    if (busy) return;
    const list = [];
    for (const it of chosen()) {
      const text = (prices.get(it.key) || '').trim();
      const price = text ? parseMoney(text, cur) : 0;
      if (price === null || price < 0) { feedback.error(); toast(`سعر «${it.name}» غير صحيح`, { kind: 'error' }); return; }
      list.push({ ...it, price });
    }
    if (!list.length) { feedback.error(); toast('اختر أصنافًا أولًا', { kind: 'error' }); return; }
    busy = true;
    try {
      const r = await app.products.addStarter(list, { currency: cur });
      feedback.ok();
      navigate('/products', { replace: true });
      toast(`أُضيف ${itemsText(r.ids.length)}`, { kind: 'ok', ms: 7000, undo: async () => { const n = await app.products.removeStarter(r); toast(`أُزيل ${itemsText(n)}`); } });
    } catch (e) { busy = false; console.error(e); feedback.error(); toast('لم تُضف الأصناف، حاول مرة أخرى', { kind: 'error' }); }
  }

  refresh();
}
