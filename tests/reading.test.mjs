import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReading, readNotice, readInvoice, readStatement, matchItem, spreadDiscount, itemKey } from '../src/domain/reading.js';

const pack = { id: 'u1', name: 'كرتونة', factor: 24000 };
const products = [
  { id: 'oil1', name: 'زيت عباد 1 لتر' }, { id: 'oil5', name: 'زيت عباد 5 لتر' },
  { id: 'rice', name: 'أرز بسمتي 5 كيلو' }, { id: 'cola', name: 'كولا 330 مل', pack },
];

test('reading: only the section that matches the kind survives; anything else is «other»', () => {
  const r = parseReading(JSON.stringify({ kind: 'notice', problem: 'null', notice: { ref: '1' }, invoice: { lines: [] } }));
  assert.equal(r.kind, 'notice');
  assert.equal(r.problem, null);
  assert.equal(r.invoice, undefined);
  assert.equal(parseReading('{"kind":"invoice","invoice":null}').kind, 'other');
  assert.equal(parseReading('not json'), null);
  assert.equal(parseReading('[]'), null);
});

test('notice: cleaned into what the duplicate check understands', () => {
  const n = readNotice({ status: 'done', ref: 'FT 1234', amount: 150.5, currency: 'NIS', date: '2026-12-23', time: '14:05', sender: 'أحمد', to_name: 'محل الأمل', to_number: '0599***456' });
  assert.deepEqual(n, { ref: 'FT 1234', sender: 'أحمد', to: '0599***456 محل الأمل', amount: 15050, currency: 'ILS', day: '2026-12-23', time: '14:05', status: 'done' });
  assert.equal(readNotice({ amount: 12.5, currency: 'JOD', ref: '12345' }).amount, 12500);
  assert.equal(readNotice({ amount: null, sender: 'أحمد' }), null);
  assert.equal(readNotice({ amount: 'NaN', ref: null }), null);
});

test('invoice: exact names are matched, similar ones are only suggested, sizes are not confused', () => {
  assert.equal(matchItem('زيت عباد 1 لتر', null, products).sure, true);
  const five = matchItem('زيت عباد الشمس 5 لتر', null, products);
  assert.equal(five.product.id, 'oil5');
  assert.equal(five.sure, false);
  assert.equal(matchItem('زيت عباد 3 لتر', null, products), null, 'a size the shop does not have is a new item');
  assert.equal(matchItem('شامبو', null, products), null);
  assert.equal(matchItem('معجون طماطم 5 كيلو', null, products), null, 'sharing a size is not a resemblance');
  assert.equal(matchItem('كولا 330 مل', 'كرتونة', products).pack.id, 'u1');
  assert.equal(matchItem('كولا 330 مل', 'حبة', products).pack, null);
});

test('invoice: a name the user matched once is known next time', () => {
  const memory = { [itemKey('RC Cola 330ml')]: { p: 'cola', u: 'u1' } };
  const m = matchItem('RC  COLA 330ML', null, products, memory);
  assert.deepEqual([m.product.id, m.pack.id, m.sure], ['cola', 'u1', true]);
});

test('invoice: quantities, prices and the written total are checked against each other', () => {
  const inv = readInvoice({
    supplier: 'شركة النور', number: '551', date: '2026-12-20', currency: null,
    lines: [
      { name: 'زيت عباد 1 لتر', qty: 12, unit: 'حبة', price: 7.5, total: 90 },
      { name: 'أرز بسمتي 5 كيلو', qty: 4, unit: null, price: null, total: 120 },
      { name: 'شامبو', qty: null, unit: null, price: 10, total: 30 },
      { name: 'سكر', qty: 2, unit: null, price: 10, total: 70 },
      { name: '', qty: 1, price: 1, total: 1 },
    ],
    subtotal: 310, discount: 10, tax: null, total: 300,
  }, { products });
  assert.deepEqual(inv.lines.map((l) => [l.qty, l.cost, l.odd]), [[12000, 750, false], [4000, 3000, false], [3000, 1000, false], [2000, 1000, true]]);
  assert.equal(inv.sum, 31000);
  assert.equal(inv.diff, 0);
  assert.equal(inv.day, '2026-12-20');
  const missing = readInvoice({ lines: [{ name: 'سكر', qty: 1, price: 10, total: 10 }], total: 25 }, { products });
  assert.equal(missing.diff, 1500);
  // ضريبة فوق الأسعار أو داخلها: كلاهما مقبول
  for (const total of [116, 100]) assert.equal(readInvoice({ lines: [{ name: 'سكر', qty: 1, price: 100, total: 100 }], tax: 16, total }, {}).diff, 0);
});

