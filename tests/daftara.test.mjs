// النقل من تطبيق دفترة: التعرّف على ملفه أيًّا كان الزر، الأرصدة بكل عملة، أكثر من دفتر، النسخة المشفّرة،
// الحفظ بلا تكرار، والتنظيف بعد إصدار كان يقرأ الملف كأنه Excel.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { entryLabel, entryNote, statementModel, statementDetailText, statementText, supplierEntryLabel, supplierEntryNote } from '../src/domain/ledger.js';
import { createInventoryRepo } from '../src/features/inventory/repo.js';
import { createTrailRepo } from '../src/features/trail/repo.js';
import { createDb } from '../src/core/db.js';
import { createStore } from '../src/core/store.js';
import { createCustomerRepo } from '../src/features/customers/repo.js';
import { createMigrateRepo } from '../src/features/tools/migrate-repo.js';
import { makeClock } from '../src/domain/merge.js';
import { uuid } from '../src/core/ids.js';
import { parseCsv, readTables, looksLikeJson } from '../src/domain/files.js';
import { analyzeTable, bestTable, rowsToParties } from '../src/domain/migrate.js';
import { detectDaftara, detectDaftaraSheets, openLocked, readDaftara, daftaraMove, codeOfSymbol, brokenImport, DAFTARA_NOTE, DAFTARA_SOURCE } from '../src/domain/daftara.js';

