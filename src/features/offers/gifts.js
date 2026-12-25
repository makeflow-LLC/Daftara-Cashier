// «القسائم وبطاقات الهدايا»: بيع بطاقة هدية ومعرفة الباقي فيها، وقسائم الخصم وكم استُعملت.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input, field, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { scanOnce } from '../../ui/scanner.js';
import { couponText, couponValue, couponProblem, giftText } from '../../domain/gifts.js';
import { eanModules } from '../../domain/tools.js';
import { formatDecimal, parseDecimal } from '../../domain/money.js';
import { parseMoney, formatMoney, CURRENCIES } from '../../domain/currency.js';
import { normalizeBarcode } from '../../domain/product.js';
import { whatsappLink } from '../../domain/ledger.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { labelPrinter } from '../../core/labels.js';
import { openLink } from '../customers/customers.js';

const cur = () => app.shop?.base_currency || 'ILS';
const errText = (e) => (e.errors && Object.values(e.errors)[0]) || e.message || 'تعذّر الحفظ';
const dateText = (iso) => new Date(iso).toLocaleDateString('en-GB');
const plain = (v) => formatDecimal(v, CURRENCIES[cur()].minor, { trim: true, group: false });

async function printCard(code, amount) {
  try {
    if (!(await labelPrinter.ready())) { toast('اختر طابعة الملصقات من الإعدادات أولًا', { kind: 'info', ms: 4000 }); return; }
    await labelPrinter.print([{ name: `بطاقة هدية — ${app.shop.name}`, barcode: code, price: formatMoney(amount, cur()), copies: 1 }]);
    toast('طُبعت البطاقة', { kind: 'ok' });
  } catch (e) { feedback.error(); toast(errText(e), { kind: 'error' }); }
}

/** بطاقة واحدة: الباقي فيها ورمزها، وإرسالها وطباعتها. */
async function cardSheet(id, onDone, fresh = false) {
  const c = (await app.gifts.list()).find((x) => x.id === id);
  if (!c) return;
  openSheet((close) => h('div', null,
    h('div', { class: `balance-card ${c.left ? 'clear' : ''}` }, h('div', { class: 'hero-label' }, 'الباقي فيها'), h('div', { class: 'hero-value' }, money(c.left)), h('div', { class: 'hero-mini-label' }, ['بيعت بـ', money(c.sold), ' يوم ', num(dateText(c.created_at))])),
    h('div', { class: 'rc-kv' }, h('span', null, 'رمزها'), h('strong', { class: 'num', dir: 'ltr' }, c.code)),
    c.note ? h('p', { class: 'muted' }, c.note) : null,
    fresh ? h('p', { class: 'muted small' }, 'اطبعها أو أرسل رمزها. عند الشراء يمسحها البائع في شاشة البيع فيُخصم الثمن من رصيدها، وما لا يُصرف يبقى فيها.') : null,
    c.left ? h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: () => openLink(whatsappLink(null, giftText({ shopName: app.shop.name, code: c.code, amount: c.left, currency: cur() }))) }, icon('chat', 20), h('span', null, 'أرسلها واتساب')) : null,
    c.left && eanModules(c.code) ? button('اطبعها ملصقًا', { kind: 'outline', block: true, icon: 'printer', onclick: () => printCard(c.code, c.left) }) : null,
    button('حركاتها', { kind: 'outline', block: true, icon: 'receipt', onclick: () => { close(); navigate(`/customers/view?id=${c.id}`); } }),
    !c.used && app.can('invoices') ? button('بيعت خطأً — ردّ ثمنها', { kind: 'text', block: true, onclick: () => { close(); cancelSheet(c, onDone); } }) : null,
  ), { title: c.name });
}

function cancelSheet(c, onDone) {
  openSheet((close) => h('div', null,
    h('p', null, 'يخرج ثمنها ', money(c.sold), ' من حيث دخل، ولا تعود البطاقة صالحة.'),
    button('ألغها وردّ الثمن', { kind: 'danger', block: true, size: 'lg', onclick: async () => {
      try { await app.gifts.cancel(c.id); close(); toast('أُلغيت البطاقة', { kind: 'ok' }); onDone(); } catch (e) { feedback.error(); toast(errText(e), { kind: 'error' }); }
    } }),
    button('رجوع', { kind: 'text', block: true, onclick: close })), { title: `إلغاء ${c.name}؟` });
}

