// قاعدة البيانات على الجهاز (IndexedDB عبر Dexie): هي مصدر الحقيقة للواجهة.
// الجداول المتزامنة بنفس أعمدة الخادم (src/sync/tables.js). وجداول محلية فقط:
//   outbox   ما ينتظر الرفع (سجل واحد لكل سجل مُعدَّل، بآخر نسخة)
//   meta     إعدادات الجهاز: معرّفه وحرفه، المحل، عدّادات الفواتير، مؤشرات السحب، جلسة الدخول
//   stock    مخزون كل صنف محسوب من الحركات (ذاكرة مؤقتة تُعاد من الحركات في أي وقت)
//   held     سلال البيع المعلّقة (لهذا الجهاز فقط)
//   files    صور تنتظر الرفع، ونسخ مصغّرة للعرض بلا إنترنت
//   wh_stock مخزون كل صنف في كل مخزن خارجي (حركات تحمل branch_id)، محسوب من الحركات مثل stock
// لا نفهرس قيمًا منطقية (true/false) لأن IndexedDB لا يفهرسها.

export const DB_NAME = 'daftara-cashier';

export function createDb(Dexie, name = DB_NAME) {
  const db = new Dexie(name);
  db.version(1).stores({
    shops: 'id',
    branches: 'id',
    categories: 'id, sort',
    payment_methods: 'id, sort',
    products: 'id, barcode, category_id, name, updated_at',
    product_units: 'id, product_id, barcode',
    product_images: 'id, product_id',
    price_history: 'id, product_id, batch_id, created_at',
    customers: 'id, name, phone',
    suppliers: 'id, name',
    invoices: 'id, number, type, customer_id, supplier_id, created_at',
    invoice_lines: 'id, invoice_id, product_id',
    payments: 'id, invoice_id, customer_id, supplier_id, cash_session_id, created_at',
    customer_entries: 'id, customer_id, created_at',
    supplier_entries: 'id, supplier_id, created_at',
    movements: 'id, product_id, created_at, [ref_type+ref_id]',
    stock_counts: 'id',
    cash_sessions: 'id, opened_at',
    expenses: 'id, spent_at',
    audit_log: 'id, created_at',
    // محلية فقط
    outbox: '++seq, &key, table',
    meta: 'key',
    stock: 'product_id',
    held: 'id, created_at',
    files: 'id, kind, state',
  });
  // 2: رقم الصنف في الميزان (باركود الميزان)
  db.version(2).stores({ products: 'id, barcode, scale_code, category_id, name, updated_at' });
  // 3: المحادثة الداخلية والتعميمات، ومخزون المخازن الخارجية
  db.version(3).stores({ messages: 'id, created_at, kind', wh_stock: '[branch_id+product_id], branch_id, product_id' });
  // 4: السندات (قبض، صرف، تحويل، قيد) والشيكات
  db.version(4).stores({ vouchers: 'id, type, voucher_at', cheques: 'id, due_date, status' });
  // 5: دفتر الطلبيات
  db.version(5).stores({ orders: 'id, status, due_date' });
  // 6: عروض الأسعار وخطط التقسيط
  db.version(6).stores({ quotes: 'id, status, valid_until', installment_plans: 'id, customer_id, status' });
  // نقاط الولاء
  db.version(7).stores({ loyalty_entries: 'id, customer_id, invoice_id' });
  // 8: سجل العمليات يُقرأ بالإجراء وبالسجل المعني (كبر مع سجل التعديلات)
  db.version(8).stores({ audit_log: 'id, created_at, action, entity_id' });
  // 9: أرقام الأجهزة (IMEI والأرقام التسلسلية)
  db.version(9).stores({ serial_entries: 'id, product_id, serial, serial2, invoice_id' });
  // 10: تواريخ الصلاحية بالدفعات (حركات لها تاريخ)، والمقاسات والألوان (مقاسات كل موديل)
  db.version(10).stores({ movements: 'id, product_id, created_at, [ref_type+ref_id], expiry_date', products: 'id, barcode, scale_code, category_id, name, updated_at, parent_id' });
  // 11: سعر خاص لكل زبون
  db.version(11).stores({ customer_prices: 'id, customer_id, product_id' });
  // 12: طلبيات المحل من التجار، والحركات بنوعها (الدفاتر تقرأ الجرد والتالف وبضاعة أول المدة، لا حركات البيع كلها)
  db.version(12).stores({ supplier_orders: 'id, supplier_id, status', movements: 'id, product_id, created_at, [ref_type+ref_id], expiry_date, type' });
  // 13: باركودات أخرى للصنف نفسه (كل رقم في القائمة مفهرس)
  db.version(13).stores({ products: 'id, barcode, scale_code, category_id, name, updated_at, parent_id, *extra_codes' });
  // 14: سطور بلا تكلفة (domain/costing.js): الدفاتر تقرؤها وحدها بلا مرور على كل السطور
  db.version(14).stores({ invoice_lines: 'id, invoice_id, product_id, unit_cost' });
  return db;
}

/** فوق هذا العدد من المفاتيح (نسبة من الجدول) قراءة الجدول كله أسرع من مفتاح مفتاح. */
const WHOLE_TABLE = 1 / 15;

/**
 * سجلات جدول قيمة حقلها المفهرس واحدة من keys. كـ where(index).anyOf(keys) لكن أسرع بعشرات المرات:
 * anyOf يمشي بمؤشر سجلًا سجلًا، وهذا يقرأ كل مفتاح دفعة واحدة، أو الجدول كله إن كانت المفاتيح كثيرة.
 */
export async function rowsBy(db, table, index, keys) {
  const list = [...new Set(keys)].filter((k) => k !== null && k !== undefined);
  if (!list.length) return [];
  if (list.length > 300 && list.length > await db[table].count() * WHOLE_TABLE) {
    const want = new Set(list);
    return db[table].filter((r) => want.has(r[index])).toArray();
  }
  return (await db.transaction('r', db[table], () => Promise.all(list.map((k) => db[table].where(index).equals(k).toArray())))).flat();
}