const bytes = (x) => new TextEncoder().encode(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const at = '2026-12-01T10:00:00.000Z';
const c = (id, name, extra = {}) => ({ id, uid: `c${id}`, name, phone: '', note: '', cur: '', createdAt: at, updatedAt: at, deleted: 0, ...extra });
const t = (id, customerId, type, amount, extra = {}) => ({ id, uid: `t${id}`, customerId, customerUid: `c${customerId}`, type, amount, note: '', item: '', cur: '', date: at, updatedAt: at, deleted: 0, ...extra });
const backup = (extra = {}) => ({
  app: 'daftara', version: 4, exportedAt: at,
  customers: [c(1, 'أبو أحمد', { phone: '0599111222' }), c(2, 'أم علي', { note: 'جارة' }), c(3, 'سامي'), c(4, 'محذوف', { deleted: 1 })],
  transactions: [t(1, 1, 'debt', 50.5), t(2, 1, 'payment', 20), t(3, 2, 'debt', 0.1), t(4, 2, 'debt', 0.2), t(5, 3, 'debt', 10), t(6, 3, 'payment', 25), t(7, 1, 'debt', 99, { deleted: 1 }), t(8, 4, 'debt', 5)],
  settings: [{ key: 'shopName', value: 'بقالة الأمل' }, { key: 'currency', value: '₪' }, { key: 'items', value: JSON.stringify([{ n: 'خبز', p: '3' }, { n: 'بندورة', p: '4.5', c: '2.75', un: 'kg' }, { n: 'كولا', p: '3', pk: 12, pp: '30' }, { n: 'خبز ', p: '9' }]) }],
  suppliers: [{ id: 1, uid: 's1', name: 'مؤسسة النور', phone: '0598000111' }],
  supplierTx: [{ id: 1, supplierId: 1, supplierUid: 's1', type: 'purchase', amount: 300, date: at }, { id: 2, supplierId: 1, type: 'payment', amount: 100, date: at }, { id: 3, supplierId: 1, type: 'return', amount: 20, date: at }],
  journal: [], ...extra,
});

let n = 0;
async function setup({ lock = () => null } = {}) {
  const db = createDb(Dexie, `daf-${++n}-${Date.now()}`);
  const ctx = { shopId: uuid(), deviceId: uuid(), prefix: 'A' };
  const clock = makeClock();
  const store = createStore({ db, clock, getContext: () => ctx, lock });
  const live = async (table) => (await db.table(table).toArray()).filter((r) => !r.deleted);
  return { db, store, live, customers: createCustomerRepo({ db, store, getContext: () => ctx }), migrate: createMigrateRepo({ db, store, clock, lock }), inventory: createInventoryRepo({ db, store, clock, getContext: () => ctx }), trail: createTrailRepo({ db }) };
}
const opt = { note: DAFTARA_NOTE, source: DAFTARA_SOURCE };

test('a Daftara file is recognised from any button; other files are not', () => {
  assert.equal(detectDaftara(bytes(backup())).kind, 'backup');
  assert.equal(detectDaftara(bytes(`\ufeff\n${JSON.stringify(backup())}`)).kind, 'backup');
  assert.equal(detectDaftara(bytes({ app: 'daftara-protected', version: 1 })).kind, 'locked');
  assert.equal(detectDaftara(bytes({ app: 'cashier', tables: {} })), null);
  assert.equal(detectDaftara(bytes('الاسم,الرصيد\nأحمد,10')), null);
  assert.equal(detectDaftara(new Uint8Array([0x50, 0x4b, 3, 4, 0])), null);
  assert.equal(detectDaftara(new Uint8Array()), null);
  assert.throws(() => detectDaftara(bytes(backup()).slice(0, 600)), /ناقص أو تالف/);
});

test('JSON is never read as a table, whatever the button', () => {
  for (const x of [backup(), [], [{ name: 'أحمد' }], { a: 1 }]) assert.throws(() => readTables(bytes(x), 'x.json'), /JSON/);
  assert.throws(() => readTables(bytes(backup()).slice(0, 500), 'x.csv'), /JSON/);
  assert.equal(looksLikeJson('[قديم] أحمد,10'), false);
  assert.deepEqual(readTables(bytes('الاسم,الرصيد\nأحمد,10'), 'a.csv')[0].rows, [['الاسم', 'الرصيد'], ['أحمد', '10']]);
});

test('balances, suppliers and items come out in the shop currency', () => {
  const [book] = readDaftara(backup());
  assert.deepEqual([book.name, book.currency, book.personal], ['بقالة الأمل', '₪', false]);
  const m = daftaraMove([book], { base: 'ILS' });
  assert.deepEqual(m.customers.map((x) => [x.ref, x.name, x.phone, x.note, x.balance]), [['c1', 'أبو أحمد', '0599111222', null, 3050], ['c2', 'أم علي', null, 'جارة', 30], ['c3', 'سامي', null, null, -1500]]);
  assert.deepEqual(m.suppliers.map((x) => [x.name, x.balance]), [['مؤسسة النور', 18000]]);
  assert.deepEqual(m.items.map((x) => [x.name, x.sell_price, x.cost_price, x.unit]), [['خبز', 300, 0, 'piece'], ['بندورة', 450, 275, 'kg'], ['كولا', 300, 0, 'piece']]);
  assert.deepEqual(m.items[2].pack, { name: 'كرتونة', factor: 12000, sell_price: 3000 });
  assert.deepEqual(m.stats, { owed: 3080, credit: 1500, owe: 18000, supplierCredit: 0 });
  assert.equal(m.ready, true);
  assert.deepEqual(m.foreign, []);
});

test('currencies are never added together: another currency needs its rate', () => {
  const [book] = readDaftara(backup({ customers: [c(1, 'أحمد'), c(2, 'دولاري', { cur: '$' })], transactions: [t(1, 1, 'debt', 100), t(2, 1, 'debt', 10, { cur: '$' }), t(3, 2, 'debt', 20)] }));
  let m = daftaraMove([book], { base: 'ILS' });
  assert.equal(m.ready, false);
  assert.deepEqual(m.foreign, [{ symbol: '$', code: 'USD', accounts: 2, amount: 300000 }]);
  m = daftaraMove([book], { base: 'ILS', rates: { $: 3650000 } });
  assert.equal(m.ready, true);
  assert.deepEqual(m.customers.map((x) => [x.balance, x.note]), [[13650, 'في دفترة: 10 $'], [7300, 'في دفترة: 20 $']]);
  // دفتر بالدينار (ثلاث خانات) في محل بالدينار: لا تحويل
  const [jod] = readDaftara(backup({ settings: [{ key: 'currency', value: 'د.أ' }], customers: [c(1, 'أحمد')], transactions: [t(1, 1, 'debt', 1.255)] }));
  assert.equal(daftaraMove([jod], { base: 'JOD' }).customers[0].balance, 1255);
  assert.equal(daftaraMove([jod], { base: 'ILS' }).ready, false);
  assert.equal(codeOfSymbol('ر.ي'), null);
});

test('a file with several books: each is read, the same name becomes one account', () => {
  const books = readDaftara(backup({ book: { id: 'main', name: 'المحل', kind: 'shop' }, books: [
    { id: 'aaaaaaaaaaaa', name: 'الفرع', kind: 'shop', data: backup({ customers: [c(1, 'ابو احمد', { uid: 'z1' })], transactions: [t(1, 1, 'debt', 5, { customerUid: 'z1' })], suppliers: [], supplierTx: [] }) },
    { id: 'bbbbbbbbbbbb', name: 'شخصي', kind: 'personal', data: { customers: [], transactions: [] } }] }));
  assert.deepEqual(books.map((b) => [b.name, b.personal]), [['المحل', false], ['الفرع', false], ['شخصي', true]]);
  const m = daftaraMove(books.slice(0, 2), { base: 'ILS' });
  assert.equal(m.customers.length, 3);
  assert.equal(m.customers[0].balance, 3550);
  assert.equal(m.items.length, 3);
});

test('the encrypted copy opens with its password only', async () => {
  const { subtle } = globalThis.crypto;
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt }, await subtle.importKey('raw', bytes('كلمة-سر-1234'), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const b64 = (x) => Buffer.from(x).toString('base64');
  const file = { app: 'daftara-protected', version: 1, salt: b64(salt), iv: b64(iv), cipher: b64(new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes(JSON.stringify(backup()))))) };
  assert.equal((await openLocked(file, 'كلمة-سر-1234')).customers.length, 4);
  await assert.rejects(openLocked(file, 'غيرها'), /كلمة المرور/);
  await assert.rejects(openLocked({ ...file, version: 2 }, 'x'), /نسخة عادية/);
});

