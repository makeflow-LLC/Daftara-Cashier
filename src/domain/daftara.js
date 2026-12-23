// النقل من تطبيق «دفترة» (دفتر الديون) — نقي: لا DOM ولا قاعدة بيانات.
// ملف النسخة الاحتياطية daftara-backup-….json فيه كل شيء: الزبائن والتجار وحركاتهم، والأصناف في الإعدادات،
// وقد يكون فيه أكثر من دفتر (books). هنا نتعرّف عليه مهما كان الزر الذي اختير منه، ونحوّله إلى ما يحفظه migrate-repo.js.
// المبالغ في دفترة كسور عشرية ولكل حركة عملتها، والعملات لا تُجمع معًا: نجمع كل عملة وحدها بجزء من عشرة آلاف
// (دقة دفترة نفسها)، ثم نحوّل غير عملة المحل بسعر صرف يراه صاحب المحل.
// وكل دين ودفعة ينتقلان بتاريخهما وأصنافهما وملاحظتهما (txs)، فكشف الحساب هنا هو كشف دفترة نفسه.
import { divRound } from './money.js';
import { CURRENCIES, RATE_SCALE, currency as currencyOf } from './currency.js';
import { normalizeArabic, normalizeBarcode } from './product.js';
import { cleanPhone, EXCEL_SOURCE, MIGRATE_SOURCE } from './migrate.js';
import { costFields } from './stock.js';
import { decodeText, looksLikeJson } from './files.js';
import { historyNote, isVoidEntry, isSwapVoid, cancelledIds, swapId, VOID_PREFIX } from './ledger.js';
import { derivedUuid } from '../core/ids.js';

export const DAFTARA_NOTE = 'رصيد من دفترة';
export const DAFTARA_SOURCE = 'daftara';

const SCALE = 10000;
/** عملة دفتر جديد في دفترة حين لا يختار صاحبه غيرها. */
const DAFTARA_DEFAULT = 'د.أ';
// أسماء حركات التجار في ملف Excel (دفتر محل، ودفتر ديون شخصية). غيرها نوع شراء كتبه صاحبه.
const SUPPLIER_TYPES = { 'بضاعة': 'purchase', 'دين عليّ': 'purchase', 'دفعة': 'payment', 'سداد': 'payment', 'مرتجع': 'return' };

const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isRow = (x) => !!x && typeof x === 'object' && !x.deleted;
const isBook = (d) => !!d && typeof d === 'object' && Array.isArray(d.customers) && Array.isArray(d.transactions);

/**
 * ملف من دفترة؟ يرجع null لأي ملف آخر (Excel مثلًا)، أو { kind: 'backup', data }، أو { kind: 'locked', data }
 * للنسخة المشفّرة بكلمة مرور. ملف دفترة مبتور (لم يكتمل تنزيله) يرمي خطأ بالعربية.
 */
export function detectDaftara(bytes) {
  // ملفات Excel والصور ثنائية: لا نفكّ إلا ما يبدأ بقوس
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (i < bytes.length && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10 || bytes[i] === 13)) i++;
  if (bytes[i] !== 0x7b) return null;
  const text = decodeText(bytes);
  let data;
  try { data = JSON.parse(text); } catch {
    if (looksLikeJson(text) && /"app"\s*:\s*"daftara/.test(text.slice(0, 400))) throw new Error('ملف دفترة ناقص أو تالف. احفظ نسخة جديدة من دفترة وأعد المحاولة');
    return null;
  }
  if (data && data.app === 'daftara-protected') return { kind: 'locked', data };
  // النسخ القديمة جدًا من دفترة بلا اسم التطبيق
  return data && (data.app === 'daftara' || data.app === undefined) && isBook(data) ? { kind: 'backup', data } : null;
}

const unb64 = (s) => Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));
/** يفتح «نسخة مشفّرة بالصور» بكلمة مرورها (PBKDF2 ثم AES-GCM كما تكتبها دفترة). يرمي خطأ بالعربية. */
export async function openLocked(file, password, subtle = globalThis.crypto?.subtle) {
  if (!subtle || file.version !== 1) throw new Error('لا نستطيع فتح النسخة المشفّرة هنا. احفظ من دفترة نسخة عادية: الإعدادات ← «احفظ نسخة احتياطية»');
  let data;
  try {
    const material = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: unb64(file.salt) }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    data = JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv) }, key, unb64(file.cipher))));
  } catch { throw new Error('كلمة المرور غير صحيحة، أو الملف تالف'); }
  if (!isBook(data)) throw new Error('ملف دفترة ناقص أو تالف');
  return data;
}

