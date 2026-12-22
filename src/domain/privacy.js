// خصوصية الشاشة (نقي): ما يراه زبون واقف أمام الكاشير عند اختيار زبون آخر.

export const PICKER_MIN = 2;

/**
 * الزبائن الذين يظهرون في نافذة الاختيار، أو null = لا أسماء بعد (لم يُكتب ما يكفي).
 * search: بحث المستودع (بالاسم أو الجوال). showAll: طلب البائع رؤية كل الأسماء، أو أطفأ الإخفاء من الإعدادات.
 */
export function pickerMatches(list, query, search, showAll = false) {
  const q = String(query || '').trim();
  if (q.length >= PICKER_MIN) return search(list, q).slice(0, showAll ? 40 : 12);
  return showAll ? search(list, q).slice(0, 200).sort((a, b) => a.name.localeCompare(b.name, 'ar')) : null;
}

/** آخر ثلاثة أرقام من الجوال: تفرّق بين اسمين متشابهين ولا تكشف الرقم. */
export function phoneTail(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length > 3 ? `••• ${d.slice(-3)}` : d;
}
