import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  startTier, escalateReason, toMinor, toMajor, toMilli, resolveOne, textOf, callsOf, contextText, FAST_ROUNDS,
  pastText, splitSuggestions, confirmWord, debtActivity, bulkPrice, searchHelp, SCREENS, TOOLS_VERSION, MAX_ROUNDS,
} from '../src/domain/assistant.js';

test('start tier: short Arabic questions go to the fast model, hard ones straight to the smart one', () => {
  assert.equal(startTier('قديش بعت اليوم'), 'fast');
  assert.equal(startTier('سجل مصروف كهربا ميه وخمسين'), 'fast');
  assert.equal(startTier('add 3 big pepsi bottles, cash'), 'smart'); // Luna missed English in the eval
  assert.equal(startTier('فاتورة لأبو خالد: 2 سكر 5 كيلو، 3 حليب نص لتر، علبة شاي 500، 2 توست، دين، خصم 5'), 'smart');
  assert.equal(startTier('اشتريت من الجنيدي عشر كراتين حليب لتر بكل كرتونه اتناشر حبه الحبه بخمسه واربعين اغوره دين'), 'smart');
});

test('escalation: asked, bad arguments, nothing found, repeated errors, too many rounds', () => {
  const base = { escalate: false, toolErrors: 0, emptySearch: 0, rounds: 1, badArgs: false };
  assert.equal(escalateReason(base), null);
  assert.equal(escalateReason({ ...base, toolErrors: 1 }), null);
  assert.equal(escalateReason({ ...base, escalate: true }), 'asked');
  assert.equal(escalateReason({ ...base, badArgs: true }), 'bad-args');
  assert.equal(escalateReason({ ...base, emptySearch: 1 }), 'not-found');
  assert.equal(escalateReason({ ...base, toolErrors: 2 }), 'errors');
  assert.equal(escalateReason({ ...base, rounds: FAST_ROUNDS }), 'rounds');
});

test('money and quantities convert both ways without float noise', () => {
  assert.equal(toMinor(12.5), 1250);
  assert.equal(toMinor(5.4), 540);
  assert.equal(toMinor(0.1 + 0.2), 30);
  assert.equal(toMinor(1.235, 3), 1235);
  assert.equal(toMinor(-1), null);
  assert.equal(toMinor('abc'), null);
  assert.equal(toMajor(184050), 1840.5);
  assert.equal(toMilli(0.25), 250);
  assert.equal(toMilli(3), 3000);
  assert.equal(toMilli(0), null);
});

test('names: exact wins, spoken «بو» works, look-alikes are ambiguous', () => {
  const people = [{ id: 'a', name: 'أبو خالد' }, { id: 'b', name: 'أبو أحمد الحلاق' }, { id: 'c', name: 'أبو أحمد السمان' }];
  assert.equal(resolveOne(people, 'أبو خالد').item.id, 'a');
  assert.equal(resolveOne(people, 'بو خالد').item.id, 'a');
  assert.equal(resolveOne(people, 'c').item.id, 'c');
  assert.equal(resolveOne(people, 'أبو أحمد').many.length, 2);
  assert.equal(resolveOne(people, 'أبو أحمد الحلاق').item.id, 'b');
  assert.ok(resolveOne(people, 'سامي').none);
  const products = [{ id: 1, name: 'سكر أبيض 1 كغ' }, { id: 2, name: 'سكر أبيض 5 كغ' }, { id: 3, name: 'سكر بني 1 كغ' }];
  assert.ok(resolveOne(products, 'سكر').many);
  assert.equal(resolveOne(products, 'سكر أبيض 5 كغ').item.id, 2);
});

test('responses output: text and tool calls, broken arguments are flagged', () => {
  const out = [
    { type: 'reasoning', encrypted_content: 'x' },
    { type: 'function_call', call_id: 'c1', name: 'find_products', arguments: '{"query":"سكر"}' },
    { type: 'function_call', call_id: 'c2', name: 'draft_expense', arguments: '{bad' },
    { type: 'message', content: [{ type: 'output_text', text: 'جاهز' }] },
  ];
  assert.equal(textOf(out), 'جاهز');
  const calls = callsOf(out);
  assert.deepEqual(calls[0], { id: 'c1', name: 'find_products', args: { query: 'سكر' }, bad: false });
  assert.equal(calls[1].bad, true);
});

