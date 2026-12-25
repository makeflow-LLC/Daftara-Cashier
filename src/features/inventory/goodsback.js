// «ماذا أرجّع؟»: ما بقي عندك من فواتير الشراء، وما يقبل التاجر إرجاعه وحتى متى، وما لن يُباع قبل موعده.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, emptyState, dataTable, money } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatQty } from '../../domain/units.js';
import { formatMoney } from '../../domain/currency.js';
import { TERM_MODES, DAY_CHOICES, BEFORE_CHOICES, termsText, deadlineText, canReturn, worthReturning, missingTerms, askSupplierText } from '../../domain/goodsback.js';
import { whatsappLink } from '../../domain/ledger.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { openLink } from '../customers/customers.js';
import { purchaseReturnSheet } from './purchase-return.js';

const dayText = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });
const errText = (e) => (e.errors && Object.values(e.errors)[0]) || 'تعذّر الحفظ';
const TONE = { soon: 'warn', ok: 'ok', ask: 'info', late: '', no: '' };
const cur = () => app.shop?.base_currency || 'ILS';
const chip = (on, label, onclick) => h('button', { class: `chip ${on ? 'on' : ''}`, type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick }, label);

/** ورقة شرط التاجر: هل يقبل الإرجاع، وخلال كم يوم، وقبل انتهاء الصلاحية بكم. */
export function termsSheet(supplier, onDone = null) {
  const t = { mode: 'days', days: 14, before: null, note: '', ...(app.goodsBack.terms(supplier.id) || {}) };
  let busy = false;
  const body = h('div');
  const days = input({ inputmode: 'numeric', dir: 'ltr', value: t.days || '', 'aria-label': 'عدد الأيام', oninput: () => { t.days = parseInt(days.value, 10) || null; paint(); } });
  const before = input({ inputmode: 'numeric', dir: 'ltr', value: t.before || '', placeholder: 'اختياري', 'aria-label': 'أيام قبل انتهاء الصلاحية', oninput: () => { t.before = parseInt(before.value, 10) || null; paint(); } });
  const note = input({ value: t.note || '', maxlength: 120, placeholder: 'مثال: بشرط أن تكون الكرتونة مغلقة', autocomplete: 'off' });
  const dayChips = h('div', { class: 'chips' }), beforeChips = h('div', { class: 'chips' }), modes = h('div', { class: 'chips' });
  const daysBox = h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'خلال كم يوم من الشراء؟'), dayChips, days);
  const beforeBox = h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'وقبل انتهاء الصلاحية بكم يوم؟'), beforeChips, before);
  function paint() {
    fill(modes, ...TERM_MODES.map((m) => chip(t.mode === m.id, m.label, () => { t.mode = m.id; paint(); })));
    fill(dayChips, ...DAY_CHOICES.map((n) => chip(t.days === n, `${n} يومًا`.replace('7 يومًا', '7 أيام'), () => { t.days = n; days.value = n; paint(); })));
    fill(beforeChips, chip(!t.before, 'لا يشترط', () => { t.before = null; before.value = ''; paint(); }),
      ...BEFORE_CHOICES.map((n) => chip(t.before === n, `${n} يومًا`.replace('7 يومًا', '7 أيام'), () => { t.before = n; before.value = n; paint(); })));
    daysBox.hidden = t.mode !== 'days';
    beforeBox.hidden = t.mode === 'no' || !app.feature('expiry');
  }
  paint();
  fill(body, h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'هل يقبل إرجاع البضاعة؟'), modes), daysBox, beforeBox, field('ملاحظة (اختياري)', note));
  openSheet((close) => {
    const save = async (value) => {
      if (busy) return;
      busy = true;
      try {
        await app.goodsBack.setTerms(supplier.id, value);
        feedback.ok(); close();
        toast(value ? `حُفظ: ${termsText(app.goodsBack.terms(supplier.id))}` : 'أُزيل شرط الإرجاع', { kind: 'ok' });
        if (onDone) onDone();
      } catch (e) { feedback.error(); toast(errText(e), { kind: 'error' }); } finally { busy = false; }
    };
    return h('div', null, body, h('div', { class: 'rc-actions' },
      button('احفظ', { block: true, size: 'lg', onclick: () => save({ ...t, note: note.value }) }),
      app.goodsBack.terms(supplier.id) ? button('أزِل الشرط', { kind: 'text', block: true, onclick: () => save(null) }) : null));
  }, { title: `إرجاع البضاعة لـ ${supplier.name}` });
}

