// موافقة المدير من جواله (نقي): الكاشير يرسل طلبًا، ومن يملك الصلاحية يوافق أو يرفض من أي جهاز من أجهزة المحل.
// كل شيء في جدول الرسائل (إضافة فقط، يصل كل الأجهزة). نستعمل kind = 'read' لأن الإصدارات الأقدم والخادم يقبلانه
// ولا يعرضانه في المحادثة: إشعار قراءة لا يخص أي تعميم. نوعه الحقيقي في body:
//   { k: 'ask', perm, title, lines: [[عنوان, قيمة]] }   الطلب
//   { k: 'yes' } | { k: 'no' } | { k: 'cancel' }          الجواب أو التراجع، و ref_id = الطلب
import { allowed, userById } from './staff.js';

/** الطلب يبقى صالحًا هذه المدة: بعدها لا يظهر لأحد ولا يُقبل جوابه. */
export const ASK_MINUTES = 15;
const MAX = 1900;

export const askBody = ({ perm, title, lines = [] }) => {
  const clean = lines.slice(0, 8).map(([a, b]) => [String(a).slice(0, 60), String(b).slice(0, 120)]);
  const s = JSON.stringify({ k: 'ask', perm, title: String(title || '').slice(0, 120), lines: clean });
  return s.length <= MAX ? s : JSON.stringify({ k: 'ask', perm, title: String(title || '').slice(0, 120), lines: [] });
};
export const answerBody = (k) => JSON.stringify({ k });

/** رسالة ← { k, … } إن كانت طلب موافقة أو جوابه، وإلا null. */
export function readApproval(m) {
  if (!m || m.kind !== 'read' || !m.body || m.body[0] !== '{') return null;
  try {
    const b = JSON.parse(m.body);
    if (b.k === 'ask') return typeof b.perm === 'string' && Array.isArray(b.lines) ? b : null;
    return (b.k === 'yes' || b.k === 'no' || b.k === 'cancel') && m.ref_id ? b : null;
  } catch { return null; }
}

/** هل يحق لصاحب هذا المعرّف أن يوافق على perm؟ (الصلاحية تُفحص عند السائل أيضًا، لا عند من أجاب وحده) */
export function mayApprove(staff, id, perm) {
  const u = userById(staff, id);
  return !!u && allowed(u, perm);
}

const fresh = (m, now) => Math.abs(now - Date.parse(m.created_at)) <= ASK_MINUTES * 60000;

/** ما ينتظر موافقة هذا الشخص الآن: [{ id, from_id, from_name, at, perm, title, lines }]، الأقدم أولًا. */
export function pendingFor(messages, { me, staff, now }) {
  if (!me || !staff || !staff.enabled) return [];
  const asks = [], done = new Set();
  for (const m of messages) {
    if (m.kind !== 'read' || !fresh(m, now)) continue;
    const b = readApproval(m);
    if (!b) continue;
    if (b.k !== 'ask') { done.add(m.ref_id); continue; }
    if (m.from_id !== me.id && mayApprove(staff, me.id, b.perm)) asks.push({ id: m.id, from_id: m.from_id, from_name: m.from_name || 'موظف', at: m.created_at, perm: b.perm, title: b.title, lines: b.lines });
  }
  return asks.filter((a) => !done.has(a.id)).sort((a, b) => (a.at < b.at ? -1 : 1));
}

/** جواب طلبي: { ok, by } أو null ما زال ينتظر. جواب من لا يملك الصلاحية يُهمل. أول جواب صالح هو المعتمد. */
export function answerTo(messages, askId, { perm, staff }) {
  const hits = messages.filter((m) => m.ref_id === askId).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
  for (const m of hits) {
    const b = readApproval(m);
    if (!b || (b.k !== 'yes' && b.k !== 'no') || !mayApprove(staff, m.from_id, perm)) continue;
    return { ok: b.k === 'yes', by: m.from_name || 'المدير' };
  }
  return null;
}

/** رسالة واتساب للمدير: يفتح التطبيق فيظهر له الطلب. */
export function approvalText({ from, title, lines, shopName }) {
  return [`مطلوب موافقتك: ${title}`, ...lines.map(([a, b]) => `${a}: ${b}`), '', `افتح دفترة كاشير على جوالك ووافق أو ارفض.`, `${from || 'الكاشير'} — ${shopName || ''}`].join('\n').trim();
}
