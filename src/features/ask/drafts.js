// بطاقات المسودات التي يجهّزها «اسأل دفترة»: لا يُحفظ شيء قبل أن يضغط المستخدم.
// المصروف والدفعات والزبون والصنف وتغيير السعر: «تأكيد» يحفظ هنا بنفس دوال الشاشات.
// البيع والشراء: «افتح في البيع/الشراء» يضع السطور في الشاشة، والمستخدم يكمل ويضغط «ادفع» أو «حفظ» هناك.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { navigate } from '../../core/router.js';
import { app } from '../../core/app.js';
import { formatMoney } from '../../domain/currency.js';
import { formatQty, unit as unitOf } from '../../domain/units.js';
import { makeLine } from '../../domain/cart.js';
import { priceLines } from '../../domain/custprices.js';
import { purchaseLine } from '../../domain/inventory.js';
import { whatsappLink } from '../../domain/ledger.js';
import { openLink } from '../customers/customers.js';

const KIND = {
  expense: { icon: 'cash', label: 'مصروف' },
  customer_payment: { icon: 'coins', label: 'دفعة من زبون' },
  supplier_payment: { icon: 'truck', label: 'دفعة لتاجر' },
  customer: { icon: 'user', label: 'زبون جديد' },
  product: { icon: 'box', label: 'صنف جديد' },
  price: { icon: 'tag', label: 'تغيير سعر' },
  sale: { icon: 'scan', label: 'فاتورة بيع' },
  purchase: { icon: 'truck', label: 'فاتورة شراء' },
  customer_refund: { icon: 'cash', label: 'صرف رصيد لزبون' },
  customer_debt: { icon: 'plus', label: 'دين على زبون' },
  customer_update: { icon: 'user', label: 'تعديل زبون' },
  supplier: { icon: 'truck', label: 'تاجر جديد' },
  supplier_debt: { icon: 'truck', label: 'بضاعة بالدين' },
  product_update: { icon: 'box', label: 'تعديل صنف' },
  bulk_price: { icon: 'tag', label: 'تغيير أسعار مجموعة' },
  stock_count: { icon: 'clipboard', label: 'تسوية جرد' },
  damage: { icon: 'alert', label: 'تالف' },
  cash_open: { icon: 'cash', label: 'فتح الصندوق' },
  cash_close: { icon: 'cash', label: 'إغلاق الصندوق' },
  whatsapp: { icon: 'chat', label: 'رسالة واتساب' },
};
/** نص زر التأكيد لكل نوع. */
const GO = { sale: 'افتح في البيع', purchase: 'افتح في الشراء', whatsapp: 'افتح واتساب' };

async function cashMethod() {
  const ms = await app.sales.paymentMethods();
  return ms.find((m) => m.kind === 'cash') || null;
}

/** السلة الحالية في البيع تُعلَّق أولًا (لا يضيع ما بدأه البائع)، ثم تحل المسودة مكانها. */
async function openSale(d) {
  const products = new Map((await app.inventory.productsWithStock()).map((p) => [p.id, p]));
  const tier = d.wholesale ? 'wholesale' : 'retail';
  const lines = d.lines.map((l) => {
    const p = products.get(l.productId);
    if (!p) return null;
    const line = makeLine(p, { qty: l.qty, avgCost: p.avg_cost, avgFine: p.avg_fine, tier });
    // سعر قاله المستخدم لهذه الفاتورة: كما لو عدّله في السطر
    return l.custom && app.can('discount') ? { ...line, unit_price: l.price, key: `${line.key}:custom` } : line;
  }).filter(Boolean);
  if (!lines.length) throw new Error('الأصناف لم تعد موجودة');
  const priced = d.customer ? priceLines(lines, { map: await app.custPrices.mapOf(d.customer.id), tier, base: app.shop?.base_currency || 'ILS', rates: app.shop?.settings?.rates || {} }) : lines;
  const cur = await app.sales.loadCurrent();
  if (cur && cur.lines && cur.lines.length) await app.sales.hold(cur, 'قبل «اسأل دفترة»');
  await app.sales.saveCurrent({ lines: priced, discount: d.discount ? { type: 'amount', value: d.discount } : null, customer: d.customer, tier: d.wholesale ? 'wholesale' : null, tierAuto: false, points: 0 });
  navigate('/sale');
}
async function openPurchase(d) {
  const products = new Map((await app.inventory.productsWithStock()).map((p) => [p.id, p]));
  const cur = await app.inventory.loadDraft();
  const lines = [...(cur?.lines || [])];
  for (const l of d.lines) {
    const p = products.get(l.productId); if (!p) continue;
    const line = purchaseLine(p, { qty: l.qty, unitCost: l.cost ?? null });
    const i = lines.findIndex((x) => x.key === line.key);
    if (i >= 0) lines[i] = { ...lines[i], qty: lines[i].qty + line.qty, unit_cost: l.cost ?? lines[i].unit_cost }; else lines.push(line);
  }
  await app.inventory.saveDraft({ lines, supplier: d.supplier || cur?.supplier || null, supply: cur?.supply || null });
  navigate('/inventory/purchase');
}

