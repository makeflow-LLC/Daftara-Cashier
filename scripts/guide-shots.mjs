// يلتقط صور الدليل المصوّر (guide/*.webp) من التطبيق نفسه ببيانات محل تجريبي.
//   npm run guide:shots            كل الصور
//   npm run guide:shots -- sale    صورة واحدة أو أكثر بالاسم
// يحتاج Playwright مع Chromium (غير مذكور في package.json حتى لا يثقل التثبيت): npm i --no-save playwright
// كل اسم هنا يقابل shots في مواضيع src/domain/guide.js — صورة جديدة = سطر في SHOTS ثم أعد تشغيل هذا الملف.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

// name: اسم الملف. path: الشاشة ({customer} وغيره من البيانات التجريبية). before: يُنفَّذ داخل الصفحة قبل فتحها.
// steps: ضغطات بعد الفتح ({ text } نص الزر، { click } محدِّد CSS، { type } كتابة في الخانة المفتوحة، { press } مفتاح).
const cart = async () => {
  const { app } = await import('/src/core/app.js');
  const { makeLine } = await import('/src/domain/cart.js');
  const all = await app.products.list();
  const pick = (n, qty) => { const p = all.find((x) => x.name.startsWith(n)); return makeLine(p, { qty: qty * 1000, avgCost: p.cost_price }); };
  await app.sales.saveCurrent({ lines: [pick('حليب', 2), pick('تونة', 3), pick('خبز', 4), pick('سائل جلي', 1)], discount: null });
};
// محاسبك الافتراضي: وسيط تجريبي يجيب، واقتراح «اسألني» جاهز
const coachReady = async () => {
  localStorage.setItem('cashier-coach', JSON.stringify({ day: new Date().toLocaleDateString('en-CA'), turn: 1 }));
  const real = window.fetch;
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  window.fetch = async (url, o = {}) => {
    if (!String(url).includes('/cashier/ai')) return real(url, o);
    if ((o.method || 'GET') === 'GET') return json({ ok: true, on: true, v: 2, read: true });
    return json({ ok: true, quota: { limit: 10, left: 9, ai: false, shop: '' }, output: [{ type: 'message', content: [{ type: 'output_text', text: 'دفع **50 ₪** اليوم، وبقي عليه **55 ₪**.\n>> أرسل له كشف الحساب | كم اشترى هذا الشهر؟' }] }] });
  };
};
// الفاتورة اليدوية: سلة فارغة، ثم تُكتب في الورقة ثلاثة سطور (صنفان باليد وصنف مسجّل) بخطوات type/press
const manualDraft = async () => {
  const { app } = await import('/src/core/app.js');
  await app.sales.saveCurrent({ lines: [], discount: null });
};
// برنامج ويندوز بأجهزة موصولة: طابعة 80 ملم ودرج، شاشتان، ميزان يقرأ 1.35 كغ، وطابعة ملصقات
const posDesk = async () => {
  const { app } = await import('/src/core/app.js');
  const { devices } = await import('/src/core/devices.js');
  const ok = async () => ({ ok: true });
  app.info.os = 'win32';
  window.cashierDesktop = {
    printers: async () => [{ name: 'XP-80C', label: 'XP-80C' }, { name: 'XP-365B', label: 'XP-365B (ملصقات)' }], send: ok, warm: ok,
    ports: async () => ({ ok: true, value: [{ path: 'COM3', label: 'USB Serial Port (COM3)' }] }), scanNet: async () => ({ ok: true, value: [] }),
    scaleStart: async (o, onText) => { window.stubScale = setInterval(() => onText('ST,GS,+  1.350kg\r\n'), 200); return { ok: true }; }, scaleStop: async () => { clearInterval(window.stubScale); },
    displayInfo: async () => ({ count: 2 }), displayShow: async () => true, displayHide: ok, displayExtend: ok, displayTouch: ok, kiosk: async () => ({ startup: true, full: true }), setKiosk: async (p) => p,
  };
  await app.meta.set('printer', { target: { kind: 'win', name: 'XP-80C' }, paper: 80, auto: true, drawer: true });
  await app.meta.set('scanner:ok', true);
  await devices.save('display', { on: true });
  await devices.save('scale', { on: true, path: 'COM3', baud: 9600 });
  await devices.save('labels', { target: { kind: 'win', name: 'XP-365B' }, size: '40x30' });
};
// صنف جاهز بلا سعر: أول بيع يسأل عن سعره
const starterOne = async () => {
  const { app } = await import('/src/core/app.js');
  await app.sales.saveCurrent({ lines: [], discount: null });
  await app.products.addStarter([{ key: 'موز', name: 'موز', unit: 'kg', category: 'فواكه', quick: true }]);
};
// تحويلات بإشعاراتها، منها إشعار استُعمل مرتين، وواحد وصل
const transfersOn = async () => {
  const { app } = await import('/src/core/app.js');
  if ((await app.transfers.list()).rows.some((r) => r.notice)) return;
  const { makeCustomLine } = await import('/src/domain/cart.js');
  const m = (await app.sales.paymentMethods()).filter((x) => x.kind === 'transfer');
  const day = new Date().toISOString().slice(0, 10);
  const sell = (amount, method, ref, sender) => app.sales.checkout({ lines: [makeCustomLine({ name: 'بضاعة', amount, key: ref + amount })], payments: [{ kind: 'transfer', method_id: method.id, amount, notice: { ref, sender, amount, day } }] });
  await sell(15000, m[0], '100234567', 'سامي عبد الله'); await sell(8500, m[1], '900417733', 'هدى يوسف'); await sell(4200, m[0], '100234591', 'محمود النجار');
  const rows = (await app.transfers.list()).rows;
  await app.transfers.mark([{ id: rows[2].id, state: 'arrived' }]);
};
const noticeDup = async () => {
  const { app } = await import('/src/core/app.js');
  const { makeLine } = await import('/src/domain/cart.js');
  const p = (await app.products.list()).find((x) => x.name.startsWith('تونة'));
  await app.sales.saveCurrent({ lines: [makeLine(p, { qty: 7000, avgCost: p.cost_price })], discount: null });
};
const statementRead = async () => {
  const { sendToMatch } = await import('/src/features/transfers/match.js');
  const day = new Date().toISOString().slice(0, 10);
  setTimeout(() => sendToMatch({ statement: { currency: 'ILS', lines: [
    { date: day, text: 'حوالة واردة سامي عبد الله', ref: '100234567', in: 150, out: null }, { date: day, text: 'حوالة واردة محمود النجار', ref: '100234591', in: 42, out: null }, { date: day, text: 'إيداع نقدي', ref: '100234702', in: 300, out: null },
  ] } }), 700);
};
const invoiceRead = async () => {
  const { sendToPurchase } = await import('/src/features/inventory/read-invoice.js');
  const l = (name, qty, unit, price) => ({ name, qty, unit, price, total: qty * price });
  setTimeout(() => sendToPurchase({ files: [], images: [], reading: { kind: 'invoice', problem: null, invoice: { supplier: 'مؤسسة النور للتوزيع', number: '4471', date: null, currency: 'ILS', discount: null, tax: null, total: 246, lines: [
    l('تونة 160 غم', 24, 'حبة', 5.5), l('شاي أسود 100 كيس', 6, 'علبة', 9.5), l('سكر أبيض 1 كيلو', 12, 'حبة', 4.75)] } } }), 700);
};
// «صوّر الرف»: الصورة التجريبية نفسها، وجواب القارئ من أماكنها المعروفة
const shelfStub = (img, truth) => {
  const real = window.fetch, json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  const seen = new Set(), price = { 'شاي': 9.5, 'قهوة': 14, 'تمر': 12, 'تونة': 5.5, 'فول': 3, 'معجون': 4, 'زيت': 11, 'عصير': 6 };
  const items = truth.filter(([n]) => !seen.has(n) && seen.add(n)).map(([name, ...box]) => { const w = name.split(' ')[0]; return { name, box, price: price[w] || null, category: { 'عصير': 'مشروبات', 'شاي': 'مشروبات ساخنة', 'قهوة': 'مشروبات ساخنة' }[w] || 'معلبات' }; });
  window.fetch = async (url, o = {}) => {
    if (!String(url).includes('/cashier/ai')) return real(url, o);
    if ((o.method || 'GET') === 'GET') return json({ ok: true, on: true, v: 2, read: true });
    window.shelfAsked = JSON.parse(o.body);
    return json({ ok: true, quota: { limit: 10, left: 9, ai: false, shop: '' }, output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ items, problem: null }) }] }] });
  };
  const file = new File([Uint8Array.from(atob(img), (c) => c.charCodeAt(0))], 'shelf.jpg', { type: 'image/jpeg' });
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () { if (this.type !== 'file') return click.call(this); const d = new DataTransfer(); d.items.add(file); this.files = d.files; this.dispatchEvent(new Event('change')); HTMLInputElement.prototype.click = click; return undefined; };
};
const FIX = 'tests/fixtures/reading/shelf';
const shelfReady = `(${shelfStub})(${JSON.stringify(readFileSync(`${FIX}.jpg`).toString('base64'))}, ${readFileSync(`${FIX}.json`, 'utf8')})`;
// موظفان لكل منهما صندوقه، وتعديلات بأسمائهم (آخر اللقطات: يبقى نظام الموظفين مفعّلًا بعدها)
const teamOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { makeCustomLine } = await import('/src/domain/cart.js');
  if (app.staff) return;
  if (await app.cash.openSession()) await app.cash.close((await app.cash.summary()).expectedCash);
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
  const m = (id, name) => ({ id, name, role: 'cashier', perms: ['sell'], pv: 2, pin: { salt: 'x', hash: 'x' }, active: true });
  await app.updateShopSettings({ staff: { enabled: true, owner: { name: 'أبو محمد', pin: { salt: 'x', hash: 'x' } }, members: [m(a, 'سامي'), m(b, 'رامي')] }, cashierDrawers: true });
  const cash = (await app.sales.paymentMethods()).find((x) => x.kind === 'cash');
  const sell = (amount) => app.sales.checkout({ lines: [makeCustomLine({ name: 'بضاعة', amount, key: `t${amount}` })], payments: [{ kind: 'cash', method_id: cash.id, amount }] });
  await app.setUser(a); await app.cash.open(10000); await sell(18500); await sell(7250);
  await app.setUser(b); await app.cash.open(10000); const r = await sell(9400); await sell(12600); await app.sales.voidInvoice(r.invoice.id); await app.cash.close(22100);
  const p = (await app.products.list())[0]; await app.products.save({ ...p, sell_price: p.sell_price + 100 });
  await app.setUser(a);
  const c = (await app.db.customers.toArray())[0]; await app.store.patch('customers', c.id, { credit_limit: 50000 });
  await app.setUser('owner');
};
const proTools = async () => { const { app } = await import('/src/core/app.js'); await app.meta.set('acc:advanced', true); };
const taxOn = async () => { const { app } = await import('/src/core/app.js'); await app.updateShopSettings({ tax: { enabled: true, rate: 1600, inclusive: true, number: '562481357' } }); };
const directOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { makeLine } = await import('/src/domain/cart.js');
  await app.updateShopSettings({ tax: { enabled: false }, features: { ...app.features, directSale: true } });
  const all = await app.products.list();
  const pick = (n, qty) => { const p = all.find((x) => x.name.startsWith(n)); return makeLine(p, { qty: qty * 1000, avgCost: p.cost_price }); };
  await app.sales.saveCurrent({ lines: [pick('حليب', 1), pick('خبز', 2)], discount: null });
};
// دفتر الطلبيات: يُشغَّل (المحل التجريبي بقالة) وتُضاف ثلاث طلبيات مرة واحدة
const ordersOn = async () => {
  const { app } = await import('/src/core/app.js');
  await app.updateShopSettings({ features: { ...app.features, orders: true } });
  if ((await app.orders.list()).length) return;
  const ms = await app.sales.paymentMethods();
  const cash = ms.find((m) => m.kind === 'cash'), bank = ms.find((m) => m.kind === 'transfer');
  const day = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  await app.orders.save({ customer_name: 'أم علي', phone: '0599123456', channel: 'whatsapp', title: 'كروت شخصية 1000', details: 'ورق 350 غم، وجهان\nالشعار مرسل على واتساب', due_date: day(0), total: 10000 }, { deposit: { amount: 3000, account: cash.id } });
  await app.orders.save({ customer_name: 'مدرسة النور', phone: '0598000111', channel: 'shop', title: 'دفاتر فواتير 20', due_date: day(-2), total: 40000 }, { deposit: { amount: 10000, account: bank.id } });
  const c = await app.orders.save({ customer_name: 'محمود', channel: 'facebook', title: 'بنر محل 3×1', due_date: day(4), total: 15000, delivery: 'delivery', address: 'الرمال، شارع الشهداء' });
  await app.orders.setStatus(c.order.id, 'ready');
};
// إقفال السنة: حركات في السنة الماضية (بيع، مصروف، مسحوبات)، ثم closingOn يقفلها
const closingData = async () => {
  const { app } = await import('/src/core/app.js');
  const { makeLine } = await import('/src/domain/cart.js');
  await app.meta.set('acc:advanced', true);
  if (await app.meta.get('shots:closing')) return;
  const y = new Date().getFullYear() - 1;
  const at = (m, d) => new Date(y, m - 1, d, 11, 0).toISOString();
  const all = await app.products.list();
  const cash = (await app.sales.paymentMethods()).find((m) => m.kind === 'cash');
  for (const [m, d, n, q] of [[3, 12, 'حليب', 200], [6, 20, 'تونة', 300], [9, 5, 'خبز', 750], [11, 28, 'سائل جلي', 150]]) {
    const p = all.find((x) => x.name.startsWith(n));
    const line = makeLine(p, { qty: q * 1000, avgCost: p.cost_price });
    await app.sales.checkout({ lines: [line], payments: [{ kind: 'cash', method_id: cash.id, amount: line.unit_price * q }], at: at(m, d) });
  }
  await app.expenses.save({ category: 'rent', amount: 30000, method: null, spent_at: at(6, 1) });
  await app.expenses.save({ category: 'electricity', amount: 14000, method: null, spent_at: at(10, 3) });
  const bank = (await app.accounting.moneyChoices()).find((m) => !m.drawer);
  if (bank) await app.accounting.saveVoucher({ type: 'receipt', amount: 600000, account: bank.id, contra: 'owner', note: 'رأس مال', date: at(1, 2) });
  await app.meta.set('shots:closing', true);
};
const closingOn = async () => {
  const { app } = await import('/src/core/app.js');
  if (!(await app.accounting.closings()).length) await app.accounting.closeYear(`${new Date().getFullYear() - 1}-12-31`);
};
// الاشتراك: الصورة بزر «ادفع بجوال باي» ظاهرًا، أيًّا كان رد الوسيط ساعة التصوير
const payOn = () => {
  const real = globalThis.fetch;
  globalThis.fetch = (u, o) => (String(u).startsWith('https://makeflow.tech/apps/pay/') ? Promise.resolve(new Response('{"ok":true,"on":true}')) : real(u, o));
};
// مبيعات الأسبوع الماضي لأعمدة الرئيسية، وتُزال بعد صورتها حتى لا تدخل بقية الصور
const weekOn = async () => {
  const { app } = await import('/src/core/app.js');
  const one = (await app.db.invoices.where('type').equals('sale').toArray())[0];
  const totals = [42000, 51500, 38000, 47500, 61000, 45000, 39000];
  await app.db.invoices.bulkPut(totals.map((total, i) => ({ ...one, id: `week-${i}`, number: `W-${i}`, total, created_at: new Date(Date.now() - (i + 1) * 86400000 - 60000).toISOString() })));
};
const weekOff = async () => { const { app } = await import('/src/core/app.js'); await app.db.invoices.bulkDelete([0, 1, 2, 3, 4, 5, 6].map((i) => `week-${i}`)); };
// محل جوالات: صنف بأرقام أجهزته، وجهاز منه بِيع لزبون
// موديل بمقاساته وألوانه، وأصناف بتواريخ صلاحية
const variantsOn = async () => {
  const { app } = await import('/src/core/app.js');
  await app.updateShopSettings({ features: { ...app.features, variants: true } });
  const { variantKey } = await import('/src/domain/variants.js');
  const list = await app.products.list({ models: true });
  let m = list.find((p) => p.name === 'تيشيرت قطن');
  if (!m) {
    const qty = {}; [['أسود', [4, 6, 5, 2]], ['أبيض', [3, 5, 0, 1]], ['كحلي', [2, 4, 3, 0]]].forEach(([color, q]) => ['S', 'M', 'L', 'XL'].forEach((size, i) => { qty[variantKey({ size, color })] = q[i] * 1000; }));
    m = (await app.products.saveModel({ name: 'تيشيرت قطن', sell_price: 4500, cost_price: 2600 }, { sizes: ['S', 'M', 'L', 'XL'], colors: ['أسود', 'أبيض', 'كحلي'], qty, codes: true })).product;
  }
  return { ids: { model: m.id } };
};
const expiryDemo = async () => {
  const { app } = await import('/src/core/app.js');
  await app.updateShopSettings({ features: { ...app.features, expiry: true } });
  await app.inventory.saveDraft({ lines: [], supplier: null });
  if ((await app.inventory.expiries({ days: 30 })).length > 2) return;
  const { purchaseLine, purchaseKey } = await import('/src/domain/inventory.js');
  const all = await app.products.list();
  const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA');
  const line = (n, qty, d) => { const p = all.find((x) => x.name.startsWith(n)); const l = { ...purchaseLine(p, { qty: qty * 1000 }), expiry: day(d) }; return { ...l, key: purchaseKey(l) }; };
  await app.inventory.savePurchase({ lines: [line('حليب', 6, 12), line('حليب', 24, 120), line('تونة', 10, 26), line('خبز', 5, 1)], paid: 'cash' });
};
const serialsOn = async () => {
  const { app } = await import('/src/core/app.js');
  await app.updateShopSettings({ features: { ...app.features, serials: true } });
  if ((await app.serials.products()).length) return;
  const { makeLine } = await import('/src/domain/cart.js');
  const { serialLine } = await import('/src/domain/serials.js');
  const { product } = await app.products.save({ name: 'Galaxy A15 — 128GB', sell_price: 62000, cost_price: 53000, track_serial: true, warranty_months: 12 }, { qty: 4000 });
  await app.serials.register(product.id, [{ n: '490154203237518', n2: '352099001761481' }, { n: '356938035643809' }]);
  const line = serialLine(makeLine(product, { avgCost: 53000 }), (await app.serials.find('490154203237518'))[0], { months: 12 });
  await app.sales.checkout({ lines: [line], payments: [{ kind: 'cash', method_id: null, amount: line.unit_price }], note: 'سامي عوض', contact: { phone: '0599111222' } });
};
// ميزان الكاش والتطبيق: السعر والعدّ، وتاجران بموعدين (أحدهما لا يقبل إلا التطبيق)
const liquidityOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { addDays } = await import('/src/domain/dues.js');
  const { localDay } = await import('/src/domain/offers.js');
  const list = await app.inventory.suppliers();
  const named = async (name, balance) => list.find((s) => s.name === name) || app.inventory.saveSupplier({ name, opening: balance });
  const a = await named('أبو خالد للمواد الغذائية', 600000), b = await named('مخبز الحي', 45000);
  await app.liquidity.setup({ side: 'cash', bp: 500, app: 210000, cash: 540000 });
  await app.dues.set(b.id, addDays(localDay(), 1)); await app.dues.set(a.id, addDays(localDay(), 4));
  await app.liquidity.setAccepts(a.id, 'app');
};
// مواعيد السداد: فاتورة فات موعدها، وأخرى تحل غدًا، وثالثة بعد أسبوعين
const duesOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { addDays } = await import('/src/domain/dues.js');
  const { localDay } = await import('/src/domain/offers.js');
  const list = await app.customers.list(), credit = (await app.db.invoices.toArray()).filter((i) => i.customer_id);
  const days = [-6, 1, 14];
  for (const [k, inv] of credit.entries()) if (days[k] !== undefined) await app.db.invoices.update(inv.id, { created_at: new Date(Date.now() - 20 * 86400000).toISOString() }).then(() => app.customers.setDue(inv.id, addDays(localDay(), days[k])));
  return list.length;
};
// مندوب حُمّلت سيارته وباع منها. ids.rep: معرّفه
const repsOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { makePin } = await import('/src/domain/staff.js');
  const { makeLine } = await import('/src/domain/cart.js');
  const car = await app.inventory.saveWarehouse({ name: 'سيارة خالد' });
  const rep = { id: 'rep-1', name: 'خالد', role: 'rep', active: true, place: car.id, pin: makePin('2468', 'r') };
  const old = app.shop.settings.staff || {};
  await app.updateShopSettings({ staff: { ...old, enabled: true, owner: old.owner || { name: 'أبو علي', pin: makePin('1234', 'a') }, members: [...(old.members || []).filter((m) => m.id !== rep.id), rep] } });
  await app.setUser('owner');
  const goods = (await app.inventory.stockAt(null)).filter((p) => p.qty > 13000 && p.sell_price > 0 && !p.track_serial).slice(0, 5);
  await app.inventory.transfer({ from: null, to: car.id, lines: goods.map((p) => ({ product_id: p.id, name: p.name, qty: 12000 })) });
  await app.setUser(rep.id);
  const cash = (await app.db.payment_methods.toArray()).find((m) => m.kind === 'cash').id, who = (await app.customers.list())[0];
  const sell = async (list, credit) => {
    const lines = list.map(([p, q]) => makeLine(p, { qty: q * 1000, avgCost: p.cost_price })), total = lines.reduce((a, l) => a + Math.round((l.unit_price * l.qty) / 1000), 0);
    await app.sales.checkout({ lines, customerId: credit ? who.id : null, payments: [credit ? { kind: 'credit', method_id: null, amount: total } : { kind: 'cash', method_id: cash, amount: total }] });
  };
  await sell([[goods[0], 6], [goods[1], 4]]); await sell([[goods[2], 5]]); await sell([[goods[3], 3]], true);
  await app.setUser('owner');
  return { ids: { rep: rep.id } };
};
// محل ثانٍ على الجهاز، ثم مجموعة من ثلاثة محلات كما تظهر مع الخادم
const shopsOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { mergeShops } = await import('/src/domain/shops.js');
  const me = app.ctx.shopId, now = new Date().toISOString();
  const row = (o) => ({ sales: 0, returns: 0, count: 0, profit: 0, credit: 0, cash: 0, app: 0, expenses: 0, owed: 0, owing: 0, last_sale: now, ...o });
  const nums = { [me]: row({ sales: 324500, count: 86, profit: 61200, cash: 214500, app: 72000, credit: 38000 }), b: row({ sales: 187000, count: 51, profit: 33900, cash: 151000, app: 36000 }), c: row({ sales: 96000, count: 17, profit: 28800, cash: 80000, app: 16000 }) };
  const remote = [[me, app.shop.name, true], ['b', 'فرع البلد', false], ['c', 'محل الملابس', false]].map(([id, name, root]) => ({ id, name, type: 'grocery', currency: 'ILS', root, phone: null, active: true }));
  app.shops.state = async () => ({ open: true, account: true, branch: false, size: 3, shops: mergeShops(app.shops.registry, remote) });
  app.shops.summary = async (st) => ({ at: now, rows: st.shops.map((s) => ({ ...s, ...nums[s.id], source: 'server' })) });
};
// فواتير وصلت من تاجرين، وفاتورة أكّدها زبون ونقص منها صنف. ids.short: رقمها
const sharedOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { makeLine } = await import('/src/domain/cart.js');
  const all = await app.products.list();
  const by = (n) => all.find((p) => p.name.includes(n));
  const now = Date.now(), at = (h) => new Date(now - h * 3600e3).toISOString();
  const line = (n, name, q, u, f, p) => { const x = by(n); return { n: name, q: q * 1000, u, f: f * 1000, bu: x ? x.unit : 'piece', b: null, pb: x ? x.barcode : null, p, t: p * q }; };
  const doc = (name, number, h, lines, balance) => { const total = lines.reduce((a, l) => a + l.t, 0); return { v: 1, from: { name, phone: '0599123456' }, to: app.shop.name, number, at: at(h), currency: 'ILS', subtotal: total, discount: 0, tax: 0, total, paid: 0, balance, lines }; };
  const one = doc('شركة الأمل للتوزيع', 'A-2041', 3, [line('شاي', 'شاي العروسة 250غ', 12, 'piece', 1, 850), line('تونة', 'تونة علبة ×48', 2, 'كرتونة', 48, 19200), line('سائل جلي', 'سائل جلي ليمون', 10, 'piece', 1, 600), { ...line('zz', 'بسكويت شوكولاتة ×24', 1, 'كرتونة', 24, 3600) }], 214500);
  const two = doc('ألبان الريف', 'B-318', 27, [line('حليب', 'حليب طازج 1 لتر', 24, 'piece', 1, 480)], 11520);
  const people = await app.customers.list();
  const goods = [by('شاي'), by('تونة'), by('حليب')].map((p, i) => makeLine(p, { qty: [6, 12, 10][i] * 1000 }));
  const total = goods.reduce((a, l) => a + Math.round((l.unit_price * l.qty) / 1000), 0);
  const sale = await app.sales.checkout({ lines: goods, payments: [{ kind: 'credit', amount: total }], customerId: people[0].id });
  const id = sale.id || sale.invoice.id;
  const news = {
    now: at(0), partners: [],
    inbox: [{ code: 'ABCD23EFGHJK', from: 'm1', doc: one, status: 'sent', answer: null, at: at(3) }, { code: 'WXYZ23EFGHJK', from: 'm2', doc: two, status: 'sent', answer: null, at: at(27) }],
    sent: [{ invoice_id: id, code: 'K7MWP3QRTV5X', status: 'answered', linked: false, at: at(1), answer: { by: 'أبو أحمد', note: 'كرتونة التونة كانت مفتوحة', lines: [{ i: 0, q: 6000 }, { i: 1, q: 9000 }, { i: 2, q: 10000 }] } }],
  };
  app.api = { rest: { rpc: async (fn) => (fn === 'cashier_share_news' ? news : { ok: true }) } };
  await app.shared.refresh({ force: true });
  return { ids: { short: id } };
};
// طلبية لتاجر وصل بعضها. ids.supply: رقمها
const supplyOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { supplyItem } = await import('/src/domain/supply.js');
  const { purchaseLine } = await import('/src/domain/inventory.js');
  const { addDays } = await import('/src/domain/dues.js');
  const { localDay } = await import('/src/domain/offers.js');
  const all = await app.products.list(), s = (await app.inventory.suppliers())[0], by = (n) => all.find((x) => x.name.startsWith(n));
  const items = [['حليب', 24], ['شاي', 12], ['سائل جلي', 10], ['تونة', 48]].map(([n, q]) => supplyItem(by(n), { qty: q * 1000 }));
  const o = await app.supply.save({ supplier: s, items, due_date: addDays(localDay(), 1) }, { sent: true });
  await app.inventory.savePurchase({ lines: [purchaseLine(by('حليب'), { qty: 24000 }), purchaseLine(by('شاي'), { qty: 5000 })], supplierId: s.id, paid: 'credit', supplyId: o.id });
  await app.inventory.saveDraft({ lines: [purchaseLine(by('سائل جلي'), { qty: 8000 }), purchaseLine(by('تونة'), { qty: 48000 })], supplier: { id: s.id, name: s.name }, supply: { id: o.id, number: o.number } });
  return { ids: { supply: o.id } };
};
// سعر خاص لكل زبون: ثلاثة أصناف لزبون واحد
const custPricesOn = async () => {
  const { app } = await import('/src/core/app.js');
  const c = (await app.customers.list()).find((x) => x.name === 'أبو أحمد'), all = await app.products.list();
  for (const [n, price] of [['حليب', 550], ['شاي', 1100], ['سائل جلي', 740]]) { const p = all.find((x) => x.name.startsWith(n)); await app.custPrices.set(c.id, { productId: p.id, price, currency: 'ILS' }); }
};
// بطاقتا هدية وقسيمة، وإحداهما على السلة. ids.none
const giftsOn = async () => {
  const { app } = await import('/src/core/app.js');
  const cash = (await app.sales.paymentMethods()).find((m) => m.kind === 'cash');
  await app.gifts.sell({ amount: 20000, method: cash, note: 'هدية من أحمد لسارة' });
  const c = await app.gifts.sell({ amount: 10000, method: cash });
  await app.gifts.saveCoupon({ code: 'EID10', type: 'percent', value: 1000, min: 5000 });
  await app.gifts.saveCoupon({ code: 'WELCOME', type: 'amount', value: 500, limit: 100 });
  const { makeLine } = await import('/src/domain/cart.js');
  const lines = (await app.products.list()).filter((p) => /^(حليب|تونة|خبز)/.test(p.name)).map((p) => makeLine(p, { qty: 2000, avgCost: p.cost_price }));
  await app.sales.saveCurrent({ lines, discount: null, customer: await app.gifts.find(c.code) });
};
// بضاعة من تاجرين، أحدهما يقبل الإرجاع خلال 14 يومًا. ids.none
const goodsBackOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { purchaseLine } = await import('/src/domain/inventory.js');
  const all = await app.products.list();
  const by = (n) => all.find((x) => x.name.startsWith(n));
  const [a, b] = await app.inventory.suppliers();
  await app.inventory.savePurchase({ lines: [purchaseLine(by('شاي'), { qty: 24000 }), purchaseLine(by('تونة'), { qty: 48000 })], supplierId: a.id, paid: 'credit' });
  if (b) await app.inventory.savePurchase({ lines: [purchaseLine(by('حليب'), { qty: 12000 })], supplierId: b.id, paid: 'credit' });
  await app.goodsBack.setTerms(a.id, { mode: 'days', days: 14 });
  const last = (await app.db.invoices.where('type').equals('purchase').toArray()).filter((i) => i.supplier_id === a.id).sort((x, y) => (x.created_at < y.created_at ? 1 : -1))[0];
  await app.db.invoices.update(last.id, { created_at: new Date(Date.now() - 10 * 86400000).toISOString() });
};
// المدقق المالي: صنف يُباع تحت تكلفته، وآخر غلا على المحل وسعره كما هو، ودرج نقص مرتين، وبضاعة واقفة
const auditorOn = async () => {
  const { app } = await import('/src/core/app.js');
  const { makeLine } = await import('/src/domain/cart.js');
  if (app.feature('auditor')) return;
  await app.updateShopSettings({ features: { ...app.features, auditor: true } });
  const at = (days, h = 12) => { const d = new Date(Date.now() - days * 86400000); d.setHours(h, 0, 0, 0); return d.toISOString(); };
  const make = async (name, cost_price, sell_price, opening_qty) => {
    const { product } = await app.products.save({ name, sell_price, cost_price, currency: 'ILS', unit_id: 'pcs', opening_qty });
    await app.db.products.update(product.id, { created_at: at(80) });
    return { ...product, created_at: at(80) };
  };
  const oil = await make('زيت ذرة 1.8 لتر', 1650, 1500, 60000), rice = await make('أرز بسمتي 5 كيلو', 2600, 3000, 90000);
  await make('مكسرات مشكلة 500 غم', 1800, 2600, 30000);
  const sell = async (p, qty, days) => {
    const line = makeLine(p, { qty, avgCost: p.cost_price });
    const { invoice } = await app.sales.checkout({ lines: [line], payments: [{ kind: 'cash', method_id: null, amount: Math.round((line.unit_price * qty) / 1000) }] });
    await app.db.invoices.update(invoice.id, { created_at: at(days) });
    await app.db.invoice_lines.where('invoice_id').equals(invoice.id).modify({ created_at: at(days) });
  };
  for (let i = 0; i < 14; i++) await sell(oil, 2000, 2 + i * 2);
  for (let i = 0; i < 10; i++) await sell(rice, 1000, 30 + i * 3);
  await app.db.price_history.add({ id: crypto.randomUUID(), product_id: rice.id, old_sell: 3000, new_sell: 3000, old_cost: 2200, new_cost: 2600, reason: 'purchase', created_at: at(24) });
  for (let i = 0; i < 12; i++) await sell(rice, 2000, 1 + i);
  for (const [days, difference] of [[3, -6500], [10, -4000]]) {
    await app.db.cash_sessions.add({ id: crypto.randomUUID(), opened_at: at(days, 8), closed_at: at(days, 22), opening_cash: 20000, counted: 80000, difference, expected: {}, updated_at: at(days, 22) });
  }
};
const partnersOn = async () => {
  const { app } = await import('/src/core/app.js');
  await app.partners.save({ people: [{ name: 'أبو محمد', bp: 6000 }, { name: 'سعيد', bp: 4000 }], from: `${new Date().toLocaleDateString('en-CA').slice(0, 8)}01` });
  const box = (await app.accounting.moneyChoices())[0];
  await app.partners.move(app.partners.list()[1], { kind: 'out', amount: 5000, account: box.id });
};
// شيك أعطيناه لتاجر ورجع من البنك: دُفع جزء منه وقُسّط الباقي
const chequeReturned = async () => {
  const { app } = await import('/src/core/app.js');
  const { localDay } = await import('/src/domain/offers.js');
  const { addDays } = await import('/src/domain/dues.js');
  const s = (await app.inventory.suppliers())[0];
  const c = await app.accounting.saveCheque({ direction: 'out', number: '000764', bank: 'بنك فلسطين', amount: 90000, due_date: localDay(), party_type: 'supplier', party_id: s.id, party_name: s.name });
  await app.accounting.chequeAction(c.id, 'bounce');
  await app.accounting.payReturned(c.id, 30000, (await app.accounting.moneyChoices())[0]);
  await app.accounting.planReturned(c.id, { count: 3, period: 'week', first_due: addDays(localDay(), 7) });
};
// ملف مشتريات من برنامج آخر: سطر لكل فاتورة وتحته أصنافها، يُختار وحده حين يُضغط «اختر الملف»
const purchasesFile = async () => {
  const rows = ['نوع السطر,رقم الفاتورة,التاريخ,العميل / المورد,الباركود,اسم الصنف,الوحدة,الكمية,السعر,الإجمالي'];
  let no = 0;
  for (const [who, day, items] of [['شركة النور للأغذية', 5, [['حليب طازج 1 لتر', 24, 4.8], ['لبنة 500 غم', 12, 7.2]]], ['مؤسسة البركة', 8, [['زيت زيتون', 10, 28], ['سكر 1 كغم', 40, 3.5]]], ['شركة النور للأغذية', 14, [['جبنة بيضاء', 20, 11]]], ['مخازن السلام', 19, [['معكرونة', 48, 2.25], ['صلصة طماطم', 36, 1.9]]]]) {
    no += 1;
    rows.push(`فاتورة,${no},2026-06-${String(day).padStart(2, '0')},${who},,,,,,${items.reduce((a, [, q, p]) => a + q * p, 0)}`);
    for (const [n, q, p] of items) rows.push(`تفصيل,${no},,,,${n},قطعة,${q},${p},${q * p}`);
  }
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type !== 'file') return click.call(this);
    HTMLInputElement.prototype.click = click;
    const dt = new DataTransfer();
    dt.items.add(new File([rows.join('\n')], 'مشتريات.csv', { type: 'text/csv' }));
    this.files = dt.files;
    this.dispatchEvent(new Event('change'));
  };
};
// دواء يُباع باللتر وبالـ 50 مل
const splitOn = async () => {
  const { app } = await import('/src/core/app.js');
  const old = (await app.products.list()).find((p) => p.name === 'شامبو قطط');
  const id = old ? old.id : (await app.products.save({ name: 'شامبو قطط', unit: 'ml', sell_price: 30, cost_price: 5 }, { qty: 3200000, packs: [{ id: crypto.randomUUID(), name: 'لتر', factor: 1000000, sell_price: 7500 }, { id: crypto.randomUUID(), name: '50 مل', factor: 50000, sell_price: 1500 }] })).product.id;
  return { ids: { split: id } };
};
const SHOTS = [
  { name: 'home', path: '/', before: weekOn, wait: 1100 }, { name: 'more', path: '/more', before: weekOff },
  // وجه المحاسب مخفي في بقية الصور (coach: true يظهره)
  { name: 'coach', path: '/customers', coach: true, before: coachReady, wait: 8500 },
  { name: 'coach-chat', path: '/customers/view?id={customer}', coach: true, before: coachReady, steps: [{ click: '.coach-btn', wait: 700 }, { click: '.chat-strip .chip:nth-child(2)', wait: 1600 }] },
  { name: 'sale', path: '/sale', before: cart },
  { name: 'sale-pay', path: '/sale', before: cart, steps: [{ click: '.paybar .btn-primary' }] },
  { name: 'sale-receipt', path: '/sale', before: cart, steps: [{ click: '.paybar .btn-primary' }, { click: '.sheet .pay-method' }] },
  { name: 'returns', path: '/sale/returns' }, { name: 'invoices', path: '/invoices' }, { name: 'wallets', path: '/settings/wallets' },
  { name: 'offers', path: '/offers' }, { name: 'products', path: '/products' }, { name: 'product-form', path: '/products/edit?id={product}' },
  { name: 'categories', path: '/settings/categories' }, { name: 'tools', path: '/tools' }, { name: 'import', path: '/tools/import' },
  { name: 'starter', path: '/products/starter', steps: [{ text: 'محل خضار وفواكه' }, { scroll: '.st-group' }] }, { name: 'starter-price', path: '/sale', before: starterOne, steps: [{ text: 'موز' }] },
  { name: 'shelf', path: '/products/shelf', before: shelfReady, steps: [{ click: '.photo-btns .btn', wait: 2500 }] },
  { name: 'purchases-import', path: '/tools/purchases', before: purchasesFile, steps: [{ text: 'اختر الملف', wait: 900 }] },
  { name: 'split', path: '/products/edit?id={split}', before: splitOn, steps: [{ click: '.split-box button', wait: 700 }] },
  { name: 'split-sale', path: '/sale', before: splitOn, wait: 800, steps: [{ click: '.sale-search input' }, { type: 'شامبو' }, { click: '.search-results .pick-btn', wait: 700 }] },
  { name: 'daftara', path: '/tools/daftara' }, { name: 'migrate', path: '/tools/migrate' },
  { name: 'prices', path: '/tools/prices' }, { name: 'labels', path: '/tools/labels', steps: [{ text: 'كل الأصناف' }] },
  { name: 'customers', path: '/customers' }, { name: 'customers-import', path: '/customers/import' }, { name: 'customer', path: '/customers/view?id={customer}' }, { name: 'remind', path: '/customers/remind' },
  { name: 'dues', path: '/customers/dues', before: duesOn }, { name: 'custprices', path: '/customers/prices?id={customer}', before: custPricesOn },
  { name: 'suppliers', path: '/suppliers' }, { name: 'supplier', path: '/suppliers/view?id={supplier}' },
  { name: 'inventory', path: '/inventory' }, { name: 'purchase', path: '/inventory/purchase' }, { name: 'count', path: '/inventory/count' },
  { name: 'goodsback', path: '/inventory/goodsback', before: goodsBackOn, wait: 900 }, { name: 'goodsback-terms', path: '/inventory/goodsback', wait: 900, steps: [{ click: '.section .row-tap' }] },
  { name: 'nearby', path: '/nearby' }, { name: 'nearby-code', path: '/nearby', steps: [{ click: 'text=ابدأ من هذا الجهاز', wait: 3800 }] },
  { name: 'gifts', path: '/gifts', before: giftsOn }, { name: 'gifts-pay', path: '/sale', wait: 900, steps: [{ click: '.paybar .btn-primary' }] },
  { name: 'auditor', path: '/auditor', before: auditorOn, wait: 1500 }, { name: 'auditor-price', path: '/auditor', wait: 1500, steps: [{ click: '.aud-acts .btn-primary' }] },
  { name: 'partners', path: '/partners', before: partnersOn, wait: 900 }, { name: 'partners-one', path: '/partners', wait: 900, steps: [{ click: '.page .list .row:nth-child(2)' }] },
  { name: 'supply', path: '/inventory/orders/view?id={supply}', before: supplyOn }, { name: 'supply-arrive', path: '/inventory/purchase', steps: [{ click: '.paybtn' }] },
  { name: 'shared', path: '/shared', before: sharedOn }, { name: 'shared-review', path: '/inventory/purchase?shared=ABCD23EFGHJK', wait: 900 }, { name: 'shared-short', path: '/shared?sent={short}', wait: 900 },
  { name: 'warehouses', path: '/inventory/warehouses' }, { name: 'warehouse', path: '/inventory/warehouse?id={warehouse}' },
  { name: 'transfer', path: '/inventory/transfer?from={warehouse}' },
  { name: 'liquidity', path: '/liquidity', before: liquidityOn, wait: 1200 },
  { name: 'cash', path: '/cash' }, { name: 'transfers', path: '/transfers', before: transfersOn },
  { name: 'match', path: '/more', before: statementRead, wait: 2200 }, { name: 'read-invoice', path: '/more', before: invoiceRead, wait: 2500 },
  { name: 'notice', path: '/sale', before: noticeDup, steps: [{ click: '.paybar .btn-primary' }, { click: '.notice-bar .link-btn' }, { click: '.notice-sheet .input-xl' }, { type: '100234567', wait: 900 }] }, { name: 'expenses', path: '/expenses' }, { name: 'payroll', path: '/payroll' },
  { name: 'reports', path: '/reports' }, { name: 'daily', path: '/reports/daily', wait: 1500 },
  { name: 'staff', path: '/settings/staff' }, { name: 'chat', path: '/chat' }, { name: 'subscribe', path: '/subscribe', before: payOn },
  { name: 'settings', path: '/settings' }, { name: 'shop', path: '/settings/shop' }, { name: 'features', path: '/settings/features' },
  { name: 'currencies', path: '/settings/currencies' }, { name: 'payments', path: '/settings/payments' },   { name: 'appearance', coach: true, path: '/settings/appearance' }, { name: 'about', path: '/settings/about' },
  { name: 'pins', path: '/', steps: [{ click: '.sec-link', wait: 500 }] },
  { name: 'find', path: '/', steps: [{ click: '.find-pill', wait: 500 }, { type: 'محم' }] },
  { name: 'textsize', path: '/more', steps: [{ text: 'حجم الخط', wait: 400 }] },
  { name: 'help-sheet', path: '/customers', steps: [{ click: '.topbar .help-btn' }] },
  { name: 'accounting', path: '/accounting', before: proTools },
  { name: 'boxes', path: '/accounting/boxes' }, { name: 'box-transfer', path: '/accounting/boxes', steps: [{ click: '.big-btn.pay' }] },
  { name: 'vouchers', path: '/accounting/vouchers' }, { name: 'voucher-new', path: '/accounting/vouchers', steps: [{ click: '.big-btn.debt' }, { text: 'لصاحب المحل' }] },
  { name: 'cheques', path: '/accounting/cheques' }, { name: 'cheque', path: '/accounting/cheques', steps: [{ click: '.page .list .row' }] },
  { name: 'cheque-returned', path: '/accounting/cheques?dir=out&show=returned', before: chequeReturned, wait: 900, steps: [{ click: '.page .list .row' }] },
  { name: 'trial', path: '/accounting/trial' }, { name: 'ledger', path: '/accounting/ledger?account=ar' }, { name: 'chart', path: '/accounting/ledger' },
  { name: 'journal', path: '/accounting/journal' }, { name: 'statements', path: '/accounting/statements' },
  { name: 'centers', path: '/accounting/centers' },
  { name: 'purchase-return', path: '/inventory/purchase-return', steps: [{ click: '.page .list .row' }, { click: '.sheet .stepper button:last-child' }, { click: '.sheet .stepper button:last-child' }] },
  { name: 'tax-settings', path: '/settings/tax', before: taxOn },
  { name: 'sale-manual', path: '/sale?manual=1', before: manualDraft, wait: 1100, steps: [{ type: 'أسمنت 50 كغم', wait: 120 }, { press: 'Enter', wait: 120 }, { type: '4', wait: 120 }, { press: 'Enter', wait: 120 }, { type: '25', wait: 120 }, { press: 'Enter', wait: 120 }, { type: '21', wait: 120 }, { press: 'Enter', wait: 120 }, { type: 'حليب', wait: 120 }, { click: '.mi-sug:not([hidden]) .mi-opt', wait: 200 }, { type: '3', wait: 120 }, { press: 'Enter', wait: 120 }, { press: 'Enter', wait: 120 }, { type: 'رمل ناعم (كيس)', wait: 120 }, { press: 'Enter', wait: 120 }, { type: '2.5', wait: 120 }, { press: 'Enter', wait: 120 }, { type: '40', wait: 120 }, { press: 'Enter', wait: 120 }, { type: '32', wait: 120 }, { scroll: '.manual' }] },
  { name: 'sale-direct', path: '/sale', before: directOn },
  { name: 'variants', path: '/products/edit?id={model}', before: variantsOn, steps: [{ scroll: '.vr-editor' }], wait: 900 },
  { name: 'variant-pick', path: '/sale', before: variantsOn, steps: [{ click: '.sale-search input' }, { type: 'تيشيرت' }, { press: 'Enter' }], wait: 700 },
  { name: 'expiry', path: '/inventory?tab=expiring', before: expiryDemo, wait: 900 },
  { name: 'expiry-purchase', path: '/inventory/purchase', before: expiryDemo, steps: [{ click: '.sale-search input' }, { type: 'حليب' }, { click: '.search-results .row' }], wait: 700 },
  { name: 'serials', path: '/serials', before: serialsOn },
  { name: 'serial-card', path: '/serials?check=490154203237518', before: serialsOn, wait: 1200 },
  { name: 'orders', path: '/orders', before: ordersOn },
  { name: 'order-new', path: '/orders', before: ordersOn, steps: [{ text: 'طلبية جديدة' }] },
  { name: 'order', path: '/orders', before: ordersOn, steps: [{ text: 'أم علي' }] },
  { name: 'closing-new', path: '/accounting/closing', before: closingData, steps: [{ text: 'أقفل سنة مالية' }] },
  { name: 'closing', path: '/accounting/closing', before: closingOn },
  // نظام الموظفين يبقى مفعّلًا بعد هاتين
  { name: 'drawers', path: '/cash', before: teamOn }, { name: 'trail', path: '/trail', before: teamOn },
  { name: 'reps', path: '/reps', before: repsOn, wait: 900 }, { name: 'rep-day', path: '/reps?id={rep}', wait: 900 },
  { name: 'shops', path: '/shops', before: shopsOn, wait: 900 }, { name: 'shop-new', path: '/shops', before: shopsOn, wait: 900, steps: [{ text: 'محل أو فرع جديد' }] },
  // أجهزة الكاشير: آخر الصور، لأن posDesk يحوّل الصفحة إلى برنامج ويندوز بأجهزة وهمية
  { name: 'devices', path: '/settings/devices', before: posDesk }, { name: 'printer', path: '/settings/printer', before: posDesk },
  { name: 'scanner', path: '/settings/scanner', before: posDesk, steps: [{ type: '6291003000010' }, { press: 'Enter' }] },
  { name: 'display', path: '/settings/display', before: posDesk, wait: 1200 }, { name: 'scale', path: '/settings/scale', before: posDesk, wait: 1000 },
  { name: 'label-printer', path: '/settings/labels', before: posDesk },
];
const only = process.argv.slice(2);
const PORT = Number(process.env.SHOTS_PORT) || 8097; // منفذ آخر لتشغيل فحصين معًا
const OUT = resolve(root, process.env.SHOTS_DIR || 'guide');
const RAW = !!process.env.SHOTS_RAW; // PNG كامل الدقة للمراجعة بدل WebP

