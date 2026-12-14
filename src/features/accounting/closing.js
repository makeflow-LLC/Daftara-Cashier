// إقفال السنة المالية: اختر آخر يوم في السنة ← يُقفل ما قبله (لا تعديل ولا إلغاء ولا تسجيل بتاريخ قديم)،
// ويُرحَّل ربح السنة ومسحوبات صاحب المحل إلى رأس المال بقيود تُكتب وحدها، وتبدأ السنة الجديدة أرباحها من صفر.
// «نسخة المدقق»: ميزان المراجعة قبل الإقفال، قائمة الدخل، الميزانية بعد الإقفال وقيود الإقفال — PDF أو Excel (مع قيود اليومية كلها).
import { h, fill, num } from '../../ui/dom.js';
import { header, button, input, field, money, emptyState } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import { auditSections, closingLabel, dayText } from '../../domain/closing.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { exportSections } from '../reports/reports.js';
import { cur, dateText, canBooks } from './common.js';

const plainMoney = (v) => formatMoney(v, cur(), { symbol: false });
/** الإقفال وإعادة الفتح لصاحب المحل وحده (الموظف يرى ويصدّر). */
const isOwner = () => !app.staff || !!app.user?.owner;

function figuresCard(f) {
  const kv = (label, v, cls = '') => h('div', { class: 'rc-kv' }, h('span', null, label), h('span', { class: cls }, money(v)));
  return h('div', { class: 'card acc-totals' },
    kv('الإيرادات', f.income), kv('التكاليف والمصاريف', f.expenses),
    kv(f.net < 0 ? 'صافي الخسارة' : 'صافي الربح', Math.abs(f.net), f.net < 0 ? 'owed' : 'credit'),
    f.drawings ? kv(f.drawings > 0 ? 'مسحوبات صاحب المحل (صافي)' : 'إيداعات صاحب المحل (صافي)', Math.abs(f.drawings)) : null,
    kv('رأس المال قبل الإقفال', f.capitalBefore), kv('رأس المال أول السنة الجديدة', f.capitalAfter, 'strong'));
}

