// محرك المزامنة: يرفع ما في outbox ثم يسحب الجديد من الخادم. لا يوقف المستخدم أبدًا:
// كل شيء محفوظ على الجهاز أولًا، والمزامنة تعمل بصمت متى توفّر الإنترنت.
//
//   رفع: أقدم ما في outbox أولًا، مجمّعًا حسب الجدول (الآباء قبل الأبناء)، دفعات صغيرة.
//        خطأ شبكة → نتوقف ونعيد لاحقًا. خطأ في سجل بعينه → نعزله (dead) ونكمل الباقي.
//   سحب: سؤال واحد «ما آخر رقم لكل جدول؟» (cashier_shop_heads)، ثم نسحب الجداول التي تغيّرت فقط.
//        آخر تعديل يفوز للأصناف والزبائن…، والإضافة فقط للحركات والدفعات.
import { TABLES, TABLE, toRemote } from './tables.js';
import { HttpError } from './supabase.js';
import { remoteWins, normalizeTimestamps } from '../domain/merge.js';
import { foldByLocation } from '../domain/stock.js';

const PUSH_BATCH = 200;
const PULL_LIMIT = 500;
const MAX_TRIES = 5;

/**
 * الخادم أقدم من التطبيق (لم يُشغَّل عليه setup.sql الجديد بعد): عمود أو جدول جديد غير موجود عنده.
 * يرجع { column } أو { table: true } أو null. بدون هذا يُرفض كل سجل في الجدول (كل دفعة بيع مثلًا) ثم يُعزل نهائيًا.
 */
export function schemaGap(err) {
  if (!(err instanceof HttpError)) return null;
  const b = err.body && typeof err.body === 'object' ? err.body : {};
  const msg = String(b.message || '');
  // PostgREST PGRST204: Could not find the 'x' column of 'cashier_y' in the schema cache — أو Postgres 42703
  const m = /Could not find the '([a-z_0-9]+)' column/.exec(msg) || /column "([a-z_0-9]+)" of relation "[a-z_0-9]+" does not exist/.exec(msg);
  if (m) return { column: m[1] };
  if (b.code === 'PGRST205' || b.code === '42P01' || /Could not find the table|relation "[a-z_0-9.]+" does not exist/.test(msg)) return { table: true };
  return null;
}

/**
 * الخادم أقدم من التطبيق في قيمة مسموحة: وحدة «أوقية» قبل تشغيل setup.sql الجديد (قيد cashier_products_unit_check).
 * السجل سليم، فلا يُعزل: يبقى في الطابور ويُرفع وحده حين يُحدَّث الخادم.
 */
export function serverBehind(err) {
  if (!(err instanceof HttpError)) return false;
  const b = err.body && typeof err.body === 'object' ? err.body : {};
  return b.code === '23514' && /cashier_products_unit_check/.test(String(b.message || ''));
}

/**
 * يستخرج رمز الخطأ ورسالة الخادم من نص الخطأ المحفوظ مع السجل المرفوض
 * («POST /rest/v1/cashier_x: HTTP 400 {"code":"23514","message":"…"}»، وقد يكون مقطوعًا عند 300 حرف).
 */
export function rejectionInfo(error) {
  const text = String(error || '');
  const status = (/HTTP (\d{3})/.exec(text) || [])[1] || '';
  const code = (/"code":\s*"([^"]*)"/.exec(text) || [])[1] || '';
  const raw = (/"message":\s*"((?:[^"\\]|\\.)*)/.exec(text) || [])[1];
  const message = raw !== undefined ? raw.replace(/\\(.)/g, '$1') : text.replace(/^.*?HTTP \d{3}\s*/, '');
  return { status, code, message: message.trim() };
}

/**
 * محل جديد يبقى على الجهاز حتى يُستعمل فعلًا: أول فاتورة بيع أو 3 أصناف. من يفتح التطبيق ليتفرج
 * (أو فاحص آلي يكتب «input text») لا يصير محلًا على الخادم ولا في لوحة الإدارة.
 * الحساب والاشتراك وكتالوج واتساب و«زامن الآن» ترفعه فورًا (run({ force: true })).
 */
export const UPLOAD_AFTER_PRODUCTS = 3;
export function worthUploading({ sales = 0, products = 0 } = {}) {
  return sales > 0 || products >= UPLOAD_AFTER_PRODUCTS;
}

