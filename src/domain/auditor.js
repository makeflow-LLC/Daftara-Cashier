// المدقق المالي (نقي): يفحص ما سُجّل في المحل ويقول أين ضاع المال، بكم، وما العمل. كل رقم هنا محسوب من السجلات
// نفسها؛ الذكاء الاصطناعي لا يحسب شيئًا، يشرح هذه النتائج فقط (domain/audit-explain.js).
//
// ثلاثة أنواع من المال لا تُجمع في رقم واحد أبدًا:
//   lost   خرج فعلًا (بيع تحت التكلفة، نقص درج أو جرد، تحويل لم يصل، تالف)
//   check  ربح فات أو شيء يحتاج مراجعة: قد يكون له سبب
//   stuck  مالك وما زال لك، لكنه واقف (ديون قديمة، بضاعة راكدة)
//   info   لا مبلغ له
// ولا يتهم أحدًا: «يحتاج مراجعة». ولا يغيّر شيئًا: كل نتيجة معها زر، والقرار لصاحب المحل.
import { formatMoney, currencyOrCode } from './currency.js';
import { costValue, fineCost, pieceCost, lineBaseCost, COST_SCALE, REVALUE_NOTE } from './stock.js';
import { lineNets, missingCosts } from './costing.js';
import { packToBase, lineAmount, formatQty } from './units.js';
import { drawerOf, OWNER_DRAWER } from './cash.js';
import { staffName } from './staff.js';
import { categoryName } from './expenses.js';
import { deadStock, VELOCITY_DAYS } from './inventory.js';
import { localDay } from './offers.js';
import { divRound, sum } from './money.js';

const DAY = 86400000;
export const AUDIT_DAYS = 90;
export const HOLD_DAYS = 30;       // «تمام، أعرفها» لما هو حالٌ لا حدث (دين، راكد، سعر): يغيب هذه المدة
export const KNOWN_MAX = 200;
export const FIXES_MAX = 100;
export const TOP = 3;
const PER_CHECK = 6;               // أكثر من هذا من فحص واحد يُجمع في سطر
const MIN_SALES = 20;              // أقل من هذا لا يصلح للمقارنة بين شخصين

export const AUDIT_GROUPS = Object.freeze([
  { id: 'profit', name: 'أين يضيع ربحك؟', icon: 'chart' },
  { id: 'cash', name: 'أين ينقص مالك؟', icon: 'cash' },
  { id: 'goods', name: 'أين تختفي بضاعتك؟', icon: 'box' },
  { id: 'stuck', name: 'أين مالك المحبوس؟', icon: 'lock' },
  { id: 'entry', name: 'أين أخطاء التسجيل؟', icon: 'edit' },
]);
export const AUDIT_KINDS = Object.freeze({
  lost: { label: 'خسارة مؤكدة', tone: 'bad' }, check: { label: 'يحتاج مراجعة', tone: 'warn' },
  stuck: { label: 'مال محبوس', tone: 'info' }, info: { label: 'للانتباه', tone: '' },
});

/** «مرة، مرتان، 3 مرات، 12 مرة». */
export function count(n, one, two, few, many) {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${n} ${n % 100 >= 3 && n % 100 <= 10 ? few : many}`;
}
const times = (n) => count(n, 'مرة واحدة', 'مرتين', 'مرات', 'مرة');
const invoicesCount = (n) => count(n, 'فاتورة واحدة', 'فاتورتين', 'فواتير', 'فاتورة');
const itemsCount = (n) => count(n, 'صنف واحد', 'صنفان', 'أصناف', 'صنفًا');
const daysCount = (n) => count(n, 'يوم', 'يومين', 'أيام', 'يومًا');
const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const live = (i) => !i.deleted && i.status === 'final';
const byDate = (a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const latest = (list) => list.reduce((a, x) => (x > a ? x : a), '');

/** ما دونه لا يُذكر: نصف بالألف من مبيعات المدة، بين 10 و 100 من عملة المحل. */
export function auditFloor(net, currency = 'ILS') {
  const one = 10 ** currencyOrCode(currency).minor;
  // عملة بلا كسور (دينار عراقي، ليرة) قيمتها صغيرة: عشرة منها لا شيء
  const [low, high] = one === 1 ? [1000, 100000] : [10 * one, 100 * one];
  return Math.min(high, Math.max(low, Math.round(Math.max(0, net) / 2000)));
}

/** سعر يُكتب على الرف: يُقرَّب إلى أعلى (3.42 ← 3.50، 27.3 ← 27.50، 128.2 ← 129). */
export function shelfPrice(value, currency = 'ILS') {
  const one = 10 ** currencyOrCode(currency).minor;
  let step;
  if (one === 1) step = value < 100 ? 1 : 5 * 10 ** (String(Math.round(value)).length - 3);
  else step = value < one ? one / 20 : value < 5 * one ? one / 10 : value < 50 * one ? one / 2 : one;
  step = Math.max(1, Math.round(step));
  return Math.ceil(value / step - 1e-9) * step;
}

/** هل تُخفى هذه النتيجة لأن صاحبها قال «أعرفها»؟ لما هو حال لا حدث. */
const held = (known, key, now) => !!known[key] && now - Date.parse(known[key]) < HOLD_DAYS * DAY;

// ---------- الربح ----------

/** سطور سعرها بعيد جدًا عن سعر الصنف المعتاد (4 أضعافه أو ربعه): غالبًا صفر زائد أو ناقص. Map(سطر ← السعر المعتاد). */
function oddLines(saleLines) {
  const by = new Map();
  for (const x of saleLines) {
    if (!x.l.product_id || x.sign < 0 || !(x.l.unit_price > 0)) continue;
    const k = `${x.l.product_id}:${x.l.unit_id || ''}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(x);
  }
  const out = new Map();
  for (const list of by.values()) {
    if (list.length < 6) continue;
    const mid = median(list.map((x) => x.l.unit_price));
    const odd = list.filter((x) => x.l.unit_price >= mid * 4 || x.l.unit_price * 4 <= mid);
    // سعر يتكرر ليس خطأ كتابة: عرض أو سعر خاص
    if (odd.length > 2) continue;
    for (const x of odd) out.set(x.l, mid);
  }
  return out;
}

function checkOdd(c) {
  const out = [];
  for (const [l, mid] of c.odd) {
    const inv = c.invoiceOf(l);
    const diff = Math.abs(lineAmount(l.unit_price, l.qty) - lineAmount(mid, l.qty));
    const key = `odd:${l.id}`;
    if (diff < c.floor || c.known[key]) continue;
    const high = l.unit_price > mid;
    out.push({
      key, check: 'odd', group: 'entry', kind: 'check', amount: diff, at: inv.created_at,
      title: `سعر غريب لـ«${l.name}» في الفاتورة ${inv.number}`,
      text: `بيع بـ ${c.m(l.unit_price)} وسعره المعتاد ${c.m(mid)}. ${high ? 'قد يكون رقم زائد، ودفع الزبون أكثر مما عليه.' : 'قد يكون رقم ناقص عند كتابة السعر.'}`,
      lines: [{ label: 'سُجّل', value: l.unit_price }, { label: 'المعتاد', value: mid }], fix: { type: 'invoice', id: inv.id, label: 'افتح الفاتورة' },
    });
  }
  return out;
}

