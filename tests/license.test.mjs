import { test } from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import { licenseState, trustedNow, deviceCode, makeCode, verifyCode, extractCode, subscribeMessage, LOCKED_TABLES, TRIAL_DAYS } from '../src/domain/license.js';
import { TABLE } from '../src/sync/tables.js';

const DAY = 86400000;
const t0 = Date.parse('2026-11-14T08:00:00Z');
const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
const sign = (m) => nacl.sign.detached(m, kp.secretKey);
const ctx = (x = {}) => ({ device: 'ABCDE-FGHJK', publicKey: kp.publicKey, verify: nacl.sign.detached.verify, now: t0, ...x });

test('trial: 30 days from install, then read-only', () => {
  assert.equal(TRIAL_DAYS, 30);
  let s = licenseState({ now: t0, installedAt: t0 });
  assert.deepEqual([s.status, s.readOnly, s.daysLeft], ['trial', false, 30]);
  s = licenseState({ now: t0 + 29.5 * DAY, installedAt: t0 });
  assert.deepEqual([s.status, s.daysLeft], ['trial', 1]);
  s = licenseState({ now: t0 + 30 * DAY, installedAt: t0 });
  assert.deepEqual([s.status, s.readOnly], ['expired', true]);
  // الخادم يعرف أن هذا الجهاز جرّب من قبل: التجربة لا تتجدد بإعادة التثبيت
  s = licenseState({ now: t0, installedAt: t0, server: { is_active: true, trial_ends_at: new Date(t0 - DAY).toISOString() } });
  assert.equal(s.status, 'expired');
});

test('paid: active, 3 days grace, expiry; admin block wins', () => {
  const until = new Date(t0 + 10 * DAY).toISOString();
  let s = licenseState({ now: t0, installedAt: t0 - 90 * DAY, server: { is_active: true, plan: 'yearly', expires_at: until } });
  assert.deepEqual([s.status, s.daysLeft, s.plan], ['active', 10, 'yearly']);
  s = licenseState({ now: t0 + 12 * DAY, installedAt: t0 - 90 * DAY, server: { is_active: true, expires_at: until } });
  assert.deepEqual([s.status, s.readOnly, s.daysLeft], ['grace', false, 1]);
  s = licenseState({ now: t0 + 14 * DAY, installedAt: t0 - 90 * DAY, server: { is_active: true, expires_at: until } });
  assert.deepEqual([s.status, s.readOnly], ['expired', true]);
  s = licenseState({ now: t0, installedAt: t0, server: { is_active: false, expires_at: until } });
  assert.deepEqual([s.status, s.readOnly], ['blocked', true]);
  // كود تفعيل بلا إنترنت يكفي وحده، والأبعد تاريخًا يفوز
  s = licenseState({ now: t0, installedAt: t0 - 90 * DAY, code: { expiresAt: new Date(t0 + 40 * DAY).toISOString(), plan: 'monthly' }, server: { is_active: true, expires_at: until, plan: 'x' } });
  assert.deepEqual([s.status, s.daysLeft, s.plan], ['active', 40, 'monthly']);
  assert.equal(licenseState({ now: t0, installedAt: t0 - 90 * DAY, play: { active: true, plan: 'monthly' } }).status, 'active');
});

test('clock cannot be turned back', () => {
  assert.equal(trustedNow(1000, 5000), 5000);
  assert.equal(trustedNow(9000, 5000), 9000);
  assert.equal(trustedNow(9000, null), 9000);
});

test('device code is short, stable and unambiguous', () => {
  const c = deviceCode('a3f09b12cc45de78ff');
  assert.match(c, /^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/);
  assert.equal(c, deviceCode('a3f09b12cc45de78'));
  assert.notEqual(c, deviceCode('a3f09b12cc45de79'));
});

test('activation codes: signed for one device and one date; forgeries fail', () => {
  const code = makeCode({ device: 'ABCDE-FGHJK', expires: '20261231', plan: 'y' }, sign);
  assert.ok(code.startsWith('DCS-'));
  const ok = verifyCode(`تفضل كود التفعيل:\n${code}\nشكرًا`, ctx());
  assert.equal(ok.ok, true);
  assert.equal(ok.plan, 'yearly');
  assert.equal(new Date(ok.expiresAt).getFullYear(), 2026);
  assert.equal(extractCode(`x ${code} y`), code);
  assert.equal(verifyCode(code, ctx({ device: 'ZZZZZ-ZZZZZ' })).reason, 'هذا الكود لجهاز آخر');
  assert.equal(verifyCode(code, ctx({ now: Date.parse('2027-02-01') })).reason, 'انتهت مدة هذا الكود');
  // تغيير التاريخ داخل الكود يُبطل التوقيع
  const forged = makeCode({ device: 'ABCDE-FGHJK', expires: '20991231', plan: 'y' }, () => sign(new TextEncoder().encode('x')));
  assert.equal(verifyCode(forged, ctx()).reason, 'الكود غير صحيح');
  const other = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
  assert.equal(verifyCode(makeCode({ device: 'ABCDE-FGHJK', expires: '20991231', plan: 'y' }, (m) => nacl.sign.detached(m, other.secretKey)), ctx()).ok, false);
  assert.equal(verifyCode('مرحبا', ctx()).ok, false);
  assert.equal(verifyCode('DCS-abc.def', ctx()).ok, false);
});

