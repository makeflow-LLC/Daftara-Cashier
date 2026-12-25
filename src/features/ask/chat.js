// محادثة «محاسبك الافتراضي»: اكتب سؤالك أو طلبك، أو اضغط الميكروفون وقُله (core/voice.js).
// المحادثة واحدة في التطبيق كله: صفحتها (ask.js) وورقتها فوق أي صفحة (bubble.js) تعرضان الحديث نفسه.
// مع الإنترنت يجيب المساعد الذكي (agent.js): يفهم العامية والطلبات، ويجهّز مسودات يؤكدها المستخدم (drafts.js).
// بلا إنترنت، أو إن أوقفه المستخدم، يجيب المحرك المحلي (answer.js) عن الأسئلة المعتادة وبياناتك لا تخرج.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button } from '../../ui/components.js';
import { navigate } from '../../core/router.js';
import { app } from '../../core/app.js';
import { EXAMPLES, AI_EXAMPLES, speakable } from '../../domain/ask.js';
import { confirmWord } from '../../domain/assistant.js';
import { pageChips } from '../../domain/coach.js';
import { answer } from './answer.js';
import { ask as askAi, aiAvailable, errorText, quota, spentToday, canSuggest, AI_KEY } from './agent.js';
import { AI_FREE_PER_DAY } from '../../domain/license.js';
import { draftCard, confirmDraft, draftError } from './drafts.js';
import { canListen, listen as hear, stopListening, liveListening } from '../../core/voice.js';
import { toast } from '../../ui/overlay.js';
import { formatMoney } from '../../domain/currency.js';
import { readNotice } from '../../domain/reading.js';
import { openPhotoReader } from './reader.js';
import { sendToPurchase } from '../inventory/read-invoice.js';
import { sendToMatch } from '../transfers/match.js';

let history = []; // المحادثة تبقى بعد إغلاق التطبيق أيضًا (آخر 20 سؤالًا)، حتى «محادثة جديدة»
let restored = false;
let busy = false;   // سؤال ينتظر جوابه
let turn = 0;       // «محادثة جديدة» تزيده: جواب وصل لسؤال من محادثة قديمة يُترك
let current = null; // المحادثة المعروضة الآن (صفحة أو ورقة) لتُرسم حين يصل الجواب
const repaint = () => { if (current) current.paint(); };
const SPEAK_KEY = 'ask:speak';
const HISTORY_KEY = 'ask:history';

/** ما يُحفظ من المحادثة: النص والأزرار، والمسودات بعنوانها وحالها فقط (غير المؤكدة تنتهي مع إغلاق التطبيق). */
function saveHistory() {
  const lite = history.filter((x) => x.a).slice(-20).map((x) => ({
    q: x.q, voice: !!x.voice,
    a: {
      text: x.a.text, note: x.a.note || null, unknown: !!x.a.unknown, rows: (x.a.rows || []).map((r) => ({ title: r.title, sub: r.sub || null, end: r.end || null, tone: r.tone || null, route: r.route || null, ask: !!r.ask })),
      route: x.a.route || null, routeLabel: x.a.routeLabel || null, links: x.a.links || [],
      drafts: (x.a.drafts || []).map((d) => ({ kind: d.kind, title: d.title, warnings: d.warnings || [], facts: d.facts || [], preview: d.preview || null, state: d.state || 'pending', data: { lines: (d.data?.lines || []).map((l) => ({ name: l.name, qty: l.qty, price: l.price ?? 0, cost: l.cost ?? null })), total: d.data?.total || 0, discount: d.data?.discount || 0, payment: d.data?.payment || null } })),
    },
  }));
  return app.meta.set(HISTORY_KEY, lite).catch((e) => console.warn(e));
}
async function restoreHistory() {
  if (restored) return;
  restored = true;
  if (history.length) return;
  const saved = await app.meta.get(HISTORY_KEY).catch(() => null);
  if (Array.isArray(saved)) history = saved.map((x) => ({ ...x, a: { ...x.a, drafts: (x.a.drafts || []).map((d) => ({ ...d, state: d.state === 'pending' ? 'expired' : d.state })) } }));
}

