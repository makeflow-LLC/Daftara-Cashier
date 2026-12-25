// ميزان الكاش والتطبيق: كم معك كاش وكم في التطبيق، هل يكفي كلٌّ منهما ما عليك في موعده، كم تحوّل وكم يكلّفك،
// وكم يبقى من ربحك بعد العمولة. لصاحب المحل وحده. الحساب في domain/liquidity.js، والحفظ في core/liquidity.js.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money, row, emptyState } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney, parseMoney } from '../../domain/currency.js';
import { parseDecimal, formatDecimal } from '../../domain/money.js';
import { buildReport, periodRange } from '../../domain/reports.js';
import {
  POCKET, RATE_STALE_DAYS, bpText, howText, netFrom, rateAge, rateProblem, rateText, shortageText, whenText,
} from '../../domain/liquidity.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { loadData } from '../reports/reports.js';
import { acceptsPicker } from '../inventory/due.js';
import { cur, plain, dateInput, moneyPicker } from '../accounting/common.js';

const m = (v) => num(formatMoney(v, cur()));
const PERIODS = [['today', 'اليوم'], ['week', '7 أيام'], ['month', 'هذا الشهر']];
const SIDES = [['cash', 'الكاش أرخص', 'تحوّل كاشًا إلى التطبيق فيصلك أقل.'], ['app', 'التطبيق أرخص', 'تسحب رصيدك كاشًا فيصلك أقل.'], ['same', 'متساويان', 'التحويل بلا عمولة في الاتجاهين.']];
const THIN_FIRST = 6;

/** المبلغ المكتوب، أو null إن كان فارغًا أو غير صحيح. */
const amountOf = (el) => { const v = el.value.trim() ? parseMoney(el.value, cur()) : null; return Number.isSafeInteger(v) && v >= 0 ? v : null; };
const chipsOf = (list, get, set) => {
  const el = h('div', { class: 'chips' });
  const paint = () => fill(el, ...list.map(([k, label]) => h('button', { class: `chip ${get() === k ? 'on' : ''}`, type: 'button', 'aria-pressed': String(get() === k), onclick: () => { set(k); paint(); } }, label)));
  paint();
  return el;
};

/** ورقة السعر والعدّ. part: all (أول مرة) | rate (السعر فقط) | count (ما معك الآن فقط). */
export function setupSheet({ part = 'all', onSaved = null } = {}) {
  const last = app.liquidity.last();
  let side = last.bp === 0 ? 'same' : last.side || 'cash';
  const rate = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '5', value: last.bp ? formatDecimal(last.bp, 2, { trim: true }) : '' });
  const inApp = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0' });
  const cash = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0' });
  const hint = h('p', { class: 'muted small' });
  const example = h('div', { class: 'lq-example', 'aria-live': 'polite' });
  const rateBox = field('كم العمولة؟ (%)', rate);
  const bpNow = () => (side === 'same' ? 0 : parseDecimal(rate.value || '', 2));
  const paint = () => {
    rateBox.hidden = side === 'same';
    hint.textContent = SIDES.find((s) => s[0] === side)[2];
    const bp = bpNow();
    fill(example, rateProblem({ bp }) ? 'اكتب عمولة اليوم كما تدفعها، مثل 5' : rateText({ side, bp }));
  };
  rate.addEventListener('input', paint);
  const chips = chipsOf(SIDES, () => side, (k) => { side = k; paint(); });
  paint();
  const withRate = part !== 'count', withCount = part !== 'rate';
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const fail = (msg, el) => { feedback.error(); toast(msg, { kind: 'error' }); if (el) el.focus(); };
      const bp = withRate ? bpNow() : last.bp;
      const err = rateProblem({ bp });
      if (err) { fail(err, rate); return; }
      const counts = {};
      if (withCount) {
        counts.app = amountOf(inApp); counts.cash = amountOf(cash);
        if (counts.app === null) { fail('اكتب كم في التطبيق الآن (أو 0)', inApp); return; }
        if (counts.cash === null) { fail('اكتب كم معك كاش الآن (أو 0)', cash); return; }
      }
      busy = true;
      try {
        await app.liquidity.setup({ side: side === 'app' ? 'app' : 'cash', bp, ...counts });
        feedback.ok(); close();
        if (onSaved) onSaved();
      } catch (x) { busy = false; fail(x.message || 'تعذّر الحفظ'); }
    },
  },
    withRate ? h('div', null,
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'أيهما أرخص اليوم؟'), chips, hint),
      rateBox, example) : null,
    withCount ? h('div', null,
      field('كم في التطبيق الآن؟', inApp, 'مجموع حساباتك في البنك والمحافظ، كما تراها في التطبيقات.'),
      field('كم معك كاش الآن؟', cash, 'في الدرج والخزنة وما عندك في البيت من مال المحل.'),
      h('p', { class: 'muted small' }, 'تكتبهما مرة، وبعدها يحسب التطبيق وحده كل بيع ودفعة ومصروف. وتصحّحهما متى شئت.')) : null,
    button(part === 'all' ? 'ابدأ' : 'حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: part === 'rate' ? 'سعر اليوم' : part === 'count' ? 'كم معك الآن؟' : 'ميزان الكاش والتطبيق' });
  setTimeout(() => (withRate ? (side === 'same' ? null : rate) : inApp)?.focus(), 200);
}

