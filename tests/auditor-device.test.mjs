// المدقق المالي على جهاز كامل (قاعدة ومستودعات)، وشرح الذكاء الاصطناعي: ما يُرسل، وما يُقبل منه، والوسيط.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, cpSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { device } from './helpers/device.mjs';
import { createAuditor, WEEK } from '../src/features/auditor/repo.js';
import { explainPayload, readExplain, safeText, numbersIn, explainKey, staffNames } from '../src/domain/audit-explain.js';

async function shop({ start = '2026-11-20T09:00:00.000Z', allowed = () => true } = {}) {
  const time = { now: start };
  const t = await device({ time });
  const settings = {}, kv = new Map();
  const auditor = createAuditor({
    db: t.db, products: t.products, inventory: t.inventory, customers: t.customers, transfers: { list: async () => ({ rows: [] }) },
    meta: { get: async (k, d = null) => kv.get(k) ?? d, set: async (k, v) => { kv.set(k, v); } },
    getSettings: () => settings, saveSettings: async (p) => { Object.assign(settings, p); }, getCurrency: () => 'ILS', allowed, clock: () => time.now,
  });
  const product = async (name, sell, cost, qty) => (await t.products.save({ name, sell_price: sell, cost_price: cost, currency: 'ILS', unit_id: 'pcs', opening_qty: qty })).product;
  const day = (n, h = 9) => { time.now = new Date(Date.parse(start) + n * 86400000 + (h - 9) * 3600000).toISOString(); };
  return { ...t, auditor, settings, kv, product, day, time };
}

test('device: a product sold under its cost is found, corrected from here, and what it earned since is counted from real sales', async () => {
  const s = await shop();
  const milk = await s.product('حليب', 500, 700, 500000);
  const bread = await s.product('خبز', 400, 300, 500000);
  s.day(1); for (let i = 0; i < 20; i++) { await s.sell(milk, 1000); await s.sell(bread, 1000); }
  s.day(2);
  const r = await s.auditor.report();
  const f = r.findings.find((x) => x.check === 'below');
  assert.equal(f.amount, 20 * 200);
  assert.equal(f.kind, 'lost');
  assert.equal(f.fix.type, 'price');
  assert.ok(f.fix.suggest > 700);
  // لا شيء تغيّر من الفحص نفسه
  assert.equal((await s.db.products.get(milk.id)).sell_price, 500);

  const back = await s.auditor.fixPrice(milk.id, 800);
  assert.equal(back, 500);
  assert.equal((await s.db.products.get(milk.id)).sell_price, 800);
  assert.deepEqual(await s.auditor.gains().then((g) => g.total), 0);
  s.day(3); for (let i = 0; i < 5; i++) await s.sell(await s.db.products.get(milk.id), 1000);
  const g = await s.auditor.gains();
  assert.equal(g.total, 5 * 300);
  assert.deepEqual(g.items.map((x) => [x.name, x.gain, x.sold]), [['حليب', 1500, 5000]]);
  // التراجع يعيد السعر ولا يبقى في العداد
  await s.auditor.undoFix(milk.id, back);
  assert.equal((await s.db.products.get(milk.id)).sell_price, 500);
  assert.deepEqual(await s.auditor.gains(), { total: 0, items: [] });
  await assert.rejects(s.auditor.fixPrice(milk.id, 0), /السعر/);
  await assert.rejects(s.auditor.fixPrice('none', 100), /محذوف/);
});

test('device: "I know about it" hides a finding, comes back on undo, and one tap shows everything again', async () => {
  const s = await shop();
  const milk = await s.product('حليب', 500, 700, 500000);
  s.day(1); for (let i = 0; i < 20; i++) await s.sell(milk, 1000);
  s.day(2);
  const key = (await s.auditor.report()).findings[0].key;
  const has = async () => (await s.auditor.report()).findings.some((f) => f.key === key);
  await s.auditor.know(key); assert.equal(await has(), false);
  await s.auditor.know(key, false); assert.equal(await has(), true);
  await s.auditor.know(key); await s.auditor.forget(); assert.equal(await has(), true);
});

