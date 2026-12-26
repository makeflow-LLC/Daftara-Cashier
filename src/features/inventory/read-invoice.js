// فاتورة التاجر من صورة: صوّرها (ورقًا أو من شاشة الجوال) ← أصنافها وكمياتها وتكلفتها أمامك للمراجعة ← تدخل الشراء.
// ما عرفناه بالاسم نفسه جاهز، وما تشابه نسألك عنه مرة واحدة ونتذكر جوابك، والجديد يُضاف صنفًا بلا سعر بيع
// (يُكتب سعره عند أول بيع له: products/first-price.js). لا يُحفظ الشراء من هنا: يدخل المسودة فتراجعها وتدفع كالعادة.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, input, money } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { readInvoice, spreadDiscount, itemKey, isPackWord } from '../../domain/reading.js';
import { purchaseLine } from '../../domain/inventory.js';
import { countOf } from '../../domain/ask.js';
import { resolveOne } from '../../domain/assistant.js';
import { normalizeArabic } from '../../domain/product.js';
import { formatQty, qtyValue, parseQty, lineAmount, unit as unitOf } from '../../domain/units.js';
import { parseMoney, formatMoney, convertToBase, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { linePack } from '../../domain/shared.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { pickProduct } from './hub.js';

const NAMES = 'purchase:names'; // meta: اسم الصنف عند التاجر ← الصنف في المحل، كما اختاره المستخدم
const HINT = 'فاتورة طويلة؟ صوّرها على أكثر من صورة (حتى 4). الورقة مفرودة والأرقام واضحة تعطي قراءة أدق.';
export const INVOICE_READER = { want: 'invoice', title: 'فاتورة من صورة', hint: HINT };

/** «صوّر فاتورة التاجر» من أي مكان: شاشة الشراء وورقة التصوير فوقها. supplierId: من صفحة تاجر، فتُسجَّل عليه. */
export function shootInvoice(supplierId = null) { navigate(`/inventory/purchase?photo=1${supplierId ? `&supplier=${supplierId}` : ''}`); }

let waiting = null; // فاتورة قُرئت في محادثة المساعد وتنتظر شاشة الشراء
export function sendToPurchase(result) { waiting = result; navigate('/inventory/purchase'); }
export function takeWaiting() { const w = waiting; waiting = null; return w; }

const UNIT_IDS = [[/^(كيلو|كغ|كجم|كغم|kg|kilo)/, 'kg'], [/^(متر|م$|meter|mtr)/, 'meter'], [/^(مل|ملي|مللي|ml|cc)/, 'ml'], [/^(لتر|liter|ltr)/, 'liter'], [/^(غرام|جرام|غم|gram|gr)/, 'gram'], [/^(اوقيه|وقيه)/, 'ounce']];
const unitId = (u) => { const n = normalizeArabic(u || ''); return (UNIT_IDS.find(([re]) => re.test(n)) || [])[1] || 'piece'; };

/**
 * يراجع فاتورة مقروءة. onAdd({ lines: سطور شراء جاهزة, supplier: { id, name } | null, links }).
 * shared: فاتورة وصلت من دفتر التاجر (domain/shared.js) بدل الصورة: { make({ products, memory, base, convert }) ← الفاتورة, supplier }،
 * و links: أي سطر منها صار أي صنف [{ i, product_id, unit_id, factor }].
 */
export async function reviewInvoice({ reading = {}, shared = null, onAdd, onClose = null }) {
  const base = app.shop?.base_currency || 'ILS';
  const minor = CURRENCIES[base].minor;
  const rates = app.shop?.settings?.rates || {};
  const [products, suppliers, memory] = await Promise.all([app.products.list(), app.inventory.suppliers(), app.meta.get(NAMES, {})]);
  const paper = String((shared ? shared.currency : reading.invoice?.currency) || '').toUpperCase();
  const how = { products, memory: memory || {}, base, convert: rates[paper] > 0 ? (v, c) => convertToBase(v, c, rates[c], base) : null };
  const inv = shared ? shared.make(how) : readInvoice(reading.invoice, how);
  const packFor = (l, p) => (l.src ? linePack(l.src, p) : p.pack && isPackWord(l.unit) ? p.pack : null);
  if (!inv.lines.length) { feedback.error(); toast('لم أجد أصنافًا في الصورة — صوّر الفاتورة كاملة وواضحة', { kind: 'error', ms: 5000 }); if (onClose) onClose(); return; }
  // state: 'ok' صنف معروف، 'ask' يشبه صنفًا وينتظر التأكيد، 'new' صنف جديد، 'skip' لا يدخل
  const lines = inv.lines.map((l) => ({ ...l, product: l.match?.product || null, pack: l.match?.pack || null, state: !l.match ? 'new' : l.match.sure ? 'ok' : 'ask' }));
  const found = inv.supplier ? resolveOne(suppliers, inv.supplier) : { none: true };
  let supplier = shared?.supplier || (found.item ? { id: found.item.id, name: found.item.name } : null);
  let addSupplier = !supplier && !!inv.supplier;
  let discounted = false, busy = false, done = false;
  const fmt = (v) => (v === null ? '' : formatDecimal(v, minor, { trim: true, group: false }));
  const top = h('div'), listEl = h('div', { class: 'ri-lines' }), foot = h('div', { class: 'ri-foot' });

  const live = () => lines.filter((l) => l.state !== 'skip');
  // سطر من فاتورة وصلت من دفتر التاجر ولم يُعدَّل: مجموعه كما في دفتره، لا التكلفة المقرّبة × الكمية
  const asSent = new Map(lines.filter((l) => l.src).map((l) => [l, { cost: l.cost, qty: l.qty }]));
  const amount = (l) => { const s = asSent.get(l); return s && s.cost === l.cost && s.qty === l.qty ? l.total : lineAmount(l.cost, l.qty); };
  const total = () => live().reduce((a, l) => a + (l.cost === null ? 0 : amount(l)), 0);

  function paintTop() {
    const diff = inv.total === null ? null : inv.diff;
    fill(top,
      reading.problem ? h('p', { class: 'notice-note' }, `انتبه: ${reading.problem}`) : null,
      supplier ? h('div', { class: 'pay-cust' }, icon('truck', 18), h('span', null, supplier.name), h('button', { class: 'link-btn', type: 'button', onclick: () => { supplier = null; paintTop(); } }, 'إزالة'))
        : inv.supplier ? h('label', { class: 'ri-sup' }, h('input', { type: 'checkbox', checked: addSupplier, onchange: (e) => { addSupplier = e.target.checked; } }), h('span', null, `أضف «${inv.supplier}» إلى التجار`)) : null,
      inv.number || inv.day ? h('p', { class: 'muted small' }, inv.number ? ['رقم الفاتورة ', num(inv.number)] : null, inv.day ? [inv.number ? ' · ' : null, 'بتاريخ ', num(inv.day.split('-').reverse().join('/'))] : null) : null,
      inv.foreign ? h('div', { class: 'notice-flag warn' }, icon('alert', 18), h('span', null, inv.converted ? `الفاتورة بالـ${CURRENCIES[inv.currency].name}: حُوّلت الأسعار بسعر الصرف المحفوظ` : `الفاتورة بالـ${CURRENCIES[inv.currency].name} ولا سعر صرف محفوظ لها — صحّح التكاليف بعملة المحل`)) : null,
      diff ? h('div', { class: 'notice-flag warn' }, icon('alert', 18), h('span', null, `إجمالي الورقة ${formatMoney(inv.total, base)}، ومجموع السطور ${formatMoney(inv.sum, base)}${inv.discount ? ` وخصم ${formatMoney(inv.discount, base)}` : ''}${inv.tax ? ` وضريبة ${formatMoney(inv.tax, base)}` : ''} — قد يكون سطر ناقصًا أو رقم أُسيئت قراءته`))
        : diff === 0 && !shared ? h('div', { class: 'notice-flag good' }, icon('check', 18), h('span', null, 'مجموع السطور يطابق إجمالي الورقة')) : null,
      inv.discount && !discounted ? button(`وزّع الخصم على التكلفة (${formatMoney(inv.discount, base)})`, { kind: 'outline', block: true, icon: 'tag', onclick: () => {
        const keep = live(); const out = spreadDiscount(keep, inv.discount);
        keep.forEach((l, i) => { l.cost = out[i].cost; l.odd = false; });
        discounted = true; paint();
      } }) : null);
  }

  const setMatch = (l, product, pack = null) => { l.product = product; l.pack = pack; l.state = 'ok'; l.chosen = true; paint(); };
  async function choose(l) {
    const p = await pickProduct({ title: `«${l.name}» هو…` });
    if (!p) return;
    const full = products.find((x) => x.id === p.id) || p;
    setMatch(l, full, packFor(l, full));
  }

  function card(l) {
    const q = input({ dir: 'ltr', inputmode: 'decimal', value: qtyValue(l.qty), 'aria-label': 'الكمية' });
    const c = input({ dir: 'ltr', inputmode: 'decimal', value: fmt(l.cost), placeholder: '0', 'aria-label': 'تكلفة الواحدة' });
    const sum = h('span', { class: 'ri-sum' });
    const paintSum = () => fill(sum, l.cost === null ? 'اكتب التكلفة' : money(amount(l), base));
    q.addEventListener('input', () => { const v = parseQty(q.value); if (v > 0) { l.qty = v; l.odd = false; paintSum(); paintFoot(); } });
    c.addEventListener('input', () => { const v = parseMoney(c.value, base); l.cost = v !== null && v >= 0 ? v : null; l.odd = false; paintSum(); paintFoot(); });
    paintSum();
    const link = (label, fn) => h('button', { class: 'link-btn', type: 'button', onclick: fn }, label);
    const skip = link('تجاهل', () => { l.back = l.state; l.state = 'skip'; paint(); });
    if (l.state === 'skip') return h('div', { class: 'ri-line skip' }, h('span', null, l.name), link('أرجعه', () => { l.state = l.back || 'new'; paint(); }));
    // كرتونة على الورقة ولا كرتونة للصنف: الكمية ستدخل بالحبة
    const packNote = l.src && l.pack ? h('p', { class: 'muted small' }, `${l.pack.name} = ${formatQty(l.pack.factor)} ${unitOf(l.product?.unit || l.src.bu || 'piece').short}`) : l.src ? null : isPackWord(l.unit) && !l.pack ? h('p', { class: 'notice-note' }, `في الورقة ${formatQty(l.qty)} ${l.unit}: إن كنت تبيع بالحبة فاكتب عدد الحبات وتكلفة الحبة`) : null;
    const packPick = l.product?.pack && !l.src ? h('div', { class: 'chips' }, ...[[null, l.product.unit === 'piece' ? 'بالحبة' : 'بالوحدة'], [l.product.pack, `بالـ${l.product.pack.name}`]].map(([pk, t]) => h('button', { class: `chip ${(l.pack?.id || null) === (pk?.id || null) ? 'on' : ''}`, type: 'button', onclick: () => { l.pack = pk; l.chosen = true; paint(); } }, t))) : null;
    const head = l.state === 'ok'
      ? [h('div', { class: 'ri-name' }, icon('check', 18), h('strong', null, l.product.name)), itemKey(l.name) !== itemKey(l.product.name) ? h('div', { class: 'muted small' }, `${shared ? 'عند التاجر' : 'في الورقة'}: ${l.name}`) : null, h('div', { class: 'ri-acts' }, link('صنف آخر', () => choose(l)), skip)]
      : l.state === 'ask'
        ? [h('div', { class: 'ri-name' }, icon('help', 18), h('strong', null, l.name)), h('div', { class: 'ri-ask' }, h('span', null, 'هل هو «', h('strong', null, l.product.name), '»؟'),
          h('div', { class: 'chips' }, h('button', { class: 'chip on', type: 'button', onclick: () => setMatch(l, l.product, l.pack) }, 'نعم'), h('button', { class: 'chip', type: 'button', onclick: () => { l.state = 'new'; l.product = null; l.pack = null; paint(); } }, 'لا، صنف جديد'), h('button', { class: 'chip', type: 'button', onclick: () => choose(l) }, 'صنف آخر')))]
        : [h('div', { class: 'ri-name' }, icon('plus', 18), h('strong', null, l.name), h('span', { class: 'ri-tag' }, 'جديد')), h('div', { class: 'ri-acts' }, link('موجود عندي باسم آخر', () => choose(l)), skip)];
    return h('div', { class: `ri-line ${l.state} ${l.odd || l.cost === null ? 'odd' : ''}` }, ...head, packPick, packNote,
      h('div', { class: 'ri-nums' }, h('label', null, h('span', null, `الكمية${l.pack ? ` (${l.pack.name})` : l.unit && !isPackWord(l.unit) ? ` (${l.unit})` : ''}`), q), h('label', null, h('span', null, 'التكلفة'), c), sum),
      l.odd ? h('p', { class: 'notice-note' }, 'الكمية × السعر لا يساوي مبلغ السطر في الورقة (', num(formatMoney(l.total, base)), ') — راجعه') : null);
  }

  function paintFoot() {
    const n = live().length, ask = lines.filter((l) => l.state === 'ask').length;
    fill(foot, h('div', { class: 'ri-total' }, h('span', null, 'المجموع'), money(total(), base)),
      button(ask ? `أكّد الأصناف أولًا (بقي ${ask})` : `أدخلها في الشراء (${n})`, { block: true, size: 'lg', icon: ask ? 'help' : 'check', onclick: save }));
  }
  function paint() { paintTop(); fill(listEl, ...lines.map(card)); paintFoot(); }

  /** باركود الصنف عند التاجر يصير باركوده هنا، ما لم يكن مسجّلًا. */
  const freeCode = async (code) => (code && !(await app.products.findByCode(code)) ? code : null);

  let closeSheet = () => {};
  async function save() {
    if (busy) return;
    const stuck = lines.findIndex((l) => l.state === 'ask' || (l.state !== 'skip' && l.cost === null));
    if (stuck >= 0) { listEl.children[stuck].scrollIntoView({ block: 'center', behavior: 'smooth' }); feedback.error(); if (lines[stuck].state !== 'ask') toast('اكتب تكلفة هذا الصنف، أو تجاهله', { kind: 'error' }); return; }
    if (!live().length) { toast('لا أصناف لإدخالها', { kind: 'error' }); return; }
    busy = true;
    try {
      const names = { ...(memory || {}) };
      const made = new Map(); // صنف جديد مكتوب في سطرين: يُنشأ مرة واحدة
      const out = [], links = [];
      for (const l of live()) {
        const key = itemKey(l.name);
        if (l.state === 'new') {
          l.product = made.get(key) || (await app.products.save({ name: l.name, unit: l.src ? l.src.bu || 'piece' : unitId(l.unit), barcode: await freeCode(l.src?.pb), sell_price: 0, cost_price: 0 })).product;
          if (l.src) l.pack = linePack(l.src, l.product);
          made.set(key, l.product);
        } else if (l.chosen) names[key] = { p: l.product.id, u: l.pack ? l.pack.id : null };
        const line = purchaseLine(l.product, { pack: l.pack, qty: l.qty, unitCost: l.cost });
        if (l.src) links.push({ i: l.share, product_id: line.product_id, unit_id: line.unit_id, factor: line.factor });
        const twin = out.find((x) => x.key === line.key && x.factor === line.factor);
        // الصنف نفسه في سطرين: كمية واحدة بمتوسط تكلفتهما
        if (twin) { const all = lineAmount(twin.unit_cost, twin.qty) + lineAmount(line.unit_cost, line.qty); twin.qty += line.qty; twin.unit_cost = Math.round((all * 1000) / twin.qty); } else out.push(line);
      }
      if (!supplier && addSupplier && inv.supplier) { const s = await app.inventory.saveSupplier({ name: inv.supplier }); supplier = { id: s.id, name: s.name }; }
      await app.meta.set(NAMES, Object.fromEntries(Object.entries(names).slice(-3000)));
      feedback.ok(); done = true; closeSheet();
      onAdd({ lines: out, supplier, links });
      if (made.size) toast(`جديد في الأصناف: ${countOf(made.size, 'صنف')} — يُطلب سعر البيع عند أول بيعة`, { kind: 'ok', ms: 5000 });
    } catch (e) { console.error(e); feedback.error(); toast(e.errors ? Object.values(e.errors)[0] : 'تعذّر الحفظ', { kind: 'error' }); } finally { busy = false; }
  }

  openSheet((close) => { closeSheet = close; paint(); return h('div', { class: 'ri' }, top, listEl, foot); }, { title: shared ? `فاتورة ${inv.supplier}` : 'راجع الفاتورة', onClose: () => { if (!done && onClose) onClose(); } });
}
