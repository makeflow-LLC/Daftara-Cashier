// «حسابي»: حماية بيانات المحل برقم الهاتف وكلمة سر، والدخول بهما من جهاز جديد، و«نسيت كلمة السر».
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, field, input, button } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { PRIVACY_URL, TERMS_URL } from '../../core/account.js';
import { displayPhone, otpCode, resetRequestMessage, MIN_PASSWORD, passwordReminderDue, REMIND_EVERY_HOURS } from '../../domain/account.js';
import { openLink } from '../customers/customers.js';
import { SUPPORT_PHONE } from '../help/feedback.js';
import { saveBackup } from '../tools/tools.js';

const phoneInput = (value = '') => input({ type: 'tel', inputmode: 'tel', dir: 'ltr', placeholder: '059xxxxxxx', maxlength: 20, autocomplete: 'tel', value });
const passInput = (ph = `${MIN_PASSWORD} أحرف أو أرقام على الأقل`, auto = 'current-password') => input({ type: 'password', dir: 'ltr', placeholder: ph, autocomplete: auto, maxlength: 64 });

/** زر يعرض «جارٍ…» أثناء العمل ويمنع الضغط المكرر. */
async function busy(btn, fn) {
  if (btn.disabled) return;
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'لحظة…';
  try { await fn(); } catch (e) { feedback.error(); toast(e.message || 'حدث خطأ', { kind: 'error', ms: 5000 }); } finally { btn.disabled = false; btn.textContent = old; }
}

// ---------- رمز SMS ----------
const codeInput = () => input({ class: 'input acc-code', inputmode: 'numeric', dir: 'ltr', placeholder: '000000', maxlength: 12, autocomplete: 'one-time-code' });

/** «أعد الإرسال» مع عدّ تنازلي: الخادم لا يرسل أكثر من رمز في الدقيقة. */
function resendButton(wait, send) {
  const btn = button('', { kind: 'text', block: true, onclick: () => busy(btn, async () => { const r = await send(); toast('أرسلنا رمزًا جديدًا ✓', { kind: 'ok' }); start(r.wait); }).then(tick) });
  let until = 0;
  let timer = null;
  function tick() {
    const left = Math.ceil((until - Date.now()) / 1000);
    btn.disabled = left > 0;
    btn.textContent = left > 0 ? `أعد الإرسال بعد ${left} ثانية` : 'لم يصل الرمز؟ أعد الإرسال';
    if (left <= 0 && timer) { clearInterval(timer); timer = null; }
  }
  function start(sec) {
    until = Date.now() + (sec || 60) * 1000;
    if (timer) clearInterval(timer);
    timer = setInterval(() => { if (btn.isConnected || until - Date.now() > 58000) tick(); else { clearInterval(timer); timer = null; } }, 1000);
    tick();
  }
  start(wait);
  return btn;
}

/** تأكيد رقم الحساب: يرسل الرمز ثم يطلبه. onDone بعد التأكيد. */
export async function openVerify(onDone = () => {}) {
  const phone = await app.account.phone();
  const step = h('div');
  const change = (close) => button('الرقم غير صحيح؟ غيّره', { kind: 'text', block: true, onclick: () => { close(); navigate('/account?edit=1'); } });
  openSheet((close) => {
    const finish = () => { feedback.ok(); close(); toast('تأكد رقمك ✓', { kind: 'ok' }); onDone(); };
    const send = button('أرسل الرمز', { block: true, size: 'lg', icon: 'send', onclick: () => busy(send, async () => {
      const r = await app.account.sendCode();
      if (r.done) finish(); else codeStep(r.wait);
    }) });
    function codeStep(wait) {
      const code = codeInput();
      const ok = button('أكّد', { type: 'submit', block: true, size: 'lg', icon: 'check' });
      const form = h('form', { onsubmit: (e) => { e.preventDefault(); busy(ok, async () => { await app.account.confirmCode(code.value); finish(); }); } },
        h('p', { class: 'muted' }, 'أرسلنا رمزًا من 6 أرقام إلى ', h('b', { class: 'num', dir: 'ltr' }, displayPhone(phone)), '. يصلح 10 دقائق.'),
        field('الرمز', code), ok, resendButton(wait, () => app.account.sendCode()), change(close));
      code.addEventListener('input', () => { if (otpCode(code.value) && !ok.disabled) form.requestSubmit(); });
      fill(step, form);
      setTimeout(() => code.focus(), 100);
    }
    fill(step,
      h('p', { class: 'muted' }, 'نرسل رمزًا برسالة SMS إلى رقم حسابك. بعد التأكيد، إن نسيت كلمة السر تستعيدها برسالة وحدك.'),
      h('div', { class: 'acc-card acc-info' }, icon('phone', 26), h('div', null, h('strong', { class: 'num', dir: 'ltr' }, displayPhone(phone)))),
      send, change(close));
    return step;
  }, { title: 'أكّد رقم جوالك' });
}