test('invoice: another currency is converted, or flagged when there is no rate', () => {
  const raw = { currency: 'USD', lines: [{ name: 'سكر', qty: 1, price: 10, total: 10 }], total: 10 };
  const c = readInvoice(raw, { convert: (v) => v * 4 });
  assert.deepEqual([c.lines[0].cost, c.total, c.converted], [4000, 4000, true]);
  const n = readInvoice(raw);
  assert.deepEqual([n.foreign, n.converted], [true, false]);
});

test('invoice: a discount is spread over the lines', () => {
  const out = spreadDiscount([{ cost: 1000, qty: 1000 }, { cost: 3000, qty: 1000 }, { cost: null, qty: 1000 }], 400);
  assert.deepEqual(out.map((l) => l.cost), [900, 2700, null]);
  assert.deepEqual(spreadDiscount([{ cost: 100, qty: 1000 }], 500).map((l) => l.cost), [100]);
});

test('statement: only money in, with a readable date', () => {
  const s = readStatement({ currency: 'ILS', lines: [
    { date: '2026-12-20', text: 'حوالة من احمد', ref: 'FT1', in: 50, out: null }, { date: '2026-12-21', text: 'سحب', ref: null, in: null, out: 20 }, { date: null, text: '؟', ref: null, in: 5, out: null },
  ] });
  assert.deepEqual([s.lines.length, s.out, s.skipped, s.lines[0].amount], [1, 1, 1, 5000]);
});

// ---------- الوسيط ----------
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const hasPhp = await new Promise((r) => { const c = spawn('php', ['-v'], { stdio: 'ignore' }); c.on('error', () => r(false)); c.on('exit', (x) => r(x === 0)); });

