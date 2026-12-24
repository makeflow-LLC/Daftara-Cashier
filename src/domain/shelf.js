// «صوّر الرف» (نقي): النموذج ينظر إلى صورة رف ويكتب أصنافه ومكان كل صنف فيها، وهنا يُنظَّف جوابه
// ويُحسب ما يُقص من الصورة لكل صنف. لا شيء يُحفظ من هنا: كل صنف يراجعه صاحب المحل أولًا.
import { nameKey } from './starter.js';
import { WESTERN } from './migrate.js';

export const SHELF_MAX = 30;
/** أقصر من هذا (بالبكسل) صورة صغيرة: تنفع في القائمة، ويُنصح بتبديلها. */
export const SMALL_CUT = 260;

const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u200e\u200f\u202a-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** مكان الصنف [أعلى، يسار، أسفل، يمين] من 0 إلى 1000، أو null إن لم يكن مربعًا داخل الصورة. */
function boxOf(v) {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const [y0, x0, y1, x1] = v.map((n) => Math.max(0, Math.min(1000, Math.round(n))));
  return y1 - y0 < 15 || x1 - x0 < 15 ? null : [y0, x0, y1, x1];
}

/** نص الوسيط ← { items: [{ name, category, price, box }], problem } أو null إن لم يُفهم. الصنف المكرر يؤخذ مرة. */
export function parseShelf(text) {
  let j = null;
  try { j = JSON.parse(String(text || '').replace(/^\s*```(?:json)?|```\s*$/g, '').trim()); } catch { return null; }
  if (!j || !Array.isArray(j.items)) return null;
  const items = [], seen = new Set();
  for (const r of j.items) {
    const name = clean(r?.name, 80), box = boxOf(r?.box), key = nameKey(name);
    if (!key || !box || seen.has(key)) continue;
    seen.add(key);
    const price = typeof r.price === 'string' ? Number(WESTERN(r.price).replace('٫', '.')) : r.price;
    items.push({ name, category: clean(r.category, 40), price: typeof price === 'number' && price > 0 && price < 100000 ? Math.round(price * 1000) / 1000 : null, box });
    if (items.length >= SHELF_MAX) break;
  }
  return { items, problem: clean(j.problem, 160) || null };
}

/** التصنيف المقترح ← اسمه كما هو عند المحل إن وُجد («المشروبات» و«مشروبات» واحد)، وإلا كما اقتُرح. */
export function shelfCategory(suggested, categories) {
  const key = nameKey(suggested || '');
  return key ? categories.find((c) => nameKey(c.name) === key)?.name ?? suggested : '';
}

/**
 * ما يُقص من صورة عرضها W وارتفاعها H لصنف في box: مربعه وحوله هامش صغير، في وسط مربع أبيض ضلعه side،
 * فلا يدخل جيرانه على الرف. { sx, sy, sw, sh, dx, dy, dw, dh, side, small }
 */
export function cutArea([y0, x0, y1, x1], W, H, max) {
  const PAD = 0.04, AIR = 1.1;
  const bw = ((x1 - x0) / 1000) * W, bh = ((y1 - y0) / 1000) * H;
  const sx = Math.max(0, (x0 / 1000) * W - bw * PAD), sy = Math.max(0, (y0 / 1000) * H - bh * PAD);
  const sw = Math.min(W - sx, bw * (1 + 2 * PAD)), sh = Math.min(H - sy, bh * (1 + 2 * PAD));
  const longest = Math.max(sw, sh);
  const side = Math.max(1, Math.min(max, Math.round(longest * AIR)));
  const k = side / (longest * AIR), dw = sw * k, dh = sh * k;
  return { sx, sy, sw, sh, dx: (side - dw) / 2, dy: (side - dh) / 2, dw, dh, side, small: longest < SMALL_CUT };
}
