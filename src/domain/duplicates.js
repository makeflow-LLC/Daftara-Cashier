// الأصناف المكررة (نقي): الاسم نفسه مكتوب مرتين، ولو اختلف الباركود أو شكل الحروف (بعد نقل ملف Excel مثلًا).
import { normalizeArabic } from './product.js';

const keyOf = (p) => normalizeArabic(p.name).replace(/\s+/g, ' ').trim();

/**
 * مجموعات الأصناف ذات الاسم الواحد (اثنان فأكثر)، وأول كل مجموعة هو الأولى بالبقاء:
 * ما بِيع أو اشتُري منه (used)، ثم ما له باركود، ثم ما فيه كمية، ثم الأقدم.
 */
export function duplicateGroups(products, used = new Set()) {
  const by = new Map();
  for (const p of products) {
    const k = keyOf(p);
    if (!k) continue;
    if (by.has(k)) by.get(k).push(p); else by.set(k, [p]);
  }
  const isUsed = (p) => used.has(p.id) || !!(p.kids && p.kids.some((k) => used.has(k.id)));
  const rank = (p) => (isUsed(p) ? 4 : 0) + (p.barcode ? 2 : 0) + (p.qty > 0 ? 1 : 0);
  return [...by.values()].filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => rank(b) - rank(a) || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)));
}

/** ما يُحذف ليبقى من كل اسم صنف واحد. ما بِيع منه أو اشتُري لا يُقترح أبدًا. */
export function extraCopies(groups, used = new Set()) {
  return groups.flatMap((g) => g.slice(1)).filter((p) => !used.has(p.id) && !(p.kids && p.kids.some((k) => used.has(k.id))));
}