function rowSheet(r, reload) {
  const line = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('b', null, v));
  openSheet((close) => h('div', null,
    h('div', { class: 'card gb-card' },
      line('التاجر', r.supplier.name),
      line('اشتريته', [num(dayText(r.at)), ' · فاتورة ', num(r.number)]),
      line('بقي عندك منه', num(formatQty(r.left))),
      line('قيمته', money(r.worth, cur())),
      r.expiry ? line('ينتهي', num(r.expiry.split('-').reverse().join('/'))) : null,
      line('شرط التاجر', termsText(r.terms)),
      r.terms?.note ? line('ملاحظة', r.terms.note) : null,
      line('الإرجاع', deadlineText(r.v))),
    r.extra ? h('p', { class: 'gb-tip' }, icon('bulb', 18), h('span', null, `بسرعة بيعه الحالية لن يُباع منه نحو ${formatQty(r.extra)} قبل الموعد. أرجِعها الآن فتستردّ ${formatMoney(r.extraWorth, cur())}.`)) : null,
    h('div', { class: 'rc-actions' },
      canReturn(r) || r.v.state === 'ask' ? button('أرجِعه الآن', { block: true, size: 'lg', icon: 'undo', onclick: () => { close(); purchaseReturnSheet(r.invoice_id, reload); } }) : null,
      h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: () => openLink(whatsappLink(r.supplier.phone, askSupplierText({ shopName: app.shop.name, supplierName: r.supplier.name, items: [{ ...r, qty: r.extra || r.left }] }))) }, icon('chat', 20), h('span', null, 'اسأل التاجر على واتساب')),
      button(r.terms ? 'غيّر شرط التاجر' : 'اكتب شرط التاجر', { kind: 'outline', block: true, onclick: () => { close(); termsSheet(r.supplier, reload); } }),
      r.v.state === 'late' || r.v.state === 'no' ? button('أرجِعه على كل حال', { kind: 'text', block: true, onclick: () => { close(); purchaseReturnSheet(r.invoice_id, reload); } }) : null)), { title: r.p.name });
}

