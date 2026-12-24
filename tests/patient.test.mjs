// قراءة صورة بعد الرجوع من الكاميرا: الشبكة تتأخر لحظات، فلا نقول «لا إنترنت» من أول محاولة.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patient } from '../src/features/ask/agent.js';

const lost = () => Object.assign(new Error('network'), { code: 'network' });
const run = async (answers, opts = {}) => {
  let calls = 0;
  const send = async () => { const a = answers[calls++]; if (a instanceof Error) throw a; return a; };
  try { return [await patient(send, { waits: [1, 1], ...opts }), calls]; } catch (e) { return [e.code, calls]; }
};

test('a dropped connection is tried again, and only that', async () => {
  assert.deepEqual(await run(['ok']), ['ok', 1]);
  assert.deepEqual(await run([lost(), lost(), 'ok']), ['ok', 3]);
  assert.deepEqual(await run([lost(), lost(), lost(), 'ok']), ['network', 3]);
  assert.deepEqual(await run([Object.assign(new Error('x'), { code: 'daily limit' }), 'ok']), ['daily limit', 1]);
  assert.deepEqual(await run([lost(), 'ok'], { quick: -1 }), ['network', 1]); // انتظر طويلًا ثم انقطع: لا يُعاد
});
