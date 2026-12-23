// التحويلات: كل ما استلمه المحل بحوالة أو محفظة في مكان واحد — ما تأكد وصوله وما لم يصل بعد وما تكرر إشعاره.
// العلامة هنا للمتابعة فقط: لا تغيّر الفاتورة ولا دين الزبون. حوالة لم تصل تُصحَّح من فاتورتها أو من حساب الزبون.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, money, emptyState, section, switchRow, field } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { transferTotals } from '../../domain/transfers.js';
import { dateTimeText } from '../../domain/invoice.js';
import { countOf } from '../../domain/ask.js';
import { localDay } from '../../domain/offers.js';
import { addDays } from '../../domain/dues.js';
import { staffName } from '../../domain/staff.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { showReceipt } from '../sale/receipt.js';
import { openNotice, noticeLine } from './notice.js';

const PERIODS = [['0', 'اليوم'], ['6', '7 أيام'], ['29', '30 يومًا'], ['all', 'الكل']];
const STATES = [['all', 'الكل'], ['waiting', 'لم يُؤكد'], ['arrived', 'وصل'], ['missing', 'لم يصل'], ['dup', 'إشعار مكرر']];
const MARK = { arrived: ['check', 'وصل', 'good'], missing: ['alert', 'لم يصل', 'bad'], none: ['help', 'لم يُؤكد', ''] };
const PAGE = 100;

export const stateTag = (state) => { const [ic, label, cls] = MARK[state || 'none']; return h('span', { class: `tr-state ${cls}` }, icon(ic, 14), label); };
const inState = (r, s) => s === 'all' || (s === 'waiting' ? !r.state : s === 'dup' ? r.dup.length > 0 : r.state === s);