/** ما يُكتب تحت السؤال والمساعد يعمل، حسب الأداة التي يستعملها. */
function stageText(s) {
  if (s === 'smart') return 'أراجع طلبك بدقة أكبر…';
  if (s.startsWith('draft_')) return 'أجهّز لك المسودة…';
  if (s === 'how_to') return 'أراجع دليل التطبيق…';
  if (s === 'open_screen') return 'أجهّز لك الزر…';
  if (/customer|debt/.test(s)) return 'أراجع حسابات الزبائن…';
  if (/supplier/.test(s)) return 'أراجع حسابات التجار…';
  if (/product|stock/.test(s)) return 'أبحث في الأصناف والمخزون…';
  if (/sales|invoice|top|staff|health|expenses|cash/.test(s)) return 'أحسب من دفاترك…';
  return 'أبحث في دفاترك…';
}

/** صوت عربي على الجهاز للقراءة؟ */
function arabicVoice() {
  const s = globalThis.speechSynthesis;
  if (!s || !globalThis.SpeechSynthesisUtterance) return null;
  return s.getVoices().find((v) => /^ar/i.test(v.lang)) || null;
}
function speak(text) {
  const v = arabicVoice();
  if (!v) return false;
  const u = new SpeechSynthesisUtterance(speakable(text));
  u.voice = v; u.lang = v.lang; u.rate = 1;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
  return true;
}
/** نص المساعد: **عريض** وسطور «- » كقائمة، بلا HTML من النموذج. */
function richText(text) {
  const inline = (line) => String(line).split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part) => (/^\*\*[^*]+\*\*$/.test(part) ? h('strong', null, part.slice(2, -2)) : part));
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  return h('div', { class: 'ask-text' }, ...lines.map((l) => (/^[-•*]\s+/.test(l) ? h('div', { class: 'ask-li' }, '• ', ...inline(l.replace(/^[-•*]\s+/, ''))) : h('p', null, ...inline(l.replace(/^#+\s*/, ''))))));
}

/**
 * محادثة جاهزة للعرض: { log, bar, tools, examples, strip, settings, voiceBox, hint, start, destroy }.
 * tools: السطر الثابت أعلاها — الباقي من أسئلة اليوم، و«محادثة جديدة».
 * page: الصفحة التي فُتحت فوقها { id, title, subject } — تصل للمساعد مع السؤال، ومنها اقتراحات الشريط. null في صفحة المحادثة.
 * onHelp: زر «اشرح لي هذه الصفحة» في الشريط.
 */
export function createChat({ page = null, onHelp = null } = {}) {
  const log = h('div', { class: 'ask-log', 'aria-live': 'polite' });
  const q = h('textarea', { class: 'input ask-input', rows: 1, placeholder: 'اكتب سؤالك…', enterkeyhint: 'send' });
  const send = h('button', { class: 'btn btn-primary ask-send', type: 'button', 'aria-label': 'اسأل', onclick: () => submit() }, icon('send', 22));
  const mic = h('button', { class: 'btn btn-outline ask-mic', type: 'button', 'aria-label': 'اسأل بالصوت', hidden: true, onclick: () => (listening ? stopListening() : listen()) }, icon('mic', 24));
  const photoBtn = h('button', { class: 'btn btn-outline ask-photo', type: 'button', 'aria-label': 'أرِه صورة: فاتورة أو إشعار تحويل', title: 'صورة فاتورة أو إشعار', onclick: () => openPhoto() }, icon('camera', 24));
  const heard = h('div', { class: 'ask-heard', hidden: true, 'aria-live': 'polite' });
  const hint = h('p', { class: 'ask-hint muted small' });
  let speakOn = false;
  const speakBtn = h('button', { class: 'chip', type: 'button', onclick: async () => { speakOn = !speakOn; await app.meta.set(SPEAK_KEY, speakOn); paintSpeak(); } });
  const paintSpeak = () => { fill(speakBtn, speakOn ? '🔊 القراءة بالصوت: تعمل' : '🔈 القراءة بالصوت: متوقفة'); speakBtn.classList.toggle('on', speakOn); };
  const voiceBox = h('div', { class: 'ask-voice' });
  // المساعد الذكي: يعمل ما لم يوقفه المستخدم
  let aiOn = true;
  let spent = false; // انتهت أسئلة اليوم: لا اقتراحات من المساعد
  const aiBtn = h('button', { class: 'chip', type: 'button', onclick: async () => { aiOn = !aiOn; await app.meta.set(AI_KEY, aiOn); paintAi(); } });
  const aiNote = h('p', { class: 'muted small ask-privacy' });
  const aiQuota = h('div', { class: 'ask-quota' });
  // من يستطيع الشراء من التطبيق (ليست نسخة Google Play) يرى زر التفعيل
  const canBuy = () => !app.license?.hasBilling;
  const quotaLine = h('span', { class: 'chat-left' }); // «باقي لك اليوم 7» في رأس الورقة
  async function paintQuota() {
    const was = spent;
    spent = await spentToday();
    if (was !== spent) { paintExamples(); paintStrip(); if (spent) paint(); }
    fill(quotaLine);
    if (!aiOn) { fill(aiQuota); return; }
    if (app.license?.aiOnUntil) { fill(aiQuota, h('span', { class: 'small' }, '✓ المساعد الذكي في اشتراكك — اسأل بلا حد')); return; }
    const qt = await quota();
    const daily = app.license?.aiDaily || 0; // باقة من لوحة الإدارة
    if ((qt && qt.ai) || daily === Infinity) { fill(aiQuota, h('span', { class: 'small' }, '✓ المساعد الذكي مفعّل لمحلك — اسأل بلا حد')); return; }
    // الباقة وصلت بعد آخر جواب من الوسيط: ما قاله عن الباقي قديم
    const known = qt && qt.limit >= daily;
    const max = Math.max(daily, known ? qt.limit : AI_FREE_PER_DAY);
    const left = known ? qt.left : max;
    // قبل أول سؤال اليوم لا نعرف العدد بعد (قد يكون المساعد مفعّلًا للمحل من حساب صاحبه): لا نقول رقمًا نخمّنه
    if (known) fill(quotaLine, left > 0 ? `باقي لك اليوم ${left}` : 'انتهت أسئلة اليوم');
    fill(aiQuota,
      h('span', { class: 'small' }, left > 0 ? `${max > AI_FREE_PER_DAY ? `باقة محلك من أسئلة المساعد الذكي: ${max} يوميًا` : `${AI_FREE_PER_DAY} أسئلة مجانية يوميًا للمساعد الذكي`} — ${known ? `باقي لك اليوم ${left}` : 'والأسئلة المعتادة بلا حد'}` : 'انتهت أسئلة المساعد الذكي لليوم — تُجاب أسئلتك من الجهاز'),
      canBuy() ? h('button', { class: 'btn-link', type: 'button', onclick: () => navigate('/subscribe') }, 'فعّله بلا حد') : null);
  }
  const paintAi = () => {
    paintQuota();
    fill(aiBtn, aiOn ? '🤖 المساعد الذكي: يعمل' : '🤖 المساعد الذكي: متوقف'); aiBtn.classList.toggle('on', aiOn);
    fill(aiNote, aiOn ? 'يفهم كلامك العادي، يجيب عن كل ما في دفاترك، ويجهّز لك أي تسجيل لتؤكده أنت بضغطة أو بكلمة «أكّد». بلا إنترنت يجيب عن الأسئلة المعتادة.' : 'يجيب عن الأسئلة المعتادة فقط.');
    paintExamples();
  };
  const examples = h('div', { class: 'ask-examples' });
  function paintExamples() {
    const chip = (e) => h('button', { class: 'chip', type: 'button', onclick: () => submit(e) }, e);
    if (history.length) { fill(examples); return; }
    // انتهت أسئلة اليوم: الأسئلة التي يجيب عنها الجهاز وحده فقط
    fill(examples, ...(aiOn && !spent
      ? AI_EXAMPLES.map((g) => h('div', { class: 'ask-ex-group' }, h('span', { class: 'ask-ex-title' }, g.title), h('div', { class: 'chips' }, ...g.items.map(chip))))
      : [h('div', { class: 'chips' }, ...EXAMPLES.map(chip))]));
  }
  // شريط الصفحة (في الورقة): الشرح، ثم أسئلة وطلبات تناسبها. السؤال يُرسل، والطلب يُكتب لتعدّل اسمه ومبلغه أولًا
  const strip = h('div', { class: 'chat-strip' });
  let stripOn = !!page;
  async function paintStrip() {
    if (!stripOn) { fill(strip); return; }
    const can = await canSuggest();
    if (!stripOn) return;
    fill(strip,
      onHelp ? h('button', { class: 'chip chat-help', type: 'button', onclick: onHelp }, icon('help', 18), 'اشرح لي هذه الصفحة') : null,
      ...(can ? pageChips(page.id, (p) => app.can(p)) : []).map((c) => h('button', { class: 'chip', type: 'button', onclick: () => (c.kind === 'ask' ? submit(c.text) : write(c.text)) }, c.kind === 'task' ? icon('edit', 16) : null, c.text)));
  }
  app.meta.get(AI_KEY).then((v) => { aiOn = v !== false; paintAi(); });
  app.meta.get(SPEAK_KEY).then((v) => { speakOn = !!v; paintSpeak(); });
  // الأصوات تُحمّل بعد لحظة في بعض المتصفحات
  const showVoice = () => fill(voiceBox, arabicVoice() ? speakBtn : null);
  showVoice();
  if (globalThis.speechSynthesis) speechSynthesis.onvoiceschanged = showVoice;

  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  // خانة فارغة: صورة وميكروفون. فيها كلام: «أرسل» وحده، فتتسع للكتابة على الجوال الصغير
  const grow = () => { q.style.height = 'auto'; q.style.height = `${Math.min(120, q.scrollHeight)}px`; bar.classList.toggle('typed', !!q.value.trim()); };
  q.addEventListener('input', grow);
  /** يكتب في الخانة ولا يرسل: المستخدم يغيّر الاسم والمبلغ أولًا. */
  function write(text) { q.value = text; grow(); q.focus(); q.setSelectionRange(text.length, text.length); }

  const bar = h('div', { class: 'ask-bar' }, heard, photoBtn, q, mic, send);
  // ظاهر دائمًا أعلى المحادثة مهما طالت
  const newBtn = h('button', { class: 'chat-new', type: 'button', onclick: () => newChat() }, icon('plus', 18), h('span', null, 'محادثة جديدة'));

  const tools = h('div', { class: 'chat-tools' }, quotaLine, newBtn);

  /** يبدأ من أول. السابقة ترجع بـ«تراجع»، وجواب لم يصل بعد يُترك. */
  function newChat() {
    turn++; busy = false;
    dropHeard();
    if (globalThis.speechSynthesis) speechSynthesis.cancel();
    const old = history.filter((x) => x.a);
    history = [];
    saveHistory();
    if (page) { stripOn = true; paintStrip(); }
    repaint();
    if (old.length) toast('بدأت محادثة جديدة', { kind: 'ok', undo: () => { history = [...old, ...history].slice(-20); saveHistory(); repaint(); } });
    q.focus();
  }

  const paint = () => {
    paintExamples();
    const lastItem = history[history.length - 1];
    fill(log,
      ...history.map((x) => [
        h('div', { class: 'ask-q' }, x.voice ? '🎤 ' : null, x.q),
        x.a ? answerCard(x.a, x === lastItem) : h('div', { class: 'ask-a ask-wait' }, h('span', { class: 'ask-dots' }, h('i'), h('i'), h('i')), h('span', { class: 'muted' }, x.stage || 'لحظة…')),
      ]).flat());
    const last = log.lastElementChild;
    if (last) last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  function answerCard(a, isLast = false) {
    return h('div', { class: `ask-a ${a.unknown ? 'ask-unknown' : ''}` },
      a.note ? h('p', { class: 'muted small' }, a.note) : null,
      richText(a.text),
      ...(a.drafts || []).map((d) => draftCard(d, saveHistory)),
      a.rows && a.rows.length ? h('div', { class: 'list ask-rows' }, ...a.rows.map((r) => {
        const go = r.ask ? () => submit(r.title) : r.route ? () => navigate(r.route) : null;
        return h(go ? 'button' : 'div', { class: `row ${r.tone ? `row-${r.tone}` : ''} ${go ? 'row-tap' : ''}`, type: go ? 'button' : null, onclick: go },
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.title), r.sub ? h('span', { class: 'row-sub' }, r.sub) : null),
          r.end ? h('span', { class: 'row-end num' }, r.end) : null);
      })) : null,
      h('div', { class: 'ask-actions' },
        a.route ? button(`افتح ${a.routeLabel || ''}`.trim(), { kind: 'outline', size: 'sm', onclick: () => navigate(a.route) }) : null,
        ...(a.links || []).map((l) => button(l.label.startsWith('شرح') || l.label.startsWith('افتح') ? l.label : `افتح ${l.label}`, { kind: 'outline', size: 'sm', onclick: () => navigate(l.route) })),
        a.upgrade && canBuy() ? button('فعّل المساعد بلا حد', { kind: 'primary', size: 'sm', onclick: () => navigate('/subscribe') }) : null,
        arabicVoice() ? h('button', { class: 'btn btn-text', type: 'button', onclick: () => speak(a.text) }, '🔊 اقرأ') : null),
      // اقتراحات للمتابعة بضغطة (آخر جواب فقط)
      isLast && !spent && (a.suggestions || []).length ? h('div', { class: 'chips ask-next' }, ...a.suggestions.map((sg) => h('button', { class: 'chip', type: 'button', onclick: () => submit(sg) }, sg))) : null);
  }

  /** «أكّد» أو «الغِ» بالكلام أو الكتابة على المسودة المعروضة: تُنفَّذ هنا بلا سؤال المساعد. يرجع جوابًا أو null. */
  async function quickConfirm(t) {
    const w = confirmWord(t);
    const last = history[history.length - 1];
    const pending = w && last && last.a ? (last.a.drafts || []).filter((d) => !d.state) : [];
    if (!pending.length) return null;
    if (pending.length > 1) return { text: `عندك ${pending.length} مسودات — اضغط «${w === 'yes' ? 'تأكيد' : 'إلغاء'}» على التي تريدها.` };
    const d = pending[0];
    if (w === 'no') { d.state = 'cancelled'; d.onchange?.(); return { text: `أُلغيت: ${d.title}.` }; }
    try {
      const msg = await confirmDraft(d);
      return msg ? { text: `✓ ${msg}.` } : null;
    } catch (e) { console.error(e); return { text: draftError(e) }; }
  }

  async function submit(text = q.value, { voice = false } = {}) {
    const t = String(text || '').trim();
    if (!t || busy) return;
    busy = true;
    const mine = ++turn;
    q.value = ''; grow();
    stripOn = false; paintStrip();
    const quick = await quickConfirm(t);
    if (mine !== turn) return; // بدأ محادثة جديدة قبل أن يصل الجواب
    const item = { q: t, a: quick, voice };
    history = [...history, item].slice(-20);
    repaint();
    if (quick) { busy = false; saveHistory(); if (speakOn) speak(quick.text); return; }
    try {
      if (aiOn && await aiAvailable()) {
        const past = history.filter((x) => x !== item && x.a && x.a.text).map((x) => ({ q: x.q, text: x.a.text, drafts: x.a.drafts || [] }));
        try {
          item.a = await askAi(t, { past, voice, page, onStage: (s) => { item.stage = stageText(s); if (mine === turn) repaint(); } });
        } catch (e) {
          // المساعد تعذّر: الأسئلة المعتادة تجاب من الجهاز
          console.warn(e);
          const local = await answer(t);
          item.a = local.unknown ? { text: errorText(e.code, e.shop) } : { ...local, note: errorText(e.code, e.shop) };
          if (e.code === 'daily limit') item.a.upgrade = true;
        }
      } else item.a = await answer(t);
    } catch (e) { console.error(e); item.a = { text: 'تعذّر حساب الإجابة — حاول مرة أخرى.' }; }
    if (mine !== turn) return;
    busy = false;
    repaint();
    saveHistory();
    if (current) current.paintQuota();
    if (speakOn) speak(item.a.text);
  }

  /** صورة: المساعد يعرف وحده هل هي فاتورة تاجر أم إشعار تحويل أم كشف حساب، ويفتح شاشتها جاهزة للمراجعة. */
  function openPhoto() {
    if (busy || listening) return;
    openPhotoReader({ want: 'auto', title: 'أرِ المساعد صورة', hint: 'فاتورة من تاجر، إشعار تحويل بنكي أو محفظة، أو كشف حساب — ورقًا أو من شاشة جوال.', onRead: async (r) => {
      const say = (a) => { history = [...history, { q: '📷 صورة', a }].slice(-20); repaint(); saveHistory(); paintQuota(); };
      const { reading } = r;
      if (reading.kind === 'invoice') {
        if (!app.can('purchases')) { say({ text: 'هذه فاتورة شراء، وإدخالها ليس من صلاحياتك.' }); return; }
        say({ text: 'قرأت فاتورة الشراء وفتحتها لك للمراجعة.', links: [{ label: 'شراء بضاعة', route: '/inventory/purchase' }] });
        sendToPurchase(r);
      } else if (reading.kind === 'statement') {
        if (!app.can('cash')) { say({ text: 'هذا كشف حساب، ومطابقته ليست من صلاحياتك.' }); return; }
        say({ text: 'قرأت كشف الحساب وفتحت مطابقته مع تحويلاتك.', links: [{ label: 'التحويلات', route: '/transfers' }] });
        sendToMatch(reading);
      } else if (reading.kind === 'notice') {
        const n = readNotice(reading.notice, { base: app.shop?.base_currency || 'ILS', hash: r.images[0]?.hash });
        if (!n) { say({ text: `هذا إشعار تحويل لكن لم أقرأ رقمه ولا مبلغه. ${reading.problem || 'صوّره أقرب.'}`, unknown: true }); return; }
        const c = await app.transfers.check(n);
        const mark = { stop: '⛔', warn: '⚠️', ok: 'ℹ️' };
        const facts = [n.amount ? `المبلغ **${formatMoney(n.amount, n.currency)}**` : null, n.ref ? `الرقم المرجعي ${n.ref}` : null, n.sender ? `المرسل ${n.sender}` : null, n.day ? `بتاريخ ${n.day.split('-').reverse().join('/')}${n.time ? ` ${n.time}` : ''}` : null, n.to ? `إلى ${n.to}` : null].filter(Boolean);
        say({ text: [`إشعار تحويل: ${c.level === 'stop' ? '**لا تقبله قبل أن تتأكد**' : 'لم يُستعمل من قبل في المحل'}`, ...facts.map((f) => `- ${f}`), ...c.flags.map((f) => `- ${mark[f.level]} ${f.text}`), 'تأكد من وصول المبلغ في حسابك: الصورة قد تُزوَّر.'].join('\n'), links: app.can('cash') ? [{ label: 'التحويلات', route: '/transfers' }] : [] });
      } else say({ text: `لم أجد في الصورة فاتورة ولا إشعار تحويل. ${reading.problem || 'صوّرها كاملة وواضحة.'}`, unknown: true });
    } });
  }

  let listening = false, dropped = false;
  /** يوقف الميكروفون ولا يرسل ما سمعه (أُغلقت المحادثة أو بدأت غيرها). */
  function dropHeard() { if (listening) { dropped = true; stopListening(); } }
  async function listen() {
    if (listening || busy) return;
    listening = true; dropped = false; mic.classList.add('on');
    const live = liveListening();
    // الكلام يظهر مكتوبًا وأنت تتكلم، والاستماع لا يقطع عند السكتات القصيرة: «أرسل» (أو الميكروفون ثانية) ينهي ويرسل
    const done = h('button', { class: 'btn btn-primary btn-sm ask-heard-send', type: 'button', onclick: () => stopListening() }, icon('check', 18), h('span', null, 'أرسل'));
    const bar = (p) => fill(heard, h('span', { class: 'ask-heard-dot' }), p ? h('span', { class: 'ask-heard-text' }, p) : h('span', { class: 'ask-heard-text muted' }, 'أسمعك… خذ راحتك، واضغط «أرسل» حين تنتهي'), done);
    if (live) { heard.hidden = false; bar(''); }
    try {
      const t = await hear({
        onPartial: (p) => { if (live && p) bar(p); },
        onState: (st, level) => {
          if (st === 'level') mic.style.setProperty('--mic-level', String(level));
          else if (live) heard.classList.toggle('done', st === 'processing');
        },
      });
      if (dropped) return;
      if (t) submit(t, { voice: true }); else toast('لم أسمع شيئًا — اضغط الميكروفون وتكلّم');
    } catch (e) {
      if (dropped) return;
      toast(e.code === 'denied' ? 'اسمح للتطبيق باستعمال الميكروفون ثم حاول' : e.code === 'network' ? 'التعرّف على الكلام يحتاج الإنترنت الآن — اكتب سؤالك' : 'الإدخال بالصوت غير متاح على هذا الجهاز — اكتب سؤالك', { kind: 'error' });
    } finally { listening = false; mic.classList.remove('on'); mic.style.removeProperty('--mic-level'); heard.hidden = true; heard.classList.remove('done'); fill(heard); }
  }

  const self = {
    log, bar, tools, examples, strip, hint,
    settings: h('div', { class: 'ask-ai' }, aiBtn, aiNote, aiQuota),
    voiceBox,
    paint, paintQuota,
    /**
     * بعد وضعها في الصفحة. ask: سؤال يُرسل فورًا. draft: طلب يُكتب ليُراجع. talk: يفتح الميكروفون.
     * focus: المؤشر في الخانة إن كانت المحادثة فارغة.
     */
    async start({ ask = null, draft = null, talk = false, focus = true } = {}) {
      current = self;
      paint(); paintStrip();
      const [yes] = await Promise.all([canListen(), restoreHistory()]);
      if (current !== self) return;
      paint();
      mic.hidden = !yes; bar.classList.toggle('can-mic', yes);
      fill(hint, yes ? '🎤 اضغط الميكروفون وتكلّم — لا يقطعك في السكتات القصيرة، ويرسل وحده بعد 3 ثوانٍ من السكوت (أو اضغط «أرسل»). قل «أكّد» لتأكيد المسودة.' : '🎤 للسؤال بالصوت: اضغط ميكروفون لوحة المفاتيح وتكلّم.');
      if (ask) submit(ask);
      else if (draft) write(draft);
      else if (yes && talk) listen();
      else if (focus && !history.length) setTimeout(() => { if (current === self) q.focus(); }, 300);
    },
    destroy() { dropHeard(); if (current === self) current = null; },
  };
  return self;
}
