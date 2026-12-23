// سجل التعديلات (لصاحب المحل وحده): من غيّر ماذا ومتى — أسعار، حذف، إلغاء فواتير، مخزون، درج، إعدادات. للقراءة فقط.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, emptyState } from '../../ui/components.js';
import { KINDS, filterTrail } from '../../domain/trail.js';
import { normalizeArabic } from '../../domain/product.js';
import { staffName } from '../../domain/staff.js';
import { localDay } from '../../domain/offers.js';
import { addDays } from '../../domain/dues.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { showReceipt } from '../sale/receipt.js';

const PERIODS = [['0', 'اليوم'], ['6', '7 أيام'], ['29', '30 يومًا'], ['89', '90 يومًا']];
const PAGE = 60;
const dayText = (day) => (day === localDay() ? 'اليوم' : day === addDays(localDay(), -1) ? 'أمس' : day.split('-').reverse().join('/'));

export async function renderTrail(el, params = {}) {
  let events = [], limit = PAGE, period = '6', by, text = '';
  let kind = KINDS.some(([k]) => k === params.kind) ? params.kind : 'all';
  const filters = h('div'), listEl = h('div');
  const search = input({ type: 'search', placeholder: 'ابحث: صنف، زبون، رقم فاتورة…', 'aria-label': 'ابحث في السجل', oninput: () => { text = search.value; limit = PAGE; paintList(); } });
  el.append(header('سجل التعديلات', { back: true }), h('div', { class: 'page' }, search, filters, listEl));
  const chips = (items, on, pick) => h('div', { class: 'chips chips-scroll' }, ...items.map(([k, l]) => h('button', { class: `chip ${on === k ? 'on' : ''}`, type: 'button', onclick: () => pick(k) }, l)));
  const st = () => app.shop?.settings?.staff || null;

  function paint() {
    const people = [...new Set(events.map((e) => e.by || null))];
    const has = new Set(events.map((e) => e.kind));
    fill(filters,
      chips(PERIODS, period, (k) => { period = k; limit = PAGE; load(); }),
      people.length > 1 || by !== undefined ? chips([[undefined, 'كل الأشخاص'], ...people.map((id) => [id, staffName(st(), id)])], by, (k) => { by = k; limit = PAGE; paint(); }) : null,
      chips(KINDS.filter(([k]) => k === 'all' || k === kind || has.has(k)), kind, (k) => { kind = k; limit = PAGE; paint(); }));
    paintList();
  }

  function paintList() {
    const shown = filterTrail(events, { kind, by, text, fold: normalizeArabic });
    if (!shown.length) {
      fill(listEl, emptyState('clipboard', events.length ? 'لا شيء بهذا الاختيار' : 'لا تعديلات في هذه المدة', 'يظهر هنا كل تغيير سعر، وحذف، وإلغاء فاتورة، وتصحيح كمية، وفتح درج بلا بيع — باسم من فعله ووقته.'));
      return;
    }
    const days = new Map();
    for (const e of shown.slice(0, limit)) { const d = localDay(new Date(e.at)); if (!days.has(d)) days.set(d, []); days.get(d).push(e); }
    fill(listEl, ...[...days].map(([d, list]) => h('div', { class: 'section' }, h('h2', { class: 'section-title' }, dayText(d)), h('div', { class: 'list' }, ...list.map(line)))),
      shown.length > limit ? button(`أظهر المزيد (${shown.length - limit})`, { kind: 'outline', block: true, onclick: () => { limit += PAGE; paintList(); } }) : null,
      h('p', { class: 'muted small' }, 'السجل لا يُعدَّل ولا يُحذف. وما عُدّل قبل الإصدار 1.47 يظهر منه الأسعار والفواتير الملغاة والمخزون فقط.'));
  }

  function line(e) {
    const open = e.invoice ? () => showReceipt(e.invoice) : e.to ? () => navigate(e.to) : null;
    const time = new Date(e.at);
    return h(open ? 'button' : 'div', { class: `row trail-row ${open ? 'row-tap' : ''} ${e.tone ? `row-${e.tone}` : ''}`, type: open ? 'button' : null, onclick: open },
      h('span', { class: 'row-ic' }, icon(e.icon, 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, e.title), ...e.lines.map((t) => h('span', { class: 'row-sub' }, t)),
        h('span', { class: 'row-sub trail-who' }, staffName(st(), e.by), ' · ', num(`${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`))));
  }

  async function load() {
    const from = addDays(localDay(), -Number(period)).split('-').map(Number);
    events = await app.trail.events(new Date(from[0], from[1] - 1, from[2]).toISOString());
    paint();
  }
  await load();
  return bus.on('data', (e) => { if (e.source === 'remote' && ['audit_log', 'price_history', 'movements', 'customer_entries', 'cash_sessions'].some((t) => e.tables.includes(t))) load(); });
}
