// «صوّر الرف»: صورة واحدة لرف ← المساعد يعرف أصنافه، والجهاز يقص صورة كل صنف منها ← تراجع الاسم والسعر
// والتصنيف وتزيل ما لا تريده ← «أضف». لا يُحفظ شيء قبلها. المنطق النقي في domain/shelf.js.
import { h, fill } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { header, button, input } from '../../ui/components.js';
import { toast } from '../../ui/overlay.js';
import { feedback } from '../../ui/feedback.js';
import { readableImage, cutImages } from '../../core/media.js';
import { parseShelf, shelfCategory, SHELF_MAX } from '../../domain/shelf.js';
import { nameKey } from '../../domain/starter.js';
import { parseMoney, CURRENCIES } from '../../domain/currency.js';
import { app } from '../../core/app.js';
import { navigate } from '../../core/router.js';
import { readImages, readOff, errorText, spentToday } from '../ask/agent.js';
import { photoButtons, readingLine } from '../ask/reader.js';

const itemsText = (n) => (n === 1 ? 'صنف واحد' : n === 2 ? 'صنفان' : n <= 10 ? `${n} أصناف` : `${n} صنفًا`);
// مراجعة لم تنتهِ: من خرج من الصفحة ورجع يجدها كما تركها، ولا يصوّر الرف مرة أخرى
let left = null;

