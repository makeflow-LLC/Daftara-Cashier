// قواعد التعارض في المزامنة (نقية وقابلة للاختبار):
//  - الحركات والدفعات وسطور الفواتير «إضافة فقط»: لا تعارض أبدًا، السجل يُضاف إن لم يكن موجودًا.
//  - الأصناف والزبائن وما شابه: «آخر تعديل يفوز» حسب updated_at، ثم المعرّف لكسر التعادل.

/** هل يجب أن يحلّ السجل القادم من الخادم محل السجل المحلي؟ (جدول آخر-تعديل-يفوز) */
export function remoteWins(local, remote) {
  if (!local) return true;
  if (!remote) return false;
  // الخادم يرجع "2026-01-02T09:00:00+00:00" والجهاز يكتب "2026-01-02T09:00:00.000Z": نقارن الوقت لا النص
  const a = timeOf(local.updated_at);
  const b = timeOf(remote.updated_at);
  if (b !== a) return b > a;
  // نفس الوقت تمامًا: نتيجة ثابتة على كل الأجهزة (نقارن نص السجل كله)
  return stableKey(remote) > stableKey(local);
}

/** جداول الإضافة فقط: القادم يُضاف إن لم يوجد، ولا يغيّر الموجود. */
export function appendWins(local) {
  return !local;
}

function timeOf(v) {
  const t = Date.parse(v || '');
  return Number.isNaN(t) ? 0 : t;
}

/** يوحّد كل حقول الوقت (*_at) القادمة من الخادم إلى صيغة الجهاز ISO (…Z). */
export function normalizeTimestamps(row) {
  const out = { ...row };
  for (const k of Object.keys(out)) {
    if (k.endsWith('_at') && typeof out[k] === 'string') {
      const t = Date.parse(out[k]);
      if (!Number.isNaN(t)) out[k] = new Date(t).toISOString();
    }
  }
  return out;
}

function stableKey(row) {
  const keys = Object.keys(row).filter((k) => k !== 'server_seq' && k !== 'server_at').sort();
  return JSON.stringify(keys.map((k) => [k, row[k]]));
}

/** وقت ISO بدقة الملّي ثانية لا يرجع للوراء على هذا الجهاز حتى لو تغيّرت ساعة الجوال. */
export function makeClock(now = () => Date.now()) {
  let last = 0;
  return function isoNow() {
    let t = now();
    if (t <= last) t = last + 1;
    last = t;
    return new Date(t).toISOString();
  };
}

/**
 * دمج سجل عُدّل على جهازين حقلًا حقلًا (الأصناف وعبواتها). base السجل كما كان قبل التعديل الذي لم يُرفع بعد.
 * ما غيّره طرف واحد يؤخذ منه: شراء على جهاز لم يصله السعر الجديد يغيّر التكلفة ولا يعيد السعر القديم.
 * حقل غيّره الطرفان: آخر تعديل يفوز. عمود ليس في نسخة الخادم (لم يُحدَّث بعد) يبقى كما على الجهاز.
 */
export function mergeRow(base, local, remote, columns) {
  const newer = remoteWins(local, remote);
  const out = { ...local };
  for (const c of columns) {
    if (['id', 'shop_id', 'created_at', 'updated_at'].includes(c) || !(c in remote)) continue;
    if (sameValue(local[c], remote[c]) || sameValue(remote[c], base[c])) continue;
    if (newer || sameValue(local[c], base[c])) out[c] = remote[c];
  }
  return out;
}

const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** نص ثابت لأي قيمة مهما كان ترتيب مفاتيحها (jsonb على الخادم يعيد ترتيبها). */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (plain(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
export const sameValue = (a, b) => canon(a) === canon(b);
const byId = (v) => Array.isArray(v) && v.every((x) => plain(x) && x.id !== undefined && x.id !== null);

/**
 * دمج ثلاثي: base آخر نسخة اتفق عليها الجهاز والخادم، local ما على الجهاز، remote ما على الخادم.
 * ما غيّره طرف واحد يؤخذ منه، والكائنات والقوائم ذات المعرّفات (موظفون، صناديق، عروض…) تُدمج عنصرًا عنصرًا.
 * ما غيّره الطرفان معًا: نسخة هذا الجهاز (هي الأحدث رفعًا).
 */
export function merge3(base, local, remote) {
  if (sameValue(local, remote) || sameValue(remote, base)) return local;
  if (sameValue(local, base)) return remote;
  if (plain(local) && plain(remote)) {
    const b = plain(base) ? base : {};
    const out = {};
    for (const k of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const v = merge3(b[k], local[k], remote[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (byId(local) && byId(remote) && (base === undefined || base === null || byId(base))) {
    const idx = (list) => new Map((list || []).map((x) => [x.id, x]));
    const [b, l, r] = [idx(base), idx(local), idx(remote)];
    const out = [];
    for (const id of new Set([...r.keys(), ...l.keys()])) {
      const v = merge3(b.get(id), l.get(id), r.get(id));
      if (v !== undefined) out.push(v);
    }
    return out;
  }
  return local;
}
