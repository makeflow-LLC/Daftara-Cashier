// قائمة الصنف بالضغط المطوّل: من أي مكان يظهر فيه الصنف (قائمة الأصناف، أزرار البيع، نتائج البحث، السلة)
// تفتح ورقة فيها: تعديل الصنف، تغيير السعر بسرعة، زر البيع السريع، والحذف (مع تراجع).
import { h, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { input, field, button } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney, parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { formatQty, unit } from '../../domain/units.js';
import { isModel, familyText } from '../../domain/variants.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';

const action = (ic, title, sub, onclick, cls = '') => h('button', { class: `row row-tap pm-act ${cls}`.trim(), type: 'button', onclick },
  h('span', { class: 'row-ic' }, icon(ic, 22)),
  h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, title), sub ? h('span', { class: 'row-sub' }, sub) : null));

/**
 * يفتح قائمة الصنف. productId: معرّف الصنف. extra: أسطر إضافية في أول القائمة [{ icon, title, sub, run, danger }]
 * (السلة تضيف «عدّل الكمية والسعر» و«أزل من السلة»). onChanged: بعد أي تغيير في الصنف.
 */
export async function productMenu(productId, { extra = [], onChanged = () => {} } = {}) {
  const p = productId ? await app.db.products.get(productId) : null;
  if ((!p || p.deleted) && !extra.length) { toast('الصنف لم يعد موجودًا', { kind: 'error' }); return; }
  const can = !!p && !p.deleted && app.can('products');
  const cur = p ? p.currency || app.shop?.base_currency || 'ILS' : 'ILS';
  const model = isModel(p);
  const s = !p ? null : model ? { qty: (await app.products.variants(p.id)).reduce((a, k) => a + k.qty, 0) } : await app.db.stock.get(p.id);
  const sheet = openSheet((close) => {
    const run = (fn) => () => { close(); fn(); };
    return h('div', { class: 'list pm-list' },
      ...extra.map((x) => action(x.icon, x.title, x.sub, run(x.run), x.danger ? 'pm-danger' : '')),
      can ? action('edit', 'عدّل الصنف', 'الاسم، الباركود، التصنيف، الكمية، الصورة…', run(() => navigate(`/products/edit?id=${p.id}`))) : null,
      can ? action('tag', 'غيّر السعر', model ? 'لكل مقاساته، إلا ما كتبت له سعرًا خاصًا' : ['السعر الآن ', num(formatMoney(p.sell_price, cur))], run(() => priceSheet(p, cur, onChanged))) : null,
      can && app.feature('quickItems') ? (p.is_quick
        ? action('x', 'أزل زرّه من شاشة البيع', 'الصنف يبقى في أصنافك، ويُباع بالبحث أو الباركود', run(() => setQuick(p, false, onChanged)))
        : action('plus', 'اجعله زرًّا في شاشة البيع', 'يُباع بضغطة بلا بحث ولا باركود', run(() => setQuick(p, true, onChanged)))) : null,
      can ? action('trash', 'احذف الصنف', model ? 'مع كل مقاساته وألوانه. فواتيره السابقة تبقى كما هي' : 'يختفي من القائمة والبيع. فواتيره السابقة تبقى كما هي', run(() => removeProduct(p, onChanged)), 'pm-danger') : null,
      p && !can && !p.deleted ? h('div', { class: 'row muted' }, 'تعديل الأصناف وحذفها لمن له صلاحية «الأصناف».') : null);
  }, { title: p && !p.deleted ? p.name : 'السطر' });
  if (p && !p.deleted) {
    const u = unit(p.unit);
    sheet.el.querySelector('.sheet-head')?.after(h('p', { class: 'muted pm-info' }, num(formatMoney(p.sell_price, cur)), u.id !== 'piece' ? ` / ${u.short}` : '', ' · الموجود ', num(formatQty(s ? s.qty : 0)), ` ${u.short}`, model ? ` · ${familyText(p)}` : ''));
  }
}

function priceSheet(p, cur, onChanged) {
  const minor = CURRENCIES[cur].minor;
  const v = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', value: formatDecimal(p.sell_price, minor, { trim: true, group: false }) });
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const price = parseMoney(v.value || '', cur);
      if (price === null || price < 0) { feedback.error(); toast('اكتب السعر', { kind: 'error' }); v.focus(); return; }
      if (price === p.sell_price) { close(); return; }
      busy = true;
      try {
        const fresh = await app.db.products.get(p.id);
        const r = await app.products.save({ ...fresh, sell_price: price });
        close(); feedback.ok();
        // تحذير (سعر أقل من التكلفة) يُكتب مع الرسالة نفسها حتى يبقى زر التراجع
        toast(`سعر «${p.name}» صار ${formatMoney(price, cur)}${r.warnings && r.warnings.length ? ` — ${r.warnings[0]}` : ''}`, { kind: 'ok', undo: async () => { const now = await app.db.products.get(p.id); await app.products.save({ ...now, sell_price: p.sell_price }); onChanged(); } });
        onChanged();
      } catch (err) { busy = false; feedback.error(); toast(err.errors ? Object.values(err.errors)[0] : 'تعذّر الحفظ', { kind: 'error' }); }
    },
  },
    field(`سعر البيع الجديد (${CURRENCIES[cur].symbol})`, v),
    button('احفظ السعر', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: p.name });
  setTimeout(() => { v.focus(); v.select(); }, 150);
}

async function setQuick(p, on, onChanged) {
  try {
    const fresh = await app.db.products.get(p.id);
    await app.products.save({ ...fresh, is_quick: on });
    feedback.ok();
    toast(on ? `«${p.name}» صار زرًّا في شاشة البيع` : `أُزيل زر «${p.name}» — الصنف باقٍ في أصنافك`, { kind: 'ok', undo: async () => { const now = await app.db.products.get(p.id); await app.products.save({ ...now, is_quick: !on }); onChanged(); } });
    onChanged();
  } catch (err) { feedback.error(); toast(err.errors ? Object.values(err.errors)[0] : 'تعذّر الحفظ', { kind: 'error' }); }
}

async function removeProduct(p, onChanged) {
  try {
    await app.products.remove(p.id);
    feedback.ok();
    toast(`حُذف «${p.name}»`, { ms: 6000, undo: async () => { await app.products.restore(p.id); onChanged(); } });
    onChanged();
  } catch (err) { feedback.error(); toast(err.message || 'تعذّر الحذف', { kind: 'error' }); }
}
