// «أسعار اليوم» (نقي): ما تتغير تكلفته وسعره كل يوم (دجاج، لحوم، خضار) في صفحة واحدة.
// shop.settings.dailyItems: معرّفات الأصناف المختارة. بلا اختيار بعد ← ما يُباع بالوزن أو المتر.
// وما يُكتب باليد في «يدوي» وله تكلفة محفوظة يظهر معها (settings.itemCosts، domain/costing.js).
import { isModel } from './variants.js';
import { costBook } from './costing.js';

export const DAILY_MAX = 80;

export function dailyIds(settings, products) {
  const raw = settings && settings.dailyItems;
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === 'string').slice(0, DAILY_MAX);
  return products.filter((p) => p.unit && p.unit !== 'piece' && !isModel(p)).slice(0, DAILY_MAX).map((p) => p.id);
}

/** سطور الصفحة: { products: أصناف (كما في products.list)، hand: [{ name, cost }] }. */
export function dailyRows(settings, products) {
  const by = new Map(products.map((p) => [p.id, p]));
  const hand = [...costBook(settings)].filter(([k, e]) => k.startsWith('n:') && e.c && e.name).map(([, e]) => ({ name: e.name, cost: e.c })).reverse().slice(0, DAILY_MAX);
  return { products: dailyIds(settings, products).map((id) => by.get(id)).filter((p) => p && !isModel(p)), hand };
}

/**
 * ما تغيّر في سطر: rows: [{ id | name, cost, sell, wasCost, wasSell }] (أرقام، أو null لخانة فارغة).
 * فارغة أو كما كانت = بلا تغيير. يرجع { products: [{ id, cost?, sell? }], hand: [{ name, cost }] }.
 */
export function dailyChanges(rows) {
  const out = { products: [], hand: [] };
  for (const r of rows) {
    const cost = r.cost > 0 && r.cost !== r.wasCost ? { cost: r.cost } : {};
    const sell = r.sell > 0 && r.sell !== r.wasSell ? { sell: r.sell } : {};
    if (r.id) { if (cost.cost || sell.sell) out.products.push({ id: r.id, ...cost, ...sell }); } else if (cost.cost) out.hand.push({ name: r.name, ...cost });
  }
  return out;
}
