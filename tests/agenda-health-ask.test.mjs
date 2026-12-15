import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agendaFor, dueOnDay, morningMessage, notificationPlan, notifySettings, NOTIFY_IDS, isTime } from '../src/domain/agenda.js';
import { dailyDigest, eveningText } from '../src/domain/daily.js';
import { monthToDate, monthCompare, rhythm, lapsedCustomers, margins, healthTips } from '../src/domain/health.js';
import { understand, parsePeriod, findByName, extractName, speakable } from '../src/domain/ask.js';

const DAY = 86400000;

// ---------- ما ينتظرك ----------
const src = {
  plans: [{ plan: { id: 'p1', number: 'A-I-1', status: 'active', total: 30000, schedule: [{ due: '2026-12-10', amount: 10000 }, { due: '2026-12-16', amount: 10000 }, { due: '2027-01-16', amount: 10000 }] }, customer: { name: 'سامي' }, paid: 10000 }],
  orders: [{ id: 'o1', number: 'A-O-1', status: 'new', customer_name: 'ليلى', title: 'كيكة', due_date: '2026-12-16' }],
  cheques: [{ id: 'c1', status: 'pending', direction: 'in', party_name: 'أبو علي', amount: 50000, due_date: '2026-12-20' }],
  payroll: { employees: [{ id: 'e1', name: 'خالد', salary: 200000, payDay: 16, since: '2026-12-01', active: true }], expenses: [] },
  suppliers: [{ id: 's1', name: 'الوكيل', balance: 70000 }], supplierDues: { s1: { date: '2026-12-15' } },
  soon: [{ p: { id: 'x1', name: 'سكر', qty: 2000 }, daysLeft: 2, qty: 10000 }],
  alerts: { out: [{ id: 'x2', name: 'ملح' }], low: [{ id: 'x1', name: 'سكر' }], expiring: [] },
};

test('agenda: items for a day, sorted by kind, with routes and tones', () => {
  const a = agendaFor(src, '2026-12-15');
  const kinds = a.map((x) => x.kind);
  // القسط غدًا لا يظهر بعد، والشيك بعد 5 أيام، والسكر المنخفض مكرر في «يخلص»
  assert.deepEqual(kinds, ['order', 'salary', 'supplier', 'soon', 'out']);
  const late = agendaFor(src, '2026-12-20');
  assert.equal(late[0].route, '/installments?id=p1');
  assert.equal(late[0].tone, 'danger');
  assert.equal(late.find((x) => x.kind === 'cheque').days, 0);
  assert.equal(a.find((x) => x.kind === 'supplier').tone, 'danger');
  // على يوم 16: القسط والطلبية والراتب اليوم؛ الشيك بعد 4 أيام (يظهر قريبًا)
  const d16 = dueOnDay(agendaFor(src, '2026-12-16', { stock: false }));
  assert.deepEqual(d16.map((x) => x.kind).sort(), ['installment', 'order', 'salary', 'supplier']);
  assert.equal(agendaFor(src, '2026-12-15', { stock: false }).some((x) => x.days === null), false);
  assert.equal(agendaFor(src, '2026-12-15', { perGroup: 0 }).length, 0);
});

