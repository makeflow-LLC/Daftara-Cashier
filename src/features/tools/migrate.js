// النقل من «الأصيل الذهبي»: معالج بثلاث محطات (الأصناف، الزبائن، الموردون). لكل محطة: كيف تُخرج الملف من الأصيل،
// اختيار الملف، مراجعة ما فهمناه من أعمدته مع مجموع يُقارَن بالأصيل، ثم النقل — وتراجع عنه إن لم يعجبك.
// القراءة والفهم في domain (files.js و migrate.js)، والحفظ في migrate-repo.js.
// والمعالج نفسه بوجه آخر هو «استيراد أصناف من Excel» (renderExcelImport): ملف المحل نفسه أيًّا كان مصدره،
// محطة واحدة (الأصناف، أو الزبائن وديونهم: renderCustomersImport) وبلا ذكر للأصيل — القراءة والمطابقة والحفظ والتراجع واحدة.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, row, button, field, emptyState, money, switchRow } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { readTables } from '../../domain/files.js';
import { fieldsOf, analyzeTable, bestTable, rowsToItems, rowsToParties, MIGRATE_NOTE, MIGRATE_SOURCE, EXCEL_NOTE, EXCEL_SOURCE } from '../../domain/migrate.js';
import { formatMoney } from '../../domain/currency.js';
import { formatQty, unit as unitInfo } from '../../domain/units.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { openLink } from '../customers/customers.js';
import { SUPPORT_PHONE } from '../help/feedback.js';
import { detectDaftara, detectDaftaraSheets } from '../../domain/daftara.js';
import { sendToDaftara } from './daftara.js';
import { pickFile, productsTemplate, customersTemplate, exportProducts } from './tools.js';

const cur = () => app.shop?.base_currency || 'ILS';
const fmt = (v) => formatMoney(v, cur());
const count = (n) => num(Number(n).toLocaleString('en-US'));

// ما يخصّ كل محطة: العنوان، أين يذهب بعد النقل، وكيف يُخرج ملفها من الأصيل
const KINDS = {
  items: {
    title: 'الأصناف (المواد)', icon: 'box', one: 'صنف', many: 'أصناف', sub: 'الاسم والباركود والأسعار والكمية والمجموعة', go: '/products', goLabel: 'إلى الأصناف', goIcon: 'box',
    steps: [
      'في الأصيل افتح «دليل المواد». ولتنتقل الكميات والأسعار معها افتح تقرير «جرد المواد» بدلًا منه.',
      'اضغط بزر الفأرة الأيمن على القائمة واختر «تصدير إلى Excel»، واحفظ الملف.',
      'انقل الملف إلى هذا الجهاز (واتساب أو بريد أو فلاشة) — أو افتح دفترة كاشير على الحاسوب نفسه.',
      'اختر الملف هنا: نتعرّف على الأعمدة وحدنا، وتراجعها قبل أن يُحفظ شيء.',
    ],
    tip: 'عندك ملفان (واحد فيه الباركود وآخر فيه الكميات)؟ انقل الأول ثم الثاني: الصنف نفسه يتحدّث ولا يتكرر.',
  },
  customer: {
    title: 'الزبائن وديونهم', icon: 'users', one: 'زبون', many: 'زبائن', sub: 'الاسم ورقم الجوال والرصيد الذي عليه', go: '/customers', goLabel: 'إلى الزبائن', goIcon: 'users',
    steps: [
      'في الأصيل افتح تقرير أرصدة الزبائن (أو ميزان المراجعة لحساب «الزبائن»).',
      'صدّره إلى Excel: زر الفأرة الأيمن ← «تصدير إلى Excel»، أو زر التصدير في نافذة التقرير.',
      'اختر الملف هنا. يكفي عمود الاسم وعمود الرصيد (أو عمودا مدين ودائن).',
    ],
    tip: 'يُنقل الرصيد الحالي لكل زبون «رصيدًا سابقًا». فواتيره القديمة تبقى في الأصيل للرجوع إليها.',
  },
  supplier: {
    title: 'الموردون (التجار) وما عليك لهم', icon: 'truck', one: 'مورد', many: 'موردين', sub: 'الاسم ورقم الجوال وما عليك له', go: '/suppliers', goLabel: 'إلى التجار', goIcon: 'truck',
    steps: [
      'في الأصيل افتح تقرير أرصدة الموردين (أو ميزان المراجعة لحساب «الموردين»).',
      'صدّره إلى Excel: زر الفأرة الأيمن ← «تصدير إلى Excel»، أو زر التصدير في نافذة التقرير.',
      'اختر الملف هنا. يكفي عمود الاسم وعمود الرصيد (أو عمودا مدين ودائن).',
    ],
    tip: 'يُنقل ما عليك لكل تاجر «رصيدًا سابقًا»، فتسدّده من «ديون التجار» كأي دين.',
  },
};
// «8 زبائن» و«3005 صنف»: الجمع للأعداد من 3 إلى 10 (وما ينتهي بها بعد المئة)، والمفرد لغيرها
const wordOf = (n, c) => (n % 100 >= 3 && n % 100 <= 10 ? c.many : c.one);
const nOf = (n, c) => `${Number(n).toLocaleString('en-US')} ${wordOf(n, c)}`;
const UNDO_LABEL = { items: 'للأصناف', customer: 'للزبائن', supplier: 'للموردين' };

