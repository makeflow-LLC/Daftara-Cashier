// استيراد فواتير المشتريات من Excel: قراءة الملف كما هو (domain/purchase-file.js) وحفظها ثم التراجع عنها (purchases-repo.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPurchases, parsePurchases, parseDay, matchProducts } from '../src/domain/purchase-file.js';
import { createPurchaseImport, PAID_BEFORE } from '../src/features/tools/purchases-repo.js';
import { device } from './helpers/device.mjs';

const HEAD = ['نوع السطر', 'رقم الفاتورة', 'التاريخ', 'العميل / المورد', 'الباركود', 'اسم الصنف', 'الوحدة', 'الكمية', 'معامل الوحدة', 'السعر', 'الخصم', 'الضريبة', 'الإجمالي', 'حالة الفاتورة', 'ملاحظات'];
const SUB = ['عنوان تفاصيل', '', '', '', 'الباركود', 'اسم الصنف', 'الوحدة'];
const inv = (no, date, who, total, status = 'مرحل') => ['فاتورة', String(no), String(date), who, '', '', '', '', '', '', '', '0', String(total), status];
const item = (no, code, name, unit, qty, price, total, factor = 1) => ['تفصيل', String(no), '', '', code, name, unit, String(qty), String(factor), String(price), '0', '0', String(total), '', ''];
// 46270 = 2026-09-05
const ROWS = [HEAD,
  inv(1, 46270, 'شركة ألف ', 104), SUB,
  item(1, '7290000000011', 'دواء سائل', 'مل', 1000, 0.054, 54),
  item(1, '', 'طعام قطط', 'علبة', 20, 2.5, 50),
  inv(4, 46272, 'شركة باء', 95), SUB,
  item(4, '', 'علف', 'كغم', 22.333, 4.0299, 90), item(4, '', 'هدية', 'وحدة', 3, 0, 0), item(4, '1.0403E33', 'محلول', 'وحدة', 1, 5, 5),
  inv(5, 46280, 'شركه الف', 60), SUB,
  item(5, '7290000000011', 'دواء سائل', 'لتر', 1, 60, 60),
];
const read = (rows, opts = {}) => { const f = findPurchases([{ name: 'x', rows: [['تقرير']] }, { name: 'Bills', rows }]); return parsePurchases(rows, f, { today: '2026-12-26', ...opts }); };

test('purchase file: dates as Excel writes them', () => {
  assert.equal(parseDay('46270'), '2026-09-05');
  assert.equal(parseDay('2026-09-05 00:00:00'), '2026-09-05');
  assert.equal(parseDay('5/9/2026'), '2026-09-05');
  assert.equal(parseDay('9/25/2026'), '2026-09-25');
  assert.equal(parseDay('31/2/2026'), null);
  assert.equal(parseDay('مرحل'), null);
});

test('purchase file: invoice rows with item rows under them, several suppliers in one sheet', () => {
  const r = read(ROWS);
  assert.deepEqual(r.invoices.map((i) => [i.number, i.date, i.total, i.lines.length]), [['1', '2026-09-05', 10400, 2], ['4', '2026-09-07', 9500, 3], ['5', '2026-09-15', 6000, 1]]);
  assert.equal(r.suppliers.length, 2, 'the same company written two ways is one supplier');
  assert.deepEqual([r.suppliers[0].count, r.suppliers[0].total, r.suppliers[0].name], [2, 16400, 'شركة ألف']);
  const med = r.products.find((p) => p.name === 'دواء سائل');
  assert.deepEqual([med.unit, med.fine], ['ml', 6000], '1 litre at 60 = 6 agorot per ml');
  assert.equal(r.invoices[2].lines[0].qty, 1000000, 'the litre is 1000 ml');
  assert.deepEqual(r.skipped, []);
  assert.equal(r.products.find((p) => p.name === 'محلول').barcode, null);
  assert.equal(r.notes.length, 2, 'zero price and the broken barcode');
});

test('purchase file: one row per item, carried invoice cells, any column order', () => {
  const rows = [['المورد', 'تاريخ الفاتورة', 'رقم الفاتورة', 'اسم الصنف', 'الكمية', 'سعر الشراء'],
    ['ألف', '5/9/2026', '10', 'أ', '2', '3'], ['', '', '', 'ب', '1', '4.5'], ['باء', '6/9/2026', '10', 'أ', '1', '3'], ['', '', '', 'المجموع', '4', '13.5']];
  const r = read(rows);
  assert.deepEqual(r.invoices.map((i) => [i.number, i.total, i.lines.length]), [['10', 1050, 2], ['10', 300, 1]]);
  assert.equal(r.products.length, 2);
});