test('read-only locks selling and stock tables but not payments', () => {
  for (const t of LOCKED_TABLES) assert.ok(TABLE[t], t);
  for (const t of ['payments', 'customer_entries', 'supplier_entries', 'cash_sessions', 'shops']) assert.ok(!LOCKED_TABLES.includes(t));
  const m = subscribeMessage({ shopName: 'بقالة النور', device: 'ABCDE-FGHJK', plan: 'yearly', shopId: 's1' });
  assert.ok(m.includes('300 شيكل') && m.includes('ABCDE-FGHJK') && m.includes('بقالة النور'));
});

test('owner generator page: up to date, and its codes are accepted by the app', async () => {
  const { readFileSync } = await import('node:fs');
  const { buildGenerator } = await import('../scripts/build-generator.mjs');
  const nacl = (await import('tweetnacl')).default;
  const { verifyCode, subscribeMessage, unb64 } = await import('../src/domain/license.js');
  const html = readFileSync('tools/license-generator.html', 'utf8');
  assert.equal(html, buildGenerator(), 'run: node scripts/build-generator.mjs');
  const logic = /<script id="logic">([\s\S]*?)<\/script>/.exec(html)[1];
  const api = new Function(`${logic}; return { makeCashierCode, findCashierDevice, CASHIER_PUBLIC_KEY, makeCashierReset, parseCashierReset };`)();
  const { LICENSE_PUBLIC_KEY } = await import('../src/core/license.js');
  assert.equal(api.CASHIER_PUBLIC_KEY, LICENSE_PUBLIC_KEY);
  assert.ok(readFileSync('supabase/migrations/0003_licensing.sql', 'utf8').includes(LICENSE_PUBLIC_KEY), 'server uses the same public key');
  const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(3));
  const msg = subscribeMessage({ shopName: 'بقالة', device: 'ABCDE-FGHJK', plan: 'yearly', until: Date.UTC(2027, 0, 15, 12) });
  assert.match(msg, /الاشتراك الحالي حتى: 2027-01-15/);
  const trialMsg = subscribeMessage({ shopName: 'بقالة', device: 'ABCDE-FGHJK', plan: 'monthly', trialUntil: Date.UTC(2026, 11, 20, 12) });
  assert.match(trialMsg, /التجربة المجانية حتى: 2026-12-20/);
  assert.doesNotMatch(trialMsg, /الاشتراك الحالي/);
  assert.match(html, /\(\?:الاشتراك الحالي\|التجربة المجانية\) حتى:/, 'generator starts the plan after the trial ends');
  const device = api.findCashierDevice(msg);
  assert.equal(device, 'ABCDE-FGHJK');
  const code = api.makeCashierCode(nacl, keys.secretKey, device, '20991231', 'y');
  const r = verifyCode(code, { device, publicKey: keys.publicKey, verify: nacl.sign.detached.verify, now: Date.UTC(2026, 0, 1) });
  assert.ok(r.ok);
  assert.equal(r.plan, 'yearly');
  // كود إعادة تعيين كلمة السر: نفس الصيغة التي يتحقق منها الخادم
  const { resetRequestMessage, resetMessage, extractResetCode } = await import('../src/domain/account.js');
  const q = api.parseCashierReset(resetRequestMessage({ phone: '970599123456', request: '07E4-6405', shopName: 'بقالة' }));
  assert.deepEqual({ ...q }, { phone: '970599123456', request: '07E4-6405' });
  const rc = api.makeCashierReset(nacl, keys.secretKey, q.phone, q.request);
  assert.equal(extractResetCode(`الكود:\n${rc}`), rc);
  const sig = Buffer.from(rc.slice(4), 'base64url');
  assert.ok(nacl.sign.detached.verify(new TextEncoder().encode(resetMessage(q.phone, q.request)), sig, keys.publicKey));
  void unb64;
});

test('smart assistant plans: ma/ya codes, upgrade price, request message', async () => {
  const { aiUpgradePrice, planHasAi, PLAN_PRICE } = await import('../src/domain/license.js');
  assert.deepEqual([PLAN_PRICE.monthly, PLAN_PRICE.yearly, PLAN_PRICE.monthly_ai, PLAN_PRICE.yearly_ai], [30, 300, 50, 500]);
  // 20 لكل شهر متبقٍّ أو جزء منه، وسقفه 200 (نفس حساب cashier_pay_begin)
  assert.deepEqual([1, 21, 31, 32, 33, 101, 366, 800].map(aiUpgradePrice), [20, 20, 20, 20, 40, 80, 200, 200]);
  assert.ok(planHasAi('ma') && planHasAi('ya') && !planHasAi('m') && !planHasAi('y'));
  const until = '20270115';
  for (const [p, plan, ai] of [['m', 'monthly', false], ['y', 'yearly', false], ['ma', 'monthly', true], ['ya', 'yearly', true]]) {
    const r = verifyCode(makeCode({ device: 'ABCDE-FGHJK', expires: until, plan: p }, sign), ctx());
    assert.deepEqual([r.ok, r.plan, r.ai], [true, plan, ai], p);
  }
  assert.match(subscribeMessage({ shopName: 'ب', device: 'ABCDE-FGHJK', plan: 'yearly_ai' }), /سنوي مع المساعد الذكي — 500 شيكل/);
  assert.match(subscribeMessage({ shopName: 'ب', device: 'ABCDE-FGHJK', plan: 'ai', until: Date.UTC(2027, 0, 15, 12) }), /إضافة المساعد الذكي[\s\S]*الاشتراك الحالي حتى: 2027-01-15/);
});