// وجه «استيراد من Excel» لكل محطة: ما يُكتب في شاشة البداية
const EXCEL = {
  items: {
    title: 'استيراد من Excel', hero: 'ارفع ملف أصنافك', text: 'ملف Excel (‎.xlsx أو ‎.xls) أو CSV فيه أصنافك، كل صنف في سطر — تدخل كلها مرة واحدة.', mine: 'أصنافي',
    facts: ['عمود لاسم الصنف — هو المطلوب الوحيد.', 'وما وُجد من: سعر البيع، سعر التكلفة، الباركود، الكمية، التصنيف، الوحدة.'],
    again: 'رفعت الملف نفسه مرة ثانية؟ لا يتكرر صنف: الموجود يتحدّث بما تغيّر فيه.',
    undo: 'تُحذف الأصناف التي أضافها آخر استيراد وتخرج كميتها من المخزون. ما بيع منه أو سُجّلت عليه حركة بعد الاستيراد يبقى كما هو.',
    another: 'ارفع ملفًا ثانيًا: الصنف نفسه يتحدّث ولا يتكرر', none: 'لم نجد أصنافًا بهذه الأعمدة',
  },
  customer: {
    title: 'استيراد الزبائن', hero: 'ارفع ملف زبائنك', text: 'ملف Excel (‎.xlsx أو ‎.xls) أو CSV فيه زبائنك، كل زبون في سطر — يدخلون كلهم بديونهم مرة واحدة.', mine: 'زبائني وديونهم',
    facts: ['عمود لاسم الزبون — هو المطلوب الوحيد.', 'وما وُجد من: رقم الجوال، ما عليه (عمود «الرصيد» أو «الدين»، أو عمودا «مدين» و«دائن»)، العنوان أو ملاحظة.'],
    again: 'رفعت الملف نفسه مرة ثانية؟ لا يتكرر زبون: الموجود يأخذ رصيد الملف ما دام بلا حركات هنا.',
    undo: 'يُحذف الزبائن الذين أضافهم آخر استيراد ويُعكس رصيدهم. من سُجّلت عليه حركة بعد الاستيراد يبقى كما هو.',
    another: 'ارفع ملفًا ثانيًا: الزبون نفسه يتحدّث ولا يتكرر', none: 'لم نجد زبائن بهذه الأعمدة',
  },
};

function askHelp(kind = null, excel = false) {
  const about = kind ? ` (${KINDS[kind].title})` : '';
  const what = excel ? `أحتاج مساعدة في استيراد ${EXCEL[kind]?.mine || 'بياناتي'} من ملف Excel إلى دفترة كاشير` : `أحتاج مساعدة في نقل بياناتي من الأصيل الذهبي إلى دفترة كاشير${about}`;
  openLink(`https://wa.me/${SUPPORT_PHONE}?text=${encodeURIComponent(`مرحبًا، ${what}.\nالمحل: ${app.shop?.name || '—'}`)}`);
}