test('purchase file: returns, cancelled, undated and future invoices stay out, and say why', () => {
  const rows = [HEAD, inv(1, 46270, 'ألف', 10, 'ملغاة'), item(1, '', 'أ', 'وحدة', 1, 10, 10), ['مرتجع مشتريات', '2', '46270', 'ألف', '', '', '', '', '', '', '', '', '10'], item(2, '', 'أ', 'وحدة', 1, 10, 10),
    inv(3, '', 'ألف', 10), item(3, '', 'أ', 'وحدة', 1, 10, 10), inv(4, 47000, 'ألف', 10), item(4, '', 'أ', 'وحدة', 1, 10, 10), inv(5, 46271, 'ألف', 9), item(5, '', 'أ', 'وحدة', 1, 10, 10), item(5, '', 'ب', 'وحدة', 0, 10, 0)];
  const r = read(rows);
  assert.deepEqual(r.invoices.map((i) => [i.number, i.total]), [['5', 900]], 'the invoice total is what is owed');
  assert.equal(r.skipped.length, 5);
  assert.equal(findPurchases([{ name: 'x', rows: [['الاسم', 'الجوال'], ['سعيد', '0599']] }]), null);
});

test('purchase file: matching by barcode, carton barcode, then name; litre in the file, ml in the shop', () => {
  const m = matchProducts([{ key: 'a', name: 'x', barcode: '111111', unit: 'liter', fine: 6000000 }, { key: 'b', name: 'y', barcode: '222222', unit: 'piece', fine: 0 }, { key: 'c', name: 'طعام قطة', barcode: null, unit: 'piece', fine: 900000 }, { key: 'd', name: 'new', barcode: null, unit: 'piece', fine: 1 }],
    [{ id: 1, name: 'q', unit: 'ml', fine: 6000, codes: ['111111'], packs: [] }, { id: 2, name: 'w', unit: 'piece', fine: 0, codes: [null], packs: [{ barcode: '222222', factor: 24000 }] }, { id: 3, name: 'طعام قطه', unit: 'piece', fine: 90000, codes: [], packs: [] }]);
  assert.deepEqual(m.get('a'), { id: 1, ratio: 1000000, odd: false });
  assert.deepEqual([m.get('b').id, m.get('b').ratio], [2, 24000]);
  assert.deepEqual([m.get('c').id, m.get('c').odd], [3, true]);
  assert.equal(m.has('d'), false);
});

const importer = (t, extra = {}) => createPurchaseImport({ db: t.db, store: t.store, inventory: t.inventory, getContext: () => t.ctx, clock: t.clock, ...extra });
const byName = async (t, name) => (await t.products.list()).find((p) => p.name === name);

test('purchase import: stock, supplier balances and books; the same file twice adds nothing', async () => {
  const t = await device({ time: { now: '2026-12-26T10:00:00Z' } });
  const x = importer(t), file = read(ROWS);
  const p = await x.plan(file);
  assert.deepEqual(p.suppliers.map((s) => [s.count, s.total, s.id]), [[2, 16400, null], [1, 9500, null]]);
  const r = await x.run(file, { paid: new Map([[p.suppliers[0].key, 12000]]) });
  assert.deepEqual([r.invoices, r.lines, r.products, r.suppliers, r.total, r.owed], [3, 6, 5, 2, 25900, 13900]);
  assert.equal(await t.qty(await byName(t, 'دواء سائل')), 2000000);
  const med = await byName(t, 'دواء سائل');
  assert.deepEqual([med.unit, med.cost_price, med.cost_milli], ['ml', 6, 5700], 'average of 54 and 60 per litre');
  assert.deepEqual((await t.inventory.suppliers()).map((s) => s.balance), [9500, 4400]);
  const invoices = (await t.db.invoices.toArray()).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  assert.deepEqual(invoices.map((i) => [i.total, i.paid]), [[10400, 10400], [9500, 0], [6000, 1600]], 'oldest paid first');
  assert.equal(invoices[0].created_at.slice(0, 10), '2026-09-05');
  assert.equal(await t.db.payments.count(), 0, 'no drawer or bank money moved');
  await t.books();
  const again = await x.run(file, {});
  assert.deepEqual([again.invoices, again.again], [0, 3]);
  assert.equal(await t.qty(med), 2000000);
});

