// يجرّب الدفع بجوال باي في شاشة الاشتراك داخل متصفح حقيقي: الدفع أولًا، الوسيلة الأخرى عند الطلب،
// رقم خاطئ، رمز خاطئ، ثم الدفع والتفعيل وبقاؤه بعد إعادة الفتح.
//   node scripts/pay-e2e.mjs                    الوسيط مقلَّد هنا
//   PAY_E2E_URL=http://127.0.0.1:8791/index.php node scripts/pay-e2e.mjs
//       وسيط حقيقي (pay/index.php من مستودع daftara مع قاعدة بياناته: هناك
//       PAY_TEST_SEED=9 PAY_TEST_SERVE=1 node supabase/test-pay.mjs). الرمز الصحيح 12345.
// يحتاج Playwright مع Chromium (غير مذكور في package.json): npm i --no-save playwright
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const require = createRequire(import.meta.url);
const nacl = require('tweetnacl');
const { chromium } = require('playwright');
const PORT = 8097, base = `http://127.0.0.1:${PORT}/`;
const REAL = process.env.PAY_E2E_URL || '';
const SHOTS = process.env.PAY_E2E_SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// مفتاح تجريبي مكان مفتاح MakeFlow: الكود يُتحقق منه في التطبيق كما في الحقيقة
const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
const b64url = (b) => Buffer.from(b).toString('base64url');
const dcs = (device, until, plan) => {
  const payload = `${device}|${until}|${plan}`;
  return `DCS-${b64url(Buffer.from(payload))}.${b64url(nacl.sign.detached(Buffer.from(`cashier-license-v1|${payload}`), keys.secretKey))}`;
};

let failed = 0, passed = 0;
const ok = (cond, name) => { if (cond) { passed++; console.log(`  ok  ${name}`); } else { failed++; console.log(`  FAIL ${name}`); } };

execFileSync('node', ['scripts/build-www.mjs', 'www'], { stdio: 'ignore' });
const server = spawn('node', ['scripts/serve.mjs', 'www', String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 600));
const browser = await chromium.launch();

/** صفحة جديدة بمحل جديد، على شاشة الاشتراك. mock: حالة الوسيط المقلَّد. */
async function open({ on = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, locale: 'ar' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  page error:', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('  console error:', m.text()); });
  const mock = { on, orders: new Map(), starts: [], n: 0 };
  await page.route('**/src/core/license.js', async (route) => {
    const src = readFileSync('www/src/core/license.js', 'utf8').replace(/LICENSE_PUBLIC_KEY = '[^']+'/, `LICENSE_PUBLIC_KEY = '${Buffer.from(keys.publicKey).toString('base64')}'`);
    await route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: src });
  });
  await page.route('https://makeflow.tech/apps/pay/**', async (route) => {
    const req = route.request(), url = new URL(req.url()), a = url.searchParams.get('a');
    const body = req.method() === 'POST' ? JSON.parse(req.postData() || '{}') : null;
    const json = (j) => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(j) });
    if (url.searchParams.get('app') !== 'cashier') return json({ ok: false, error: 'bad request' });
    if (REAL) {
      const res = await fetch(`${REAL}?a=${a}&app=cashier`, body ? { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) } : {});
      if (a === 'start') mock.starts.push(body);
      return json(await res.json());
    }
    if (a === 'info') return json({ ok: true, on: mock.on });
    if (a === 'start') {
      mock.starts.push(body);
      if (!/^05[69]\d{7}$/.test(body.mobile)) return json({ ok: false, error: 'bad mobile' });
      const order = `o-${++mock.n}`;
      mock.orders.set(order, { ...body, left: 3 });
      return json({ ok: true, order, kind: body.kind, amount: body.kind === 'yearly' ? 300 : 30, status: 'otp_sent', attempts_left: 3, codes: null });
    }
    const o = mock.orders.get(body.order);
    if (!o) return json({ ok: false, error: 'no order' });
    const view = (more) => ({ ok: true, order: body.order, kind: o.kind, amount: o.kind === 'yearly' ? 300 : 30, status: 'otp_sent', attempts_left: o.left, codes: null, ...more });
    if (a === 'confirm' && body.otp !== '12345') { o.left--; return json(view({ ok: false, error: 'bad otp' })); }
    const d = new Date(Date.now() + (o.kind === 'yearly' ? 395 : 61) * 86400000);
    const until = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return json(view({ status: 'paid', codes: { code: dcs(o.device, until, o.kind === 'yearly' ? 'y' : 'm'), until, online: false, plan: o.kind } }));
  });
  await page.goto(base);
  await page.fill('#shop-name', 'سوبرماركت الأمل');
  await page.fill('#shop-phone', '0599123456');
  await page.click('button[type=submit]');
  await page.click('[data-type=grocery]');
  await page.waitForTimeout(700);
  await page.evaluate(() => { location.hash = '#/subscribe'; });
  await page.waitForSelector('.plans');
  await page.waitForTimeout(600);
  return { ctx, page, mock };
}
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const seen = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const text = (page, sel) => page.locator(sel).first().innerText();

