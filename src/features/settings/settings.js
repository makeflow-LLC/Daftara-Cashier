// الإعدادات: بيانات المحل، الميزات، العملات، طرق الدفع، المزامنة، المظهر.
import { h, num, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, section, row, switchRow, field, input, button, card } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { TEXT_SIZES, applyTextSize } from '../../ui/textsize.js';
import { feedback, configureFeedback } from '../../ui/feedback.js';
import { FEATURES, SHOP_TYPES, missingWallets, isCardMethod, isPayOnly } from '../../domain/features.js';
import { CURRENCIES, PRESET_CURRENCIES, MAX_SHOP_CURRENCIES, parseRate, shopCurrencies, cleanCurrency, customCode, rateText } from '../../domain/currency.js';
import { shopWallets } from '../../domain/wallet.js';
import { COACH_NAME } from '../../domain/coach.js';
import { formatDecimal, normalizeDigits, parseDecimal } from '../../domain/money.js';
import { transferSettings } from '../transfers/transfers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { pickImage } from '../../core/media.js';
import { customerDisplay } from '../../core/display.js';
import { isDesktop } from '../../ui/keyscan.js';
import { appLock } from '../shell/lock.js';
import { checkRow } from './update.js';

const go = (p) => () => navigate(p);

export function renderSettings(el) {
  const f = app.features;
  el.append(
    header('الإعدادات', { back: true }),
    h('div', { class: 'page cols-2' },
      section('المحل', h('div', { class: 'list' },
        row({ icon: 'store', title: 'بيانات المحل والشعار', sub: app.shop?.name, onclick: go('/settings/shop') }),
        row({ icon: 'users', title: 'الموظفون والصلاحيات', sub: app.staff ? `مفعّل — ${(app.staff.members || []).filter((m) => m.active !== false).length} موظف` : 'رمز لكل موظف، والكاشير لا يرى الأرباح', onclick: go('/settings/staff') }),
        row({ icon: 'sliders', title: 'الميزات', sub: `${SHOP_TYPES[app.shop?.shop_type]?.name || ''} — شغّل وأطفئ ما تحتاجه`, onclick: go('/settings/features') }),
        row({ icon: 'tag', title: 'التصنيفات', sub: 'ألبان، معلبات، منظفات…', onclick: go('/settings/categories') }),
        f.multiCurrency ? row({ icon: 'coins', title: 'العملات وأسعار الصرف', onclick: go('/settings/currencies') }) : null,
        row({ icon: 'wallet', title: 'طرق الدفع', sub: 'نقدًا، تحويل، محافظ، آجل', onclick: go('/settings/payments') }),
        row({ icon: 'wallet', title: 'الاستلام بالمحفظة (QR)', sub: shopWallets(app.shop?.settings).map((w) => w.name).join('، ') || 'جوال باي (شخصي أو تاجر)، بال باي، مالتشات — اكتب رقم محفظتك', onclick: go('/settings/wallets') }),
        row({ icon: 'printer', title: 'أجهزة الكاشير', sub: 'الطابعة، الدرج، القارئ، شاشة الزبون، الميزان، الملصقات', onclick: go('/settings/devices') }),
        row({ icon: 'receipt', title: 'طابعة الفواتير والدرج', sub: 'USB أو بلوتوث أو شبكة — طباعة تلقائية بعد البيع', onclick: go('/settings/printer') }),
        row({ icon: 'receipt', title: 'الضريبة', sub: app.shop?.settings?.tax?.enabled ? 'مفعّلة — تظهر في الفواتير وتقرير الضريبة' : 'مطفأة — للمشتغل المرخّص فقط', onclick: go('/settings/tax') }),
        row({ icon: 'scale', title: 'الميزان', sub: app.shop?.settings?.scale?.enabled ? 'مفعّل — ملصق الميزان يُقرأ بوزنه' : 'يطبع ملصق باركود، أو موصول بسلك', onclick: go('/settings/scale') }),
        row({ icon: 'chat', title: 'رسائل SMS للزبائن', sub: app.shop?.settings?.sms?.enabled ? 'مفعّلة' : 'مطفأة — رسالة تلقائية بعد الدين والدفعة', onclick: go('/settings/sms') }),
      )),
      section('التطبيق', h('div', { class: 'list' },
        row({ icon: 'eye', title: 'حجم الخط', sub: 'كبّر كل كلام التطبيق وأرقامه', onclick: textSizeSheet }),
        row({ icon: 'lock', title: 'القفل والأصوات وشاشة البيع', sub: 'قفل البصمة، صوت المسح، الاهتزاز، إظهار الربح', onclick: go('/settings/appearance') }),
        row({ icon: 'cloud', title: 'المزامنة', sub: 'حالة رفع بياناتك', onclick: go('/settings/sync') }),
        row({ icon: 'info', title: 'عن التطبيق والتحديثات', end: num(app.info.version), onclick: go('/settings/about') }),
      )),
    ),
  );
}

