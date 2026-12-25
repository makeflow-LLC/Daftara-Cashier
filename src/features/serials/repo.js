// أرقام الأجهزة على الجهاز: تسجيلها، والخطوات التي تُكتب داخل معاملة البيع والمرتجع والشراء وإلغائها (كما في نقاط الولاء)،
// والسؤال «هذا الجهاز لمن بِيع؟». الحكم للسطور لا لما تعرضه الشاشة: الفحص داخل المعاملة نفسها.
import { foldUnit, foldUnits, unitKey, normalizeSerial, checkSerial, invoiceSerials, entriesFromInvoices, GONE_TEXT, SERIAL_NOTE_MAX } from '../../domain/serials.js';
import { netLineTotals } from '../../domain/cart.js';
import { missingCosts, costBook } from '../../domain/costing.js';
import { taxShare, taxOnTop } from '../../domain/tax.js';
import { costValue, fineCost, lineBaseCost, signedQty, knownCostFields, knownFine } from '../../domain/stock.js';
import { isModel } from '../../domain/variants.js';
import { derivedUuid } from '../../core/ids.js';
import { rowsBy } from '../../core/db.js';

export function createSerialRepo({ db, store, clock, getSettings = () => ({}) }) {
  const later = (last, now) => (last && !(last < now) ? new Date(Date.parse(last) + 1).toISOString() : now);

  async function entriesOf(productId, serial) {
    return (await db.serial_entries.where('serial').equals(serial).toArray()).filter((e) => e.product_id === productId);
  }

  /** سطر جديد لجهاز. وقته بعد آخر سطوره دائمًا: جهاز ساعته متأخرة لا يقلب الترتيب. */
  async function add(w, unit, row, { once = null } = {}) {
    const old = unit.entries || [];
    const last = old.reduce((a, e) => (e.created_at > a ? e.created_at : a), '');
    const full = { product_id: unit.product_id, serial: unit.serial, serial2: unit.serial2 || null, ...row, created_at: later(last, clock()) };
    const saved = once ? await w.appendOnce('serial_entries', { ...full, id: derivedUuid(once) }) : await w.append('serial_entries', full);
    return foldUnit([...old.filter((e) => e.id !== saved.id), saved]);
  }

  /** الأجهزة صاحبة هذا الرقم (الأول أو الثاني)، من السطور، وإلا فمن الفواتير. productId: لصنف واحد.
   * except: فاتورة تُحفظ الآن لا تُحسب. deep: false = من السطور وحدها (بلا قراءة كل الفواتير). */
  async function find(raw, productId = null, { except = null, deep = true } = {}) {
    const code = normalizeSerial(raw);
    if (code.length < 4) return [];
    const [a, b] = await Promise.all([db.serial_entries.where('serial').equals(code).toArray(), db.serial_entries.where('serial2').equals(code).toArray()]);
    const keys = new Map([...a, ...b].map((e) => [unitKey(e), e]));
    const out = [];
    for (const e of keys.values()) if (!productId || e.product_id === productId) out.push(foldUnit(await entriesOf(e.product_id, e.serial)));
    if (out.length || keys.size || !deep) return sortUnits(out);
    const has = (i) => i.id !== except && i.notes && i.notes.serials && invoiceSerials(i).some((u) => u.n === code || u.n2 === code);
    const invoices = await db.invoices.filter(has).toArray();
    if (!invoices.length) return [];
    const lines = await rowsBy(db, 'invoice_lines', 'invoice_id', invoices.map((i) => i.id));
    const by = new Map();
    for (const l of lines) { if (!by.has(l.invoice_id)) by.set(l.invoice_id, []); by.get(l.invoice_id).push(l); }
    const mine = entriesFromInvoices(invoices, (id) => by.get(id)).filter((e) => (e.serial === code || e.serial2 === code) && (!productId || e.product_id === productId));
    return sortUnits(foldUnits(mine));
  }
  // الموجود أولًا، ثم المباع
  const sortUnits = (list) => { const r = { in: 0, sold: 1, gone: 2 }; return list.sort((x, y) => r[x.status] - r[y.status] || (x.at < y.at ? 1 : -1)); };

  const nameOf = async (id) => (await db.products.get(id))?.name || 'صنف';
  const numberOf = async (id) => (id ? (await db.invoices.get(id))?.number || '' : '');

  /** سبب يمنع بيع هذا الجهاز الآن، أو null. */
  async function blocked(unit) {
    if (!unit || unit.status === 'in') return null;
    if (unit.status === 'sold') { const n = await numberOf(unit.sale.invoice_id); return `الجهاز ${unit.serial} بِيع من قبل${n ? ` في الفاتورة ${n}` : ''}`; }
    return `الجهاز ${unit.serial} ليس في المحل (${GONE_TEXT[unit.reason] || 'خرج'}) — أعد إضافته من «أرقام الأجهزة» أولًا`;
  }

  /** يسجّل رقمًا لبضاعة موجودة (لا يغيّر الكمية). معرّفه مشتق من الجهاز وعدد سطوره: جهازان سجّلاه معًا يكتبان السطر نفسه. */
  const open = (w, unit, fields = {}) => add(w, unit, { type: 'opening', cost: fields.cost ?? null, price: fields.price ?? null, note: cut(fields.note) }, { once: `sn:open:${unit.product_id}:${unit.serial}:${(unit.entries || []).length}` });
  const cut = (v) => String(v ?? '').trim().slice(0, SERIAL_NOTE_MAX) || null;

  /** رقم جديد لا يتعارض مع جهاز آخر في المحل (في رقمه الأول أو الثاني). */
  async function assertFree(serial, except = null) {
    const hit = (await find(serial, null, { deep: false })).find((u) => u.status === 'in' && (!except || unitKey(u) !== unitKey(except)));
    if (hit) throw new Error(`الرقم ${serial} مسجّل لجهاز في المحل: «${await nameOf(hit.product_id)}»`);
  }

  const repo = {
    find,
    blocked,
    /** أجهزة صنف (كلها، أو الموجودة فقط)، الأقدم دخولًا أولًا. */
    async ofProduct(productId, { only = null } = {}) {
      return foldUnits(await db.serial_entries.where('product_id').equals(productId).toArray())
        .filter((u) => !only || u.status === only).sort((a, b) => ((a.buy?.created_at || '') < (b.buy?.created_at || '') ? -1 : 1));
    },
    /** كل الأجهزة، الأحدث حركة أولًا. */
    async all() {
      return foldUnits(await db.serial_entries.toArray()).sort((a, b) => ((a.at || '') < (b.at || '') ? 1 : -1));
    },
    /** أجهزة بيعت مرتين (باعها جهازان بلا إنترنت). */
    async conflicts() { return (await repo.all()).filter((u) => u.conflict); },
    /** أصناف لها أرقام أجهزة: [{ product, qty (بالألف), inStock }] — والفرق بضاعة بلا أرقام. */
    async products() {
      const [products, units] = await Promise.all([db.products.toArray(), repo.all()]);
      const n = new Map();
      for (const u of units) if (u.status === 'in') n.set(u.product_id, (n.get(u.product_id) || 0) + 1);
      const wh = new Map();
      for (const s of await db.wh_stock.toArray()) wh.set(s.product_id, (wh.get(s.product_id) || 0) + s.qty);
      const list = products.filter((p) => !p.deleted && p.track_serial && !isModel(p));
      const stock = await db.stock.bulkGet(list.map((p) => p.id));
      return list.map((p, i) => ({ product: p, qty: (stock[i]?.qty || 0) + (wh.get(p.id) || 0), inStock: n.get(p.id) || 0 }));
    },

    // ---------- داخل المعاملات ----------
    /** بعد حفظ فاتورة بيع (وبعد إلغاء الأصلية إن كانت تعديلًا): جهاز مباع يرفض البيع كله، ورقم جديد يُسجَّل ويُباع. */
    async onSale(w, invoice, lines) {
      for (const s of invoiceSerials(invoice)) {
        const line = lines.find((l) => l.position === s.position);
        let unit = (await find(s.n, line.product_id, { except: invoice.id }))[0] || null;
        const why = await blocked(unit);
        if (why) throw new Error(why);
        if (!unit || !(await entriesOf(unit.product_id, unit.serial)).length) unit = await open(w, { product_id: line.product_id, serial: s.n, serial2: s.n2 || null, entries: [] }, { cost: line.unit_cost || null });
        await add(w, unit, { type: 'sale', invoice_id: invoice.id, position: s.position, warranty_until: s.w || null });
      }
    },
    async onVoid(w, invoice, lines) {
      for (const s of invoiceSerials(invoice)) {
        const pid = lines.find((l) => (l.position || 0) === s.position)?.product_id;
        if (!pid) continue;
        await add(w, { product_id: pid, serial: s.n, entries: await entriesOf(pid, s.n) }, { type: 'sale_void', invoice_id: invoice.id, ref_id: invoice.id, position: s.position }, { once: `sn:void:${invoice.id}:${s.n}` });
      }
    },
    /** back: فاتورة المرتجع (بيع أو شراء) وعليها أرقام ما رُجع. */
    async onReturn(w, original, back, lines) {
      for (const s of invoiceSerials(back)) {
        const pid = lines.find((l) => (l.position || 0) === s.position)?.product_id;
        if (!pid) continue;
        const entries = await entriesOf(pid, s.n);
        if (back.type === 'purchase_return') {
          const u = entries.length ? foldUnit(entries) : null;
          if (u && u.status !== 'in') throw new Error(`الجهاز ${s.n} ليس في المحل — لا يُعاد للتاجر`);
        }
        await add(w, { product_id: pid, serial: s.n, serial2: s.n2, entries }, { type: back.type, invoice_id: back.id, ref_id: original.id, position: s.position });
      }
    },
    async onPurchase(w, invoice, lines) {
      for (const s of invoiceSerials(invoice)) {
        const l = lines.find((x) => x.position === s.position);
        await assertFree(s.n);
        if (s.n2) await assertFree(s.n2);
        const known = (await find(s.n, l.product_id, { deep: false }))[0];
        const serial = known ? known.serial : s.n;
        await add(w, { product_id: l.product_id, serial, serial2: s.n2, entries: await entriesOf(l.product_id, serial) }, { type: 'purchase', invoice_id: invoice.id, position: s.position, cost: lineBaseCost(l).unit_cost || null });
      }
    },
    /** سبب يمنع إلغاء فاتورة شراء: جهاز منها بِيع أو خرج. */
    async purchaseVoidProblem(invoice, lines) {
      for (const s of invoiceSerials(invoice)) {
        const pid = lines.find((l) => (l.position || 0) === s.position)?.product_id;
        const entries = pid ? await entriesOf(pid, s.n) : [];
        if (!entries.length) continue;
        const u = foldUnit(entries);
        if (u.status !== 'in' || (u.buy && u.buy.invoice_id !== invoice.id)) return `الجهاز ${s.n} من هذه الفاتورة لم يعد في المحل — أعِد الموجود من «مرتجع للتاجر» بدل الإلغاء`;
      }
      return null;
    },
    async onPurchaseVoid(w, invoice, lines) {
      for (const s of invoiceSerials(invoice)) {
        const pid = lines.find((l) => (l.position || 0) === s.position)?.product_id;
        if (!pid) continue;
        await add(w, { product_id: pid, serial: s.n, entries: await entriesOf(pid, s.n) }, { type: 'purchase_void', invoice_id: invoice.id, ref_id: invoice.id, position: s.position }, { once: `sn:void:${invoice.id}:${s.n}` });
      }
    },

    // ---------- من صفحة «أرقام الأجهزة» ----------
    /** أرقام لبضاعة موجودة: list = [{ n, n2? }]. الكمية لا تتغير. again: جهاز بِيع أو خرج ثم رجع. يرجع عدد ما أُضيف. */
    async register(productId, list, { cost = null, price = null, note = null, again = false } = {}) {
      return store.write(async (w) => {
        for (const x of list) {
          const c = checkSerial(x.n);
          if (c.error) throw new Error(c.error);
          const n2 = x.n2 ? checkSerial(x.n2) : null;
          if (n2 && n2.error) throw new Error(n2.error);
          await assertFree(c.serial);
          if (n2) await assertFree(n2.serial);
          const known = (await find(c.serial, productId))[0];
          if (known && !again && known.status !== 'in') throw new Error(known.status === 'sold' ? `${await blocked(known)} — إن رجع إليك فافتحه من بحث الأرقام` : `الرقم ${c.serial} سُجّل من قبل وخرج — افتحه من بحث الأرقام لإعادته`);
          const serial = known ? known.serial : c.serial;
          await open(w, { product_id: productId, serial, serial2: n2 ? n2.serial : null, entries: await entriesOf(productId, serial) }, { cost, price, note });
        }
        return list.length;
      });
    },
    /** سعر الجهاز وتكلفته وملاحظته ورقمه الثاني. null = كما هو، والسعر 0 = بسعر الصنف، والملاحظة '' = بلا ملاحظة. */
    async setInfo(unit, { serial2 = null, cost = null, price = null, note = null }) {
      let n2 = null;
      if (serial2) { const c = checkSerial(serial2); if (c.error) throw new Error(c.error); if (c.serial === unit.serial) throw new Error('الرقمان متطابقان'); n2 = c.serial; await assertFree(n2, unit); }
      return store.write(async (w) => add(w, { ...unit, entries: await entriesOf(unit.product_id, unit.serial) }, { type: 'info', cost, price, note: note === null ? null : String(note).trim().slice(0, SERIAL_NOTE_MAX), ...(n2 ? { serial2: n2 } : {}) }));
    },
    /** رقم كُتب خطأ: يخرج من الموجود ويبقى أثره. الكمية لا تتغير. */
    async remove(unit) {
      return store.write(async (w) => {
        const entries = await entriesOf(unit.product_id, unit.serial);
        if (!entries.length || foldUnit(entries).status !== 'in') throw new Error('الجهاز ليس في المحل');
        return add(w, { ...unit, entries }, { type: 'remove' });
      });
    },
    /** تالف: الأجهزة تخرج بأرقامها مع كميتها في معاملة واحدة. */
    async damage(productId, units, qty, note = null) {
      const [s, p] = await Promise.all([db.stock.get(productId), db.products.get(productId)]);
      return store.write(async (w) => {
        for (const u of units) {
          const entries = await entriesOf(productId, u.serial);
          if (!entries.length || foldUnit(entries).status !== 'in') throw new Error(`الجهاز ${u.serial} ليس في المحل`);
          await add(w, { ...u, entries }, { type: 'damage', note: cut(note) });
        }
        return w.append('movements', { product_id: productId, type: 'damage', qty: signedQty('damage', qty), ...knownCostFields(knownFine(s, p)), note });
      });
    },

    // ---------- بطاقة الجهاز ----------
    /** كل ما يُعرف عن الجهاز: { unit, product, sale, buy, events } — لمن بِيع ومتى وبكم، وممّن اشتُري، وكل ما مرّ به. */
    async card(unit) {
      const ids = [...new Set(unit.entries.map((e) => e.invoice_id).filter(Boolean))];
      const invoices = new Map((await db.invoices.bulkGet(ids)).filter(Boolean).map((i) => [i.id, i]));
      const party = async (i) => {
        if (!i) return null;
        if (i.customer_id) { const c = await db.customers.get(i.customer_id); return c ? { id: c.id, name: c.name, phone: c.phone || i.contact_phone || null, kind: 'customer' } : null; }
        if (i.supplier_id) { const s = await db.suppliers.get(i.supplier_id); return s ? { id: s.id, name: s.name, phone: s.phone || null, kind: 'supplier' } : null; }
        return i.type === 'sale' && (i.note || i.contact_phone) ? { id: null, name: i.note || null, phone: i.contact_phone || null, kind: 'walkin' } : null;
      };
      const events = [];
      for (const e of unit.entries) { const invoice = invoices.get(e.invoice_id) || null; events.push({ ...e, at: invoice && e.type !== 'sale_void' && e.type !== 'purchase_void' ? invoice.created_at : e.created_at, invoice, party: await party(invoice) }); }
      const sale = unit.sale ? events.find((e) => e.id === unit.sale.id) : null;
      if (sale && sale.invoice) {
        const i = sale.invoice;
        const lines = (await db.invoice_lines.where('invoice_id').equals(i.id).toArray()).sort((a, b) => (a.position || 0) - (b.position || 0));
        const k = lines.findIndex((l) => (l.position || 0) === (sale.position || 0));
        if (k >= 0) {
          // ثمنه بعد حصته من خصم الفاتورة؛ والربح بلا الضريبة
          const net = netLineTotals(i, lines)[k];
          const tax = taxShare(i.tax || 0, net, (i.subtotal || 0) - (i.discount || 0));
          const top = taxShare(taxOnTop(i), net, (i.subtotal || 0) - (i.discount || 0));
          // جهاز بيع بلا تكلفة: من بطاقة صنفه، وإلا ربحه غير معروف (domain/costing.js)
          const x = missingCosts({ invoices: [i], lines, products: [await db.products.get(unit.product_id)].filter(Boolean), book: costBook(getSettings()) }).byLine.get(lines[k]);
          const cost = x ? x.cost : costValue(lines[k].qty, fineCost(lines[k].unit_cost, lines[k].cost_milli));
          Object.assign(sale, { price: net + top }, x && x.unknown ? {} : { cost, profit: net + top - tax - cost });
        }
      }
      return { unit, product: await db.products.get(unit.product_id), sale, buy: unit.buy ? events.find((e) => e.id === unit.buy.id) : null, events };
    },
  };
  return repo;
}