// ---------- الصفحة: حماية البيانات ----------
// params.secure = 1: جاء من نافذة «أمّن حسابك» — المؤشر في أول خانة ناقصة ليكتب مباشرة.
export function renderAccount(el, params = {}) {
  const body = h('div');
  let focusOnce = params.secure === '1';
  let edited = false; // جاء ليغيّر الرقم (edit=1): بعد الحفظ أو الإلغاء نعرض الصفحة العادية
  el.append(header('حسابي', { back: true }), h('div', { class: 'page' }, body));

  async function paint(editing = params.edit === '1' && !edited) {
    if (!app.config.syncEnabled) {
      fill(body, h('div', { class: 'acc-card acc-warn' }, icon('alert', 28), h('div', null, h('strong', null, 'غير متاح في هذه النسخة'), h('span', null, 'هذه النسخة غير متصلة بالخادم.'))));
      return;
    }
    if (app.license.state.deleted) {
      fill(body, h('div', { class: 'acc-card acc-warn' }, icon('alert', 28), h('div', null, h('strong', null, 'حُذف حساب هذا المحل'),
        h('span', null, 'ما على هذا الجهاز للقراءة فقط. احفظ نسخة احتياطية إن أردت، ثم اخرج لتبدأ من جديد أو تدخل بحساب آخر.'))), logoutButton());
      return;
    }
    const phone = await app.account.phone();
    if (phone && !editing) {
      fill(body,
        h('div', { class: 'acc-card acc-ok' }, h('span', { class: 'acc-ic' }, icon('lock', 30)),
          h('div', null, h('strong', null, 'بياناتك محمية ✓'), h('span', null, 'برقم ', h('b', { class: 'num', dir: 'ltr' }, displayPhone(phone)), !app.account.unverified && await app.account.verified() ? ' (مؤكد)' : ''))),
        app.account.unverified ? h('div', { class: 'acc-card acc-warn' }, icon('alert', 28),
          h('div', null, h('strong', null, 'أكّد رقم جوالك'), h('span', null, 'برمز يصلك SMS. بعدها تستعيد كلمة السر وحدك إن نسيتها.'))) : null,
        app.account.unverified ? button('أكّد الرقم الآن', { block: true, size: 'lg', icon: 'check', onclick: () => openVerify(() => paint(false)) }) : null,
        h('div', { class: 'acc-help' },
          h('h2', { class: 'section-title' }, 'غيّرت جوالك أو تريد العمل من الحاسوب؟'),
          h('ol', null,
            h('li', null, 'ثبّت دفترة كاشير على الجهاز الجديد'),
            h('li', null, 'اضغط «عندي حساب — ادخل برقم الهاتف»'),
            h('li', null, 'اكتب رقمك وكلمة السر: يرجع محلك كاملًا'))),
        button('غيّر كلمة السر أو الرقم', { kind: 'outline', block: true, icon: 'edit', onclick: () => paint(true) }),
        logoutButton());
      return;
    }
    const ph = phoneInput(phone ? displayPhone(phone) : (app.shop?.phone || ''));
    const pw = passInput('كلمة سر جديدة', 'new-password');
    const pw2 = passInput('أعد كتابتها', 'new-password');
    const save = button(phone ? 'احفظ' : 'احمِ بياناتي', { type: 'submit', block: true, size: 'lg', icon: 'lock' });
    fill(body,
      phone ? null : h('div', { class: 'acc-card acc-info' }, h('span', { class: 'acc-ic' }, icon('cloudUp', 30)),
        h('div', null, h('strong', null, 'احمِ بياناتك برقم هاتفك'), h('span', null, 'إن ضاع الجوال أو تعطّل، تدخل برقمك على جوال جديد فيرجع محلك كاملًا. وتستطيع العمل من الحاسوب أيضًا.'))),
      h('form', {
        class: 'acc-form',
        onsubmit: (e) => {
          e.preventDefault();
          busy(save, async () => {
            await app.account.protect(ph.value, pw.value, pw2.value);
            feedback.ok();
            toast('بياناتك محمية الآن ✓ احفظ كلمة السر في مكان آمن', { kind: 'ok', ms: 3000 });
            edited = true;
            await paint(false);
            if (app.account.unverified) openVerify(() => paint(false));
          });
        },
      },
        field('رقم جوالك', ph),
        field('كلمة السر', pw, 'لا تحتاجها يوميًا — فقط عند الدخول من جهاز جديد'),
        field('تأكيد كلمة السر', pw2),
        save,
        phone ? button('إلغاء', { kind: 'text', block: true, onclick: () => { edited = true; paint(false); } })
          : app.account.linked ? null : button('عندي حساب من قبل — ادخل به', { kind: 'text', block: true, onclick: () => openLogin(ph.value) })),
      // فرع بلا حساب خاص: يُرجع إليه من «محلاتي» في المحل الرئيسي
      !phone && app.account.linked ? h('p', { class: 'muted small' }, 'هذا المحل ضمن محلاتك، وتدخله من «محلاتي». ضع له رقمًا وكلمة سر فقط إن كان يديره شخص آخر: يدخله وحده ولا يرى باقي محلاتك.') : null,
      !phone && app.account.linked ? logoutButton() : null);
    if (focusOnce && !phone) {
      focusOnce = false;
      const target = ph.value.trim() ? pw : ph;
      setTimeout(() => { target.scrollIntoView({ block: 'center' }); target.focus(); }, 60);
    }
  }
  paint();
  app.account.refresh().then((p) => { if (p && !(params.edit === '1' && !edited)) paint(); });
}