// ملف Excel الذي يصدّره دفترة (الإعدادات ← «تصدير إلى Excel»): ورقة للأسماء وورقة لكل الحركات. يُقرأ كالنسخة نفسها بدل أن
// تؤخذ ورقة الأسماء وحدها فيصير الحساب كله سطرًا واحدًا. وليس فيه الأصناف وأسعارها، ولا يفرّق بين زبونين بالاسم نفسه.
const DAY_MS = 86400000;
/** تاريخ Excel (أيام منذ 1899-12-30 بتوقيت الجهاز) ← ISO، أو '' إن لم يكن تاريخًا. */
function excelDate(v) {
  const n = Number(v);
  if (!(n > 20000 && n < 80000)) return '';
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round((n * DAY_MS) / 1000) * 1000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).toISOString();
}
/** أوراق ملف Excel من دفترة ← { kind: 'backup', data } كما لو كانت نسخته الاحتياطية، أو null لأي ملف آخر. */
export function detectDaftaraSheets(tables) {
  const open = (name, first, second) => {
    const t = tables.find((x) => String(x.name).trim() === name);
    const head = t ? t.rows[0].map((x) => String(x ?? '').trim()) : [];
    if (head[0] !== first || head[1] !== second) return null;
    const at = (label) => head.findIndex((x) => x === label || x.startsWith(`${label} (`));
    return { rows: t.rows.slice(1), head, get: (r, label) => { const i = at(label); return i < 0 ? '' : String(r[i] ?? '').trim(); } };
  };
  const names = open('الزبائن', 'الاسم', 'الهاتف'), moves = open('حركات الزبائن', 'التاريخ', 'الزبون');
  if (!names || !moves) return null;
  const sNames = open('التجار', 'التاجر', 'الهاتف'), sMoves = open('حركات التجار', 'التاريخ', 'التاجر');
  const symbol = (/\(([^)]+)\)$/.exec(names.head.find((x) => x.startsWith('الرصيد')) || '') || [])[1] || '';
  const people = (s, label) => {
    const out = new Map();
    for (const r of s.rows) {
      const name = line(s.get(r, label), 120), k = normalizeArabic(name);
      // زبون بعملتين له سطران
      if (name && !out.has(k)) out.set(k, { uid: `n:${k}`, name, phone: s.get(r, 'الهاتف'), note: s.get(r, 'ملاحظة') });
    }
    return [...out.values()];
  };
  const seen = new Map();
  const list = (s, label, fk, typeOf) => s.rows.filter((r) => s.get(r, label)).map((r) => {
    const t = { [fk]: `n:${normalizeArabic(line(s.get(r, label), 120))}`, amount: Number(s.get(r, 'المبلغ')) || 0, date: excelDate(s.get(r, 'التاريخ')),
      item: s.get(r, 'الصنف'), qty: s.get(r, 'الكمية'), note: s.get(r, 'ملاحظة'), invoice: s.get(r, 'رقم الفاتورة'), cur: s.get(r, 'العملة') || symbol, ...typeOf(s.get(r, 'النوع')) };
    // لا رقم للحركة في هذا الملف: يُشتق من محتواها، والمتطابقتان تمامًا تُعدّان
    const key = JSON.stringify(t), n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    return { ...t, uid: `x:${key}:${n}`, no: s.get(r, 'رقم الإيصال') };
  });
  return { kind: 'backup', data: {
    app: 'daftara', settings: symbol ? [{ key: 'currency', value: symbol }] : [],
    customers: people(names, 'الاسم'),
    transactions: list(moves, 'الزبون', 'customerUid', (k) => ({ type: k === 'دفعة' ? 'payment' : 'debt' })),
    suppliers: sNames ? people(sNames, 'التاجر') : [],
    supplierTx: sMoves ? list(sMoves, 'التاجر', 'supplierUid', (k) => (SUPPLIER_TYPES[k] ? { type: SUPPLIER_TYPES[k] } : { type: 'purchase', kind: k })) : [],
  } };
}

// ---------- القراءة ----------
const num4 = (v) => { const n = typeof v === 'number' ? v : Number(String(v ?? '').trim() || NaN); const r = Math.round(n * SCALE); return Number.isSafeInteger(r) ? r : 0; };

