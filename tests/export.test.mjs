import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkbook, exportRange, EXPORT_SHEETS, backupAdvice, backupAgeText, daysSince } from '../src/domain/export.js';

const data = {
  categories: [{ id: 'c1', name: 'ألبان' }],
  products: [{ id: 'p1', name: 'حليب', barcode: '729', category_id: 'c1', sell_price: 600, cost_price: 480, qty: 24000 }, { id: 'p2', name: 'محذوف', deleted: true, sell_price: 1, cost_price: 1, qty: 0 }],
  customers: [{ id: 'k1', name: 'أبو خالد', phone: '0599', balance: 7000 }],
  customerEntries: [
    { id: 'e1', customer_id: 'k1', type: 'sale_credit', amount: 10000, note: 'A-0001', created_at: '2026-12-01T10:00:00.000Z' },
    { id: 'e2', customer_id: 'k1', type: 'payment', amount: -3000, note: null, created_at: '2026-12-05T10:00:00.000Z' },
    { id: 'e0', customer_id: 'k1', type: 'adjustment', amount: 500, note: 'قديم', created_at: '2026-01-05T10:00:00.000Z' },
  ],
  suppliers: [{ id: 's1', name: 'شركة النور', phone: null, balance: 25000 }],
  invoices: [
    { id: 'i1', number: 'A-0001', type: 'sale', status: 'final', customer_id: 'k1', total: 12000, discount: 500, paid: 2000, created_at: '2026-12-01T10:00:00.000Z' },
    { id: 'i2', number: 'A-0002', type: 'sale', status: 'void', customer_id: null, total: 600, discount: 0, paid: 600, created_at: '2026-12-02T10:00:00.000Z' },
    { id: 'i3', number: 'A-P0001', type: 'purchase', status: 'final', supplier_id: 's1', total: 40000, paid: 15000, created_at: '2026-12-03T10:00:00.000Z' },
    { id: 'i4', number: 'A-0000', type: 'sale', status: 'final', total: 100, paid: 100, created_at: '2025-12-03T10:00:00.000Z' },
  ],
  invoiceLines: [
    { id: 'l1', invoice_id: 'i1', position: 0, name: 'حليب', qty: 20000, unit_price: 600, discount: 0, total: 12000 },
    { id: 'l2', invoice_id: 'i2', position: 0, name: 'حليب', qty: 1000, unit_price: 600, discount: 0, total: 600 },
  ],
  expenses: [{ id: 'x1', category: 'rent', amount: 30000, note: 'ديسمبر', spent_at: '2026-12-01T08:00:00.000Z' }],
};
const range = { from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' };
const sheet = (wb, id) => wb.find((s) => s.id === id);

test('export: one sheet per important thing, money as currency numbers', () => {
  const wb = buildWorkbook(data, range);
  assert.deepEqual(wb.map((s) => s.id), EXPORT_SHEETS.map((s) => s.id));
  for (const s of wb) { assert.ok(s.name && s.cols.length === s.rows[0].length, s.id); for (const r of s.rows) assert.equal(r.length, s.rows[0].length, s.id); }
  assert.deepEqual(sheet(wb, 'products').rows[1], ['حليب', '729', 'ألبان', 6, 4.8, 24]);
  assert.equal(sheet(wb, 'products').rows.length, 2); // المحذوف لا يُصدَّر
  assert.deepEqual(sheet(wb, 'customers').rows[1], ['أبو خالد', '0599', 70, '']);
  assert.deepEqual(sheet(wb, 'suppliers').rows[1], ['شركة النور', '', 250, '']);
});

test('export: period applies to movements, voided invoices are marked and their lines left out', () => {
  const wb = buildWorkbook(data, range);
  const led = sheet(wb, 'ledger').rows;
  assert.equal(led.length, 3); // قيد يناير خارج المدة
  assert.deepEqual(led[1].slice(1), ['أبو خالد', 100, '', 'A-0001']);
  assert.deepEqual(led[2].slice(1), ['أبو خالد', '', 30, '']);
  assert.ok(led[1][0] instanceof Date);
  const sales = sheet(wb, 'sales').rows;
  assert.equal(sales.length, 3);
  assert.deepEqual(sales[1].slice(2), ['بيع', 'أبو خالد', 120, 5, 20, 100, '', '']);
  assert.equal(sales[2][8], 'ملغاة');
  assert.equal(sheet(wb, 'lines').rows.length, 2);
  assert.deepEqual(sheet(wb, 'lines').rows[1].slice(3), ['حليب', 20, 6, 0, 120]);
  assert.deepEqual(sheet(wb, 'purchases').rows[1].slice(2), ['شراء', 'شركة النور', 400, 150, 250, '']);
  assert.deepEqual(sheet(wb, 'expenses').rows[1].slice(1), ['إيجار', 300, 'ديسمبر']);
  // كل المدة، وأوراق مختارة فقط، وبلا تكلفة لمن لا يراها
  const all = buildWorkbook(data, { sheets: ['sales', 'products'], showCost: false });
  assert.deepEqual(all.map((s) => s.id), ['products', 'sales']);
  assert.equal(sheet(all, 'sales').rows.length, 4);
  assert.equal(sheet(all, 'products').rows[1][4], '');
});

test('export periods', () => {
  const now = new Date(2026, 11, 20, 15, 0);
  assert.equal(new Date(exportRange('month', now).from).getDate(), 1);
  assert.equal(new Date(exportRange('3months', now).from).getMonth(), 9);
  assert.equal(new Date(exportRange('year', now).from).getMonth(), 0);
  assert.ok(exportRange('month', now).to > now.toISOString());
  assert.deepEqual(exportRange('all', now), { from: null, to: null });
});

test('backup reminder: weekly without an account, monthly with one, never before the first sale', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const ago = (d) => new Date(now.getTime() - d * 86400000).toISOString();
  assert.equal(backupAdvice({ sales: 0, now }), null);
  assert.equal(backupAdvice({ sales: 5, now }).level, 'warn');
  assert.equal(backupAdvice({ sales: 5, lastBackupAt: ago(3), now }), null);
  assert.equal(backupAdvice({ sales: 5, lastBackupAt: ago(8), now }).level, 'warn');
  assert.equal(backupAdvice({ sales: 5, hasAccount: true, lastBackupAt: ago(8), now }), null);
  assert.equal(backupAdvice({ sales: 5, hasAccount: true, lastBackupAt: ago(31), now }).level, 'info');
  assert.equal(backupAdvice({ sales: 5, hasAccount: true, now }).level, 'info');
  assert.equal(backupAdvice({ sales: 5, snoozedAt: ago(1), now }), null);
  assert.equal(backupAdvice({ sales: 5, snoozedAt: ago(4), now }).level, 'warn');
  assert.equal(daysSince(null, now), null);
  assert.equal(backupAgeText(null, now), 'لم تُحفظ نسخة بعد');
  assert.equal(backupAgeText(ago(0), now), 'آخر نسخة: اليوم');
  assert.equal(backupAgeText(ago(9), now), 'آخر نسخة: قبل 9 يومًا');
});
