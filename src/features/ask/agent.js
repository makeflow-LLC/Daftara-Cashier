// «اسأل دفترة» الذكي: محادثة مع النموذج عبر وسيط MakeFlow (site/ai/index.php)، والأدوات تُنفَّذ هنا.
// يبدأ بالنموذج السريع الرخيص (fast)، ويعيد السؤال من أوله على النموذج الأقوى (smart) حين يتعثر:
// طلب التحويل بنفسه، أو لم يجد صنفًا، أو أخطأ في الأدوات، أو طالت الجولات (domain/assistant.js).
import { AI_URL, MAX_ROUNDS, TOOLS_VERSION, startTier, escalateReason, textOf, callsOf, contextText, pastText, splitSuggestions } from '../../domain/assistant.js';
import { quotaSpent } from '../../domain/coach.js';
import { CURRENCIES } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { createTools } from './tools.js';

export const AI_KEY = 'ask:ai'; // meta: false = المستخدم أوقف المساعد الذكي
let status = null; // { on, read, at }

/** هل الوسيط يعمل؟ (يُسأل مرة كل 10 دقائق) */
export async function aiAvailable({ force = false } = {}) {
  if ((await app.meta.get(AI_KEY)) === false) return false;
  if (globalThis.navigator && navigator.onLine === false) return false;
  if (!force && status && Date.now() - status.at < 600000) return status.on;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(AI_URL, { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
    const j = await r.json();
    status = { on: !!(j && j.ok && j.on), read: !!(j && j.read), at: Date.now() };
  } catch { status = { on: false, at: Date.now() }; }
  return status.on;
}

/** أسماء الميزات الاختيارية المفعّلة في المحل (ليعرف المساعد ما المتاح). */
function featureNames() {
  const names = { orders: 'الطلبيات', quotes: 'عروض الأسعار', installments: 'التقسيط', loyalty: 'نقاط الولاء', accounting: 'المحاسبة والشيكات', wholesale: 'سعر الجملة' };
  return Object.keys(names).filter((k) => app.feature(k)).map((k) => names[k]);
}

export const QUOTA_KEY = 'ask:quota'; // آخر ما قاله الوسيط عن أسئلة اليوم { day, limit, left, ai }
const today = () => new Date().toISOString().slice(0, 10);

/** أسئلة المساعد الباقية اليوم كما عرفناها آخر مرة، أو null إن لم نسأل اليوم. */
export async function quota() {
  const q = await app.meta.get(QUOTA_KEY);
  return q && q.day === today() ? q : null;
}
async function saveQuota(j) {
  // «الطلب أطول من اللازم» و«مشغول» يصلان بـ left: 0 وأسئلة اليوم لم تنتهِ: لا نحفظهما
  if (j && j.ok === false && j.error !== 'daily limit') return;
  if (j && j.limit !== undefined) await app.meta.set(QUOTA_KEY, { day: today(), limit: j.limit, left: j.left, ai: !!j.ai });
}

/** انتهت أسئلة المساعد لهذا اليوم؟ (كما قال الوسيط آخر مرة) */
export async function spentToday() { return quotaSpent(await quota(), !!app.license?.aiOnUntil); }

/** هل يعرض المساعد اقتراحاته الآن؟ لا، إن انتهت أسئلة اليوم، أو أوقفه المستخدم، أو لا إنترنت. */
export async function canSuggest() { return !(await spentToday()) && aiAvailable(); }

const newId = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);

/** طلب للوسيط: هوية الجهاز وكود الاشتراك وجلسة المحل تُضاف هنا لكل طلب (سؤال أو قراءة صورة). */
async function post(body, ms = 90000) {
  const code = app.license?.aiCode || '';
  // المساعد فُعّل للمحل من لوحة الإدارة ولم يصل كوده لهذا الجهاز بعد: الوسيط يتحقق من الخادم بجلسة المزامنة
  let shop = '', token = '';
  if (!app.license?.aiUntil && app.api && app.ctx?.shopId) {
    try { token = (await app.api.auth.getSession())?.access_token || ''; shop = token ? app.ctx.shopId : ''; } catch { token = ''; }
  }
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(AI_URL, {
      method: 'POST', signal: ctl.signal,
      // text/plain: بلا طلب OPTIONS مسبق، كما في وسيط الدفع
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ ...body, device: app.license?.device || '', code, ...(token ? { shop, token } : {}) }),
    });
    const j = await res.json().catch(() => null);
    await saveQuota(j && (j.quota || j));
    // shop: ما وجده الوسيط حين سأل الخادم عن مساعد المحل (on/off/http403…) — يظهر مع رسالة الحد للتشخيص
    if (!j || !j.ok) throw Object.assign(new Error(j?.error || `http ${res.status}`), { code: j?.error || 'network', shop: j?.shop || '' });
    return j;
  } catch (e) {
    if (e.code && typeof e.code === 'string') throw e;
    throw Object.assign(new Error('network'), { code: 'network' });
  } finally { clearTimeout(t); }
}
const call = (tier, input, context, q) => post({ v: TOOLS_VERSION, tier, input, context, q });

