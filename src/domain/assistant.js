// «اسأل دفترة» الذكي: منطق نقي بلا شبكة ولا قاعدة بيانات.
// نموذجان على الوسيط (site/ai/): «fast» رخيص وسريع يجيب أولًا، و«smart» أقوى يأخذ الطلب حين يتعثر الأول
// أو حين يبدو الطلب صعبًا من أوله. هنا: اختيار البداية، ومتى نحوّل، وتحويل المبالغ والكميات، ومطابقة الأسماء.
import { normalizeArabic } from './product.js';
import { findByName } from './ask.js';

export const AI_URL = 'https://makeflow.tech/apps/cashier/ai/';
/** أقصى عدد جولات مع النموذج للسؤال الواحد. */
export const MAX_ROUNDS = 7;
/** جولات «fast» قبل أن نعدّه متعثرًا. */
export const FAST_ROUNDS = 5;

const NUMBER_WORDS = /(اتناش|احدعش|طعش|واحد|اثنين|اتنين|تنين|ثلاث|تلات|اربع|خمس|ست|سبع|ثمان|تمان|تسع|عشر|مي[هة]|مية|ميت|ميتين|الف|الفين|نص|ربع)/g;

/**
 * من أين نبدأ: «smart» مباشرة للطلب الطويل أو المليء بالأرقام أو المكتوب بحروف لاتينية
 * (Luna أخطأ في التجارب بالإنجليزية وفي الطلبات متعددة الأصناف والأرقام)، وإلا «fast».
 */
export function startTier(text) {
  const t = String(text || '');
  if (/[A-Za-z]{3,}/.test(t)) return 'smart';
  const words = t.trim().split(/\s+/).filter(Boolean).length;
  const nums = (t.match(/[0-9٠-٩]+([.,٫][0-9٠-٩]+)?/g) || []).length + (normalizeArabic(t).match(NUMBER_WORDS) || []).length;
  if (words > 24 || nums >= 5 || (nums >= 3 && words > 12)) return 'smart';
  return 'fast';
}

/**
 * هل نحوّل إلى «smart»؟ stats: { escalate, toolErrors, emptySearch, rounds, badArgs }.
 * يرجع سببًا قصيرًا أو null.
 */
export function escalateReason(stats) {
  if (stats.escalate) return 'asked';
  if (stats.badArgs) return 'bad-args';
  if (stats.emptySearch) return 'not-found';
  if (stats.toolErrors >= 2) return 'errors';
  if (stats.rounds >= FAST_ROUNDS) return 'rounds';
  return null;
}

// ---------- المبالغ والكميات ----------
/** 12.5 بعملة منزلتين → 1250. null إن لم يكن رقمًا موجبًا أو صفرًا. */
export function toMinor(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10 ** digits);
}
export function toMajor(minor, digits = 2) {
  return Number(((minor || 0) / 10 ** digits).toFixed(digits));
}
/** كمية بالوحدة (0.5 كيلو) → بالألف (500). null إن لم تكن موجبة. */
export function toMilli(qty) {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1000);
}

// ---------- مطابقة الأسماء ----------
/** «بو خالد» كما يكتبها الميكروفون ← «ابو خالد». */
function spoken(q) {
  return normalizeArabic(q).replace(/(^|\s)بو\s/g, '$1ابو ');
}
/**
 * يطابق اسمًا يكتبه النموذج مع قائمة: { item } إن كان واحدًا بلا لبس، { many: [...] } إن تشابه أكثر من واحد،
 * أو { none: true }. التطابق التام للاسم أو للمعرّف يحسم.
 */
export function resolveOne(list, query) {
  const q = String(query || '').trim();
  if (!q) return { none: true };
  const byId = list.find((x) => x.id === q);
  if (byId) return { item: byId };
  const n = spoken(q);
  const exact = list.filter((x) => normalizeArabic(x.name) === n);
  if (exact.length === 1) return { item: exact[0] };
  const hits = findByName(list, n, 6);
  if (!hits.length) return { none: true };
  if (hits.length === 1) return { item: hits[0] };
  return { many: hits };
}

// ---------- الرد من الوسيط ----------
/** نص رسالة النموذج من مخرجات Responses API. */
export function textOf(output = []) {
  return output.filter((o) => o.type === 'message')
    .flatMap((o) => (o.content || []).filter((c) => c.type === 'output_text' || c.type === 'text').map((c) => c.text || ''))
    .join('\n').trim();
}
/** نداءات الأدوات: [{ id, name, args, bad }]. */
export function callsOf(output = []) {
  return output.filter((o) => o.type === 'function_call').map((o) => {
    let args = {}, bad = false;
    try { args = JSON.parse(o.arguments || '{}') || {}; } catch { bad = true; }
    return { id: o.call_id, name: o.name, args, bad };
  });
}

/** سطور السياق التي تُضاف للتعليمات: التاريخ واسم المحل والعملة وصلاحيات المستخدم. */
export function contextText({ now = new Date(), shop = '', currency = '₪', role = 'owner', can = () => true } = {}) {
  const days = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const two = (x) => String(x).padStart(2, '0');
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const no = [['see_profit', 'الربح والتكلفة'], ['see_debts', 'ديون الزبائن'], ['purchases', 'المشتريات والتجار'], ['sell', 'البيع'], ['products', 'تعديل الأصناف'], ['cash', 'الصندوق والمصاريف']]
    .filter(([p]) => !can(p)).map(([, t]) => t);
  return [
    `اليوم: ${days[now.getDay()]} ${day}، الساعة ${two(now.getHours())}:${two(now.getMinutes())}. الأسبوع يبدأ السبت.`,
    shop ? `المحل: ${shop}.` : '',
    `العملة: ${currency}.`,
    role === 'owner' ? 'المستخدم: صاحب المحل.' : `المستخدم: موظف.${no.length ? ` ليس له صلاحية: ${no.join('، ')} — لا تذكر له أرقامها.` : ''}`,
  ].filter(Boolean).join('\n');
}
