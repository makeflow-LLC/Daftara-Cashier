// حفظ فواتير المشتريات المقروءة من ملف Excel (domain/purchase-file.js): فواتير شراء حقيقية بتاريخها، على موردها.
// - معاملة لكل مورد: فواتيره كلها ومعها ما دُفع منها، أو لا شيء منها.
// - إعادة رفع الملف لا تكرر فاتورة: معرّفها مشتق من موردها ورقمها وتاريخها. فاتورة أُلغيت هنا تدخل من جديد.
// - ما دُفع قبل استعمال البرنامج: قيد واحد في كشف المورد (رصيد سابق)، لا يمسّ الدرج ولا الصناديق.
// - صنف كُتبت كميته هنا (بطاقته أو جرد) بعد تاريخ الفاتورة: بضاعتها محسوبة فيما كُتب، فتُسجَّل الفاتورة ولا يزيد مخزونه
//   (حركة تعاكسها، والمتوسط كأنها لم تدخل). counted: لا تغيّر المخزون لأي صنف.
import { matchProducts, partyKey, fineOf } from '../../domain/purchase-file.js';
import { costFields, fineCost, PURCHASE_VOID, REVALUE_NOTE } from '../../domain/stock.js';
import { formatInvoiceNumber } from '../../domain/numbering.js';
import { extraCodes } from '../../domain/product.js';
import { divRound } from '../../domain/money.js';
import { QTY_SCALE } from '../../domain/units.js';
import { isModel } from '../../domain/variants.js';
import { uuid, derivedUuid } from '../../core/ids.js';
import { UNIT_NOTE } from '../products/repo.js';
import { rebuildStock } from '../../sync/engine.js';

export const PURCHASES_SOURCE = 'purchases';
export const PAID_BEFORE = 'مدفوع قبل استعمال البرنامج (استيراد Excel)';
const LAST = 'purchases:last';
const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);