// ---------- تسجيل الخروج من هذا الجهاز ----------
function logoutButton() {
  const btn = button('تسجيل الخروج من هذا الجهاز', { kind: 'text', block: true, onclick: () => busy(btn, openLogout) });
  btn.classList.add('acc-logout');
  return btn;
}

/** يرفع ما على الجهاز أولًا، ثم يسأل، ثم يمسح بيانات المحل من الجهاز (وتبقى على الخادم). */
async function openLogout() {
  const p = await app.account.prepareLogout();
  const risky = p.deleted || p.pending > 0;
  const go = button(risky ? 'اخرج واحذف ما على الجهاز' : 'اخرج', { block: true, size: 'lg', kind: risky ? 'danger' : 'primary', onclick: () => busy(go, async () => {
    // force فقط لما رآه صاحب المحل ووافق عليه
    await app.account.logout({ force: risky });
    await app.shops.left(); // بقي محل آخر على الجهاز؟ يُفتح هو
    location.hash = '#/';
    location.reload();
  }) });
  openSheet((close) => h('div', null,
    p.deleted ? h('div', { class: 'acc-card acc-warn' }, icon('alert', 26),
      h('div', null, h('strong', null, 'حُذف حساب هذا المحل من الخادم'), h('span', null, 'ما على هذا الجهاز هو النسخة الوحيدة. بعد الخروج لا يرجع إلا من نسخة احتياطية.')))
    : p.pending ? h('div', { class: 'acc-card acc-warn' }, icon('alert', 26),
      h('div', null, h('strong', null, `${p.pending} سجل لم يُرفع بعد`), h('span', null, 'إن خرجت الآن تضيع هذه السجلات. الأفضل أن تلغي وتكمل المزامنة أولًا.')))
    : h('div', { class: 'acc-card acc-ok' }, h('span', { class: 'acc-ic' }, icon('check', 26)),
      h('div', null, h('strong', null, 'كل بياناتك محفوظة على الخادم'), h('span', null, 'تُمسح من هذا الجهاز وحده، ولا تتأثر أجهزتك الأخرى.'))),
    p.deleted ? null : !p.phone ? h('p', { class: 'muted' }, 'للرجوع: من «محلاتي» في محلك الرئيسي، بلا رقم ولا كلمة سر.') : h('p', { class: 'muted' }, 'للرجوع: ادخل بالرقم ', h('b', { class: 'num', dir: 'ltr' }, displayPhone(p.phone)), ' وكلمة السر. تأكد أنك تذكرها.'),
    !p.deleted && app.license.state.status === 'blocked' ? h('p', { class: 'muted' }, 'حسابك مجمّد الآن: إن خرجت لا تستطيع الدخول إليه حتى يُفكّ التجميد.') : null,
    risky ? button('احفظ نسخة احتياطية أولًا', { kind: 'outline', block: true, onclick: () => saveBackup() }) : null,
    go,
    button('إلغاء', { kind: 'text', block: true, onclick: () => close() })), { title: 'تسجيل الخروج' });
}