test('saving: everything enters once, a newer file updates balances, activity here is kept, undo', async () => {
  const s = await setup();
  const m = daftaraMove(readDaftara(backup()), { base: 'ILS' });
  assert.deepEqual(await s.migrate.importParties('customer', m.customers, opt), { added: 3, updated: 0, same: 0, kept: 0, owed: 3080, moves: 6, keptNames: [] });
  assert.equal((await s.migrate.importParties('supplier', m.suppliers, opt)).added, 1);
  assert.equal((await s.migrate.importItems(m.items, { update: false, note: DAFTARA_NOTE })).added, 3);
  assert.equal((await s.live('product_units'))[0].sell_price, 3000);
  assert.equal((await s.migrate.importParties('customer', m.customers, opt)).same, 3);
  assert.equal((await s.migrate.importItems(m.items, { update: false })).same, 3);

  const rows = await s.live('customers');
  const ahmad = rows.find((r) => r.external_ref === 'c1'), ali = rows.find((r) => r.external_ref === 'c2');
  assert.equal(ahmad.source, 'daftara');
  await s.customers.recordPayment(ahmad.id, 1000);
  const newer = daftaraMove(readDaftara(backup({ customers: [c(1, 'أبو أحمد'), c(2, 'أم علي حسن')], transactions: [t(1, 1, 'debt', 80), t(2, 2, 'debt', 7)] })), { base: 'ILS' });
  const r = await s.migrate.importParties('customer', newer.customers, opt);
  assert.deepEqual([r.added, r.updated, r.kept], [0, 1, 1]);
  assert.equal(await s.customers.balance(ahmad.id), 2050);
  assert.equal(await s.customers.balance(ali.id), 700);
  assert.deepEqual(await s.migrate.undo('customer'), { removed: 2, kept: 1 });
});

test('customers moved by an older version are updated, not duplicated', async () => {
  const s = await setup();
  const old = await s.store.put('customers', { name: 'أبو أحمد', source: 'daftara', external_ref: 'c1' });
  await s.store.append('customer_entries', { customer_id: old.id, type: 'import', amount: 1000 });
  const r = await s.migrate.importParties('customer', daftaraMove(readDaftara(backup()), { base: 'ILS' }).customers, opt);
  assert.deepEqual([r.added, r.updated], [2, 1]);
  assert.equal(await s.customers.balance(old.id), 3050);
});

test('the lines an older version saved as customers are found and removed, real customers stay', async () => {
  const s = await setup();
  const real = await s.customers.create({ name: 'زبون حقيقي' });
  const excel = { note: 'استيراد من Excel', source: 'excel' };
  await s.migrate.importParties('customer', [{ ref: 'n:منى', name: 'منى', phone: null, note: null, balance: 500 }], excel);
  // ما فعله الإصدار القديم بالضبط: قراءة JSON كـ CSV
  const rows = parseCsv(JSON.stringify(backup(), null, 2));
  const info = analyzeTable(rows, 'customer');
  const wrong = rowsToParties(rows.slice(info.dataStart), info.mapping, { kind: 'customer' }).list;
  assert.ok(wrong.some((x) => x.name === '{') && wrong.some((x) => /^amount: /.test(x.name)), 'the reported screenshot');
  await new Promise((ok) => setTimeout(ok, 5));
  await s.db.customers.where('name').equals('منى').modify({ created_at: '2026-01-01T00:00:00.000Z' });
  await s.migrate.importParties('customer', wrong, excel);
  assert.equal(await s.migrate.brokenCount(), wrong.length);
  assert.equal(await s.migrate.cleanBroken(), wrong.length);
  assert.deepEqual((await s.live('customers')).map((x) => x.name).sort(), ['زبون حقيقي', 'منى'].sort());
  assert.equal(await s.migrate.last('customer'), null);
  assert.equal(await s.migrate.cleanBroken(), 0);
  assert.ok(real.id);
  // اسم غريب واحد لا يكفي
  assert.deepEqual(brokenImport([{ id: '1', name: 'type: A', source: 'excel', created_at: at }]), []);
});

