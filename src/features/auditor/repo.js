// المدقق المالي على الجهاز: يجمع السجلات ويسلّمها للفحص (domain/auditor.js)، ويحفظ ما قال صاحب المحل إنه يعرفه،
// وما صُحّح من الأسعار ليُحسب ما كسبه منه. لا جدول جديد: settings.auditor = { known: { مفتاح: وقت }, fixes: [...] }.
import { runAudit, AUDIT_DAYS, withKnown, withFix, fixGains, urgentFindings, seenOf } from '../../domain/auditor.js';
import { costBook } from '../../domain/costing.js';
import { VELOCITY_DAYS } from '../../domain/inventory.js';
import { localDay } from '../../domain/offers.js';
import { rowsBy } from '../../core/db.js';

const DAY = 86400000;
const SEEN = 'auditor:seen', GLANCE = 'auditor:glance';
export const WEEK = 7;

export function createAuditor({ db, meta, products, inventory, customers, transfers, getSettings, saveSettings, getCurrency, feature = () => true, allowed = () => true, clock = () => new Date().toISOString() }) {
  const own = () => { const a = getSettings().auditor; return { known: {}, fixes: [], ...(a && typeof a === 'object' ? a : {}) }; };
  const need = () => { if (!allowed()) throw new Error('المدقق المالي لصاحب المحل'); };
  const save = async (patch) => { await saveSettings({ auditor: { ...own(), ...patch } }); await meta.set(GLANCE, null); };

  const repo = {
    known: () => own().known,
    fixes: () => own().fixes,

    /** كل ما يحتاجه الفحص لآخر days يومًا. */
    async load(days = AUDIT_DAYS) {
      const now = Date.parse(clock());
      const from = new Date(now - days * DAY).toISOString(), to = new Date(now + 1).toISOString();
      const [invoices, prices, sessions, movements, audit, expenses, suppliers, all, sold, tr, aging] = await Promise.all([
        db.invoices.where('created_at').between(from, to, true, false).toArray(), db.price_history.toArray(), db.cash_sessions.toArray(),
        rowsBy(db, 'movements', 'type', ['damage', 'adjustment']), db.audit_log.where('created_at').aboveOrEqual(from).toArray(),
        db.expenses.where('spent_at').between(from, to, true, false).toArray(), db.suppliers.toArray(), inventory.productsWithStock(),
        inventory.soldSince(new Date(now - VELOCITY_DAYS * DAY).toISOString()), transfers.list(), customers.aging(now),
      ]);
      const lines = await rowsBy(db, 'invoice_lines', 'invoice_id', invoices.map((i) => i.id));
      return {
        from, to, invoices, lines, products: all, prices, sessions, movements: movements.filter((m) => m.created_at >= from && m.created_at < to), audit, expenses, transfers: tr.rows, debts: aging.rows,
        expiries: feature('expiry') ? await inventory.expiries({ products: all }) : [], sold, suppliers: new Map(suppliers.map((s) => [s.id, s.name])),
        staff: getSettings().staff || null, book: costBook(getSettings()),
      };
    },

    async report(days = AUDIT_DAYS) {
      need();
      const d = await repo.load(days);
      return { ...runAudit(d, { now: Date.parse(clock()), currency: getCurrency(), known: own().known }), days, suppliers: [...d.suppliers.values()] };
    },

    /** «تمام، أعرفها»، وعكسها (on = false). */
    async know(key, on = true) { need(); await save({ known: withKnown(own().known, key, on ? clock() : null) }); },

    /** أعد عرض كل ما قال إنه يعرفه. */
    async forget() { need(); await save({ known: {} }); },

    /** يغيّر سعر البيع ويتذكر أنه من هنا، ليُحسب ما كسبه. يرجع السعر القديم للتراجع. */
    async fixPrice(id, to) {
      need();
      const p = await db.products.get(id);
      if (!p || p.deleted) throw new Error('الصنف محذوف');
      if (!Number.isSafeInteger(to) || to <= 0) throw new Error('اكتب السعر الجديد');
      const from = p.sell_price;
      if (to === from) return from;
      await products.setToday([{ id, sell: to }]);
      // خفض السعر تصحيح أيضًا، لكنه لا يكسب شيئًا يُعدّ
      if (to > from) await save({ fixes: withFix(own().fixes, { p: id, name: p.name, at: clock(), from, to }) });
      return from;
    },
    /** تراجع عن آخر تصحيح: السعر كما كان، ولا يُعدّ. */
    async undoFix(id, back) {
      need();
      await products.setToday([{ id, sell: back }]);
      await save({ fixes: own().fixes.filter((x) => x.p !== id) });
    },

    /** ما كسبه المحل من الأسعار التي صُحّحت هنا: { total, items }. */
    async gains() {
      const fixes = own().fixes;
      if (!fixes.length) return { total: 0, items: [] };
      const lines = await rowsBy(db, 'invoice_lines', 'product_id', fixes.map((f) => f.p));
      const inv = new Map((await db.invoices.bulkGet([...new Set(lines.map((l) => l.invoice_id))])).filter(Boolean).map((i) => [i.id, i]));
      return fixGains(fixes, lines.map((l) => ({ l, inv: inv.get(l.invoice_id) })).filter((x) => x.inv), { now: Date.parse(clock()) });
    },

    /** فُتح المدقق: ما ظهر الآن لا يُعاد في الرئيسية. */
    async markSeen(report) { await meta.set(SEEN, { at: clock(), keys: seenOf(report) }); await meta.set(GLANCE, null); },

    /**
     * سطر الرئيسية: مرة كل يوم يُحسب، ثم من الذاكرة. يرجع null (لا جديد: لا يُزعَج أحد)، أو
     * { kind: 'first' | 'urgent' | 'week', count, lost, check, stuck, title, amount }.
     */
    async glance() {
      if (!allowed()) return null;
      const now = Date.parse(clock()), day = localDay(new Date(now));
      const kept = await meta.get(GLANCE);
      if (kept && kept.day === day) return kept.say;
      const seen = await meta.get(SEEN);
      const r = await repo.report();
      const fresh = urgentFindings(r, seen?.keys || {});
      const old = !seen || now - Date.parse(seen.at) >= WEEK * DAY;
      const kind = !r.findings.length ? null : !seen ? 'first' : fresh.length ? 'urgent' : old ? 'week' : null;
      const top = (kind === 'urgent' ? fresh : r.findings)[0];
      const say = kind ? { kind, count: kind === 'urgent' ? fresh.length : r.findings.length, ...r.totals, title: top.title, amount: top.amount } : null;
      await meta.set(GLANCE, { day, say });
      return say;
    },
  };
  return repo;
}
