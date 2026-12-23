// سجل التعديلات على الجهاز: يجمع سجل العمليات وتغيير الأسعار وتصحيح المخزون وحذف القيود وفروقات الصندوق لمدة (العرض في domain/trail.js).
import { trailEvents } from '../../domain/trail.js';
import { isVoidEntry, VOID_PREFIX } from '../../domain/ledger.js';

export function createTrailRepo({ db, getSettings = () => ({}), getCurrency = () => 'ILS' }) {
  return {
    /** كل ما حدث منذ from (ISO)، الأحدث أولًا. */
    async events(from) {
      const since = (t) => db.table(t).where('created_at').aboveOrEqual(from).toArray();
      const names = async (t) => new Map((await db.table(t).toArray()).map((x) => [x.id, x.name]));
      const [audit, prices, movements, customerEntries, supplierEntries, sessions, products, customers, suppliers, categories, methods] = await Promise.all([
        since('audit_log'), since('price_history'), since('movements'), since('customer_entries'), since('supplier_entries'),
        db.cash_sessions.toArray(), names('products'), names('customers'), names('suppliers'), names('categories'), names('payment_methods'),
      ]);
      const origins = (list) => list.filter((e) => isVoidEntry(e) && !e.invoice_id).map((e) => e.note.slice(VOID_PREFIX.length));
      const [oc, os] = await Promise.all([db.customer_entries.bulkGet(origins(customerEntries)), db.supplier_entries.bulkGet(origins(supplierEntries))]);
      return trailEvents(
        { audit, prices, movements, customerEntries, supplierEntries, sessions: sessions.filter((s) => s.closed_at && s.closed_at >= from) },
        { currency: getCurrency(), staff: getSettings().staff, products, customers, suppliers, categories, methods, entries: new Map([...oc, ...os].filter(Boolean).map((e) => [e.id, e])) },
      );
    },
  };
}