/** ورقة «حوّلت مالًا»: أعطيت كذا ووصلك كذا. from: المال الذي خرج ('cash' | 'app'). amount: مقترح. */
export async function convertSheet({ from: start = null, amount = null, onSaved = null } = {}) {
  const cfg = app.liquidity.config();
  const choices = await app.accounting.moneyChoices();
  const bySide = { cash: [POCKET, ...choices.filter((c) => c.side === 'cash')], app: choices.filter((c) => c.side === 'app') };
  if (!bySide.app.length) { toast('أضف طريقة تحويل أولًا (بنك أو محفظة) من الإعدادات ← طرق الدفع', { kind: 'info', ms: 4500 }); return; }
  let side = start || cfg.side;
  let touched = false; // كتب «وصلك» بنفسه: لا نغيّره
  const gave = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0', value: amount ? plain(amount) : '' });
  const got = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0' });
  const fee = h('div', { class: 'lq-example', 'aria-live': 'polite' });
  const places = h('div');
  let fromPick, toPick;
  const paint = () => {
    const g = amountOf(gave);
    if (!touched) got.value = g ? plain(netFrom(side, g, cfg)) : '';
    const r = amountOf(got);
    const d = g && r !== null ? g - r : null;
    fill(fee, d === null ? rateText(cfg) : d > 0 ? ['العمولة ', m(d), ' — تُسجَّل مصروفًا'] : d < 0 ? ['وصلك أكثر بـ ', m(-d), ' — يُسجَّل إيرادًا'] : 'بلا عمولة');
  };
  const paintPlaces = () => {
    fromPick = moneyPicker(bySide[side]); toPick = moneyPicker(bySide[side === 'cash' ? 'app' : 'cash']);
    fill(places, h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'خرج من'), fromPick.el), h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'وصل إلى'), toPick.el));
  };
  gave.addEventListener('input', paint);
  got.addEventListener('input', () => { touched = !!got.value.trim(); paint(); });
  const chips = chipsOf([['cash', 'كاش إلى التطبيق'], ['app', 'من التطبيق إلى كاش']], () => side, (k) => { side = k; touched = false; paintPlaces(); paint(); });
  paintPlaces(); paint();
  const date = dateInput();
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      try {
        const [g, r] = [amountOf(gave) || 0, amountOf(got) || 0];
        const ids = await app.accounting.saveConversion({ from: fromPick.get(), to: toPick.get(), gave: g, got: r, date: date.get() });
        feedback.ok(); close();
        toast(`سُجّل: خرج ${formatMoney(g, cur())} ووصل ${formatMoney(r, cur())}`, { kind: 'ok', ms: 4500, undo: async () => { for (const id of ids) await app.accounting.voidVoucher(id); if (onSaved) onSaved(); } });
        if (onSaved) onSaved();
      } catch (x) { busy = false; feedback.error(); toast(x.errors?.amount || x.message || 'تعذّر الحفظ', { kind: 'error' }); }
    },
  },
    h('div', { class: 'field' }, chips),
    h('div', { class: 'grid-2' }, field('أعطيت', gave), field('وصلك', got)),
    fee, places,
    field('التاريخ', date.el),
    button('حفظ التحويل', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: 'حوّلت مالًا' });
  setTimeout(() => gave.focus(), 200);
}

