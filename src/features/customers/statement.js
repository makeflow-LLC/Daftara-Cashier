// كشف حساب الزبون المفصّل: يختار البائع الفترة ويرسله PDF (صفحات A4) أو صورة أو رسالة نصية على واتساب.
// تحت كل فاتورة آجلة أصنافها بكمياتها وأسعارها، فيعرف الزبون ما في كل فاتورة بالضبط.
// الرسم على canvas (الجهاز يشكّل الحروف العربية) ثم PDF من الصور — بلا مكتبات، كالفاتورة.
import { h, fill } from '../../ui/dom.js';
import { button, switchRow } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney } from '../../domain/currency.js';
import { STATEMENT_PERIODS, periodStart, statementModel, statementDetailText, itemText, whatsappLink } from '../../domain/ledger.js';
import { pdfFromJpegs, dateTimeText } from '../../domain/invoice.js';
import { app } from '../../core/app.js';
import { sendFile } from '../invoices/share.js';

const FONT = '"Noto Naskh Arabic","Noto Sans Arabic",system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif';
// صفحة A4 بنسبة 2 بكسل لكل نقطة: 595 × 842 نقطة
const PW = 1190, PH = 1684, M = 64;
const ROW = 54, ITEM = 40;
const dateShort = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });

/** يجلب الفواتير وأصنافها وأسماء طرق الدفع لقيود الزبون. */
async function loadDocs(entries) {
  const invIds = [...new Set(entries.map((e) => e.invoice_id).filter(Boolean))];
  const payIds = [...new Set(entries.map((e) => e.payment_id).filter(Boolean))];
  const [invoices, lines, payments, methods] = await Promise.all([
    invIds.length ? app.db.invoices.bulkGet(invIds) : [],
    invIds.length ? app.db.invoice_lines.where('invoice_id').anyOf(invIds).toArray() : [],
    payIds.length ? app.db.payments.bulkGet(payIds) : [],
    app.db.payment_methods.toArray(),
  ]);
  const docs = new Map();
  for (const inv of invoices) if (inv) docs.set(inv.id, { invoice: inv, lines: [] });
  for (const l of lines) docs.get(l.invoice_id)?.lines.push(l);
  const names = new Map(methods.map((m) => [m.id, m.name]));
  const payNames = new Map();
  for (const p of payments) {
    if (!p) continue;
    const n = p.method_kind === 'cash' ? (names.get(p.method_id) || 'نقدًا') : names.get(p.method_id);
    if (n) payNames.set(p.id, n);
  }
  return { docs, payNames };
}

/**
 * يرسم الكشف صفحات. pageHeight = null ← صفحة واحدة بطول المحتوى (للصورة).
 * يرجع [canvas].
 */