/** يحفظ المسودة. يرجع نص النجاح، أو يرمي برسالة. */
async function confirm(draft) {
  const d = draft.data;
  const money = (v) => formatMoney(v, app.shop?.base_currency || 'ILS');
  switch (draft.kind) {
    case 'expense': await app.expenses.save({ category: d.category, amount: d.amount, method: await cashMethod(), note: d.note || 'من «اسأل دفترة»' }); return 'سُجّل المصروف';
    case 'customer_payment': await app.customers.recordPayment(d.customerId, d.amount, await cashMethod(), { discount: d.discount || 0 }); return `سُجّلت دفعة ${d.name}`;
    case 'customer_refund': await app.customers.payOut(d.customerId, d.amount, await cashMethod(), { note: d.note }); return `صُرف لـ ${d.name} ${money(d.amount)}`;
    case 'customer_debt': await app.customers.addDebt(d.customerId, d.amount, d.note); return `سُجّل الدين على ${d.name}`;
    case 'customer_update': {
      const c = await app.db.customers.get(d.customerId);
      if (!c || c.deleted) throw new Error('الزبون لم يعد موجودًا');
      const ch = d.changes;
      await app.customers.update(c.id, { name: ch.name ?? c.name, phone: 'phone' in ch ? ch.phone : c.phone, note: 'note' in ch ? ch.note : c.note, ...('credit_limit' in ch ? { credit_limit: ch.credit_limit } : {}) });
      return `عُدّلت بيانات ${ch.name ?? c.name}`;
    }
    case 'supplier': await app.inventory.saveSupplier({ name: d.name, phone: d.phone, opening: d.opening || 0 }); return `أُضيف التاجر ${d.name}`;
    case 'supplier_debt': await app.inventory.addSupplierDebt(d.supplierId, d.amount, d.note); return `سُجّل ما عليك لـ ${d.name}`;
    case 'product_update': {
      const p = await app.db.products.get(d.productId);
      if (!p || p.deleted) throw new Error('الصنف لم يعد موجودًا');
      await app.products.save({ ...p, ...d.changes });
      return `عُدّل «${d.changes.name ?? p.name}»`;
    }
    case 'bulk_price': {
      let n = 0;
      for (const l of d.lines) {
        const p = await app.db.products.get(l.productId);
        if (!p || p.deleted || p.sell_price !== l.from) continue; // تغيّر سعره منذ جُهّزت المسودة: لا نلمسه
        await app.products.save({ ...p, sell_price: l.to }); n++;
      }
      if (!n) throw new Error('الأسعار تغيّرت منذ تجهيز المسودة — اطلبها من جديد');
      return `تغيّر سعر ${n} صنف`;
    }
    case 'stock_count': {
      const r = await app.inventory.applyCount([{ product_id: d.productId, name: d.name, recorded: d.recorded, actual: d.actual, unit_cost: d.unit_cost }]);
      return r.changed ? `سُوّي مخزون «${d.name}»` : `مخزون «${d.name}» مطابق أصلًا`;
    }
    case 'damage': await app.inventory.damage(d.productId, d.qty, d.note || 'من «اسأل دفترة»'); return `سُجّل التالف من «${d.name}»`;
    case 'cash_open': await app.cash.open(d.amount); return 'فُتح الصندوق';
    case 'cash_close': { const r = await app.cash.close(d.counted, 'من «اسأل دفترة»'); return r.difference === 0 ? 'أُغلق الصندوق — مطابق ✓' : `أُغلق الصندوق — ${r.difference > 0 ? 'زيادة' : 'عجز'} ${money(Math.abs(r.difference))}`; }
    case 'whatsapp': openLink(whatsappLink(d.phone, d.text)); return `فُتح واتساب لـ ${d.name}`;
    case 'supplier_payment': await app.inventory.paySupplier(d.supplierId, d.amount, { method: await cashMethod() }); return `سُجّلت الدفعة لـ ${d.name}`;
    case 'customer': await app.customers.create({ name: d.name, phone: d.phone, ...('credit_limit' in d ? { credit_limit: d.credit_limit } : {}) }); return `أُضيف ${d.name}`;
    case 'product': await app.products.save({ name: d.name, sell_price: d.sell_price, cost_price: d.cost_price, barcode: d.barcode, unit: d.unit || 'piece', category_id: d.category_id || null, ...(d.wholesale_price ? { wholesale_price: d.wholesale_price } : {}) }, { qty: d.qty ?? null }); return `أُضيف «${d.name}»`;
    case 'price': {
      const p = await app.db.products.get(d.productId);
      if (!p || p.deleted) throw new Error('الصنف لم يعد موجودًا');
      await app.products.save({ ...p, sell_price: d.to });
      return `صار سعر «${p.name}» ${formatMoney(d.to, app.shop?.base_currency || 'ILS')}`;
    }
    case 'sale': await openSale(d); return null;
    case 'purchase': await openPurchase(d); return null;
    default: throw new Error('نوع غير معروف');
  }
}
const PERM = {
  expense: 'cash', customer_payment: 'sell', supplier_payment: 'purchases', customer: 'sell', product: 'products', price: 'products', sale: 'sell', purchase: 'purchases',
  customer_refund: 'cash', customer_debt: 'credit', customer_update: 'sell', supplier: 'purchases', supplier_debt: 'purchases', product_update: 'products', bulk_price: 'products',
  stock_count: 'purchases', damage: 'purchases', cash_open: 'cash', cash_close: 'cash', whatsapp: null,
};