/** ربح المحل المعتاد من ثمن البيع (نقاط أساس): وسيط أصناف التصنيف نفسه، وإلا أصناف المحل. بين 5% و 40%. */
function usualMargin(c, product) {
  const of = (list) => list.filter((p) => p.sell_price > 0 && fineCost(p.cost_price, p.cost_milli) > 0 && p.sell_price * COST_SCALE > fineCost(p.cost_price, p.cost_milli))
    .map((p) => Math.round(10000 - fineCost(p.cost_price, p.cost_milli) * 10 / p.sell_price));
  const same = of(c.d.products.filter((p) => !p.deleted && p.category_id && p.category_id === product.category_id));
  const all = same.length >= 5 ? same : of(c.d.products.filter((p) => !p.deleted));
  return Math.min(4000, Math.max(500, all.length ? median(all) : 1000));
}

// keep: المقترح يحفظ نسبة ربح الصنف نفسه، وإلا فنسبة أصناف المحل المعتادة
const priceFix = (c, p, suggest, keep = false) => ({ type: 'price', keep, product_id: p.id, name: p.name, from: p.sell_price, cost: divRound(fineCost(p.cost_price, p.cost_milli), COST_SCALE), suggest, label: 'صحّح السعر' });
const inBase = (c, p) => !p.currency || p.currency === c.cur;

/** ما بيع بأقل من تكلفته، لكل صنف. */
function checkBelow(c) {
  const by = new Map();
  for (const x of c.saleLines) {
    const fine = fineCost(x.l.unit_cost, x.l.cost_milli);
    if (!fine || c.odd.has(x.l)) continue;
    const gap = costValue(x.l.qty, fine) - x.net;
    if (gap <= 0) continue;
    const k = x.l.product_id || `n:${x.l.name}`;
    if (!by.has(k)) by.set(k, { id: x.l.product_id, name: x.l.name, loss: 0, qty: 0, times: 0, at: '', price: 0, pack: 0, wrong: 0, rows: [] });
    const g = by.get(k);
    g.loss += x.sign * gap;
    if (x.sign < 0) continue;
    g.qty += packToBase(x.l.qty, x.l.unit_factor || 1000);
    g.times += 1;
    if (x.inv.created_at > g.at) g.at = x.inv.created_at;
    if (x.l.unit_price * COST_SCALE < fine) { g.price += gap; if (x.l.unit_id) g.pack += gap; }
    if (x.l.unit_price > 0 && fine >= x.l.unit_price * COST_SCALE * 3) g.wrong += gap;
    g.rows.push({ gap, inv: x.inv });
  }
  const out = [];
  for (const g of by.values()) {
    const p = g.id ? c.product.get(g.id) : null;
    const key = `below:${g.id || g.name}`;
    c.belowIds.add(g.id);
    if (!(g.loss > 0) || held(c.known, key, c.now)) continue;
    const ok = p && !p.deleted && inBase(c, p);
    const cost = ok ? fineCost(p.cost_price, p.cost_milli) : 0;
    const cardBad = ok && p.sell_price > 0 && p.sell_price * COST_SCALE < cost;
    const mostly = g.price * 2 >= g.rows.reduce((a, r) => a + r.gap, 0);
    // غُيّر سعره أو تكلفته بعد آخر خسارة وصار رابحًا: صُحّح، ولا شيء يُعمل
    if (ok && mostly && !cardBad && c.changes(p.id).some((h) => h.created_at > g.at)) continue;
    const rows = [...g.rows].sort((a, b) => b.gap - a.gap);
    const base = { key, check: 'below', group: 'profit', kind: 'lost', amount: g.loss, at: g.at, product_id: g.id };
    const name = p?.name || g.name;
    if (g.wrong * 2 >= g.price && g.wrong > 0) {
      // تكلفة ثلاثة أضعاف السعر: في الغالب كُتبت تكلفة الكرتونة على الحبة، لا خسارة حقيقية
      out.push({ ...base, kind: 'check', group: 'entry', title: `تكلفة «${name}» تبدو خطأ`,
        text: `تكلفته المسجّلة أكبر من ثمنه بأكثر من ثلاثة أضعاف. في الغالب كُتبت تكلفة الكرتونة على الحبة، فيظهر ربحك أقل من الحقيقة.`,
        lines: ok ? [{ label: 'سعر البيع', value: p.sell_price }, { label: 'التكلفة المسجّلة', value: divRound(cost, COST_SCALE) }] : [],
        fix: ok ? { type: 'go', label: 'افتح بطاقة الصنف', path: `/products/edit?id=${p.id}` } : { type: 'invoice', id: rows[0].inv.id, label: 'افتح الفاتورة' } });
      continue;
    }
    if (cardBad && g.pack * 2 < g.price) {
      const suggest = shelfPrice((cost / COST_SCALE) * 10000 / (10000 - usualMargin(c, p)), c.cur);
      out.push({ ...base, title: `«${name}» يُباع بأقل من تكلفته`, text: `سعره ${c.m(p.sell_price)} ويكلّفك ${c.m(divRound(cost, COST_SCALE))}. بعته بخسارة ${times(g.times)}.`,
        lines: [{ label: 'سعر البيع', value: p.sell_price }, { label: 'التكلفة', value: divRound(cost, COST_SCALE) }], fix: priceFix(c, p, suggest) });
      continue;
    }
    const pack = mostly && g.pack * 2 >= g.price && ok;
    out.push({ ...base, title: pack ? `عبوة «${name}» تُباع بأقل من تكلفتها` : `«${name}» بيع بأقل من تكلفته`,
      text: pack ? `سعر العبوة (الكرتونة أو الدزينة) أقل من تكلفتها. بيعت بخسارة ${times(g.times)}.`
        : mostly ? `سعره في البطاقة صحيح، لكنه بيع بسعر أقل من تكلفته ${times(g.times)}.` : `الخصم أنزله تحت التكلفة ${times(g.times)}.`,
      lines: rows.slice(0, 3).map((r) => ({ label: `الفاتورة ${r.inv.number}`, value: r.gap, invoice_id: r.inv.id })),
      fix: pack ? { type: 'go', label: 'افتح بطاقة الصنف', path: `/products/edit?id=${p.id}` } : { type: 'invoice', id: rows[0].inv.id, label: 'افتح أكبر فاتورة' } });
  }
  return squash(c, out, { key: 'below:small', check: 'below', group: 'profit', kind: 'lost', title: (n) => `${itemsCount(n)} بخسارة صغيرة في كل بيعة`, text: 'كل واحد منها قليل، ومجموعها ليس قليلًا.' });
}