test('device: the home line speaks once, stays silent when nothing is new, and returns after a week', async () => {
  const s = await shop();
  const milk = await s.product('حليب', 500, 700, 5000000);
  assert.equal(await s.auditor.glance(), null); // محل بلا مبيعات: لا شيء يُقال
  s.day(1); for (let i = 0; i < 20; i++) await s.sell(milk, 1000);
  s.day(2);
  const first = await s.auditor.glance();
  assert.equal(first.kind, 'first');
  assert.equal(first.lost, 4000);
  await s.auditor.markSeen(await s.auditor.report());
  assert.equal(await s.auditor.glance(), null);
  s.day(3); assert.equal(await s.auditor.glance(), null);
  // الخسارة نفسها كبرت كثيرًا: تُقال من جديد في اليوم التالي
  for (let i = 0; i < 40; i++) await s.sell(milk, 1000);
  s.day(4);
  const grown = await s.auditor.glance();
  assert.equal(grown.kind, 'urgent');
  assert.equal(grown.count, 1);
  await s.auditor.markSeen(await s.auditor.report());
  s.day(4 + WEEK); assert.equal((await s.auditor.glance()).kind, 'week');
});

test('device: an employee can neither read the audit nor change anything through it', async () => {
  const s = await shop({ allowed: () => false });
  const milk = await s.product('حليب', 500, 700, 500000);
  await assert.rejects(s.auditor.report(), /لصاحب المحل/);
  await assert.rejects(s.auditor.fixPrice(milk.id, 900), /لصاحب المحل/);
  await assert.rejects(s.auditor.know('x'), /لصاحب المحل/);
  assert.equal(await s.auditor.glance(), null);
});

test('device: a year of sales is audited quickly', async () => {
  const s = await shop();
  const products = Array.from({ length: 400 }, (_, i) => ({ id: `p${i}`, name: `صنف ${i}`, sell_price: 1000, cost_price: 800, currency: 'ILS', tracked: true, updated_at: s.time.now, created_at: '2026-01-01T00:00:00.000Z' }));
  const invoices = [], lines = [];
  for (let i = 0; i < 9000; i++) {
    const at = new Date(Date.parse(s.time.now) - (i % 85) * 86400000 - 3600000).toISOString();
    invoices.push({ id: `i${i}`, number: `A-${i}`, type: 'sale', status: 'final', subtotal: 3000, discount: 0, tax: 0, total: 3000, cost_total: 2400, created_at: at });
    for (let j = 0; j < 3; j++) lines.push({ id: `l${i}-${j}`, invoice_id: `i${i}`, position: j, product_id: `p${(i * 7 + j) % 400}`, name: 'x', unit_factor: 1000, qty: 1000, unit_price: 1000, discount: 0, total: 1000, unit_cost: 800, created_at: at });
  }
  await Promise.all([s.db.products.bulkAdd(products), s.db.invoices.bulkAdd(invoices), s.db.invoice_lines.bulkAdd(lines)]);
  const d = await s.auditor.load();
  assert.equal(d.lines.length, 27000);
  const { runAudit } = await import('../src/domain/auditor.js');
  const t0 = performance.now();
  runAudit(d, { now: Date.parse(s.time.now) });
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `${ms} ms`);
});