// ---------- الدخول بحساب موجود: من شاشة الإعداد الأول، ومن «أنشئ حسابك»، ومن «حسابي» ----------
// على جهاز فيه محل (جرّب التطبيق هنا قبل أن يدخل): نقول له بوضوح أن بيانات هذا الجهاز تُستبدل ببيانات حسابه.
export async function openLogin(prefill = '') {
  const local = await app.account.localShop();
  // محل هذا الجهاز له حساب معروف: الدخول به يعيد الجلسة ولا يمسح شيئًا، ورقم آخر وحده يستبدل المحل
  const mine = local ? await app.account.phone() : null;
  const ph = phoneInput(prefill || mine || '');
  const pw = passInput('كلمة السر');
  const go = button(local && !mine ? 'ادخل واستبدل بيانات هذا الجهاز' : 'ادخل', { type: 'submit', block: true, size: 'lg', icon: 'check' });
  openSheet((close) => h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      busy(go, async () => {
        go.textContent = 'ننزّل بيانات محلك…';
        const r = await app.account.login(ph.value, pw.value);
        feedback.ok();
        toast(`أهلًا من جديد — «${r.name}» ✓`, { kind: 'ok' });
        close();
        location.hash = '#/';
        location.reload();
      });
    },
  },
    h('p', { class: 'muted' }, 'اكتب الرقم وكلمة السر اللذين حميت بهما محلك. يلزم إنترنت لهذه الخطوة.'),
    mine ? h('p', { class: 'muted' }, 'هذا حساب المحل الذي على الجهاز: يبقى كل ما عليه، ويُرفع ما لم يُرفع بعد. الدخول برقم حساب آخر يستبدله بمحل ذلك الحساب.')
    : local ? h('div', { class: 'acc-card acc-warn' }, icon('alert', 26),
      h('div', null, h('strong', null, 'ينزل محلك مكان ما على هذا الجهاز'),
        h('span', null, local.products || local.sales
          ? `على هذا الجهاز الآن «${local.name}» وفيه ${local.products} صنف و${local.sales} فاتورة بيع. بعد الدخول يُحذف من هذا الجهاز ويظهر محل حسابك بكل بياناته.`
          : 'المحل التجريبي الذي على هذا الجهاز يُستبدل بمحل حسابك بكل بياناته.'))) : null,
    field('رقم الجوال', ph),
    field('كلمة السر', pw),
    go,
    h('button', { class: 'btn btn-text btn-block', type: 'button', onclick: () => { close(); openForgot(ph.value); } }, 'نسيت كلمة السر؟'),
  ), { title: 'عندي حساب' });
  setTimeout(() => (ph.value ? pw : ph).focus(), 200);
}