export function renderGoodsBack(el, params) {
  let rows = null;
  let tab = params?.tab || null;
  const supplierId = params?.supplier || null;
  const top = h('div'), chips = h('div', { class: 'chips acc-filter' }), body = h('div');
  el.append(header('ماذا أرجّع؟', { back: true }), h('div', { class: 'page' }, top, chips, body));

  const sub = (r) => [supplierId ? null : `${r.supplier.name} · `, 'بقي ', num(formatQty(r.left)), ' · ', deadlineText(r.v)];
  function paint() {
    if (!rows) return;
    const now = worthReturning(rows);
    const lists = { now, can: rows.filter(canReturn), ask: rows.filter((r) => r.v.state === 'ask'), no: rows.filter((r) => r.v.state === 'late' || r.v.state === 'no') };
    if (!tab || !lists[tab]) tab = now.length ? 'now' : lists.can.length ? 'can' : lists.ask.length ? 'ask' : 'now';
    const list = lists[tab];
    const missing = missingTerms(rows);
    const save = now.reduce((a, r) => a + r.extraWorth, 0);
    fill(top,
      now.length ? h('div', { class: 'balance-card owed gb-hero' }, h('div', { class: 'hero-label' }, 'لن يُباع قبل موعد إرجاعه'), h('div', { class: 'hero-value' }, money(save, cur())),
        h('div', { class: 'hero-mini-label' }, 'أرجِعه الآن بدل أن يبقى على الرف')) : null,
      missing.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'هل يقبل هؤلاء الإرجاع؟'),
        h('div', { class: 'list' }, ...missing.slice(0, 4).map((x) => h('button', { class: 'row row-tap', type: 'button', onclick: () => termsSheet(x.supplier, load) },
          h('span', { class: 'row-ic' }, icon('truck', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, x.supplier.name), h('span', { class: 'row-sub' }, 'عندك من بضاعته ', money(x.worth, cur()))),
          h('span', { class: 'link-btn' }, 'اكتب شرطه'))))) : null);
    chips.hidden = !rows.length;
    fill(chips, ...[['now', 'أرجِعه الآن'], ['can', 'يُرجَع'], ['ask', 'لم يُحدَّد'], ['no', 'لا يُرجَع']].map(([k, label]) => h('button', { class: `chip ${tab === k ? 'on' : ''}`, type: 'button', onclick: () => { tab = k; paint(); } }, `${label} `, num(lists[k].length))));
    if (!rows.length) { fill(body, emptyState('undo', 'لا بضاعة من فواتير شراء', 'حين تسجّل شراء بضاعة من تاجر، ترى هنا ما بقي منها وحتى متى يقبل إرجاعها.')); return; }
    if (!list.length) {
      fill(body, emptyState('check', tab === 'now' ? 'لا شيء يستعجل إرجاعه' : 'لا شيء هنا', tab === 'now' ? 'ما عندك يُباع قبل موعد إرجاعه، أو لم تكتب شروط التجار بعد.' : ''));
      return;
    }
    const open = (r) => rowSheet(r, load);
    fill(body, isWide() ? dataTable({
      rows: list, onRow: open,
      columns: [
        { key: 'name', label: 'الصنف', grow: true, by: (r) => r.p.name, cell: (r) => r.p.name },
        { key: 'who', label: 'التاجر', by: (r) => r.supplier.name, cell: (r) => r.supplier.name },
        { key: 'at', label: 'اشتريته', by: (r) => r.at, cell: (r) => num(dayText(r.at)) },
        { key: 'left', label: 'بقي', num: true, by: (r) => r.left, cell: (r) => num(formatQty(r.left)) },
        { key: 'worth', label: 'قيمته', num: true, by: (r) => r.worth, cell: (r) => money(r.worth, cur()) },
        { key: 'extra', label: 'لن يُباع', num: true, by: (r) => r.extra, cell: (r) => (r.extra ? num(formatQty(r.extra)) : '—') },
        { key: 'until', label: 'الإرجاع', by: (r) => r.v.deadline || '', cell: (r) => h('span', { class: `state-chip ${TONE[r.v.state]}` }, deadlineText(r.v)) },
      ],
    }) : h('div', { class: 'list' }, ...list.map((r) => h('button', { class: `row row-tap ${r.v.state === 'soon' ? 'row-warn' : ''}`, type: 'button', onclick: () => open(r) },
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.p.name), h('span', { class: 'row-sub' }, ...sub(r))),
      h('span', { class: 'row-end two' }, money(tab === 'now' ? r.extraWorth : r.worth, cur()), tab === 'now' ? h('span', { class: 'row-sub' }, 'أرجِع ', num(formatQty(r.extra))) : null)))));
  }
  const load = async () => { rows = await app.goodsBack.list({ supplierId }); paint(); };
  load();
  const offs = [bus.on('data', (e) => { if (e.tables.some((t) => t === 'stock' || t === 'movements' || t === 'invoices' || t === 'suppliers')) load(); }), bus.on('shop', load)];
  return () => offs.forEach((f) => f());
}