/** ارتفعت تكلفته بعد آخر تغيير لسعر بيعه، والسعر كما هو. المبلغ: ما زادته التكلفة على ما بيع بعدها. */
function checkRise(c) {
  const out = [];
  for (const p of c.d.products) {
    if (p.deleted || !inBase(c, p) || !(p.sell_price > 0) || c.belowIds.has(p.id)) continue;
    const key = `rise:${p.id}`;
    if (held(c.known, key, c.now)) continue;
    const hist = c.changes(p.id);
    const lastSell = hist.map((h) => h.old_sell !== h.new_sell).lastIndexOf(true);
    const after = hist.slice(lastSell + 1).filter((h) => h.new_cost !== h.old_cost && h.new_cost > 0);
    const start = lastSell >= 0 && hist[lastSell].new_cost > 0 ? hist[lastSell].new_cost : after.find((h) => h.old_cost > 0)?.old_cost;
    const now = divRound(fineCost(p.cost_price, p.cost_milli), COST_SCALE);
    // أكثر من الضعف: تصحيح تكلفة كُتبت خطأ، لا غلاء
    if (!start || !after.length || now * 100 < start * 103 || now > start * 2 || p.sell_price <= start) continue;
    const from = after.find((h) => h.new_cost > start)?.created_at;
    if (!from) continue;
    let amount = 0, qty = 0;
    for (const x of c.linesByProduct.get(p.id) || []) {
      if (x.inv.created_at < from || c.odd.has(x.l)) continue;
      const base = lineBaseCost(x.l, x.l.unit_factor || 1000);
      const more = fineCost(base.unit_cost, base.cost_milli) - start * COST_SCALE;
      if (more <= 0) continue;
      const q = packToBase(x.l.qty, x.l.unit_factor || 1000);
      amount += x.sign * costValue(q, more);
      qty += x.sign * q;
    }
    if (!(amount > 0)) continue;
    out.push({
      key, check: 'rise', group: 'profit', kind: 'check', amount, at: latest(after.map((h) => h.created_at)), product_id: p.id,
      title: `ارتفعت تكلفة «${p.name}» وسعره كما هو`,
      text: `كان يكلّفك ${c.m(start)} وصار ${c.m(now)}، وما زلت تبيعه بـ ${c.m(p.sell_price)}. هذا ما نقص من ربحك منذ ارتفع.`,
      lines: [{ label: 'التكلفة قبل', value: start }, { label: 'التكلفة الآن', value: now }, { label: 'سعر البيع', value: p.sell_price }],
      fix: priceFix(c, p, Math.max(p.sell_price + 1, shelfPrice((p.sell_price * now) / start, c.cur)), true),
    });
  }
  const list = squash(c, out, { key: 'rise:small', check: 'rise', group: 'profit', kind: 'check', title: (n) => `${itemsCount(n)} ارتفعت تكلفتها وسعرها كما هو`, text: 'الفرق في كل واحد قليل، لكنه يتكرر مع كل بيعة.' });
  for (const f of list) if (f.product_id) c.riseIds.add(f.product_id);
  return list;
}

/** الصنف نفسه من تاجرين بسعرين: ما دُفع زيادة على سعر الأرخص. */
function checkSupplier(c) {
  const by = new Map();
  for (const inv of c.d.invoices) {
    if (!live(inv) || inv.type !== 'purchase' || !inv.supplier_id) continue;
    const lines = c.linesOf(inv.id);
    const nets = lineNets(inv, lines);
    lines.forEach((l, i) => {
      if (!l.product_id || !(l.qty > 0) || !(nets[i] > 0)) return;
      const qty = packToBase(l.qty, l.unit_factor || 1000);
      if (!by.has(l.product_id)) by.set(l.product_id, []);
      by.get(l.product_id).push({ supplier: inv.supplier_id, at: inv.created_at, qty, fine: divRound(nets[i] * 1000 * COST_SCALE, qty) });
    });
  }
  const out = [];
  for (const [id, list] of by) {
    const p = c.product.get(id);
    const key = `supplier:${id}`;
    if (!p || p.deleted || new Set(list.map((x) => x.supplier)).size < 2 || held(c.known, key, c.now)) continue;
    const last = new Map();
    for (const x of [...list].sort((a, b) => (a.at < b.at ? -1 : 1))) last.set(x.supplier, x);
    const cheap = [...last.values()].sort((a, b) => a.fine - b.fine)[0];
    // المقارنة بآخر سعر لكل تاجر: من خفّض سعره ولحق بالأرخص لا يُحاسَب على سعره القديم
    const dearer = (fine) => fine * 100 >= cheap.fine * 103;
    const over = list.filter((x) => x.supplier !== cheap.supplier && dearer(last.get(x.supplier).fine) && dearer(x.fine) && x.fine <= cheap.fine * 2 && Math.abs(Date.parse(x.at) - Date.parse(cheap.at)) <= 45 * DAY);
    const amount = sum(over, (x) => costValue(x.qty, x.fine - cheap.fine));
    if (amount < c.floor) continue;
    const dear = [...over].sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    const who = (s) => c.d.suppliers.get(s) || 'تاجر';
    out.push({
      key, check: 'supplier', group: 'profit', kind: 'check', amount, at: dear.at, product_id: id, counted: !c.riseIds.has(id),
      title: `«${p.name}» أرخص عند «${who(cheap.supplier)}»`,
      text: `اشتريته من «${who(dear.supplier)}» بـ ${c.m(divRound(dear.fine, COST_SCALE))}، وسعره عند «${who(cheap.supplier)}» ${c.m(divRound(cheap.fine, COST_SCALE))}. هذا ما دفعته زيادة.`,
      lines: [{ label: who(dear.supplier), who: 'supplier', value: divRound(dear.fine, COST_SCALE) }, { label: who(cheap.supplier), who: 'supplier', value: divRound(cheap.fine, COST_SCALE) }],
      fix: { type: 'go', label: 'افتح صفحة التاجر', path: `/suppliers/view?id=${cheap.supplier}` },
    });
  }
  return out.sort((a, b) => b.amount - a.amount).slice(0, PER_CHECK);
}

/** ما بلغ الحد يظهر وحده، والباقي (ومنه ما زاد عن العدد) سطر واحد إن بلغ مجموعه الحد. */
function squash(c, list, small) {
  const sorted = [...list].sort((a, b) => b.amount - a.amount);
  const big = sorted.filter((f) => f.amount >= c.floor).slice(0, PER_CHECK);
  const rest = sorted.filter((f) => !big.includes(f) && f.kind === small.kind);
  const total = sum(rest, (f) => f.amount);
  if (rest.length < 2 || total < c.floor || held(c.known, small.key, c.now)) return big;
  return [...big, {
    key: small.key, check: small.check, group: small.group, kind: small.kind, amount: total, at: latest(rest.map((f) => f.at)),
    title: small.title(rest.length), text: small.text,
    lines: rest.slice(0, 10).map((f) => ({ label: f.product_id ? c.product.get(f.product_id)?.name || f.title : f.title, value: f.amount, product_id: f.fix?.type === 'price' ? f.product_id : null, fix: f.fix?.type === 'price' ? f.fix : null })),
    fix: null,
  }];
}

// ---------- النقد والناس ----------

