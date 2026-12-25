// تقسيم الربح بين الشركاء (نقي). الربح من دفاتر المحل نفسها (قائمة الدخل)، ولكل شريك نسبته، وما سحبه سند صرف على حسابه.
//   settings.partners:     [{ id, name, phone, active }]  — ومعه حساب خاص «حقوق ملكية» بالمعرّف نفسه (settings.accounts)
//   settings.partnerPlans: [{ id, from: 'YYYY-MM-DD', shares: { [معرّف الشريك]: نقاط أساس } }]  مجموع كل خطة 10000
// أول خطة تاريخ بدء القسمة. تغيّرت النسب؟ خطة جديدة من تاريخها، وما قبلها يبقى على النسب القديمة.
import { allocate } from './money.js';
import { formatMoney } from './currency.js';
import { isDay } from './dues.js';

export const FULL = 10000;
/** تاريخ بدء المحاسبة من أول يوم فيه. */
const startOf = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d).toISOString(); };
const tidy = (v, n) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, n);

export function partnersOf(settings) {
  const list = settings && Array.isArray(settings.partners) ? settings.partners : [];
  return list.filter((p) => p && p.id && tidy(p.name, 40)).map((p) => ({ id: String(p.id), name: tidy(p.name, 40), phone: p.phone || null, active: p.active !== false }));
}
/** الخطط الصالحة من الأقدم: [{ id, from, start (ISO), shares }]. خطتان بتاريخ واحد (من جهازين): الأخيرة في القائمة. */
export function plansOf(settings) {
  const by = new Map();
  for (const p of settings && Array.isArray(settings.partnerPlans) ? settings.partnerPlans : []) {
    if (!p || !p.id || !isDay(p.from) || !p.shares || planProblem(p.shares)) continue;
    by.set(p.from, { id: String(p.id), from: p.from, start: startOf(p.from), shares: p.shares });
  }
  return [...by.values()].sort((a, b) => (a.from < b.from ? -1 : 1));
}

/** نسب بنقاط الأساس { id: bp } ← رسالة خطأ أو null. */
export function planProblem(shares) {
  const v = Object.values(shares || {});
  if (v.length < 2) return 'أضف شريكين على الأقل (أنت أحدهما)';
  if (v.some((x) => !Number.isSafeInteger(x) || x < 0)) return 'النسبة غير صحيحة';
  const total = v.reduce((a, x) => a + x, 0);
  if (total !== FULL) return total < FULL ? `بقي ${pctText(FULL - total)} بلا صاحب — المجموع يجب أن يكون 100%` : `المجموع أكثر من 100% بـ ${pctText(total - FULL)}`;
  return null;
}
export const pctText = (bp) => `${Number((bp / 100).toFixed(2))}%`;
/** «33.33» أو «٣٣٫٣٣» ← 3333، أو null. */
export function parsePct(text) {
  const s = String(text ?? '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[٫,]/g, '.').replace(/[%٪\s]/g, '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const v = Math.round(Number(s) * 100);
  return v <= FULL ? v : null;
}
/** نسب متساوية مجموعها 10000 تمامًا. */
export const equalShares = (ids) => { const a = allocate(FULL, ids.map(() => 1)); return Object.fromEntries(ids.map((id, i) => [id, a[i]])); };

/** المدة [from, to) مقسومة على الخطط: [{ from, to, plan }]. ما قبل أول خطة لا يُقسم. null = بلا حد. */
export function segments(plans, from = null, to = null) {
  const out = [];
  plans.forEach((plan, i) => {
    const end = plans[i + 1] ? plans[i + 1].start : null;
    const a = from && from > plan.start ? from : plan.start;
    const b = to && (!end || to < end) ? to : end;
    if (!b || a < b) out.push({ from: a, to: b, plan });
  });
  return out;
}

/** قسمة ربح مدة: netOf({ from, to }) صافي ربحها. يرجع { net, shares: { id: مبلغ } } — والخسارة تُقسم كالربح. */
export function splitProfit(plans, netOf, { from = null, to = null } = {}) {
  const shares = {};
  let net = 0;
  for (const s of segments(plans, from, to)) {
    const n = netOf({ from: s.from, to: s.to });
    net += n;
    const ids = Object.keys(s.plan.shares).sort();
    const parts = allocate(n, ids.map((id) => s.plan.shares[id]));
    ids.forEach((id, i) => { shares[id] = (shares[id] || 0) + parts[i]; });
  }
  return { net, shares };
}

/**
 * ما سحبه كل شريك وما أودعه في مدة، من قيود الدفاتر على حسابه: Map(id → { out, in }).
 */
export function partnerMoves(entries, ids, { from = null, to = null } = {}) {
  const out = new Map(ids.map((id) => [id, { out: 0, in: 0 }]));
  for (const e of entries) {
    if ((from && e.date < from) || (to && e.date >= to)) continue;
    for (const l of e.lines) {
      if (!l.account.startsWith('acc:')) continue;
      const x = out.get(l.account.slice(4));
      if (x) { x.out += l.debit || 0; x.in += l.credit || 0; }
    }
  }
  return out;
}

/**
 * جدول الشركاء: [{ partner, bp (نسبته الآن), profit, out, in (في المدة), balance (منذ البداية: ربحه + ما أودعه − ما سحبه) }].
 */
export function partnerRows({ partners, plans, period, all, moves, allMoves }) {
  const now = plans[plans.length - 1];
  return partners.map((partner) => {
    const m = moves.get(partner.id) || { out: 0, in: 0 }, a = allMoves.get(partner.id) || { out: 0, in: 0 };
    return { partner, bp: now ? now.shares[partner.id] || 0 : 0, profit: period.shares[partner.id] || 0, out: m.out, in: m.in, balance: (all.shares[partner.id] || 0) + a.in - a.out };
  }).filter((r) => r.partner.active || r.balance || r.bp).sort((a, b) => b.bp - a.bp || a.partner.name.localeCompare(b.partner.name, 'ar'));
}

/** كشف الشريك لواتساب. */
export function partnerText({ shopName, periodName, net, row, currency = 'ILS' }) {
  const m = (v) => formatMoney(v, currency);
  return [`${shopName} — حساب الشريك ${row.partner.name}`, periodName, '',
    `${net < 0 ? 'خسارة' : 'ربح'} المحل: ${m(Math.abs(net))}`, `نصيبك (${pctText(row.bp)}): ${m(row.profit)}`,
    row.out ? `سحبت: ${m(row.out)}` : null, row.in ? `أودعت: ${m(row.in)}` : null, '',
    row.balance >= 0 ? `الباقي لك حتى اليوم: ${m(row.balance)}` : `سحبت أكثر من نصيبك بـ ${m(-row.balance)}`].filter((x) => x !== null).join('\n');
}
