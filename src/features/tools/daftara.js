// النقل من تطبيق «دفترة»: ملف واحد (نسخته الاحتياطية) ينقل الزبائن وديونهم والتجار والأصناف معًا.
// ثلاث خطوات: اختر الملف، راجع المجاميع، انقل — وتراجع عنه إن لم يعجبك.
// والملف نفسه إن اختير من زر Excel أو من النقل من الأصيل يُفتح هنا (sendToDaftara) بدل أن يُقرأ كجدول.
// القراءة والحساب في domain/daftara.js، والحفظ في migrate-repo.js.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, row, button, field, input, emptyState, money, switchRow } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { readTables } from '../../domain/files.js';
import { detectDaftara, detectDaftaraSheets, openLocked, readDaftara, daftaraMove, codeOfSymbol, DAFTARA_NOTE, DAFTARA_SOURCE } from '../../domain/daftara.js';
import { parseRate, rateText, currency } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { openLink } from '../customers/customers.js';
import { SUPPORT_PHONE } from '../help/feedback.js';
import { pickFile } from './tools.js';

const LAST = 'daftara:last'; // meta: آخر نقل { kinds: { customer: وقته، … } } — يُتراجع عنه من هنا
const KINDS = {
  customer: { key: 'customers', perm: 'credit', title: 'الزبائن وديونهم', one: 'زبون', many: 'زبائن', icon: 'users' },
  supplier: { key: 'suppliers', perm: 'purchases', title: 'التجار وما عليك لهم', one: 'تاجر', many: 'تجار', icon: 'truck' },
  items: { key: 'items', perm: 'products', title: 'الأصناف وأسعارها', one: 'صنف', many: 'أصناف', icon: 'box' },
};
const nOf = (n, c) => `${Number(n).toLocaleString('en-US')} ${n % 100 >= 3 && n % 100 <= 10 ? c.many : c.one}`;
const WRONG = { one: 'اسم خاطئ', many: 'أسماء خاطئة' };
const MOVES = { one: 'حركة', many: 'حركات' };
const movesOf = (list) => list.reduce((s, p) => s + p.txs.length, 0);
const cur = () => app.shop?.base_currency || 'ILS';

let waiting = null; // ملف دفترة اختير من شاشة أخرى
export function sendToDaftara(found) { waiting = found; navigate('/tools/daftara', { replace: true }); }

