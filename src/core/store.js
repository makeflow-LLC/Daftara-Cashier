// طبقة الكتابة الوحيدة: كل حفظ يمر من هنا، فيحصل تلقائيًا على
//   shop_id و created_at و updated_at، وقيد في outbox للرفع، وتحديث مخزون الصنف إن كانت حركة،
//   وإشعار للواجهة (change) — كل ذلك في معاملة واحدة: إما كله أو لا شيء.
import { TABLE, SYNCED, MERGED, blank } from '../sync/tables.js';
import { applyMovement, foldProduct, PURCHASE_VOID } from '../domain/stock.js';
import { uuid } from './ids.js';
import { touchesLocked, lockedError } from '../domain/closing.js';

/**
 * trail: { row(table, before, after) → سطر سجل أو null، fold(rows) → rows } (domain/trail.js) — سجل التعديلات يُكتب في المعاملة نفسها.
 * lock(): حدّ إقفال السنة المالية { day, end } أو null — ما تاريخه قبله لا يُكتب ولا يُعدَّل (domain/closing.js).
 */
export function createStore({ db, clock, getContext, emit = () => {}, guard = () => {}, lock = () => null, trail = null }) {
  const TX_TABLES = [...SYNCED, 'outbox', 'stock', 'wh_stock', 'meta', 'files'];

  /**
   * before: السجل قبل هذا التعديل. يبقى مع أول تعديل لم يُرفع (base) فتعرف المزامنة ما تغيّر هنا وما تغيّر على جهاز آخر.
   */
  async function enqueue(table, id, before = null) {
    const key = `${table}:${id}`;
    const old = await db.outbox.where('key').equals(key).first();
    if (old) await db.outbox.delete(old.seq);
    await db.outbox.add({ key, table, id, rev: (old?.rev || 0) + 1, tries: 0, ...(MERGED.has(table) ? { base: (old ? old.base : before) || null, full: !!old?.full, ...(old?.peer ? { peer: old.peer } : {}) } : {}) }); // peer: sync/nearby.js
  }

  function writer(changed, edits) {
    const ctx = getContext();
    const locked = lock();
    const checkLock = (table, row, existing) => { if (locked && touchesLocked(table, row, existing, locked.end)) throw lockedError(locked.day); };
    return {
      ctx,
      /** إنشاء أو استبدال سجل كامل في جدول «آخر تعديل يفوز». */
      async put(table, row) {
        const t = TABLE[table];
        if (!t || t.mode !== 'lww') throw new Error(`put: ${table} is not an lww table`);
        guard(table); // وضع القراءة فقط بعد انتهاء الاشتراك
        const now = clock();
        const id = row.id || uuid();
        const existing = row.id ? await db.table(table).get(row.id) : null;
        // من سجّل الفاتورة: الموظف الحالي على الجهاز (null = صاحب المحل)
        const by = 'created_by' in t.columns && !existing && row.created_by === undefined ? { created_by: ctx.userId ?? null } : {};
        const full = blank(table, {
          ...(existing || {}),
          ...by,
          ...row,
          id,
          shop_id: table === 'shops' ? id : ctx.shopId,
          created_at: existing?.created_at || row.created_at || now,
          // دائمًا أحدث من النسخة التي عُدّلت: جهاز ساعته متأخرة عمّن كتب السجل قبله لا يُتجاهل تعديله على الخادم
          updated_at: existing?.updated_at && !(existing.updated_at < now) ? new Date(Date.parse(existing.updated_at) + 1).toISOString() : now,
        });
        checkLock(table, full, existing);
        const edit = !trail ? null : existing ? trail.row(table, existing, full) : trail.born ? trail.born(table, full, now) : null;
        if (edit) edits.push(edit);
        await db.table(table).put(full);
        await enqueue(table, id, existing);
        changed.add(table);
        return full;
      },
      /** تعديل حقول محددة. */
      async patch(table, id, changes) {
        const existing = await db.table(table).get(id);
        if (!existing) throw new Error(`patch: ${table}/${id} not found`);
        return this.put(table, { ...existing, ...changes, id });
      },
      /** حذف = علامة deleted (لا حذف فعلي، حتى لا يعيده جهاز آخر). */
      async remove(table, id) {
        return this.patch(table, id, { deleted: true });
      },
      /** إضافة سجل في جدول «إضافة فقط». لا يُعدَّل بعدها أبدًا. */
      async append(table, row) {
        const t = TABLE[table];
        if (!t || t.mode !== 'append') throw new Error(`append: ${table} is not an append-only table`);
        guard(table);
        const full = blank(table, {
          device_id: ctx.deviceId ?? null,
          created_by: ctx.userId ?? null,
          ...row,
          id: row.id || uuid(),
          shop_id: ctx.shopId,
          created_at: row.created_at || clock(),
        });
        if (await db.table(table).get(full.id)) throw new Error(`append: ${table}/${full.id} exists`);
        checkLock(table, full, null);
        const born = trail && trail.born ? trail.born(table, full, clock()) : null;
        if (born) edits.push(born);
        await db.table(table).add(full);
        await enqueue(table, full.id);
        if (table === 'movements') await bumpStock(full);
        changed.add(table);
        return full;
      },
      /** إضافة سجل بمعرّف مشتق (derivedUuid): إن كان وصل من جهاز آخر من قبل فهو نفسه، ولا يُكتب ثانية. */
      async appendOnce(table, row) {
        return (await db.table(table).get(row.id)) || this.append(table, row);
      },
    };
  }

  async function bumpStock(m) {
    // إلغاء شراء: المتوسط يُحسب من حركات الصنف كلها (domain/stock.js foldProduct)، لا من آخر رقم
    const whole = m.ref_type === PURCHASE_VOID
      ? foldProduct((await db.movements.where('product_id').equals(m.product_id).toArray()).filter((x) => (x.branch_id || null) === (m.branch_id || null))) : null;
    // حركة في مخزن خارجي: لا تمسّ مخزون المحل (ما يُباع منه)، بل رصيد ذلك المخزن
    if (m.branch_id) {
      const key = [m.branch_id, m.product_id];
      const w = (await db.wh_stock.get(key)) || { qty: 0, avgCost: 0 };
      await db.wh_stock.put({ branch_id: m.branch_id, product_id: m.product_id, ...(whole || applyMovement(w, m)) });
      // باعه المندوب: الصنف ليس راكدًا (آخر بيع للمحل كله)
      if (m.type === 'sale') {
        const shop = (await db.stock.get(m.product_id)) || { product_id: m.product_id, qty: 0, avgCost: 0, last_sale_at: null };
        if (!shop.last_sale_at || m.created_at > shop.last_sale_at) await db.stock.put({ ...shop, last_sale_at: m.created_at });
      }
      return;
    }
    const s = (await db.stock.get(m.product_id)) || { product_id: m.product_id, qty: 0, avgCost: 0, last_sale_at: null };
    await db.stock.put({
      product_id: m.product_id, ...(whole || applyMovement(s, m)),
      last_sale_at: m.type === 'sale' && (!s.last_sale_at || m.created_at > s.last_sale_at) ? m.created_at : s.last_sale_at,
    });
  }

  /**
   * يشغّل fn(w) داخل معاملة واحدة على كل الجداول. مثال (بيع):
   *   await store.write(async (w) => { await w.put('invoices', …); await w.append('movements', …); });
   */
  async function write(fn) {
    const changed = new Set();
    // الدالة async ضرورية: بدونها تُحفظ الخطوات الأولى ولا تُلغى إن فشلت خطوة لاحقة (اختبار atomic)
    const result = await db.transaction('rw', TX_TABLES.map((n) => db.table(n)), async () => {
      const edits = [];
      const w = writer(changed, edits);
      const r = await fn(w);
      if (edits.length) for (const e of trail.fold(edits)) await w.append('audit_log', { ...e, user_id: w.ctx.userId ?? null });
      return r;
    });
    emit({ tables: [...changed], source: 'local' });
    return result;
  }

  return {
    write,
    put: (table, row) => write((w) => w.put(table, row)),
    patch: (table, id, changes) => write((w) => w.patch(table, id, changes)),
    remove: (table, id) => write((w) => w.remove(table, id)),
    append: (table, row) => write((w) => w.append(table, row)),
    pendingCount: () => db.outbox.count(),
  };
}
