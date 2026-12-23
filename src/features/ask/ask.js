// «محاسبك الافتراضي»: صفحة المحادثة (/ask)، وورقتها فوق أي صفحة (openAssistant)، وبطاقته في الرئيسية.
// الورقة لا تترك الصفحة المفتوحة: النموذج نصف المكتوب والسلة يبقيان كما هما تحتها.
import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header } from '../../ui/components.js';
import { openSheet } from '../../ui/overlay.js';
import { isWide } from '../../ui/wide.js';
import { navigate } from '../../core/router.js';
import { app } from '../../core/app.js';
import { canListen } from '../../core/voice.js';
import { COACH_NAME } from '../../domain/coach.js';
import { topicForPath } from '../../domain/guide.js';
import { openHelpSheet } from '../help/sheet.js';
import { createChat } from './chat.js';
import { coachFace } from './face.js';

let voiceNext = false; // فُتحت الصفحة من زر «تكلّم» في الرئيسية: نبدأ الاستماع فورًا
/** يفتح المحادثة ويبدأ الاستماع. */
export function askByVoice() { voiceNext = true; navigate('/ask'); }

/** من يحق له أن يسأل المساعد عن المحل (صلاحية التقارير، كصفحة /ask). */
export const canAsk = () => !!app.ctx.shopId && !app.locked && !app.account?.required && app.can('reports');

export function renderAsk(el) {
  const chat = createChat();
  const top = header(COACH_NAME, { back: true });
  top.classList.add('ask-top');
  top.append(chat.tools); // داخل الشريط العلوي الثابت: لا يغيب مهما طالت المحادثة
  el.append(top, h('div', { class: 'page ask-page' },
    h('div', { class: 'ask-intro' },
      coachFace(56, 'on-brand'),
      h('div', null, h('strong', null, 'اسأل عن محلك واطلب بكلامك'), h('p', { class: 'muted small' }, 'كل ما في دفاترك: المبيعات، الأرباح، كشوف الحساب، المخزون، المواعيد — وسجّل بكلامك: مصروف، دفعة، بيع، جرد، إغلاق صندوق… وأنت تؤكد.'))),
    chat.settings, chat.examples, chat.log, chat.voiceBox, chat.hint),
  chat.bar);
  const talk = voiceNext; voiceNext = false;
  chat.start({ talk });
  return chat.destroy;
}

const here = () => ((location.hash || '#/').slice(1) || '/').split('?')[0];
/** الصفحة المفتوحة كما يراها المساعد: عنوانها، والزبون أو التاجر الذي تخصه. */
function pageNow() {
  const topic = topicForPath(here());
  if (!topic) return null;
  const subject = ['/customers/view', '/suppliers/view'].includes(here()) ? document.querySelector('#view .topbar h1')?.textContent || '' : '';
  return { id: topic.id, title: topic.title, subject, topic };
}

/** المحادثة في ورقة فوق الصفحة المفتوحة. opts: { ask, draft, talk } كما في chat.start. */
export function openAssistant(opts = {}) {
  const page = pageNow();
  const chat = createChat({ page, onHelp: page ? () => openHelpSheet(page.topic) : null });
  const sheet = openSheet((close) => h('div', { class: 'chat-box' },
    h('div', { class: 'chat-head' },
      coachFace(42, 'on-brand'),
      h('div', { class: 'chat-who' }, h('h2', null, COACH_NAME), page ? h('div', { class: 'chat-where' }, `معك في «${page.subject || page.title}»`) : null),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'إغلاق', onclick: close }, icon('x')),
      chat.tools),
    h('div', { class: 'chat-scroll' },
      chat.log,
      h('div', { class: 'chat-hello' }, coachFace(64, 'on-brand'), h('strong', null, 'كيف أساعدك؟'), h('p', null, 'اسألني عن محلك، أو قل لي ما أسجّله عنك. لا يُحفظ شيء قبل أن تؤكده.')),
      chat.voiceBox),
    chat.strip, chat.bar),
  { onClose: () => { document.body.classList.remove('chat-open'); chat.destroy(); } });
  sheet.el.classList.add('sheet-chat');
  sheet.el.setAttribute('aria-label', COACH_NAME);
  document.body.classList.add('chat-open'); // الكاميرا خلف الورقة لا تضيف أصنافًا (ui/scanner.js)
  chat.start({ ...opts, focus: isWide() });
  return sheet;
}

/** بطاقة المساعد في الرئيسية: «تكلّم» يفتح الميكروفون مباشرة، و«اكتب» يفتح الشاشة. */
export function askBar() {
  // سطر واحد مدمج حتى لا يدفع أزرار العمل اليومي إلى أسفل الشاشة: وجه المساعد واسمه، ثم ميكروفون دائري وزر الكتابة
  const card = h('div', { class: 'ask-home' },
    h('button', { class: 'ask-home-main', type: 'button', onclick: () => navigate('/ask') },
      coachFace(46, 'on-brand'),
      h('span', { class: 'row-main' }, h('strong', null, COACH_NAME), h('span', null, 'اسأل أو اطلب بكلامك'))),
    h('button', { class: 'ask-home-talk', type: 'button', hidden: true, 'aria-label': 'تكلّم مع المساعد', title: 'تكلّم', onclick: () => askByVoice() }, icon('mic', 26)),
    h('button', { class: 'ask-home-type', type: 'button', 'aria-label': 'اكتب للمساعد', title: 'اكتب', onclick: () => navigate('/ask') }, icon('chat', 22)));
  canListen().then((yes) => { card.querySelector('.ask-home-talk').hidden = !yes; });
  return card;
}