/** نقص الدرج الصافي (النقص ناقص الزيادة) لكل درج. */
function shortages(c) {
  const by = new Map();
  for (const s of c.d.sessions) {
    if (!s.closed_at || s.closed_at < c.from || !Number.isSafeInteger(s.difference)) continue;
    const id = drawerOf(s) || 'shop';
    if (s.closed_at <= (c.known[`short:${id}`] || '')) continue;
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(s);
  }
  const out = [];
  for (const [id, list] of by) {
    const short = list.filter((s) => s.difference < 0);
    const net = -sum(list, (s) => s.difference);
    // نقص مرة واحدة قد يكون خطأ عدّ: يُذكر وحده فقط إن كان كبيرًا
    if (net < c.floor || (short.length < 2 && net < c.floor * 4)) continue;
    out.push({ id, net, short, all: list });
  }
  return out;
}

function shortageFinding(c, x) {
  const person = x.id !== 'shop' && x.id !== OWNER_DRAWER ? staffName(c.d.staff, x.id) : null;
  const hints = [];
  const days = x.short.map((s) => new Date(s.closed_at).getDay());
  const top = WEEKDAYS.map((_, d) => days.filter((v) => v === d).length);
  const best = top.indexOf(Math.max(...top));
  if (x.short.length >= 4 && top[best] * 10 >= x.short.length * 6) hints.push(`${top[best]} من ${x.short.length} يوم ${WEEKDAYS[best]}.`);
  if (!person && c.d.staff?.enabled) {
    // درج مشترك: هل أغلب النقص في ورديات أغلقها شخص واحد، وهو لا يغلق أغلبها؟
    const n = (list, by) => list.filter((s) => (s.closed_by || null) === by).length;
    const who = [...new Set(x.short.map((s) => s.closed_by || null))].find((by) => by && x.short.length >= 4 && n(x.short, by) * 4 >= x.short.length * 3 && n(x.all, by) * 2 <= x.all.length);
    if (who) hints.push(`أغلبها في ورديات أغلقها «${staffName(c.d.staff, who)}»، وهذا لا يعني أنه السبب.`);
  }
  return {
    key: `short:${x.id}`, check: 'short', group: 'cash', kind: 'lost', amount: x.net, at: latest(x.short.map((s) => s.closed_at)),
    title: person ? `درج «${person}» ينقص` : 'الدرج ينقص عن المفروض',
    text: `المعدود أقل من المسجّل ${times(x.short.length)} من ${count(x.all.length, 'إغلاق واحد', 'إغلاقين', 'إغلاقات', 'إغلاقًا')}، بعد طرح ما زاد. ${hints.join(' ')}`.trim(),
    lines: [...x.short].sort((a, b) => a.difference - b.difference).slice(0, 3).map((s) => ({ label: `إغلاق ${dayText(s.closed_at)}`, value: -s.difference })),
    fix: { type: 'go', label: 'افتح الصندوق', path: '/cash' },
  };
}

const dayText = (iso) => localDay(new Date(iso)).split('-').reverse().slice(0, 2).join('/');

/** أعلى بكثير من غيره؟ نسبة ما فعله إلى مبيعاته مقابل نسبة الباقين معًا. */
function above(mine, my, rest, others, factor) {
  if (my < MIN_SALES || others < MIN_SALES || !(mine > 0)) return false;
  return rest > 0 ? mine * others >= factor * rest * my : mine * 10 >= my;
}

/** كل موظف مقابل غيره: إلغاء فواتير، حذف من السلة، فتح درج بلا بيع، خصومات، ونقص درجه. */
function checkPeople(c) {
  const short = shortages(c);
  const out = [];
  const staff = c.d.staff;
  const used = new Set();
  if (staff?.enabled) {
    const by = new Map();
    const of = (id) => { const k = id || null; if (!by.has(k)) by.set(k, { sales: 0, total: 0, disc: 0, voids: 0, voidValue: 0, carts: 0, cartValue: 0, opens: 0, at: '' }); return by.get(k); };
    const since = (id) => c.known[`staff:${id}`] || '';
    for (const i of c.d.invoices) {
      if (!live(i) || i.type !== 'sale' || i.created_at <= since(i.created_by)) continue;
      const p = of(i.created_by);
      p.sales += 1; p.total += i.total;
      // كوبون أو بطاقة: قرار المحل لا البائع
      if (!i.notes?.coupon) { p.disc += (i.discount || 0) + sum(c.linesOf(i.id), (l) => l.discount || 0); }
    }
    for (const a of c.d.audit) {
      if (a.created_at < c.from || a.created_at <= since(a.user_id)) continue;
      const p = of(a.user_id);
      if (a.action === 'invoice_void') { p.voids += 1; p.voidValue += a.data?.total || 0; } else if (a.action === 'cart_removed') { p.carts += 1; p.cartValue += a.data?.value || 0; } else if (a.action === 'drawer_open') p.opens += 1;
      else continue;
      if (a.created_at > p.at) p.at = a.created_at;
    }
    const all = [...by.values()];
    const total = (k) => sum(all, (p) => p[k]);
    for (const [id, p] of by) {
      if (!id) continue; // صاحب المحل لا يُراجَع، ويدخل في متوسط الباقين
      const others = total('sales') - p.sales;
      const rest = (k) => total(k) - p[k];
      const signs = [];
      const s = short.find((x) => x.id === id);
      const add = (key, min, text, value, kind) => {
        if (p[key] < min || !above(p[key], p.sales, rest(key), others, 2.5)) return;
        signs.push({ label: text, value: value || null, kind, strong: above(p[key], p.sales, rest(key), others, 4) && value >= c.floor * 2 });
      };
      add('voids', 3, `ألغى ${invoicesCount(p.voids)}`, p.voidValue, 'delete');
      add('carts', 5, `حذف من السلة قبل الدفع ${times(p.carts)}`, p.cartValue, 'cart');
      add('opens', 5, `فتح الدرج بلا بيع ${times(p.opens)}`, 0, 'cash');
      const restTotal = rest('total');
      const extra = restTotal > 0 ? Math.round(p.disc - (rest('disc') * p.total) / restTotal) : 0;
      const disc = extra >= c.floor && above(p.disc, p.total, rest('disc'), restTotal, 2) && p.sales >= MIN_SALES && others >= MIN_SALES;
      if (disc) signs.push({ label: 'خصوماته أعلى من غيره بـ', value: extra, kind: null, strong: false });
      if (s) signs.push({ label: `نقص درجه ${times(s.short.length)}`, value: s.net, kind: 'cash', strong: false });
      const name = staffName(staff, id);
      if (signs.length >= 2 || signs.some((x) => x.strong)) {
        if (s) used.add(s);
        out.push({
          key: `staff:${id}`, check: 'staff', group: 'cash', kind: s ? 'lost' : 'check', amount: s ? s.net : 0, weight: s ? s.net : sum(signs, (x) => x.value || 0),
          at: latest([p.at, ...(s ? s.short.map((x) => x.closed_at) : [])]), user_id: id,
          title: signs.length >= 2 ? `«${name}»: أكثر من شيء يحتاج مراجعة` : `«${name}»: شيء يحتاج مراجعة`,
          text: 'هذه الأرقام أعلى بكثير من غيره بعد حساب عدد مبيعاته. قد يكون لكل منها سبب: راجعها معه قبل أي حكم.',
          lines: signs.map(({ label, value }) => ({ label, value })),
          fix: { type: 'go', label: 'افتح سجل الحركات', path: `/trail?kind=${signs.find((x) => x.kind).kind}` },
        });
      } else if (disc) {
        out.push({
          key: `staff:${id}`, check: 'discount', group: 'profit', kind: 'check', amount: extra, at: c.to, user_id: id,
          title: `خصومات «${name}» أعلى من غيره`, text: `أعطى خصومات بـ ${c.m(p.disc)}. لو كانت بنسبة غيره لنقصت بهذا المبلغ.`,
          lines: [{ label: 'خصوماته', value: p.disc }, { label: 'مبيعاته', value: p.total }], fix: { type: 'go', label: 'راجع الصلاحيات', path: '/settings/staff' },
        });
      }
    }
  }
  return [...out, ...short.filter((x) => !used.has(x)).map((x) => shortageFinding(c, x))];
}