// ---------- نسيت كلمة السر ----------
export function openForgot(prefill = '') {
  const ph = phoneInput(prefill);
  const step = h('div');
  let changed = null; // كلمة السر الجديدة بعد أن قبلها الخادم
  const next = button('التالي', { type: 'submit', block: true, size: 'lg' });
  openSheet((close) => {
    // رقم مؤكد: رمز SMS وكلمة سر جديدة، بلا انتظار أحد
    function stepSms(phone, wait) {
      const code = codeInput();
      const pw = passInput('كلمة سر جديدة', 'new-password');
      const pw2 = passInput('أعد كتابتها', 'new-password');
      const save = button('غيّر كلمة السر وادخل', { type: 'submit', block: true, size: 'lg', icon: 'check' });
      const wa = button('لا يصلني الرمز — ساعدوني على واتساب', { kind: 'text', block: true, onclick: () => busy(wa, async () => { const r = await app.account.resetRequest(phone); stepCode(r.phone, r.request); }) });
      fill(step, h('form', {
        onsubmit: (e) => {
          e.preventDefault();
          busy(save, async () => {
            // الرمز يُستعمل مرة واحدة: إن انقطع الإنترنت بعد التغيير لا نطلبه من جديد
            if (!changed) await app.account.resetConfirm(phone, code.value, pw.value, pw2.value);
            changed = pw.value;
            save.textContent = 'ننزّل بيانات محلك…';
            await app.account.login(phone, changed);
            feedback.ok();
            close();
            location.hash = '#/';
            location.reload();
          });
        },
      },
        h('p', { class: 'muted' }, 'أرسلنا رمزًا من 6 أرقام إلى ', h('b', { class: 'num', dir: 'ltr' }, displayPhone(phone)), '. يصلح 10 دقائق.'),
        field('الرمز', code),
        field('كلمة السر الجديدة', pw),
        field('تأكيد كلمة السر', pw2),
        save, resendButton(wait, () => app.account.resetSend(phone).then((r) => { if (r.manual) throw new Error('تعذّر إرسال رمز آخر الآن. اطلب المساعدة على واتساب'); return r; })), wa));
      setTimeout(() => code.focus(), 100);
    }
    function stepCode(phone, request) {
      const code = input({ dir: 'ltr', placeholder: 'DCR-…', autocapitalize: 'off', spellcheck: 'false' });
      const pw = passInput('كلمة سر جديدة', 'new-password');
      const pw2 = passInput('أعد كتابتها', 'new-password');
      const save = button('غيّر كلمة السر وادخل', { type: 'submit', block: true, size: 'lg', icon: 'check' });
      fill(step, h('form', {
        onsubmit: (e) => {
          e.preventDefault();
          busy(save, async () => {
            await app.account.reset(phone, code.value, pw.value, pw2.value);
            save.textContent = 'ننزّل بيانات محلك…';
            await app.account.login(phone, pw.value);
            feedback.ok();
            close();
            location.hash = '#/';
            location.reload();
          });
        },
      },
        h('div', { class: 'lic-steps' },
          h('div', null, h('b', { class: 'num' }, '1'), 'أرسل لنا الطلب على واتساب'),
          h('div', null, h('b', { class: 'num' }, '2'), 'نتأكد أنك صاحب المحل ونرسل لك كودًا'),
          h('div', null, h('b', { class: 'num' }, '3'), 'الصق الكود واختر كلمة سر جديدة')),
        h('button', { class: 'btn btn-wa btn-block btn-lg', type: 'button', onclick: () => openLink(`https://wa.me/${SUPPORT_PHONE}?text=${encodeURIComponent(resetRequestMessage({ phone, request }))}`) },
          icon('chat', 22), h('span', null, 'أرسل الطلب عبر واتساب')),
        field('الكود الذي وصلك', code),
        field('كلمة السر الجديدة', pw),
        field('تأكيد كلمة السر', pw2),
        save));
    }
    fill(step, h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        busy(next, async () => {
          const s = await app.account.resetSend(ph.value);
          if (!s.manual) { stepSms(s.phone, s.wait); return; }
          const r = await app.account.resetRequest(ph.value);
          stepCode(r.phone, r.request);
        });
      },
    }, h('p', { class: 'muted' }, 'اكتب الرقم الذي حميت به محلك.'), field('رقم الجوال', ph), next));
    return step;
  }, { title: 'نسيت كلمة السر' });
  setTimeout(() => ph.focus(), 200);
}

