// القائمة الجانبية للشاشة العريضة (بيانات ومنطق نقي). ترسمها features/shell/shell.js.
// القائمة الجانبية: match = بدايات المسارات التي تُبقي العنصر مضاءً. perm كما في features/index.js.
export const SIDE = [
  { path: '/', icon: 'home', label: 'الرئيسية', match: [] },
  { path: '/products', icon: 'box', label: 'الأصناف', match: ['/products', '/settings/categories', '/tools', '/offers'] },
  { path: '/customers', icon: 'users', label: 'الديون', match: ['/customers', '/suppliers'] },
  { path: '/invoices', icon: 'receipt', label: 'الفواتير', match: ['/invoices', '/sale/returns'] },
  { path: '/orders', icon: 'clipboard', label: 'الطلبيات', match: ['/orders'], feature: 'orders' },
  { path: '/quotes', icon: 'receipt', label: 'عروض الأسعار', match: ['/quotes'], perm: 'sell', feature: 'quotes' },
  { path: '/installments', icon: 'calendar', label: 'التقسيط', match: ['/installments'], perm: 'see_debts', feature: 'installments' },
  { path: '/loyalty', icon: 'star', label: 'نقاط الولاء', match: ['/loyalty'], perm: 'reports', feature: 'loyalty' },
  { path: '/serials', icon: 'phone', label: 'أرقام الأجهزة', match: ['/serials'], feature: 'serials' },
  { path: '/inventory', icon: 'truck', label: 'المخزون', match: ['/inventory'], perm: 'purchases' },
  { path: '/ask', icon: 'bulb', label: 'محاسبك الافتراضي', match: ['/ask'], perm: 'reports' },
  { path: '/reports', icon: 'chart', label: 'التقارير', match: ['/reports'], perm: 'reports' },
  { path: '/cash', icon: 'cash', label: 'الصندوق', match: ['/cash'], perm: 'drawer' },
  { path: '/transfers', icon: 'swap', label: 'التحويلات', match: ['/transfers'], perm: 'cash' },
  { path: '/expenses', icon: 'coins', label: 'المصاريف', match: ['/expenses', '/payroll'], perm: 'cash' },
  { path: '/accounting', icon: 'scale', label: 'المحاسبة', match: ['/accounting', '/liquidity'], perm: 'cash', feature: 'accounting' },
  { path: '/more', icon: 'more', label: 'المزيد', match: ['/more', '/trail', '/settings', '/account', '/subscribe', '/chat', '/wallet', '/raff'] },
  { path: '/help', icon: 'help', label: 'المساعدة', match: ['/help'] },
];

/** أي عنصر في القائمة يخص هذا المسار (أطول بداية مطابقة). نقي، للاختبار. */
export function sideItemFor(path, items = SIDE) {
  if (path === '/' || !path) return items[0];
  let best = null, len = 0;
  for (const it of items) {
    for (const m of it.match) {
      if ((path === m || path.startsWith(`${m}/`) || path.startsWith(`${m}?`)) && m.length > len) { best = it; len = m.length; }
    }
  }
  return best;
}
