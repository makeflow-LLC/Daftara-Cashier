// «محاسبك الافتراضي» في كل صفحة: وجه صغير عائم يفتح المحادثة فوق الصفحة (ask.js)، وفقاعة اقتراح تخرج منه أحيانًا.
// بلطف: بعد ثوانٍ من الهدوء، ولا تقاطع بيعًا ولا كتابة ولا نافذة مفتوحة، وتنطوي وحدها، ومرات قليلة في اليوم
// (القواعد والنصوص في domain/coach.js). ولا تخرج إن انتهت أسئلة اليوم أو توقف المساعد أو انقطع الإنترنت.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { isWide } from '../../ui/wide.js';
import { app } from '../../core/app.js';
import { navigate, onRoute } from '../../core/router.js';
import { canListen } from '../../core/voice.js';
import { localDay } from '../../domain/offers.js';
import { topicForPath } from '../../domain/guide.js';
import { COACH, COACH_NAME, INTRO, pickHint, liveHintFor, hintState, hintDelay, hintShown, hintEnded } from '../../domain/coach.js';
import { readPrefs } from '../settings/settings.js';
import { openHelpSheet } from '../help/sheet.js';
import { openAssistant, canAsk } from './ask.js';
import { canSuggest } from './agent.js';
import { coachFace } from './face.js';

const HIDE = ['/ask', '/lock', '/account/required']; // المحادثة نفسها، وشاشتان بلا تنقّل
const BARS = '#chrome .tabbar, #view .paybar, #view .sticky-save, #view .remind-bar, #view .chat-bar, #view .st-foot'; // أشرطة ثابتة أسفل الشاشة
const SIZE = 56;
const HINTS = 'cashier-coach';     // حال الاقتراحات على هذا الجهاز
const PLACE = 'cashier-coach-at';  // أين وضعه المستخدم { side, up }
const DAY = 86400000;

const load = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } };
const store = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* وضع خاص */ } };
const here = () => ((location.hash || '#/').slice(1) || '/').split('?')[0];
const isField = (el) => !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '') && !/^(checkbox|radio|button)$/.test(el.type || '');

/** ما في الدفاتر الآن مما يخص هذه الصفحة (لاقتراح حيّ)، حسب صلاحيات المستخدم. */
async function factsFor(id) {
  if ((id === 'home' || id === 'inventory') && app.can('purchases')) return { soon: (await app.inventory.assistant()).soon.length };
  if (id === 'customers' && app.can('see_debts')) {
    const old = new Date(Date.now() - 30 * DAY).toISOString();
    return { late: (await app.customers.list()).filter((c) => c.balance > 0 && c.oldestUnpaidAt && c.oldestUnpaidAt < old).length };
  }
  if (id === 'cash' && app.can('cash')) { const s = await app.cash.openSession(); return { oldDrawer: !!s && localDay(new Date(s.opened_at)) < localDay() }; }
  if (id === 'products' && app.can('purchases') && app.can('see_profit')) return { noCost: (await app.products.list()).filter((p) => !(p.cost_price > 0)).length };
  return {};
}

