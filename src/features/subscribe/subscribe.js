// «الاشتراك»: حالة الترخيص، السعران، وطريقة التفعيل.
//   نسخة direct: خياران ظاهران يختار بينهما صاحب المحل: «تفعيل مباشر» (ادفع بجوال باي فيتفعّل في
//                الحال، core/pay.js) أو «عبر الدعم الفني» (يطلب على واتساب، والرسالة تحمل رقم الجهاز، ثم
//                يلصق كود التفعيل الذي يصله). رقم الجهاز وخانة الكود يظهران مع الخيار الثاني وحده.
//   نسخة play:   اشترك من Google Play بضغطة.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { subscribeMessage, PLAN_LABEL, PLAN_PRICE, aiUpgradePrice } from '../../domain/license.js';
import { walletNumber, digits, payMessage } from '../../core/pay.js';
import { openLink } from '../customers/customers.js';
import { SUPPORT_PHONE } from '../help/feedback.js';

const dateText = (t) => new Date(t).toLocaleDateString('en-GB');

/** نص الحالة (نقي، للاختبار وللافتة الرئيسية). */
export function statusText(s) {
  if (s.deleted) return { tone: 'bad', title: 'حُذف حساب هذا المحل', sub: 'ما على هذا الجهاز للقراءة فقط. اخرج من «حسابي» لتبدأ من جديد' };
  if (s.status === 'blocked') return { tone: 'bad', title: 'هذا الحساب مجمّد', sub: 'للقراءة فقط — تواصل مع MakeFlow لإعادة التفعيل' };
  if (s.status === 'expired') return { tone: 'bad', title: 'انتهت المدة — قراءة فقط', sub: 'بياناتك محفوظة. اشترك لتكمل البيع' };
  if (s.status === 'grace') return { tone: 'warn', title: 'انتهى اشتراكك', sub: `جدّد خلال ${s.daysLeft} يوم حتى لا يتوقف البيع` };
  if (s.status === 'active') return { tone: 'ok', title: `اشتراك ${PLAN_LABEL[s.plan] || ''} فعّال`.replace('  ', ' '), sub: s.until ? `حتى ${dateText(s.until)} — باقي ${s.daysLeft} يوم` : '' };
  return { tone: s.daysLeft <= 7 ? 'warn' : 'info', title: 'تجربة مجانية', sub: `باقي ${s.daysLeft} يوم — كل الميزات مفتوحة` };
}

/** لافتة صغيرة للرئيسية؛ لا تظهر والاشتراك فعّال وبعيد الانتهاء. */
export function licenseBanner() {
  const s = app.license.state;
  if (s.status === 'active' && s.daysLeft > 7) return null;
  const t = statusText(s);
  return h('button', { class: `lic-banner lic-${t.tone}`, type: 'button', onclick: () => navigate('/subscribe') },
    icon(s.readOnly ? 'alert' : 'star', 26),
    h('span', { class: 'row-main' }, h('strong', null, t.title), h('span', null, t.sub)),
    h('span', { class: 'lic-cta' }, s.status === 'active' ? 'جدّد' : s.status === 'blocked' ? 'التفاصيل' : 'اشترك'));
}

/**
 * ورقة الدفع بجوال باي: رقم المحفظة ← رمز التأكيد ← (انتظار إن تأخر التأكيد) ← تفعيل.
 * pay: خدمة الدفع (core/pay.js)   onPaid(r): بعد التفعيل   resume: دفعة سابقة قيد التأكيد { order }
 */