function checkTransfers(c) {
  const rows = c.d.transfers.filter((r) => r.at >= c.from);
  const out = [];
  const make = (key, list, amount, more) => {
    if (list.length && amount >= c.floor) out.push({ key, group: 'cash', amount, at: latest(list.map((r) => r.stateAt || r.at)), lines: list.slice(0, 5).map((r) => ({ label: r.label, value: r.amount, invoice_id: r.invoice_id })), ...more });
  };
  const after = (key) => (r) => (r.stateAt || r.at) > (c.known[key] || '');
  const missing = rows.filter((r) => r.state === 'missing').filter(after('transfer:missing'));
  make('transfer:missing', missing, sum(missing, (r) => r.amount), {
    check: 'missing', kind: 'lost', title: `${count(missing.length, 'تحويل', 'تحويلان', 'تحويلات', 'تحويلًا')} لم تصل حسابك`.replace('تحويل لم تصل', 'تحويل لم يصل').replace('تحويلان لم تصل', 'تحويلان لم يصلا'),
    text: 'خرجت البضاعة وبقي ثمنها. اطلبه من الزبون قبل أن يطول الوقت.', fix: { type: 'go', label: 'افتح التحويلات', path: '/transfers?state=missing' },
  });
  // إشعار واحد دُفعت به فاتورتان: الأول صحيح، وما بعده لم يُدفع
  const seen = new Set(), twice = [];
  for (const r of [...rows].sort((a, b) => (a.at < b.at ? -1 : 1))) {
    if (r.dup.some((id) => seen.has(id))) twice.push(r);
    seen.add(r.id);
  }
  const dup = twice.filter(after('transfer:dup'));
  make('transfer:dup', dup, sum(dup, (r) => r.amount), {
    check: 'dup', kind: 'check', title: 'إشعار تحويل استُعمل أكثر من مرة', text: `الإشعار نفسه دُفعت به ${invoicesCount(dup.length + 1).replace('فاتورتين', 'فاتورتان')}. تأكد أن كل واحدة وصل ثمنها.`,
    fix: { type: 'go', label: 'افتح التحويلات', path: '/transfers?state=dup' },
  });
  // من يتابع وصول تحويلاته ونسي بعضها. من لا يتابعها أصلًا: يُذكر في «ما لم أفحصه»
  const wait = rows.some((r) => r.state) ? rows.filter((r) => !r.state && c.now - Date.parse(r.at) > 3 * DAY && !twice.includes(r)).filter(after('transfer:wait')) : [];
  make('transfer:wait', wait, sum(wait, (r) => r.amount), {
    check: 'wait', kind: 'check', title: 'تحويلات لم تتأكد من وصولها', text: `مضى عليها أكثر من ثلاثة أيام ولم تُؤكَّد: ${count(wait.length, 'تحويل واحد', 'تحويلان', 'تحويلات', 'تحويلًا')}.`,
    fix: { type: 'go', label: 'طابقها مع كشف الحساب', path: '/transfers/match' },
  });
  return out;
}

// ---------- البضاعة ----------

const moveCost = (c, m) => fineCost(m.unit_cost, m.cost_milli) || (() => { const p = c.product.get(m.product_id); return p ? fineCost(p.cost_price, p.cost_milli) : 0; })();

/** فرق الجرد: المعدود أقل من المسجّل، بعد طرح ما زاد. */
function checkCount(c) {
  const key = 'count';
  const by = new Map();
  for (const m of c.d.movements) {
    if (m.type !== 'adjustment' || m.ref_type !== 'stock_count' || m.note === REVALUE_NOTE || m.created_at <= (c.known[key] || '')) continue;
    const g = by.get(m.product_id) || { qty: 0, value: 0, at: '' };
    g.qty -= m.qty;
    g.value -= Math.sign(m.qty) * costValue(Math.abs(m.qty), moveCost(c, m));
    if (m.created_at > g.at) g.at = m.created_at;
    by.set(m.product_id, g);
  }
  const net = sum([...by.values()], (g) => g.value);
  const short = [...by].filter(([, g]) => g.value > 0).sort((a, b) => b[1].value - a[1].value);
  if (net < c.floor || !short.length) return [];
  const gone = sum(short, ([, g]) => g.value);
  return [{
    key, check: 'count', group: 'goods', kind: 'lost', amount: net, at: latest(short.map(([, g]) => g.at)),
    title: `الجرد أظهر نقصًا في ${itemsCount(short.length)}`.replace('صنفان', 'صنفين'),
    text: `المعدود أقل من المسجّل.${gone > net ? ` نقص ${c.m(gone)} وزاد ${c.m(gone - net)}، والباقي هو الفرق.` : ''} أسبابه المعتادة: بيع بلا فاتورة، شراء سُجّل ولم يصل، أو أخذ من الرف.`,
    lines: short.slice(0, 5).map(([id, g]) => ({ label: c.product.get(id)?.name || 'صنف محذوف', sub: `ناقص ${formatQty(g.qty)}`, value: g.value })),
    fix: { type: 'go', label: 'عُدّ هذه الأصناف من جديد', path: '/inventory/count' },
  }];
}

function checkDamage(c) {
  const key = 'damage';
  const by = new Map();
  for (const m of c.d.movements) {
    if (m.type !== 'damage' || m.created_at <= (c.known[key] || '')) continue;
    const g = by.get(m.product_id) || { qty: 0, value: 0, at: '' };
    g.qty += Math.abs(m.qty); g.value += costValue(Math.abs(m.qty), moveCost(c, m));
    if (m.created_at > g.at) g.at = m.created_at;
    by.set(m.product_id, g);
  }
  const list = [...by].filter(([, g]) => g.value > 0).sort((a, b) => b[1].value - a[1].value);
  const amount = sum(list, ([, g]) => g.value);
  // سجّله صاحبه ويعرفه: يُذكر حين يصير كبيرًا أمام المبيعات (نصف بالمئة)
  if (amount < c.floor * 3 || amount * 200 < c.net) return [];
  return [{
    key, check: 'damage', group: 'goods', kind: 'lost', amount, at: latest(list.map(([, g]) => g.at)),
    title: `تالف كثير من ${itemsCount(list.length)}`.replace('صنفان', 'صنفين'), text: 'اشترِ من هذه الأصناف كمية أقل في كل مرة، أو اسأل التاجر إن كان يستردّ التالف.',
    lines: list.slice(0, 5).map(([id, g]) => ({ label: c.product.get(id)?.name || 'صنف محذوف', sub: formatQty(g.qty), value: g.value })),
    fix: { type: 'go', label: 'ماذا أرجّع للتاجر؟', path: '/inventory/goodsback' },
  }];
}

