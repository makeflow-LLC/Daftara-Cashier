// الشيكات: شيك استلمته من زبون أو أعطيته لتاجر، بموعده. الدين ينزل فور تسجيل الشيك، والمال يتحرك حين يُصرف.
// التطبيق يذكّرك قبل الموعد بثلاثة أيام، وبضغطة على الشيك: صُرف، رجع، جيّرته لتاجر، أو أُلغي.
// شيك أعطيته ورجع يدخل خانة «الراجعة»: تدفعه نقدًا أو تقسّطه (cheque-return.js).
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money, emptyState, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import { CHEQUE_STATUS, chequeActions, chequeDue, chequeTotals, filterCheques, chequeLabel, chequeReminderText } from '../../domain/cheques.js';
import { dueText, addDays } from '../../domain/dues.js';
import { whatsappLink, normalizePhone } from '../../domain/ledger.js';
import { normalizeArabic } from '../../domain/product.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { pickCustomer } from '../customers/picker.js';
import { pickSupplier } from '../inventory/suppliers.js';
import { cur, amountInput, moneyPicker } from './common.js';
import { afterReturnSheet, returnedBody, returnedText } from './cheque-return.js';
import { navigate } from '../../core/router.js';

const openLink = (url) => { const native = globalThis.Capacitor?.isNativePlatform?.(); const w = native ? null : window.open(url, '_blank', 'noopener'); if (!w) window.location.href = url; };
const dayText = (d) => { const [y, m, dd] = String(d).split('-'); return `${dd}/${m}/${y}`; };
const TAG = { cleared: '', bounced: 'bad', endorsed: 'warn', cancelled: 'bad' };

/**
 * ورقة شيك جديد. direction: 'in' استلمته، 'out' أعطيته. party: زبون أو تاجر معروف سلفًا (من صفحته).
 * amount: مبلغ مقترح. onSaved(cheque).
 */