let lastFail = null; // آخر فشل (offline | server): يبقى خيار المتابعة ظاهرًا إن أُعيد رسم الشاشة

// ---------- الحساب إلزامي: شاشة كاملة تظهر لكل محل بلا حساب (بعد الإعداد الأول، أو بعد التحديث) ----------
export function renderAccountRequired(el) {
  if (!app.account.required) { navigate('/', { replace: true }); return; }
  const ph = phoneInput(app.shop?.phone || '');
  const pw = passInput('كلمة سر جديدة', 'new-password');
  const pw2 = passInput('أعد كتابتها', 'new-password');
  const save = button('أنشئ حسابي', { type: 'submit', block: true, size: 'lg', icon: 'lock' });
  const offlineBox = h('div');
  const enter = (msg) => { navigate('/', { replace: true }); toast(msg, { kind: 'ok', ms: 4500 }); };
  // بلا إنترنت لا يتوقف البيع: يتابع هذه المرة، ونطلب الحساب عند الفتح القادم
  // (وكذلك إن تعذّر الخادم: لا نحبس صاحب المحل خارج تطبيقه)
  const showOffline = (server = false) => fill(offlineBox, h('div', { class: 'acc-card acc-warn' }, icon('cloudOff', 26),
    h('div', null, h('strong', null, server ? 'تعذّر إنشاء الحساب الآن' : 'لا يوجد إنترنت الآن'), h('span', null, server ? 'تابع عملك، وسنطلبه منك عند الفتح القادم. إن تكرر، راسلنا من «أرسل ملاحظة».' : 'إنشاء الحساب يحتاج إنترنت. تابع عملك، وسنطلبه منك عند الفتح القادم.'))),
  h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => { app.account.skipForNow(); enter('تابع عملك — أنشئ حسابك عند الفتح القادم'); } }, server ? 'تابع الآن' : 'تابع بلا إنترنت الآن'));

  // الرقم له حساب من قبل (صاحب المحل يعمل على جهاز آخر): لا ننشئ حسابًا ثانيًا، ندخله بحسابه
  const takenBox = h('div');
  const showTaken = () => fill(takenBox, h('div', { class: 'acc-card acc-info' }, icon('user', 26),
    h('div', null, h('strong', null, 'هذا الرقم له حساب من قبل'), h('span', null, 'إن كان حسابك، ادخل به فينزل محلك كاملًا على هذا الجهاز.'))),
  h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => openLogin(ph.value) }, icon('check', 22), h('span', null, 'ادخل بهذا الرقم')));

  el.append(h('div', { class: 'setup' },
    h('div', { class: 'setup-hero acc-hero' }, h('span', { class: 'acc-ic' }, icon('lock', 30)),
      h('h1', null, 'أنشئ حسابك'),
      h('p', null, 'جرّبت دفترة كاشير — الآن احفظ عملك. رقم جوالك وكلمة سر: بهما تحفظ بيانات محلك، وترجع كاملة إن ضاع الجوال أو غيّرته، وتعمل من الحاسوب أيضًا.')),
    h('form', {
      class: 'setup-body',
      onsubmit: (e) => {
        e.preventDefault();
        busy(save, async () => {
          fill(takenBox);
          try { await app.account.protect(ph.value, pw.value, pw2.value); } catch (err) {
            if (err.kind === 'offline' || err.kind === 'server') { lastFail = err.kind; showOffline(err.kind === 'server'); el.scrollTop = 0; window.scrollTo(0, 0); }
            if (err.kind === 'taken') { showTaken(); el.scrollTop = 0; window.scrollTo(0, 0); }
            throw err;
          }
          feedback.ok();
          enter('حسابك جاهز ✓ احفظ كلمة السر في مكان آمن');
          if (app.account.unverified) openVerify();
        });
      },
    },
      offlineBox, // في الأعلى: ظاهر دائمًا حتى على الشاشات الصغيرة
      takenBox,
      field('رقم جوالك', ph),
      field('كلمة السر', pw, `${MIN_PASSWORD} أحرف أو أرقام على الأقل — تحتاجها فقط عند الدخول من جهاز جديد`),
      field('تأكيد كلمة السر', pw2),
      save,
      // من له حساب (يعمل على جوال آخر أو على الحاسوب) لا ينشئ حسابًا جديدًا: يدخل بحسابه
      h('div', { class: 'acc-or' }, h('span', null, 'أو')),
      h('button', { class: 'btn btn-outline btn-block btn-lg', type: 'button', onclick: () => openLogin(ph.value) }, icon('user', 22), h('span', null, 'عندي حساب — ادخل برقم الهاتف')),
      h('button', { class: 'btn btn-text btn-block', type: 'button', onclick: () => openLink(`https://wa.me/${SUPPORT_PHONE}?text=${encodeURIComponent('مرحبًا، أحتاج مساعدة في حساب دفترة كاشير')}`) }, icon('chat', 20), h('span', null, 'تحتاج مساعدة؟ راسلنا على واتساب')),
      h('p', { class: 'muted small acc-legal' }, 'بإنشاء الحساب توافق على ',
        h('a', { href: TERMS_URL, target: '_blank', rel: 'noopener' }, 'شروط الاستخدام'), ' و',
        h('a', { href: PRIVACY_URL, target: '_blank', rel: 'noopener' }, 'سياسة الخصوصية'), '.'))));
  if (navigator.onLine === false) showOffline();
  else if (lastFail) showOffline(lastFail === 'server');
  // جهاز ثانٍ لمحل له حساب أصلًا: الخادم يعرف الرقم، فلا نطلب شيئًا
  app.account.refresh().then((p) => { if (p) enter('حسابك مفعّل ✓'); });
}

