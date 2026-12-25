// خانة «كم كلّفك؟» لما يُباع بلا صنف مسجّل (سطر يدوي، مبلغ بلا صنف، تعديل السطر): بدون التكلفة لا يُعرف الربح.
// ما كُتب من قبل لهذا الاسم يظهر وحده. فارغة = غير معروفة (لا تدخل الربح)، وصفر = خدمة ثمنها كله ربح.
import { h, fill, num } from '../../ui/dom.js';
import { input as makeInput } from '../../ui/components.js';
import { formatMoney, parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';

/**
 * name(), price(): المكتوب الآن. costOf(name, price): المعروف من قبل أو null. value: تكلفة السطر الحالية.
 * يرجع { el, input, sync(): حين يتغيّر الاسم أو السعر، read() → { cost: مبلغ|null } أو { error }, typed(): ما كتبه بيده، set(نص) }.
 * canCost = false: لا تظهر، وread() يرجع المعروف من قبل.
 */
export function costInput({ base, canCost, name, price, costOf, value = null, compact = false }) {
  const text = (v) => formatDecimal(v, CURRENCIES[base].minor, { trim: true, group: false });
  const box = makeInput({ class: `input ${compact ? 'mi-cost-in' : ''}`, dir: 'ltr', inputmode: 'decimal', placeholder: '؟', enterkeyhint: 'next', 'aria-label': 'تكلفة الواحدة عليك' });
  const hint = h('span', { class: 'mi-cost-hint' });
  const el = h('label', { class: compact ? 'mi-cost' : 'mi-cost mi-cost-lg', hidden: !canCost }, h('span', { class: 'mi-cost-label' }, 'كم كلّفك؟'), box, hint);
  let own = value !== null; // كتبه المستخدم: لا يغيّره الاقتراح
  if (own) box.value = text(value);

  const read = () => {
    if (!canCost) return { cost: known() };
    if (!box.value.trim()) return { cost: null };
    const v = parseMoney(box.value, base);
    if (v === null || v < 0) return { error: 'التكلفة غير صحيحة' };
    if (v === 0 && !String(name() || '').trim()) return { error: 'اكتب اسم الخدمة ليُحسب ثمنها ربحًا' };
    return { cost: v };
  };
  const known = () => { const n = String(name() || '').trim(), p = price(); return n && p > 0 ? costOf(n, p) : null; };
  function paint() {
    const r = read(), p = price();
    el.classList.toggle('is-loss', !r.error && r.cost > 0 && p > 0 && r.cost > p);
    fill(hint, r.error ? r.error : r.cost === null ? 'بلا تكلفة لا يُحسب ربح' : r.cost === 0 ? 'خدمة: كله ربح'
      : !(p > 0) ? null : [r.cost > p ? 'خسارة ' : 'ربحك ', num(formatMoney(Math.abs(p - r.cost), base))]);
  }
  function sync() {
    if (!canCost) return;
    if (!own) { const k = known(); box.value = k === null ? '' : text(k); }
    paint();
  }
  box.addEventListener('input', () => { own = box.value.trim() !== ''; paint(); });
  sync();
  return { el, input: box, sync, read, typed: () => (own ? box.value : ''), set: (v) => { box.value = v; own = true; paint(); } };
}