// ---------- الشرح ----------
const REPORT = {
  totals: { lost: 124000, check: 50000, stuck: 0 }, scanned: { days: 90, invoices: 1200 },
  findings: [
    { key: 'short', check: 'short', group: 'cash', kind: 'lost', amount: 84000, title: 'الدرج ناقص أكثر أيام الخميس', text: 'نقص 7 مرات، منها 5 في وردية «سامر».', lines: [{ label: 'سامر', value: 60000 }] },
    { key: 'supplier:p1', check: 'supplier', group: 'profit', kind: 'check', amount: 40000, title: 'سكر أرخص عند «أبو علي»', text: 'اشتريته من «النور» بأغلى.', lines: [{ label: 'أبو علي', sub: '32 للواحدة', who: 'supplier' }] },
    { key: 'debts', check: 'debts', group: 'stuck', kind: 'stuck', amount: 90000, title: 'ديون أقدم من 60 يومًا', text: 'عند 3 زبائن.', lines: [{ label: 'محمد الزبون', value: 90000, who: 'customer' }] },
    { key: 'missing', check: 'missing', group: 'cash', kind: 'lost', amount: 30000, title: 'تحويلات لم تصل', text: 'بحثت عنها في كشف حسابك ولم تجدها.', lines: [{ label: 'ليلى الزبونة', value: 30000 }] },
    { key: 'dupexp:1', check: 'dupexp', group: 'entry', kind: 'check', amount: 20000, title: 'راتب محمود مسجّل مرتين', text: 'المبلغ نفسه في اليوم نفسه.', lines: [] },
  ],
};
const PAY = () => explainPayload(REPORT, { staff: ['سامر', 'محمود'], suppliers: ['أبو علي', 'النور'], currency: 'ILS' });

test('explain: no customer, employee or supplier name leaves the device; amounts do', () => {
  const p = PAY();
  for (const n of ['سامر', 'أبو علي', 'النور', 'محمد', 'ليلى', 'محمود']) assert.ok(!p.text.includes(n), n);
  assert.match(p.text, /EMP_A/); assert.match(p.text, /SUP_A/); assert.match(p.text, /SUP_B/);
  assert.equal(p.names.get('EMP_A'), 'سامر');
  assert.ok(numbersIn(p.text).includes('840'));
  assert.equal(p.items.size, 5);
  assert.equal(explainKey(p), explainKey(PAY()));
  // وصاحب المحل نفسه: قد يكون هو من أغلق الدرج
  const staff = { owner: { name: 'أبو محمد' }, members: [{ id: 'a', name: 'سامر' }] };
  const own = explainPayload({ ...REPORT, findings: [{ ...REPORT.findings[0], text: 'أغلبها في ورديات أغلقها «أبو محمد».', lines: [] }] }, { staff: staffNames(staff) });
  assert.ok(!own.text.includes('أبو محمد')); assert.match(own.text, /EMP_A/);
  assert.deepEqual(staffNames(null), []);
});

test('explain: an invented number, an accusation, a link or an unknown code is dropped; the rest is shown with real names', () => {
  const p = PAY();
  const ok = readExplain(JSON.stringify({ summary: 'ابدأ بالدرج: خسرت 840 ₪ منه.', items: [
    { id: 1, why: 'النقص يتكرر في وردية EMP_A، وقد يكون خطأ في إعطاء الباقي.', action: 'عُدّ الدرج عند تبديل الوردية.' },
    { id: 2, why: 'SUP_A يبيعك أرخص.', action: 'ستوفر 25% إن غيّرت.' },
    { id: 3, why: 'خسرت 840 هنا.', action: 'ذكّرهم.' },
    { id: 99, why: 'نتيجة لا وجود لها', action: 'x' },
  ] }), p);
  assert.equal(ok.summary, 'ابدأ بالدرج: خسرت 840 ₪ منه.');
  assert.equal(ok.items.get('short').why, 'النقص يتكرر في وردية سامر، وقد يكون خطأ في إعطاء الباقي.');
  assert.deepEqual(ok.items.get('supplier:p1'), { why: 'أبو علي يبيعك أرخص.', action: null }); // 25% من عنده
  assert.equal(ok.items.get('debts').why, null); // رقم نتيجة أخرى لا يُنسب إلى هذه
  assert.equal(ok.items.size, 3);

  const nums = new Set(['840']);
  assert.equal(safeText('الموظف سرق المال', nums, p.names), null);
  assert.equal(safeText('افتح https://x.com', nums, p.names), null);
  assert.equal(safeText('راجع EMP_Z', nums, p.names), null);
  assert.equal(safeText('خسرت ٨٤٠ شيكل', nums, p.names), 'خسرت ٨٤٠ شيكل');
  assert.equal(safeText('خسرت 841 شيكل', nums, p.names), null);
  assert.equal(safeText('x'.repeat(500), nums, p.names), null);
  for (const bad of ['', 'ليس JSON', '[]', '{}', 'null', '{"summary":"وفّرت 12345","items":[]}']) assert.equal(readExplain(bad, p), null, bad);
});

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const hasPhp = await new Promise((r) => { const c = spawn('php', ['-v'], { stdio: 'ignore' }); c.on('error', () => r(false)); c.on('exit', (x) => r(x === 0)); });

