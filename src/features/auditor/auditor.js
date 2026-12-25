// شاشة المدقق المالي: أين ضاع المال وبكم، ومع كل نتيجة زر يصلحها. الأهم ثلاث فقط، والباقي بضغطة.
// لا شيء يتغير بلا تأكيد من صاحب المحل. والذكاء الاصطناعي يشرح النتائج ولا يحسبها (domain/audit-explain.js).
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, iconButton, input, field, emptyState, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney, parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { formatQty } from '../../domain/units.js';
import { AUDIT_GROUPS, AUDIT_KINDS, TOP, findingsOf, auditSections, count } from '../../domain/auditor.js';
import { explainPayload, readExplain, explainKey, staffNames } from '../../domain/audit-explain.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { aiAvailable, explainAudit, errorText } from '../ask/agent.js';
import { exportSections } from '../reports/reports.js';
import { showReceipt } from '../sale/receipt.js';

const cur = () => app.shop?.base_currency || 'ILS';
const PERIODS = [[90, '90 يومًا'], [30, '30 يومًا'], [7, '7 أيام']];
const EXPLAIN = 'auditor:explain'; // meta: آخر شرح { key, raw }
const results = (n) => count(n, 'نتيجة واحدة', 'نتيجتان', 'نتائج', 'نتيجة');
const errText = (e) => (e.errors && Object.values(e.errors)[0]) || e.message || 'تعذّر الحفظ';

/** ورقة تصحيح السعر: القديم والتكلفة والمقترح، والقرار له. */
function priceSheet(fix, onDone) {
  const minor = CURRENCIES[cur()]?.minor ?? 2;
  const plain = (v) => formatDecimal(v, minor, { trim: true, group: false });
  const price = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', value: plain(fix.suggest || fix.from), 'aria-label': 'سعر البيع الجديد', oninput: () => paint() });
  const gain = h('p', { class: 'aud-gain', 'aria-live': 'polite' });
  function paint() {
    const v = parseMoney(price.value || '', cur());
    const left = v > 0 ? v - fix.cost : null;
    gain.className = `aud-gain ${left === null ? '' : left < 0 ? 'bad' : 'ok'}`;
    fill(gain, left === null ? 'اكتب السعر الجديد' : left < 0 ? ['ما زلت تخسر ', num(formatMoney(-left, cur())), ' في كل واحدة'] : ['تربح ', num(formatMoney(left, cur())), ' في كل واحدة']);
  }
  paint();
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const v = parseMoney(price.value || '', cur());
      if (!(v > 0)) { feedback.error(); toast('اكتب السعر الجديد', { kind: 'error' }); price.focus(); return; }
      if (v === fix.from) { toast('هذا هو السعر الحالي', { kind: 'error' }); return; }
      busy = true;
      try {
        const back = await app.auditor.fixPrice(fix.product_id, v);
        feedback.ok(); close(); onDone();
        toast(`سعر «${fix.name}» صار ${formatMoney(v, cur())}`, { kind: 'ok', undo: async () => { await app.auditor.undoFix(fix.product_id, back); onDone(); } });
      } catch (err) { busy = false; feedback.error(); toast(errText(err), { kind: 'error' }); }
    },
  },
    h('div', { class: 'card' },
      h('div', { class: 'kv' }, h('span', null, 'السعر الآن'), h('b', null, money(fix.from, cur()))),
      h('div', { class: 'kv' }, h('span', null, 'كلّفك'), h('b', null, money(fix.cost, cur())))),
    field('سعر البيع الجديد', price, fix.keep ? 'اقتراح يحفظ نسبة ربحك السابقة من هذا الصنف. غيّره كما تشاء.' : 'اقتراح بنسبة ربح مثل بقية أصنافك. غيّره كما تشاء.'),
    gain,
    h('div', { class: 'rc-actions' }, button('غيّر السعر', { type: 'submit', block: true, size: 'lg', icon: 'check' }))), { title: fix.name });
}

