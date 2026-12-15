// نقاط الولاء: شاشة البرنامج (القاعدة، كم نقطة عند الزبائن وكم تساوي، أعلى الزبائن رصيدًا)،
// وورقة نقاط الزبون (رصيده، حركاته، رسالة واتساب، وهدية أو خصم نقاط لمن يعدّل الفواتير).
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, emptyState, button, input, field, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { whatsappLink, normalizePhone } from '../../domain/ledger.js';
import {
  DEFAULT_RULES, rulesProblem, rulesText, cashbackBp, pointsValue, pointsText, entryLabel, balanceMessage, earnFor,
} from '../../domain/loyalty.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';

const cur = () => app.shop?.base_currency || 'ILS';
const dateText = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });
const plain = (v) => formatDecimal(v, CURRENCIES[cur()].minor, { trim: true, group: false });
/** يفتح رابطًا خارجيًا (واتساب): داخل التطبيق يسلّمه أندرويد للتطبيق المناسب. */
function openLink(url) {
  const native = globalThis.Capacitor?.isNativePlatform?.();
  const w = native ? null : window.open(url, '_blank', 'noopener');
  if (!w) window.location.href = url;
}
/** الهدية وخصم النقاط مال: لمن يعدّل الفواتير (المدير وصاحب المحل). */
const canAdjust = () => app.can('invoices');

/** ورقة نقاط الزبون: رصيده وقيمته، حركاته، واتساب، وتعديل يدوي. */
export async function pointsSheet(customer, onChanged = null) {
  const rules = app.loyalty.rules();
  const [entries, balance] = await Promise.all([app.loyalty.entries(customer.id), app.loyalty.balance(customer.id)]);
  const value = pointsValue(Math.max(0, balance), rules);
  openSheet((close) => h('div', null,
    h('div', { class: `balance-card ${balance > 0 ? 'clear' : ''}` },
      h('div', { class: 'hero-label' }, 'رصيد نقاطه'),
      h('div', { class: 'hero-value num' }, balance.toLocaleString('en-US')),
      h('div', { class: 'hero-mini-label' }, !rules ? 'برنامج النقاط مطفأ الآن — رصيده محفوظ'
        : balance >= rules.min ? ['تساوي ', num(formatMoney(value, cur())), ' خصمًا — تُصرف من شاشة البيع']
          : balance > 0 ? ['يصرفها حين تصل ', num(pointsText(rules.min))] : 'يكسب نقاطًا مع كل فاتورة باسمه')),
    rules && balance > 0 ? h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: () => {
      if (!normalizePhone(customer.phone)) toast('لا رقم جوال لهذا الزبون — اختر جهة الاتصال من واتساب');
      openLink(whatsappLink(customer.phone, balanceMessage({ shopName: app.shop?.name, customerName: customer.name, points: balance, rules, currency: cur() })));
    } }, icon('chat', 22), h('span', null, 'أرسل له رصيده واتساب')) : null,
    canAdjust() ? h('div', { class: 'product-actions' },
      button('نقاط هدية', { kind: 'outline', icon: 'plus', onclick: () => { close(); adjustSheet(customer, 1, balance, onChanged); } }),
      balance > 0 ? button('خصم نقاط', { kind: 'outline', icon: 'x', onclick: () => { close(); adjustSheet(customer, -1, balance, onChanged); } }) : null) : null,
    entries.length ? h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'حركات النقاط'),
      h('div', { class: 'list' }, ...entries.slice(0, 60).map((e) => h('div', { class: 'row' },
        h('span', { class: 'row-ic' }, icon(e.points > 0 ? 'plus' : 'star', 20)),
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, entryLabel(e)),
          h('span', { class: 'row-sub' }, num(dateText(e.created_at)), (e.type === 'earn' || e.type === 'redeem') && e.note ? [' · ', num(e.note)] : null,
            e.type === 'redeem' && e.amount ? [' · خصم ', num(formatMoney(e.amount, cur()))] : null)),
        h('span', { class: `num ${e.points > 0 ? 'credit' : 'owed'}` }, `${e.points > 0 ? '+' : '−'}${Math.abs(e.points).toLocaleString('en-US')}`))))) : null,
    button('إغلاق', { kind: 'text', block: true, onclick: close }),
  ), { title: `نقاط ${customer.name}` });
}

