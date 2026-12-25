// مواعيد السداد: من حلّ موعد فاتورته الآجلة ومن يقترب، ورسالة واتساب جاهزة بأرقام فواتيره (domain/terms.js).
// وتغيير موعد فاتورة محفوظة، والمدة المعتادة لكل الزبائن.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, secretMoney, emptyState, button, input, field } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { localDay } from '../../domain/offers.js';
import { addDays, dueText } from '../../domain/dues.js';
import { dayText } from '../../domain/lots.js';
import { whatsappLink, normalizePhone } from '../../domain/ledger.js';
import { TERM_CHOICES, TERM_MAX, termText, afterText, setTerm, dueReminderText, invoicesText } from '../../domain/terms.js';
import { openLink } from './customers.js';

const cur = () => app.shop?.base_currency || 'ILS';
const canTerm = () => app.can('credit') && app.can('over_limit');

/** خيارات مدة السداد أزرارًا مع خانة لعدد آخر. get/set: الأيام، أو 0 بلا موعد، أو null كما للكل (all = null فقط حين يوجد «للكل»). */
export function termPicker({ value, shared = null, forAll = false, onChange }) {
  const box = h('div', { class: 'term-picker' });
  let v = value;
  let other = Number.isInteger(v) && v > 0 && !TERM_CHOICES.includes(v);
  const set = (x) => { v = x; other = false; feedback.tap(); onChange(v); paint(); };
  function paint() {
    const n = input({ dir: 'ltr', inputmode: 'numeric', maxlength: 3, placeholder: 'عدد الأيام', value: other && v ? String(v) : '' });
    n.addEventListener('input', () => { const x = Number(n.value.replace(/\D/g, '')); v = x > 0 && x <= TERM_MAX ? x : forAll ? 0 : null; onChange(v); });
    fill(box,
      h('div', { class: 'chips' },
        forAll ? null : h('button', { class: `chip ${v === null && !other ? 'on' : ''}`, type: 'button', onclick: () => set(null) }, shared ? `كالكل (${termText(shared)})` : 'كالكل'),
        h('button', { class: `chip ${v === 0 && !other ? 'on' : ''}`, type: 'button', onclick: () => set(0) }, 'بلا موعد'),
        ...TERM_CHOICES.map((d) => h('button', { class: `chip ${v === d ? 'on' : ''}`, type: 'button', onclick: () => set(d) }, termText(d))),
        h('button', { class: `chip ${other ? 'on' : ''}`, type: 'button', onclick: () => { other = true; paint(); setTimeout(() => box.querySelector('input')?.focus(), 60); } }, 'مدة أخرى')),
      other ? n : null);
  }
  paint();
  return box;
}

/** المدة المعتادة لكل الزبائن (settings.customerTerms.all). */
function sharedTermSheet(onSaved) {
  let v = app.shop?.settings?.customerTerms?.all || 0;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      try { await app.updateShopSettings({ customerTerms: setTerm(app.shop?.settings?.customerTerms, 'all', v) }); feedback.ok(); close(); onSaved(); } catch (err) { feedback.error(); toast(err.message || 'تعذّر الحفظ', { kind: 'error' }); }
    },
  },
    h('p', { class: 'muted' }, 'كل فاتورة آجلة جديدة تأخذ موعد سداد بعد هذه المدة. تستطيع تغييره لزبون من بطاقته، ولفاتورة عند الدفع.'),
    termPicker({ value: v, forAll: true, onChange: (x) => { v = x; } }),
    button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'مدة السداد المعتادة' });
}

/** يغيّر موعد فاتورة محفوظة أو يزيله. */
export function dueSheet({ invoiceId, number, from, value }, onDone = null) {
  const start = localDay() > from ? localDay() : from;
  const inp = input({ type: 'date', dir: 'ltr', value: value || '', min: from });
  let busy = false;
  const save = async (day, close) => {
    if (busy) return;
    busy = true;
    try { await app.customers.setDue(invoiceId, day); feedback.ok(); close(); toast(day ? `موعد سداد ${number}: ${dayText(day)}` : `أُزيل موعد سداد ${number}`, { kind: 'ok' }); if (onDone) onDone(); } catch (err) { busy = false; feedback.error(); toast(err.message || 'تعذّر الحفظ', { kind: 'error', ms: 4500 }); }
  };
  openSheet((close) => h('form', { onsubmit: (e) => { e.preventDefault(); if (!inp.value) { feedback.error(); inp.focus(); return; } save(inp.value, close); } },
    h('div', { class: 'chips' }, ...TERM_CHOICES.map((n) => h('button', { class: 'chip', type: 'button', onclick: () => { inp.value = addDays(start, n); feedback.tap(); } }, afterText(n)))),
    field('موعد السداد', inp),
    button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    value ? button('بلا موعد', { kind: 'text', block: true, onclick: () => save(null, close) }) : null), { title: `موعد سداد ${number}` });
}

