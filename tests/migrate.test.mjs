// النقل من الأصيل الذهبي: قراءة ما يصدّره (xls القديم، HTML، نص بترميز ويندوز العربي)، فهم أعمدته،
// والحفظ: لا تكرار عند إعادة النقل، ما له حركات لا يُمسّ، التراجع يعيد كل شيء، والدفاتر تبقى متوازنة.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import { stockCost } from '../src/domain/stock.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Dexie from 'dexie';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createProductRepo } from '../src/features/products/repo.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createAccountingRepo } from '../src/features/accounting/repo.js';
import { createMigrateRepo } from '../src/features/tools/migrate-repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { readTable, readBiff, readHtmlTable, decodeText } from '../src/domain/files.js';
import { trialBalance, balances } from '../src/domain/accounting.js';
import { ledgerView } from '../src/domain/ledger.js';
import {
  ITEM_FIELDS, PARTY_FIELDS, MIGRATE_NOTE, cleanNumber, parseNumber, cleanCode, cleanPhone, guessMapping, findHeaderRow, analyzeTable, bestTable, guessByContent,
  isTotalRow, unitOf, rowsToItems, rowsToParties, planItems, planParties,
} from '../src/domain/migrate.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

// ترميز ويندوز العربي (1256) للاختبار: عكس ما يقرؤه TextDecoder
const CP1256 = new Map(Array.from({ length: 128 }, (_, i) => [new TextDecoder('windows-1256').decode(new Uint8Array([i + 128])), i + 128]));
const cp1256 = (s) => Uint8Array.from([...s].map((ch) => (ch.charCodeAt(0) < 128 ? ch.charCodeAt(0) : CP1256.get(ch) ?? 63)));
const u16 = (v) => [v & 255, (v >>> 8) & 255];
const f64 = (v) => [...new Uint8Array(new Float64Array([v]).buffer)];
const rec = (id, data) => [...u16(id), ...u16(data.length), ...data];

// ---------- قراءة الملفات ----------
test('xls (Excel 97-2003) exported by a real spreadsheet program: text, numbers, a 12,000-character cell', () => {
  const rows = readTable(fixture('aseel-items.xls'), 'دليل المواد.xls');
  assert.deepEqual(rows[0], ['شركة النور التجارية']);
  assert.deepEqual(rows[2], ['رمز المادة', 'اسم المادة', 'الباركود', 'المجموعة', 'الوحدة', 'سعر الكلفة', 'سعر المستهلك', 'سعر الجملة', 'الكمية', 'الوحدة الثانية', 'التعادل']);
  assert.deepEqual(rows[3], ['0101', 'أرز مصري 1 كغ', '6221000000018', 'تموين', 'كغ', '4.25', '5.5', '5', '120']);
  assert.deepEqual(rows[4].slice(5), ['9', '11.75', '10.5', '36.5', 'كرتونة', '12']);
  assert.equal(rows[5][8], '-4');
  assert.equal(rows[6][5], '12.333');
  // نص أطول من سجل واحد في الملف (يمتد على سجلات CONTINUE)
  assert.ok(rows[7][1].startsWith('ملاحظة طويلة نص طويل جدًا') && rows[7][1].length > 11000 && /^[؀-ۿ ]+$/.test(rows[7][1]));
  assert.equal(rows[9][0], 'المجموع');
  assert.equal(rows.length, 10);
});

test('xls: a truncated or foreign file fails with a clear message, never garbage', () => {
  assert.throws(() => readTable(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'x.xls'), /xlsx/);
  const cut = fixture('aseel-items.xls').subarray(0, 3000);
  assert.throws(() => readTable(cut, 'x.xls'), /xlsx/);
});

test('BIFF without a container, as old programs write it: BIFF2 and BIFF5 records, Arabic in Windows-1256', () => {
  const label2 = (r, c, s) => { const b = cp1256(s); return rec(0x0004, [...u16(r), ...u16(c), 0, 0, 0, b.length, ...b]); };
  const biff2 = Uint8Array.from([
    ...rec(0x0009, [2, 0, 0x10, 0]),
    ...label2(0, 0, 'اسم المادة'), ...label2(0, 1, 'السعر'), ...label2(0, 2, 'الكمية'),
    ...label2(1, 0, 'سكر 1 كغ'), ...rec(0x0003, [...u16(1), ...u16(1), 0, 0, 0, ...f64(5.5)]), ...rec(0x0002, [...u16(1), ...u16(2), 0, 0, 0, ...u16(40)]),
    ...rec(0x000a, []),
  ]);
  assert.deepEqual(readTable(biff2, 'مواد.xls'), [['اسم المادة', 'السعر', 'الكمية'], ['سكر 1 كغ', '5.5', '40']]);

  const label5 = (r, c, s) => { const b = cp1256(s); return rec(0x0204, [...u16(r), ...u16(c), 0, 0, ...u16(b.length), ...b]); };
  const rk = (v) => { const n = (Math.round(v * 100) << 2) | 3; return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; };
  const str = cp1256('زيت');
  const biff5 = Uint8Array.from([
    ...rec(0x0809, [0, 5, 5, 0, 0, 0, 0, 0]), ...rec(0x0042, u16(1252)), ...rec(0x000a, []),
    ...rec(0x0809, [0, 5, 0x10, 0, 0, 0, 0, 0]),
    ...label5(0, 0, 'الصنف'), ...label5(0, 1, 'مدين'), ...label5(0, 2, 'دائن'),
    ...label5(1, 0, 'أحمد'), ...rec(0x0203, [...u16(1), ...u16(1), 0, 0, ...f64(1250.75)]),
    ...rec(0x027e, [...u16(1), ...u16(2), 0, 0, ...rk(12.5)]),
    ...rec(0x00bd, [...u16(2), ...u16(1), 0, 0, ...rk(3), 0, 0, ...rk(-4.25), ...u16(2)]),
    ...rec(0x0006, [...u16(2), ...u16(0), 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]), ...rec(0x0207, [...u16(str.length), ...str]),
    ...rec(0x000a, []),
  ]);
  assert.deepEqual(readBiff(biff5), [['الصنف', 'مدين', 'دائن'], ['أحمد', '1250.75', '12.5'], ['زيت', '3', '-4.25']]);
});

