// طلبيات التجار: تكتب ما ينقصك وترسله على واتساب فيبقى محفوظًا، وحين تصل البضاعة ترى ما وصل وما نقص منها.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, emptyState, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatQty, qtyValue, parseQty, QTY_SCALE } from '../../domain/units.js';
import { supplyItem, supplyText, missingText, SUPPLY_STATE, progressText, supplyDueText, itemQtyText, unitText } from '../../domain/supply.js';
import { suggestedOrderQty } from '../../domain/inventory.js';
import { addDays } from '../../domain/dues.js';
import { localDay } from '../../domain/offers.js';
import { whatsappLink } from '../../domain/ledger.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { openLink } from '../customers/customers.js';
import { showReceipt } from '../sale/receipt.js';
import { pickSupplier } from './suppliers.js';
import { pickProduct } from './hub.js';

const dayText = (d) => String(d).slice(0, 10).split('-').reverse().join('/');
const errText = (e) => (e.errors && Object.values(e.errors)[0]) || 'تعذّر الحفظ';
const TONE = { waiting: 'info', part: 'warn', done: 'ok', closed: '', cancelled: '' };
const stateChip = (p) => h('span', { class: `state-chip ${TONE[p.state]}` }, SUPPLY_STATE[p.state]);

async function send(o) {
  const s = await app.inventory.supplier(o.supplier_id);
  openLink(whatsappLink(s?.phone, supplyText({ shopName: app.shop.name, supplierName: o.supplier_name || '', number: o.number, items: o.items, due: o.due_date, note: o.note })));
}

/**
 * ورقة الطلبية: جديدة أو تعديل مفتوحة (order). items: [{ p, pack, qty (بوحدتها), on }].
 * supplier معروف (من صفحته) أو يُختار هنا. onSaved(order).
 */
