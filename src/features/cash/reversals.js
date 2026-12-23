// أي دفعة صحّحتها كل حركة «تصحيح دفعة»: من القيد العكسي في كشف صاحبها (void:<القيد الأصلي>).
// يستعملها الصندوق والتحويلات، فلا يُحسب ما أُلغي دخلًا في أي منهما.
export async function paymentReversals(db, payments) {
  const out = new Map();
  for (const p of payments) {
    if (p.invoice_id || !String(p.note || '').startsWith('تصحيح دفعة')) continue;
    const [table, key, id] = p.supplier_id ? [db.supplier_entries, 'supplier_id', p.supplier_id] : [db.customer_entries, 'customer_id', p.customer_id];
    if (!id) continue;
    const entry = (await table.where(key).equals(id).toArray()).find((e) => e.payment_id === p.id && String(e.note || '').startsWith('void:'));
    const orig = entry ? await table.get(entry.note.slice(5)) : null;
    if (orig && orig.payment_id) out.set(p.id, orig.payment_id);
  }
  return out;
}
