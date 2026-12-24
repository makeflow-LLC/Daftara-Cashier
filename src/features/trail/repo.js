// سجل الحركات والتعديلات على الجهاز: يجمع السجلات لمدة ويسلمها للعرض (domain/moves.js و domain/trail.js).
import { trailEvents } from '../../domain/trail.js';
import { moveEvents, allMoves } from '../../domain/moves.js';
import { isVoidEntry, VOID_PREFIX } from '../../domain/ledger.js';

export function createTrailRepo({ db, getSettings = () => ({}), getCurrency = () => 'ILS' }) {
  async function read(from) {
    const since = (t) => db.table(t).where('created_at').aboveOrEqual(from).toArray();
    const names = async (t) => new Map((await db.table(t).toArray()).map((x) => [x.id, x.name]));
    const [audit, prices, movements, customerEntries, supplierEntries, sessions, products, customers, suppliers, categories, methods] = await Promise.all([
      since('audit_log'), since('price_history'), since('movements'), since('customer_entries'), since('supplier_entries'),
      db.cash_sessions.toArray(), names('products'), names('customers'), names('suppliers'), names('categories'), names('payment_methods'),
    ]);
    const origins = (list) => list.filter((e) => isVoidEntry(e) && !e.invoice_id).map((e) => e.note.slice(VOID_PREFIX.length));
    const [oc, os] = await Promise.all([db.customer_entries.bulkGet(origins(customerEntries)), db.supplier_entries.bulkGet(origins(supplierEntries))]);
    return {
      since, data: { audit, prices, movements, customerEntries, supplierEntries, sessions },
      ctx: { currency: getCurrency(), staff: getSettings().staff, products, customers, suppliers, categories, methods, entries: new Map([...oc, ...os].filter(Boolean).map((e) => [e.id, e])) },
    };
  }
  const edits = ({ data, ctx }, from) => trailEvents({ ...data, sessions: data.sessions.filter((s) => s.closed_at && s.closed_at >= from) }, ctx);
  return {
    /** التعديلات والحذف منذ from (ISO)، الأحدث أولًا. */
    async events(from) {
      return edits(await read(from), from).filter((e) => e.kind !== 'add');
    },
    /** كل الحركات منذ from: البيع والقبض والدفع والديون والإضافات، ومعها التعديلات. */
    async moves(from) {
      const r = await read(from);
      const recent = async (t) => (await db.table(t).toArray()).filter((x) => x.created_at >= from);
      const [invoices, payments, expenses, vouchers, cheques, orders, quotes, plans] = await Promise.all([
        r.since('invoices'), r.since('payments'), recent('expenses'), recent('vouchers'), db.cheques.toArray(), recent('orders'), recent('quotes'), recent('installment_plans'),
      ]);
      const more = { invoices, payments, expenses, vouchers, orders, quotes, plans, cheques: cheques.filter((c) => c.created_at >= from), allCheques: new Set(cheques.map((c) => c.id)) };
      return allMoves(moveEvents({ ...r.data, ...more }, r.ctx, from), edits(r, from));
    },
  };
}
