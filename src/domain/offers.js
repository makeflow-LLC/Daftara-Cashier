// العروض والخصومات (نقي): تُطبَّق تلقائيًا على السلة، فلا يتذكر الكاشير شيئًا.
// العرض في settings.offers للمحل:
//   { id, type, target: { kind: 'product'|'category'|'all', id }, percent (نقاط أساس: 1000 = 10%),
//     buy, get (اشترِ buy واحصل على get مجانًا), qty, price (bundle: qty قطع بسعر price — volume: من qty فأكثر الواحدة بـ price),
//     unit (volume: معرّف العبوة، null = وحدة الصنف), from, to ('YYYY-MM-DD' أو null), active }
// الخصم يُكتب في خصم السطر نفسه (invoice_lines.discount) فيظهر في الفاتورة والتقارير بلا أعمدة جديدة.
// لا تراكم: لكل سطر أفضل عرض واحد. السطر الذي غيّر الكاشير سعره أو خصمه يدويًا لا تمسّه العروض.
import { percentOf, allocate } from './money.js';
import { lineAmount, QTY_SCALE } from './units.js';
import { formatMoney } from './currency.js';

export const OFFER_TYPES = Object.freeze({
  percent: { name: 'خصم بنسبة', hint: 'على صنف أو تصنيف أو كل المحل' },
  bxgy: { name: 'اشترِ واحصل مجانًا', hint: 'مثل: اشترِ 2 والثالث مجانًا' },
  bundle: { name: 'عدة قطع بسعر واحد', hint: 'مثل: 3 قطع بـ 10 ₪' },
  volume: { name: 'سعر أقل من كمية معيّنة', hint: 'مثل: من 10 كراتين الكرتونة بـ 95 بدل 100. يسري على المفرق والجملة' },
});

const pct = (bp) => `${(bp / 100).toFixed(bp % 100 ? 1 : 0)}%`;

/** هل العرض فعّال في هذا اليوم ('YYYY-MM-DD' بتوقيت الجهاز)؟ */
export function offerActive(o, today) {
  if (!o || o.active === false) return false;
  if (o.from && today < o.from) return false;
  if (o.to && today > o.to) return false;
  return true;
}

/** 'active' | 'scheduled' | 'ended' | 'off' */
export function offerState(o, today) {
  if (o.active === false) return 'off';
  if (o.from && today < o.from) return 'scheduled';
  if (o.to && today > o.to) return 'ended';
  return 'active';
}

/** نص العرض كما يقرؤه الزبون والكاشير. names: { product, category } */
export function offerTitle(o, names = {}, currency = 'ILS') {
  const on = o.target?.kind === 'all' ? 'كل المحل' : o.target?.kind === 'category' ? (names.category || 'التصنيف') : (names.product || 'الصنف');
  if (o.type === 'percent') return `خصم ${pct(o.percent)} على ${on}`;
  if (o.type === 'bxgy') return `${on}: اشترِ ${o.buy} واحصل على ${o.get} مجانًا`;
  if (o.type === 'bundle') return `${on}: ${o.qty} بـ ${formatMoney(o.price, currency)}`;
  if (o.type === 'volume') return `${on}${names.unit ? ` (${names.unit})` : ''}: من ${o.qty} فأكثر الواحدة بـ ${formatMoney(o.price, currency)}`;
  return 'عرض';
}

/** اسم قصير يظهر على سطر السلة. */
export function offerBadge(o, currency = 'ILS') {
  if (o.type === 'percent') return `−${pct(o.percent)}`;
  if (o.type === 'bxgy') return `${o.buy}+${o.get}`;
  if (o.type === 'bundle') return `${o.qty} بـ ${formatMoney(o.price, currency, { symbol: false })}`;
  if (o.type === 'volume') return `سعر ${o.qty}+`;
  return 'عرض';
}

/** رسالة خطأ بالعربية أو null. */
export function offerProblem(o) {
  if (!OFFER_TYPES[o.type]) return 'اختر نوع العرض';
  const kind = o.target?.kind;
  if (!['product', 'category', 'all'].includes(kind)) return 'اختر على ماذا العرض';
  if (kind !== 'all' && !o.target.id) return kind === 'product' ? 'اختر الصنف' : 'اختر التصنيف';
  if (o.type !== 'percent' && kind !== 'product') return 'هذا النوع لصنف واحد';
  if (o.type === 'percent' && !(Number.isInteger(o.percent) && o.percent > 0 && o.percent < 10000)) return 'النسبة بين 1% و 99%';
  if (o.type === 'bxgy' && !(Number.isInteger(o.buy) && o.buy >= 1 && Number.isInteger(o.get) && o.get >= 1)) return 'اكتب كم يشتري وكم يأخذ مجانًا';
  if (o.type === 'bundle' && !(Number.isInteger(o.qty) && o.qty >= 2 && Number.isInteger(o.price) && o.price > 0)) return 'اكتب العدد (2 أو أكثر) والسعر';
  if (o.type === 'volume' && !(Number.isInteger(o.qty) && o.qty >= 2 && Number.isInteger(o.price) && o.price > 0)) return 'اكتب من كم يبدأ السعر (2 أو أكثر) وسعر الواحدة';
  if (o.from && o.to && o.to < o.from) return 'تاريخ النهاية قبل البداية';
  return null;
}

function matches(o, line, categoryOf, parentOf) {
  const t = o.target || {};
  if (t.kind === 'all') return true;
  // عرض على موديل يشمل كل مقاساته وألوانه (domain/variants.js)
  if (t.kind === 'product') return !!line.product_id && (line.product_id === t.id || parentOf(line.product_id) === t.id);
  if (t.kind === 'category') return !!line.product_id && categoryOf(line.product_id) === t.id;
  return false;
}