test('purchase import: undo takes everything back; what was sold from stays', async () => {
  const t = await device({ time: { now: '2026-12-26T10:00:00Z' } });
  const x = importer(t), file = read(ROWS);
  const p = await x.plan(file);
  await x.run(file, { paid: new Map(p.suppliers.map((s) => [s.key, s.total])) });
  const food = await byName(t, 'طعام قطط');
  await t.sell({ ...food, sell_price: 400 }, 2000);
  const r = await x.undo();
  assert.deepEqual([r.removed, r.kept], [2, 1], 'invoice 1 holds the food that was sold');
  assert.equal(await t.qty(food), 18000);
  assert.deepEqual((await t.inventory.suppliers()).map((s) => [s.name, s.balance]), [['شركة ألف', 0]]);
  await t.books();
  assert.equal(await x.last(), null);
  const back = await x.run(file, {});
  assert.deepEqual([back.invoices, back.again], [2, 1], 'the undone ones can come in again');
  await t.books();
});

test('purchase import: quantities already entered by hand are not doubled, and undo leaves them alone', async () => {
  const t = await device({ time: { now: '2026-12-26T10:00:00Z' } });
  const { product } = await t.products.save({ name: 'طعام قطط', unit: 'piece', sell_price: 400, cost_price: 260, currency: 'ILS' }, { qty: 15000 });
  const before = await t.books();
  const x = importer(t), file = read(ROWS);
  assert.equal((await x.plan(file)).stocked, 1);
  // ما كُتبت كميته هنا يبقى، والباقي يدخل
  await x.run(file, {});
  assert.deepEqual([await t.qty(product), await t.qty(await byName(t, 'دواء سائل')), await t.qty(await byName(t, 'علف'))], [15000, 2000000, 22333]);
  assert.equal((await t.products.get(product.id)).cost_price, 260);
  assert.equal((await t.books()).net, before.net);
  const back = await x.undo();
  assert.deepEqual([back.removed, back.kept, await t.qty(product)], [3, 0, 15000]);
  await t.books();
  // بضاعة وصلت بعد كتابة الكمية ليست محسوبة فيها
  const later = read([HEAD, inv(9, 46382, 'شركة ألف', 25), item(9, '', 'طعام قطط', 'علبة', 10, 2.5, 25)], { today: '2027-01-30' });
  assert.equal((await x.plan(later)).stocked, 0);

  await x.run(file, { counted: true });
  assert.equal(await t.qty(product), 15000);
  assert.equal((await t.products.get(product.id)).cost_price, 260);
  assert.equal(await t.qty(await byName(t, 'دواء سائل')), 0);
  assert.equal((await byName(t, 'دواء سائل')).cost_price, 6);
  assert.equal((await t.inventory.supplierTotals()).total, 25900);
  const mid = await t.books();
  assert.equal(mid.bal.get('inventory'), before.bal.get('inventory'));
  assert.equal(mid.net, before.net, 'no false profit or loss');
  const r = await x.undo();
  assert.deepEqual([r.removed, r.kept], [3, 0]);
  assert.equal(await t.qty(product), 15000);
  assert.equal((await t.db.products.get(product.id)).cost_price, 260);
  assert.deepEqual(await t.inventory.suppliers(), []);
  await t.books();
});

test('purchase import: an existing supplier keeps his recorded balance; a locked year stays closed', async () => {
  const t = await device({ time: { now: '2026-12-26T10:00:00Z' } });
  const s = await t.store.put('suppliers', { name: 'شركة الف' });
  await t.store.append('supplier_entries', { supplier_id: s.id, type: 'opening', amount: 5000 });
  const x = importer(t, { lock: () => ({ day: '2026-09-06', end: '2026-09-06T21:00:00.000Z' }) }), file = read(ROWS);
  const p = await x.plan(file);
  assert.equal(p.locked.length, 1);
  const mine = p.suppliers.find((q) => q.id === s.id);
  assert.deepEqual([mine.balance, mine.total], [5000, 6000]);
  await x.run(file, { paid: new Map([[mine.key, mine.total]]) });
  const e = await t.db.supplier_entries.where('supplier_id').equals(s.id).toArray();
  assert.equal(e.reduce((a, q) => a + q.amount, 0), 5000);
  assert.ok(e.some((q) => q.note === PAID_BEFORE));
  await t.books();
});