export function renderClosing(el) {
  if (!canBooks()) {
    el.append(header('إقفال السنة المالية', { back: true }), h('div', { class: 'page' }, emptyState('lock', 'للمحاسب وصاحب المحل', 'هذه الصفحة تعرض الأرباح. يفتحها صاحب المحل ومن أعطاه «التقارير» و«يرى الأرباح».')));
    return undefined;
  }
  const body = h('div');
  el.append(header('إقفال السنة', { back: true }), h('div', { class: 'page' }, body));

  async function exportCopy(c, type) {
    const b = await app.accounting.books();
    const sections = auditSections(b.entries, b.chart, { from: c.from, end: c.end, id: c.id }, { fmt: plainMoney, dateText, journal: type === 'xlsx' });
    await exportSections({ type, title: `نسخة المدقق — ${closingLabel(c.date)}`, sub: `${app.shop.name} — ${c.from ? `من ${dayText(localDay(new Date(c.from)))} ` : ''}حتى ${dayText(c.date)} (مقفلة)`, name: `closing-${c.date}`, sections });
  }

  function reopenSheet(c) {
    openSheet((close) => h('div', null,
      h('p', null, `إعادة فتح ${closingLabel(c.date)} تزيل القفل وقيود الإقفال: يعود ما قبل ${dayText(c.date)} قابلًا للتعديل، ويرجع ربحها إلى أرباح الفترة الحالية.`),
      h('p', { class: 'muted' }, 'لا يُحذف شيء من عملك. بعد التصحيح أقفلها من جديد بالتاريخ نفسه.'),
      button('أعد فتح السنة', { block: true, size: 'lg', kind: 'danger', onclick: async () => {
        try { await app.accounting.reopenYear(c.id); feedback.ok(); close(); toast(`فُتحت ${closingLabel(c.date)} من جديد`, { kind: 'ok' }); load(); }
        catch (err) { feedback.error(); toast(err.errors?.date || 'تعذّر الحفظ', { kind: 'error' }); }
      } }),
      button('تراجع', { block: true, kind: 'text', onclick: close })), { title: 'إعادة فتح السنة المقفلة' });
  }

  function closeSheet(lastDate) {
    const today = localDay();
    const y = Number(today.slice(0, 4)) - 1;
    const yesterday = localDay(new Date(Date.now() - 86400000));
    const dflt = !lastDate || lastDate < `${y}-12-31` ? `${y}-12-31` : yesterday;
    const date = input({ type: 'date', dir: 'ltr', value: dflt, max: yesterday, min: lastDate || '2000-01-01' });
    const live = h('div');
    const go = button('أقفل السنة', { type: 'submit', block: true, size: 'lg', icon: 'lock' });
    let ok = false;
    async function preview() {
      ok = false;
      const p = await app.accounting.closingPreview(date.value);
      if (p.problem) { fill(live, h('div', { class: 'notice-row danger' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.problem)))); return; }
      ok = true;
      fill(live,
        h('h2', { class: 'section-title' }, `${closingLabel(date.value)} — قبل الإقفال`), figuresCard(p.figures),
        h('p', { class: 'muted small' }, `بعد الإقفال: لا يُعدَّل ولا يُلغى ولا يُسجَّل شيء بتاريخ ${dayText(date.value)} أو قبله. عملك اليوم لا يتوقف، وتستطيع إعادة فتح السنة إن لزم.`));
    }
    date.addEventListener('change', preview);
    let busy = false;
    openSheet((close) => h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (busy || !ok) return;
        busy = true;
        try {
          const c = await app.accounting.closeYear(date.value);
          feedback.ok(); close();
          toast(`أُقفلت ${closingLabel(c.date)} — خذ «نسخة المدقق» من الصفحة`, { kind: 'ok', ms: 5000 });
          load();
        } catch (err) { busy = false; feedback.error(); toast(err.errors?.date || 'تعذّر الحفظ', { kind: 'error', ms: 5000 }); }
      },
    }, field('آخر يوم في السنة المالية', date, 'كل ما قبله (وهو منه) يُقفل'), live, go), { title: 'إقفال سنة مالية' });
    preview();
  }

  async function load() {
    const list = (await app.accounting.closings()).reverse();
    const last = list[0] || null;
    const owner = isOwner();
    fill(body,
      h('div', { class: `balance-card ${last ? 'clear' : ''}` },
        h('div', { class: 'hero-label' }, last ? 'الدفاتر مقفلة حتى' : 'لا سنة مقفلة بعد'),
        h('div', { class: 'hero-value' }, last ? num(dayText(last.date)) : '—'),
        h('div', { class: 'hero-mini-label' }, last ? 'ما قبل هذا التاريخ لا يُعدَّل ولا يُلغى — والعمل بعده مستمر' : 'أقفل السنة حين تنتهي من مراجعتها: تثبت أرقامها ويبدأ ربح السنة الجديدة من صفر')),
      owner ? button(last ? 'أقفل سنة أخرى' : 'أقفل سنة مالية', { block: true, size: 'lg', icon: 'lock', onclick: () => closeSheet(last ? last.date : null) })
        : h('p', { class: 'muted' }, 'الإقفال وإعادة الفتح لصاحب المحل.'),
      !list.length ? h('div', { class: 'card' },
        h('p', null, 'ماذا يفعل الإقفال؟'),
        h('p', { class: 'muted' }, '١. يقفل ما قبل التاريخ: لا تعديل فاتورة قديمة ولا إلغاؤها ولا تسجيل بتاريخ قديم — فيدقق المحاسب على مهله وأنت تبيع.'),
        h('p', { class: 'muted' }, '٢. يكتب قيود الإقفال وحده: الإيرادات والمصاريف وجاري صاحب المحل تُرحَّل إلى رأس المال.'),
        h('p', { class: 'muted' }, '٣. يعطيك «نسخة المدقق»: ميزان المراجعة وقائمة الدخل والميزانية وقيود السنة، PDF أو Excel.')) : null,
      ...list.map((c) => h('div', { class: 'section' },
        h('h2', { class: 'section-title' }, closingLabel(c.date), h('span', { class: 'muted small' }, ` — أُقفلت ${c.closed_at ? dateText(c.closed_at) : ''}`)),
        c.drift.length ? h('div', { class: 'notice-row warn' }, h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, `تغيّرت أرقام ${c.drift.length} حساب بعد الإقفال`),
          h('span', { class: 'row-sub' }, c.drift.slice(0, 4).map((d) => `${d.name}: ${plainMoney(Math.abs(d.was))} ← ${plainMoney(Math.abs(d.now))}`).join(' · '), ' — غالبًا سجل وصل متأخرًا من جهاز آخر. راجعها ثم اعتمدها.')),
          owner ? button('اعتمد', { kind: 'outline', onclick: async () => { await app.accounting.acceptClosing(c.id); toast('اعتُمدت الأرقام الحالية', { kind: 'ok' }); load(); } }) : null) : null,
        figuresCard(c.figures),
        h('p', { class: 'muted small closing-copy' }, 'نسخة المدقق: ميزان المراجعة، قائمة الدخل، الميزانية وقيود الإقفال (وفي Excel قيود السنة كلها)'),
        h('div', { class: 'product-actions' },
          button('PDF', { kind: 'outline', icon: 'receipt', onclick: () => exportCopy(c, 'pdf') }),
          button('Excel', { kind: 'outline', icon: 'clipboard', onclick: () => exportCopy(c, 'xlsx') })),
        h('div', { class: 'product-actions' },
          button('ميزان المراجعة', { kind: 'text', onclick: () => navigate(`/accounting/trial?from=${encodeURIComponent(c.from || '2000-01-01T00:00:00.000Z')}&to=${encodeURIComponent(c.end)}`) }),
          c.last && owner ? button('أعد فتح السنة', { kind: 'text', onclick: () => reopenSheet(c) }) : null))));
  }
  load();
  const off = bus.on('data', load);
  const offShop = bus.on('shop', load);
  return () => { off(); offShop(); };
}