test('agenda: morning message and the notification plan', () => {
  assert.equal(morningMessage([]), null);
  assert.equal(morningMessage([{ kind: 'soon', title: 'سكر', days: null }]), null);
  const one = morningMessage([{ kind: 'order', title: 'طلبية ليلى', sub: 'اليوم', days: 0, route: '/orders?id=o1' }]);
  assert.deepEqual(one, { title: 'اليوم: طلبية ليلى', body: 'اليوم', route: '/orders?id=o1' });
  const s = notifySettings({});
  assert.deepEqual(s, { enabled: true, morning: true, morningTime: '09:00' });
  assert.equal(notifySettings({ morningTime: '25:00' }).morningTime, '09:00');
  assert.ok(isTime('07:30') && !isTime('7:30'));

  const now = new Date(2026, 11, 15, 10, 0).getTime(); // بعد ساعة الصباح اليوم
  const plan = notificationPlan({
    now, today: '2026-12-15', daily: { enabled: true, time: '21:00' }, notify: s, shopName: 'بقالة',
    agendaOn: (day) => agendaFor(src, day, { stock: false }),
  });
  // اليوم: تقرير المساء فقط (الصباح مضى). غدًا: صباح (مواعيد) + مساء. 7 أيام مساء.
  const daily = plan.filter((x) => x.id < 42000), morning = plan.filter((x) => x.id >= 42000);
  assert.equal(daily.length, 7);
  assert.equal(daily[0].at, new Date(2026, 11, 15, 21, 0).getTime());
  assert.match(daily[0].route, /day=2026-12-15/);
  assert.ok(morning.length >= 1);
  assert.equal(morning[0].at, new Date(2026, 11, 16, 9, 0).getTime());
  assert.match(morning[0].title, /مواعيد تنتظرك اليوم/);
  assert.ok(plan.every((x) => x.id >= NOTIFY_IDS.from && x.id <= NOTIFY_IDS.to));
  assert.deepEqual(plan.map((x) => x.at), [...plan.map((x) => x.at)].sort((a, b) => a - b));
  assert.equal(notificationPlan({ now, today: '2026-12-15', daily: { enabled: true, time: '21:00' }, notify: { ...s, enabled: false }, agendaOn: () => [] }).length, 0);
  assert.equal(notificationPlan({ now, today: '2026-12-15', daily: { enabled: false }, notify: { ...s, morning: false }, agendaOn: () => [] }).length, 0);
});

// ---------- ملخص المساء ----------
const rep = (o = {}) => ({ net: 0, profit: 0, invoiceCount: 0, avgInvoice: 0, best: [], byMethod: [], byCategory: [], byStaff: [], returnsTotal: 0, purchasesTotal: 0, ...o });

test('evening: digest carries tomorrow and the WhatsApp text', () => {
  const today = rep({ net: 120000, profit: 30000, invoiceCount: 12, avgInvoice: 10000, best: [{ name: 'خبز', amount: 20000, qty: 40000, unit: 'piece' }] });
  const agenda = [{ title: 'قسط سامي: 100.00 ₪', sub: 'قسط اليوم', tone: 'warn' }];
  const d = dailyDigest({ day: '2026-12-15', today, yesterday: rep({ net: 100000, profit: 25000 }), lastWeek: rep(), week: rep(), invoices: [], extra: { agenda, newDebt: 5000, soon: [{ name: 'سكر', daysLeft: 2 }] } });
  assert.equal(d.hasAgenda, true);
  assert.equal(d.agenda.length, 1);
  assert.equal(d.notes.some((n) => n.text.includes('يخلص خلال أسبوع')), false, 'agenda replaces the stock note');
  const t = eveningText(d, { shopName: 'بقالة النور' });
  assert.match(t, /ملخص بقالة النور/);
  assert.match(t, /المبيعات: .*1,200\.00.*▲ 20% عن أمس/);
  assert.match(t, /غدًا ينتظرك:\n• قسط سامي/);
  assert.match(t, /آجل اليوم/);
  const past = dailyDigest({ day: '2026-12-10', today: rep(), yesterday: null, lastWeek: null, week: null });
  assert.equal(past.hasAgenda, false);
  assert.doesNotMatch(eveningText(past), /غدًا/);
});

// ---------- صحة المحل ----------
test('health: month-to-date ranges line up', () => {
  const r = monthToDate(new Date(2026, 2, 31, 15, 0)); // 31 مارس ← فبراير له 28 يومًا
  assert.equal(r.cur.from, new Date(2026, 2, 1).toISOString());
  assert.equal(r.prev.from, new Date(2026, 1, 1).toISOString());
  assert.equal(r.prev.to, new Date(2026, 1, 28, 15, 0).toISOString());
});

