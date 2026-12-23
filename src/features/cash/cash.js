// الصندوق: كم يجب أن يكون في الدرج الآن، و«أغلق الصندوق» برقم واحد: المبلغ المعدود. النتيجة فورًا: مطابق، زيادة، أو عجز.
// «ابدأ اليوم» اختياري (نقد أول اليوم، ويُقترح ما بقي من آخر إغلاق). البيع لا يتوقف عليه.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money, row, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { STATE_LABEL, closingText, cashInParts, drawerOf } from '../../domain/cash.js';
import { dateTimeText } from '../../domain/invoice.js';
import { whatsappLink } from '../../domain/ledger.js';
import { staffName, allowed } from '../../domain/staff.js';
import { drawerName } from './names.js';
import { app } from '../../core/app.js';
import { printer } from '../../core/printer.js';
import { bus } from '../../core/bus.js';
import { openLink } from '../customers/customers.js';
import { navigate } from '../../core/router.js';

const cur = () => app.shop?.base_currency || 'ILS';

/** نقد بعملات أخرى في الدرج (دولار، دينار…): كم منها، وقيمتها بسعر صرفها، وما يبقى بالعملة الأساسية. */
function foreignCard(s) {
  if (!s.foreign || !s.foreign.length) return null;
  const kv = (label, value) => h('div', { class: 'rc-kv' }, h('span', null, label), value);
  return h('div', { class: 'card' },
    h('div', { class: 'field-label' }, 'منها في الدرج بعملات أخرى'),
    ...s.foreign.map((r) => kv(`${r.name}: ${formatMoney(r.amount, r.code)}`, money(r.base))),
    kv(`والباقي بالـ${CURRENCIES[cur()].name}`, money(s.expectedBaseCash)));
}

/** الإغلاقات السابقة بنتيجتها. names: يُكتب مع كل إغلاق صندوق من هو. */
function historySection(list, { names = false, title = 'الإغلاقات السابقة' } = {}) {
  const whose = (c) => (names && drawerOf(c) ? drawerName(drawerOf(c)) : null);
  return list.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, title),
      isWide() ? dataTable({
        rows: list,
        columns: [
          { key: 'date', label: 'وقت الإغلاق', grow: true, by: (c) => c.closed_at, cell: (c) => num(dateTimeText(c.closed_at)) },
          names ? { key: 'who', label: 'الصندوق', by: (c) => whose(c) || '', cell: (c) => whose(c) || 'المحل' } : null,
          { key: 'counted', label: 'النقد المعدود', num: true, by: (c) => c.counted?.cash ?? 0, cell: (c) => money(c.counted?.cash ?? 0) },
          { key: 'diff', label: 'النتيجة', num: true, by: (c) => c.difference || 0, cell: (c) => { const d = c.difference || 0; return d === 0 ? h('span', { class: 'dt-tag' }, 'مطابق') : d > 0 ? h('span', { class: 'dt-tag warn' }, 'زيادة ', num(formatMoney(d, cur()))) : h('span', { class: 'dt-tag bad' }, 'عجز ', num(formatMoney(-d, cur()))); } },
        ].filter(Boolean),
      }) : h('div', { class: 'list' }, ...list.map((c) => {
        const d = c.difference || 0;
        return row({
          icon: d === 0 ? 'check' : 'alert', tone: d < 0 ? 'danger' : d > 0 ? 'warn' : '',
          title: d === 0 ? 'مطابق' : d > 0 ? ['زيادة ', num(formatMoney(d, cur()))] : ['عجز ', num(formatMoney(-d, cur()))],
          sub: [whose(c) ? `${whose(c)} · ` : null, num(dateTimeText(c.closed_at))], end: money(c.counted?.cash ?? 0),
        });
      }))) : null;
}

