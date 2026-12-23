// الاستلام بالمحفظة برمز QR: صاحب المحل يكتب المبلغ ويعرض الرمز، والزبون يمسحه بكاميرا جواله فيفتح عنده
// تطبيق الاتصال وكود التحويل جاهز. التطبيق يعرض الرمز فقط: لا كاميرا ولا إنترنت ولا صلاحية SMS،
// والتأكد من وصول المبلغ يدوي ثم «سجّل الدفعة». مع ?customer= تُسجَّل الدفعة على حساب ذلك الزبون.
import { loadQr, qrSvg as qrSvgOf } from '../../ui/qr.js';
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, input, button, field, emptyState, iconButton, section } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { shopWallets, walletAmount, walletCode, telUri, normalizeWalletNumber, cleanCustomWallet, cleanPrefix, customWalletNumber, WALLETS, MAX_CUSTOM_WALLETS } from '../../domain/wallet.js';
import { parseMoney, formatMoney } from '../../domain/currency.js';
import { noticeBar, noticeRequired, openNotice } from '../transfers/notice.js';
import { app } from '../../core/app.js';
import { customerDisplay } from '../../core/display.js';
import { navigate } from '../../core/router.js';

const LAST = 'cashier-wallet-last';

// رمز QR من المكتبة المضمَّنة (ui/qr.js) — يعمل بلا إنترنت
export const qrSvg = (make, text) => qrSvgOf(make, text, 'رمز QR للدفع');

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('نُسخ الرقم', { kind: 'ok' }); } catch { toast(text); }
}