export function newChequeSheet({ direction = 'in', party = null, partyType = null, amount: preset = null, onSaved = null } = {}) {
  const isIn = direction === 'in';
  let type = partyType || (isIn ? 'customer' : 'supplier');
  let who = party;
  const amount = amountInput(preset);
  const number = input({ maxlength: 30, inputmode: 'numeric', dir: 'ltr', placeholder: 'رقم الشيك' });
  const bank = input({ maxlength: 40, placeholder: 'مثال: بنك فلسطين' });
  const other = input({ maxlength: 60, placeholder: isIn ? 'اسم صاحب الشيك' : 'اسم من أخذ الشيك' });
  const due = input({ type: 'date', dir: 'ltr', value: addDays(localDay(), 30), min: addDays(localDay(), -365) });
  const note = input({ maxlength: 120, placeholder: 'ملاحظة (اختياري)' });
  const mainType = isIn ? 'customer' : 'supplier';
  const kinds = h('div', { class: 'chips' });
  const detail = h('div');
  const quick = h('div', { class: 'chips pay-quick' }, ...[[7, 'بعد أسبوع'], [30, 'بعد شهر'], [60, 'بعد شهرين'], [90, 'بعد 3 شهور']].map(([n, label]) =>
    h('button', { class: 'chip', type: 'button', onclick: () => { due.value = addDays(localDay(), n); } }, label)));
  async function choose() {
    const p = mainType === 'customer' ? await pickCustomer() : await pickSupplier();
    if (p) { who = p; paint(); if (!amount.el.value && p.balance > 0) amount.el.select(); amount.el.focus(); }
  }
  function paint() {
    fill(kinds,
      h('button', { class: `chip ${type === mainType ? 'on' : ''}`, type: 'button', onclick: () => { type = mainType; paint(); if (!who) choose(); } }, icon(isIn ? 'user' : 'truck', 16), isIn ? 'من زبون' : 'لتاجر'),
      h('button', { class: `chip ${type === 'other' ? 'on' : ''}`, type: 'button', onclick: () => { type = 'other'; paint(); other.focus(); } }, isIn ? 'من غيره' : 'لغيره'));
    fill(detail, type === 'other' ? field(isIn ? 'ممّن الشيك؟' : 'لمن الشيك؟', other)
      : h('button', { class: 'row row-tap picked-party', type: 'button', onclick: party ? null : choose, disabled: !!party },
        h('span', { class: 'row-ic' }, icon(isIn ? 'user' : 'truck', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, who ? who.name : (isIn ? 'اختر الزبون' : 'اختر التاجر')),
          who && who.balance > 0 ? h('span', { class: 'row-sub' }, isIn ? 'عليه ' : 'عليك له ', num(formatMoney(who.balance, cur()))) : null),
        party ? null : icon('chevron', 20, 'row-go')));
  }
  paint();
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      try {
        const saved = await app.accounting.saveCheque({
          direction, number: number.value, bank: bank.value, amount: amount.get(), due_date: due.value,
          party_type: type, party_id: type === 'other' ? null : who ? who.id : null, party_name: type === 'other' ? other.value : who ? who.name : null, note: note.value,
        });
        feedback.ok(); close();
        toast(`${isIn ? 'سُجّل الشيك' : 'سُجّل الشيك الصادر'}: ${formatMoney(saved.amount, cur())} — يستحق ${dayText(saved.due_date)}`, { kind: 'ok', ms: 3800, undo: async () => { await app.accounting.removeCheque(saved.id); if (onSaved) onSaved(null); } });
        if (onSaved) onSaved(saved);
      } catch (err) { busy = false; feedback.error(); toast(err.errors?.amount || 'تعذّر الحفظ', { kind: 'error' }); }
    },
  },
    party ? null : h('div', { class: 'field' }, kinds),
    detail,
    field('مبلغ الشيك', amount.el),
    field('تاريخ الاستحقاق', due), quick,
    h('div', { class: 'grid-2' }, field('رقم الشيك', number), field('البنك', bank)),
    field('ملاحظة', note),
    h('p', { class: 'muted small' }, isIn
      ? 'دين الزبون ينزل الآن، والمال يدخل صندوقك حين تصرف الشيك. إن رجع الشيك عاد الدين بضغطة.'
      : 'ما عليك للتاجر ينزل الآن، والمال يخرج من حسابك حين تضغط «مشى الشيك». إن رجع تجده في «الراجعة»: تدفعه نقدًا أو تقسّطه.'),
    button('حفظ الشيك', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: isIn ? 'شيك استلمته' : 'شيك أعطيته' });
  if (who || type === 'other') amount.focus(); else setTimeout(choose, 200);
}

const failed = (err) => { feedback.error(); toast(err.errors?.amount || err.message || 'تعذّر الحفظ', { kind: 'error', ms: 4000 }); };
const undoToast = (c, message, changed) => toast(message, { kind: 'ok', ms: 4500, undo: async () => { try { await app.accounting.chequeUndo(c.id); changed(); } catch (err) { failed(err); } } });

/** «مشى الشيك»: من أي صندوق خرج المال (أو أين دخل)؟ يُقترح آخر صندوق، ثم البنك إن كان فيه رصيد، وإلا الدرج. */
async function clearSheet(c, changed) {
  const isIn = c.direction === 'in';
  const [choices, boxes, last] = await Promise.all([app.accounting.moneyChoices(), app.accounting.money(), isIn ? null : app.accounting.lastChequeAccount()]);
  const balanceOf = (x) => boxes.find((b) => (x.drawer ? b.kind === 'drawer' : b.id === x.id))?.balance || 0;
  const bankFirst = isIn ? choices.find((x) => !x.drawer) || choices[0]
    : choices.find((x) => x.id === last) || choices.find((x) => x.side === 'app' && balanceOf(x) > 0) || choices[0];
  const hint = h('p', { class: 'muted small' });
  const paintHint = (x) => {
    if (isIn || !x) { fill(hint); return; }
    const has = balanceOf(x);
    fill(hint, 'فيه الآن ', num(formatMoney(has, cur())), '، ويبقى بعد الشيك ', num(formatMoney(has - c.amount, cur())), has < c.amount ? '. لا يكفي: اختر الصندوق الذي خُصم منه الشيك فعلًا.' : '.');
  };
  const pick = moneyPicker(choices, { selected: bankFirst ? bankFirst.id : undefined, onchange: paintHint });
  paintHint(pick.get());
  let busy = false;
  openSheet((close) => h('div', null,
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, isIn ? 'أين دخل مال الشيك؟' : 'من أين انخصم الشيك؟'), pick.el),
    hint,
    button(isIn ? 'صُرف الشيك' : `اخصم ${formatMoney(c.amount, cur())}`, { block: true, size: 'lg', icon: 'check', onclick: async () => {
      const box = pick.get();
      if (!box) { feedback.error(); toast('اختر الصندوق', { kind: 'error' }); return; }
      if (busy) return;
      busy = true;
      try {
        await app.accounting.chequeAction(c.id, 'clear', { accountId: box.id });
        feedback.ok(); close();
        undoToast(c, `${isIn ? 'صُرف' : 'مشى'} الشيك: ${formatMoney(c.amount, cur())} ${isIn ? 'دخل' : 'خرج من'} ${box.name}`, changed);
        changed();
      } catch (err) { busy = false; failed(err); }
    } })), { title: isIn ? 'صرف الشيك' : 'مشى الشيك' });
}