/**
 * يؤكد مسودة (من زرها أو بكلمة «أكّد»): يحفظها ويعلّمها. يرجع نص النجاح، أو null إن فُتحت في شاشتها، ويرمي برسالة عند الفشل.
 */
export async function confirmDraft(draft) {
  if (draft.state) return null;
  if (PERM[draft.kind] && !app.canAny(PERM[draft.kind], ...(draft.kind === 'customer' || draft.kind === 'customer_update' ? ['credit'] : []))) throw new Error('ليس من صلاحياتك');
  const msg = await confirm(draft);
  if (msg) { draft.state = 'done'; draft.onchange?.(); }
  return msg;
}
/** رسالة خطأ الحفظ كما تُعرض للمستخدم. */
export function draftError(err) {
  const errs = err && err.errors ? Object.values(err.errors).join('، ') : err?.message;
  return errs && errs !== 'invalid' ? errs : 'تعذّر الحفظ — افتح الشاشة وسجّلها يدويًا';
}

/** بطاقة مسودة. draft.state: undefined | 'done' | 'cancelled' | 'expired' (من محادثة سابقة). onChange: حين تتغير حالها. */
export function draftCard(draft, onChange = () => {}) {
  const cur = app.shop?.base_currency || 'ILS';
  const m = (v) => formatMoney(v, cur);
  const k = KIND[draft.kind] || { icon: 'clipboard', label: 'مسودة' };
  const d = draft.data;
  const box = h('div', { class: 'ask-draft' });
  const rows = draft.kind === 'sale' || draft.kind === 'purchase'
    ? d.lines.map((l) => h('div', { class: 'ask-draft-line' }, h('span', null, l.name), h('span', { class: 'num' }, `${formatQty(l.qty)}${draft.kind === 'sale' ? ` × ${m(l.price)}` : l.cost !== null && l.cost !== undefined ? ` × ${m(l.cost)}` : ''}`)))
    : [];
  const paint = () => fill(box,
    h('div', { class: 'ask-draft-head' }, icon(k.icon, 20), h('strong', null, k.label), draft.state === 'done' ? h('span', { class: 'ask-draft-tag ok' }, draft.kind === 'whatsapp' ? '✓ فُتح واتساب' : '✓ حُفظ') : draft.state === 'cancelled' ? h('span', { class: 'ask-draft-tag' }, 'أُلغي') : draft.state === 'expired' ? h('span', { class: 'ask-draft-tag' }, 'لم تُؤكَّد — اطلبها من جديد') : h('span', { class: 'ask-draft-tag' }, draft.kind === 'whatsapp' ? 'لم تُرسل بعد' : 'مسودة — لم تُحفظ')),
    h('p', { class: 'ask-draft-title' }, draft.title),
    rows.length ? h('div', { class: 'ask-draft-lines' }, ...rows) : null,
    ...(draft.facts || []).map(([k, v]) => h('div', { class: 'ask-draft-line' }, h('span', null, k), h('span', { class: 'num' }, v))),
    draft.preview ? h('p', { class: 'ask-draft-preview' }, draft.preview) : null,
    draft.kind === 'sale' && d.discount ? h('div', { class: 'ask-draft-line' }, h('span', null, 'خصم'), h('span', { class: 'num' }, m(d.discount))) : null,
    draft.kind === 'sale' ? h('div', { class: 'ask-draft-line total' }, h('span', null, d.payment === 'debt' ? 'على الحساب' : 'المجموع'), h('span', { class: 'num' }, m(d.total))) : null,
    ...(draft.warnings || []).map((w) => h('p', { class: 'ask-draft-warn' }, `⚠️ ${w}`)),
    draft.state ? null : h('div', { class: 'ask-actions' },
      button(GO[draft.kind] || 'تأكيد', {
        size: 'sm', icon: 'check',
        onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try {
            const msg = await confirmDraft(draft);
            if (msg) toast(msg, { kind: 'ok' });
          } catch (err) {
            console.error(err);
            b.disabled = false;
            toast(draftError(err), { kind: 'error' });
          }
        },
      }),
      button('إلغاء', { kind: 'text', size: 'sm', onclick: () => { draft.state = 'cancelled'; paint(); onChange(); } })));
  draft.onchange = () => { paint(); onChange(); };
  paint();
  return box;
}