async function sellSheet(onDone) {
  const methods = (await app.sales.paymentMethods()).filter((m) => m.kind !== 'credit');
  let method = methods.find((m) => m.kind === 'cash') || methods[0] || null, busy = false;
  const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0' });
  const code = input({ dir: 'ltr', maxlength: 40, placeholder: 'اتركه فارغًا ليعطيها التطبيق رمزًا', autocomplete: 'off' });
  const note = input({ maxlength: 80, placeholder: 'مثال: هدية من أحمد لسارة', autocomplete: 'off' });
  const ways = h('div', { class: 'chips' });
  const paint = () => fill(ways, ...methods.map((m) => h('button', { class: `chip ${m === method ? 'on' : ''}`, type: 'button', onclick: () => { method = m; paint(); } }, m.name)));
  paint();
  openSheet((close) => h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      const r = await app.gifts.sell({ amount: parseMoney(amt.value, cur()) || 0, code: code.value.trim() || null, method, note: note.value });
      feedback.ok(); close(); onDone(); cardSheet(r.id, onDone, true);
    } catch (err) { feedback.error(); toast(errText(err), { kind: 'error' }); } finally { busy = false; }
  } },
    field('قيمة البطاقة', amt),
    h('div', { class: 'chips' }, ...[50, 100, 200].map((n) => h('button', { class: 'chip', type: 'button', onclick: () => { amt.value = String(n); } }, String(n)))),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'كيف دفع ثمنها؟'), ways),
    field('رمز بطاقة مطبوعة عندك (اختياري)', h('div', { class: 'input-row' }, code, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'امسح رمزها', onclick: async () => { const c = await scanOnce('امسح البطاقة'); if (c) code.value = c; } }, icon('scan', 22)))),
    field('ملاحظة (اختياري)', note),
    h('p', { class: 'muted small' }, 'ثمنها يدخل الصندوق الآن، ولا يُحسب بيعًا إلا حين يشتري بها صاحبها.'),
    button('بِع البطاقة', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'بيع بطاقة هدية' });
  setTimeout(() => amt.focus(), 150);
}

function couponSheet(c, onDone) {
  let type = c?.type || 'percent', busy = false;
  const code = input({ dir: 'ltr', value: c?.code || '', maxlength: 20, placeholder: 'EID10', autocomplete: 'off', autocapitalize: 'characters' });
  const val = input({ dir: 'ltr', inputmode: 'decimal', value: c ? (c.type === 'percent' ? formatDecimal(c.value, 2, { trim: true, group: false }) : plain(c.value)) : '' });
  const min = input({ dir: 'ltr', inputmode: 'decimal', value: c?.min ? plain(c.min) : '', placeholder: 'بلا حد' });
  const until = input({ type: 'date', dir: 'ltr', value: c?.until || '', min: localDay() });
  const limit = input({ dir: 'ltr', inputmode: 'numeric', value: c?.limit ? String(c.limit) : '', placeholder: 'بلا حد' });
  const kinds = h('div', { class: 'chips' });
  const paint = () => fill(kinds, ...[['percent', 'نسبة %'], ['amount', `مبلغ ${CURRENCIES[cur()].symbol}`]].map(([k, t]) => h('button', { class: `chip ${type === k ? 'on' : ''}`, type: 'button', onclick: () => { type = k; paint(); } }, t)));
  paint();
  openSheet((close) => h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      await app.gifts.saveCoupon({ id: c?.id, code: code.value, type, value: type === 'percent' ? parseDecimal(val.value, 2) : parseMoney(val.value, cur()), min: min.value.trim() ? parseMoney(min.value, cur()) : null, until: until.value || null, limit: /^\d+$/.test(normalizeBarcode(limit.value)) ? Number(normalizeBarcode(limit.value)) : null });
      feedback.ok(); close(); toast('حُفظت القسيمة', { kind: 'ok' }); onDone();
    } catch (err) { feedback.error(); toast(errText(err), { kind: 'error' }); } finally { busy = false; }
  } },
    field('الرمز', code, 'ما يقوله الزبون للبائع'), kinds, field('الخصم', val),
    h('div', { class: 'grid-2' }, field('أقل مشتريات', min), field('كم مرة تُستعمل', limit)),
    field('صالحة حتى (اختياري)', until),
    button('احفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    c ? button('أوقفها', { kind: 'text', block: true, onclick: async () => { await app.gifts.stopCoupon(c.id); close(); toast('أُوقفت القسيمة', { undo: async () => { await app.gifts.stopCoupon(c.id, true); onDone(); } }); onDone(); } }) : null), { title: c ? `قسيمة ${c.code}` : 'قسيمة خصم جديدة' });
}