export function supplySheet({ order = null, supplier = null, items = [], onSaved = null } = {}) {
  let who = supplier;
  let list = items.map((x) => ({ on: true, pack: null, ...x }));
  let due = order?.due_date || null;
  let busy = false;
  const whoEl = h('div');
  const rows = h('div', { class: 'list supply-items' });
  const dueInput = input({ type: 'date', dir: 'ltr', value: due || '', min: localDay(), onchange: () => { due = dueInput.value || null; paintDue(); } });
  const dueChips = h('div', { class: 'chips' });
  const note = input({ value: order?.note || '', maxlength: 200, placeholder: 'مثال: نفس نوع المرة الماضية (اختياري)', autocomplete: 'off' });

  const paintWho = () => fill(whoEl, h('button', { class: 'row row-tap supply-who', type: 'button', disabled: !!order, onclick: async () => {
    const s = await pickSupplier({ title: 'ممّن تطلب؟' });
    if (s) { who = { id: s.id, name: s.name, phone: s.phone }; paintWho(); }
  } }, h('span', { class: 'row-ic' }, icon('truck', 20)),
  h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, who ? who.name : 'اختر التاجر'), h('span', { class: 'row-sub' }, who ? 'تُرسل إليه الطلبية' : 'ممّن تطلب هذه البضاعة؟')),
  order ? null : h('span', { class: 'link-btn' }, who ? 'غيّر' : 'اختر')));
  const paintDue = () => {
    const today = localDay();
    dueInput.value = due || '';
    fill(dueChips, ...[['غدًا', 1], ['بعد يومين', 2], ['بعد أسبوع', 7]].map(([label, n]) => h('button', { class: `chip ${due === addDays(today, n) ? 'on' : ''}`, type: 'button', onclick: () => { due = addDays(today, n); paintDue(); } }, label)),
      h('button', { class: `chip ${due ? '' : 'on'}`, type: 'button', onclick: () => { due = null; paintDue(); } }, 'بلا موعد'));
  };
  function rowEl(it) {
    const q = input({ class: 'stepper-val stepper-in num', dir: 'ltr', inputmode: 'decimal', value: qtyValue(it.qty), 'aria-label': `كمية ${it.p.name}`,
      onchange: () => { const v = parseQty(q.value || ''); if (v > 0) { it.qty = v; it.on = true; } paintRows(); }, onfocus: () => q.select() });
    const step = (d) => { it.qty = Math.max(QTY_SCALE, it.qty + d); it.on = true; paintRows(); };
    const swap = () => { // قطعة ↔ كرتونة: الكمية نفسها تقريبًا بالوحدة الأخرى
      const pack = it.pack ? null : it.p.pack;
      const base = Math.round((it.qty * (it.pack ? it.pack.factor : QTY_SCALE)) / QTY_SCALE);
      it.qty = pack ? Math.max(1, Math.ceil(base / pack.factor)) * QTY_SCALE : base;
      it.pack = pack; paintRows();
    };
    return h('div', { class: `row supply-item ${it.on ? '' : 'row-muted'}` },
      h('button', { class: `check ${it.on ? 'on' : ''}`, type: 'button', 'aria-label': `${it.on ? 'استثنِ' : 'أضف'} ${it.p.name}`, onclick: () => { it.on = !it.on; paintRows(); } }, it.on ? icon('check', 18) : null),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, it.p.name),
        h('span', { class: 'row-sub' }, 'عندك ', num(formatQty(it.p.qty || 0)), it.p.pack ? [' · ', h('button', { class: 'link-btn', type: 'button', onclick: swap }, `بـ${it.pack ? it.pack.name : unitText(it.p.unit)} — غيّر`)] : ` ${unitText(it.p.unit)}`)),
      h('div', { class: 'stepper' },
        h('button', { type: 'button', 'aria-label': 'إنقاص', onclick: () => step(-QTY_SCALE) }, icon('minus', 18)), q,
        h('button', { type: 'button', 'aria-label': 'زيادة', onclick: () => step(QTY_SCALE) }, icon('plus', 18))));
  }
  const paintRows = () => fill(rows, ...list.map(rowEl));
  async function add() {
    const p = await pickProduct({ title: 'أضف صنفًا إلى الطلبية' });
    if (!p) return;
    const at = list.find((x) => x.p.id === p.id);
    if (at) at.on = true;
    else { const full = (await app.products.list()).find((x) => x.id === p.id) || p; list = [...list, startItem(full, null)]; }
    paintRows();
    rows.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }
  paintWho(); paintRows(); paintDue();
  openSheet((close) => {
    async function save(sent) {
      if (busy) return;
      if (!who) { const s = await pickSupplier({ title: 'ممّن تطلب؟' }); if (!s) return; who = { id: s.id, name: s.name, phone: s.phone }; paintWho(); }
      const chosen = list.filter((x) => x.on).map((x) => supplyItem(x.p, { pack: x.pack, qty: x.qty }));
      if (!chosen.length) { feedback.error(); toast('حدّد صنفًا واحدًا على الأقل', { kind: 'error' }); return; }
      busy = true;
      try {
        const o = await app.supply.save({ id: order?.id || null, supplier: who, items: chosen, due_date: due, note: note.value }, { sent });
        feedback.ok(); close();
        if (sent) send(o);
        toast(sent ? `حُفظت الطلبية ${o.number} — تجدها في «طلبيات التجار» حين تصل` : `حُفظت الطلبية ${o.number}`, { kind: 'ok', ms: 4000 });
        if (onSaved) onSaved(o);
      } catch (e) { console.error(e); feedback.error(); toast(errText(e), { kind: 'error' }); } finally { busy = false; }
    }
    return h('div', { class: 'supply-form' }, h('div', { class: 'list' }, whoEl), rows,
      button('أضف صنفًا', { kind: 'outline', icon: 'plus', block: true, onclick: add }),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'متى تصل؟ (نذكّرك إن تأخرت)'), dueChips, dueInput),
      field('ملاحظة للتاجر', note),
      h('div', { class: 'rc-actions' },
        h('button', { class: 'btn btn-wa btn-lg btn-block', type: 'button', onclick: () => save(true) }, icon('chat', 22), h('span', null, 'احفظ وأرسل على واتساب')),
        button('احفظ بلا إرسال', { kind: 'text', block: true, onclick: () => save(false) })));
  }, { title: order ? `تعديل الطلبية ${order.number}` : 'طلبية للتاجر' });
}