export function renderShopProfile(el) {
  const s = app.shop;
  const name = input({ value: s.name, maxlength: 60 });
  const phone = input({ value: s.phone || '', type: 'tel', inputmode: 'tel', dir: 'ltr', maxlength: 20 });
  const address = input({ value: s.address || '', maxlength: 120 });
  const logoTile = h('button', { class: 'img-tile img-add logo-tile', type: 'button', onclick: pickLogo }, icon('camera', 26), h('span', null, 'اختر الشعار'));
  app.media.logoUrl().then((u) => { if (u) { logoTile.style.backgroundImage = `url("${u}")`; logoTile.classList.add('has-photo'); } });
  async function pickLogo() {
    const file = await pickImage({ camera: false });
    if (!file) return;
    try {
      const path = await app.media.setLogo(file);
      await app.store.patch('shops', s.id, { logo_path: path });
      await app.loadShop();
      customerDisplay.refresh();
      const u = await app.media.logoUrl();
      logoTile.style.backgroundImage = `url("${u}")`;
      logoTile.classList.add('has-photo');
      feedback.ok();
    } catch { feedback.error(); toast('تعذّرت قراءة الصورة', { kind: 'error' }); }
  }
  async function save(e) {
    e.preventDefault();
    if (!name.value.trim()) { feedback.error(); toast('اسم المحل مطلوب', { kind: 'error' }); return; }
    await app.store.patch('shops', s.id, {
      name: name.value.trim(),
      phone: normalizeDigits(phone.value).replace(/[^\d+]/g, '') || null,
      address: address.value.trim() || null,
    });
    await app.loadShop();
    customerDisplay.refresh();
    feedback.ok();
    toast('حُفظ', { kind: 'ok' });
    history.back();
  }
  el.append(
    header('بيانات المحل', { back: true }),
    h('form', { class: 'page', onsubmit: save },
      field('اسم المحل', name),
      field('رقم الجوال', phone, 'يظهر على الفواتير، ويُرسل منه واتساب'),
      field('العنوان', address),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الشعار (يظهر على الفواتير)'), logoTile),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ),
  );
}

export function renderFeatures(el) {
  const list = h('div', { class: 'list' });
  function paint() {
    fill(list, ...Object.entries(FEATURES).map(([key, def]) =>
      switchRow({
        title: def.name, sub: def.hint, checked: app.features[key],
        onchange: (on) => setFeature(key, on),
      })));
  }
  async function setFeature(key, on) {
    const before = { ...app.features };
    await app.updateShopSettings({ features: { ...app.features, [key]: on } });
    feedback.tap();
    toast(`${FEATURES[key].name}: ${on ? 'شُغّلت' : 'أُطفئت'}`, {
      undo: async () => { await app.updateShopSettings({ features: before }); paint(); },
    });
  }
  paint();
  el.append(
    header('الميزات', { back: true }),
    h('div', { class: 'page' },
      h('p', { class: 'muted' }, 'الميزة المطفأة تختفي تمامًا من التطبيق. يمكنك تشغيلها في أي وقت.'),
      list,
      section('نوع المحل', h('div', { class: 'chips' }, ...Object.entries(SHOP_TYPES).map(([k, t]) =>
        h('button', {
          class: `chip ${app.shop.shop_type === k ? 'on' : ''}`, type: 'button',
          onclick: async () => {
            await app.store.patch('shops', app.shop.id, { shop_type: k });
            await app.loadShop();
            toast(`نوع المحل: ${t.name}`);
            fill(el); renderFeatures(el);
          },
        }, icon(t.icon, 18), t.name)))),
    ),
  );
}

export function renderCurrencies(el) {
  const rates = { ...(app.shop.settings?.rates || {}) };
  const baseCode = app.shop.base_currency || 'ILS';
  const base = CURRENCIES[baseCode];
  // كل العملات المعرّفة (مع المخفية: تبقى ليُقرأ بها ما سُجّل قديمًا)
  let list = shopCurrencies(app.shop.settings, baseCode).all.map((c) => ({ ...c }));
  const inputs = {};
  const body = h('div');
  const form = h('form', { class: 'page', onsubmit: save },
    h('p', { class: 'muted' }, `العملة الأساسية: ${base.name} (${base.symbol}) — كل الحسابات والتقارير بها. الصنف المسعّر بعملة أخرى يُباع بالـ${base.name} حسب سعر الصرف، والزبون يدفع بأي عملة هنا ويُرد له الباقي بالـ${base.name}.`),
    body,
    button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  );
  el.append(header('العملات وأسعار الصرف', { back: true }), form);

  function paint() {
    // ما كُتب في الخانات يبقى بعد إضافة عملة أو إزالتها
    for (const [code, inp] of Object.entries(inputs)) rates[code] = parseRate(inp.value.trim()) || (inp.value.trim() ? rates[code] : null);
    const active = list.filter((c) => !c.off);
    const addable = [...PRESET_CURRENCIES.filter((p) => p.code !== baseCode && !active.some((c) => c.code === p.code)),
      ...list.filter((c) => c.off && !PRESET_CURRENCIES.some((p) => p.code === c.code))];
    fill(body,
      section('عملات المحل', active.length ? h('div', null, ...active.map((c) => {
        inputs[c.code] = inputs[c.code] || input({ inputmode: 'decimal', dir: 'ltr', placeholder: '0.00', value: rates[c.code] ? rateText(rates[c.code]) : '' });
        return h('div', { class: 'card currency-card' },
          field(`سعر 1 ${c.name} (${c.symbol}) بالـ${base.name}`, inputs[c.code]),
          button(`إزالة ${c.name}`, { kind: 'text', icon: 'x', onclick: () => remove(c) }));
      })) : h('p', { class: 'muted' }, `لا عملات غير ال${base.name}. أضف من الأسفل.`)),
      active.length < MAX_SHOP_CURRENCIES ? section('أضف عملة',
        h('div', { class: 'chips' },
          ...addable.map((c) => h('button', { class: 'chip', type: 'button', onclick: () => add(c) }, icon('plus', 16), ' ', `${c.name} ${c.symbol}`)),
          h('button', { class: 'chip', type: 'button', onclick: customSheet }, icon('plus', 16), ' عملة أخرى…'))) : null,
    );
  }

  function add(c) {
    const i = list.findIndex((x) => x.code === c.code);
    if (i >= 0) list[i] = { ...list[i], off: false }; else list.push({ code: c.code, symbol: c.symbol, name: c.name, minor: c.minor, off: false });
    paint();
    setTimeout(() => inputs[c.code]?.focus(), 50);
  }

  async function remove(c) {
    const used = (await app.db.products.toArray()).filter((p) => !p.deleted && p.currency === c.code).length;
    if (used) { feedback.error(); toast(`${used} صنف مسعّر بالـ${c.name} — غيّر عملة سعرها أولًا`, { kind: 'error', ms: 5000 }); return; }
    list = list.map((x) => (x.code === c.code ? { ...x, off: true } : x));
    delete inputs[c.code];
    paint();
  }

  function customSheet() {
    const name = input({ maxlength: 24, placeholder: 'مثال: ريال يمني' });
    const symbol = input({ maxlength: 6, placeholder: 'مثال: ر.ي' });
    let minor = 2;
    const minorChips = h('div', { class: 'chips' });
    const paintMinor = () => fill(minorChips, ...[[0, 'بلا كسور'], [2, 'خانتان (0.00)'], [3, 'ثلاث خانات (0.000)']].map(([v, label]) =>
      h('button', { class: `chip ${minor === v ? 'on' : ''}`, type: 'button', onclick: () => { minor = v; paintMinor(); } }, label)));
    paintMinor();
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const c = cleanCurrency({ code: customCode(list) || '', name: name.value, symbol: symbol.value, minor });
        if (!c) { feedback.error(); toast('اكتب اسم العملة ورمزها', { kind: 'error' }); return; }
        if (c.name === base.name || list.some((x) => !x.off && x.name === c.name)) { feedback.error(); toast('هذه العملة موجودة', { kind: 'error' }); return; }
        close();
        add(c);
      },
    }, field('اسم العملة', name), field('رمزها (يظهر بجانب المبلغ)', symbol), h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الكسور'), minorChips),
    button('أضف', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'عملة أخرى' });
    setTimeout(() => name.focus(), 150);
  }

  async function save(e) {
    e.preventDefault();
    const next = {};
    for (const c of list) {
      const inp = inputs[c.code];
      if (c.off || !inp) { next[c.code] = rates[c.code] ?? null; continue; }
      const v = inp.value.trim();
      if (!v) { next[c.code] = null; continue; }
      const r = parseRate(v);
      if (!r) { feedback.error(); toast(`سعر ${c.name} غير صحيح`, { kind: 'error' }); return; }
      next[c.code] = r;
    }
    await app.updateShopSettings({ currencies: list, rates: next, ratesUpdatedAt: new Date().toISOString() });
    feedback.ok();
    toast('حُفظت العملات وأسعار الصرف', { kind: 'ok' });
    history.back();
  }

  paint();
}

