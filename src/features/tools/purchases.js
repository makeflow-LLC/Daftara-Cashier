// «فواتير مشترياتك من Excel»: ملف البرنامج السابق كما هو، بكل الشركات معًا. القراءة في domain/purchase-file.js والحفظ في purchases-repo.js.
// ثلاثة أسئلة لا يعرف جوابها إلا صاحب المحل: هل كمياته مكتوبة هنا من قبل؟ ولكل مورد: كم دُفع له؟ وما الأعمدة إن أخطأنا فيها؟
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, row, button, field, input, emptyState, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { readTables } from '../../domain/files.js';
import { PURCHASE_FIELDS, findPurchases, parsePurchases } from '../../domain/purchase-file.js';
import { formatMoney, parseMoney } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { openLink } from '../customers/customers.js';
import { SUPPORT_PHONE } from '../help/feedback.js';
import { pickFile } from './tools.js';

const cur = () => app.shop?.base_currency || 'ILS';
const fmt = (v) => formatMoney(v, cur());
const today = () => new Date().toLocaleDateString('en-CA');
const dm = (d) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}/${d.slice(0, 4)}`;
const few = (n) => n % 100 >= 3 && n % 100 <= 10;
const invoicesOf = (n) => (n === 1 ? 'فاتورة واحدة' : n === 2 ? 'فاتورتان' : `${n} ${few(n) ? 'فواتير' : 'فاتورة'}`);
const itemsOf = (n) => (n === 1 ? 'صنف واحد' : n === 2 ? 'صنفان' : `${n} ${few(n) ? 'أصناف' : 'صنفًا'}`);
const suppliersOf = (n) => (n === 1 ? 'مورد واحد' : n === 2 ? 'موردان' : `${n} ${few(n) ? 'موردين' : 'موردًا'}`);

function askHelp() {
  openLink(`https://wa.me/${SUPPORT_PHONE}?text=${encodeURIComponent(`مرحبًا، أحتاج مساعدة في إدخال فواتير مشترياتي من ملف Excel إلى دفترة كاشير.\nالمحل: ${app.shop?.name || '—'}`)}`);
}

