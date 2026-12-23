// اختبار دخان لنسخة الحاسوب، على جزأين:
//  1) البرنامج نفسه (electron . بنفس ملفات www): الإعداد الأول، رقم الجهاز من ويندوز، قارئ باركود USB، تجربة 30 يومًا.
//  2) المثبَّت المحصَّن (exe): يبدأ ويفتح قاعدة بياناته (فحص سلامة app.asar نجح)، ويرفض أدوات التصحيح عن بُعد.
//     أداة الاختبار نفسها لا تستطيع التحكم بالنسخة المحصَّنة — وهذا المقصود.
//   node test/smoke.mjs [مسار "Daftara Cashier.exe"]
import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const exe = process.argv[2];
const opts = { args: ['.'] };

let app = await electron.launch(opts);
const userData = await app.evaluate(({ app }) => app.getPath('userData'));
await app.close();
process.env.TEST_DATA = userData;
fs.rmSync(userData, { recursive: true, force: true });
app = await electron.launch(opts);
const fail = (msg) => { console.error('::error::' + msg); process.exitCode = 1; };
try {
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 760 }).catch(() => {});
  await win.waitForSelector('#shop-name', { state: 'visible', timeout: 30000 });
  console.log('setup screen shown');

  const info = await win.evaluate(async () => {
    const { app } = await import('/src/core/app.js');
    await app.createShop({ name: 'Shop PC', phone: '', shopType: 'grocery' });
    await app.products.save({ name: 'Sugar', barcode: '6291003000017', sell_price: 500, cost_price: 400 }, { qty: 10000 });
    const freeAtFirst = !app.account.required; // جرّب قبل أن تسجّل
    // محل عمره أيام ولم يبع: ما زال يستكشف. وبعد أن بدأ البيع (3 فواتير): الحساب مطلوب (في النسخة المتصلة بالخادم)
    const shop = await app.db.shops.get(app.ctx.shopId);
    await app.db.shops.put({ ...shop, created_at: new Date(Date.now() - 4 * 86400000).toISOString() });
    await app.account.check();
    const freeWhileExploring = !app.account.required;
    const fake = [1, 2, 3].map((i) => ({ id: `tmp-sale-${i}`, shop_id: shop.id, type: 'sale', status: 'final', number: `T-${i}`, total: 0, created_at: new Date().toISOString(), deleted: false }));
    await app.db.invoices.bulkPut(fake);
    await app.account.check();
    const requiredLater = app.account.required;
    await app.db.invoices.bulkDelete(fake.map((f) => f.id));
    await app.db.shops.put(shop);
    await app.meta.set('account:phone', '970599000000'); // محل له حساب
    return { freeAtFirst, freeWhileExploring, requiredLater, sync: app.config.syncEnabled, flavor: app.info.flavor, device: app.license.device, status: app.license.state.status, days: app.license.state.daysLeft, deviceKey: app.info.deviceKey };
  });
  console.log('info:', JSON.stringify({ ...info, deviceKey: info.deviceKey ? 'set' : null }));
  if (info.flavor !== 'desktop') fail('not running as desktop');
  if (!info.freeAtFirst) fail('a new shop was asked for an account before trying the app');
  if (!info.freeWhileExploring) fail('a shop that has not sold anything was asked for an account');
  if (info.sync && !info.requiredLater) fail('a 3-day-old shop with sales was not asked to create an account');
  if (!info.deviceKey) fail('no device key from Windows');
  if (!/^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/.test(info.device)) fail('device code missing');
  if (info.status !== 'trial' || info.days !== 30) fail('trial is not 30 days');

  await win.evaluate(() => { location.hash = '#/sale'; location.reload(); });
  await win.waitForSelector('input[type=search]', { state: 'visible', timeout: 15000 });
  await win.waitForTimeout(800);
  // قارئ USB: أرقام سريعة ثم Enter، والمؤشر خارج خانة البحث
  await win.evaluate(() => document.activeElement && document.activeElement.blur());
  await win.keyboard.type('6291003000017', { delay: 5 });
  await win.keyboard.press('Enter');
  await win.waitForTimeout(800);
  const cart = await win.textContent('body');
  if (!cart.includes('Sugar')) fail('USB barcode scan did not add the product');
  else console.log('USB scan added the product to the cart');

  if (process.platform === 'win32') await hardware(win);

  await win.screenshot({ path: 'desktop-screenshot.png' });
  if (errors.length) fail('page errors: ' + errors.join(' | '));
} catch (e) {
  fail(String(e && e.stack || e));
} finally {
  await app.close();
}