/** تذكير لطيف مرة واحدة بعد أول فواتير (مع «لاحقًا»): يُعرض في الرئيسية حين يكون صاحب المحل مرتاحًا. */
export async function maybeNudgeAccount() {
  if (!app.can('settings')) return;
  if (!app.account.missing) { await maybeRemindVerify(); return; }
  const stage = await app.account.check();
  if (stage === 'required') return; // شاشة «أنشئ حسابك» تتولّى الأمر
  if (await maybeRemindPassword()) return;
  if (stage !== 'nudge') return;
  if (await app.meta.get('account:nudged')) return;
  await app.meta.set('account:nudged', true);
  openSheet((close) => h('div', { class: 'done' },
    h('span', { class: 'acc-ic' }, icon('cloudUp', 34)),
    h('h2', null, 'محلك بدأ يشتغل'),
    h('p', null, 'سجّلت أول فواتيرك. احمِ تعبك برقم جوالك وكلمة سر: إن ضاع الجوال أو تعطّل يرجع محلك كاملًا، وتشتغل من الحاسوب أيضًا.'),
    button('احمِ بياناتي الآن', { block: true, size: 'lg', icon: 'lock', onclick: () => { close(); navigate('/account'); } }),
    button('لاحقًا', { kind: 'text', block: true, onclick: () => close() })));
}

/**
 * «أمّن حسابك بكلمة سر»: محل مضى على فتحه 5 أيام وما زال بلا كلمة سر. تظهر في الرئيسية مرة في اليوم
 * حتى يحمي حسابه، و«أمّن حسابي الآن» تفتح «حسابي» والمؤشر في خانة كلمة السر. يرجع true إن ظهرت.
 */
