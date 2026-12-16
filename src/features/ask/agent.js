// «اسأل دفترة» الذكي: محادثة مع النموذج عبر وسيط MakeFlow (site/ai/index.php)، والأدوات تُنفَّذ هنا.
// يبدأ بالنموذج السريع الرخيص (fast)، ويعيد السؤال من أوله على النموذج الأقوى (smart) حين يتعثر:
// طلب التحويل بنفسه، أو لم يجد صنفًا، أو أخطأ في الأدوات، أو طالت الجولات (domain/assistant.js).
import { AI_URL, MAX_ROUNDS, TOOLS_VERSION, startTier, escalateReason, textOf, callsOf, contextText, pastText, splitSuggestions } from '../../domain/assistant.js';
import { CURRENCIES } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { createTools } from './tools.js';

export const AI_KEY = 'ask:ai'; // meta: false = المستخدم أوقف المساعد الذكي
let status = null; // { on, at }

/** هل الوسيط يعمل؟ (يُسأل مرة كل 10 دقائق) */
export async function aiAvailable({ force = false } = {}) {
  if ((await app.meta.get(AI_KEY)) === false) return false;
  if (globalThis.navigator && navigator.onLine === false) return false;
  if (!force && status && Date.now() - status.at < 600000) return status.on;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(AI_URL, { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
    const j = await r.json();
    status = { on: !!(j && j.ok && j.on), at: Date.now() };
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
  if (j && j.limit !== undefined) await app.meta.set(QUOTA_KEY, { day: today(), limit: j.limit, left: j.left, ai: !!j.ai });
}

async function call(tier, input, context, q) {
  const code = app.license?.aiCode || '';
  // المساعد فُعّل للمحل من لوحة الإدارة ولم يصل كوده لهذا الجهاز بعد: الوسيط يتحقق من الخادم بجلسة المزامنة
  let shop = '', token = '';
  if (!app.license?.aiUntil && app.api && app.ctx?.shopId) {
    try { token = (await app.api.auth.getSession())?.access_token || ''; shop = token ? app.ctx.shopId : ''; } catch { token = ''; }
  }
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 90000);
  try {
    const res = await fetch(AI_URL, {
      method: 'POST', signal: ctl.signal,
      // text/plain: بلا طلب OPTIONS مسبق، كما في وسيط الدفع
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ v: TOOLS_VERSION, tier, input, context, q, device: app.license?.device || '', code, ...(token ? { shop, token } : {}) }),
    });
    const j = await res.json().catch(() => null);
    await saveQuota(j && (j.quota || j));
    // shop: ما وجده الوسيط حين سأل الخادم عن مساعد المحل (on/off/http403…) — يظهر مع رسالة الحد للتشخيص
    if (!j || !j.ok) throw Object.assign(new Error(j?.error || `http ${res.status}`), { code: j?.error || 'network', shop: j?.shop || '' });
    return j;
  } catch (e) {
    if (e.code) throw e;
    throw Object.assign(new Error('network'), { code: 'network' });
  } finally { clearTimeout(t); }
}

const ERRORS = {
  'daily limit': 'انتهت أسئلة المساعد الذكي المجانية لليوم — الأسئلة المعتادة تُجاب من الجهاز حتى الغد.',
  'too long': 'الطلب أطول مما أستطيع الآن — قسّمه لطلبات أقصر.',
  busy: 'المساعد مشغول الآن — حاول بعد قليل.',
  network: 'تعذّر الاتصال بالمساعد — تأكد من الإنترنت.',
};
export const errorText = (code, shop = '') => (ERRORS[code] || 'المساعد غير متاح الآن — حاول بعد قليل.') + (code === 'daily limit' && shop && shop !== 'off' ? ` (رمز: ${shop})` : '');

/**
 * يسأل المساعد. past: آخر أسئلة وأجوبة [{ q, text }] لمتابعة الحديث («وأم محمد؟»).
 * يرجع { text, drafts, tier, escalated }.
 */
export async function ask(question, { past = [], now = new Date(), onStage = () => {}, voice = false } = {}) {
  const code = app.shop?.base_currency || 'ILS';
  const context = contextText({
    now, shop: app.shop?.name || '', currency: `${CURRENCIES[code]?.name || code} (${CURRENCIES[code]?.symbol || code})`,
    role: !app.staff || app.user?.owner ? 'owner' : 'staff', can: (p) => app.can(p), voice,
    features: featureNames(),
  });
  const start = [
    ...past.slice(-4).flatMap((x) => [{ role: 'user', content: x.q }, { role: 'assistant', content: pastText(x) }]),
    { role: 'user', content: question },
  ];

  // رقم السؤال: الوسيط يعدّ الأسئلة لا النداءات، والتحويل للنموذج الأقوى يبقى السؤال نفسه
  const qid = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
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
