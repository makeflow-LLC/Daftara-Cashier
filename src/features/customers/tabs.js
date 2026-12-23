// مفتاح «الديون» أعلى القائمتين: لك عند الزبائن / عليك للتجار. كل جهة بمجموعها، فيرى صاحب المحل
// الصورة كلها من نظرة، وينتقل بضغطة. (قسم التجار كان مدفونًا في «المزيد» فلا يجده أحد.)
import { icon } from '../../ui/icons.js';
import { h, fill } from '../../ui/dom.js';
import { money, secretMoney } from '../../ui/components.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';

export function debtTabs(active) {
  // موظف بلا صلاحية الشراء لا يرى ما على المحل للتجار: القائمة تبقى زبائن فقط بلا مفتاح
  if (!app.can('purchases')) return { el: null, refresh: async () => {} };
  const amounts = { customers: h('span', { class: 'debt-tab-amt' }), suppliers: h('span', { class: 'debt-tab-amt' }) };
  const tab = (id, title, sub, path) => h('button', {
    class: `debt-tab debt-tab-${id} ${active === id ? 'on' : ''}`, type: 'button', 'aria-pressed': active === id ? 'true' : 'false',
    onclick: () => { if (active !== id) navigate(path, { replace: true }); },
  }, h('span', { class: 'debt-tab-ic' }, icon(id === 'customers' ? 'users' : 'truck', 24)), h('span', { class: 'debt-tab-title' }, title), h('span', { class: 'debt-tab-sub' }, sub), amounts[id]);
  const el = h('div', { class: 'debt-tabs', role: 'group', 'aria-label': 'الديون' },
    tab('customers', 'الزبائن', 'لك عندهم', '/customers'),
    tab('suppliers', 'التجار', 'عليك لهم', '/suppliers'));
  async function refresh() {
    const [c, s] = await Promise.all([app.customers.totals(), app.inventory.supplierTotals()]);
    // مجموع ديون الزبائن خاص: نجوم حتى تُضغط العين، ولا يظهر أصلًا لمن لا يملك «يرى مجموع الديون»
    fill(amounts.customers, app.can('see_debts') ? secretMoney(c.total) : null);
    fill(amounts.suppliers, money(s.total));
  }
  refresh();
  return { el, refresh };
}
