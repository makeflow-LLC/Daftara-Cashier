// طلبيات المحل من التجار على الجهاز (المنطق في domain/supply.js). ما وصل يُقرأ من فواتير الشراء المرتبطة كل مرة.
import { cleanItems, supplyProblem, supplyProgress, sortSupplies, usualItems, supplyItem } from '../../domain/supply.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';
import { rowsBy } from '../../core/db.js';

export function createSupplyRepo({ db, store, getContext, clock }) {
  const fail = (message) => { throw Object.assign(new Error(message), { errors: { form: message } }); };
  const alive = (o) => !!o && !o.deleted;
  const linkedTo = (i) => (i.deleted || i.status === 'void' ? null : i.notes?.supply || null);
  async function linked(orders) {
    const ids = new Set(orders.map((o) => o.id));
    const invoices = ids.size ? (await db.invoices.where('type').equals('purchase').toArray()).filter((i) => ids.has(linkedTo(i))) : [];
    const lines = await rowsBy(db, 'invoice_lines', 'invoice_id', invoices.map((i) => i.id));
    const orderOf = new Map(invoices.map((i) => [i.id, linkedTo(i)]));
    const by = new Map(orders.map((o) => [o.id, { invoices: [], lines: [] }]));
    for (const i of invoices) by.get(orderOf.get(i.id)).invoices.push(i);
    for (const l of lines) if (!l.deleted) by.get(orderOf.get(l.invoice_id)).lines.push(l);
    return orders.map((o) => {
      const x = by.get(o.id);
      return { ...o, progress: supplyProgress(o, x.lines), invoices: x.invoices.sort((a, b) => (a.created_at < b.created_at ? 1 : -1)) };
    });
  }
  const setStatus = async (id, status, only) => {
    const o = await db.supplier_orders.get(id);
    if (!alive(o)) fail('الطلبية غير موجودة');
    if (!only.includes(o.status)) fail('تغيّرت حال هذه الطلبية — افتحها من جديد');
    return store.patch('supplier_orders', id, { status, status_at: clock() });
  };

  const repo = {
    /** كل الطلبيات بما وصل منها، المفتوحة أولًا. */
    async list() { return sortSupplies(await linked((await db.supplier_orders.toArray()).filter(alive))); },
    async get(id) {
      const o = id ? await db.supplier_orders.get(id) : null;
      return alive(o) ? (await linked([o]))[0] : null;
    },
    /** طلبيات تاجر، المفتوحة أولًا. */
    async forSupplier(supplierId) {
      return sortSupplies(await linked((await db.supplier_orders.where('supplier_id').equals(supplierId).toArray()).filter(alive)));
    },
    async openFor(supplierId) { return (await repo.forSupplier(supplierId)).filter((o) => o.progress.open); },

    /** طلبية جديدة أو تعديل طلبية مفتوحة. sent: أُرسلت الآن للتاجر. */
    async save({ id = null, supplier, items, due_date = null, note = null }, { sent = false } = {}) {
      const fields = {
        supplier_id: supplier?.id || null, supplier_name: supplier?.name ? String(supplier.name).slice(0, 120) : null,
        items: cleanItems(items), due_date: due_date || null, note: String(note || '').trim().slice(0, 300) || null,
      };
      const bad = supplyProblem(fields);
      if (bad) fail(bad);
      if (sent) fields.sent_at = clock();
      if (id) {
        const old = await repo.get(id);
        if (!old) fail('الطلبية غير موجودة');
        if (!old.progress.open) fail('الطلبية انتهت — لا تُعدَّل');
        await store.patch('supplier_orders', id, fields);
        return repo.get(id);
      }
      const saved = await store.write(async (w) => {
        const seq = ((await db.meta.get('seq:supply'))?.value || 0) + 1;
        await db.meta.put({ key: 'seq:supply', value: seq });
        const { prefix, deviceId } = getContext();
        const number = formatInvoiceNumber(/^[A-Z]{1,3}$/.test(prefix || '') ? prefix : 'A', 'supply', seq);
        return w.put('supplier_orders', { ...fields, seq, number, status: 'open', status_at: clock(), device_id: deviceId ?? null });
      });
      return repo.get(saved.id);
    },
    markSent: (id) => store.patch('supplier_orders', id, { sent_at: clock() }),
    /** الباقي منها لن يصل. */
    close: (id) => setStatus(id, 'closed', ['open', 'closed']),
    cancel: (id) => setStatus(id, 'cancelled', ['open', 'closed']),
    reopen: (id) => setStatus(id, 'open', ['open', 'closed', 'cancelled']),

    /** ما تشتريه عادة من هذا التاجر بآخر كمية ووحدة: [{ p, pack, qty (بوحدتها), times }]. products من app.products.list(). */
    async usual(supplierId, products) {
      const invoices = (await db.invoices.where('type').equals('purchase').toArray())
        .filter((i) => i.supplier_id === supplierId && !i.deleted && i.status !== 'void').sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 60).reverse();
      const order = new Map(invoices.map((i, n) => [i.id, n]));
      const lines = await rowsBy(db, 'invoice_lines', 'invoice_id', order.keys());
      const by = new Map(products.map((p) => [p.id, p]));
      return usualItems(lines.sort((a, b) => order.get(a.invoice_id) - order.get(b.invoice_id))).filter((x) => by.has(x.product_id)).map((x) => {
        const p = by.get(x.product_id);
        const pack = x.unit_id && p.pack && p.pack.id === x.unit_id ? p.pack : null;
        return { p, pack, qty: x.unit_id && !pack ? supplyItem(p).qty : x.qty, times: x.times };
      });
    },
  };
  return repo;
}
