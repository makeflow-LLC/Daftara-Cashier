// اسم مكرر (نقي): من ينقل دفتره القديم إلى التطبيق قد يكتب الزبون أو التاجر مرتين، فيتوزّع حسابه على صفحتين.
// ننبّه ولا نمنع: قد يحمل شخصان الاسم نفسه.
import { normalizeArabic } from './product.js';
import { normalizePhone } from './ledger.js';

/**
 * أول من يحمل الاسم نفسه (بلا فرق بين أ/ا و ة/ه والمسافات) أو رقم الجوال نفسه بأي صيغة، أو null.
 * من يطابق الاثنين معًا أولًا، ثم الجوال، ثم الاسم. يرجع { row, by: 'both' | 'phone' | 'name' }.
 */
export function findSame(list, { name = '', phone = '' } = {}, exceptId = null) {
  const n = normalizeArabic(name), p = normalizePhone(phone);
  let best = null;
  const rank = { both: 3, phone: 2, name: 1 };
  for (const row of list) {
    if (row.id === exceptId || row.deleted) continue;
    const byName = !!n && normalizeArabic(row.name) === n, byPhone = !!p && normalizePhone(row.phone) === p;
    const by = byName && byPhone ? 'both' : byPhone ? 'phone' : byName ? 'name' : null;
    if (by && (!best || rank[by] > rank[best.by])) best = { row, by };
  }
  return best;
}

/** سطر التنبيه: «أبو أحمد» مسجّل عندك بنفس الاسم ورقم الجوال. */
export const sameText = ({ row, by }) => `«${row.name}» مسجّل عندك ${by === 'both' ? 'بنفس الاسم ورقم الجوال' : by === 'phone' ? 'بنفس رقم الجوال' : 'بنفس الاسم'}.`;