/** بند يبدأ به الصنف: بالكرتونة إن كان يصل كراتين. base: الكمية بالوحدة الأساسية، أو null = المقترحة. */
export function startItem(p, base, on = true) {
  const want = base || suggestedOrderQty(p);
  const pack = p.pack && want >= p.pack.factor / 2 ? p.pack : null;
  return { p, pack, qty: pack ? Math.max(1, Math.ceil(want / pack.factor)) * QTY_SCALE : want, on };
}
/** من المساعد والتنبيهات: list = [{ p, qty (بالوحدة الأساسية) }]. */
export async function openReorder(list) {
  const full = new Map((await app.products.list()).map((p) => [p.id, p]));
  supplySheet({ items: list.map((x) => startItem(full.get(x.p.id) || x.p, x.qty)), onSaved: (o) => navigate(`/inventory/orders/view?id=${o.id}`) });
}
/** طلبية لتاجر معروف: ما تشتريه منه عادة، والناقص منه محدّد. */
export async function orderFrom(supplier, onSaved = null) {
  const [products, soon] = await Promise.all([app.products.list(), app.inventory.assistant().then((r) => new Map(r.soon.map((x) => [x.p.id, x.qty])))]);
  const usual = await app.supply.usual(supplier.id, products);
  const items = usual.map((x) => {
    const low = soon.has(x.p.id) || x.p.qty <= 0;
    const it = soon.has(x.p.id) && !x.pack ? startItem(x.p, soon.get(x.p.id)) : { p: x.p, pack: x.pack, qty: Math.max(QTY_SCALE, x.qty) };
    return { ...it, on: low };
  }).sort((a, b) => Number(b.on) - Number(a.on));
  supplySheet({ supplier, items, onSaved: onSaved || ((o) => navigate(`/inventory/orders/view?id=${o.id}`)) });
}

const orderRow = (o, today, { named = true } = {}) => {
  const late = o.progress.open && o.due_date && o.due_date <= today;
  return h('button', { class: `row row-tap ${late ? 'row-warn' : ''}`, type: 'button', onclick: () => navigate(`/inventory/orders/view?id=${o.id}`) },
    h('span', { class: 'row-ic' }, icon('truck', 20)),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, named ? o.supplier_name || 'تاجر' : ['طلبية ', num(o.number)]),
      h('span', { class: 'row-sub' }, named ? [num(o.number), ' · '] : null, o.progress.state === 'part' ? progressText(o.progress) : `${o.progress.ordered} ${o.progress.ordered > 10 ? 'صنفًا' : 'أصناف'}`,
        o.progress.open && o.due_date ? ` · ${supplyDueText(o, today)}` : '')),
    stateChip(o.progress));
};
/** بطاقة الطلبيات المفتوحة في صفحة التاجر، أو null. */
export function openSupplies(orders) {
  const open = orders.filter((o) => o.progress.open);
  return open.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'طلبيات لم تصل كاملة'), h('div', { class: 'list' }, ...open.map((o) => orderRow(o, localDay(), { named: false })))) : null;
}