/** «استيراد أصناف من Excel»: ملف المحل نفسه، لكل من له صلاحية الأصناف. */
export const renderExcelImport = (el, params = {}) => renderMigrate(el, { ...params, kind: 'items' }, { excel: true });
/** «استيراد الزبائن من Excel»: الأسماء والأرقام وما على كل واحد، لمن له صلاحية الدين. */
export const renderCustomersImport = (el, params = {}) => renderMigrate(el, { ...params, kind: 'customer' }, { excel: true });

export async function renderMigrate(el, params = {}, { excel = false } = {}) {
  const body = h('div');
  const X = excel ? EXCEL[params.kind] : null;
  el.append(header(excel ? X.title : 'النقل من الأصيل', { back: true }), h('div', { class: 'page product-form' }, body));
  const stamp = excel ? { note: EXCEL_NOTE, source: EXCEL_SOURCE } : { note: MIGRATE_NOTE, source: MIGRATE_SOURCE };

  // ============ القائمة: المحطات الثلاث ============
  async function home() {
    if (excel) { await intro(params.kind); return; }
    const [products, customers, suppliers, lasts] = await Promise.all([
      app.db.products.filter((p) => !p.deleted).count(), app.db.customers.filter((c) => !c.deleted).count(), app.db.suppliers.filter((s) => !s.deleted).count(),
      Promise.all(Object.keys(KINDS).map(async (k) => [k, await app.migrate.last(k)])),
    ]);
    const have = { items: products, customer: customers, supplier: suppliers };
    const undoable = lasts.filter(([, v]) => v);
    fill(body,
      h('div', { class: 'card migrate-intro' },
        h('strong', null, 'انقل بياناتك من الأصيل في دقائق'),
        h('p', { class: 'muted' }, 'صدّر من الأصيل ملف Excel، واختره هنا: نقرؤه ونتعرّف على أعمدته، وترى ما سيُنقل قبل حفظه. الأصيل نفسه لا يتغيّر فيه شيء.')),
      h('div', { class: 'list' }, ...Object.entries(KINDS).map(([k, c], i) => row({
        icon: c.icon, title: `${i + 1}. ${c.title}`,
        sub: have[k] ? `${c.sub}. عندك الآن ${nOf(have[k], c)}.` : c.sub,
        onclick: () => intro(k),
      }))),
      undoable.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'تراجع'), h('div', { class: 'list' }, ...undoable.map(([k, v]) => row({
        icon: 'undo', title: `تراجع عن آخر نقل ${UNDO_LABEL[k]}`, sub: `يحذف ${nOf(v.count, KINDS[k])} أضافها ذلك النقل ولم تُستعمل بعد`, onclick: () => confirmUndo(k, home),
      })))) : null,
      h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'ما الذي يُنقل؟'),
        h('ul', { class: 'steps' },
          h('li', null, 'الأصناف بباركودها وأسعارها ومجموعاتها، وكمياتها رصيدًا افتتاحيًا.'),
          h('li', null, 'الزبائن وما على كل واحد، والموردون وما عليك لكل واحد.'),
          h('li', null, 'الفواتير القديمة لا تُنقل: تبقى في الأصيل للرجوع إليها، وتبدأ هنا من أرصدة اليوم.'))),
      h('div', { class: 'list' }, row({ icon: 'chat', title: 'ملفك لم يُقرأ كما يجب؟', sub: 'راسلنا على واتساب وأرسل الملف، ننقله معك', onclick: () => askHelp() })),
    );
  }

  // ============ محطة: الشرح واختيار الملف ============
  async function intro(kind) {
    const c = KINDS[kind];
    if (excel) {
      const last = await app.migrate.last(kind);
      fill(body,
        emptyState(kind === 'items' ? 'clipboard' : c.icon, X.hero, X.text,
          button('اختر الملف', { icon: 'clipboard', size: 'lg', onclick: () => choose(kind) })),
        h('div', { class: 'card' }, h('strong', null, 'ماذا يكون في الملف؟'),
          h('ul', { class: 'steps' },
            ...X.facts.map((t) => h('li', null, t)),
            h('li', null, 'لا يلزم أن يطابق ملفك نموذجنا: الأعمدة بأي ترتيب وبأي أسماء، وحتى بلا عناوين — نتعرّف عليها وحدنا، وتراجعها وتصحّحها قبل أن يُحفظ شيء.'),
            h('li', null, X.again))),
        h('div', { class: 'list' },
          row({ icon: 'receipt', title: 'نزّل نموذج Excel جاهز', sub: kind === 'items' ? 'املأه بأصنافك ثم ارفعه هنا' : 'املأه بزبائنك ثم ارفعه هنا', onclick: kind === 'items' ? productsTemplate : customersTemplate }),
          kind === 'items' ? row({ icon: 'tag', title: 'تعديل الأسعار في Excel', sub: 'صدّر أصنافك ← عدّل الأسعار في الملف ← ارفعه هنا فتتحدّث', onclick: exportProducts }) : null,
          last ? row({ icon: 'undo', title: 'تراجع عن آخر استيراد', sub: `يحذف ${nOf(last.count, c)} أضافها ولم تُستعمل بعد`, onclick: () => confirmUndo(kind, home) }) : null,
          row({ icon: 'chat', title: 'ملفك لم يُقرأ كما يجب؟', sub: 'راسلنا على واتساب وأرسل الملف، ندخله معك', onclick: () => askHelp(kind, true) })));
      return;
    }
    fill(body,
      emptyState(c.icon, c.title, 'ملف Excel من الأصيل (‎.xls أو ‎.xlsx)، أو CSV أو صفحة HTML — نقرؤها كلها.',
        button('اختر الملف', { icon: 'clipboard', size: 'lg', onclick: () => choose(kind) })),
      h('div', { class: 'card' }, h('strong', null, 'كيف أُخرج الملف من الأصيل؟'),
        h('ol', { class: 'steps' }, ...c.steps.map((s) => h('li', null, s))),
        h('p', { class: 'muted small' }, 'أسماء القوائم تختلف قليلًا بين إصدارات الأصيل. المهم ملف فيه جدول بعناوين أعمدة.'),
        h('p', { class: 'muted small' }, c.tip)),
      button('رجوع', { kind: 'text', onclick: home }));
  }

  async function choose(kind) {
    const file = await pickFile('');
    if (!file) return;
    let tables;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // نسخة تطبيق دفترة ليست جدولًا: تفتح شاشة نقلها بدل أن يصير كل سطر منها زبونًا
      const daftara = detectDaftara(bytes);
      if (daftara) { sendToDaftara(daftara); return; }
      tables = readTables(bytes, file.name).filter((t) => t.rows.length);
      // وملف Excel الذي يصدّره دفترة: فيه ورقة بكل الحركات، فتُنقل معها لا الأرصدة وحدها
      const sheets = kind === 'customer' ? detectDaftaraSheets(tables) : null;
      if (sheets) { sendToDaftara(sheets); return; }
      if (!tables.length) throw new Error('الملف فارغ');
    } catch (e) {
      console.error(e);
      feedback.error();
      toast(/[؀-ۿ]/.test(e.message || '') ? e.message : excel ? 'الملف غير مقروء — احفظه من Excel بصيغة ‎.xlsx وأعد المحاولة' : 'الملف غير مقروء — صدّره من الأصيل بصيغة Excel وأعد المحاولة', { kind: 'error', ms: 6000 });
      return;
    }
    // ملف بعدة أوراق: نبدأ بالتي فيها جدول الأصناف (أو الأسماء)، وتُغيَّر من «أعمدة وخيارات أخرى»
    review(kind, { name: file.name, tables, rows: tables[bestTable(tables, kind)].rows });
  }

  // ============ المراجعة: الأعمدة، المجموع، ما سيُنقل ============
  function review(kind, file) {
    const c = KINDS[kind];
    const fields = fieldsOf(kind);
    let info = analyzeTable(file.rows, kind);
    let mapping = { ...info.mapping };
    const opt = { update: true, codeAsBarcode: kind === 'items' && mapping.barcode < 0 && mapping.code >= 0, onlyWithBalance: false, flip: false };
    const summary = h('div');
    const planLine = h('p', { class: 'muted small' });
    let seq = 0;

    const parse = () => {
      const data = file.rows.slice(info.dataStart);
      const common = { currency: cur(), headers: info.headerRow >= 0 ? info.headers : null, offset: info.dataStart + 1 };
      return kind === 'items' ? rowsToItems(data, mapping, { ...common, codeAsBarcode: opt.codeAsBarcode })
        : rowsToParties(data, mapping, { ...common, kind, flip: opt.flip, onlyWithBalance: opt.onlyWithBalance });
    };
    const ready = () => mapping.name >= 0;

    function showSkipped(skipped) {
      openSheet((close) => h('div', null,
        h('p', { class: 'muted' }, excel ? 'هذه الأسطر لن تدخل. صحّحها في الملف وارفعه من جديد إن أردتها — ما دخل لا يتكرر.' : 'هذه الأسطر لن تُنقل. صحّحها في الملف وأعد النقل إن أردتها — ما نُقل لا يتكرر.'),
        h('div', { class: 'list' }, ...skipped.slice(0, 200).map((s) => h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, s.reason), h('span', { class: 'row-sub' }, `السطر ${s.row}`))))),
        skipped.length > 200 ? h('p', { class: 'muted small' }, `و ${skipped.length - 200} سطرًا آخر…`) : null,
        button('تم', { kind: 'text', onclick: close })), { title: `${skipped.length} سطر متخطًّى` });
    }

    async function paintPlan(list, my, hasBalance = true) {
      try {
        const p = kind === 'items' ? await app.migrate.previewItems(list, { update: opt.update, hasQty: mapping.qty >= 0 }) : await app.migrate.previewParties(kind, list, { update: opt.update, hasBalance });
        if (my !== seq) return;
        const kept = kind === 'items' ? p.keptQty : p.kept;
        const parts = [];
        if (p.change.length || p.same) parts.push(`جديد ${p.add.length}`, p.change.length ? `يتحدّث ${p.change.length}` : null, p.same ? `موجود بلا تغيير ${p.same}` : null);
        if (kept) parts.push(kind === 'items' ? `${kept} بيع منها أو اشتُري هنا فتبقى كميتها` : `${kept} لهم حركات هنا فيبقى رصيدهم`);
        planLine.textContent = parts.filter(Boolean).join(' · ');
      } catch (e) { console.error(e); }
    }

    function paintSummary() {
      const my = ++seq;
      planLine.textContent = '';
      if (!ready()) { fill(summary, h('div', { class: 'pay-remaining bad' }, h('span', null, 'اختر عمود الاسم لنبدأ'))); return; }
      const r = parse();
      const list = kind === 'items' ? r.items : r.list;
      const st = r.stats;
      const notes = [];
      if (kind === 'items') {
        if (mapping.sell_price < 0) notes.push('لم نجد عمود سعر البيع — اختره من الأعمدة، أو تدخل الأصناف بسعر 0 وتسعّرها لاحقًا.');
        else if (st.noPrice) notes.push(`${st.noPrice} صنف بلا سعر بيع في الملف: يدخل بسعر 0 وتكتب سعره لاحقًا.`);
        if (st.negQty) notes.push(`${st.negQty} صنف كميته سالبة في ${excel ? 'الملف' : 'الأصيل'}: تدخل صفرًا.`);
        if (st.dupBarcode) notes.push(`${st.dupBarcode} صنف باركوده مكرر مع صنف آخر: يدخل بلا باركود.`);
        if (st.groups) notes.push(`الملف مرتب حسب المجموعات: وجدنا ${st.groups} مجموعة وجعلناها تصنيفات.`);
      } else {
        if (!st.hasBalance) notes.push('لم نجد عمود الرصيد — اختره من الأعمدة، أو تدخل الأسماء بلا أرصدة.');
        else if (st.autoFlipped) notes.push(`الأرصدة في الملف مكتوبة بالسالب فعكسناها. إن كان المجموع لا يطابق ${excel ? 'ما عندك' : 'الأصيل'} فاضغط «اعكس الأرصدة».`);
      }
      const owedLabel = kind === 'customer' ? 'مجموع ما لك عند الزبائن' : 'مجموع ما عليك للموردين';
      const creditLabel = kind === 'customer' ? 'ولزبائن عندك (دفعوا مقدمًا)' : 'ولك عند موردين';
      fill(summary,
        list.length ? h('div', { class: 'pay-remaining ok' }, h('span', null, excel ? 'جاهز للاستيراد' : 'جاهز للنقل'), h('span', null, count(list.length), ` ${wordOf(list.length, c)}`))
          : h('div', { class: 'pay-remaining bad' }, h('span', null, excel ? X.none : 'لم نجد ما يُنقل بهذه الأعمدة')),
        kind === 'items' && list.length ? h('div', { class: 'list migrate-facts' },
          row({ title: 'لها باركود', end: count(st.withBarcode) }),
          mapping.qty >= 0 ? row({ title: 'لها كمية في المخزون', end: count(st.withQty) }) : null,
          mapping.qty >= 0 && mapping.cost_price >= 0 && app.can('see_cost') ? row({ title: 'قيمة البضاعة بالتكلفة', sub: excel ? 'كمية كل صنف × تكلفته' : 'قارنها بقيمة المخزون في الأصيل', end: money(st.stockCost) }) : null) : null,
        kind !== 'items' && list.length && st.hasBalance ? h('div', { class: 'list migrate-facts' },
          row({ title: owedLabel, sub: excel ? 'قارنه بمجموع الديون في ملفك' : 'قارنه بالمجموع في الأصيل', end: money(st.owed) }),
          st.credit ? row({ title: creditLabel, end: money(st.credit) }) : null,
          row({ title: 'عدد من لهم رصيد', end: count(st.withBalance) })) : null,
        ...notes.map((t) => h('p', { class: 'muted small' }, t)),
        r.skipped.length ? h('button', { class: 'btn btn-text', type: 'button', onclick: () => showSkipped(r.skipped) }, `${r.skipped.length} سطر لن ${excel ? 'يدخل' : 'يُنقل'} — اعرضها`) : null,
        planLine,
        list.length ? h('div', null, h('h2', { class: 'section-title' }, excel ? 'أول ما سيدخل' : 'أول ما سيُنقل'), h('div', { class: 'list' }, ...list.slice(0, 4).map((x) => (kind === 'items'
          ? h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, x.name),
            h('span', { class: 'row-sub' }, x.barcode ? num(x.barcode) : 'بلا باركود', x.qty ? [' · الكمية ', num(formatQty(x.qty)), ' ', unitInfo(x.unit).short] : null, x.category ? ` · ${x.category}` : null, x.pack ? ` · ${x.pack.name} = ${formatQty(x.pack.factor)}` : null)), money(x.sell_price))
          : h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, x.name),
            h('span', { class: 'row-sub' }, x.phone ? num(x.phone) : 'بلا رقم', x.balance ? ` · ${x.balance > 0 ? (kind === 'customer' ? 'عليه' : 'له عليك') : (kind === 'customer' ? 'له عندك' : 'لك عنده')}` : ' · بلا رصيد')), x.balance ? money(Math.abs(x.balance)) : null))))) : null,
        list.length ? h('div', { class: 'sticky-save' }, button(`${excel ? 'استورد' : 'انقل'} ${nOf(list.length, c)}`, { block: true, size: 'lg', icon: 'check', onclick: () => run(kind, file, list, { update: opt.update, hasQty: mapping.qty >= 0, hasBalance: kind === 'items' ? undefined : st.hasBalance }) })) : null);
      if (list.length) paintPlan(list, my, kind === 'items' || st.hasBalance);
    }

    function paint() {
      const sample = file.rows[info.dataStart] || [];
      const colLabel = (i) => (info.headers[i] || `العمود ${i + 1}`) + (sample[i] ? ` (مثال: ${String(sample[i]).slice(0, 18)})` : '');
      const select = (f) => field(f.label + (f.required ? ' *' : ''), h('select', { class: 'input', onchange: (e) => { mapping[f.key] = Number(e.target.value); paintSummary(); } },
        h('option', { value: '-1' }, f.required ? '— اختر —' : '— غير موجود —'),
        ...Array.from({ length: info.width }, (_, i) => h('option', { value: String(i), selected: mapping[f.key] === i }, colLabel(i)))));
      const shown = fields.filter((f) => f.main || mapping[f.key] >= 0);
      const rest = fields.filter((f) => !shown.includes(f));
      const headSel = h('select', { class: 'input', onchange: (e) => {
        info = analyzeTable(file.rows, kind, Number(e.target.value));
        mapping = { ...info.mapping };
        paint();
      } }, h('option', { value: '-1', selected: info.headerRow < 0 }, 'بلا عناوين'),
      ...file.rows.slice(0, 25).map((r, i) => h('option', { value: String(i), selected: info.headerRow === i }, `السطر ${i + 1}: ${r.filter((x) => x !== '').slice(0, 4).join(' | ').slice(0, 40)}`)));
      fill(body,
        h('p', { class: 'muted' }, `${file.name} — ${Number(Math.max(0, file.rows.length - info.dataStart)).toLocaleString('en-US')} سطر.`),
        summary,
        h('h2', { class: 'section-title' }, info.headerRow >= 0 ? 'الأعمدة كما فهمناها — صحّح ما أخطأنا فيه' : ready() ? 'لا عناوين في الملف: عرفنا الأعمدة من محتواها — صحّح ما أخطأنا فيه' : 'لم نجد سطر عناوين — اختر عمود كل حقل'),
        ...shown.map(select),
        h('details', { class: 'migrate-more' }, h('summary', null, 'أعمدة وخيارات أخرى'),
          ...rest.map(select),
          file.tables.length > 1 ? field('الورقة في الملف', h('select', { class: 'input', onchange: (e) => { review(kind, { ...file, rows: file.tables[Number(e.target.value)].rows }); } },
            ...file.tables.map((t, i) => h('option', { value: String(i), selected: t.rows === file.rows }, `${t.name || `الورقة ${i + 1}`} — ${t.rows.length} سطر`)))) : null,
          field('سطر العناوين في الملف', headSel)),
        h('div', { class: 'list' },
          switchRow({ title: 'حدّث الموجود', sub: kind === 'items' ? 'صنف موجود بالباركود أو الاسم نفسه: يأخذ سعر الملف، وكميته أيضًا ما دام لم يُبَع منه هنا' : 'اسم موجود: يأخذ رصيد الملف ما دام بلا حركات هنا', checked: opt.update, onchange: (on) => { opt.update = on; paintSummary(); } }),
          kind === 'items' && mapping.code >= 0 ? switchRow({ title: 'رمز الصنف باركودًا لما لا باركود له', sub: excel ? 'فتبيعه بكتابة رمزه أو مسحه' : 'فيبقى البيع بكتابة الرمز كما في الأصيل', checked: opt.codeAsBarcode, onchange: (on) => { opt.codeAsBarcode = on; paintSummary(); } }) : null,
          kind !== 'items' ? switchRow({ title: 'من لهم رصيد فقط', sub: 'يتخطّى من رصيده صفر', checked: opt.onlyWithBalance, onchange: (on) => { opt.onlyWithBalance = on; paintSummary(); } }) : null,
          kind !== 'items' ? switchRow({ title: 'اعكس الأرصدة', sub: 'إن ظهر ما عليه كأنه له', checked: opt.flip, onchange: (on) => { opt.flip = on; paintSummary(); } }) : null),
        h('div', { class: 'migrate-foot' }, button('ملف آخر', { kind: 'text', onclick: () => choose(kind) }), button('الأعمدة غير واضحة؟ راسلنا', { kind: 'text', icon: 'chat', onclick: () => askHelp(kind, excel) }), button('رجوع', { kind: 'text', onclick: home })));
      paintSummary();
    }
    paint();
  }

  // ============ النقل ============
  async function run(kind, file, list, options) {
    const c = KINDS[kind];
    const progress = h('p', { class: 'remind-progress num' }, `0 / ${list.length}`);
    fill(body, emptyState('refresh', excel ? 'جارٍ الاستيراد…' : 'جارٍ النقل…', kind === 'items' ? 'لا تغلق التطبيق. آلاف الأصناف تأخذ دقيقة أو اثنتين.' : 'لا تغلق التطبيق.'), progress);
    const onProgress = (n, total) => { progress.textContent = `${n} / ${total}`; };
    let r;
    try {
      r = kind === 'items' ? await app.migrate.importItems(list, { ...options, onProgress, note: stamp.note }) : await app.migrate.importParties(kind, list, { update: options.update, hasBalance: options.hasBalance, onProgress, ...stamp });
    } catch (e) {
      console.error(e);
      feedback.error();
      fill(body, emptyState('alert', excel ? 'توقف الاستيراد' : 'توقف النقل', excel ? 'ما حُفظ قبل التوقف باقٍ. أعد المحاولة بالملف نفسه: ما دخل لا يتكرر.' : 'ما حُفظ قبل التوقف باقٍ. أعد المحاولة بالملف نفسه: ما نُقل لا يتكرر.',
        button('أعد المحاولة', { icon: 'refresh', onclick: () => review(kind, file) })), button('رجوع', { kind: 'text', onclick: home }));
      return;
    }
    feedback.ok();
    const kept = kind === 'items' ? r.keptQty : r.kept;
    const lines = [
      r.updated ? `تحدّث ${r.updated} موجود من قبل.` : null,
      r.same ? `${r.same} موجود بلا تغيير.` : null,
      kept ? (kind === 'items' ? `${kept} صنف بقيت كميته كما هي لأن له حركات هنا.` : `${kept} بقي رصيده كما هو لأن له حركات هنا.`) : null,
      kind !== 'items' && r.owed ? `${kind === 'customer' ? 'مجموع ما لك عندهم' : 'مجموع ما عليك لهم'}: ${fmt(r.owed)}.` : null,
    ].filter(Boolean);
    const title = r.added ? `${excel ? 'أُضيف' : 'نُقل'} ${nOf(r.added, c)}` : r.updated ? `تحدّث ${nOf(r.updated, c)}` : 'لا جديد في الملف';
    const others = excel ? [] : Object.keys(KINDS).filter((k) => k !== kind);
    fill(body,
      emptyState('check', title, lines.join(' ') || 'كل شيء تمام.', button(c.goLabel, { icon: c.goIcon, onclick: () => navigate(c.go, { replace: true }) })),
      h('div', { class: 'list' },
        ...others.map((k) => row({ icon: KINDS[k].icon, title: `التالي: ${KINDS[k].title}`, sub: KINDS[k].sub, onclick: () => intro(k) })),
        excel ? row({ icon: 'clipboard', title: 'ملف آخر', sub: X.another, onclick: home }) : null,
        r.added ? row({ icon: 'undo', title: excel ? 'تراجع عن هذا الاستيراد' : 'تراجع عن هذا النقل', sub: 'إن اخترت ملفًا خطأ أو عمودًا خطأ', onclick: () => confirmUndo(kind, home) }) : null));
  }

  function confirmUndo(kind, then) {
    openSheet((close) => h('div', null,
      h('p', null, excel ? X.undo : `يُحذف ما أضافه آخر نقل ${UNDO_LABEL[kind]} ويُعكس رصيده. ما بيع منه أو سُجّلت عليه حركة بعد النقل يبقى كما هو.`),
      button(excel ? 'تراجع عن الاستيراد' : 'تراجع عن النقل', { kind: 'danger', block: true, size: 'lg', icon: 'undo', onclick: async (e) => {
        const btn = e.currentTarget;
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = 'جارٍ التراجع… لا تغلق التطبيق';
        try {
          const r = await app.migrate.undo(kind);
          feedback.ok();
          close();
          toast(`حُذف ${nOf(r.removed, KINDS[kind])}${r.kept ? ` · بقي ${r.kept} لها حركات` : ''}`, { kind: 'ok', ms: 5000 });
          then();
        } catch (err) { console.error(err); feedback.error(); close(); toast(excel ? 'توقف التراجع — أعده من «تراجع عن آخر استيراد»' : 'توقف التراجع — أعده من «تراجع عن آخر نقل»', { kind: 'error', ms: 6000 }); then(); }
      } }),
      button('إلغاء', { kind: 'text', onclick: close })), { title: excel ? 'تراجع عن آخر استيراد' : 'تراجع عن آخر نقل' });
  }

  if (excel) await home(); else if (KINDS[params.kind]) intro(params.kind); else await home();
}
