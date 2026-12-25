// أوراق أرقام الأجهزة التي تستعملها الشاشات كلها: اختيار جهاز عند البيع، ومسح أرقام ما وصل، واختيار أجهزة تخرج،
// وبطاقة الجهاز («لمن بِيع؟ وهل هو من عندي؟»). الكتابة كلها في features/serials/repo.js.
import { h, fill, num } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { button, input, field, money } from '../../ui/components.js';
import { toast, openSheet } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { scanOnce, openScanner } from '../../ui/scanner.js';
import { checkSerial, normalizeSerial, warrantyLeft, GONE_TEXT, SERIAL_NOTE_MAX } from '../../domain/serials.js';
import { parseMoney, CURRENCIES } from '../../domain/currency.js';
import { formatDecimal } from '../../domain/money.js';
import { dateTimeText } from '../../domain/invoice.js';
import { localDay } from '../../domain/offers.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { pickProduct } from '../inventory/hub.js';
import { showReceipt } from '../sale/receipt.js';

const cur = () => app.shop?.base_currency || 'ILS';
const fail = (msg, ms = 4500) => { feedback.error(); toast(msg, { kind: 'error', ms }); };
const day = (d) => String(d).split('-').reverse().join('/');
const canWrite = () => !app.license.compute().readOnly;
/** cam: { off(), on() } لشاشة كاميرتها تعمل خلف الورقة (البيع والشراء). */
const NO_CAM = { off: async () => {}, on: () => {} };
const serialInput = (placeholder = 'امسح الرقم أو اكتبه') => input({ dir: 'ltr', class: 'input serial-input', maxlength: 60, placeholder, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', enterkeyhint: 'done', 'aria-label': 'رقم الجهاز' });
const camButton = (fn) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'امسح بالكاميرا', onclick: fn }, icon('scan'));

/** أي جهاز يُباع؟ يرجع { unit } جهاز موجود أو رقم جديد، أو { plain: true } بلا رقم، أو null. taken: أرقام في السلة. editing: الفاتورة التي تُعدَّل. */
export async function pickUnit(product, { taken = new Set(), editing = null, cam = NO_CAM, plain = true } = {}) {
  const all = await app.serials.ofProduct(product.id);
  const free = (u) => u.status === 'in' || (editing && u.status === 'sold' && u.sale.invoice_id === editing);
  const units = all.filter((u) => free(u) && !taken.has(u.serial));
  return new Promise((resolve) => {
    let result = null, usedCam = false;
    const q = serialInput();
    const list = h('div', { class: 'list picker-list' });
    openSheet((close) => {
      const done = (r) => { result = r; feedback.ok(); close(); };
      const paint = () => {
        const v = normalizeSerial(q.value);
        const shown = v ? units.filter((u) => u.serial.includes(v) || (u.serial2 && u.serial2.includes(v))) : units;
        fill(list, ...shown.slice(0, 60).map((u) => h('button', { class: 'row row-tap', type: 'button', onclick: () => done({ unit: u }) },
          h('span', { class: 'row-ic' }, icon('phone', 20)),
          h('span', { class: 'row-main' }, h('span', { class: 'row-title num' }, u.serial), u.serial2 || u.note ? h('span', { class: 'row-sub' }, u.serial2 ? num(u.serial2) : null, u.serial2 && u.note ? ' — ' : null, u.note) : null),
          u.price > 0 ? money(u.price) : null)),
        !shown.length ? h('div', { class: 'row muted' }, v ? 'ليس بين الموجود — اضغط «تم» لبيعه بهذا الرقم' : 'لا أرقام مسجّلة لهذا الصنف — امسح رقم الجهاز الذي تبيعه') : null);
      };
      const submit = async (raw) => {
        const c = checkSerial(raw);
        if (c.error) return fail(c.error);
        if (taken.has(c.serial)) return fail('هذا الجهاز في السلة');
        const known = all.find((u) => u.serial === c.serial || u.serial2 === c.serial) || (await app.serials.find(c.serial, product.id))[0];
        if (known) {
          if (taken.has(known.serial)) return fail('هذا الجهاز في السلة');
          if (!free(known)) return fail(await app.serials.blocked(known), 6000);
          return done({ unit: known });
        }
        const other = (await app.serials.find(c.serial)).find((u) => u.status === 'in');
        if (other) return fail(`هذا الرقم لجهاز من «${(await app.products.get(other.product_id))?.name || 'صنف آخر'}»`);
        if (c.warning) toast(c.warning, { kind: 'info', ms: 4500 });
        done({ unit: { product_id: product.id, serial: c.serial } });
      };
      q.addEventListener('input', paint);
      paint();
      return h('form', { onsubmit: (e) => { e.preventDefault(); submit(q.value); } },
        h('div', { class: 'input-row' }, q, camButton(async () => { usedCam = true; await cam.off(); const c = await scanOnce('امسح رقم الجهاز'); if (c) submit(c); })),
        list,
        button('تم', { type: 'submit', block: true, icon: 'check' }),
        plain ? button('بِع بلا رقم', { kind: 'text', block: true, onclick: () => done({ plain: true }) }) : null);
    }, { title: `أي جهاز؟ ${product.name}`, onClose: () => { if (usedCam) cam.on(); resolve(result); } });
    setTimeout(() => q.focus(), 150);
  });
}

