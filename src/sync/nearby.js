// تبادل السجلات مع جهاز آخر للمحل نفسه بلا خادم. المنطق مثل السحب من الخادم (engine.js apply) مع فرق واحد مهم:
// سجل وصل من جهاز ليس على الخادم بعد. فيُحفظ هنا ويدخل طابور الرفع أيضًا: أي الجهازين اتصل بالإنترنت أولًا يرفعه
// (الإضافة بمعرّف ثابت، و«آخر تعديل يفوز»، فرفعه مرتين لا يكرره). ولا يُمحى تعديل ينتظر الرفع أبدًا.
import { TABLES, TABLE, MERGED, toRemote } from './tables.js';
import { remoteWins, mergeRow, normalizeTimestamps, sameValue } from '../domain/merge.js';
import { rebuildStock } from './engine.js';
import { rowsBy } from '../core/db.js';

// إعدادات المحل كتلة واحدة تُدمج مع نسخة الخادم فقط: لا تُنقل من جهاز إلى جهاز
const SKIP = new Set(['shops']);
const BATCH = 100;
const DAY = 86400000;
/** جداول كبيرة لها فهرس وقت: تُقرأ به بدل المرور على كل السجلات. */
const INDEXED = new Set(['invoices', 'payments', 'customer_entries', 'supplier_entries', 'movements', 'price_history', 'audit_log', 'messages']);

/** entries: لجداول الدمج يُرسل مع السجل أصله (peer): النسخة التي وصلتنا من جهاز قريب وعدّلنا فوقها، فلا يضيع رجوع عن تعديل. */
const batches = (name, rows, pending, entries = null) => {
  const out = [];
  for (let i = 0; i < rows.length; i += BATCH) {
    const part = rows.slice(i, i + BATCH);
    out.push({ t: 'rows', table: name, p: pending, rows: part.map((r) => toRemote(name, r)), ...(entries && MERGED.has(name) ? { bases: part.map((r) => entries.get(r.id)?.peer || null) } : {}) });
  }
  return out;
};

/**
 * ما ينتظر الرفع بعد الرقم after، مجمّعًا بترتيب الجداول. skip: أرقام وصلت من هذا الجهاز نفسه.
 * يرجع { messages, cursor }.
 */
export async function pendingRows(db, after = 0, skip = new Set()) {
  const entries = await db.outbox.where('seq').above(after).toArray();
  const cursor = entries.reduce((a, e) => Math.max(a, e.seq), after);
  const by = new Map();
  for (const e of entries) if (TABLE[e.table] && !SKIP.has(e.table) && !skip.has(e.seq)) { if (!by.has(e.table)) by.set(e.table, new Map()); by.get(e.table).set(e.id, e); }
  const messages = [];
  for (const t of TABLES) if (by.has(t.name)) messages.push(...batches(t.name, (await db.table(t.name).bulkGet([...by.get(t.name).keys()])).filter(Boolean), true, by.get(t.name)));
  return { messages, cursor };
}

/** ما رُفع من قبل وقد لا يكون عند الآخر: كل ما تغيّر منذ آخر مزامنة له (ويوم قبلها، لسجل كُتب بلا إنترنت ورُفع بعدها). */
export async function recentRows(db, since) {
  const from = new Date((Date.parse(since) || 0) - DAY).toISOString();
  const waiting = new Set((await db.outbox.toArray()).map((e) => e.key));
  const messages = [];
  let invoices = [];
  for (const t of TABLES) {
    if (SKIP.has(t.name)) continue;
    let rows;
    if (t.name === 'invoice_lines') rows = await rowsBy(db, 'invoice_lines', 'invoice_id', invoices);
    else if (INDEXED.has(t.name)) rows = await db.table(t.name).where('created_at').above(from).toArray();
    else rows = await db.table(t.name).filter((r) => (r.updated_at || r.created_at || '') > from).toArray();
    if (t.name === 'invoices') {
      // فاتورة أقدم أُلغيت أو تغيّرت حالتها اليوم
      const have = new Set(rows.map((r) => r.id));
      rows = [...rows, ...(await db.invoices.filter((r) => (r.updated_at || '') > from && !have.has(r.id)).toArray())];
      invoices = rows.map((r) => r.id);
    }
    messages.push(...batches(t.name, rows.filter((r) => !waiting.has(`${t.name}:${r.id}`)), false));
  }
  return messages;
}

/**
 * يحفظ سجلات وصلت من جهاز آخر. يرجع { changed: عدد ما تغيّر, seqs: أرقامها في طابور الرفع } (لا تُعاد إليه).
 * pending: لم تُرفع عنده بعد، فتدخل طابورنا أيضًا.
 */
export async function applyPeer(db, { table, rows, bases = null, p }, { shopId }) {
  const t = TABLE[table];
  if (!t || SKIP.has(table) || !Array.isArray(rows)) return { changed: 0, seqs: [] };
  const good = rows.filter((r) => r && typeof r.id === 'string' && r.shop_id === shopId).map((r) => normalizeTimestamps(toRemote(table, r)));
  const from = new Map(Array.isArray(bases) ? rows.map((r, i) => [r?.id, bases[i]]).filter(([, b]) => b && typeof b === 'object') : []);
  const cols = Object.keys(t.columns);
  return db.transaction('rw', [db.table(table), db.outbox, db.stock, db.wh_stock, db.movements], async () => {
    let changed = 0;
    const seqs = [], touched = new Set();
    const locals = await db.table(table).bulkGet(good.map((r) => r.id));
    const queue = async (id, old, base, row, full = false) => {
      if (old) await db.outbox.delete(old.seq);
      return db.outbox.add({ key: `${table}:${id}`, table, id, rev: (old?.rev || 0) + 1, tries: 0, ...(MERGED.has(table) ? { base, full, peer: row } : {}) });
    };
    for (let i = 0; i < good.length; i++) {
      const row = good[i], local = locals[i];
      if (t.mode === 'append') {
        if (local) continue;
        await db.table(table).put(row);
        if (p) seqs.push(await queue(row.id, null, null, null));
        if (table === 'movements') touched.add(row.product_id);
        changed++;
        continue;
      }
      const old = await db.outbox.where('key').equals(`${table}:${row.id}`).first();
      if (MERGED.has(table) && old && old.base && local) {
        const out = mergeRow(from.get(row.id) || old.peer || old.base, local, row, cols);
        const same = (x) => cols.every((c) => c === 'updated_at' || c === 'created_at' || sameValue(out[c], x[c]));
        if (same(local)) { await db.outbox.update(old.seq, { peer: row }); continue; } // لا جديد عنده: نسختنا تصله من طابورنا
        if (same(row)) {                                // نسخته تجمع الاثنتين: نأخذها كما هي، بلا وقت جديد يدور بين الجهازين
          await db.table(table).put({ ...local, ...row });
          seqs.push(await queue(row.id, old, old.base, row, old.full));
        } else {
          const at = Math.max(Date.parse(local.updated_at) || 0, Date.parse(row.updated_at) || 0) + 1;
          await db.table(table).put({ ...out, updated_at: new Date(at).toISOString() });
          await queue(row.id, old, old.base, row, old.full); // دمجٌ جديد: يصله أيضًا
        }
        changed++;
        continue;
      }
      if (!remoteWins(local, row)) continue;
      await db.table(table).put({ ...(local || {}), ...row });
      if (p || old) seqs.push(await queue(row.id, old, old ? old.base : local || null, row, !!old?.full));
      changed++;
    }
    for (const id of touched) await rebuildStock(db, id);
    return { changed, seqs };
  });
}