execFileSync(process.execPath, ['scripts/build-www.mjs', 'www'], { stdio: 'inherit', env: { ...process.env, SUPABASE_URL: '', VERSION_NAME: process.env.VERSION_NAME || 'v1.4.0' } });
const server = spawn(process.execPath, ['scripts/serve.mjs', 'www', String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 700));

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
// SHOTS_VIEW=1366x768 يصوّر بمقاس شاشة حاسوب (للمراجعة، مع SHOTS_RAW=1 و SHOTS_DIR)؛ الافتراضي جوال
const view = (process.env.SHOTS_VIEW || '').split('x').map(Number);
const desktop = view.length === 2 && view[0] > 0 && view[1] > 0;
const context = await browser.newContext(desktop
  ? { viewport: { width: view[0], height: view[1] }, deviceScaleFactor: 1, locale: 'ar', timezoneId: 'Asia/Gaza' }
  : { viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, locale: 'ar', timezoneId: 'Asia/Gaza', hasTouch: true, isMobile: true });
const page = await context.newPage();
page.on('pageerror', (e) => console.error('page error:', e.message));
const base = `http://localhost:${PORT}/`;
const idle = (ms = 450) => page.waitForTimeout(ms);

try {
  // الإعداد الأول: نصوّره ثم ننشئ المحل
  await page.goto(base);
  await page.waitForSelector('#shop-name');
  await idle(); // المؤشر يقفز إلى الاسم بعد لحظة، فلا نكتب قبلها
  await page.fill('#shop-name', 'سوبرماركت الأمل');
  await page.fill('#shop-phone', '0599123456');
  await idle();
  if (!process.env.SHOTS_HOOK && (!only.length || only.includes('setup'))) await shoot('setup');
  await page.click('button[type=submit]');
  await page.click('[data-type=grocery]');
  await page.waitForSelector('.tabbar', { state: 'attached' });
  ids = await page.evaluate(seed);
  await page.reload();
  await page.waitForSelector('.tabbar', { state: 'attached' });

  // SHOTS_HOOK=ملف.mjs: فحص آلي على نفس البيانات التجريبية بدل التصوير (export default async (page, ids) => …)
  if (process.env.SHOTS_HOOK) { await (await import(resolve(process.env.SHOTS_HOOK))).default(page, ids); SHOTS.length = 0; }
  for (const s of SHOTS) {
    if (only.length && !only.includes(s.name)) continue;
    await page.evaluate(async (on) => {
      const { readPrefs, savePrefs } = await import('/src/features/settings/settings.js');
      const { app } = await import('/src/core/app.js');
      savePrefs({ ...readPrefs(), bubble: on }); app.bus.emit('coach');
    }, !!s.coach);
    if (s.before) Object.assign(ids, (await page.evaluate(s.before))?.ids); // before قد تضيف معرّفات للمسار
    await page.evaluate(() => { location.hash = '#/more'; }); // من صفحة أخرى دائمًا، فتُرسم الشاشة من جديد
    await idle(150);
    const path = s.path.replace(/\{(\w+)\}/g, (_, k) => ids[k] || '');
    await page.evaluate((p) => { location.hash = `#${p}`; }, path);
    await idle(s.wait || 650);
    for (const step of s.steps || []) {
      if (step.click) await page.locator(step.click).first().click();
      if (step.text) await page.getByText(step.text, { exact: !!step.exact }).first().click();
      if (step.scroll) await page.locator(step.scroll).first().evaluate((n) => n.scrollIntoView({ block: 'start' }));
      if (step.type) await page.keyboard.type(step.type);
      if (step.press) await page.keyboard.press(step.press);
      await idle(step.wait || 450);
    }
    await page.evaluate(() => { const t = document.querySelector('.toast'); if (t) t.classList.remove('show'); document.activeElement && document.activeElement.blur && document.activeElement.blur(); });
    await idle(200);
    if (process.env.SHOTS_EVAL) console.log(s.name, JSON.stringify(await page.evaluate(process.env.SHOTS_EVAL)));
    await shoot(s.name);
    // نغلق أي ورقة أو سلة مفتوحة قبل الصورة التالية
    await page.evaluate(async () => { const { closeAllSheets } = await import('/src/ui/overlay.js'); closeAllSheets(); });
  }
} finally {
  await browser.close();
  server.kill();
}

