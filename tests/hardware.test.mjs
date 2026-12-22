// أجهزة الكاشير: الأوامر كما تصل الأجهزة بايتًا بايتًا، وقراءة ما يرسله الميزان.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAWER_KICK, drawerKick, parseHost, targetName, sameTarget, tsplLabel, zplLabel, poleBytes, parseScaleText, gramsToQty, createSettle, scannerVerdict,
} from '../src/domain/devices.js';
import { unit } from '../src/domain/units.js';
import { displayState } from '../src/domain/display.js';
import { createRequire } from 'node:module';
import net from 'node:net';

const text = (b) => String.fromCharCode(...b);

test('drawer: ESC p on both pins', () => {
  assert.deepEqual([...DRAWER_KICK], [0x1b, 0x70, 0, 0x19, 0xfa, 0x1b, 0x70, 1, 0x19, 0xfa]);
  assert.deepEqual([...drawerKick({ kind: 'net', host: '1.1.1.1' })], [...DRAWER_KICK]);
  assert.deepEqual([...drawerKick({ kind: 'bt', name: 'InnerPrinter' })].slice(0, 5), [0x10, 0x14, 0, 0, 0], 'Sunmi built-in printer');
});

test('network printer address', () => {
  assert.deepEqual(parseHost(' 192.168.1.50 '), { host: '192.168.1.50', port: 9100 });
  assert.deepEqual(parseHost('١٩٢.١٦٨.١.٥٠:9101'), { host: '192.168.1.50', port: 9101 });
  for (const bad of ['', '192.168.1', '192.168.1.300', 'printer', '1.2.3.4:99999']) assert.equal(parseHost(bad), null, bad);
  assert.equal(targetName({ kind: 'net', host: '10.0.0.5', port: 9100 }), '10.0.0.5');
  assert.ok(sameTarget({ kind: 'net', host: '10.0.0.5' }, { kind: 'net', host: '10.0.0.5', port: 9100 }));
  assert.ok(!sameTarget({ kind: 'win', name: 'A' }, { kind: 'win', name: 'B' }));
  assert.ok(!sameTarget({ kind: 'win', name: 'A' }, null));
});

test('label printers: TSPL (0 is black) and ZPL (1 is black)', () => {
  const mono = { bytesPerRow: 2, height: 2, bits: new Uint8Array([0x80, 0, 0, 0x01]) };
  const t = text(tsplLabel(mono, { w: 40, h: 30, copies: 3 }));
  assert.ok(t.includes('SIZE 40 mm,30 mm\r\nGAP 2 mm,0 mm') && t.includes('BITMAP 0,0,2,2,0,\x7f\xff\xff\xfe') && t.endsWith('PRINT 1,3\r\n'));
  assert.equal(text(zplLabel(mono, { w: 40, h: 30, copies: 2 })), '^XA^PW320^LL240^FO0,0^GFA,4,4,2,80000001^FS^PQ2^XZ\r\n');
});

test('pole display: two lines of 20, or digits only', () => {
  const t = text(poleBytes('vfd', { price: 500, total: 12350 }));
  assert.equal(t, '\x1b@\x0cPRICE           5.00TOTAL         123.50');
  assert.equal(t.length, 3 + 40);
  assert.ok(text(poleBytes('vfd', { total: 1000, change: 250 })).endsWith('CHANGE          2.50'));
  assert.equal(text(poleBytes('led', { total: 12350 })), '\x1bs2\x1bQA123.50\r');
  assert.equal(text(poleBytes('led', {})), '\x1bs0\x1bQA0.00\r');
});

