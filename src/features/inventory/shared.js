// «فواتير التجار»: فاتورة واحدة في دفترين. ما وصل المحل من تجاره يدخل شراءً بضغطة، وما أرسله هو إلى زبائنه وحاله عندهم.
// الخدمة في core/shared.js، والمنطق في domain/shared.js. مراجعة الأصناف وحفظ الشراء في شاشة الشراء نفسها (purchase.js).
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, money, button, input, emptyState } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { loadQr, qrSvg } from '../../ui/qr.js';
import { app } from '../../core/app.js';
import { bus } from '../../core/bus.js';
import { navigate } from '../../core/router.js';
import { dateTimeText } from '../../domain/invoice.js';
import { whatsappLink } from '../../domain/ledger.js';
import { inboxState, codeText, shareText, shareUrl, lineQtyText, diffText, missingValue, compareBalances, answerDiffs, cleanAnswer } from '../../domain/shared.js';
import { openLink } from '../customers/customers.js';

const fail = (e) => { feedback.error(); toast(e.message || 'لم يتم، حاول مرة أخرى', { kind: 'error', ms: 5000 }); };
async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try { await fn(); } catch (e) { fail(e); } finally { btn.disabled = false; }
}
const copy = async (text) => { try { await navigator.clipboard.writeText(text); feedback.ok(); toast('نُسخ', { kind: 'ok' }); } catch { toast(text, { ms: 8000 }); } };

// ---------- الإرسال ----------
/** يرسل فاتورة بيع إلى دفتر الزبون: مباشرة إن كان محله مربوطًا، وإلا برابط واتساب أو برمز يُمسح من الشاشة. */
export async function shareToBook(invoiceId) {
  let r;
  try { r = await app.shared.send(invoiceId); } catch (e) { fail(e); return; }
  feedback.ok();
  bus.emit('shared');
  const url = shareUrl(r.code);
  const qr = h('div', { class: 'shared-qr' });
  loadQr().then((make) => { qr.innerHTML = qrSvg(make, url, 'رمز الفاتورة'); }).catch(() => qr.remove());
  openSheet((close) => h('div', { class: 'shared-send' },
    r.linked ? h('div', { class: 'acc-card acc-ok' }, h('span', { class: 'acc-ic' }, icon('check', 28)), h('div', null, h('strong', null, 'وصلت إلى دفتره'), h('span', null, 'محله مربوط بمحلك: تظهر في تطبيقه وحدها.')))
      : h('p', { class: 'muted' }, 'يفتح الرابط ويؤكد ما وصله، ولو بلا تطبيق. وإن كان عنده دفترة كاشير دخلت دفتره كاملة، وبعدها تصله فواتيرك وحدها.'),
    button('أرسل الرابط واتساب', { block: true, size: 'lg', icon: 'send', kind: r.linked ? 'outline' : 'primary', onclick: () => openLink(whatsappLink(r.phone, shareText({ doc: r.doc, code: r.code }))) }),
    r.linked ? null : h('p', { class: 'muted small shared-or' }, 'أو يفتح كاميرا جواله على هذا الرمز من شاشتك:'), r.linked ? null : qr,
    h('button', { class: 'shared-code num', type: 'button', dir: 'ltr', 'aria-label': 'انسخ الرمز', onclick: () => copy(codeText(r.code)) }, codeText(r.code), icon('copy', 18)),
    button('تم', { kind: 'text', block: true, onclick: () => close() })), { title: 'إلى دفتر المحل' });
}

/** سطر حال الفاتورة في شاشة الفاتورة: أُرسلت؟ أُكّدت؟ نقص منها شيء؟ */
export async function sentLine(invoiceId) {
  const s = app.shared ? await app.shared.sentOf(invoiceId) : null;
  if (!s) return null;
  return h('button', { class: `shared-line ${s.tone}`, type: 'button', onclick: () => sentSheet(invoiceId) }, icon(s.tone === 'ok' ? 'check' : s.tone === 'warn' ? 'alert' : 'send', 18), h('span', { class: 'shared-line-t' }, 'دفتر الزبون: ', s.text), icon('chevron', 16));
}

