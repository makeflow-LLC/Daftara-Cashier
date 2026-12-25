// خدمة الربط مع «رفّ» (المتجر الإلكتروني): الربط بكود، نشر الأصناف وتوفّرها، وطلبات المتجر.
// المنطق في domain/raff.js. الاتصال مباشرة بخادم رفّ (‎/api/pos/*) برمز الربط — لا يمر بخادم المزامنة،
// فيعمل في كل النسخ. رمز الربط والاختيارات في إعدادات المحل (settings.raff) فتصل كل أجهزة المحل.
//
// متى ننشر (بلا أن يطلب أحد): بعد أي تغيير في الأصناف أو المخزون بثوانٍ، بعد كل مزامنة جلبت جديدًا،
// عند عودة الإنترنت والعودة للتطبيق، وكل دقيقتين والتطبيق ظاهر (وفيها نعرف بالطلبات الجديدة).
import { raffConfig, desiredProducts, publishPlan, chunks, orderCart, cleanCode, RAFF_ORIGIN } from '../domain/raff.js';

const AFTER_CHANGE_MS = 6000;
const EVERY_MS = 120_000;
const STATE_FRESH_MS = 90_000;
const IMAGES_PER_RUN = 25;      // الصور على دفعات: لا تحبس النشر على شبكة ضعيفة
const WATCHED = ['products', 'movements', 'categories', 'product_images', 'shops'];
const PROBE_EVERY_MS = 12 * 3600_000; // «هل الربط متاح في رفّ؟» — سؤال صغير مرتين في اليوم حتى يُتاح

export class RaffError extends Error {
  constructor(code, status = 0) {
    super(RaffError.text(code));
    this.code = code;
    this.status = status;
  }
  static text(code) {
    return {
      BAD_CODE: 'الكود غير صحيح أو انتهت مدته — اطلب كودًا جديدًا من تطبيق رفّ',
      RATE: 'محاولات كثيرة — انتظر قليلًا ثم حاول',
      UNLINKED: 'الربط أُلغي من تطبيق رفّ — اربط من جديد',
      OFFLINE: 'لا إنترنت الآن — حاول حين يعود',
      SOON: 'الربط مع رفّ يُفعَّل قريبًا — حاول لاحقًا',
    }[code] || 'تعذّر الاتصال برفّ — حاول بعد قليل';
  }
}