export function renderPayments(el) {
  const list = h('div', { class: 'list' });
  const wallets = h('div');
  const kinds = { cash: 'نقدًا', transfer: 'تحويل / محفظة', credit: 'آجل (دين على الزبون)' };
  async function addWallet(name, sort) {
    await app.store.put('payment_methods', { name, kind: 'transfer', fee_bp: 0, active: true, sort });
    feedback.ok();
    toast(`أُضيفت ${name}`, { kind: 'ok' });
    paint();
  }
  async function paint() {
    const methods = (await app.db.payment_methods.orderBy('sort').toArray()).filter((m) => !m.deleted);
    const missing = missingWallets(methods);
    const nextSort = methods.reduce((mx, m) => Math.max(mx, Number(m.sort) || 0), 0) + 1;
    fill(wallets, missing.length ? section('محافظ يمكن إضافتها',
      h('div', { class: 'chips' }, ...missing.map((w, i) =>
        h('button', { class: 'chip', type: 'button', onclick: () => addWallet(w, nextSort + i) }, icon('plus', 16), ' ', w))),
    ) : null);
    fill(list, ...methods.map((m) => row({
      icon: m.kind === 'cash' ? 'cash' : m.kind === 'credit' ? 'user' : 'wallet',
      title: m.name,
      sub: `${kinds[m.kind]}${m.active ? '' : isCardMethod(m) || isPayOnly(m) ? ' — للشراء والدفع فقط، لا تظهر في البيع' : ' — موقوفة'}`,
      tone: m.active ? '' : 'muted',
      onclick: () => edit(m),
    })));
  }
  function edit(m) {
    const isNew = !m;
    m = m || { name: '', kind: 'transfer', fee_bp: 0, active: true, sort: 99 };
    const name = input({ value: m.name, maxlength: 40, placeholder: 'مثال: بنك فلسطين، بال باي، رفلكت' });
    let kind = m.kind;
    let active = m.active;
    const kindChips = h('div', { class: 'chips' });
    const paintKinds = () => fill(kindChips, ...Object.entries(kinds).map(([k, label]) =>
      h('button', { class: `chip ${kind === k ? 'on' : ''}`, type: 'button', onclick: () => { kind = k; paintKinds(); } }, label)));
    paintKinds();
    const sheet = openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (!name.value.trim()) { feedback.error(); toast('اكتب اسم طريقة الدفع', { kind: 'error' }); return; }
        await app.store.put('payment_methods', { ...m, name: name.value.trim(), kind, fee_bp: 0, active });
        feedback.ok();
        close();
        paint();
      },
    },
      field('الاسم', name),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'النوع'), kindChips),
      isNew ? null : switchRow({ title: 'مفعّلة', checked: active, onchange: (v) => { active = v; } }),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ), { title: isNew ? 'طريقة دفع جديدة' : 'تعديل طريقة الدفع' });
    setTimeout(() => (isNew ? name.focus() : null), 200);
    return sheet;
  }
  paint();
  el.append(
    header('طرق الدفع', { back: true }),
    h('div', { class: 'page' },
      list,
      wallets,
      button('أضف طريقة دفع', { kind: 'outline', icon: 'plus', block: true, onclick: () => edit(null) }),
      transferSettings(),
    ),
  );
}