/** من شاشة البيع: يكتب البائع رمز القسيمة أو بطاقة الهدية. onCode(code) يرجع true إن قُبل. */
export function codeSheet(onCode) {
  const v = input({ dir: 'ltr', class: 'input input-xl', maxlength: 40, autocomplete: 'off', autocapitalize: 'characters', placeholder: 'الرمز' });
  let busy = false;
  openSheet((close) => h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (busy || !v.value.trim()) return;
    busy = true;
    try { if (await onCode(v.value)) close(); } finally { busy = false; }
  } }, h('p', { class: 'muted' }, 'رمز قسيمة خصم، أو رمز بطاقة هدية. ويمكنك مسح البطاقة بالكاميرا من شاشة البيع مباشرة.'), field('الرمز', v),
    button('طبّق', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'قسيمة أو بطاقة هدية' });
  setTimeout(() => v.focus(), 150);
}

export function renderGifts(el) {
  const body = h('div', { class: 'page' });
  el.append(header('القسائم وبطاقات الهدايا', { back: true }), body);
  let turn = 0;
  async function load() {
    const mine = ++turn;
    const [cards, use] = await Promise.all([app.gifts.list(), app.gifts.usage()]);
    if (mine !== turn) return;
    const open = cards.filter((c) => c.left > 0), done = cards.filter((c) => c.left <= 0);
    const coupons = app.gifts.coupons(), canEdit = app.can('products');
    const row = (c) => h('button', { class: 'row row-tap', type: 'button', onclick: () => cardSheet(c.id, load) },
      h('span', { class: 'row-ic' }, icon('wallet', 20)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, c.name), h('span', { class: 'row-sub' }, num(dateText(c.created_at)), ' · بيعت بـ', money(c.sold), c.note ? ` · ${c.note}` : '')),
      h('span', { class: 'row-end two' }, money(c.left), h('span', { class: 'row-sub' }, c.left ? 'باقٍ فيها' : 'انتهت')));
    fill(body,
      h('h2', { class: 'section-title' }, 'بطاقات الهدايا'),
      h('p', { class: 'muted small' }, 'يشتري الزبون بطاقة بمبلغ، ومن يحملها يشتري بها من محلك حتى ينتهي رصيدها.'),
      h('div', { class: 'product-actions' }, button('بِع بطاقة', { icon: 'plus', onclick: () => sellSheet(load) }),
        button('كم في هذه؟', { kind: 'outline', icon: 'scan', onclick: async () => {
          const code = await scanOnce('امسح بطاقة الهدية');
          if (!code) return;
          const c = await app.gifts.find(code);
          if (c) cardSheet(c.id, load); else { feedback.error(); toast('ليست بطاقة هدية من محلك', { kind: 'error' }); }
        } })),
      open.length ? [h('div', { class: 'rc-kv' }, h('span', null, `${open.length === 1 ? 'بطاقة واحدة فيها' : 'البطاقات الصالحة فيها'} رصيد`), money(open.reduce((a, c) => a + c.left, 0))), h('div', { class: 'list' }, ...open.slice(0, 200).map(row))] : null,
      done.length ? h('details', { class: 'section' }, h('summary', null, `بطاقات انتهى رصيدها (${done.length})`), h('div', { class: 'list' }, ...done.slice(0, 100).map(row))) : null,
      h('div', { class: 'section' }, h('h2', { class: 'section-title' }, 'قسائم الخصم'),
        h('p', { class: 'muted small' }, 'رمز تنشره في إعلانك، ومن يقوله للبائع يأخذ الخصم. تعرف كم فاتورة جاءت به.'),
        coupons.length ? h('div', { class: 'list' }, ...coupons.map((c) => {
          const u = use.get(c.code), bad = couponProblem(c, { subtotal: Infinity, today: localDay(), used: u?.count || 0, currency: cur() });
          return h('button', { class: 'row row-tap', type: 'button', onclick: async () => {
            if (!canEdit) return;
            if (c.active === false) { try { await app.gifts.saveCoupon({ ...c, active: true }); load(); } catch (e) { toast(errText(e), { kind: 'error' }); } } else couponSheet(c, load);
          } },
            h('span', { class: 'row-ic' }, icon('tag', 20)),
            h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, num(c.code), ' — ', num(couponValue(c, cur()))), h('span', { class: 'row-sub' }, c.active === false ? 'متوقفة — اضغط لتشغيلها' : bad || couponText(c, cur()))),
            h('span', { class: 'row-end two' }, num(String(u?.count || 0)), h('span', { class: 'row-sub' }, 'فاتورة')));
        })) : null,
        canEdit ? button('قسيمة جديدة', { kind: 'outline', block: true, icon: 'plus', onclick: () => couponSheet(null, load) }) : null));
  }
  load();
  const offs = [bus.on('data', (e) => { if (e.tables.some((t) => t === 'customers' || t === 'customer_entries' || t === 'invoices')) load(); }), bus.on('shop', load)];
  return () => offs.forEach((f) => f());
}
