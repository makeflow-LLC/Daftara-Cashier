// يرسم الفاتورة صورةً على canvas من نموذجها (domain/invoice.js): الجهاز نفسه يشكّل الحروف العربية،
// فلا خطوط ولا مكتبات. منها صورة واتساب (JPEG) وملف PDF.
import { receiptModel, pdfFromJpeg } from '../../domain/invoice.js';
import { app } from '../../core/app.js';
import { loadQr, qrMatrix } from '../../ui/qr.js';

const W = 720;
const PAD = 40;
const FONT = '"Noto Naskh Arabic","Noto Sans Arabic",system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif';

/** يجلب كل ما تحتاجه الفاتورة من قاعدة الجهاز. */
export async function loadInvoiceData(invoiceId) {
  const { invoice, lines } = await app.sales.invoice(invoiceId);
  const [payments, methods, customer, supplier, logoUrl] = await Promise.all([
    app.db.payments.where('invoice_id').equals(invoiceId).toArray(),
    app.db.payment_methods.toArray(),
    invoice.customer_id ? app.db.customers.get(invoice.customer_id) : null,
    invoice.supplier_id ? app.db.suppliers.get(invoice.supplier_id) : null,
    app.media.logoUrl(),
  ]);
  const loyalty = app.feature('loyalty') ? await app.loyalty.forInvoice(invoice) : null;
  const data = { invoice, lines, payments, methodNames: new Map([...methods, ...app.accounting.boxes()].map((m) => [m.id, m.name])), customer, supplier, shop: app.shop || {}, loyalty };
  return { ...data, model: receiptModel(data), logoUrl };
}

function wrap(g, text, max) {
  const words = String(text).split(' ');
  const out = [];
  let line = '';
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (line && g.measureText(t).width > max) { out.push(line); line = w; } else line = t;
  }
  if (line) out.push(line);
  return out;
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

/** يرسم الفاتورة ويرجع canvas. */
const QR_CELL = 10;   // بكسل لكل خانة: يبقى مقروءًا بعد تصغير الصورة لعرض الطابعة الحرارية
const QR_QUIET = 4;