export function renderAuditor(el) {
  const page = h('div', { class: 'page aud' });
  let report = null, gains = null, explain = null, canExplain = false, asking = false, days = 90, all = false, run = 0, marked = false, dead = false;

  const share = iconButton('send', 'صدّر التقرير', () => report && openSheet((close) => h('div', null, ...[['pdf', 'PDF'], ['xlsx', 'Excel']].map(([type, label]) => button(label, {
    kind: 'outline', block: true, icon: 'receipt', onclick: () => { close(); exportSections({ type, title: 'تقرير المدقق المالي', sub: `${app.shop.name} — آخر ${report.days} يومًا`, sections: auditSections(report, { currency: cur() }), name: 'auditor' }); },
  }))), { title: 'صدّر التقرير' }));
  el.append(header('المدقق المالي', { back: true, actions: app.feature('auditor') ? [share] : [] }), page);

  if (!app.feature('auditor')) {
    fill(page,
      h('div', { class: 'aud-off' }, icon('search', 44), h('h2', null, 'أين ضاع مالي؟'),
        h('p', null, 'يفحص المدقق فواتيرك ومشترياتك وصندوقك ومخزونك لآخر 90 يومًا، ويقول لك أين ضاع مالك وبكم، ومع كل نتيجة زر يصلحها.')),
      h('div', { class: 'list' }, ...AUDIT_GROUPS.map((g) => h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon(g.icon, 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, g.name))))),
      h('p', { class: 'muted small aud-note' }, 'ميزة تجريبية. الفحص على جهازك وبلا إنترنت، ولا يغيّر شيئًا إلا بموافقتك.'),
      button('شغّل المدقق', { block: true, size: 'lg', icon: 'check', onclick: async () => {
        await app.updateShopSettings({ features: { ...app.features, auditor: true } });
        feedback.ok(); navigate('/auditor', { replace: true });
      } }));
    return undefined;
  }

  // ---------- النتيجة ----------
  const go = (f) => {
    const x = f;
    if (x.type === 'price') return priceSheet(x, load);
    if (x.type === 'invoice') return showReceipt(x.id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true, onChanged: load });
    return navigate(x.path);
  };
  const know = async (f) => {
    await app.auditor.know(f.key); feedback.tap(); await load();
    toast('لن أذكرها لك الآن', { undo: async () => { await app.auditor.know(f.key, false); await load(); } });
  };
  const lineRow = (l) => {
    const act = l.fix ? () => go(l.fix) : l.invoice_id ? () => go({ type: 'invoice', id: l.invoice_id }) : null;
    const inside = [h('span', { class: 'row-main' }, h('span', { class: 'aud-line-t' }, l.label), l.sub ? h('span', { class: 'row-sub' }, l.sub) : null),
      l.value ? money(l.value, cur()) : null, act ? icon(l.fix ? 'edit' : 'chevron', 16) : null];
    return act ? h('button', { class: 'aud-line tap', type: 'button', onclick: act }, ...inside) : h('div', { class: 'aud-line' }, ...inside);
  };
  function card(f) {
    const k = AUDIT_KINDS[f.kind], say = explain?.items.get(f.key);
    return h('article', { class: `aud-card ${k.tone}` },
      h('div', { class: 'aud-head' }, h('span', { class: `state-chip aud-chip ${k.tone}` }, k.label), f.amount ? h('strong', { class: 'aud-amount' }, money(f.amount, cur())) : null),
      h('h3', null, f.title),
      h('p', { class: 'aud-text' }, f.text),
      f.lines?.length ? h('div', { class: 'aud-lines' }, ...f.lines.map(lineRow)) : null,
      say ? h('div', { class: 'aud-say' }, icon('sparkles', 18), h('div', null, say.why ? h('p', null, say.why) : null, say.action ? h('p', null, h('b', null, 'هذا الأسبوع: '), say.action) : null)) : null,
      h('div', { class: 'aud-acts' },
        f.fix ? button(f.fix.label, { onclick: () => go(f.fix) }) : null,
        button('تمام، أعرفها', { kind: 'text', onclick: () => know(f) })));
  }

  // ---------- الشرح ----------
  const payload = () => explainPayload(report, { staff: staffNames(app.shop?.settings?.staff), suppliers: report.suppliers, currency: cur() });
  async function askWhy() {
    if (asking || !report) return;
    asking = true; paint();
    const mine = report, p = payload();
    try {
      const raw = await explainAudit(p.text);
      const got = readExplain(raw, p);
      if (!got) throw Object.assign(new Error('empty'), { code: 'empty' });
      await app.meta.set(EXPLAIN, { key: explainKey(p), raw });
      if (report === mine) explain = got;
      feedback.ok();
    } catch (e) {
      feedback.error();
      toast(e.code === 'empty' ? 'لم يصلني شرح أثق بأرقامه. النتائج أمامك كما حُسبت.' : errorText(e.code, e.shop), { kind: 'error', ms: 4500 });
    }
    asking = false;
    if (!dead) paint();
  }
  const whyBox = () => {
    if (explain?.summary) return h('div', { class: 'aud-say top' }, icon('sparkles', 20), h('div', null, h('p', null, explain.summary), h('p', { class: 'muted small' }, 'كتبه المساعد الذكي من النتائج أدناه. الأرقام محسوبة من سجلاتك.')));
    if (explain || !canExplain || !report.findings.length) return null;
    return h('div', { class: 'aud-why' }, button(asking ? 'أقرأ النتائج…' : 'اشرحها لي وقل بماذا أبدأ', { kind: 'outline', block: true, icon: 'sparkles', onclick: askWhy }),
      h('p', { class: 'muted small' }, 'يُرسل النتائج وحدها إلى المساعد الذكي، بلا أسماء زبائنك وموظفيك وتجارك. يُحسب سؤالًا واحدًا.'));
  };

  // ---------- الرسم ----------
  const total = (label, sub, v, tone) => h('div', { class: `aud-total ${tone}` }, h('span', { class: 'aud-total-l' }, label), h('strong', null, money(v, cur())), h('span', { class: 'aud-total-s' }, sub));
  function savings() {
    if (!gains?.items.length) return null;
    const drops = gains.items.filter((x) => x.drop);
    if (!gains.total && !drops.length) {
      return h('div', { class: 'card aud-save' }, h('div', { class: 'aud-save-top' }, icon('coins', 24), h('div', null, h('strong', null, count(gains.items.length, 'صحّحت سعر صنف واحد', 'صحّحت سعر صنفين', 'أصناف صحّحت أسعارها', 'صنفًا صحّحت أسعارها')),
        h('p', { class: 'muted small' }, 'مع كل بيع بعد الآن أحسب لك هنا كم كسبت من ذلك.'))));
    }
    return h('div', { class: 'card aud-save' },
      h('div', { class: 'aud-save-top' }, icon('coins', 24), h('div', null, h('strong', null, 'كسبت من الأسعار التي صحّحتها هنا'), h('div', { class: 'aud-save-v' }, money(gains.total, cur())))),
      h('p', { class: 'muted small' }, 'فرق السعر على ما بعته فعلًا بعد التصحيح، بلا تقدير.'),
      ...gains.items.slice(0, 3).map((x) => h('div', { class: 'kv' }, h('span', null, x.name), h('b', null, money(x.gain, cur())))),
      ...drops.slice(0, 2).map((x) => h('p', { class: 'gb-tip' }, icon('bulb', 18), h('span', null, `بيع «${x.name}» نزل ${x.drop}% بعد رفع سعره (بعت منه ${formatQty(x.sold)}). راجع السعر الجديد.`))));
  }
  function paint() {
    const list = report.findings, t = report.totals, known = Object.keys(app.auditor.known()).length;
    const chips = h('div', { class: 'chips' }, ...PERIODS.map(([d, l]) => h('button', { class: `chip ${days === d ? 'on' : ''}`, type: 'button', 'aria-pressed': days === d ? 'true' : 'false', onclick: () => { days = d; load(); } }, l)));
    const scanned = h('p', { class: 'muted small aud-scan' }, `فحصت ${count(report.scanned.invoices, 'فاتورة واحدة', 'فاتورتين', 'فواتير', 'فاتورة')} في آخر ${count(report.scanned.days, 'يوم', 'يومين', 'أيام', 'يومًا')}.`);
    const head = [chips, scanned];
    if (!report.scanned.invoices) {
      fill(page, ...head, emptyState('search', 'لا فواتير في هذه المدة', 'حين تبيع وتشتري من التطبيق، يفحص المدقق ما سجّلته ويقول لك أين يضيع المال.'));
      return;
    }
    fill(page, ...head,
      h('div', { class: 'aud-totals' }, total('خسارة مؤكدة', 'خرجت فعلًا', t.lost, 'bad'), total('يحتاج مراجعة', 'ربح فات أو له سبب', t.check, 'warn'), total('مال محبوس', 'لك لكنه واقف', t.stuck, 'info')),
      whyBox(),
      list.length ? null : emptyState('check', 'لم أجد ما يستحق أن أشغلك به', report.coverage.length ? 'لكن بعض الأشياء لم أستطع فحصها، تراها أدناه.' : 'أفحص من جديد كلما فتحت هذه الصفحة.'),
      list.length ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, all ? `كل النتائج (${list.length})` : list.length > TOP ? `أهم ${TOP} من ${results(list.length)}` : 'ما وجدته'),
        ...(all ? AUDIT_GROUPS.flatMap((g) => { const x = findingsOf(list, g.id); return x.length ? [h('h3', { class: 'aud-group' }, icon(g.icon, 20), g.name), ...x.map(card)] : []; }) : list.slice(0, TOP).map(card)),
        list.length > TOP ? button(all ? 'أظهر الأهم فقط' : `عرض الكل (${list.length})`, { kind: 'outline', block: true, onclick: () => { all = !all; paint(); if (!all) page.scrollIntoView(); } }) : null) : null,
      savings(),
      report.coverage.length ? h('section', { class: 'section' }, h('h2', { class: 'section-title' }, 'ما لم أستطع فحصه'),
        h('div', { class: 'list' }, ...report.coverage.map((x) => h('button', { class: 'row row-tap', type: 'button', onclick: () => navigate(x.path) }, h('span', { class: 'row-ic' }, icon('eyeOff', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, x.title), h('span', { class: 'row-sub' }, x.sub)), icon('chevron', 18))))) : null,
      known ? button(`أعد عرض ما قلت إنك تعرفه (${known})`, { kind: 'text', block: true, onclick: async () => { await app.auditor.forget(); await load(); } }) : null,
      h('p', { class: 'muted small aud-note' }, 'المدقق يقرأ ما سجّلته أنت: ما لم يُسجَّل لا يراه. ولا يغيّر شيئًا بنفسه.'));
  }

  async function load() {
    const mine = ++run;
    if (!report) fill(page, h('div', { class: 'aud-off' }, icon('search', 44), h('p', null, 'أفحص فواتيرك وصندوقك ومخزونك…')));
    try {
      const [r, g] = [await app.auditor.report(days), await app.auditor.gains()];
      if (mine !== run || dead) return;
      report = r; gains = g; explain = null;
      const kept = await app.meta.get(EXPLAIN);
      if (kept) { const p = payload(); if (kept.key === explainKey(p)) explain = readExplain(kept.raw, p); }
      if (mine !== run || dead) return;
      paint();
      if (!marked && days === 90) { marked = true; await app.auditor.markSeen(r); }
    } catch (e) {
      if (mine !== run || dead) return;
      fill(page, emptyState('alert', 'تعذّر الفحص', errText(e), button('حاول من جديد', { onclick: load })));
    }
  }
  load();
  aiAvailable().then((on) => { canExplain = on; if (on && report && !dead) paint(); }, () => {});
  const later = () => { clearTimeout(later.t); later.t = setTimeout(load, 400); };
  const off = bus.on('data', (e) => { if (e.tables.some((t) => ['invoices', 'products', 'cash_sessions', 'movements', 'expenses', 'customer_entries'].includes(t))) later(); });
  return () => { dead = true; clearTimeout(later.t); off(); };
}