export async function renderWallet(el, params) {
  const base = app.shop?.base_currency || 'ILS';
  const wallets = shopWallets(app.shop?.settings);
  const customer = params.customer ? await app.customers.get(params.customer) : null;

  if (!wallets.length) {
    el.append(
      header('استلام بالمحفظة', { back: true }),
      h('div', { class: 'page' },
        emptyState('wallet', 'اكتب رقم محفظتك أولًا', 'رقم محفظة جوال باي (شخصية أو تاجر) أو بال باي أو مالتشات الذي يستلم عليه المحل، ثم يظهر رمز QR ليمسحه الزبون.',
          button('أرقام المحافظ', { icon: 'wallet', onclick: () => navigate('/settings/wallets') }))),
    );
    return undefined;
  }

  let saved = null;
  try { saved = localStorage.getItem(LAST); } catch { /* */ }
  let wallet = wallets.find((w) => w.id === saved) || wallets[0];
  const amt = input({ dir: 'ltr', inputmode: 'decimal', class: 'input input-xl', placeholder: '0', value: walletAmount(params.amount)?.text || '', 'aria-label': 'المبلغ' });
  const tabs = h('div', { class: 'chips wallet-tabs' });
  const qrBox = h('div', { class: 'wallet-qr' });
  const codeEl = h('bdo', { dir: 'ltr', class: 'wallet-code' });
  const codeWrap = h('div', { class: 'wallet-manual', hidden: true }, h('span', { class: 'muted small' }, 'أو يكتب الزبون الكود في لوحة الاتصال:'), codeEl);
  const target = h('div', { class: 'wallet-target muted' });
  const steps = h('ol', { class: 'wallet-steps' });
  const saveBtn = button('سجّل الدفعة', { block: true, size: 'lg', icon: 'check', onclick: record });
  let make = null;
  let alive = true;

  function paintTabs() {
    tabs.hidden = wallets.length < 2;
    fill(tabs, ...wallets.map((w) => h('button', {
      class: `chip ${wallet === w ? 'on' : ''}`, type: 'button',
      onclick: () => { wallet = w; try { localStorage.setItem(LAST, w.id); } catch { /* */ } paintTabs(); paint(); },
    }, w.name)));
  }

  function paint() {
    const a = walletAmount(amt.value);
    const code = a ? walletCode(wallet, a.cents) : null;
    fill(target, `إلى محفظة ${wallet.name} `, h('bdo', { dir: 'ltr', class: 'num' }, wallet.number));
    // محفظة بلا كود اتصال (مالتشات): الزبون يحوّل من تطبيقها إلى الرقم الظاهر
    if (!wallet.prefix) {
      saveBtn.disabled = !a;
      customerDisplay.show(a ? { kind: 'qr', svg: null, amount: a.cents, wallet: wallet.name, number: wallet.number } : { kind: 'idle' });
      codeWrap.hidden = true;
      delete qrBox.dataset.uri;
      qrBox.classList.add('empty', 'wallet-app');
      fill(qrBox, icon('wallet', 40),
        h('span', { class: 'muted small' }, `حوّل من تطبيق ${wallet.name} إلى الرقم`),
        h('bdo', { dir: 'ltr', class: 'wallet-number' }, wallet.number),
        a ? h('span', { class: 'wallet-amount' }, 'المبلغ ', h('bdo', { dir: 'ltr' }, a.text)) : h('span', { class: 'muted small' }, 'اكتب المبلغ'),
        button('انسخ الرقم', { kind: 'outline', icon: 'clipboard', onclick: () => copy(wallet.number) }));
      fill(steps, h('li', null, `افتح تطبيق ${wallet.name}`), h('li', null, 'حوّل إلى الرقم أعلاه'), h('li', null, 'اكتب المبلغ وأكّد'));
      return;
    }
    qrBox.classList.remove('wallet-app');
    fill(steps, h('li', null, 'امسح الرمز بكاميرا جوالك'), h('li', null, 'اضغط «اتصال»'), h('li', null, 'أكّد برقمك السري'));
    saveBtn.disabled = !code;
    codeWrap.hidden = !code;
    if (!code) {
      customerDisplay.show({ kind: 'idle' });
      delete qrBox.dataset.uri;
      // لا رمز بلا مبلغ: رمز بمبلغ صفر أو فارغ يحوّل لا شيء أو يُرفض
      qrBox.classList.add('empty');
      fill(qrBox, icon('wallet', 44), h('span', null, amt.value.trim() ? 'المبلغ غير صحيح' : 'اكتب المبلغ ليظهر الرمز'));
      return;
    }
    codeEl.textContent = code;
    qrBox.dataset.uri = telUri(code);
    if (!make) { qrBox.classList.add('empty'); fill(qrBox, h('span', null, 'لحظة…')); return; }
    qrBox.classList.remove('empty');
    qrBox.innerHTML = qrSvg(make, telUri(code));
    customerDisplay.show({ kind: 'qr', svg: qrBox.innerHTML, amount: a.cents, wallet: wallet.name, number: wallet.number });
  }

  let notice = null; // إشعار الزبون إن فُحص
  const nBar = noticeBar({ get: () => notice, set: (n) => { notice = n; }, amount: () => { const a = walletAmount(amt.value); return a ? parseMoney(a.text, base) : null; }, label: 'افحص إشعار الزبون' });
  let busy = false;
  async function record() {
    if (busy) return;
    const a = walletAmount(amt.value);
    const v = a ? parseMoney(a.text, base) : null;
    if (!v) { feedback.error(); toast('اكتب المبلغ', { kind: 'error' }); amt.focus(); return; }
    if (!notice && noticeRequired()) {
      openNotice({ amount: v, saveLabel: 'اعتمد وسجّل الدفعة', onSave: (n) => { notice = n; record(); }, onSkip: () => { notice = {}; record(); } });
      return;
    }
    busy = true;
    try {
      await app.wallet.receive({ wallet, amount: v, customerId: customer?.id || null, notice });
      feedback.ok();
      if (customer) {
        app.sms.notify('payment', customer, v);
        const left = Math.max(0, await app.customers.balance(customer.id));
        toast(`استُلمت ${formatMoney(v, base)} بـ${wallet.name} — الباقي عليه ${formatMoney(left, base)}`, { kind: 'ok', ms: 3500 });
        history.back();
        return;
      }
      toast(`سُجّل استلام ${formatMoney(v, base)} بـ${wallet.name}`, { kind: 'ok', ms: 3500 });
      amt.value = '';
      notice = null; nBar.repaint();
      paint();
    } catch (err) {
      feedback.error();
      toast(err.errors?.amount || 'تعذّر الحفظ', { kind: 'error' });
    } finally { busy = false; }
  }

  amt.addEventListener('input', paint);
  el.append(
    header('استلام بالمحفظة', { back: true, sub: customer ? `دفعة من ${customer.name}` : null, actions: [iconButton('sliders', 'أرقام المحافظ', () => navigate('/settings/wallets'))] }),
    h('div', { class: 'page wallet-page' },
      field('المبلغ', amt),
      tabs,
      h('div', { class: 'wallet-card' }, qrBox, target, codeWrap),
      steps,
      h('p', { class: 'muted small' }, customer ? `بعد أن يصلك إشعار المحفظة بوصول المبلغ اضغط «سجّل الدفعة» فتُخصم من حساب ${customer.name}.` : 'بعد أن يصلك إشعار المحفظة بوصول المبلغ اضغط «سجّل الدفعة».'),
      nBar,
      h('div', { class: 'sticky-save' }, saveBtn),
    ),
  );
  paintTabs();
  paint();
  loadQr().then((m) => { make = m; if (alive) paint(); }).catch(() => { if (alive) { qrBox.classList.add('empty'); fill(qrBox, h('span', null, 'تعذّر رسم الرمز — ليكتب الزبون الكود أدناه')); } });
  if (!amt.value) setTimeout(() => amt.focus(), 120);
  return () => { alive = false; customerDisplay.show({ kind: 'idle' }); };
}

