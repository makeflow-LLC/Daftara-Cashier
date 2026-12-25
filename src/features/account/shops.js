// محلاتي: كل محلات صاحب المحل في شاشة واحدة — كم باع كل محل وكم ربح، والتبديل بينها، وفرع جديد بأصناف هذا المحل.
// كل محل مستقل بمخزونه وصندوقه وموظفيه واشتراكه. الخدمة في core/shops.js، والمنطق في domain/shops.js.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, secretMoney, button, input, field, switchRow } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { SHOP_TYPES } from '../../domain/features.js';
import { periodRange } from '../../domain/reports.js';
import { groupTotals, quietDays } from '../../domain/shops.js';
import { dateTimeText } from '../../domain/invoice.js';

const isOwner = () => !app.staff || !!app.user?.owner;
/** هل عند صاحب المحل أكثر من محل على هذا الجهاز، ومن يستعمله الآن صاحبه؟ */
export const canSwitch = () => isOwner() && !!app.shops?.several;

async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  const label = btn.lastChild && btn.lastChild.textContent;
  try { await fn(); } catch (e) {
    feedback.error();
    toast(e.message || 'لم يتم، حاول مرة أخرى', { kind: 'error', ms: 5000 });
    if (btn.lastChild && label) btn.lastChild.textContent = label;
  } finally { btn.disabled = false; }
}
const say = (btn, text) => { if (btn.lastChild) btn.lastChild.textContent = text; };

/** ينتقل إلى محل على هذا الجهاز. المحل الذي له موظفون يُقفل قبل تركه: لا يدخله من يجلس في الفرع. */
export async function goShop(db) {
  if (app.staff) await app.setUser(null);
  app.shops.open(db);
  location.hash = '#/';
  location.reload();
}

/** تبديل سريع من اسم المحل في الرئيسية. */
export function switchSheet() {
  const { list, active } = app.shops.registry;
  openSheet((close) => h('div', null,
    h('div', { class: 'list' }, ...list.map((s) => h('button', { class: 'row row-tap', type: 'button', disabled: s.db === active, onclick: () => { feedback.tap(); goShop(s.db); } },
      h('span', { class: `row-ic ${s.db === active ? 'ic-ok' : ''}` }, icon(s.db === active ? 'check' : 'store', 22)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, s.name), s.db === active ? h('span', { class: 'row-sub' }, 'أنت هنا الآن') : null),
      s.db === active ? null : icon('chevron', 20)))),
    button('مبيعات كل المحلات', { block: true, icon: 'chart', onclick: () => { close(); navigate('/shops'); } })), { title: 'إلى أي محل؟' });
}

const RANGES = [['today', 'اليوم'], ['week', '7 أيام'], ['month', 'هذا الشهر'], ['lastMonth', 'الشهر الماضي']];