/** سطر الرئيسية: يظهر حين يجد المدقق شيئًا جديدًا يستحق، أو مرة كل أسبوع. */
export async function auditorBanner() {
  if (!app.feature('auditor') || (app.staff && !app.user?.owner)) return null;
  const g = await app.auditor.glance().catch(() => null);
  if (!g) return null;
  const m = (v) => num(formatMoney(v, cur()));
  const title = g.kind === 'urgent' ? (g.count === 1 ? 'المدقق وجد شيئًا يحتاج مراجعتك' : `المدقق وجد ${g.count === 2 ? 'أمرين جديدين' : count(g.count, '', '', 'أمور جديدة', 'أمرًا جديدًا')}`) : g.kind === 'week' ? 'تقرير المدقق الأسبوعي جاهز' : 'المدقق فحص محلك';
  const sub = g.kind === 'urgent' ? [g.title, ...(g.amount ? [' · ', m(g.amount)] : [])]
    : g.lost ? ['خسارة مؤكدة ', m(g.lost), ' — اضغط لترى أين'] : g.check ? ['يحتاج مراجعة ', m(g.check), ' — اضغط لترى أين'] : [results(g.count), ' — اضغط لتراها'];
  return h('button', { class: 'beta-banner daily-banner aud-banner', type: 'button', onclick: () => navigate('/auditor') },
    icon('search', 26), h('span', { class: 'row-main' }, h('strong', null, title), h('span', null, ...sub)), icon('chevron', 20));
}
/** زر المدقق في صفحة التقارير. */
export function auditorLink() {
  if (app.staff && !app.user?.owner) return null;
  return h('button', { class: 'beta-banner daily-banner', type: 'button', onclick: () => navigate('/auditor') },
    icon('search', 26), h('span', { class: 'row-main' }, h('strong', null, 'المدقق المالي', app.feature('auditor') ? null : ' (تجريبي)'), h('span', null, 'أين ضاع مالك وبكم في آخر 90 يومًا، ومع كل نتيجة زر يصلحها')), icon('chevron', 20));
}