// ============ القائمة ============
export function renderSupplies(el) {
  let all = [];
  let tab = 'open';
  const chips = h('div', { class: 'chips acc-filter' });
  const body = h('div');
  const fresh = async () => { const s = await pickSupplier({ title: 'ممّن تطلب؟' }); if (s) orderFrom({ id: s.id, name: s.name, phone: s.phone }); };
  el.append(header('طلبيات التجار', { back: true }), h('div', { class: 'page' }, button('طلبية جديدة', { block: true, size: 'lg', icon: 'plus', onclick: fresh }), chips, body));

  function paint() {
    const today = localDay();
    const open = all.filter((o) => o.progress.open);
    const list = tab === 'open' ? open : all.filter((o) => !o.progress.open);
    fill(chips, ...[['open', 'لم تصل كاملة', open.length], ['past', 'المنتهية', all.length - open.length]].map(([k, label, n]) => h('button', { class: `chip ${tab === k ? 'on' : ''}`, type: 'button', onclick: () => { tab = k; paint(); } }, label, ' ', num(String(n)))));
    if (!list.length) {
      fill(body, tab === 'open' ? emptyState('truck', 'لا طلبيات تنتظر وصولها', 'اكتب ما تريده من التاجر وأرسله له على واتساب. تبقى الطلبية محفوظة هنا، وحين تصل البضاعة ترى ما وصل وما نقص.') : emptyState('check', 'لا طلبيات منتهية', 'كل طلبية وصلت كاملة أو أُغلقت تجدها هنا.'));
      return;
    }
    fill(body, isWide() ? dataTable({
      rows: list, onRow: (o) => navigate(`/inventory/orders/view?id=${o.id}`),
      columns: [
        { key: 'number', label: 'الرقم', by: (o) => o.seq, cell: (o) => num(o.number) },
        { key: 'who', label: 'التاجر', grow: true, by: (o) => o.supplier_name || '', cell: (o) => o.supplier_name || '—' },
        { key: 'date', label: 'التاريخ', by: (o) => o.created_at, cell: (o) => num(dayText(localDay(new Date(o.created_at)))) },
        { key: 'due', label: 'موعد الوصول', by: (o) => o.due_date || '', cell: (o) => (o.due_date ? num(dayText(o.due_date)) : h('span', { class: 'muted' }, '—')) },
        { key: 'got', label: 'وصل كاملًا', by: (o) => o.progress.complete, cell: (o) => num(`${o.progress.complete} / ${o.progress.ordered}`) },
        { key: 'state', label: 'الحالة', by: (o) => SUPPLY_STATE[o.progress.state], cell: (o) => stateChip(o.progress) },
      ],
    }) : h('div', { class: 'list' }, ...list.map((o) => orderRow(o, today))));
  }
  async function load() { all = await app.supply.list(); paint(); }
  load();
  return bus.on('data', (e) => { if (e.tables.includes('supplier_orders') || e.tables.includes('invoices')) load(); });
}

