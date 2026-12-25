// «المزيد»: كل أقسام التطبيق في مربعات كبيرة ملوّنة — الوصول لأي شيء بضغطة.
import { startTour } from '../help/tour.js';
import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, syncBadge } from '../../ui/components.js';
import { SHOP_TYPES } from '../../domain/features.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { openFeedback } from '../help/feedback.js';
import { makeflowMark, textSizeSheet } from '../settings/settings.js';
import { lockNow } from '../staff/staff.js';
import { shootInvoice } from '../inventory/read-invoice.js';
import { updateBanner } from '../settings/update.js';
import { searchPill } from '../search/search.js';
import { COACH_NAME } from '../../domain/coach.js';

export function renderMore(el) {
  const can = (p) => app.can(p);
  const updateBox = updateBanner({ always: true });
  const tile = (ic, label, tone, onclick, show = true) => !show ? null : h('button', { class: `hub-tile hub-${tone}`, type: 'button', onclick }, h('span', { class: 'hub-ic' }, icon(ic, 28)), h('span', { class: 'hub-label' }, label));
  // قسم بعنوانه، ويختفي العنوان إن لم يبقَ تحته شيء لصلاحيات هذا المستخدم
  const group = (title, ...tiles) => (tiles.some(Boolean) ? [h('h2', { class: 'section-title' }, title), h('div', { class: 'hub' }, ...tiles)] : []);
  const isOwner = !app.staff || !!app.user?.owner;
  // المحادثة: شارة بعدد الرسائل والتعميمات غير المقروءة
  const chatTile = tile('chat', 'المحادثة والتعميمات', 'pink', () => navigate('/chat'));
  app.chat.unread().then((u) => { const n = u.chats + u.announcements; if (n) chatTile.append(h('span', { class: 'badge' }, String(n))); });
  const go = (p) => () => navigate(p);
  // متجر رفّ: المربوط يفتح الطلبات لمن يبيع، والإعداد لمن له الإعدادات؛ والشارة بعدد الطلبات الجديدة
  const raffTile = tile('store', 'متجر رفّ', 'teal', go(app.raff.linked && !can('settings') ? '/raff/orders' : '/raff'), app.raff.ready && (can('settings') || (app.raff.linked && can('sell'))));
  if (raffTile && app.raff.linked && app.raff.status.newOrders) raffTile.append(h('span', { class: 'badge' }, String(app.raff.status.newOrders)));
  // دفتر الطلبيات: الشارة بعدد الجاهزة للتسليم
  const ordersTile = tile('clipboard', 'دفتر الطلبيات', 'teal', go('/orders'), app.feature('orders'));
  if (ordersTile) app.orders.list().then((list) => { const n = list.filter((o) => o.status === 'ready').length; if (n) ordersTile.append(h('span', { class: 'badge' }, String(n))); });
  const quotesTile = tile('receipt', 'عروض الأسعار', 'blue', go('/quotes'), app.feature('quotes') && can('sell'));
  const plansTile = tile('calendar', 'التقسيط', 'pink', go('/installments'), app.feature('installments') && can('see_debts'));
  if (plansTile) app.installments.list().then((rows) => { const n = rows.filter((r) => r.progress.status === 'active' && r.progress.lateCount).length; if (n) plansTile.append(h('span', { class: 'badge' }, String(n))); });
  const shopCard = h('button', { class: 'shop-card', type: 'button', onclick: go('/settings/shop') },
    h('span', { class: 'shop-logo' }, (app.shop?.name || '؟').trim().charAt(0)),
    h('span', { class: 'row-main' }, h('span', { class: 'shop-name' }, app.shop?.name || ''), h('span', { class: 'shop-sub' }, SHOP_TYPES[app.shop?.shop_type]?.name || '')),
    icon('edit', 20));
  app.media.logoUrl().then((u) => { if (u) { const s = shopCard.querySelector('.shop-logo'); s.textContent = ''; s.style.backgroundImage = `url("${u}")`; } });

  el.append(header('المزيد', { actions: [syncBadge()] }), h('div', { class: 'page' },
    searchPill('ابحث عن أي قسم أو اسم أو فاتورة'),
    updateBox,
    shopCard,
    ...group('البيع',
      tile('chart', 'التقارير', 'green', go('/reports'), can('reports')),
      tile('bulb', COACH_NAME, 'violet', go('/ask'), can('reports')),
      tile('receipt', 'الفواتير', 'blue', go('/invoices')),
      tile('star', 'نقاط الولاء', 'amber', go('/loyalty'), app.feature('loyalty') && can('reports')),
      tile('star', 'العروض', 'green', go('/offers'), can('products')),
      tile('tag', 'القسائم والهدايا', 'amber', go('/gifts')),
      tile('phone', 'أرقام الأجهزة', 'violet', go('/serials'), app.feature('serials')),
      tile('undo', 'مرتجع وتبديل', 'amber', go('/sale/returns'), can('returns')),
      ordersTile,
      quotesTile,
      plansTile),
    ...group('المال',
      tile('cash', can('cash') ? 'الصندوق' : 'صندوقي', 'amber', go('/cash'), can('drawer')),
      tile('swap', 'التحويلات والمطابقة', 'teal', go('/transfers'), can('cash')),
      tile('scale', 'ميزان الكاش والتطبيق', 'blue', go('/liquidity'), isOwner),
      tile('coins', 'المصاريف', 'pink', go('/expenses'), can('cash')),
      tile('scale', 'المحاسبة والشيكات', 'green', go('/accounting'), can('cash') && app.feature('accounting')),
      tile('search', 'المدقق المالي', 'teal', go('/auditor'), isOwner),
      tile('users', 'الرواتب', 'violet', go('/payroll'), isOwner),
      tile('users', 'الشركاء', 'teal', go('/partners'), isOwner)),
    ...group('البضاعة',
      tile('box', 'المخزون', 'violet', go('/inventory'), can('purchases')),
      tile('camera', 'صوّر فاتورة التاجر', 'green', () => shootInvoice(), can('purchases')),
      tile('truck', 'ديون التجار', 'teal', go('/suppliers'), can('purchases')),
      tile('receipt', 'فواتير التجار', 'amber', go('/shared'), can('purchases') || can('see_debts')),
      tile('warehouse', 'المخازن والنقل', 'blue', go('/inventory/warehouses'), can('purchases')),
      tile('swap', 'أجهزة معًا بلا إنترنت', 'blue', go('/nearby')),
      tile('tag', 'أدوات', 'pink', go('/tools'), can('products'))),
    ...group('المحل والتواصل',
      tile('store', 'كتالوج واتساب', 'teal', go('/settings/catalog'), can('settings')),
      tile('store', 'محلاتي وفروعي', 'violet', go('/shops'), isOwner),
      tile('lock', 'الموظفون والصلاحيات', 'blue', go('/settings/staff'), isOwner),
      can('reports') ? tile('truck', 'المندوبون', 'green', go('/reps')) : app.place || app.user?.role === 'rep' ? tile('truck', 'يومي وسيارتي', 'green', go('/reps')) : null,
      tile('clipboard', 'سجل الحركات', 'pink', go('/trail'), isOwner),
      raffTile,
      chatTile),
    h('h2', { class: 'section-title' }, 'التطبيق'),
    h('div', { class: 'hub' },
      app.staff ? tile('lock', `قفل (${app.user?.name || ''})`, 'gray', lockNow) : null,
      tile('lock', 'حسابي', 'violet', go('/account'), can('settings')),
      tile('star', 'الاشتراك', 'amber', go('/subscribe')),
      tile('sliders', 'الإعدادات', 'gray', go('/settings'), can('settings')),
      tile('eye', 'حجم الخط', 'teal', textSizeSheet),
      tile('help', 'المساعدة', 'blue', go('/help')),
      tile('rocket', 'جولة سريعة', 'violet', startTour),
      tile('chat', 'أرسل ملاحظة', 'green', () => openFeedback('note'))),
    h('p', { class: 'made-by' }, 'دفترة كاشير ', h('span', { class: 'num' }, app.info.version), app.config.release ? '' : ' — نسخة تجريبية'),
    makeflowMark(),
  ));
  return () => updateBox.cleanup();
}
