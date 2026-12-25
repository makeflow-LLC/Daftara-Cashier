// موافقة المدير من جواله، في الواجهة: زر «اطلبها من جواله» عند الكاشير، وورقة الموافقة أو الرفض عند المدير.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { approvalText, ASK_MINUTES } from '../../domain/approvals.js';
import { whatsappLink } from '../../domain/ledger.js';
import { app } from '../../core/app.js';
import { openLink } from '../customers/customers.js';

/**
 * قسم «المدير ليس هنا؟» داخل ورقة موافقة. req: { perm, title, lines }. onYes(اسم من وافق).
 * يرجع { el, stop }: stop تُستدعى عند إغلاق الورقة فيُلغى الطلب المعلّق.
 */
export function remoteApproval(req, onYes) {
  const el = h('div', { class: 'remote-ok' });
  let ask = null, stopWait = null, timer = null, closed = false;
  const reset = () => { if (stopWait) stopWait(); stopWait = null; clearTimeout(timer); ask = null; };
  const idle = (text = null) => fill(el, text ? h('p', { class: 'remote-no' }, icon('x', 18), h('span', null, text)) : null,
    button(text ? 'اطلبها مرة أخرى' : 'المدير ليس هنا؟ اطلبها من جواله', { kind: 'outline', block: true, icon: 'phone', onclick: send }));
  async function send() {
    if (ask) return;
    if (!app.approvals.ready()) { feedback.error(); toast('يلزم الإنترنت ليصل الطلب إلى جوال المدير', { kind: 'error' }); return; }
    try {
      const sent = await app.approvals.ask(req);
      if (closed) { app.approvals.cancel(sent.id); return; }
      ask = sent;
    } catch (e) { console.error(e); feedback.error(); toast('تعذّر إرسال الطلب', { kind: 'error' }); return; }
    feedback.tap();
    stopWait = app.approvals.wait(ask, req.perm, (r) => {
      reset();
      if (r.ok) { feedback.ok(); onYes(r.by); } else { feedback.error(); idle(`رفض ${r.by} هذا الطلب`); }
    });
    timer = setTimeout(() => { const id = ask && ask.id; reset(); if (id) app.approvals.cancel(id); idle('لم يصل جواب'); }, ASK_MINUTES * 60000);
    fill(el,
      h('div', { class: 'remote-wait', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', null, 'أُرسل الطلب — ننتظر موافقة المدير من جواله')),
      h('p', { class: 'muted small' }, 'يظهر له فور فتح التطبيق. نبّهه برسالة ليفتحه:'),
      h('button', { class: 'btn btn-wa btn-block', type: 'button', onclick: () => openLink(whatsappLink(null, approvalText({ ...req, from: app.user ? app.user.name : null, shopName: app.shop?.name }))) }, icon('chat', 20), h('span', null, 'نبّهه على واتساب')));
  }
  if (app.staff && app.staff.enabled && app.sync) idle();
  return { el, stop() { closed = true; const id = ask && ask.id; reset(); if (id) app.approvals.cancel(id).catch(() => {}); } };
}

const ago = (iso) => { const n = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return n < 1 ? 'الآن' : n === 1 ? 'قبل دقيقة' : `قبل ${n} دقائق`; };
let open = null; // معرّف الطلب المعروض الآن
const later = new Set(); // أغلقه المدير بلا جواب: يبقى في الرئيسية ولا يقفز ثانية

/** ورقة المدير: وافق أو ارفض. */
export function approvalSheet(ask) {
  if (open) return;
  open = ask.id;
  let off = null, answered = false;
  openSheet((close) => {
    const answer = async (ok) => {
      if (answered) return;
      answered = true;
      try {
        // قد يكون الكاشير تراجع أو أجاب غيرك في هذه الأثناء
        if (!(await app.approvals.pending()).some((x) => x.id === ask.id)) { close(); toast('انتهى هذا الطلب', { kind: 'info' }); return; }
        await app.approvals.answer(ask, ok);
        feedback.ok(); close();
        toast(ok ? `وافقت — يكمل ${ask.from_name} الآن` : 'رفضت الطلب', { kind: ok ? 'ok' : 'info' });
      } catch (e) { answered = false; feedback.error(); toast(e.message || 'تعذّر الإرسال', { kind: 'error' }); }
    };
    off = app.bus.on('data', async (e) => { if (!answered && e.tables.includes('messages') && !(await app.approvals.pending()).some((x) => x.id === ask.id)) { close(); toast('انتهى هذا الطلب', { kind: 'info' }); } });
    return h('div', { class: 'limit-gate' },
      h('p', { class: 'muted' }, `يطلبها ${ask.from_name} · ${ago(ask.at)}`),
      ...ask.lines.map(([a, b]) => h('div', { class: 'rc-kv' }, h('span', null, a), h('b', null, num(b)))),
      button('أوافق', { block: true, size: 'lg', icon: 'check', onclick: () => answer(true) }),
      button('أرفض', { block: true, kind: 'outline', icon: 'x', onclick: () => answer(false) }));
  }, { title: ask.title, onClose: () => { open = null; later.add(ask.id); if (off) off(); } });
}

/** يصل طلب: الورقة مباشرة إن لم تكن ورقة أخرى مفتوحة، وإلا تنبيه قصير (والطلب في الرئيسية). */
export function onPendingApprovals(list) {
  const next = list.find((a) => !later.has(a.id));
  if (!next || open) return;
  feedback.ok();
  if (document.querySelector('.sheet')) toast(`${next.from_name} يطلب موافقتك — تجدها في الرئيسية`, { kind: 'info', ms: 6000 });
  else approvalSheet(next);
}

/** لافتة الرئيسية: طلبات تنتظر الموافقة، أو null. */
export function approvalBanner(list) {
  return list.length ? h('button', { class: 'beta-banner chat-banner', type: 'button', onclick: () => approvalSheet(list[0]) }, icon('check', 26),
    h('span', { class: 'row-main' }, h('strong', null, `${list[0].from_name} يطلب موافقتك${list.length > 1 ? ` (و${list.length - 1} غيره)` : ''}`), h('span', null, list[0].title))) : null;
}
