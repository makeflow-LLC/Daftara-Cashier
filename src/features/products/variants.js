// شاشات المقاسات والألوان: اختيار المقاس عند البيع والجرد والتالف، شبكة الكميات عند الشراء، وكتابتها في بطاقة الموديل.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { input, button, switchRow, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatQty, parseQty } from '../../domain/units.js';
import { parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { parseValues, cleanValues, combinations, variantKey, variantLabel, gridTotals, MAX_VARIANTS } from '../../domain/variants.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';

/** مقاسات بلون واحد معًا: [[لون أو null، [...]]]. */
function byColor(items, of = (x) => x.variant) {
  const out = new Map();
  for (const x of items) { const c = of(x)?.color || ''; out.set(c, [...(out.get(c) || []), x]); }
  return [...out];
}

/**
 * أي مقاس أو لون؟ يرجع الصنف المختار (بكميته) أو null. qtyOf: كميات مكان آخر (مخزن) بدل المحل.
 * موديل بمقاس واحد يُختار وحده.
 */
export async function pickVariant(model, { title = null, qtyOf = null, price = true } = {}) {
  const kids = await app.products.variants(model.id);
  if (!kids.length) { feedback.error(); toast(`«${model.name}» بلا مقاسات — أضفها من بطاقته`, { kind: 'error', ms: 4500 }); return null; }
  if (kids.length === 1) return kids[0];
  const qty = (k) => (qtyOf ? qtyOf(k.id) : k.qty);
  const same = kids.every((k) => k.sell_price === kids[0].sell_price);
  return new Promise((resolve) => {
    let chosen = null;
    openSheet((close) => h('div', { class: 'vr-pick' }, ...byColor(kids).map(([color, list]) => {
      const hasSize = list.some((k) => k.variant.size);
      return h('div', { class: 'vr-group' },
        color && hasSize ? h('h3', { class: 'vr-color' }, color) : null,
        h('div', { class: 'vr-grid' }, ...list.map((k) => h('button', { class: `vr-btn ${qty(k) > 0 ? '' : 'out'}`, type: 'button', onclick: () => { chosen = k; feedback.tap(); close(); } },
          h('strong', null, k.variant.size || k.variant.color || k.name),
          h('span', null, qty(k) > 0 ? ['عندك ', num(formatQty(qty(k)))] : 'نفد'),
          price && !same ? money(k.sell_price, k.currency) : null))));
    })), { title: title || model.name, onClose: () => resolve(chosen) });
  });
}

/**
 * شبكة كميات كل مقاس ولون دفعة واحدة (شراء). cost: تكلفة القطعة المقترحة بأصغر وحدة، أو null لإخفاء التكلفة.
 * يرجع { rows: [{ p, qty }], cost } أو null.
 */
export async function variantGrid(model, { title = null, cost = null, currency = 'ILS', action = 'أضف إلى الفاتورة' } = {}) {
  const kids = await app.products.variants(model.id);
  if (!kids.length) { feedback.error(); toast(`«${model.name}» بلا مقاسات — أضفها من بطاقته`, { kind: 'error', ms: 4500 }); return null; }
  const costIn = cost === null ? null : input({ value: cost ? formatDecimal(cost, CURRENCIES[currency].minor, { trim: true, group: false }) : '', dir: 'ltr', inputmode: 'decimal', placeholder: '0.00' });
  const total = h('strong', { class: 'num' }, '0');
  const cells = kids.map((k) => ({ k, el: input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0', 'aria-label': `كمية ${variantLabel(k.variant)}`, oninput: () => paint() }) }));
  const read = () => cells.map((c) => ({ p: c.k, qty: c.el.value.trim() ? parseQty(c.el.value) : 0 }));
  const paint = () => { total.textContent = formatQty(read().reduce((a, r) => a + (r.qty > 0 ? r.qty : 0), 0)); };
  return new Promise((resolve) => {
    let result = null;
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const rows = read();
        const c = costIn ? parseMoney(costIn.value || '0', currency) : null;
        if (rows.some((r) => r.qty === null || r.qty < 0) || (costIn && (c === null || c < 0))) { feedback.error(); toast('تحقق من الكميات والتكلفة', { kind: 'error' }); return; }
        const some = rows.filter((r) => r.qty > 0);
        if (!some.length) { feedback.error(); toast('اكتب كمية مقاس واحد على الأقل', { kind: 'error' }); return; }
        result = { rows: some, cost: c }; close();
      },
    },
      costIn ? h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'تكلفة القطعة'), costIn) : null,
      ...byColor(cells, (c) => c.k.variant).map(([color, list]) => h('div', { class: 'vr-group' },
        color && list.some((c) => c.k.variant.size) ? h('h3', { class: 'vr-color' }, color) : null,
        h('div', { class: 'vr-grid' }, ...list.map((c) => h('label', { class: 'vr-cell' }, h('strong', null, c.k.variant.size || c.k.variant.color), c.el, h('small', { class: 'muted' }, 'عندك ', num(formatQty(c.k.qty)))))))),
      h('div', { class: 'vr-total' }, 'المجموع ', total),
      button(action, { type: 'submit', block: true, size: 'lg', icon: 'plus' })),
    { title: title || model.name, onClose: () => resolve(result) });
    setTimeout(() => cells[0].el.focus(), 150);
  });
}

