// الرئيسية: مبيعات اليوم وربحه، عدد الفواتير، النقد في الدرج، وأهم التنبيهات.
import { h, num, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { money, secretMoney, section, row, syncBadge, emptyState, helpButton } from '../../ui/components.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { todaySummary } from '../../core/queries.js';
import { navigate } from '../../core/router.js';
import { openFeedback } from '../help/feedback.js';
import { licenseBanner } from '../subscribe/subscribe.js';
import { accountBanner, maybeNudgeAccount } from '../account/account.js';
import { reminderBanner } from '../customers/remind.js';
import { backupBanner } from '../tools/export.js';
import { userChip } from '../staff/staff.js';
import { dailyReportBanner } from '../reports/daily.js';
import { notifyBanner } from '../reports/notify.js';
import { askBar, canAsk } from '../ask/ask.js';
import { shootInvoice } from '../inventory/read-invoice.js';
import { updateBanner } from '../settings/update.js';
import { raffBanner } from '../raff/raff.js';
import { localDay } from '../../domain/offers.js';
import { agendaFor } from '../../domain/agenda.js';
import { rateText } from '../../domain/commission.js';
import { shouldShowInstallHint, dismissInstallHint, isIos } from '../../core/pwa.js';

export function renderHome(el) {
  assistantMemo = null; // كل فتح للرئيسية بأرقام جديدة؛ إعادة الرسم بعد كل بيع تستعمل المحفوظ
  const kpis = h('div', { class: 'kpis' });
  const alerts = h('div');
  const stats = h('div', { class: 'stats' });
  const goalBox = h('div');
  const today = new Date();
  const dateText = today.toLocaleDateString('ar-PS-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });

  const guide = h('div');
  const dailyBox = h('div', null, dailyReportBanner());
  const chatBox = h('div');
  const updateBox = updateBanner();
  const hour = today.getHours();
  const greet = hour < 12 ? 'صباح الخير' : hour < 17 ? 'نهارك سعيد' : 'مساء الخير';

  el.append(
    h('div', { class: 'home-top' },
      h('div', { class: 'home-head' },
        h('div', { class: 'topbar-title' }, h('div', { class: 'home-greet' }, `${greet} 👋`), h('h1', null, app.shop?.name || 'محلي'), h('div', { class: 'home-date' }, dateText)),
        h('div', { class: 'home-badges' }, userChip(), syncBadge(), helpButton({ dark: true }))),
      kpis),
    h('div', { class: 'page home-page' },
      // المساعد أول ما يُرى تحت الأرقام: زر «تكلّم» يفتح الميكروفون مباشرة
      canAsk() ? askBar() : null,
      updateBox,
      installBanner(),
      updateBox,
      licenseBanner(),
      chatBox,
      raffBanner(),
      reminderBanner(),
      dailyBox,
      accountBanner(),
      stats,
      goalBox,
      h('div', { class: 'quick' },
        app.can('sell') ? quick('scan', 'بيع جديد', () => navigate('/sale'), 'brand') : null,
        app.can('purchases') ? quick('truck', 'شراء بضاعة', () => navigate('/inventory/purchase')) : null,
        app.can('purchases') ? quick('box', 'المخزون', () => navigate('/inventory')) : null,
        quick('users', 'الديون: لك وعليك', () => navigate('/customers')),
      ),
      // فاتورة التاجر بالكاميرا بدل كتابة أصنافها واحدًا واحدًا
      app.can('purchases') ? h('button', { class: 'wallet-btn', type: 'button', onclick: () => shootInvoice() },
        icon('camera', 26), h('span', { class: 'row-main' }, h('strong', null, 'صوّر فاتورة التاجر'), h('span', null, 'تُقرأ أصنافها وكمياتها وأسعارها، تراجعها ثم تدخل المخزون')), icon('chevron', 20)) : null,
      // استلام أي مبلغ من أي مشترٍ بالمحفظة (غير مرتبط بزبون). بلا رقم محفظة: الشاشة تقود إلى الإعدادات
      app.can('sell') ? h('button', { class: 'wallet-btn', type: 'button', onclick: () => navigate('/wallet') },
        icon('wallet', 26), h('span', { class: 'row-main' }, h('strong', null, 'استلام بالمحفظة (QR)'), h('span', null, 'جوال باي وبال باي: الزبون يمسح الرمز ويحوّل')), icon('chevron', 20)) : null,
      // بعد أزرار العمل اليومي حتى لا تدفعها خارج الشاشة
      notifyBanner(),
      backupBanner(),
      guide,
      section('تنبيهات', alerts),
      h('button', { class: 'beta-banner', type: 'button', onclick: () => openFeedback('note') },
        icon('chat', 26), h('span', { class: 'row-main' }, h('strong', null, app.config.release ? 'رأيك يهمنا' : 'نسخة تجريبية — رأيك يهمنا'), h('span', null, 'بلّغ عن مشكلة أو اطلب ميزة بضغطة')), icon('chevron', 20)),
    ),
  );

  maybeNudgeAccount();

  // الموظف الذي له عمولة أو هدف مبيعات يرى مبيعاته هذا الشهر وأين وصل (لا يرى غيره)
  async function paintGoal() {
    const g = await app.payroll.mine().catch(() => null);
    fill(goalBox, g ? h('div', { class: 'guide goal-card' },
      h('div', { class: 'guide-head' }, icon('chart', 24), h('strong', null, g.target ? 'هدفك هذا الشهر' : 'مبيعاتك هذا الشهر'), g.target ? h('span', { class: 'guide-count num' }, `${g.pct}%`) : null),
      g.target ? h('div', { class: 'guide-bar' }, h('span', { style: { width: `${Math.min(100, g.pct)}%` } })) : null,
      h('div', { class: 'rc-kv' }, h('span', null, `بعت (${g.count} فاتورة)`), money(g.net)),
      g.target ? h('div', { class: 'rc-kv' }, h('span', null, g.reached ? (g.bonus ? 'بلغت الهدف ✓ — مكافأتك' : 'بلغت الهدف ✓') : 'باقٍ لتبلغ الهدف'), g.reached ? (g.bonus ? money(g.bonus) : null) : money(g.toTarget)) : null,
      g.rate ? h('div', { class: 'rc-kv' }, h('span', null, `عمولتك حتى الآن (${rateText(g.rate)})`), money(g.commission)) : null) : null);
  }

  // «ابدأ من هنا»: ثلاث خطوات للمحل الجديد، تختفي حين تكتمل أو يخفيها صاحب المحل
  async function paintGuide() {
    if (await app.meta.get('guideDismissed')) { fill(guide); return; }
    const [products, sales, customers] = await Promise.all([app.db.products.count(), app.db.invoices.where('type').equals('sale').count(), app.db.customers.count()]);
    const steps = [
      { done: products > 0, title: 'أضف أصنافك', sub: 'اختر من الأصناف الجاهزة، أو امسح الباركود', go: '/products' },
      { done: sales > 0, title: 'بِع أول فاتورة', sub: 'من الزر الأخضر «بيع»', go: '/sale' },
      { done: customers > 0, title: 'أضف زبائنك', sub: 'اسم الزبون ورقمه وما عليه', go: '/customers' },
    ];
    const doneCount = steps.filter((x) => x.done).length;
    if (doneCount === steps.length) { fill(guide); return; }
    const next = steps.findIndex((x) => !x.done);
    fill(guide, h('div', { class: 'guide' },
      h('div', { class: 'guide-head' }, icon('rocket', 24), h('strong', null, 'ابدأ من هنا'), h('span', { class: 'guide-count num' }, `${doneCount}/3`),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إخفاء', onclick: async () => { await app.meta.set('guideDismissed', true); fill(guide); } }, icon('x', 18))),
      h('div', { class: 'guide-bar' }, h('span', { style: { width: `${Math.round((doneCount / 3) * 100)}%` } })),
      ...steps.map((st, i) => h('button', { class: `guide-step ${st.done ? 'done' : ''} ${i === next ? 'next' : ''}`, type: 'button', onclick: () => navigate(st.go) },
        h('span', { class: 'guide-dot' }, st.done ? icon('check', 18) : h('span', { class: 'num' }, String(i + 1))),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, st.title), h('span', { class: 'row-sub' }, st.sub)),
        st.done ? null : icon('chevron', 20))),
      !products && app.can('products') ? h('button', { class: 'guide-step guide-migrate', type: 'button', onclick: () => navigate('/products/starter') },
        h('span', { class: 'guide-dot' }, icon('sparkles', 18)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'أصناف جاهزة'), h('span', { class: 'row-sub' }, 'فواكه، خضار، بقالة، سوبرماركت، عطارة… بضغطة')),
        icon('chevron', 20)) : null,
      // صاحب محل قادم من برنامج آخر: لا يكتب أصنافه وديونه من جديد
      !customers && app.can('credit') ? h('button', { class: 'guide-step guide-migrate', type: 'button', onclick: () => navigate('/tools/daftara') },
        h('span', { class: 'guide-dot' }, icon('swap', 18)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'عندك تطبيق دفترة؟'), h('span', { class: 'row-sub' }, 'انقل زبائنك وديونهم وتجّارك بملف واحد')),
        icon('chevron', 20)) : null,
      !app.staff || app.user?.owner ? h('button', { class: 'guide-step guide-migrate', type: 'button', onclick: () => navigate('/tools/migrate') },
        h('span', { class: 'guide-dot' }, icon('swap', 18)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'بياناتك على الأصيل الذهبي؟'), h('span', { class: 'row-sub' }, 'انقل أصنافك وزبائنك ومورّديك من ملف Excel')),
        icon('chevron', 20)) : null));
  }

  async function paint() {
    const s = await todaySummary(app.db);
    // مجموع ما لك عند الزبائن: لصاحب المحل ومن أعطاه صلاحية «يرى مجموع الديون»
    const debts = app.can('see_debts') ? await app.customers.totals() : null;
    const owed = app.can('purchases') ? await app.inventory.supplierTotals() : null;
    // صندوق لكل موظف: من له الصندوق يرى مجموع الأدراج، والبائع يفتح صندوقه دون أن يرى المتوقع
    const blind = !!app.ctx.drawer && !app.can('cash');
    const drawer = blind ? null : await app.cash.overview();
    const showProfit = app.can('see_profit');
    fill(kpis,
      h('button', { class: 'hero-main', type: 'button', onclick: () => navigate('/reports') },
        h('span', { class: 'hero-label' }, 'مبيعات اليوم'), h('span', { class: 'hero-value' }, money(s.salesTotal))),
      h('div', { class: 'hero-row' },
        showProfit ? h('button', { class: 'hero-pill', type: 'button', onclick: () => navigate('/reports') }, h('span', { class: 'hero-mini-label' }, 'الربح'), money(s.profit, undefined, s.profit < 0 ? 'neg' : '')) : null,
        h('button', { class: 'hero-pill', type: 'button', onclick: () => navigate('/invoices?range=today') }, h('span', { class: 'hero-mini-label' }, 'الفواتير'), num(String(s.invoiceCount))),
        h('button', { class: 'hero-pill', type: 'button', onclick: () => navigate('/reports') }, h('span', { class: 'hero-mini-label' }, 'التقارير'), icon('chart', 22))),
    );
    fill(stats,
      h('button', { class: 'stat stat-tap', type: 'button', onclick: () => navigate('/cash') }, h('div', { class: 'stat-label' }, icon('cash', 18), blind ? 'صندوقي' : drawer.drawers.length > 1 ? 'النقد في الأدراج' : 'النقد في الدرج'), h('div', { class: 'stat-value' }, blind ? 'عُدّه وأغلقه' : money(drawer.total))),
      debts ? h('button', { class: 'stat stat-tap', type: 'button', onclick: () => navigate('/customers') }, h('div', { class: 'stat-label' }, icon('users', 18), 'لك عند الزبائن'), h('div', { class: 'stat-value' }, secretMoney(debts.total))) : null,
      // ما عليك للتجار: ظاهر دائمًا في الرئيسية بجانب ما لك (كان مدفونًا في «المزيد»)
      owed ? h('button', { class: 'stat stat-tap', type: 'button', onclick: () => navigate('/suppliers') }, h('div', { class: 'stat-label' }, icon('truck', 18), 'عليك للتجار'), h('div', { class: 'stat-value' }, money(owed.total))) : null,
    );
    paintGuide();
    const a = await app.inventory.alerts({ expiry: app.feature('expiry') });
    // ما ينتظرك (domain/agenda.js): الأقساط والطلبيات والشيكات والرواتب ودفعات التجار، ثم المخزون.
    // المساعد (ما يخلص قريبًا حسب سرعة البيع) من الذاكرة حتى لا يُحسب بعد كل بيع.
    const src = await app.agenda.sources({ stock: false });
    src.soon = app.can('purchases') ? (await assistantCached()).soon : [];
    src.alerts = a;
    const items = agendaFor(src, localDay(), { currency: app.shop?.base_currency || 'ILS', perGroup: 3 })
      .map((x) => row({ icon: x.icon, title: x.title, sub: x.sub, tone: x.tone, onclick: x.route ? () => navigate(x.route) : undefined }));
    fill(alerts, items.length
      ? h('div', null, h('div', { class: 'list' }, ...items), h('button', { class: 'btn btn-text', type: 'button', onclick: () => navigate('/inventory?tab=alerts') }, 'كل التنبيهات وطلب البضاعة'))
      : emptyState('check', 'لا تنبيهات الآن', 'ننبهك هنا حين ينخفض مخزون صنف أو يقترب انتهاؤه.'));
  }

  // تعميم جديد أو رسائل غير مقروءة: لافتة في أعلى الرئيسية
  async function paintChat() {
    const u = await app.chat.unread();
    fill(chatBox, u.latest ? h('button', { class: 'beta-banner chat-banner', type: 'button', onclick: () => navigate('/chat?tab=ann') },
      icon('megaphone', 26), h('span', { class: 'row-main' }, h('strong', null, `تعميم جديد من ${u.latest.from_name || 'صاحب المحل'}`), h('span', null, u.latest.body.replace(/\s+/g, ' ').slice(0, 70))), icon('chevron', 20))
      : u.chats ? h('button', { class: 'beta-banner chat-banner', type: 'button', onclick: () => navigate('/chat') },
        icon('chat', 26), h('span', { class: 'row-main' }, h('strong', null, u.chats === 1 ? 'رسالة جديدة في المحادثة' : `${u.chats} رسائل جديدة في المحادثة`), h('span', null, 'اضغط لقراءتها والرد')), icon('chevron', 20)) : null);
  }

  paint();
  paintGoal();
  paintChat();
  const offChat = bus.on('chat', paintChat);
  const off = bus.on('data', (e) => {
    if (e.tables.includes('invoices') || e.tables.includes('expenses')) paintGoal();
    if (e.tables.some((t) => ['invoices', 'payments', 'cash_sessions', 'movements', 'products', 'customer_entries', 'customers', 'supplier_entries', 'suppliers', 'expenses'].includes(t))) paint();
    if (e.tables.includes('messages')) paintChat();
  });
  const offShop = bus.on('shop', paint);
  const offDaily = bus.on('dailyReport', () => fill(dailyBox, dailyReportBanner()));
  return () => { off(); offChat(); offShop(); offDaily(); if (updateBox.cleanup) updateBox.cleanup(); };
}

