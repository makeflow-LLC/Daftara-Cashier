// أرقام المندوبين من السجلات: مبيعات كل واحد وتحصيله وحركات سيارته في فترة (الحساب في domain/reps.js).
import { rowsBy } from '../../core/db.js';
import { repDay, repsOf } from '../../domain/reps.js';

export function createRepsRepo({ db, getSettings = () => ({}) }) {
  const list = () => repsOf(getSettings().staff);
  return {
    list,
    /** أيام مندوبين في فترة: Map(id → repDay). from/to: ISO، to غير شاملة. */
    async days(members, { from, to }) {
      const places = members.filter((m) => m.place).map((m) => m.place);
      const since = (table) => db.table(table).where('created_at').aboveOrEqual(from).toArray();
      const [invoices, payments, movements, expenses, methods, stock] = await Promise.all([
        since('invoices'), since('payments'), places.length ? since('movements') : [], db.expenses.toArray(), db.payment_methods.toArray(),
        places.length ? rowsBy(db, 'wh_stock', 'branch_id', places) : [],
      ]);
      const cash = new Set(['drawer', ...methods.filter((m) => m.kind === 'cash').map((m) => m.id)]);
      // فاتورة ألغاها غير المندوب (المدير من المحل): كأنها لم تكن في يومه، وإلا طولب بنقد فاتورة ملغاة.
      // وإن ألغاها هو بقي قبضها وردّها، كل في يومه.
      const voided = new Map(invoices.filter((i) => i.status === 'void').map((i) => [i.id, i.created_by]));
      const undone = new Set(payments.filter((p) => p.direction === 'out' && voided.has(p.invoice_id) && voided.get(p.invoice_id) !== p.created_by).map((p) => p.invoice_id));
      const mine = (rows, id) => rows.filter((r) => r.created_by === id);
      return new Map(members.map((m) => [m.id, repDay({
        invoices: mine(invoices, m.id), payments: mine(payments, m.id).filter((p) => !undone.has(p.invoice_id)),
        expenses: mine(expenses, m.id).filter((e) => e.method_id && cash.has(e.method_id)),
        movements: m.place ? movements.filter((x) => x.branch_id === m.place) : [],
        stock: new Map(stock.filter((s) => s.branch_id === m.place).map((s) => [s.product_id, s.qty])),
        from, to,
      })]));
    },
    /** ينقل كل ما في السيارة إلى المحل (آخر النهار). يرجع عدد الأصناف. */
    async carLines(place) {
      const [rows, products] = await Promise.all([db.wh_stock.where('branch_id').equals(place).toArray(), db.products.toArray()]);
      const names = new Map(products.filter((p) => !p.deleted).map((p) => [p.id, p.name]));
      return rows.filter((s) => s.qty > 0 && names.has(s.product_id)).map((s) => ({ product_id: s.product_id, name: names.get(s.product_id), qty: s.qty }));
    },
  };
}
