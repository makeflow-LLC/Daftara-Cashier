// ما يصل شاشة الزبون (نقي). قائمة مغلقة: لا يخرج إلا ما هو مكتوب هنا، فلا يصل اسم زبون أو دينه أو ربح السطر أو تكلفته
// مهما وضعت الشاشات في الحالة. المبالغ نصوص جاهزة لأن الصفحة (display.html) بلا وحدات.
import { formatMoney } from './currency.js';
import { formatQty, unit } from './units.js';

const MAX_LINES = 60;

export function displayState(s, { shop, currency }) {
  const m = (v) => (Number.isSafeInteger(v) ? formatMoney(v, currency) : null);
  const base = { shop: { name: shop.name, logo: shop.logo || null } };
  if (s.kind === 'cart' && s.lines?.length) {
    return { ...base, kind: 'cart', count: s.lines.length, total: m(s.total), discount: s.discount > 0 ? m(s.discount) : null,
      lines: s.lines.slice(-MAX_LINES).map((l) => ({ name: l.name, calc: `${formatQty(l.qty)}${unit(l.unit).measured ? ` \u2068${unit(l.unit).short}\u2069` : ''} × ${formatMoney(l.unit_price, currency, { symbol: false })}`, total: m(l.total) })) };
  }
  if (s.kind === 'pay') return { ...base, kind: 'pay', total: m(s.total) };
  if (s.kind === 'qr') return { ...base, kind: 'qr', svg: s.svg, amount: m(s.amount), wallet: s.wallet, number: s.number || null };
  if (s.kind === 'done') return { ...base, kind: 'done', total: m(s.total), paid: s.paid > s.total ? m(s.paid) : null, change: s.change > 0 ? m(s.change) : null };
  return { ...base, kind: 'idle' };
}
