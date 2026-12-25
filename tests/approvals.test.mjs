import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askBody, answerBody, readApproval, pendingFor, answerTo, mayApprove, approvalText } from '../src/domain/approvals.js';
import { buildThreads, announcements } from '../src/domain/chat.js';

const staff = { enabled: true, owner: { name: 'أبو محمد' }, members: [{ id: 'm', name: 'سامي', role: 'manager', active: true }, { id: 'c', name: 'رامي', role: 'cashier', active: true }, { id: 'x', name: 'قديم', role: 'manager', active: false }] };
const now = Date.parse('2026-12-20T10:10:00.000Z');
const row = (id, from_id, body, o = {}) => ({ id, kind: 'read', from_id, from_name: from_id, to_id: null, ref_id: null, body, created_at: '2026-12-20T10:05:00.000Z', ...o });
const ask = row('a1', 'c', askBody({ perm: 'over_limit', title: 'تجاوز حد الدين', lines: [['الزبون', 'أبو علي']] }));
const see = (list, id, at = now) => pendingFor(list, { me: { id }, staff, now: at }).map((x) => x.id);

test('الطلب يصل لمن يملك الصلاحية فقط، ولا يصل لصاحبه', () => {
  assert.deepEqual(see([ask], 'owner'), ['a1']);
  assert.deepEqual(see([ask], 'm'), ['a1']);
  assert.deepEqual(see([ask], 'c'), []);
  assert.deepEqual(see([ask], 'x'), []);
  assert.deepEqual(pendingFor([ask], { me: { id: 'owner' }, staff: { enabled: false }, now }), []);
});
test('ينتهي بالجواب وبالتراجع وبعد ربع ساعة', () => {
  assert.deepEqual(see([ask, row('b', 'm', answerBody('no'), { ref_id: 'a1' })], 'owner'), []);
  assert.deepEqual(see([ask, row('b', 'c', answerBody('cancel'), { ref_id: 'a1' })], 'owner'), []);
  assert.deepEqual(see([ask], 'owner', now + 11 * 60000), []);
});
test('الجواب المعتمد: أول جواب ممن يملك الصلاحية، وغيره يُهمل', () => {
  const o = { perm: 'over_limit', staff };
  assert.equal(answerTo([ask], 'a1', o), null);
  assert.equal(answerTo([ask, row('b', 'c', answerBody('yes'), { ref_id: 'a1' })], 'a1', o), null);
  assert.equal(answerTo([ask, row('b', 'x', answerBody('yes'), { ref_id: 'a1' })], 'a1', o), null);
  const late = row('z', 'owner', answerBody('yes'), { ref_id: 'a1', created_at: '2026-12-20T10:07:00.000Z' });
  const first = row('y', 'm', answerBody('no'), { ref_id: 'a1', created_at: '2026-12-20T10:06:00.000Z' });
  assert.deepEqual(answerTo([late, first], 'a1', o), { ok: false, by: 'm' });
  assert.deepEqual(answerTo([late], 'a1', o), { ok: true, by: 'owner' });
  assert.equal(mayApprove(staff, 'nobody', 'over_limit'), false);
});
test('لا أثر له في المحادثة ولا التعميمات، والنص التالف يُهمل', () => {
  const ann = { id: 'n', kind: 'announce', from_id: 'owner', body: 'x', created_at: '2026-12-20T09:00:00.000Z' };
  assert.equal(announcements([ann, ask, row('b', 'm', answerBody('yes'), { ref_id: 'a1' })], 'c')[0].readers.length, 0);
  assert.ok(buildThreads([ask], 'owner').every((t) => !t.last));
  for (const body of ['', '{', '{"k":"ask"}', '{"k":"yes"}', 'نص']) assert.equal(readApproval(row('q', 'c', body)), null);
  assert.ok(askBody({ perm: 'p', title: 'ع'.repeat(500), lines: Array(20).fill(['ا'.repeat(99), 'ب'.repeat(300)]) }).length <= 2000);
  assert.match(approvalText({ title: 'ت', lines: [['أ', 'ب']], from: 'رامي', shopName: 'محل' }), /أ: ب/);
});