test('the Excel file Daftara exports: the balance column is the balance, not the total of debts', () => {
  const head = ['الاسم', 'الهاتف', 'مجموع الديون (₪)', 'مجموع الدفعات (₪)', 'الرصيد عليه (₪)', 'آخر حركة', 'أيام التأخير', 'التقييم', 'وعد بالدفع', 'ملاحظة'];
  const tables = [{ name: 'الزبائن', rows: [head, ['أحمد', '0599123456', '150', '50', '100', '46000', '', '', '', 'جار']] },
    { name: 'حركات الزبائن', rows: [['التاريخ', 'الزبون', 'النوع', 'المبلغ (₪)', 'الصنف', 'الكمية', 'ملاحظة', 'رقم الإيصال', 'سجّلها'], ['46000', 'أحمد', 'دين', '150', '', '', '', '', '']] }];
  assert.equal(bestTable(tables, 'customer'), 0);
  const a = analyzeTable(tables[0].rows, 'customer');
  assert.deepEqual(rowsToParties(tables[0].rows.slice(a.dataStart), a.mapping, { kind: 'customer', headers: a.headers }).list.map((x) => [x.name, x.phone, x.balance]), [['أحمد', '0599123456', 10000]]);
});

// ---------- الحركات بتفاصيلها ----------
const day = (d) => `2026-11-${String(d).padStart(2, '0')}T09:30:00.000Z`;
const story = (extra = {}) => backup({
  customers: [c(1, 'أبو أحمد')], suppliers: [{ id: 1, uid: 's1', name: 'النور' }],
  transactions: [
    t(3, 1, 'payment', 300, { date: day(9), via: 'بنك', note: 'مع ابنه', rno: 7 }),
    t(1, 1, 'debt', 429.55, { date: day(3), item: 'بطاطا 78.1 × 5.5 = 429.55، بصل ×2', qty: '' }),
    t(2, 1, 'debt', 200, { date: day(3), item: 'سكر', qty: '5' })],
  supplierTx: [{ id: 1, uid: 'x1', supplierId: 1, type: 'purchase', amount: 300, date: day(2), invoice: '55' }, { id: 2, uid: 'x2', supplierId: 1, type: 'payment', amount: 100, date: day(4) }, { id: 3, uid: 'x3', supplierId: 1, type: 'return', amount: 20, date: day(5), note: 'تالف' }], ...extra,
});
const move = (data, o = {}) => daftaraMove(readDaftara(data), { base: 'ILS', ...o });
const only = async (s) => (await s.live('customers'))[0];
const view = (x) => x.entries.map((e) => [e.created_at.slice(0, 10), entryLabel(e), entryNote(e), e.amount, e.balance]);
const full = [
  ['2026-11-09', 'دفعة', 'إيصال P-0007 · بنك · مع ابنه', -30000, 32955],
  ['2026-11-03', 'دين', 'سكر 5 × 40 = 200', 20000, 62955],
  ['2026-11-03', 'دين', 'بطاطا 78.1 × 5.5 = 429.55\nبصل ×2', 42955, 42955]];