function acceptsSheet(r, onSaved) {
  const pick = acceptsPicker(r.id);
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      await app.liquidity.setAccepts(r.id, pick.value());
      feedback.ok(); close();
      if (onSaved) onSaved();
    },
  },
    h('div', { class: 'pay-total' }, h('span', null, `عليك له، ${whenText(r.date, r.days)}`), money(r.amount)),
    pick.el,
    button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    button('افتح صفحة التاجر', { kind: 'text', block: true, onclick: () => { close(); navigate(r.route); } }),
  ), { title: r.name });
}

export function renderLiquidity(el) {
  const top = h('div'), plan = h('div'), profit = h('div'), thin = h('div'), foot = h('div');
  let period = 'month', allThin = false, turn = 0;
  el.append(header('ميزان الكاش والتطبيق', { back: true }), h('div', { class: 'page split' }, h('div', null, top, plan), h('div', null, profit, thin, foot)));

  function paintIntro() {
    for (const x of [plan, profit, thin, foot]) fill(x);
    fill(top, emptyState('swap', 'كاشك ورصيدك ليسا مالًا واحدًا',
      'تحويل الكاش إلى رصيد بعمولة، وبعض التجار لا يقبلون إلا التطبيق. اكتب عمولة اليوم وكم معك من كل واحد، فنقول لك: هل يكفي ما عليك قبل موعده، كم تحوّل، وكم يبقى من ربحك.',
      button('ابدأ', { icon: 'check', size: 'lg', onclick: () => setupSheet({ onSaved: load }) })),
    h('p', { class: 'muted small lq-private' }, icon('lock', 16), ' تراها أنت وحدك. لا تظهر لموظف ولا لزبون، ولا تغيّر أسعارك.'));
  }

  function paintTop(cfg, p) {
    const age = rateAge(cfg, Date.now());
    const bad = p.rows.find((r) => r.state !== 'ok');
    const worth = cfg.side === 'app' ? p.have.app : p.have.cash;
    const box = (ic, label, v) => h('button', { class: 'lq-side', type: 'button', 'aria-label': `${label} ${formatMoney(v, cur())} — صحّح الرقم`, onclick: () => setupSheet({ part: 'count', onSaved: load }) },
      h('span', { class: 'lq-label' }, icon(ic, 18), label), h('strong', { class: v < 0 ? 'owed' : '' }, money(v)));
    const t = bad ? shortageText(bad, cur()) : null;
    fill(top,
      h('div', { class: 'lq-pair' }, box('cash', 'كاش معك', p.have.cash), h('span', { class: 'lq-mid' }, icon('swap', 20)), box('phone', 'في التطبيق', p.have.app)),
      h('div', { class: 'list' },
        row({ icon: 'edit', title: rateText(cfg), sub: cfg.bp && worth > 0 ? [cfg.side === 'app' ? 'رصيدك كله يساوي كاشًا ' : 'كاشك كله يساوي في التطبيق ', m(netFrom(cfg.side, worth, cfg))] : 'اضغط إن تغيّر السعر', onclick: () => setupSheet({ part: 'rate', onSaved: load }) })),
      p.have.cash < 0 || p.have.app < 0 ? h('button', { class: 'notice-row warn', type: 'button', onclick: () => setupSheet({ part: 'count', onSaved: load }) }, icon('alert', 22),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, 'الرقم تحت الصفر'), h('span', { class: 'row-sub' }, 'خرج مال لم يكن في العدّ. اضغط واكتب ما معك الآن'))) : null,
      age >= RATE_STALE_DAYS ? h('div', { class: 'notice-row warn' }, icon('calendar', 22),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, `السعر مكتوب منذ ${age} ${age <= 10 ? 'أيام' : 'يومًا'}`), h('span', { class: 'row-sub' }, cfg.bp ? `ما زالت العمولة ${bpText(cfg.bp)}؟` : 'ما زالا متساويين؟')),
        button('نعم', { kind: 'outline', onclick: async () => { await app.liquidity.confirmRate(); feedback.ok(); } })) : null,
      bad ? h('button', { class: `notice-row ${bad.state === 'short' || bad.days <= 2 ? 'danger' : 'warn'}`, type: 'button', onclick: () => (bad.convert ? convertSheet({ from: bad.from, amount: bad.convert, onSaved: load }) : bad.kind === 'supplier' ? acceptsSheet(bad, load) : navigate(bad.route)) },
        icon('alert', 22), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, t.title), h('span', { class: 'row-sub' }, t.sub)), icon('chevron', 18)) : null,
      h('div', { class: 'product-actions' },
        button('حوّلت مالًا', { icon: 'swap', onclick: () => convertSheet({ onSaved: load }) }),
        button('عُدّ من جديد', { kind: 'outline', icon: 'refresh', onclick: () => setupSheet({ part: 'count', onSaved: load }) })));
  }

  function paintPlan(cfg, p) {
    const what = { supplier: '', cheque: 'شيك · ', salary: 'راتب · ' };
    const line = (r) => {
      const fix = r.state === 'ok' ? null : r.state === 'convert' ? ['حوّل ', m(r.convert), r.cost ? [' (عمولته ', m(r.cost), ')'] : null] : ['ينقصك ', m(r.short)];
      return h('button', { class: 'row row-tap', type: 'button', onclick: () => (r.kind === 'supplier' ? acceptsSheet(r, load) : navigate(r.route)) },
        h('span', { class: `row-ic lq-${r.state}` }, icon(r.state === 'ok' ? 'check' : 'alert', 22)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.name || 'شيك'),
          h('span', { class: 'row-sub' }, what[r.kind], howText(r), ' · ', whenText(r.date, r.days)),
          fix ? h('span', { class: `row-sub lq-fix lq-${r.state}` }, fix) : null),
        h('span', { class: 'row-end strong' }, money(r.amount)));
    };
    const total = (side) => (p.totals[side].convert ? h('p', { class: 'muted small' }, 'لكل المواعيد: حوّل ', m(p.totals[side].convert), side === 'app' ? ' من الكاش' : ' من التطبيق', p.totals[side].cost ? ['، وعمولتها ', m(p.totals[side].cost)] : null, '. ما تبيعه حتى الموعد يقلّلها.') : null);
    fill(plan, h('h2', { class: 'section-title' }, 'هل يكفي ما عليك؟'),
      p.rows.length ? h('div', { class: 'list' }, ...p.rows.map(line))
        : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'لا مواعيد دفع خلال شهر. افتح التاجر واكتب «موعد الدفع» وماذا يقبل منك، فيظهر هنا ونحسب لك هل يكفي ما معك.'), button('التجار', { kind: 'outline', icon: 'truck', onclick: () => navigate('/suppliers') })),
      total('app'), total('cash'),
      p.undated.length ? h('button', { class: 'due-strip due-none', type: 'button', onclick: () => navigate(p.undated.length === 1 ? `/suppliers/view?id=${p.undated[0].id}` : '/suppliers') }, icon('calendar', 22),
        h('span', { class: 'row-main' }, h('strong', null, p.undated.length === 1 ? `${p.undated[0].name}: بلا موعد دفع` : `${p.undated.length} تجار يقبلون التطبيق فقط، بلا موعد`), h('span', null, 'اكتب الموعد ليدخل الحساب')), icon('chevron', 18)) : null);
  }

  async function paintProfit(cfg) {
    if (!cfg.bp) { fill(profit); return; }
    const mine = ++turn;
    const range = periodRange(period, new Date());
    const report = buildReport(await loadData(range));
    const r = await app.liquidity.profit(range, report.netProfit);
    if (mine !== turn || !r) return;
    const kv = (label, v, cls = '') => h('div', { class: `row ${cls}` }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, label)), h('span', { class: `row-end strong ${v < 0 ? 'owed' : ''}` }, v === null ? '—' : money(v)));
    const cheap = cfg.side === 'app' ? 'رصيد بقي في التطبيق' : 'كاش بقي معك';
    fill(profit, h('h2', { class: 'section-title' }, 'ربحك بعد العمولة'),
      chipsOf(PERIODS, () => period, (k) => { period = k; paintProfit(app.liquidity.config()); }),
      h('div', { class: 'list lq-profit' },
        kv('صافي الربح', r.profit),
        kv(`${cheap} من بيع المدة`, r.left),
        kv(`عمولة تحويله (${bpText(cfg.bp)})`, r.cost ? -r.cost : 0),
        kv('يبقى لك', r.real, 'lq-real')),
      h('p', { class: 'muted small' }, 'لو حوّلت ما بقي كله بسعر اليوم. ما دفعته منه لتاجر أو مصروف لا عمولة عليه، وما حوّلته فعلًا عمولته محسوبة في صافي الربح.'));
  }

  async function paintThin(cfg) {
    const list = await app.liquidity.thin();
    if (!list.length) { fill(thin); return; }
    const shown = allThin ? list.slice(0, 200) : list.slice(0, THIN_FIRST);
    fill(thin, h('h2', { class: 'section-title' }, `أصناف ربحها أقل من العمولة (${list.length})`),
      h('p', { class: 'muted small' }, cfg.side === 'app' ? 'إن بعتها بالتطبيق ودفعت ثمنها كاشًا تخسر فيها.' : 'إن بعتها بالكاش ودفعت ثمنها بالتطبيق تخسر فيها. اطلبها من تاجر يقبل الكاش، أو راجع سعرها.'),
      h('div', { class: 'list' }, ...shown.map((x) => row({
        icon: 'tag', title: x.product.name, sub: ['ربحها ', m(x.margin), ' والعمولة ', m(x.fee)], end: h('span', { class: 'owed' }, money(x.left)),
        onclick: () => navigate(`/products/edit?id=${x.product.id}`),
      }))),
      list.length > shown.length ? button('عرض الكل', { kind: 'text', block: true, onclick: () => { allThin = true; paintThin(cfg); } }) : null);
  }

  async function load() {
    const cfg = app.liquidity.config();
    if (!cfg) { paintIntro(); return; }
    const p = await app.liquidity.plan();
    if (!p) { paintIntro(); return; }
    paintTop(cfg, p); paintPlan(cfg, p);
    fill(foot, h('p', { class: 'muted small lq-private' }, icon('lock', 16), ' تراها أنت وحدك. العمولة لا تظهر لزبون ولا تُضاف على من يدفع كاشًا.'),
      button('أوقف الميزان', { kind: 'text', block: true, onclick: async () => {
        await app.liquidity.stop(); load();
        toast('أُوقف الميزان وتنبيهاته', { undo: async () => { await app.liquidity.setup({ side: cfg.side, bp: cfg.bp }); load(); } });
      } }));
    await Promise.all([paintProfit(cfg), paintThin(cfg)]);
  }

  load();
  const offData = bus.on('data', load), offShop = bus.on('shop', load);
  return () => { turn += 1; offData(); offShop(); };
}