const SYNC_TABLE_NAMES = {
  shops: 'بيانات المحل', branches: 'الفروع', categories: 'التصنيفات', payment_methods: 'طرق الدفع', products: 'الأصناف',
  product_units: 'وحدات الأصناف', product_images: 'صور الأصناف', price_history: 'سجل الأسعار', customers: 'الزبائن', customer_prices: 'أسعار الزبائن الخاصة',
  suppliers: 'الموردون', supplier_orders: 'طلبيات التجار', invoices: 'الفواتير', invoice_lines: 'أصناف الفواتير', payments: 'الدفعات',
  customer_entries: 'حركات ديون الزبائن', supplier_entries: 'حركات حساب الموردين', movements: 'حركات المخزون',
  stock_counts: 'الجرد', cash_sessions: 'الصندوق', expenses: 'المصاريف', audit_log: 'سجل العمليات', messages: 'الرسائل',
  vouchers: 'السندات', cheques: 'الشيكات', orders: 'الطلبيات', quotes: 'عروض الأسعار', installment_plans: 'خطط التقسيط', loyalty_entries: 'نقاط الولاء',
};

/** سبب الرفض بكلام صاحب المحل، من رمز خطأ الخادم. */
export function rejectionHint({ status, code }) {
  if (code === '23514' || code === '22P02' || code === 'PGRST204' || code === '42703') return 'الخادم أقدم من التطبيق: فيها قيمة أو خانة لا يعرفها بعد. شغّل supabase/setup.sql الأحدث على الخادم ثم اضغط «أعد المحاولة».';
  if (code === '42501' || status === '403' || status === '401') return 'الخادم منع هذا الجهاز من الكتابة (الاشتراك أو صلاحية الجهاز في المحل).';
  if (code === '23505') return 'سجل بالرقم نفسه موجود على الخادم (رقم مكرر).';
  if (code === '23503') return 'سجل مرتبط بها غير موجود على الخادم.';
  if (code === '23502') return 'خانة لازمة وصلت فارغة.';
  return 'الخادم رفضها. أرسل السبب المكتوب تحتها للدعم.';
}