// الرئيسية تُرسم من جديد بعد كل بيع: حساب «يخلص قريبًا» (حركات 30 يومًا) يكفي مرة في الدقيقة وهي مفتوحة
let assistantMemo = null;
function assistantCached() {
  if (!assistantMemo || Date.now() - assistantMemo.at > 60000) assistantMemo = { at: Date.now(), p: app.inventory.assistant() };
  return assistantMemo.p;
}

function quick(ic, label, onclick, tone = '') {
  return h('button', { class: `quick-btn ${tone ? `quick-${tone}` : ''}`.trim(), type: 'button', onclick }, icon(ic, 26), h('span', null, label));
}

// نسخة الويب في المتصفح: كيف تضعها على الشاشة الرئيسية فتفتح كتطبيق وتعمل بلا إنترنت
function installBanner() {
  if (!shouldShowInstallHint()) return null;
  const how = isIos()
    ? 'اضغط زر المشاركة ⬆︎ في سفاري ثم «إضافة إلى الشاشة الرئيسية».'
    : 'من قائمة المتصفح ⋮ اختر «إضافة إلى الشاشة الرئيسية» أو «تثبيت التطبيق».';
  const el = h('div', { class: 'beta-banner install-banner' },
    icon('phone', 26),
    h('span', { class: 'row-main' }, h('strong', null, 'ضع دفترة كاشير على شاشة جوالك'), h('span', null, how)),
    h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'إخفاء', onclick: () => { dismissInstallHint(); el.remove(); } }, icon('x', 18)));
  return el;
}