// ============ طلبية واحدة ============
export async function renderSupply(el, params) {
  const body = h('div');
  el.append(header('طلبية', { back: true }), h('div', { class: 'page' }, body));
  let o = null;

  async function edit() {
    const products = new Map((await app.products.list()).map((p) => [p.id, p]));
    const items = o.items.filter((it) => products.has(it.product_id)).map((it) => { const p = products.get(it.product_id); return { p, pack: it.unit_id ? { id: it.unit_id, name: it.unit, factor: it.factor } : null, qty: it.qty }; });
    supplySheet({ order: o, supplier: { id: o.supplier_id, name: o.supplier_name }, items, onSaved: load });
  }
  const act = (fn, msg, back = null) => async () => {
    try { await fn(); feedback.ok(); await load(); toast(msg, { kind: 'ok', undo: back ? async () => { await back(); await load(); } : null }); } catch (e) { feedback.error(); toast(errText(e), { kind: 'error' }); }
  };
  async function askMissing() {
    const s = await app.inventory.supplier(o.supplier_id);
    openLink(whatsappLink(s?.phone, missingText({ shopName: app.shop.name, supplierName: o.supplier_name || '', number: o.number, progress: o.progress })));
  }
  async function resend() { await app.supply.markSent(o.id); send(o); }

  function paint() {
    if (!o) { fill(body, emptyState('truck', 'الطلبية غير موجودة', '')); return; }
    const p = o.progress;
    const today = localDay();
    const reopen = () => app.supply.reopen(o.id);
    fill(body,
      h('div', { class: 'card supply-head' },
        h('div', { class: 'supply-title' }, h('button', { class: 'link-btn', type: 'button', onclick: () => navigate(`/suppliers/view?id=${o.supplier_id}`) }, o.supplier_name || 'تاجر'), stateChip(p)),
        h('div', { class: 'muted small' }, num(o.number), ' · كُتبت ', num(dayText(localDay(new Date(o.created_at)))), o.sent_at ? ' · أُرسلت' : ' · لم تُرسل بعد'),
        o.due_date && p.open ? h('div', { class: o.due_date <= today ? 'owed' : 'muted small' }, supplyDueText(o, today)) : null,
        o.note ? h('div', { class: 'muted small' }, o.note) : null),
      p.open ? h('div', { class: 'supply-acts' },
        button(p.state === 'part' ? 'وصل الباقي' : 'وصلت البضاعة', { icon: 'check', size: 'lg', block: true, onclick: () => navigate(`/inventory/purchase?order=${o.id}`) }),
        button('امسح ما وصل صنفًا صنفًا', { kind: 'outline', icon: 'scan', block: true, onclick: () => navigate(`/inventory/purchase?order=${o.id}&scan=1`) })) : null,
      h('div', { class: 'section' }, h('h2', { class: 'section-title' }, `الأصناف (${p.ordered})`),
        h('div', { class: 'list' }, ...p.rows.map((r) => h('div', { class: 'row' },
          h('span', { class: `row-ic ${r.left ? '' : 'ok'}` }, icon(r.left ? 'box' : 'check', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.item.name),
            h('span', { class: 'row-sub' }, 'طلبت ', itemQtyText(r.item), r.got ? [' · وصل ', num(formatQty(r.got))] : null)),
          r.left ? (p.state === 'waiting' ? null : h('span', { class: 'row-end owed' }, 'بقي ', num(formatQty(r.left))))
            : r.over ? h('span', { class: 'row-end' }, 'زيادة ', num(formatQty(r.over))) : null)),
        ...p.extras.map((x) => h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('plus', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, x.name), h('span', { class: 'row-sub' }, 'لم تطلبه')), h('span', { class: 'row-end' }, 'وصل ', num(formatQty(x.qty))))))),
      o.invoices.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'فواتير الشراء التي وصلت بها'),
        h('div', { class: 'list' }, ...o.invoices.map((i) => h('button', { class: 'row row-tap', type: 'button', onclick: () => showReceipt(i.id, { doneLabel: 'إغلاق', doneIcon: 'x' }) },
          h('span', { class: 'row-ic' }, icon('receipt', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, num(i.number)), h('span', { class: 'row-sub' }, num(dayText(localDay(new Date(i.created_at)))))))))) : null,
      h('div', { class: 'mini-actions' }, ...[
        p.state === 'part' ? ['chat', 'اسأله عن الناقص', askMissing] : p.open ? ['chat', o.sent_at ? 'أرسلها مرة أخرى' : 'أرسلها واتساب', resend] : null,
        p.open ? ['edit', 'عدّل الطلبية', edit] : null,
        p.state === 'part' ? ['x', 'الباقي لن يصل', act(() => app.supply.close(o.id), 'أُغلقت الطلبية على ما وصل', reopen)] : null,
        p.state === 'waiting' ? ['x', 'ألغِ الطلبية', act(() => app.supply.cancel(o.id), 'أُلغيت الطلبية', reopen)] : null,
        p.state === 'closed' || p.state === 'cancelled' ? ['undo', 'أعد فتحها', act(reopen, 'الطلبية مفتوحة من جديد')] : null,
        p.open ? null : ['clipboard', 'اطلب مثلها', async () => {
          const products = new Map((await app.products.list()).map((x) => [x.id, x]));
          supplySheet({ supplier: { id: o.supplier_id, name: o.supplier_name }, items: o.items.filter((it) => products.has(it.product_id)).map((it) => ({ p: products.get(it.product_id), pack: it.unit_id ? { id: it.unit_id, name: it.unit, factor: it.factor } : null, qty: it.qty })), onSaved: (n) => navigate(`/inventory/orders/view?id=${n.id}`) });
        }],
      ].filter(Boolean).map(([ic, label, fn]) => h('button', { class: 'mini-btn', type: 'button', onclick: fn }, icon(ic, 20), h('span', null, label)))));
  }
  async function load() { o = await app.supply.get(params.id); paint(); }
  await load();
  return bus.on('data', (e) => { if (e.tables.includes('supplier_orders') || e.tables.includes('invoices')) load(); });
}