export function renderSync(el) {
  const box = h('div');
  const states = {
    disabled: ['cloudOff', 'المزامنة غير مفعّلة في هذه النسخة', 'بياناتك محفوظة على هذا الجوال فقط.'],
    offline: ['cloudOff', 'لا يوجد إنترنت', 'كل شيء محفوظ على الجوال، ويُرفع وحده حين يعود الإنترنت.'],
    syncing: ['refresh', 'جارٍ الرفع…', ''],
    synced: ['cloud', 'بياناتك محفوظة على الخادم', ''],
    idle: ['cloud', 'جاهز', ''],
    local: ['cloud', 'محفوظ على هذا الجهاز', 'يُرفع إلى الخادم وحده مع أول فاتورة بيع. لرفعه الآن اضغط «زامن الآن».'],
    error: ['alert', 'تعذّرت المزامنة', 'سنحاول مجددًا تلقائيًا.'],
  };
  let groups = [];
  let seen = null;
  let last = null;
  function rejectedBox() {
    if (!groups.length) return null;
    const text = groups.map((g) => `${g.remote} × ${g.count}\n${g.error}`).join('\n\n');
    return h('div', { class: 'list' },
      ...groups.map((g) => h('div', { class: 'row' }, h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, `${SYNC_TABLE_NAMES[g.table] || g.table}: ${g.count}`),
        h('span', { class: 'row-sub' }, rejectionHint(g)),
        h('span', { class: 'row-sub', dir: 'ltr', style: 'user-select:text;overflow-wrap:anywhere' }, [g.code, g.message].filter(Boolean).join(' — ') || g.error)))),
      h('div', { class: 'row' }, h('span', { class: 'row-main' },
        button('أعد المحاولة', { kind: 'outline', icon: 'refresh', block: true, onclick: () => app.sync.retryRejected() }),
        button('انسخ السبب للدعم', { kind: 'text', icon: 'clipboard', block: true, onclick: async () => {
          try { await navigator.clipboard.writeText(text); toast('نُسخ سبب الرفض', { kind: 'ok' }); } catch { toast(text, { ms: 8000 }); }
        } }))),
    );
  }
  function paint(s) {
    last = s;
    const dead = s.state === 'error' && s.dead > 0;
    const [ic, title, sub] = dead
      ? ['alert', `الخادم رفض ${s.dead} سجلًا`, 'هي محفوظة على هذا الجوال ولا تضيع، وباقي بياناتك يُرفع كالمعتاد. السبب في الأسفل.']
      : states[s.state] || states.idle;
    // قائمة المرفوض تُقرأ من الجهاز عند تغيّر عددها فقط
    const key = dead ? s.dead : 0;
    if (key !== seen && s.state !== 'syncing') {
      seen = key;
      if (!key) groups = [];
      else app.sync.rejected().then((g) => { groups = g; paint(last); });
    }
    fill(box, card(
      h('div', { class: `sync-card sync-${s.state}` }, icon(ic, 32), h('div', null, h('strong', null, title), sub ? h('p', { class: 'muted' }, sub) : null)),
      h('div', { class: 'list' },
        row({ title: 'بانتظار الرفع', end: num(String(s.pending || 0)) }),
        row({ title: 'آخر مزامنة', end: s.lastSyncAt ? num(new Date(s.lastSyncAt).toLocaleString('en-GB', { hour12: false })) : 'لم تتم بعد' }),
        row({ title: 'حرف هذا الجهاز في أرقام الفواتير', end: num(app.ctx.prefix) }),
      ),
      dead ? rejectedBox() : null,
      s.error && s.state === 'error' && !dead ? h('p', { class: 'muted small', dir: 'auto' }, s.error) : null,
      s.login ? button('ادخل بحساب المحل', { icon: 'user', block: true, onclick: async () => (await import('../account/account.js')).openLogin() }) : null,
      s.state !== 'disabled' ? button('زامن الآن', { kind: 'outline', icon: 'refresh', block: true, onclick: () => app.sync.run({ force: true }) }) : null,
    ));
  }
  el.append(
    header('المزامنة', { back: true }),
    h('div', { class: 'page' }, box,
      h('p', { class: 'muted small' }, 'التطبيق يعمل كاملًا بلا إنترنت. المزامنة تعمل بصمت في الخلفية ولا توقفك عن البيع أبدًا.')),
  );
  app.sync.refreshPending();
  paint(app.sync.status);
  return bus.on('sync', paint);
}