test('history: every debt and payment arrives with its date, items and running balance', async () => {
  const s = await setup();
  const m = move(story());
  assert.equal((await s.migrate.importParties('customer', m.customers, opt)).moves, 3);
  await s.migrate.importParties('supplier', m.suppliers, opt);
  const x = await s.customers.get((await only(s)).id);
  assert.deepEqual(view(x), full);
  const sup = await s.inventory.supplier((await s.live('suppliers'))[0].id);
  assert.deepEqual(sup.entries.map((e) => [supplierEntryLabel(e), supplierEntryNote(e), e.balance]), [['مرتجع له', 'تالف', 18000], ['دفعة له', null, 20000], ['بضاعة بالدين', 'فاتورة 55', 30000]]);
  // الكشف الذي يُرسل للزبون
  const model = statementModel({ entries: x.raw });
  assert.deepEqual(model.rows[0].details, ['بطاطا 78.1 × 5.5 = 429.55', 'بصل ×2']);
  assert.match(statementDetailText({ shopName: 'م', customerName: 'أ', model }), /\n    بطاطا 78\.1 × 5\.5 = 429\.55\n    بصل ×2\n/);
  assert.match(statementText({ shopName: 'م', customerName: 'أ', entries: x.raw }), /429\.55، بصل ×2\)/);
  // تعديل المبلغ يحفظ التفاصيل والاسم
  const potato = x.entries[2];
  await s.customers.editEntry(potato, 40000, entryNote(potato));
  const after = (await s.customers.get(x.id)).entries.find((e) => e.amount === 40000);
  assert.deepEqual([entryLabel(after), entryNote(after)], ['دين', entryNote(potato)]);
});

test('history replaces a balance imported from Excel, without doubling it and without traces of a deletion', async () => {
  const s = await setup();
  await s.migrate.importParties('customer', [{ ref: 'n:x', name: 'ابو احمد', phone: null, note: null, balance: 32955 }], { note: 'استيراد من Excel', source: 'excel' });
  const { id } = await only(s);
  const m = move(story());
  const r = await s.migrate.importParties('customer', m.customers, opt);
  assert.deepEqual([r.added, r.updated, r.moves], [0, 1, 3]);
  assert.deepEqual(view(await s.customers.get(id)), full);
  assert.deepEqual(await s.trail.events('2000-01-01'), []);
  assert.equal((await only(s)).external_ref, 'c1');
  // مرة ثانية: لا شيء
  const again = await s.migrate.importParties('customer', m.customers, opt);
  assert.deepEqual([again.same, again.updated, again.moves], [1, 0, 0]);
  // عُدّلت حركة في دفترة ثم أُعيدت كما كانت
  const edited = story(); edited.transactions[2].amount = 100;
  await s.migrate.importParties('customer', move(edited).customers, opt);
  assert.equal(await s.customers.balance(id), 22955);
  await s.migrate.importParties('customer', m.customers, opt);
  assert.deepEqual(view(await s.customers.get(id)), full);
  await s.migrate.importParties('customer', move(edited).customers, opt);
  assert.equal(await s.customers.balance(id), 22955);
  assert.equal((await s.customers.get(id)).entries.length, 3);
});

test('history on an account already used here: its own entries stay, nothing is guessed', async () => {
  const s = await setup();
  const lump = (balance) => s.migrate.importParties('customer', [{ ref: 'n:x', name: 'ابو احمد', phone: null, note: null, balance }], { note: 'استيراد من Excel', source: 'excel' });
  await lump(32955);
  const { id } = await only(s);
  await s.customers.recordPayment(id, 5000);
  // الرصيد المجمل يساوي حركات دفترة: يُستبدل والدفعة هنا تبقى
  await s.migrate.importParties('customer', move(story()).customers, opt);
  assert.equal(await s.customers.balance(id), 27955);
  assert.equal((await s.customers.get(id)).entries.length, 4);
  // حركة جديدة سُجّلت في دفترة بعد ذلك: تُضاف وحدها
  const more = story(); more.transactions.push(t(4, 1, 'debt', 10, { date: day(20) }));
  await s.migrate.importParties('customer', move(more).customers, opt);
  assert.equal(await s.customers.balance(id), 28955);
  // حركة حذفها صاحب المحل هنا لا تعود
  const x = await s.customers.get(id);
  await s.customers.voidEntry(x.entries.find((e) => e.amount === 20000));
  assert.equal((await s.migrate.importParties('customer', move(more).customers, opt)).same, 1);
  assert.equal(await s.customers.balance(id), 8955);

  // رصيد مجمل يختلف ومعه حركات هنا، أو دين كُتب باليد: يبقى ويُذكر اسمه
  const b = await setup();
  await b.migrate.importParties('customer', [{ ref: 'n:x', name: 'ابو احمد', phone: null, note: null, balance: 100 }], { source: 'excel' });
  const other = (await only(b)).id;
  await b.customers.recordPayment(other, 50);
  const kept = await b.migrate.importParties('customer', move(story()).customers, opt);
  assert.deepEqual([kept.kept, kept.keptNames, await b.customers.balance(other)], [1, ['أبو أحمد'], 50]);
  const d = await setup();
  const hand = await d.customers.create({ name: 'أبو أحمد' });
  await d.customers.addDebt(hand.id, 32955, null);
  assert.equal((await d.migrate.importParties('customer', move(story()).customers, opt)).same, 1);
  assert.equal(await d.customers.balance(hand.id), 32955);
});