const plain = (v) => String(Math.round(v * 1000) / 1000);
/** ما كُتب في الحركة: كل صنف في سطر («بطاطا 78 × 5.5 = 429»)، ثم رقم الإيصال وطريقة الدفع والملاحظة في سطر. */
function detailOf(t) {
  const item = line(t.item, 4000), qty = line(t.qty, 40);
  let goods = [];
  if (qty) {
    // سعر الوحدة لا يُخزَّن في دفترة: يُعرض إن انقسم المبلغ على الكمية بلا باقٍ (كما تعرضه دفترة)
    const q = Number(normalizeBarcode(qty)), a = Number(t.amount), u = q > 0 && a > 0 ? Math.round((a / q) * 100) / 100 : 0;
    goods = [u && Math.abs(u * q - a) < 0.0001 ? `${item ? `${item} ` : ''}${qty} × ${plain(u)} = ${plain(a)}` : `${item ? `${item} ` : ''}×${qty}`];
  } else if (item) goods = item.split('، ').map((x) => x.trim()).filter(Boolean);
  const no = t.no || (t.rno > 0 ? `${t.type === 'payment' ? 'P' : 'D'}-${String(t.rno).padStart(4, '0')}` : '');
  const kind = line(t.kind, 40);
  const rest = [kind, t.invoice ? `فاتورة ${line(t.invoice, 40)}` : '', no ? `إيصال ${line(no, 20)}` : '', line(t.via, 40), line(t.note, 500)].filter(Boolean).join(' · ');
  return [...goods, rest].filter(Boolean);
}

/**
 * حسابات دفتر (زبائن أو تجار) برصيد كل عملة: { ref, name, phone, note, parts: Map(رمز العملة → مبلغ), txs }.
 * txs: [{ uid, date, cur, v: المبلغ بإشارته، type, lines: [نص] }] كل حركات الحساب.
 */
function accounts(rows, txs, { fk, fkUid, curOf, signOf }) {
  const byId = new Map(), byUid = new Map(), out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const name = isRow(r) ? line(r.name, 120) : '';
    if (!name) continue;
    const a = { ref: r.uid || `id:${r.id}`, name, phone: cleanPhone(r.phone), note: line(r.note, 200) || null, cur: line(r.cur, 8), parts: new Map(), txs: [] };
    if (r.id !== undefined) byId.set(r.id, a);
    if (r.uid) byUid.set(r.uid, a);
    out.push(a);
  }
  for (const t of Array.isArray(txs) ? txs : []) {
    if (!isRow(t)) continue;
    const a = byId.get(t[fk]) || byUid.get(t[fkUid]);
    if (!a) continue;
    const cur = curOf(t, a);
    const v = signOf(t.type) * num4(t.amount);
    if (!v) continue;
    a.parts.set(cur, (a.parts.get(cur) || 0) + v);
    a.txs.push({ uid: t.uid || `id:${t.id}`, date: [t.date, t.createdAt, t.updatedAt].find((d) => typeof d === 'string' && Number.isFinite(Date.parse(d))) || '', cur, v, type: t.type, lines: detailOf(t) });
  }
  for (const a of out) for (const [k, v] of a.parts) if (!v) a.parts.delete(k);
  return out;
}