/** حجم الخط: يتغيّر أمامك وأنت تختار. لكل من يستعمل الجهاز، بلا صلاحية الإعدادات. */
export function textSizeSheet() {
  const box = h('div', { class: 'ts-pick', role: 'group', 'aria-label': 'حجم الخط' });
  const paint = () => {
    const now = readPrefs().text || 1;
    fill(box, ...TEXT_SIZES.map((t, i) => h('button', { class: `ts-opt ${now === t.id ? 'on' : ''}`, type: 'button', 'aria-pressed': now === t.id ? 'true' : 'false', onclick: () => {
      savePrefs({ ...readPrefs(), text: t.id }); applyTextSize(t.id); feedback.tap(); paint();
    } }, h('b', { class: `ts-a ts-${i}`, 'aria-hidden': 'true' }, 'أ'), h('span', null, t.label))));
  };
  paint();
  openSheet((close) => h('div', null, box,
    h('div', { class: 'list' }, h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('box', 22)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'هكذا تظهر القوائم'), h('span', { class: 'row-sub' }, 'والتفاصيل الصغيرة تحتها')), h('span', { class: 'row-end' }, money(1250)))),
    h('p', { class: 'muted small' }, 'لهذا الجهاز فقط. الفواتير المطبوعة لا تتغير.'),
    button('تم', { block: true, size: 'lg', icon: 'check', onclick: close })), { title: 'حجم الخط' });
}

