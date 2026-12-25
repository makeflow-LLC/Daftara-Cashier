// سجلّ الجداول المتزامنة: الاسم على الجهاز ↔ الاسم على الخادم، طريقة الدمج، والأعمدة بقيمها الافتراضية.
// الأعمدة هنا يجب أن تطابق supabase/migrations تمامًا (اختبار tests/schema.test.mjs يتحقق من ذلك).
// الترتيب مهم: الآباء قبل الأبناء عند الرفع.
//
// mode: 'lww'    آخر تعديل يفوز (updated_at)، والحذف علامة deleted
//       'append' إضافة فقط: لا تعديل ولا حذف ولا تعارض

const LWW = { created_at: null, updated_at: null, deleted: false };
const APPEND = { created_at: null };

export const TABLES = [
  { name: 'shops', remote: 'cashier_shops', mode: 'lww', columns: {
    id: null, shop_id: null, name: '', shop_type: 'other', phone: null, address: null, logo_path: null,
    base_currency: 'ILS', settings: {}, ...LWW } },
  { name: 'branches', remote: 'cashier_branches', mode: 'lww', columns: {
    id: null, shop_id: null, name: '', is_main: false, ...LWW } },
  { name: 'categories', remote: 'cashier_categories', mode: 'lww', columns: {
    id: null, shop_id: null, name: '', color: null, sort: 0, ...LWW } },
  { name: 'payment_methods', remote: 'cashier_payment_methods', mode: 'lww', columns: {
    id: null, shop_id: null, name: '', kind: 'cash', fee_bp: 0, active: true, sort: 0, ...LWW } },
  { name: 'products', remote: 'cashier_products', mode: 'lww', columns: {
    id: null, shop_id: null, name: '', barcode: null, internal_code: false, category_id: null, unit: 'piece',
    cost_price: 0, cost_milli: null, sell_price: 0, wholesale_price: null, currency: 'ILS', low_stock: null, track_expiry: false, expiry_date: null,
    is_quick: false, quick_sort: 0, parent_id: null, variant: null, note: null, scale_code: null,
    track_serial: false, warranty_months: null, extra_codes: null, ...LWW } },
  { name: 'product_units', remote: 'cashier_product_units', mode: 'lww', columns: {
    id: null, shop_id: null, product_id: null, name: '', factor: 1000, barcode: null, sell_price: null, wholesale_price: null, ...LWW } },
  { name: 'product_images', remote: 'cashier_product_images', mode: 'lww', columns: {
    id: null, shop_id: null, product_id: null, path: '', position: 0, width: null, height: null, bytes: null, ...LWW } },
  { name: 'price_history', remote: 'cashier_price_history', mode: 'append', columns: {
    id: null, shop_id: null, product_id: null, old_sell: null, new_sell: null, old_cost: null, new_cost: null,
    reason: null, batch_id: null, device_id: null, created_by: null, ...APPEND } },
  { name: 'customers', remote: 'cashier_customers', mode: 'lww', columns: {
    id: null, shop_id: null, name: '', phone: null, note: null, credit_limit: null, source: null, external_ref: null, ...LWW } },
  // سعر خاص لكل زبون (domain/custprices.js)
  { name: 'customer_prices', remote: 'cashier_customer_prices', mode: 'lww', columns: {
    id: null, shop_id: null, customer_id: null, product_id: null, unit_id: null, price: 0, currency: 'ILS', ...LWW } },
  { name: 'suppliers', remote: 'cashier_suppliers', mode: 'lww', columns: {
    id: null, shop_id: null, name: '', phone: null, note: null, customer_id: null, ...LWW } },
  { name: 'invoices', remote: 'cashier_invoices', mode: 'lww', columns: {
    id: null, shop_id: null, branch_id: null, device_id: null, number: '', seq: 0, type: 'sale', status: 'final',
    customer_id: null, supplier_id: null, original_invoice_id: null, currency: 'ILS', subtotal: 0, discount: 0,
    total: 0, cost_total: 0, fee_total: 0, paid: 0, tax: 0, note: null, contact_phone: null, contact_address: null, notes: null,
    attachment_path: null, created_by: null, ...LWW } },
  { name: 'invoice_lines', remote: 'cashier_invoice_lines', mode: 'append', columns: {
    id: null, shop_id: null, invoice_id: null, product_id: null, unit_id: null, name: '', unit: null,
    unit_factor: 1000, qty: 0, unit_price: 0, discount: 0, total: 0, unit_cost: 0, cost_milli: null, position: 0, ...APPEND } },
  { name: 'payments', remote: 'cashier_payments', mode: 'append', columns: {
    id: null, shop_id: null, invoice_id: null, customer_id: null, supplier_id: null, cash_session_id: null,
    direction: 'in', method_id: null, method_kind: 'cash', amount: 0, fee: 0, currency: 'ILS',
    amount_currency: null, rate: null, note: null, device_id: null, created_by: null, number: null, ...APPEND } },
  { name: 'customer_entries', remote: 'cashier_customer_entries', mode: 'append', columns: {
    id: null, shop_id: null, customer_id: null, type: 'adjustment', amount: 0, invoice_id: null, payment_id: null,
    note: null, plan_id: null, device_id: null, created_by: null, ...APPEND } },
  { name: 'supplier_entries', remote: 'cashier_supplier_entries', mode: 'append', columns: {
    id: null, shop_id: null, supplier_id: null, type: 'adjustment', amount: 0, invoice_id: null, payment_id: null,
    note: null, device_id: null, created_by: null, ...APPEND } },
  { name: 'movements', remote: 'cashier_inventory_movements', mode: 'append', columns: {
    id: null, shop_id: null, branch_id: null, product_id: null, type: 'adjustment', qty: 0, unit_cost: null, cost_milli: null,
    ref_type: null, ref_id: null, expiry_date: null, note: null, device_id: null, created_by: null, ...APPEND } },
  { name: 'stock_counts', remote: 'cashier_stock_counts', mode: 'lww', columns: {
    id: null, shop_id: null, branch_id: null, status: 'open', diff_value: 0, note: null, applied_at: null, ...LWW } },
  { name: 'cash_sessions', remote: 'cashier_cash_sessions', mode: 'lww', columns: {
    id: null, shop_id: null, branch_id: null, device_id: null, opened_at: null, opening_cash: 0, closed_at: null,
    expected: null, counted: null, difference: null, note: null, closed_by: null, ...LWW } },
  { name: 'expenses', remote: 'cashier_expenses', mode: 'lww', columns: {
    id: null, shop_id: null, branch_id: null, category: null, amount: 0, method_id: null, cash_session_id: null,
    note: null, attachment_path: null, spent_at: null, employee_id: null, period: null, cost_center: null, created_by: null, ...LWW } },
  { name: 'audit_log', remote: 'cashier_audit_log', mode: 'append', columns: {
    id: null, shop_id: null, user_id: null, device_id: null, action: '', entity: null, entity_id: null, data: null, ...APPEND } },
  // المحادثة الداخلية والتعميمات: kind = chat (رسالة) | announce (تعميم) | read (إشعار قراءة تعميم، ref_id = التعميم)
  { name: 'messages', remote: 'cashier_messages', mode: 'append', columns: {
    id: null, shop_id: null, kind: 'chat', from_id: null, from_name: null, to_id: null, ref_id: null, body: '',
    device_id: null, created_by: null, ...APPEND } },
  // السندات: قبض وصرف وتحويل بين الصناديق وقيد يومية. تُكتب مرة؛ بعدها الإلغاء فقط (status = void)
  { name: 'vouchers', remote: 'cashier_vouchers', mode: 'lww', columns: {
    id: null, shop_id: null, number: '', seq: 0, type: 'receipt', status: 'final', amount: 0, account: null, to_account: null,
    contra: null, party_name: null, ref_table: null, ref_id: null, lines: null, note: null, voucher_at: null, cost_center: null,
    device_id: null, created_by: null, ...LWW } },
  // الشيكات: واردة (in) وصادرة (out). أثرها على كشف الزبون/التاجر قيود تحمل payment_id = رقم الشيك
  { name: 'cheques', remote: 'cashier_cheques', mode: 'lww', columns: {
    id: null, shop_id: null, direction: 'in', number: null, bank: null, amount: 0, due_date: null, party_type: 'other',
    party_id: null, party_name: null, status: 'pending', status_at: null, account: null, endorsed_to: null, endorsed_name: null,
    note: null, device_id: null, created_by: null, ...LWW } },
  // دفتر الطلبيات: طلبية تُستلم الآن وتُسلَّم لاحقًا. العربون سندات في vouchers (deposits مراجعها)، والتسليم فاتورة بيع (invoice_id)
  { name: 'orders', remote: 'cashier_orders', mode: 'lww', columns: {
    id: null, shop_id: null, number: '', seq: 0, status: 'new', status_at: null, customer_id: null, customer_name: null,
    phone: null, address: null, channel: null, title: null, details: null, due_date: null, delivery: 'pickup', total: 0,
    deposits: [], invoice_id: null, note: null, device_id: null, created_by: null, ...LWW } },
  // طلبيات المحل من التجار: ما طُلب (items). ما وصل يُحسب من فواتير الشراء المرتبطة بها (invoices.notes.supply)
  { name: 'supplier_orders', remote: 'cashier_supplier_orders', mode: 'lww', columns: {
    id: null, shop_id: null, number: '', seq: 0, status: 'open', status_at: null, supplier_id: null, supplier_name: null,
    items: [], due_date: null, note: null, sent_at: null, device_id: null, created_by: null, ...LWW } },
  // عروض الأسعار: سلة بأسعارها للزبون قبل أن يقرر؛ تصير فاتورة بيع (invoice_id) أو تنتهي مدتها
  { name: 'quotes', remote: 'cashier_quotes', mode: 'lww', columns: {
    id: null, shop_id: null, number: '', seq: 0, status: 'open', status_at: null, customer_id: null, customer_name: null, phone: null,
    lines: [], discount: null, subtotal: 0, discount_total: 0, tax: 0, total: 0, valid_until: null, invoice_id: null, note: null,
    device_id: null, created_by: null, ...LWW } },
  // التقسيط: جدول مواعيد فوق دين الزبون؛ الدفعة عن الخطة قيد زبون يحمل plan_id
  { name: 'installment_plans', remote: 'cashier_installment_plans', mode: 'lww', columns: {
    id: null, shop_id: null, number: '', seq: 0, customer_id: null, invoice_id: null, total: 0, count: 0, period: 'month', first_due: null,
    schedule: [], status: 'active', status_at: null, note: null, device_id: null, created_by: null, ...LWW } },
  // نقاط الولاء: كسب وصرف وسحب ورد وتعديل يدوي؛ رصيد الزبون مجموع points
  { name: 'loyalty_entries', remote: 'cashier_loyalty_entries', mode: 'append', columns: {
    id: null, shop_id: null, customer_id: null, type: 'adjust', points: 0, amount: 0, invoice_id: null,
    note: null, device_id: null, created_by: null, ...APPEND } },
  { name: 'serial_entries', remote: 'cashier_serial_entries', mode: 'append', columns: {
    id: null, shop_id: null, product_id: null, serial: '', serial2: null, type: 'opening', invoice_id: null, ref_id: null, position: null,
    cost: null, price: null, note: null, warranty_until: null, device_id: null, created_by: null, ...APPEND } },
];