// ما غيّر البائع سعره أو خصمه بيده لا عرض عليه. وسطر الجملة أو السعر الخاص سعرُه خاص أصلًا: لا يسري عليه إلا سعر الكمية (volume)
const open = (l) => !(l.discount > 0) && !String(l.key || '').endsWith(':custom');
const free = (l) => open(l) && !l.wholesale && !l.special;

/**
 * lines: سطور السلة (خصمها اليدوي في discount). يرجع { lines, saved, applied }:
 *   lines   نسخ السطور بخصم العرض مضافًا (offer_discount و offer: الشارة) — جاهزة للحساب والحفظ
 *   saved   مجموع ما وفّرته العروض
 *   applied معرّفات العروض المطبّقة
 */
export function applyOffers(lines, offers, { today, categoryOf = () => null, parentOf = () => null, currency = 'ILS' } = {}) {
  const live = (offers || []).filter((o) => offerActive(o, today) && !offerProblem(o));
  const disc = lines.map(() => 0);
  const used = lines.map(() => null);
  if (!live.length) return { lines: lines.map((l) => ({ ...l })), saved: 0, applied: [] };

  // 1) النسبة: أفضل نسبة لكل سطر
  lines.forEach((l, i) => {
    if (!free(l)) return;
    const base = lineAmount(l.unit_price, l.qty);
    for (const o of live) {
      if (o.type !== 'percent' || !matches(o, l, categoryOf, parentOf)) continue;
      const d = percentOf(base, o.percent);
      if (d > disc[i]) { disc[i] = d; used[i] = o; }
    }
  });

  // 2) العروض بالعدد (اشترِ واحصل، سعر للكمية): على مجموع قطع الصنف في السلة (بالوحدة الأساسية، قطع كاملة)
  // عرض الموديل على مجموع مقاساته معًا (تيشيرت S وآخر L = قطعتان)، وقبل عرض المقاس وحده
  const groups = new Map();
  const families = new Map();
  const taken = new Set();
  lines.forEach((l, i) => {
    if (!free(l) || l.unit_id || !l.product_id || l.qty % QTY_SCALE !== 0) return;
    const g = groups.get(l.product_id) || [];
    g.push(i);
    groups.set(l.product_id, g);
    const m = parentOf(l.product_id);
    if (m) families.set(m, [...(families.get(m) || []), i]);
  });
  for (const [pid, all] of [...families, ...groups]) {
    const idx = all.filter((i) => !taken.has(i));
    if (!idx.length) continue;
    const units = idx.reduce((a, i) => a + lines[i].qty / QTY_SCALE, 0);
    const price = Math.min(...idx.map((i) => lines[i].unit_price));
    let best = 0, bestOffer = null;
    for (const o of live) {
      if (o.target?.kind !== 'product' || o.target.id !== pid) continue;
      let d = 0;
      if (o.type === 'bxgy') d = Math.floor(units / (o.buy + o.get)) * o.get * price;
      else if (o.type === 'bundle') d = Math.max(0, Math.floor(units / o.qty) * (o.qty * price - o.price));
      if (d > best) { best = d; bestOffer = o; }
    }
    const current = idx.reduce((a, i) => a + disc[i], 0);
    if (!bestOffer || best <= current) continue;
    // نوزّع الخصم على سطور الصنف بنسبة قيمتها (لا يزيد خصم سطر عن قيمته)
    const totals = idx.map((i) => lineAmount(lines[i].unit_price, lines[i].qty));
    const shares = allocate(Math.min(best, totals.reduce((a, x) => a + x, 0)), totals);
    idx.forEach((i, k) => { disc[i] = shares[k]; used[i] = bestOffer; if (families.has(pid)) taken.add(i); });
  }

  // 3) سعر أقل من كمية معيّنة: على مجموع الصنف بالوحدة نفسها (كرتونة أو قطعة أو كيلو)، ومنه سطور الجملة والسعر الخاص
  for (const o of live) {
    if (o.type !== 'volume') continue;
    const idx = lines.map((l, i) => i).filter((i) => open(lines[i]) && matches(o, lines[i], categoryOf, parentOf) && (lines[i].unit_id || null) === (o.unit || null));
    if (!idx.length || idx.reduce((a, i) => a + lines[i].qty, 0) < o.qty * QTY_SCALE) continue;
    const cut = idx.map((i) => Math.max(0, lineAmount(lines[i].unit_price, lines[i].qty) - lineAmount(o.price, lines[i].qty)));
    if (cut.reduce((a, d) => a + d, 0) <= idx.reduce((a, i) => a + disc[i], 0)) continue;
    idx.forEach((i, k) => { disc[i] = cut[k]; used[i] = cut[k] ? o : null; });
  }

  const out = lines.map((l, i) => (disc[i] > 0
    ? { ...l, discount: (l.discount || 0) + disc[i], offer_discount: disc[i], offer: offerBadge(used[i], currency), offer_id: used[i].id }
    : { ...l }));
  return { lines: out, saved: disc.reduce((a, b) => a + b, 0), applied: [...new Set(used.filter(Boolean).map((o) => o.id))] };
}

/** تاريخ اليوم بتوقيت الجهاز 'YYYY-MM-DD'. */
export function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** لغة التواريخ المكتوبة بالكلام: ميلادية دائمًا، وبأسماء الشهور «يناير… ديسمبر» لا «كانون الأول»، وبأرقام 123. */
export const AR_DATE = 'ar-EG-u-ca-gregory-nu-latn';