export function renderShops(el) {
  let state = null;
  let range = 'today';
  let result = null;
  let run = 0;
  const top = h('div');
  const body = h('div');
  const foot = h('div');
  el.append(header('محلاتي', { back: true }), h('div', { class: 'page' }, top, body, foot));

  // ---------- الأرقام ----------
  async function loadNumbers() {
    const mine = ++run;
    const r = periodRange(range);
    const next = await app.shops.summary(state, { from: r.from, to: r.to, key: `${range}:${r.from.slice(0, 10)}` });
    if (mine !== run) return;
    result = next;
    paint();
  }

  function shopRow(s) {
    const quiet = quietDays(s);
    const known = s.source !== 'none';
    return h('button', { class: `row row-tap shop-row ${s.current ? 'on' : ''}`, type: 'button', onclick: () => shopSheet(s) },
      h('span', { class: 'row-ic' }, icon('store', 22)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, s.name, s.current ? h('span', { class: 'dt-tag' }, 'أنت هنا') : null, s.root ? h('span', { class: 'dt-tag alt' }, 'الرئيسي') : null),
        h('span', { class: 'row-sub' }, !known ? 'أرقامه تظهر مع الإنترنت'
          : [s.count ? `${s.count} فاتورة` : 'لا بيع في هذه المدة', s.credit > 0 ? [' · آجل ', money(s.credit, s.currency)] : null,
            quiet ? h('span', { class: 'owed' }, ` · لم يبع منذ ${quiet === 2 ? 'يومين' : `${quiet} ${quiet <= 10 ? 'أيام' : 'يومًا'}`}`) : null])),
      known ? h('span', { class: 'row-end' }, money(s.sales - s.returns, s.currency)) : null, icon('chevron', 20));
  }

  function paint() {
    const several = state.shops.length > 1;
    fill(top, several ? h('div', { class: 'chips chips-scroll' }, ...RANGES.map(([k, l]) => h('button', { class: `chip ${range === k ? 'on' : ''}`, type: 'button', onclick: () => { range = k; paint(); loadNumbers(); } }, l))) : null);
    if (!several) { fill(body, intro()); fill(foot, addButtons(true)); return; }
    const rows = result ? result.rows : null;
    const totals = rows ? groupTotals(rows.filter((r) => r.source !== 'none')) : [];
    const old = rows && rows.some((r) => r.source === 'last');
    fill(body,
      ...totals.map((t) => h('div', { class: 'balance-card clear shops-total' },
        h('div', { class: 'hero-label' }, `باعت محلاتك ${RANGES.find(([k]) => k === range)[1]}`), h('div', { class: 'hero-value' }, money(t.net, t.currency)),
        h('div', { class: 'hero-mini-label' }, 'ربح ', secretMoney(t.profit, t.currency), t.expenses ? [' · مصاريف ', money(t.expenses, t.currency)] : null),
        h('div', { class: 'hero-mini-label' }, 'كاش ', money(t.cash, t.currency), ' · تطبيق ', money(t.app, t.currency), t.credit ? [' · آجل ', money(t.credit, t.currency)] : null))),
      old ? h('p', { class: 'muted small' }, 'بلا إنترنت: أرقام المحلات الأخرى كما كانت ', num(dateTimeText(result.at))) : null,
      rows ? h('div', { class: 'list' }, ...rows.map(shopRow)) : h('div', { class: 'list' }, ...state.shops.map((s) => h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('store', 22)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, s.name), h('span', { class: 'row-sub' }, 'نحسب أرقامه…'))))));
    fill(foot, groupCard(), addButtons(false));
  }

  function intro() {
    return h('div', null,
      h('div', { class: 'acc-card acc-info' }, h('span', { class: 'acc-ic' }, icon('store', 30)),
        h('div', null, h('strong', null, 'عندك أكثر من محل؟'), h('span', null, 'اجمعها هنا: ترى كم باع كل محل اليوم وأنت في بيتك، وتنتقل بينها بضغطة.'))),
      h('ul', { class: 'feature-list' },
        h('li', null, 'فرع جديد بأصناف محلك وأسعاره جاهزة، بلا إدخال من جديد'),
        h('li', null, 'لكل محل مخزونه وصندوقه وموظفوه وديونه وحده'),
        h('li', null, 'مجموع مبيعات محلاتك وأرباحها وديونها في شاشة واحدة'),
        h('li', null, 'مدير الفرع يدخل فرعه فقط، ولا يرى باقي محلاتك')),
      groupCard());
  }

  /** ما ينقص حتى تجتمع المحلات على الخادم: حساب للرئيسي، أو كلمة سره مرة، أو ضمّ ما لم يُضمّ. */
  function groupCard() {
    if (state.offline || state.old) return null;
    const loose = state.shops.filter((s) => s.db && !s.linked && !s.current);
    const first = app.shops.registry.list[0];
    const card = (title, text, btn) => h('div', { class: 'section' }, h('div', { class: 'acc-card acc-info' }, h('span', { class: 'acc-ic' }, icon('lock', 28)), h('div', null, h('strong', null, title), h('span', null, text))), btn);
    if (state.open) {
      if (!loose.length) return null;
      const b = button(`ضُمّها الآن`, { block: true, icon: 'plus', onclick: () => busy(b, join) });
      return card(loose.length === 1 ? `«${loose[0].name}» على هذا الجهاز فقط` : `${loose.length} محلات على هذا الجهاز فقط`, 'ضُمّها إلى مجموعتك، فترى أرقامها وتدخلها من أي جهاز لك.', b);
    }
    // محل جديد فُتح ولم يُضمّ: الضمّ يبدأ من المحل الأول
    if (loose.length && !state.branch && !state.account && first && first.shopId !== app.ctx.shopId) {
      return card('اجمع محلاتك في حساب واحد', `افتح «${first.name}» ومن «محلاتي» ضُمّ الباقي إليه.`, button(`افتح «${first.name}»`, { kind: 'outline', block: true, onclick: () => goShop(first.db) }));
    }
    if (!state.account) {
      return state.shops.length > 1 ? card('احمِ محلك الرئيسي أولًا', 'أنشئ له رقمًا وكلمة سر. بهما وحدهما تُفتح مجموعة محلاتك على أي جهاز.', button('أنشئ الحساب', { block: true, icon: 'lock', onclick: () => navigate('/account') })) : null;
    }
    if (state.shops.length < 2 && !state.branch && !(state.size > 1)) return null;
    return card(state.branch ? 'هذا المحل ضمن مجموعة محلات' : 'افتح مجموعة محلاتك', 'اكتب كلمة سر المحل الرئيسي مرة واحدة على هذا الجهاز، فترى مبيعات كل المحلات وتدخلها.', button('اكتب كلمة السر', { block: true, icon: 'lock', onclick: unlockSheet }));
  }

  async function join() {
    const r = await app.shops.joinAll(state);
    if (r.joined) toast(r.joined === 1 ? 'ضُمّ المحل إلى مجموعتك ✓' : `ضُمّت ${r.joined} محلات إلى مجموعتك ✓`, { kind: 'ok' });
    for (const f of r.failed.slice(0, 1)) toast(`«${f.name}»: ${f.message}`, { kind: 'error', ms: 5000 });
    await load();
  }

  function unlockSheet() {
    const pw = input({ type: 'password', autocomplete: 'current-password', dir: 'ltr', placeholder: 'كلمة السر' });
    const go = button('افتح', { type: 'submit', block: true, size: 'lg', icon: 'check' });
    openSheet((close) => h('form', { onsubmit: (e) => { e.preventDefault(); busy(go, async () => { await app.shops.unlock(pw.value); feedback.ok(); close(); state = await app.shops.state(); await join(); }); } },
      h('p', { class: 'muted' }, 'كلمة سر حساب المحل الرئيسي (من «حسابي»). تُكتب مرة على هذا الجهاز، وتُضمّ المحلات التي عليه إلى مجموعتك.'),
      field('كلمة السر', pw), go), { title: 'مجموعة محلاتك' });
    setTimeout(() => pw.focus(), 150);
  }

  // ---------- محل واحد ----------
  function shopSheet(s) {
    const cur = s.currency || 'ILS';
    const kv = (label, v, on = true) => (on ? h('div', { class: 'rc-kv' }, h('span', null, label), money(v, cur)) : null);
    openSheet((close) => {
      const go = button(s.db ? `افتح «${s.name}»` : 'نزّله على هذا الجهاز وافتحه', { block: true, size: 'lg', icon: 'store', onclick: () => busy(go, async () => {
        if (!s.db) say(go, 'ننزّل بيانات المحل…');
        const at = s.db ? s : await app.shops.bring(s.id);
        await goShop(at.db);
      }) });
      const cut = button('افصله عن مجموعتي', { kind: 'text', block: true, onclick: () => busy(cut, async () => {
        if (!cut.dataset.sure) { cut.dataset.sure = '1'; say(cut, 'اضغط مرة أخرى للفصل — يبقى المحل بحسابه وبياناته'); return; }
        await app.shops.cut(s.id); close(); toast(`فُصل «${s.name}» عن مجموعتك`, { kind: 'ok' }); await load();
      }) });
      return h('div', null,
        s.source === 'none' ? null : h('div', { class: 'card rep-sum' },
          kv('المبيعات', s.sales), kv('مرتجعات', -s.returns, !!s.returns), h('div', { class: 'rc-kv' }, h('span', null, 'الربح'), secretMoney(s.profit, cur)), kv('مبيعات بلا تكلفة (ليست في الربح)', s.uncosted, !!s.uncosted), kv('المصاريف', -s.expenses, !!s.expenses),
          kv('قبض نقدًا', s.cash), kv('قبض بالتطبيق', s.app, !!s.app), kv('آجل', s.credit, !!s.credit),
          kv('ديون له عند الزبائن', s.owed, !!s.owed), kv('عليه للتجار', s.owing, !!s.owing)),
        s.last_sale ? h('p', { class: 'muted small' }, 'آخر بيع: ', num(dateTimeText(s.last_sale))) : null,
        s.current ? h('p', { class: 'muted' }, 'أنت في هذا المحل الآن.') : go,
        s.linked && !s.root && state.open ? (s.phone ? cut : h('p', { class: 'muted small' }, 'لمن يدير هذا المحل: افتحه، ثم «حسابي» وضع له رقمًا وكلمة سر، فيدخله من جواله ولا يرى باقي محلاتك.')) : null);
    }, { title: s.name });
  }

  // ---------- محل جديد ----------
  function addButtons(first) {
    return h('div', { class: 'section' },
      button('محل أو فرع جديد', { block: true, size: first ? 'lg' : '', kind: first ? 'primary' : 'outline', icon: 'plus', onclick: newSheet }),
      app.config.syncEnabled ? button('عندي محل آخر له حساب', { kind: 'text', block: true, icon: 'user', onclick: accountSheet }) : null);
  }

  function newSheet() {
    let copy = true;
    let type = app.shop?.shop_type || 'other';
    const name = input({ maxlength: 60, placeholder: 'مثال: فرع البلد', autocomplete: 'off' });
    const phone = input({ type: 'tel', inputmode: 'tel', dir: 'ltr', maxlength: 20, placeholder: '059xxxxxxx' });
    const types = h('div');
    const paintTypes = () => fill(types, copy ? null : h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'نوع المحل'),
      h('div', { class: 'chips' }, ...Object.entries(SHOP_TYPES).map(([k, t]) => h('button', { class: `chip ${type === k ? 'on' : ''}`, type: 'button', onclick: () => { type = k; paintTypes(); } }, icon(t.icon, 16), t.name)))));
    const go = button('أنشئ المحل', { type: 'submit', block: true, size: 'lg', icon: 'check' });
    openSheet((close) => h('form', { onsubmit: (e) => { e.preventDefault(); busy(go, async () => {
      say(go, 'نجهّز المحل…');
      const made = await app.shops.create({ name: name.value, phone: phone.value, shopType: type, copy });
      feedback.ok(); close();
      if (state.open) {
        state = await app.shops.state();
        const r = await app.shops.joinAll(state).catch(() => null);
        if (r && r.failed.length) toast(r.failed[0].message, { kind: 'error', ms: 5000 });
      }
      load();
      readySheet(name.value.trim(), made);
    }); } },
      field('اسم المحل', name), field('هاتفه على الفاتورة (اختياري)', phone),
      h('div', { class: 'list' }, switchRow({ title: `انسخ أصناف «${app.shop?.name || 'محلي'}»`, sub: 'الأصناف وأسعارها وتصنيفاتها وإعدادات المحل. بلا كميات ولا زبائن ولا موظفين', checked: true, onchange: (on) => { copy = on; paintTypes(); } })),
      types,
      h('p', { class: 'muted small' }, 'لكل محل اشتراكه، ومخزونه وصندوقه وموظفوه وديونه وحده.'),
      go), { title: 'محل أو فرع جديد' });
    setTimeout(() => name.focus(), 150);
  }

  function readySheet(name, made) {
    openSheet((close) => h('div', { class: 'done' }, h('div', { class: 'done-ic' }, icon('check', 40)), h('div', { class: 'done-title' }, `«${name}» جاهز`),
      h('div', { class: 'muted' }, made.products ? `نُسخ إليه ${made.products} صنف بأسعارها. ادخله وسجّل كمياته.` : 'ادخله وأضف أصنافه.'),
      button('افتحه الآن', { block: true, size: 'lg', icon: 'store', onclick: () => goShop(made.db) }),
      button('ابقَ في هذا المحل', { kind: 'text', block: true, onclick: () => close() })), { title: null });
  }

  function accountSheet() {
    const ph = input({ type: 'tel', inputmode: 'tel', dir: 'ltr', autocomplete: 'off', placeholder: '059xxxxxxx' });
    const pw = input({ type: 'password', dir: 'ltr', autocomplete: 'off', placeholder: 'كلمة السر' });
    const go = button('أضفه', { type: 'submit', block: true, size: 'lg', icon: 'check' });
    openSheet((close) => h('form', { onsubmit: (e) => { e.preventDefault(); busy(go, async () => {
      say(go, 'ننزّل بيانات المحل…');
      const r = await app.shops.addAccount(ph.value, pw.value);
      feedback.ok(); close();
      toast(r.already ? `«${r.name}» على هذا الجهاز من قبل` : `أُضيف «${r.name}» — المحل المفتوح لم يتغير`, { kind: 'ok', ms: 4000 });
      state = await app.shops.state();
      if (state.open) await app.shops.joinAll(state).catch(() => null);
      load();
    }); } },
      h('p', { class: 'muted' }, 'اكتب رقم المحل الآخر وكلمة سره. ينزل بجانب هذا المحل، ولا يُحذف شيء.'),
      field('رقم الجوال', ph), field('كلمة السر', pw), go), { title: 'أضف محلًا له حساب' });
    setTimeout(() => ph.focus(), 150);
  }

  async function load() {
    await app.shops.recover();
    state = await app.shops.state();
    if (state.shops.length > 1) { paint(); await loadNumbers(); } else paint();
  }
  load();
  let t = null;
  const off = bus.on('data', (e) => { if (['invoices', 'payments', 'expenses'].some((x) => e.tables.includes(x)) && state && state.shops.length > 1) { clearTimeout(t); t = setTimeout(loadNumbers, 1500); } });
  return () => { clearTimeout(t); run++; off(); };
}