export function renderDues(el) {
  let rows = null;
  const body = h('div');
  el.append(header('مواعيد السداد', { back: true }), h('div', { class: 'page' }, body));
  const send = (r) => openLink(whatsappLink(r.phone, dueReminderText({ shopName: app.shop.name, customerName: r.name, dues: r.dues, balance: r.balance, currency: cur() })));

  function row(r) {
    const first = r.dues.items[0];
    const soon = r.dues.items.filter((x) => x.days === first.days);
    const amount = r.dues.late || soon.reduce((a, x) => a + x.left, 0);
    const n = r.dues.late ? r.dues.lateCount : soon.length;
    return h('div', { class: 'row remind-row' },
      h('button', { class: 'row-main', type: 'button', onclick: () => navigate(`/customers/view?id=${r.id}`) },
        h('span', { class: 'row-title' }, r.name),
        h('span', { class: 'row-sub' }, h('span', { class: first.state === 'overdue' ? 'owed' : '' }, dueText(first.days)), ' · ', n === 1 ? num(first.number || '') : invoicesText(n))),
      h('span', { class: `row-end ${r.dues.late ? 'owed' : ''}` }, money(amount)),
      normalizePhone(r.phone) ? h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': `ذكّر ${r.name} على واتساب`, onclick: () => send(r) }, icon('chat', 18)) : null);
  }

  function paint() {
    const shared = app.shop?.settings?.customerTerms?.all || 0;
    const term = canTerm() ? h('button', { class: 'row row-tap', type: 'button', onclick: () => sharedTermSheet(paint) },
      h('span', { class: 'row-ic' }, icon('calendar', 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'مدة السداد المعتادة'), h('span', { class: 'row-sub' }, 'لكل فاتورة آجلة جديدة. ولزبون وحده من بطاقته')),
      h('span', { class: 'row-end' }, shared ? termText(shared) : 'بلا موعد')) : null;
    if (!rows.length) {
      fill(body, emptyState('calendar', 'لا فواتير بمواعيد سداد', 'اختر الزبون في البيع، ثم «حدّد موعد السداد» في نافذة الدفع. أو اختر مدة معتادة فتُكتب المواعيد وحدها.'), term ? h('div', { class: 'list' }, term) : null);
      return;
    }
    const late = rows.filter((r) => r.dues.late);
    const week = rows.filter((r) => !r.dues.late && r.dues.items[0].days <= 7);
    const later = rows.filter((r) => !r.dues.late && r.dues.items[0].days > 7);
    const section = (title, list) => (list.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, `${title} (${list.length})`), h('div', { class: 'list' }, ...list.slice(0, 300).map(row))) : null);
    fill(body,
      h('div', { class: 'debt-card' },
        h('div', { class: 'hero-label' }, late.length ? 'فات موعده' : 'لا شيء متأخر'),
        late.length ? h('div', { class: 'hero-value' }, secretMoney(late.reduce((a, r) => a + r.dues.late, 0))) : null,
        h('div', { class: 'hero-mini-label' }, `يستحق خلال 7 أيام `, secretMoney(week.reduce((a, r) => a + r.dues.items.filter((x) => x.days <= 7).reduce((b, x) => b + x.left, 0), 0)))),
      section('فات موعدها', late), section('اليوم وهذا الأسبوع', week), section('لاحقًا', later),
      term ? h('div', { class: 'list' }, term) : null,
      h('p', { class: 'muted small' }, 'كل دفعة تسدّد أقدم دين على الزبون أولًا، فما يظهر هنا هو ما بقي من كل فاتورة.'));
  }

  async function load() { rows = await app.customers.duesList(); paint(); }
  load();
  return bus.on('data', (e) => { if (['customers', 'customer_entries', 'invoices'].some((t) => e.tables.includes(t))) load(); });
}
