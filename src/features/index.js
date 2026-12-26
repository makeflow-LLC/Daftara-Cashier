// سجلّ الوحدات: كل وحدة تضيف شاشاتها هنا. وحدة جديدة = مجلد جديد + سطر هنا، دون لمس الوحدات الأخرى.
import { renderTrail } from './trail/trail.js';
import { renderHome } from './home/home.js';
import { renderSale } from './sale/sale.js';
import { renderReturns } from './sale/returns.js';
import { renderProducts } from './products/products.js';
import { renderProductForm } from './products/form.js';
import { renderRapidAdd } from './products/rapid.js';
import { renderStarter } from './products/starter.js';
import { renderToday } from './products/today.js';
import { renderBulkDelete } from './products/bulk.js';
import { renderShelf } from './products/shelf.js';
import { renderCategories } from './products/categories.js';
import { renderCustomers, renderCustomer } from './customers/customers.js';
import { renderRemind } from './customers/remind.js';
import { renderAging } from './customers/aging.js';
import { renderDues } from './customers/dues.js';
import { renderCustomerPrices } from './customers/prices.js';
import { renderInvoices } from './invoices/history.js';
import { renderCash } from './cash/cash.js';
import { renderReports } from './reports/reports.js';
import { renderDailyReport } from './reports/daily.js';
import { renderHealth } from './reports/health.js';
import { renderUncosted } from './reports/uncosted.js';
import { renderAsk } from './ask/ask.js';
import { renderTools, renderPrices, renderLabels } from './tools/tools.js';
import { renderDaftara } from './tools/daftara.js';
import { renderMigrate, renderExcelImport, renderCustomersImport } from './tools/migrate.js';
import { renderInventory } from './inventory/hub.js';
import { renderPurchase } from './inventory/purchase.js';
import { renderSuppliers, renderSupplier } from './inventory/suppliers.js';
import { renderPurchaseReturn } from './inventory/purchase-return.js';
import { renderCount } from './inventory/count.js';
import { renderAssistant } from './inventory/assistant.js';
import { renderSupplies, renderSupply } from './inventory/supply.js';
import { renderGoodsBack } from './inventory/goodsback.js';
import { renderAuditor } from './auditor/auditor.js';
import { renderWarehouses, renderWarehouse, renderTransfer } from './inventory/warehouses.js';
import { renderExpenses } from './expenses/expenses.js';
import { renderPayroll } from './expenses/payroll.js';
import { renderChat } from './chat/chat.js';
import { renderAccounting } from './accounting/hub.js';
import { renderBoxes } from './accounting/boxes.js';
import { renderVouchers } from './accounting/vouchers.js';
import { renderCheques } from './accounting/cheques.js';
import { renderTrial, renderLedger, renderJournal, renderStatements } from './accounting/books.js';
import { renderCenters } from './accounting/centers.js';
import { renderClosing } from './accounting/closing.js';
import { renderNearby } from './tools/nearby.js';
import { renderGifts } from './offers/gifts.js';
import { renderPartners } from './accounting/partners.js';
import { renderLiquidity } from './liquidity/liquidity.js';
import { renderOrders } from './orders/orders.js';
import { renderQuotes } from './quotes/quotes.js';
import { renderInstallments } from './installments/installments.js';
import { renderLoyalty } from './loyalty/loyalty.js';
import { renderSerials } from './serials/serials.js';
import { renderTaxSettings, renderTaxReport } from './accounting/tax.js';
import { renderMore } from './more/more.js';
import { renderHelp, renderHelpTopic } from './help/help.js';
import { renderSubscribe } from './subscribe/subscribe.js';
import { renderAccount, renderAccountRequired } from './account/account.js';
import { renderSmsSettings } from './settings/sms.js';
import { renderLock, renderStaff } from './staff/staff.js';
import { renderReps } from './staff/reps.js';
import { renderShops } from './account/shops.js';
import { renderShared } from './inventory/shared.js';
import { renderOffers } from './offers/offers.js';
import { renderScaleSettings } from './settings/scale.js';
import { renderTransfers } from './transfers/transfers.js';
import { renderMatch } from './transfers/match.js';
import { renderWallet, renderWalletSettings } from './wallet/wallet.js';
import { renderPrinterSettings } from './settings/printer.js';
import { renderDevices, renderScannerTest, renderDisplaySettings, renderLabelPrinter } from './settings/devices.js';
import { renderCatalog } from './settings/catalog.js';
import { renderRaff, renderRaffProducts, renderRaffOrders } from './raff/raff.js';
import {
  renderSettings, renderShopProfile, renderFeatures, renderCurrencies,
  renderPayments, renderSync, renderAppearance, renderAbout,
} from './settings/settings.js';