export async function renderPurchasesImport(el) {
  const body = h('div');
  el.append(header('مشتريات من Excel', { back: true }), h('div', { class: 'page product-form' }, body));

  async function intro() {
    const last = await app.purchaseFile.last();
    fill(body,
      emptyState('truck', 'ارفع ملف مشترياتك كما هو', 'ملف Excel من برنامجك السابق (‎.xlsx أو ‎.xls أو CSV) فيه فواتير الشراء بأصنافها — تدخل كلها مرة واحدة.',
        button('اختر الملف', { icon: 'clipboard', size: 'lg', onclick: choose })),
      h('div', { class: 'card' }, h('strong', null, 'هل أعدّل الملف قبل رفعه؟'),
        h('ul', { class: 'steps' },
          h('li', null, 'لا. كل الشركات في ملف واحد؟ ارفعه واحدًا: كل فاتورة تذهب لموردها وحدها.'),
          h('li', null, 'يكفي أن يكون فيه: المورد، رقم الفاتورة، التاريخ، اسم الصنف، الكمية، والسعر أو المجموع — بأي ترتيب.'),
          h('li', null, 'يصحّ الشكلان: سطر للفاتورة وتحته أصنافها، أو كل صنف في سطر ومعه رقم فاتورته.'),
          h('li', null, 'ترى كل شيء قبل الحفظ، وإن أخطأت فالتراجع بضغطة.'))),
      h('div', { class: 'list' },
        last ? row({ icon: 'undo', title: 'تراجع عن آخر استيراد', sub: `يلغي ${invoicesOf(last.invoices.length)} وما أضافته`, onclick: confirmUndo }) : null,
        row({ icon: 'camera', title: 'عندك فاتورة ورقية؟', sub: 'صوّرها من «شراء بضاعة» فتُقرأ أصنافها', onclick: () => navigate('/inventory/purchase') }),
        row({ icon: 'chat', title: 'ملفك لم يُقرأ كما يجب؟', sub: 'راسلنا على واتساب وأرسل الملف، ندخله معك', onclick: askHelp })));
  }

  async function choose() {
    const file = await pickFile('');
    if (!file) return;
    try {
      const tables = readTables(new Uint8Array(await file.arrayBuffer()), file.name).filter((t) => t.rows.length);
      if (!tables.length) throw new Error('الملف فارغ');
      const found = findPurchases(tables);
      if (!found) throw new Error('لم نجد في الملف فواتير شراء: يلزم أعمدة لاسم الصنف والكمية والسعر أو المجموع');
      await review({ name: file.name, rows: tables[found.index].rows, found, mapping: { ...found.mapping } });
    } catch (e) {
      console.error(e);
      feedback.error();
      toast(/[؀-ۿ]/.test(e.message || '') ? e.message : 'الملف غير مقروء — احفظه من Excel بصيغة ‎.xlsx وأعد المحاولة', { kind: 'error', ms: 6000 });
    }
  }

  // ============ المراجعة ============
  async function review(file) {
    const data = parsePurchases(file.rows, { ...file.found, mapping: file.mapping }, { currency: cur(), today: today() });
    const plan = await app.purchaseFile.plan(data);
    const total = plan.fresh.reduce((a, i) => a + i.total, 0);
    let counted = false;
    // لكل مورد: 'paid' كلها | 'owed' كلها | 'rest' بقي مبلغ | null لم يُجب بعد
    const answer = new Map(plan.suppliers.map((s) => [s.key, { how: null, rest: null }]));
    const paidOf = (s) => { const a = answer.get(s.key); return a.how === 'paid' ? s.total : a.how === 'owed' ? 0 : a.rest === null ? null : s.total - a.rest; };

    const stockEl = h('div'), supEl = h('div'), foot = h('div', { class: 'sticky-save' });
    const paintStock = () => {
      const opt = (v, title, sub) => h('button', { class: `row row-tap ${counted === v ? 'on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(counted === v), onclick: () => { counted = v; paintStock(); } },
        h('span', { class: `row-ic ${counted === v ? 'ic-on' : ''}` }, counted === v ? icon('check', 20) : null), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, title), h('span', { class: 'row-sub' }, sub)));
      fill(stockEl, h('h2', { class: 'section-title' }, 'كميات المخزون'), h('div', { class: 'list pick-list', role: 'radiogroup' },
        opt(false, 'أدخل كميات الفواتير إلى المخزون', plan.stocked ? `إلا ${itemsOf(plan.stocked)} كتبت ${plan.stocked === 1 ? 'كميته' : plan.stocked === 2 ? 'كميتيهما' : 'كمياتها'} هنا بعد الشراء: تبقى كما هي ولا تتضاعف` : 'ما بِعته منها قبل اليوم تنقصه بالجرد'),
        opt(true, 'لا تغيّر المخزون', 'الفواتير تُسجَّل على مورديها، والكميات تكتبها أنت أو تجردها')));
    };
    const paintFoot = () => {
      const open = plan.suppliers.filter((s) => paidOf(s) === null);
      const owed = plan.suppliers.reduce((a, s) => a + s.total - (paidOf(s) ?? s.total), 0);
      fill(foot, open.length ? h('p', { class: 'muted small' }, `بقي أن تختار ما دُفع لـ ${suppliersOf(open.length)}`) : h('p', { class: 'muted small' }, 'سيُكتب عليك من هذه الفواتير: ', money(owed)),
        button(`أدخل ${invoicesOf(plan.fresh.length)}`, { block: true, size: 'lg', icon: 'check', onclick: () => {
          if (open.length) { feedback.error(); toast('اختر لكل مورد: دُفعت أم بقي له؟', { kind: 'error', ms: 4500 }); supEl.scrollIntoView({ behavior: 'smooth' }); return; }
          run(file, data, plan, { counted, paid: new Map(plan.suppliers.map((s) => [s.key, paidOf(s)])) });
        } }));
    };
    const paintSuppliers = () => {
      const all = (how) => () => { for (const a of answer.values()) { a.how = how; a.rest = null; } paintSuppliers(); };
      fill(supEl, h('h2', { class: 'section-title' }, 'ماذا دفعت لكل مورد؟'),
        h('p', { class: 'muted small' }, 'المدفوع يُكتب في كشف المورد ولا ينقص من الدرج: دُفع قبل اليوم.'),
        h('div', { class: 'chips' },
          h('button', { class: 'chip', type: 'button', onclick: all('paid') }, 'الكل مدفوع'),
          h('button', { class: 'chip', type: 'button', onclick: all('owed') }, 'لم أدفع شيئًا')),
        h('div', { class: 'list' }, ...plan.suppliers.map((s) => {
          const a = answer.get(s.key);
          const rest = input({ dir: 'ltr', inputmode: 'decimal', placeholder: '0.00', 'aria-label': `كم بقي لـ ${s.name}`, oninput: () => {
            const v = parseMoney(rest.value, cur());
            a.rest = v !== null && v >= 0 && v <= s.total ? v : null;
            rest.classList.toggle('bad', !!rest.value.trim() && a.rest === null);
            paintFoot();
          } });
          rest.hidden = a.how !== 'rest';
          const sel = h('select', { class: 'input', 'aria-label': `ما دُفع لـ ${s.name}`, onchange: () => { a.how = sel.value || null; a.rest = null; rest.value = ''; rest.hidden = a.how !== 'rest'; if (!rest.hidden) rest.focus(); paintFoot(); } },
            h('option', { value: '', selected: !a.how }, 'اختر…'), h('option', { value: 'paid', selected: a.how === 'paid' }, s.balance ? 'رصيده المكتوب هنا صحيح' : 'دفعتها كلها'),
            h('option', { value: 'owed', selected: a.how === 'owed' }, s.balance ? 'أضفها إلى رصيده' : 'لم أدفع منها شيئًا'), h('option', { value: 'rest', selected: a.how === 'rest' }, 'بقي له منها مبلغ…'));
          return h('div', { class: 'row pi-sup' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, s.name),
            h('span', { class: 'row-sub' }, `${invoicesOf(s.count)} · `, money(s.total), s.balance ? [` · ${s.balance > 0 ? 'له الآن' : 'لك عنده'} `, money(Math.abs(s.balance))] : null, s.id ? null : ' · مورد جديد')),
          h('span', { class: 'pi-ans' }, sel, rest));
        })));
      paintFoot();
    };

    const problems = [...data.skipped.map((x) => ({ row: x.row, text: x.reason, out: true })), ...plan.locked.map((x) => ({ row: x.row, text: `فاتورة ${x.number}: تاريخها في سنة أغلقت حساباتها`, out: true }))];
    const list = (items, title) => () => openSheet((close) => h('div', null, h('div', { class: 'list' }, ...items.slice(0, 300).map((x) => h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, x.text || x.name), x.row ? h('span', { class: 'row-sub' }, `السطر ${x.row}`) : null)))),
      button('تم', { kind: 'text', onclick: close })), { title });
    const col = (f) => field(f.label + (f.required ? ' *' : ''), h('select', { class: 'input', onchange: (e) => { review({ ...file, mapping: { ...file.mapping, [f.key]: Number(e.target.value) } }); } },
      h('option', { value: '-1' }, '— غير موجود —'), ...Array.from({ length: file.found.width }, (_, i) => h('option', { value: String(i), selected: file.mapping[f.key] === i }, file.found.headers[i] || `العمود ${i + 1}`))));
    const span = plan.fresh.length ? `من ${dm(plan.fresh[0].date)} إلى ${dm(plan.fresh[plan.fresh.length - 1].date)}` : '';

    fill(body,
      h('p', { class: 'muted' }, file.name),
      plan.fresh.length ? h('div', { class: 'pay-remaining ok' }, h('span', null, 'جاهز'), h('span', null, invoicesOf(plan.fresh.length)))
        : h('div', { class: 'pay-remaining bad' }, h('span', null, plan.again.length ? 'كل فواتير الملف موجودة هنا من قبل' : 'لم نجد فواتير بهذه الأعمدة')),
      h('div', { class: 'list migrate-facts' },
        plan.fresh.length ? row({ title: 'مجموع الفواتير', sub: `قارنه بمجموعها في برنامجك السابق · ${span}`, end: money(total) }) : null,
        plan.fresh.length ? row({ title: 'سطور الأصناف', sub: `${suppliersOf(plan.suppliers.length)} · أصناف جديدة ${plan.created.length} · موجودة عندك ${plan.matched}`, end: num(plan.fresh.reduce((a, i) => a + i.lines.length, 0)) }) : null,
        plan.again.length && plan.fresh.length ? row({ title: 'موجودة من قبل', sub: 'لا تدخل مرة ثانية', end: num(plan.again.length) }) : null,
        problems.length ? row({ icon: 'alert', title: 'لن تدخل', sub: 'اضغط لترى السبب', end: num(problems.length), onclick: list(problems, 'لن تدخل') }) : null,
        data.notes.length ? row({ icon: 'info', title: 'تدخل وتستحق نظرة', sub: 'بسعر صفر، أو مجموع لا يطابق السعر', end: num(data.notes.length), onclick: list(data.notes, 'تستحق نظرة') }) : null,
        plan.odd.length ? row({ icon: 'alert', title: 'تكلفتها بعيدة عمّا في بطاقتها', sub: 'ربما بالعلبة في الملف وبالحبة هنا', end: num(plan.odd.length), onclick: list(plan.odd, 'راجع وحدتها') }) : null),
      plan.fresh.length ? [stockEl, supEl] : null,
      plan.created.length ? h('p', { class: 'muted small' }, 'الأصناف الجديدة تدخل بتكلفتها وبلا سعر بيع: يسألك عنه التطبيق أول مرة تبيعها، أو تكتبه في بطاقتها.') : null,
      h('details', { class: 'migrate-more' }, h('summary', null, 'الأعمدة كما فهمناها'), ...PURCHASE_FIELDS.filter((f) => f.main).map(col)),
      h('div', { class: 'migrate-foot' }, button('ملف آخر', { kind: 'text', onclick: choose }), button('راسلنا', { kind: 'text', icon: 'chat', onclick: askHelp }), button('رجوع', { kind: 'text', onclick: intro })),
      plan.fresh.length ? foot : null);
    if (plan.fresh.length) { paintStock(); paintSuppliers(); }
    window.scrollTo(0, 0);
  }

  async function run(file, data, plan, options) {
    const progress = h('p', { class: 'remind-progress num' }, `0 / ${plan.fresh.length}`);
    fill(body, emptyState('refresh', 'جارٍ إدخال الفواتير…', 'لا تغلق التطبيق.'), progress);
    let r;
    try { r = await app.purchaseFile.run(data, { ...options, onProgress: (n, all) => { progress.textContent = `${n} / ${all}`; } }); }
    catch (e) {
      console.error(e);
      feedback.error();
      fill(body, emptyState('alert', 'توقف الإدخال', 'ما حُفظ قبل التوقف باقٍ. أعد المحاولة بالملف نفسه: ما دخل لا يتكرر.', button('أعد المحاولة', { icon: 'refresh', onclick: () => review(file) })), button('رجوع', { kind: 'text', onclick: intro }));
      return;
    }
    feedback.ok();
    fill(body,
      emptyState('check', `دخلت ${invoicesOf(r.invoices)}`, [`مجموعها ${fmt(r.total)}.`, r.owed ? `عليك منها ${fmt(r.owed)}.` : 'كلها مدفوعة.', r.products ? `أصناف جديدة: ${r.products}.` : null].filter(Boolean).join(' '),
        button('إلى التجار', { icon: 'truck', onclick: () => navigate('/suppliers', { replace: true }) })),
      h('div', { class: 'list' },
        options.counted ? null : row({ icon: 'clipboard', title: 'بِعت من هذه البضاعة قبل اليوم؟', sub: 'اجرد ما على الرف فتصير الكميات كما هي عندك', onclick: () => navigate('/inventory/count') }),
        r.products ? row({ icon: 'tag', title: 'اكتب أسعار البيع', sub: 'الأصناف الجديدة دخلت بتكلفتها وبلا سعر بيع', onclick: () => navigate('/products') }) : null,
        row({ icon: 'clipboard', title: 'ملف آخر', onclick: intro }),
        row({ icon: 'undo', title: 'تراجع عن هذا الاستيراد', sub: 'إن اخترت ملفًا خطأ', onclick: confirmUndo })));
  }

  function confirmUndo() {
    openSheet((close) => h('div', null,
      h('p', null, 'تُلغى فواتير آخر استيراد وما كُتب لمورديها، وتُحذف الأصناف والموردون الذين أضافهم ولم يُستعملوا. فاتورة بِعت من بضاعتها تبقى كما هي.'),
      button('تراجع عن الاستيراد', { kind: 'danger', block: true, size: 'lg', icon: 'undo', onclick: async (e) => {
        const btn = e.currentTarget;
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = 'جارٍ التراجع… لا تغلق التطبيق';
        try {
          const r = await app.purchaseFile.undo();
          feedback.ok(); close();
          toast(`أُلغيت ${invoicesOf(r.removed)}${r.kept ? ` · بقيت ${invoicesOf(r.kept)} بِعت من بضاعتها` : ''}`, { kind: 'ok', ms: 5000 });
          intro();
        } catch (err) { console.error(err); feedback.error(); close(); toast('توقف التراجع — أعده من «تراجع عن آخر استيراد»', { kind: 'error', ms: 6000 }); }
      } }),
      button('إلغاء', { kind: 'text', onclick: close })), { title: 'تراجع عن آخر استيراد' });
  }

  await intro();
}