export function renderAppearance(el) {
  const prefs = readPrefs();
  // قفل التطبيق بالبصمة: يظهر فقط حيث يدعمه الجهاز (أندرويد وله قفل شاشة)
  const lockBox = h('div');
  function paintLock(s) {
    if (!appLock.enabled && !s.available && !globalThis.Capacitor?.Plugins?.Biometric) { fill(lockBox); return; }
    const sw = switchRow({
      title: 'قفل التطبيق بالبصمة',
      sub: s.available ? (s.biometric ? 'يُطلب عند فتح التطبيق وبعد دقيقة من الخروج منه. البديل: رمز قفل الجوال.' : 'لا بصمة مسجّلة في الجوال: سيُطلب رمز قفل الجوال. سجّل بصمتك من إعدادات الجوال.') : 'فعّل قفل الشاشة (بصمة أو رمز) من إعدادات الجوال أولًا.',
      checked: appLock.enabled,
      onchange: async (v) => {
        const ok = await appLock.setEnabled(v);
        if (ok) { feedback.ok(); toast(v ? 'شُغّل قفل البصمة' : 'أُطفئ قفل البصمة', { kind: 'ok' }); }
        else { feedback.error(); toast(s.available ? 'لم يتم التحقق — لم يتغير شيء' : 'لا قفل شاشة في هذا الجوال', { kind: 'error' }); }
        paintLock(await appLock.support());
      },
    });
    fill(lockBox, section('الحماية', h('div', { class: 'list' }, sw)));
  }
  appLock.support().then(paintLock);
  el.append(
    header('القفل والأصوات وشاشة البيع', { back: true }),
    h('div', { class: 'page' },
      lockBox,
      section('شاشة البيع', h('div', { class: 'list' },
        switchRow({ title: 'افتح التطبيق على شاشة البيع', sub: 'لجهاز الكاشير: يفتح على البيع مباشرة بدل الرئيسية.', checked: prefs.openSale === true, onchange: (v) => { prefs.openSale = v; savePrefs(prefs); feedback.ok(); } }),
        switchRow({ title: 'إظهار الربح أثناء البيع', sub: 'مطفأ: لا يرى الزبون ربحك. الربح يظهر دائمًا في الرئيسية والتقارير.', checked: prefs.saleProfit === true, onchange: (v) => { prefs.saleProfit = v; savePrefs(prefs); } }),
      )),
      // ما يراه زبون واقف أمام الشاشة، أو على شاشة ثانية مقابله
      section('خصوصية الزبائن', h('div', { class: 'list' },
        switchRow({ title: 'أخفِ الأسماء عند اختيار زبون', sub: 'لا يظهر اسم حتى تكتب حرفين منه. الديون لا تظهر هناك في كل الأحوال.', checked: prefs.hideNames !== false, onchange: (v) => { prefs.hideNames = v; savePrefs(prefs); feedback.ok(); } }),
        switchRow({ title: 'أخفِ الديون في صفحة الزبائن', sub: 'نجوم مكان ديون الزبائن حتى تضغط العين أعلى الصفحة.', checked: prefs.hideDebts === true, onchange: (v) => { prefs.hideDebts = v; savePrefs(prefs); feedback.ok(); } }),
      )),
      // وجه المساعد في كل صفحة، والفقاعة التي تخرج منه (features/ask/bubble.js)
      section(COACH_NAME, h('div', { class: 'list' },
        switchRow({ title: 'أظهره في كل صفحة', sub: 'زر صغير عائم تسأله منه دون أن تترك صفحتك. اسحبه إلى المكان الذي يناسبك.', checked: prefs.bubble !== false, onchange: (v) => { prefs.bubble = v; savePrefs(prefs); bus.emit('coach'); } }),
        switchRow({ title: 'يقترح عليّ أحيانًا', sub: 'اقتراح قصير يناسب الصفحة، مرات قليلة في اليوم. لا يظهر وأنت تبيع أو تكتب، ولا بعد أن تنتهي أسئلة اليوم.', checked: prefs.hints !== false, onchange: (v) => { prefs.hints = v; savePrefs(prefs); bus.emit('coach'); } }),
      )),
      section('عند المسح', h('div', { class: 'list' },
        switchRow({ title: 'صوت', checked: prefs.sound, onchange: (v) => { prefs.sound = v; savePrefs(prefs); configureFeedback({ sound: v }); feedback.ok(); } }),
        switchRow({ title: 'اهتزاز', checked: prefs.vibrate, onchange: (v) => { prefs.vibrate = v; savePrefs(prefs); configureFeedback({ vibrate: v }); feedback.ok(); } }),
      )),
    ),
  );
}

