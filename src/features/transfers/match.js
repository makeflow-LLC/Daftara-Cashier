// مطابقة كشف الحساب: ملف البنك أو المحفظة (Excel أو CSV)، أو صورة للكشف ← ما وصل، وما سُجّل في المحل ولم يصل،
// وما وصل الحساب ولم يُسجّل في المحل. لا يُعلَّم شيء قبل أن تضغط.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, money, emptyState, section, field } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { readTables } from '../../domain/files.js';
import { analyzeStatement, statementLines, statementReady, matchStatement, STATEMENT_FIELDS } from '../../domain/transfers.js';
import { readStatement } from '../../domain/reading.js';
import { dateTimeText } from '../../domain/invoice.js';
import { localDay } from '../../domain/offers.js';
import { addDays } from '../../domain/dues.js';
import { CURRENCIES } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { pickFile } from '../tools/tools.js';
import { openPhotoReader } from '../ask/reader.js';
import { noticeLine } from './notice.js';

let waiting = null; // كشف قُرئ في «اسأل دفترة»
export function sendToMatch(reading) { waiting = reading; navigate('/transfers/match'); }

const DAYS = 3; // الحوالة قد تصل الحساب بعد يومين أو ثلاثة
const dayText = (d) => (d ? num(d.split('-').reverse().join('/')) : '—');
const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);

