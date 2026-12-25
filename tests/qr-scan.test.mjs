// رمز وصل جهازين: ما يرسمه src/ui/qr.js يقرؤه القارئ المشحون مع نسخة الويب والحاسوب (ZXing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { qrMatrix } from '../src/ui/qr.js';
import { encodeSignal, decodeSignal } from '../src/domain/nearby.js';

test('a drawn connection code is read back by the shipped reader', async () => {
  const make = new Function(`${readFileSync('vendor/qrcode.js', 'utf8')}; return qrcode;`)();
  const signal = { kind: 'offer', ufrag: 'aB3+', pwd: 'abcdefghijklmnopqrstuvwx', print: Array.from({ length: 32 }, (_, i) => (i * 11 % 256).toString(16).padStart(2, '0').toUpperCase()).join(':'), hosts: [{ host: '192.168.43.1', port: 50123 }, { host: '3f2504e0-4f89-41d3-9a0c-0305e82c3301.local', port: 50124 }] };
  const code = encodeSignal({ ...signal, shopId: 's' });
  const { n, dark } = qrMatrix(make, code);
  const k = 5, size = (n + 8) * k, data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const r = Math.floor(y / k) - 4, c = Math.floor(x / k) - 4;
    if (r >= 0 && c >= 0 && r < n && c < n && dark(r, c)) data.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
  }
  const Z = createRequire(import.meta.url)('zxing-wasm/reader');
  await Z.prepareZXingModule({ overrides: { wasmBinary: readFileSync('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm') }, fireImmediately: true });
  const [hit] = await Z.readBarcodes({ data, width: size, height: size, colorSpace: 'srgb' }, { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 1 });
  assert.equal(hit.text, code);
  assert.deepEqual(decodeSignal(hit.text, { shopId: 's', want: 'offer' }).value, signal);
});
