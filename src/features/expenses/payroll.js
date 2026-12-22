// رواتب الموظفين: لكل موظف راتب شهري ويوم دفع. الشاشة تقول من دُفع راتبه ومن تأخر، و«ادفع الراتب» بضغطة
// (كله أو جزءًا منه)، و«سجّل سلفة» بتاريخها وملاحظتها تُخصم من راتب شهرها. الدفعة تُسجَّل مصروفًا ببند «رواتب» فتدخل في صافي الربح. لصاحب المحل وحده.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, button, input, field, money, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { periodOf, addMonths, periodLabel, PAY_DAY_LAST, monthlyPayroll, ADVANCE, categoryName } from '../../domain/expenses.js';
import { dueText } from '../../domain/dues.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { lockOf } from '../../domain/closing.js';
import { bus } from '../../core/bus.js';
import { methodPicker, expenseSheet, spentAt } from './expenses.js';
import { parseRate, rateText, targetText, commissionText, hasPlan, COMMISSION } from '../../domain/commission.js';

const cur = () => app.shop?.base_currency || 'ILS';
const dayText = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });
const payDayText = (d) => (d >= PAY_DAY_LAST ? 'آخر يوم في الشهر' : `يوم ${d} من كل شهر`);

/** نص حالة الراتب ولونها. */
export function statusText(st) {
  if (st.state === 'paid') return { text: 'دُفع ✓', tone: 'ok' };
  const part = st.paid > 0 ? `الباقي ${formatMoney(st.remaining, cur())} — ` : '';
  if (st.state === 'unknown') return { text: `${part}لم يُسجَّل دفعه`, tone: '' };
  if (st.state === 'overdue') return { text: `${part}${dueText(st.days)}`, tone: 'bad' };
  if (st.state === 'today') return { text: `${part}موعده اليوم`, tone: 'bad' };
  return { text: `${part}موعده ${dueText(st.days)}`, tone: st.state === 'soon' ? 'warn' : '' };
}