// أجهزة الكاشير على ويندوز حقيقي: طابعة معرّفة في ويندوز تصل إلى منفذ 9100 محلي (كطابعات الفواتير)، فنقرأ ما يصلها بالضبط
async function hardware(win) {
  let got = Buffer.alloc(0);
  const server = net.createServer((c) => { c.on('data', (d) => { got = Buffer.concat([got, d]); }); c.on('error', () => {}); });
  await new Promise((r) => server.listen(9100, '127.0.0.1', r));
  server.unref();
  const name = 'درج Test';
  const ps = (cmd) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + cmd], { encoding: 'utf8' });
  ps(`Add-PrinterDriver -Name 'Generic / Text Only'; Add-PrinterPort -Name 'drawer-test' -PrinterHostAddress '127.0.0.1' -PortNumber 9100; Add-Printer -Name ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(name).toString('base64')}'))) -DriverName 'Generic / Text Only' -PortName 'drawer-test'`);
  const kick = Buffer.from([0x1b, 0x70, 0, 0x19, 0xfa, 0x1b, 0x70, 1, 0x19, 0xfa]);
  const cut = Buffer.from([0x1d, 0x56, 0x42, 0]);
  // ينتظر حتى يصل min بايت ثم يهدأ الوصول ثانية (لا يصل أمر ثانٍ زائد)
  const arrived = async (min) => {
    for (let i = 0; i < 80 && got.length < min; i++) await new Promise((r) => setTimeout(r, 250));
    for (let n = -1; n !== got.length;) { n = got.length; await new Promise((r) => setTimeout(r, 1000)); }
    const b = got;
    got = Buffer.alloc(0);
    return b;
  };
  const isReceipt = (b) => b.subarray(0, 5).equals(Buffer.from([0x1b, 0x40, 0x1d, 0x76, 0x30])) && b.subarray(-4).equals(cut);
  const send = (target, data) => win.evaluate(([t, d]) => window.cashierDesktop.send(t, d), [target, data.toString('base64')]);

  const missing = await send({ kind: 'win', name: 'no such printer' }, kick);
  if (missing.ok || missing.code !== 'NO_PRINTER') fail('an unknown printer was accepted');
  // الأمر مباشرة، ومعه سبب الفشل كاملًا إن فشل
  const t0 = Date.now();
  const direct = await send({ kind: 'win', name }, kick);
  console.log('drawer: first open', JSON.stringify(direct), Date.now() - t0, 'ms');
  if (!direct.ok || !(await arrived(kick.length)).equals(kick)) {
    const { ARGS, line } = createRequire(import.meta.url)('../spooler.js');
    const r = spawnSync('powershell.exe', ARGS, { input: line(name, kick) + '\n', encoding: 'utf8', timeout: 30000 });
    console.log('spooler helper:', r.status, r.stdout, r.stderr);
    console.log(ps("Get-Printer | Format-Table Name,PortName,PrinterStatus | Out-String -Width 200; Get-Printer | Get-PrintJob | Format-List | Out-String"));
    fail('the command did not reach the printer');
    return;
  }
  // صورة كبيرة بكل قيم البايت: تصل كما هي (لا ترجمة ولا قص)
  const big = Buffer.from(Array.from({ length: 200000 }, (_, i) => (i * 7 + (i >> 8)) & 255));
  const sentBig = await send({ kind: 'win', name }, big);
  const gotBig = await arrived(big.length);
  if (!sentBig.ok || !gotBig.equals(big)) fail(`raw printing changed the data: ${gotBig.length} of ${big.length} bytes`); else console.log('raw printing: 200000 bytes arrived unchanged');

  // من الإعدادات كما يفعل صاحب المحل: الطابعة مباشرة بلا نافذة، ثم الدرج عليها
  await win.evaluate(() => { location.hash = '#/settings/printer'; });
  await win.getByText('معرّفة في ويندوز').click();
  await win.getByText(name, { exact: true }).click();
  await win.getByText('80 ملم').click();
  await win.getByText('اطبع ورقة تجربة').click();
  let sent = await arrived(1000);
  if (!isReceipt(sent) || sent[6] !== 72) fail(`test page: ${sent.length} bytes, starts ${sent.subarray(0, 12).toString('hex')}`); else console.log('test page printed without a dialog:', sent.length, 'bytes');
  await win.getByText('افتح الدرج مع البيع النقدي').click();
  await win.getByText('جرّب الدرج', { exact: true }).click();
  sent = await arrived(kick.length);
  if (!sent.equals(kick)) { fail('drawer test button sent ' + (sent.toString('hex').slice(0, 80) || 'nothing')); return; }
  console.log('drawer test button: the open command reached the printer');
  await win.getByText('اطبع كل فاتورة بيع تلقائيًا').click();
  // بيع نقدي من شاشة البيع: الصنف في السلة من اختبار القارئ. الدرج أولًا ثم الفاتورة
  await win.evaluate(() => { location.hash = '#/sale'; });
  await win.waitForSelector('input[type=search]', { state: 'visible' });
  await win.waitForTimeout(800);
  await win.keyboard.press('F10');
  await win.locator('.pay-method.pay-cash').click();
  sent = await arrived(kick.length + 1000);
  if (!sent.subarray(0, kick.length).equals(kick) || !isReceipt(sent.subarray(kick.length))) fail(`cash sale sent ${sent.length} bytes, starts ${sent.subarray(0, 24).toString('hex')}`); else console.log('cash sale opened the drawer and printed the receipt');

  // المنافذ وشاشة الزبون: خادم البناء بلا ميزان ولا شاشة ثانية، فنتأكد أن الطلبات تُجاب ولا تُسقط البرنامج
  const ports = await win.evaluate(() => window.cashierDesktop.ports());
  if (!ports.ok) fail('serial ports: ' + ports.code); else console.log('serial ports:', JSON.stringify(ports.value));
  const none = await send({ kind: 'com', path: 'COM99' }, kick);
  if (none.ok) fail('COM99 does not exist but accepted data');
  const screens = await win.evaluate(async () => ({ ...(await window.cashierDesktop.displayInfo()), shown: await window.cashierDesktop.displayShow(), extend: await window.cashierDesktop.displayExtend() }));
  console.log('screens:', JSON.stringify(screens));
  if (screens.count === 1 && screens.shown) fail('customer display opened on the only screen');
  await win.evaluate(() => window.cashierDesktop.displayHide());

  // «أصلح اللمس»: يفتح أداة ويندوز بالمعامل الصحيح. خادم البناء بلا شاشة لمس فقد تُغلق الأداة فورًا: نرصد لحظة تشغيلها بدل البحث عنها
  const watch = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Register-CimIndicationEvent -Query \"SELECT * FROM Win32_ProcessStartTrace WHERE ProcessName='MultiDigiMon.exe'\" -SourceIdentifier t; [Console]::Out.WriteLine('WATCHING'); if (Wait-Event -SourceIdentifier t -Timeout 20) { 'STARTED' }"], { stdio: ['ignore', 'pipe', 'inherit'] });
  let seen = '';
  watch.stdout.on('data', (d) => { seen += d; });
  for (let i = 0; i < 60 && !seen.includes('WATCHING'); i++) await new Promise((r) => setTimeout(r, 250));
  const asked = win.evaluate(async () => { const t = Date.now(); return { ...(await window.cashierDesktop.displayTouch()), ms: Date.now() - t }; });
  await new Promise((r) => { watch.on('exit', r); });
  spawnSync('taskkill.exe', ['/F', '/IM', 'MultiDigiMon.exe']);
  const touch = await asked;
  const link = ps("$l = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $env:TEST_DATA 'touch.lnk')); $l.TargetPath + ' ' + $l.Arguments").trim();
  console.log('touch setup:', JSON.stringify(touch), link);
  if (!seen.includes('STARTED') || !/\\MultiDigiMon\.exe -touch$/i.test(link) || !(touch.ok || touch.code === 'NOT_ASKED')) fail('the Windows touch setup did not start');
}

