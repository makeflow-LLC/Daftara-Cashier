// سياق التطبيق: قاعدة البيانات، طبقة الكتابة، المزامنة، المحل الحالي وميزاته.
// تستورده كل الوحدات: import { app } from '../../core/app.js'
import { setShopCurrencies } from '../domain/currency.js';
import { createStore } from './store.js';
import { lockOf } from '../domain/closing.js';
import { trailRow, foldRows, bornRow } from '../domain/trail.js';
import { OWNER_DRAWER } from '../domain/cash.js';
import { uuid } from './ids.js';
import { bus } from './bus.js';
import { config } from './config.js';
import { makeClock } from '../domain/merge.js';
import { resolveFeatures, defaultPaymentMethods } from '../domain/features.js';
import { TRIAL_DAYS } from '../domain/license.js';
import { allowed, userById, placeOf } from '../domain/staff.js';
import { createLicense } from './license.js';
import { createPay } from './pay.js';
import { createAccount } from './account.js';
import { createSms } from './sms.js';
import { createReminders } from './reminders.js';
import { clockSkew, ownClock } from '../domain/clock.js';
import { createSupabase } from '../sync/supabase.js';
import { createSyncEngine } from '../sync/engine.js';
import { createNearby } from './nearby.js';
import { startScheduler } from '../sync/scheduler.js';
import { createMediaSync } from '../sync/media.js';
import { createMedia } from './media.js';
import { createProductRepo } from '../features/products/repo.js';
import { createSaleRepo } from '../features/sale/repo.js';
import { createCustomerRepo } from '../features/customers/repo.js';
import { createCustomerPrices } from '../features/customers/prices-repo.js';
import { createGifts } from '../features/offers/gifts-repo.js';
import { createPartners } from '../features/accounting/partners-repo.js';
import { createSupplyRepo } from '../features/inventory/supply-repo.js';
import { createGoodsBack } from '../features/inventory/goodsback-repo.js';
import { createInventoryRepo } from '../features/inventory/repo.js';
import { createCashRepo } from '../features/cash/repo.js';
import { createTransferRepo } from '../features/transfers/repo.js';
import { createTrailRepo } from '../features/trail/repo.js';
import { createAuditor } from '../features/auditor/repo.js';
import { createWalletRepo } from '../features/wallet/repo.js';
import { createDues } from './dues.js';
import { createExpenseRepo } from '../features/expenses/repo.js';
import { createPayroll } from './payroll.js';
import { createAgenda } from './agenda.js';
import { createLiquidity } from './liquidity.js';
import { createShops, openActive } from './shops.js';
import { createShared } from './shared.js';
import { createRepsRepo } from '../features/staff/reps-repo.js';
import { createChat } from './chat.js';
import { createApprovals } from './approvals.js';
import { createAccountingRepo } from '../features/accounting/repo.js';
import { createOrderRepo } from '../features/orders/repo.js';
import { createQuoteRepo } from '../features/quotes/repo.js';
import { createInstallmentRepo } from '../features/installments/repo.js';
import { createLoyaltyRepo } from '../features/loyalty/repo.js';
import { createSerialRepo } from '../features/serials/repo.js';
import { loyaltyRules } from '../domain/loyalty.js';
import { localDay } from '../domain/offers.js';
import { createMigrateRepo } from '../features/tools/migrate-repo.js';
import { createPurchaseImport } from '../features/tools/purchases-repo.js';
import { createRaff } from './raff.js';

const clock = makeClock();