/** «رجع الشيك» لشيك أعطيته: إن كان قد خُصم عاد ماله إلى صندوقه، ثم نسأل كيف يُسدَّد. */
async function bounceOut(c, changed) {
  try {
    const box = c.status === 'cleared' ? await app.accounting.moneyName(c.account) : null;
    await app.accounting.chequeAction(c.id, 'bounce');
    feedback.ok();
    changed();
    // التراجع داخل الورقة نفسها: رسالة أسفل الشاشة تغطي أزرارها
    afterReturnSheet(await app.accounting.returnedOne(c.id), changed, { box, undo: async () => { try { await app.accounting.chequeUndo(c.id); changed(); } catch (err) { failed(err); } } });
  } catch (err) { failed(err); }
}

/** يفتح شيكًا برقمه: تفاصيله وما يمكن فعله به الآن. */
export async function openCheque(id, onChanged = null) {
  const c = await app.accounting.cheque(id);
  if (!c) { toast('الشيك غير موجود', { kind: 'error' }); return; }
  const isIn = c.direction === 'in';
  const actions = app.can('cash') ? chequeActions(c) : [];
  const st = c.status === 'pending' ? chequeDue(c, localDay()) : null;
  const kv = (label, value) => (value ? h('div', { class: 'rc-kv' }, h('span', null, label), h('span', null, value)) : null);
  const customer = isIn && c.party_type === 'customer' && c.party_id ? await app.db.customers.get(c.party_id) : null;
  const accountName = c.status === 'cleared' ? await app.accounting.moneyName(c.account) : null;
  const changed = () => { if (onChanged) onChanged(); };
  // شيك أعطيته ورجع: ما دُفع منه وما بقي وأقساطه
  const back = !isIn && c.status === 'bounced' ? await app.accounting.returnedOne(c.id) : null;
  let acting = false;
  const act = async (close, fn, message) => {
    if (acting) return;
    acting = true;
    try {
      await fn();
      feedback.ok(); close();
      undoToast(c, message, changed);
      changed();
    } catch (err) { acting = false; failed(err); }
  };

  openSheet((close) => {
    async function endorse() {
      const s = await pickSupplier({ title: 'لأي تاجر أعطيت الشيك؟' });
      if (!s) return;
      await act(close, () => app.accounting.chequeAction(c.id, 'endorse', { supplierId: s.id, supplierName: s.name }), `جُيّر الشيك إلى ${s.name} — نزل مما عليك له ${formatMoney(c.amount, cur())}`);
    }
    return h('div', null,
      h('div', { class: `balance-card ${isIn ? 'clear' : 'owed'}` },
        h('div', { class: 'hero-label' }, isIn ? `شيك لك${c.party_name ? ` من ${c.party_name}` : ''}` : `شيك عليك${c.party_name ? ` لـ ${c.party_name}` : ''}`),
        h('div', { class: 'hero-value' }, money(back ? back.remaining : c.amount)),
        h('div', { class: 'hero-mini-label' }, c.status === 'pending' ? ['يستحق ', num(dayText(c.due_date)), ` — ${dueText(st.days)}`] : back ? returnedText(back) : CHEQUE_STATUS[c.status])),
      h('div', { class: 'card' },
        kv('رقم الشيك', c.number ? num(c.number) : null), kv('البنك', c.bank), kv('تاريخ الاستحقاق', num(dayText(c.due_date))),
        kv('الحالة', CHEQUE_STATUS[c.status]), kv(isIn ? 'دخل إلى' : 'خرج من', accountName), kv('جُيّر إلى', c.endorsed_name), kv('ملاحظة', c.note)),
      back ? returnedBody(back, { close, changed, reopen: () => openCheque(c.id, onChanged), canWrite: app.can('cash') }) : null,
      actions.includes('clear') ? button(isIn ? 'صُرف — دخل المال' : 'مشى الشيك — اخصمه من حسابي', { block: true, size: 'lg', icon: 'check', onclick: () => { close(); clearSheet(c, changed); } }) : null,
      !isIn && actions.includes('bounce') ? button(c.status === 'cleared' ? 'رجع الشيك — أعِد المال إلى الصندوق' : 'رجع الشيك', { kind: 'outline', block: true, size: c.status === 'cleared' ? undefined : 'lg', icon: 'undo', onclick: () => { close(); bounceOut(c, changed); } }) : null,
      actions.includes('reopen') ? button('رجع ولم أسدّده — انقله إلى «الراجعة»', { kind: 'outline', block: true, icon: 'undo', onclick: async () => {
        try { await app.accounting.chequeAction(c.id, 'reopen'); feedback.ok(); close(); changed(); afterReturnSheet(await app.accounting.returnedOne(c.id), changed); } catch (err) { failed(err); }
      } }) : null,
      actions.includes('endorse') ? button('جيّرته لتاجر (دفعت به ما عليّ)', { kind: 'outline', block: true, icon: 'truck', onclick: endorse }) : null,
      isIn && actions.includes('bounce') ? button(c.status === 'endorsed' ? 'رجع الشيك المجيَّر' : 'رجع الشيك (بلا رصيد)', { kind: 'outline', block: true, icon: 'undo',
        onclick: () => act(close, () => app.accounting.chequeAction(c.id, 'bounce'), c.party_type === 'customer' ? `رجع الشيك — عاد ${formatMoney(c.amount, cur())} دينًا على ${c.party_name || 'الزبون'}` : 'سُجّل رجوع الشيك') }) : null,
      actions.includes('cancel') ? button('ألغيت الشيك (لن يُصرف)', { kind: 'text',
        onclick: () => act(close, () => app.accounting.chequeAction(c.id, 'cancel'), c.party_type === 'supplier' ? `أُلغي الشيك — عاد ${formatMoney(c.amount, cur())} عليك لـ ${c.party_name || 'التاجر'}` : 'أُلغي الشيك') }) : null,
      isIn && c.status === 'pending' && c.party_name ? button('ذكّره بموعد الشيك واتساب', { kind: 'outline', block: true, icon: 'chat', onclick: () => {
        if (!normalizePhone(customer?.phone)) toast('لا رقم جوال محفوظ — اختر جهة الاتصال من واتساب');
        openLink(whatsappLink(customer?.phone, chequeReminderText({ shopName: app.shop.name, cheque: c, currency: cur() })));
      } }) : null,
      isIn && c.status === 'bounced' && c.party_type === 'customer' && app.can('credit') ? button(`حساب ${c.party_name || 'الزبون'}: استلم أو قسّط`, { kind: 'outline', block: true, icon: 'user', onclick: () => { close(); navigate(`/customers/view?id=${c.party_id}`); } }) : null,
      c.status !== 'pending' && !(back && back.paid) && app.can('cash') ? button('تراجع عن آخر خطوة', { kind: 'text', onclick: async () => {
        try { const now = await app.accounting.chequeUndo(c.id); feedback.ok(); close(); toast(`عاد الشيك: ${CHEQUE_STATUS[now.status]}`, { kind: 'ok' }); changed(); } catch (err) { failed(err); }
      } }) : null,
      actions.includes('remove') && app.can('delete') ? h('button', { class: 'btn btn-text btn-block btn-danger-text', type: 'button', onclick: async () => {
        try { await app.accounting.removeCheque(c.id); feedback.ok(); close(); toast('حُذف الشيك وأُلغي أثره من الحساب', { kind: 'ok' }); changed(); } catch (err) { feedback.error(); toast(err.errors?.amount || 'تعذّر الحذف', { kind: 'error' }); }
      } }, icon('trash', 20), h('span', null, 'حذف الشيك (سُجّل خطأ)')) : null,
    );
  }, { title: chequeLabel(c) });
}