test('proxy: a picture request reaches the model with a fixed shape, no tools, and bad pictures are refused', { skip: hasPhp ? false : 'php is not installed' }, async () => {
  const seen = [];
  const upstream = createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      seen.push(JSON.parse(b)); res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"kind":"other"}' }] }], usage: {} }));
    });
  });
  const up = await listen(upstream);
  const dir = mkdtempSync(join(tmpdir(), 'ai-'));
  cpSync(new URL('../site/ai/index.php', import.meta.url), join(dir, 'index.php'));
  writeFileSync(join(dir, 'config.php'), `<?php return ['url' => 'http://127.0.0.1:${up}', 'key' => 'k', 'smart' => 'S', 'fast' => 'F', 'limits' => ['free' => 3]];`);
  const probe = createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r));
  const php = spawn('php', ['-d', 'post_max_size=8M', '-S', `127.0.0.1:${port}`, '-t', dir], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}/`;
  const post = async (body) => { const r = await fetch(url, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  try {
    let info = null;
    for (let i = 0; i < 50 && !info; i++) { try { info = await (await fetch(url)).json(); } catch { await new Promise((r) => setTimeout(r, 100)); } }
    assert.deepEqual([info.on, info.read, info.v], [true, true, 2]);
    const image = `data:image/jpeg;base64,${'A'.repeat(500000)}`;
    const device = '0A1B2-C3D4E';
    const ok = await post({ task: 'read', want: 'notice', tier: 'smart', images: [image, image], device, q: 'question1' });
    assert.equal(ok.status, 200);
    assert.equal(ok.quota.left, 2);
    const sent = seen[0];
    assert.equal(sent.model, 'S');
    assert.equal(sent.tools, undefined);
    assert.equal(sent.store, false);
    assert.equal(sent.text.format.strict, true);
    assert.deepEqual(sent.input[0].content.map((c) => c.type), ['input_text', 'input_image', 'input_image']);
    assert.equal(sent.input[0].content[1].image_url, image);
    // كل كائن في الشكل الصارم يعدّ كل حقوله مطلوبة، وإلا رفضه Azure
    (function strict(s) {
      if (s.type === 'object') { assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort()); assert.equal(s.additionalProperties, false); Object.values(s.properties).forEach(strict); }
      if (s.items) strict(s.items);
      if (s.anyOf) s.anyOf.forEach(strict);
    }(sent.text.format.schema));
    for (const images of [[], null, ['https://example.com/a.jpg'], ['data:image/svg+xml;base64,AAAA'], [`data:image/png;base64,${'A'.repeat(200)}"<`], Array(5).fill(image)]) {
      assert.equal((await post({ task: 'read', images, device, q: 'question2' })).status, 400);
    }
    // صورة رف: شكل آخر، ومعها تصنيفات المحل
    assert.equal((await post({ task: 'read', want: 'shelf', tier: 'smart', images: [image], categories: ['مشروبات', 7, ' ألبان '], device, q: 'question1' })).status, 200);
    const shelf = seen.pop();
    assert.equal(shelf.model, 'S');
    assert.equal(shelf.tools, undefined);
    assert.equal(shelf.text.format.name, 'daftara_shelf');
    assert.equal(shelf.input[0].content[0].text, 'تصنيفات المحل: مشروبات، ألبان');
    assert.equal(shelf.input[1].content[1].image_url, image);
    (function strict(s) {
      if (s.type === 'object') { assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort()); assert.equal(s.additionalProperties, false); Object.values(s.properties).forEach(strict); }
      if (s.items) strict(s.items);
    }(shelf.text.format.schema));
    // سؤال نصي عادي كما كان، وبحدّه الصغير
    assert.equal((await post({ v: 2, tier: 'fast', input: [{ role: 'user', content: 'مرحبا' }], device, q: 'question3' })).status, 200);
    assert.ok(seen[1].tools.length > 5);
    assert.equal(seen[1].text, undefined);
    assert.equal((await post({ v: 2, input: [{ role: 'user', content: 'x'.repeat(310000) }], device })).status, 413);
    assert.equal(seen.length, 2);
  } finally { php.kill(); upstream.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('proxy: a daily package from the admin panel is counted for the whole shop, on top of nothing else', { skip: hasPhp ? false : 'php is not installed' }, async () => {
  const shop = '11111111-1111-4111-8111-111111111111';
  let lic = {}; let asked = 0;
  const upstream = createServer((req, res) => {
    req.resume(); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (!req.url.endsWith('/cashier_license_checkin')) { res.end(JSON.stringify({ output: [], usage: {} })); return; }
      asked++;
      if (req.headers.authorization === 'Bearer x.y.stranger') { res.statusCode = 403; res.end('{"code":"42501"}'); return; }
      res.end(JSON.stringify({ is_active: true, ai_until: null, ...lic }));
    });
  });
  const up = await listen(upstream);
  const dir = mkdtempSync(join(tmpdir(), 'ai-'));
  cpSync(new URL('../site/ai/index.php', import.meta.url), join(dir, 'index.php'));
  writeFileSync(join(dir, 'config.php'), `<?php return ['url' => 'http://127.0.0.1:${up}', 'key' => 'k', 'smart' => 'S', 'fast' => 'F', 'supabase_url' => 'http://127.0.0.1:${up}', 'supabase_anon' => 'a', 'limits' => ['free' => 2, 'ai' => 9]];`);
  const probe = createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r));
  const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', dir], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}/`;
  let n = 0;
  const ask = async (device, token, q = `question-${++n}`) => {
    const r = await fetch(url, { method: 'POST', body: JSON.stringify({ v: 3, tier: 'fast', input: [{ role: 'user', content: 'مرحبا' }], device, q, shop, token }) });
    const j = await r.json(); const t = j.quota || j;
    return [r.status, t.limit, t.left, t.ai];
  };
  const A = 'AAAAA-AAAAA', B = 'BBBBB-BBBBB', C = 'CCCCC-CCCCC', D = 'DDDDD-DDDDD';
  try {
    for (let i = 0, up1 = false; i < 50 && !up1; i++) { try { await fetch(url); up1 = true; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    lic = { ai_daily: 4 };
    assert.deepEqual(await ask(A, 'x.y.a'), [200, 4, 3, false]);
    assert.deepEqual(await ask(A, 'x.y.a', 'question-1'), [200, 4, 3, false], 'the same question again is not counted');
    await ask(A, 'x.y.a'); await ask(A, 'x.y.a');
    assert.deepEqual(await ask(A, 'x.y.a'), [200, 4, 0, false]);
    assert.deepEqual(await ask(A, 'x.y.a'), [429, 4, 0, false]);
    assert.equal(asked, 1, 'the server is asked once, not per question');
    assert.deepEqual(await ask(B, 'x.y.b'), [200, 4, 1, false], 'another device of the shop still has its free questions');
    await ask(B, 'x.y.b');
    assert.equal((await ask(B, 'x.y.b'))[0], 429);
    lic = { ai_daily: 0 };
    assert.deepEqual(await ask(C, 'x.y.c'), [200, 9, 8, true], '0 = no limit, as subscribers');
    lic = { ai_daily: 4, is_active: false };
    assert.deepEqual(await ask(D, 'x.y.d'), [200, 2, 1, false], 'a frozen shop has no package');
    lic = { ai_daily: 4 };
    assert.deepEqual(await ask('EEEEE-EEEEE', 'x.y.stranger'), [200, 2, 1, false], 'nor someone who is not of the shop');
  } finally { php.kill(); upstream.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('app and proxy agree on the picture task', () => {
  const agent = readFileSync(new URL('../src/features/ask/agent.js', import.meta.url), 'utf8');
  assert.match(agent, /post\(\{ task: 'read', want, tier: 'smart', images,/);
});