/** ما انتهت صلاحيته، وما لن يُباع قبل أن تنتهي بسرعة بيعه الحالية. */
function checkExpiry(c) {
  const gone = [], soon = [];
  for (const r of c.d.expiries) {
    const cost = fineCost(r.p.avgCost ?? r.p.cost_price, r.p.avgFine ?? r.p.cost_milli) || fineCost(r.p.cost_price, r.p.cost_milli);
    if (!(r.qty > 0) || !cost) continue;
    if (r.days < 0) { gone.push({ r, qty: r.qty, value: costValue(r.qty, cost) }); continue; }
    if (r.days > 30) continue;
    const will = Math.round((Math.max(0, c.d.sold.get(r.p.id) || 0) * r.days) / VELOCITY_DAYS);
    if (r.qty > will) soon.push({ r, qty: r.qty - will, value: costValue(r.qty - will, cost) });
  }
  const make = (key, list, more) => {
    const amount = sum(list, (x) => x.value);
    if (amount < c.floor || held(c.known, key, c.now)) return [];
    const top = [...list].sort((a, b) => b.value - a.value);
    for (const x of list) c.datedIds.add(x.r.p.id);
    return [{ key, check: key, amount, at: c.to, lines: top.slice(0, 5).map((x) => ({ label: x.r.p.name, sub: `${formatQty(x.qty)} · ${x.r.date.split('-').reverse().join('/')}`, value: x.value })), ...more }];
  };
  return [
    ...make('expired', gone, { group: 'goods', kind: 'lost', title: 'بضاعة انتهت صلاحيتها وما زالت في المخزون', text: 'أخرجها من الرف، واسأل التاجر إن كان يستبدلها، ثم سجّلها تالفًا.', fix: { type: 'go', label: 'افتح المخزون', path: '/inventory' } }),
    ...make('expiring', soon, { group: 'stuck', kind: 'stuck', title: 'بضاعة لن تُباع قبل أن تنتهي صلاحيتها', text: 'بسرعة بيعها الحالية يبقى منها هذا القدر. عرض صغير الآن أرخص من رميها.', fix: { type: 'go', label: 'اعمل عليها عرضًا', path: '/offers' } }),
  ];
}

// ---------- المحبوس ----------