/** الزبون المربوط: فواتيره التالية تذهب إلى محله وحدها. يوقفها التاجر إن أُدخلت في محل غير محله. */
function unlink(customerId, close) {
  const b = button('لا ترسل فواتيره وحدها', { kind: 'text', block: true, onclick: () => busy(b, async () => { await app.shared.unlink(customerId); close(); toast('لن تذهب فواتيره وحدها بعد الآن', { kind: 'ok' }); }) });
  return b;
}
const diffList = (diffs) => h('div', { class: 'list supply-diff' }, ...diffs.map((d) => h('div', { class: `row supply-${d.kind}` },
  h('span', { class: 'row-ic' }, icon(d.kind === 'none' ? 'x' : d.kind === 'less' ? 'minus' : 'plus', 18)),
  h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, d.name), h('span', { class: 'row-sub' }, diffText(d))))));

async function sentSheet(invoiceId, onClose = null) {
  const s = await app.shared.sentOf(invoiceId);
  const inv = await app.db.invoices.get(invoiceId);
  if (!s || !inv) return;
  const cust = inv.customer_id ? await app.db.customers.get(inv.customer_id) : null;
  const linked = await app.shared.partner(inv.customer_id);
  if (s.tone === 'warn') app.shared.seen(invoiceId).then(() => bus.emit('shared'));
  const missing = missingValue(s.diffs), less = s.diffs.some((d) => d.kind !== 'more');
  // سُجّل مرتجع بما نقص من قبل: الدفتران متساويان ولا يُعاد
  const back = less && inv.status !== 'void' ? new Map((await app.sales.returnable(invoiceId)).rows.map((r) => [r.line.position, r.returned])) : new Map();
  const settled = less && s.diffs.every((d) => d.kind === 'more' || (back.get(d.i) || 0) >= d.want - d.got);
  const by = s.row.answer && typeof s.row.answer.by === 'string' ? s.row.answer.by.slice(0, 60) : '';
  const note = s.row.answer && typeof s.row.answer.note === 'string' ? s.row.answer.note.slice(0, 300) : '';
  openSheet((close) => h('div', null,
    h('div', { class: `acc-card ${s.tone === 'warn' ? 'acc-warn' : s.tone === 'ok' ? 'acc-ok' : 'acc-info'}` }, h('span', { class: 'acc-ic' }, icon(s.tone === 'ok' ? 'check' : s.tone === 'warn' ? 'alert' : 'send', 28)),
      h('div', null, h('strong', null, s.text), h('span', null, [cust?.name, `فاتورة ${inv.number}`].filter(Boolean).join(' · ')), s.row.to ? h('span', null, `دخلت دفتر: ${String(s.row.to).slice(0, 80)}`) : null)),
    s.diffs.length ? diffList(s.diffs) : null,
    by ? h('p', { class: 'muted small' }, `استلمها: ${by}`) : null,
    note ? h('p', { class: 'notice-note' }, `كتب لك: ${note}`) : null,
    missing ? h('div', { class: 'rc-kv shared-kv' }, h('span', null, 'ثمن الناقص'), money(missing, inv.currency)) : null,
    settled ? h('div', { class: 'notice-flag good' }, icon('check', 18), h('span', null, 'سجّلت مرتجعًا بالناقص')) : null,
    less && !settled && inv.status !== 'void' && app.can('returns') ? button('أنقصه من فاتورته (مرتجع)', { block: true, size: 'lg', icon: 'undo', onclick: () => { close(); navigate(`/sale/returns?invoice=${invoiceId}&short=1`); } }) : null,
    less && !settled ? h('p', { class: 'muted small' }, 'المرتجع يُنزل ثمنه من حسابه ويعيد البضاعة إلى مخزونك، فيتساوى الدفتران.') : null,
    s.row.status === 'sent' ? button('أرسله مرة أخرى', { kind: 'outline', block: true, icon: 'send', onclick: () => { close(); shareToBook(invoiceId); } }) : null,
    linked ? unlink(inv.customer_id, close) : null,
    button('افتح الفاتورة', { kind: 'text', block: true, onclick: async () => { close(); const { showReceipt } = await import('../sale/receipt.js'); showReceipt(invoiceId, { manage: true, doneLabel: 'تم', doneIcon: 'check' }); } })),
  { title: cust?.name || `فاتورة ${inv.number}`, onClose });
}

