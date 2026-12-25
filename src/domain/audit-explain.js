// شرح نتائج المدقق المالي بالذكاء الاصطناعي (نقي). النموذج لا يرى دفاتر المحل ولا يحسب شيئًا: تصله النتائج جاهزة بأرقامها،
// ويكتب بكلام بسيط لماذا حدثت وبماذا يبدأ صاحب المحل. وقبل العرض تُفحص كل جملة:
//   - رقم ليس في النتائج نفسها ← تُحذف الجملة
//   - كلمة تتهم أحدًا، أو رابط، أو رمز لم نرسله ← تُحذف
// وأسماء الموظفين والتجار تخرج رموزًا (EMP_A، SUP_A) وترجع أسماءً على الجهاز. أسماء الزبائن وأرقامهم لا تخرج أصلًا.
import { formatMoney } from './currency.js';
import { normalizeDigits } from './money.js';
import { AUDIT_GROUPS, AUDIT_KINDS } from './auditor.js';

export const EXPLAIN_MAX = 8;       // أكبر النتائج فقط
export const EXPLAIN_CHARS = 6000;  // حد الوسيط لنص النتائج
const TEXT_MAX = 420;
const CODE = /\b(EMP|SUP)_([A-Z])\b/g;
const ACCUSE = /سرق|يسرق|سارق|لصوص|اختلاس|مختلس|خائن|خيانة|نصّاب|نصاب|متهم|يتهم/;

/** أرقام النص بصيغة واحدة: «1,250.50» و«١٢٥٠٫٥» = 1250.5. */
export function numbersIn(text) {
  return (normalizeDigits(text).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => String(Number(x.replace(/,/g, ''))));
}

/** كل اسم شخص قد يظهر في النتائج: صاحب المحل وموظفوه. */
export const staffNames = (staff) => [staff?.owner?.name, ...(staff?.members || []).map((m) => m.name)].filter(Boolean);

/**
 * report: نتيجة runAudit. staff: أسماء الموظفين، suppliers: أسماء التجار (قوائم نصوص).
 * يرجع { text: ما يُرسل، items: Map(رقم النتيجة ← { key, numbers }), numbers: كل الأرقام المسموحة، names: Map(رمز ← اسم) }.
 */
export function explainPayload(report, { staff = [], suppliers = [], currency = 'ILS' } = {}) {
  const m = (v) => formatMoney(v, currency);
  const names = new Map(), codes = new Map();
  const add = (prefix, list) => [...new Set(list.filter(Boolean))].forEach((n) => { codes.set(n, { prefix, code: null }); });
  add('SUP', suppliers); add('EMP', staff);
  const used = { EMP: 0, SUP: 0 };
  const codeOf = (name) => {
    const c = codes.get(name);
    if (!c) return null;
    if (!c.code) { if (used[c.prefix] >= 26) return 'شخص'; c.code = `${c.prefix}_${String.fromCharCode(65 + used[c.prefix]++)}`; names.set(c.code, name); }
    return c.code;
  };
  // الأسماء تُكتب في النتائج بين «» دائمًا: لا تختلط بكلمة في الجملة. والصنف الذي اسمه اسم تاجر يخرج رمزًا أيضًا ويرجع كما كان
  const mask = (s) => String(s).replace(/«([^»]+)»/g, (all, n) => { const c = codeOf(n); return c ? `«${c}»` : all; });
  // بند كتبه صاحب المحل بيده قد يكون فيه اسم شخص
  const titleOf = (f) => (f.check === 'dupexp' ? 'مصروف قد يكون مسجّلًا مرتين' : mask(f.title));
  const items = new Map();
  const blocks = [];
  report.findings.slice(0, EXPLAIN_MAX).forEach((f, i) => {
    const lines = (f.lines || []).slice(0, 5).map((l) => {
      if (l.who === 'customer' || ['missing', 'dup', 'wait'].includes(f.check)) return null; // أسماء زبائن، أو دفعات بأسمائهم
      const label = codeOf(l.label) || (l.who === 'supplier' ? 'تاجر' : mask(l.label));
      return `- ${label}${l.sub ? ` (${l.sub})` : ''}${l.value ? `: ${m(l.value)}` : ''}`;
    }).filter(Boolean);
    const text = [`${i + 1}) [${AUDIT_KINDS[f.kind].label}] ${titleOf(f)}${f.amount ? ` — ${m(f.amount)}` : ''}`, `القسم: ${AUDIT_GROUPS.find((g) => g.id === f.group).name}`, mask(f.text), ...lines].join('\n');
    if (blocks.join('\n\n').length + text.length > EXPLAIN_CHARS - 500) return;
    blocks.push(text);
    items.set(i + 1, { key: f.key, numbers: new Set(numbersIn(text.replace(/^\d+\) /, ''))) });
  });
  const t = report.totals;
  const head = [`المدة: آخر ${report.scanned.days} يومًا`, `خسارة مؤكدة: ${m(t.lost)}`, `ربح فات أو يحتاج مراجعة: ${m(t.check)}`, `مال محبوس: ${m(t.stuck)}`].join('\n');
  const text = `${head}\n\n${blocks.join('\n\n')}`;
  return { text, items, names, numbers: new Set([...numbersIn(head), ...[...items.values()].flatMap((x) => [...x.numbers])]) };
}

/** الجملة كما تُعرض بعد إرجاع الأسماء، أو null إن لم تكن مأمونة. */
export function safeText(value, allowed, names) {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > TEXT_MAX || ACCUSE.test(s) || /https?:|www\.|[<>{}[\]]/.test(s)) return null;
  if (!numbersIn(s.replace(CODE, '')).every((n) => allowed.has(n))) return null;
  let unknown = false;
  const out = s.replace(CODE, (code) => { if (!names.has(code)) unknown = true; return names.get(code) || ''; });
  return unknown ? null : out;
}

/**
 * جواب النموذج (نص JSON) بعد الفحص: { summary, items: Map(مفتاح النتيجة ← { why, action }) }، أو null إن لم يبقَ منه شيء.
 * رقم جملة عن نتيجة يجب أن يكون من أرقامها هي: لا يُنسب رقم صنف إلى صنف آخر.
 */
export function readExplain(raw, payload) {
  let j;
  try { j = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const items = new Map();
  for (const x of Array.isArray(j.items) ? j.items : []) {
    const it = payload.items.get(Number(x?.id));
    if (!it || items.has(it.key)) continue;
    const why = safeText(x.why, it.numbers, payload.names), action = safeText(x.action, it.numbers, payload.names);
    if (why || action) items.set(it.key, { why, action });
  }
  const summary = safeText(j.summary, payload.numbers, payload.names);
  return summary || items.size ? { summary, items } : null;
}

/** بصمة النتائج: الشرح نفسه يُعرض ما دامت كما هي، بلا سؤال جديد. */
export const explainKey = (payload) => { let x = 0; for (const c of payload.text) x = (x * 31 + c.codePointAt(0)) | 0; return String(x >>> 0); };