export function renderAbout(el) {
  el.append(
    header('عن التطبيق', { back: true }),
    h('div', { class: 'page' },
      card(h('div', { class: 'list' },
        row({ title: 'دفترة كاشير', end: num(app.info.version) }),
        row({ title: 'النسخة', end: app.info.flavor === 'play' ? 'Google Play' : app.info.flavor === 'direct' ? 'تثبيت مباشر' : app.info.flavor === 'desktop' ? 'نسخة الحاسوب' : 'تجريبية' }),
        row({ title: 'رقم البناء', end: num(String(app.info.build)) }),
        checkRow(),
      )),
      card(h('div', { class: 'list' },
        row({ icon: 'lock', title: 'سياسة الخصوصية', onclick: () => window.open('https://makeflow.tech/apps/cashier/privacy.html', '_blank') }),
        row({ icon: 'clipboard', title: 'شروط الاستخدام', onclick: () => window.open('https://makeflow.tech/apps/cashier/terms.html', '_blank') }),
      )),
      makeflowMark(),
    ),
  );
}

/** شعار الشركة (في «عن التطبيق» و«المزيد»). */
export function makeflowMark(text = 'أحد منتجات') {
  return h('div', { class: 'made-by made-by-logo' }, h('span', null, text), h('img', { src: 'icons/makeflow.png', alt: 'MakeFlow', width: '150', height: '44' }));
}

// ---------- تفضيلات هذا الجهاز (ليست بيانات المحل، لا تُزامن) ----------
const PREFS_KEY = 'cashier-prefs';
export function readPrefs() {
  // جهاز الكاشير (برنامج الحاسوب) شاشته أمام الزبائن: ديونهم مخفية في صفحة الزبائن ما لم يُطفئها صاحب المحل
  const base = { theme: 'auto', sound: true, vibrate: true, hideNames: true, hideDebts: isDesktop() };
  try { return { ...base, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch { return base; }
}
export function savePrefs(p) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* وضع خاص */ }
}
/** التطبيق فاتح دائمًا (لا وضع ليلي). */
export function applyTheme() {}
