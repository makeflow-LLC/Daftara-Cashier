import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import nacl from 'tweetnacl';
import { createDb } from '../src/core/db.js';
import { createLicense, LICENSE_META } from '../src/core/license.js';
import { createPay, walletNumber, digits, payMessage } from '../src/core/pay.js';
import { makeCode } from '../src/domain/license.js';
import { uuid } from '../src/core/ids.js';

const DAY = 86400000;
const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
const pub = Buffer.from(keys.publicKey).toString('base64');
const verifier = async () => (m, s, k) => nacl.sign.detached.verify(m, s, k);
const ymd = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const codeFor = (lic, until, plan = 'm') => makeCode({ device: lic.device, expires: ymd(until), plan }, (m) => nacl.sign.detached(m, keys.secretKey));

let n = 0;
/** جهاز + وسيط مقلَّد: server(action, body) يرد كما يرد pay/index.php. */
async function setup({ at = Date.UTC(2026, 5, 1), flavor = 'direct', billing = null, server } = {}) {
  const db = createDb(Dexie, `pay-${++n}-${Date.now()}`);
  await db.open();
  const time = { now: at };
  const meta = { async get(k, d = null) { const r = await db.meta.get(k); return r && r.value !== undefined && r.value !== null ? r.value : d; }, set: (key, value) => db.meta.put({ key, value }) };
  const deviceId = uuid();
  const mkLic = async () => { const l = createLicense({ meta, info: {}, deviceId, clock: () => time.now, publicKey: pub, verifier, billing }); await l.init(); return l; };
  const lic = await mkLic();
  const calls = [];
  const request = async (action, body) => { calls.push([action, body]); return server(action, body, lic); };
  const mkPay = (l = lic) => createPay({ meta, license: l, flavor, shopName: () => 'بقالة الأمل', request, clock: () => time.now });
  return { meta, time, lic, mkLic, pay: mkPay(), mkPay, calls };
}

test('wallet numbers and codes are read as people type them', () => {
  assert.equal(walletNumber('0591234567'), '0591234567');
  assert.equal(walletNumber('+970 59-123-4567'), '0591234567');
  assert.equal(walletNumber('٠٥٦١٢٣٤٥٦٧'), '0561234567');
  assert.equal(walletNumber('591234567'), '0591234567');
  assert.equal(walletNumber('0541234567'), null);
  assert.equal(walletNumber('05912'), null);
  assert.equal(digits(' ١٢٣ 45 '), '12345');
  assert.match(payMessage('unknown device'), /المزامنة/);
  assert.match(payMessage('something new'), /غير متاح/);
});

test('the Google Play build never offers it; other builds ask the server', async () => {
  const play = await setup({ flavor: 'play', server: () => ({ ok: true, on: true }) });
  assert.equal(play.pay.possible(), false);
  assert.equal(await play.pay.check(), false);
  assert.equal(play.calls.length, 0);
  const billing = await setup({ billing: { info: async () => ({ ok: false }) }, server: () => ({ ok: true, on: true }) });
  assert.equal(billing.pay.possible(), false);

  let on = false;
  const d = await setup({ server: () => ({ ok: true, on }) });
  assert.equal(await d.pay.check(), false);
  on = true;
  assert.equal(await d.pay.check(), true);    // «لا» لا تُحفظ: يُسأل من جديد
  assert.equal(await d.pay.check(), true);
  assert.equal(d.calls.length, 2);             // و«نعم» تُحفظ
  const down = await setup({ server: () => { throw new Error('offline'); } });
  assert.equal(await down.pay.check(), false);
});

test('pay during the trial: the code arrives, the app is active, and nothing is left pending', async () => {
  const t0 = Date.UTC(2026, 5, 1);
  let order = null;
  const s = await setup({ at: t0, server: (action, body, lic) => {
    if (action === 'start') { order = 'o-1'; return { ok: true, order, status: 'otp_sent', amount: 30, attempts_left: 3, codes: null }; }
    if (action === 'confirm' && body.otp !== '12345') return { ok: false, error: 'bad otp', order, status: 'otp_sent', attempts_left: 2, codes: null };
    return { ok: true, order, status: 'paid', codes: { code: codeFor(lic, t0 + 60 * DAY), online: false, plan: 'monthly' } };
  } });
  const r = await s.pay.start({ plan: 'monthly', mobile: '0591234567' });
  assert.equal(r.order, 'o-1');
  const sent = s.calls[0][1];
  assert.deepEqual([sent.device, sent.kind, sent.mobile, sent.shop, sent.proof], [s.lic.device, 'monthly', '0591234567', 'بقالة الأمل', '']);
  assert.equal(sent.trial, new Date(t0 + 30 * DAY).toISOString().slice(0, 10));   // التجربة لا تضيع
  assert.equal((await s.pay.pending()).order, 'o-1');

  const bad = await s.pay.confirm('o-1', '99999');
  assert.equal(bad.error, 'bad otp');
  assert.equal(s.lic.state.status, 'trial');
  assert.ok(await s.pay.pending());

  const good = await s.pay.confirm('o-1', ' ١٢٣٤٥ ');
  assert.equal(s.calls.at(-1)[1].otp, '12345');
  assert.equal(good.status, 'paid');
  assert.equal(good.activated, true);
  assert.equal(s.lic.state.status, 'active');
  assert.equal(s.lic.state.plan, 'monthly');
  assert.equal(await s.pay.pending(), null);
});

