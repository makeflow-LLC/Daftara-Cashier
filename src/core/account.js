// الحساب: يربط المحل برقم هاتف وكلمة سر على الخادم، ويدخل به من جهاز جديد فتنزل البيانات كاملة.
// الجهاز يبقى «مجهولًا» عند الخادم؛ الدخول يجعله عضوًا في المحل (cashier_account_login).
import { HttpError } from '../sync/supabase.js';
import { accountPhone, passwordProblem, loginProblem, extractResetCode, accountStage, otpCode, otpProblem } from '../domain/account.js';
import { groupProblem } from '../domain/shops.js';
import { snapshotDevice, clearShopData, restoreDevice, wipeForLogout } from './backup.js';
import { uuid } from './ids.js';

/** kind: 'input' (خطأ في ما كتبه المستخدم) | 'taken' (الرقم له حساب من قبل) | 'offline' | 'server' (خلل لا يحلّه المستخدم الآن) */
export class AccountError extends Error {
  constructor(message, kind = 'input') { super(message); this.kind = kind; }
}

export const PRIVACY_URL = 'https://makeflow.tech/apps/cashier/privacy.html';
export const TERMS_URL = 'https://makeflow.tech/apps/cashier/terms.html';

export const OFFLINE = 'تحتاج إنترنت لهذه الخطوة — اتصل ثم حاول';

// taken: الخطأ من حفظ الرقم نفسه (cashier_account_set)، فـ 23505 تعني أن الرقم لمحل آخر.
// في غيره (المزامنة مثلًا) 23505 خلل في الخادم لا علاقة له بالرقم، فلا نقول للمستخدم «اضغط عندي حساب».
export function friendly(e, { taken = false } = {}) {
  if (e instanceof AccountError) return e;
  if (e instanceof HttpError) {
    if (e.status === 0 || e.transient) return new AccountError(OFFLINE, 'offline');
    const code = e.body && e.body.code;
    if (code === '23505' && taken) return new AccountError('هذا الرقم مسجّل لمحل آخر — إن كان حسابك فاضغط «عندي حساب»', 'taken');
    if (code === '42501') return new AccountError('هذا الجهاز ليس صاحب المحل', 'server');
  }
  return new AccountError('حدث خطأ، حاول مرة أخرى', 'server');
}