export const app = {
  db: null,
  store: null,
  sync: null,
  scheduler: null,
  products: null,
  license: null,
  account: null,
  media: null,
  mediaSync: null,
  shop: null,
  features: {},
  ctx: { shopId: null, deviceId: null, prefix: 'A', userId: null, role: 'owner', deviceName: null, drawer: null, place: null },
  clock,
  config,
  bus,
  /** معلومات النسخة: من الإعدادات، ثم من أندرويد نفسه (نوع النسخة direct/play ورقم البناء). */
  info: { flavor: config.flavor, version: config.version, build: config.build },

  meta: {
    async get(key, def = null) { return (await app.db.meta.get(key))?.value ?? def; },
    set(key, value) { return app.db.meta.put({ key, value }); },
  },

  /** من يستعمل هذا الجهاز الآن: null = صاحب المحل (أو المحل بلا موظفين)، أو { owner } أو عضو. */
  user: null,

  /** إعداد الموظفين (settings.staff) أو null. */
  get staff() {
    const s = app.shop?.settings?.staff;
    return s && s.enabled ? s : null;
  },

  /** الموظفون مفعّلون ولا أحد دخل على هذا الجهاز: تظهر شاشة القفل. */
  get locked() {
    return !!(app.staff && !app.user);
  },

  /** صلاحيات: صاحب المحل كل شيء، والموظف ما أعطاه صاحب المحل فقط (domain/staff.js). */
  can(action) {
    if (!app.staff) return true;
    if (!app.user) return false;
    // شاشة الصندوق: لمن له الصندوق، ولكل بائع حين له صندوقه الخاص (يعدّه ويغلقه ولا يرى المتوقع)
    if (action === 'drawer') return allowed(app.user, 'cash') || (!!app.ctx.drawer && allowed(app.user, 'sell'));
    return allowed(app.user, action);
  },

  /** يملك واحدة على الأقل من هذه الصلاحيات؟ (مثل: من يبيع أو يسجّل ديونًا يضيف زبونًا) */
  canAny(...actions) {
    return actions.some((a) => app.can(a));
  },

  /** يدخل شخص (id = 'owner' أو معرّف موظف) أو يقفل الجهاز (null). كل ما يُحفظ بعدها يحمل اسمه. */
  async setUser(id) {
    app.user = id ? userById(app.shop?.settings?.staff, id) : null;
    app.ctx.userId = app.user && !app.user.owner ? app.user.id : null;
    app.ctx.role = !app.user || app.user.owner ? 'owner' : 'staff';
    app.setDrawer();
    await app.setPlace();
    await app.meta.set('staff:current', app.user ? app.user.id : null);
    bus.emit('user', app.user);
  },

  /** «صندوق لكل موظف»: درج من يستعمل الجهاز الآن، أو null حين الدرج واحد للمحل (domain/cash.js). */
  setDrawer() {
    app.ctx.drawer = app.staff && app.shop?.settings?.cashierDrawers ? app.ctx.userId || OWNER_DRAWER : null;
  },

  /** سيارة المندوب (مخزن) التي يبيع منها من يستعمل الجهاز: { id, name }، أو null = المحل. مخزن حُذف: من المحل. */
  place: null,
  async setPlace() {
    const id = placeOf(app.user);
    const b = id ? await app.db.branches.get(id) : null;
    app.place = b && !b.deleted && !b.is_main ? { id: b.id, name: b.name } : null;
    app.ctx.place = app.place ? app.place.id : null;
  },

  feature(name) {
    return !!app.features[name];
  },

  async boot() {
    // نسخة الحاسوب (Electron): رقم الجهاز وتاريخ التثبيت من ويندوز عبر preload.js
    const desk = globalThis.cashierDesktop;
    if (desk) {
      try {
        const i = await desk.info();
        app.info = { ...app.info, flavor: 'desktop', version: i.version || app.info.version, deviceKey: i.deviceKey, installedAt: i.installedAt, os: i.os };
      } catch { /* يبقى ما في الإعدادات */ }
    }
    const native = globalThis.Capacitor?.Plugins?.AppInfo;
    if (native) {
      try {
        const i = await native.get();
        app.info = { flavor: i.flavor, version: i.versionName, build: i.versionCode, sdk: i.sdk, deviceKey: i.deviceKey, installedAt: i.installedAt };
      } catch { /* المتصفح */ }
    }
    ({ db: app.db } = await openActive(globalThis.Dexie)); // المحل الذي اختاره صاحبه (core/shops.js)
    let deviceId = await app.meta.get('deviceId');
    if (!deviceId) {
      deviceId = uuid();
      await app.meta.set('deviceId', deviceId);
    }
    app.ctx.deviceId = deviceId;
    app.ctx.prefix = await app.meta.get('devicePrefix', 'A');
    app.ctx.shopId = await app.meta.get('shopId');
    app.store = createStore({
      db: app.db, clock, getContext: () => app.ctx,
      emit: (e) => bus.emit('data', e),
      guard: (table) => app.license && app.license.guard(table),
      lock: () => lockOf(app.shop?.settings),
      trail: { row: trailRow, fold: foldRows, born: bornRow },
    });
    const deps = { db: app.db, store: app.store, getContext: () => app.ctx };
    app.products = createProductRepo(deps);
    app.media = createMedia(deps);
    app.loyalty = createLoyaltyRepo({ ...deps, getRules: () => loyaltyRules(app.shop?.settings, app.feature('loyalty')) });
    app.transfers = createTransferRepo({ ...deps, getSettings: () => app.shop?.settings || {}, getCurrency: () => app.shop?.base_currency || 'ILS' });
    app.serials = createSerialRepo({ ...deps, clock, getSettings: () => app.shop?.settings || {} });
    app.sales = createSaleRepo({ ...deps, clock, loyalty: app.loyalty, transfers: app.transfers, serials: app.serials });
    app.customers = createCustomerRepo({ ...deps, transfers: app.transfers });
    app.custPrices = createCustomerPrices(deps);
    app.inventory = createInventoryRepo({ ...deps, clock, serials: app.serials });
    app.supply = createSupplyRepo({ ...deps, clock });
    app.goodsBack = createGoodsBack({ db: app.db, clock, inventory: app.inventory, getSettings: () => app.shop?.settings || {}, saveSettings: (patch) => app.updateShopSettings(patch) });
    app.reps = createRepsRepo({ db: app.db, getSettings: () => app.shop?.settings || {} });
    app.cash = createCashRepo({ ...deps, clock, getSettings: () => app.shop?.settings || {}, getCurrency: () => app.shop?.base_currency || 'ILS' });
    app.expenses = createExpenseRepo({ ...deps, clock });
    app.wallet = createWalletRepo({ ...deps, customers: app.customers, transfers: app.transfers });
    app.accounting = createAccountingRepo({
      ...deps, clock, getSettings: () => app.shop?.settings || {}, saveSettings: (patch) => app.updateShopSettings(patch),
      inventory: app.inventory, customers: app.customers,
    });
    app.gifts = createGifts({ db: app.db, store: app.store, customers: app.customers, products: app.products, getSettings: () => app.shop?.settings || {}, saveSettings: (patch) => app.updateShopSettings(patch) });
    app.partners = createPartners({ accounting: app.accounting, getSettings: () => app.shop?.settings || {}, saveSettings: (patch) => app.updateShopSettings(patch), allowed: () => !app.staff || !!app.user?.owner });
    app.trail = createTrailRepo({ db: app.db, getSettings: () => app.shop?.settings || {}, getCurrency: () => app.shop?.base_currency || 'ILS' });
    app.auditor = createAuditor({
      db: app.db, meta: app.meta, products: app.products, inventory: app.inventory, customers: app.customers, transfers: app.transfers,
      getSettings: () => app.shop?.settings || {}, saveSettings: (patch) => app.updateShopSettings(patch), getCurrency: () => app.shop?.base_currency || 'ILS',
      feature: (k) => app.feature(k), allowed: () => !app.staff || !!app.user?.owner,
    });
    app.orders = createOrderRepo({ ...deps, clock });
    const base = () => app.shop?.base_currency || 'ILS';
    app.quotes = createQuoteRepo({ ...deps, clock, today: () => localDay(), getCurrency: base, getRates: () => app.shop?.settings?.rates || {} });
    app.installments = createInstallmentRepo({ ...deps, clock, today: () => localDay(), customers: app.customers, getCurrency: base });
    app.shared = createShared(app);
    app.shops = createShops(app, {
      makeApi: config.syncEnabled ? (meta) => createSupabase({ url: config.supabaseUrl, anonKey: config.supabaseAnonKey, loadSession: () => meta.get('auth'), saveSession: (s) => meta.set('auth', s) }) : null,
      makeSync: ({ db, api, ctx }) => createSyncEngine({ db, api, getContext: () => ctx }),
    });
    if (app.ctx.shopId) await app.loadShop();
    // مفتاح الترخيص على الويب مشتق من رقم الجهاز؛ إن تغيّر الرقم (الدخول بحساب مكان محل تجريبي) يبقى المفتاح القديم
    const deviceKey = app.info.deviceKey || await app.meta.get('deviceKey');
    app.license = createLicense({
      meta: app.meta, info: deviceKey ? { ...app.info, deviceKey } : app.info, deviceId, shopCreatedAt: app.shop?.created_at || null,
      emit: (s) => bus.emit('license', s),
      billing: globalThis.Capacitor?.Plugins?.CashierBilling || null,
    });
    await app.license.init();
    app.pay = createPay({ meta: app.meta, license: app.license, flavor: app.info.flavor, shopName: () => app.shop?.name || '' });
    // دفعة جوال باي بدأت ولم تُعرف نهايتها قبل إغلاق التطبيق: تُطبَّق الآن إن كانت دُفعت
    app.pay.resume().then((r) => { if (r && r.status === 'paid' && (r.activated || r.online)) { bus.emit('toast', ['تم الدفع وتفعيل الاشتراك ✓', { kind: 'ok', ms: 5000 }]); if (config.syncEnabled) app.sync?.run({ force: true }); } }).catch(() => {});
    app.startSync();
    app.account = createAccount(app);
    await app.account.init();
    app.sms = createSms(app, { toast: (...a) => bus.emit('toast', a) });
    app.reminders = createReminders(app, { toast: (...a) => bus.emit('toast', a), emit: () => bus.emit('reminders', app.reminders.due) });
    app.dues = createDues(app, { toast: (...a) => bus.emit('toast', a), emit: () => bus.emit('dues') });
    app.payroll = createPayroll(app, { toast: (...a) => bus.emit('toast', a) });
    app.liquidity = createLiquidity(app, { clock });
    app.agenda = createAgenda(app);
    app.migrate = createMigrateRepo({ db: app.db, store: app.store, clock, lock: () => lockOf(app.shop?.settings), getCurrency: () => app.shop?.base_currency || 'ILS' });
    app.purchaseFile = createPurchaseImport({ db: app.db, store: app.store, inventory: app.inventory, getContext: () => app.ctx, clock, lock: () => lockOf(app.shop?.settings), getCurrency: () => app.shop?.base_currency || 'ILS' });
    app.chat = createChat(app, { toast: (...a) => bus.emit('toast', a) });
    app.approvals = createApprovals(app, { clock });
    app.nearby = createNearby(app, { bus });
    app.raff = createRaff(app, { toast: (...a) => bus.emit('toast', a) });
    bus.on('data', async (e) => {
      app.accounting.invalidate(); // الدفاتر محسوبة من السجلات: أي تغيّر يعيد حسابها عند الطلب
      app.liquidity.invalidate(e.tables);
      if (e.tables.includes('shops')) await app.loadShop(); else if (e.tables.includes('branches')) await app.setPlace();
      if (e.source === 'remote' && e.tables.some((t) => ['invoices', 'invoice_lines', 'payments', 'customer_entries'].includes(t))) app.invoicesPulled = true;
      if (e.source === 'remote' && e.tables.includes('serial_entries')) app.serialsPulled = true;
      if (e.prefixChanged) app.ctx.prefix = e.prefixChanged;
    });
    return app;
  },

  /** بعد مزامنة جلبت فواتير (وأول مزامنة بعد الفتح): فاتورة عُدّلت على جهازين يبقى لها تعديل واحد (sale/repo.js). */
  invoicesPulled: true,
  async settleDoubleEdits() {
    if (!app.invoicesPulled) return;
    app.invoicesPulled = false;
    try {
      for (const number of await app.sales.settleDoubleEdits()) {
        bus.emit('toast', [`فاتورة ${number} عُدّلت على جهازين: بقي آخر تعديل، والآخر في «الملغاة»`, { ms: 7000 }]);
      }
    } catch (err) { console.warn('settleDoubleEdits', err); }
  },

  /** بعد مزامنة جلبت أرقام أجهزة: جهاز باعه جهازان بلا إنترنت يُقال مرة، ويبقى في «أرقام الأجهزة» حتى يُصحَّح. */
  serialsPulled: true,
  async checkSerials() {
    if (!app.serialsPulled || !app.feature('serials')) return;
    app.serialsPulled = false;
    try {
      const found = await app.serials.conflicts();
      const told = new Set(await app.meta.get('serials:told', []));
      const fresh = found.filter((u) => !told.has(u.serial));
      if (fresh.length) bus.emit('toast', [`الجهاز ${fresh[0].serial} بِيع في فاتورتين${fresh.length > 1 ? ` (و${fresh.length - 1} غيره)` : ''} — راجعه في «أرقام الأجهزة»`, { kind: 'error', ms: 9000 }]);
      if (fresh.length || told.size !== found.length) await app.meta.set('serials:told', found.map((u) => u.serial));
    } catch (err) { console.warn('checkSerials', err); }
  },

  async loadShop() {
    app.shop = await app.db.shops.get(app.ctx.shopId);
    app.features = resolveFeatures(app.shop?.shop_type, app.shop?.settings?.features);
    // العملات التي عرّفها صاحب المحل بنفسه تُعرف في كل مكان (عرض المبالغ وتحويلها)
    setShopCurrencies(app.shop?.settings, app.shop?.base_currency || 'ILS');
    // الموظف الحالي: من الجهاز، ويُعاد من إعداد المحل (صلاحياته تتغير من جهاز صاحب المحل)
    const id = await app.meta.get('staff:current');
    app.user = app.staff ? userById(app.staff, id) : null;
    app.ctx.userId = app.user && !app.user.owner ? app.user.id : null;
    app.ctx.role = !app.user || app.user.owner ? 'owner' : 'staff';
    app.setDrawer();
    await app.setPlace();
    if (app.shops) app.shops.remember();
    bus.emit('shop', app.shop);
  },

  startSync() {
    if (!config.syncEnabled) {
      app.sync = disabledSync();
      return;
    }
    const api = createSupabase({
      url: config.supabaseUrl,
      anonKey: config.supabaseAnonKey,
      loadSession: () => app.meta.get('auth'),
      saveSession: (s) => app.meta.set('auth', s),
      onServerDate: (date, sent, got) => {
        const skew = clockSkew(date, sent, got);
        if (skew === null) return;
        const was = ownClock(app.clockSkew), is = ownClock(skew);
        app.clockSkew = skew;
        if (was?.gap !== is?.gap || was?.ahead !== is?.ahead) bus.emit('clock', is);
      },
    });
    app.api = api;
    app.sync = createSyncEngine({ db: app.db, api, getContext: () => app.ctx, emit: (e) => bus.emit('data', e), gate: (a) => app.license.gate(a) });
    app.mediaSync = createMediaSync({ db: app.db, api });
    app.sync.onStatus((s) => {
      bus.emit('sync', s);
      if (s.state !== 'synced') return;
      app.mediaSync.run(); // الصور والكتالوج بعد كل مزامنة ناجحة
      app.settleDoubleEdits().then(() => app.checkSerials());
      app.shared.refresh().catch((e) => console.warn('shared invoices', e));
      app.shops.pushOthers().catch((e) => console.warn('other shops', e)); // ما بيع في محل آخر قبل الانتقال منه
    });
    app.scheduler = startScheduler(app.sync, { bus });
  },

  /** الإعداد الأول: ينشئ المحل وكل ما يلزمه في معاملة واحدة، بلا إنترنت. */
  async createShop({ name, phone, shopType }) {
    const shopId = uuid();
    const now = new Date();
    const trialEnds = new Date(now.getTime() + TRIAL_DAYS * 86400000).toISOString();
    app.ctx.shopId = shopId;
    await app.store.write(async (w) => {
      await w.put('shops', {
        id: shopId, name: name.trim(), phone: phone?.trim() || null, shop_type: shopType, base_currency: 'ILS',
        settings: {
          features: resolveFeatures(shopType),
          rates: { USD: null, JOD: null },
          trialEndsAt: trialEnds,
          createdOnDevice: app.ctx.deviceId,
        },
      });
      await w.put('branches', { name: 'المحل الرئيسي', is_main: true });
      let sort = 0;
      for (const m of defaultPaymentMethods()) {
        await w.put('payment_methods', { name: m.name, kind: m.kind, fee_bp: m.fee_bp, sort: sort++ });
      }
      await app.db.meta.put({ key: 'shopId', value: shopId });
      await app.db.meta.put({ key: 'devicePrefix', value: app.ctx.prefix });
    });
    await app.loadShop();
    return shopId;
  },

  /** اسم مقترح لباركود من الكتالوج المشترك (null بلا إنترنت أو بلا مزامنة). */
  async catalogLookup(barcode) {
    if (!app.mediaSync || navigator.onLine === false) return null;
    return app.mediaSync.lookup(barcode);
  },

  /** يحفظ إعدادات المحل (دمج سطحي داخل settings). */
  async updateShopSettings(patch) {
    const settings = { ...(app.shop.settings || {}), ...patch };
    await app.store.patch('shops', app.shop.id, { settings });
    await app.loadShop();
  },
};

function disabledSync() {
  const status = { state: 'disabled', pending: 0, lastSyncAt: null, error: null };
  return {
    status,
    run: async () => ({ skipped: 'disabled' }),
    onStatus(fn) { fn(status); return () => {}; },
    refreshPending: async () => {},
  };
}