export function renderStatement({ model, shop, customer, period, items, currency }, { pageHeight = PH } = {}) {
  const m = (v) => formatMoney(v, currency, { symbol: false });
  const measure = document.createElement('canvas').getContext('2d');
  const fit = (s, size, weight, max) => {
    measure.font = `${weight} ${size}px ${FONT}`;
    let t = String(s);
    if (measure.measureText(t).width <= max) return t;
    while (t.length > 1 && measure.measureText(`${t}…`).width > max) t = t.slice(0, -1);
    return `${t}…`;
  };
  // الأعمدة من اليمين: التاريخ، البيان، عليه، دفع، الرصيد
  const R = PW - M, L = M;
  const cols = { date: R, what: R - 150, debit: L + 480, credit: L + 320, balance: L + 160 };
  const whatW = cols.what - cols.debit - 30;

  // كتل المحتوى بارتفاعاتها، ثم تُوزَّع على الصفحات
  const blocks = [];
  if (model.opening) blocks.push({ h: ROW, kind: 'opening' });
  for (const r of model.rows) {
    blocks.push({ h: ROW, kind: 'row', r });
    if (items) {
      for (const it of r.items) blocks.push({ h: ITEM, kind: 'item', text: itemText(it, currency) });
      if (r.invoiceDiscount) blocks.push({ h: ITEM, kind: 'item', text: `خصم الفاتورة: −${m(r.invoiceDiscount)}` });
      if (r.paidNow) blocks.push({ h: ITEM, kind: 'item', text: `دُفع عند الشراء: ${m(r.paidNow)}` });
    }
    blocks.push({ h: 8, kind: 'gap' });
  }
  if (!model.rows.length) blocks.push({ h: ROW, kind: 'empty' });
  const HEAD = 350, TABLE_HEAD = 56, FOOT = 190, PAGE_NO = 60;

  const pages = [];
  let cur = [];
  let used = HEAD + TABLE_HEAD;
  const limit = pageHeight ? pageHeight - M - PAGE_NO : Infinity;
  for (const b of blocks) {
    if (used + b.h > limit && cur.length) { pages.push(cur); cur = []; used = M + TABLE_HEAD; }
    cur.push(b); used += b.h;
  }
  pages.push(cur);
  // الرصيد الختامي في آخر صفحة: إن لم يتسع فصفحة له
  if (used + FOOT > limit) pages.push([]);

  return pages.map((list, pi) => {
    const first = pi === 0, last = pi === pages.length - 1;
    const content = (first ? HEAD : M) + TABLE_HEAD + list.reduce((a, b) => a + b.h, 0) + (last ? FOOT : 0);
    const H = pageHeight || content + M;
    const c = document.createElement('canvas');
    c.width = PW; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, PW, H);
    g.textBaseline = 'top';
    const text = (s, x, y, { size = 26, weight = 400, color = '#201e1d', align = 'right', dir = 'rtl' } = {}) => {
      g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.direction = dir; g.fillText(s, x, y);
    };
    const hr = (y, color = '#d6d3d1', w = 2) => { g.strokeStyle = color; g.lineWidth = w; g.beginPath(); g.moveTo(L, y); g.lineTo(R, y); g.stroke(); };
    let y = M;
    if (first) {
      text(shop.name || '', PW / 2, y, { size: 44, weight: 700, align: 'center' }); y += 60;
      const sub = [shop.phone, shop.address].filter(Boolean).join(' — ');
      if (sub) { text(sub, PW / 2, y, { size: 24, color: '#605d5d', align: 'center' }); }
      y += 44;
      text('كشف حساب', PW / 2, y, { size: 36, weight: 700, align: 'center', color: '#0e7a51' }); y += 60;
      hr(y); y += 18;
      text(`الزبون: ${customer.name}`, R, y, { size: 28, weight: 700 });
      text(dateTimeText(new Date().toISOString()), L, y, { size: 22, color: '#605d5d', align: 'left', dir: 'ltr' }); y += 42;
      text(`الفترة: ${period}`, R, y, { size: 24, color: '#605d5d' });
      if (customer.phone) text(customer.phone, L, y, { size: 22, color: '#605d5d', align: 'left', dir: 'ltr' });
      y = HEAD;
    }
    // رأس الجدول
    g.fillStyle = '#f1efee'; g.fillRect(L, y, R - L, TABLE_HEAD - 8);
    const th = (s, x, align) => text(s, x, y + 10, { size: 24, weight: 700, align, color: '#3d3a39' });
    th('التاريخ', cols.date - 10, 'right'); th('البيان', cols.what, 'right');
    th('عليه', cols.debit, 'left'); th('دفع', cols.credit, 'left'); th('الرصيد', cols.balance, 'left');
    y += TABLE_HEAD;
    const amountCell = (v, x, color) => text(v, x, y + 12, { size: 26, weight: 700, align: 'left', dir: 'ltr', color });
    for (const b of list) {
      if (b.kind === 'opening') {
        text('رصيد سابق', cols.what, y + 12, { size: 26, weight: 700 });
        amountCell(m(model.opening), cols.balance, '#201e1d');
        hr(y + ROW - 2, '#ebe8e6', 1);
      } else if (b.kind === 'row') {
        const r = b.r;
        text(dateShort(r.at), cols.date - 10, y + 12, { size: 24, color: '#605d5d', dir: 'ltr' });
        const what = [r.label, r.ref ? `(${r.ref})` : '', r.method ? `· ${r.method}` : '', r.note ? `· ${r.note}` : ''].filter(Boolean).join(' ');
        text(fit(what, 26, 700, whatW), cols.what, y + 12, { size: 26, weight: 700 });
        if (r.amount > 0) amountCell(m(r.amount), cols.debit, '#b42318');
        if (r.amount < 0) amountCell(m(-r.amount), cols.credit, '#0e7a51');
        amountCell(m(r.balance), cols.balance, '#201e1d');
      } else if (b.kind === 'item') {
        text(fit(b.text, 22, 400, whatW - 24), cols.what - 24, y + 8, { size: 22, color: '#605d5d' });
      } else if (b.kind === 'gap') {
        hr(y + 3, '#ebe8e6', 1);
      } else if (b.kind === 'empty') {
        text('لا حركات في هذه الفترة', PW / 2, y + 12, { size: 26, color: '#605d5d', align: 'center' });
      }
      y += b.h;
    }
    if (last) {
      y += 24; hr(y, '#201e1d', 3); y += 24;
      const kv = (label, value, opts = {}) => { text(label, R, y, { size: 26, color: '#605d5d', ...opts }); text(value, L, y, { size: 26, weight: 700, align: 'left', dir: 'ltr', ...opts }); y += 40; };
      if (model.rows.length) kv('مجموع الحركات: عليه / دفع', `${m(model.debit)} / ${m(model.credit)}`);
      const closing = model.closing;
      kv(closing >= 0 ? 'الرصيد المستحق' : 'له عندنا', formatMoney(Math.abs(closing), currency), { size: 36, weight: 700, color: closing > 0 ? '#b42318' : '#0e7a51' });
    }
    if (pages.length > 1) text(`صفحة ${pi + 1} من ${pages.length}`, PW / 2, H - M + 10, { size: 22, color: '#8a8685', align: 'center' });
    return c;
  });
}

