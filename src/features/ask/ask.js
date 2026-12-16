// «اسأل دفترة»: اكتب سؤالك أو طلبك (أو قله بميكروفون لوحة المفاتيح).
// مع الإنترنت يجيب المساعد الذكي (agent.js): يفهم العامية والطلبات، ويجهّز مسودات يؤكدها المستخدم (drafts.js).
// بلا إنترنت، أو إن أوقفه المستخدم، يجيب المحرك المحلي (answer.js) عن الأسئلة المعتادة وبياناتك لا تخرج.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button } from '../../ui/components.js';
import { navigate } from '../../core/router.js';
import { app } from '../../core/app.js';
import { EXAMPLES, speakable } from '../../domain/ask.js';
import { answer } from './answer.js';
import { ask as askAi, aiAvailable, errorText, quota, AI_KEY } from './agent.js';
import { AI_FREE_PER_DAY } from '../../domain/license.js';
import { draftCard } from './drafts.js';

let history = []; // المحادثة تبقى ما دام التطبيق مفتوحًا
const SPEAK_KEY = 'ask:speak';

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
/** التعرّف على الكلام في المتصفح (كروم على الحاسوب)؛ على الجوال ميكروفون لوحة المفاتيح يكفي. */
function recognizer() {
  const R = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  if (!R || globalThis.Capacitor?.isNativePlatform?.() || app.info?.flavor === 'desktop') return null;
  const r = new R();
  r.lang = 'ar'; r.interimResults = false; r.maxAlternatives = 1;
  return r;
}

