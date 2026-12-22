// حفظ ما يُنقل من برنامج آخر (الأصيل الذهبي): أصناف برصيدها الافتتاحي، وزبائن وموردون بأرصدتهم السابقة.
// - على دفعات (معاملة لكل 100 سجل): آلاف الأصناف لا تجمّد الجوال، وما حُفظ يبقى إن انقطع شيء.
// - إعادة نقل الملف نفسه لا تكرر شيئًا (domain/migrate.js: planItems و planParties).
// - آخر نقل يُتراجع عنه: ما أضافه ولم يُمسّ بعدُ يُحذف، ورصيده يُعكس فتبقى الدفاتر سليمة.
import { planItems, planParties, MIGRATE_NOTE, MIGRATE_SOURCE, EXCEL_SOURCE } from '../../domain/migrate.js';
import { isShareableBarcode } from '../../domain/product.js';
import { VOID_PREFIX, effectiveEntries } from '../../domain/ledger.js';

const CHUNK = 100;
const lastKey = (kind) => `migrate:last:${kind}`;
const TABLES = { customer: ['customers', 'customer_entries', 'customer_id'], supplier: ['suppliers', 'supplier_entries', 'supplier_id'] };

export function createMigrateRepo({ db, store, clock = () => new Date().toISOString(), getCurrency = () => 'ILS' }) {
  /** الأصناف التي لها حركات غير رصيدها الافتتاحي (بيع، شراء، جرد، تعديل…): كميتها ملك التطبيق لا الملف. */
  async function touchedProducts() {
    const out = new Set();
    await db.movements.each((m) => { if (m.type !== 'opening') out.add(m.product_id); });
    return out;
  }
  async function existingProducts() {
    const [products, stock, units, touched] = await Promise.all([db.products.toArray(), db.stock.toArray(), db.product_units.toArray(), touchedProducts()]);
    const qty = new Map(stock.map((s) => [s.product_id, s.qty]));
    return {
      existing: products.filter((p) => !p.deleted).map((p) => ({ id: p.id, name: p.name, barcode: p.barcode, sell_price: p.sell_price, cost_price: p.cost_price, category_id: p.category_id, qty: qty.get(p.id) || 0, touched: touched.has(p.id) })),
      packBarcodes: units.filter((u) => !u.deleted && u.barcode).map((u) => u.barcode),
    };
  }
  async function existingParties(kind) {
    const [table, entriesTable, fk] = TABLES[kind];
    const [rows, entries] = await Promise.all([db.table(table).toArray(), db.table(entriesTable).toArray()]);
    const by = new Map();
    for (const e of entries) { const x = by.get(e[fk]) || { balance: 0, touched: false }; x.balance += e.amount; if (e.type !== 'opening') x.touched = true; by.set(e[fk], x); }
    rows.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
    return rows.filter((r) => !r.deleted).map((r) => ({ id: r.id, name: r.name, phone: r.phone, ref: r.source === MIGRATE_SOURCE || r.source === EXCEL_SOURCE ? r.external_ref : null, balance: by.get(r.id)?.balance || 0, touched: by.get(r.id)?.touched || false }));
  }
  async function chunks(list, onProgress, total, done, fn) {
    for (let i = 0; i < list.length; i += CHUNK) {
      const part = list.slice(i, i + CHUNK);
      await store.write(async (w) => { for (const x of part) await fn(w, x); });
      done.n += part.length;
      if (onProgress) onProgress(done.n, total);
      // نَفَس للواجهة بين الدفعات (شريط التقدّم يتحرك والتطبيق لا يتجمّد)
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const repo = {
    /** ماذا سيحدث لو نُقلت هذه الأصناف الآن؟ { add, change, same, keptQty } */
    async previewItems(items, { update = true, hasQty = false } = {}) {
      const { existing, packBarcodes } = await existingProducts();
      return planItems(items, existing, { update, hasQty, packBarcodes });
    },

    /**
     * ينقل الأصناف. الجديد: صنف + رصيد افتتاحي بتكلفته + كرتونته إن وُجدت. الموجود (نفس الباركود أو الاسم): يتحدّث سعره،
     * وكميته تصير كما في الملف ما دام لم يُبَع ولم يُشترَ منه شيء في التطبيق.
     * note: ملاحظة حركة الرصيد الافتتاحي («نقل من الأصيل»، أو «استيراد من Excel» لملف المحل نفسه).
     * يرجع { added, updated, same, keptQty }.
     */
    async importItems(items, { update = true, hasQty = false, onProgress = null, note = MIGRATE_NOTE } = {}) {
      const plan = await repo.previewItems(items, { update, hasQty });
      const currency = getCurrency();
      // التصنيفات أولًا: الموجود بالاسم يُستعمل، والجديد يُضاف مرة واحدة
      const cats = new Map((await db.categories.toArray()).filter((c) => !c.deleted).map((c) => [c.name, c.id]));
      const missing = [...new Set(plan.add.map((it) => it.category).filter((c) => c && !cats.has(c)))];
      if (missing.length) {
        let sort = cats.size;
        await store.write(async (w) => { for (const name of missing) cats.set(name, (await w.put('categories', { name, sort: sort++ })).id); });
      }
      const total = plan.add.length + plan.change.length;
      const done = { n: 0 };
      const created = [];
      const shared = [];
      await chunks(plan.add, onProgress, total, done, async (w, it) => {
        const p = await w.put('products', {
          name: it.name, barcode: it.barcode, sell_price: it.sell_price, cost_price: it.cost_price, currency,
          category_id: it.category ? cats.get(it.category) || null : null, unit: it.unit || 'piece', low_stock: it.low_stock ?? null,
        });
        if (it.qty > 0) await w.append('movements', { product_id: p.id, type: 'opening', qty: it.qty, unit_cost: it.cost_price, note });
        if (it.pack) await w.put('product_units', { product_id: p.id, name: it.pack.name, factor: it.pack.factor, barcode: null, sell_price: null });
        if (p.barcode && isShareableBarcode(p.barcode)) shared.push({ barcode: p.barcode, name: p.name });
        created.push(p.id);
      });
      await chunks(plan.change, onProgress, total, done, async (w, c) => {
        const old = await db.products.get(c.id);
        if (!old || old.deleted) return;
        const p = Object.keys(c.set).length ? await w.put('products', { ...old, ...c.set }) : old;
        if (old.sell_price !== p.sell_price || old.cost_price !== p.cost_price) {
          await w.append('price_history', { product_id: p.id, old_sell: old.sell_price, new_sell: p.sell_price, old_cost: old.cost_price, new_cost: p.cost_price, reason: 'import' });
        }
        // التكلفة تغيّرت والبضاعة موجودة: نعيد تقييمها بها كما تفعل بطاقة الصنف (خروج ثم دخول بنفس الكمية)
        if (old.cost_price !== p.cost_price && p.cost_price > 0) {
          const s = await db.stock.get(p.id);
          if (s && s.qty > 0 && s.avgCost !== p.cost_price) {
            await w.append('movements', { product_id: p.id, type: 'adjustment', qty: -s.qty, unit_cost: null, note: 'إعادة تقييم التكلفة' });
            await w.append('movements', { product_id: p.id, type: 'adjustment', qty: s.qty, unit_cost: p.cost_price, note: 'إعادة تقييم التكلفة' });
          }
        }
        // الكمية كما في الملف: تصحيح للرصيد الافتتاحي نفسه (بالزيادة أو النقص)، لا جرد ولا خسارة
        if (c.qtyDiff) await w.append('movements', { product_id: p.id, type: 'opening', qty: c.qtyDiff, unit_cost: p.cost_price || c.item.cost_price, note });
      });
      // الكتالوج المشترك: باركود حقيقي + اسم (كما تفعل بطاقة الصنف)، آخر 500
      if (shared.length) {
        const q = (await db.meta.get('catalogQueue'))?.value || [];
        await db.meta.put({ key: 'catalogQueue', value: [...q, ...shared].slice(-500) });
      }
      if (created.length) await db.meta.put({ key: lastKey('items'), value: { at: clock(), ids: created, note } });
      return { added: plan.add.length, updated: plan.change.length, same: plan.same, keptQty: plan.keptQty };
    },

    /** ماذا سيحدث لو نُقلت هذه الأسماء الآن؟ kind: 'customer' | 'supplier'. */
    async previewParties(kind, list, { update = true, hasBalance = true } = {}) {
      return planParties(list, await existingParties(kind), { update, hasBalance });
    },

    /**
     * ينقل الزبائن (أو الموردين) بأرصدتهم. الرصيد قيد «رصيد سابق» واحد؛ السالب = له عندك (أو لك عند المورد).
     * الموجود بالاسم أو برمز حسابه: رصيده يصير كما في الملف ما دام بلا حركات في التطبيق.
     * note و source: «نقل من الأصيل» افتراضًا، أو «استيراد من Excel» لملف المحل نفسه.
     * يرجع { added, updated, same, kept, owed }.
     */
    async importParties(kind, list, { update = true, hasBalance = true, onProgress = null, note = MIGRATE_NOTE, source = MIGRATE_SOURCE } = {}) {
      const [table, entriesTable, fk] = TABLES[kind];
      const plan = await repo.previewParties(kind, list, { update, hasBalance });
      const total = plan.add.length + plan.change.length;
      const done = { n: 0 };
      const created = [];
      let owed = 0;
      await chunks(plan.add, onProgress, total, done, async (w, p) => {
        const row = await w.put(table, {
          name: p.name, phone: p.phone, note: p.note,
          ...(kind === 'customer' ? { source, external_ref: p.ref } : {}),
        });
        if (p.balance) await w.append(entriesTable, { [fk]: row.id, type: 'opening', amount: p.balance, note });
        owed += Math.max(0, p.balance);
        created.push(row.id);
      });
      await chunks(plan.change, onProgress, total, done, async (w, c) => {
        const old = await db.table(table).get(c.id);
        if (!old || old.deleted) return;
        if (c.phone) await w.put(table, { ...old, phone: c.phone });
        if (c.diff) await w.append(entriesTable, { [fk]: c.id, type: 'opening', amount: c.diff, note });
      });
      if (created.length) await db.meta.put({ key: lastKey(kind), value: { at: clock(), ids: created } });
      return { added: plan.add.length, updated: plan.change.length, same: plan.same, kept: plan.kept, owed };
    },

    /** آخر نقل يمكن التراجع عنه: { at, count } أو null. kind: 'items' | 'customer' | 'supplier'. */
    async last(kind) {
      const v = (await db.meta.get(lastKey(kind)))?.value;
      return v && Array.isArray(v.ids) && v.ids.length ? { at: v.at, count: v.ids.length } : null;
    },

    /**
     * يتراجع عن آخر نقل: يحذف ما أضافه ذلك النقل ولم يُستعمل بعد، ويعكس رصيده (فلا يبقى مخزون ولا دين بلا صاحب).
     * ما بيع منه أو سُجّلت عليه حركة يبقى كما هو. يرجع { removed, kept }.
     */
    async undo(kind) {
      const v = (await db.meta.get(lastKey(kind)))?.value;
      const ids = v && Array.isArray(v.ids) ? v.ids : [];
      let removed = 0, kept = 0;
      if (kind === 'items') {
        const touched = await touchedProducts();
        for (let i = 0; i < ids.length; i += CHUNK) {
          await store.write(async (w) => {
            for (const id of ids.slice(i, i + CHUNK)) {
              const p = await db.products.get(id);
              if (!p || p.deleted) continue;
              if (touched.has(id)) { kept++; continue; }
              const s = await db.stock.get(id);
              if (s && s.qty) await w.append('movements', { product_id: id, type: 'opening', qty: -s.qty, unit_cost: s.avgCost || p.cost_price, note: `${v.note || MIGRATE_NOTE} — تراجع` });
              await w.put('products', { ...p, deleted: true });
              removed++;
            }
          });
        }
      } else {
        const [table, entriesTable, fk] = TABLES[kind];
        for (let i = 0; i < ids.length; i += CHUNK) {
          await store.write(async (w) => {
            for (const id of ids.slice(i, i + CHUNK)) {
              const row = await db.table(table).get(id);
              if (!row || row.deleted) continue;
              const entries = await db.table(entriesTable).where(fk).equals(id).toArray();
              if (entries.some((e) => e.type !== 'opening')) { kept++; continue; }
              for (const e of effectiveEntries(entries)) await w.append(entriesTable, { [fk]: id, type: 'opening', amount: -e.amount, note: `${VOID_PREFIX}${e.id}` });
              await w.put(table, { ...row, deleted: true });
              removed++;
            }
          });
        }
      }
      await db.meta.delete(lastKey(kind));
      return { removed, kept };
    },
  };
  return repo;
}