test('wired scale: common output formats', () => {
  const g = (s) => parseScaleText(s);
  assert.deepEqual(g('ST,GS,+   1.234kg\r\n'), { grams: 1234, stable: true });
  assert.deepEqual(g('US,NT,+  0.510 kg\r\nUS,NT,+  0.5'), { grams: 510, stable: false }, 'half a line is ignored');
  assert.deepEqual(g('S S      0.250 kg\r\n'), { grams: 250, stable: true });
  assert.deepEqual(g('S D      0.250 kg\r\n'), { grams: 250, stable: false });
  assert.deepEqual(g('  850 g\r'), { grams: 850, stable: null });
  assert.deepEqual(g('001.500\r001.502\r'), { grams: 1502, stable: null });
  assert.deepEqual(g('\x02+0012343AB\x03'), { grams: 1234, stable: null }, 'Yaohua frame');
  assert.deepEqual(g('-0.012 kg\r\n'), { grams: -12, stable: null });
  assert.equal(g('hello\r\n'), null);
  assert.equal(g(''), null);
  assert.equal(gramsToQty(1234, unit('kg')), 1234);
  assert.equal(gramsToQty(500, unit('ounce')), 2000);
  assert.equal(gramsToQty(500, unit('gram')), 500000);
  assert.equal(gramsToQty(500, unit('meter')), null);
  assert.equal(gramsToQty(-5, unit('kg')), null);
});

test('scale settles when it says so, or after three equal readings', () => {
  const s = createSettle();
  assert.equal(s({ grams: 100, stable: true }), true);
  const r = (grams) => s({ grams, stable: null });
  assert.deepEqual([r(5), r(5), r(5), r(6), r(6)], [false, false, true, false, false]);
  assert.equal(s({ grams: 6, stable: false }), false);
});

test('scanner check explains what to fix', () => {
  const scan = (code, { gap = 8, enter = true } = {}) => [...[...code].map((key, i) => ({ key, t: i * gap })), ...(enter ? [{ key: 'Enter', t: code.length * gap }] : [])];
  assert.equal(scannerVerdict(scan('6291003000017')).ok, true);
  assert.match(scannerVerdict(scan('6291003000017', { enter: false })).text, /Enter/);
  assert.match(scannerVerdict(scan('6291003', { gap: 200 })).text, /بطيئة/);
  assert.match(scannerVerdict(scan('شسي123')).text, /عربية/);
  assert.equal(scannerVerdict([]).ok, false);
});

test('customer display: only items and amounts ever leave, whatever the state carries', () => {
  const ctx = { shop: { name: 'محل', logo: null }, currency: 'ILS' };
  const s = displayState({
    kind: 'cart', total: 1500, discount: 100, customer: { name: 'محمود', balance: 9000 }, profit: 700,
    lines: [{ name: 'حليب', qty: 1500, unit: 'kg', unit_price: 1000, total: 1500, unit_cost: 600, customer: 'محمود' }],
  }, ctx);
  assert.deepEqual(Object.keys(s).sort(), ['count', 'discount', 'kind', 'lines', 'shop', 'total']);
  assert.deepEqual(Object.keys(s.lines[0]).sort(), ['calc', 'name', 'total']);
  assert.ok(!/محمود|9000|90\.00|6\.00|7\.00/.test(JSON.stringify(s)));
  assert.match(s.lines[0].calc, /^1\.5 \u2068كغ\u2069 × 10\.00$/);
  const done = displayState({ kind: 'done', total: 1500, paid: 2000, change: 500, customer: 'محمود' }, ctx);
  assert.ok(done.change.includes('5.00') && done.paid.includes('20.00') && !JSON.stringify(done).includes('محمود'));
  assert.equal(displayState({ kind: 'done', total: 1500, paid: 1500, change: 0 }, ctx).change, null);
  assert.equal(displayState({ kind: 'cart', lines: [], total: 0 }, ctx).kind, 'idle');
});

test('desktop: network printer gets every byte, and only on the local network', async () => {
  const { sendNet, isLocal } = createRequire(import.meta.url)('../desktop/devices.js');
  for (const ok of ['192.168.1.5', '10.0.0.9', '172.16.4.4', '127.0.0.1']) assert.ok(isLocal(ok), ok);
  for (const bad of ['8.8.8.8', '172.32.0.1', '192.169.1.1', 'example.com', '10.0.0.999']) assert.ok(!isLocal(bad), bad);
  let got = Buffer.alloc(0);
  const server = net.createServer((c) => c.on('data', (d) => { got = Buffer.concat([got, d]); }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const data = Buffer.alloc(150000, 7);
  await sendNet('127.0.0.1', server.address().port, data);
  assert.ok(got.equals(data));
  await new Promise((r) => server.close(r));
  await assert.rejects(sendNet('8.8.8.8', 9100, data), /NOT_LOCAL/);
  await assert.rejects(sendNet('127.0.0.1', 1, data));
});
