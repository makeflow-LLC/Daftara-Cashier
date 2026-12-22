// قراءة عمليات «ربط الحبة بالكرتونة» من قاعدة الجهاز، وضبط سطور الفواتير الأقدم منها عليها (الحساب في domain/link.js).
import { linkEvents, rescaleLines } from '../domain/link.js';

/**
 * سطور فاتورة محفوظة بوحدة المخزون الحالية. تُستعمل حيث تُبنى منها حركات مخزون (مرتجع، إلغاء، تعديل) لا للعرض.
 * branchId: مكان بضاعة الفاتورة (null = المحل). enteredAt: وقت إدخالها الفعلي إن كانت بتاريخ قديم.
 */
export async function currentLines(db, lines, { branchId = null, enteredAt = null } = {}) {
  const ids = [...new Set(lines.map((l) => l.product_id).filter(Boolean))];
  if (!ids.length) return lines;
  const audit = (await db.audit_log.toArray()).filter((a) => a.action === 'link_piece');
  // الصنف المدموج قد يكون رُبط بعد دمجه أيضًا: نقرأ حركات الصنف الذي دُمج فيه كذلك
  for (const a of audit) if (a.data?.piece && ids.includes(a.data.piece) && !ids.includes(a.entity_id)) ids.push(a.entity_id);
  const [movements, prices, packs] = await Promise.all([
    db.movements.where('product_id').anyOf(ids).toArray(),
    db.price_history.where('product_id').anyOf(ids).toArray(),
    db.product_units.where('product_id').anyOf(ids).toArray(),
  ]);
  return rescaleLines(lines, linkEvents({ audit, movements, prices, packs }), { branchId, enteredAt });
}