export async function renderShelf(el) {
  const cur = app.shop?.base_currency || 'ILS';
  const pictures = app.feature('images');
  const body = h('div', { class: 'page' });
  el.append(header('صوّر الرف', { back: true }), body);
  const [products, cats] = await Promise.all([app.products.list({ models: true }), app.products.categories()]);
  const have = new Set(products.map((p) => nameKey(p.name)));
  let drafts = [], busy = false, gone = false;
  const urls = [];
  const url = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
  const chosen = () => drafts.filter((d) => d.keep);

  // ---------- 1: الصورة ----------
  // file: صورة لم تُقرأ (انقطع الاتصال مثلًا)، تُعاد قراءتها بلا تصوير من جديد
  function paintStart(problem = '', file = null) {
    const note = h('div');
    fill(body,
      problem ? h('p', { class: 'notice-note', role: 'alert' }, problem) : null,
      h('div', { class: 'sh-start' },
        h('div', { class: 'sh-icon' }, icon('camera', 34)),
        h('h2', null, 'صورة واحدة تُدخل أصناف الرف'),
        h('p', { class: 'muted' }, 'نستخرج كل صنف باسمه وصورته، وسعره إن كان مكتوبًا على الرف. ثم تراجعها قبل أن تُضاف.')),
      file ? h('div', { class: 'sh-again' }, h('img', { class: 'sh-photo', src: url(file), alt: 'صورة الرف' }), button('جرّب مرة أخرى بالصورة نفسها', { block: true, size: 'lg', icon: 'undo', onclick: () => read(file) })) : null,
      photoButtons(read, { shoot: 'صوّر الرف', pick: 'من الصور' }),
      h('ul', { class: 'sh-tips' },
        h('li', null, 'صوّر رفًا أو رفّين من الأمام، قريبًا حتى تُقرأ الأسماء.'),
        h('li', null, 'إضاءة جيدة، وبلا لمعان على زجاج الثلاجة.'),
        h('li', null, `كل صورة حتى ${SHELF_MAX} صنفًا.`)),
      note,
      h('p', { class: 'muted small' }, 'تُرسل الصورة عبر الإنترنت إلى المساعد الذكي ليقرأها، وتُحسب سؤالًا واحدًا من أسئلة اليوم.'));
    spentToday().then((v) => { if (v) fill(note, h('p', { class: 'notice-note' }, 'انتهت أسئلة المساعد المجانية لليوم، وقراءة الرف سؤال منها. ترجع غدًا.')); });
  }

  async function read(file) {
    fill(body, h('img', { class: 'sh-photo', src: url(file), alt: 'صورة الرف' }), readingLine('أقرأ الرف وأقص صور الأصناف… قد تأخذ نصف دقيقة'));
    const stop = (msg, again = false) => { if (gone) return; feedback.error(); paintStart(msg, again ? file : null); };
    let image;
    try { image = await readableImage(file); } catch { return stop('تعذّرت قراءة ملف الصورة. جرّب صورة أخرى.'); }
    if (await readOff()) return stop('المساعد الذكي متوقف. شغّله من «محاسبك الافتراضي» ثم جرّب مرة أخرى.', true);
    let shelf;
    try { shelf = parseShelf(await readImages([image.url], 'shelf', { categories: cats.map((c) => c.name).slice(0, 40) })); }
    catch (e) { console.warn(e); return stop(errorText(e.code, e.shop), e.code !== 'daily limit'); }
    if (!shelf?.items.length) return stop(shelf?.problem || 'لم أجد أصنافًا واضحة في الصورة. صوّر رفًا أو رفّين من الأمام، قريبًا حتى تُقرأ الأسماء.');
    let cuts = [];
    if (pictures) try { cuts = await cutImages(file, shelf.items.map((it) => it.box)); } catch (e) { console.warn(e); }
    drafts = shelf.items.map((it, i) => ({
      name: it.name, price: it.price === null ? '' : String(it.price), guess: it.price !== null,
      category: shelfCategory(it.category, cats), suggested: shelfCategory(it.category, cats),
      photo: cuts[i] || null, keep: !have.has(nameKey(it.name)),
    }));
    if (gone) { left = drafts; return undefined; } // خرج قبل أن تنتهي القراءة: تنتظره
    feedback.ok();
    paintReview(shelf.problem);
    return undefined;
  }

  // ---------- 2: المراجعة ----------
  const foot = h('div', { class: 'st-foot' });
  function paintReview(problem = null) {
    fill(body,
      problem ? h('p', { class: 'notice-note' }, `انتبه: ${problem}`) : null,
      h('p', { class: 'muted' }, `وجدت ${itemsText(drafts.length)}. راجع الأسماء والأسعار، وأزل علامة ما لا تريده.`),
      pictures ? null : h('p', { class: 'notice-note' }, 'صور الأصناف متوقفة في محلك، فتدخل الأصناف بلا صور. تُشغَّل من الإعدادات ← الميزات.'),
      h('div', { class: 'sh-list' }, ...drafts.map(line)), foot);
    paintFoot();
  }

  function line(d) {
    const tag = h('div', { class: 'sh-tag' });
    const box = h('input', { type: 'checkbox', 'aria-label': `أضف ${d.name}`, onchange: () => { d.keep = box.checked; paint(); paintFoot(); } });
    // سطران: الاسم الكامل يُقرأ ويُراجع بلا سحب داخل الخانة
    const name = h('textarea', { class: 'input', rows: 2, maxlength: 80, 'aria-label': 'اسم الصنف', oninput: () => {
      const was = have.has(nameKey(d.name)); d.name = name.value.replace(/\s+/g, ' '); const is = have.has(nameKey(d.name));
      if (was !== is) d.keep = !is; // غيّر اسم صنف موجود فصار جديدًا، أو العكس
      paint(); paintFoot();
    } });
    name.value = d.name; // خاصية لا سمة: textarea لا يقرأ value من السمات
    const price = input({ class: 'input sh-price', dir: 'ltr', inputmode: 'decimal', placeholder: 'اختياري', value: d.price, 'aria-label': `سعر ${d.name}`, oninput: () => { d.price = price.value; d.guess = false; paint(); } });
    const names = [...new Set([...cats.map((c) => c.name), ...(d.suggested ? [d.suggested] : [])])];
    const cat = h('select', { class: 'input', 'aria-label': `تصنيف ${d.name}`, onchange: () => { d.category = cat.value; } },
      h('option', { value: '' }, 'بلا تصنيف'),
      ...names.map((n) => h('option', { value: n, selected: n === d.category }, cats.some((c) => c.name === n) ? n : `جديد: ${n}`)));
    const nums = h('div', { class: 'sh-nums' },
      h('label', null, h('span', null, `السعر (${CURRENCIES[cur]?.symbol || cur})`), price),
      h('label', null, h('span', null, 'التصنيف'), cat));
    const card = h('div', { class: 'sh-item' },
      d.photo ? h('img', { src: url(d.photo.thumb), alt: '', width: 84, height: 84 }) : h('span', { class: 'sh-none' }, icon('box', 28)),
      h('div', { class: 'sh-main' }, name, tag),
      h('label', { class: 'sh-check' }, box), nums);
    function paint() {
      const known = have.has(nameKey(d.name));
      const bad = !!d.price.trim() && !(parseMoney(d.price, cur) >= 0);
      box.checked = d.keep; box.disabled = known;
      card.classList.toggle('off', !d.keep);
      price.classList.toggle('bad', bad); price.classList.toggle('sh-guess', d.guess);
      const text = known ? 'موجود عندك بهذا الاسم' : !d.keep ? '' : bad ? 'السعر غير صحيح' : d.guess ? 'السعر من الرف، تأكد منه' : d.photo?.small ? 'الصورة صغيرة، تقدر تبدّلها لاحقًا من بطاقة الصنف' : '';
      tag.textContent = text; tag.hidden = !text; nums.hidden = !d.keep;
    }
    paint();
    return card;
  }

  function paintFoot(progress = '') {
    const n = chosen().length;
    fill(foot,
      button(progress || (n ? `أضف ${n === 2 ? 'صنفين' : itemsText(n)}` : 'اختر صنفًا واحدًا على الأقل'), { block: true, size: 'lg', icon: 'check', onclick: save }),
      progress ? null : h('p', { class: 'muted small' }, 'السعر اختياري: ما تتركه فارغًا تسألك عنه شاشة البيع أول مرة تبيعه، ثم تحفظه.'));
  }

  async function save() {
    if (busy) return;
    const refuse = (msg) => { feedback.error(); toast(msg, { kind: 'error' }); };
    const list = new Map();
    for (const d of chosen()) {
      const key = nameKey(d.name);
      if (!key) return refuse('صنف بلا اسم: اكتب اسمه أو أزل علامته');
      if (list.has(key)) return refuse(`«${d.name.trim()}» مكتوب مرتين`);
      const price = d.price.trim() ? parseMoney(d.price, cur) : 0;
      if (price === null || price < 0) return refuse(`سعر «${d.name.trim()}» غير صحيح`);
      list.set(key, { key, name: d.name.trim(), unit: 'piece', category: d.category, price, photo: d.photo });
    }
    if (!list.size) return refuse('اختر صنفًا أولًا');
    busy = true;
    paintFoot('أضيف الأصناف…');
    let r;
    try { r = await app.products.addStarter([...list.values()], { currency: cur }); }
    catch (e) { busy = false; paintFoot(); console.error(e); return refuse('لم تُضف الأصناف، حاول مرة أخرى'); }
    drafts = []; left = null; // صارت أصنافًا: لا تُعرض للإضافة مرة ثانية
    const images = [];
    let bare = 0;
    for (let i = 0; i < r.ids.length; i++) {
      const photo = list.get(r.keys[i]).photo;
      if (!photo) continue;
      try { images.push((await app.media.addProductImage(r.ids[i], photo)).id); } catch (e) { console.warn(e); bare++; }
    }
    feedback.ok();
    toast(`أُضيف ${itemsText(r.ids.length)}`, { kind: 'ok', ms: 7000, undo: async () => {
      const n = await app.products.removeStarter(r);
      for (const id of images) {
        const img = await app.db.product_images.get(id);
        if ((await app.db.products.get(img?.product_id))?.deleted) await app.media.removeProductImage(id);
      }
      toast(`أُزيل ${itemsText(n)}`);
      if (!gone) navigate('/products', { replace: true });
    } });
    if (!gone) paintDone(r.ids.length, bare);
    return undefined;
  }

  // ---------- 3: انتهى هذا الرف ----------
  function paintDone(n, bare) {
    fill(body, h('div', { class: 'sh-start' },
      h('div', { class: 'sh-icon' }, icon('check', 34)),
      h('h2', null, `أُضيف ${itemsText(n)}`),
      h('p', { class: 'muted' }, bare ? `${itemsText(bare)} بلا صورة: لم تُحفظ صورته. أضفها من بطاقة الصنف.` : 'هل عندك رف آخر؟ صوّره الآن.')),
    button('صوّر رفًا آخر', { block: true, size: 'lg', icon: 'camera', onclick: () => renderAgain() }),
    button('عرض الأصناف', { kind: 'outline', block: true, onclick: () => navigate('/products', { replace: true }) }));
  }
  const renderAgain = () => { stopPage(); fill(el); return renderShelf(el).then((f) => { stopPage = f; }); };

  if (left) { drafts = left; left = null; paintReview(); } else paintStart();
  let stopPage = () => { gone = true; if (!busy && drafts.length) left = drafts; urls.forEach((u) => URL.revokeObjectURL(u)); };
  return () => stopPage();
}
