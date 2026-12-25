// تقسيم الربح بين الشركاء: نصيب كل شريك من صافي ربح المحل، وما سحبه، وما بقي له حتى اليوم.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money, emptyState } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { pctText, parsePct, equalShares, planProblem, partnerText } from '../../domain/partners.js';
import { whatsappLink } from '../../domain/ledger.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { openLink } from '../customers/customers.js';
import { cur, dateText, amountInput, moneyPicker, periodPicker, showMoneyVoucher } from './common.js';

const errText = (e) => (e.errors && Object.values(e.errors)[0]) || e.message || 'تعذّر الحفظ';
const dayText = (d) => String(d).split('-').reverse().join('/');

/** الشركاء ونسبهم ومن أي يوم. */
function setupSheet(onDone) {
  const plans = app.partners.plans(), last = plans[plans.length - 1] || null;
  const known = app.partners.list().filter((p) => p.active);
  const owner = app.shop?.settings?.staff?.owner?.name || '';
  let list = known.length ? known.map((p) => ({ ...p, pct: last ? pctText(last.shares[p.id] || 0).replace('%', '') : '' })) : [{ name: owner, pct: '50' }, { name: '', pct: '50' }];
  // نسب جديدة تسري من اليوم؛ أول مرة: من أول الشهر
  const from = input({ type: 'date', dir: 'ltr', value: last ? localDay() : `${localDay().slice(0, 8)}01`, max: localDay() });
  const rows = h('div', { class: 'list partner-rows' });
  const total = h('p', { class: 'muted small', role: 'status' });
  const read = () => list.map((p) => ({ id: p.id, name: p.name, phone: p.phone, bp: parsePct(p.pct) ?? -1 }));
  const check = () => {
    const bad = planProblem(Object.fromEntries(read().map((p, i) => [p.id || i, p.bp])));
    total.textContent = bad || 'المجموع 100%';
    total.classList.toggle('field-error', !!bad);
  };
  const paint = () => {
    fill(rows, ...list.map((p, i) => {
      const name = input({ value: p.name || '', maxlength: 30, placeholder: i ? 'اسم الشريك' : 'اسمك', autocomplete: 'off', 'aria-label': `اسم الشريك ${i + 1}`, oninput: () => { p.name = name.value; } });
      const pct = input({ value: p.pct || '', inputmode: 'decimal', dir: 'ltr', maxlength: 6, class: 'input num', 'aria-label': `نسبة الشريك ${i + 1}`, oninput: () => { p.pct = pct.value; check(); } });
      return h('div', { class: 'row partner-edit' }, h('span', { class: 'row-main' }, name), h('span', { class: 'partner-pct' }, pct, h('span', { 'aria-hidden': 'true' }, '%')),
        list.length > 2 ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'إزالة', onclick: () => { list = list.filter((x) => x !== p); paint(); } }, icon('x', 20)) : null);
    }));
    check();
  };
  paint();
  let busy = false;
  openSheet((close) => h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try { await app.partners.save({ people: read(), from: from.value }); feedback.ok(); close(); toast('حُفظت النسب', { kind: 'ok' }); onDone(); }
    catch (err) { feedback.error(); toast(errText(err), { kind: 'error', ms: 4500 }); } finally { busy = false; }
  } },
    rows, total,
    h('div', { class: 'product-actions' },
      button('شريك آخر', { kind: 'outline', icon: 'plus', onclick: () => { list.push({ name: '', pct: '' }); paint(); } }),
      button('بالتساوي', { kind: 'outline', onclick: () => { const s = equalShares(list.map((_, i) => String(i))); list.forEach((p, i) => { p.pct = pctText(s[i]).replace('%', ''); }); paint(); } })),
    field(last ? 'تسري النسب الجديدة من' : 'نقسم الربح ابتداءً من', from, last ? 'ما قبل هذا اليوم يبقى على النسب السابقة' : 'ما قبل هذا اليوم لا يدخل القسمة'),
    button('احفظ', { type: 'submit', block: true, size: 'lg' })), { title: known.length ? 'الشركاء والنسب' : 'من شركاؤك؟' });
}

async function moveSheet(r, kind, onDone) {
  const out = kind === 'out';
  const amount = amountInput();
  const note = input({ maxlength: 120, placeholder: 'ملاحظة (اختياري)' });
  const picker = moneyPicker(await app.accounting.moneyChoices());
  const warn = h('p', { class: 'muted small' });
  const paint = () => { const left = r.balance - (out ? amount.get() : 0); warn.textContent = !out ? '' : left < 0 ? `أكثر من الباقي له — يصير عليه للمحل` : ''; };
  amount.el.addEventListener('input', paint);
  let busy = false;
  openSheet((close) => h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      const v = await app.partners.move(r.partner, { kind, amount: amount.get(), account: picker.get()?.id || null, note: note.value });
      feedback.ok(); close();
      toast(out ? `سُجّل سحب ${r.partner.name}` : `سُجّل إيداع ${r.partner.name}`, { undo: async () => { await app.accounting.voidVoucher(v.id); onDone(); } });
      onDone();
    } catch (err) { feedback.error(); toast(errText(err), { kind: 'error' }); } finally { busy = false; }
  } },
    out ? h('div', { class: 'rc-kv' }, h('span', null, 'الباقي له الآن'), money(r.balance)) : null,
    field(out ? 'كم سحب؟' : 'كم أودع؟', amount.el), warn,
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, out ? 'من أين أخذه؟' : 'أين وضعه؟'), picker.el),
    field('ملاحظة', note),
    button(out ? 'سجّل السحب' : 'سجّل الإيداع', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: `${out ? 'سحب' : 'إيداع'} ${r.partner.name}` });
  amount.focus();
}

