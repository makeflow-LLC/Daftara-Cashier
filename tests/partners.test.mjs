import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planProblem, plansOf, parsePct, pctText, equalShares, segments, splitProfit, partnerMoves, partnerRows, partnersOf, partnerText } from '../src/domain/partners.js';

const S = { partners: [{ id: 'a', name: ' أحمد ' }, { id: 'b', name: 'سعيد', active: false }, { id: 'c', name: 'رنا' }],
  partnerPlans: [{ id: '2', from: '2026-03-01', shares: { a: 5000, c: 5000 } }, { id: '1', from: '2026-01-01', shares: { a: 6000, b: 4000 } }, { id: 'x', from: '2026-02-01', shares: { a: 10 } }] };
const day = (y, m, d) => new Date(y, m - 1, d).toISOString();

test('النسب: مجموعها 100% تمامًا، وتُقرأ بالأرقام العربية', () => {
  assert.equal(planProblem({ a: 5000, b: 5000 }), null);
  assert.ok(planProblem({ a: 10000 })); assert.match(planProblem({ a: 5000, b: 4000 }), /10%/); assert.ok(planProblem({ a: 7000, b: 4000 })); assert.ok(planProblem({ a: 10001, b: -1 }));
  assert.equal(parsePct('٣٣٫٣٣%'), 3333); assert.equal(parsePct('101'), null); assert.equal(parsePct('x'), null); assert.equal(pctText(3333), '33.33%');
  assert.deepEqual(Object.values(equalShares(['a', 'b', 'c'])).reduce((x, y) => x + y), 10000);
  assert.equal(partnersOf(S)[0].name, 'أحمد');
});
test('الخطط تُرتَّب وغير الصالحة تُهمل، والمدة تُقسم عليها', () => {
  const p = plansOf(S);
  assert.deepEqual(p.map((x) => x.id), ['1', '2']);
  assert.deepEqual(segments(p, day(2025, 12, 1), day(2026, 3, 11)).map((s) => [s.from, s.to, s.plan.id]), [[day(2026, 1, 1), day(2026, 3, 1), '1'], [day(2026, 3, 1), day(2026, 3, 11), '2']]);
  assert.equal(segments(p, null, day(2025, 12, 1)).length, 0);
  assert.equal(segments(p)[1].to, null);
});
test('قسمة الربح والخسارة: لا يضيع قرش، وكل فترة على نسبها', () => {
  const p = plansOf(S);
  const r = splitProfit(p, ({ from }) => (from === day(2026, 1, 1) ? 1001 : -333));
  assert.equal(r.net, 668);
  assert.equal(Object.values(r.shares).reduce((a, b) => a + b, 0), 668);
  assert.equal(r.shares.b, 400);
});
test('ما سحبه وأودعه من قيود حسابه، والباقي = نصيبه + ما أودع − ما سحب', () => {
  const e = (at, account, debit, credit) => ({ date: at, lines: [{ account, debit, credit }, { account: 'drawer', debit: credit, credit: debit }] });
  const list = [e(day(2026, 1, 5), 'acc:a', 300, 0), e(day(2026, 3, 5), 'acc:a', 100, 0), e(day(2026, 3, 6), 'acc:c', 0, 50), e(day(2026, 3, 6), 'acc:zz', 9, 0)];
  const ids = ['a', 'b', 'c'];
  assert.deepEqual(partnerMoves(list, ids, { from: day(2026, 3, 1) }).get('a'), { out: 100, in: 0 });
  const rows = partnerRows({ partners: partnersOf(S), plans: plansOf(S), period: { net: 200, shares: { a: 100, c: 100 } }, all: { net: 1200, shares: { a: 700, b: 400, c: 100 } }, moves: partnerMoves(list, ids, { from: day(2026, 3, 1) }), allMoves: partnerMoves(list, ids) });
  assert.deepEqual(rows.map((r) => [r.partner.id, r.bp, r.profit, r.balance]).sort(), [['a', 5000, 100, 300], ['b', 0, 0, 400], ['c', 5000, 100, 150]]);
  assert.match(partnerText({ shopName: 'م', periodName: 'هذا الشهر', net: 200, row: rows[0] }), /نصيبك \(50%\)/);
});
