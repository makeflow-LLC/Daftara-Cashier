// ميزان الكاش والتطبيق: السعر والعدّ ومن يقبل ماذا تُحفظ في settings.liquidity للمحل وتتزامن بين أجهزته (لا تحتاج تحديثًا للخادم).
// الحساب كله في domain/liquidity.js. لصاحب المحل وحده: غيره لا يرى الصفحة ولا تنبيهها.
import { liquidityConfig, rateProblem, moneyNow, obligations, undatedApp, coverage, planTotals, realProfit, thinMargins, PLAN_DAYS } from '../domain/liquidity.js';
import { localDay } from '../domain/offers.js';

const TALLY = 'liquidity:tally';
const MEMO_MS = 10000; // الرئيسية تطلبه أكثر من مرة في الرسم الواحد

export function createLiquidity(app, { clock = () => new Date().toISOString(), today = () => localDay() } = {}) {
  const raw = () => app.shop?.settings?.liquidity || {};
  let memo = null;
  /**
   * مجموع الدفعات بعد العدّ. الدفعات تُضاف ولا تُعدَّل: نقرأ الجديد منها فقط ونجمعه على ما سبق، فلا تبطؤ الرئيسية بعد
   * شهور من البيع. وإن دخلت بينها دفعة بتاريخ أقدم (مزامنة، أو فاتورة بتاريخ سابق) اختلف العدد فنجمع من جديد.
   */
  async function paidSince(cfg, since) {
    const key = [app.ctx.shopId, cfg.app.at, cfg.cash.at].join('|');
    let t = (await app.meta?.get(TALLY)) || null;
    if (t && (t.key !== key || await app.db.payments.where('created_at').between(since, t.upto, true, true).count() !== t.n)) t = null;
    const from = t ? t.upto : since;
    const last = await app.db.payments.orderBy('created_at').last();
    if (!last || last.created_at < since || (t && last.created_at <= t.upto)) return t || { cash: 0, app: 0 };
    const n = await app.db.payments.where('created_at').between(from, last.created_at, !t, true).count();
    const flows = await app.accounting.flows(from, null, 'payments');
    const next = { key, upto: last.created_at, n: (t?.n || 0) + n, cash: t?.cash || 0, app: t?.app || 0 };
    for (const f of flows) if (f.at > cfg[f.side].at && f.at <= next.upto && !(t && f.at <= t.upto)) next[f.side] += f.delta;
    await app.meta?.set(TALLY, next);
    return next;
  }
  const save = async (patch) => { memo = null; await app.updateShopSettings({ liquidity: { ...raw(), ...patch } }); };

  const l = {
    allowed: () => !app.staff || !!app.user?.owner,
    /** الإعداد، أو null لغير صاحب المحل ولمن لم يشغّله. */
    config: () => (l.allowed() ? liquidityConfig(app.shop?.settings) : null),
    /** ما كُتب آخر مرة ولو كان الميزان موقوفًا (لملء ورقة الإعداد). */
    last: raw,
    invalidate(tables = []) { if (!tables.length || tables.some((t) => ['vouchers', 'expenses', 'cheques', 'supplier_entries', 'shops'].includes(t))) memo = null; },

    /** يشغّل الميزان أو يغيّر السعر و/أو العدّ. side وbp: السعر. app وcash: ما معه الآن من كل مال. */
    async setup({ side, bp, app: inApp = null, cash = null }) {
      const err = rateProblem({ bp });
      if (err) throw new Error(err);
      for (const v of [inApp, cash]) if (v !== null && !Number.isSafeInteger(v)) throw new Error('المبلغ غير صحيح');
      const at = clock();
      await save({ on: true, side: side === 'app' ? 'app' : 'cash', bp, at, ...(inApp === null ? {} : { app: { amount: inApp, at } }), ...(cash === null ? {} : { cash: { amount: cash, at } }) });
    },
    /** السعر نفسه ما زال صحيحًا اليوم. */
    confirmRate: () => save({ at: clock() }),
    stop: () => save({ on: false }),
    accepts: (id) => l.config()?.accepts[id] || 'any',
    async setAccepts(id, pay) {
      const accepts = { ...(raw().accepts || {}) };
      if ((accepts[id] || 'any') === pay) return;
      if (pay === 'any') delete accepts[id]; else accepts[id] = pay;
      await save({ accepts });
    },

    /** { cash, app } ما معه الآن: ما عدّه + ما دخل وخرج بعده. */
    async have({ fresh = true } = {}) {
      const cfg = l.config();
      if (!cfg) return null;
      if (!fresh && memo && Date.now() - memo.at < MEMO_MS) return memo.value;
      const since = cfg.app.at < cfg.cash.at ? cfg.app.at : cfg.cash.at;
      const [rest, paid] = await Promise.all([app.accounting.flows(since, null, 'rest'), paidSince(cfg, since)]);
      const value = moneyNow(cfg, rest);
      value.cash += paid.cash; value.app += paid.app;
      memo = { at: Date.now(), value };
      return value;
    },
    /** لمصادر «ما ينتظرك» (core/agenda.js): { cfg, have } أو null. */
    async source() {
      const cfg = l.config();
      return cfg ? { cfg, have: await l.have({ fresh: false }) } : null;
    },
    /** ما عليك حتى شهر وهل يكفيه ما معك: { have, rows, left, totals, undated }. */
    async plan({ days = PLAN_DAYS } = {}) {
      const cfg = l.config();
      if (!cfg) return null;
      const [have, src] = await Promise.all([l.have(), app.agenda.sources({ stock: false, liquidity: false })]);
      const { rows, left } = coverage(obligations({ ...src, accepts: cfg.accepts, today: today(), days }), have, cfg);
      return { have, rows, left, totals: planTotals(rows), undated: undatedApp({ ...src, accepts: cfg.accepts }) };
    },
    /** الربح بعد عمولة ما بقي من مال المدة. range: { from, to } ISO. netProfit: صافي ربح التقرير للمدة نفسها. */
    async profit(range, netProfit) {
      const cfg = l.config();
      return cfg ? realProfit(netProfit, await app.accounting.flows(range.from, range.to), cfg) : null;
    },
    async thin() {
      const cfg = l.config();
      return cfg ? thinMargins(await app.inventory.productsWithStock(), cfg) : [];
    },
  };
  return l;
}
