// المرتجع: من فاتورة بيع (بحث برقمها أو باسم الزبون)، اختر الأصناف والكميات ← المخزون يعود، والمبلغ يُرد كما دُفع:
// فاتورة آجلة ← يُخصم من دين الزبون (هذا هو الافتراضي لها)، وفاتورة مدفوعة ← يُرد نقدًا. ويمكن تغيير ذلك بضغطة.
// لا يمكن إرجاع أكثر مما بيع (حتى مع مرتجعات سابقة).
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, emptyState, input, button, dataTable } from '../../ui/components.js';
import { isWide } from '../../ui/wide.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatQty, unit as unitOf, QTY_SCALE } from '../../domain/units.js';
import { matchesInvoiceNumber } from '../../domain/numbering.js';
import { normalizeArabic } from '../../domain/product.js';
import { netLineTotals, refundSplit, lineRefund } from '../../domain/cart.js';
import { cappedReturn } from '../../domain/money.js';
import { returnTax } from '../../domain/tax.js';
import { formatMoney } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { showReceipt } from './receipt.js';
import { navigate } from '../../core/router.js';
import { lineSerials, normalizeSerial, invoiceSerials } from '../../domain/serials.js';
import { scanOnce } from '../../ui/scanner.js';

export function renderReturns(el, params = {}) {
  const q = input({ type: 'search', placeholder: app.feature('serials') ? 'رقم الفاتورة أو الزبون أو رقم الجهاز' : 'رقم الفاتورة أو اسم الزبون', autocomplete: 'off' });
  const list = h('div');
  let sales = [];
  let customers = new Map();
  let found = null; // فاتورة جهاز كُتب رقمه، ولو كانت أقدم من القائمة

  async function load() {
    sales = await app.sales.recentSales(200);
    customers = new Map((await app.customers.list({ gifts: true })).map((c) => [c.id, c]));
    paint();
  }
  function paint() {
    const v = q.value.trim();
    const nq = normalizeArabic(v);
    const nameOf = (s) => customers.get(s.customer_id)?.name || s.note || '';
    const sn = normalizeSerial(v);
    const bySerial = (s) => sn.length >= 4 && invoiceSerials(s).some((u) => u.n.includes(sn) || (u.n2 && u.n2.includes(sn)));
    const items = (v ? sales.filter((s) => s.id === found?.id || bySerial(s) || matchesInvoiceNumber(s.number, v) || (nq && !/^\d+$/.test(nq) && normalizeArabic(nameOf(s)).includes(nq))) : sales).slice(0, 60);
    fill(list, items.length ? isWide() ? dataTable({
      rows: items,
      onRow: (s) => openInvoice(s.id),
      columns: [
        { key: 'number', label: 'رقم الفاتورة', by: (s) => s.created_at, cell: (s) => h('strong', null, num(s.number)) },
        { key: 'date', label: 'التاريخ', by: (s) => s.created_at, cell: (s) => num(new Date(s.created_at).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })) },
        { key: 'cust', label: 'الزبون', grow: true, by: nameOf, cell: (s) => nameOf(s) || h('span', { class: 'muted' }, '—') },
        { key: 'pay', label: 'الدفع', by: (s) => (s.paid < s.total ? 1 : 0), cell: (s) => (s.paid < s.total ? h('span', { class: 'dt-tag warn' }, 'آجل') : 'مدفوعة') },
        { key: 'total', label: 'الإجمالي', num: true, by: (s) => s.total, cell: (s) => money(s.total, s.currency) },
      ],
    }) : h('div', { class: 'list' }, ...items.map((s) => h('button', { class: 'row row-tap', type: 'button', onclick: () => openInvoice(s.id) },
      h('span', { class: 'row-ic' }, icon('receipt', 20)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title num' }, s.number),
        h('span', { class: 'row-sub' }, num(new Date(s.created_at).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })),
          nameOf(s) ? ` — ${nameOf(s)}` : '', s.paid < s.total ? ' · آجل' : '')),
      money(s.total, s.currency))))
      : emptyState('receipt', v ? 'لا فاتورة بهذا الرقم أو الاسم' : 'لا مبيعات بعد', 'المرتجع يكون من فاتورة بيع سابقة.'));
  }
  q.addEventListener('input', async () => {
    paint();
    const sn = normalizeSerial(q.value);
    found = null;
    if (!app.feature('serials') || sn.length < 8) return;
    const u = (await app.serials.find(sn)).find((x) => x.sale);
    if (!u || normalizeSerial(q.value) !== sn) return;
    found = await app.db.invoices.get(u.sale.invoice_id);
    if (found && !sales.some((s) => s.id === found.id)) sales = [found, ...sales];
    paint();
  });

  async function openInvoice(id, serial = null, short = false) {
    const { invoice, lines, rows, creditLeft, prior } = await app.sales.returnable(id);
    const cust = invoice.customer_id ? customers.get(invoice.customer_id) : null;
    const cur = invoice.currency;
    const nets = netLineTotals(invoice, lines);
    const picks = new Map(rows.map((r) => [r.line.id, 0]));
    // ما قال الزبون إنه لم يصله (فاتورة في دفترين): كمياته جاهزة، والمال ينزل من حسابه
    if (short && app.shared) {
      const s = await app.shared.sentOf(id);
      const sorted = [...lines].sort((a, b) => a.position - b.position);
      for (const d of s ? s.diffs : []) {
        const r = d.kind !== 'more' && rows.find((x) => x.line.id === sorted[d.i]?.id);
        if (r) picks.set(r.line.id, Math.min(r.returnable, d.want - d.got));
      }
    }
    const totalEl = h('div', { class: 'ret-total' });
    const body = h('div');
    // فاتورة عليها أرقام أجهزة: امسح ما أعاده الزبون — المطابق يُختار وحده، وغيره ليس من هذه الفاتورة
    const withSerials = rows.some((r) => lineSerials(invoice, r.line).length);
    const verdict = h('p', { class: 'ret-note', hidden: true, 'aria-live': 'polite' });
    const matched = new Set();
    async function checkDevice(raw) {
      const n = normalizeSerial(raw);
      if (!n) return;
      const row = rows.find((r) => lineSerials(invoice, r.line).some((u) => u.n === n || u.n2 === n));
      const say = (ok, text) => { verdict.hidden = false; verdict.className = `ret-note ${ok ? 'ret-note-ok' : 'ret-note-bad'}`; fill(verdict, icon(ok ? 'check' : 'alert', 18), h('span', null, text)); if (ok) feedback.ok(); else feedback.error(); };
      if (row && !row.returnable) return say(false, 'هذا الجهاز رُجع من قبل');
      if (row) { matched.add(row.line.id); picks.set(row.line.id, row.returnable); paintRows(); return say(true, `الجهاز نفسه الذي بِيع في هذه الفاتورة: ${row.line.name}`); }
      const other = (await app.serials.find(n)).find((u) => u.sale);
      const inv = other ? await app.db.invoices.get(other.sale.invoice_id) : null;
      return say(false, inv ? `ليس جهاز هذه الفاتورة — بِيع في الفاتورة ${inv.number}` : 'هذا الجهاز لم يُبَع في هذه الفاتورة — لا تُرجعه عليها');
    }
    const snIn = input({ dir: 'ltr', class: 'input serial-input', placeholder: 'امسح رقم الجهاز المرتجع أو اكتبه', autocomplete: 'off', 'aria-label': 'رقم الجهاز المرتجع', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = snIn.value; snIn.value = ''; checkDevice(v); } } });
    // فاتورة آجلة ما زال منها دين: المرتجع ينزل من دين الزبون أولًا (كما دُفعت)، وإلا يُرد نقدًا
    let refund = creditLeft > 0 ? 'auto' : 'cash';
    const refundChips = h('div', { class: 'chips' });
    const refundNote = h('p', { class: 'ret-note' });
    function amount() {
      let t = 0;
      rows.forEach((r) => { const qn = picks.get(r.line.id); const i = lines.indexOf(r.line); if (qn) t += lineRefund(nets[i], r.line, qn, r); });
      if (!t) return 0;
      // نفس حساب الحفظ: لا يتجاوز ما بقي من الفاتورة، ومع الضريبة المضافة يُرد الصافي وضريبته
      const base = (invoice.subtotal || 0) - (invoice.discount || 0);
      const net = cappedReturn(t, base, prior.net, rows.every((r) => picks.get(r.line.id) === r.returnable));
      return returnTax(invoice, base, net, prior).total;
    }
    function paintRows() {
      fill(body, h('div', { class: 'list' }, ...rows.map((r) => {
        const qn = picks.get(r.line.id);
        const measured = unitOf(r.line.unit).measured && r.line.unit_factor === QTY_SCALE;
        const stepSize = measured ? r.returnable : QTY_SCALE;
        return h('div', { class: `row ${r.returnable ? '' : 'row-muted'}` },
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.line.name),
            // الكمية المبيعة مع وحدتها وسعر الواحدة — «بيع 600» وحدها تُقرأ سعرًا لا كمية
            h('span', { class: 'row-sub' }, 'بيع ', num(formatQty(r.sold)), ` ${unitOf(r.line.unit).short} × `, num(formatMoney(r.line.unit_price, cur)),
              r.returned ? [' — رُجع ', num(formatQty(r.returned))] : null),
            ...lineSerials(invoice, r.line).map((u) => h('span', { class: 'cl-note' }, icon(matched.has(r.line.id) ? 'check' : 'phone', 13), num(u.n2 ? `${u.n} / ${u.n2}` : u.n)))),
          r.returnable ? h('div', { class: 'stepper' },
            h('button', { type: 'button', 'aria-label': 'إنقاص', onclick: () => { picks.set(r.line.id, Math.max(0, qn - stepSize)); paintRows(); } }, icon('minus', 18)),
            h('span', { class: 'stepper-val num' }, formatQty(qn)),
            h('button', { type: 'button', 'aria-label': 'زيادة', onclick: () => { picks.set(r.line.id, Math.min(r.returnable, qn + stepSize)); paintRows(); } }, icon('plus', 18)))
            : h('span', { class: 'muted small' }, 'رُجع كله'));
      })));
      fill(totalEl, h('span', null, 'قيمة المرتجع'), money(amount(), invoice.currency));
      paintNote();
    }
    // سطر واحد يقول أين يذهب المبلغ — حتى لا يُفاجأ أحد بدين لم ينزل
    function paintNote() {
      const sp = refundSplit(amount(), refund, creditLeft);
      const who = cust ? cust.name : 'الزبون';
      refundNote.className = `ret-note ${sp.credit ? 'ret-note-credit' : ''}`;
      fill(refundNote, icon(sp.credit ? 'user' : 'cash', 18), h('span', null,
        sp.credit && sp.cash ? `ينزل من دين ${who} ${formatMoney(sp.credit, cur)}، ويُرد له نقدًا ${formatMoney(sp.cash, cur)} (دفعها من قبل).`
          : sp.credit ? `ينزل من دين ${who}${amount() ? ` ${formatMoney(sp.credit, cur)}` : ''} — لا يخرج نقد من الصندوق.`
            : `يُرد للزبون نقدًا من الصندوق${cust ? ' — دينه لا يتغير' : ''}.`));
    }
    function paintRefund() {
      const chip = (key, ic, label) => h('button', { class: `chip ${refund === key ? 'on' : ''}`, type: 'button', onclick: () => { refund = key; paintRefund(); } }, icon(ic, 16), label);
      // الخيار الأنسب أولًا: الآجلة ← «خصم من دينه»، المدفوعة ← «نقدًا»
      fill(refundChips, ...(!invoice.customer_id ? [] : creditLeft > 0
        ? [chip('auto', 'user', 'خصم من دينه'), chip('cash', 'cash', 'رُدّ له نقدًا')]
        : [chip('cash', 'cash', 'رُدّ له نقدًا'), chip('credit', 'user', 'خصم من دينه')]));
      paintNote();
    }
    paintRows();
    paintRefund();
    let busy = false, asked = false;
    // exchange: بعد تسجيل المرتجع تُفتح شاشة البيع وللزبون رصيده، فيدفع الفرق فقط (أو يُرد له الباقي)
    async function save(close, exchange) {
      if (busy) return;
      const chosen = rows.filter((r) => picks.get(r.line.id) > 0).map((r) => ({ line: r.line, qty: picks.get(r.line.id) }));
      if (!chosen.length) { feedback.error(); toast('اختر صنفًا واحدًا على الأقل', { kind: 'error' }); return; }
      // جهاز اختير بلا مسح رقمه: تأكيد واحد بضغطة ثانية
      if (!asked && chosen.some((r) => lineSerials(invoice, r.line).length && !matched.has(r.line.id))) { asked = true; feedback.error(); toast('قارن رقم الجهاز بالمكتوب على الفاتورة، ثم اضغط مرة أخرى للتسجيل', { kind: 'info', ms: 5000 }); return; }
      busy = true;
      try {
        const r = await app.sales.processReturn(invoice.id, chosen, refund);
        feedback.ok();
        close();
        const where = r.credit && r.cash ? ` — نزل من دينه ${formatMoney(r.credit, cur)} ورُدّ له ${formatMoney(r.cash, cur)} نقدًا`
          : r.credit ? ` — نزل من دينه ${formatMoney(r.credit, cur)}` : ' — رُد للزبون نقدًا';
        if (exchange) {
          const c = invoice.customer_id ? `&customer=${invoice.customer_id}` : '';
          // ما رُد نقدًا يصير رصيدًا في الفاتورة الجديدة؛ وما نزل من دينه لا رصيد له: البديل يُباع له آجلًا على حسابه
          toast(r.cash ? `سُجّل المرتجع ${r.invoice.number} — اختر البضاعة البديلة` : `نزل المرتجع من دينه — اختر البديل ثم «آجل» ليُسجَّل على حسابه`, { kind: 'ok', ms: 5000 });
          navigate(r.cash ? `/sale?exchange=${r.cash}&ref=${encodeURIComponent(r.invoice.number)}${c}` : `/sale?${c.slice(1)}`);
          return;
        }
        toast(`سُجّل المرتجع ${r.invoice.number}${where}`, { kind: 'ok', ms: 4500 });
        load();
        showReceipt(r.invoice.id, { doneLabel: 'تم', doneIcon: 'check' });
      } catch (e) { busy = false; feedback.error(); toast(e.message, { kind: 'error' }); }
    }
    openSheet((close) => h('div', null,
      withSerials ? h('div', null, h('div', { class: 'input-row' }, snIn, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'امسح رقم الجهاز', onclick: async () => { const c = await scanOnce('امسح رقم الجهاز المرتجع'); if (c) checkDevice(c); } }, icon('scan'))), verdict) : null,
      h('p', { class: 'muted' }, 'اختر ما يرجعه الزبون:'),
      body, totalEl, refundChips, refundNote,
      button('سجّل المرتجع', { block: true, size: 'lg', icon: 'check', onclick: () => save(close, false) }),
      button('بدّل ببضاعة أخرى', { kind: 'outline', block: true, icon: 'swap', onclick: () => save(close, true) }),
      h('p', { class: 'muted small' }, 'التبديل: يُسجَّل المرتجع ثم تفتح شاشة البيع، ويدفع الزبون فرق السعر فقط.'),
    ), { title: `مرتجع من ${invoice.number}${cust ? ` — ${cust.name}` : ''}` });
    if (serial) checkDevice(serial); else if (withSerials) setTimeout(() => snIn.focus(), 150);
  }

  el.append(header('مرتجع وتبديل', { back: true }), h('div', { class: 'page' }, h('div', { class: 'search-row' }, icon('search', 20), q), list));
  load().then(() => { if (params.invoice) { history.replaceState(null, '', '#/sale/returns'); openInvoice(params.invoice, params.serial || null, params.short === '1'); } });
}