export function openPaySheet({ pay, plan, meta, onPaid, resume = null, price = PLAN_PRICE[plan] ?? 30 }) {
  let order = resume ? resume.order : null, timer = null, busy = false, open = true;
  const box = h('div', { class: 'jp' });
  const err = h('p', { class: 'jp-err', role: 'alert' });
  const say = (text) => { err.textContent = text || ''; if (text) feedback.error(); };
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };

  async function finish(r) {
    stop();
    if (!open) return;
    sheet.close();
    await onPaid(r);
  }
  /** نتيجة تأكيد أو سؤال عن الحالة. */
  function after(r) {
    if (r.status === 'paid') { finish(r); return; }
    if (r.status === 'processing' || r.status === 'requires_action') { waiting(); return; }
    if (r.error === 'bad otp' && r.status === 'otp_sent') {
      const left = Number(r.attempts_left);
      say(left > 0 ? `الرمز غير صحيح — بقيت ${left === 1 ? 'محاولة واحدة' : left === 2 ? 'محاولتان' : `${left} محاولات`}` : payMessage('bad otp'));
      return;
    }
    if (r.status && r.status !== 'otp_sent') { order = null; askMobile(payMessage(r.status)); return; }
    say(payMessage(r.error));
  }
  const guard = (fn) => async () => {
    if (busy) return;
    busy = true; say('');
    box.classList.add('busy');
    try { await fn(); } finally { busy = false; box.classList.remove('busy'); }
  };

  function askMobile(message = '') {
    stop();
    const mobile = h('input', { class: 'input jp-in', type: 'tel', inputmode: 'numeric', dir: 'ltr', autocomplete: 'tel-national', placeholder: '059XXXXXXX', maxlength: 16, 'aria-label': 'رقم محفظة جوال باي' });
    const go = guard(async () => {
      const m = walletNumber(mobile.value);
      if (!m) { say(payMessage('bad mobile')); mobile.focus(); return; }
      await meta.set('pay:mobile', m);
      const r = await pay.start({ plan, mobile: m });
      if (!open) return;
      if (r.ok && r.order) { order = r.order; askOtp(m, r); } else say(payMessage(r.error));
    });
    mobile.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    fill(box,
      h('div', { class: 'jp-sum' }, h('span', null, plan === 'ai' ? 'المساعد الذكي حتى نهاية اشتراكك' : `اشتراك ${PLAN_LABEL[plan]}`), h('strong', { class: 'num' }, `${price} ₪`)),
      h('label', { class: 'jp-label' }, 'رقم محفظتك في جوال باي'), mobile,
      h('p', { class: 'muted small' }, 'سيصلك رمز تأكيد برسالة نصية على هذا الرقم. لا يُخصم شيء قبل أن تكتب الرمز.'),
      err,
      h('button', { class: 'btn btn-primary btn-block btn-lg jp-go', type: 'button', onclick: go }, 'أرسل رمز التأكيد'));
    say(message);
    meta.get('pay:mobile').then((m) => { if (m && !mobile.value) mobile.value = m; });
    setTimeout(() => mobile.focus(), 250);
  }

  function askOtp(mobile, r) {
    const otp = h('input', { class: 'input jp-in jp-otp', type: 'text', inputmode: 'numeric', dir: 'ltr', autocomplete: 'one-time-code', placeholder: '• • • • •', maxlength: 10, 'aria-label': 'رمز التأكيد' });
    const go = guard(async () => {
      const code = digits(otp.value);
      if (code.length < 4 || code.length > 8) { say('اكتب رمز التأكيد كما وصلك في الرسالة'); otp.focus(); return; }
      const res = await pay.confirm(order, code);
      if (!open) return;
      after(res);
      if (res.error === 'bad otp') { otp.value = ''; otp.focus(); }
    });
    otp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    fill(box,
      h('div', { class: 'jp-sum' }, h('span', null, plan === 'ai' ? 'المساعد الذكي حتى نهاية اشتراكك' : `اشتراك ${PLAN_LABEL[plan]}`), h('strong', { class: 'num' }, `${Number(r.amount) || price} ₪`)),
      h('label', { class: 'jp-label' }, 'رمز التأكيد'), otp,
      h('p', { class: 'muted small' }, 'أرسلنا الرمز برسالة نصية إلى ', h('b', { class: 'num', dir: 'ltr' }, mobile), '. بكتابته يُخصم المبلغ من محفظتك ويتفعّل الاشتراك.'),
      err,
      h('button', { class: 'btn btn-primary btn-block btn-lg jp-go', type: 'button', onclick: go }, `ادفع ${Number(r.amount) || price} ₪ وفعّل`),
      h('button', { class: 'btn-link jp-back', type: 'button', onclick: () => { order = null; askMobile(); } }, 'لم يصلك الرمز؟ غيّر الرقم أو أعد الإرسال'));
    setTimeout(() => otp.focus(), 250);
  }

  /** الدفعة قيد التأكيد عند جوال باي: لا نعيد الرمز ولا نبدأ دفعة ثانية، نسأل عن الحالة حتى تُعرف. */
  function waiting() {
    let tries = 0;
    const check = guard(async () => {
      const r = await pay.status(order);
      if (!open) return;
      if (r.status === 'paid') finish(r);
      else if (r.status && !['processing', 'requires_action', 'otp_sent'].includes(r.status)) { order = null; askMobile(payMessage(r.status)); }
    });
    const tick = () => { timer = setTimeout(async () => { await check(); if (timer && ++tries < 40) tick(); }, 4000); };
    fill(box,
      h('div', { class: 'jp-wait' }, h('span', { class: 'jp-spin' }), h('strong', null, 'نتأكد من وصول الدفعة…')),
      h('p', { class: 'muted small' }, 'قد يأخذ التأكيد دقيقة. لا تدفع مرة ثانية: إن خُصم المبلغ فسيتفعّل اشتراكك وحده، حتى لو أغلقت التطبيق وفتحته لاحقًا.'),
      err,
      h('button', { class: 'btn lic-check btn-block', type: 'button', onclick: check }, 'تحقّق الآن'));
    tick();
  }

  const sheet = openSheet(box, { title: 'الدفع بجوال باي', onClose: () => { open = false; stop(); } });
  if (resume) waiting(); else askMobile();
  return sheet;
}