test('text files: Windows-1256, UTF-16 and UTF-8, with ; or tab', () => {
  assert.deepEqual(readTable(cp1256('اسم المادة;السعر\r\nحليب طازج;6,5\r\n'), 'a.csv'), [['اسم المادة', 'السعر'], ['حليب طازج', '6,5']]);
  const utf16 = [0xff, 0xfe];
  for (const ch of 'الاسم\tالرصيد\nأحمد\t120\n') utf16.push(ch.charCodeAt(0) & 255, ch.charCodeAt(0) >>> 8);
  assert.deepEqual(readTable(Uint8Array.from(utf16), 'a.txt'), [['الاسم', 'الرصيد'], ['أحمد', '120']]);
  assert.deepEqual(readTable(new TextEncoder().encode('﻿الاسم,السعر\nسكر,5'), 'a.csv'), [['الاسم', 'السعر'], ['سكر', '5']]);
  assert.equal(decodeText(cp1256('دليل المواد')), 'دليل المواد');
  assert.equal(decodeText(new TextEncoder().encode('دليل المواد')), 'دليل المواد');
});

test('HTML and XML saved as Excel: tables, colspan, entities, declared charset', () => {
  const html = '<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1256"></head><body><table>'
    + '<tr><td colspan=3><b>أرصدة الزبائن</b></td></tr><tr><th>اسم الحساب</th><th>مدين</th><th>دائن</th></tr>'
    + '<tr><td>أحمد &amp; إخوانه</td><td align=right>1,250.00</td><td>&nbsp;</td></tr><tr><td>محل&#32;البركة<td><td>40.00</tr></table></body></html>';
  assert.deepEqual(readTable(cp1256(html), 'report.xls'), [['أرصدة الزبائن', '', ''], ['اسم الحساب', 'مدين', 'دائن'], ['أحمد & إخوانه', '1,250.00', ''], ['محل البركة', '', '40.00']]);
  assert.deepEqual(readHtmlTable('<TABLE><TR><TD>a<br>b</TD><TD>1</TD></TR></TABLE>'), [['a b', '1']]);
  const xml = '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="a"><Table>'
    + '<Row><Cell><Data ss:Type="String">اسم المادة</Data></Cell><Cell><Data ss:Type="String">السعر</Data></Cell></Row>'
    + '<Row><Cell><Data ss:Type="String">سكر</Data></Cell><Cell ss:Index="3"><Data ss:Type="Number">5.5</Data></Cell></Row></Table></Worksheet></Workbook>';
  assert.deepEqual(readTable(new TextEncoder().encode(xml), 'a.xml'), [['اسم المادة', 'السعر'], ['سكر', '', '5.5']]);
});

// ---------- الأرقام والرموز ----------
test('numbers as reports print them', () => {
  const cases = { '1,234.50': '1234.50', '1.234,50': '1234.50', '(120.00)': '-120.00', '120-': '-120', '-120': '-120', '12.5 ₪': '12.5', '٣٫٥': '3.5', '1,5': '1.5',
    '12,500': '12500', '1 250,75': '1250.75', '1.250.000': '1250000', '1,250.00 دائن': '1250.00', '6.29E+12': '6290000000000.000000' };
  for (const [raw, want] of Object.entries(cases)) assert.equal(cleanNumber(raw), want, raw);
  for (const bad of ['', 'abc', '-', '1/2', 'غير محدد']) assert.equal(cleanNumber(bad), null, bad);
  assert.equal(parseNumber('1,234.567', 2), 123457);
  assert.equal(parseNumber('(40)', 2), -4000);
  assert.equal(parseNumber('36.5', 3), 36500);
  assert.equal(cleanCode('6291003000017.0'), '6291003000017');
  assert.equal(cleanCode('6.291003000017E+12'), '6291003000017');
  assert.equal(cleanCode("'0105"), '0105');
  assert.equal(cleanCode(' ٦٢٢ 1234 '), '6221234');
  assert.equal(cleanPhone('599123456'), '0599123456');
  assert.equal(cleanPhone('0599-123 456'), '0599123456');
  assert.equal(cleanPhone('+970 599 123456'), '+970599123456');
  assert.equal(cleanPhone('0599123456 / 082861234'), '0599123456');
  assert.equal(cleanPhone('لا يوجد'), null);
  assert.ok(isTotalRow('المجموع') && isTotalRow('الإجمالي العام') && isTotalRow('Total') && !isTotalRow('مجموعة أقلام') && !isTotalRow('إجماليات المحل الجديد'.replace('إجماليات', 'جمال')));
  assert.deepEqual(['كغ', 'كيلو غرام', 'KG', 'غرام', 'متر', 'لتر', 'أوقية', 'قطعة', 'علبة', ''].map(unitOf), ['kg', 'kg', 'kg', 'gram', 'meter', 'liter', 'ounce', 'piece', 'piece', 'piece']);
});