export function renderCheques(el, params) {
  let all = [];
  let back = new Map(); // شيكاتك الراجعة: رقم الشيك ← returnState
  let direction = params && params.dir === 'out' ? 'out' : 'in';
  let status = params && params.show === 'returned' ? 'returned' : 'pending';
  let query = '';
  const tabs = h('div', { class: 'debt-tabs', role: 'group', 'aria-label': 'الشيكات' });
  const chips = h('div', { class: 'chips acc-filter' });
  const body = h('div');
  const search = input({ type: 'search', placeholder: 'ابحث بالاسم أو رقم الشيك أو البنك', autocomplete: 'off', oninput: (e) => { query = e.target.value; paint(); } });
  const canWrite = app.can('cash');
  const addBtn = h('div');

  el.append(header('الشيكات', { back: true }), h('div', { class: 'page' }, tabs, addBtn, h('div', { class: 'search-row' }, icon('search', 20), search), chips, body));

  function paint() {
    const t = chequeTotals(all);
    const open = new Set([...back.values()].filter((r) => r.open).map((r) => r.cheque.id));
    const returned = filterCheques(all, { direction, status: 'returned', open }).length;
    const tab = (dir, title, sub, total) => h('button', {
      class: `debt-tab debt-tab-${dir === 'in' ? 'customers' : 'suppliers'} ${direction === dir ? 'on' : ''}`, type: 'button', 'aria-pressed': direction === dir ? 'true' : 'false',
      onclick: () => { direction = dir; paint(); },
    }, h('span', { class: 'debt-tab-title' }, title), h('span', { class: 'debt-tab-sub' }, sub), h('span', { class: 'debt-tab-amt' }, money(total)));
    fill(tabs, tab('in', 'شيكات لك', `${t.inCount} بانتظار الصرف`, t.inTotal), tab('out', 'شيكات عليك', open.size ? `${t.outCount} بانتظار · ${open.size} راجع` : `${t.outCount} بانتظار الصرف`, t.outTotal));
    fill(addBtn, canWrite ? button(direction === 'in' ? 'استلمت شيكًا' : 'أعطيت شيكًا', { block: true, size: 'lg', icon: 'plus', onclick: () => newChequeSheet({ direction, onSaved: load }) }) : null);
    fill(chips, ...[['pending', 'بانتظار الصرف'], ['returned', returned ? `الراجعة (${returned})` : 'الراجعة'], ['done', 'المنتهية'], ['', 'الكل']].map(([k, label]) => h('button', { class: `chip ${status === k ? 'on' : ''}`, type: 'button', onclick: () => { status = k; paint(); } }, label)));
    const list = filterCheques(all, { direction, status, query, open }, normalizeArabic);
    if (!list.length) {
      fill(body, emptyState('cheque', query ? 'لا شيك يطابق البحث' : status === 'done' ? 'لا شيكات منتهية' : status === 'returned' ? 'لا شيكات راجعة' : direction === 'in' ? 'لا شيكات لك بانتظار الصرف' : 'لا شيكات عليك بانتظار الصرف',
        query || status === 'done' ? '' : status === 'returned' ? (direction === 'in' ? 'شيك زبون رجع بلا رصيد يظهر هنا، ودينه يعود عليه.' : 'رجع شيك أعطيته؟ افتحه واضغط «رجع الشيك»، فتدفعه من هنا نقدًا أو أقساطًا.') : direction === 'in' ? 'أعطاك زبون شيكًا؟ سجّله هنا بموعده: دينه ينزل الآن، ونذكّرك قبل الموعد بثلاثة أيام.' : 'أعطيت تاجرًا شيكًا؟ سجّله بموعده حتى لا يفاجئك يوم صرفه.'));
      return;
    }
    const today = localDay();
    const when = (c) => (back.has(c.id) ? returnedText(back.get(c.id)) : c.status === 'pending' ? dueText(chequeDue(c, today).days) : CHEQUE_STATUS[c.status]);
    const tone = (c) => { if (open.has(c.id)) return back.get(c.id).progress && !back.get(c.id).progress.overdue ? 'warn' : 'danger'; if (c.status !== 'pending') return ''; const s = chequeDue(c, today).state; return s === 'overdue' || s === 'today' ? 'danger' : s === 'soon' ? 'warn' : ''; };
    const amountOf = (c) => (open.has(c.id) ? back.get(c.id).remaining : c.amount);
    const show = (c) => openCheque(c.id, load);
    if (isWide()) {
      fill(body, dataTable({
        rows: list, onRow: show,
        columns: [
          { key: 'who', label: direction === 'in' ? 'ممّن' : 'لمن', grow: true, by: (c) => c.party_name || '', cell: (c) => c.party_name || '—' },
          { key: 'number', label: 'رقم الشيك', by: (c) => c.number || '', cell: (c) => num(c.number || '') },
          { key: 'bank', label: 'البنك', by: (c) => c.bank || '', cell: (c) => c.bank || '' },
          { key: 'due', label: 'الاستحقاق', by: (c) => c.due_date, cell: (c) => num(dayText(c.due_date)) },
          { key: 'state', label: 'الحالة', by: when, cell: (c) => (c.status === 'pending' ? h('span', { class: `dt-tag ${tone(c) === 'danger' ? 'bad' : tone(c)}` }, when(c)) : h('span', { class: `dt-tag ${back.has(c.id) && !open.has(c.id) ? '' : TAG[c.status]}` }, when(c))) },
          { key: 'amount', label: 'المبلغ', num: true, by: amountOf, cell: (c) => money(amountOf(c)) },
        ],
      }));
      return;
    }
    // شيك أعطيته وحلّ موعده: «مشى» أو «رجع» من القائمة مباشرة، بلا فتحه
    const ask = (c) => (canWrite && c.direction === 'out' && c.status === 'pending' && chequeDue(c, today).days <= 0
      ? h('div', { class: 'cheque-ask' },
        button('مشى', { icon: 'check', onclick: () => clearSheet(c, load) }),
        button('رجع', { kind: 'outline', icon: 'undo', onclick: () => bounceOut(c, load) })) : null);
    fill(body, h('div', { class: 'list' }, ...list.flatMap((c) => [h('button', { class: `row row-tap ${tone(c) ? `row-${tone(c)}` : ''}`, type: 'button', onclick: () => show(c) },
      h('span', { class: 'row-ic' }, icon(c.status === 'pending' ? 'cheque' : c.status === 'cleared' ? 'check' : 'undo', 22)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, c.party_name || chequeLabel(c)),
        h('span', { class: 'row-sub' }, c.number ? [num(c.number), ' · '] : null, c.bank ? `${c.bank} · ` : '', num(dayText(c.due_date)), ' · ', when(c))),
      h('span', { class: 'row-end strong' }, money(amountOf(c)))), ask(c)]).filter(Boolean)));
  }
  async function load() {
    const [list, rows] = await Promise.all([app.accounting.cheques(), app.accounting.returned()]);
    all = list;
    back = new Map(rows.map((r) => [r.cheque.id, r]));
    paint();
  }
  load().then(() => {
    // من يعطي الشيكات ولا يستلمها: تُفتح الصفحة على «شيكات عليك»
    if (params && params.dir) return;
    const t = chequeTotals(all);
    if (!t.inCount && (t.outCount || [...back.values()].some((r) => r.open))) { direction = 'out'; paint(); }
  });
  return bus.on('data', (e) => { if (['cheques', 'supplier_entries', 'vouchers', 'shops'].some((t) => e.tables.includes(t))) load(); });
}