try {
  console.log('pay first');
  let { ctx, page, mock } = await open();
  ok(await seen(page, '.jp-pay') && /300/.test(await text(page, '.jp-pay')) && /جوال باي/.test(await text(page, '.jp-pay')), 'the pay button is the one thing to do, with the yearly price');
  ok(!(await seen(page, '.lic-device')) && !(await seen(page, '.lic-code')) && !(await seen(page, '.btn-wa')) && !(await seen(page, '.lic-steps')), 'no device number, no code box, no WhatsApp steps yet');
  await shot(page, '1-pay-first');
  await page.click('.plans .plan:nth-child(2)');
  ok(/30 ₪/.test(await text(page, '.jp-pay')) && !/300/.test(await text(page, '.jp-pay')), 'choosing the month changes the price on the button');

  console.log('the other way, on request');
  await page.click('.jp-other');
  ok(await seen(page, '.btn-wa') && await seen(page, '.lic-device') && await seen(page, '.lic-code') && !(await seen(page, '.jp-pay')), 'the other way shows WhatsApp, the device number and the code box');
  await shot(page, '2-other-way');
  await page.click('.jp-other');
  ok(await seen(page, '.jp-pay') && !(await seen(page, '.lic-device')), 'and one tap goes back to paying');

  console.log('paying');
  await page.click('.jp-pay');
  await page.waitForSelector('.sheet .jp-in');
  await page.fill('.sheet .jp-in', '0541234567');
  await page.click('.sheet .jp-go');
  ok(/059/.test(await text(page, '.jp-err')) && mock.starts.length === 0, 'a number that is not a wallet is stopped before anything is sent');
  await shot(page, '3-mobile');
  await page.fill('.sheet .jp-in', '059 123 0001');
  await page.click('.sheet .jp-go');
  await page.waitForSelector('.sheet .jp-otp');
  const sent = mock.starts.at(-1);
  ok(sent.kind === 'monthly' && sent.mobile === '0591230001' && /^[2-9A-Z]{5}-[2-9A-Z]{5}$/.test(sent.device) && /^\d{4}-\d\d-\d\d$/.test(sent.trial) && sent.shop === 'سوبرماركت الأمل', 'the request carries the device, the plan, the wallet and the trial end');
  await shot(page, '4-otp');
  await page.fill('.sheet .jp-otp', '99999');
  await page.click('.sheet .jp-go');
  await page.waitForFunction(() => document.querySelector('.jp-err')?.textContent.includes('محاولتان'));
  ok(true, 'a wrong code says how many tries are left');
  await shot(page, '5-wrong-otp');
  await page.fill('.sheet .jp-otp', '12345');
  await page.click('.sheet .jp-go');
  await page.waitForFunction(() => document.querySelector('.lic-status strong')?.textContent.includes('فعّال'), null, { timeout: 15000 });
  await page.waitForTimeout(400);
  ok(/شهري/.test(await text(page, '.lic-status strong')) && !(await seen(page, '.sheet')), 'the right code: paid, the sheet closes, the monthly subscription is active');
  ok(/تم الدفع/.test(await text(page, '.toast')), 'and it says so');
  await shot(page, '6-active');
  await page.reload();
  await page.waitForSelector('.plans');
  ok(/فعّال/.test(await text(page, '.lic-status strong')), 'and it is still active after reopening the app');
  ok(await page.evaluate(async () => { const { app } = await import('/src/core/app.js'); return (await app.pay.pending()) === null && !app.license.state.readOnly; }), 'nothing is left pending');
  await ctx.close();

  if (!REAL) {
    console.log('when paying is not available');
    ({ ctx, page, mock } = await open({ on: false }));
    ok(!(await seen(page, '.jp-pay')) && !(await seen(page, '.jp-other')) && await seen(page, '.btn-wa') && await seen(page, '.lic-device') && await seen(page, '.lic-code'), 'the screen is as it was: WhatsApp and the code box');
    await ctx.close();
  }
} catch (e) {
  failed++;
  console.log(`  FAIL ${e.message.split('\n')[0]}`);
} finally {
  await browser.close();
  server.kill();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
