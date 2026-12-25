// الفاتورة اليدوية: ورقة تكتب فيها الفاتورة سطرًا سطرًا كدفتر الفواتير — الصنف، الكمية، السعر — بلا باركود.
// وأنت تكتب الاسم تظهر أصنافك المسجّلة (ضغطة تأخذ سعرها وتنقص مخزونها) وما كتبته من قبل بآخر سعر له.
// صنف غير مسجّل يدخل الفاتورة باسمه وسعره ولا يمسّ المخزون. ما كُتب يبقى إن أُغلقت الورقة بالخطأ.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { input, button, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { searchProducts, normalizeArabic } from '../../domain/product.js';
import { formatMoney, parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { costInput } from './cost.js';
import { readManualRow, manualTotal, suggestManual, cleanManualName } from '../../domain/manual.js';

let draft = null; // سطور لم تُضف بعد (أُغلقت الورقة قبل «أضف»): تعود عند فتحها

/**
 * products: أصناف المحل. memory: [{ name, price }] ما كُتب من قبل. priceOf(product): سعره بعملة المحل أو null.
 * canPrice: يكتب أسعارًا من عنده (صلاحية الخصم وتغيير السعر) — بدونها يختار من أصنافه فقط وبسعرها.
 * canCost: يرى التكلفة، فيكتبها للصنف غير المسجّل (بدونها يُحسب ثمنه بلا ربح). costOf(name, price): تكلفته المعروفة أو null.
 * onAdd(items): [{ name, qty, price, product|null, cost (null = غير معروفة) }] — يرمي خطأ إن تعذّر، فتبقى الورقة مفتوحة.
 */
export function openManual({ base = 'ILS', products = [], memory = [], priceOf, canPrice = true, canCost = false, costOf = () => null, prefill = '', onAdd, onClose = null }) {
  const minor = CURRENCIES[base].minor;
  const priceText = (v) => formatDecimal(v, minor, { trim: true, group: false });
  const rows = [];
  const listEl = h('div', { class: 'mi-list' });
  const totalEl = h('div', { class: 'mi-total' });
  let busy = false;
  let added = false;

  const fixedOf = (r) => (r.product && !canPrice ? r.fixed : null);
  const read = (r) => readManualRow({ name: r.name.value, qty: r.qty.value, price: r.price.value }, base, { fixedPrice: fixedOf(r) });

  function paintTotals() {
    rows.forEach((r, i) => {
      const x = read(r);
      r.n.textContent = String(i + 1);
      fill(r.sum, x.empty || x.error ? h('span', { class: 'muted' }, '—') : money(x.total, base));
      r.del.hidden = rows.length === 1 && x.empty;
      r.cost.el.hidden = !canCost || !canPrice || !!r.product || x.empty;
      r.cost.sync();
    });
    const t = manualTotal(rows.map(read));
    fill(totalEl, h('span', null, t.count ? `${t.count} ${t.count === 1 ? 'سطر' : 'سطور'}` : 'المجموع'), money(t.total, base));
    submit.lastElementChild.textContent = t.count > 1 ? `أضف ${t.count} أصناف إلى الفاتورة` : 'أضف إلى الفاتورة';
  }

  function attach(r, p) {
    const price = priceOf(p);
    if (price === null) return false;
    r.product = p; r.fixed = price;
    r.name.value = p.name;
    r.price.value = priceText(price);
    r.price.readOnly = !canPrice;
    r.el.classList.add('is-product');
    return true;
  }
  function detach(r) {
    if (!r.product) return;
    r.product = null; r.fixed = null;
    r.price.readOnly = !canPrice;
    if (!canPrice) r.price.value = '';
    r.el.classList.remove('is-product');
  }

  function paintSug(r) {
    const q = r.name.value.trim();
    if (!q || document.activeElement !== r.name) { r.sug.hidden = true; return; }
    const hits = searchProducts(products, q, 4);
    const mem = canPrice ? suggestManual(memory, q, 3, hits.map((p) => p.name)) : [];
    if (!hits.length && !mem.length) { r.sug.hidden = true; return; }
    const pick = (fn) => (e) => { e.preventDefault(); fn(); r.sug.hidden = true; paintTotals(); r.qty.focus(); r.qty.select(); };
    r.sug.hidden = false;
    fill(r.sug,
      ...hits.map((p) => {
        const price = priceOf(p);
        return h('button', { class: 'mi-opt', type: 'button', onpointerdown: (e) => e.preventDefault(), onclick: pick(() => attach(r, p)) },
          icon('box', 16), h('span', { class: 'mi-opt-name' }, p.name), price === null ? null : num(formatMoney(price, base)));
      }),
      ...mem.map((m) => h('button', { class: 'mi-opt mi-opt-mem', type: 'button', onpointerdown: (e) => e.preventDefault(), onclick: pick(() => { detach(r); r.name.value = m.name; r.price.value = priceText(m.price); }) },
        icon('edit', 16), h('span', { class: 'mi-opt-name' }, m.name), num(formatMoney(m.price, base)))));
  }

  /** الاسم المكتوب يطابق صنفًا مسجّلًا تمامًا ← يُربط به (سعره ومخزونه) دون أن يختاره. */
  function autoAttach(r) {
    if (r.product) return;
    const k = normalizeArabic(r.name.value);
    if (!k) return;
    const p = products.find((x) => normalizeArabic(x.name) === k);
    if (!p) return;
    const typed = r.price.value.trim();
    if (attach(r, p) && typed && canPrice) r.price.value = typed;
  }

  function addRow(values = null, focus = true) {
    const r = { product: null, fixed: null };
    r.n = h('span', { class: 'mi-n num' });
    r.name = input({ class: 'input mi-name', maxlength: 60, placeholder: 'اسم الصنف', enterkeyhint: 'next', 'aria-label': 'اسم الصنف' });
    r.qty = input({ class: 'input mi-qty', dir: 'ltr', inputmode: 'decimal', value: '1', enterkeyhint: 'next', 'aria-label': 'الكمية' });
    r.price = input({ class: 'input mi-price', dir: 'ltr', inputmode: 'decimal', placeholder: '0', enterkeyhint: 'next', 'aria-label': 'سعر الواحدة' });
    r.price.readOnly = !canPrice;
    r.cost = costInput({ base, canCost: true, name: () => cleanManualName(r.name.value), price: () => parseMoney(r.price.value || '', base), costOf, compact: true });
    r.sum = h('span', { class: 'mi-sum' });
    r.sug = h('div', { class: 'mi-sug', hidden: true });
    r.del = h('button', { class: 'icon-btn sm mi-del', type: 'button', 'aria-label': 'احذف السطر', onclick: () => removeRow(r) }, icon('trash', 18));
    r.el = h('div', { class: 'mi-row' },
      h('div', { class: 'mi-top' }, r.n, r.name, r.del),
      r.sug,
      h('div', { class: 'mi-nums' },
        h('label', { class: 'mi-f' }, h('span', null, 'الكمية'), r.qty),
        h('span', { class: 'mi-x' }, '×'),
        h('label', { class: 'mi-f' }, h('span', null, 'السعر'), r.price),
        h('span', { class: 'mi-x' }, '='),
        r.sum),
      r.cost.el);
    r.name.addEventListener('input', () => {
      if (r.product && normalizeArabic(r.name.value) !== normalizeArabic(r.product.name)) detach(r);
      paintSug(r); paintTotals();
    });
    r.name.addEventListener('focus', () => paintSug(r));
    r.name.addEventListener('blur', () => setTimeout(() => { r.sug.hidden = true; autoAttach(r); paintTotals(); }, 150));
    r.qty.addEventListener('input', paintTotals);
    r.price.addEventListener('input', paintTotals);
    r.qty.addEventListener('focus', () => r.qty.select());
    // Enter ينقلك: الاسم ← الكمية ← السعر ← سطر جديد. والحفظ بالزر (أو Ctrl+Enter)
    const onEnter = (el, fn) => el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) return save();
      fn();
    });
    onEnter(r.name, () => { autoAttach(r); r.sug.hidden = true; paintTotals(); r.qty.focus(); });
    onEnter(r.qty, () => { if (r.price.readOnly) nextRow(r); else { r.price.focus(); r.price.select(); } });
    // التكلفة تُسأل إن لم تُعرف بعد؛ Enter فيها فارغة يكمل بلا تكلفة
    onEnter(r.price, () => { if (!r.cost.el.hidden && !r.cost.input.value.trim()) r.cost.input.focus(); else nextRow(r); });
    onEnter(r.cost.input, () => nextRow(r));
    if (values) {
      r.name.value = values.name || ''; r.qty.value = values.qty || '1'; r.price.value = values.price || '';
      if (values.cost) r.cost.set(values.cost);
      const p = values.productId ? products.find((x) => x.id === values.productId) : null;
      if (p) { const typed = r.price.value; if (attach(r, p) && typed && canPrice) r.price.value = typed; }
    }
    rows.push(r);
    listEl.append(r.el);
    paintTotals();
    if (focus) { r.name.focus(); r.el.scrollIntoView?.({ block: 'nearest' }); }
    return r;
  }

  function nextRow(r) {
    const x = read(r);
    if (x.empty || (!r.product && !canPrice)) { r.name.focus(); return; }
    if (x.error) { feedback.error(); toast(x.error, { kind: 'error' }); (x.field === 'qty' ? r.qty : r.price).focus(); return; }
    const i = rows.indexOf(r);
    if (rows[i + 1]) rows[i + 1].name.focus(); else addRow();
  }

  function removeRow(r) {
    const i = rows.indexOf(r);
    if (i < 0) return;
    rows.splice(i, 1);
    r.el.remove();
    if (!rows.length) addRow(); else paintTotals();
  }

  async function save() {
    if (busy) return;
    const items = [];
    for (const r of rows) {
      autoAttach(r);
      const x = read(r);
      if (x.empty) continue;
      if (!r.product && !canPrice) { feedback.error(); toast(`«${cleanManualName(r.name.value)}» ليس من أصنافك — اختره من الاقتراحات تحت الاسم`, { kind: 'error', ms: 4500 }); r.name.focus(); return; }
      if (x.error) { feedback.error(); toast(x.error, { kind: 'error' }); (x.field === 'qty' ? r.qty : r.price).focus(); return; }
      const c = r.product ? { cost: null } : r.cost.read();
      if (c.error && canCost) { feedback.error(); toast(c.error, { kind: 'error' }); r.cost.input.focus(); return; }
      items.push({ name: x.name, qty: x.qty, price: x.price, product: r.product, cost: c.cost ?? null });
    }
    if (!items.length) { feedback.error(); toast('اكتب اسم الصنف وسعره', { kind: 'error' }); rows[0].name.focus(); return; }
    busy = true;
    try {
      await onAdd(items);
      added = true; draft = null;
      sheet.close();
    } catch (e) { feedback.error(); toast(e.message || 'تعذّرت الإضافة', { kind: 'error' }); } finally { busy = false; }
  }

  const submit = button('أضف إلى الفاتورة', { block: true, size: 'lg', icon: 'check', onclick: save });
  const sheet = openSheet(() => h('form', { class: 'manual', novalidate: true, onsubmit: (e) => { e.preventDefault(); save(); } },
    h('p', { class: 'muted small mi-hint' }, canPrice
      ? 'اكتب الاسم والكمية والسعر، وكم كلّفك ليُحسب ربحك — بلا باركود. صنف من أصنافك؟ اختره من الاقتراحات فينقص مخزونه.'
      : 'اكتب اسم الصنف واختره من الاقتراحات، ثم الكمية.'),
    listEl,
    h('button', { class: 'chip chip-ghost mi-add', type: 'button', onclick: () => { const last = rows[rows.length - 1]; if (last && read(last).empty) last.name.focus(); else addRow(); } }, icon('plus', 16), 'سطر جديد'),
    // المجموع وزر الإضافة ظاهران دائمًا مهما طالت الفاتورة
    h('div', { class: 'mi-foot' }, totalEl, submit),
  ), {
    title: 'فاتورة يدوية',
    onClose: () => {
      if (!added) {
        const keep = rows.filter((r) => !read(r).empty).map((r) => ({ name: r.name.value, qty: r.qty.value, price: r.price.value, cost: r.cost.typed(), productId: r.product ? r.product.id : null }));
        draft = keep.length ? keep : null;
      }
      if (onClose) onClose();
    },
  });

  const saved = draft;
  draft = null;
  if (saved) saved.forEach((v) => addRow(v, false));
  const pre = String(prefill || '').trim();
  const first = pre || !saved ? addRow(pre ? { name: pre } : null, false) : rows[rows.length - 1];
  setTimeout(() => {
    if (pre) { autoAttach(first); paintTotals(); (first.product && !canPrice ? first.qty : first.price.readOnly ? first.qty : first.price).focus(); } else first.name.focus();
  }, 150);
  return sheet;
}
