// البحث الشامل (domain/find.js)، والاختصارات (domain/actions.js)، ونبض المبيعات (domain/pulse.js)، وحجم الخط (ui/textsize.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACTIONS, allowedAction, pinnedActions, PIN_MAX } from '../src/domain/actions.js';
import { findAll, findPeople, findActions, pushRecent, RECENT_MAX } from '../src/domain/find.js';
import { salesPulse, pulseLine, saleNote, billsFor } from '../src/domain/pulse.js';
import { scaledPx, TEXT_SIZES } from '../src/ui/textsize.js';

const all = { can: () => true, feature: () => true, owner: true };
const seller = { can: (p) => p === 'sell', feature: () => true, owner: false };
const customers = [{ id: 'c1', name: 'محمود النجار', phone: '0597555666' }, { id: 'c2', name: 'أبو أحمد', phone: '0599111222' }, { id: 'c3', name: 'أم علي', phone: '' }];
const kinds = (groups) => groups.map((g) => g.kind);
const ids = (groups, kind) => (groups.find((g) => g.kind === kind)?.items || []).map((x) => x.id);

test('كل عمل له اسم وأيقونة موجودة، ويوصل إلى شاشة مسجّلة', () => {
  const routes = readFileSync(new URL('../src/features/index.js', import.meta.url), 'utf8');
  const icons = readFileSync(new URL('../src/ui/icons.js', import.meta.url), 'utf8');
  assert.equal(new Set(ACTIONS.map((a) => a.id)).size, ACTIONS.length);
  for (const a of ACTIONS) {
    assert.ok(a.label && a.tone, a.id);
    assert.match(icons, new RegExp(`[\\s{]${a.icon}:`), `${a.id}: ${a.icon}`);
    assert.ok(a.path || a.run, a.id);
    if (a.path) assert.ok(routes.includes(`'${a.path.split('?')[0]}'`), `${a.id}: ${a.path}`);
  }
});

test('كل عمل يُنفَّذ بلا شاشة له دالة في features/actions.js', () => {
  const src = readFileSync(new URL('../src/features/actions.js', import.meta.url), 'utf8');
  for (const a of ACTIONS.filter((x) => x.run)) assert.match(src, new RegExp(`\\n  ${a.run}:|\\b${a.run}\\(`), a.id);
});

test('الاختصارات: الافتراضي، واختيار المستخدم بترتيبه، وما لا يُسمح به لا يظهر', () => {
  assert.equal(pinnedActions(null, all).length, PIN_MAX);
  const mine = pinnedActions(['expense', 'collect', 'لا وجود له'], all).map((a) => a.id);
  assert.deepEqual(mine, ['expense', 'collect']);
  for (const a of pinnedActions(null, seller)) assert.ok(allowedAction(a, seller), a.id);
  assert.ok(!pinnedActions(['reports'], seller).some((a) => a.id === 'reports'));
});

test('البحث: اسم بلا همزات ولا «ال»، ورقم جوال، وترتيب الأقرب أولًا', () => {
  assert.equal(findPeople(customers, 'ابو احمد')[0].id, 'c2');
  assert.equal(findPeople(customers, 'نجار')[0].id, 'c1');
  assert.equal(findPeople(customers, '0599111')[0].id, 'c2');
  assert.deepEqual(findPeople(customers, 'سمير'), []);
});

test('البحث عن شاشة بكلام الناس، وحسب الصلاحية', () => {
  assert.ok(findActions('حجم الخط', all).some((a) => a.id === 'textsize'));
  assert.ok(findActions('مصروف', all).some((a) => a.id === 'expense'));
  assert.ok(findActions('تقارير', all).length > 0);
  assert.ok(!findActions('تقارير', seller).some((a) => a.perm && !a.perm.includes('sell')));
});