export async function renderTransfers(el, params = {}) {
  let rows = [], methods = new Map(), limit = PAGE;
  let period = '6', state = STATES.some(([k]) => k === params.state) ? params.state : 'all', method = 'all';
  if (state !== 'all') period = 'all';
  const top = h('div'), filters = h('div'), listEl = h('div');
  el.append(header('التحويلات', { back: true }), h('div', { class: 'page' }, top, filters, listEl));
  const chips = (items, on, pick) => h('div', { class: 'chips chips-scroll' }, ...items.map(([k, l]) => h('button', { class: `chip ${on === k ? 'on' : ''}`, type: 'button', onclick: () => { pick(k); limit = PAGE; paint(); } }, l)));

  const within = () => {
    const from = period === 'all' ? '' : addDays(localDay(), -Number(period));
    return rows.filter((r) => (!from || localDay(new Date(r.at)) >= from) && (method === 'all' || (r.method_id || '') === method));
  };

  function paint() {
    const base = within();
    const t = transferTotals(base);
    const shown = base.filter((r) => inState(r, state));
    const box = (label, value, k, tone = '') => h('button', { class: `stat stat-tap ${tone} ${state === k ? 'on' : ''}`, type: 'button', onclick: () => { state = state === k ? 'all' : k; paint(); } }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
    fill(top,
      h('div', { class: 'stats tr-stats' },
        box('كل التحويلات', money(t.total), 'all'), box('لم يُؤكد بعد', money(t.waiting), 'waiting'),
        box('وصل الحساب', money(t.arrived), 'arrived'), box('لم يصل', money(t.missing), 'missing')),
      t.dup ? h('button', { class: 'notice-flag stop tr-dup', type: 'button', onclick: () => { state = 'dup'; paint(); } }, icon('alert', 18), h('span', null, `${countOf(t.dup, 'تحويل')} بإشعار مكرر — راجعها`)) : null,
      button('طابق مع كشف البنك أو المحفظة', { icon: 'scale', block: true, onclick: () => navigate('/transfers/match') }));
    const used = [...new Set(rows.map((r) => r.method_id || ''))];
    fill(filters,
      chips(PERIODS, period, (k) => { period = k; }),
      used.length > 1 ? chips([['all', 'كل الطرق'], ...used.map((id) => [id, methods.get(id) || 'تحويل'])], method, (k) => { method = k; }) : null,
      chips(STATES.filter(([k]) => k !== 'dup' || t.dup), state, (k) => { state = k; }));
    const waiting = shown.filter((r) => !r.state);
    fill(listEl, shown.length ? [
      h('div', { class: 'list' }, ...shown.slice(0, limit).map((r) => h('button', { class: `row row-tap ${r.dup.length || r.state === 'missing' ? 'row-danger' : ''}`, type: 'button', onclick: () => details(r) },
        h('span', { class: 'row-ic' }, icon('wallet', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.label, r.customer && !r.label.includes(r.customer) ? ` — ${r.customer}` : null),
          h('span', { class: 'row-sub' }, methods.get(r.method_id) || 'تحويل', ' · ', num(dateTimeText(r.at)), r.notice ? [' · ', noticeLine({ ref: r.notice.ref, sender: r.notice.sender, amount: r.notice.ref || r.notice.sender ? null : r.notice.amount, currency: r.notice.currency })] : null)),
        h('span', { class: 'row-end tr-end' }, r.currency ? money(r.value, r.currency) : money(r.amount), r.dup.length ? h('span', { class: 'tr-state bad' }, icon('alert', 14), 'مكرر') : stateTag(r.state))))),
      shown.length > limit ? button(`أظهر المزيد (${shown.length - limit})`, { kind: 'outline', block: true, onclick: () => { limit += PAGE; paint(); } }) : null,
      waiting.length > 1 ? button(`علّم المعروض كله أنه وصل (${waiting.length})`, { kind: 'outline', icon: 'check', block: true, onclick: () => markMany(waiting) }) : null,
      h('p', { class: 'muted small' }, 'علامة «وصل» و«لم يصل» لمتابعتك فقط، ولا تغيّر الفاتورة ولا دين الزبون. حوالة لم تصل: عدّل فاتورتها إلى آجل، أو احذف الدفعة من حساب الزبون.'),
    ] : emptyState('wallet', rows.length ? 'لا تحويلات بهذا الاختيار' : 'لا تحويلات بعد', rows.length ? 'غيّر المدة أو الحالة' : 'كل بيع أو دفعة بتحويل أو محفظة يظهر هنا، مع إشعاره إن فحصته.'));
  }

  async function mark(items, message) {
    const before = items.map((x) => ({ id: x.id, state: rows.find((r) => r.id === x.id)?.state || 'none' }));
    await app.transfers.mark(items);
    feedback.ok();
    await load();
    toast(message, { kind: 'ok', undo: async () => { await app.transfers.mark(before); await load(); } });
  }
  const markMany = (list) => mark(list.map((r) => ({ id: r.id, state: 'arrived' })), `وصل: ${countOf(list.length, 'تحويل')}`);

  function details(r) {
    const kv = (l, v) => (v ? h('div', { class: 'rc-kv' }, h('span', null, l), v) : null);
    const n = r.notice;
    openSheet((close) => {
      const act = (state) => { close(); mark([{ id: r.id, state }], state === 'arrived' ? 'وصل المبلغ' : state === 'missing' ? 'عُلّم أنه لم يصل' : 'أُزيلت العلامة'); };
      const twins = rows.filter((x) => r.dup.includes(x.id));
      return h('div', null,
        h('div', { class: 'pay-total' }, h('span', null, methods.get(r.method_id) || 'تحويل'), r.currency ? money(r.value, r.currency) : money(r.amount)),
        twins.length ? h('div', { class: 'notice-flag stop' }, icon('alert', 18), h('span', null, `الإشعار نفسه مستعمل أيضًا في: ${twins.map((x) => x.label).join('، ')}`)) : null,
        n?.forced ? h('div', { class: 'notice-flag warn' }, icon('alert', 18), h('span', null, `قُبل رغم التنبيه${n.forced.by ? ` — وافق ${n.forced.by}` : ''}`)) : null,
        kv('الحالة', stateTag(r.state)), r.stateBy === 'statement' ? kv('أُكّد من', 'كشف الحساب') : null,
        kv('الوقت', num(dateTimeText(r.at))), kv('الزبون', r.customer), app.staff ? kv('سجّله', staffName(app.staff, r.user_id)) : null,
        n ? [kv('الرقم المرجعي', n.ref ? h('bdi', { class: 'num', dir: 'ltr' }, n.ref) : null), kv('المرسل', n.sender), kv('المبلغ في الإشعار', n.amount ? money(n.amount, n.currency || undefined) : null),
          kv('تاريخ الإشعار', n.day ? num(`${n.day.split('-').reverse().join('/')}${n.time ? ` ${n.time}` : ''}`) : null), kv('حُوّل إلى', n.to)] : null,
        h('div', { class: 'grid-2 tr-act' },
          r.state === 'arrived' ? null : button('وصل', { icon: 'check', onclick: () => act('arrived') }),
          r.state === 'missing' ? null : button('لم يصل', { kind: 'danger', icon: 'alert', onclick: () => act('missing') }),
          r.state ? button('أزل العلامة', { kind: 'outline', onclick: () => act('none') }) : null),
        button(n ? 'صحّح بيانات الإشعار' : 'أضف إشعاره وافحصه', { kind: 'outline', icon: 'scan', block: true, onclick: () => {
          close();
          openNotice({ amount: r.value, currency: r.currency || undefined, skip: [r.id], value: n, onSave: async (x) => { await app.transfers.attach(r.id, x); await load(); toast('حُفظ الإشعار', { kind: 'ok' }); } });
        } }),
        r.invoice_id ? button('افتح الفاتورة', { kind: 'text', icon: 'receipt', block: true, onclick: () => { close(); showReceipt(r.invoice_id); } })
          : r.customer_id ? button('افتح حساب الزبون', { kind: 'text', icon: 'user', block: true, onclick: () => { close(); navigate(`/customers/view?id=${r.customer_id}`); } }) : null);
    }, { title: r.label });
  }

  async function load() {
    const [list, m] = await Promise.all([app.transfers.list(), app.db.payment_methods.toArray()]);
    methods = new Map(m.map((x) => [x.id, x.name]));
    rows = list.rows;
    paint();
  }
  await load();
  return bus.on('data', (e) => { if (e.source === 'remote' && (e.tables.includes('payments') || e.tables.includes('audit_log'))) load(); });
}

/** الإعدادات ← طرق الدفع: طلب الإشعار لكل تحويل، وأرقام حسابات المحل لفحص «إلى من حُوّل». */
export function transferSettings() {
  const s = app.shop?.settings || {};
  const acc = h('textarea', { class: 'input', rows: 2, dir: 'ltr', maxlength: 300, placeholder: '1234567, 0599123456' });
  acc.value = (Array.isArray(s.transferAccounts) ? s.transferAccounts : []).join('\n');
  acc.addEventListener('change', async () => {
    const list = [...new Set(acc.value.split(/[\n,،;]+/).map((x) => x.replace(/\s+/g, '').slice(0, 40)).filter((x) => x.replace(/\D/g, '').length >= 6))].slice(0, 10);
    await app.updateShopSettings({ transferAccounts: list });
    acc.value = list.join('\n');
    toast(list.length ? 'حُفظت أرقام الحسابات' : 'أُزيلت أرقام الحسابات', { kind: 'ok' });
  });
  return section('إشعارات التحويل',
    h('div', { class: 'list' }, switchRow({
      title: 'اطلب فحص الإشعار مع كل تحويل', sub: 'لا يُحفظ بيع بتحويل قبل كتابة رقم إشعاره أو تصويره', checked: s.requireNotice === true,
      onchange: async (v) => { await app.updateShopSettings({ requireNotice: v }); feedback.ok(); },
    })),
    field('أرقام حسابات المحل ومحافظه (اختياري)', acc, 'كل رقم في سطر. حين يُصوَّر إشعار حُوّل إلى رقم غيرها ينبّهك التطبيق.'));
}