export function mountBubble(root) {
  const btn = h('button', { class: 'coach-btn', type: 'button', 'aria-label': `${COACH_NAME}: اسأل أو اطلب مساعدة`, title: COACH_NAME }, coachFace(42));
  const tip = h('div', { class: 'coach-tip', role: 'status', 'aria-live': 'polite', hidden: true });
  const el = h('div', { class: 'coach', hidden: true }, tip, btn);
  root.append(el);

  let base = 0;                          // ارتفاع الشريط السفلي تحته
  let at = { side: isWide() ? 'left' : 'right', up: 14, ...load(PLACE) };
  let shown = null;                      // الاقتراح المعروض { how: دالة إنهائه }
  let timer = null, stay = null;
  let quietAt = Date.now();

  // ---------- المكان: فوق أي شريط سفلي، وحيث سحبه المستخدم ----------
  function place() {
    if (el.hidden) return;
    const x0 = at.side === 'right' ? innerWidth - SIZE - 12 : 12;
    base = 0;
    for (const b of document.querySelectorAll(BARS)) {
      const r = b.getBoundingClientRect();
      if (r.height && r.bottom >= innerHeight - 30 && r.right > x0 && r.left < x0 + SIZE) base = Math.max(base, innerHeight - r.top);
    }
    const max = Math.max(14, innerHeight - base - SIZE - 80);
    el.style.bottom = `${Math.round(base + Math.min(at.up, max))}px`;
    el.classList.toggle('left', at.side === 'left');
    el.classList.toggle('high', at.up > max / 2); // مكانه عالٍ: الفقاعة تخرج تحته لا فوقه
  }
  let placing = null, settled = null;
  // مرتان: فور التغيّر، وبعد حركة دخول الصفحة (أثناءها يكون الشريط الثابت في غير مكانه)
  const placeSoon = () => { clearTimeout(placing); clearTimeout(settled); placing = setTimeout(place, 80); settled = setTimeout(place, 500); };
  new MutationObserver(placeSoon).observe(document.getElementById('view'), { childList: true, subtree: true });
  window.addEventListener('resize', placeSoon);

  function refresh() {
    el.hidden = !(canAsk() && readPrefs().bubble !== false && !HIDE.includes(here()));
    // مساحة في آخر الصفحة حتى يُمرَّر آخر سطر من تحته (المحادثة بين الموظفين لها شريطها)
    document.body.classList.toggle('has-coach', !el.hidden && here() !== '/chat');
    place(); placeSoon();
  }

  // ---------- السحب ----------
  let drag = null, dragged = false;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    drag = { x: e.clientX, y: e.clientY, on: false }; dragged = false;
    try { btn.setPointerCapture(e.pointerId); } catch { /* */ } // الفأرة قد تسبق الوجه وتخرج منه
  });
  btn.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.on) {
      if (Math.hypot(dx, dy) < 9) return;
      drag.on = true; hide('ignored'); el.classList.add('drag');
    }
    el.style.transform = `translate(${dx}px,${dy}px)`;
  });
  const drop = (e) => {
    if (!drag) return;
    const was = drag; drag = null;
    if (!was.on) return;
    dragged = true;
    const r = btn.getBoundingClientRect();
    el.classList.remove('drag'); el.style.transform = '';
    if (e.type === 'pointerup') {
      at = { side: r.left + r.width / 2 > innerWidth / 2 ? 'right' : 'left', up: at.up };
      place(); // الشريط السفلي قد يختلف في الجهة الأخرى
      at.up = Math.max(8, Math.round(innerHeight - r.bottom - base));
      store(PLACE, at);
    }
    place();
  };
  btn.addEventListener('pointerup', drop);
  btn.addEventListener('pointercancel', drop);
  btn.addEventListener('lostpointercapture', drop);
  btn.addEventListener('click', () => {
    if (dragged) { dragged = false; return; }
    feedback.tap(); hide('used'); openAssistant();
  });

  // ---------- لا يعترض الطريق ----------
  const touched = () => { quietAt = Date.now(); };
  for (const ev of ['pointerdown', 'keydown', 'input', 'wheel']) document.addEventListener(ev, touched, { capture: true, passive: true });
  let still = null;
  // أثناء التمرير يتنحّى إلى الحافة ويرجع حين تتوقف
  document.addEventListener('scroll', () => {
    touched();
    el.classList.add('aside'); clearTimeout(still);
    still = setTimeout(() => el.classList.remove('aside'), 500);
  }, { capture: true, passive: true });
  // لوحة مفاتيح الجوال تأخذ نصف الشاشة: يختفي حتى تنتهي الكتابة
  const typing = () => el.classList.toggle('typing', !isWide() && isField(document.activeElement));
  document.addEventListener('focusin', typing);
  document.addEventListener('focusout', () => setTimeout(typing, 60));

  // ---------- الاقتراح ----------
  /** لا أحد يعمل الآن: لا لمس ولا كتابة، ولا نافذة أو رسالة ظاهرة، ولا فاتورة نصف مكتوبة. */
  const calm = () => !document.hidden && !el.hidden && Date.now() - quietAt >= COACH.quiet && !(drag && drag.on)
    && !document.querySelector('.sheet-wrap, .app-lock, .toast.show, #view .cart-line')
    && !document.documentElement.classList.contains('scanning')
    && !(isField(document.activeElement) && (!isWide() || document.activeElement.value));

  const state = () => hintState(load(HINTS), localDay());

  function hide(how) {
    if (!shown) return;
    shown = null; clearTimeout(stay);
    const st = hintEnded(state(), how);
    store(HINTS, st);
    tip.classList.remove('show'); el.classList.remove('talking');
    setTimeout(() => { if (!shown) { tip.hidden = true; fill(tip); } }, 200);
    if (how === 'closed' && st.misses >= COACH.misses) toast('تمام، لا اقتراحات أخرى اليوم. لإيقافها دائمًا: الإعدادات ← القفل والأصوات', { ms: 5000 });
  }

  function show(hint, topic, mic) {
    const run = (opts = {}) => {
      feedback.tap(); hide('used');
      if (hint.kind === 'help') openHelpSheet(topic);
      else if (hint.route) navigate(hint.route);
      else openAssistant({ ask: hint.kind === 'ask' ? hint.value : null, draft: hint.draft || (hint.kind === 'task' && hint.value ? hint.value : null), ...opts });
    };
    fill(tip,
      h('button', { class: 'coach-x', type: 'button', 'aria-label': 'أغلق الاقتراح', onclick: () => hide('closed') }, icon('x', 16)),
      h('button', { class: 'coach-say', type: 'button', onclick: () => run() }, hint.text),
      h('div', { class: 'coach-acts' },
        h('button', { class: 'coach-go', type: 'button', onclick: () => run() }, hint.label),
        mic && hint.kind === 'open' ? h('button', { class: 'coach-go alt', type: 'button', onclick: () => run({ talk: true }) }, icon('mic', 16), 'تكلّم') : null));
    shown = hint;
    store(HINTS, hintShown(state(), topic.id, Date.now(), hint === INTRO));
    tip.hidden = false; place();
    requestAnimationFrame(() => { tip.classList.add('show'); el.classList.add('talking'); });
    const fold = () => { clearTimeout(stay); stay = setTimeout(() => hide('ignored'), COACH.stay); };
    fold();
    // من يقرؤه أو يضع المؤشر عليه لا يُسحب من تحت يده
    tip.onpointerenter = () => clearTimeout(stay);
    tip.onpointerleave = fold;
  }

  function plan() {
    clearTimeout(timer);
    if (el.hidden || readPrefs().hints === false) return;
    const path = here(), topic = topicForPath(path), since = Date.now();
    if (!topic) return;
    const tick = async () => {
      if (here() !== path || el.hidden || shown) return;
      const wait = hintDelay(state(), topic.id, Date.now());
      if (wait === null) return;
      if (wait > 0) { timer = setTimeout(tick, wait + 50); return; }
      const later = () => { if (Date.now() - since < 180000) timer = setTimeout(tick, 1500); };
      if (!calm()) { later(); return; }
      if (!await canSuggest()) return;
      const live = liveHintFor(topic.id, await factsFor(topic.id).catch((e) => { console.warn(e); return {}; }));
      const mic = await canListen();
      if (here() !== path) return;
      if (!calm()) { later(); return; }
      const st = state();
      show(pickHint(topic, st.turn, { seen: st.seen[topic.id] || 0, can: (p) => app.can(p), live }), topic, mic);
    };
    timer = setTimeout(tick, COACH.wait);
  }

  const restart = () => { refresh(); plan(); };
  onRoute(() => { hide('ignored'); typing(); restart(); }); // خانة كان المؤشر فيها ذهبت مع صفحتها
  app.bus.on('coach', restart);
  app.bus.on('user', restart);
  app.bus.on('shop', refresh);
  restart();
}