/** هل قراءة الصور متاحة الآن؟ 'on' | 'off' (أوقف المستخدم المساعد) | 'offline'. */
export async function readState() {
  if ((await app.meta.get(AI_KEY)) === false) return 'off';
  return (await aiAvailable()) && status?.read ? 'on' : 'offline';
}
/** يرسل صورًا (data:) للقراءة ويرجع ما فيها خامًا (domain/reading.js ينظّفه). want: invoice | notice | statement | shelf | auto. more: ما يُضاف للطلب. */
export async function readImages(images, want = 'auto', more = {}) {
  // task أولًا: الوسيط يعرف منها أن الطلب صورة قبل أن يفكّه كله
  const r = await post({ task: 'read', want, tier: 'smart', images, ...more, v: TOOLS_VERSION, q: newId() }, 130000);
  return textOf(r.output || []);
}

const ERRORS = {
  'daily limit': 'انتهت أسئلة المساعد الذكي المجانية لليوم — الأسئلة المعتادة تُجاب من الجهاز حتى الغد.',
  'too long': 'الطلب أطول مما أستطيع الآن — قسّمه لطلبات أقصر.',
  busy: 'المساعد مشغول الآن — حاول بعد قليل.',
  network: 'تعذّر الاتصال بالمساعد — تأكد من الإنترنت.',
};
export const errorText = (code, shop = '') => (ERRORS[code] || 'المساعد غير متاح الآن — حاول بعد قليل.') + (code === 'daily limit' && shop && shop !== 'off' ? ` (رمز: ${shop})` : '');

/**
 * يسأل المساعد. past: آخر أسئلة وأجوبة [{ q, text }] لمتابعة الحديث («وأم محمد؟»). page: الصفحة التي سأل منها.
 * يرجع { text, drafts, tier, escalated }.
 */
export async function ask(question, { past = [], now = new Date(), onStage = () => {}, voice = false, page = null } = {}) {
  const code = app.shop?.base_currency || 'ILS';
  const context = contextText({
    now, shop: app.shop?.name || '', currency: `${CURRENCIES[code]?.name || code} (${CURRENCIES[code]?.symbol || code})`,
    role: !app.staff || app.user?.owner ? 'owner' : 'staff', can: (p) => app.can(p), voice, page,
    features: featureNames(),
  });
  const start = [
    ...past.slice(-4).flatMap((x) => [{ role: 'user', content: x.q }, { role: 'assistant', content: pastText(x) }]),
    { role: 'user', content: question },
  ];

  // رقم السؤال: الوسيط يعدّ الأسئلة لا النداءات، والتحويل للنموذج الأقوى يبقى السؤال نفسه
  const qid = newId();
  async function run(tier) {
    const ctx = { now, drafts: [], links: [] };
    const tools = createTools(ctx);
    const input = [...start];
    const stats = { escalate: false, toolErrors: 0, emptySearch: 0, rounds: 0, badArgs: false };
    for (let round = 0; round < MAX_ROUNDS; round++) {
      stats.rounds = round + 1;
      const r = await call(tier, input, context, qid);
      const out = r.output || [];
      // كل ما رجع (ومنه التفكير المشفّر) يعود كما هو في الجولة التالية
      input.push(...out.filter((o) => o.type !== 'message' || (o.content || []).length));
      const calls = callsOf(out);
      if (!calls.length) return { text: textOf(out), drafts: ctx.drafts, links: ctx.links, tier };
      for (const c of calls) {
        let result;
        if (c.name === 'escalate') { stats.escalate = true; result = { ok: true }; }
        else if (c.bad) { stats.badArgs = true; result = { error: 'وسائط غير مفهومة' }; }
        else {
          onStage(c.name);
          result = await tools.run(c.name, c.args);
          if (result && result.error) stats.toolErrors++;
          if (c.name === 'find_products' && result && Array.isArray(result.products) && !result.products.length) stats.emptySearch++;
        }
        input.push({ type: 'function_call_output', call_id: c.id, output: JSON.stringify(result) });
      }
      if (tier === 'fast') {
        const why = escalateReason(stats);
        if (why) return { escalate: why };
      }
    }
    return tier === 'fast' ? { escalate: 'rounds' } : { text: 'الطلب أطول مما أستطيع الآن — قسّمه لطلبات أقصر.', drafts: ctx.drafts, links: ctx.links, tier };
  }

  const first = startTier(question);
  let r = await run(first);
  let escalated = false;
  if (r.escalate) { escalated = true; onStage('smart'); r = await run('smart'); }
  const { text, suggestions } = splitSuggestions(r.text);
  return { text: text || (r.drafts?.length ? 'جهّزت لك المسودة — راجعها واضغط «تأكيد».' : 'لم أفهم الطلب — أعد صياغته.'), drafts: r.drafts || [], links: (r.links || []).slice(0, 3), suggestions, tier: r.tier, escalated };
}
