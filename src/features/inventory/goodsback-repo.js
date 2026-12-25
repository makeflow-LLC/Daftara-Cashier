// ما بقي عندك من كل فاتورة شراء وهل يُرجَع (المنطق في domain/goodsback.js). يُحسب من الفواتير والمخزون كل مرة.
import { goodsBack, cleanTerms, termsOf } from '../../domain/goodsback.js';
import { purchaseReturnable } from '../../domain/inventory.js';
import { lineExpiry } from '../../domain/lots.js';
import { QTY_SCALE } from '../../domain/units.js';
import { localDay } from '../../domain/offers.js';
import { rowsBy } from '../../core/db.js';
import { currentLines } from '../../core/links.js';

const RATE_MS = 30 * 86400000;

export function createGoodsBack({ db, clock, inventory, getSettings, saveSettings }) {
  const fail = (message) => { throw Object.assign(new Error(message), { errors: { form: message } }); };
  const repo = {
    /** كل ما بقي من المشتريات وحكمه. productId: صنف واحد، supplierId: تاجر واحد. */
    async list({ productId = null, supplierId = null } = {}) {
      const [stockRows, wh, suppliers, all] = await Promise.all([db.stock.toArray(), db.wh_stock.toArray(), db.suppliers.toArray(), db.invoices.where('type').anyOf('purchase', 'purchase_return').toArray()]);
      const stock = new Map(), total = new Map();
      const put = (pid, branch, qty) => { if (!(qty > 0)) return; stock.set(`${pid}|${branch}`, qty); total.set(pid, (total.get(pid) || 0) + qty); };
      for (const s of stockRows) put(s.product_id, '', s.qty);
      for (const s of wh) put(s.product_id, s.branch_id, s.qty);
      const live = all.filter((i) => !i.deleted && i.status !== 'void');
      // كل المشتريات، ولو طُلب تاجر واحد: الموجود يُنسب إلى الأحدث أيًّا كان بائعه
      const bought = new Map(live.filter((i) => i.type === 'purchase').map((i) => [i.id, i]));
      const backOf = new Map(live.filter((i) => i.type === 'purchase_return' && i.original_invoice_id).map((i) => [i.id, i.original_invoice_id]));
      const mine = (l) => l.product_id && total.has(l.product_id) && (!productId || l.product_id === productId);
      const raw = (await rowsBy(db, 'invoice_lines', 'invoice_id', [...bought.keys(), ...backOf.keys()])).filter(mine);
      const lines = [];
      const byBranch = new Map();
      for (const l of raw) { const b = (bought.get(l.invoice_id) || bought.get(backOf.get(l.invoice_id)))?.branch_id || null; if (!byBranch.has(b)) byBranch.set(b, []); byBranch.get(b).push(l); }
      for (const [branchId, list] of byBranch) lines.push(...(await currentLines(db, list, { branchId })));
      const own = new Map(), back = new Map();
      for (const l of lines) {
        const [m, k] = bought.has(l.invoice_id) ? [own, l.invoice_id] : [back, backOf.get(l.invoice_id)];
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(l);
      }
      const buys = [], first = new Map();
      for (const [id, list] of own) {
        const inv = bought.get(id);
        for (const r of purchaseReturnable(list, back.get(id) || [])) {
          const l = r.line;
          if (!first.has(l.product_id) || inv.created_at < first.get(l.product_id)) first.set(l.product_id, inv.created_at);
          if (!(r.returnable > 0)) continue;
          buys.push({
            key: `${l.product_id}|${inv.branch_id || ''}`, product_id: l.product_id, invoice_id: id, number: inv.number, supplier_id: inv.supplier_id, branch_id: inv.branch_id || null, at: inv.created_at,
            qty: Math.round((r.returnable * (l.unit_factor || QTY_SCALE)) / QTY_SCALE), value: l.qty > 0 ? Math.round((l.total * r.returnable) / l.qty) : 0, expiry: lineExpiry(inv, l),
          });
        }
      }
      const ids = [...new Set(buys.map((b) => b.product_id))];
      const now = Date.parse(clock());
      const sold = new Map();
      const want = new Set(ids);
      for (const m of await db.movements.where('created_at').above(new Date(now - RATE_MS).toISOString()).toArray()) {
        if ((m.type === 'sale' || m.type === 'sale_return') && want.has(m.product_id)) sold.set(m.product_id, (sold.get(m.product_id) || 0) - m.qty);
      }
      const lots = new Map();
      if (buys.some((b) => b.expiry)) for (const [pid, places] of await inventory.lots(productId || undefined)) for (const [b, l] of places) lots.set(`${pid}|${b}`, l);
      const products = new Map((await db.products.bulkGet(ids)).filter((p) => p && !p.deleted).map((p) => [p.id, p]));
      const rows = goodsBack({ buys, stock, lots, total, products, suppliers: new Map(suppliers.filter((s) => !s.deleted).map((s) => [s.id, s])), settings: getSettings(), sold, first, today: localDay(new Date(now)) });
      return supplierId ? rows.filter((r) => r.supplier.id === supplierId) : rows;
    },
    /** لا شيء يُحسب إن لم تُكتب شروط أي تاجر بعد. */
    async forAgenda() {
      return Object.values(getSettings().returnTerms || {}).some((t) => t && t.mode !== 'no') ? repo.list() : [];
    },
    terms: (supplierId) => termsOf(getSettings(), supplierId),
    /** يحفظ شرط التاجر، أو يزيله (null). */
    async setTerms(supplierId, terms) {
      const r = terms ? cleanTerms(terms) : { value: null };
      if (r.error) fail(r.error);
      const next = { ...(getSettings().returnTerms || {}) };
      if (r.value) next[supplierId] = r.value; else delete next[supplierId];
      await saveSettings({ returnTerms: next });
      return r.value;
    },
  };
  return repo;
}