async function partnerSheet(r, rep, label, onDone) {
  const moves = await app.partners.moves(r.partner.id);
  const kv = (k, v, cls = '') => h('div', { class: 'rc-kv' }, h('span', null, k), h('span', { class: cls }, money(v)));
  openSheet((close) => h('div', null,
    h('p', { class: 'muted small' }, label),
    kv(`نصيبه من ${rep.net < 0 ? 'الخسارة' : 'الربح'} (${pctText(r.bp)})`, r.profit), r.out ? kv('سحب', r.out) : null, r.in ? kv('أودع', r.in) : null,
    kv(r.balance >= 0 ? 'الباقي له حتى اليوم' : 'سحب أكثر من نصيبه بـ', Math.abs(r.balance), r.balance < 0 ? 'owed strong' : 'strong'),
    h('div', { class: 'big-actions' },
      h('button', { class: 'big-btn debt', type: 'button', onclick: () => { close(); moveSheet(r, 'out', onDone); } }, icon('minus', 24), h('span', null, 'سحب')),
      h('button', { class: 'big-btn pay', type: 'button', onclick: () => { close(); moveSheet(r, 'in', onDone); } }, icon('plus', 24), h('span', null, 'أودع'))),
    moves.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'ما سحبه وأودعه'), h('div', { class: 'list' }, ...moves.slice(0, 30).map((v) => h('button', { class: 'row row-tap', type: 'button', onclick: () => { close(); showMoneyVoucher(v, { onChanged: onDone }); } },
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, v.type === 'payment' ? 'سحب' : 'إيداع'), h('span', { class: 'row-sub' }, num(dateText(v.date)), v.note ? ` · ${v.note}` : '')),
      h('span', { class: `row-end ${v.type === 'payment' ? 'owed' : 'credit'}` }, money(v.amount)))))) : null,
    h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: () => openLink(whatsappLink(r.partner.phone, partnerText({ shopName: app.shop.name, periodName: label, net: rep.net, row: r, currency: cur() }))) }, icon('chat', 20), h('span', null, 'أرسل له حسابه واتساب'))), { title: r.partner.name });
}

export function renderPartners(el) {
  const body = h('div');
  const period = periodPicker(() => load(), 'month');
  el.append(header('الشركاء', { back: true }), h('div', { class: 'page' }, body));
  let turn = 0;
  async function load() {
    const mine = ++turn;
    const range = period.range();
    const rep = await app.partners.report(range);
    if (mine !== turn) return;
    if (!rep.since) {
      fill(body, emptyState('users', 'لك شريك في المحل؟', 'اكتب نسبة كل واحد، ويحسب التطبيق نصيبه من صافي الربح وما سحبه وما بقي له — من دفاتر المحل نفسها.', button('أضف الشركاء', { icon: 'plus', size: 'lg', onclick: () => setupSheet(load) })));
      return;
    }
    const label = range.from && localDay(new Date(range.from)) < rep.since || !range.from ? `${range.label} (القسمة من ${dayText(rep.since)})` : range.label;
    fill(body, period.el,
      h('div', { class: `balance-card ${rep.net < 0 ? 'owed' : 'clear'}` }, h('div', { class: 'hero-label' }, rep.net < 0 ? 'خسارة المحل' : 'صافي ربح المحل'), h('div', { class: 'hero-value' }, money(Math.abs(rep.net))),
        h('div', { class: 'hero-mini-label' }, 'بعد تكلفة البضاعة والمصاريف')),
      h('div', { class: 'list section' }, ...rep.rows.map((r) => h('button', { class: 'row row-tap', type: 'button', onclick: () => partnerSheet(r, rep, label, load) },
        h('span', { class: 'row-ic' }, icon('user', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.partner.name, ' ', num(pctText(r.bp), 'muted small')),
          h('span', { class: 'row-sub' }, 'نصيبه ', money(r.profit), r.out ? [' · سحب ', money(r.out)] : null)),
        h('span', { class: 'row-end two' }, h('span', { class: r.balance < 0 ? 'owed' : 'credit' }, money(Math.abs(r.balance))), h('span', { class: 'row-sub' }, r.balance < 0 ? 'سحب زيادة' : 'الباقي له'))))),
      h('p', { class: 'muted small' }, `«الباقي له» منذ بدأت القسمة (${dayText(rep.since)}): نصيبه من الربح وما أودعه، ناقص ما سحبه.`),
      button('الشركاء والنسب', { kind: 'outline', block: true, icon: 'edit', onclick: () => setupSheet(load) }));
  }
  load();
  const offs = [bus.on('data', (e) => { if (e.tables.some((t) => t === 'invoices' || t === 'vouchers' || t === 'expenses' || t === 'payments')) load(); }), bus.on('shop', load)];
  return () => offs.forEach((f) => f());
}