/** جداول تُدمج حقلًا حقلًا حين يُعدَّل السجل على جهازين (domain/merge.js mergeRow). */
export const MERGED = new Set(['products', 'product_units']);
/** أعمدة أُضيفت إلى جداول الدمج بعد إصدارها الأول: خادم لم يُحدَّث يرجعها فارغة. */
export const LATE_COLUMNS = { products: ['scale_code', 'wholesale_price', 'cost_milli', 'track_serial', 'warranty_months', 'extra_codes'], product_units: ['wholesale_price'] };

export const TABLE = Object.fromEntries(TABLES.map((t) => [t.name, t]));
export const SYNCED = TABLES.map((t) => t.name);

/** سجل كامل الأعمدة (للرفع): يملأ الناقص بالافتراضي ويُسقط ما ليس عمودًا على الخادم. */
export function toRemote(tableName, row) {
  const t = TABLE[tableName];
  const out = {};
  for (const [col, def] of Object.entries(t.columns)) {
    const v = row[col];
    out[col] = v === undefined ? (def && typeof def === 'object' ? JSON.parse(JSON.stringify(def)) : def) : v;
  }
  return out;
}

/** سجل جديد على الجهاز بكل أعمدته الافتراضية. */
export function blank(tableName, fields = {}) {
  return toRemote(tableName, fields);
}