test('proxy: an audit report goes to the model as text only, with a strict shape and no tools, and counts as one question', { skip: hasPhp ? false : 'php is not installed' }, async () => {
  const seen = [];
  const upstream = createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      seen.push(JSON.parse(b)); res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"summary":"x","items":[]}' }] }], usage: {} }));
    });
  });
  const up = await listen(upstream);
  const dir = mkdtempSync(join(tmpdir(), 'ai-'));
  cpSync(new URL('../site/ai/index.php', import.meta.url), join(dir, 'index.php'));
  writeFileSync(join(dir, 'config.php'), `<?php return ['url' => 'http://127.0.0.1:${up}', 'key' => 'k', 'smart' => 'S', 'fast' => 'F', 'limits' => ['free' => 2]];`);
  const probe = createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r));
  const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', dir], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}/`;
  const post = async (body) => { const r = await fetch(url, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  try {
    let info = null;
    for (let i = 0; i < 50 && !info; i++) { try { info = await (await fetch(url)).json(); } catch { await new Promise((r) => setTimeout(r, 100)); } }
    assert.equal(info.audit, true);
    const device = '0A1B2-C3D4E', report = PAY().text;
    const ok = await post({ task: 'audit', tier: 'smart', v: 5, report, device, q: 'question1' });
    assert.equal(ok.status, 200);
    assert.equal(ok.quota.left, 1);
    const sent = seen[0];
    assert.equal(sent.model, 'S');
    assert.equal(sent.tools, undefined);
    assert.equal(sent.store, false);
    assert.deepEqual(sent.input, [{ role: 'user', content: report }]);
    assert.equal(sent.text.format.strict, true);
    (function strict(s) {
      if (s.type === 'object') { assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort()); assert.equal(s.additionalProperties, false); Object.values(s.properties).forEach(strict); }
      if (s.items) strict(s.items);
    }(sent.text.format.schema));
    for (const bad of [undefined, '', '   ', 7, ['x'], 'س'.repeat(7000)]) assert.equal((await post({ task: 'audit', report: bad, device, q: 'question2' })).status, 400);
    // تطبيق أقدم لا يسمع بالمدقق، والجديد يراه بين الأنواع والشاشات
    const kinds = () => { const b = seen.pop(); return [b.tools.find((x) => x.name === 'get_more_records').parameters.properties.kind.enum.includes('auditor'), b.instructions.includes('auditor')]; };
    await post({ v: 4, input: [{ role: 'user', content: 'وين بخسر' }], device, q: 'question3' });
    assert.deepEqual(kinds(), [false, false]);
    await post({ v: 5, input: [{ role: 'user', content: 'وين بخسر' }], device, q: 'question1' });
    assert.deepEqual(kinds(), [true, true]);
  } finally { php.kill(); upstream.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the auditor is off until the owner turns it on, and only the owner has the route', () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.match(read('src/features/index.js'), /path: '\/auditor', perm: 'owner'/);
  assert.ok(!/on: \[[^\]]*'auditor'/.test(read('src/domain/features.js')));
});