var ids; // معرّفات من البيانات التجريبية (زبون، تاجر، مخزن) لمسارات مثل /customers/view?id={customer}

async function shoot(name) {
  mkdirSync(OUT, { recursive: true });
  if (RAW) { await page.screenshot({ path: `${OUT}/${name}.png`, scale: 'css' }); console.log('shot', name); return; }
  const png = await page.screenshot({ type: 'png' });
  // WebP بعرض 540 بكسل: واضحة على الجوال وخفيفة (نحو 20 ك.ب للصورة)
  const b64 = await page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 540; c.height = Math.round(img.height * 540 / img.width);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.7).split(',')[1];
  }, png.toString('base64'));
  writeFileSync(`${OUT}/${name}.webp`, Buffer.from(b64, 'base64'));
  console.log('shot', name);
}

// ---------- بيانات المحل التجريبي (تعمل داخل الصفحة، بنفس وحدات التطبيق) ----------
async function seed() {
  const { app } = await import('/src/core/app.js');
  const { makeLine } = await import('/src/domain/cart.js');
  const cats = {};
  for (const n of ['ألبان', 'مشروبات', 'معلبات', 'منظفات', 'خضار وفواكه']) cats[n] = (await app.products.addCategory(n)).id;
  const P = {};
  const add = async (name, sell, cost, qty, cat, extra = {}, packs = null) => {
    const { product } = await app.products.save({ name, sell_price: sell, cost_price: cost, category_id: cats[cat], ...extra }, { qty: qty * 1000, packs });
    P[name] = await app.products.get(product.id);
  };
  await add('حليب طازج 1 لتر', 600, 480, 24, 'ألبان', { barcode: '7290000066318' });
  await add('لبنة 500 غم', 900, 720, 12, 'ألبان', { barcode: '7290004131074' });
  await add('جبنة بيضاء', 1400, 1100, 3, 'ألبان', { barcode: '7290011017866', low_stock: 5000 });
  await add('عصير برتقال 1 لتر', 500, 380, 30, 'مشروبات', { barcode: '6253004800101' }, [{ name: 'كرتونة', factor: 12000, sell_price: 5500, barcode: '16253004800108' }]);
  await add('مياه معدنية 1.5 لتر', 200, 130, 60, 'مشروبات', { barcode: '6253004800217' });
  await add('كولا 330 مل', 300, 210, 48, 'مشروبات', { barcode: '5449000000996' });
  await add('شاي 100 كيس', 1200, 950, 9, 'مشروبات', { barcode: '8901030865278' });
  await add('تونة 160 غم', 700, 540, 40, 'معلبات', { barcode: '8850511321013' });
  await add('حمص حب 400 غم', 350, 250, 0, 'معلبات', { barcode: '6253001100212' });
  await add('فول مدمس', 300, 220, 18, 'معلبات', { barcode: '6253001100311' });
  await add('سائل جلي 750 مل', 800, 600, 14, 'منظفات', { barcode: '7290000288185' });
  await add('مسحوق غسيل 2 كغم', 2500, 2000, 7, 'منظفات', { barcode: '5413149891234' });
  await add('خبز', 300, 250, 40, 'خضار وفواكه', { is_quick: true });
  await add('بندورة', 400, 280, 25, 'خضار وفواكه', { is_quick: true, unit: 'kg' });
  await add('خيار', 350, 240, 18, 'خضار وفواكه', { is_quick: true, unit: 'kg' });
  await add('بيض (طبق)', 1600, 1350, 10, 'ألبان', { is_quick: true });

  const methods = await app.sales.paymentMethods();
  const cash = methods.find((m) => m.kind === 'cash');
  const bank = methods.find((m) => m.kind !== 'cash' && m.kind !== 'credit');
  await app.cash.open(30000);
  const c1 = await app.customers.create({ name: 'أبو أحمد', phone: '0599111222' });
  const c2 = await app.customers.create({ name: 'أم علي', phone: '0598333444' });
  const c3 = await app.customers.create({ name: 'محمود النجار', phone: '0597555666' });
  const sell = async (items, pay = null, customerId = null) => {
    const lines = items.map(([n, q]) => makeLine(P[n], { qty: q * 1000, avgCost: P[n].cost_price }));
    const total = lines.reduce((a, l) => a + Math.round(l.unit_price * l.qty / 1000), 0);
    return app.sales.checkout({ lines, customerId, payments: [pay || { kind: 'cash', method_id: cash.id, amount: total }] });
  };
  await sell([['حليب طازج 1 لتر', 2], ['خبز', 3], ['تونة 160 غم', 2]]);
  await sell([['عصير برتقال 1 لتر', 3], ['كولا 330 مل', 6]]);
  await sell([['مسحوق غسيل 2 كغم', 1], ['سائل جلي 750 مل', 1], ['شاي 100 كيس', 1]], { kind: 'credit', amount: 4500 }, c1.id);
  await sell([['بندورة', 2], ['خيار', 1], ['بيض (طبق)', 1]]);
  await sell([['لبنة 500 غم', 2], ['جبنة بيضاء', 1]], { kind: 'credit', amount: 3200 }, c2.id);
  await sell([['مياه معدنية 1.5 لتر', 6], ['فول مدمس', 2]]);
  await sell([['مسحوق غسيل 2 كغم', 2], ['شاي 100 كيس', 2], ['تونة 160 غم', 6], ['عصير برتقال 1 لتر', 6]]);
  await sell([['حليب طازج 1 لتر', 4], ['لبنة 500 غم', 3], ['بيض (طبق)', 2], ['خبز', 6], ['كولا 330 مل', 12]]);
  await sell([['سائل جلي 750 مل', 3], ['مياه معدنية 1.5 لتر', 12], ['بندورة', 3], ['خيار', 2]]);
  await app.customers.addDebt(c1.id, 12000, 'دين قديم من الدفتر');
  await app.customers.recordPayment(c1.id, 5000);
  await app.customers.addDebt(c3.id, 8500, 'بضاعة متفرقة');

  const s1 = await app.inventory.saveSupplier({ name: 'شركة الجنيدي للألبان', phone: '0599700800', opening: 185000 });
  const s2 = await app.inventory.saveSupplier({ name: 'مؤسسة النور للتوزيع', phone: '0598900100', opening: 64000 });
  await app.inventory.paySupplier(s1.id, 50000, { method: bank });
  await app.inventory.savePurchase({ supplierId: s2.id, paid: 'credit', lines: [
    { product_id: P['تونة 160 غم'].id, name: 'تونة 160 غم', qty: 24000, factor: 1000, unit_cost: 540 },
    { product_id: P['فول مدمس'].id, name: 'فول مدمس', qty: 12000, factor: 1000, unit_cost: 220 },
  ] });

  await app.expenses.save({ category: 'electricity', amount: 4500, method: cash, note: 'شحن عدّاد' });
  await app.expenses.save({ category: 'internet', amount: 3000, method: null });
  await app.expenses.save({ category: 'transport', amount: 1500, method: cash });

  const wh = await app.inventory.saveWarehouse({ name: 'مخزن البيت' });
  await app.inventory.setWarehouseQty(wh.id, P['مياه معدنية 1.5 لتر'].id, 120000);
  await app.inventory.setWarehouseQty(wh.id, P['كولا 330 مل'].id, 96000);
  await app.inventory.setWarehouseQty(wh.id, P['تونة 160 غم'].id, 48000);

  const today = new Date().toISOString().slice(0, 10);
  await app.updateShopSettings({
    offers: [
      { id: 'o1', type: 'bundle', target: { kind: 'product', id: P['كولا 330 مل'].id }, qty: 3, price: 800, from: null, to: null, active: true },
      { id: 'o2', type: 'percent', target: { kind: 'category', id: cats['منظفات'] }, percent: 1000, from: today, to: null, active: true },
    ],
    payroll: { employees: [
      { id: 'e1', name: 'خالد', salary: 180000, payDay: 31, staffId: null, since: `${today.slice(0, 7)}-01`, active: true },
      { id: 'e2', name: 'سامر', salary: 150000, payDay: 31, staffId: null, since: `${today.slice(0, 7)}-01`, active: true },
    ] },
  });
  await app.chat.send(app.chat.GROUP, 'صباح الخير، وصلت بضاعة الألبان — رتّبوها في الثلاجة.');

  // المحاسبة: خزنة، تحويل النقد إليها، سندات، وشيكات بمواعيدها
  const safe = await app.accounting.saveBox({ name: 'الخزنة', kind: 'cash', opening: 250000 });
  const drawer = (await app.accounting.moneyChoices())[0];
  await app.accounting.saveVoucher({ type: 'transfer', amount: 20000, account: drawer.id, to_account: safe.id, note: 'نقد آخر اليوم' });
  await app.accounting.saveVoucher({ type: 'payment', amount: 15000, account: safe.id, contra: 'owner', party_name: 'صاحب المحل', note: 'مصروف البيت' });
  await app.accounting.saveVoucher({ type: 'receipt', amount: 10000, account: drawer.id, contra: 'other_income', party_name: 'شركة المشروبات', note: 'إيجار ثلاجة العرض' });
  const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  await app.accounting.saveCheque({ direction: 'in', number: '100245', bank: 'بنك فلسطين', amount: 8500, due_date: inDays(2), party_type: 'customer', party_id: c3.id, party_name: c3.name });
  await app.accounting.saveCheque({ direction: 'in', number: '100312', bank: 'البنك الإسلامي', amount: 6000, due_date: inDays(25), party_type: 'customer', party_id: c1.id, party_name: c1.name });
  // مراكز التكلفة: قسمان بتصنيفاتهما وسيارة توزيع لها مصاريفها
  await app.accounting.saveCenter({ name: 'قسم الألبان', categories: [cats['ألبان']] });
  await app.accounting.saveCenter({ name: 'قسم المنظفات', categories: [cats['منظفات']] });
  const van = await app.accounting.saveCenter({ name: 'سيارة التوزيع' });
  await app.expenses.save({ category: 'maintenance', amount: 6000, method: cash, note: 'غيار زيت', cost_center: van.id });
  await app.accounting.saveCheque({ direction: 'out', number: '000781', bank: 'بنك فلسطين', amount: 60000, due_date: inDays(12), party_type: 'supplier', party_id: s1.id, party_name: s1.name });
  return { customer: c1.id, supplier: s1.id, warehouse: wh.id, product: P['حليب طازج 1 لتر'].id };
}