// ---------- الشاشة ----------
export function renderShared(el, params = {}) {
  const canGet = app.can('purchases'), canSend = app.can('see_debts');
  let tab = params.sent || !canGet ? 'sent' : 'inbox';
  let inbox = null, sent = null, alive = true;
  const body = h('div');
  el.append(header('فواتير التجار', { back: true }), h('div', { class: 'page' }, body));

  const box = input({ dir: 'ltr', autocomplete: 'off', placeholder: 'ABCD-EFGH-JKMN', 'aria-label': 'رابط الفاتورة أو رمزها', enterkeyhint: 'go' });
  const go = button('أدخل', { type: 'submit', icon: 'check' });
  const enter = (raw) => busy(go, async () => {
    const code = await app.shared.take(raw);
    box.value = ''; feedback.ok();
    await load();
    openOne(code);
  });
  const entry = h('form', { class: 'shared-entry', onsubmit: (e) => { e.preventDefault(); enter(box.value); } },
    h('div', { class: 'field-label' }, 'وصلك رابط من تاجر؟ الصقه أو اكتب رمزه'),
    h('div', { class: 'shared-entry-row' }, box, go));

  function inboxRow(r) {
    const state = { cancelled: ['x', 'ألغاها التاجر', 'muted'], entered: ['check', 'دخلت دفترك', 'ok'], refused: ['x', 'رددت أنها لم تصلك', 'muted'], new: ['truck', 'جديدة', 'new'] }[inboxState(r)];
    return h('button', { class: `row row-tap shared-row ${state[2]}`, type: 'button', onclick: () => openOne(r.code) }, h('span', { class: 'row-ic' }, icon(state[0], 22)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.doc.from.name), h('span', { class: 'row-sub' }, `${state[1]} · `, num(r.doc.number))),
      h('span', { class: 'row-end' }, money(r.doc.total, r.doc.currency)), icon('chevron', 20));
  }
  function sentRow(r) {
    return h('button', { class: `row row-tap shared-row ${r.tone}`, type: 'button', onclick: () => sentSheet(r.invoice.id) }, h('span', { class: 'row-ic' }, icon(r.tone === 'ok' ? 'check' : r.tone === 'warn' ? 'alert' : 'send', 22)),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, r.name || 'زبون'), h('span', { class: `row-sub ${r.tone === 'warn' ? 'owed' : ''}` }, r.text, ' · ', num(r.invoice.number))),
      h('span', { class: 'row-end' }, money(r.invoice.total, r.invoice.currency)), icon('chevron', 20));
  }

  function paint() {
    if (!canGet && !canSend) { fill(body, emptyState('lock', 'ليست من صلاحياتك')); return; }
    if (!app.shared.available) {
      fill(body, h('div', { class: 'acc-card acc-warn' }, icon('alert', 28), h('div', null, h('strong', null, 'غير متاح الآن'), h('span', null, app.api ? 'تحتاج هذه الميزة تحديث الخادم — تواصل مع MakeFlow.' : 'إرسال الفواتير واستقبالها يحتاجان نسخة متصلة بالإنترنت.'))), entryless());
      return;
    }
    const seg = canGet && canSend ? h('div', { class: 'seg' }, ...[['inbox', 'truck', 'وصلتني'], ['sent', 'send', 'أرسلتها']].map(([k, ic, l]) => h('button', { class: `seg-btn ${tab === k ? 'on' : ''}`, type: 'button', onclick: () => { tab = k; paint(); } }, icon(ic, 18), l))) : null;
    if (tab === 'inbox') {
      fill(body, seg, entry, inbox === null ? null : inbox.length ? h('div', { class: 'list' }, ...inbox.map(inboxRow))
        : emptyState('truck', 'لا فواتير وصلتك بعد', 'اطلب من تاجرك أن يرسل فاتورته من دفترة كاشير: تدخل دفترك بأصنافها وأسعارها، بلا كتابة.'));
    } else {
      fill(body, seg, sent === null ? null : sent.length ? h('div', { class: 'list' }, ...sent.map(sentRow))
        : emptyState('send', 'لم ترسل فاتورة إلى دفتر زبون بعد', 'افتح أي فاتورة بيع ← خيارات الإرسال ← «إلى دفتر المحل». يؤكد الزبون ما وصله، فتعرف الناقص اليوم لا آخر الشهر.'));
    }
  }
  const entryless = () => (inbox && inbox.length ? h('div', { class: 'list section' }, ...inbox.map(inboxRow)) : null);

  async function openOne(code) {
    const r = await app.shared.one(code);
    if (!r) { toast('لم نجد هذه الفاتورة', { kind: 'error' }); return; }
    const d = r.doc;
    const s = await app.shared.supplierOf(r.from) || null;
    const mine = r.invoice && r.invoice.supplier_id ? await app.inventory.supplier(r.invoice.supplier_id) : s ? await app.inventory.supplier(s.id) : null;
    const bal = r.invoice && mine ? compareBalances(d.balance, mine.balance) : null;
    const diffs = r.answer ? answerDiffs(d, cleanAnswer(r.answer, d)) : [];
    const miss = missingValue(diffs);
    openSheet((close) => {
      const no = button('لم تصلني هذه البضاعة', { kind: 'text', block: true, onclick: () => busy(no, async () => {
        if (!no.dataset.sure) { no.dataset.sure = '1'; no.lastChild.textContent = 'اضغط مرة أخرى: نخبر التاجر أن لا شيء وصلك'; return; }
        await app.shared.answer(code, { v: 1, by: app.shop.name, at: new Date().toISOString(), lines: d.lines.map((_, i) => ({ i, q: 0 })) });
        close(); toast('أخبرنا التاجر', { kind: 'ok' }); load();
      }) });
      const stop = button('أوقف وصول فواتير هذا التاجر', { kind: 'text', block: true, onclick: () => busy(stop, async () => { await app.shared.stop(r.from); close(); toast('لن تصلك فواتيره وحدها بعد الآن', { kind: 'ok' }); }) });
      return h('div', null,
        r.status === 'cancelled' ? h('div', { class: 'acc-card acc-warn' }, icon('alert', 26), h('div', null, h('strong', null, 'ألغى التاجر هذه الفاتورة'), r.invoice ? h('span', null, 'وهي في دفترك. راجعه، ثم ألغِ الشراء إن لم تكن البضاعة عندك.') : null)) : null,
        h('p', { class: 'muted' }, 'رقم ', num(d.number), ' · ', num(dateTimeText(d.at)), d.from.phone ? [' · ', num(d.from.phone)] : null),
        h('div', { class: 'list shared-lines' }, ...d.lines.map((l) => h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, l.n), h('span', { class: 'row-sub' }, lineQtyText(l), ' × ', money(l.p, d.currency))), h('span', { class: 'row-end' }, money(l.t, d.currency))))),
        h('div', { class: 'card rep-sum' },
          d.discount ? h('div', { class: 'rc-kv' }, h('span', null, 'خصم'), money(-d.discount, d.currency)) : null,
          h('div', { class: 'rc-kv rep-hand' }, h('span', null, 'المجموع'), money(d.total, d.currency)),
          h('div', { class: 'rc-kv' }, h('span', null, 'مدفوع عنده'), money(d.paid, d.currency)),
          bal ? h('div', { class: 'rc-kv' }, h('span', null, 'رصيدك في دفتره بعدها'), money(bal.theirs, d.currency)) : null,
          bal ? h('div', { class: 'rc-kv' }, h('span', null, 'رصيده في دفترك الآن'), money(bal.mine, d.currency)) : null),
        bal ? h('div', { class: `notice-flag ${bal.same ? 'good' : 'warn'}` }, icon(bal.same ? 'check' : 'alert', 18), h('span', null, bal.same ? 'الدفتران متطابقان' : ['بين الدفترين ', money(Math.abs(bal.diff), d.currency), miss ? [' — منه ثمن ما لم يصلك ', money(miss, d.currency), ' حتى ينقصه التاجر من فاتورته'] : ' — دفعة أو مرتجع سُجّل عند أحدكما فقط'])) : null,
        diffs.length ? [h('h2', { class: 'section-title' }, 'ما أخبرته أنه اختلف'), diffList(diffs)] : null,
        r.invoice ? button('افتح فاتورة الشراء', { kind: 'outline', block: true, icon: 'receipt', onclick: async () => { close(); const { showReceipt } = await import('../sale/receipt.js'); showReceipt(r.invoice.id, { manage: true, doneLabel: 'تم', doneIcon: 'check', onChanged: load }); } })
          : r.status === 'cancelled' ? null : button('أدخلها دفترك', { block: true, size: 'lg', icon: 'check', onclick: () => { close(); navigate(`/inventory/purchase?shared=${code}`); } }),
        !r.invoice && r.status === 'sent' ? no : null, stop);
    }, { title: d.from.name });
  }

  async function load() {
    [inbox, sent] = await Promise.all([canGet ? app.shared.inbox() : [], canSend ? app.shared.sentList() : []]);
    if (alive) paint();
  }
  load().then(() => {
    if (params.code) openOne(params.code); else if (params.sent) sentSheet(params.sent);
    if (params.code || params.sent) history.replaceState(null, '', '#/shared');
  });
  app.shared.refresh({ force: true }).catch(() => { if (alive) paint(); });
  const off = bus.on('shared', load);
  return () => { alive = false; off(); };
}