/**
 * مسح أرقام عدة أجهزة واحدًا بعد الآخر. want: كم جهازًا (للعدّاد). have: ما سُجّل من قبل. يرجع [{ n, n2? }] أو null إن أُغلقت بلا حفظ.
 * جهاز بشريحتين: «IMEI ثانٍ» على سطره ثم امسح رقمه الثاني.
 */
export function collectSerials(product, { want = 0, have = [], cam = NO_CAM, title = null } = {}) {
  return new Promise((resolve) => {
    let list = have.map((u) => ({ ...u })), result = null, usedCam = false, second = null, busy = Promise.resolve();
    const q = serialInput();
    const count = h('div', { class: 'serial-count', 'aria-live': 'polite' });
    const camCount = h('div', { class: 'scan-status serial-cam' });
    const rows = h('div', { class: 'list picker-list' });
    const paint = () => {
      const text = want ? `${list.length} من ${want}` : `${list.length} ${list.length > 2 && list.length < 11 ? 'أجهزة' : 'جهاز'}`;
      count.classList.toggle('ok', !!want && list.length >= want);
      fill(count, text);
      camCount.textContent = second !== null ? 'امسح الرقم الثاني للجهاز' : `مُسح ${text}`;
      q.placeholder = second !== null ? 'الرقم الثاني لهذا الجهاز' : 'امسح الرقم أو اكتبه';
      fill(rows, ...list.map((u, i) => h('div', { class: `row ${second === i ? 'on' : ''}` },
        h('span', { class: 'row-main' }, h('span', { class: 'row-title num' }, u.n), u.n2 ? h('span', { class: 'row-sub num' }, u.n2) : null),
        u.n2 ? null : h('button', { class: `chip ${second === i ? 'on' : 'chip-ghost'}`, type: 'button', onclick: () => { second = second === i ? null : i; paint(); q.focus(); } }, 'IMEI ثانٍ'),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': `احذف ${u.n}`, onclick: () => { list = list.filter((_, j) => j !== i); second = null; paint(); } }, icon('x', 18)))).reverse());
    };
    const addOne = async (raw) => {
      const c = checkSerial(raw);
      if (c.error) return fail(c.error);
      if (list.some((u) => u.n === c.serial || u.n2 === c.serial)) return fail('هذا الرقم في القائمة');
      if (normalizeSerial(product.barcode) === c.serial) return fail('هذا باركود الموديل لا رقم الجهاز — امسح IMEI أو S/N');
      const inShop = (await app.serials.find(c.serial, null, { deep: false })).find((u) => u.status === 'in');
      if (inShop) return fail(`الرقم ${c.serial} مسجّل لجهاز في المحل`);
      if (second !== null && list[second]) { list[second] = { ...list[second], n2: c.serial }; second = null; } else list = [...list, { n: c.serial }];
      if (c.warning) toast(c.warning, { kind: 'info', ms: 5000 });
      feedback.ok();
      paint();
      return true;
    };
    // مسحات متلاحقة: واحدة بعد أخرى
    const add = (raw) => { busy = busy.then(() => addOne(raw)).catch((e) => fail(e.message)); return busy; };
    paint();
    openSheet((close) => h('form', { onsubmit: async (e) => {
      e.preventDefault();
      if (q.value.trim()) { const v = q.value; q.value = ''; if (!(await add(v))) q.value = v; q.focus(); return; }
      await busy;
      result = list; close();
    } },
      h('p', { class: 'muted' }, 'امسح رقم كل جهاز (IMEI أو S/N) واحدًا بعد الآخر.'),
      h('div', { class: 'input-row' }, q, camButton(async () => { usedCam = true; await cam.off(); openScanner({ title: 'امسح أرقام الأجهزة', panel: camCount, onCode: (c) => { add(c); } }); })),
      count, rows,
      button('حفظ الأرقام', { block: true, size: 'lg', icon: 'check', onclick: async () => {
        if (q.value.trim()) { const v = q.value; q.value = ''; if (!(await add(v))) { q.value = v; return; } }
        await busy;
        result = list; close();
      } }),
    ), { title: title || `أرقام ${product.name}`, onClose: () => { if (usedCam) cam.on(); resolve(result); } });
    setTimeout(() => q.focus(), 150);
  });
}

/** أزرار أجهزة يُختار منها ما يخرج (تالف، مرتجع للتاجر). { el, chosen: Set } */
export function unitChips(units, onchange = () => {}) {
  const chosen = new Set();
  const el = h('div', { class: 'chips serial-chips' }, ...units.map((u) => {
    const n = u.serial || u.n;
    const b = h('button', { class: 'chip num', type: 'button', 'aria-pressed': 'false', onclick: () => {
      if (chosen.has(n)) chosen.delete(n); else chosen.add(n);
      b.classList.toggle('on', chosen.has(n)); b.setAttribute('aria-pressed', String(chosen.has(n)));
      feedback.tap(); onchange(chosen);
    } }, n);
    return b;
  }));
  return { el, chosen };
}

const EVENT = { opening: 'سُجّل رقمه', purchase: 'اشتُري', sale: 'بِيع', sale_return: 'أرجعه الزبون', sale_void: 'أُلغيت فاتورة بيعه', purchase_return: 'أُعيد للتاجر', purchase_void: 'أُلغيت فاتورة شرائه', damage: 'سُجّل تالفًا', remove: 'أُزيل من السجل', info: 'عُدّلت بياناته' };

/** بطاقة الجهاز. onChanged بعد أي تعديل فيها. */
export async function unitCard(unit, { onChanged = () => {} } = {}) {
  const c = await app.serials.card(unit);
  const p = c.product || { name: 'صنف محذوف' };
  const cost = app.can('see_cost');
  const s = c.sale;
  const left = s ? warrantyLeft(s.warranty_until, localDay()) : null;
  const who = s && s.party ? s.party.name || s.party.phone : null;
  const open = (id) => showReceipt(id, { doneLabel: 'إغلاق', doneIcon: 'x', manage: true, onChanged });
  const kv = (label, ...v) => h('div', { class: 'serial-kv' }, h('span', { class: 'muted' }, label), h('strong', null, ...v));
  const write = canWrite();
  openSheet((close) => {
    const act = (fn) => async () => { try { await fn(); close(); onChanged(); } catch (e) { fail(e.message || 'تعذّر الحفظ', 6000); } };
    const head = unit.conflict ? h('div', { class: 'serial-verdict bad' }, icon('alert', 26), h('div', null, h('strong', null, 'بِيع في فاتورتين'), h('span', null, 'باعه جهازان بلا إنترنت. افتح الفاتورة الخطأ وألغها أو صحّح رقمها.')))
      : unit.status === 'sold' ? h('div', { class: 'serial-verdict ok' }, icon('check', 26), h('div', null, h('strong', null, 'نعم، بِيع من عندك'), h('span', null, who ? `للزبون ${who}` : 'لم يُكتب اسم المشتري على الفاتورة')))
        : unit.status === 'in' ? h('div', { class: 'serial-verdict' }, icon('box', 26), h('div', null, h('strong', null, 'موجود في المحل'), h('span', null, 'لم يُبَع بعد')))
          : h('div', { class: 'serial-verdict warn' }, icon('info', 26), h('div', null, h('strong', null, 'ليس في المحل'), h('span', null, GONE_TEXT[unit.reason] || 'خرج')));
    return h('div', { class: 'serial-card' },
      head,
      kv('الرقم', num(unit.serial), unit.serial2 ? h('span', { class: 'num serial-second' }, unit.serial2) : null),
      s ? kv('تاريخ البيع', num(dateTimeText(s.at))) : null,
      s && s.party && s.party.phone && s.party.name ? kv('جواله', num(s.party.phone)) : null,
      s && s.price !== undefined ? kv('بِيع بـ', money(s.price, s.invoice.currency)) : null,
      s && s.warranty_until ? kv('الضمان', left >= 0 ? `حتى ${day(s.warranty_until)}` : `انتهى ${day(s.warranty_until)}`, left >= 0 ? h('span', { class: 'dt-tag' }, `باقٍ ${left} يوم`) : h('span', { class: 'dt-tag bad' }, 'منتهٍ')) : null,
      c.buy && c.buy.party && (cost || app.can('purchases')) ? kv('اشتريته من', c.buy.party.name) : null,
      cost && unit.cost ? kv('تكلفته', money(unit.cost)) : null,
      cost && s && s.profit !== undefined ? kv('ربحه', money(s.profit, s.invoice.currency)) : null,
      !s && unit.price > 0 ? kv('سعره', money(unit.price)) : null,
      unit.note ? kv('ملاحظة', unit.note) : null,
      ...(unit.conflict ? unit.sales : s ? [s] : []).map((x) => { const i = c.events.find((e) => e.id === x.id)?.invoice; return i ? button(`افتح الفاتورة ${i.number}`, { block: true, icon: 'receipt', kind: unit.conflict ? 'outline' : 'primary', onclick: () => { close(); open(i.id); } }) : null; }),
      unit.status === 'in' && app.can('sell') && write ? button('بِعه الآن', { block: true, size: 'lg', icon: 'scan', onclick: () => { close(); navigate(`/sale?serial=${encodeURIComponent(unit.serial)}&product=${unit.product_id}`); } }) : null,
      unit.status === 'sold' && !unit.conflict && s && s.invoice && app.can('returns') && write ? button('أرجعه الزبون', { kind: 'outline', block: true, icon: 'undo', onclick: () => { close(); navigate(`/sale/returns?invoice=${s.invoice.id}&serial=${encodeURIComponent(unit.serial)}`); } }) : null,
      h('details', { class: 'serial-log' }, h('summary', null, 'كل ما مرّ به'),
        ...[...c.events].reverse().map((e) => h('div', { class: 'serial-event' }, h('span', { class: 'muted num' }, dateTimeText(e.at)), h('span', null, EVENT[e.type] || e.type, e.party && e.party.name && (e.party.kind !== 'supplier' || cost || app.can('purchases')) ? ` — ${e.party.name}` : '', e.invoice ? [' · ', num(e.invoice.number)] : null)))),
      app.can('products') && write ? h('div', { class: 'serial-tools' },
        unit.status === 'in' ? button('عدّل بياناته', { kind: 'text', icon: 'edit', onclick: () => { close(); editUnit(unit, onChanged); } }) : null,
        unit.status === 'in' ? button('أزل الرقم', { kind: 'text', icon: 'trash', onclick: act(async () => { await app.serials.remove(unit); toast('أُزيل الرقم — كمية الصنف لم تتغير', { kind: 'ok', ms: 4000 }); }) }) : null,
        unit.status === 'gone' ? button('أعده إلى المحل', { kind: 'text', icon: 'undo', onclick: act(async () => { await app.serials.register(unit.product_id, [{ n: unit.serial }], { again: true }); toast('عاد الرقم إلى الموجود — كمية الصنف لم تتغير', { kind: 'ok', ms: 4000 }); }) }) : null) : null);
  }, { title: p.name });
}

/** سعر الجهاز وتكلفته وحالته: لجهاز مستعمل أو مختلف عن غيره من الموديل. */
function editUnit(unit, onChanged) {
  const mt = (v) => (v ? formatDecimal(v, CURRENCIES[cur()].minor, { trim: true, group: false }) : '');
  const cost = app.can('see_cost');
  const n2 = serialInput('اختياري'); n2.value = unit.serial2 || '';
  const price = input({ dir: 'ltr', inputmode: 'decimal', value: mt(unit.price), placeholder: 'كسعر الصنف' });
  const costIn = input({ dir: 'ltr', inputmode: 'decimal', value: mt(unit.cost), placeholder: 'كتكلفة الصنف' });
  const note = input({ maxlength: SERIAL_NOTE_MAX, value: unit.note || '', placeholder: 'مثال: مستعمل، بطارية 87%، أزرق' });
  openSheet((close) => h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const pv = price.value.trim() ? parseMoney(price.value, cur()) : 0;
    const cv = costIn.value.trim() ? parseMoney(costIn.value, cur()) : 0;
    if (pv === null || pv < 0 || cv === null || cv < 0) return fail('تحقق من السعر والتكلفة');
    try {
      const second = normalizeSerial(n2.value);
      await app.serials.setInfo(unit, { serial2: second && second !== unit.serial2 ? second : null, price: pv, cost: cost ? cv : null, note: note.value });
      feedback.ok(); close(); toast('حُفظت بيانات الجهاز', { kind: 'ok' }); onChanged();
    } catch (err) { fail(err.message || 'تعذّر الحفظ'); }
  } },
    h('div', { class: 'rapid-code' }, icon('phone', 18), num(unit.serial)),
    h('div', { class: cost ? 'grid-2' : '' }, field('سعر هذا الجهاز', price), cost ? field('تكلفته', costIn) : null),
    field('حالته أو وصفه', note), field('IMEI الشريحة الثانية', n2),
    button('حفظ', { type: 'submit', block: true, size: 'lg', icon: 'check' })), { title: 'بيانات الجهاز' });
}