test('health: compare, rhythm, lapsed customers, margins and tips', () => {
  const cmp = monthCompare(rep({ net: 200000, profit: 50000, invoiceCount: 20, avgInvoice: 10000 }), rep({ net: 100000, profit: 30000, invoiceCount: 10, avgInvoice: 12500 }), { newCustomers: [3, 1] });
  assert.deepEqual(cmp.map((x) => [x.key, x.pct]), [['net', 100], ['profit', 67], ['count', 100], ['avg', -20], ['newCustomers', 200]]);
  assert.equal(monthCompare(rep(), rep(), { showProfit: false }).some((x) => x.key === 'profit'), false);

  const now = new Date(2026, 11, 15, 23, 0).getTime();
  const inv = (daysAgo, hour, total, extra = {}) => { const d = new Date(now - daysAgo * DAY); d.setHours(hour, 0, 0, 0); return { id: `${daysAgo}-${hour}-${total}`, type: 'sale', status: 'final', created_at: d.toISOString(), total, ...extra }; };
  const invoices = [];
  for (let w = 0; w < 8; w++) { invoices.push(inv(w * 7 + 1, 18, 80000)); invoices.push(inv(w * 7 + 3, 10, 10000)); }
  invoices.push({ ...inv(2, 18, 5000), type: 'sale_return' });
  invoices.push({ ...inv(2, 9, 999999), deleted: true });
  const rh = rhythm(invoices, { now });
  assert.equal(rh.best.day, new Date(now - DAY).getDay());
  assert.equal(rh.worst.day, new Date(now - 3 * DAY).getDay());
  assert.equal(rh.peakHours[0], 18);
  assert.equal(rh.total, 8 * 90000 - 5000);

  const cust = [{ id: 'a', name: 'أم علي' }, { id: 'b', name: 'سليم' }, { id: 'c', name: 'زائر', deleted: true }];
  const visits = [
    ...[80, 70, 60, 50].map((d) => inv(d, 12, 10000, { customer_id: 'a' })), // كل 10 أيام، غابت 50 يومًا
    ...[20, 13, 6, 3].map((d) => inv(d, 12, 10000, { customer_id: 'b' })), // ما زال يأتي
    ...[90, 80, 70].map((d) => inv(d, 12, 10000, { customer_id: 'c' })),
  ];
  const lapsed = lapsedCustomers(visits, cust, { now });
  assert.deepEqual(lapsed.map((x) => x.customer.id), ['a']);
  assert.equal(lapsed[0].visits, 4);
  assert.equal(lapsed[0].gap, 10);
  assert.equal(lapsed[0].daysSince, 50);

  const mg = margins([{ name: 'دخان', amount: 100000, profit: 3000 }, { name: 'حلو', amount: 50000, profit: 15000 }, { name: 'خسران', amount: 20000, profit: -1000 }, { name: 'لا شيء', amount: 0, profit: 0 }]);
  assert.deepEqual(mg.best.map((x) => x.name), ['حلو', 'دخان']);
  assert.deepEqual(mg.thin.map((x) => [x.name, x.margin]), [['دخان', 300], ['خسران', -500]]);

  const tips = healthTips({ compare: cmp, rhythm: rh, lapsed, dead: [{ p: { name: 'قديم' }, value: 40000 }], margins: mg, showProfit: true });
  const text = tips.map((t) => t.text).join('\n');
  assert.match(text, /أعلى بـ 100%/);
  assert.match(text, /متوسط الفاتورة نزل 20%/);
  assert.match(text, /«دخان» ربحه 3% فقط/);
  assert.match(text, /صنف واحد لم تُبع منذ شهرين/);
  assert.match(text, /زبون معتاد انقطعوا|زبون معتاد/);
  assert.match(text, /الذروة/);
  assert.equal(healthTips({ compare: cmp, margins: mg, showProfit: false }).some((t) => t.text.includes('ربحه')), false);
});

// ---------- اسأل دفترة ----------
const names = { products: ['سكر ابيض', 'دخان مالبورو', 'خبز'], customers: ['احمد خالد', 'ابو سامي'], suppliers: ['ابو خالد للتوزيع'] };
const ask = (t) => understand(t, names);

