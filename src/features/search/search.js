// البحث الشامل: خانة واحدة من الرئيسية و«المزيد» والقائمة الجانبية (Ctrl+K) تجد الزبون والتاجر والصنف والفاتورة
// والشاشة، ومن السطر نفسه «دفعة» أو «بِعه» بضغطة. المطابقة والترتيب في domain/find.js.
import { shopKey } from '../../core/shop-key.js';
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { input, money } from '../../ui/components.js';
import { openSheet } from '../../ui/overlay.js';
import { isWide } from '../../ui/wide.js';
import { feedback } from '../../ui/feedback.js';
import { findAll, pushRecent } from '../../domain/find.js';
import { ACTIONS, actionById, allowedAction, pinnedActions } from '../../domain/actions.js';
import { formatQty, unit } from '../../domain/units.js';
import { PICKER_MIN, phoneTail } from '../../domain/privacy.js';
import { INVOICE_TITLES, dateTimeText } from '../../domain/invoice.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { readPrefs } from '../settings/settings.js';
import { productThumb } from '../products/thumb.js';
import { productMenu } from '../products/menu.js';
import { showReceipt } from '../sale/receipt.js';
import { openAssistant, canAsk } from '../ask/ask.js';
import { canSuggest } from '../ask/agent.js';
import { openSerial } from '../serials/ui.js';
import { actionCtx, runAction, openCustomer } from '../actions.js';

const RECENT = 'cashier-found'; // آخر ما فُتح من البحث على هذا الجهاز [{ kind, id }]
const TITLES = { action: 'شاشات وأعمال', customer: 'الزبائن', supplier: 'التجار', product: 'الأصناف', serial: 'أجهزة برقمها', invoice: 'الفواتير' };
const readRecent = () => { try { return JSON.parse(localStorage.getItem(shopKey(RECENT)) || '[]') || []; } catch { return []; } };
const remember = (kind, id) => { try { localStorage.setItem(shopKey(RECENT), JSON.stringify(pushRecent(readRecent(), { kind, id }))); } catch { /* وضع خاص */ } };

let open = null;