const UNITS = { kg: 'kg', l: 'liter', m: 'meter' };
function itemsOf(raw) {
  let list;
  try { list = JSON.parse(raw || '[]'); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  const price = (v) => Math.max(0, num4(normalizeBarcode(String(v ?? '')).replace(/٫/g, '.')));
  for (const x of list) {
    const name = x && typeof x.n === 'string' ? line(x.n, 120) : '';
    const key = normalizeArabic(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const pk = Number(x.pk);
    out.push({ name, price: price(x.p), cost: price(x.c), unit: UNITS[x.un] || 'piece', pack: !x.un && Number.isInteger(pk) && pk > 1 && pk <= 100000 ? { count: pk, price: price(x.pp) } : null });
  }
  return out;
}

/**
 * دفاتر الملف: [{ name, personal, currency, customers, suppliers, items }]، أولها الذي كان مفتوحًا في دفترة.
 * currency رمز عملة الدفتر كما يكتبه دفترة («₪»)، أو '' إن لم يذكرها الملف (= عملة المحل).
 */
export function readDaftara(data) {
  const one = (d, meta) => {
    const settings = Object.fromEntries((Array.isArray(d.settings) ? d.settings : []).filter((s) => s && s.key).map((s) => [s.key, s.value]));
    const main = line(settings.currency, 8) || (Object.keys(settings).length ? DAFTARA_DEFAULT : '');
    return {
      name: line(meta?.name || settings.shopName, 60), personal: (meta?.kind || settings.ledgerKind) === 'personal', currency: main,
      customers: accounts(d.customers, d.transactions, { fk: 'customerId', fkUid: 'customerUid', curOf: (t, a) => line(t.cur, 8) || a.cur || main, signOf: (type) => (type === 'payment' ? -1 : 1) }),
      suppliers: accounts(d.suppliers, d.supplierTx, { fk: 'supplierId', fkUid: 'supplierUid', curOf: (t) => line(t.cur, 8) || main, signOf: (type) => (type === 'purchase' ? 1 : -1) }),
      items: itemsOf(settings.items),
    };
  };
  if (!isBook(data)) throw new Error('هذا ليس ملف نسخة من دفترة');
  return [one(data, data.book), ...(Array.isArray(data.books) ? data.books : []).filter((b) => b && isBook(b.data)).map((b) => one(b.data, b))];
}

// ---------- التحويل ----------
/** رمز العملة في دفترة («$») ← كودها («USD»)، أو null لعملة لا نعرفها. */
export function codeOfSymbol(symbol) {
  return Object.values(CURRENCIES).find((c) => c.symbol === symbol)?.code || null;
}

/**
 * ما سيُنقل من الدفاتر المختارة، بعملة المحل.
 * rates: { رمز العملة: سعرها بالمليون } لكل عملة غير عملة المحل.
 * اسم موجود في أكثر من دفتر يصير حسابًا واحدًا بمجموع أرصدته (الاسم هو ما يميّز الحساب في التطبيق).
 * يرجع { customers, suppliers: [{ ref, name, phone, note, balance, txs: [{ uid, at, amount, note }] }], items, foreign: [{ symbol, code, accounts, amount }], ready, stats }.
 * ready = false: عملة بلا سعر صرف، فالأرصدة ناقصة ولا يصح نقلها.
 */
export function daftaraMove(books, { base = 'ILS', rates = {} } = {}) {
  const minor = currencyOf(base).minor;
  const foreign = new Map();
  const isBase = (sym) => !sym || codeOfSymbol(sym) === base;
  let ready = true;
  const use = (sym) => { if (!foreign.has(sym)) foreign.set(sym, { symbol: sym, code: codeOfSymbol(sym), accounts: 0, amount: 0 }); return foreign.get(sym); };
  /** مبلغ دفترة ← أصغر وحدة من عملة المحل (places: خانات إضافية للتكلفة). */
  const toBase = (v, sym, places = minor) => {
    let rate = RATE_SCALE;
    if (!isBase(sym)) { rate = rates[sym]; if (!(Number.isSafeInteger(rate) && rate > 0)) { ready = false; return 0; } }
    return Number(divRound(BigInt(v) * BigInt(rate) * 10n ** BigInt(places), BigInt(SCALE) * BigInt(RATE_SCALE)));
  };

  /**
   * حركات حساب بعملة المحل من الأقدم. التقريب على المجموع الجاري لكل عملة لا على كل حركة، فمجموعها = الرصيد تمامًا.
   * حركتان في اللحظة نفسها تُفصلان بجزء من الألف من الثانية ليبقى ترتيبهما كما في الملف.
   */
  const moves = (txs) => {
    const run = new Map();
    const stamp = (iso) => Math.max(0, Date.parse(iso) || 0);
    let last = -1;
    const out = [];
    for (const t of txs.map((x) => ({ x, ms: stamp(x.date) })).sort((a, b) => a.ms - b.ms)) {
      const r = run.get(t.x.cur) || { raw: 0, done: 0 };
      r.raw += t.x.v;
      const total = toBase(r.raw, t.x.cur), amount = total - r.done;
      r.done = total;
      run.set(t.x.cur, r);
      if (!amount) continue;
      last = Math.max(t.ms, last + 1);
      const lines = isBase(t.x.cur) ? t.x.lines : [...t.x.lines, `${Math.abs(t.x.v) / SCALE} ${t.x.cur}`];
      out.push({ uid: t.x.uid, at: new Date(last).toISOString(), amount, note: historyNote(lines, { back: t.x.type === 'return' }) });
    }
    return out;
  };

  const merge = (kind) => {
    const by = new Map();
    for (const b of books) {
      for (const a of b[kind]) {
        const k = normalizeArabic(a.name);
        const m = by.get(k) || { ref: a.ref, name: a.name, phone: null, note: null, parts: new Map(), txs: [] };
        m.phone = m.phone || a.phone;
        m.note = m.note || a.note;
        for (const [cur, v] of a.parts) m.parts.set(cur, (m.parts.get(cur) || 0) + v);
        // الدفتران قد يتشابه رقم الحركة فيهما (نسخة قديمة بلا uid): رقم الحساب معه يميّزهما
        for (const t of a.txs) m.txs.push(t.uid.startsWith('id:') ? { ...t, uid: `${a.ref}:${t.uid}` } : t);
        by.set(k, m);
      }
    }
    return [...by.values()].map(({ parts, txs, ...m }) => {
      let balance = 0;
      const was = [];
      for (const [cur, v] of parts) {
        if (!v) continue;
        balance += toBase(v, cur);
        if (isBase(cur)) continue;
        const f = use(cur);
        f.accounts++; f.amount += v;
        was.push(`${v / SCALE} ${cur}`);
      }
      // بالعملة الأصلية في الملاحظة: يعرف صاحب المحل من أين جاء الرقم بعد التحويل
      const note = was.length ? [m.note, `في دفترة: ${was.join(' و')}`].filter(Boolean).join(' — ') : m.note;
      return { ...m, note, balance, txs: moves(txs) };
    });
  };
  const customers = merge('customers');
  const suppliers = merge('suppliers');

  const items = [];
  const names = new Set();
  for (const b of books) {
    for (const it of b.items) {
      const k = normalizeArabic(it.name);
      if (names.has(k)) continue;
      names.add(k);
      if (!isBase(b.currency) && (it.price || it.cost)) use(b.currency);
      items.push({
        name: it.name, barcode: null, code: null, sell_price: toBase(it.price, b.currency), ...costFields(toBase(it.cost, b.currency, minor + 3), 'cost_price'),
        qty: 0, qtyBlank: true, category: null, unit: it.unit, low_stock: null,
        pack: it.pack ? { name: 'كرتونة', factor: it.pack.count * 1000, sell_price: it.pack.price ? toBase(it.pack.price, b.currency) : null } : null,
      });
    }
  }
  const pos = (list) => list.reduce((s, p) => s + Math.max(0, p.balance), 0);
  const neg = (list) => list.reduce((s, p) => s + Math.max(0, -p.balance), 0);
  return {
    customers, suppliers, items, foreign: [...foreign.values()], ready,
    stats: { owed: pos(customers), credit: neg(customers), owe: pos(suppliers), supplierCredit: neg(suppliers) },
  };
}

// ---------- إدخال الحركات في حساب ----------
// رصيد أو حركات منقولة من برنامج آخر، لا حركة سجّلها صاحب المحل هنا
export const CARRIED = new Set(['opening', 'import']);
const total = (list) => list.reduce((s, x) => s + x.amount, 0);

/**
 * ماذا يُكتب في حساب ليصير كشفه كما في دفترة؟
 * partyId: معرّف الحساب، party: من daftaraMove، entries: كل قيوده الآن، type: نوع القيد المنقول، lockEnd: نهاية آخر سنة مقفلة أو null.
 * - معرّف كل حركة مشتق من محتواها: الملف نفسه مرة ثانية لا يكرر شيئًا، وحركة عُدّلت في دفترة تحل مكان نسختها القديمة.
 * - رصيد مجمل من نقل سابق (Excel مثلًا) يُستبدل بحركاته، ولا يبقى فوقها.
 * - حساب له بيع أو دفعة هنا: حركاته هنا تبقى. تُضاف إليه حركات دفترة الجديدة، أو تحل مكان رصيد مجمل يساويها. وإن اختلف
 *   المجموع لا نعرف أيهما الصحيح فلا نمسّه (state = 'kept').
 * - ما قبل السنة المقفلة لا يُكتب فيها: يدخل رصيدًا واحدًا بعدها.
 * يرجع { state: 'same' | 'change' | 'kept', add: [قيد], drop: [قيد يُستبدل], back: [قيد استُبدل من قبل ويعود] }.
 */
export function historyPlan(partyId, party, entries, { type = 'import', lockEnd = null, now = new Date().toISOString() } = {}) {
  const have = new Map(entries.map((e) => [e.id, e]));
  const gone = cancelledIds(entries);
  const live = (e) => !!e && !gone.has(e.id);
  const deleted = new Set(entries.filter((e) => isVoidEntry(e) && !isSwapVoid(e) && !gone.has(e.id)).map((e) => e.note.slice(VOID_PREFIX.length)));
  let want = party.txs.map((t) => ({ id: derivedUuid(`daftara:${partyId}:${t.uid}:${t.amount}:${t.at}:${t.note}`), type, amount: t.amount, note: t.note, created_at: t.at > now ? now : t.at }));
  if (lockEnd) {
    const closed = want.filter((x) => x.created_at < lockEnd && !have.has(x.id));
    const amount = total(closed);
    want = want.filter((x) => !closed.includes(x));
    if (amount) want.unshift({ id: derivedUuid(`daftara:${partyId}:closed:${lockEnd}:${amount}`), type: 'opening', amount, note: DAFTARA_NOTE, created_at: lockEnd });
  }
  want = want.filter((x) => !deleted.has(x.id)); // حذفها صاحب المحل هنا: لا تعود
  const ids = new Set(want.map((x) => x.id));
  const carried = entries.filter((e) => CARRIED.has(e.type) && !isVoidEntry(e) && live(e));
  const drop = carried.filter((e) => !ids.has(e.id));
  const add = want.filter((x) => !have.has(x.id)), back = want.filter((x) => have.has(x.id) && gone.has(x.id)).map((x) => have.get(x.id));
  if (!drop.length && !add.length && !back.length) return { state: 'same', add, drop, back };
  const active = deleted.size > 0 || entries.some((e) => !CARRIED.has(e.type));
  const own = entries.some((e) => !CARRIED.has(e.type) && !isVoidEntry(e) && live(e));
  const unsure = active && (drop.length ? total(carried) !== total(want) : own && !carried.length);
  if (unsure) return { state: total(entries) === party.balance ? 'same' : 'kept', add: [], drop: [], back: [] };
  return { state: 'change', add, drop, back };
}

/** قيد عكسي يُخفي قيدًا استُبدل بحركاته (أو يعيده إن كان قد استُبدل من قبل). have: Map(id → قيد) لكل قيود الحساب. */
export function swapEntry(e, have) {
  let x = e;
  while (have.has(swapId(x.id))) x = have.get(swapId(x.id));
  return { id: swapId(x.id), type: x.type, amount: -x.amount, note: `${VOID_PREFIX}${x.id}` };
}

// ---------- تنظيف ما أفسده الاستيراد القديم ----------
// قبل هذا الإصدار كان ملف دفترة إذا اختير من زر Excel يُقرأ سطرًا سطرًا: «{» زبون، و«amount: 100» زبون.
const JSON_KEYS = 'app|version|exportedAt|customers|transactions|settings|suppliers|supplierTx|journal|book|books|data|photos|id|uid|name|phone|note|cur|remindAt|remindText|askedAt|limit|promiseAt|promiseSet|createdAt|updatedAt|pushed|deleted|customerId|customerUid|supplierId|supplierUid|type|amount|item|qty|via|date|plan|rno|by|eby|key|value|kind|color|invoice|dueDate|visitDay|term|lines|pay|ref|who|salt|iv|cipher';
const JSON_LINE = new RegExp(`^(?:[\\[\\]{}]+|"?(?:${JSON_KEYS})"?\\s*:.*)$`);
const FROM_FILE = new Set([EXCEL_SOURCE, MIGRATE_SOURCE]);

const BURST_MS = 20000;

/**
 * من قائمة الزبائن: ما هو أسطر ملف لا أسماء. لا يُعدّ شيئًا إلا إن وُجد من هذه الأسطر ثلاثة على الأقل،
 * فلا يُمسّ زبون سُمّي اسمًا غريبًا. والاستيراد يكتب أسطره متتابعة في ثوانٍ، فما كُتب بين سطرين منها من المصدر نفسه
 * (بقايا نص طويل مثلًا) منها أيضًا؛ واستيراد صحيح في وقت آخر يبقى.
 */
export function brokenImport(customers) {
  const mine = customers.filter((c) => FROM_FILE.has(c.source));
  const sure = mine.filter((c) => JSON_LINE.test(String(c.name).trim()));
  if (sure.length < 3) return [];
  const known = new Set(sure.map((c) => c.id));
  const out = [];
  for (const source of FROM_FILE) {
    const rows = mine.filter((c) => c.source === source).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
    let last = -1; // آخر سطر مؤكد
    rows.forEach((c, i) => {
      if (!known.has(c.id)) return;
      const burst = last >= 0 && Date.parse(c.created_at) - Date.parse(rows[last].created_at) <= BURST_MS;
      if (burst) out.push(...rows.slice(last + 1, i));
      out.push(c);
      last = i;
    });
  }
  return out;
}
