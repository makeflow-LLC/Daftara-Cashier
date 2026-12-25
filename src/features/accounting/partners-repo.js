// الشركاء على الجهاز: الأسماء والنسب في إعدادات المحل، والربح من الدفاتر، والسحب سند صرف على حساب الشريك (domain/partners.js).
import { partnersOf, plansOf, planProblem, splitProfit, partnerMoves, partnerRows } from '../../domain/partners.js';
import { incomeStatement, customAccounts } from '../../domain/accounting.js';
import { isDay } from '../../domain/dues.js';
import { uuid } from '../../core/ids.js';

export function createPartners({ accounting, getSettings, saveSettings, allowed = () => true }) {
  const fail = (message) => { throw Object.assign(new Error(message), { errors: { form: message } }); };
  const own = () => { if (!allowed()) fail('هذه الصفحة لصاحب المحل'); };
  const repo = {
    list: () => partnersOf(getSettings()),
    plans: () => plansOf(getSettings()),
    /**
     * يحفظ الشركاء ونسبهم. people: [{ id?, name, phone, bp }]، from: من أي يوم تسري هذه النسب.
     * شريك أُزيل من القائمة: يبقى حسابه وما له، ونصيبه من ذلك اليوم صفر.
     */
    async save({ people, from }) {
      own();
      const s = getSettings(), old = partnersOf(s), plans = plansOf(s);
      if (!isDay(from)) fail('اختر من أي يوم تبدأ القسمة');
      const clean = people.map((p) => ({ id: p.id || uuid(), name: String(p.name || '').trim().replace(/\s+/g, ' ').slice(0, 40), phone: String(p.phone || '').trim().slice(0, 20) || null, bp: p.bp }));
      if (clean.some((p) => !p.name)) fail('اكتب اسم كل شريك');
      if (new Set(clean.map((p) => p.name)).size !== clean.length) fail('اسمان متطابقان — ميّز بينهما');
      const shares = Object.fromEntries(clean.map((p) => [p.id, p.bp]));
      const bad = planProblem(shares);
      if (bad) fail(bad);
      const ids = new Set(clean.map((p) => p.id));
      const accounts = customAccounts(s.accounts);
      const accountName = (p) => `الشريك ${p.name}`.slice(0, 40);
      const nextAccounts = [...accounts.map((a) => { const p = clean.find((x) => x.id === a.id); return p ? { ...a, name: accountName(p) } : a; }),
        ...clean.filter((p) => !accounts.some((a) => a.id === p.id)).map((p) => ({ id: p.id, name: accountName(p), type: 'equity' }))];
      const same = plans.find((x) => x.from === from);
      await saveSettings({
        partners: [...clean.map(({ id, name, phone }) => ({ id, name, phone, active: true })), ...old.filter((p) => !ids.has(p.id)).map((p) => ({ ...p, active: false }))],
        partnerPlans: [...plans.filter((x) => x.from !== from).map(({ id, from: f, shares: sh }) => ({ id, from: f, shares: sh })), { id: same ? same.id : uuid(), from, shares }],
        accounts: nextAccounts,
      });
      accounting.invalidate();
    },
    /** جدول مدة: { net, rows, since }. range: { from, to } (ISO، أو null). */
    async report({ from = null, to = null } = {}) {
      own();
      const partners = repo.list(), plans = repo.plans();
      if (!plans.length) return { net: 0, rows: [], since: null };
      const b = await accounting.books();
      const netOf = (r) => incomeStatement(b.entries, b.chart, r).net;
      const ids = partners.map((p) => p.id);
      const period = splitProfit(plans, netOf, { from, to });
      return {
        net: period.net, since: plans[0].from,
        rows: partnerRows({ partners, plans, period, all: splitProfit(plans, netOf), moves: partnerMoves(b.entries, ids, { from, to }), allMoves: partnerMoves(b.entries, ids) }),
      };
    },
    /** سحب شريك (سند صرف) أو إيداعه (سند قبض). account: من accounting.moneyChoices(). */
    async move(partner, { kind = 'out', amount, account, note = null }) {
      own();
      return accounting.saveVoucher({ type: kind === 'out' ? 'payment' : 'receipt', amount, account, contra: `acc:${partner.id}`, party_name: partner.name, note: note || (kind === 'out' ? 'سحب من نصيبه' : 'إيداع شريك') });
    },
    /** حركات شريك من الأحدث: سندات القبض والصرف القائمة على حسابه. */
    async moves(id) {
      own();
      return (await accounting.vouchers({ limit: 5000 })).filter((v) => v.contra === `acc:${id}` && v.status !== 'void');
    },
  };
  return repo;
}