test('ask: understands common questions in colloquial Arabic', () => {
  const cases = [
    ['كم بعت اليوم؟', 'sales', 'today'],
    ['قديش الغلة امبارح', 'sales', 'yesterday'],
    ['كم ربحت هذا الشهر؟', 'profit', 'month'],
    ['شو الأرباح الشهر الماضي', 'profit', 'lastMonth'],
    ['مين أكثر زبون عليه دين؟', 'customerDebt', null],
    ['شو الأكثر مبيعًا هذا الأسبوع؟', 'best', 'week'],
    ['شو لازم أطلب؟', 'reorder', null],
    ['كم في الدرج؟', 'cash', null],
    ['شو عندي مواعيد اليوم؟', 'agenda', 'today'],
    ['كم عليّ للتجار؟', 'supplierDebt', null],
    ['مين من الزبائن غاب؟', 'lapsed', null],
    ['أي يوم أقوى بالبيع؟', 'peak', null],
    ['كم المصاريف هذا الشهر؟', 'expenses', 'month'],
    ['قارن هذا الشهر بالماضي', 'compare', 'month'],
    ['شو البضاعة الراكدة', 'dead', null],
    ['مين أحسن موظف', 'staff', null],
    ['متوسط الفاتورة', 'avg', null],
    ['كم قيمة البضاعة', 'stockValue', null],
  ];
  for (const [q, intent, period] of cases) {
    const u = ask(q);
    assert.equal(u.intent, intent, q);
    assert.equal(u.period ? u.period.kind : null, period, q);
  }
  assert.equal(ask('كيف حالك').intent, null);
  assert.equal(ask('').intent, null);
});

test('ask: picks out product, customer and supplier names', () => {
  assert.deepEqual([ask('كم باقي من السكر؟').intent, ask('كم باقي من السكر؟').name], ['stock', 'السكر']);
  assert.deepEqual([ask('بكم الدخان').intent, ask('بكم الدخان').name], ['price', 'الدخان']);
  assert.deepEqual([ask('كم على أحمد').intent, ask('كم على أحمد').name], ['customerDebt', 'احمد']);
  assert.deepEqual([ask('حساب أبو سامي').intent, ask('حساب أبو سامي').name], ['customerDebt', 'ابو سامي']);
  assert.deepEqual([ask('كم عليّ لأبو خالد').intent, ask('كم عليّ لأبو خالد').name], ['supplierDebt', 'ابو خالد']);
  assert.deepEqual([ask('سكر').intent, ask('سكر').name], ['stock', 'سكر']);
  assert.equal(ask('كم ربحت من الدخان هذا الشهر').name, 'الدخان');
  assert.equal(ask('مين أكثر زبون عليه دين؟').name, '');
  assert.equal(extractName('كم باقي من حليب نيدو بالمحل', 'stock'), 'حليب نيدو');
});

test('ask: period words and fuzzy name search', () => {
  assert.equal(parsePeriod('مبيعات هذه السنة').kind, 'year');
  assert.equal(parsePeriod('كم بعت'), null);
  const list = [{ name: 'سكريات' }, { name: 'سكر أبيض' }, { name: 'ملح' }, { name: 'سكر بني ناعم' }];
  assert.deepEqual(findByName(list, 'السكر').map((x) => x.name), ['سكر أبيض', 'سكر بني ناعم', 'سكريات']);
  assert.deepEqual(findByName(list, 'سكر بني').map((x) => x.name)[0], 'سكر بني ناعم');
  assert.deepEqual(findByName(list, 'زيت'), []);
  assert.equal(speakable('• ربح ▲ 20% — جيد ✓'), 'ربح 20% جيد');
});

test('ask: Arabic counted nouns', async () => {
  const { countOf } = await import('../src/domain/ask.js');
  assert.equal(countOf(1, 'فاتورة'), 'فاتورة واحدة');
  assert.equal(countOf(2, 'زبون'), 'زبونان');
  assert.equal(countOf(9, 'فاتورة'), '9 فواتير');
  assert.equal(countOf(12, 'صنف'), '12 صنفًا');
  assert.equal(countOf(0, 'موعد'), '0 موعدًا');
});
