// أكثر من باركود للصنف الواحد، و«احفظ له الباقي» ودفع الفاتورة من رصيد الزبون
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitCodes, searchProducts, validateProduct, normalizeBarcode } from '../src/domain/product.js';
import { keptNote } from '../src/domain/ledger.js';
import { makeLine } from '../src/domain/cart.js';
import { receiptModel } from '../src/domain/invoice.js';
import { device } from './helpers/device.mjs';

const A = '7290000000017', B = '6281000000014', C = '6223000000013';

test('codes are cleaned: no repeats, and the first one becomes the main code', () => {
  assert.deepEqual(splitCodes(A, [A, ' ٦٢٨١٠٠٠٠٠٠٠١٤', B, '', null]), { barcode: A, extra_codes: [B] });
  assert.deepEqual(splitCodes(null, [B, C]), { barcode: B, extra_codes: [C] });
  assert.deepEqual(splitCodes(A, null), { barcode: A, extra_codes: null });
  assert.equal(normalizeBarcode('٦٢'), '62');
  assert.ok(validateProduct({ name: 'x', sell_price: 1, cost_price: 0, barcode: A, extra_codes: ['ab c<'] }).errors.barcode);
  assert.equal(searchProducts([{ name: 'شاي', barcode: A, extra_codes: [B] }, { name: 'قهوة' }], B)[0].name, 'شاي');
});

test('either code finds the same product, and no other product or pack can take it', async () => {
  const d = await device();
  const { product: tea } = await d.products.save({ name: 'شاي', barcode: A, sell_price: 500, cost_price: 300 }, { qty: 10000 });
  await d.products.addCode(tea.id, B);
  assert.equal((await d.products.findByCode(B)).product.id, tea.id);
  assert.equal((await d.products.findByCode(A)).product.id, tea.id);
  await assert.rejects(d.products.save({ name: 'قهوة', barcode: B, sell_price: 1, cost_price: 0 }), (e) => /شاي/.test(e.errors.barcode));
  await assert.rejects(d.products.save({ name: 'قهوة', barcode: C, extra_codes: [A], sell_price: 1, cost_price: 0 }), (e) => /شاي/.test(e.errors.barcode));
  await assert.rejects(d.products.addPack(tea.id, { barcode: B, count: 12000 }), (e) => !!e.errors.packs);
  // بلا باركود أول: الآخر يحل مكانه
  const row = await d.db.products.get(tea.id);
  const { product } = await d.products.save({ ...row, barcode: null });
  assert.deepEqual([product.barcode, product.extra_codes], [B, null]);
  assert.equal(await d.products.findByCode(A), null);
  // حُذف الصنف: رقمه لغيره
  await d.products.remove(tea.id);
  assert.equal(await d.products.findByCode(B), null);
});

test('merging a duplicate piece moves its other codes to the carton’s product', async () => {
  const d = await device();
  const { product: carton } = await d.products.save({ name: 'كرتونة نسكافيه', barcode: A, extra_codes: ['7290000000048'], sell_price: 4800, cost_price: 3600 });
  const { product: piece } = await d.products.save({ name: 'نسكافيه', barcode: B, extra_codes: [C], sell_price: 250, cost_price: 0 });
  await d.products.linkPiece({ cartonId: carton.id, pieceId: piece.id, count: 24000, piecePrice: 250 });
  assert.equal((await d.products.findByCode(C)).product.id, carton.id);
  assert.equal((await d.products.findByCode(C)).pack, null);
  assert.equal((await d.products.findByCode(A)).pack.factor, 24000);
  assert.equal(await d.products.findByCode('7290000000048'), null, 'باركود كرتونة لا يبيع حبة');
});

test('kept change is a credit for the customer, and pays the next invoice without becoming a debt', async () => {
  const d = await device();
  const c = await d.customers.create({ name: 'أم أحمد' });
  const { product } = await d.products.save({ name: 'خبز', sell_price: 700, cost_price: 500 }, { qty: 10000 });
  await d.customers.recordPayment(c.id, 300, { id: 'm', kind: 'cash' }, { note: keptNote('A-1') });
  assert.equal(await d.customers.balance(c.id), -300);
  const { invoice } = await d.sales.checkout({
    lines: [makeLine(product)], customerId: c.id, currency: 'ILS', fromBalance: 300, due: null,
    payments: [{ method_id: null, kind: 'credit', amount: 300, fee_bp: 0, own: 300 }, { method_id: null, kind: 'cash', amount: 400, fee_bp: 0 }],
  });
  assert.equal(await d.customers.balance(c.id), 0);
  assert.deepEqual(invoice.notes, { bal: 300 });
  const payments = await d.db.payments.where('invoice_id').equals(invoice.id).toArray();
  const m = receiptModel({ invoice, lines: await d.db.invoice_lines.where('invoice_id').equals(invoice.id).toArray(), payments, shop: { name: 's' }, methodNames: new Map() });
  const labels = m.totals.map((t) => t.label);
  assert.ok(labels.includes('من رصيده عندنا') && !labels.some((l) => /آجل/.test(l)), labels.join());
});
