// كشف حساب الزبون المفصّل: يختار البائع الفترة ويرسله PDF (صفحات A4) أو صورة أو رسالة نصية على واتساب.
// تحت كل فاتورة آجلة جدول أصنافها (الكمية والسعر والمجموع)، فيعرف الزبون ما في كل فاتورة بالضبط.
// الرسم على canvas (الجهاز يشكّل الحروف العربية) ثم PDF من الصور — بلا مكتبات، كالفاتورة.
// التصميم بالنقاط (A4 = 595 × 842) ويُرسم بدقة S بكسل لكل نقطة: واضح على الشاشة وفي الطباعة.
import { h, fill } from '../../ui/dom.js';
import { button, switchRow } from '../../ui/components.js';
import { openSheet, toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { formatMoney, currencyOrCode } from '../../domain/currency.js';
import { formatQty } from '../../domain/units.js';
import { STATEMENT_PERIODS, periodStart, statementModel, statementDetailText, oldestUnpaidAt, whatsappLink } from '../../domain/ledger.js';
import { pdfFromJpegs } from '../../domain/invoice.js';
import { app } from '../../core/app.js';
import { rowsBy } from '../../core/db.js';
import { sendFile } from '../invoices/share.js';

const AR = '"Tajawal","Noto Naskh Arabic","Noto Sans Arabic",system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif';
const NUM = 'system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif';
const PAGE_W = 595, PAGE_H = 842, MX = 36;
const S = 2.5; // بكسل لكل نقطة (180 نقطة في البوصة)
const C = {
  ink: '#1f1d1c', muted: '#6b6766', faint: '#9a9594', line: '#e4e1df', soft: '#f6f5f3', inset: '#fbfaf9',
  brand: '#0e7a51', brandSoft: '#e7f3ee', debit: '#b42318', credit: '#0e7a51',
};
const two = (n) => String(n).padStart(2, '0');
const dateText = (d) => { const x = new Date(d); return `${two(x.getDate())}/${two(x.getMonth() + 1)}/${x.getFullYear()}`; };

/** يجلب الفواتير وأصنافها وأسماء طرق الدفع لقيود الزبون. */
async function loadDocs(entries) {
  const invIds = [...new Set(entries.map((e) => e.invoice_id).filter(Boolean))];
  const payIds = [...new Set(entries.map((e) => e.payment_id).filter(Boolean))];
  const [invoices, lines, payments, methods] = await Promise.all([
    invIds.length ? app.db.invoices.bulkGet(invIds) : [],
    rowsBy(app.db, 'invoice_lines', 'invoice_id', invIds),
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

function loadImg(url) {
  return new Promise((resolve) => {
    if (!url) { resolve(null); return; }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function fontsReady() {
  try { await Promise.all([document.fonts.load(`500 12px ${AR}`, 'كشف'), document.fonts.load(`700 12px ${AR}`, 'كشف')]); } catch { /* خط النظام */ }
}

/**
 * يرسم الكشف صفحات A4، أو صفحة واحدة بطول المحتوى (single = true، للصورة).
 * data: { model, shop, customer, from, to, periodLabel, items, currency, oldest, logo }. يرجع [canvas].
 */
export function renderStatement(data, { single = false } = {}) {
  const { model, shop = {}, customer, from, to, periodLabel, items, currency, oldest = null, logo = null } = data;
  const m = (v) => formatMoney(v, currency, { symbol: false });
  const sym = currencyOrCode(currency).symbol;
  const R = PAGE_W - MX, L = MX, TW = R - L;
  // الأعمدة من اليمين: التاريخ، المستند، البيان، عليه، دفع، الرصيد
  const W = { date: 60, doc: 58, debit: 66, credit: 66, bal: 70 };
  const X = {};
  X.date = R; X.doc = X.date - W.date; X.what = X.doc - W.doc;
  X.bal = L; X.credit = X.bal + W.bal; X.debit = X.credit + W.credit; X.whatEnd = X.debit + W.debit;
  const whatW = X.what - X.whatEnd - 8;
  // جدول الأصناف تحت الفاتورة: من بداية البيان حتى عمود الرصيد
  const IN = { r: X.what - 6, l: X.credit + 4 };
  const IW = { qty: 44, price: 58, total: 64 };
  const ROW = 21, IHEAD = 14, IROW = 15, GAP = 4, THEAD = 22;

  const meas = document.createElement('canvas').getContext('2d');
  const fit = (s, font, max) => {
    meas.font = font;
    let t = String(s ?? '');
    if (meas.measureText(t).width <= max) return t;
    while (t.length > 1 && meas.measureText(`${t}…`).width > max) t = t.slice(0, -1);
    return `${t}…`;
  };

  // ---------- الكتل: حركة مع جدول أصنافها كتلة واحدة لا تنقسم (إلا إن زادت عن صفحة) ----------
  const groups = [];
  if (model.opening || from) groups.push([{ kind: 'opening', h: ROW }]);
  for (const r of model.rows) {
    const g = [{ kind: 'row', r, h: ROW }];
    const extra = [...r.details];
    if (r.invoiceDiscount) extra.push(`خصم على الفاتورة: −${m(r.invoiceDiscount)}`);
    if (r.paidNow) extra.push(`دُفع عند الشراء: ${m(r.paidNow)} — والباقي آجل`);
    if (items && (r.items.length || extra.length)) {
      if (r.items.length) g.push({ kind: 'ihead', h: IHEAD });
      r.items.forEach((it, i) => g.push({ kind: 'item', it, h: IROW, last: i === r.items.length - 1 && !extra.length }));
      extra.forEach((t, i) => g.push({ kind: 'extra', text: t, h: IROW, last: i === extra.length - 1 }));
      g.push({ kind: 'pad', h: GAP });
    }
    groups.push(g);
  }
  if (!model.rows.length) groups.push([{ kind: 'empty', h: ROW * 1.6 }]);
  groups.push([{ kind: 'total', h: ROW + 4 }]);

  const HEAD1 = 238, HEADN = 66, FOOT = 34, CLOSE = 92;
  const bottom = single ? Infinity : PAGE_H - FOOT - 8;
  const pages = [];
  let cur = [];
  let y = HEAD1 + THEAD;
  const flush = () => { pages.push(cur); cur = []; y = HEADN + THEAD; };
  for (const g of groups) {
    const gh = g.reduce((a, b) => a + b.h, 0);
    if (y + gh > bottom && cur.length) {
      // حركة أطول من صفحة كاملة: تنقسم سطرًا سطرًا
      if (gh > bottom - HEADN - THEAD) {
        for (const b of g) { if (y + b.h > bottom && cur.length) flush(); cur.push(b); y += b.h; }
        continue;
      }
      flush();
    }
    cur.push(...g); y += gh;
  }
  const closeOnNew = y + CLOSE > bottom;
  pages.push(cur);
  if (closeOnNew) pages.push([]);

  const total = pages.length;
  return pages.map((list, pi) => {
    const first = pi === 0, lastPage = pi === total - 1;
    const bodyH = list.reduce((a, b) => a + b.h, 0);
    const pageH = single ? (HEAD1 + THEAD + bodyH + CLOSE + FOOT + 24) : PAGE_H;
    const c = document.createElement('canvas');
    c.width = Math.round(PAGE_W * S); c.height = Math.round(pageH * S);
    const g = c.getContext('2d');
    g.scale(S, S);
    g.fillStyle = '#fff'; g.fillRect(0, 0, PAGE_W, pageH);
    g.textBaseline = 'middle';
    const T = (s, x, yy, { size = 9, bold = false, color = C.ink, align = 'right', num = false } = {}) => {
      g.font = `${bold ? 700 : 500} ${size}px ${num ? NUM : AR}`;
      g.fillStyle = color; g.textAlign = align; g.direction = num ? 'ltr' : 'rtl';
      g.fillText(String(s), x, yy);
    };
    const hline = (yy, color = C.line, w = 0.6, x1 = L, x2 = R) => { g.strokeStyle = color; g.lineWidth = w; g.beginPath(); g.moveTo(x1, yy); g.lineTo(x2, yy); g.stroke(); };
    const box = (x, yy, w, hh, fillC, r = 6, stroke = null) => {
      g.beginPath(); g.roundRect(x, yy, w, hh, r);
      if (fillC) { g.fillStyle = fillC; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = 0.8; g.stroke(); }
    };

    // شريط علوي بلون المحل
    g.fillStyle = C.brand; g.fillRect(0, 0, PAGE_W, 5);
    let yy;
    if (first) {
      // المحل يمينًا (مع الشعار)، وعنوان المستند يسارًا
      let nameX = R;
      if (logo) {
        const s = Math.min(52 / logo.width, 52 / logo.height);
        g.drawImage(logo, R - logo.width * s, 26, logo.width * s, logo.height * s);
        nameX = R - 52 - 10;
      }
      T(fit(shop.name || '', `700 17px ${AR}`, 300), nameX, 38, { size: 17, bold: true });
      const contact = [shop.phone, shop.address].filter(Boolean).join('  ·  ');
      if (contact) T(fit(contact, `500 8.5px ${AR}`, 300), nameX, 58, { size: 8.5, color: C.muted });
      const taxNo = shop.settings?.tax?.number ? `مشتغل مرخّص ${shop.settings.tax.number}` : '';
      if (taxNo) T(taxNo, nameX, 71, { size: 8, color: C.muted });
      T('كشف حساب', L, 36, { size: 20, bold: true, color: C.brand, align: 'left' });
      T(`تاريخ الإصدار  ${dateText(to)}`, L, 58, { size: 8.5, color: C.muted, align: 'left' });
      hline(90, C.line, 0.8);

      // بطاقتا الزبون والفترة
      const half = (TW - 10) / 2;
      box(R - half, 100, half, 50, C.soft);
      T('الزبون', R - 12, 113, { size: 8, color: C.muted });
      T(fit(customer.name, `700 13px ${AR}`, half - 110), R - 12, 132, { size: 13, bold: true });
      if (customer.phone) T(customer.phone, R - half + 12, 132, { size: 9.5, color: C.muted, align: 'left', num: true });
      box(L, 100, half, 50, C.soft);
      T(`الفترة${periodLabel ? ` — ${periodLabel}` : ''}`, L + half - 12, 113, { size: 8, color: C.muted });
      T(`من ${dateText(from)}  إلى ${dateText(to)}`, L + half - 12, 132, { size: 11, bold: true });

      // ملخص الحساب: أربع خانات، والأخيرة الرصيد المستحق
      const tiles = [
        ['الرصيد السابق', model.opening],
        ['عليه في الفترة', model.debit],
        ['دفع في الفترة', model.credit],
        [model.closing >= 0 ? 'الرصيد المستحق' : 'له عندنا', Math.abs(model.closing)],
      ];
      const tw = (TW - 18) / 4;
      tiles.forEach(([label, v], i) => {
        const x = R - (i + 1) * tw - i * 6;
        const strong = i === 3;
        box(x, 160, tw, 46, strong ? (model.closing > 0 ? C.debit : C.brand) : '#fff', 6, strong ? null : C.line);
        T(label, x + tw - 10, 174, { size: 8, color: strong ? '#fff' : C.muted });
        T(`${m(v)} ${sym}`, x + tw - 10, 192, { size: 12.5, bold: true, color: strong ? '#fff' : C.ink, num: true, align: 'right' });
      });
      const nInv = model.rows.filter((r) => r.type === 'sale_credit').length;
      const meta = [`عدد الحركات: ${model.rows.length}`, nInv ? `الفواتير الآجلة: ${nInv}` : null,
        oldest && model.closing > 0 ? `أقدم دين غير مسدَّد: ${dateText(oldest)} (منذ ${Math.max(0, Math.floor((new Date(to) - new Date(oldest)) / 86400000))} يومًا)` : null].filter(Boolean).join('   ·   ');
      T(meta, R, 220, { size: 8, color: C.muted });
      yy = HEAD1;
    } else {
      T(fit(shop.name || '', `700 11px ${AR}`, 260), R, 26, { size: 11, bold: true });
      T(`كشف حساب ${customer.name} — تابع`, L, 26, { size: 10, bold: true, color: C.brand, align: 'left' });
      T(`من ${dateText(from)} إلى ${dateText(to)}`, L, 42, { size: 8, color: C.muted, align: 'left' });
      hline(54, C.line, 0.8);
      yy = HEADN;
    }

    // رأس الجدول
    box(L, yy, TW, THEAD - 3, C.brand, 4);
    const th = (s, x, align = 'right') => T(s, x, yy + (THEAD - 3) / 2, { size: 8.5, bold: true, color: '#fff', align });
    th('التاريخ', X.date - 8); th('المستند', X.doc - 6); th('البيان', X.what - 6);
    th(`عليه ${sym}`, X.debit + W.debit - 8); th(`دفع ${sym}`, X.credit + W.credit - 8); th(`الرصيد ${sym}`, X.bal + W.bal - 8);
    yy += THEAD;

    const amt = (v, colRight, color = C.ink, bold = true) => T(m(v), colRight - 8, yy + ROW / 2, { size: 9.5, bold, color, num: true });
    let insetTop = null;
    for (const b of list) {
      if (b.kind === 'opening') {
        g.fillStyle = C.soft; g.fillRect(L, yy, TW, ROW);
        if (from) T(dateText(from), X.date - 8, yy + ROW / 2, { size: 8.5, color: C.muted, num: true });
        T('رصيد سابق (منقول)', X.what - 6, yy + ROW / 2, { size: 9.5, bold: true });
        amt(model.opening, X.bal + W.bal);
        hline(yy + ROW);
      } else if (b.kind === 'row') {
        const r = b.r;
        T(dateText(r.at), X.date - 8, yy + ROW / 2, { size: 8.5, color: C.muted, num: true });
        if (r.ref) T(r.ref, X.doc - 6, yy + ROW / 2, { size: 8.5, color: C.ink, num: true });
        const what = [r.label, r.method ? `— ${r.method}` : '', r.note && !(items && r.details.length) ? `— ${r.note}` : ''].filter(Boolean).join(' ');
        T(fit(what, `700 9.5px ${AR}`, whatW), X.what - 6, yy + ROW / 2, { size: 9.5, bold: true });
        if (r.amount > 0) amt(r.amount, X.debit + W.debit, C.debit);
        if (r.amount < 0) amt(-r.amount, X.credit + W.credit, C.credit);
        amt(r.balance, X.bal + W.bal);
        hline(yy + ROW);
      } else if (b.kind === 'ihead' || b.kind === 'item' || b.kind === 'extra') {
        if (insetTop === null) insetTop = yy;
        g.fillStyle = C.inset; g.fillRect(IN.l, yy, IN.r - IN.l, b.h);
        g.fillStyle = C.line; g.fillRect(IN.r - 1.5, yy, 1.5, b.h); // خط جانبي يربط الأصناف بفاتورتها
        const cx = { total: IN.l + 8, price: IN.l + 8 + IW.total, qty: IN.l + 8 + IW.total + IW.price };
        const nameR = IN.r - 10, nameW = nameR - (cx.qty + IW.qty) - 6;
        const mid = yy + b.h / 2;
        if (b.kind === 'ihead') {
          T('الصنف', nameR, mid, { size: 7.5, color: C.faint });
          T('الكمية', cx.qty + IW.qty - 6, mid, { size: 7.5, color: C.faint });
          T('السعر', cx.price + IW.price - 6, mid, { size: 7.5, color: C.faint });
          T('المجموع', cx.total + IW.total - 6, mid, { size: 7.5, color: C.faint });
        } else if (b.kind === 'item') {
          const it = b.it;
          T(fit(it.name, `500 8.5px ${AR}`, nameW), nameR, mid, { size: 8.5, color: C.ink });
          T(formatQty(it.qty), cx.qty + IW.qty - 6, mid, { size: 8.5, color: C.muted, num: true });
          T(m(it.price), cx.price + IW.price - 6, mid, { size: 8.5, color: C.muted, num: true });
          T(m(it.total), cx.total + IW.total - 6, mid, { size: 8.5, bold: true, num: true });
          if (it.discount) T(`خصم ${m(it.discount)}`, cx.qty - 4, mid, { size: 7, color: C.debit });
        } else {
          T(fit(b.text, `500 8px ${AR}`, nameR - IN.l - 8), nameR, mid, { size: 8, color: C.muted });
        }
        if (b.last) hline(yy + b.h, C.line, 0.4, IN.l, IN.r);
      } else if (b.kind === 'pad') {
        hline(yy + b.h, C.line);
        insetTop = null;
      } else if (b.kind === 'empty') {
        T('لا حركات في هذه الفترة', PAGE_W / 2, yy + b.h / 2, { size: 10, color: C.muted, align: 'center' });
        hline(yy + b.h);
      } else if (b.kind === 'total') {
        hline(yy + 1, C.ink, 1.2);
        T('المجموع', X.what - 6, yy + 4 + ROW / 2, { size: 10, bold: true });
        T(m(model.debit), X.debit + W.debit - 8, yy + 4 + ROW / 2, { size: 10, bold: true, num: true, color: C.debit });
        T(m(model.credit), X.credit + W.credit - 8, yy + 4 + ROW / 2, { size: 10, bold: true, num: true, color: C.credit });
        T(m(model.closing), X.bal + W.bal - 8, yy + 4 + ROW / 2, { size: 10, bold: true, num: true });
        hline(yy + b.h, C.ink, 1.2);
      }
      yy += b.h;
    }

    if (lastPage) {
      yy += 16;
      const bw = 220;
      const owed = model.closing > 0;
      box(L, yy, bw, 62, owed ? '#fdf0ef' : C.brandSoft, 8);
      g.fillStyle = owed ? C.debit : C.brand; g.fillRect(L + bw - 4, yy, 4, 62);
      T(owed ? `الرصيد المستحق حتى ${dateText(to)}` : model.closing < 0 ? `له عندنا حتى ${dateText(to)}` : `الحساب مسدَّد حتى ${dateText(to)}`, L + bw - 14, yy + 18, { size: 8.5, color: C.muted });
      T(`${m(Math.abs(model.closing))} ${sym}`, L + bw - 14, yy + 42, { size: 19, bold: true, color: owed ? C.debit : C.brand, num: true });
      const noteX = R, noteW = TW - bw - 24;
      T('ملاحظات', noteX, yy + 12, { size: 8.5, bold: true, color: C.muted });
      T(fit('نرجو مراجعة الكشف، وإن وجدتم أي اختلاف فأخبرونا لنطابق الحساب.', `500 8.5px ${AR}`, noteW), noteX, yy + 30, { size: 8.5, color: C.ink });
      T(fit('شكرًا لتعاملكم معنا.', `500 8.5px ${AR}`, noteW), noteX, yy + 46, { size: 8.5, color: C.ink });
    }

    // تذييل كل صفحة
    const fy = pageH - FOOT / 2 - 4;
    hline(pageH - FOOT, C.line, 0.6);
    T(fit([shop.name, shop.phone].filter(Boolean).join(' · '), `500 7.5px ${AR}`, 250), R, fy, { size: 7.5, color: C.faint });
    T(`صفحة ${pi + 1} من ${total}`, L, fy, { size: 7.5, color: C.faint, align: 'left' });
    return c;
  });
}

function canvasJpeg(canvas) {
  return new Promise((resolve) => canvas.toBlob(async (b) => resolve(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', 0.92));
}

/** ملف الكشف: 'pdf' (صفحات A4) أو 'image' (صورة واحدة). */
export async function statementFile(data, kind) {
  await fontsReady();
  const safe = String(data.customer.name).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);
  if (kind === 'image') {
    const [c] = renderStatement(data, { single: true });
    const jpeg = await canvasJpeg(c);
    return { blob: new Blob([jpeg], { type: 'image/jpeg' }), name: `كشف-حساب-${safe}.jpg`, mime: 'image/jpeg' };
  }
  const pages = [];
  for (const c of renderStatement(data)) pages.push({ jpeg: await canvasJpeg(c), width: c.width, height: c.height });
  return { blob: new Blob([pdfFromJpegs(pages, S)], { type: 'application/pdf' }), name: `كشف-حساب-${safe}.pdf`, mime: 'application/pdf' };
}

/** كل ما يلزم لرسم الكشف لفترة: النموذج والتواريخ والشعار. */
export async function statementData(customer, { kind = 'open', items = true, loaded = null, now = Date.now() } = {}) {
  const entries = customer.raw || [];
  const docs = loaded || await loadDocs(entries);
  const fromIso = periodStart(kind, entries, now);
  const model = statementModel({ entries, docs: docs.docs, payNames: docs.payNames, from: fromIso });
  const firstAt = entries.length ? entries.reduce((a, e) => (e.created_at < a ? e.created_at : a), entries[0].created_at) : new Date(now).toISOString();
  let logo = null;
  try { logo = await loadImg(await app.media.logoUrl()); } catch { logo = null; }
  return {
    model, shop: app.shop || {}, customer, items, logo,
    from: fromIso || firstAt, to: new Date(now).toISOString(), periodLabel: STATEMENT_PERIODS[kind],
    currency: app.shop?.base_currency || 'ILS', oldest: oldestUnpaidAt(entries), loaded: docs,
  };
}

/**
 * ورقة «كشف الحساب»: الفترة، أصناف الفواتير (تشغيل/إيقاف)، ثم PDF أو صورة أو رسالة نصية.
 * customer: من app.customers.get (فيه raw = القيود الفعلية). openLink: يفتح رابط واتساب.
 */
export function statementSheet(customer, { openLink }) {
  const currency = app.shop?.base_currency || 'ILS';
  // الافتراضي: الدين المفتوح منذ آخر تسديد كامل (أو كل الحركات إن لم يُسدَّد قط)
  let kind = 'open';
  let items = true;
  let loaded = null;
  const chips = h('div', { class: 'chips' });
  const preview = h('div', { class: 'muted small' });
  const build = async () => { const d = await statementData(customer, { kind, items, loaded }); loaded = d.loaded; return d; };
  const paint = async () => {
    fill(chips, ...Object.entries(STATEMENT_PERIODS).map(([k, label]) =>
      h('button', { class: `chip ${kind === k ? 'on' : ''}`, type: 'button', onclick: () => { kind = k; paint(); } }, label)));
    const d = await build();
    fill(preview, `من ${dateText(d.from)} إلى ${dateText(d.to)} · الحركات: ${d.model.rows.length}`,
      d.model.opening ? ` · رصيد سابق ${formatMoney(d.model.opening, currency)}` : '', ` · الرصيد ${formatMoney(d.model.closing, currency)}`);
  };
  const send = async (how, close) => {
    try {
      const d = await build();
      if (how === 'text') {
        openLink(whatsappLink(customer.phone, statementDetailText({ shopName: d.shop.name, customerName: customer.name, model: d.model, currency, period: `${d.periodLabel} (من ${dateText(d.from)} إلى ${dateText(d.to)})`, items, formatDate: dateText })));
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
    switchRow({ title: 'أصناف كل فاتورة', sub: 'تحت كل فاتورة جدول ما فيها: الصنف والكمية والسعر', checked: items, onchange: (v) => { items = v; } }),
    button('أرسل PDF', { block: true, size: 'lg', icon: 'clipboard', onclick: () => send('pdf', close) }),
    button('صورة', { kind: 'outline', block: true, icon: 'camera', onclick: () => send('image', close) }),
    button('رسالة نصية', { kind: 'outline', block: true, icon: 'receipt', onclick: () => send('text', close) }),
  ), { title: `كشف حساب ${customer.name}` });
  paint();
}