function adjustSheet(customer, sign, balance, onChanged) {
  const v = input({ dir: 'ltr', inputmode: 'numeric', class: 'input input-xl', placeholder: '0' });
  const note = input({ maxlength: 120, placeholder: sign > 0 ? 'مثال: هدية العيد، تعويض' : 'مثال: تصحيح خطأ' });
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const n = /^[0-9]+$/.test(v.value.trim()) ? Number(v.value.trim()) : 0;
      if (!n) { feedback.error(); toast('اكتب عدد النقاط', { kind: 'error' }); v.focus(); return; }
      busy = true;
      try {
        await app.loyalty.adjust(customer.id, sign * n, note.value);
        feedback.ok(); close();
        toast(sign > 0 ? `أُضيفت ${pointsText(n)} لـ${customer.name}` : `خُصمت ${pointsText(n)} من ${customer.name}`, { kind: 'ok' });
        if (onChanged) onChanged();
      } catch (err) { busy = false; feedback.error(); toast(err.message || 'تعذّر الحفظ', { kind: 'error' }); }
    },
  },
    h('p', { class: 'muted' }, 'رصيده الآن ', num(pointsText(balance))),
    field(sign > 0 ? 'كم نقطة تهديه؟' : 'كم نقطة تخصم؟', v),
    field('السبب (اختياري)', note),
    button(sign > 0 ? 'أضف النقاط' : 'اخصم النقاط', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: sign > 0 ? 'نقاط هدية' : 'خصم نقاط' });
  setTimeout(() => v.focus(), 150);
}

/** ورقة القاعدة: رقمان للكسب ورقمان للصرف، ومثال حي بما يرجع للزبون. onSaved بعد الحفظ. */
function rulesSheet(onSaved) {
  const saved = app.shop?.settings?.loyalty || null;
  const r0 = saved && !rulesProblem(saved) ? saved : DEFAULT_RULES;
  const spend = input({ dir: 'ltr', inputmode: 'decimal', value: plain(r0.spend) });
  const per = input({ dir: 'ltr', inputmode: 'numeric', value: String(r0.per) });
  const worth = input({ dir: 'ltr', inputmode: 'decimal', value: plain(r0.worth) });
  const example = h('p', { class: 'small plan-preview' });
  const int = (el) => (/^[0-9]+$/.test(el.value.trim()) ? Number(el.value.trim()) : null);
  const read = () => ({ spend: parseMoney(spend.value || '', cur()), per: int(per), worth: parseMoney(worth.value || '', cur()) });
  const paintExample = () => {
    const r = read();
    const err = rulesProblem(r);
    if (err) { example.textContent = err; return; }
    const bill = r.spend * 50;
    const got = earnFor(bill, r);
    fill(example, 'مثال: زبون اشترى بـ', num(formatMoney(bill, cur())), ' يكسب ', num(pointsText(got)), ' تساوي ', num(formatMoney(pointsValue(got, { ...r, min: r.per }), cur())),
      ' — يعني يرجع له ', num(`${(cashbackBp(r) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`), ' من مشترياته.');
  };
  for (const el of [spend, per, worth]) el.addEventListener('input', paintExample);
  paintExample();
  let busy = false;
  openSheet((close) => h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const r = read();
      const err = rulesProblem(r);
      if (err) { feedback.error(); toast(err, { kind: 'error' }); return; }
      busy = true;
      try {
        await app.updateShopSettings({ loyalty: { on: true, spend: r.spend, per: r.per, worth: r.worth, min: r.per } });
        feedback.ok(); close();
        toast(saved && saved.on ? 'حُفظت قاعدة النقاط' : 'شُغّل برنامج النقاط — الزبائن يكسبون من أول فاتورة', { kind: 'ok', ms: 4000 });
        if (onSaved) onSaved();
      } catch (err2) { busy = false; feedback.error(); toast(err2.message || 'تعذّر الحفظ', { kind: 'error' }); }
    },
  },
    h('h2', { class: 'section-title' }, 'الكسب'),
    field(`كل كم يشتري = نقطة واحدة (${CURRENCIES[cur()].symbol})`, spend),
    h('h2', { class: 'section-title' }, 'الصرف'),
    h('div', { class: 'grid-2' }, field('كل كم نقطة', per), field(`= كم خصمًا (${CURRENCIES[cur()].symbol})`, worth)),
    example,
    h('p', { class: 'muted small' }, 'تغيير القاعدة لا يمسّ النقاط المكسوبة: رصيد الزبون يبقى، وقيمته تُحسب بالقاعدة الجديدة.'),
    button(saved && saved.on ? 'احفظ القاعدة' : 'شغّل برنامج النقاط', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
  ), { title: 'قاعدة النقاط' });
}