function canvasJpeg(canvas) {
  return new Promise((resolve) => canvas.toBlob(async (b) => resolve(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', 0.9));
}

/** ملف الكشف: 'pdf' (صفحات A4) أو 'image' (صورة واحدة). */
async function statementFile(data, kind) {
  const safe = String(data.customer.name).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);
  if (kind === 'image') {
    const [c] = renderStatement(data, { pageHeight: null });
    const jpeg = await canvasJpeg(c);
    return { blob: new Blob([jpeg], { type: 'image/jpeg' }), name: `statement-${safe}.jpg`, mime: 'image/jpeg' };
  }
  const pages = [];
  for (const c of renderStatement(data)) pages.push({ jpeg: await canvasJpeg(c), width: c.width, height: c.height });
  return { blob: new Blob([pdfFromJpegs(pages, 2)], { type: 'application/pdf' }), name: `statement-${safe}.pdf`, mime: 'application/pdf' };
}

/**
 * ورقة «كشف الحساب»: الفترة، أصناف الفواتير (تشغيل/إيقاف)، ثم PDF أو صورة أو رسالة نصية.
 * customer: من app.customers.get (فيه raw = القيود الفعلية). openLink: يفتح رابط واتساب.
 */
export function statementSheet(customer, { openLink }) {
  const entries = customer.raw || [];
  const currency = app.shop?.base_currency || 'ILS';
  // الافتراضي: الدين المفتوح منذ آخر تسديد كامل (أو كل الحركات إن لم يُسدَّد قط)
  let kind = 'open';
  let items = true;
  let loaded = null;
  const chips = h('div', { class: 'chips' });
  const preview = h('div', { class: 'muted small' });
  const build = async () => {
    loaded = loaded || await loadDocs(entries);
    const from = periodStart(kind, entries, Date.now());
    const model = statementModel({ entries, docs: loaded.docs, payNames: loaded.payNames, from });
    return { model, shop: app.shop || {}, customer, period: STATEMENT_PERIODS[kind], items, currency };
  };
  const paint = async () => {
    fill(chips, ...Object.entries(STATEMENT_PERIODS).map(([k, label]) =>
      h('button', { class: `chip ${kind === k ? 'on' : ''}`, type: 'button', onclick: () => { kind = k; paint(); } }, label)));
    const d = await build();
    fill(preview, `${d.model.rows.length} حركة`, d.model.opening ? ` · رصيد سابق ${formatMoney(d.model.opening, currency)}` : '',
      ` · الرصيد ${formatMoney(d.model.closing, currency)}`);
  };
  const send = async (how, close) => {
    try {
      const d = await build();
      if (how === 'text') {
        openLink(whatsappLink(customer.phone, statementDetailText({ shopName: d.shop.name, customerName: customer.name, model: d.model, currency, period: d.period, items, formatDate: dateShort })));
        close();
        return;
      }
      const file = await statementFile(d, how);
      close();
      await sendFile(file, customer.phone || '', `كشف حساب ${customer.name} — ${d.shop.name}`);
    } catch (e) {
      console.error(e);
      feedback.error();
      toast('تعذّر تجهيز الكشف', { kind: 'error' });
    }
  };
  openSheet((close) => h('div', null,
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'الفترة'), chips),
    preview,
    switchRow({ title: 'أصناف كل فاتورة', sub: 'تحت كل فاتورة ما فيها: الصنف والكمية والسعر', checked: items, onchange: (v) => { items = v; } }),
    button('أرسل PDF', { block: true, size: 'lg', icon: 'clipboard', onclick: () => send('pdf', close) }),
    button('صورة', { kind: 'outline', block: true, icon: 'camera', onclick: () => send('image', close) }),
    button('رسالة نصية', { kind: 'outline', block: true, icon: 'receipt', onclick: () => send('text', close) }),
  ), { title: `كشف حساب ${customer.name}` });
  paint();
}
