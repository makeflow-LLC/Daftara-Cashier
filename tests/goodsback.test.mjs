import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTerms, termsOf, termsText, leftFromBuys, verdict, surplus, goodsBack, goodsAgenda, missingTerms, deadlineText } from '../src/domain/goodsback.js';

const K = 1000;
const buy = (o) => ({ key: 'p|', product_id: 'p', invoice_id: 'i', number: 'A-P1', supplier_id: 's', at: '2026-12-01T10:00:00.000Z', qty: 10 * K, value: 5000, expiry: null, ...o });

test('شرط التاجر: يُنظَّف ويُقرأ، وغير الصالح يُرفض', () => {
  assert.deepEqual(cleanTerms({ mode: 'days', days: 14, before: 30, note: ' مغلقة ' }).value, { mode: 'days', days: 14, before: 30, note: 'مغلقة' });
  assert.deepEqual(cleanTerms({ mode: 'no', days: 5 }).value, { mode: 'no' });
  assert.ok(cleanTerms({ mode: 'days', days: 0 }).error);
  assert.ok(cleanTerms({ mode: 'days', days: 7, before: -2 }).error);
  assert.ok(cleanTerms({}).error);
  assert.equal(termsOf({ returnTerms: { s: { mode: 'x' } } }, 's'), null);
  assert.equal(termsText({ mode: 'days', days: 7, before: 30 }), 'يقبل الإرجاع خلال 7 أيام من الشراء، وقبل انتهاء الصلاحية بـ 30 يومًا');
});

test('ما بقي يُنسب إلى أحدث المشتريات، والمؤرخ إلى دفعته', () => {
  const a = buy({ invoice_id: 'old' }), b = buy({ invoice_id: 'new', at: '2026-12-10T10:00:00.000Z' });
  const r = leftFromBuys([a, b], new Map([['p|', 13 * K]]));
  assert.deepEqual(r.map((x) => [x.invoice_id, x.left, x.worth]), [['new', 10 * K, 5000], ['old', 3 * K, 1500]]);
  const d = leftFromBuys([buy({ invoice_id: 'd1', expiry: '2027-01-10' }), buy({ invoice_id: 'd2', expiry: '2027-06-01', at: '2026-12-10T10:00:00.000Z' })],
    new Map([['p|', 12 * K]]), new Map([['p|', [{ date: '2027-01-10', qty: 2 * K }, { date: '2027-06-01', qty: 10 * K }]]]));
  assert.deepEqual(d.map((x) => [x.invoice_id, x.left]).sort(), [['d1', 2 * K], ['d2', 10 * K]]);
  assert.deepEqual(leftFromBuys([a], new Map()), []);
  // المجموع لا يزيد أبدًا عن الموجود
  assert.equal(leftFromBuys([a, b], new Map([['p|', 50 * K]])).reduce((t, x) => t + x.left, 0), 20 * K);
});

test('الموعد: الأقرب من مدة الشراء وتاريخ الصلاحية', () => {
  const r = { at: '2026-12-01T10:00:00.000Z', expiry: '2027-01-05' };
  assert.equal(verdict(r, null, '2026-12-05').state, 'ask');
  assert.equal(verdict(r, { mode: 'no' }, '2026-12-05').state, 'no');
  const v = verdict(r, { mode: 'days', days: 30, before: 15 }, '2026-12-18');
  assert.deepEqual([v.state, v.deadline, v.days], ['soon', '2026-12-21', 3]);
  assert.equal(verdict(r, { mode: 'days', days: 14 }, '2026-12-16').state, 'late');
  assert.equal(verdict(r, { mode: 'days', days: 14 }, '2026-12-15').state, 'soon');
  assert.equal(deadlineText(verdict(r, { mode: 'days', days: 14 }, '2026-12-15')), 'اليوم آخر يوم');
  assert.equal(verdict(r, { mode: 'any' }, '2026-12-16').deadline, null);
});

test('ما لن يُباع قبل الموعد: بسرعة البيع، بالقطع الكاملة، وبلا استعجال للجديد', () => {
  assert.equal(surplus({ left: 10 * K, days: 4, onHand: 10 * K, sold: 30 * K, since: 60 }), 5 * K);
  assert.equal(surplus({ left: 10 * K, days: 30, onHand: 10 * K, sold: 30 * K, since: 60 }), 0);
  assert.equal(surplus({ left: 10 * K, days: 9, onHand: 10 * K, sold: 0, since: 3 }), 0);
  assert.equal(surplus({ left: 10 * K, days: 2, onHand: 10 * K, sold: 0, since: 30 }), 10 * K);
  assert.equal(surplus({ left: 10 * K, days: null, onHand: 10 * K, sold: 0, since: 30 }), 0);
});

test('القائمة والتذكير: سطر لكل تاجر قبل آخر يوم بثلاثة أيام، والتاجر بلا شرط يُسأل عنه', () => {
  const rows = goodsBack({ buys: [buy({}), buy({ key: 'q|', product_id: 'q', supplier_id: 's2' })], stock: new Map([['p|', 4 * K], ['q|', 4 * K]]), lots: new Map(), total: new Map([['p', 4 * K], ['q', 4 * K]]),
    products: new Map([['p', { id: 'p', name: 'شاي' }], ['q', { id: 'q', name: 'سكر' }]]), suppliers: new Map([['s', { id: 's', name: 'النور' }], ['s2', { id: 's2', name: 'الهدى' }]]),
    settings: { returnTerms: { s: { mode: 'days', days: 14 } } }, today: '2026-12-13' });
  assert.deepEqual(rows.map((r) => [r.p.id, r.v.state, r.extra]), [['p', 'soon', 4 * K], ['q', 'ask', 0]]);
  const [item] = goodsAgenda(rows, '2026-12-13');
  assert.match(item.title, /النور/); assert.equal(item.days, 0);
  assert.equal(goodsAgenda(rows, '2026-12-10').length, 0);
  assert.equal(goodsAgenda(rows, '2026-12-16').length, 0);
  assert.deepEqual(missingTerms(rows).map((x) => x.supplier.id), ['s2']);
});