test('history: undo removes it, a closed year gets one balance after it, rounding adds up', async () => {
  const s = await setup();
  await s.migrate.importParties('customer', move(story()).customers, opt);
  const { id } = await only(s);
  assert.deepEqual(await s.migrate.undo('customer'), { removed: 1, kept: 0 });
  assert.equal(await s.customers.balance(id), 0);

  const lock = { day: '2026-11-05', end: '2026-11-05T22:00:00.000Z' };
  const l = await setup({ lock: () => lock });
  await l.migrate.importParties('customer', move(story()).customers, opt);
  const x = await l.customers.get((await only(l)).id);
  assert.deepEqual(x.entries.map((e) => [e.created_at, entryLabel(e), e.amount]), [[day(9), 'دفعة', -30000], [lock.end, 'رصيد سابق', 62955]]);
  assert.equal((await l.migrate.importParties('customer', move(story()).customers, opt)).same, 1);

  const cents = move(story({ transactions: [1, 2, 3, 4, 5].map((i) => t(i, 1, 'debt', 1.11, { cur: '$', date: day(1) })) }), { rates: { $: 3333333 } }).customers[0];
  assert.equal(cents.txs.reduce((a, b) => a + b.amount, 0), cents.balance);
  assert.equal(new Set(cents.txs.map((q) => q.at)).size, 5);
  assert.match(cents.txs[0].note, /1\.11 \$/);
});

test("Daftara's own Excel file carries the same history", async () => {
  const serial = (iso) => { const d = new Date(iso); return String((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000 + 25569); };
  const tables = [
    { name: 'الزبائن', rows: [['الاسم', 'الهاتف', 'مجموع الديون (₪)', 'مجموع الدفعات (₪)', 'الرصيد عليه (₪)', 'آخر حركة', 'أيام التأخير', 'التقييم', 'وعد بالدفع', 'ملاحظة'], ['أبو أحمد', '0599123456', '629.55', '300', '329.55']] },
    { name: 'حركات الزبائن', rows: [['التاريخ', 'الزبون', 'النوع', 'المبلغ (₪)', 'الصنف', 'الكمية', 'ملاحظة', 'رقم الإيصال', 'سجّلها'],
      [serial(day(3)), 'أبو أحمد', 'دين', '429.55', 'بطاطا 78.1 × 5.5 = 429.55، بصل ×2', '', '', '', ''], [serial(day(3)), 'أبو أحمد', 'دين', '200', 'سكر', '5'], [serial(day(9)), 'أبو أحمد', 'دفعة', '300', '', '', 'بنك · مع ابنه', 'P-0007', '']] },
    { name: 'التجار', rows: [['التاجر', 'الهاتف', 'المشتريات (₪)', 'الدفعات (₪)', 'المرتجعات (₪)', 'الرصيد له (₪)', 'ملاحظة'], ['النور', '', '300', '100', '20', '180']] },
    { name: 'حركات التجار', rows: [['التاريخ', 'التاجر', 'النوع', 'المبلغ (₪)', 'الصنف', 'الكمية', 'رقم الفاتورة', 'موعد السداد', 'ملاحظة', 'سجّلها'], [serial(day(2)), 'النور', 'بضاعة', '300', '', '', '55'], [serial(day(4)), 'النور', 'دفعة', '100'], [serial(day(5)), 'النور', 'مرتجع', '20']] }];
  const found = detectDaftaraSheets(tables);
  assert.equal(found.kind, 'backup');
  const m = move(found.data);
  assert.equal(m.suppliers[0].balance, 18000);
  assert.equal(m.suppliers[0].txs[0].note, 'من دفترة\nفاتورة 55');
  const s = await setup();
  await s.migrate.importParties('customer', m.customers, opt);
  assert.deepEqual(view(await s.customers.get((await only(s)).id)), full);
  // ثم النسخة الكاملة: تحل مكانها ولا تتضاعف
  await s.migrate.importParties('customer', move(story()).customers, opt);
  assert.deepEqual(view(await s.customers.get((await only(s)).id)), full);
  assert.equal(detectDaftaraSheets([{ name: 'الزبائن', rows: [['الاسم', 'الهاتف']] }]), null);
});