export async function renderDaftara(el) {
  const body = h('div');
  el.append(header('النقل من دفترة', { back: true }), h('div', { class: 'page product-form' }, body));
  const allowed = Object.keys(KINDS).filter((k) => app.can(KINDS[k].perm));

  // ============ البداية ============
  async function intro() {
    const undo = await undoable();
    fill(body,
      emptyState('swap', 'انقل بياناتك من دفترة', 'ملف واحد ينقل زبائنك وتجّارك وأصنافك، وكل دين ودفعة بتاريخها وتفاصيلها. ترى المجاميع قبل أن يُحفظ شيء.',
        button('اختر ملف دفترة', { icon: 'clipboard', size: 'lg', onclick: choose })),
      h('div', { class: 'card' }, h('strong', null, 'من أين آتي بالملف؟'),
        h('ol', { class: 'steps' },
          h('li', null, 'افتح تطبيق دفترة ← الإعدادات ← «احفظ نسخة احتياطية» ← «احفظها في مكان تختاره».'),
          h('li', null, 'دفترة على جوال آخر؟ اختر «أرسلها» وأرسلها لنفسك على واتساب، ثم نزّلها على هذا الجهاز.'),
          h('li', null, 'ارجع إلى هنا واضغط «اختر ملف دفترة». اسم الملف يبدأ بـ ', num('daftara-backup'), '.')),
        h('p', { class: 'muted small' }, 'تطبيق دفترة لا يتغيّر فيه شيء. نقلت الأرصدة وحدها من قبل (من ملف Excel مثلًا)؟ اختر الملف هنا، فتحل الحركات بتفاصيلها مكان «رصيد سابق» ولا يتضاعف الدين.')),
      h('div', { class: 'list' },
        undo ? row({ icon: 'undo', title: 'تراجع عن آخر نقل', sub: `يحذف ما أضافه ولم يُستعمل بعد: ${undo.map((u) => nOf(u.count, KINDS[u.kind])).join('، ')}`, onclick: () => confirmUndo(undo.map((u) => u.kind)) }) : null,
        row({ icon: 'chat', title: 'تحتاج مساعدة؟', sub: 'راسلنا على واتساب، ننقلها معك', onclick: () => openLink(`https://wa.me/${SUPPORT_PHONE}?text=${encodeURIComponent(`مرحبًا، أحتاج مساعدة في نقل بياناتي من دفترة إلى دفترة كاشير.\nالمحل: ${app.shop?.name || '—'}`)}`) })));
  }

  async function choose() {
    // بلا تقييد لنوع الملف: ملف وصل بواتساب قد لا يعرف أندرويد أنه JSON فيظهر رماديًا لا يُختار
    const file = await pickFile('');
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let found = detectDaftara(bytes);
      if (!found) { try { found = detectDaftaraSheets(readTables(bytes, file.name).filter((t) => t.rows.length)); } catch { /* ليس جدولًا */ } }
      if (!found) throw new Error('هذا ليس ملف دفترة. اختر الملف الذي يبدأ اسمه بـ daftara-backup');
      open(found);
    } catch (e) { fail(e); }
  }
  function fail(e) {
    console.error(e);
    feedback.error();
    toast(/[؀-ۿ]/.test(e.message || '') ? e.message : 'تعذّرت قراءة الملف. احفظ نسخة جديدة من دفترة وأعد المحاولة', { kind: 'error', ms: 6000 });
  }
  function open(found) {
    if (found.kind === 'locked') { locked(found.data); return; }
    try { review(readDaftara(found.data)); } catch (e) { fail(e); intro(); }
  }

  // النسخة المشفّرة بالصور: كلمة المرور التي اختارها في دفترة
  function locked(file) {
    const pass = input({ type: 'password', autocomplete: 'off', dir: 'ltr' });
    const go = button('افتح الملف', { type: 'submit', block: true, size: 'lg', icon: 'lock' });
    fill(body, h('form', { onsubmit: async (e) => {
      e.preventDefault();
      if (!pass.value || go.disabled) return;
      go.disabled = true;
      try { open({ kind: 'backup', data: await openLocked(file, pass.value) }); } catch (err) { fail(err); go.disabled = false; }
    } },
    emptyState('lock', 'نسخة مشفّرة', 'اكتب كلمة المرور التي اخترتها في دفترة عند حفظ هذه النسخة.'),
    field('كلمة المرور', pass), go, button('ملف آخر', { kind: 'text', onclick: intro })));
  }

  // ============ المراجعة ============
  async function review(books) {
    // دفتر الديون الشخصية ليس من المحل: لا يُختار إلا إن اختاره صاحبه (أو كان وحده في الملف)
    const picked = new Set(books.filter((b) => !b.personal));
    if (!picked.size) picked.add(books[0]);
    const on = new Set(allowed);
    const rates = {}; // رمز العملة ← سعرها
    const known = app.shop?.settings?.rates || {};
    const broken = await app.migrate.brokenCount();
    const facts = h('div'), rateBox = h('div'), foot = h('div');
    let move, seq = 0;
    const compute = () => { move = daftaraMove([...picked], { base: cur(), rates }); };

    function paintRates() {
      compute();
      for (const f of move.foreign) if (rates[f.symbol] === undefined) rates[f.symbol] = (f.code && known[f.code]) || null;
      compute();
      fill(rateBox, move.foreign.length ? h('div', { class: 'card' },
        h('strong', null, 'في ملفك أكثر من عملة'),
        h('p', { class: 'muted small' }, `دفترة كاشير يحسب الديون بعملة محلك (${currency(cur()).name}). اكتب سعر الصرف فتتحوّل الأرصدة، ويبقى المبلغ الأصلي في ملاحظة الحساب.`),
        ...move.foreign.map((f) => field(`1 ${f.symbol} = كم ${currency(cur()).symbol}؟`, input({
          inputmode: 'decimal', dir: 'ltr', placeholder: '0.00', value: rates[f.symbol] ? rateText(rates[f.symbol]) : '',
          oninput: (e) => { rates[f.symbol] = parseRate(e.target.value.trim()); compute(); paintFacts(); },
        }), f.accounts ? `${f.accounts} حساب رصيده بهذه العملة` : 'أسعار الأصناف بهذه العملة'))) : null);
    }

    function paintFacts() {
      const my = ++seq;
      const s = move.stats;
      const amount = (v) => (move.ready ? money(v) : h('span', { class: 'muted' }, 'اكتب سعر الصرف'));
      fill(facts, h('div', { class: 'list migrate-facts' }, ...allowed.map((k) => {
        const c = KINDS[k], n = move[c.key].length;
        if (!n) return row({ icon: c.icon, title: c.title, end: h('span', { class: 'muted small' }, 'لا شيء في الملف') });
        return switchRow({ title: `${c.title}: ${nOf(n, c)}`, sub: k === 'customer' ? `مع ${nOf(movesOf(move.customers), MOVES)} بتاريخها وتفاصيلها` : k === 'supplier' ? `مع ${nOf(movesOf(move.suppliers), MOVES)} بتاريخها وتفاصيلها` : 'الاسم والسعر. الكميات تدخلها من الجرد', checked: on.has(k), onchange: (v) => { if (v) on.add(k); else on.delete(k); paintFacts(); } });
      })),
      h('div', { class: 'list migrate-facts' },
        on.has('customer') && move.customers.length ? row({ title: 'مجموع ما لك عند الزبائن', sub: 'قارنه بالمجموع في دفترة', end: amount(s.owed) }) : null,
        on.has('customer') && s.credit ? row({ title: 'ولزبائن عندك (دفعوا مقدمًا)', end: amount(s.credit) }) : null,
        on.has('supplier') && move.suppliers.length ? row({ title: 'مجموع ما عليك للتجار', sub: 'قارنه بالمجموع في دفترة', end: amount(s.owe) }) : null,
        on.has('supplier') && s.supplierCredit ? row({ title: 'ولك عند تجار', end: amount(s.supplierCredit) }) : null));
      const kinds = allowed.filter((k) => on.has(k) && move[KINDS[k].key].length);
      const plan = h('p', { class: 'muted small' });
      fill(foot, plan,
        broken ? h('p', { class: 'muted small' }, `وسنحذف ${nOf(broken, WRONG)} (مثل «amount: 100») من قراءة سابقة لملف دفترة كأنه Excel.`) : null,
        h('div', { class: 'sticky-save' }, kinds.length && move.ready
          ? button('انقل الآن', { block: true, size: 'lg', icon: 'check', onclick: () => run(books, kinds, move) })
          : h('div', { class: 'pay-remaining bad' }, h('span', null, kinds.length ? 'اكتب سعر الصرف لنكمل' : 'لا شيء مختار للنقل'))));
      if (move.ready) paintPlan(kinds, plan, my);
    }

    async function paintPlan(kinds, plan, my) {
      try {
        const parts = [];
        for (const k of kinds) {
          const list = move[KINDS[k].key];
          const p = k === 'items' ? await app.migrate.previewItems(list, { update: false }) : await app.migrate.previewParties(k, list);
          if (p.change.length) parts.push(`${nOf(p.change.length, KINDS[k])} من الموجودين هنا يأخذون حركاتهم من دفترة${k === 'items' ? '' : ' مكان الرصيد السابق'}`);
          if (p.kept) parts.push(`${nOf(p.kept, KINDS[k])} لهم حركات هنا ورصيد مختلف، فيبقى حسابهم كما هو`);
          if (p.same) parts.push(`${nOf(p.same, KINDS[k])} موجود من قبل ولا يتكرر`);
        }
        if (my === seq) plan.textContent = parts.join(' · ');
      } catch (e) { console.error(e); }
    }

    paintRates();
    paintFacts();
    fill(body,
      h('div', { class: 'card migrate-intro' }, h('strong', null, books[0].name ? `ملف «${books[0].name}»` : 'ملف دفترة'),
        h('p', { class: 'muted' }, 'هذا ما وجدناه. راجع المجاميع ثم اضغط «انقل الآن».')),
      books.length > 1 ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'أي الدفاتر تنقل إلى هذا المحل؟'), h('div', { class: 'list' },
        ...books.map((b, i) => switchRow({ title: b.name || `الدفتر ${i + 1}`, sub: `${nOf(b.customers.length, KINDS.customer)}${b.personal ? ' · ديون شخصية' : ''}`, checked: picked.has(b), onchange: (v) => { if (v) picked.add(b); else picked.delete(b); paintRates(); paintFacts(); } })))) : null,
      rateBox, facts, foot,
      h('div', { class: 'migrate-foot' }, button('ملف آخر', { kind: 'text', onclick: intro })));
  }

  // ============ النقل ============
  async function run(books, kinds, move) {
    const progress = h('p', { class: 'remind-progress num' }, '');
    fill(body, emptyState('refresh', 'جارٍ النقل…', 'لا تغلق التطبيق.'), progress);
    const onProgress = (n, total) => { progress.textContent = `${n} / ${total}`; };
    const done = {}, saved = {};
    let cleaned = 0;
    const remember = () => (Object.keys(saved).length ? app.meta.set(LAST, { kinds: saved }) : null);
    try {
      cleaned = await app.migrate.cleanBroken();
      for (const k of kinds) {
        const list = move[KINDS[k].key];
        done[k] = k === 'items' ? await app.migrate.importItems(list, { update: false, onProgress, note: DAFTARA_NOTE })
          : await app.migrate.importParties(k, list, { onProgress, note: DAFTARA_NOTE, source: DAFTARA_SOURCE });
        if (done[k].added) { saved[k] = (await app.migrate.last(k)).at; await remember(); }
      }
    } catch (e) {
      console.error(e);
      feedback.error();
      fill(body, emptyState('alert', 'توقف النقل', 'ما حُفظ قبل التوقف باقٍ. أعد المحاولة: ما نُقل لا يتكرر.', button('أعد المحاولة', { icon: 'refresh', onclick: () => review(books) })));
      return;
    }
    feedback.ok();
    const added = kinds.filter((k) => done[k].added);
    const changed = kinds.some((k) => done[k].updated);
    const stayed = kinds.filter((k) => done[k].kept);
    fill(body,
      emptyState('check', added.length ? 'تم النقل' : changed ? 'تحدّثت الحسابات' : 'كل شيء منقول من قبل',
        [cleaned ? `حُذف ${nOf(cleaned, WRONG)}.` : null, 'دفترة كاشير جاهز للعمل.'].filter(Boolean).join(' '),
        button(kinds.includes('customer') ? 'إلى الزبائن' : 'إلى الرئيسية', { icon: kinds.includes('customer') ? 'users' : 'home', onclick: () => navigate(kinds.includes('customer') ? '/customers' : '/', { replace: true }) })),
      h('div', { class: 'list' }, ...kinds.map((k) => {
        const r = done[k];
        const bits = [r.added ? `أُضيف ${r.added}` : null, r.moves ? `${nOf(r.moves, MOVES)} بتفاصيلها` : null, r.updated ? `تحدّث ${r.updated}` : null, r.same ? `موجود من قبل ${r.same}` : null].filter(Boolean);
        const total = k === 'customer' ? move.stats.owed : k === 'supplier' ? move.stats.owe : 0;
        return row({ icon: KINDS[k].icon, title: KINDS[k].title, sub: bits.join(' · ') || 'بلا تغيير', end: total && !r.kept ? money(total) : null });
      })),
      ...stayed.map((k) => h('div', { class: 'card' }, h('strong', null, `${nOf(done[k].kept, KINDS[k])} لم يتغيّر حسابهم`),
        h('p', { class: 'muted small' }, 'لهم حركات في دفترة كاشير ورصيدهم يختلف عن دفترة، فتركناه كما هو. راجعهم بنفسك:'),
        h('p', null, `${(done[k].keptNames || []).slice(0, 30).join('، ')}${(done[k].keptNames || []).length > 30 ? '…' : ''}`))),
      added.length ? h('div', { class: 'list' }, row({ icon: 'undo', title: 'تراجع عن هذا النقل', sub: 'إن اخترت ملفًا خطأ', onclick: () => confirmUndo(added) })) : null);
  }

  // ============ التراجع ============
  /** ما بقي من آخر نقل من دفترة هو آخر ما أُدخل فعلًا (لم يأتِ بعده استيراد آخر): [{ kind, count }] أو null. */
  async function undoable() {
    const v = await app.meta.get(LAST);
    const out = [];
    for (const [kind, at] of Object.entries(v?.kinds || {})) {
      const last = KINDS[kind] && allowed.includes(kind) ? await app.migrate.last(kind) : null;
      if (last && last.at === at) out.push({ kind, count: last.count });
    }
    return out.length ? out : null;
  }
  function confirmUndo(kinds) {
    openSheet((close) => h('div', null,
      h('p', null, 'يُحذف ما أضافه هذا النقل ويُعكس رصيده. ما بيع منه أو سُجّلت عليه حركة بعده يبقى كما هو.'),
      button('تراجع عن النقل', { kind: 'danger', block: true, size: 'lg', icon: 'undo', onclick: async (e) => {
        const btn = e.currentTarget;
        if (btn.disabled) return;
        btn.disabled = true;
        let removed = 0, kept = 0;
        try {
          for (const k of kinds) { const r = await app.migrate.undo(k); removed += r.removed; kept += r.kept; }
          feedback.ok();
          toast(`حُذف ${removed}${kept ? ` · بقي ${kept} لها حركات` : ''}`, { kind: 'ok', ms: 5000 });
        } catch (err) { console.error(err); feedback.error(); toast('توقف التراجع — أعد المحاولة', { kind: 'error', ms: 6000 }); }
        close();
        intro();
      } }),
      button('إلغاء', { kind: 'text', onclick: close })), { title: 'تراجع عن النقل' });
  }

  const found = waiting;
  waiting = null;
  if (found) open(found); else await intro();
}

/** في صفحة الزبائن: أسطر ملف دخلت كأنها زبائن (إصدار أقدم قرأ ملف دفترة من زر Excel). بطاقة تنظّفها بضغطة. */
export function brokenCard(count, onDone) {
  return h('div', { class: 'card broken-import' },
    h('div', { class: 'broken-head' }, icon('alert', 22), h('strong', null, `في القائمة ${nOf(count, WRONG)}`)),
    h('p', { class: 'muted small' }, 'هي أسطر من ملف دفترة قُرئ كأنه Excel. احذفها، ثم انقل زبائنك بديونهم من الملف نفسه.'),
    button('احذفها وانقل من دفترة', { block: true, icon: 'swap', onclick: async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      try { const n = await app.migrate.cleanBroken(); feedback.ok(); toast(`حُذف ${nOf(n, WRONG)}`, { kind: 'ok' }); if (onDone) onDone(); navigate('/tools/daftara'); }
      catch (err) { console.error(err); feedback.error(); toast('تعذّر الحذف — أعد المحاولة', { kind: 'error' }); btn.disabled = false; }
    } }));
}