function checkDebts(c) {
  const key = 'debts';
  const old = c.d.debts.map((r) => ({ r, value: (r.buckets[2] || 0) + (r.buckets[3] || 0) })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  const amount = sum(old, (x) => x.value);
  if (amount < c.floor || held(c.known, key, c.now)) return [];
  const still = old.filter((x) => x.r.buckets[0] > 0);
  return [{
    key, check: 'debts', group: 'stuck', kind: 'stuck', amount, at: c.to,
    title: `ديون عمرها أكثر من شهرين على ${count(old.length, 'زبون واحد', 'زبونين', 'زبائن', 'زبونًا')}`,
    text: still.length ? `${count(still.length, 'واحد منهم ما زال يأخذ', 'اثنان منهم ما زالا يأخذان', 'منهم ما زالوا يأخذون', 'منهم ما زالوا يأخذون')} بالدين ولم يسدّد القديم. ابدأ بهم.` : 'كلما طال الدين صعب تحصيله. ابدأ بالأكبر.',
    lines: old.slice(0, 5).map((x) => ({ label: x.r.name, who: 'customer', sub: `أقدمه منذ ${daysCount(x.r.oldestDays)}${x.r.buckets[0] > 0 ? ' · ما زال يأخذ' : ''}`, value: x.value })),
    fix: { type: 'go', label: 'ذكّرهم بالواتساب', path: '/customers/remind' },
  }];
}

function checkDead(c) {
  const key = 'dead';
  const list = deadStock(c.d.products, { now: c.now }).filter((x) => x.value > 0 && !c.datedIds.has(x.p.id));
  const amount = sum(list, (x) => x.value);
  if (amount < c.floor * 3 || held(c.known, key, c.now)) return [];
  const again = new Set(c.d.invoices.filter((i) => live(i) && i.type === 'purchase' && i.created_at >= new Date(c.now - 60 * DAY).toISOString()).flatMap((i) => c.linesOf(i.id).map((l) => l.product_id)));
  const more = list.filter((x) => again.has(x.p.id));
  return [{
    key, check: 'dead', group: 'stuck', kind: 'stuck', amount, at: c.to,
    title: `${itemsCount(list.length)} لم يُبع منها شيء منذ شهرين`,
    text: more.length ? `واشتريت من ${itemsCount(more.length).replace('صنفان', 'صنفين')} منها مرة أخرى في هذه المدة. أوقف شراءها، وبِع الموجود بعرض.` : 'أرجِع ما يقبله التاجر، وبِع الباقي بعرض: النقد في يدك أنفع.',
    lines: list.slice(0, 5).map((x) => ({ label: x.p.name, sub: `عندك ${formatQty(x.p.qty)} · واقف منذ ${daysCount(x.days)}`, value: x.value })),
    fix: { type: 'go', label: 'ماذا أرجّع للتاجر؟', path: '/inventory/goodsback' },
  }];
}

// ---------- أخطاء التسجيل ----------

/** فاتورة شراء دخلت مرتين: التاجر والأصناف والكميات والأسعار نفسها خلال يوم. طلب ثابت يتكرر (خبز، حليب) ليس تكرارًا. */
function checkDupPurchase(c) {
  const by = new Map();
  for (const i of c.d.invoices) {
    if (!live(i) || i.type !== 'purchase') continue;
    const lines = c.linesOf(i.id);
    if (!lines.length) continue;
    const sig = `${i.supplier_id || ''}|${i.total}|${lines.map((l) => `${l.product_id || l.name}:${l.qty}:${l.unit_cost}`).sort().join(',')}`;
    if (!by.has(sig)) by.set(sig, []);
    by.get(sig).push(i);
  }
  const out = [];
  for (const list of by.values()) {
    if (list.length !== 2) continue;
    const [a, b] = list.sort(byDate);
    const key = `dupbuy:${b.id}`;
    if (Date.parse(b.created_at) - Date.parse(a.created_at) > DAY || b.total < c.floor || c.known[key]) continue;
    const who = b.supplier_id ? c.d.suppliers.get(b.supplier_id) : null;
    out.push({
      key, check: 'dupbuy', group: 'entry', kind: 'check', amount: b.total, at: b.created_at,
      title: `فاتورة شراء قد تكون مسجّلة مرتين`, text: `الفاتورتان ${a.number} و${b.number}${who ? ` من «${who}»` : ''} بالأصناف والكميات والمبلغ نفسه خلال يوم. إن كانت مكررة فألغِ الثانية: مخزونك ودين التاجر أكبر من الحقيقة.`,
      lines: [{ label: `الفاتورة ${a.number}`, value: a.total, invoice_id: a.id }, { label: `الفاتورة ${b.number}`, value: b.total, invoice_id: b.id }],
      fix: { type: 'invoice', id: b.id, label: 'افتح الفاتورة الثانية' },
    });
  }
  return out;
}

/** مصروف سُجّل مرتين في اليوم نفسه: البند والمبلغ وصاحبه نفسهم. */
function checkDupExpense(c) {
  const by = new Map();
  for (const e of c.d.expenses) {
    if (e.deleted || e.amount < c.floor) continue;
    const sig = `${e.category}|${e.amount}|${e.employee_id || ''}|${e.period || ''}|${localDay(new Date(e.spent_at))}`;
    if (!by.has(sig)) by.set(sig, []);
    by.get(sig).push(e);
  }
  const out = [];
  for (const list of by.values()) {
    if (list.length < 2) continue;
    const e = [...list].sort((a, b) => ((a.created_at || a.spent_at) < (b.created_at || b.spent_at) ? -1 : 1))[list.length - 1];
    const key = `dupexp:${e.id}`;
    if (c.known[key]) continue;
    out.push({
      key, check: 'dupexp', group: 'entry', kind: 'check', amount: e.amount * (list.length - 1), at: e.spent_at,
      title: `مصروف «${categoryName(e.category)}» قد يكون مسجّلًا مرتين`, text: `${c.m(e.amount)} سُجّلت ${times(list.length)} في يوم ${dayText(e.spent_at)}. إن كانت مكررة فاحذف واحدة: ربحك يظهر أقل من الحقيقة.`,
      lines: [], fix: { type: 'go', label: 'افتح المصاريف', path: '/expenses' },
    });
  }
  return out;
}

function checkNegative(c) {
  const key = 'negative';
  const list = c.d.products.filter((p) => !p.deleted && p.tracked !== false && p.qty < 0).sort((a, b) => a.qty - b.qty);
  if (list.length < 3 || held(c.known, key, c.now)) return [];
  return [{
    key, check: 'negative', group: 'entry', kind: 'info', amount: 0, at: c.to, title: `${itemsCount(list.length)} كميتها أقل من صفر`,
    text: 'بيعت ولم يُسجَّل شراؤها، أو سُجّلت بوحدة أخرى (كرتونة بدل حبة). ما دامت هكذا فمخزونك وربحك غير دقيقين.',
    lines: list.slice(0, 5).map((p) => ({ label: p.name, sub: formatQty(p.qty) })), fix: { type: 'go', label: 'صحّحها بالجرد', path: '/inventory/count' },
  }];
}

// ---------- ما لم يُفحص ----------

/** ما لم يستطع المدقق فحصه لأن بياناته غير مسجّلة. الصمت عنه يجعل «لا مشاكل» كذبًا. */
function coverage(c) {
  const out = [];
  const add = (key, title, sub, path) => out.push({ key, title, sub, path });
  const sales = c.d.invoices.filter((i) => live(i) && i.type === 'sale');
  if (!sales.length) return out;
  if (c.uncosted > 0 && c.uncosted * 100 >= c.net) add('costs', `مبيعات بـ ${c.m(c.uncosted)} بلا تكلفة`, 'لا أعرف إن ربحت منها أو خسرت. حدّد تكلفتها مرة واحدة', '/reports/costs');
  if (!c.d.sessions.some((s) => s.closed_at && s.closed_at >= c.from)) add('cash', 'لم يُغلق الصندوق ولا مرة', 'بلا عدّ النقد لا أعرف إن نقص شيء. أغلقه آخر كل يوم', '/cash');
  if (!c.d.movements.some((m) => m.ref_type === 'stock_count')) add('count', 'لا جرد في هذه المدة', 'لا أعرف إن اختفت بضاعة. ابدأ بعشرة أصناف غالية', '/inventory/count');
  if (!c.d.invoices.some((i) => live(i) && i.type === 'purchase')) add('buy', 'لا مشتريات مسجّلة', 'لا أستطيع أن أنتبه لارتفاع التكلفة ولا أن أقارن التجار', '/inventory/purchase');
  if (!c.d.staff?.enabled) add('staff', 'البيع كله باسم واحد', 'إن كان معك من يبيع فأعطه رمزًا، ليُعرف من فعل ماذا', '/settings/staff');
  if (c.d.transfers.some((r) => r.at >= c.from) && !c.d.transfers.some((r) => r.at >= c.from && r.state)) add('transfers', 'لا أعرف أي التحويلات وصل', 'طابقها مع كشف حسابك مرة كل أسبوع', '/transfers/match');
  return out;
}

// ---------- الفحص كله ----------

const CHECKS = [checkBelow, checkRise, checkSupplier, checkPeople, checkTransfers, checkCount, checkDamage, checkExpiry, checkDebts, checkDead, checkOdd, checkDupPurchase, checkDupExpense, checkNegative];
/** كل ما يفحصه، بأسمائه في finding.check. */
export const CHECK_IDS = Object.freeze(['below', 'rise', 'supplier', 'discount', 'short', 'staff', 'missing', 'dup', 'wait', 'count', 'damage', 'expired', 'expiring', 'debts', 'dead', 'odd', 'dupbuy', 'dupexp', 'negative']);

/**
 * d: { from, to, invoices, lines, products (مع المخزون: productsWithStock), prices (سجل الأسعار كله), sessions, movements (جرد وتالف المدة),
 *      audit, expenses, transfers (rows)، debts (rows من agingReport)، expiries، sold: Map، suppliers: Map(id ← اسم)، staff, book }
 * known: { مفتاح: متى قال صاحبه «أعرفها» }.
 * يرجع { findings (الأكبر أولًا), totals: { lost, check, stuck }, coverage, floor, scanned }.
 */
export function runAudit(d, { now = Date.now(), currency = 'ILS', known = {} } = {}) {
  const linesBy = new Map();
  for (const l of d.lines) { if (!linesBy.has(l.invoice_id)) linesBy.set(l.invoice_id, []); linesBy.get(l.invoice_id).push(l); }
  for (const list of linesBy.values()) list.sort((a, b) => (a.position || 0) - (b.position || 0));
  const histBy = new Map();
  for (const h of [...d.prices].sort(byDate)) { if (!histBy.has(h.product_id)) histBy.set(h.product_id, []); histBy.get(h.product_id).push(h); }
  const invById = new Map(d.invoices.map((i) => [i.id, i]));
  const sales = d.invoices.filter((i) => live(i) && (i.type === 'sale' || i.type === 'sale_return'));
  const linesOf = (id) => linesBy.get(id) || [];
  const saleLines = [], linesByProduct = new Map();
  for (const inv of sales) {
    const lines = linesOf(inv.id), nets = lineNets(inv, lines);
    lines.forEach((l, i) => {
      const x = { inv, l, net: nets[i], sign: inv.type === 'sale' ? 1 : -1 };
      saleLines.push(x);
      if (!l.product_id) return;
      if (!linesByProduct.has(l.product_id)) linesByProduct.set(l.product_id, []);
      linesByProduct.get(l.product_id).push(x);
    });
  }
  const signed = (f) => sum(sales, (i) => (i.type === 'sale' ? 1 : -1) * f(i));
  const net = signed((i) => i.total);
  const bare = missingCosts({ invoices: sales, lines: d.lines, products: d.products, book: d.book }).byInvoice;
  const c = {
    d, now, cur: currency, known, from: d.from, to: d.to, net, floor: auditFloor(net, currency), m: (v) => formatMoney(v, currency),
    linesOf, invoiceOf: (l) => invById.get(l.invoice_id), saleLines, linesByProduct, product: new Map(d.products.map((p) => [p.id, p])), changes: (id) => histBy.get(id) || [],
    odd: oddLines(saleLines), uncosted: signed((i) => bare.get(i.id)?.unknown || 0), belowIds: new Set(), riseIds: new Set(), datedIds: new Set(),
  };
  const findings = CHECKS.flatMap((f) => f(c)).sort((a, b) => score(b) - score(a) || b.amount - a.amount);
  return {
    findings, totals: auditTotals(findings), coverage: coverage(c), floor: c.floor, net, from: d.from, to: d.to, at: new Date(now).toISOString(),
    scanned: { invoices: d.invoices.filter(live).length, products: linesByProduct.size, days: Math.max(1, Math.round((Date.parse(d.to) - Math.max(Date.parse(d.from), firstDay(d))) / DAY)) },
  };
}
const firstDay = (d) => (d.invoices.length ? d.invoices.reduce((a, i) => Math.min(a, Date.parse(i.created_at)), Infinity) : Date.parse(d.from));
// المؤكد يسبق ما يحتاج مراجعة، وهذا يسبق المحبوس (مالك ما زال لك) — لكن الكبير جدًا يتقدم في كل حال
const WEIGHT = { lost: 1, check: 0.6, stuck: 0.15, info: 0 };
const score = (f) => (f.weight ?? f.amount) * WEIGHT[f.kind];

/** مجموع كل نوع وحده. ما لا يُجمع (counted: false) محسوب في نتيجة أخرى. */
export function auditTotals(findings) {
  const of = (k) => sum(findings.filter((f) => f.kind === k && f.counted !== false), (f) => f.amount);
  return { lost: of('lost'), check: of('check'), stuck: of('stuck') };
}

/** نتائج أحد الأقسام الخمسة بترتيبها. */
export const findingsOf = (findings, group) => findings.filter((f) => f.group === group);

/** ما يستحق أن يُقال اليوم: خسارة أو مراجعة ظهرت بعد آخر مرة فتح فيها المدقق، أو كبرت كثيرًا. seen: { مفتاح: مبلغ }. */
export function urgentFindings(report, seen = {}) {
  return report.findings.filter((f) => {
    if (f.kind !== 'lost' && f.kind !== 'check') return false;
    const worth = f.weight ?? f.amount;
    if (worth < report.floor * 2) return false;
    return !(f.key in seen) || worth >= (seen[f.key] || 0) * 1.5 + report.floor;
  });
}
export const seenOf = (report) => Object.fromEntries(report.findings.map((f) => [f.key, f.weight ?? f.amount]));

/** known بعد «تمام، أعرفها» (at = null: تراجع). الأقدم يخرج إن زاد العدد. */
export function withKnown(known, key, at) {
  const { [key]: _, ...rest } = known || {};
  const list = Object.entries(rest);
  if (at) list.push([key, at]);
  return Object.fromEntries(list.sort((a, b) => (a[1] < b[1] ? -1 : 1)).slice(-KNOWN_MAX));
}
/** fixes بعد تصحيح سعر من المدقق: { p, name, at, from, to }. تصحيحان للصنف نفسه: يبقى أول سعر وآخر سعر. */
export function withFix(fixes, fix) {
  const list = Array.isArray(fixes) ? fixes : [];
  const was = list.find((x) => x.p === fix.p);
  return [...list.filter((x) => x.p !== fix.p), was ? { ...fix, from: was.from, at: was.at } : fix].slice(-FIXES_MAX);
}

/**
 * ما كسبه المحل من تصحيح أسعار المدقق: فرق السعر الفعلي عن القديم × ما بيع بعد التصحيح. لا تقدير: ما بيع فعلًا فقط.
 * rows: [{ l: سطر، inv: فاتورته }] لأصناف fixes. drop: نزل بيعه 30% فأكثر بعد الرفع (أسبوعان على الأقل قبله وبعده).
 */
export function fixGains(fixes, rows, { now = Date.now() } = {}) {
  const items = [];
  for (const f of fixes || []) {
    const at = Date.parse(f.at);
    let gain = 0, before = 0, after = 0;
    for (const { l, inv } of rows) {
      if (l.product_id !== f.p || !live(inv) || (inv.type !== 'sale' && inv.type !== 'sale_return')) continue;
      const sign = inv.type === 'sale' ? 1 : -1, t = Date.parse(inv.created_at);
      const factor = l.unit_factor || 1000, qty = packToBase(l.qty, factor);
      if (t < at) { if (t >= at - 30 * DAY) before += sign * qty; continue; }
      after += sign * qty;
      const price = l.qty > 0 ? divRound((l.total ?? 0) * 1000, qty || 1) : 0;
      // رُفع مرة أخرى بعدها بيد صاحبه: ما فوق سعر المدقق ليس من المدقق
      gain += sign * Math.max(0, lineAmount(Math.min(price, f.to) - f.from, qty));
    }
    const days = (now - at) / DAY;
    const drop = days >= 14 && before > 0 ? Math.round(100 - (after / days / (before / 30)) * 100) : 0;
    items.push({ ...f, gain: Math.max(0, gain), sold: after, drop: drop >= 30 ? drop : 0 });
  }
  return { total: sum(items, (x) => x.gain), items: items.sort((a, b) => b.gain - a.gain) };
}

/** أقسام التصدير (PDF و Excel) كما في التقارير. */
export function auditSections(report, { currency = 'ILS' } = {}) {
  const m = (v) => formatMoney(v, currency);
  return [
    { title: 'الخلاصة', head: ['النوع', 'المبلغ'], rows: [['خسارة مؤكدة', m(report.totals.lost)], ['ربح فات أو يحتاج مراجعة', m(report.totals.check)], ['مال محبوس', m(report.totals.stuck)]] },
    ...AUDIT_GROUPS.map((g) => ({ title: g.name, head: ['النتيجة', 'المبلغ'], rows: findingsOf(report.findings, g.id).map((f) => [f.title, f.amount ? m(f.amount) : '—']) })).filter((s) => s.rows.length),
    ...(report.coverage.length ? [{ title: 'ما لم أستطع فحصه', head: ['الشيء', ''], rows: report.coverage.map((x) => [x.title, '']) }] : []),
  ];
}