export function openSearch() {
  if (open || !app.ctx.shopId || app.locked || app.account?.required) return;
  const ctx = actionCtx();
  const readOnly = app.license.compute().readOnly;
  const canMoney = app.canAny('sell', 'credit') && !readOnly;
  // الزبون الواقف يرى الشاشة: كنافذة اختيار الزبون، لا اسم حتى يُكتب حرفان، ومن الجوال آخر ثلاثة أرقام، ولا دين (domain/privacy.js)
  const prefs = readPrefs();
  const hidden = prefs.hideNames !== false, hideDebts = hidden || prefs.hideDebts === true;
  const data = {};
  let invoices = null, limit = 5, asks = false, close = () => {};
  const q = input({ type: 'search', class: 'input find-input', placeholder: 'زبون، صنف، تاجر، رقم فاتورة، أو شاشة', autocomplete: 'off', enterkeyhint: 'search', 'aria-label': 'ابحث في التطبيق كله' });
  const list = h('div', { class: 'find-list', 'aria-live': 'polite' });

  /** يغلق البحث ثم يفتح ما اختير، ويتذكره. */
  const go = (kind, id, fn) => () => { feedback.tap(); remember(kind, id); close(); fn(); };

  function rowOf(kind, x) {
    // الزر الرئيسي يفتح، وبجانبه عمل سريع واحد
    const line = (lead, title, sub, end, onclick, side = null) => h('div', { class: 'row find-row' },
      h('button', { class: 'find-main', type: 'button', onclick }, lead,
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, title), sub ? h('span', { class: 'row-sub' }, sub) : null), end), side);
    const act = (label, onclick, cls = '') => h('button', { class: `find-act ${cls}`.trim(), type: 'button', onclick }, label);
    if (kind === 'action') return line(h('span', { class: `find-ic hub-${x.tone}` }, h('span', { class: 'hub-ic' }, icon(x.icon, 22))), x.long || x.label, null, icon('chevron', 20, 'row-go'), go(kind, x.id, () => runAction(x)));
    if (kind === 'customer') {
      return line(h('span', { class: `avatar ${!hideDebts && x.balance > 0 ? 'owed' : ''}` }, x.name.trim().charAt(0)), x.name,
        hideDebts || !x.balance ? (x.phone ? num(hidden ? phoneTail(x.phone) : x.phone) : 'زبون') : [x.balance > 0 ? 'عليه ' : 'له عندك ', money(Math.abs(x.balance))], null,
        go(kind, x.id, () => openCustomer(x.id)),
        canMoney ? act('دفعة', go(kind, x.id, () => openCustomer(x.id, 'payment'))) : null);
    }
    if (kind === 'supplier') {
      return line(h('span', { class: 'row-ic' }, icon('truck', 22)), x.name, x.balance > 0 ? ['عليك له ', money(x.balance)] : 'تاجر', null, go(kind, x.id, () => navigate(`/suppliers/view?id=${x.id}`)),
        readOnly ? null : act('شراء', go(kind, x.id, () => navigate(`/inventory/purchase?supplier=${x.id}`))));
    }
    if (kind === 'product') {
      return line(productThumb(x, 44), x.name, [money(x.sell_price, x.currency), ' · عندك ', num(formatQty(x.qty)), ` ${unit(x.unit).short}`], null,
        go(kind, x.id, () => (app.can('products') && !readOnly ? navigate(`/products/edit?id=${x.id}`) : productMenu(x.id))),
        app.can('sell') && !readOnly ? act('بِعه', go(kind, x.id, () => navigate(`/sale?add=${x.id}`))) : null);
    }
    if (kind === 'serial') return line(h('span', { class: 'row-ic' }, icon('phone', 22)), num(x.serial), 'افتح بطاقة الجهاز: لمن بِيع ومتى', null, () => { feedback.tap(); close(); openSerial(x.serial); });
    return line(h('span', { class: 'row-ic' }, icon(x.type === 'purchase' ? 'truck' : 'receipt', 22)), [`${INVOICE_TITLES[x.type] || 'فاتورة'} `, num(x.number)], [num(dateTimeText(x.created_at)), x.status === 'void' ? ' · ملغاة' : ''], money(x.total, x.currency),
      go(kind, x.id, () => showReceipt(x.id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true })));
  }

  const group = (title, rows) => (rows.length ? h('section', { class: 'find-group' }, h('h3', { class: 'section-title' }, title), h('div', { class: 'list' }, ...rows)) : null);

  /** قبل الكتابة: آخر ما فتحته، ثم أعمال مقترحة. */
  function paintIdle() {
    const byId = { action: (id) => { const a = actionById(id); return a && allowedAction(a, ctx) ? a : null; } };
    for (const [kind, key] of [['customer', 'customers'], ['supplier', 'suppliers'], ['product', 'products']]) byId[kind] = (id) => (data[key] || []).find((x) => x.id === id);
    const recent = readRecent().filter((r) => !(hidden && r.kind === 'customer')).map((r) => { const x = byId[r.kind] && byId[r.kind](r.id); return x ? rowOf(r.kind, x) : null; }).filter(Boolean);
    const actions = [...new Set([...pinnedActions(readPrefs().pins, ctx), ...ACTIONS.filter((a) => allowedAction(a, ctx))])].slice(0, 12);
    fill(list, group('آخر ما فتحته', recent),
      h('section', { class: 'find-group' }, h('h3', { class: 'section-title' }, 'اذهب إلى'),
        h('div', { class: 'chips' }, ...actions.map((a) => h('button', { class: 'chip', type: 'button', onclick: go('action', a.id, () => runAction(a)) }, icon(a.icon, 18), a.label)))));
  }

  const askRow = (text) => (asks ? h('button', { class: 'row row-tap find-ask', type: 'button', onclick: () => { feedback.tap(); close(); openAssistant({ ask: text }); } },
    h('span', { class: 'row-ic' }, icon('bulb', 22)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'اسأل محاسبك'), h('span', { class: 'row-sub' }, `«${text}»`)), icon('chevron', 20, 'row-go')) : null);

  function paint() {
    const text = q.value.trim();
    if (!text) { paintIdle(); return; }
    if (/\d|[٠-٩]/.test(text) && !invoices) { // الفواتير كثيرة: تُقرأ عند أول رقم يُكتب
      invoices = [];
      app.db.invoices.orderBy('created_at').reverse().toArray().then((l) => { invoices = l.filter((i) => !i.deleted); paint(); }).catch((e) => console.warn(e));
    }
    const groups = findAll(text, { ...data, customers: hidden && text.length < PICKER_MIN ? [] : data.customers, invoices }, ctx, limit);
    fill(list, ...groups.map((g) => group(TITLES[g.kind], g.items.map((x) => rowOf(g.kind, x)))),
      groups.some((g) => g.items.length === limit) && limit === 5 ? h('button', { class: 'btn btn-text', type: 'button', onclick: () => { limit = 30; paint(); } }, 'نتائج أكثر') : null,
      groups.length ? null : h('p', { class: 'find-none' }, `لا شيء باسم «${text}»`),
      askRow(text));
  }

  const sheet = openSheet((c) => {
    close = c;
    return h('div', { class: 'find' }, h('div', { class: 'search-row find-row-top' }, icon('search', 22), q, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'إغلاق البحث', onclick: () => c() }, icon('x'))), list);
  }, { onClose: () => { open = null; document.body.classList.remove('chat-open'); } });
  sheet.el.classList.add('sheet-find');
  document.body.classList.add('chat-open'); // الكاميرا خلف الورقة لا تضيف أصنافًا (ui/scanner.js)
  open = sheet;
  q.addEventListener('input', () => { limit = 5; paint(); });
  // لوحة المفاتيح: الأسهم بين النتائج، و Enter يفتح الأولى
  sheet.el.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
    const items = [...list.querySelectorAll('.find-main,.find-ask')];
    const at = items.indexOf(document.activeElement);
    if (e.key === 'Enter') { if (document.activeElement === q && q.value.trim() && items[0]) { e.preventDefault(); items[0].click(); } return; }
    e.preventDefault();
    const next = e.key === 'ArrowDown' ? at + 1 : at - 1;
    if (next < 0) q.focus(); else if (items[next]) items[next].focus();
  });
  // على الجوال: التركيز فورًا حتى تفتح لوحة المفاتيح من الضغطة نفسها
  q.focus({ preventScroll: true });
  if (isWide()) setTimeout(() => q.focus(), 60);
  paintIdle();
  if (canAsk()) canSuggest().then((yes) => { asks = yes; if (yes && open === sheet && q.value.trim()) paint(); });
  Promise.all([app.customers.list(), app.can('purchases') ? app.inventory.suppliers() : [], app.products.list({ families: true }).then((l) => l.flatMap((p) => [p, ...(p.kids || [])]))])
    .then(([c, s, p]) => { data.customers = c; data.suppliers = s; data.products = p; if (open === sheet) paint(); });
}

/** خانة البحث كما تظهر في الرئيسية و«المزيد»: زر يفتح البحث. */
export function searchPill(text = isWide() ? 'ابحث عن زبون، صنف، تاجر، فاتورة، أو أي قسم' : 'ابحث عن أي شيء') {
  return h('button', { class: 'find-pill', type: 'button', onclick: () => { feedback.tap(); openSearch(); } }, icon('search', 22), h('span', null, text));
}
