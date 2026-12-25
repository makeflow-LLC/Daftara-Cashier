// أسعار الزبائن الخاصة على الجهاز (المنطق في domain/custprices.js).
// معرّف السجل مشتق من الزبون والصنف والوحدة: جهازان كتبا السعر نفسه يكتبان سجلًا واحدًا، وآخرهما يفوز.
import { derivedUuid } from '../../core/ids.js';
import { priceMap, specialProblem } from '../../domain/custprices.js';

const idOf = (customerId, productId, unitId) => derivedUuid(`cprice:${customerId}:${productId}:${unitId || ''}`);

export function createCustomerPrices({ db, store }) {
  const rowsOf = async (id) => (await db.customer_prices.where('customer_id').equals(id).toArray()).filter((r) => !r.deleted && r.price > 0);
  const log = (w, data) => w.append('audit_log', { user_id: w.ctx.userId ?? null, action: 'customer_price', entity: 'customer', entity_id: data.customer, data });

  async function write(customerId, { productId, unitId = null, price, currency }, name) {
    const id = idOf(customerId, productId, unitId);
    const was = await db.customer_prices.get(id);
    const from = was && !was.deleted ? was.price : null;
    if (from === price && (!was || was.currency === currency)) return false;
    await store.write(async (w) => {
      await w.put('customer_prices', { ...(was || {}), id, customer_id: customerId, product_id: productId, unit_id: unitId, price: price ?? was?.price ?? 0, currency: currency || was?.currency || 'ILS', deleted: price === null });
      await log(w, { customer: customerId, product: productId, unit: unitId, name, from, to: price, currency: currency || was?.currency || 'ILS' });
    });
    return true;
  }
  async function nameOf(productId, unitId) {
    const [p, u] = await Promise.all([db.products.get(productId), unitId ? db.product_units.get(unitId) : null]);
    return `${p ? p.name : 'صنف'}${u ? ` (${u.name})` : ''}`;
  }

  return {
    /** أسعار الزبون لشاشة البيع: Map (domain/custprices.js priceMap). */
    async mapOf(customerId) { return priceMap(await rowsOf(customerId)); },
    async count(customerId) { return (await rowsOf(customerId)).length; },
    /** أسعاره بأصنافها وأسعارها العادية، بترتيب الاسم. صنف حُذف لا يظهر. */
    async list(customerId) {
      const rows = [...priceMap(await rowsOf(customerId)).values()];
      const [products, units, stock] = await Promise.all([
        db.products.bulkGet(rows.map((r) => r.product_id)), db.product_units.bulkGet(rows.map((r) => r.unit_id || '')), db.stock.bulkGet(rows.map((r) => r.product_id)),
      ]);
      return rows.map((r, i) => ({ ...r, product: products[i], unit: r.unit_id ? units[i] : null, avgCost: stock[i]?.avgCost || null }))
        .filter((r) => r.product && !r.product.deleted && (!r.unit_id || (r.unit && !r.unit.deleted)))
        .map((r) => ({ ...r, name: r.unit ? `${r.product.name} (${r.unit.name})` : r.product.name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    },
    async set(customerId, { productId, unitId = null, price, currency }) {
      const bad = specialProblem(price);
      if (bad) throw Object.assign(new Error(bad), { errors: { price: bad } });
      return write(customerId, { productId, unitId, price, currency }, await nameOf(productId, unitId));
    },
    async remove(customerId, { productId, unitId = null }) {
      return write(customerId, { productId, unitId, price: null }, await nameOf(productId, unitId));
    },
    /** ينسخ أسعار زبون إلى آخر. ما له سعر خاص عند الثاني يبقى كما هو. يرجع عدد ما نُسخ. */
    async copy(fromId, toId) {
      const [from, to] = await Promise.all([rowsOf(fromId), rowsOf(toId)]);
      const has = priceMap(to);
      const fresh = [...priceMap(from)].filter(([k]) => !has.has(k)).map(([, r]) => r);
      if (!fresh.length) return 0;
      await store.write(async (w) => {
        for (const r of fresh) {
          const id = idOf(toId, r.product_id, r.unit_id), was = await db.customer_prices.get(id);
          await w.put('customer_prices', { ...(was || {}), id, customer_id: toId, product_id: r.product_id, unit_id: r.unit_id || null, price: r.price, currency: r.currency, deleted: false });
        }
        await log(w, { customer: toId, source: fromId, count: fresh.length });
      });
      return fresh.length;
    },
    /** بكم أخذ هذا الزبون الصنف آخر مرة: { price, at } بعملة المحل، أو null. */
    async lastSold(customerId, productId, unitId = null) {
      const lines = (await db.invoice_lines.where('product_id').equals(productId).toArray()).filter((l) => (l.unit_id || null) === (unitId || null));
      if (!lines.length) return null;
      const invoices = await db.invoices.bulkGet([...new Set(lines.map((l) => l.invoice_id))]);
      const mine = new Map(invoices.filter((i) => i && i.customer_id === customerId && i.type === 'sale' && i.status === 'final' && !i.deleted).map((i) => [i.id, i]));
      let best = null;
      for (const l of lines) { const inv = mine.get(l.invoice_id); if (inv && (!best || inv.created_at > best.at) && l.qty > 0) best = { price: Math.round((l.total * 1000) / l.qty), at: inv.created_at }; }
      return best;
    },
  };
}