export function createPurchaseImport({ db, store, inventory, getContext, clock = () => new Date().toISOString(), getCurrency = () => 'ILS', lock = () => null }) {
  const idOf = (inv, nth) => derivedUuid(`xl:${getContext().shopId}:${inv.supplier}:${inv.number || `سطر ${inv.row}`}:${inv.date}${nth ? `:${nth}` : ''}`);

  /** ما سيحدث لو استُورد الملف: { suppliers, fresh, again, locked, matched, created, odd, stocked }. */
  async function plan(file) {
    const locked = lock();
    const [products, units, suppliers, entries] = await Promise.all([db.products.toArray(), db.product_units.toArray(), db.suppliers.toArray(), db.supplier_entries.toArray()]);
    const packs = new Map();
    for (const u of units) if (!u.deleted) packs.set(u.product_id, [...(packs.get(u.product_id) || []), u]);
    const live = products.filter((p) => !p.deleted && !isModel(p));
    // متى كُتبت كمية كل صنف آخر مرة (رصيد افتتاحي، تعديل، جرد)؟
    const setAt = new Map();
    await db.movements.each((m) => {
      if (m.branch_id || m.ref_type === PURCHASE_VOID || (m.type !== 'opening' && m.type !== 'adjustment') || m.note === REVALUE_NOTE || m.note === UNIT_NOTE) return;
      if (!(setAt.get(m.product_id) >= m.created_at)) setAt.set(m.product_id, m.created_at);
    });
    const match = matchProducts(file.products, live.map((p) => ({ id: p.id, name: p.name, unit: p.unit, fine: fineCost(p.cost_price, p.cost_milli), codes: [p.barcode, ...extraCodes(p)], packs: packs.get(p.id) || [] })));
    const balance = new Map();
    for (const e of entries) balance.set(e.supplier_id, (balance.get(e.supplier_id) || 0) + e.amount);
    const byName = new Map();
    for (const s of suppliers) if (!s.deleted && !byName.has(partyKey(s.name))) byName.set(partyKey(s.name), s);
    const fresh = [];
    const again = [];
    const lockedOut = [];
    const at = (d) => new Date(`${d}T12:00:00`).toISOString();
    for (const [i, inv] of file.invoices.entries()) {
      // فواتير اليوم الواحد بترتيبها في الملف
      const when = new Date(Date.parse(at(inv.date)) + (i % 3600) * 1000).toISOString();
      if (locked && when <= locked.end) { lockedOut.push(inv); continue; }
      let nth = 0, id = idOf(inv, 0), old;
      while ((old = await db.invoices.get(id)) && old.status === 'void') id = idOf(inv, ++nth);
      if (old || fresh.some((f) => f.id === id)) { again.push(id); continue; }
      fresh.push({ ...inv, id, at: when });
    }
    const used = new Set(fresh.flatMap((f) => f.lines.map((l) => l.product)));
    const need = file.products.filter((p) => used.has(p.key));
    const held = (key, when) => match.has(key) && setAt.get(match.get(key).id) >= when;
    return {
      fresh, again, locked: lockedOut, match, held,
      created: need.filter((p) => !match.has(p.key)),
      matched: need.filter((p) => match.has(p.key)).length,
      odd: need.filter((p) => match.get(p.key)?.odd),
      stocked: new Set(fresh.flatMap((f) => f.lines.filter((l) => held(l.product, f.at)).map((l) => l.product))).size,
      suppliers: file.suppliers.map((s) => {
        const mine = fresh.filter((f) => f.supplier === s.key);
        const here = byName.get(s.key) || null;
        return { key: s.key, name: here ? here.name : s.name, id: here ? here.id : null, balance: here ? balance.get(here.id) || 0 : 0, count: mine.length, total: sum(mine, (f) => f.total) };
      }).filter((s) => s.count),
    };
  }

  const last = async () => (await db.meta.get(LAST))?.value || null;

  return {
    plan,
    last,
    /**
     * paid: Map(مفتاح المورد → ما دُفع له من هذه الفواتير)؛ الباقي عليك له. counted: الكميات مكتوبة هنا من قبل.
     * يرجع { invoices, lines, products (جديدة), suppliers (جديدة), total, owed }.
     */
    async run(file, { paid = new Map(), counted = false, onProgress = null } = {}) {
      const p = await plan(file);
      const ctx = getContext();
      const cards = new Map(file.products.map((x) => [x.key, x]));
      const target = new Map([...p.match].map(([k, m]) => [k, m]));
      // إكمال ملف توقف في منتصفه: التراجع يشمل الجزأين
      const was = await last();
      const done = was && p.again.some((id) => was.invoices.includes(id)) ? was : { batch: uuid(), at: clock(), invoices: [], products: [], suppliers: [], settled: {} };
      const before = { products: done.products.length, suppliers: done.suppliers.length };
      let lines = 0, owed = 0, n = 0;
      for (const s of p.suppliers) {
        const mine = p.fresh.filter((f) => f.supplier === s.key);
        const settle = Math.min(s.total, Math.max(0, paid.get(s.key) || 0));
        const made = [], touched = new Set(), entered = new Set();
        let supplierId = s.id;
        await store.write(async (w) => {
          made.length = 0; touched.clear(); entered.clear();
          if (!supplierId) supplierId = (await w.put('suppliers', { name: s.name, phone: null, note: null })).id;
          let left = settle; // الأقدم مدفوعة أولًا
          for (const inv of mine) {
            const seq = ((await db.meta.get('seq:purchase'))?.value || 0) + 1;
            await db.meta.put({ key: 'seq:purchase', value: seq });
            const off = Math.min(left, inv.total);
            left -= off;
            const still = inv.lines.map((l, i) => (counted || p.held(l.product, inv.at) ? i : -1)).filter((i) => i >= 0);
            const number = formatInvoiceNumber(ctx.prefix || 'A', 'purchase', seq);
            await w.put('invoices', {
              id: inv.id, number, seq, type: 'purchase', status: 'final', supplier_id: supplierId, branch_id: null, currency: getCurrency(),
              subtotal: inv.total, discount: 0, total: inv.total, tax: 0, cost_total: inv.total, fee_total: 0, paid: off,
              note: `${inv.number ? `رقمها في الملف ${inv.number} — ` : ''}استيراد من Excel`, attachment_path: null, device_id: ctx.deviceId ?? null, created_at: inv.at,
              notes: still.length ? { counted: still.length === inv.lines.length ? true : still } : null,
            });
            for (const [position, l] of inv.lines.entries()) {
              const card = cards.get(l.product);
              let to = target.get(l.product);
              if (!to) {
                const cost = costFields(card.fine, 'cost_price');
                const product = await w.put('products', { name: card.name, barcode: card.barcode, unit: card.unit, sell_price: 0, ...cost, currency: getCurrency(), category_id: null, low_stock: null, note: null });
                to = { id: product.id, ratio: QTY_SCALE };
                target.set(l.product, to);
                made.push([l.product, product.id]);
              }
              const product = await db.products.get(to.id);
              const qty = divRound(l.qty * to.ratio, QTY_SCALE);
              const cost = costFields(fineOf(l.total, qty));
              await w.append('invoice_lines', {
                id: derivedUuid(`${inv.id}:l${position}`), invoice_id: inv.id, position, product_id: to.id, unit_id: null, name: product.name, unit: product.unit, unit_factor: QTY_SCALE,
                qty, unit_price: cost.unit_cost, discount: 0, total: l.total, ...cost, created_at: inv.at,
              });
              // كل حركة بعد التي قبلها بميلي ثانية: ترتيبها، ومعه متوسط التكلفة، واحد على كل الأجهزة
              const t = new Date(Date.parse(inv.at) + position * 2).toISOString();
              await w.append('movements', { id: derivedUuid(`${inv.id}:m${position}`), product_id: to.id, branch_id: null, type: 'purchase', qty, ...cost, ref_type: 'invoice', ref_id: inv.id, created_at: t });
              if (still.includes(position)) await w.append('movements', { id: derivedUuid(`${inv.id}:c${position}`), product_id: to.id, branch_id: null, type: 'opening', qty: -qty, ...cost, ref_type: PURCHASE_VOID, ref_id: inv.id, note: 'كميته مكتوبة في المحل من قبل', created_at: new Date(Date.parse(t) + 1).toISOString() });
              else entered.add(to.id);
              touched.add(to.id);
            }
            await w.append('supplier_entries', { id: derivedUuid(`${inv.id}:s`), supplier_id: supplierId, type: 'purchase', amount: inv.total, invoice_id: inv.id, note: number, created_at: inv.at });
          }
          if (settle) await w.append('supplier_entries', { supplier_id: supplierId, type: 'opening', amount: -settle, note: PAID_BEFORE, created_at: mine[mine.length - 1].at });
          // الحركات بتواريخ قديمة: متوسط التكلفة من الحركات كلها بترتيبها، ومنه تكلفة البطاقة
          for (const pid of touched) {
            await rebuildStock(db, pid);
            const [product, st] = await Promise.all([db.products.get(pid), db.stock.get(pid)]);
            const c = st && entered.has(pid) ? costFields(fineCost(st.avgCost, st.avgFine), 'cost_price') : null;
            if (c && (c.cost_price > 0 || c.cost_milli) && (c.cost_price !== product.cost_price || c.cost_milli !== (product.cost_milli ?? null))) await w.put('products', { ...product, ...c });
          }
          // للتراجع: يُكتب مع ما كُتب، فتوقفٌ في منتصف الملف يُتراجع عنه أيضًا
          done.invoices.push(...mine.map((f) => f.id));
          done.products.push(...made.map(([, id]) => id));
          if (!s.id) done.suppliers.push(supplierId);
          done.settled[supplierId] = (done.settled[supplierId] || 0) + settle;
          await db.meta.put({ key: LAST, value: done });
        });
        lines += sum(mine, (f) => f.lines.length);
        owed += s.total - settle;
        n += mine.length;
        if (onProgress) onProgress(n, p.fresh.length);
        await new Promise((r) => setTimeout(r, 0));
      }
      return { invoices: n, lines, products: done.products.length - before.products, suppliers: done.suppliers.length - before.suppliers, total: sum(p.fresh, (f) => f.total), owed, again: p.again.length };
    },
    /** يلغي فواتير آخر استيراد (إلا ما بِيع من بضاعته) ويعكس ما كُتب مدفوعًا، ويحذف ما أضافه من أصناف وموردين ولم يُستعمل. */
    async undo({ onProgress = null } = {}) {
      const was = await last();
      if (!was) return { removed: 0, kept: 0, products: 0 };
      const stay = [], back = new Map();
      let removed = 0, i = 0;
      for (const id of [...was.invoices].reverse()) {
        const inv = await db.invoices.get(id);
        if (inv && !inv.deleted && inv.status !== 'void') {
          try { await inventory.voidPurchase(id, 'تراجع عن استيراد Excel'); removed++; } catch (e) { if (!e.errors) throw e; stay.push(id); }
        }
        if (onProgress) onProgress(++i, was.invoices.length);
      }
      for (const id of was.invoices) { const inv = await db.invoices.get(id); if (inv && inv.status === 'void') back.set(inv.supplier_id, (back.get(inv.supplier_id) || 0) + inv.total); }
      let products = 0;
      await store.write(async (w) => {
        for (const [sid, amount] of back) {
          const v = Math.min(was.settled[sid] || 0, amount);
          // معرّف مشتق من الاستيراد: تراجعٌ توقف ثم أُعيد لا يعكس المدفوع مرتين
          if (v) await w.appendOnce('supplier_entries', { id: derivedUuid(`xl-undo:${was.batch}:${sid}:${v}`), supplier_id: sid, type: 'opening', amount: v, note: `تراجع: ${PAID_BEFORE}`, created_at: clock() });
        }
        const own = new Set(was.invoices);
        const kept = new Set((await db.invoices.bulkGet(stay)).map((x) => x.supplier_id));
        for (const pid of was.products) {
          const p = await db.products.get(pid);
          const mv = await db.movements.where('product_id').equals(pid).toArray();
          if (!p || p.deleted || sum(mv, (m) => m.qty) !== 0 || mv.some((m) => !own.has(m.ref_id))) continue;
          await w.remove('products', pid);
          products++;
        }
        for (const sid of was.suppliers) {
          const s = await db.suppliers.get(sid);
          const es = await db.supplier_entries.where('supplier_id').equals(sid).toArray();
          if (s && !s.deleted && !sum(es, (e) => e.amount) && es.every((e) => (e.invoice_id ? own.has(e.invoice_id) : e.type === 'opening')) && !kept.has(sid)) await w.remove('suppliers', sid);
        }
        await db.meta.delete(LAST);
      });
      return { removed, kept: stay.length, products };
    },
  };
}