export function renderPayroll(el) {
  let period = periodOf(localDay());
  const top = h('div');
  const list = h('div');
  el.append(header('رواتب الموظفين', { back: true }), h('div', { class: 'page split' }, top, list));

  let board = new Map();   // العمولة وهدف المبيعات لكل موظف له خطة: معرّفه ← حاله هذا الشهر
  /** سطر العمولة والهدف تحت اسم الموظف، أو null. */
  function planLineOf(emp) {
    const b = board.get(emp.id);
    if (!b) return null;
    return h('span', { class: 'row-sub' }, 'مبيعاته ', num(formatMoney(b.net, cur())),
      b.rate ? [' · عمولته ', num(formatMoney(b.commission, cur()))] : null,
      b.target ? [' · ', h('span', { class: b.reached ? 'credit' : '' }, b.reached ? 'بلغ الهدف ✓' : `${b.pct}% من الهدف`)] : null);
  }

  async function load() {
    const sts = await app.payroll.statuses(period);
    const loose = await app.payroll.loose(period);
    board = new Map((await app.payroll.board(period)).map((b) => [b.employee.id, b]));
    const isNow = period === periodOf(localDay());
    const total = monthlyPayroll(sts.map((s) => s.employee));
    const paid = sts.reduce((a, s) => a + Math.min(s.paid, s.employee.salary), 0);
    fill(top,
      h('div', { class: 'month-nav' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'الشهر السابق', onclick: () => { period = addMonths(period, -1); load(); } }, icon('back')),
        h('strong', null, isNow ? `رواتب هذا الشهر (${periodLabel(period).replace('شهر ', '')})` : `رواتب ${periodLabel(period)}`),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'الشهر التالي', disabled: isNow, onclick: () => { period = addMonths(period, 1); load(); } }, icon('chevron'))),
      sts.length ? h('div', { class: `balance-card ${paid >= total ? 'clear' : 'owed'}` },
        h('div', { class: 'hero-label' }, paid >= total ? 'دُفعت كل الرواتب' : 'باقٍ من رواتب الشهر'),
        h('div', { class: 'hero-value' }, money(Math.max(0, total - paid))),
        h('div', { class: 'hero-mini-label' }, 'مجموع الرواتب ', num(formatMoney(total, cur())), ' — دُفع ', num(formatMoney(paid, cur())))) : null,
      sts.length ? button('سجّل سلفة', { block: true, size: 'lg', icon: 'cash', onclick: () => expenseSheet(null, { preset: { category: ADVANCE } }) }) : null,
      button('موظف جديد', { kind: sts.length ? 'outline' : 'primary', block: true, size: 'lg', icon: 'plus', onclick: () => employeeSheet(null) }),
      // سلف سُجّلت مصاريف عادية: اضغطها واختر الموظف فتُخصم من راتبه
      sts.length && loose.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'سلف مسجّلة كمصاريف'),
        h('p', { class: 'muted small' }, 'لا تُخصم من راتب أحد. اضغطها واختر الموظف.'),
        h('div', { class: 'list' }, ...loose.map(({ expense: x, employee }) => h('button', { class: 'row row-tap', type: 'button', onclick: () => expenseSheet(x, { preset: { category: ADVANCE, employee_id: employee?.id } }) },
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, x.note || categoryName(x.category)), h('span', { class: 'row-sub' }, num(dayText(x.spent_at)))),
          h('span', { class: 'row-end' }, money(x.amount)))))) : null,
    );
    fill(list, sts.length && isWide() ? h('div', { class: 'section' }, dataTable({
      rows: sts,
      onRow: (st) => openEmployee(st),
      columns: [
        { key: 'name', label: 'الموظف', grow: true, by: (st) => st.employee.name, cell: (st) => h('span', { class: 'dt-name' }, h('span', { class: `avatar ${st.state === 'overdue' || st.state === 'today' ? 'owed' : ''}` }, st.employee.name.trim().charAt(0)), h('span', null, st.employee.name)) },
        { key: 'day', label: 'يوم الدفع', by: (st) => st.employee.payDay, cell: (st) => payDayText(st.employee.payDay) },
        { key: 'salary', label: 'الراتب', num: true, by: (st) => st.employee.salary, cell: (st) => money(st.employee.salary) },
        { key: 'paid', label: 'دُفع', num: true, by: (st) => st.paid, cell: (st) => (st.paid ? h('span', { class: 'credit' }, money(st.paid)) : h('span', { class: 'muted' }, '—')) },
        { key: 'adv', label: 'منها سلف', num: true, by: (st) => st.advances, cell: (st) => (st.advances ? money(st.advances) : h('span', { class: 'muted' }, '—')) },
        { key: 'rest', label: 'الباقي', num: true, by: (st) => st.remaining, cell: (st) => (st.remaining > 0 ? h('span', { class: 'owed' }, money(st.remaining)) : h('span', { class: 'muted' }, '—')) },
        { key: 'sales', label: 'مبيعاته', num: true, by: (st) => board.get(st.employee.id)?.net || 0, cell: (st) => { const b = board.get(st.employee.id); return b ? h('span', null, money(b.net), b.target ? h('small', { class: `muted ${b.reached ? 'credit' : ''}` }, ` ${b.pct}%`) : null) : h('span', { class: 'muted' }, '—'); } },
        { key: 'comm', label: 'عمولته', num: true, by: (st) => board.get(st.employee.id)?.earned || 0, cell: (st) => { const b = board.get(st.employee.id); return b && b.earned ? money(b.earned) : h('span', { class: 'muted' }, '—'); } },
        { key: 'state', label: 'الحالة', by: (st) => st.state, cell: (st) => { const s = statusText(st); return h('span', { class: `pill pill-${s.tone}` }, s.text); } },
      ],
    })) : sts.length ? h('div', { class: 'list section' }, ...sts.map((st) => {
      const s = statusText(st);
      return h('button', { class: 'row row-tap', type: 'button', onclick: () => openEmployee(st) },
        h('span', { class: `avatar ${st.state === 'overdue' || st.state === 'today' ? 'owed' : ''}` }, st.employee.name.trim().charAt(0)),
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, st.employee.name),
          h('span', { class: 'row-sub' }, 'الراتب ', num(formatMoney(st.employee.salary, cur())), ` · ${payDayText(st.employee.payDay)}`),
          st.advances ? h('span', { class: 'row-sub' }, 'أخذ سلفًا ', num(formatMoney(st.advances, cur()))) : null,
          planLineOf(st.employee),
          h('span', null, h('span', { class: `pill pill-${s.tone}` }, s.text))),
        icon('chevron', 20, 'row-go'));
    }))
      : emptyState('users', 'لا موظفين بعد', 'أضف كل موظف براتبه ويوم دفعه: يذكّرك التطبيق بموعد الراتب، ويقول لك من دُفع له ومن تأخر.'));
  }

  // بطاقة الموظف: حالته هذا الشهر، ادفع، دفعاته السابقة، تعديل وحذف
  async function openEmployee(st) {
    const emp = st.employee;
    const all = await app.payroll.payments(emp.id);
    const pays = all.slice(0, 60);
    const methods = new Map([...(await app.db.payment_methods.toArray()).map((m) => [m.id, m.kind === 'cash' ? 'من الدرج' : m.name]), ...app.accounting.boxes().map((x) => [x.id, x.name])]);
    const kindOf = (p) => (p.category === ADVANCE ? 'سلفة' : p.category === COMMISSION ? 'عمولة' : 'راتب');
    // الملاحظة التي كتبها التاجر، لا النص التلقائي «راتب أحمد»
    const noteOf = (p) => (p.note && p.note !== `راتب ${emp.name}` && p.note !== `عمولة ${emp.name}` ? p.note : null);
    const s = statusText(st);
    const b = board.get(emp.id) || null;
    // العمولة وهدف المبيعات لهذا الشهر: كم باع، كم عمولته، أين وصل من هدفه — و«ادفع العمولة»
    const planCard = (close) => (!b ? null : h('div', { class: 'section comm-card' },
      h('h2', { class: 'section-title' }, `مبيعاته في ${periodLabel(st.period)}`),
      h('div', { class: 'rc-kv' }, h('span', null, `صافي مبيعاته (${b.count} فاتورة)`), money(b.net)),
      b.target ? h('div', { class: 'comm-bar', role: 'img', 'aria-label': `${b.pct}% من الهدف` }, h('span', { class: b.reached ? 'done' : '', style: `width:${Math.min(100, b.pct)}%` })) : null,
      b.target ? h('div', { class: 'rc-kv' }, h('span', null, 'الهدف ', num(formatMoney(b.target, cur()))), h('span', { class: b.reached ? 'credit' : '' }, targetText(b, cur()))) : null,
      b.rate ? h('div', { class: 'rc-kv' }, h('span', null, 'العمولة'), h('span', { class: 'num' }, commissionText(b, cur()))) : null,
      b.earned ? h('div', { class: 'rc-kv rc-total' }, h('span', null, b.paid ? 'المستحق له (دُفع منه ' : 'المستحق له', b.paid ? [num(formatMoney(b.paid, cur())), ')'] : null), money(b.remaining)) : null,
      b.remaining > 0 ? button(b.paid ? 'ادفع باقي العمولة' : 'ادفع العمولة', { kind: 'outline', block: true, icon: 'cash', onclick: () => { close(); paySheet(st, false, b); } }) : null,
      period === periodOf(localDay()) && b.earned ? h('p', { class: 'muted small' }, 'الشهر لم ينتهِ: العمولة تزيد مع كل بيع وتنقص بالمرتجع.') : null));
    openSheet((close) => h('div', null,
      h('div', { class: `balance-card ${st.state === 'paid' ? 'clear' : 'owed'}` },
        h('div', { class: 'hero-label' }, st.state === 'paid' ? `راتب ${periodLabel(st.period)}` : `باقٍ من راتب ${periodLabel(st.period)}`),
        h('div', { class: 'hero-value' }, money(st.state === 'paid' ? emp.salary : st.remaining)),
        h('div', { class: 'hero-mini-label' }, st.state === 'paid' ? 'دُفع كاملًا' : s.text, ' · ', payDayText(emp.payDay)),
        st.advances ? h('div', { class: 'hero-mini-label' }, 'سلف هذا الشهر ', num(formatMoney(st.advances, cur()))) : null),
      st.remaining > 0 ? button(st.paid > 0 ? 'ادفع باقي الراتب' : 'ادفع الراتب', { block: true, size: 'lg', icon: 'cash', onclick: () => { close(); paySheet(st); } }) : null,
      button('سجّل سلفة', { kind: 'outline', block: true, icon: 'cash', onclick: () => { close(); expenseSheet(null, { preset: { category: ADVANCE, employee_id: emp.id, period: st.period === periodOf(localDay()) ? null : st.period } }); } }),
      st.remaining === 0 ? button('دفعة إضافية (مكافأة)', { kind: 'outline', block: true, icon: 'plus', onclick: () => { close(); paySheet(st, true); } }) : null,
      planCard(close),
      pays.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'ما دُفع له'),
        h('p', { class: 'muted small' }, 'اضغط الدفعة لتعديل مبلغها أو تاريخها أو ملاحظتها.'),
        h('div', { class: 'list' }, ...pays.map((p) => h('div', { class: 'row' },
          h('span', { class: `row-ic ${p.category === ADVANCE ? 'ic-debt' : ''}` }, icon(p.category === ADVANCE ? 'cash' : 'check', 20)),
          h('button', { class: 'row-main row-plain', type: 'button', onclick: () => { close(); expenseSheet(p); } },
            h('span', { class: 'row-title' }, kindOf(p), noteOf(p) ? h('span', { class: 'muted' }, ` · ${noteOf(p)}`) : null),
            h('span', { class: 'row-sub' }, num(dayText(p.spent_at)), ' · ', p.method_id ? (methods.get(p.method_id) || 'تحويل') : 'من خارج الصندوق', p.period ? ` · ${p.category === ADVANCE ? 'من راتب' : 'عن'} ${periodLabel(p.period)}` : '')),
          money(p.amount),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'حذف الدفعة', onclick: async () => {
            await app.expenses.remove(p.id);
            close(); feedback.ok();
            toast('حُذفت الدفعة', { undo: () => app.expenses.restore(p.id) });
          } }, icon('trash', 18)))))) : null,
      button('تعديل الراتب والعمولة والهدف', { kind: 'outline', block: true, icon: 'edit', onclick: () => { close(); employeeSheet(emp); } }),
      button('حذف الموظف', { kind: 'text', onclick: async () => {
        await app.payroll.removeEmployee(emp.id);
        close();
        toast(`حُذف «${emp.name}» من الرواتب`, { undo: () => app.payroll.restoreEmployee(emp.id) });
      } }),
    ), { title: emp.name });
  }

  // comm: حال عمولته (من board) ← الدفعة عمولة لا راتب
  async function paySheet(st, extra = false, comm = null) {
    const emp = st.employee;
    const minor = CURRENCIES[cur()].minor;
    const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0', value: extra ? '' : formatDecimal(comm ? comm.remaining : st.remaining, minor, { trim: true, group: false }) });
    const pick = methodPicker(await app.sales.paymentMethods());
    const date = input({ type: 'date', dir: 'ltr', value: localDay(), max: localDay(), min: lockOf(app.shop?.settings) ? localDay(new Date(lockOf(app.shop.settings).end)) : undefined });
    const note = input({ maxlength: 120, placeholder: 'اختياري' });
    let busy = false;
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (busy) return;
        const v = parseMoney(amt.value || '', cur());
        if (!v || v <= 0) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
        busy = true;
        try {
          if (comm) await app.payroll.payCommission(emp.id, { amount: v, period: st.period, method: pick.get(), note: note.value.trim() || null, spent_at: spentAt(date.value) });
          else await app.payroll.pay(emp.id, { amount: v, period: st.period, method: pick.get(), note: note.value.trim() || null, spent_at: spentAt(date.value) });
          feedback.ok(); close();
          const left = Math.max(0, (comm ? comm.remaining : st.remaining) - v);
          toast(left && !extra ? `دُفع ${formatMoney(v, cur())} — الباقي له ${formatMoney(left, cur())}` : comm ? `دُفعت عمولة ${emp.name} ✓` : `دُفع راتب ${emp.name} ✓`, { kind: 'ok', ms: 3500 });
        } catch (err) { busy = false; feedback.error(); toast(err.message || 'تعذّر الحفظ', { kind: 'error' }); }
      },
    },
      comm ? h('p', { class: 'muted' }, `${periodLabel(st.period)} — المستحق له `, num(formatMoney(comm.earned, cur())), comm.paid ? [' — دُفع ', num(formatMoney(comm.paid, cur()))] : null)
        : h('p', { class: 'muted' }, `${periodLabel(st.period)} — الراتب `, num(formatMoney(emp.salary, cur())), st.paid ? [' — دُفع ', num(formatMoney(st.paid, cur()))] : null),
      field('المبلغ المدفوع الآن', amt, comm ? 'يُسجَّل مصروفًا ببند «عمولات».' : 'كله أو جزء منه، والباقي يبقى ظاهرًا. للسلفة استعمل «سجّل سلفة».'),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'من أين دُفع؟'), pick.el),
      h('div', { class: 'grid-2' }, field('التاريخ', date), field('ملاحظة', note)),
      button('حفظ الدفعة', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ), { title: comm ? `عمولة ${emp.name}` : `راتب ${emp.name}` });
    setTimeout(() => { amt.focus(); amt.select(); }, 150);
  }

  function employeeSheet(emp) {
    const minor = CURRENCIES[cur()].minor;
    const name = input({ maxlength: 60, placeholder: 'اسم الموظف', value: emp ? emp.name : '' });
    const salary = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0', value: emp ? formatDecimal(emp.salary, minor, { trim: true, group: false }) : '' });
    const day = input({ dir: 'ltr', inputmode: 'numeric', placeholder: '1', value: emp ? String(emp.payDay) : '1' });
    let staffId = emp ? emp.staffId || null : null;
    // موظفو التطبيق (أصحاب الرموز) الذين لم تُضف رواتبهم بعد: اختر الاسم بضغطة. حسابه يربط مبيعاته به (للعمولة والهدف)
    const linked = new Set(app.payroll.employees().filter((e) => !emp || e.id !== emp.id).map((e) => e.staffId).filter(Boolean));
    const members = (app.shop?.settings?.staff?.members || []).filter((m) => m.active !== false && !linked.has(m.id));
    // العمولة وهدف المبيعات (اختياريان)
    const rate = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0', value: emp && emp.commission ? String(emp.commission / 100) : '' });
    const target = input({ dir: 'ltr', inputmode: 'decimal', placeholder: 'بلا هدف', value: emp && emp.target ? formatDecimal(emp.target, minor, { trim: true, group: false }) : '' });
    const bonus = input({ dir: 'ltr', inputmode: 'decimal', placeholder: 'بلا مكافأة', value: emp && emp.bonus ? formatDecimal(emp.bonus, minor, { trim: true, group: false }) : '' });
    const acct = h('div', { class: 'chips' });
    const paintAcct = () => fill(acct, ...members.map((m) => h('button', { class: `chip ${staffId === m.id ? 'on' : ''}`, type: 'button', onclick: () => {
      staffId = staffId === m.id ? null : m.id;
      if (staffId && !name.value.trim()) name.value = m.name;
      paintAcct();
    } }, m.name)));
    paintAcct();
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const bp = parseRate(rate.value);
          if (bp === null) throw new Error('نسبة العمولة رقم مثل 2 أو 2.5');
          const money0 = (el, what) => { if (!el.value.trim()) return null; const v = parseMoney(el.value, cur()); if (!v || v <= 0) throw new Error(`${what} مبلغ صحيح أو اتركه فارغًا`); return v; };
          const saved = await app.payroll.saveEmployee({
            id: emp ? emp.id : null, name: name.value, salary: parseMoney(salary.value || '', cur()), payDay: Number(day.value), staffId,
            commission: bp, target: money0(target, 'هدف المبيعات'), bonus: money0(bonus, 'مكافأة الهدف'),
          });
          feedback.ok(); close();
          toast(emp ? 'حُفظ التعديل' : `أُضيف «${saved.name}» — سنذكّرك بموعد راتبه`, { kind: 'ok' });
        } catch (err) { feedback.error(); toast(err.message || 'تعذّر الحفظ', { kind: 'error' }); }
      },
    },
      field('الاسم', name),
      h('div', { class: 'grid-2' }, field('الراتب الشهري', salary), field('يوم الدفع في الشهر', day, '31 = آخر يوم في الشهر')),
      members.length ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'حسابه في التطبيق (تُحسب به مبيعاته)'), acct) : null,
      h('h2', { class: 'section-title' }, 'عمولة وهدف مبيعات (اختياري)'),
      members.length || staffId ? null : h('p', { class: 'muted small' }, 'العمولة والهدف يحتاجان حسابًا للموظف يدخل به (الإعدادات ← الموظفون والصلاحيات) حتى تُعرف مبيعاته.'),
      h('div', { class: 'grid-2' }, field('عمولته من مبيعاته (%)', rate), field('هدف مبيعاته في الشهر', target)),
      field('مكافأة بلوغ الهدف', bonus, 'تُضاف إلى عمولته في الشهر الذي يبلغ فيه الهدف.'),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ), { title: emp ? 'تعديل الموظف' : 'موظف جديد' });
    setTimeout(() => { if (!emp) name.focus(); }, 200);
  }

  load();
  const off = bus.on('data', (e) => { if (e.tables.includes('expenses')) load(); });
  const offShop = bus.on('shop', load);
  return () => { off(); offShop(); };
}