/** كل الأدراج: مجموعها، وصندوق كل شخص (صاحب المحل ومن له الصندوق). */
async function renderDrawers(el) {
  const top = h('div'), hist = h('div');
  el.append(header('الصناديق', { back: true }), h('div', { class: 'page split' }, top, hist));
  const people = () => (app.staff?.members || []).filter((m) => m.active !== false && allowed(m, 'sell')).map((m) => m.id);
  async function load() {
    const [all, list, ready] = await Promise.all([app.cash.overview(people()), app.cash.history(30), printer.drawerReady()]);
    fill(top,
      h('div', { class: 'balance-card clear' }, h('div', { class: 'hero-label' }, 'يجب أن يكون في كل الأدراج الآن'), h('div', { class: 'hero-value' }, money(all.total)), h('div', { class: 'hero-mini-label' }, 'لكل موظف صندوقه')),
      h('div', { class: 'list' }, ...all.drawers.map((d) => row({
        icon: 'cash', title: drawerName(d.key), sub: d.session ? ['مفتوح منذ ', num(dateTimeText(d.since))] : ['لم يُفتح — محسوب منذ ', num(dateTimeText(d.since))],
        end: money(d.expectedCash), onclick: () => navigate(`/cash?who=${d.key}`),
      }))),
      ready ? button('افتح الدرج', { kind: 'outline', icon: 'cash', block: true, onclick: async () => {
        try { await printer.openDrawer(); await app.cash.logDrawerOpen(); feedback.ok(); } catch (e) { feedback.error(); toast(e.message || 'لم يُفتح الدرج', { kind: 'error', ms: 4500 }); }
      } }) : null,
      button('المصاريف (كهرباء، إيجار، مواصلات…)', { kind: 'outline', icon: 'coins', block: true, onclick: () => navigate('/expenses') }),
      app.feature('accounting') ? button('الصناديق: حوّل النقد إلى الخزنة أو البنك', { kind: 'outline', icon: 'safe', block: true, onclick: () => navigate('/accounting/boxes') }) : null,
      h('p', { class: 'muted small' }, 'نقد كل بيع أو دفعة أو مصروف في صندوق من سجّله. اضغط صندوقًا لتفاصيله أو لإغلاقه عن صاحبه.'));
    fill(hist, historySection(list, { names: true }));
  }
  await load();
  return bus.on('data', (e) => { if (['payments', 'cash_sessions', 'expenses', 'vouchers'].some((t) => e.tables.includes(t))) load(); });
}

/**
 * الدرج واحد للمحل: الشاشة كما هي. و«صندوق لكل موظف» (ctx.drawer):
 *   من له الصندوق يرى كل الأدراج ومجموعها، ويفتح أي واحد منها (params.who).
 *   والكاشير يرى صندوقه وحده بلا المتوقع: يعدّ ويكتب، والفرق يظهر لصاحب المحل.
 */
