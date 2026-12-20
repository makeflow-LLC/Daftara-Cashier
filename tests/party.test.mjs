import { test } from 'node:test';
import assert from 'node:assert/strict';
import { netPosition, isOffsetEntry, editableEntry, OFFSET_NOTE, VOID_PREFIX, balanceOf, effectiveEntries, ledgerView, isDiscountEntry } from '../src/domain/ledger.js';
import { planPaid } from '../src/domain/installments.js';

test('customer who is also a supplier: net position and what can be offset', () => {
  assert.deepEqual(netPosition(50000, 20000), { net: 30000, side: 'theirs', offset: 20000 });
  assert.deepEqual(netPosition(10000, 45000), { net: -35000, side: 'yours', offset: 10000 });
  assert.deepEqual(netPosition(7000, 7000), { net: 0, side: 'even', offset: 7000 });
  assert.equal(netPosition(-500, 3000).offset, 0); // له رصيد عندك وعليك له: لا مقاصّة، الصافي كله له
  assert.equal(netPosition(-500, 3000).net, -3500);
  assert.equal(netPosition(0, 0).side, 'even');
});

test('offset entries: reduce both ledgers, are not cash payments, cannot be edited alone, can be undone', () => {
  const cust = [
    { id: 'a', customer_id: 'k', type: 'sale_credit', amount: 50000, invoice_id: 'i1', created_at: '2026-12-01T10:00:00Z' },
    { id: 'b', customer_id: 'k', type: 'payment', amount: -20000, note: `${OFFSET_NOTE} مع حسابه كتاجر`, created_at: '2026-12-02T10:00:00Z' },
  ];
  assert.equal(balanceOf(cust), 30000);
  assert.ok(isOffsetEntry(cust[1]));
  assert.ok(!isDiscountEntry(cust[1]));
  assert.ok(!editableEntry(cust[1]));
  assert.ok(!isOffsetEntry({ type: 'payment', amount: -5, payment_id: 'p', note: OFFSET_NOTE })); // دفعة نقدية حقيقية
  assert.ok(!isOffsetEntry({ type: 'payment', amount: -5, note: 'قسط' }));
  const undone = [...cust, { id: 'c', customer_id: 'k', type: 'payment', amount: 20000, note: `${VOID_PREFIX}b`, created_at: '2026-12-02T10:05:00Z' }];
  assert.equal(balanceOf(undone), 50000);
  assert.equal(effectiveEntries(undone).length, 1);
  assert.ok(ledgerView(undone).find((e) => e.id === 'b').cancelled);
});

test('an offset marked for an installment plan counts as paid instalments', () => {
  const entries = [
    { id: 'a', customer_id: 'k', type: 'sale_credit', amount: 120000, invoice_id: 'i1', created_at: '2026-12-01T10:00:00Z' },
    { id: 'b', customer_id: 'k', type: 'payment', amount: -30000, plan_id: 'pl', note: `${OFFSET_NOTE} مع حسابه كتاجر (قسط)`, created_at: '2026-12-02T10:00:00Z' },
    { id: 'c', customer_id: 'k', type: 'payment', amount: -5000, note: `${OFFSET_NOTE} مع حسابه كتاجر`, created_at: '2026-12-02T10:00:01Z' },
  ];
  assert.equal(planPaid(entries, 'pl'), 30000);
  assert.equal(balanceOf(entries), 85000);
});