/** نص المساعد: **عريض** وسطور «- » كقائمة، بلا HTML من النموذج. */
function richText(text) {
  const inline = (line) => String(line).split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part) => (/^\*\*[^*]+\*\*$/.test(part) ? h('strong', null, part.slice(2, -2)) : part));
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  return h('div', { class: 'ask-text' }, ...lines.map((l) => (/^[-•*]\s+/.test(l) ? h('div', { class: 'ask-li' }, '• ', ...inline(l.replace(/^[-•*]\s+/, ''))) : h('p', null, ...inline(l.replace(/^#+\s*/, ''))))));
}

export function renderAsk(el) {
  const log = h('div', { class: 'ask-log', 'aria-live': 'polite' });
  const q = h('textarea', { class: 'input ask-input', rows: 1, placeholder: 'اكتب سؤالك…', enterkeyhint: 'send' });
  const send = h('button', { class: 'btn btn-primary ask-send', type: 'button', 'aria-label': 'اسأل', onclick: () => submit() }, icon('send', 22));
  const rec = recognizer();
  const mic = rec ? h('button', { class: 'btn btn-outline ask-mic', type: 'button', 'aria-label': 'اسأل بالصوت', onclick: () => listen() }, icon('mic', 22)) : null;
  let speakOn = false;
  const speakBtn = h('button', { class: 'chip', type: 'button', onclick: async () => { speakOn = !speakOn; await app.meta.set(SPEAK_KEY, speakOn); paintSpeak(); } });
  const paintSpeak = () => { fill(speakBtn, speakOn ? '🔊 القراءة بالصوت: تعمل' : '🔈 القراءة بالصوت: متوقفة'); speakBtn.classList.toggle('on', speakOn); };
  const voiceBox = h('div', { class: 'ask-voice' });
  // المساعد الذكي: يعمل ما لم يوقفه المستخدم
  let aiOn = true;
  const aiBtn = h('button', { class: 'chip', type: 'button', onclick: async () => { aiOn = !aiOn; await app.meta.set(AI_KEY, aiOn); paintAi(); } });
  const aiNote = h('p', { class: 'muted small ask-privacy' });
  const aiQuota = h('div', { class: 'ask-quota' });
  // من يستطيع الشراء من التطبيق (ليست نسخة Google Play) يرى زر التفعيل
  const canBuy = () => !app.license?.hasBilling;
  async function paintQuota() {
    if (!aiOn) { fill(aiQuota); return; }
    if (app.license?.aiUntil) { fill(aiQuota, h('span', { class: 'small' }, '✓ المساعد الذكي في اشتراكك — اسأل بلا حد')); return; }
    const qt = await quota();
    const left = qt && !qt.ai ? qt.left : AI_FREE_PER_DAY;
    fill(aiQuota,
      h('span', { class: 'small' }, left > 0 ? `${AI_FREE_PER_DAY} أسئلة مجانية يوميًا للمساعد الذكي — باقي لك اليوم ${left}` : 'انتهت أسئلة المساعد الذكي المجانية لليوم — تُجاب أسئلتك من الجهاز'),
      canBuy() ? h('button', { class: 'btn-link', type: 'button', onclick: () => navigate('/subscribe') }, 'فعّله بلا حد') : null);
  }
  const paintAi = () => {
    paintQuota();
    fill(aiBtn, aiOn ? '🤖 المساعد الذكي: يعمل' : '🤖 المساعد الذكي: متوقف'); aiBtn.classList.toggle('on', aiOn);
    fill(aiNote, aiOn ? 'يفهم العامية ويجهّز لك البيع والمصاريف والدفعات لتؤكدها. يرسل سؤالك والأرقام اللازمة للجواب فقط إلى خدمة ذكاء اصطناعي (Microsoft Azure) ولا تُحفظ هناك. بلا إنترنت يجيب من الجهاز.' : 'الإجابة من دفاترك على هذا الجهاز فقط، بلا إنترنت — للأسئلة المعتادة.');
  };
  app.meta.get(AI_KEY).then((v) => { aiOn = v !== false; paintAi(); });
  app.meta.get(SPEAK_KEY).then((v) => { speakOn = !!v; paintSpeak(); });
  // الأصوات تُحمّل بعد لحظة في بعض المتصفحات
  const showVoice = () => fill(voiceBox, arabicVoice() ? speakBtn : null);
  showVoice();
  if (globalThis.speechSynthesis) speechSynthesis.onvoiceschanged = showVoice;

  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  q.addEventListener('input', () => { q.style.height = 'auto'; q.style.height = `${Math.min(120, q.scrollHeight)}px`; });

  el.append(header('اسأل دفترة', { back: true }), h('div', { class: 'page ask-page' },
    h('div', { class: 'ask-intro' },
      h('div', { class: 'ask-badge' }, icon('bulb', 28)),
      h('div', null, h('strong', null, 'اسأل عن محلك واطلب بكلامك'), h('p', { class: 'muted small' }, 'المبيعات، الأرباح، الديون، المخزون، المواعيد — أو «سجّل مصروف كهربا 150» و«بيع لأبو خالد 2 سكر دين».'))),
    h('div', { class: 'ask-ai' }, aiBtn, aiNote, aiQuota),
    h('div', { class: 'chips ask-examples' }, ...EXAMPLES.map((e) => h('button', { class: 'chip', type: 'button', onclick: () => submit(e) }, e))),
    log,
    voiceBox,
    h('p', { class: 'ask-hint muted small' }, rec ? '🎤 اضغط الميكروفون واسأل بصوتك.' : '🎤 للسؤال بالصوت: اضغط ميكروفون لوحة المفاتيح وتكلّم.')),
  h('div', { class: 'ask-bar' }, q, mic, send));

  const paint = () => {
    fill(log, ...history.map((x) => [
      h('div', { class: 'ask-q' }, x.q),
      x.a ? answerCard(x.a) : h('div', { class: 'ask-a muted' }, x.stage || 'لحظة…'),
    ]).flat());
    const last = log.lastElementChild;
    if (last) last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  function answerCard(a) {
    return h('div', { class: `ask-a ${a.unknown ? 'ask-unknown' : ''}` },
      a.note ? h('p', { class: 'muted small' }, a.note) : null,
      richText(a.text),
      ...(a.drafts || []).map((d) => draftCard(d)),
      a.rows && a.rows.length ? h('div', { class: 'list ask-rows' }, ...a.rows.map((r) => {
        const go = r.ask ? () => submit(r.title) : r.route ? () => navigate(r.route) : null;
        return h(go ? 'button' : 'div', { class: `row ${r.tone ? `row-${r.tone}` : ''} ${go ? 'row-tap' : ''}`, type: go ? 'button' : null, onclick: go },
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.title), r.sub ? h('span', { class: 'row-sub' }, r.sub) : null),
          r.end ? h('span', { class: 'row-end num' }, r.end) : null);
      })) : null,
      h('div', { class: 'ask-actions' },
        a.route ? button(`افتح ${a.routeLabel || ''}`.trim(), { kind: 'outline', size: 'sm', onclick: () => navigate(a.route) }) : null,
        a.upgrade && canBuy() ? button('فعّل المساعد بلا حد', { kind: 'primary', size: 'sm', onclick: () => navigate('/subscribe') }) : null,
        arabicVoice() ? h('button', { class: 'btn btn-text', type: 'button', onclick: () => speak(a.text) }, '🔊 اقرأ') : null));
  }

  async function submit(text = q.value) {
    const t = String(text || '').trim();
    if (!t) return;
    q.value = ''; q.style.height = 'auto';
    const item = { q: t, a: null };
    history = [...history, item].slice(-20);
    paint();
    try {
      if (aiOn && await aiAvailable()) {
        const past = history.filter((x) => x !== item && x.a && x.a.text).map((x) => ({ q: x.q, text: x.a.text }));
        try {
          item.a = await askAi(t, { past, onStage: (s) => { item.stage = s === 'smart' ? 'أراجع طلبك بدقة أكبر…' : 'أبحث في دفاترك…'; paint(); } });
        } catch (e) {
          // المساعد تعذّر: الأسئلة المعتادة تجاب من الجهاز
          console.warn(e);
          const local = await answer(t);
          item.a = local.unknown ? { text: errorText(e.code) } : { ...local, note: errorText(e.code) };
          if (e.code === 'daily limit') item.a.upgrade = true;
        }
      } else item.a = await answer(t);
    } catch (e) { console.error(e); item.a = { text: 'تعذّر حساب الإجابة — حاول مرة أخرى.' }; }
    paint();
    paintQuota();
    if (speakOn) speak(item.a.text);
  }

  function listen() {
    if (!rec) return;
    mic.classList.add('on');
    rec.onresult = (e) => { const t = e.results?.[0]?.[0]?.transcript; if (t) submit(t); };
    rec.onend = () => mic.classList.remove('on');
    rec.onerror = () => mic.classList.remove('on');
    try { rec.start(); } catch { mic.classList.remove('on'); }
  }

  paint();
  if (!history.length) setTimeout(() => q.focus(), 300);
}

/** شريط «اسأل دفترة» في الرئيسية. */
export function askBar() {
  if (!app.can('reports')) return null;
  return h('button', { class: 'ask-home', type: 'button', onclick: () => navigate('/ask') },
    icon('bulb', 22), h('span', { class: 'row-main' }, h('strong', null, 'اسأل دفترة'), h('span', null, 'كم ربحت هذا الشهر؟ مين أكثر زبون عليه دين؟')), icon('chevron', 20));
}