// perm: صلاحية الموظف المطلوبة لفتح الشاشة (domain/staff.js)، و 'owner' لصاحب المحل وحده، و 'drawer' لمن له الصندوق أو له صندوقه الخاص (app.can).
// write: true = شاشة كتابة (بيع، شراء، تعديل أصناف): في وضع القراءة فقط تُحوَّل إلى «الاشتراك».
export const MODULES = [
  { id: 'home', routes: [{ path: '/', tab: 'home', render: renderHome }] },
  {
    id: 'sale',
    routes: [
      { path: '/sale', perm: 'sell', write: true, chrome: false, render: renderSale },
      { path: '/sale/returns', perm: 'returns', write: true, chrome: false, render: renderReturns },
    ],
  },
  {
    id: 'products',
    routes: [
      { path: '/products', tab: 'products', render: renderProducts },
      { path: '/products/edit', perm: 'products', write: true, tab: 'products', chrome: false, render: renderProductForm },
      { path: '/products/rapid', perm: 'products', write: true, tab: 'products', chrome: false, render: renderRapidAdd },
      { path: '/products/shelf', perm: 'products', write: true, tab: 'products', chrome: false, render: renderShelf },
      { path: '/products/today', perm: 'products', write: true, tab: 'products', chrome: false, render: renderToday },
      { path: '/products/delete', perm: 'products', write: true, tab: 'products', chrome: false, render: renderBulkDelete },
      { path: '/products/starter', perm: 'products', write: true, tab: 'products', chrome: false, render: renderStarter },
      { path: '/offers', perm: 'products', tab: 'settings', chrome: false, render: renderOffers },
      { path: '/settings/categories', perm: 'products', tab: 'settings', chrome: false, render: renderCategories },
    ],
  },
  {
    id: 'customers',
    routes: [
      { path: '/customers', tab: 'customers', render: renderCustomers },
      { path: '/customers/view', tab: 'customers', chrome: false, render: renderCustomer },
      { path: '/customers/import', perm: 'credit', write: true, tab: 'customers', chrome: false, render: renderCustomersImport },
      { path: '/customers/remind', perm: 'see_debts', tab: 'customers', chrome: false, render: renderRemind },
      { path: '/customers/aging', perm: 'see_debts', tab: 'customers', chrome: false, render: renderAging },
      { path: '/customers/prices', perm: 'discount', tab: 'customers', chrome: false, render: renderCustomerPrices },
      { path: '/customers/dues', perm: 'see_debts', tab: 'customers', chrome: false, render: renderDues },
    ],
  },
  {
    id: 'tools',
    routes: [
      { path: '/tools', perm: 'products', tab: 'settings', chrome: false, render: renderTools },
      { path: '/tools/import', perm: 'products', write: true, chrome: false, render: renderExcelImport },
      { path: '/tools/daftara', perm: 'credit', write: true, chrome: false, render: renderDaftara },
      { path: '/tools/migrate', perm: 'owner', write: true, chrome: false, render: renderMigrate },
      { path: '/tools/prices', perm: 'products', write: true, chrome: false, render: renderPrices },
      { path: '/tools/labels', perm: 'products', chrome: false, render: renderLabels },
    ],
  },
  {
    id: 'reports',
    routes: [
      { path: '/reports', perm: 'reports', tab: 'settings', chrome: false, render: renderReports },
      { path: '/reports/daily', perm: 'reports', tab: 'settings', chrome: false, render: renderDailyReport },
      { path: '/reports/health', perm: 'reports', tab: 'settings', chrome: false, render: renderHealth },
      { path: '/reports/costs', perm: 'reports', tab: 'settings', chrome: false, render: renderUncosted },
      { path: '/ask', perm: 'reports', tab: 'settings', chrome: false, render: renderAsk },
    ],
  },
  {
    // المصاريف (من له صلاحية الصندوق) والرواتب (صاحب المحل وحده)
    id: 'expenses',
    routes: [
      { path: '/expenses', perm: 'cash', tab: 'settings', chrome: false, render: renderExpenses },
      { path: '/payroll', perm: 'owner', tab: 'settings', chrome: false, render: renderPayroll },
    ],
  },
  // ميزان الكاش والتطبيق: لصاحب المحل وحده
  { id: 'nearby', routes: [{ path: '/nearby', tab: 'settings', chrome: false, render: renderNearby }] },
  { id: 'gifts', routes: [{ path: '/gifts', tab: 'settings', chrome: false, render: renderGifts }] },
  { id: 'partners', routes: [{ path: '/partners', perm: 'owner', tab: 'settings', chrome: false, render: renderPartners }] },
  { id: 'liquidity', routes: [{ path: '/liquidity', perm: 'owner', tab: 'settings', chrome: false, render: renderLiquidity }] },
  { id: 'chat', routes: [{ path: '/chat', tab: 'settings', chrome: false, render: renderChat }] },
  {
    // المحاسبة: الصناديق والسندات والشيكات (من له الصندوق)، والدفاتر (من له التقارير ويرى الأرباح — تتحقق الشاشة نفسها)
    id: 'accounting',
    routes: [
      { path: '/accounting', perm: 'cash', tab: 'settings', chrome: false, render: renderAccounting },
      { path: '/accounting/boxes', perm: 'cash', tab: 'settings', chrome: false, render: renderBoxes },
      { path: '/accounting/vouchers', perm: 'cash', tab: 'settings', chrome: false, render: renderVouchers },
      { path: '/accounting/cheques', perm: 'cash', tab: 'settings', chrome: false, render: renderCheques },
      { path: '/accounting/trial', perm: 'reports', tab: 'settings', chrome: false, render: renderTrial },
      { path: '/accounting/ledger', tab: 'settings', chrome: false, render: renderLedger },
      { path: '/accounting/journal', perm: 'reports', tab: 'settings', chrome: false, render: renderJournal },
      { path: '/accounting/statements', perm: 'reports', tab: 'settings', chrome: false, render: renderStatements },
      { path: '/accounting/centers', perm: 'reports', tab: 'settings', chrome: false, render: renderCenters },
      { path: '/accounting/closing', perm: 'reports', tab: 'settings', chrome: false, render: renderClosing },
      { path: '/accounting/tax', perm: 'reports', tab: 'settings', chrome: false, render: renderTaxReport },
    ],
  },
  // دفتر الطلبيات: يراه الجميع، والكتابة (طلبية جديدة، دفعة، تسليم) لمن يبيع
  { id: 'orders', routes: [{ path: '/orders', tab: 'settings', chrome: false, render: renderOrders }] },
  // عروض الأسعار: لمن يبيع (تُحفظ من شاشة البيع وتُحوَّل فاتورة فيها)
  { id: 'quotes', routes: [{ path: '/quotes', perm: 'sell', tab: 'settings', chrome: false, render: renderQuotes }] },
  // التقسيط: لمن يرى الديون؛ إنشاء الخطط وإلغاؤها لمن يبيع بالآجل (تتحقق الشاشة)
  { id: 'installments', routes: [{ path: '/installments', perm: 'see_debts', tab: 'customers', chrome: false, render: renderInstallments }] },
  // نقاط الولاء: الشاشة لمن يرى التقارير؛ القاعدة والتشغيل لمن له الإعدادات (تتحقق الشاشة)
  { id: 'serials', routes: [{ path: '/serials', tab: 'settings', chrome: false, render: renderSerials }] },
  { id: 'loyalty', routes: [{ path: '/loyalty', perm: 'reports', tab: 'settings', chrome: false, render: renderLoyalty }] },
  {
    // متجر رفّ: الربط والنشر (من له الإعدادات)، والطلبات (من يبيع)
    id: 'raff',
    routes: [
      { path: '/raff', perm: 'settings', tab: 'settings', chrome: false, render: renderRaff },
      { path: '/raff/products', perm: 'settings', tab: 'settings', chrome: false, render: renderRaffProducts },
      { path: '/raff/orders', perm: 'sell', tab: 'settings', chrome: false, render: renderRaffOrders },
    ],
  },
  { id: 'wallet', routes: [{ path: '/wallet', perm: 'sell', write: true, chrome: false, render: renderWallet }] },
  { id: 'transfers', routes: [
    { path: '/transfers', perm: 'cash', tab: 'settings', chrome: false, render: renderTransfers },
    { path: '/transfers/match', perm: 'cash', tab: 'settings', chrome: false, render: renderMatch },
  ] },
  { id: 'cash', routes: [{ path: '/cash', perm: 'drawer', tab: 'settings', chrome: false, render: renderCash }] },
  // المدقق المالي: أين ضاع المال وبكم (صاحب المحل وحده)
  { id: 'auditor', routes: [{ path: '/auditor', perm: 'owner', tab: 'settings', chrome: false, render: renderAuditor }] },
  // سجل التعديلات: من غيّر ماذا ومتى (صاحب المحل وحده)
  { id: 'trail', routes: [{ path: '/trail', perm: 'owner', tab: 'settings', chrome: false, render: renderTrail }] },
  { id: 'invoices', routes: [{ path: '/invoices', tab: 'settings', chrome: false, render: renderInvoices }] },
  {
    id: 'inventory',
    routes: [
      { path: '/inventory', perm: 'purchases', tab: 'settings', chrome: false, render: renderInventory },
      { path: '/inventory/purchase', perm: 'purchases', write: true, chrome: false, render: renderPurchase },
      { path: '/inventory/purchase-return', perm: 'purchases', write: true, chrome: false, render: renderPurchaseReturn },
      { path: '/inventory/assistant', perm: 'purchases', chrome: false, render: renderAssistant },
      { path: '/inventory/orders', perm: 'purchases', chrome: false, render: renderSupplies },
      { path: '/inventory/goodsback', perm: 'purchases', chrome: false, render: renderGoodsBack },
      { path: '/inventory/orders/view', perm: 'purchases', chrome: false, render: renderSupply },
      { path: '/inventory/count', perm: 'purchases', write: true, chrome: false, render: renderCount },
      { path: '/inventory/warehouses', perm: 'purchases', tab: 'settings', chrome: false, render: renderWarehouses },
      { path: '/inventory/warehouse', perm: 'purchases', tab: 'settings', chrome: false, render: renderWarehouse },
      { path: '/inventory/transfer', perm: 'purchases', write: true, chrome: false, render: renderTransfer },
      { path: '/suppliers', perm: 'purchases', tab: 'customers', render: renderSuppliers },
      { path: '/suppliers/view', perm: 'purchases', tab: 'customers', chrome: false, render: renderSupplier },
    ],
  },
  {
    id: 'settings',
    routes: [
      { path: '/more', tab: 'settings', render: renderMore },
      { path: '/help', tab: 'settings', chrome: false, render: renderHelp },
      { path: '/help/topic', tab: 'settings', chrome: false, render: renderHelpTopic },
      { path: '/subscribe', tab: 'settings', chrome: false, render: renderSubscribe },
      { path: '/account', perm: 'settings', tab: 'settings', chrome: false, render: renderAccount },
      { path: '/account/required', chrome: false, render: renderAccountRequired },
      { path: '/lock', chrome: false, render: renderLock },
      { path: '/shared', tab: 'settings', chrome: false, render: renderShared },
      { path: '/shops', perm: 'owner', tab: 'settings', chrome: false, render: renderShops },
      { path: '/reps', tab: 'settings', chrome: false, render: renderReps }, // المندوب يرى يومه هو، ومن له التقارير يرى الكل
      { path: '/settings/staff', perm: 'owner', tab: 'settings', chrome: false, render: renderStaff },
      { path: '/settings/sms', perm: 'settings', tab: 'settings', chrome: false, render: renderSmsSettings },
      { path: '/settings/catalog', perm: 'settings', tab: 'settings', chrome: false, render: renderCatalog },
      { path: '/settings/devices', perm: 'settings', tab: 'settings', chrome: false, render: renderDevices },
      { path: '/settings/printer', perm: 'settings', tab: 'settings', chrome: false, render: renderPrinterSettings },
      { path: '/settings/scanner', perm: 'settings', tab: 'settings', chrome: false, render: renderScannerTest },
      { path: '/settings/display', perm: 'settings', tab: 'settings', chrome: false, render: renderDisplaySettings },
      { path: '/settings/labels', perm: 'settings', tab: 'settings', chrome: false, render: renderLabelPrinter },
      { path: '/settings/scale', perm: 'settings', tab: 'settings', chrome: false, render: renderScaleSettings },
      { path: '/settings/tax', perm: 'settings', tab: 'settings', chrome: false, render: renderTaxSettings },
      { path: '/settings/wallets', perm: 'settings', tab: 'settings', chrome: false, render: renderWalletSettings },
      { path: '/settings', perm: 'settings', tab: 'settings', chrome: false, render: renderSettings },
      { path: '/settings/shop', perm: 'settings', tab: 'settings', chrome: false, render: renderShopProfile },
      { path: '/settings/features', perm: 'settings', tab: 'settings', chrome: false, render: renderFeatures },
      { path: '/settings/currencies', perm: 'settings', tab: 'settings', chrome: false, render: renderCurrencies },
      { path: '/settings/payments', perm: 'settings', tab: 'settings', chrome: false, render: renderPayments },
      { path: '/settings/sync', perm: 'settings', tab: 'settings', chrome: false, render: renderSync },
      { path: '/settings/appearance', perm: 'settings', tab: 'settings', chrome: false, render: renderAppearance },
      { path: '/settings/about', tab: 'settings', chrome: false, render: renderAbout },
    ],
  },
];
