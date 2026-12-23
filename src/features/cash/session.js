// الجلسة المفتوحة التي تُكتب عليها حركة نقد الآن: جلسة درج المحل، أو درج الموظف الحالي حين «صندوق لكل موظف» شغّال
// (ctx.drawer — يضبطه core/app.js). مشتركة بين البيع والزبائن والمخزون والمصاريف والمحاسبة.
import { drawerOf } from '../../domain/cash.js';

export async function openSessionId(db, ctx, { sameDevice = false } = {}) {
  const key = ctx?.drawer || null;
  const s = (await db.cash_sessions.orderBy('opened_at').reverse().limit(60).toArray())
    .find((x) => !x.deleted && !x.closed_at && drawerOf(x) === key && (key || !sameDevice || !x.device_id || x.device_id === ctx.deviceId));
  return s ? s.id : null;
}
