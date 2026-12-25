// سجل الحركات (لصاحب المحل وحده): كل ما جرى على الكاشير آخر عشرة أيام — من، وماذا، ومتى — ومعه سجل التعديلات والحذف لمدة أطول. للقراءة فقط.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, emptyState, money } from '../../ui/components.js';
import { KINDS, filterTrail } from '../../domain/trail.js';
import { removedByPerson } from '../../domain/removed.js';
import { invoicesText } from '../../domain/terms.js';
import { MOVE_GROUPS, MOVES_DAYS } from '../../domain/moves.js';
import { normalizeArabic } from '../../domain/product.js';
import { staffName } from '../../domain/staff.js';
import { localDay, AR_DATE } from '../../domain/offers.js';
import { addDays } from '../../domain/dues.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { showReceipt } from '../sale/receipt.js';

// كل قسم ومدده: [أيام قبل اليوم، الاسم، يوم واحد؟]
const MODES = {
  moves: { label: 'كل الحركات', periods: [[String(MOVES_DAYS - 1), `آخر ${MOVES_DAYS} أيام`], ['0', 'اليوم'], ['1', 'أمس', true]] },
  edits: { label: 'التعديلات والحذف', periods: [['0', 'اليوم'], ['6', '7 أيام'], ['29', '30 يومًا'], ['89', '90 يومًا']] },
};
const TONE = { sale: 'green', cart: 'red', money: 'blue', debt: 'pink', purchase: 'violet', add: 'teal', stock: 'teal', cash: 'amber', delete: 'red', price: 'amber', invoice: 'amber', edit: 'gray', settings: 'gray', transfer: 'blue' };
const PAGE = 60;
const two = (n) => String(n).padStart(2, '0');
function dayText(day) {
  const [y, m, d] = day.split('-').map(Number);
  const long = new Date(y, m - 1, d).toLocaleDateString(AR_DATE, { weekday: 'long', day: 'numeric', month: 'long' });
  return day === localDay() ? `اليوم — ${long}` : day === addDays(localDay(), -1) ? `أمس — ${long}` : long;
}

