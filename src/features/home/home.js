// الرئيسية بترتيب ما يحتاجه صاحب المحل: أرقام اليوم وأسبوعه، البحث والمساعد، اختصاراته، ما له وما عليه، ثم اللافتات والتنبيهات.
import { h, num, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { money, secretMoney, section, row, syncBadge, emptyState, helpButton } from '../../ui/components.js';
import { rollNumber } from '../../ui/motion.js';
import { startTour } from '../help/tour.js';
import { feedback } from '../../ui/feedback.js';
import { approvalBanner } from '../staff/remote.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { todaySummary, weekPulse } from '../../core/queries.js';
import { costBook } from '../../domain/costing.js';
import { uncostedRow } from '../reports/uncosted.js';
import { auditorBanner } from '../auditor/auditor.js';
import { navigate } from '../../core/router.js';
import { openFeedback } from '../help/feedback.js';
import { licenseBanner } from '../subscribe/subscribe.js';
import { accountBanner, maybeNudgeAccount } from '../account/account.js';
import { reminderBanner } from '../customers/remind.js';
import { backupBanner } from '../tools/export.js';
import { userChip } from '../staff/staff.js';
import { dailyReportBanner } from '../reports/daily.js';
import { notifyBanner } from '../reports/notify.js';
import { askCard, canAsk } from '../ask/ask.js';
import { searchPill } from '../search/search.js';
import { actionCtx, runAction } from '../actions.js';
import { readPrefs } from '../settings/settings.js';
import { editPins } from './pins.js';
import { canSwitch, switchSheet } from '../account/shops.js';
import { clockBanner } from '../settings/clock.js';
import { updateBanner } from '../settings/update.js';
import { raffBanner } from '../raff/raff.js';
import { localDay, AR_DATE } from '../../domain/offers.js';
import { agendaFor } from '../../domain/agenda.js';
import { rateText } from '../../domain/commission.js';
import { periodRange } from '../../domain/reports.js';
import { pinnedActions } from '../../domain/actions.js';
import { pulseLine } from '../../domain/pulse.js';
import { formatMoney } from '../../domain/currency.js';
import { shouldShowInstallHint, dismissInstallHint, isIos } from '../../core/pwa.js';

export function renderHome(el) {
  assistantMemo = null; // كل فتح للرئيسية بأرقام جديدة؛ إعادة الرسم بعد كل بيع تستعمل المحفوظ
  const kpis = h('div', { class: 'kpis' });
  const alerts = h('div');
  const stats = h('div', { class: 'stats' });
  const goalBox = h('div');
  const repBox = h('div');
  const today = new Date();
  // ca-gregory: بعض الأجهزة تعرض التاريخ العربي هجريًا إن لم يُطلب الميلادي صراحة
  const dateText = today.toLocaleDateString(AR_DATE, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  const guide = h('div');
  const dailyBox = h('div', null, dailyReportBanner());
  const auditBox = h('div'); // المدقق المالي: يظهر حين يجد جديدًا، أو مرة كل أسبوع
  const chatBox = h('div');
  const okBox = h('div'); // طلبات تنتظر موافقتي
  const updateBox = updateBanner();
  const clockBox = clockBanner();
  const lic = app.license.state;
  const urgent = lic.readOnly || lic.status === 'grace' || lic.daysLeft <= 3;
  const hour = today.getHours();
  const greet = hour < 12 ? 'صباح الخير' : hour < 17 ? 'نهارك سعيد' : 'مساء الخير';

  // الاختصارات: ما اختاره المستخدم لهذا الجهاز، وإلا الأنسب لصلاحياته
  const quickBox = h('div', { class: 'quick quick-pins' });
  const paintPins = () => fill(quickBox, ...pinnedActions(readPrefs().pins, actionCtx()).map((a) => h('button', {
    class: `quick-btn q-${a.tone}`, type: 'button', onclick: () => { feedback.tap(); runAction(a); },
  }, icon(a.icon, 26), h('span', null, a.label))));
  paintPins();

  const talk = canAsk() ? askCard() : null;
  // بطاقة المحاسب ظاهرة على الشاشة: لا داعي للوجه العائم نفسه فوق الاختصارات (على الجوال)
  const near = talk && typeof IntersectionObserver === 'function' ? new IntersectionObserver((list) => document.body.classList.toggle('talk-near', list[list.length - 1].isIntersecting)) : null;

  el.append(
    h('div', { class: 'home-top' }, h('div', { class: 'home-waves', 'aria-hidden': 'true' }, h('i'), h('i')),
      h('div', { class: 'home-head' },
        h('div', { class: 'topbar-title' }, h('div', { class: 'home-greet' }, greet), h('h1', null, canSwitch() ? h('button', { class: 'home-switch', type: 'button', 'aria-label': 'انتقل إلى محل آخر', onclick: switchSheet }, h('span', null, app.shop?.name || 'محلي'), icon('swap', 18)) : app.shop?.name || 'محلي'), h('div', { class: 'home-date' }, dateText)),
        h('div', { class: 'home-badges' }, userChip(), syncBadge(), helpButton({ dark: true, compact: true }))),
      kpis),
    h('div', { class: 'page home-page' },
      h('div', { class: 'omni' }, searchPill()),
      updateBox, // قبل أي شيء آخر: يراه العميل بلا تمرير
      clockBox, // ساعة غلط: أرقام اليوم فوقها لا تطابق بقية الأجهزة
      talk,
      // لا يُؤخَّر: توقف الاشتراك، ورسالة أو تعميم من أهل المحل، وطلب جديد من المتجر
      urgent ? licenseBanner() : null,
      okBox, chatBox,
      raffBanner(),
      guide, // محل جديد: خطواته الثلاث قبل كل شيء، وتختفي حين تكتمل
      h('div', { class: 'home-sec' }, h('h2', { class: 'section-title' }, 'اختصاراتك'),
        h('button', { class: 'sec-link', type: 'button', onclick: () => editPins(paintPins) }, icon('edit', 16), 'غيّرها')),
      quickBox,
      h('div', { class: 'home-cols' },
        h('div', { class: 'home-col' },
          stats,
          repBox,
          goalBox,
          h('div', { class: 'home-news' },
            installBanner(),
            urgent ? null : licenseBanner(),
            reminderBanner(),
            dailyBox,
            auditBox,
            accountBanner(),
            notifyBanner(),
            backupBanner())),
        h('div', { class: 'home-col' },
          section('تنبيهات', alerts),
          h('button', { class: 'beta-banner', type: 'button', onclick: () => openFeedback('note') },
            icon('chat', 26), h('span', { class: 'row-main' }, h('strong', null, app.config.release ? 'رأيك يهمنا' : 'نسخة تجريبية — رأيك يهمنا'), h('span', null, 'بلّغ عن مشكلة أو اطلب ميزة بضغطة')), icon('chevron', 20))))),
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

  // المندوب: كم نقدًا معه من بيع اليوم، وما بقي في سيارته
  async function paintRep() {
    const m = app.user && !app.user.owner && (app.place || app.user.role === 'rep') ? app.user : null;
    if (!m) { fill(repBox); return; }
    const { from, to } = periodRange('today');
    const d = (await app.reps.days([m], { from, to })).get(m.id);
    fill(repBox, h('button', { class: 'guide goal-card rep-card', type: 'button', onclick: () => navigate('/reps') },
      h('div', { class: 'guide-head' }, icon('truck', 24), h('strong', null, 'يومي وسيارتي'), icon('chevron', 20)),
      h('div', { class: 'rc-kv' }, h('span', null, 'نقدًا معك من بيع اليوم'), money(d.handover)),
      app.place ? h('div', { class: 'rc-kv' }, h('span', null, `في ${app.place.name}`), h('span', null, `${d.left} صنف`)) : null));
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
      h('button', { class: 'guide-step guide-migrate', type: 'button', onclick: startTour },
        h('span', { class: 'guide-dot' }, icon('eye', 18)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'جولة سريعة في التطبيق'), h('span', { class: 'row-sub' }, 'أهم ما فيه في أقل من دقيقة')),
        icon('chevron', 20)),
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
    const s = await todaySummary(app.db, costBook(app.shop?.settings));
    // مجموع ما لك عند الزبائن: لصاحب المحل ومن أعطاه صلاحية «يرى مجموع الديون»
    const debts = app.can('see_debts') ? await app.customers.totals() : null;
    const owed = app.can('purchases') ? await app.inventory.supplierTotals() : null;
    // صندوق لكل موظف: من له الصندوق يرى مجموع الأدراج، والبائع يفتح صندوقه دون أن يرى المتوقع
    const blind = !!app.ctx.drawer && !app.can('cash');
    const drawer = blind ? null : await app.cash.overview();
    const showProfit = app.can('see_profit');
    const pulse = app.can('reports') ? await weekPulse(app.db) : null;
    const line = pulseLine(pulse, s.salesTotal);
    fill(kpis,
      h('button', { class: 'hero-main', type: 'button', onclick: () => navigate('/reports') },
        h('span', { class: 'hero-label' }, 'مبيعات اليوم'), h('span', { class: 'hero-value' }, money(s.salesTotal)),
        line ? h('span', { class: `hero-pulse ${line.tone}` }, line.tone === 'best' ? null : h('span', { 'aria-hidden': 'true' }, line.tone === 'up' ? '▲' : '▼'), line.text) : null),
      pulse && pulse.days.some((d) => !d.today && d.total > 0) ? weekBars(pulse.days) : null,
      h('div', { class: 'hero-row' },
        showProfit ? h('button', { class: 'hero-pill', type: 'button', onclick: () => navigate('/reports') }, h('span', { class: 'hero-mini-label' }, 'الربح'), money(s.profit, undefined, s.profit < 0 ? 'neg' : '')) : null,
        h('button', { class: 'hero-pill', type: 'button', onclick: () => navigate('/invoices?range=today') }, h('span', { class: 'hero-mini-label' }, 'الفواتير'), num(String(s.invoiceCount))),
        app.can('drawer') ? h('button', { class: 'hero-pill', type: 'button', onclick: () => navigate('/cash') }, h('span', { class: 'hero-mini-label' }, blind ? 'صندوقي' : drawer.drawers.length > 1 ? 'في الأدراج' : 'في الدرج'), blind ? 'عُدّه' : money(drawer.total)) : null),
    );
    // بعت فاتورة ورجعت: الرقم يصعد من حيث كان إلى حيث صار
    const value = kpis.querySelector('.hero-value .num');
    if (value) rollNumber(value, lastTotal && lastTotal.day === localDay() ? lastTotal.v : s.salesTotal, s.salesTotal, (v) => formatMoney(v, app.shop?.base_currency || 'ILS'));
    lastTotal = { day: localDay(), v: s.salesTotal };
    fill(stats,
      debts ? h('button', { class: 'stat stat-tap stat-in', type: 'button', onclick: () => navigate('/customers') }, h('div', { class: 'stat-label' }, icon('users', 18), 'لك عند الزبائن'), h('div', { class: 'stat-value' }, secretMoney(debts.total))) : null,
      // ما عليك للتجار: ظاهر دائمًا في الرئيسية بجانب ما لك (كان مدفونًا في «المزيد»)
      owed ? h('button', { class: 'stat stat-tap stat-out', type: 'button', onclick: () => navigate('/suppliers') }, h('div', { class: 'stat-label' }, icon('truck', 18), 'عليك للتجار'), h('div', { class: 'stat-value' }, money(owed.total))) : null,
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
    if (showProfit && app.can('reports') && s.uncosted > 0) items.unshift(uncostedRow(s.uncosted, '/reports/costs?period=today'));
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
  paintRep();
  paintChat();
  const paintOk = async () => fill(okBox, approvalBanner(await app.approvals.pending()));
  paintOk();
  const offOk = bus.on('approvals', paintOk);
  const offChat = bus.on('chat', paintChat);
  const off = bus.on('data', (e) => {
    if (e.tables.includes('invoices') || e.tables.includes('expenses')) paintGoal();
    if (['invoices', 'payments', 'movements', 'branches'].some((t) => e.tables.includes(t))) paintRep();
    if (e.tables.some((t) => ['invoices', 'payments', 'cash_sessions', 'movements', 'products', 'customer_entries', 'customers', 'supplier_entries', 'suppliers', 'expenses'].includes(t))) paint();
    if (e.tables.includes('messages')) { paintChat(); paintOk(); }
  });
  const offShop = bus.on('shop', paint);
  const offDaily = bus.on('dailyReport', () => fill(dailyBox, dailyReportBanner()));
  if (near) near.observe(talk);
  // الفحص مرة كل يوم، بعد أن ترتسم الرئيسية وفي لحظة فراغ: محل كبير على جوال ضعيف يحتاج ثوانيَ لقراءة 90 يومًا
  let left = false;
  const showAudit = async () => { if (left) return; const b = await auditorBanner(); if (!left) fill(auditBox, b); };
  const auditTimer = setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(showAudit, { timeout: 5000 }) : showAudit()), 1500);
  return () => { left = true; clearTimeout(auditTimer); if (near) near.disconnect(); document.body.classList.remove('talk-near'); off(); offChat(); offOk(); offShop(); offDaily(); if (updateBox.cleanup) updateBox.cleanup(); clockBox.cleanup(); };
}

// الرئيسية تُرسم من جديد بعد كل بيع: حساب «يخلص قريبًا» (حركات 30 يومًا) يكفي مرة في الدقيقة وهي مفتوحة
let assistantMemo = null;
let lastTotal = null; // آخر مبيعات عُرضت { day, v }
function assistantCached() {
  if (!assistantMemo || Date.now() - assistantMemo.at > 60000) assistantMemo = { at: Date.now(), p: app.inventory.assistant() };
  return assistantMemo.p;
}

/** أعمدة آخر سبعة أيام: اليوم بلون كامل، والضغط على يوم يعرض مبيعاته، والضغط ثانية يفتح تقريره. */
function weekBars(days) {
  const max = Math.max(1, ...days.map((d) => d.total));
  const cur = app.shop?.base_currency || 'ILS';
  const tip = h('div', { class: 'wk-tip', 'aria-live': 'polite' }, 'آخر 7 أيام');
  let picked = null;
  const bars = days.map((d) => h('button', { class: `wk-day ${d.today ? 'today' : ''}`, type: 'button', 'aria-label': `${d.name}: ${formatMoney(d.total, cur)}`, onclick: (e) => {
    if (picked === d.day) { navigate(`/reports/daily?day=${d.day}`); return; }
    picked = d.day;
    for (const b of bars) b.classList.toggle('on', b === e.currentTarget);
    fill(tip, d.today ? 'اليوم ' : `${d.name} `, h('b', null, money(d.total)), h('span', { class: 'wk-more' }, ' · اضغط ثانية لتقريره'));
  } }, h('span', { class: 'wk-track' }, h('i', { style: { height: `${d.total ? Math.max(8, Math.round((d.total / max) * 100)) : 0}%` } })), h('span', { class: 'wk-name' }, d.today ? 'اليوم' : d.name.replace('ال', ''))));
  return h('div', { class: 'wk', role: 'group', 'aria-label': 'مبيعات آخر سبعة أيام' }, tip, h('div', { class: 'wk-bars' }, ...bars));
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