// ---------- فهم الأعمدة ----------
test('columns are recognised by Al-Aseel wording, whatever their order', () => {
  const m = guessMapping(['رمز المادة', 'اسم المادة', 'الاسم اللاتيني', 'الباركود', 'اسم المجموعة', 'الوحدة', 'سعر الشراء', 'سعر الجملة', 'سعر المستهلك', 'الرصيد', 'قيمة الرصيد', 'الحد الأدنى'], ITEM_FIELDS);
  assert.deepEqual({ name: m.name, code: m.code, barcode: m.barcode, category: m.category, unit: m.unit, cost: m.cost_price, sell: m.sell_price, qty: m.qty, low: m.low_stock },
    { name: 1, code: 0, barcode: 3, category: 4, unit: 5, cost: 6, sell: 8, qty: 9, low: 11 });
  // عناوين عامة وإنجليزية
  const g = guessMapping(['Item', 'Barcode', 'Price', 'Cost', 'Qty', 'Category'], ITEM_FIELDS);
  assert.deepEqual([g.name, g.barcode, g.sell_price, g.cost_price, g.qty, g.category], [0, 1, 2, 3, 4, 5]);
  const s = guessMapping(['م', 'الصنف', 'السعر', 'الكمية'], ITEM_FIELDS);
  assert.deepEqual([s.name, s.sell_price, s.qty, s.code], [1, 2, 3, -1], 'a row-number column is never taken as the item code');
  const w = guessMapping(['المادة', 'سعر الجملة', 'آخر شراء'], ITEM_FIELDS);
  assert.deepEqual([w.name, w.sell_price, w.cost_price], [0, -1, 2], 'wholesale is not silently taken as the selling price');
  const p = guessMapping(['رقم الحساب', 'اسم الحساب', 'الجوال', 'الرصيد السابق', 'مدين', 'دائن', 'العنوان'], PARTY_FIELDS);
  assert.deepEqual([p.code, p.name, p.phone, p.debit, p.credit, p.balance, p.note], [0, 1, 2, 4, 5, -1, 6]);
  const b = guessMapping(['اسم الزبون', 'رقم الهاتف', 'الرصيد', 'نوع الرصيد'], PARTY_FIELDS);
  assert.deepEqual([b.name, b.phone, b.balance, b.nature], [0, 1, 2, 3]);
});

test('the header row is found under report titles, and a two-line header is merged', () => {
  const rows = readTable(fixture('aseel-items.xls'), 'a.xls');
  assert.equal(findHeaderRow(rows, ITEM_FIELDS), 2);
  const a = analyzeTable(rows, 'items');
  assert.deepEqual([a.headerRow, a.dataStart, a.width], [2, 3, 11]);
  assert.deepEqual([a.mapping.name, a.mapping.sell_price, a.mapping.cost_price, a.mapping.qty, a.mapping.barcode, a.mapping.pack_name, a.mapping.pack_factor], [1, 6, 5, 8, 2, 9, 10]);
  // ميزان مراجعة: «الرصيد» فوق «مدين | دائن»، وقبله الرصيد السابق والحركة — نأخذ الأخير
  const tb = readTable(fixture('aseel-customers.xls'), 'a.xls');
  const t = analyzeTable(tb, 'customer');
  assert.deepEqual([t.headerRow, t.dataStart], [2, 4]);
  assert.equal(t.headers[7], 'الرصيد مدين');
  assert.deepEqual([t.mapping.name, t.mapping.code, t.mapping.phone, t.mapping.debit, t.mapping.credit], [1, 0, 2, 7, 8]);
  // بلا عناوين: الأعمدة تُعرف من محتواها
  const none = analyzeTable([['سكر', '5', '10'], ['أرز', '7', '3']], 'items');
  assert.deepEqual([none.headerRow, none.dataStart, none.mapping.name, none.mapping.sell_price, none.guessed], [-1, 0, 0, 1, true]);
  // صاحب المحل يختار سطر العناوين بيده
  assert.equal(analyzeTable(rows, 'items', 2).mapping.name, 1);
});

// ---------- الأصناف ----------
test('items: prices to minor units, quantities ×1000, units, cartons, totals row and negative stock', () => {
  const rows = readTable(fixture('aseel-items.xls'), 'a.xls');
  const a = analyzeTable(rows, 'items');
  const r = rowsToItems(rows.slice(a.dataStart), a.mapping, { headers: a.headers, offset: a.dataStart + 1 });
  assert.equal(r.items.length, 6);
  assert.deepEqual(r.items[0], { name: 'أرز مصري 1 كغ', barcode: '6221000000018', code: '0101', sell_price: 550, cost_price: 425, qty: 120000, category: 'تموين', unit: 'kg', pack: null, low_stock: null });
  assert.deepEqual(r.items[1].pack, { name: 'كرتونة', factor: 12000 });
  assert.equal(r.items[1].unit, 'liter');
  assert.deepEqual([r.items[2].barcode, r.items[2].qty, r.items[3].cost_price], [null, 0, 1233]);
  assert.equal(r.items[4].name.length, 120, 'a very long name is cut to what a product accepts');
  assert.deepEqual(r.items[5].pack, { name: 'شدّة', factor: 24000 });
  assert.deepEqual({ ...r.stats }, { noPrice: 0, negQty: 1, dupBarcode: 0, withQty: 4, withBarcode: 4, stockCost: 51000 + 32850 + 100 + 10080, stockSell: 66000 + 42888 + 200 + 14400, groups: 0 });
  assert.deepEqual(r.skipped, []);
  // رمز المادة باركودًا لما لا باركود له
  const c = rowsToItems(rows.slice(a.dataStart), a.mapping, { codeAsBarcode: true });
  assert.deepEqual([c.items[2].barcode, c.items[0].barcode], ['0201', '6221000000018']);
});

test('items: grouped reports, repeated headers, duplicates and missing prices', () => {
  const head = ['رمز المادة', 'اسم المادة', 'الباركود', 'سعر المستهلك', 'الكمية'];
  const m = guessMapping(head, ITEM_FIELDS);
  const data = [
    ['المجموعة: ألبان', '', '', '', ''],
    ['1', 'حليب', '7290000066318', '6', '10'],
    ['2', 'لبنة', '7290000066318', '9', '5'],      // باركود مكرر لصنف آخر: يُنقل بلا باركود
    ['3', 'حليب', '7290000066318', '6', '10'],     // نفس الاسم والباركود: مكرر
    head,                                            // العناوين تتكرر في كل صفحة
    ['منظفات', '', '', '', ''],
    ['4', 'صابون', '', '', ''],
    ['5', 'صابون', '', '3', '2'],                   // نفس الاسم بلا باركود يميّزه
    ['', 'ليفة', '', '', ''],                        // صنف ليس له إلا اسمه
    ['', '', '', '15', '15'],
    ['الإجمالي', '', '', '', '17'],
  ];
  const r = rowsToItems(data, m, { headers: head, offset: 4 });
  assert.deepEqual(r.items.map((x) => [x.name, x.barcode, x.category, x.sell_price]), [['حليب', '7290000066318', 'ألبان', 600], ['لبنة', null, 'ألبان', 900], ['صابون', null, 'منظفات', 0], ['ليفة', null, 'منظفات', 0]]);
  assert.deepEqual(r.skipped.map((s) => s.row), [7, 11]);
  assert.deepEqual([r.stats.dupBarcode, r.stats.noPrice, r.stats.groups], [1, 2, 2]);
});