/** صورة الصنف كما يريدها رفّ: الكاملة كما هي، ومصغّرة JPEG بعرض 400 (للشبكة وروابط المشاركة). */
async function browserEncode(blob) {
  const dataUrl = (b) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('image'));
      i.src = url;
    });
    const scale = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    const thumb = c.toDataURL('image/jpeg', 0.72);
    // رفّ يقبل WebP و JPEG فقط: أي نوع آخر يُعاد رسمه
    let full;
    if (blob.type === 'image/webp' || blob.type === 'image/jpeg') full = await dataUrl(blob);
    else {
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      full = c.toDataURL('image/jpeg', 0.8);
    }
    c.width = c.height = 0;
    return { full, thumb };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createRaff(app, {
  fetchImpl = globalThis.fetch ? globalThis.fetch.bind(globalThis) : null,
  origin = app.config?.raffUrl || RAFF_ORIGIN,
  encodeImage = browserEncode,
  isOnline = () => globalThis.navigator?.onLine !== false,
  toast = () => {},
  timeoutMs = 25000,
} = {}) {
  const base = String(origin).replace(/\/+$/, '');
  let server = null;       // آخر ما عرفناه عن المتجر: { limit, own, products, at }
  let running = null;
  let again = false;
  let debounce = null;
  let timer = null;
  let knownOrders = null;  // عدد الطلبات الجديدة في آخر فحص (null = لم نفحص بعد)
  let available = false;   // خادم رفّ يدعم الربط (يُحفظ على الجهاز حين يُعرف)

  const status = { state: 'off', published: 0, left: 0, limit: null, newOrders: 0, lastAt: null, error: null };
  const emit = () => app.bus.emit('raff', { ...status });
  const setStatus = (patch) => { Object.assign(status, patch); emit(); };

  async function call(path, { body, token = raff.config.token } = {}) {
    if (!fetchImpl) throw new RaffError('OFFLINE');
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetchImpl(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl?.signal,
      });
    } catch {
      throw new RaffError('OFFLINE');
    } finally {
      if (t) clearTimeout(t);
    }
    let data = null;
    try { data = await res.json(); } catch { /* ليس JSON */ }
    if (res.ok && data) return data;
    // 404 بلا رد من واجهتنا: خادم رفّ لم يُحدَّث بعد
    if (res.status === 404 && !(data && data.error)) throw new RaffError('SOON', 404);
    throw new RaffError((data && data.error) || 'SERVER', res.status);
  }

  async function saveConfig(patch) {
    const cur = app.shop?.settings?.raff || {};
    await app.updateShopSettings({ raff: { ...cur, ...patch } });
  }

  /** الرمز لم يعد يعمل (فُكّ الربط من رفّ): ننسى الرمز ونبقي اختيارات صاحب المحل. */
  async function dropLink() {
    server = null;
    knownOrders = null;
    await saveConfig({ token: null });
    await app.meta.set('raff:orders', []);
    setStatus({ state: 'off', published: 0, left: 0, newOrders: 0, error: null });
  }

  async function loadState(force = false) {
    if (!force && server) {
      if (Date.now() - server.at < STATE_FRESH_MS) return server;
      // فحص خفيف (بلا قائمة الأصناف): الطلبات الجديدة، وهل تغيّر شيء في المتجر من غيرنا؟
      const l = await call('/api/pos/state?lite=1');
      noteOrders(l.new_orders || 0);
      if (l.count === server.products.length && (l.own || 0) === server.own && (l.limit ?? null) === server.limit) {
        server.at = Date.now();
        return server;
      }
    }
    const s = await call('/api/pos/state');
    server = { limit: s.limit ?? null, own: s.own || 0, products: s.products || [], at: Date.now() };
    const cfg = raff.config;
    if (s.slug && (s.slug !== cfg.slug || s.name !== cfg.name || s.url !== cfg.url)) await saveConfig({ slug: s.slug, name: s.name, url: s.url });
    noteOrders(s.new_orders || 0);
    return server;
  }

  function noteOrders(n) {
    if (knownOrders !== null && n > knownOrders && !String(globalThis.location?.hash || '').startsWith('#/raff/orders')) {
      toast(n - knownOrders === 1 ? 'طلب جديد من متجرك على رفّ' : `${n - knownOrders} طلبات جديدة من متجرك على رفّ`, { kind: 'info', ms: 6000 });
    }
    knownOrders = n;
    if (status.newOrders !== n) setStatus({ newOrders: n });
  }

  async function desired() {
    const [products, stock, cats, imgs] = await Promise.all([
      app.db.products.toArray(), app.db.stock.toArray(), app.db.categories.toArray(), app.db.product_images.toArray(),
    ]);
    // الموديل متوفر ما دام فيه مقاس واحد: كميته مجموع مقاساته
    const qty = new Map(stock.map((s) => [s.product_id, s.qty]));
    for (const p of products) if (p.parent_id && !p.deleted) qty.set(p.parent_id, (qty.get(p.parent_id) || 0) + Math.max(0, qty.get(p.id) || 0));
    const images = new Map();
    for (const i of imgs.filter((x) => !x.deleted).sort((a, b) => b.position - a.position)) images.set(i.product_id, i.id);
    return desiredProducts({
      products,
      qty,
      categories: new Map(cats.filter((c) => !c.deleted).map((c) => [c.id, c.name])),
      images,
      config: raff.config,
      base: app.shop?.base_currency || 'ILS',
      rates: app.shop?.settings?.rates || {},
    });
  }

  async function pushImages(list) {
    let sent = 0;
    for (const it of list) {
      if (sent >= IMAGES_PER_RUN) { again = true; break; }
      let body = { ref: it.ref, image: null };
      if (it.image) {
        const f = await app.db.files.get(it.image);
        const blob = f && (f.blob || f.thumb);
        if (!blob) continue; // صورة من جهاز آخر لم تنزل بعد: في الجولة القادمة
        let enc;
        try { enc = await encodeImage(blob); } catch { continue; }
        body = { ref: it.ref, image: it.image, full: enc.full, thumb: enc.thumb };
      }
      try {
        await call('/api/pos/image', { body });
        const row = server.products.find((r) => r[0] === it.ref);
        if (row) row[2] = it.image;
        sent += 1;
      } catch (e) {
        if (e.code === 'OFFLINE' || e.code === 'UNLINKED') throw e;
        // صورة مرفوضة (حجم، نوع): لا تعطّل بقية النشر
      }
    }
  }

  async function publish(force) {
    const s = await loadState(force);
    const want = await desired();
    const plan = publishPlan(want, s);
    const removes = chunks(plan.remove);
    const upserts = chunks(plan.upsert);
    const rounds = Math.max(removes.length, upserts.length);
    let skipped = 0;
    for (let i = 0; i < rounds; i++) {
      const r = await call('/api/pos/sync', { body: { remove: removes[i] || [], upsert: upserts[i] || [] } });
      const sent = new Map((upserts[i] || []).map((u) => [u.ref, u.hash]));
      const gone = new Set(removes[i] || []);
      s.products = s.products.filter((p) => !gone.has(p[0]));
      for (const ref of r.ok || []) {
        const row = s.products.find((p) => p[0] === ref);
        if (row) row[1] = sent.get(ref); else s.products.push([ref, sent.get(ref), null]);
      }
      skipped += (r.skipped || []).length;
    }
    // الخادم رفض بعضها لامتلاء الباقة (منتج أُضيف بيده في رفّ للتو): نقرأ الحالة من جديد في الجولة القادمة
    if (skipped) server.at = 0;
    const live = new Set(s.products.map((p) => p[0]));
    await pushImages(plan.images.filter((i) => live.has(i.ref)));
    const total = plan.published + plan.left;
    const st = { state: 'ok', published: plan.published - skipped, left: plan.left + skipped, total, limit: s.limit, lastAt: new Date().toISOString(), error: null };
    await app.meta.set('raff:last', { published: st.published, left: st.left, total, limit: st.limit, lastAt: st.lastAt });
    setStatus(st);
    return st;
  }

  async function flushDone() {
    const q = await app.meta.get('raff:done', []);
    if (!q.length) return;
    const left = [];
    for (const d of q) {
      try { await call('/api/pos/orders', { body: { id: d.id, status: d.status, invoice: d.invoice || null } }); }
      catch (e) { if (e.status !== 404 && e.status !== 400) left.push(d); }
    }
    await app.meta.set('raff:done', left);
  }

  const raff = {
    status,
    get config() { return raffConfig(app.shop?.settings); },
    get linked() { return !!raff.config.token; },
    /** هل يظهر «متجر رفّ» في التطبيق؟ المربوط دائمًا، وغيره حين يصير الربط متاحًا في رفّ. */
    get ready() { return available || raff.linked; },

    /**
     * يسأل خادم رفّ إن كان الربط متاحًا (مرة تكفي: الجواب «نعم» يُحفظ). قبل ذلك لا يظهر مدخل
     * «متجر رفّ» لمحل غير مربوط، فلا يرى صاحب المحل ميزة لا تعمل بعد.
     */
    async probe({ force = false } = {}) {
      if (available) return true;
      if (await app.meta.get('raff:available', false)) { available = true; emit(); return true; }
      if (!isOnline()) return false;
      const last = await app.meta.get('raff:probedAt', 0);
      if (!force && Date.now() - last < PROBE_EVERY_MS) return false;
      await app.meta.set('raff:probedAt', Date.now());
      try {
        const r = await call('/api/pos/ping', { token: null });
        if (r && r.ok) { available = true; await app.meta.set('raff:available', true); emit(); }
      } catch { /* ليس بعد */ }
      return available;
    },
    /** من يدير الربط والنشر: صاحب المحل ومن له الإعدادات. */
    get canManage() { return !app.can || app.can('settings'); },

    /** يربط المحل بمتجره: الكود من تطبيق رفّ ← المزيد ← «الربط مع دفترة كاشير». */
    async link(codeText) {
      const code = cleanCode(codeText);
      if (!code) throw new RaffError('BAD_CODE');
      const r = await call('/api/pos/link', { body: { code, shop_name: app.shop?.name || '' }, token: null });
      const stockOn = (await app.db.stock.toArray()).some((s) => s.qty > 0);
      await saveConfig({ token: r.token, slug: r.store.slug, name: r.store.name, url: r.store.url, linkedAt: new Date().toISOString(), ...(app.shop?.settings?.raff ? {} : { stock: stockOn, publish: 'all', ids: [] }) });
      server = null;
      knownOrders = null;
      setStatus({ state: 'ok', error: null });
      raff.run({ force: true });
      return r.store;
    },

    /** يفك الربط من الطرفين. الأصناف المنشورة تبقى في المتجر كمنتجات عادية. */
    async unlink() {
      try { await call('/api/pos/unlink', { body: {} }); } catch (e) { if (e.code === 'OFFLINE') throw e; }
      await dropLink();
    },

    /** اختيارات النشر: { stock, publish, ids }. تُنشر فورًا. */
    async setOptions(patch) {
      await saveConfig(patch);
      raff.soon(500);
    },

    /** يضيف صنفًا للمتجر أو يخرجه منه. */
    async setPicked(productId, on) {
      const c = raff.config;
      const has = c.ids.includes(productId);
      const wantListed = c.publish === 'picked' ? on : !on;
      if (has === wantListed) return;
      await raff.setOptions({ ids: wantListed ? [...c.ids, productId] : c.ids.filter((x) => x !== productId) });
    },

    /** جولة نشر واحدة. لا تتداخل الجولات: طلب أثناء جولة يعيدها بعد انتهائها. */
    run({ force = false } = {}) {
      if (!raff.linked || !isOnline()) return Promise.resolve(null);
      if (running) { again = true; return running; }
      setStatus({ state: 'syncing' });
      running = (async () => {
        try {
          await flushDone();
          return await publish(force);
        } catch (e) {
          if (e.code === 'UNLINKED') { await dropLink(); toast(e.message, { kind: 'error', ms: 7000 }); return null; }
          setStatus({ state: e.code === 'OFFLINE' ? 'offline' : 'error', error: e.message });
          return null;
        } finally {
          running = null;
          if (again) { again = false; raff.soon(1500); }
        }
      })();
      return running;
    },

    soon(ms = AFTER_CHANGE_MS) {
      clearTimeout(debounce);
      debounce = setTimeout(() => raff.run(), ms);
    },

    /** آخر نتيجة نشر محفوظة (تظهر فورًا عند فتح الشاشة بلا إنترنت). */
    async last() { return app.meta.get('raff:last', null); },

    // ---------- الطلبات ----------
    /** الطلبات الجديدة من المتجر (من الخادم؛ بلا إنترنت: آخر ما رأيناه). */
    async orders({ cached = false } = {}) {
      if (!raff.linked) return [];
      if (!cached && isOnline()) {
        try {
          const r = await call('/api/pos/orders');
          const waiting = new Set((await app.meta.get('raff:done', [])).map((d) => d.id));
          const list = (r.orders || []).filter((o) => !waiting.has(o.id));
          await app.meta.set('raff:orders', list);
          noteOrders(list.length);
          return list;
        } catch (e) {
          if (e.code === 'UNLINKED') { await dropLink(); return []; }
        }
      }
      return app.meta.get('raff:orders', []);
    },

    /** سلة جاهزة من طلب (domain/raff.js: orderCart) أو null إن لم يعد الطلب موجودًا. */
    async cartFor(orderId) {
      const order = (await app.meta.get('raff:orders', [])).find((o) => o.id === orderId);
      if (!order) return null;
      const [products, stock] = await Promise.all([app.db.products.toArray(), app.db.stock.toArray()]);
      return {
        order,
        ...orderCart(order, {
          productById: new Map(products.map((p) => [p.id, p])),
          avgCost: new Map(stock.map((s) => [s.product_id, s.avgCost])),
          avgFine: new Map(stock.map((s) => [s.product_id, s.avgFine ?? null])),
          base: app.shop?.base_currency || 'ILS',
          rates: app.shop?.settings?.rates || {},
        }),
      };
    },

    /** أُغلق الطلب: بِيع بفاتورة (done) أو أُلغي (cancelled). يُحفظ ويُرسل الآن أو حين يعود الإنترنت. */
    async closeOrder(orderId, status_, invoice = null) {
      const list = (await app.meta.get('raff:orders', [])).filter((o) => o.id !== orderId);
      await app.meta.set('raff:orders', list);
      const q = (await app.meta.get('raff:done', [])).filter((d) => d.id !== orderId);
      await app.meta.set('raff:done', [...q, { id: orderId, status: status_, invoice }]);
      knownOrders = list.length;
      setStatus({ newOrders: list.length });
      if (isOnline()) { try { await flushDone(); } catch { /* في الجولة القادمة */ } }
    },

    start() {
      setTimeout(() => raff.probe(), 3000);
      if (raff.linked) {
        raff.last().then((l) => { if (l && status.state === 'off') setStatus({ state: 'ok', ...l }); });
        setTimeout(() => raff.run(), 4000);
      }
      app.bus.on('data', (e) => {
        if (!raff.linked || !e.tables || !e.tables.some((t) => WATCHED.includes(t))) return;
        raff.soon();
      });
      const g = globalThis;
      if (g.window?.addEventListener) {
        g.window.addEventListener('online', () => raff.soon(2000));
        g.document?.addEventListener('visibilitychange', () => { if (g.document.visibilityState === 'visible') raff.soon(2000); });
      }
      clearInterval(timer);
      timer = setInterval(() => { if (g.document?.visibilityState !== 'hidden') raff.run(); }, EVERY_MS);
      if (timer.unref) timer.unref();
    },
    stop() { clearInterval(timer); clearTimeout(debounce); },
  };
  return raff;
}