export async function renderInvoiceCanvas(model, logoUrl = null) {
  const logo = await loadImg(logoUrl);
  // دعوة المتجر (رمز QR): إن تعذّر تحميل المكتبة تُطبع الفاتورة بلا الرمز
  let qr = null;
  if (model.promo) { try { qr = qrMatrix(await loadQr(), model.promo.url); } catch { qr = null; } }
  const qrSide = qr ? (qr.n + QR_QUIET * 2) * QR_CELL : 0;
  const c = document.createElement('canvas');
  const g0 = c.getContext('2d');
  // نحسب الارتفاع أولًا (الأسماء الطويلة تنكسر على سطرين)
  g0.font = `600 30px ${FONT}`;
  const nameLines = model.rows.map((r) => wrap(g0, r.name, W - PAD * 2));
  // ملاحظة كل صنف تحت اسمه، وملاحظة الفاتورة تحت المجاميع
  g0.font = `400 26px ${FONT}`;
  const noteLines = model.rows.map((r) => (r.note ? wrap(g0, r.note, W - PAD * 2) : []));
  g0.font = `600 28px ${FONT}`;
  const memoLines = model.memo ? wrap(g0, `ملاحظة: ${model.memo}`, W - PAD * 2) : [];
  // جوال الزبون وعنوانه (فاتورة توصيل): العنوان الطويل ينكسر على أسطر. الرقم معزول الاتجاه حتى تبقى + في أوله
  g0.font = `400 28px ${FONT}`;
  const contactLines = (model.contact || []).flatMap((ct) => wrap(g0, `${ct.label}: ${ct.ltr ? `\u2066${ct.value}\u2069` : ct.value}`, W - PAD * 2));
  g0.font = `600 30px ${FONT}`;
  let H = PAD + (logo ? 110 : 0) + 56 + (model.shopPhone ? 36 : 0) + (model.shopAddress ? 36 : 0) + 30 + 50 + (model.party ? 44 : 0) + contactLines.length * 44 + 20;
  const hasCalc = (r) => !!(r.calc || r.total); // سطر وصف بلا حساب (تفاصيل طلبية): الاسم وحده
  nameLines.forEach((ls, i) => { H += ls.length * 40 + noteLines[i].length * 36 + (hasCalc(model.rows[i]) ? 40 : 0) + 14; });
  H += 20 + model.totals.reduce((a, t) => a + (t.strong ? 64 : 42), 0) + (memoLines.length ? 24 + memoLines.length * 40 : 0) + (model.foot ? 70 : 20) + PAD;
  g0.font = `600 26px ${FONT}`;
  const promoLines = qr ? wrap(g0, model.promo.text, W - PAD * 2) : [];
  if (qr) H += 30 + promoLines.length * 36 + qrSide + 40;
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.textBaseline = 'top';
  const R = W - PAD, L = PAD;
  const text = (s, x, y, { size = 28, weight = 400, color = '#201e1d', align = 'right', dir = 'rtl' } = {}) => {
    g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.direction = dir; g.fillText(s, x, y);
  };
  const dash = (y) => { g.strokeStyle = '#bab6b6'; g.lineWidth = 2; g.setLineDash([8, 6]); g.beginPath(); g.moveTo(L, y); g.lineTo(R, y); g.stroke(); g.setLineDash([]); };
  let y = PAD;
  if (logo) { const s = Math.min(96 / logo.width, 96 / logo.height); g.drawImage(logo, (W - logo.width * s) / 2, y, logo.width * s, logo.height * s); y += 110; }
  text(model.shopName, W / 2, y, { size: 40, weight: 700, align: 'center' }); y += 56;
  if (model.shopPhone) { text(model.shopPhone, W / 2, y, { size: 26, color: '#605d5d', align: 'center', dir: 'ltr' }); y += 36; }
  if (model.shopAddress) { text(model.shopAddress, W / 2, y, { size: 26, color: '#605d5d', align: 'center' }); y += 36; }
  y += 10; dash(y); y += 20;
  text(`${model.title} ${model.number}`, R, y, { size: 28, weight: 700 });
  text(model.date, L, y, { size: 26, weight: 600, align: 'left', dir: 'ltr' }); y += 50;
  if (model.party) { text(model.party, R, y, { size: 28 }); y += 44; }
  for (const ln of contactLines) { text(ln, R, y, { size: 28 }); y += 44; }
  dash(y); y += 20;
  model.rows.forEach((r, i) => {
    for (const ln of nameLines[i]) { text(ln, R, y, { size: 30, weight: r.plain ? 400 : 600 }); y += 40; }
    for (const ln of noteLines[i]) { text(ln, R, y, { size: 26 }); y += 36; }
    if (!hasCalc(r)) { y += 14; return; }
    text(r.calc, R, y, { size: 26, color: '#605d5d', dir: 'ltr', align: 'right' });
    text(r.total, L, y, { size: 28, weight: 700, align: 'left', dir: 'ltr' }); y += 40 + 14;
  });
  if (model.rows.length) { dash(y); y += 20; } // سند القبض بلا سطور: الخط السابق يكفي
  for (const t of model.totals) {
    const size = t.strong ? 40 : 28;
    text(t.label, R, y, { size, weight: t.strong ? 700 : 400, color: t.strong ? '#201e1d' : '#605d5d' });
    text(t.value, L, y, { size, weight: 700, align: 'left', dir: 'ltr', color: t.strong ? '#0e7a51' : '#201e1d' });
    y += t.strong ? 64 : 42;
  }
  if (memoLines.length) { y += 8; dash(y); y += 16; for (const ln of memoLines) { text(ln, R, y, { size: 28, weight: 600 }); y += 40; } }
  if (model.foot) { y += 16; text(model.foot, W / 2, y, { size: 26, color: '#605d5d', align: 'center' }); y += 54; } else y += 20;
  if (qr) {
    dash(y); y += 20;
    for (const ln of promoLines) { text(ln, W / 2, y, { size: 26, weight: 600, align: 'center' }); y += 36; }
    const x0 = (W - qrSide) / 2 + QR_QUIET * QR_CELL;
    const y0 = y + QR_QUIET * QR_CELL;
    g.fillStyle = '#000';
    for (let r = 0; r < qr.n; r++) for (let col = 0; col < qr.n; col++) if (qr.dark(r, col)) g.fillRect(x0 + col * QR_CELL, y0 + r * QR_CELL, QR_CELL, QR_CELL);
    y += qrSide;
    text(model.promo.short, W / 2, y, { size: 24, color: '#605d5d', align: 'center', dir: 'ltr' });
  }
  return c;
}

function canvasBlob(canvas, type, q) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, q));
}

/** الفاتورة كملف: 'image' (JPEG) أو 'pdf'. يرجع { blob, name, mime, model }. */
export async function invoiceFile(invoiceId, kind = 'image') {
  const { model, logoUrl } = await loadInvoiceData(invoiceId);
  const canvas = await renderInvoiceCanvas(model, logoUrl);
  const jpeg = await canvasBlob(canvas, 'image/jpeg', 0.9);
  const base = `invoice-${model.number}`;
  if (kind === 'pdf') {
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    return { blob: new Blob([pdfFromJpeg(bytes, canvas.width, canvas.height)], { type: 'application/pdf' }), name: `${base}.pdf`, mime: 'application/pdf', model };
  }
  return { blob: jpeg, name: `${base}.jpg`, mime: 'image/jpeg', model };
}