export function createSyncEngine({ db, api, getContext, emit = () => {}, now = () => new Date().toISOString(), gate = null }) {
  let running = null;
  let status = { state: 'idle', pending: 0, lastSyncAt: null, error: null };
  const listeners = new Set();

  function setStatus(patch) {
    status = { ...status, ...patch };
    for (const fn of listeners) fn(status);
  }

  const meta = {
    async get(key, def = null) { return (await db.meta.get(key))?.value ?? def; },
    set(key, value) { return db.meta.put({ key, value }); },
  };

  // ---------- الدخول وتسجيل المحل والجهاز ----------
  async function ensureSession() {
    const s = await api.auth.getSession();
    if (s) return s;
    return api.auth.signInAnonymously();
  }

  async function ensureRemoteShop(ctx) {
    const reg = await meta.get('remote');
    if (reg && reg.shopId === ctx.shopId && reg.deviceId === ctx.deviceId) return reg;
    const shop = await db.shops.get(ctx.shopId);
    // ما بقي من التجربة على الجهاز (المحل قد يُرفع بعد أيام من إنشائه): الخادم لا يعطي أكثر منه
    const ends = Date.parse(shop?.settings?.trialEndsAt);
    const left = Number.isFinite(ends) ? Math.max(1, Math.ceil((ends - Date.parse(now())) / 86400000)) : undefined;
    await api.rest.rpc('cashier_create_shop', {
      p_id: ctx.shopId, p_name: shop?.name || 'محل', p_type: shop?.shop_type || 'other', p_currency: shop?.base_currency || 'ILS',
      ...(left !== undefined && left < 30 ? { p_trial_days: left } : {}),
    });
    const prefix = await api.rest.rpc('cashier_register_device', {
      p_shop: ctx.shopId, p_device: ctx.deviceId, p_name: ctx.deviceName || null, p_preferred: ctx.prefix || null,
    });
    const value = { shopId: ctx.shopId, deviceId: ctx.deviceId, prefix, at: now() };
    await meta.set('remote', value);
    // الخادم أعطى حرفًا آخر (جهاز ثانٍ استعمل A وهو بلا إنترنت): الفواتير الجديدة تأخذ الحرف الصحيح
    if (prefix && prefix !== ctx.prefix) {
      await meta.set('devicePrefix', prefix);
      emit({ tables: ['meta'], source: 'sync', prefixChanged: prefix });
    }
    return value;
  }

  // ---------- الرفع ----------
  // أعمدة جديدة لا يعرفها الخادم بعد: تُرفع السجلات بدونها (حتى يُعاد تشغيل التطبيق)، فلا يتوقف رفع الجدول كله
  const missingCols = new Map();
  // جداول جديدة غير موجودة على الخادم بعد: تبقى سجلاتها في الطابور وتُجرَّب مرة في كل مزامنة
  let skipTables = new Set();
  // سجلات سليمة يرفضها خادم لم يُحدَّث بعد (serverBehind): لا تُجرَّب إلا مرة في كل مزامنة ولا تُعزل
  let held = new Set();
  const strip = (name, row) => {
    const miss = missingCols.get(name);
    if (!miss || !miss.size) return row;
    const out = { ...row };
    for (const c of miss) delete out[c];
    return out;
  };

  async function push() {
    let pushed = 0;
    skipTables = new Set();
    held = new Set();
    // سجلات عزلتها نسخة أقدم لأن جلسة الدخول انتهت (HTTP 401 «JWT expired»): الخطأ في الجلسة لا فيها، فتعود إلى الطابور
    for (const e of await db.outbox.filter((x) => !!x.dead && /HTTP 401\b/.test(String(x.error || ''))).toArray()) {
      await db.outbox.update(e.seq, { dead: false, tries: 0, error: null });
    }
    for (let round = 0; round < 50; round++) {
      const entries = await db.outbox.orderBy('seq').filter((e) => !e.dead && !skipTables.has(e.table) && !held.has(e.seq)).limit(PUSH_BATCH).toArray();
      if (!entries.length) break;
      const groups = new Map();
      for (const e of entries) {
        if (!groups.has(e.table)) groups.set(e.table, []);
        groups.get(e.table).push(e);
      }
      const ordered = [...groups.keys()].sort((a, b) => TABLES.indexOf(TABLE[a]) - TABLES.indexOf(TABLE[b]));
      for (const name of ordered) pushed += await pushGroup(name, groups.get(name));
    }
    return pushed;
  }

  /**
   * عمود لا يعرفه الخادم بعد (لم يُشغَّل setup.sql الجديد) يُرفع السجل بدونه. حتى لا تضيع قيمته هناك:
   * نتذكر السجلات التي حملت فيه قيمة (meta stripped:<جدول>)، ونعيد رفعها بعد السحب في تشغيل لاحق (resendStripped)
   * فتصل بقيمتها متى حُدّث الخادم. لجداول «آخر تعديل يفوز» فقط (الإضافة لا تُحدَّث).
   */
  async function rememberStripped(name, t, live) {
    const key = `stripped:${name}`;
    const miss = missingCols.get(name);
    if (miss && miss.size) {
      const ids = live.filter(([, r]) => [...miss].some((c) => r[c] !== undefined && JSON.stringify(r[c]) !== JSON.stringify(t.columns[c]))).map(([e]) => e.id);
      if (!ids.length) return;
      const old = await meta.get(key, []);
      await meta.set(key, [...new Set([...old, ...ids])].slice(-5000));
      return;
    }
  }

  /**
   * بعد السحب (فالجهاز يحمل أحدث نسخة من كل سجل، ولا يُمحى تعديل جهاز آخر): السجلات التي رُفعت ناقصة تعود إلى
   * الطابور بوقت تعديل جديد وتُرفع. مرة في كل تشغيل لكل جدول: إن بقي الخادم بلا العمود عادت إلى القائمة وحدها.
   */
  const retried = new Set();
  async function resendStripped() {
    let n = 0;
    for (const t of TABLES) {
      if (t.mode !== 'lww' || retried.has(t.name)) continue;
      const key = `stripped:${t.name}`;
      const waiting = await meta.get(key, null);
      if (!waiting || !waiting.length) continue;
      const miss = missingCols.get(t.name);
      if (miss && miss.size) continue; // عرفنا في هذا التشغيل أن الخادم ما زال بلا العمود
      retried.add(t.name);
      await db.meta.delete(key);
      for (const id of waiting) {
        if (await db.outbox.where('key').equals(`${t.name}:${id}`).first()) continue;
        const row = await db.table(t.name).get(id);
        if (!row) continue;
        // وقت تعديل جديد: حتى تفوز النسخة الكاملة على كل الأجهزة التي سحبت الناقصة
        // (وأحدث من وقته الحالي ولو كانت ساعة جهاز آخر متقدمة، وإلا رفضها الخادم كتعديل أقدم)
        const at = new Date(Math.max(Date.parse(now()), (Date.parse(row.updated_at) || 0) + 1)).toISOString();
        await db.table(t.name).put({ ...row, updated_at: at });
        await db.outbox.add({ key: `${t.name}:${id}`, table: t.name, id, rev: 1, tries: 0 });
        n++;
      }
    }
    return n;
  }

  async function pushGroup(name, entries) {
    const t = TABLE[name];
    if (!t) { await db.outbox.bulkDelete(entries.map((e) => e.seq)); return 0; }
    const rows = await db.table(name).bulkGet(entries.map((e) => e.id));
    const live = [];
    const gone = [];
    entries.forEach((e, i) => (rows[i] ? live.push([e, toRemote(name, rows[i])]) : gone.push(e.seq)));
    if (gone.length) await db.outbox.bulkDelete(gone);
    if (!live.length) return 0;
    const opts = { ignoreDuplicates: t.mode === 'append' };
    let failure = null;
    for (let attempt = 0; attempt <= Object.keys(t.columns).length; attempt++) {
      try {
        await api.rest.upsert(t.remote, live.map(([, r]) => strip(name, r)), opts);
        await db.outbox.bulkDelete(live.map(([e]) => e.seq));
        if (t.mode === 'lww') await rememberStripped(name, t, live);
        return live.length;
      } catch (err) {
        if (!(err instanceof HttpError) || err.transient || err.status === 401) throw err; // 401: الجلسة لا السجل
        const gap = schemaGap(err);
        const miss = missingCols.get(name) || new Set();
        if (gap && gap.column && gap.column in t.columns && !miss.has(gap.column)) {
          miss.add(gap.column); missingCols.set(name, miss);
          continue; // نعيد بلا العمود الذي لا يعرفه الخادم
        }
        if (gap && gap.table) { skipTables.add(name); return 0; }
        failure = err;
        break;
      }
    }
    if (!failure) return 0;
    // خطأ بيانات: نرفع واحدًا واحدًا لنعزل السجل المعطوب ولا نوقف الباقي
    let ok = 0;
    for (const [e, r] of live) {
      try {
        await api.rest.upsert(t.remote, [strip(name, r)], opts);
        await db.outbox.delete(e.seq);
        ok++;
      } catch (one) {
        if (!(one instanceof HttpError) || one.transient || one.status === 401) throw one;
        if (serverBehind(one)) { held.add(e.seq); continue; }
        const tries = (e.tries || 0) + 1;
        await db.outbox.update(e.seq, { tries, dead: tries >= MAX_TRIES, error: String(one.message).slice(0, 300) });
      }
    }
    return ok;
  }

  // ---------- السحب ----------
  async function pull(ctx) {
    const res = await api.rest.select('cashier_shop_heads', { select: 'heads', shop_id: `eq.${ctx.shopId}` });
    const heads = (res && res[0] && res[0].heads) || {};
    let pulled = 0;
    for (const t of TABLES) {
      const head = Number(heads[t.remote] || 0);
      const key = `cursor:${t.name}`;
      let cursor = Number(await meta.get(key, 0));
      if (head <= cursor) continue;
      for (;;) {
        const rows = await api.rest.select(t.remote, {
          select: '*', shop_id: `eq.${ctx.shopId}`, server_seq: `gt.${cursor}`, order: 'server_seq.asc', limit: PULL_LIMIT,
        });
        if (rows.length) {
          await apply(t, rows);
          pulled += rows.length;
          cursor = Number(rows[rows.length - 1].server_seq);
        }
        if (rows.length < PULL_LIMIT) {
          // كل ما رقمه ≤ head محفوظ فعلًا على الخادم (الكتابة في المحل بالترتيب)، فنقفز إليه
          cursor = Math.max(cursor, head);
          await meta.set(key, cursor);
          break;
        }
        await meta.set(key, cursor);
      }
    }
    return pulled;
  }

  async function apply(t, rawRows) {
    const rows = rawRows.map(normalizeTimestamps);
    const touched = new Set();
    const changed = await db.transaction('rw', [db.table(t.name), db.outbox, db.stock, db.wh_stock, db.movements], async () => {
      let n = 0;
      const locals = await db.table(t.name).bulkGet(rows.map((r) => r.id));
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const local = locals[i];
        if (t.mode === 'append') {
          if (local) continue;
        } else if (!remoteWins(local, row)) {
          continue;
        } else if (local) {
          // نسخة الخادم أحدث من تعديل محلي لم يُرفع بعد: التعديل المحلي خسر، فلا داعي لرفعه
          const pending = await db.outbox.where('key').equals(`${t.name}:${row.id}`).first();
          if (pending) await db.outbox.delete(pending.seq);
        }
        // خادم أقدم من التطبيق يرجع السجل بلا أعمدته الجديدة: قيمها على الجهاز تبقى (لا تُمحى بنسخة ناقصة)
        let put = row;
        if (local) for (const col of Object.keys(t.columns)) if (!(col in row) && local[col] !== undefined) { if (put === row) put = { ...row }; put[col] = local[col]; }
        await db.table(t.name).put(put);
        if (t.name === 'movements') touched.add(row.product_id);
        n++;
      }
      // المخزون من الحركات: نعيد حساب الأصناف التي وصلتها حركات من جهاز آخر
      for (const pid of touched) await rebuildStock(pid);
      return n;
    });
    if (changed) emit({ tables: [t.name], source: 'remote' });
  }

  async function rebuildStock(productId) {
    const mv = await db.movements.where('product_id').equals(productId).toArray();
    const { shop, warehouses } = foldByLocation(mv);
    let last = null;
    for (const m of mv) if (m.type === 'sale' && (!last || m.created_at > last)) last = m.created_at;
    await db.stock.put({ product_id: productId, qty: shop.qty, avgCost: shop.avgCost, last_sale_at: last });
    await db.wh_stock.where('product_id').equals(productId).delete();
    for (const [branchId, w] of warehouses) await db.wh_stock.put({ branch_id: branchId, product_id: productId, qty: w.qty, avgCost: w.avgCost });
  }

  /** محل أُنشئ على هذا الجهاز ولم يُرفع بعد، ولم يُستعمل فعلًا: يبقى على الجهاز (worthUploading). */
  async function staysLocal(ctx) {
    const reg = await meta.get('remote');
    if (reg && reg.shopId === ctx.shopId) return false;
    const shop = await db.shops.get(ctx.shopId);
    if (!shop || !shop.settings || shop.settings.createdOnDevice !== ctx.deviceId) return false;
    const [sales, products] = await Promise.all([
      db.invoices.where('type').equals('sale').count(),
      db.products.filter((p) => !p.deleted).count(),
    ]);
    return !worthUploading({ sales, products });
  }

  // ---------- الدورة الكاملة ----------
  async function runOnce({ force = false } = {}) {
    const ctx = getContext();
    if (!ctx || !ctx.shopId) return { skipped: 'no-shop' };
    if (!force && await staysLocal(ctx)) {
      setStatus({ state: 'local', pending: await db.outbox.count(), error: null });
      return { skipped: 'local' };
    }
    setStatus({ state: 'syncing', error: null });
    try {
      await ensureSession();
      await ensureRemoteShop(ctx);
      // الترخيص: الخادم يرفض كتابة محل بلا اشتراك سارٍ، فلا نرفع (يبقى الطابور كما هو حتى التجديد) ونسحب فقط
      const canPush = gate ? await gate({ api, ctx }) : true;
      let pushed = canPush ? await push() : 0;
      const pulled = await pull(ctx);
      if (canPush && await resendStripped()) pushed += await push();
      const pending = await db.outbox.count();
      const dead = await db.outbox.filter((e) => !!e.dead).count();
      const at = now();
      await meta.set('lastSyncAt', at);
      setStatus({ state: dead ? 'error' : 'synced', pending, dead, lastSyncAt: at, error: dead ? `${dead} سجل لم يُقبل` : null });
      return { pushed, pulled, pending, blocked: !canPush };
    } catch (err) {
      const offline = err instanceof HttpError && err.status === 0;
      setStatus({ state: offline ? 'offline' : 'error', pending: await db.outbox.count(), dead: 0, error: String(err?.message || err).slice(0, 300) });
      return { error: err };
    }
  }

  return {
    /**
     * مزامنة واحدة؛ إن كانت جارية يرجع نفس الوعد (لا مزامنتان معًا).
     * force: يرفع المحل الجديد ولو لم يُستعمل بعد (حساب، اشتراك، كتالوج، «زامن الآن»).
     */
    run({ force = false } = {}) {
      if (running) return force ? running.then(() => this.run({ force })) : running;
      running = runOnce({ force }).finally(() => { running = null; });
      return running;
    },
    get status() { return status; },
    onStatus(fn) { listeners.add(fn); fn(status); return () => listeners.delete(fn); },
    async refreshPending() { setStatus({ pending: await db.outbox.count() }); },
    /**
     * السجلات التي رفضها الخادم نهائيًا (dead)، مجمّعة حسب الجدول وسبب الرفض كما قاله الخادم:
     * [{ table, remote, count, code, message, error }] — الأكثر أولًا. للعرض في صفحة المزامنة وللدعم.
     */
    async rejected() {
      const groups = new Map();
      for (const e of await db.outbox.filter((x) => !!x.dead).toArray()) {
        const info = rejectionInfo(e.error);
        const key = `${e.table}|${info.code}|${info.message}`;
        const g = groups.get(key) || { table: e.table, remote: TABLE[e.table]?.remote || e.table, count: 0, ...info, error: e.error || '' };
        g.count++;
        groups.set(key, g);
      }
      return [...groups.values()].sort((a, b) => b.count - a.count);
    },
    /** يعيد السجلات المرفوضة إلى الطابور ويزامن: بعد تحديث الخادم أو التطبيق تُقبل وحدها. */
    async retryRejected() {
      const dead = await db.outbox.filter((x) => !!x.dead).toArray();
      for (const e of dead) await db.outbox.update(e.seq, { dead: false, tries: 0 });
      return this.run();
    },
    // للاختبار
    _push: push, _pull: pull,
  };
}
