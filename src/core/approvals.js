// خدمة موافقة المدير من جواله: إرسال الطلب وانتظار جوابه، وما ينتظر موافقة من يستعمل هذا الجهاز. المنطق في domain/approvals.js.
import { askBody, answerBody, pendingFor, answerTo, mayApprove } from '../domain/approvals.js';

/** والسائل ينتظر: نزامن بسرعة. وجهاز المدير وهو ظاهر: أسرع من المعتاد ليصله الطلب. */
const WAIT_MS = 4000;
const WATCH_MS = 30_000;

export function createApprovals(app, { clock = () => new Date().toISOString() } = {}) {
  const recent = () => app.db.messages.where('created_at').above(new Date(Date.parse(clock()) - 3600000).toISOString()).toArray();
  const write = async (row) => {
    const me = app.chat.me();
    if (!me) return null;
    const r = await app.store.append('messages', { kind: 'read', from_id: me.id, from_name: me.name, ...row });
    if (app.scheduler) app.scheduler.now();
    return r;
  };
  const a = {
    /** يمكن السؤال عن بُعد؟ موظفون مفعّلون، والمزامنة تعمل على هذا الجهاز، وهناك إنترنت. */
    ready: () => !!(app.staff && app.staff.enabled && app.sync && app.scheduler && app.chat.me() && (navigator.onLine !== false || app.nearby?.live())),
    ask: ({ perm, title, lines }) => write({ body: askBody({ perm, title, lines }) }),
    cancel: (askId) => write({ ref_id: askId, body: answerBody('cancel') }),
    async answer(ask, ok) {
      const me = app.chat.me();
      if (!me || !mayApprove(app.staff, me.id, ask.perm)) throw new Error('لا تملك هذه الموافقة');
      await write({ ref_id: ask.id, body: answerBody(ok ? 'yes' : 'no') });
      app.bus.emit('approvals');
    },
    async pending() { return app.staff && app.staff.enabled ? pendingFor(await recent(), { me: app.chat.me(), staff: app.staff, now: Date.parse(clock()) }) : []; },
    /** ينتظر جواب الطلب. onAnswer({ ok, by }) مرة واحدة. يرجع دالة توقف الانتظار. */
    wait(ask, perm, onAnswer) {
      let stopped = false;
      const check = async () => {
        if (stopped) return;
        const r = answerTo(await recent(), ask.id, { perm, staff: app.staff });
        if (r && !stopped) { stop(); onAnswer(r); }
      };
      const off = app.bus.on('data', (e) => { if (e.tables.includes('messages')) check(); });
      const timer = setInterval(() => { if (app.scheduler) app.scheduler.now(); }, WAIT_MS);
      function stop() { stopped = true; clearInterval(timer); off(); }
      return stop;
    },
    /** onPending(list): حين يصل طلب يحق لمن يستعمل الجهاز أن يوافق عليه. */
    start(onPending) {
      const look = async () => { const list = await a.pending(); app.bus.emit('approvals'); if (list.length) onPending(list); };
      app.bus.on('data', (e) => { if (e.source === 'remote' && e.tables.includes('messages')) look(); });
      // من يوافق على الأمور وتطبيقه مفتوح: يصله الطلب خلال نصف دقيقة لا دقيقة ونصف
      setInterval(() => { if (app.staff && app.staff.enabled && !document.hidden && app.scheduler && app.can('over_limit')) app.scheduler.now(); }, WATCH_MS);
      setTimeout(look, 3000);
    },
  };
  return a;
}