async function packaged() {
  const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
  const userData = path.join(appData, 'Daftara Cashier');
  fs.rmSync(userData, { recursive: true, force: true });
  const run = (args) => spawn(exe, args, { stdio: 'ignore' });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // أدوات التصحيح: يجب أن يخرج فورًا
  const dbg = run(['--remote-debugging-port=9333']);
  const code = await new Promise((r) => { dbg.on('exit', (c) => r(c)); setTimeout(() => r('still running'), 15000); });
  if (code === 'still running') { dbg.kill(); fail('installed app accepted --remote-debugging-port'); } else console.log('debug switch refused, exit code', code);
  // مكتبة المنافذ (الميزان) تُحمَّل داخل النسخة المثبّتة: ملفها خارج app.asar
  const check = run(['--check-devices']);
  const devices = await new Promise((r) => { check.on('exit', (c) => r(c)); setTimeout(() => r('still running'), 20000); });
  if (devices !== 0) { check.kill(); fail('installed app cannot load the serial port library: ' + devices); } else console.log('serial port library loads in the installed app');
  // تشغيل عادي: يفتح قاعدة بياناته خلال 40 ثانية ويبقى يعمل
  const p = run([]);
  let exited = null;
  p.on('exit', (c) => { exited = c; });
  let db = false;
  for (let i = 0; i < 40 && !db && exited === null; i++) {
    await sleep(1000);
    const dir = path.join(userData, 'IndexedDB');
    db = fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.startsWith('app_cashier'));
  }
  if (exited !== null) fail('installed app exited with code ' + exited + ' (ASAR integrity?)');
  else if (!db) fail('installed app did not open its database');
  else console.log('installed app started and opened its database');
  p.kill();
}
if (exe) await packaged();
if (!process.exitCode) console.log('desktop smoke test passed');