test('items plan: new, updated, unchanged — matched by barcode, then by name', () => {
  const existing = [
    { id: 'a', name: 'حليب', barcode: '111111', sell_price: 600, cost_price: 400, qty: 10000, touched: false },
    { id: 'b', name: 'لبنة', barcode: null, sell_price: 900, cost_price: 0, qty: 0, touched: false },
    { id: 'c', name: 'جبنة', barcode: '333333', sell_price: 1400, cost_price: 1000, qty: 4000, touched: true },
  ];
  const item = (name, barcode, sell, cost, qty) => ({ name, barcode, sell_price: sell, cost_price: cost, qty, category: null, unit: 'piece', pack: null, low_stock: null });
  const file = [item('حليب طازج', '111111', 650, 400, 12000), item('لَبنة', '222222', 900, 700, 6000), item('جبنة', '333333', 1400, 1000, 9000), item('زيت', '444444', 1100, 900, 3000), item('كرتونة عصير', '999999', 5000, 0, 0)];
  const p = planItems(file, existing, { hasQty: true, packBarcodes: ['999999'] });
  assert.deepEqual(p.add.map((x) => x.name), ['زيت']);
  assert.deepEqual(p.change.map((c) => [c.id, c.set, c.qtyDiff]), [['a', { sell_price: 650 }, 2000], ['b', { cost_price: 700, barcode: '222222' }, 6000]]);
  assert.deepEqual([p.same, p.keptQty], [1, 1], 'a product with sales keeps its stock; a carton barcode is never added as a product');
  // بلا عمود كمية لا تُمسّ الكميات، وبلا «حدّث الموجود» لا يتغيّر شيء
  assert.deepEqual(planItems(file, existing, { hasQty: false }).change.map((c) => c.qtyDiff), [0, 0]);
  const off = planItems(file, existing, { update: false, hasQty: true });
  assert.deepEqual([off.add.length, off.change.length, off.same], [2, 0, 3]);
  // سطران لا يأخذان الصنف نفسه، ولا يُضاف باركود موجود مرتين
  const twice = planItems([item('جبنة', null, 1, 1, 0), item('جبنة بيضاء', '333333', 2, 2, 0)], existing, {});
  assert.deepEqual([twice.add.length, twice.change.length, twice.same], [0, 1, 1]);
});

// ---------- الزبائن والموردون ----------
test('parties: debit and credit columns, and whose debt it is', () => {
  const tb = readTable(fixture('aseel-customers.xls'), 'a.xls');
  const t = analyzeTable(tb, 'customer');
  const c = rowsToParties(tb.slice(t.dataStart), t.mapping, { kind: 'customer', headers: t.headers });
  assert.equal(c.list.length, 8);
  assert.deepEqual(c.list[0], { ref: 'c:1201', code: '1201', name: 'أحمد سالم', phone: '0599100200', note: null, balance: 10000 });
  assert.equal(c.list[1].balance, -4000, 'a customer in credit is owed by the shop');
  assert.equal(c.list[5].balance, 0);
  assert.deepEqual([c.stats.owed, c.stats.credit, c.stats.withBalance, c.stats.signKnown, c.stats.autoFlipped], [142500, 4000, 7, true, false]);
  // الملف نفسه لحساب الموردين: الدائن هو ما على المحل
  const s = rowsToParties(tb.slice(t.dataStart), t.mapping, { kind: 'supplier' });
  assert.deepEqual([s.list[0].balance, s.list[1].balance, s.stats.owed], [-10000, 4000, 4000]);
  assert.equal(rowsToParties(tb.slice(t.dataStart), t.mapping, { kind: 'customer', onlyWithBalance: true }).list.length, 7);
});

test('parties: one balance column — a word beside the number, a nature column, or the sign alone', () => {
  const head = ['اسم المورد', 'رقم الجوال', 'الرصيد', 'نوع الرصيد'];
  const m = guessMapping(head, PARTY_FIELDS);
  const worded = rowsToParties([['شركة الألبان', '0599700800', '1,850.50 دائن', ''], ['مصنع الوفاء', '', '120.00 مدين', '']], m, { kind: 'supplier' });
  assert.deepEqual(worded.list.map((p) => p.balance), [185050, -12000]);
  assert.deepEqual(rowsToParties([['أحمد', '', '300', 'مدين'], ['سالم', '', '50', 'دائن']], m, { kind: 'customer' }).list.map((p) => p.balance), [30000, -5000]);
  // إشارة فقط: الأغلب هو الدين (تقرير يكتب أرصدة الموردين بالسالب)
  const signed = rowsToParties([['أ', '', '-500', ''], ['ب', '', '-250', ''], ['ج', '', '40', '']], m, { kind: 'supplier' });
  assert.deepEqual([signed.list.map((p) => p.balance), signed.stats.autoFlipped, signed.stats.signKnown], [[50000, 25000, -4000], true, false]);
  const plain = rowsToParties([['أ', '', '500', ''], ['ب', '', '(20.00)', '']], m, { kind: 'customer' });
  assert.deepEqual([plain.list.map((p) => p.balance), plain.stats.autoFlipped], [[50000, -2000], false]);
  assert.deepEqual(rowsToParties([['أ', '', '500', '']], m, { kind: 'customer', flip: true }).list[0].balance, -50000);
  // بلا عمود رصيد: أسماء فقط. والاسم المكرر يُتخطّى.
  const names = rowsToParties([['أحمد'], ['سالم'], ['أحمد'], ['المجموع']], { ...m, phone: -1, balance: -1, nature: -1 }, {});
  assert.deepEqual([names.list.length, names.skipped.length, names.stats.hasBalance], [2, 1, false]);
});