const SIZE_SETS = [['S إلى XXL', ['S', 'M', 'L', 'XL', 'XXL']], ['أحذية 36–45', parseValues('36-45')], ['أطفال 2–14', ['2', '4', '6', '8', '10', '12', '14']]];
const COLORS = ['أسود', 'أبيض', 'أحمر', 'أزرق', 'كحلي', 'أخضر', 'رمادي', 'بيج', 'بني', 'زهري'];

/**
 * قسم المقاسات والألوان في بطاقة الموديل. model: الموديل (أو null لجديد أو لصنف يتحول)، have: كمية الصنف الذي يتحول.
 * يرجع { el, read() → { sizes, colors, qty: { مفتاح: كمية }, codes } أو { error } }.
 */
export function modelEditor({ model = null, kids = [], have = 0 } = {}) {
  let sizes = [...(model?.variant?.sizes || [])];
  let colors = [...(model?.variant?.colors || [])];
  let codes = false;
  const typed = new Map();                      // مفتاح ← النص المكتوب لكميته
  const live = new Map(kids.map((k) => [variantKey(k.variant), k]));
  const grid = h('div', { class: 'vr-edit' });
  const sum = h('p', { class: 'muted small' });
  const boxes = [
    valueBox({ kind: 'size', label: 'المقاسات', hint: 'مثال: S M L أو 36-45', get: () => sizes, set: (v) => { sizes = v; } }),
    valueBox({ kind: 'color', label: 'الألوان', hint: 'مثال: أحمر، أسود', get: () => colors, set: (v) => { colors = v; } }),
  ];
  const codeRow = h('div', { class: 'list' }, switchRow({ title: 'ولّد باركودًا لكل مقاس ولون جديد', sub: 'لتطبع ملصقاته من «ملصقات الباركود»', checked: false, onchange: (v) => { codes = v; } }));

  function valueBox({ kind, label, hint, get, set }) {
    const inp = input({ maxlength: 200, placeholder: hint, enterkeyhint: 'done', 'aria-label': label });
    const chips = h('div', { class: 'chips' });
    const ideas = h('div', { class: 'chips vr-ideas' });
    const add = (list) => { set(cleanValues([...get(), ...list])); inp.value = ''; paint(); paintGrid(); };
    const commit = () => { const v = parseValues(inp.value, kind); if (v.length) add(v); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
    inp.addEventListener('blur', commit);
    function paint() {
      fill(chips, ...get().map((v) => h('button', { class: 'chip on', type: 'button', 'aria-label': `أزل ${v}`, onclick: () => { set(get().filter((x) => x !== v)); paint(); paintGrid(); } }, v, icon('x', 14))));
      chips.hidden = !get().length;
      const more = kind === 'size' ? (get().length ? [] : SIZE_SETS) : COLORS.filter((c) => !get().includes(c)).slice(0, 6).map((c) => [c, [c]]);
      fill(ideas, ...more.map(([t, v]) => h('button', { class: 'chip chip-ghost', type: 'button', onclick: () => add(v) }, icon('plus', 14), t)));
    }
    paint();
    return { commit, el: h('div', { class: 'field' }, h('span', { class: 'field-label' }, label), chips, h('div', { class: 'input-row' }, inp, button('أضف', { kind: 'outline', onclick: commit })), ideas) };
  }

  function paintSum() {
    const t = gridTotals(readQty());
    const over = [...typed.values()].some((v) => v.trim() && parseQty(v) === null);
    sum.className = `small ${over ? 'bad' : 'muted'}`;
    sum.textContent = over ? 'كمية غير صحيحة' : have > 0
      ? `عندك ${formatQty(have)} من هذا الصنف: وزّعها على مقاساتها. وزّعت ${formatQty(t.total)}${t.total < have ? ` — الباقي ${formatQty(have - t.total)} يُسجَّل نقصًا إن حفظت الآن` : t.total > have ? ` — الزائد ${formatQty(t.total - have)} يُضاف إلى المخزون` : ''}.`
      : t.total ? `مجموع الكميات الجديدة ${formatQty(t.total)}` : '';
  }
  function paintGrid() {
    const list = combinations({ sizes, colors });
    codeRow.hidden = !list.some((v) => !live.has(variantKey(v)));
    if (!list.length) { fill(grid, h('p', { class: 'muted small' }, 'اكتب المقاسات أو الألوان، ثم كمية كل واحد منها.')); paintSum(); return; }
    if (list.length > MAX_VARIANTS) { fill(grid, h('p', { class: 'field-error' }, `المقاسات × الألوان أكثر من ${MAX_VARIANTS}`)); return; }
    fill(grid, ...byColor(list, (v) => v).map(([color, vs]) => h('div', { class: 'vr-group' },
      color && sizes.length ? h('h3', { class: 'vr-color' }, color) : null,
      h('div', { class: 'vr-grid' }, ...vs.map((v) => {
        const key = variantKey(v), k = live.get(key), name = v.size || v.color;
        // مقاس محفوظ: كميته وباركوده وسعره من بطاقته
        if (k) return h('button', { class: `vr-btn ${k.qty > 0 ? '' : 'out'}`, type: 'button', onclick: () => navigate(`/products/edit?id=${k.id}`) }, h('strong', null, name), h('span', null, num(formatQty(k.qty))), h('small', null, 'افتحه'));
        return h('label', { class: 'vr-cell' }, h('strong', null, name), input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0', value: typed.get(key) || '', 'aria-label': `كمية ${variantLabel(v)}`, oninput: (e) => { typed.set(key, e.target.value); paintSum(); } }), h('small', { class: 'muted' }, 'الكمية'));
      })))));
    paintSum();
  }
  function readQty() {
    const out = {};
    for (const v of combinations({ sizes, colors })) { const k = variantKey(v), t = typed.get(k); if (!live.has(k) && t && t.trim()) out[k] = parseQty(t); }
    return out;
  }
  paintGrid();
  return {
    el: h('div', { class: 'vr-editor' }, ...boxes.map((b) => b.el), h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الكميات'), grid, sum), codeRow),
    read() {
      for (const b of boxes) b.commit();
      const qty = readQty();
      if (Object.values(qty).some((q) => q === null || q < 0)) return { error: 'كمية أحد المقاسات غير صحيحة' };
      return { sizes, colors, qty, codes };
    },
  };
}
