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
import { purchaseLine } from '../../domain/inventory.js';

const KIND = {
  expense: { icon: 'cash', label: 'مصروف' },
  customer_payment: { icon: 'coins', label: 'دفعة من زبون' },
  supplier_payment: { icon: 'truck', label: 'دفعة لتاجر' },
  customer: { icon: 'user', label: 'زبون جديد' },
  product: { icon: 'box', label: 'صنف جديد' },
  price: { icon: 'tag', label: 'تغيير سعر' },
  sale: { icon: 'scan', label: 'فاتورة بيع' },
  purchase: { icon: 'truck', label: 'فاتورة شراء' },
};

async function cashMethod() {
  const ms = await app.sales.paymentMethods();
  return ms.find((m) => m.kind === 'cash') || null;
}

/** السلة الحالية في البيع تُعلَّق أولًا (لا يضيع ما بدأه البائع)، ثم تحل المسودة مكانها. */
async function openSale(d) {
  const products = new Map((await app.inventory.productsWithStock()).map((p) => [p.id, p]));
  const lines = d.lines.map((l) => { const p = products.get(l.productId); return p ? makeLine(p, { qty: l.qty, avgCost: p.avg_cost }) : null; }).filter(Boolean);
  if (!lines.length) throw new Error('الأصناف لم تعد موجودة');
  const cur = await app.sales.loadCurrent();
  if (cur && cur.lines && cur.lines.length) await app.sales.hold(cur, 'قبل «اسأل دفترة»');
  await app.sales.saveCurrent({ lines, discount: d.discount ? { type: 'amount', value: d.discount } : null, customer: d.customer, tier: null, tierAuto: false, points: 0 });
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
  await app.inventory.saveDraft({ lines, supplier: d.supplier || cur?.supplier || null });
  navigate('/inventory/purchase');
}

/** يحفظ المسودة. يرجع نص النجاح، أو يرمي برسالة. */
async function confirm(draft) {
  const d = draft.data;
  switch (draft.kind) {
    case 'expense': await app.expenses.save({ category: d.category, amount: d.amount, method: await cashMethod(), note: d.note || 'من «اسأل دفترة»' }); return 'سُجّل المصروف';
    case 'customer_payment': await app.customers.recordPayment(d.customerId, d.amount, await cashMethod()); return `سُجّلت دفعة ${d.name}`;
    case 'supplier_payment': await app.inventory.paySupplier(d.supplierId, d.amount, { method: await cashMethod() }); return `سُجّلت الدفعة لـ ${d.name}`;
    case 'customer': await app.customers.create({ name: d.name, phone: d.phone }); return `أُضيف ${d.name}`;
    case 'product': await app.products.save({ name: d.name, sell_price: d.sell_price, cost_price: d.cost_price, barcode: d.barcode, unit: 'piece', category_id: null }); return `أُضيف «${d.name}»`;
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
const PERM = { expense: 'cash', customer_payment: 'sell', supplier_payment: 'purchases', customer: 'sell', product: 'products', price: 'products', sale: 'sell', purchase: 'purchases' };

/** بطاقة مسودة. draft.state: undefined | 'done' | 'cancelled'. */
export function draftCard(draft) {
  const cur = app.shop?.base_currency || 'ILS';
  const m = (v) => formatMoney(v, cur);
  const k = KIND[draft.kind] || { icon: 'clipboard', label: 'مسودة' };
  const d = draft.data;
  const box = h('div', { class: 'ask-draft' });
  const rows = draft.kind === 'sale' || draft.kind === 'purchase'
    ? d.lines.map((l) => h('div', { class: 'ask-draft-line' }, h('span', null, l.name), h('span', { class: 'num' }, `${formatQty(l.qty)}${draft.kind === 'sale' ? ` × ${m(l.price)}` : l.cost !== null && l.cost !== undefined ? ` × ${m(l.cost)}` : ''}`)))
    : [];
  const paint = () => fill(box,
    h('div', { class: 'ask-draft-head' }, icon(k.icon, 20), h('strong', null, k.label), draft.state === 'done' ? h('span', { class: 'ask-draft-tag ok' }, '✓ حُفظ') : draft.state === 'cancelled' ? h('span', { class: 'ask-draft-tag' }, 'أُلغي') : h('span', { class: 'ask-draft-tag' }, 'مسودة — لم تُحفظ')),
    h('p', { class: 'ask-draft-title' }, draft.title),
    rows.length ? h('div', { class: 'ask-draft-lines' }, ...rows) : null,
    draft.kind === 'sale' && d.discount ? h('div', { class: 'ask-draft-line' }, h('span', null, 'خصم'), h('span', { class: 'num' }, m(d.discount))) : null,
    draft.kind === 'sale' ? h('div', { class: 'ask-draft-line total' }, h('span', null, d.payment === 'debt' ? 'على الحساب' : 'المجموع'), h('span', { class: 'num' }, m(d.total))) : null,
    ...(draft.warnings || []).map((w) => h('p', { class: 'ask-draft-warn' }, `⚠️ ${w}`)),
    draft.state ? null : h('div', { class: 'ask-actions' },
      button(draft.kind === 'sale' ? 'افتح في البيع' : draft.kind === 'purchase' ? 'افتح في الشراء' : 'تأكيد', {
        size: 'sm', icon: 'check',
        onclick: async (e) => {
          if (!app.can(PERM[draft.kind])) { toast('ليس من صلاحياتك', { kind: 'error' }); return; }
          const b = e.currentTarget; b.disabled = true;
          try {
            const msg = await confirm(draft);
            if (msg) { draft.state = 'done'; toast(msg, { kind: 'ok' }); paint(); }
          } catch (err) {
            console.error(err);
            b.disabled = false;
            const errs = err && err.errors ? Object.values(err.errors).join('، ') : err?.message;
            toast(errs && errs !== 'invalid' ? errs : 'تعذّر الحفظ — افتح الشاشة وسجّلها يدويًا', { kind: 'error' });
          }
        },
      }),
      button('إلغاء', { kind: 'text', size: 'sm', onclick: () => { draft.state = 'cancelled'; paint(); } })));
  paint();
  return box;
}