export async function maybeRemindPassword() {
  const lastShown = await app.meta.get('account:reminded');
  if (!passwordReminderDue({ createdAt: app.shop?.created_at || null, lastShown })) return false;
  if (await app.account.phone()) return false;
  await app.meta.set('account:reminded', new Date().toISOString());
  await app.meta.set('account:nudged', true); // لا نافذتان في يوم واحد
  openSheet((close) => h('div', { class: 'done' },
    h('span', { class: 'done-ic' }, icon('lock', 38)),
    h('h2', null, 'أمّن حسابك بكلمة سر'),
    h('p', null, 'فتحت حساب محلك منذ أيام ولم تضع له كلمة سر بعد. ضع رقم جوالك وكلمة سر الآن: إن ضاع الجوال أو تعطّل يرجع محلك كاملًا بأصنافه وفواتيره وديونه، ولا يدخله أحد غيرك.'),
    button('أمّن حسابي الآن', { block: true, size: 'lg', icon: 'lock', onclick: () => { close(); navigate('/account?secure=1'); } }),
    button('ذكّرني غدًا', { kind: 'text', block: true, onclick: () => close() })));
  return true;
}

/** «أكّد رقم جوالك»: لمن حمى محله برقم لم يؤكده. نافذة مرة في اليوم في الرئيسية، واللافتة تبقى حتى يؤكده. */
let verifyAsked = false; // «ذكّرني غدًا» لا تعود مع كل رجوع إلى الرئيسية ولو كانت ساعة الجهاز غير مضبوطة
async function maybeRemindVerify() {
  if (verifyAsked || !app.api || !app.ctx.shopId || app.license.state.status === 'blocked') return;
  await refreshOnce();
  if (verifyAsked || !app.account.unverified || (location.hash.replace(/^#/, '') || '/') !== '/') return;
  const last = Date.parse(await app.meta.get('account:verify-reminded') || '');
  if (Math.abs(Date.now() - last) < REMIND_EVERY_HOURS * 3600000) return;
  verifyAsked = true;
  await app.meta.set('account:verify-reminded', new Date().toISOString());
  const phone = await app.account.phone();
  openSheet((close) => h('div', { class: 'done' },
    h('span', { class: 'done-ic' }, icon('phone', 38)),
    h('h2', null, 'أكّد رقم جوالك'),
    h('p', null, 'حسابك محمي بالرقم ', h('b', { class: 'num', dir: 'ltr' }, displayPhone(phone)), '. أكّده برمز يصلك SMS: إن نسيت كلمة السر تستعيدها وحدك في دقيقة.'),
    button('أكّد الآن', { block: true, size: 'lg', icon: 'check', onclick: () => { close(); openVerify(() => navigate('/', { replace: true })); } }),
    button('ذكّرني غدًا', { kind: 'text', block: true, onclick: () => close() })));
}
let refreshing = null;
/** يسأل الخادم عن الحساب مرة واحدة كل فتح للتطبيق (لا مع كل رجوع إلى الرئيسية). */
function refreshOnce() { return (refreshing = refreshing || app.account.refresh()); }

/** لافتة صغيرة للرئيسية: تظهر بعد فترة التجول الأولى، حتى يحمي صاحب المحل بياناته. */
export function accountBanner() {
  const box = h('div');
  if (!app.config.syncEnabled) return box;
  const askVerify = () => {
    if (!app.account.unverified || !app.can('settings') || app.license.state.status === 'blocked') return;
    fill(box, h('button', { class: 'lic-banner lic-info', type: 'button', onclick: () => openVerify(() => fill(box)) },
      icon('phone', 26),
      h('span', { class: 'row-main' }, h('strong', null, 'أكّد رقم جوالك'), h('span', null, 'برمز SMS، لتستعيد كلمة السر إن نسيتها')),
      h('span', { class: 'lic-cta' }, 'أكّد')));
  };
  Promise.all([app.account.phone(), app.account.check()]).then(([p, stage]) => {
    if (p) { if (app.ctx.shopId) refreshOnce().then(askVerify); return; }
    if (stage === 'explore') return;
    fill(box, h('button', { class: 'lic-banner lic-info', type: 'button', onclick: () => { location.hash = '#/account'; } },
      icon('lock', 26),
      h('span', { class: 'row-main' }, h('strong', null, 'احمِ بياناتك برقم هاتفك'), h('span', null, 'حتى لا تضيع إن ضاع الجوال')),
      h('span', { class: 'lic-cta' }, 'احمِ')));
  });
  return box;
}