test('parties plan: matched by the saved account code, then by name; touched balances are kept', () => {
  const existing = [
    { id: 'a', name: 'أحمد سالم', ref: 'c:1201', phone: null, balance: 10000, touched: false },
    { id: 'b', name: 'محل البركة', ref: null, phone: '0599', balance: 5000, touched: true },
    { id: 'c', name: 'يوسف', ref: null, phone: null, balance: 0, touched: false },
  ];
  const p = planParties([
    { ref: 'c:1201', name: 'أحمد سالم أبو خالد', phone: '0599100200', balance: 12500 },
    { ref: 'c:1202', name: 'محل البركه', phone: null, balance: 9000 },
    { ref: 'c:1203', name: 'يوسف', phone: null, balance: 0 },
    { ref: 'c:1204', name: 'جديد', phone: null, balance: -300 },
  ], existing);
  assert.deepEqual(p.add.map((x) => x.name), ['جديد']);
  assert.deepEqual(p.change.map((c) => [c.id, c.diff, c.phone]), [['a', 2500, '0599100200']]);
  assert.deepEqual([p.same, p.kept], [1, 1]);
});

// ---------- الحفظ ----------
let n = 0;
async function setup() {
  const db = createDb(Dexie, `mig-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const settings = {};
  await store.put('payment_methods', { name: 'نقدًا', kind: 'cash', sort: 0 });
  const inventory = createInventoryRepo(deps);
  const customers = createCustomerRepo(deps);
  return {
    db, store, inventory, customers, products: createProductRepo(deps),
    accounting: createAccountingRepo({ ...deps, getSettings: () => settings, saveSettings: async (p) => { Object.assign(settings, p); }, inventory, customers }),
    migrate: createMigrateRepo({ db, store, clock, getCurrency: () => 'ILS' }),
  };
}
async function books(t) {
  t.accounting.invalidate();
  const b = await t.accounting.books();
  for (const e of b.entries) assert.equal(e.lines.reduce((a, l) => a + l.debit, 0), e.lines.reduce((a, l) => a + l.credit, 0), e.memo);
  assert.ok(trialBalance(b.entries, b.chart).balanced, 'trial balance');
  const bal = balances(b.entries);
  return { inventory: bal.get('inventory') || 0, ar: bal.get('ar') || 0, ap: -(bal.get('ap') || 0) || 0, capital: -(bal.get('capital') || 0) || 0, all: bal };
}
const fileItems = () => {
  const rows = readTable(fixture('aseel-items.xls'), 'a.xls');
  const a = analyzeTable(rows, 'items');
  return rowsToItems(rows.slice(a.dataStart), a.mapping, { headers: a.headers }).items;
};

test('import items: products, categories, opening stock at cost, cartons — and the books agree', async () => {
  const t = await setup();
  const seen = [];
  const r = await t.migrate.importItems(fileItems(), { hasQty: true, onProgress: (d, total) => seen.push([d, total]) });
  assert.deepEqual(r, { added: 6, updated: 0, same: 0, keptQty: 0 });
  assert.deepEqual(seen, [[6, 6]]);
  const list = await t.products.list();
  assert.equal(list.length, 6);
  const rice = list.find((p) => p.name === 'أرز مصري 1 كغ');
  assert.deepEqual([rice.barcode, rice.sell_price, rice.cost_price, rice.qty, rice.avg_cost, rice.unit, rice.currency], ['6221000000018', 550, 425, 120000, 425, 'kg', 'ILS']);
  const cats = await t.products.categories();
  assert.deepEqual(cats.map((c) => c.name), ['تموين', 'منظفات', 'مشروبات']);
  assert.equal(rice.category_id, cats[0].id);
  const oil = await t.products.get(list.find((p) => p.name === 'زيت ذرة 1 لتر').id);
  assert.deepEqual(oil.units.map((u) => [u.name, u.factor]), [['كرتونة', 12000]]);
  const moves = await t.db.movements.toArray();
  assert.deepEqual([moves.length, moves.every((m) => m.type === 'opening' && m.note === MIGRATE_NOTE && m.qty > 0)], [4, true]);
  const b = await books(t);
  assert.equal(b.inventory, 51000 + 32850 + 100 + 10080);
  assert.equal(b.capital, b.inventory, 'opening stock is capital, not profit');
  // كل شيء في قائمة الرفع (المزامنة تحمله للأجهزة الأخرى)
  assert.equal(await t.db.outbox.where('table').equals('products').count(), 6);
  // الباركود الحقيقي يذهب للكتالوج المشترك
  assert.equal((await t.db.meta.get('catalogQueue')).value.length, 4);
});

test('importing the same file again changes nothing; a corrected file updates what is untouched', async () => {
  const t = await setup();
  await t.migrate.importItems(fileItems(), { hasQty: true });
  assert.deepEqual(await t.migrate.importItems(fileItems(), { hasQty: true }), { added: 0, updated: 0, same: 6, keptQty: 0 });
  assert.equal((await t.products.list()).length, 6);
  assert.equal((await t.db.movements.count()), 4);

  // صاحب المحل باع من الكولا، ثم أعاد النقل بملف مصحَّح
  const list = await t.products.list();
  const cola = list.find((p) => p.name === 'كولا 330 مل');
  await t.store.append('movements', { product_id: cola.id, type: 'sale', qty: -2000, unit_cost: 210 });
  const next = fileItems().map((x) => ({ ...x }));
  next.find((x) => x.name === 'كولا 330 مل').qty = 100000;                                             // له بيع: كميته تبقى
  Object.assign(next.find((x) => x.name === 'أرز مصري 1 كغ'), { qty: 90000, sell_price: 600, cost_price: 450 }); // لم يُمسّ: الملف يفوز
  next.find((x) => x.name === 'صابون نابلسي').barcode = '6251234567890';                                // كان بلا باركود
  next.find((x) => x.name === 'شامبو 400 مل').qty = 7000;                                              // كان صفرًا
  const r = await t.migrate.importItems(next, { hasQty: true });
  assert.deepEqual(r, { added: 0, updated: 3, same: 2, keptQty: 1 });
  const after = new Map((await t.products.list()).map((p) => [p.name, p]));
  assert.equal(after.get('كولا 330 مل').qty, 46000);
  assert.deepEqual([after.get('أرز مصري 1 كغ').qty, after.get('أرز مصري 1 كغ').sell_price, after.get('أرز مصري 1 كغ').cost_price, after.get('أرز مصري 1 كغ').avg_cost], [90000, 600, 450, 450]);
  assert.equal(after.get('صابون نابلسي').barcode, '6251234567890');
  assert.equal(after.get('شامبو 400 مل').qty, 7000);
  assert.equal((await t.db.price_history.toArray()).filter((h) => h.reason === 'import').length, 1);
  assert.equal((await t.products.list()).length, 6);
  const b = await books(t);
  assert.equal(b.inventory, [...after.values()].reduce((a, p) => a + stockCost(p), 0));
});

test('import customers and suppliers: one «previous balance» entry each, statements and books agree', async () => {
  const t = await setup();
  const tb = readTable(fixture('aseel-customers.xls'), 'a.xls');
  const a = analyzeTable(tb, 'customer');
  const cust = rowsToParties(tb.slice(a.dataStart), a.mapping, { kind: 'customer' }).list;
  const r = await t.migrate.importParties('customer', cust);
  assert.deepEqual(r, { added: 8, updated: 0, same: 0, kept: 0, owed: 142500 });
  const list = await t.customers.list();
  assert.deepEqual([list.length, list[0].balance, (await t.customers.totals()).total], [8, 36250, 142500]);
  const ahmad = await t.customers.get(list.find((c) => c.name === 'أحمد سالم').id);
  assert.deepEqual([ahmad.phone, ahmad.source, ahmad.external_ref, ahmad.balance], ['0599100200', 'aseel', 'c:1201', 10000]);
  assert.deepEqual(ahmad.entries.map((e) => [e.type, e.amount, e.note]), [['opening', 10000, MIGRATE_NOTE]]);
  assert.equal((await t.db.customer_entries.count()), 7, 'no entry for a zero balance');

  const sup = [{ ref: 'n:a', name: 'شركة الألبان', phone: '0599700800', note: 'غزة', balance: 185050 }, { ref: 'n:b', name: 'مصنع الوفاء', phone: null, note: null, balance: -12000 }];
  assert.deepEqual(await t.migrate.importParties('supplier', sup), { added: 2, updated: 0, same: 0, kept: 0, owed: 185050 });
  const ss = await t.inventory.suppliers();
  assert.deepEqual(ss.map((s) => [s.name, s.balance, s.note]), [['شركة الألبان', 185050, 'غزة'], ['مصنع الوفاء', -12000, null]]);
  const b = await books(t);
  assert.deepEqual([b.ar, b.ap], [142500 - 4000, 185050 - 12000]);

  // إعادة النقل لا تكرر؛ رصيد من لم يُمسّ يُصحَّح، ومن دفع بعد النقل يبقى رصيده
  await t.customers.recordPayment(ahmad.id, 3000);
  const again = cust.map((p) => ({ ...p }));
  again[0].balance = 99900;   // أحمد: له دفعة هنا
  again[2].balance = 20000;   // لم يُمسّ: 175 ← 200
  again[5].balance = 1500;    // كان صفرًا
  const r2 = await t.migrate.importParties('customer', again);
  assert.deepEqual(r2, { added: 0, updated: 2, same: 5, kept: 1, owed: 0 });
  const map = new Map((await t.customers.list()).map((c) => [c.name, c.balance]));
  assert.deepEqual([map.size, map.get('أحمد سالم'), map.get('خالد أبو شمالة'), map.get('أم محمد')], [8, 7000, 20000, 1500]);
  // من أُضيف بيده قبل النقل يُطابَق بالاسم ولا يتكرر
  const manual = await t.inventory.saveSupplier({ name: 'تاجر الجملة', opening: 5000 });
  assert.deepEqual(await t.migrate.importParties('supplier', [{ ref: 'n:x', name: 'تاجر الجمله', phone: '0598111222', note: null, balance: 8000 }]), { added: 0, updated: 1, same: 0, kept: 0, owed: 0 });
  const m2 = await t.inventory.supplier(manual.id);
  assert.deepEqual([m2.balance, m2.phone], [8000, '0598111222']);
  await books(t);
});

test('undo the last import: what it added is removed and its balances reversed; what was used stays', async () => {
  const t = await setup();
  const mine = await t.products.save({ name: 'صنف قديم', sell_price: 500, cost_price: 300 }, { qty: 5000 });
  const before = await books(t);
  assert.equal(await t.migrate.last('items'), null);
  await t.migrate.importItems(fileItems(), { hasQty: true });
  assert.equal((await t.migrate.last('items')).count, 6);
  const cola = (await t.products.list()).find((p) => p.name === 'كولا 330 مل');
  await t.store.append('movements', { product_id: cola.id, type: 'sale', qty: -1000, unit_cost: 210 });
  assert.deepEqual(await t.migrate.undo('items'), { removed: 5, kept: 1 });
  const left = await t.products.list();
  assert.deepEqual(left.map((p) => p.name).sort(), ['صنف قديم', 'كولا 330 مل'].sort());
  assert.equal(left.find((p) => p.id === mine.product.id).qty, 5000);
  assert.equal(await t.migrate.last('items'), null);
  const mid = await books(t);
  assert.equal(mid.inventory, before.inventory + Math.round((47000 * 210) / 1000), 'only the product that was sold keeps its stock');
  // بعد التراجع يُنقل الملف من جديد بلا تعارض في الباركود
  assert.equal((await t.migrate.importItems(fileItems(), { hasQty: true })).added, 5);

  const cust = [{ ref: 'c:1', name: 'أحمد', phone: null, note: null, balance: 10000 }, { ref: 'c:2', name: 'سالم', phone: null, note: null, balance: -2000 }, { ref: 'c:3', name: 'خالد', phone: null, note: null, balance: 700 }];
  await t.migrate.importParties('customer', cust);
  const khaled = (await t.customers.list()).find((c) => c.name === 'خالد');
  await t.customers.addDebt(khaled.id, 300, 'بضاعة');
  assert.deepEqual(await t.migrate.undo('customer'), { removed: 2, kept: 1 });
  assert.deepEqual((await t.customers.list()).map((c) => [c.name, c.balance]), [['خالد', 1000]]);
  assert.equal((await books(t)).ar, 1000, 'removed customers leave no debt behind in the books');
  // قيد العكس يُخفي القيد الأصلي في الكشف (ملغى) ولا يظهر هو
  const gone = (await t.db.customers.toArray()).find((c) => c.name === 'أحمد');
  const view = ledgerView(await t.db.customer_entries.where('customer_id').equals(gone.id).toArray());
  assert.deepEqual(view.map((e) => [e.cancelled, e.balance]), [[true, 0]]);

  await t.migrate.importParties('supplier', [{ ref: 'n:s', name: 'مورد', phone: null, note: null, balance: 5000 }]);
  assert.deepEqual(await t.migrate.undo('supplier'), { removed: 1, kept: 0 });
  assert.deepEqual([(await t.inventory.suppliers()).length, (await books(t)).ap], [0, 0]);
  assert.deepEqual(await t.migrate.undo('supplier'), { removed: 0, kept: 0 });
});

test('a large file is saved in batches and reports progress', async () => {
  const t = await setup();
  const items = Array.from({ length: 450 }, (_, i) => ({ name: `صنف ${i}`, barcode: String(6290000000000 + i), code: null, sell_price: 200 + i, cost_price: 100 + i, qty: (i % 5) * 1000, category: `مجموعة ${i % 3}`, unit: 'piece', pack: null, low_stock: null }));
  const steps = [];
  const r = await t.migrate.importItems(items, { hasQty: true, onProgress: (d) => steps.push(d) });
  assert.equal(r.added, 450);
  assert.deepEqual(steps, [100, 200, 300, 400, 450]);
  assert.deepEqual([(await t.products.list()).length, (await t.products.categories()).length], [450, 3]);
  assert.deepEqual(await t.migrate.undo('items'), { removed: 450, kept: 0 });
  assert.equal((await books(t)).inventory, 0);
});

// ---------- استيراد أصناف من ملف Excel عادي (الوجه الثاني للمعالج نفسه) ----------
test('excel import: the app template and a messy shop file are both understood', () => {
  // نموذج التطبيق وملف «تصدير الأصناف»
  const tpl = analyzeTable([['الاسم', 'الباركود', 'سعر البيع', 'سعر التكلفة', 'الكمية', 'التصنيف'], ['سكر 1 كغم', '6291003000017', '5', '4', '20', 'تموين']], 'items');
  assert.deepEqual([tpl.headerRow, tpl.mapping.name, tpl.mapping.barcode, tpl.mapping.sell_price, tpl.mapping.cost_price, tpl.mapping.qty, tpl.mapping.category], [0, 0, 1, 2, 3, 4, 5]);
  // ملف محل: عنوان فوق الجدول، أعمدة بترتيب آخر، أرقام عربية وفواصل آلاف، وسطر مجموع
  const rows = [['محل البركة'], ['قائمة الأصناف'], ['م', 'الصنف', 'القسم', 'الكمية', 'سعر الشراء', 'سعر البيع', 'باركود'],
    ['1', 'حليب نيدو', 'ألبان', '١٢', '20', '25.5', '6291003000017'], ['2', 'خبز', '', '', '', '3', ''], ['3', 'ثلاجة', 'أجهزة', '2', '1,200.00', '1,500', ''], ['', 'المجموع', '', '14', '', '', '']];
  const a = analyzeTable(rows, 'items');
  assert.equal(a.headerRow, 2);
  const { items } = rowsToItems(rows.slice(a.dataStart), a.mapping, { headers: a.headers });
  assert.deepEqual(items.map((i) => [i.name, i.barcode, i.sell_price, i.cost_price, i.qty, i.category]), [
    ['حليب نيدو', '6291003000017', 2550, 2000, 12000, 'ألبان'], ['خبز', null, 300, 0, 0, null], ['ثلاجة', null, 150000, 120000, 2000, 'أجهزة']]);
});

test('excel import: a workbook with several sheets — the one holding the products is picked', () => {
  const cover = { name: 'تعليمات', rows: [['املأ ورقة الأصناف ثم احفظ الملف'], ['لا تغيّر العناوين']] };
  const debts = { name: 'ديون', rows: [['اسم الزبون', 'الرصيد'], ['أحمد', '100'], ['سعيد', '50'], ['منى', '20'], ['علي', '10']] };
  const items = { name: 'الأصناف', rows: [['الصنف', 'سعر البيع', 'الكمية'], ['سكر', '5', '3'], ['رز', '7', '1']] };
  assert.equal(bestTable([cover, debts, items], 'items'), 2);
  assert.equal(bestTable([cover, debts, items], 'customer'), 1);
  assert.equal(bestTable([cover], 'items'), 0);
});

test('excel import: opening stock carries its own note, re-import never duplicates, undo removes it', async () => {
  const t = await setup();
  const items = [{ name: 'سكر', barcode: null, sell_price: 500, cost_price: 400, qty: 3000, category: 'تموين', unit: 'piece', pack: null, low_stock: null },
    { name: 'رز', barcode: '6221000000018', sell_price: 700, cost_price: 0, qty: 0, category: null, unit: 'kg', pack: null, low_stock: null }];
  assert.deepEqual(await t.migrate.importItems(items, { hasQty: true, note: 'استيراد من Excel' }), { added: 2, updated: 0, same: 0, keptQty: 0 });
  assert.deepEqual((await t.db.movements.toArray()).map((m) => [m.type, m.qty, m.note]), [['opening', 3000, 'استيراد من Excel']]);
  // الملف نفسه بسعر جديد: يتحدّث ولا يتكرر
  items[0] = { ...items[0], sell_price: 550 };
  assert.deepEqual(await t.migrate.importItems(items, { hasQty: true, note: 'استيراد من Excel' }), { added: 0, updated: 1, same: 1, keptQty: 0 });
  assert.deepEqual((await t.products.list()).map((p) => [p.name, p.sell_price]).sort(), [['رز', 700], ['سكر', 550]]);
  assert.deepEqual(await t.migrate.undo('items'), { removed: 2, kept: 0 });
  assert.equal((await t.products.list()).length, 0);
  assert.ok((await t.db.movements.toArray()).some((m) => m.note === 'استيراد من Excel — تراجع' && m.qty === -3000));
});

// ---------- ملف العميل لا يشبه النموذج ----------
test('flexible files: no header row — columns are recognised from what they hold', () => {
  // زبائن: ترقيم، اسم، جوال (Excel حذف صفره)، مبلغ
  const cust = [['1', 'أحمد سالم', '599123456', '150'], ['2', 'أم محمد', '0598000111', '42.5'], ['3', 'سعيد', '', '1,200'], ['4', 'منى خليل', '0597111222', '']];
  assert.deepEqual(guessByContent(cust, 'customer'), { name: 1, phone: 2, balance: 3 });
  const a = analyzeTable(cust, 'customer');
  assert.equal(a.headerRow, -1);
  const { list, stats } = rowsToParties(cust, a.mapping, { kind: 'customer' });
  assert.deepEqual(list.map((p) => [p.name, p.phone, p.balance]), [['أحمد سالم', '0599123456', 15000], ['أم محمد', '0598000111', 4250], ['سعيد', null, 120000], ['منى خليل', '0597111222', 0]]);
  assert.equal(stats.owed, 139250);
  // أصناف: باركود، اسم، سعر، كمية
  const items = [['6291003000017', 'حليب نيدو', '25.5', '12'], ['', 'خبز', '3', '40'], ['7290000000018', 'سكر 1 كغم', '5', '20']];
  assert.deepEqual(guessByContent(items, 'items'), { name: 1, barcode: 0, sell_price: 2 });
  // اسم وحده
  assert.deepEqual(guessByContent([['أحمد'], ['سعيد'], ['منى']], 'customer'), { name: 0 });
});

test('flexible files: the shop own column names, and a name column under an unknown heading', () => {
  let g = analyzeTable([['اسم العميل', 'واتساب', 'المبلغ المستحق', 'ملاحظات'], ['أحمد', '0599123456', '10', '']], 'customer').mapping;
  assert.deepEqual([g.name, g.phone, g.balance, g.note], [0, 1, 2, 3]);
  g = analyzeTable([['Client', 'Mobile', 'Debt'], ['Ahmad', '0599123456', '10']], 'customer').mapping;
  assert.deepEqual([g.name, g.phone, g.balance], [0, 1, 2]);
  g = analyzeTable([['الزبون', 'عليه', 'له'], ['أحمد', '100', ''], ['سعيد', '', '30']], 'customer').mapping;
  assert.deepEqual([g.name, g.debit, g.credit], [0, 1, 2]);
  g = analyzeTable([['الاسم', 'المتبقي', 'رقم التواصل'], ['أحمد', '100', '0599123456']], 'customer').mapping;
  assert.deepEqual([g.name, g.balance, g.phone], [0, 1, 2]);
  // «رقم الحساب» ليس جوالًا، و«اسم المدين» اسم لا عمود مدين
  g = analyzeTable([['رقم الحساب', 'اسم المدين', 'الدين'], ['12', 'أحمد', '100']], 'customer').mapping;
  assert.deepEqual([g.code, g.name, g.balance, g.phone, g.debit], [0, 1, 2, -1, -1]);
  // عنوان لا نعرفه فوق عمود الأسماء: يؤخذ من محتواه
  g = analyzeTable([['التفاصيل', 'الجوال', 'الرصيد'], ['أحمد سالم', '0599123456', '10'], ['سعيد', '0598000111', '20']], 'customer').mapping;
  assert.deepEqual([g.name, g.phone, g.balance], [0, 1, 2]);
  // نموذج التطبيق نفسه
  const tpl = [['اسم الزبون', 'رقم الجوال', 'ما عليه (الدين)', 'ملاحظة'], ['أحمد سالم', '0599123456', '150', 'حي الرمال']];
  const ta = analyzeTable(tpl, 'customer');
  assert.deepEqual(rowsToParties(tpl.slice(ta.dataStart), ta.mapping, { kind: 'customer' }).list.map((p) => [p.name, p.phone, p.balance, p.note]), [['أحمد سالم', '0599123456', 15000, 'حي الرمال']]);
});

test('excel customers: balances enter as previous balance with their own note and source; re-upload never duplicates; undo', async () => {
  const t = await setup();
  const list = [{ ref: 'n:احمد', code: null, name: 'أحمد', phone: '0599123456', note: null, balance: 15000 }, { ref: 'n:سعيد', code: null, name: 'سعيد', phone: null, note: null, balance: 0 }];
  const opt = { note: 'استيراد من Excel', source: 'excel' };
  assert.deepEqual(await t.migrate.importParties('customer', list, opt), { added: 2, updated: 0, same: 0, kept: 0, owed: 15000 });
  const rows = await t.db.customers.toArray();
  rows.sort((x, y) => (x.name < y.name ? -1 : 1));
  assert.deepEqual(rows.map((c) => [c.name, c.source, c.external_ref]), [['أحمد', 'excel', 'n:احمد'], ['سعيد', 'excel', 'n:سعيد']]);
  assert.deepEqual((await t.db.customer_entries.toArray()).map((e) => [e.type, e.amount, e.note]), [['opening', 15000, 'استيراد من Excel']]);
  // الاسم تغيّر في التطبيق: المرجع المحفوظ يمنع التكرار، والرصيد الجديد في الملف يُصحَّح
  await t.store.write((w) => w.put('customers', { ...rows[0], name: 'أحمد سالم' }));
  list[0] = { ...list[0], balance: 20000 };
  assert.deepEqual(await t.migrate.importParties('customer', list, opt), { added: 0, updated: 1, same: 1, kept: 0, owed: 0 });
  assert.equal((await t.db.customers.toArray()).filter((c) => !c.deleted).length, 2);
  assert.deepEqual(await t.migrate.undo('customer'), { removed: 2, kept: 0 });
});
