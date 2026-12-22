// خصوصية الشاشة: نافذة اختيار الزبون لا تكشف أسماء الناس ولا ديونهم لزبون واقف أمام الكاشير.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickerMatches, phoneTail } from '../src/domain/privacy.js';

const list = [{ name: 'محمود', phone: '0597555666' }, { name: 'أبو أحمد', phone: '0599111222' }, { name: 'أم علي', phone: null }];
const search = (l, q) => l.filter((c) => c.name.includes(q) || (c.phone || '').includes(q));

test('no names before two characters, unless the cashier asks for all of them', () => {
  assert.equal(pickerMatches(list, '', search), null);
  assert.equal(pickerMatches(list, ' م ', search), null);
  assert.deepEqual(pickerMatches(list, 'مح', search).map((c) => c.name), ['محمود']);
  assert.deepEqual(pickerMatches(list, '0599', search).map((c) => c.name), ['أبو أحمد']);
  assert.equal(pickerMatches(list, '', search, true).length, 3);
});

test('only the last digits of a phone are shown', () => {
  assert.equal(phoneTail('0599111222'), '••• 222');
  assert.equal(phoneTail(null), '');
});

test('the customer picker never renders a balance', () => {
  assert.ok(!/balance\)|money/.test(readFileSync('src/features/customers/picker.js', 'utf8')));
});
