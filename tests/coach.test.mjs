// «محاسبك الافتراضي» في كل صفحة: ماذا يعرض ومتى (domain/coach.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COACH, PAGES, SAY, INTRO, pageSay, pageChips, pageHints, liveHintFor, pickHint, hintState, hintDelay, hintShown, hintEnded, quotaSpent } from '../src/domain/coach.js';
import { TOPICS } from '../src/domain/guide.js';
import { contextText } from '../src/domain/assistant.js';

const topic = (id) => TOPICS.find((t) => t.id === id);
const day = '2026-12-23';

test('coach: every page entry is a real guide topic that has a screen', () => {
  for (const id of Object.keys(PAGES)) {
    assert.ok(topic(id), `لا موضوع باسم ${id}`);
    assert.ok(topic(id).routes?.length, `${id} بلا شاشة`);
  }
});

test('coach: chips respect permissions and stay few', () => {
  const none = pageChips('home', () => false);
  assert.ok(!none.some((c) => /ربحت|مصروف/.test(c.text)));
  assert.ok(pageChips('home').some((c) => /ربحت/.test(c.text)));
  for (const id of Object.keys(PAGES)) assert.ok(pageChips(id).length <= 4);
  assert.deepEqual(pageChips('nothing'), []);
});

test('coach: introduces itself first, then rotates kinds; unknown pages still help', () => {
  const home = topic('home');
  assert.equal(pickHint(home, 0), INTRO);
  const five = [0, 1, 2, 3, 4, 5].map((seen) => pickHint(home, 9, { seen }));
  assert.deepEqual(five.map((x) => (x.say ? 'say' : x.kind)), ['say', 'ask', 'task', 'help', 'open', 'say']);
  assert.notEqual(pickHint(home, 9, { seen: 1 }).value, pickHint(home, 9, { seen: 6 }).value);
  const bare = { id: 'nothing', title: 'صفحة' };
  for (let n = 1; n < 9; n++) assert.ok(['help', 'open'].includes(pickHint(bare, n).kind));
  assert.ok(pageHints(home, { can: () => false }).every((x) => !/ربحت|مصروف/.test(x.text)));
});

test('coach: every page with a screen says something of its own', () => {
  const ids = TOPICS.filter((t) => t.routes?.length).map((t) => t.id);
  assert.deepEqual(ids.filter((id) => !SAY[id]), []);
  assert.deepEqual(Object.keys(SAY).filter((id) => !ids.includes(id)), []);
  const texts = Object.values(SAY).map((s) => s.text);
  assert.equal(new Set(texts).size, texts.length, 'لا تتكرر رسالة');
  for (const id of ids) assert.equal(pickHint(topic(id), 3, { seen: 0 }).text, SAY[id].text);
  assert.equal(pageSay('payroll', () => false), null);
  assert.ok(!pickHint(topic('payroll'), 3, { seen: 0, can: () => false }).say);
  const st = hintShown(hintState(null, day), 'home', 5, true);
  assert.deepEqual([st.turn, st.seen.home, st.shown], [1, undefined, []], 'التعريف لا يأكل رسالة الصفحة');
  assert.equal(hintState(hintShown(st, 'home', 9), '2026-12-24').seen.home, 1, 'يتذكر بين الأيام');
});

test('coach: what it sees in the books comes first, as counts only', () => {
  const live = liveHintFor('customers', { late: 3 });
  assert.equal(live.route, '/customers/remind');
  assert.equal(pickHint(topic('customers'), 2, { live }).kind, 'live');
  assert.equal(pickHint(topic('customers'), 0, { live }), INTRO);
  assert.equal(liveHintFor('customers', { late: 0 }), null);
  assert.equal(liveHintFor('customers', {}), null);
  assert.ok(liveHintFor('cash', { oldDrawer: true }).draft);
  assert.equal(liveHintFor('cash', { oldDrawer: false }), null);
  assert.equal(liveHintFor('sale', { soon: 9, late: 9, oldDrawer: true, noCost: 9 }), null);
});

test('coach: gentle — once per page a day, spaced, capped, and quiet after being dismissed', () => {
  let st = hintState(null, day);
  assert.equal(hintDelay(st, 'home', 1e6), 0);
  st = hintShown(st, 'home', 1e6);
  assert.equal(hintDelay(st, 'home', 1e9), null);
  assert.equal(hintDelay(st, 'cash', 1e6 + 1000), COACH.gap - 1000);
  assert.equal(hintDelay(st, 'cash', 1e6 + COACH.gap), 0);
  assert.equal(hintDelay(st, 'cash', 5), COACH.gap, 'ساعة الجهاز رجعت: لا ننتظر أكثر من المهلة');
  let shut = st;
  for (let i = 0; i < 3; i++) shut = hintEnded(shut, 'closed');
  assert.equal(hintDelay(shut, 'cash', 1e9), null);
  assert.equal(hintEnded(shut, 'used').misses, 0);
  let many = hintState(null, day);
  for (let i = 0; i < COACH.perDay; i++) many = hintShown(many, `p${i}`, 0);
  assert.equal(hintDelay(many, 'cash', 1e9), null);
  const next = hintState(many, '2026-12-24');
  assert.equal(hintDelay(next, 'p0', 1e9), 0);
  assert.equal(next.turn, COACH.perDay, 'لا يعيد التعريف بنفسه كل يوم');
});

test('coach: spent questions silence it, unless the plan is unlimited', () => {
  assert.equal(quotaSpent(null), false);
  assert.equal(quotaSpent({ left: 1, ai: false }), false);
  assert.equal(quotaSpent({ left: 0, ai: false }), true);
  assert.equal(quotaSpent({ left: 0, ai: false }, true), false, 'اشترك بعد أن انتهت المجانية');
  assert.equal(quotaSpent({ left: 0, ai: true }, true), true, 'سقف الاستعمال العادل');
  assert.equal(quotaSpent({ left: 0, ai: false, limit: 10 }, false, 30), false, 'أُعطي باقة بعد أن انتهت المجانية');
  assert.equal(quotaSpent({ left: 0, ai: false, limit: 30 }, false, 30), true, 'انتهت الباقة نفسها');
});

test('context: the page the user asks from, and whose page it is', () => {
  const now = new Date(2026, 11, 23, 9, 5);
  const text = contextText({ now, page: { title: 'صفحة الزبون', subject: 'أبو\nأحمد' } });
  assert.match(text, /صفحة الزبون/);
  assert.match(text, /«أبو أحمد»/);
  assert.doesNotMatch(contextText({ now }), /يسأل وهو في صفحة/);
});