test('renewing sends the current code, not a trial date', async () => {
  const t0 = Date.UTC(2026, 5, 1);
  const s = await setup({ at: t0, server: () => ({ ok: true, order: 'o-2', status: 'otp_sent', amount: 300 }) });
  const mine = codeFor(s.lic, t0 + 20 * DAY);
  assert.ok((await s.lic.redeem(mine)).ok);
  await s.pay.start({ plan: 'yearly', mobile: '0591234567' });
  assert.equal(s.calls[0][1].proof, mine);
  assert.equal(s.calls[0][1].trial, '');
});

test('a refused start leaves nothing behind, and a network failure is an answer, not a crash', async () => {
  const s = await setup({ server: () => ({ ok: false, error: 'slow down' }) });
  assert.equal((await s.pay.start({ plan: 'monthly', mobile: '0591234567' })).error, 'slow down');
  assert.equal(await s.pay.pending(), null);
  const down = await setup({ server: () => { throw new Error('offline'); } });
  assert.equal((await down.pay.start({ plan: 'monthly', mobile: '0591234567' })).error, 'network');
  assert.equal((await down.pay.confirm('o', '12345')).error, 'network');
});

test('paid while the app was closed: applied at the next open', async () => {
  const t0 = Date.UTC(2026, 5, 1);
  let state = 'processing';
  const s = await setup({ at: t0, server: (action, body, lic) => {
    if (action === 'start') return { ok: true, order: 'o-3', status: 'otp_sent', amount: 30 };
    if (state === 'paid') return { ok: true, order: 'o-3', status: 'paid', codes: { code: codeFor(lic, t0 + 60 * DAY), online: true, plan: 'monthly' } };
    return { ok: true, order: 'o-3', status: state, codes: null };
  } });
  await s.pay.start({ plan: 'monthly', mobile: '0591234567' });
  assert.equal((await s.pay.confirm('o-3', '12345')).status, 'processing');
  assert.equal((await s.pay.pending()).order, 'o-3');      // قيد التأكيد: تبقى محفوظة

  // أُغلق التطبيق وفُتح: خدمة جديدة تقرأ ما حُفظ
  const lic2 = await s.mkLic();
  const pay2 = s.mkPay(lic2);
  assert.equal((await pay2.resume()).status, 'processing');
  assert.equal(lic2.state.status, 'trial');
  state = 'paid';
  const r = await pay2.resume();
  assert.deepEqual([r.status, r.activated, r.online, r.plan], ['paid', true, true, 'monthly']);
  assert.equal(lic2.state.status, 'active');
  assert.equal(await pay2.resume(), null);                  // لا شيء بعدها
});

test('a payment that failed or expired is forgotten; an old one is not asked about for ever', async () => {
  let state = 'expired';
  const s = await setup({ server: (action) => (action === 'start' ? { ok: true, order: 'o-4', status: 'otp_sent' } : { ok: true, order: 'o-4', status: state, codes: null }) });
  await s.pay.start({ plan: 'monthly', mobile: '0591234567' });
  assert.equal((await s.pay.resume()).status, 'expired');
  assert.equal(await s.pay.pending(), null);

  state = 'otp_sent';
  await s.pay.start({ plan: 'monthly', mobile: '0591234567' });
  assert.ok(await s.pay.resume());
  s.time.now += 4 * DAY;
  assert.equal(await s.pay.resume(), null);
});

test('a shop the server activates without a code: paid, and left to the sync to bring', async () => {
  const s = await setup({ server: (action) => (action === 'start' ? { ok: true, order: 'o-5', status: 'otp_sent' }
    : { ok: true, order: 'o-5', status: 'paid', codes: { code: '', online: true, plan: 'yearly' } }) });
  await s.pay.start({ plan: 'yearly', mobile: '0591234567' });
  const r = await s.pay.confirm('o-5', '12345');
  assert.deepEqual([r.status, r.activated, r.online], ['paid', false, true]);
  assert.equal(await s.pay.pending(), null);
});

test('a forged "paid" answer activates nothing: the code is verified like any other', async () => {
  const other = nacl.sign.keyPair();
  const s = await setup({ server: (action, body, lic) => (action === 'start' ? { ok: true, order: 'o-6', status: 'otp_sent' }
    : { ok: true, order: 'o-6', status: 'paid', codes: { code: makeCode({ device: lic.device, expires: '20991231', plan: 'y' }, (m) => nacl.sign.detached(m, other.secretKey)), online: false } }) });
  await s.pay.start({ plan: 'yearly', mobile: '0591234567' });
  const r = await s.pay.confirm('o-6', '12345');
  assert.equal(r.activated, false);
  assert.equal(s.lic.state.status, 'trial');
});

test('the pending payment survives restoring a backup', () => {
  assert.ok(LICENSE_META.includes('pay:pending'));
});
