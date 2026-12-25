// جهاز كاشير كامل في الذاكرة (قاعدة + مستودعات + محاسبة)، ومعه مزامنة إن أُعطي خادمًا. time: { now } لتحريك الساعة.
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import { createDb } from '../../src/core/db.js';
import { createStore } from '../../src/core/store.js';
import { createProductRepo } from '../../src/features/products/repo.js';
import { createSaleRepo } from '../../src/features/sale/repo.js';
import { createCustomerRepo } from '../../src/features/customers/repo.js';
import { createInventoryRepo } from '../../src/features/inventory/repo.js';
import { createSerialRepo } from '../../src/features/serials/repo.js';
import { createAccountingRepo } from '../../src/features/accounting/repo.js';
import { createSyncEngine } from '../../src/sync/engine.js';
import { balances, balanceSheet, incomeStatement } from '../../src/domain/accounting.js';
import { makeLine } from '../../src/domain/cart.js';
import { stockCost } from '../../src/domain/stock.js';
import { uuid } from '../../src/core/ids.js';

export async function device({ server = null, prefix = 'A', shopId = uuid(), time = null } = {}) {
  const db = createDb(Dexie, `t-${uuid()}`);
  await db.open();
  const ctx = { shopId, deviceId: uuid(), userId: null, prefix };
  let last = 0;
  // كل قراءة بعد التي قبلها، فترتيب الحركات هو ترتيب كتابتها
  const clock = () => { last = Math.max(last + 1, time ? Date.parse(time.now) : Date.now()); return new Date(last).toISOString(); };
  const store = createStore({ db, clock, getContext: () => ctx });
  const deps = { db, store, getContext: () => ctx, clock };
  const serials = createSerialRepo(deps);
  const t = { db, store, clock, ctx, serials, products: createProductRepo(deps), customers: createCustomerRepo(deps), sales: createSaleRepo({ ...deps, serials }), inventory: createInventoryRepo({ ...deps, serials }) };
  if (server) {
    const session = { current: null };
    const api = server.api(session);
    const engine = createSyncEngine({ db, api, getContext: () => ctx, emit: () => {} });
    t.sync = async () => {
      if (!session.current) await api.auth.signInAnonymously();
      server.members.get(shopId)?.add(session.current.user_id);
      const r = await engine.run();
      assert.ok(!r.error, String(r.error));
      assert.equal(await db.outbox.count(), 0);
    };
  }
  const settings = {};
  t.accounting = createAccountingRepo({ ...deps, getSettings: () => settings, saveSettings: async (x) => { Object.assign(settings, x); }, inventory: t.inventory, customers: t.customers });
  t.sell = async (p, qty = 1000, extra = {}) => {
    const s = await db.stock.get(p.id);
    const line = makeLine(p, { qty, avgCost: s ? s.avgCost : null, avgFine: s?.avgFine ?? null });
    return t.sales.checkout({ lines: [line], payments: [{ kind: 'cash', method_id: null, amount: Math.round((line.unit_price * qty) / 1000) }], ...extra });
  };
  t.qty = async (p) => (await db.stock.get(p.id || p))?.qty || 0;
  /** الميزانية موزونة، وحساب المخزون = قيمة ما على الرف والمخازن. يرجع أرصدة الحسابات وصافي الربح. */
  t.books = async () => {
    t.accounting.invalidate();
    const b = await t.accounting.books();
    const bal = balances(b.entries);
    assert.ok(balanceSheet(b.entries, b.chart).balanced);
    const shop = (await t.inventory.productsWithStock()).reduce((a, x) => a + stockCost(x), 0);
    const wh = (await t.inventory.warehouses()).reduce((a, w) => a + w.value, 0);
    assert.equal(bal.get('inventory') || 0, shop + wh);
    return { bal, net: incomeStatement(b.entries, b.chart).net };
  };
  return t;
}