test('license service keeps the assistant code apart from renewals', async () => {
  const { createLicense } = await import('../src/core/license.js');
  const store = new Map();
  const meta = { get: async (k, d) => (store.has(k) ? store.get(k) : d), set: async (k, v) => { store.set(k, v); } };
  let now = t0;
  const lic = createLicense({ meta, info: { deviceKey: 'abcdef0123456789' }, clock: () => now, publicKey: btoa(String.fromCharCode(...kp.publicKey)), verifier: async () => nacl.sign.detached.verify });
  await lic.init();
  const dev = lic.device;
  const mk = (expires, plan) => makeCode({ device: dev, expires, plan }, sign);
  assert.equal(lic.aiUntil, 0);
  assert.ok((await lic.redeem(mk('20261210', 'ma'))).ok);
  assert.ok(lic.aiUntil > now && lic.aiCode.startsWith('DCS-'));
  // تجديد عادي بعده: الاشتراك يطول، والمساعد يبقى حتى موعده
  const plain = mk('20270110', 'm');
  assert.ok((await lic.redeem(plain)).ok);
  assert.equal(lic.codeText, plain);
  assert.ok(lic.aiUntil > 0 && lic.aiCode !== plain);
  now = Date.parse('2026-12-20T08:00:00Z');
  assert.equal(lic.aiUntil, 0);
  assert.equal(lic.aiCode, plain, 'after the assistant ends, the plain code is sent');
});

test('assistant switched on from the admin panel reaches the device through checkin', async () => {
  const { createLicense } = await import('../src/core/license.js');
  const store = new Map();
  const meta = { get: async (k, d) => (store.has(k) ? store.get(k) : d), set: async (k, v) => { store.set(k, v); } };
  const lic = createLicense({ meta, info: { deviceKey: 'abcdef0123456789' }, clock: () => t0, publicKey: btoa(String.fromCharCode(...kp.publicKey)), verifier: async () => nacl.sign.detached.verify });
  await lic.init();
  const base = { is_active: true, plan: 'monthly', expires_at: '2026-12-31T00:00:00Z', trial_ends_at: null, server_now: new Date(t0).toISOString() };
  let answer = { ...base, ai_code: makeCode({ device: 'ZZZZZ-ZZZZZ', expires: '20261231', plan: 'ma' }, sign) };
  const api = { rest: { rpc: async (fn) => (fn === 'cashier_license_checkin' ? answer : null) } };
  await lic.gate({ api, ctx: { shopId: 's' } });
  assert.equal(lic.aiUntil, 0, 'a code for another device is ignored');
  answer = { ...base, ai_code: makeCode({ device: lic.device, expires: '20261231', plan: 'm' }, sign) };
  await lic.gate({ api, ctx: { shopId: 's' } });
  assert.equal(lic.aiUntil, 0, 'a code without the assistant is ignored');
  assert.equal(lic.aiOnUntil, 0);
  // فُعّل للمحل ولم يصل كود الجهاز: لا يقال لصاحبه إن له 10 أسئلة
  answer = { ...base, ai_until: '2026-12-31T00:00:00Z', ai_code: '' };
  await lic.gate({ api, ctx: { shopId: 's' } });
  assert.equal(lic.aiUntil, 0);
  assert.ok(lic.aiOnUntil > t0, 'unlimited as the server said');
  answer = { ...answer, is_active: false };
  await lic.gate({ api, ctx: { shopId: 's' } });
  assert.equal(lic.aiOnUntil, 0, 'a frozen shop has no assistant');
  // باقة يومية من اللوحة لمحل في التجربة
  for (const [ai_daily, is_active, want] of [[30, true, 30], [0, true, Infinity], [null, true, 0], [undefined, true, 0], [30, false, 0]]) {
    answer = { ...base, ai_daily, is_active };
    await lic.gate({ api, ctx: { shopId: 's' } });
    assert.equal(lic.aiDaily, want);
  }
  const good = makeCode({ device: lic.device, expires: '20261231', plan: 'ma' }, sign);
  answer = { ...base, ai_code: good };
  await lic.gate({ api, ctx: { shopId: 's' } });
  assert.ok(lic.aiUntil > t0 && lic.aiCode === good);
  assert.equal(lic.codeText, '', 'the subscription code is untouched');
});