export function createAccount(app) {
  const api = () => {
    if (!app.api) throw new AccountError('الحساب يحتاج نسخة التطبيق المتصلة بالخادم');
    return app.api;
  };
  async function session() {
    const a = api();
    try { if (!(await a.auth.getSession())) await a.auth.signInAnonymously(); } catch (e) { throw friendly(e); }
    return a;
  }

  let cached = null;   // رقم الحساب المحفوظ على الجهاز (يُقرأ فورًا في حارس التنقل)
  let skipped = false; // «تابع بلا إنترنت» لهذه الجلسة فقط: عند الفتح القادم يُطلب الحساب من جديد
  let stage = 'explore'; // مرحلة المحل: يتجول بحرية ← تذكير لطيف ← الحساب مطلوب
  let linked = null; // هذا المحل في مجموعة محلات (core/shops.js): يُرجع إليه من محله الرئيسي ولو بلا حساب له
  let unverified = false; // الخادم يستطيع إرسال رمز، ورقم الحساب لم يؤكَّد بعد
  const remember = async (phone) => { cached = phone; await app.meta.set('account:phone', phone); };
  /** يسأل الخادم عن حساب المحل: رقمه وهل أُكّد. خادم لم تُشغَّل عليه 0024 لا يذكر التأكيد، فلا يُطلب. */
  async function ask() {
    const r = await app.api.rest.rpc('cashier_account_get', { p_shop: app.ctx.shopId });
    if (!r || !r.phone) return;
    await remember(r.phone);
    unverified = r.otp === true && r.verified === false;
    await app.meta.set('account:verified', r.verified === true);
  }
  /** رد الإرسال: { wait } أو خطأ مفهوم. «wait» يعني أن رمزًا أُرسل قبل أقل من دقيقة وما زال صالحًا. */
  function sentOrThrow(r) {
    if (r && (r.ok || r.reason === 'wait')) return { wait: Number(r.wait) || 60 };
    throw new AccountError(otpProblem(r && r.reason), (r && r.reason) || 'server');
  }

  /** يحسب المرحلة من عدد فواتير البيع وعمر المحل (يُستدعى عند الفتح ومع كل تنقّل). */
  async function check() {
    if (!app.ctx.shopId || cached) return stage;
    try {
      const [sales, shop] = await Promise.all([
        app.db.invoices.where('type').equals('sale').count(),
        app.db.shops.get(app.ctx.shopId),
      ]);
      stage = accountStage({ sales, createdAt: shop?.created_at || null });
    } catch (e) { console.error(e); }
    return stage;
  }

  /** يجعل المحل الذي قبله الخادم (r: { shop_id, name }) محل هذا الجهاز، وينزّل بياناته كلها. */
  async function adopt(r, phone) {
    // على الجهاز محل آخر (جرّب التطبيق هنا قبل أن يدخل بحسابه): يُستبدل ببيانات الحساب،
    // فلا تختلط أصناف المحلّين. نحتفظ بنسخة في الذاكرة ونرجع إليها إن لم تنزل البيانات.
    const prev = app.ctx.shopId || null;
    const replacing = !!prev && prev !== r.shop_id;
    const snap = replacing ? await snapshotDevice(app.db) : null;
    const prevDevice = app.ctx.deviceId;
    if (replacing) {
      await clearShopData(app.db);
      // الخادم يعرف هذا الجهاز عضوًا في المحل التجريبي، ورقم الجهاز لا يُسجَّل في محلّين (cashier_devices)،
      // فيدخل محل الحساب برقم جهاز جديد. مفتاح الترخيص يبقى المشتق من الرقم القديم: التجربة وكود التفعيل مربوطان به.
      if (prevDevice && !(await app.meta.get('deviceKey'))) await app.meta.set('deviceKey', String(prevDevice).replace(/-/g, '').slice(0, 32));
      app.ctx.deviceId = uuid();
      await app.meta.set('deviceId', app.ctx.deviceId);
    }
    // ننزّل بيانات المحل قبل حفظه على الجهاز: إن انقطع الإنترنت لا يبقى الجهاز على محل فارغ
    app.ctx.shopId = r.shop_id;
    const s = await app.sync.run({ force: true });
    const shop = await app.db.shops.get(r.shop_id);
    if ((s && s.error) || !shop) {
      app.ctx.shopId = prev;
      app.ctx.deviceId = prevDevice;
      if (replacing) await restoreDevice(app.db, snap);
      // جهاز بلا محل: ما نزل قبل الانقطاع يُمسح، وإلا ظهرت أصناف هذا المحل في محل جديد يُنشأ بعده
      else if (!prev) await clearShopData(app.db);
      else for (const k of (await app.db.meta.toCollection().primaryKeys())) if (String(k).startsWith('cursor:') || k === 'remote') await app.db.meta.delete(k);
      throw s && s.error ? friendly(s.error) : new AccountError('لم تنزل بيانات المحل، حاول مرة أخرى');
    }
    await app.meta.set('shopId', r.shop_id);
    // حرف فواتير هذا الجهاز في المحل الذي دخله (الخادم يعطيه عند التسجيل)
    const reg = await app.meta.get('remote');
    if (reg && reg.prefix) { await app.meta.set('devicePrefix', reg.prefix); app.ctx.prefix = reg.prefix; }
    if (phone) await remember(phone);
    return { shopId: r.shop_id, name: r.name, replaced: replacing };
  }

  /** ما على الجهاز ولم يصل إلى الخادم: سجلات في الطابور (والمرفوضة منها) وصور لم تُرفع. */
  async function unsent() {
    const [rows, files] = await Promise.all([app.db.outbox.count(), app.db.files.where('state').anyOf('pending', 'failed').count()]);
    return rows + files;
  }

  return {
    /** يُستدعى عند بدء التطبيق. */
    async init() { cached = await app.meta.get('account:phone'); linked = await app.meta.get('group:root'); await check(); },
    /** المحل دخل مجموعة (معرّف محلها الرئيسي) أو خرج منها (null). */
    link(root) { linked = root || null; },
    get linked() { return !!linked; },
    check,
    /** 'explore' | 'nudge' | 'required' — آخر ما حسبه check(). */
    get stage() { return stage; },
    /** هل يحتاج المحل حسابًا؟ (النسخة متصلة بالخادم، ولا حساب على الجهاز) */
    get missing() { return !!(app.config.syncEnabled && app.ctx.shopId && !cached && !linked); },
    /** الحساب مطلوب الآن: بعد فترة التجربة الحرة لا تُفتح الشاشات حتى يُنشأ (إلا «لاحقًا» بلا إنترنت). */
    get required() { return this.missing && !skipped && stage === 'required'; },
    /** بلا إنترنت الآن: يُسمح بالعمل هذه الجلسة، ويُطلب الحساب عند الفتح القادم. */
    skipForNow() { skipped = true; },
    /** الرقم المحفوظ على هذا الجهاز (أو null). */
    phone: () => app.meta.get('account:phone'),

    /** يسأل الخادم (إن أمكن) عن الرقم المحفوظ للمحل — مفيد على جهاز ثانٍ. */
    async refresh() {
      if (!app.api || !app.ctx.shopId) return app.meta.get('account:phone');
      try {
        await ask();
      } catch { /* بلا إنترنت: نبقى على المحفوظ */ }
      return app.meta.get('account:phone');
    },

    /** يحمي المحل برقم وكلمة سر (أو يغيّرهما). */
    async protect(rawPhone, password, confirm) {
      const phone = accountPhone(rawPhone);
      if (!phone) throw new AccountError('اكتب رقم جوال صحيحًا');
      const bad = passwordProblem(password, confirm);
      if (bad) throw new AccountError(bad);
      api();
      // المحل يجب أن يكون مسجّلًا على الخادم أولًا (أول مزامنة)
      const s = await app.sync.run({ force: true });
      if (s && s.error) throw friendly(s.error);
      try {
        await app.api.rest.rpc('cashier_account_set', { p_shop: app.ctx.shopId, p_phone: phone, p_password: password });
      } catch (e) { throw friendly(e, { taken: true }); }
      await remember(phone);
      try { await ask(); } catch { /* الحساب حُفظ؛ التأكيد يُطلب لاحقًا */ }
      return phone;
    },

    /** هل نطلب من صاحب المحل تأكيد رقمه؟ (حسب آخر رد من الخادم) */
    get unverified() { return !!cached && unverified; },
    /** هل أكّد الرقم؟ (آخر ما عُرف، للعرض بلا إنترنت) */
    verified: () => app.meta.get('account:verified'),

    /** تأكيد الرقم (1): رمز SMS إلى رقم الحساب. يرجع { wait } أو { done } إن أُكّد من جهاز آخر. */
    async sendCode() {
      let r;
      try { r = await api().rest.rpc('cashier_phone_send', { p_shop: app.ctx.shopId }); } catch (e) { throw friendly(e); }
      if (r && r.reason === 'done') { unverified = false; await app.meta.set('account:verified', true); return { done: true }; }
      return sentOrThrow(r);
    },
    /** تأكيد الرقم (2). */
    async confirmCode(text) {
      const code = otpCode(text);
      if (!code) throw new AccountError('اكتب الرمز: 6 أرقام');
      let r;
      try { r = await api().rest.rpc('cashier_phone_confirm', { p_shop: app.ctx.shopId, p_code: code }); } catch (e) { throw friendly(e); }
      if (!r || !r.ok) throw new AccountError(otpProblem(r && r.reason));
      unverified = false;
      await app.meta.set('account:verified', true);
    },

    /**
     * نسيت كلمة السر برمز SMS (1). يرجع { phone, wait }، أو { phone, manual: true } إن كان الطريق واتساب
     * (رقم لم يؤكَّد، أو الخدمة مطفأة أو معطّلة أو بلغت حدّها، أو خادم قديم).
     */
    async resetSend(rawPhone) {
      const phone = accountPhone(rawPhone);
      if (!phone) throw new AccountError('اكتب رقم جوال صحيحًا');
      const a = await session();
      let r;
      try { r = await a.rest.rpc('cashier_reset_send', { p_phone: phone }); } catch (e) {
        if (e instanceof HttpError && e.status === 404) return { phone, manual: true };
        throw friendly(e);
      }
      if (r && r.reason === 'unknown') throw new AccountError(otpProblem('unknown'));
      if (r && (r.ok || r.reason === 'wait')) return { phone, ...sentOrThrow(r) };
      return { phone, manual: true };
    },
    /** نسيت كلمة السر برمز SMS (2): الرمز + كلمة السر الجديدة. */
    async resetConfirm(rawPhone, text, password, confirm) {
      const phone = accountPhone(rawPhone);
      const code = otpCode(text);
      if (!phone) throw new AccountError('اكتب رقم جوال صحيحًا');
      if (!code) throw new AccountError('اكتب الرمز: 6 أرقام');
      const bad = passwordProblem(password, confirm);
      if (bad) throw new AccountError(bad);
      const a = await session();
      let r;
      try { r = await a.rest.rpc('cashier_reset_confirm', { p_phone: phone, p_code: code, p_password: password }); } catch (e) { throw friendly(e); }
      if (!r || !r.ok) throw new AccountError(otpProblem(r && r.reason));
      return true;
    },

    /** الدخول من جهاز جديد. عند النجاح تكون بيانات المحل نزلت على الجهاز. */
    async login(rawPhone, password) {
      const phone = accountPhone(rawPhone);
      if (!phone) throw new AccountError('اكتب رقم جوال صحيحًا');
      if (!password) throw new AccountError('اكتب كلمة السر');
      const a = await session();
      let r;
      try { r = await a.rest.rpc('cashier_account_login', { p_phone: phone, p_password: password }); } catch (e) { throw friendly(e); }
      if (!r || !r.ok) throw new AccountError(loginProblem(r));
      return adopt(r, phone);
    },

    /** يدخل محلًا من مجموعة محلات صاحبه برمز أُخذ من محل آخر على الجهاز نفسه (core/shops.js bring). */
    async enter(token) {
      const a = await session();
      let r;
      try { r = await a.rest.rpc('cashier_group_enter', { p_token: token }); } catch (e) { throw friendly(e); }
      if (!r || !r.ok) throw new AccountError(groupProblem(r));
      return { ...(await adopt(r, r.phone || null)), root: r.root };
    },

    /**
     * قبل الخروج: يرفع ما على الجهاز ويتأكد أن للمحل حسابًا يرجع به.
     * يرجع { phone, pending (ما لم يُرفع بعد), deleted (المحل حُذف من الخادم) }. يلزم إنترنت.
     */
    async prepareLogout() {
      const a = api();
      if (!app.ctx.shopId) throw new AccountError('لا محل على هذا الجهاز');
      const s = await app.sync.run({ force: true });
      // جلسة ضائعة أو رفع مرفوض (login): لا يمنع الخروج، وما لم يُرفع يُقال لصاحب المحل
      if (s && s.error && !s.error.login) throw friendly(s.error);
      if (app.mediaSync) await app.mediaSync.run();
      const deleted = !!(app.license && app.license.state.deleted);
      let phone = null;
      if (!deleted) {
        try { phone = (await a.rest.rpc('cashier_account_get', { p_shop: app.ctx.shopId }))?.phone || null; } catch (e) { throw friendly(e); }
        // الجهاز لم يعد عضوًا في المحل (الخادم لا يجيبه): الرقم المحفوظ عليه هو المعروف
        if (!phone && s && s.error) phone = await app.meta.get('account:phone');
        // فرع بلا حساب: يُرجع إليه من مجموعة محلاته
        if (!phone && !linked) throw new AccountError('احمِ محلك برقم وكلمة سر أولًا، حتى تستطيع الرجوع إليه', 'unprotected');
      }
      return { phone, deleted, pending: await unsent() };
    },

    /** يخرج من الحساب ويمسح بيانات المحل من هذا الجهاز. force: ولو بقي ما لم يُرفع (بعد أن وافق صاحب المحل). */
    async logout({ force = false } = {}) {
      const p = await this.prepareLogout();
      if (p.pending && !force) throw new AccountError('على الجهاز ما لم يُرفع بعد', 'pending');
      const shopId = app.ctx.shopId;
      // خادم لم تُشغَّل عليه 0023 بعد لا يعرف الدالة: نسيان الجلسة وحده يكفي للخروج
      try { await app.api.rest.rpc('cashier_account_logout', { p_shop: shopId }); } catch (e) { if (e instanceof HttpError && e.transient) throw friendly(e); }
      const old = app.ctx.deviceId;
      const key = (await app.meta.get('deviceKey')) || (old ? String(old).replace(/-/g, '').slice(0, 32) : null);
      app.ctx.shopId = null; // لا مزامنة بعد الآن
      await app.api.auth.signOut();
      app.ctx.deviceId = uuid();
      await wipeForLogout(app.db, { deviceId: app.ctx.deviceId, deviceKey: key });
      cached = null;
      linked = null;
      unverified = false;
    },

    /**
     * ما على هذا الجهاز الآن (قبل الدخول بحساب آخر): { name, products, sales } أو null إن لم يكن عليه محل.
     * يُعرض لصاحب المحل حتى يعرف ما الذي سيُستبدل.
     */
    async localShop() {
      if (!app.ctx.shopId) return null;
      const [shop, products, sales] = await Promise.all([
        app.db.shops.get(app.ctx.shopId),
        app.db.products.filter((p) => !p.deleted).count(),
        app.db.invoices.where('type').equals('sale').count(),
      ]);
      return { name: shop ? shop.name : '', products, sales };
    },

    /** نسيت كلمة السر (1): رقم الطلب الذي يُرسل لـ MakeFlow. */
    async resetRequest(rawPhone) {
      const phone = accountPhone(rawPhone);
      if (!phone) throw new AccountError('اكتب رقم جوال صحيحًا');
      const a = await session();
      let req;
      try { req = await a.rest.rpc('cashier_account_reset_request', { p_phone: phone }); } catch (e) { throw friendly(e); }
      if (!req) throw new AccountError('هذا الرقم غير مسجّل');
      return { phone, request: req };
    },

    /** نسيت كلمة السر (2): كود MakeFlow + كلمة السر الجديدة. */
    async reset(rawPhone, codeText, password, confirm) {
      const phone = accountPhone(rawPhone);
      const code = extractResetCode(codeText);
      if (!phone) throw new AccountError('اكتب رقم جوال صحيحًا');
      if (!code) throw new AccountError('الصق الكود الذي وصلك كاملًا');
      const bad = passwordProblem(password, confirm);
      if (bad) throw new AccountError(bad);
      const a = await session();
      let r;
      try { r = await a.rest.rpc('cashier_account_reset', { p_phone: phone, p_code: code, p_password: password }); } catch (e) { throw friendly(e); }
      if (!r || !r.ok) throw new AccountError('الكود غير صحيح أو استُعمل من قبل');
      return true;
    },
  };
}
