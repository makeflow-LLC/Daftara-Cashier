// أول بيع لصنف بلا سعر (من الأصناف الجاهزة غالبًا): نسأل عن سعره مرة واحدة ونحفظه في بطاقته، بدل بيعه بصفر.
import { h } from '../../ui/dom.js';
import { input, field, button } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { needsPrice } from '../../domain/starter.js';
import { parseMoney, CURRENCIES } from '../../domain/currency.js';
import { unit } from '../../domain/units.js';
import { app } from '../../core/app.js';

const FREE = 'sale:freeItems'; // أصناف قيل عنها «يُعطى مجانًا»: لا نسأل عنها ثانية على هذا الجهاز

/**
 * يرجع الصنف بسعره (بعد أن يكتبه البائع إن لزم)، أو null إن أُغلقت الورقة بلا سعر.
 * من له صلاحية «الأصناف» يُحفظ السعر الذي كتبه؛ وغيره يبيع به هذه المرة إن كان له تغيير السعر.
 */
export async function withPrice(product, pack = null) {
  if (!needsPrice(product, pack)) return product;
  const free = (await app.meta.get(FREE, [])) || [];
  if (free.includes(product.id)) return product;
  const canSave = app.can('products');
  if (!canSave && !app.can('discount')) {
    feedback.error();
    toast(`«${product.name}» بلا سعر — اطلب من صاحب المحل كتابته`, { kind: 'error', ms: 4000 });
    return null;
  }
  const cur = product.currency || app.shop?.base_currency || 'ILS';
  const u = unit(product.unit);
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    const v = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0.00', enterkeyhint: 'done' });
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const price = parseMoney(v.value || '', cur);
        if (!price || price < 0) { feedback.error(); toast('اكتب السعر', { kind: 'error' }); v.focus(); return; }
        let next = { ...product, sell_price: price };
        if (canSave) {
          try { next = (await app.products.save({ ...(await app.db.products.get(product.id)), sell_price: price })).product; } catch (err) { console.error(err); toast('لم يُحفظ السعر في بطاقة الصنف، وسيُباع به الآن', { kind: 'info' }); }
        }
        end(next);
        close();
      },
    },
      field(`سعر بيع ${u.id === 'piece' ? 'القطعة' : `ال${u.name}`} (${CURRENCIES[cur].symbol})`, v, canSave ? 'يُحفظ في بطاقة الصنف، ولن نسألك عنه ثانية' : 'لهذه الفاتورة فقط'),
      button('بِع بهذا السعر', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
      canSave ? button('يُعطى مجانًا', { kind: 'text', block: true, onclick: async () => { await app.meta.set(FREE, [...free, product.id].slice(-200)); end(product); close(); } }) : null,
    ), { title: `كم سعر «${product.name}»؟`, onClose: () => end(null) });
    setTimeout(() => v.focus(), 150);
  });
}