test('البحث الشامل: مجموعات بلا فراغ، والفارغ لا يرجع شيئًا', () => {
  const data = { customers, suppliers: [{ id: 's1', name: 'شركة النجار للأخشاب' }], products: [], invoices: [] };
  const got = findAll('النجار', data, all);
  assert.deepEqual(ids(got, 'customer'), ['c1']);
  assert.deepEqual(ids(got, 'supplier'), ['s1']);
  assert.ok(!kinds(got).includes('product'));
  assert.deepEqual(findAll('   ', data, all), []);
});

test('ما فُتح أخيرًا: الجديد أولًا بلا تكرار، وبعدد محدود', () => {
  let r = [];
  for (let i = 0; i < 10; i++) r = pushRecent(r, { kind: 'customer', id: `c${i % 8}` });
  assert.equal(r.length, RECENT_MAX);
  assert.equal(r[0].id, 'c1');
  assert.equal(new Set(r.map((x) => x.id)).size, r.length);
});

test('نبض المبيعات: المقارنة حتى الساعة نفسها، والمرتجع يُطرح', () => {
  const now = new Date(2026, 11, 24, 12, 0, 0);
  const at = (days, h) => new Date(2026, 11, 24 - days, h, 0, 0).toISOString();
  const p = salesPulse([
    { type: 'sale', total: 10000, created_at: at(7, 10) },
    { type: 'sale', total: 90000, created_at: at(7, 18) }, // بعد هذه الساعة: لا يدخل المقارنة
    { type: 'sale', total: 5000, created_at: at(1, 10) },
    { type: 'sale_return', total: 1000, created_at: at(1, 11) },
    { type: 'sale', total: 12000, created_at: at(0, 9) },
  ], now);
  assert.equal(p.base, 10000);
  assert.equal(p.days.length, 7);
  assert.equal(p.days[6].today, true);
  assert.equal(p.days[5].total, 4000);
  assert.equal(p.best, 100000);
  const up = pulseLine(p, 12000, now);
  assert.equal(up.tone, 'up');
  assert.match(up.text, /أعلى 20% من الخميس الماضي/);
  assert.equal(pulseLine(p, 5000, now).tone, 'down');
  assert.equal(pulseLine(p, 0, now), null);
  assert.equal(pulseLine({ ...p, base: 0 }, 5000, now), null);
  assert.equal(pulseLine({ ...p, active: 6 }, 100001, now).tone, 'best');
});

test('سطر «تم البيع»: رقم الفاتورة اليوم بلا رموز احتفال', () => {
  assert.equal(saleNote(1), 'أول فاتورة اليوم');
  assert.equal(saleNote(10), 'الفاتورة 10 اليوم');
  assert.equal(saleNote(0), 'حُفظت الفاتورة');
});

test('حجم الخط: العادي لا يغيّر شيئًا، والصغير يكبر كاملًا، والأرقام الضخمة قليلًا', () => {
  assert.equal(scaledPx(15, 1), 15);
  assert.equal(scaledPx(16, 1.25), 20);
  assert.ok(scaledPx(48, 1.25) < 48 * 1.25 && scaledPx(48, 1.25) > 48);
  assert.deepEqual(TEXT_SIZES.map((t) => t.id), [1, 1.12, 1.25]);
});

test('كم أعطاك؟: أوراق تكفي وتزيد من الأقرب، بعملة المحل وخاناتها', () => {
  assert.deepEqual(billsFor(1800, 'ILS'), [2000, 5000, 10000, 20000]);
  assert.deepEqual(billsFor(5000, 'ILS'), [6000, 10000, 20000]);
  assert.deepEqual(billsFor(23000, 'ILS'), [24000, 25000, 30000, 40000]);
  assert.deepEqual(billsFor(2500, 'JOD', 3), [3000, 5000, 10000, 20000]);
  assert.deepEqual(billsFor(1800, 'XXX'), []);
  assert.deepEqual(billsFor(0, 'ILS'), []);
});

test('التاريخ المكتوب ميلادي وبأسماء الشهور المعتادة', async () => {
  const { AR_DATE } = await import('../src/domain/offers.js');
  assert.equal(new Date(2026, 11, 24).toLocaleDateString(AR_DATE, { day: 'numeric', month: 'long', year: 'numeric' }), '24 ديسمبر 2026');
});