/** يفتح ما يُعرف عن رقم: بطاقة الجهاز، أو قائمة إن كان لأكثر من صنف، أو «ليس في سجلاتك». */
export async function openSerial(raw, { onChanged = () => {} } = {}) {
  const c = checkSerial(raw);
  if (c.error) { fail(c.error); return; }
  const units = await app.serials.find(c.serial);
  if (units.length === 1) { feedback.ok(); await unitCard(units[0], { onChanged }); return; }
  if (units.length) {
    const names = new Map((await app.db.products.bulkGet(units.map((u) => u.product_id))).filter(Boolean).map((p) => [p.id, p.name]));
    openSheet((close) => h('div', { class: 'list' }, ...units.map((u) => h('button', { class: 'row row-tap', type: 'button', onclick: () => { close(); unitCard(u, { onChanged }); } },
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, names.get(u.product_id) || 'صنف محذوف'), h('span', { class: 'row-sub' }, statusText(u))), icon('chevron', 20)))), { title: `الرقم ${c.serial}` });
    return;
  }
  feedback.error();
  openSheet((close) => h('div', { class: 'serial-card' },
    h('div', { class: 'serial-verdict bad' }, icon('x', 26), h('div', null, h('strong', null, 'هذا الرقم ليس في سجلاتك'), h('span', null, 'لا فاتورة بيع ولا شراء كُتب عليها'))),
    h('div', { class: 'serial-kv' }, h('span', { class: 'muted' }, 'الرقم'), h('strong', { class: 'num' }, c.serial)),
    c.warning ? h('p', { class: 'field-error' }, c.warning) : null,
    h('p', { class: 'muted small' }, 'جهاز بِيع قبل تشغيل أرقام الأجهزة، أو بلا رقم، لا يظهر هنا. ولجهاز بشريحتين جرّب الرقم الثاني أيضًا.'),
    app.can('products') && canWrite() ? button('سجّله لجهاز موجود عندي', { kind: 'outline', block: true, icon: 'plus', onclick: async () => {
      close();
      const p = await pickProduct({ title: 'جهاز أي صنف؟' });
      if (!p) return;
      try { await ensureTracked(p); await app.serials.register(p.id, [{ n: c.serial }]); feedback.ok(); toast(`سُجّل الرقم لـ «${p.name}»`, { kind: 'ok' }); onChanged(); } catch (e) { fail(e.message); }
    } }) : null), { title: 'فحص جهاز' });
}

export const statusText = (u) => (u.conflict ? 'بِيع في فاتورتين' : u.status === 'sold' ? 'مباع' : u.status === 'in' ? 'في المحل' : GONE_TEXT[u.reason] || 'خرج');

/** يشغّل «رقم لكل جهاز» للصنف إن لم يكن مشغّلًا. */
export async function ensureTracked(p) {
  const now = await app.db.products.get(p.id);
  if (now && now.unit !== 'piece') throw new Error(`«${now.name}» لا يُباع بالقطعة — الأرقام لما يُباع قطعة قطعة`);
  if (now && !now.track_serial) await app.store.write((w) => w.patch('products', p.id, { track_serial: true }));
}

/** أرقام لأجهزة موجودة في المحل (لا تغيّر الكمية). */
export async function registerSerials(product, { want = 0 } = {}) {
  const list = await collectSerials(product, { want });
  if (!list || !list.length) return false;
  try {
    await app.serials.register(product.id, list);
    feedback.ok(); toast(`سُجّل ${list.length} من أرقام «${product.name}»`, { kind: 'ok', ms: 3500 });
    return true;
  } catch (e) { fail(e.message || 'تعذّر الحفظ', 6000); return false; }
}