export async function renderTrail(el, params = {}) {
  // رابط بنوع معيّن (من المساعد) يقصد سجل التعديلات
  let mode = KINDS.some(([k]) => k !== 'all' && k === params.kind) ? 'edits' : 'moves';
  let events = [], limit = PAGE, period = mode === 'moves' ? MODES.moves.periods[0][0] : '6', by, text = '';
  let kind = mode === 'edits' ? params.kind : 'all';
  const filters = h('div'), listEl = h('div', { class: 'moves' }), tabs = h('div', { class: 'seg', role: 'tablist' });
  const search = input({ type: 'search', placeholder: 'ابحث: صنف، زبون، رقم فاتورة…', 'aria-label': 'ابحث في السجل', oninput: () => { text = search.value; limit = PAGE; paintList(); } });
  el.append(header('سجل الحركات', { back: true }), h('div', { class: 'page' }, tabs, search, filters, listEl));
  const chips = (items, on, pick) => h('div', { class: 'chips chips-scroll' }, ...items.map(([k, l]) => h('button', { class: `chip ${on === k ? 'on' : ''}`, type: 'button', 'aria-pressed': on === k ? 'true' : 'false', onclick: () => pick(k) }, l)));
  const st = () => app.shop?.settings?.staff || null;
  const who = (id) => (id === undefined ? 'غير مسجّل' : staffName(st(), id));
  const inGroup = (e) => { const g = MOVE_GROUPS.find(([k]) => k === kind); return !g || !g[2] || g[2].includes(e.kind); };

  function paintTabs() {
    fill(tabs, ...Object.entries(MODES).map(([k, x]) => h('button', { class: `seg-btn ${mode === k ? 'on' : ''}`, type: 'button', role: 'tab', 'aria-selected': mode === k ? 'true' : 'false', onclick: () => {
      if (mode === k) return;
      mode = k; kind = 'all'; by = undefined; limit = PAGE; period = k === 'moves' ? x.periods[0][0] : '6';
      paintTabs(); load();
    } }, x.label)));
  }

  function paint() {
    const people = [...new Set(events.filter((e) => e.by !== undefined).map((e) => e.by || null))];
    const has = new Set(events.map((e) => e.kind));
    const kinds = mode === 'moves' ? MOVE_GROUPS.filter(([k, , set]) => k === 'all' || k === kind || set.some((x) => has.has(x))) : KINDS.filter(([k]) => k === 'all' || k === kind || has.has(k));
    fill(filters,
      chips(MODES[mode].periods, period, (k) => { period = k; limit = PAGE; load(); }),
      people.length > 1 || by !== undefined ? chips([[undefined, 'كل الأشخاص'], ...people.map((id) => [id, staffName(st(), id)])], by, (k) => { by = k; limit = PAGE; paint(); }) : null,
      chips(kinds, kind, (k) => { kind = k; limit = PAGE; paint(); }));
    paintList();
  }

  function paintList() {
    const known = by === undefined ? events : events.filter((e) => e.by !== undefined);
    const shown = filterTrail(mode === 'moves' ? known.filter(inGroup) : known, { kind: mode === 'moves' ? 'all' : kind, by, text, fold: normalizeArabic });
    if (!shown.length) {
      fill(listEl, emptyState('clipboard', events.length ? 'لا شيء بهذا الاختيار' : mode === 'moves' ? 'لا حركات في هذه المدة' : 'لا تعديلات في هذه المدة',
        mode === 'moves' ? 'يظهر هنا كل بيع وقبض ودفع ودين وإضافة وتعديل — باسم من فعله ووقته.' : 'يظهر هنا كل تغيير سعر، وحذف، وإلغاء فاتورة، وتصحيح كمية، وفتح درج بلا بيع — باسم من فعله ووقته.'));
      return;
    }
    const count = new Map(), days = new Map();
    for (const e of shown) { const d = localDay(new Date(e.at)); count.set(d, (count.get(d) || 0) + 1); }
    for (const e of shown.slice(0, limit)) { const d = localDay(new Date(e.at)); if (!days.has(d)) days.set(d, []); days.get(d).push(e); }
    fill(listEl, kind === 'cart' ? removedCard() : null, ...[...days].map(([d, list]) => h('div', { class: 'section' },
      h('h2', { class: 'section-title moves-day' }, h('span', null, dayText(d)), h('span', { class: 'moves-count' }, num(String(count.get(d))), count.get(d) > 2 && count.get(d) < 11 ? ' حركات' : ' حركة')),
      h('div', { class: 'list' }, ...list.map(line)))),
      shown.length > limit ? button(`أظهر المزيد (${shown.length - limit})`, { kind: 'outline', block: true, onclick: () => { limit += PAGE; paintList(); } }) : null,
      h('p', { class: 'muted small' }, mode === 'moves' ? `يعرض آخر ${MOVES_DAYS} أيام. السجل لا يُعدَّل ولا يُحذف من أي جهاز. والأقدم من الفواتير والديون يبقى في صفحاته.` : 'السجل لا يُعدَّل ولا يُحذف. وما عُدّل قبل الإصدار 1.47 يظهر منه الأسعار والفواتير الملغاة والمخزون فقط.'));
  }

  /** «حُذف قبل الدفع»: مجموع كل شخص وكم فاتورة باع، فيظهر من يحذف أكثر من غيره. */
  function removedCard() {
    const people = removedByPerson(events).filter((p) => by === undefined || p.by === by);
    if (!people.length) return null;
    return h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'المجموع لكل شخص'),
      h('div', { class: 'list' }, ...people.map((p) => h('div', { class: 'row' },
        h('span', { class: 'row-ic' }, icon('user', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, who(p.by)),
          h('span', { class: 'row-sub' }, `${p.times === 1 ? 'مرة واحدة' : p.times === 2 ? 'مرتان' : `${p.times} ${p.times <= 10 ? 'مرات' : 'مرة'}`}${p.sales ? ` من ${invoicesText(p.sales)}` : ''}`)),
        h('span', { class: 'row-end' }, money(p.value))))),
      h('p', { class: 'muted small' }, 'أغلبها أخطاء مسح. راجع من يتكرر عنده أكثر من غيره: قد تكون البضاعة خرجت بلا ثمن.'));
  }

  function line(e) {
    const open = e.invoice ? () => showReceipt(e.invoice) : e.to ? () => navigate(e.to) : null;
    const t = new Date(e.at);
    const amount = e.amount === null || e.amount === undefined ? null : h('span', { class: `move-amount ${e.dir || ''}` }, e.dir ? h('span', { 'aria-label': e.dir === 'in' ? 'دخل' : 'خرج' }, e.dir === 'in' ? '+' : '−') : null, money(e.amount));
    return h(open ? 'button' : 'div', { class: `row move-row ${open ? 'row-tap' : ''}`, type: open ? 'button' : null, onclick: open },
      h('span', { class: `move-ic mv-${e.tone === 'danger' ? 'red' : TONE[e.kind] || 'gray'}` }, icon(e.icon, 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, e.title), ...e.lines.map((x) => h('span', { class: 'row-sub' }, x)),
        h('span', { class: 'row-sub move-who' }, icon('user', 14), who(e.by), ' · ', num(`${two(t.getHours())}:${two(t.getMinutes())}`))),
      amount);
  }

  let turn = 0;
  async function load() {
    const mine = ++turn, only = MODES[mode].periods.find(([k]) => k === period)?.[2];
    const start = addDays(localDay(), -Number(period)).split('-').map(Number);
    const from = new Date(start[0], start[1] - 1, start[2]).toISOString();
    const got = await (mode === 'moves' ? app.trail.moves(from) : app.trail.events(from));
    if (mine !== turn) return; // ضُغط غيرها أثناء القراءة
    const end = only ? new Date(start[0], start[1] - 1, start[2] + 1).toISOString() : null;
    events = end ? got.filter((e) => e.at < end) : got;
    paint();
  }
  paintTabs();
  await load();
  return bus.on('data', (e) => { if (e.source === 'remote' && ['audit_log', 'price_history', 'movements', 'customer_entries', 'supplier_entries', 'cash_sessions', 'invoices', 'expenses', 'vouchers'].some((t) => e.tables.includes(t))) load(); });
}
