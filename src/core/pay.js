// الدفع بجوال باي: صاحب المحل يختار الاشتراك، يكتب رقم محفظته ثم رمز التأكيد الذي يصله، فيتفعّل
// التطبيق في الحال بلا واتساب. التطبيق لا يكلّم بوابة الدفع ولا يحمل أي مفتاح: ينادي وسيط MakeFlow
// (PAY_URL)، وهناك السعر والتوقيع. ما يرجع عند الدفع: كود DCS موقَّع لهذا الجهاز (يُتحقق منه هنا
// كأي كود)، والمحل المتصل بالخادم يُفعَّل هناك أيضًا فيصل التفعيل لكل أجهزته مع المزامنة.
// نسخة Google Play لا تعرضه (الدفع فيها من Google وحدها).
export const PAY_URL = 'https://makeflow.tech/apps/pay/';
const PENDING = 'pay:pending';
const DAY = 86400000;
/** حالات انتهت بلا دفع: لا شيء يُنتظر بعدها. */
const DEAD = ['failed', 'expired', 'cancelled', 'refunded', 'mismatch'];

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** أرقام عربية → غربية، بلا مسافات ولا شرطات. */
export function digits(text) {
  return String(text || '').replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/\D/g, '');
}
/** رقم محفظة جوال باي كما يكتبه الناس (059…، 97059…، +970 59…) → 059XXXXXXX، أو null. */
export function walletNumber(text) {
  let d = digits(text);
  if (/^9705[69]\d{7}$/.test(d)) d = `0${d.slice(3)}`;
  else if (/^5[69]\d{7}$/.test(d)) d = `0${d}`;
  return /^05[69]\d{7}$/.test(d) ? d : null;
}

/** رسالة بالعربية لخطأ من الوسيط أو لحالة دفعة لم تتم. */
export function payMessage(code) {
  return ({
    'bad mobile': 'رقم المحفظة غير صحيح — اكتبه هكذا: 059XXXXXXX',
    'bad otp': 'الرمز غير صحيح — تأكد منه وأعد كتابته',
    'slow down': 'محاولات كثيرة — انتظر ربع ساعة ثم حاول',
    limit: 'المبلغ أكبر من الحد المسموح لمحفظتك في جوال باي',
    'unknown device': 'هذا الجهاز لم يتصل بالخادم بعد — شغّل المزامنة ثم حاول، أو فعّل عبر الدعم الفني',
    blocked: 'هذا الحساب مجمّد — تواصل مع MakeFlow',
    'bad kind': 'هذا الاشتراك غير متاح للدفع الآن — اطلبه باختيار «عبر الدعم الفني»',
    'need proof': 'لا يوجد اشتراك فعّال نضيف إليه المساعد — اختر اشتراكًا «مع المساعد الذكي»',
    network: 'تعذّر الاتصال — تأكد من الإنترنت وحاول',
    failed: 'لم تتم الدفعة ولم يُخصم شيء — ابدأ من جديد',
    expired: 'انتهت مهلة الرمز ولم يُخصم شيء — ابدأ من جديد',
    cancelled: 'أُلغيت الدفعة ولم يُخصم شيء',
    refunded: 'أُرجع المبلغ إلى محفظتك',
    mismatch: 'وصلت الدفعة بمبلغ مختلف — تواصل مع الدعم الفني',
  })[code] || 'الدفع غير متاح الآن — حاول بعد قليل، أو فعّل عبر الدعم الفني';
}

const ymd = (t) => { const d = new Date(t); const two = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };

/**
 * meta: { get, set }   license: خدمة الترخيص (core/license.js)   flavor: direct | play | web | desktop
 * shopName: () => اسم المحل   request: للاختبار (الافتراضي fetch)
 */
export function createPay({ meta, license, flavor = 'web', shopName = () => '', url = PAY_URL, request = null, clock = Date.now }) {
  let on = null;
  const call = request || (async (action, body) => {
    const opts = body ? { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) } : {};
    const res = await fetch(`${url}?a=${action}&app=cashier`, opts);
    return res.json();
  });
  /** نداء لا يرمي: انقطاع الشبكة يرجع { ok:false, error:'network' }. */
  async function ask(action, body) {
    try {
      const r = await call(action, body);
      return r && typeof r === 'object' ? r : { ok: false, error: 'unavailable' };
    } catch { return { ok: false, error: 'network' }; }
  }

  /** هل تُعرض وسيلة الدفع في هذه النسخة أصلًا؟ */
  function possible() { return flavor !== 'play' && !license.hasBilling; }

  /** هل الدفع يعمل الآن (الوسيط مضبوط والخادم جاهز)؟ يُسأل مرة ويُحفظ الجواب ما دام نعم. */
  async function check() {
    if (!possible()) return false;
    if (on) return true;
    const r = await ask('info');
    on = !!(r.ok && r.on);
    return on;
  }

  async function start({ plan, mobile }) {
    const s = license.state;
    const r = await ask('start', {
      device: license.device, kind: plan, mobile, shop: String(shopName() || '').slice(0, 200),
      // التجديد يبدأ بعد الكود الحالي، وأول اشتراك بعد التجربة المجانية: لا تضيع أيام
      proof: license.codeText || '', trial: s.status === 'trial' && s.until ? ymd(s.until) : '',
    });
    if (r.ok && r.order) await meta.set(PENDING, { order: r.order, plan, at: clock() });
    return r;
  }

  /** يطبّق دفعة: المدفوعة تفعّل (كود DCS إن وصل) وتُنسى، والميتة تُنسى. يرجع الدفعة ومعها activated. */
  async function settle(r) {
    if (!r || !r.status) return r;
    if (r.status === 'paid') {
      let activated = false;
      const code = r.codes && r.codes.code;
      if (code) { try { activated = !!(await license.redeem(code)).ok; } catch { activated = false; } }
      // الكود لم يُقبل (تعذّر تحميل مكتبة التحقق): تبقى الدفعة محفوظة ويُعاد تطبيقها عند الفتح التالي
      if (activated || !code) await meta.set(PENDING, null);
      return { ...r, activated, online: !!(r.codes && r.codes.online) };
    }
    if (DEAD.includes(r.status)) await meta.set(PENDING, null);
    return r;
  }

  async function confirm(order, otp) { return settle(await ask('confirm', { order, otp: digits(otp) })); }
  async function status(order) { return settle(await ask('status', { order })); }

  async function pending() {
    const p = await meta.get(PENDING);
    if (!p || !p.order) return null;
    if (clock() - (p.at || 0) > 3 * DAY) { await meta.set(PENDING, null); return null; }   // أقدم من أي مهلة عند البوابة
    return p;
  }

  /** عند فتح التطبيق: دفعة بدأت ولم نعرف نهايتها (أُغلق التطبيق، انقطع الإنترنت) تُسأل عنها وتُطبَّق. */
  async function resume() {
    const p = await pending();
    if (!p) return null;
    const r = await status(p.order);
    return r && r.status ? { ...r, plan: p.plan } : null;
  }

  return { possible, check, start, confirm, status, pending, resume, get on() { return !!on; } };
}
