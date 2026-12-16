import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTier, escalateReason, toMinor, toMajor, toMilli, resolveOne, textOf, callsOf, contextText, FAST_ROUNDS } from '../src/domain/assistant.js';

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
