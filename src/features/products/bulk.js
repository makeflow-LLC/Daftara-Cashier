// «حذف أصناف كثيرة»: حدّد بالبحث أو التصنيف أو «المكررة»، واحذفها معًا. آخر حذف يُرجَع من هنا ولو أُغلق التطبيق.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, button, money, row } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { searchFamilies, familyText } from '../../domain/variants.js';
import { formatQty, unit } from '../../domain/units.js';
import { duplicateGroups, extraCopies } from '../../domain/duplicates.js';
import { app } from '../../core/app.js';
import { saveBackup } from '../tools/tools.js';

const PAGE = 100;
const nOf = (n) => (n === 1 ? 'صنف واحد' : n === 2 ? 'صنفين' : n % 100 >= 3 && n % 100 <= 10 ? `${n} أصناف` : `${n} صنفًا`);

export async function renderBulkDelete(el) {
  let rows = [], cats = [], used = new Set(), groups = [], last = null;
  let query = '', cat = '', flt = '', visible = [], shown = 0, busy = false;
  const picked = new Set();
  const lastBox = h('div'), chips = h('div', { class: 'chips chips-scroll' }), filters = h('div', { class: 'chips chips-scroll prod-filter' });
  const bar = h('div', { class: 'bulk-bar' }), list = h('div', { class: 'list' }), moreBox = h('div'), foot = h('div', { class: 'sticky-save' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'ابحث بالاسم أو الباركود', autocomplete: 'off', oninput: (e) => { query = e.target.value; apply(); } });
  const body = h('div');
  el.append(header('حذف أصناف كثيرة', { back: true }), h('div', { class: 'page product-form' }, lastBox, body, foot));

  const FILTERS = [
    { id: 'dup', label: 'المكررة', rows: () => groups.flat() },
    { id: 'unused', label: 'بلا بيع ولا شراء', rows: () => rows.filter((p) => !isUsed(p)) },
    { id: 'nobarcode', label: 'بلا باركود', rows: () => rows.filter((p) => !p.barcode && !p.kids) },
    { id: 'empty', label: 'كميته صفر', rows: () => rows.filter((p) => !(p.qty > 0)) },
  ];
  const isUsed = (p) => used.has(p.id) || !!(p.kids && p.kids.some((k) => used.has(k.id)));

  async function load() {
    [rows, cats, used, last] = await Promise.all([app.products.list({ families: true }), app.products.categories(), app.products.usedIds(), app.products.lastBulk()]);
    groups = duplicateGroups(rows, used);
    if (flt === 'dup' && !groups.length) flt = ''; // حُذف المكرر كله: نعرض ما بقي
    const alive = new Set(rows.map((p) => p.id));
    for (const id of picked) if (!alive.has(id)) picked.delete(id);
    fill(lastBox, last ? h('div', { class: 'list' }, row({ icon: 'undo', title: 'أرجع آخر حذف', sub: `يعيد ${nOf(last.count)} بكمياتها`, onclick: restore })) : null);
    if (!rows.length) { fill(body, emptyState('box', 'لا أصناف', 'لا يوجد ما يُحذف.')); fill(foot); foot.hidden = true; return; }
    foot.hidden = false;
    fill(body, h('div', { class: 'search-row' }, icon('search', 20), search), chips, filters, bar, list, moreBox);
    apply();
  }

  function apply() {
    const chip = (on, label, fn, count = null) => h('button', { class: `chip ${on ? 'on' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: fn }, label, count === null ? null : num(String(count)));
    chips.hidden = !cats.length;
    fill(chips, chip(!cat, 'الكل', () => { cat = ''; apply(); }), ...cats.map((c) => chip(cat === c.id, c.name, () => { cat = c.id; apply(); })));
    const inCat = (p) => !cat || p.category_id === cat;
    const options = FILTERS.map((f) => ({ ...f, found: f.rows().filter(inCat) })).filter((f) => f.found.length || f.id === flt);
    filters.hidden = !options.length;
    fill(filters, ...options.map((f) => chip(flt === f.id, f.label, () => { flt = flt === f.id ? '' : f.id; apply(); }, f.found.length)));
    const base = flt ? FILTERS.find((f) => f.id === flt).rows().filter(inCat) : rows.filter(inCat);
    // «المكررة» تبقى مجموعات متجاورة؛ وغيرها يرتبه البحث
    const hits = query ? new Set(searchFamilies(base, query).map((p) => p.id)) : null;
    visible = hits ? base.filter((p) => hits.has(p.id)) : base;
    shown = 0;
    fill(list);
    more();
    paint();
  }

  function more() {
    list.append(...visible.slice(shown, shown + PAGE).map(line));
    shown = Math.min(visible.length, shown + PAGE);
    fill(moreBox, visible.length ? shown < visible.length ? button(`اعرض المزيد (${visible.length - shown})`, { kind: 'text', block: true, onclick: more }) : null : emptyState('search', 'لا نتائج', 'غيّر البحث أو التصفية.'));
  }

  function line(p) {
    const box = h('input', { type: 'checkbox', class: 'bulk-check', checked: picked.has(p.id), onchange: () => { if (box.checked) picked.add(p.id); else picked.delete(p.id); paint(); } });
    box.dataset.id = p.id;
    return h('label', { class: 'row row-tap bulk-row' }, box,
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name),
        h('span', { class: 'row-sub' }, p.kids ? familyText(p) : p.barcode ? num(p.barcode) : 'بلا باركود', ' · ', money(p.sell_min ?? p.sell_price, p.currency), isUsed(p) ? ' · عليه بيع أو شراء' : '')),
      h('span', { class: 'stock-badge' }, h('span', { class: 'num' }, formatQty(p.qty)), h('small', null, unit(p.unit).short)));
  }

  function paint() {
    const all = visible.length > 0 && visible.every((p) => picked.has(p.id));
    const extra = flt === 'dup' ? extraCopies(groups, used).filter((p) => visible.includes(p)) : [];
    const set = (fn) => () => { fn(); for (const b of list.querySelectorAll('.bulk-check')) b.checked = picked.has(b.dataset.id); paint(); };
    fill(bar,
      extra.length ? button(`أبقِ واحدًا من كل اسم وحدّد الباقي (${extra.length})`, { kind: 'outline', block: true, icon: 'copy', onclick: set(() => { for (const p of visible) picked.delete(p.id); for (const p of extra) picked.add(p.id); }) }) : null,
      flt === 'dup' ? h('p', { class: 'muted small' }, 'الاسم نفسه أكثر من مرة. قد يكون لكل واحد باركوده (نكهة أو حجم): راجعها قبل الحذف.') : null,
      visible.length ? h('button', { class: 'btn btn-text', type: 'button', onclick: set(() => { for (const p of visible) if (all) picked.delete(p.id); else picked.add(p.id); }) }, all ? 'ألغِ تحديد المعروض' : `حدّد كل المعروض (${visible.length})`) : null);
    const n = picked.size;
    fill(foot, button(n ? `احذف ${nOf(n)}` : 'حدّد ما تريد حذفه', { kind: n ? 'danger' : 'outline', block: true, size: 'lg', icon: 'trash', disabled: !n, onclick: confirm }));
  }

  function confirm() {
    const chosen = rows.filter((p) => picked.has(p.id));
    const sold = chosen.filter(isUsed).length;
    openSheet((close) => {
      const go = button(`احذف ${nOf(chosen.length)}`, { kind: 'danger', block: true, size: 'lg', icon: 'trash', onclick: () => work(go, close, 'حذف', async (onProgress) => {
        const r = await app.products.removeMany(chosen.map((p) => p.id), { onProgress });
        picked.clear();
        toast(`حُذف ${nOf(r.removed)}`, { kind: 'ok', ms: 8000, undo: restore });
      }) });
      return h('div', null,
        h('p', null, 'تختفي من القائمة والبيع على كل أجهزتك. فواتيرك السابقة تبقى كما هي.'),
        chosen.length === rows.length ? h('p', null, h('strong', null, 'هذه كل أصنافك.')) : null,
        sold ? h('p', null, h('strong', null, `منها ${nOf(sold)} عليها بيع أو شراء.`)) : null,
        h('p', { class: 'muted' }, 'حذفت بالخطأ؟ «أرجع آخر حذف» في أعلى هذه الصفحة، على هذا الجهاز.'),
        go,
        app.can('settings') ? button('احفظ نسخة احتياطية أولًا', { kind: 'outline', block: true, icon: 'cloudUp', onclick: () => saveBackup() }) : null,
        button('إلغاء', { kind: 'text', block: true, onclick: () => close() }));
    }, { title: `حذف ${nOf(chosen.length)}؟` });
  }

  function restore() {
    if (!last && !busy) return load().then(() => (last ? restore() : null));
    openSheet((close) => {
      const go = button(`أرجع ${nOf(last.count)}`, { block: true, size: 'lg', icon: 'undo', onclick: () => work(go, close, 'إرجاع', async (onProgress) => {
        const r = await app.products.restoreBulk({ onProgress });
        toast(`رجع ${nOf(r.restored)}${r.kept ? ` · ${r.kept} باركودها صار لصنف آخر فلم ترجع` : ''}`, { kind: 'ok', ms: 6000 });
      }) });
      return h('div', null, h('p', null, 'ترجع الأصناف التي حذفتها آخر مرة بأسعارها وكمياتها.'), go);
    }, { title: 'أرجع آخر حذف' });
    return null;
  }

  /** عملية قد تطول (آلاف الأصناف): الزر يعرض أين وصلت. */
  async function work(btn, close, word, fn) {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    try {
      await fn((done, total) => { btn.textContent = `${word} ${done} من ${total}… لا تغلق التطبيق`; });
      feedback.ok();
    } catch (err) { console.error(err); feedback.error(); toast(err.license ? err.message : 'توقف قبل أن ينتهي — أعد المحاولة', { kind: 'error', ms: 6000 }); }
    busy = false;
    close();
    await load();
  }

  await load();
}