export function renderLoyalty(el) {
  const body = h('div');
  el.append(header('نقاط الولاء', { back: true }), h('div', { class: 'page' }, body));
  const canSet = () => app.can('settings');

  async function load() {
    const rules = app.loyalty.rules();
    const saved = app.shop?.settings?.loyalty || null;
    if (!rules) {
      // لم يُشغَّل بعد (أو أُوقف): ما هو، وزر واحد
      const s = saved ? await app.loyalty.summary() : null;
      fill(body,
        emptyState('star', saved ? 'برنامج النقاط متوقف' : 'زبونك يرجع لأن له عندك نقاطًا',
          saved ? 'الزبائن لا يكسبون ولا يصرفون الآن، وأرصدتهم محفوظة.' : 'الزبون صاحب الحساب يكسب نقاطًا مع كل فاتورة، ويصرفها خصمًا على فاتورة لاحقة. أنت تحدد القاعدة، والتطبيق يحسب ويكتب رصيده على الفاتورة.'),
        s && s.points ? h('p', { class: 'muted', style: 'text-align:center' }, 'عند الزبائن الآن ', num(pointsText(s.points)), '.') : null,
        canSet() ? button(saved ? 'شغّله من جديد' : 'شغّل برنامج النقاط', { block: true, size: 'lg', icon: 'star', onclick: () => rulesSheet(load) })
          : h('p', { class: 'muted', style: 'text-align:center' }, 'تشغيله لمن يملك صلاحية الإعدادات.'));
      return;
    }
    const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
    const s = await app.loyalty.summary({ from: month.toISOString(), top: 30 });
    fill(body,
      h('div', { class: 'stats order-stats' },
        h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'زبائن لهم نقاط'), h('div', { class: 'stat-value num' }, String(s.holders))),
        h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'نقاط عند الزبائن'), h('div', { class: 'stat-value num' }, s.points.toLocaleString('en-US'))),
        h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'قيمتها لو صُرفت كلها'), h('div', { class: 'stat-value' }, money(s.value))),
        h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'صُرف هذا الشهر'), h('div', { class: 'stat-value' }, money(s.redeemedValue)))),
      h('div', { class: 'section' },
        h('h2', { class: 'section-title' }, 'القاعدة'),
        h('div', { class: 'list' }, ...rulesText(rules, cur()).map((t, i) => h('div', { class: 'row' },
          h('span', { class: 'row-ic' }, icon(i ? 'tag' : 'plus', 20)), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, t))))),
        canSet() ? h('div', { class: 'product-actions' },
          button('غيّر القاعدة', { kind: 'outline', icon: 'edit', onclick: () => rulesSheet(load) }),
          button('أوقف البرنامج', { kind: 'outline', icon: 'x', onclick: async () => {
            await app.updateShopSettings({ loyalty: { ...saved, on: false } });
            toast('أُوقف برنامج النقاط — الأرصدة محفوظة', { undo: async () => { await app.updateShopSettings({ loyalty: { ...saved, on: true } }); load(); } });
            load();
          } })) : null),
      h('div', { class: 'section' },
        h('h2', { class: 'section-title' }, 'أعلى الزبائن رصيدًا'),
        s.top.length ? h('div', { class: 'list' }, ...s.top.map((r) => h('button', { class: 'row row-tap', type: 'button', onclick: () => navigate(`/customers/view?id=${r.customer.id}`) },
          h('span', { class: 'avatar' }, r.customer.name.trim().charAt(0)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.customer.name),
            h('span', { class: 'row-sub' }, r.points >= rules.min ? ['تساوي ', num(formatMoney(r.value, cur()))] : ['يصرفها حين تصل ', num(pointsText(rules.min))])),
          h('span', { class: 'num' }, r.points.toLocaleString('en-US')),
          icon('chevron', 20, 'row-go'))))
          : h('p', { class: 'muted' }, 'لا نقاط بعد. اختر الزبون في شاشة البيع قبل الدفع ليكسب من فاتورته.')),
      h('p', { class: 'muted small' }, 'النقاط للزبون صاحب الحساب فقط (اختره في البيع قبل الدفع). المرتجع يسحب نقاط ما رُجع، وإلغاء الفاتورة يلغي نقاطها.'));
  }

  load();
  const off = bus.on('data', (e) => { if (e.tables.includes('loyalty_entries')) load(); });
  const offShop = bus.on('shop', load);
  return () => { off(); offShop(); };
}