export function renderSubscribe(el) {
  const lic = app.license;
  const statusBox = h('div');
  const body = h('div');
  const isPlay = lic.hasBilling;
  let period = 'yearly';               // yearly | monthly
  let withAi = !!lic.aiOnUntil;          // مع المساعد الذكي؟ (من عنده المساعد يجدّد به)
  let plan = 'yearly';
  let renewOpen = false;              // مشترك فتح «تريد تجديد اشتراكك؟»
  const pay = app.pay;
  let payOn = !!(pay && pay.on);      // وسيلة الدفع متاحة الآن؟ تُسأل عند فتح الصفحة
  let manual = false;                 // اختار «عبر الدعم الفني» بدل «تفعيل مباشر»
  let stuck = null;                   // دفعة سابقة ما زالت قيد التأكيد
  let prices = { monthly: '30 ₪', yearly: '300 ₪' };

  function paintStatus() {
    const t = statusText(lic.compute());
    fill(statusBox, h('div', { class: `lic-status lic-${t.tone}` },
      h('span', { class: 'lic-status-ic' }, icon(t.tone === 'ok' ? 'check' : t.tone === 'bad' ? 'alert' : 'star', 30)),
      h('div', null, h('strong', null, t.title), h('span', null, t.sub),
        lic.aiOnUntil ? h('span', null, '🤖 المساعد الذكي مفعّل') : null)));
  }

  function planCard(key, title, price, per, note) {
    return h('button', { class: `plan ${period === key ? 'on' : ''}`, type: 'button', onclick: () => { period = key; feedback.tap(); paint(); } },
      note ? h('span', { class: 'plan-note' }, note) : null,
      h('span', { class: 'plan-title' }, title),
      h('span', { class: 'plan-price num' }, price),
      h('span', { class: 'plan-per' }, per));
  }

  async function activate(input) {
    const text = input.value.trim();
    if (!text) { feedback.error(); toast('الصق كود التفعيل أولًا', { kind: 'error' }); input.focus(); return; }
    let r;
    try { r = await lic.redeem(text); } catch { r = { ok: false, reason: 'تعذّر التحقق — أعد المحاولة' }; }
    if (!r.ok) { feedback.error(); toast(r.reason, { kind: 'error' }); return; }
    feedback.ok();
    toast('تم التفعيل ✓ شكرًا لاشتراكك', { kind: 'ok', ms: 4000 });
    app.sync.run({ force: true });
    paint();
  }

  /** بعد دفعة ناجحة: الكود طُبّق على الجهاز، والمزامنة تجلب حالة الخادم (وتبلّغه بالكود). */
  async function paid(r) {
    stuck = null;
    if (app.config.syncEnabled) { try { await app.sync.run({ force: true }); } catch { /* تُعاد وحدها */ } }
    lic.compute();
    if (r.activated || !lic.state.readOnly && lic.state.status === 'active') { feedback.ok(); toast('تم الدفع وتفعيل الاشتراك ✓ شكرًا لك', { kind: 'ok', ms: 5000 }); }
    else toast('وصلت دفعتك ✓ سيتفعّل الاشتراك مع أول مزامنة — إن لم يتفعّل تواصل مع الدعم الفني', { ms: 8000 });
    paint();
  }
  const payNow = () => openPaySheet({ pay, plan, meta: app.meta, onPaid: paid });
  // إضافة المساعد لاشتراك قائم: يدفع الفرق حتى نهاية اشتراكه (الوسيط يحسبه، وهذا تقديره)
  const upgradeDays = () => Math.max(1, Math.ceil((lic.state.until - Date.now()) / 86400000) + 1);
  const canUpgrade = () => lic.state.status === 'active' && !lic.aiOnUntil && lic.state.until;
  const payAi = () => openPaySheet({ pay, plan: 'ai', price: aiUpgradePrice(upgradeDays()), meta: app.meta, onPaid: paid });

  async function buy() {
    const r = await lic.buyPlay(period);
    if (r && r.ok && r.active) { feedback.ok(); toast('تم الاشتراك ✓', { kind: 'ok' }); app.sync.run({ force: true }); paint(); }
    else if (r && r.pending) toast('الدفع قيد المعالجة — سيُفعَّل تلقائيًا عند اكتماله', { ms: 5000 });
    else if (!r || !r.cancelled) { feedback.error(); toast('تعذّر فتح الدفع من Google Play', { kind: 'error' }); }
  }

  async function checkNow() {
    if (isPlay) await lic.refreshPlay();
    if (app.config.syncEnabled) await app.sync.run({ force: true });
    paint();
    toast(lic.state.readOnly ? 'لا يوجد اشتراك فعّال بعد' : 'تم التحديث ✓', { kind: lic.state.readOnly ? 'info' : 'ok' });
  }

  function paint() {
    paintStatus();
    // نسخة Google Play: الاشتراك العادي فقط (منتجات Play)
    if (isPlay) withAi = false;
    plan = withAi ? `${period}_ai` : period;
    const price = PLAN_PRICE[plan];
    // المساعد يُعرض دائمًا بسعره الشهري (20 ₪): «+200» بجانب السنوي كانت تُقرأ كأنها كل شهر فتُخيف.
    // مع السنوي يُذكر مجموع السنة في السطر الصغير (وزر الدفع يحمل المبلغ كاملًا).
    const aiCard = isPlay ? null : h('button', { class: `plan plan-ai ${withAi ? 'on' : ''}`, type: 'button', 'aria-pressed': String(withAi), onclick: () => { withAi = !withAi; feedback.tap(); paint(); } },
      h('span', { class: 'plan-check' }, withAi ? '✓' : ''),
      h('span', { class: 'row-main' },
        h('span', { class: 'plan-title' }, '🤖 موظفك ومحاسبك الذكي'),
        h('span', { class: 'plan-per' }, 'بلا حدود، على مدار الساعة — بأقل من شيكل في اليوم'),
        period === 'yearly' ? h('span', { class: 'plan-per plan-ai-year' }, 'مع السنوي 200 ₪ للسنة — شهران مجانًا') : null),
      h('span', { class: 'lic-ai-price' }, h('b', { class: 'num' }, '+20 ₪'), h('small', null, 'بالشهر')));
    // مشترك الآن: عرض واحد واضح لإضافة المساعد، والتجديد مطويّ حتى يطلبه
    const upgrade = !isPlay && canUpgrade() && (payOn || manual) ? h('div', { class: 'card lic-ai-up' },
      h('div', { class: 'lic-ai-head' },
        h('span', { class: 'lic-ai-ic' }, '🤖'),
        h('span', { class: 'row-main' }, h('strong', null, 'أضف موظفك ومحاسبك الذكي'), h('span', { class: 'muted' }, 'بلا حدود وعلى مدار الساعة: اسأله عن محلك واطلب منه بكلامك')),
        h('span', { class: 'lic-ai-price' }, h('b', { class: 'num' }, '20 ₪'), h('small', null, 'بالشهر'))),
      payOn && !manual ? h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'button', onclick: payAi }, 'أضفه الآن')
        : h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: () => openLink(`https://wa.me/${SUPPORT_PHONE}?text=${encodeURIComponent(subscribeMessage({ shopName: app.shop?.name || '', device: lic.device, plan: 'ai', shopId: app.config.syncEnabled ? app.ctx.shopId : null, until: lic.state.until }))}`) }, icon('chat', 20), h('span', null, 'اطلبه عبر واتساب'))) : null;
    const folded = !!upgrade && lic.state.daysLeft > 14 && !renewOpen;
    // طريقة التفعيل: خياران متساويان ظاهران، حين يتاح الدفع بجوال باي
    const pick = (m) => { if (manual === m) return; manual = m; feedback.tap(); paint(); };
    const opt = (m, title, sub) => h('button', { class: `pay-opt ${manual === m ? 'on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(manual === m), onclick: () => pick(m) },
      h('strong', null, title), h('span', null, sub));
    const choice = !isPlay && payOn ? h('div', null,
      h('p', { class: 'pay-ask' }, 'اختر طريقة التفعيل'),
      h('div', { class: 'pay-choice', role: 'radiogroup', 'aria-label': 'طريقة التفعيل' },
        opt(false, 'تفعيل مباشر', 'ادفع الآن بجوال باي، ويتفعّل فورًا'),
        opt(true, 'عبر الدعم الفني', 'راسلنا بواتساب: دفع بوسيلة أخرى أو تفعيل بمساعدتنا'))) : null;
    const codeIn = h('textarea', { class: 'input textarea', rows: 3, dir: 'ltr', placeholder: 'DCS-…', autocapitalize: 'off', spellcheck: 'false' });
    const copyDevice = () => {
      try { navigator.clipboard.writeText(lic.device); toast('نُسخ رقم الجهاز', { kind: 'ok' }); } catch { toast(lic.device); }
    };
    // الدفع أولًا: رقم الجهاز وخانة الكود وواتساب تظهر فقط لمن اختار الوسيلة الأخرى، أو حين لا يتاح الدفع
    const payFirst = !isPlay && payOn && !manual;
    const hand = !isPlay && !payFirst;
    fill(body,
      stuck ? h('button', { class: 'lic-banner lic-warn', type: 'button', onclick: () => openPaySheet({ pay, plan: stuck.plan || plan, meta: app.meta, onPaid: paid, resume: stuck }) },
        icon('alert', 26), h('span', { class: 'row-main' }, h('strong', null, 'دفعتك قيد التأكيد'), h('span', null, 'لا تدفع مرة ثانية — اضغط للتحقق')), h('span', { class: 'lic-cta' }, 'تحقّق')) : null,
      folded ? choice : null,
      upgrade,
      folded ? h('button', { class: 'btn-link jp-other', type: 'button', onclick: () => { renewOpen = true; feedback.tap(); paint(); } }, 'تريد تجديد اشتراكك؟') : null,
      folded ? null : h('h2', { class: 'section-title' }, upgrade ? 'جدّد اشتراكك' : 'اختر اشتراكك'),
      folded ? null : h('div', { class: 'plans' },
        planCard('yearly', 'سنوي', isPlay ? prices.yearly : '300 ₪', 'في السنة', 'وفّر شهرين'),
        planCard('monthly', 'شهري', isPlay ? prices.monthly : '30 ₪', 'في الشهر', null)),
      folded ? null : aiCard,
      folded ? null : choice,
      folded ? null : payFirst ? h('button', { class: 'btn btn-primary btn-block btn-lg jp-pay', type: 'button', onclick: payNow },
        icon('check', 22), h('span', null, `ادفع ${price} ₪ بجوال باي`)) : null,
      !folded && payFirst ? h('p', { class: 'muted jp-hint' }, 'تدفع من محفظتك في جوال باي ويتفعّل الاشتراك في الحال، بلا انتظار.') : null,
      isPlay
        ? h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'button', onclick: buy }, icon('check', 22), h('span', null, 'اشترك عبر Google Play'))
        : !hand ? null : h('button', {
          class: 'btn btn-wa btn-block btn-lg', type: 'button',
          onclick: () => openLink(`https://wa.me/${SUPPORT_PHONE}?text=${encodeURIComponent(subscribeMessage({ shopName: app.shop?.name || '', device: lic.device, plan, shopId: app.config.syncEnabled ? app.ctx.shopId : null, until: ['active', 'grace'].includes(lic.state.status) ? lic.state.until : null, trialUntil: lic.state.status === 'trial' ? lic.state.until : null }))}`),
        }, icon('chat', 22), h('span', null, 'اشترك عبر واتساب')),
      !hand ? null : h('div', { class: 'lic-steps' },
        h('div', null, h('b', { class: 'num' }, '1'), 'اضغط «اشترك عبر واتساب» وأرسل الرسالة كما هي'),
        h('div', null, h('b', { class: 'num' }, '2'), 'ادفع بالطريقة التي نتفق عليها'),
        h('div', null, h('b', { class: 'num' }, '3'), 'يصلك كود التفعيل — الصقه هنا')),
      !hand ? null : h('h2', { class: 'section-title' }, 'عندي كود تفعيل'),
      !hand ? null : h('div', { class: 'card lic-code' }, codeIn,
        h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => activate(codeIn) }, 'فعّل')),
      payFirst ? null : h('button', { class: 'lic-device', type: 'button', onclick: copyDevice },
        h('span', null, 'رقم هذا الجهاز'), h('strong', { class: 'num', dir: 'ltr' }, lic.device), icon('copy', 20)),
      h('button', { class: 'btn lic-check btn-block', type: 'button', onclick: checkNow }, 'اشتركت من قبل؟ تحقّق الآن'),
      h('p', { class: 'muted lic-foot' }, 'بعد انتهاء المدة يبقى كل شيء للقراءة: الأصناف، الفواتير، التقارير، كشوف الزبائن، وتسجيل دفعات الديون والنسخة الاحتياطية. البيع والشراء وتعديل الأصناف تعود فور الاشتراك.'),
    );
  }

  el.append(header('الاشتراك', { back: true }), h('div', { class: 'page' }, statusBox, body));
  paint();
  if (pay && pay.possible()) {
    pay.check().then((yes) => { if (yes !== payOn) { payOn = yes; paint(); } });
    // دفعة بدأت في زيارة سابقة: المدفوعة تُفعَّل الآن، وما زال قيد التأكيد يُعرض ليُتابَع
    pay.resume().then((r) => {
      if (!r) return;
      if (r.status === 'paid') paid(r);
      else if (r.status === 'processing' || r.status === 'requires_action') { stuck = { order: r.order, plan: r.plan }; paint(); }
    }).catch(() => {});
  }
  if (isPlay) lic.refreshPlay().then((r) => { if (r && r.prices) { prices = { monthly: r.prices.monthly || prices.monthly, yearly: r.prices.yearly || prices.yearly }; } paint(); });
  return app.bus.on('license', paintStatus);
}