export async function renderMatch(el) {
  const base = app.shop?.base_currency || 'ILS';
  const body = h('div');
  el.append(header('مطابقة الكشف', { back: true }), h('div', { class: 'page product-form' }, body));
  const [{ rows }, list] = await Promise.all([app.transfers.list(), app.db.payment_methods.orderBy('sort').toArray()]);
  const used = new Set(rows.map((r) => r.method_id || ''));
  const methods = list.filter((m) => used.has(m.id));
  const currencies = [...new Set(rows.map((r) => r.currency || base))];
  let picked = new Set(methods.length === 1 ? [methods[0].id] : []); // فارغ = كل الطرق
  let currency = base;
  let table = null, map = null, st = null; // ملف مفتوح: { rows }، وأعمدته، وأسطر الداخل

  const mine = () => rows.filter((r) => (r.currency || base) === currency && (!picked.size || picked.has(r.method_id)));

  function intro() {
    table = map = st = null;
    if (!rows.length) { fill(body, emptyState('scale', 'لا تحويلات لمطابقتها', 'حين يُسجَّل بيع أو دفعة بتحويل أو محفظة، تطابقها هنا مع كشف البنك.')); return; }
    fill(body,
      h('p', null, 'خذ كشف الحركات من تطبيق البنك أو المحفظة، وضعه هنا: نقول لك أي تحويل وصل فعلًا، وأيها سجّلته ولم يصل.'),
      methods.length > 1 ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الكشف لأي حساب؟'), h('div', { class: 'chips' },
        h('button', { class: `chip ${picked.size ? '' : 'on'}`, type: 'button', onclick: () => { picked = new Set(); intro(); } }, 'كل الطرق'),
        ...methods.map((m) => h('button', { class: `chip ${picked.has(m.id) ? 'on' : ''}`, type: 'button', onclick: () => { if (picked.has(m.id)) picked.delete(m.id); else picked.add(m.id); intro(); } }, m.name)))) : null,
      currencies.length > 1 ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'عملة الحساب'), h('div', { class: 'chips' },
        ...currencies.map((c) => h('button', { class: `chip ${currency === c ? 'on' : ''}`, type: 'button', onclick: () => { currency = c; intro(); } }, CURRENCIES[c]?.name || c)))) : null,
      button('اختر ملف الكشف (Excel أو CSV)', { icon: 'clipboard', block: true, size: 'lg', onclick: chooseFile }),
      button('صوّر الكشف أو اختر لقطة له', { kind: 'outline', icon: 'camera', block: true, onclick: choosePhoto }),
      h('div', { class: 'card tr-match-how' }, h('strong', null, 'كيف أحصل على الكشف؟'),
        h('ul', { class: 'steps' },
          h('li', null, 'تطبيق البنك أو موقعه: «كشف حساب» أو «الحركات» ← تصدير Excel أو CSV.'),
          h('li', null, 'لا يصدّر البنك إلا PDF، أو كشف المحفظة على الشاشة؟ خذ لقطات شاشة واخترها كصور.'),
          h('li', null, 'يكفي عمود التاريخ وعمود المبلغ الداخل. ومع الرقم المرجعي تكون المطابقة أدق.'))));
  }

  async function chooseFile() {
    const file = await pickFile('.xlsx,.xls,.csv,.txt,.html,.htm');
    if (!file) return;
    try {
      const tables = await readTables(new Uint8Array(await file.arrayBuffer()), file.name);
      const best = tables.map((t) => ({ t, a: analyzeStatement(t.rows) })).sort((x, y) => (statementReady(y.a.mapping) - statementReady(x.a.mapping)) || y.t.rows.length - x.t.rows.length)[0];
      if (!best || best.t.rows.length < 1) throw new Error('empty');
      table = best.t; map = best.a;
      readFile();
    } catch (e) {
      console.warn(e); feedback.error();
      toast(/\.pdf$/i.test(file.name) ? 'ملف PDF لا يُقرأ — خذ لقطات شاشة للكشف واخترها كصور' : e.message && /[\u0621-\u064a]/.test(e.message) ? e.message : 'تعذّرت قراءة الملف — جرّب CSV أو صورة للكشف', { kind: 'error', ms: 6000 });
    }
  }
  function readFile() {
    if (!statementReady(map.mapping)) { columns(); return; }
    st = statementLines(table.rows, map.mapping, { dataStart: map.dataStart, minor: CURRENCIES[currency].minor });
    if (!st.lines.length) { columns('لم نجد مبالغ داخلة بهذه الأعمدة — راجع اختيارها'); return; }
    results();
  }

  /** لم نفهم الأعمدة، أو يريد صاحب المحل تصحيحها. */
  function columns(note = null) {
    const sample = table.rows.slice(map.dataStart, map.dataStart + 3);
    const label = (i) => map.headers[i] || `عمود ${i + 1}: ${sample.map((r) => r[i]).find(Boolean) || 'فارغ'}`;
    fill(body,
      h('p', { class: note ? 'notice-note' : '' }, note || 'قل لنا أي عمود لكل شيء:'),
      ...STATEMENT_FIELDS.map((f) => {
        const s = h('select', { class: 'input', onchange: () => { map.mapping[f.key] = Number(s.value); } },
          h('option', { value: '-1' }, 'غير موجود'), ...Array.from({ length: map.width }, (_, i) => h('option', { value: String(i), selected: map.mapping[f.key] === i }, label(i))));
        return field(f.label, s);
      }),
      button('تابع', { block: true, size: 'lg', icon: 'check', onclick: () => {
        if (!statementReady(map.mapping)) { feedback.error(); toast('اختر عمود التاريخ وعمود المبلغ الداخل', { kind: 'error' }); return; }
        readFile();
      } }),
      button('ملف آخر', { kind: 'text', block: true, onclick: intro }));
  }

  function choosePhoto() {
    openPhotoReader({ want: 'statement', title: 'صورة كشف الحساب', hint: 'حتى 4 لقطات. اجعل التاريخ والمبلغ واضحين في كل لقطة.', onRead: ({ reading }) => fromReading(reading) });
  }
  function fromReading(reading) {
    st = readStatement(reading.statement, { base: currency });
    if (!st.lines.length) { feedback.error(); toast('لم أجد مبالغ داخلة في الصورة', { kind: 'error' }); return; }
    results();
  }

  function results() {
    const from = addDays(st.from, -DAYS), to = addDays(st.to, DAYS);
    const near = mine().filter((r) => { const d = localDay(new Date(r.at)); return d >= from && d <= to; });
    const m = matchStatement(near, st.lines, { days: DAYS, dayOf: (iso) => localDay(new Date(iso)), from: st.from, to: st.to });
    const cash = (v) => money(v, currency);
    const early = m.early.filter((r) => r.state !== 'arrived');
    const rowOf = (r, extra = null, tone = '') => h('div', { class: `row ${tone}` },
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.label, r.customer && !r.label.includes(r.customer) ? ` — ${r.customer}` : null),
        h('span', { class: 'row-sub' }, num(dateTimeText(r.at)), r.notice?.ref ? [' · ', noticeLine({ ref: r.notice.ref })] : null, extra ? [h('br'), extra] : null)),
      h('span', { class: 'row-end' }, cash(r.value)));
    const lineRow = (l) => h('div', { class: 'row' },
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, l.text || 'حوالة واردة'), h('span', { class: 'row-sub' }, dayText(l.day), l.ref ? [' · ', h('bdi', { class: 'num', dir: 'ltr' }, l.ref)] : null)),
      h('span', { class: 'row-end' }, cash(l.amount)));
    const odd = m.matched.filter((x) => x.diff && !(x.row.fee && x.diff === -x.row.fee));
    const todo = m.matched.filter((x) => x.row.state !== 'arrived' && !odd.includes(x));
    const lost = m.missing.filter((r) => r.state !== 'missing');
    const mark = async (items, text) => {
      await app.transfers.mark(items, 'statement');
      for (const x of items) { const r = rows.find((y) => y.id === x.id); if (r) r.state = x.state; }
      feedback.ok(); toast(text, { kind: 'ok' }); results();
    };
    const group = (title, items, draw, tone) => (items.length ? h('details', { class: `tr-group ${tone}`, open: tone === 'bad' || items.length <= 5 },
      h('summary', null, title, ' ', h('span', { class: 'num' }, `(${items.length})`)), h('div', { class: 'list' }, ...items.slice(0, 200).map(draw))) : null);
    fill(body,
      h('div', { class: 'card' },
        h('div', { class: 'rc-kv' }, h('span', null, 'مدة الكشف'), h('span', null, dayText(st.from), ' ← ', dayText(st.to))),
        h('div', { class: 'rc-kv' }, h('span', null, `دخل الحساب (${st.lines.length} حركة)`), cash(sum(st.lines, (l) => l.amount))),
        h('div', { class: 'rc-kv' }, h('span', null, `منه مطابق لمبيعاتك (${m.matched.length})`), cash(sum(m.matched, (x) => x.line.amount))),
        st.skipped ? h('p', { class: 'notice-note' }, `${st.skipped} أسطر فيها مبلغ بلا تاريخ مفهوم لم تُحسب`) : null),
      !m.missing.length && !m.extra.length && !odd.length ? h('div', { class: 'notice-flag good' }, icon('check', 18), h('span', null, 'كل التحويلات في مدة الكشف مطابقة')) : null,
      todo.length ? button(`علّم المطابق (${todo.length}) أنه وصل`, { block: true, size: 'lg', icon: 'check', onclick: () => mark(todo.map((x) => ({ id: x.row.id, state: 'arrived', ref: x.line.ref || undefined })), `عُلّم ${todo.length} أنها وصلت`) }) : null,
      group('سجّلته في المحل ولم يصل الحساب', m.missing, (r) => rowOf(r, null, 'row-danger'), 'bad'),
      lost.length ? button(`علّمها (${lost.length}) أنها لم تصل`, { kind: 'danger', block: true, icon: 'alert', onclick: () => mark(lost.map((r) => ({ id: r.id, state: 'missing' })), 'عُلّمت أنها لم تصل — راجع أصحابها') }) : null,
      group('وصل بمبلغ مختلف عمّا سجّلته', odd, (x) => rowOf(x.row, ['وصل الحساب ', cash(x.line.amount)], 'row-danger'), 'bad'),
      group('وصل الحساب ولم أجده في المحل', m.extra, lineRow, 'bad'),
      group('مطابق', m.matched.filter((x) => !odd.includes(x)), (x) => rowOf(x.row, [x.by === 'ref' ? 'بالرقم المرجعي' : 'بالمبلغ والتاريخ', ' · ', x.line.text || dayText(x.line.day)]), ''),
      group('على طرف مدة الكشف — قد يصل بعده', early, (r) => rowOf(r), ''),
      h('p', { class: 'muted small' }, 'المطابقة بالمبلغ والتاريخ تقريبية حين لا يوجد رقم مرجعي: راجعها قبل التعليم. العلامات لا تغيّر الفواتير ولا الديون.'),
      table ? button('صحّح أعمدة الملف', { kind: 'text', block: true, onclick: () => columns() }) : null,
      button('كشف آخر', { kind: 'outline', block: true, onclick: intro }),
      button('افتح التحويلات', { kind: 'text', block: true, onclick: () => navigate('/transfers') }));
  }
  intro();
  const ready = waiting; waiting = null;
  if (ready && rows.length) fromReading(ready);
}