test('context: date, week start, and what a staff member may not see', () => {
  const now = new Date(2026, 11, 16, 9, 5);
  const owner = contextText({ now, shop: 'بقالة النور', currency: 'شيكل (₪)' });
  assert.match(owner, /الأربعاء 2026-12-16، الساعة 09:05/);
  assert.match(owner, /صاحب المحل/);
  const staff = contextText({ now, role: 'staff', can: (p) => p !== 'see_profit' });
  assert.match(staff, /ليس له صلاحية: الربح والتكلفة/);
});

// ---------- نسخة الأدوات 2 ----------
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('proxy and app agree: every tool the proxy offers is implemented on the device, and the reverse', () => {
  const php = read('site/ai/index.php');
  const v2 = php.slice(php.indexOf('if ($v >= 2) {'), php.indexOf("if ($tier === 'fast') $tools[] = tool('escalate'"));
  const v1 = php.slice(php.indexOf('$tools = ['), php.indexOf('if ($v >= 2) {'));
  const names = (src) => [...src.matchAll(/tool\('([a-z_]+)'/g)].map((m) => m[1]).sort();
  const app = [...`${read('src/features/ask/tools.js')}\n${read('src/features/ask/tools-extra.js')}`.matchAll(/^ {4}async ([a-z]+_[a-z_]+)\(/gm)].map((m) => m[1]).sort();
  assert.deepEqual(names(v2), app);
  // تطبيق قديم (بلا v) لا يرى إلا ما كان يعرفه
  for (const n of names(v1)) assert.ok(app.includes(n), n);
  assert.ok(names(v1).length < names(v2).length);
  assert.match(php, /\$v = max\(1, min\(5, \(int\)\(\$req\['v'\] \?\? 1\)\)\);/);
  assert.equal(TOOLS_VERSION, 5);
  // نسخة 3 (1.62): أداة الميزات الأحدث وشاشاتها لا تُعرض على تطبيق أقدم، وأنواعها هي التي ينفّذها التطبيق
  assert.match(php, /if \(\$v >= 3\) \$tools\[\] = tool\('get_more_records'/);
  // ونسخة 4 (1.66) تضيف أنواعًا إليها
  // ونسخة 5 (1.67): المدقق المالي
  const four = php.match(/'enum' => \[\.\.\.\(\$v >= 5 \? \[([^\]]+)\] : \[\]\), \.\.\.\(\$v >= 4 \? \[([^\]]+)\] : \[\]\), ('credit_dues'[^\]]+)\]/);
  const kinds = `${four[1]},${four[2]},${four[3]}`.split(',').map((x) => x.trim().replace(/'/g, ''));
  const extra = read('src/features/ask/tools-extra.js');
  for (const k of kinds) assert.ok(extra.includes(`if (kind === '${k}')`), k);
  // النداءات لكل سؤال تكفي جولات النموذجين
  const cap = Number(php.match(/per_question'\] \?\? (\d+)/)[1]);
  assert.ok(cap >= MAX_ROUNDS * 2);
  assert.match(read('.github/workflows/android.yml'), new RegExp(`per_question: ${cap}\\b`));
  // كل شاشة يذكرها الوسيط يعرفها التطبيق
  const newer = php.match(/\$newScreens = \$v >= 3 \? '([a-z_, ]+)' : '';/)[1];
  const newest = php.match(/if \(\$v >= 4\) \$newScreens \.= '([a-z_, ]+)';/)[1];
  const fifth = php.match(/if \(\$v >= 5\) \$newScreens \.= '([a-z_, ]+)';/)[1];
  const screens = (newer + newest + fifth + php.match(/screen واحدة من: ' \. \$newScreens \. '([a-z_, ]+) —/)[1]).split(',').map((x) => x.trim());
  assert.deepEqual(screens.sort(), Object.keys(SCREENS).sort());
});

test('every screen the assistant can open is a real route', () => {
  const routes = new Set([...read('src/features/index.js').matchAll(/path: '([^']+)'/g)].map((m) => m[1]));
  for (const [k, s] of Object.entries(SCREENS)) assert.ok(routes.has(s.route), `${k} → ${s.route}`);
});

test('confirm by word: only a bare yes / no acts on the shown draft', () => {
  for (const w of ['أكّد', 'نعم', 'تمام', 'احفظها', 'نعم احفظها', 'أيوه', 'يلا سجّلها', 'ok']) assert.equal(confirmWord(w), 'yes', w);
  for (const w of ['لا', 'الغِ', 'الغيها', 'بلاش', 'لا تحفظ']) assert.equal(confirmWord(w), 'no', w);
  for (const w of ['لا خليها 180', 'كم بعت اليوم', 'نعم وسجل كمان مصروف مي 80', 'أكّد دفعة أبو خالد 200 شيكل', '']) assert.equal(confirmWord(w), null, w);
});

test('follow-up suggestions are split off the answer; earlier drafts are told to the model', () => {
  assert.deepEqual(splitSuggestions('على أحمد **210 ₪**.\n>> كشف حساب أحمد | ذكّره واتساب'), { text: 'على أحمد **210 ₪**.', suggestions: ['كشف حساب أحمد', 'ذكّره واتساب'] });
  assert.deepEqual(splitSuggestions('جواب بلا اقتراحات'), { text: 'جواب بلا اقتراحات', suggestions: [] });
  assert.equal(splitSuggestions('نص\n>> واحد | اثنان | ثلاثة | أربعة').suggestions.length, 3);
  const t = pastText({ text: 'جهّزتها لك', drafts: [{ title: 'مصروف كهرباء: 150 ₪' }, { title: 'دفعة من أحمد: 50 ₪', state: 'done' }] });
  assert.match(t, /مصروف كهرباء: 150 ₪ \(مسودة لم تُؤكَّد بعد\)/);
  assert.match(t, /دفعة من أحمد: 50 ₪ \(أكّدها المستخدم وحُفظت\)/);
  assert.equal(pastText({ text: 'فقط نص' }), 'فقط نص');
});

test('debt activity: who borrowed and who paid in a period; voided entries and carried balances do not count', () => {
  const e = (id, customer_id, type, amount, at, x = {}) => ({ id, customer_id, type, amount, created_at: `2026-12-${at}T10:00:00.000Z`, ...x });
  const entries = [
    e('1', 'a', 'sale_credit', 5000, '15', { invoice_id: 'i1' }),
    e('2', 'a', 'payment', -2000, '16', { payment_id: 'p1' }),
    e('3', 'b', 'adjustment', 3000, '16'),
    e('4', 'b', 'adjustment', -500, '16', { note: 'خصم' }),
    e('5', 'c', 'payment', -1000, '16', { payment_id: 'p2' }),
    e('6', 'c', 'payment', 1000, '16', { payment_id: 'p3', note: 'void:5' }),
    e('7', 'd', 'opening', 9000, '16'),
    e('8', 'a', 'return_credit', -700, '16', { invoice_id: 'i2' }),
    e('9', 'e', 'adjustment', 400, '16', { payment_id: 'p4', note: 'صرف رصيد' }),
  ];
  const a = debtActivity(entries, '2026-12-16T00:00:00.000Z', '2026-12-17T00:00:00.000Z');
  assert.deepEqual([a.newDebt, a.collected, a.discounts, a.returned, a.paidOut], [3000, 2000, 500, 700, 400]);
  assert.deepEqual(a.rows.map((r) => r.customer_id), ['b', 'a', 'e']);
  assert.equal(debtActivity(entries, '2026-12-15T00:00:00.000Z', '2026-12-16T00:00:00.000Z').newDebt, 5000);
});

test('bulk price: percent or amount, rounded to the step, never below one step', () => {
  assert.equal(bulkPrice(450, { percent: 5, step: 10 }), 470);
  assert.equal(bulkPrice(450, { percent: 5, step: 50 }), 450);
  assert.equal(bulkPrice(1000, { percent: -10, step: 10 }), 900);
  assert.equal(bulkPrice(450, { amount: 50, step: 10 }), 500);
  assert.equal(bulkPrice(20, { percent: -90, step: 50 }), 50);
});

test('how-to search finds the guide topic for a plain question', () => {
  assert.equal(searchHelp('كيف اطبع ملصقات الباركود').topics[0].id, 'labels');
  assert.equal(searchHelp('كيف أعمل مرتجع؟').topics[0].id, 'returns');
  assert.ok(searchHelp('كيف اضيف اصنافي بسرعة').faq.length > 0);
  assert.deepEqual(searchHelp('كيف'), { topics: [], faq: [] });
});

test('the assistant explains the features of 1.58–1.62 when asked in everyday words', () => {
  const ask = {
    dues: ['كيف أحط موعد سداد لفاتورة دين؟', 'مين فات موعد سداده؟'],
    custprices: ['كيف أعمل سعر خاص لزبون؟', 'بدي أعطي أبو خالد سعر أرخص دايمًا'],
    offers: ['كيف أعمل سعر أقل لما ياخذ كمية؟'],
    trail: ['كيف أشوف شو انحذف من السلة؟', 'الكاشير عم يحذف أصناف قبل الدفع'],
    supply: ['كيف أعمل طلبية للتاجر؟', 'وصلت البضاعة ناقصة شو أعمل؟', 'كيف أقارن اللي طلبته باللي وصل؟'],
    shops: ['عندي محلين كيف أشوفهم مع بعض؟', 'كيف أضيف فرع؟'],
    reps: ['عندي مندوب مبيعات بسيارة', 'كيف أحاسب المندوب آخر النهار؟'],
    shared: ['كيف أبعت الفاتورة لدفتر الزبون؟', 'كيف أستقبل فاتورة التاجر بدون ما أكتبها؟', 'وصلني رمز فاتورة من تاجر', 'كيف أوقف وصول الفواتير من تاجر؟'],
    liquidity: ['كم لازم أحول من الكاش للتطبيق؟', 'ميزان الكاش والتطبيق'],
  };
  for (const [id, list] of Object.entries(ask)) for (const q of list) assert.equal(searchHelp(q).topics[0]?.id, id, q);
  for (const q of ['شو الجديد بالتطبيق؟', 'شو الميزات الجديدة؟', 'شو آخر تحديث؟']) {
    const r = searchHelp(q);
    assert.deepEqual([r.topics.length, r.faq.length], [0, 1], q);
    assert.match(r.faq[0].a, /فواتير التجار/);
  }
  assert.ok(searchHelp('كيف أضيف زبون جديد؟').topics.length > 0); // «جديد» وحدها لا تخطف السؤال
});

test('the assistant explains why the profit looks wrong and how to set a missing cost', () => {
  for (const q of ['ليش الربح عندي أكبر من الحقيقة؟', 'الربح غلط', 'مبيعات بلا تكلفة']) assert.equal(searchHelp(q).topics[0]?.id, 'costs', q);
  for (const q of ['سعر الدجاج بتغير كل يوم', 'كيف أغير تكلفة الخضار كل يوم؟']) assert.equal(searchHelp(q).topics[0]?.id, 'today-prices', q);
  assert.match(searchHelp('شو الجديد بالتطبيق؟').faq[0].a, /كم كلّفك/);
});

test('context tells the model which optional features are on and that the question was spoken', () => {
  const t = contextText({ now: new Date(2026, 11, 16, 9, 5), features: ['التقسيط', 'الطلبيات'], voice: true });
  assert.match(t, /ميزات مفعّلة في المحل: التقسيط، الطلبيات\./);
  assert.match(t, /قيل بالميكروفون/);
  assert.doesNotMatch(contextText({}), /الميكروفون|ميزات/);
});