export async function renderCash(el, params = {}) {
  const boss = app.can('cash');
  const perUser = !!app.ctx.drawer;
  if (perUser && boss && !params.who) return renderDrawers(el);
  const key = perUser ? (boss ? params.who : app.ctx.drawer) : null;
  const blind = perUser && !boss;
  const who = perUser ? drawerName(key) : null;
  const top = h('div');
  const hist = h('div');
  el.append(header(perUser ? (key === app.ctx.drawer ? 'صندوقي' : `صندوق ${who}`) : 'الصندوق', { back: true }), h('div', { class: 'page split' }, top, hist));

  /** فتح بلا بيع: يُسجَّل من فتحه ومتى، ويظهر تحت الإغلاقات. */
  async function openDrawerNow() {
    try {
      await printer.openDrawer();
      await app.cash.logDrawerOpen();
      feedback.ok();
      load();
    } catch (e) { feedback.error(); toast(e.message || 'لم يُفتح الدرج', { kind: 'error', ms: 4500 }); }
  }

  async function load() {
    const [s, drawer, opens] = await Promise.all([app.cash.summary(key), boss ? printer.drawerReady() : false, perUser ? [] : app.cash.drawerOpens()]);
    if (blind) { fill(top, ...blindView(s)); paintHistory([], await app.cash.history(15, key)); return; }
    const kv = (label, value, cls = '') => h('div', { class: `rc-kv ${cls}` }, h('span', null, label), value);
    fill(top,
      h('div', { class: 'balance-card clear' },
        h('div', { class: 'hero-label' }, 'يجب أن يكون في الدرج الآن'),
        h('div', { class: 'hero-value' }, money(s.expectedCash)),
        h('div', { class: 'hero-mini-label' }, s.virtual ? ['محسوب منذ ', num(dateTimeText(s.since))] : ['منذ فتح الصندوق ', num(dateTimeText(s.since))]),
        s.doubleOpen ? h('div', { class: 'hero-mini-label' }, 'فُتح الصندوق من أكثر من جهاز — الحساب من آخر فتح') : null),
      h('div', { class: 'card' },
        kv('نقد أول اليوم', money(s.opening)), kv('دخل نقدًا (بيع ودفعات زبائن)', money(s.cashIn)),
        ...cashInParts(s).map(([label, v]) => kv(`— ${label}`, money(v), 'muted')),
        kv('خرج نقدًا (مشتريات، دفعات للتجار، مرتجع)', money(s.cashOut)),
        s.cancelled ? kv('أُلغي أو صُحّح (غير محسوب في الدخل والخرج)', money(s.cancelled), 'muted') : null,
        s.expenses ? kv('مصاريف من الدرج', money(s.expenses)) : null,
        s.extraIn ? kv('سندات قبض وتحويلات إلى الدرج', money(s.extraIn)) : null,
        s.extraOut ? kv('سندات صرف وتحويلات من الدرج', money(s.extraOut)) : null,
        ...s.methods.map((m) => kv(m.name, money(m.total))),
        s.credit ? kv('بيع آجل', money(s.credit)) : null),
      foreignCard(s),
      button('أغلق الصندوق', { block: true, size: 'lg', icon: 'check', onclick: () => closeSheet(s) }),
      drawer ? button('افتح الدرج', { kind: 'outline', icon: 'cash', block: true, onclick: openDrawerNow }) : null,
      s.virtual ? button('ابدأ اليوم بنقد في الدرج', { kind: 'outline', icon: 'cash', block: true, onclick: openSheetDay }) : null,
      button('المصاريف (كهرباء، إيجار، مواصلات…)', { kind: 'outline', icon: 'coins', block: true, onclick: () => navigate('/expenses') }),
      app.feature('accounting') ? button('الصناديق: حوّل النقد إلى الخزنة أو البنك', { kind: 'outline', icon: 'safe', block: true, onclick: () => navigate('/accounting/boxes') }) : null,
    );
    paintHistory(opens, await app.cash.history(30, perUser ? key : undefined));
  }

  function blindView(s) {
    return [
      h('div', { class: 'balance-card clear' },
        h('div', { class: 'hero-label' }, s.virtual ? 'صندوقك اليوم' : 'صندوقك مفتوح'),
        h('div', { class: 'hero-value blind-name' }, who),
        h('div', { class: 'hero-mini-label' }, s.virtual ? ['محسوب منذ ', num(dateTimeText(s.since))] : ['منذ ', num(dateTimeText(s.since)), ' — بدأته بـ ', money(s.opening)])),
      h('p', { class: 'muted' }, 'آخر الدوام: عُدّ النقد الذي في درجك واكتبه، ثم سلّمه لصاحب المحل.'),
      button('أغلق صندوقي', { block: true, size: 'lg', icon: 'check', onclick: () => closeSheet(s) }),
      s.virtual ? button('ابدأ بنقد في الدرج', { kind: 'outline', icon: 'cash', block: true, onclick: openSheetDay }) : null,
    ];
  }

  function paintHistory(opens, list) {
    if (blind) {
      fill(hist, list.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'إغلاقاتك السابقة'),
        h('div', { class: 'list' }, ...list.map((c) => row({ icon: 'check', title: num(dateTimeText(c.closed_at)), end: money(c.counted?.cash ?? 0) })))) : null);
      return;
    }
    fill(hist, historySection(list, { names: !perUser && list.some(drawerOf) }),
    opens.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'فُتح الدرج بلا بيع'),
      h('div', { class: 'list' }, ...opens.map((o) => row({ icon: 'cash', title: num(dateTimeText(o.created_at)), sub: app.staff ? staffName(app.staff, o.user_id) : null })))) : null);
  }

  async function openSheetDay() {
    const last = await app.cash.lastClosed(key);
    const minor = CURRENCIES[cur()].minor;
    const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0', value: last && last.counted?.cash ? formatDecimal(last.counted.cash, minor, { trim: true, group: false }) : '' });
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const v = amt.value.trim() ? parseMoney(amt.value, cur()) : 0;
        try { await app.cash.open(v, key); feedback.ok(); close(); load(); toast('بدأ اليوم — بالتوفيق', { kind: 'ok' }); }
        catch (err) { feedback.error(); toast(err.message, { kind: 'error' }); }
      },
    }, field('كم في الدرج الآن؟', amt, last ? 'اقترحنا ما عددته في آخر إغلاق' : null),
      button('ابدأ اليوم', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'نقد أول اليوم' });
    setTimeout(() => { amt.focus(); amt.select(); }, 150);
  }

  function closeSheet(s) {
    const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0' });
    const live = h('div');
    const paintLive = () => {
      const v = amt.value.trim() ? parseMoney(amt.value, cur()) : null;
      if (v === null || blind) { fill(live); return; }
      const d = v - s.expectedCash;
      fill(live, h('div', { class: `pay-change ${d < 0 ? 'bad' : 'ok'}` }, h('span', null, d === 0 ? 'مطابق تمامًا' : d > 0 ? 'زيادة' : 'عجز'), money(Math.abs(d))));
    };
    amt.addEventListener('input', paintLive);
    let busy = false;
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (busy) return;
        const v = amt.value.trim() ? parseMoney(amt.value, cur()) : null;
        if (v === null || v < 0) { feedback.error(); toast('عُدّ النقد في الدرج واكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
        busy = true;
        try { const r = await app.cash.close(v, null, key); feedback.ok(); close(); load(); result(r); }
        catch (err) { busy = false; feedback.error(); toast(err.message, { kind: 'error' }); }
      },
    }, blind ? h('p', { class: 'muted' }, 'اكتب ما عددته كما هو. الفرق إن وُجد يراه صاحب المحل.') : h('div', { class: 'pay-total' }, h('span', null, 'المتوقع'), money(s.expectedCash)),
      blind ? null : foreignCard(s),
      field(blind ? 'عُدّ النقد في الدرج واكتب مجموعه (والعملات الأخرى بقيمتها)' : s.foreign?.length ? `عُدّ النقد في الدرج واكتب المبلغ بالـ${CURRENCIES[cur()].name} (العملات بقيمتها أعلاه)` : 'عُدّ النقد في الدرج واكتب المبلغ', amt), live,
      button('أغلق الصندوق', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'إغلاق الصندوق' });
    setTimeout(() => amt.focus(), 150);
  }

  function result(r) {
    if (blind) {
      openSheet((close) => h('div', { class: 'done' }, h('div', { class: 'done-ic' }, icon('check', 40)), h('div', { class: 'done-title' }, 'أُغلق صندوقك'),
        h('div', { class: 'done-total' }, money(r.session.counted_cash)), h('div', { class: 'muted' }, 'سلّم هذا النقد لصاحب المحل'), button('تم', { block: true, size: 'lg', icon: 'check', onclick: close })), { title: null });
      return;
    }
    const text = closingText({ shopName: app.shop.name, session: r.session, summary: r.summary, currency: cur(), who });
    openSheet((close) => h('div', { class: 'done' },
      h('div', { class: `done-ic ${r.state === 'short' ? 'bad' : ''}` }, icon(r.state === 'match' ? 'check' : 'alert', 40)),
      h('div', { class: 'done-title' }, STATE_LABEL[r.state]),
      r.difference ? h('div', { class: 'done-total' }, money(Math.abs(r.difference))) : null,
      h('div', { class: 'muted' }, 'المتوقع ', num(formatMoney(r.summary.expectedCash, cur())), ' — المعدود ', num(formatMoney(r.session.counted_cash, cur()))),
      h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: () => openLink(whatsappLink(app.shop.phone, text)) }, icon('receipt', 22), h('span', null, 'أرسل الملخص واتساب')),
      button('تم', { block: true, size: 'lg', icon: 'check', onclick: close }),
    ), { title: null });
  }

  load();
  return bus.on('data', (e) => { if (e.tables.includes('payments') || e.tables.includes('cash_sessions') || e.tables.includes('expenses')) load(); });
}
