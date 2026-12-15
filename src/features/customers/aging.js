// أعمار الديون: ما لك عند الزبائن مقسومًا حسب عمر الدين (حتى 30 يومًا، 31–60، 61–90، أكثر من 90).
// الدفعات تسدّد الأقدم أولًا، فما يظهر هنا هو ما بقي فعلًا من كل دين (domain/ledger.js agingOf).
// من أين تبدأ التحصيل: الأقدم دينًا أولًا. تصدير PDF و Excel للمحاسب.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, secretMoney, emptyState, button, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { formatMoney } from '../../domain/currency.js';
import { AGING_BUCKETS, agingSections } from '../../domain/ledger.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { exportSections } from '../reports/reports.js';

const cur = () => app.shop?.base_currency || 'ILS';
const plain = (v) => formatMoney(v, cur(), { symbol: false });
const pct = (part, whole) => (whole ? Math.round((part * 100) / whole) : 0);

/** شريط أفقي بنسب الفترات (الأحدث يمينًا والأقدم يسارًا). */
function ageBar(buckets, total) {
  return h('div', { class: 'age-bar', 'aria-hidden': 'true' },
    ...buckets.map((v, i) => (v > 0 ? h('span', { class: `age-${i}`, style: { width: `${Math.max(2, (v * 100) / total)}%` } }) : null)));
}

export function renderAging(el) {
  let rep = null;
  let filter = -1;        // -1 = الكل، وإلا فهرس الفترة: من عليه دين في هذه الفترة
  let sort = 'old';       // old = الأقدم دينًا أولًا، big = الأكبر دينًا أولًا
  const body = h('div');
  el.append(header('أعمار الديون', { back: true }), h('div', { class: 'page' }, body));

  function rowsShown() {
    const rows = filter < 0 ? rep.rows : rep.rows.filter((r) => r.buckets[filter] > 0);
    return sort === 'big' ? [...rows].sort((a, b) => b.total - a.total) : rows;
  }

  function paint() {
    if (!rep.rows.length) {
      fill(body, emptyState('check', 'لا ديون على أحد', 'حين يأخذ زبون بالآجل يظهر هنا كم مضى على دينه.'));
      return;
    }
    const counts = AGING_BUCKETS.map((_, i) => rep.rows.filter((r) => r.buckets[i] > 0).length);
    const rows = rowsShown();
    fill(body,
      h('div', { class: 'debt-card' },
        h('div', { class: 'hero-label' }, 'لك عند الزبائن'),
        h('div', { class: 'hero-value' }, secretMoney(rep.total)),
        h('div', { class: 'hero-mini-label' }, `${rep.rows.length} زبون عليه دين`)),
      ageBar(rep.totals, rep.total),
      h('div', { class: 'age-tiles' }, ...AGING_BUCKETS.map((b, i) => h('button', {
        class: `age-tile age-t${i} ${filter === i ? 'on' : ''} ${rep.totals[i] ? '' : 'zero'}`, type: 'button', 'aria-pressed': filter === i ? 'true' : 'false',
        onclick: () => { filter = filter === i ? -1 : i; paint(); },
      }, h('span', { class: 'age-label' }, b.label), money(rep.totals[i], cur(), 'age-amt'),
        h('span', { class: 'age-sub' }, num(`${pct(rep.totals[i], rep.total)}%`), ` · ${counts[i]} زبون`)))),
      h('div', { class: 'chips' },
        h('button', { class: `chip ${sort === 'old' ? 'on' : ''}`, type: 'button', onclick: () => { sort = 'old'; paint(); } }, 'الأقدم دينًا أولًا'),
        h('button', { class: `chip ${sort === 'big' ? 'on' : ''}`, type: 'button', onclick: () => { sort = 'big'; paint(); } }, 'الأكبر دينًا أولًا')),
      filter >= 0 ? h('div', { class: 'age-filter' },
        h('span', { class: 'muted small' }, `${rows.length} زبون عليه دين عمره ${AGING_BUCKETS[filter].label}`),
        h('button', { class: 'chip', type: 'button', onclick: () => { filter = -1; paint(); } }, 'كل الأعمار ×')) : null,
      isWide()
        ? dataTable({
          rows,
          onRow: (r) => navigate(`/customers/view?id=${r.id}`),
          columns: [
            { key: 'name', label: 'الزبون', grow: true, by: (r) => r.name, cell: (r) => h('span', { class: 'dt-name' }, h('span', { class: 'avatar owed' }, r.name.trim().charAt(0)), h('span', null, r.name)) },
            ...AGING_BUCKETS.map((b, i) => ({ key: b.key, label: `${b.short} يوم`, num: true, by: (r) => r.buckets[i], cell: (r) => (r.buckets[i] ? h('span', { class: i === AGING_BUCKETS.length - 1 ? 'owed' : '' }, num(plain(r.buckets[i]))) : '') })),
            { key: 'total', label: 'عليه', num: true, by: (r) => r.total, cell: (r) => h('strong', { class: 'owed' }, num(plain(r.total))) },
            { key: 'days', label: 'أقدم دين (يوم)', num: true, by: (r) => r.oldestDays, cell: (r) => num(String(r.oldestDays)) },
          ],
        })
        : h('div', { class: 'list' }, ...rows.slice(0, 300).map((r) => h('button', { class: 'row row-tap age-row', type: 'button', onclick: () => navigate(`/customers/view?id=${r.id}`) },
          h('span', { class: 'avatar owed' }, r.name.trim().charAt(0)),
          h('span', { class: 'row-main' },
            h('span', { class: 'row-title' }, r.name),
            h('span', { class: 'row-sub' }, r.oldestDays ? ['أقدم دين منذ ', num(String(r.oldestDays)), ' يوم'] : 'دين اليوم',
              r.buckets[AGING_BUCKETS.length - 1] ? [' · فوق 90 يومًا ', num(plain(r.buckets[AGING_BUCKETS.length - 1]))] : null),
            ageBar(r.buckets, r.total)),
          h('span', { class: 'row-end owed' }, money(r.total))))),
      h('div', { class: 'product-actions' },
        button('ذكّرهم بديونهم', { kind: 'outline', icon: 'chat', onclick: () => navigate('/customers/remind') }),
        button('PDF', { kind: 'outline', icon: 'receipt', onclick: () => doExport('pdf') }),
        button('Excel', { kind: 'outline', icon: 'clipboard', onclick: () => doExport('xlsx') })),
      h('p', { class: 'muted small' }, 'كل دفعة (ومرتجع وخصم) تسدّد أقدم دين على الزبون أولًا، فما يظهر هنا هو ما بقي من كل دين وكم مضى عليه. الدين القديم أصعب تحصيلًا: ابدأ به.'));
  }

  function doExport(type) {
    const sub = `${app.shop.name} — ${new Date().toLocaleDateString('en-GB')}`;
    exportSections({ type, title: 'أعمار الديون', sub, name: 'debt-aging', sections: agingSections(rep, { fmt: plain, full: type === 'xlsx' }) });
  }

  async function load() { rep = await app.customers.aging(); paint(); }
  load();
  return bus.on('data', (e) => { if (e.tables.includes('customers') || e.tables.includes('customer_entries')) load(); });
}