/**
 * الإعدادات ← أرقام المحافظ: خانات اختيارية للمحافظ الجاهزة (تُقبل أي صيغة وتُوحَّد إلى 05XXXXXXXX)،
 * ومحافظ أخرى بكود يكتبه صاحب المحل (أول الكود قبل الرقم: *123*1*).
 */
// الكود مثالًا بأرقام فقط (كلمات عربية داخله تنقلب مواضعها في السطر): رقمك 05XXXXXXXX والمبلغ 20
const codeHint = (text, code) => ['اختياري — ', text, ' ', h('bdo', { dir: 'ltr', class: 'ltr-code' }, code), ' (لمبلغ 20)'];
const HINTS = {
  jawwal: codeHint('محفظة شخصية، الزبون يحوّل بالكود', '*268*1*05XXXXXXXX*20#'),
  jawwalMerchant: codeHint('حساب تاجر، الزبون «يدفع لتاجر» بالكود', '*268*2*05XXXXXXXX*20#'),
  palpay: codeHint('الزبون يحوّل بالكود', '*370*1*1*05XXXXXXXX*20#'),
  malchat: 'اختياري — بلا رمز: تعرض الشاشة الرقم والمبلغ ويحوّل الزبون من تطبيق مالتشات',
};

export function renderWalletSettings(el) {
  const saved = app.shop?.settings?.wallets || {};
  const inputs = {};
  const errs = {};
  for (const w of Object.values(WALLETS)) {
    inputs[w.id] = input({ value: saved[w.id] || '', type: 'tel', inputmode: 'tel', dir: 'ltr', maxlength: 24, placeholder: '05XXXXXXXX' });
    errs[w.id] = h('span', { class: 'field-error', role: 'alert', hidden: true });
  }
  // محافظ بكود يكتبه صاحب المحل
  let custom = (Array.isArray(saved.custom) ? saved.custom : []).map(cleanCustomWallet).filter(Boolean);
  const customBox = h('div');
  function paintCustom() {
    fill(customBox,
      custom.length ? h('div', { class: 'list' }, ...custom.map((w, i) => h('div', { class: 'row' },
        h('span', { class: 'row-ic' }, icon('wallet', 20)),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, w.name),
          h('bdo', { dir: 'ltr', class: 'row-sub num' }, `${w.prefix}${w.number}*…#`)),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': `حذف ${w.name}`, onclick: () => { custom.splice(i, 1); paintCustom(); } }, icon('x', 18))))) : null,
      custom.length < MAX_CUSTOM_WALLETS ? button('أضف محفظة بكودها', { kind: 'outline', icon: 'plus', block: true, onclick: addCustom }) : null);
  }
  function addCustom() {
    const name = input({ maxlength: 30, placeholder: 'مثال: محفظة البنك' });
    const prefix = input({ dir: 'ltr', inputmode: 'tel', maxlength: 20, placeholder: '*123*1*' });
    const number = input({ type: 'tel', inputmode: 'tel', dir: 'ltr', maxlength: 24, placeholder: '05XXXXXXXX' });
    const preview = h('bdo', { dir: 'ltr', class: 'wallet-code' });
    const paintPreview = () => {
      const p = cleanPrefix(prefix.value), n = customWalletNumber(number.value);
      preview.textContent = p && n ? `${p}${n}*10#` : '';
    };
    prefix.addEventListener('input', paintPreview); number.addEventListener('input', paintPreview);
    openSheet((close) => h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        if (!name.value.trim()) { feedback.error(); toast('اكتب اسم المحفظة', { kind: 'error' }); name.focus(); return; }
        if (!cleanPrefix(prefix.value)) { feedback.error(); toast('اكتب أول الكود قبل الرقم، مثل *123*1*', { kind: 'error', ms: 4000 }); prefix.focus(); return; }
        if (!customWalletNumber(number.value)) { feedback.error(); toast('رقم المحفظة غير صحيح', { kind: 'error' }); number.focus(); return; }
        const used = new Set(custom.map((w) => w.id));
        let k = 1; while (used.has(`custom${k}`)) k += 1;
        custom.push(cleanCustomWallet({ id: `custom${k}`, name: name.value, prefix: prefix.value, number: number.value }));
        close();
        paintCustom();
      },
    },
    field('اسم المحفظة', name),
    field('أول الكود (قبل الرقم)', prefix, 'كما تكتبه في لوحة الاتصال قبل رقم المستلم، مثل *123*1*'),
    field('رقم المحفظة أو التاجر', number),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الكود لمبلغ 10:'), preview),
    button('أضف', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'محفظة بكودها' });
    setTimeout(() => name.focus(), 150);
  }
  async function save(e) {
    e.preventDefault();
    const next = {};
    let bad = null;
    for (const w of Object.values(WALLETS)) {
      const raw = inputs[w.id].value.trim();
      const n = raw ? normalizeWalletNumber(raw) : null;
      const wrong = !!raw && !n;
      errs[w.id].hidden = !wrong;
      errs[w.id].textContent = wrong ? `رقم محفظة ${w.name} غير صحيح — اكتبه مثل 0599123456 (10 أرقام تبدأ بـ 05)` : '';
      if (wrong && !bad) bad = w.id;
      next[w.id] = n;
    }
    if (bad) { feedback.error(); toast(errs[bad].textContent, { kind: 'error', ms: 4000 }); inputs[bad].focus(); return; }
    next.custom = custom;
    await app.updateShopSettings({ wallets: next });
    feedback.ok();
    toast('حُفظت أرقام المحافظ', { kind: 'ok' });
    history.back();
  }
  el.append(
    header('الاستلام بالمحفظة (QR)', { back: true }),
    h('form', { class: 'page', onsubmit: save },
      h('p', { class: 'muted' }, 'اكتب رقم المحفظة التي يستلم عليها المحل. يعرض التطبيق رمز QR يمسحه الزبون بكاميرا جواله، فيُفتح عنده كود التحويل جاهزًا بالمبلغ. اترك الخانة فارغة إن لم تكن عندك هذه المحفظة.'),
      ...Object.values(WALLETS).map((w) => h('div', null, field(`رقم محفظة ${w.name}`, inputs[w.id], HINTS[w.id] || 'اختياري'), errs[w.id])),
      section('محفظة أخرى بكودها', h('p', { class: 'muted small' }, 'محفظة غير موجودة أعلاه؟ اكتب اسمها وأول كود التحويل فيها، فيظهر رمزها QR كالمحافظ الجاهزة.'), customBox),
      button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' }),
    ),
  );
  paintCustom();
}
