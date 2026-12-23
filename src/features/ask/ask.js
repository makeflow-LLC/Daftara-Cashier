// «محاسبك الافتراضي»: صفحة المحادثة (/ask)، وورقتها فوق أي صفحة (openAssistant)، وزره في الرئيسية.
// الورقة لا تترك الصفحة المفتوحة: النموذج نصف المكتوب والسلة يبقيان كما هما تحتها.
import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header } from '../../ui/components.js';
import { openSheet } from '../../ui/overlay.js';
import { isWide } from '../../ui/wide.js';
import { app } from '../../core/app.js';
import { canListen } from '../../core/voice.js';
import { COACH_NAME } from '../../domain/coach.js';
import { topicForPath } from '../../domain/guide.js';
import { openHelpSheet } from '../help/sheet.js';
import { createChat } from './chat.js';
import { coachFace } from './face.js';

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
  chat.start();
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

/** بطاقة المحاسب في الرئيسية: من هو، وماذا يفعل، وزران واضحان: كتابة أو صوت (الصوت يظهر إن كان الجهاز يسمع). */
export function askCard() {
  const voice = h('button', { class: 'askhero-btn voice', type: 'button', hidden: true, onclick: () => openAssistant({ talk: true }) }, icon('mic', 22), 'اسأله بصوتك');
  canListen().then((yes) => { voice.hidden = !yes; });
  return h('section', { class: 'askhero-card', 'aria-label': COACH_NAME },
    h('button', { class: 'askhero-main', type: 'button', onclick: () => openAssistant() }, coachFace(58, 'on-brand'),
      h('span', { class: 'row-main' }, h('strong', null, COACH_NAME), h('span', null, 'يجيبك عن مبيعاتك وديونك وبضاعتك، ويسجّل عنك'))),
    h('div', { class: 'askhero-btns' },
      h('button', { class: 'askhero-btn', type: 'button', onclick: () => openAssistant() }, icon('edit', 20), 'اكتب سؤالك'), voice));
}
