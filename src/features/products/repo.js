// بيانات الأصناف على الجهاز: قراءة، بحث بالباركود، حفظ (مع حركة المخزون وسجل الأسعار والعبوات) — في معاملة واحدة.
// مستقلة عن الواجهة فتُختبر وحدها (tests/products.test.mjs).
import { signedQty, avgFields, costFields, fineCost, knownFine, revalueMovements } from '../../domain/stock.js';
import { normalizeBarcode, internalBarcode, isInternalBarcode, isAcceptableBarcode, isShareableBarcode, validateProduct, validatePack, extraCodes, splitCodes } from '../../domain/product.js';
import { normalizeScaleCode, parseScaleBarcode, scaleQuantity } from '../../domain/scale.js';
import { mainPack } from '../../domain/units.js';
import { linkPlan } from '../../domain/link.js';
import { sameValue } from '../../domain/merge.js';
import { isModel, isVariant, foldFamilies, sortVariants, cleanValues, modelProblem, newVariants, droppedVariants, variantProduct, followModel, splitStock } from '../../domain/variants.js';
import { markExisting } from '../../domain/starter.js';
import { uuid } from '../../core/ids.js';

const BULK_KEY = 'products:bulk', BULK_KEEP = 5, BULK_CHUNK = 100; // آخر الحذوفات الجماعية على هذا الجهاز

export function createProductRepo({ db, store, getContext }) {
  async function stockMap() {
    const rows = await db.stock.toArray();
    return new Map(rows.map((s) => [s.product_id, s]));
  }

  const fail = (errors) => Object.assign(new Error(Object.values(errors)[0]), { errors });

  /** يتحقق من حقول الصنف وباركوداته قبل الكتابة. يرجع { data, warnings } أو يرمي خطأ فيه errors. */
  async function prepare(input, { packs, was }) {
    const data = { ...input, barcode: input.barcode ? normalizeBarcode(input.barcode) : null, name: String(input.name || '').trim() };
    if ('scale_code' in input) data.scale_code = input.scale_code ? normalizeScaleCode(input.scale_code) : null;
    data.cost_milli = costFields(fineCost(data.cost_price, data.cost_milli)).cost_milli;
    const current = was && data.id ? await db.products.get(data.id) : null;
    if (current) {
      const same = (k) => sameValue(data[k], was[k]);
      const costSame = same('cost_price') && same('cost_milli'); // التكلفة وكسرها معًا
      for (const k of Object.keys(data)) if (k in current && (k === 'cost_price' || k === 'cost_milli' ? costSame : same(k))) data[k] = current[k];
    }
    if ('extra_codes' in data || data.barcode) Object.assign(data, splitCodes(data.barcode, data.extra_codes));
    const v = validateProduct(data);
    if (input.scale_code && !data.scale_code) { v.ok = false; v.errors.scale_code = 'رقم الميزان أرقام فقط (حتى 6)'; }
    if (!v.ok) throw Object.assign(new Error('invalid'), { errors: v.errors });
    if (data.scale_code) {
      const dup = await repo.findByScaleCode(data.scale_code);
      if (dup && dup.id !== data.id) throw Object.assign(new Error('duplicate'), { errors: { scale_code: `رقم الميزان مسجّل لـ «${dup.name}»` } });
    }
    if (data.barcode) {
      const dup = await repo.findByCode(data.barcode);
      if (dup && dup.product.id !== data.id) throw Object.assign(new Error('duplicate'), { errors: { barcode: `هذا الباركود مسجّل لـ «${dup.product.name}»` } });
    }
    for (const c of data.extra_codes || []) {
      const dup = await repo.findByCode(c);
      if (dup && dup.product.id !== data.id) throw Object.assign(new Error('duplicate'), { errors: { barcode: `الباركود ${c} مسجّل لـ «${dup.product.name}»` } });
    }
    // باركود واحد لا يكون للقطعة وللعبوة معًا (ولا لعبوتين): الماسح لن يعرف أيهما يبيع
    const packCodes = (packs || (data.id ? (await db.product_units.where('product_id').equals(data.id).toArray()).filter((u) => !u.deleted) : []))
      .map((pk) => normalizeBarcode(pk.barcode)).filter(Boolean);
    if ([data.barcode, ...(data.extra_codes || [])].some((c) => c && packCodes.includes(c)) || new Set(packCodes).size !== packCodes.length) {
      throw Object.assign(new Error('duplicate'), { errors: { packs: 'باركود القطعة وباركود العبوة لا يكونان نفس الرقم' } });
    }
    for (const pk of packs || []) {
      const err = validatePack(pk);
      if (err) throw Object.assign(new Error('invalid pack'), { errors: { packs: err } });
      if (pk.barcode) {
        const dup = await repo.findByCode(pk.barcode);
        if (dup && dup.product.id !== data.id) throw Object.assign(new Error('duplicate'), { errors: { packs: `باركود العبوة مسجّل لـ «${dup.product.name}»` } });
      }
    }
    return { data, warnings: v.warnings };
  }

  /** يكتب الصنف وما يتبعه (سجل السعر، حركة الكمية، إعادة تقييم التكلفة، العبوات) داخل معاملة مفتوحة. */
  async function writeRow(w, data, before, { qty = null, packs = null, was = null }) {
    const isNew = !before;
    const p = await w.put('products', data);
    const fine = fineCost(p.cost_price, p.cost_milli);
    const costs = costFields(fine);
    // سجل الأسعار
    if (!isNew && (before.sell_price !== p.sell_price || before.cost_price !== p.cost_price)) {
      await w.append('price_history', {
        product_id: p.id, old_sell: before.sell_price, new_sell: p.sell_price,
        old_cost: before.cost_price, new_cost: p.cost_price, reason: 'manual',
      });
    }
    // المخزون: حركة لا رقم
    if (qty !== null && Number.isSafeInteger(qty)) {
      if (isNew) {
        // كمية سالبة (بِيع منه قبل تسجيله) تبقى سالبة: تسوية لا رصيد افتتاحي
        if (qty > 0) await w.append('movements', { product_id: p.id, type: 'opening', qty: signedQty('opening', qty), ...costs, note: 'رصيد افتتاحي' });
        else if (qty < 0) await w.append('movements', { product_id: p.id, type: 'adjustment', qty, unit_cost: null, note: 'رصيد افتتاحي' });
      } else {
        const s = await db.stock.get(p.id);
        const diff = qty - (s?.qty ?? 0);
        if (diff !== 0) await w.append('movements', { product_id: p.id, type: 'adjustment', qty: diff, ...costs, note: 'تعديل من بطاقة الصنف' });
      }
    }
    // التكلفة عُدّلت يدويًا والبضاعة موجودة: نعيد تقييم المخزون بها (خروج ثم دخول بنفس الكمية)،
    // فيصير متوسط التكلفة = ما كتبه صاحب المحل، ويُحسب ربح البيع القادم به.
    if (!isNew && fine > 0 && fineCost(before.cost_price, before.cost_milli) !== fine) {
      for (const m of revalueMovements(await db.stock.get(p.id), fine)) await w.append('movements', { product_id: p.id, ...m });
    }
    // العبوات
    if (packs) {
      const existing = await db.product_units.where('product_id').equals(p.id).toArray();
      const keep = new Set();
      const opened = new Map((was?.units || []).map((u) => [u.id, u]));
      const samePack = (a, b) => ['factor', 'barcode', 'sell_price', 'wholesale_price'].every((k) => sameValue(a[k] || null, b[k] || null)) && a.name.trim() === b.name.trim();
      for (const pk of packs) {
        if (opened.has(pk.id) && samePack(pk, opened.get(pk.id))) { keep.add(pk.id); continue; }
        const u = await w.put('product_units', {
          id: pk.id, product_id: p.id, name: pk.name.trim(), factor: pk.factor,
          barcode: pk.barcode ? normalizeBarcode(pk.barcode) : null, sell_price: pk.sell_price ?? null, wholesale_price: pk.wholesale_price ?? null, deleted: false,
        });
        keep.add(u.id);
      }
      for (const u of existing) if (!u.deleted && !keep.has(u.id) && (!was || opened.has(u.id))) await w.remove('product_units', u.id);
    }
    // الكتالوج المشترك: باركود حقيقي + اسم فقط (يُرفع لاحقًا مع المزامنة)
    if (p.barcode && isShareableBarcode(p.barcode) && (isNew || before.name !== p.name || before.barcode !== p.barcode)) {
      const q = (await db.meta.get('catalogQueue'))?.value || [];
      q.push({ barcode: p.barcode, name: p.name });
      await db.meta.put({ key: 'catalogQueue', value: q.slice(-500) });
    }
    return p;
  }

  /** تغيير الموديل يصل إلى مقاساته: الاسم والتصنيف دائمًا، والسعر لمن كان بسعر الموديل. */
  async function passDown(w, before, after, kids) {
    for (const k of kids) {
      const ch = k.deleted ? null : followModel(k, before, after);
      if (ch) await writeRow(w, { ...k, ...ch }, k, {});
    }
  }

  async function modelBlocked(p) {
    if (!p || p.deleted) return 'الصنف غير موجود';
    if (isVariant(p)) return 'هذا مقاس من موديل — أضف المقاسات من بطاقة موديله';
    if (p.scale_code) return 'لهذا الصنف رقم في الميزان — المقاسات لما يُباع بلا ميزان';
    if ((await db.product_units.where('product_id').equals(p.id).toArray()).some((u) => !u.deleted)) return 'لهذا الصنف كرتونة أو عبوة — احذفها من بطاقته أولًا';
    if ((await db.wh_stock.where('product_id').equals(p.id).toArray()).some((s) => s.qty > 0)) return 'منه بضاعة في المخزن — انقلها إلى المحل أولًا، ثم وزّعها على المقاسات';
    if (p.track_serial && (await db.serial_entries.where('product_id').equals(p.id).count())) return 'لهذا الصنف أرقام أجهزة مسجّلة — أنشئ موديلًا جديدًا بدل تحويله';
    if ((await db.movements.where('product_id').equals(p.id).toArray()).some((m) => m.expiry_date)) return 'لهذا الصنف تواريخ صلاحية بالدفعات — أنشئ موديلًا جديدًا بدل تحويله';
    return null;
  }

  const kidsOf = (id) => db.products.where('parent_id').equals(id).toArray();
  /** موديل حُذف مع مقاساته: التراجع يعيد ما حُذف معه لا ما حُذف قبله. */
  const removedWith = new Map();

  const repo = {
    /**
     * الأصناف التي تُباع بكمياتها. الموديل (domain/variants.js) ليس منها: مقاساته وألوانه أصناف بأسمائها.
     * families: الموديل سطر واحد وتحته kids بمجموع كمياتها. models: القائمة نفسها ومعها سطور الموديلات.
     */
    async list({ families = false, models = false } = {}) {
      const [products, stock, units] = await Promise.all([db.products.toArray(), stockMap(), db.product_units.toArray()]);
      // العبوة الرئيسية لكل صنف (الكرتونة): للعرض «1 كرتونة و22 قطعة» وللبيع والشراء بالكرتونة
      const byProduct = new Map();
      for (const u of units) { if (!u.deleted) byProduct.set(u.product_id, [...(byProduct.get(u.product_id) || []), u]); }
      const all = products
        .filter((p) => !p.deleted && (families || models || !isModel(p)))
        .map((p) => ({ ...p, qty: stock.get(p.id)?.qty ?? 0, ...avgFields(stock.get(p.id), p), pack: mainPack(byProduct.get(p.id)) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      return families ? foldFamilies(all) : all;
    },

    async get(id) {
      const p = await db.products.get(id);
      if (!p || p.deleted) return null;
      const [units, images, s] = await Promise.all([
        db.product_units.where('product_id').equals(id).toArray(),
        db.product_images.where('product_id').equals(id).toArray(),
        db.stock.get(id),
      ]);
      const parent = p.parent_id ? await db.products.get(p.parent_id) : null;
      return {
        ...p,
        ...(isModel(p) ? { kids: await repo.variants(id) } : {}),
        ...(parent && !parent.deleted ? { parent } : {}),
        qty: s?.qty ?? 0,
        ...avgFields(s, p),
        units: units.filter((u) => !u.deleted),
        images: images.filter((i) => !i.deleted).sort((a, b) => a.position - b.position),
      };
    },

    /** مقاسات موديل وألوانه بكمياتها، بترتيب قوائمه. */
    async variants(modelId) {
      const model = await db.products.get(modelId);
      const kids = (await kidsOf(modelId)).filter((k) => !k.deleted);
      const stock = await db.stock.bulkGet(kids.map((k) => k.id));
      return sortVariants(model, kids.map((k, i) => ({ ...k, qty: stock[i]?.qty ?? 0, ...avgFields(stock[i], k) })));
    },

    /** يجد الصنف (أو عبوته) بالباركود. يرجع {product, pack} أو null. الموديل يرجع نفسه: الشاشة تسأل أي مقاس. */
    async findByCode(raw) {
      const code = normalizeBarcode(raw);
      if (!code) return null;
      const p = (await db.products.where('barcode').equals(code).toArray()).find((x) => !x.deleted);
      if (p) return { product: p, pack: null };
      const other = (await db.products.where('extra_codes').equals(code).toArray()).find((x) => !x.deleted);
      if (other) return { product: other, pack: null };
      const u = (await db.product_units.where('barcode').equals(code).toArray()).find((x) => !x.deleted);
      if (u) {
        const prod = await db.products.get(u.product_id);
        if (prod && !prod.deleted) return { product: prod, pack: u };
      }
      return null;
    },

    /** الصنف برقمه في الميزان (PLU). */
    async findByScaleCode(raw) {
      const code = normalizeScaleCode(raw);
      if (!code) return null;
      return (await db.products.where('scale_code').equals(code).toArray()).find((x) => !x.deleted) || null;
    },

    /**
     * ما يقرؤه الماسح: باركود الصنف أو العبوة أولًا، ثم ملصق الميزان (إن شُغّل في الإعدادات).
     * يرجع { product, pack, qty?, discount?, scale? } أو null. scale = ما قُرئ من الملصق إن لم يُعرف صنفه.
     */
    async resolveScan(raw, scaleCfg) {
      const hit = await repo.findByCode(raw);
      if (hit) return hit;
      const parsed = parseScaleBarcode(normalizeBarcode(raw), scaleCfg);
      if (!parsed) return null;
      const product = await repo.findByScaleCode(parsed.code);
      if (!product) return { product: null, pack: null, scale: parsed };
      const q = scaleQuantity(product, parsed);
      if (!q) return { product, pack: null, scale: parsed, invalid: true };
      return { product, pack: null, qty: q.qty, discount: q.discount, scale: parsed };
    },

    /** باركود داخلي جديد لصنف بلا باركود (فريد لهذا الجهاز). */
    async nextInternalBarcode() {
      const ctx = getContext();
      for (;;) {
        const row = await db.meta.get('internalSeq');
        const seq = (row?.value || 0) + 1;
        await db.meta.put({ key: 'internalSeq', value: seq });
        const code = internalBarcode(ctx.prefix || 'A', seq);
        if (!(await repo.findByCode(code))) return code;
      }
    },

    /**
     * يحفظ صنفًا جديدًا أو معدّلًا.
     * input: حقول الصنف (id للتعديل). options:
     *   qty      — الكمية الموجودة الآن بالألف (null = لا تغيير). للجديد = رصيد افتتاحي، للتعديل = تسوية بالفرق
     *   packs    — قائمة العبوات كاملة (null = لا تغيير)
     *   was      — الصنف كما فُتحت بطاقته (repo.get): ما لم يغيّره فيها لا يُكتب، فلا يرجع سعر أو عبوة تغيّرا بعد فتحها
     * يرجع {product} أو يرمي خطأ فيه errors.
     */
    async save(input, opts = {}) {
      const { packs = null, was = null } = opts;
      const { data, warnings } = await prepare(input, { packs, was });
      const before = data.id ? await db.products.get(data.id) : null;
      const product = await store.write(async (w) => {
        const p = await writeRow(w, data, before, opts);
        if (isModel(before)) await passDown(w, before, p, await kidsOf(p.id));
        return p;
      });
      return { product, isNew: !before, warnings, deviceId: getContext().deviceId };
    },

    /**
     * تكلفة اليوم وسعره لعدة أصناف في معاملة واحدة: [{ id, cost?, sell? }] للوحدة الأساسية. الموجود يُعاد تقييمه بالتكلفة الجديدة،
     * ولو كانت كما في البطاقة والمتوسط غيرها. يرجع ما لم تكن له تكلفة من قبل: [{ id, name, cost, currency }].
     */
    async setToday(list) {
      const first = [];
      await store.write(async (w) => {
        for (const x of list) {
          const p = await db.products.get(x.id);
          if (!p || p.deleted) continue;
          const next = { ...p, ...(x.cost > 0 ? { cost_price: x.cost, cost_milli: null } : {}), ...(x.sell > 0 ? { sell_price: x.sell } : {}) };
          await w.put('products', next);
          if (p.sell_price !== next.sell_price || p.cost_price !== next.cost_price) {
            await w.append('price_history', { product_id: p.id, old_sell: p.sell_price, new_sell: next.sell_price, old_cost: p.cost_price, new_cost: next.cost_price, reason: 'manual' });
          }
          if (!(x.cost > 0)) continue;
          if (!(fineCost(p.cost_price, p.cost_milli) > 0)) first.push({ id: p.id, name: p.name, cost: x.cost, currency: p.currency });
          for (const m of revalueMovements(await db.stock.get(p.id), fineCost(x.cost))) await w.append('movements', { product_id: p.id, ...m });
        }
      });
      return first;
    },
    /** هل بيع من الصنف شيء بلا تكلفة؟ */
    async soldBare(id) { return !!(await db.invoice_lines.where('product_id').equals(id).filter((l) => !l.unit_cost).first()); },

    /**
     * يحفظ موديلًا بمقاساته وألوانه في معاملة واحدة (domain/variants.js). input: حقول الموديل (id للتعديل، أو صنف موجود يصير موديلًا).
     *   sizes, colors  القوائم كاملة، بترتيبها
     *   qty            { variantKey: كمية } للمقاسات الجديدة: رصيدها الافتتاحي (أو نصيبها من مخزون الصنف الذي صار موديلًا)
     *   codes          true = باركود داخلي لكل مقاس جديد بلا باركود
     * ما أُزيل من القوائم يُحذف مقاسه إن كانت كميته صفرًا، وإلا رُفض الحفظ.
     * يرجع { product, isNew, added, removed, lost (كمية لم تُوزَّع) }.
     */
    async saveModel(input, { sizes = [], colors = [], qty = {}, codes = false, was = null } = {}) {
      const lists = { sizes: cleanValues(sizes), colors: cleanValues(colors) };
      const wrong = modelProblem(lists);
      if (wrong) throw fail({ variants: wrong });
      const old = input.id ? await db.products.get(input.id) : null;
      const converting = !!old && !isModel(old);
      const stock = old ? await db.stock.get(old.id) : null;
      if (converting) { const why = await modelBlocked(old); if (why) throw fail({ variants: why }); }
      const { data, warnings } = await prepare(input, { packs: null, was });
      const kids = old ? await kidsOf(old.id) : [];
      const gone = droppedVariants({ ...lists, kids });
      const left = await db.stock.bulkGet(gone.map((k) => k.id));
      const full = gone.find((k, i) => (left[i]?.qty || 0) !== 0);
      if (full) throw fail({ variants: `«${full.name}» فيه كمية — صفّرها أو بِعها قبل حذف مقاسه أو لونه` });
      const inWh = new Set((await db.wh_stock.toArray()).filter((s) => s.qty > 0).map((s) => s.product_id));
      const stored = gone.find((k) => inWh.has(k.id));
      if (stored) throw fail({ variants: `«${stored.name}» منه في المخزن — انقله قبل حذف مقاسه أو لونه` });
      const fresh = newVariants({ ...lists, before: old && !converting ? old.variant : null, kids, qty });
      const made = new Map();
      if (codes) for (const f of fresh) if (!f.old?.barcode) made.set(f.key, await repo.nextInternalBarcode());
      const { variant, expiry_date, ...own } = data;
      const product = await store.write(async (w) => {
        const p = await writeRow(w, { ...own, parent_id: null, variant: lists, scale_code: null, ...(converting || !old ? { expiry_date: null } : { expiry_date: old.expiry_date }) }, old, {});
        for (const k of gone) await w.remove('products', k.id);
        await passDown(w, converting ? null : old, p, kids.filter((k) => !gone.includes(k)));
        const rows = [];
        for (const f of fresh) {
          const base = { ...variantProduct(p, f.v), expiry_date: expiry_date || null };
          const code = f.old?.barcode && !(await repo.findByCode(f.old.barcode)) ? f.old.barcode : made.get(f.key) || null;
          const row = await writeRow(w, { ...base, ...(f.old ? { id: f.old.id, deleted: false } : {}), barcode: code, internal_code: !!code && isInternalBarcode(code) }, f.old, {});
          rows.push({ product_id: row.id, qty: f.qty });
        }
        const split = splitStock({ productId: p.id, stock: converting ? stock : null, fine: knownFine(converting ? stock : null, p), rows });
        for (const m of split.movements) await w.append('movements', m);
        return { p, lost: split.lost };
      });
      return { product: product.p, isNew: !old, added: fresh.length, removed: gone.length, lost: product.lost, warnings };
    },
    /** سبب يمنع تحويل صنف موجود إلى موديل، أو null. */
    async modelBlocked(id) { return modelBlocked(await db.products.get(id)); },

    /**
     * أصناف جاهزة اختارها صاحب المحل (domain/starter.js) — كلها في معاملة واحدة. ما عنده صنف بنفس اسمه لا يُضاف.
     * items: [{ key, name, unit, category, quick, price? }] (price بأصغر وحدة، وبلا سعر = 0 تسأل عنه شاشة البيع).
     * يرجع { ids, keys (مفتاح كل صنف في ids بترتيبها), categories, skipped } — لِـ removeStarter إن تراجع.
     */
    async addStarter(items, { currency = 'ILS' } = {}) {
      return store.write(async (w) => {
        const fresh = markExisting(items, await db.products.toArray()).filter((it) => !it.have);
        const all = (await db.categories.toArray()).filter((c) => !c.deleted);
        const cats = new Map(all.map((c) => [c.name, c.id]));
        const categories = [], ids = [];
        let sort = all.length;
        for (const it of fresh) {
          if (it.category && !cats.has(it.category)) {
            const c = await w.put('categories', { name: it.category, sort: sort++ });
            cats.set(it.category, c.id); categories.push(c.id);
          }
          const price = Number.isSafeInteger(it.price) && it.price > 0 ? it.price : 0;
          const p = await w.put('products', { name: it.name, unit: it.unit, sell_price: price, cost_price: 0, currency, category_id: cats.get(it.category) || null, is_quick: !!it.quick });
          ids.push(p.id);
        }
        return { ids, keys: fresh.map((it) => it.key), categories, skipped: items.length - fresh.length };
      });
    },
    /** تراجع عن إضافة جاهزة: يُحذف ما لم يُبَع ولم يُشترَ منه شيء، والتصنيف الذي بقي فارغًا. */
    async removeStarter({ ids, categories }) {
      return store.write(async (w) => {
        let removed = 0;
        for (const id of ids) {
          const p = await db.products.get(id);
          if (!p || p.deleted || await db.movements.where('product_id').equals(id).count()) continue;
          await w.remove('products', id);
          removed++;
        }
        const used = new Set((await db.products.toArray()).filter((p) => !p.deleted).map((p) => p.category_id));
        for (const id of categories) if (!used.has(id)) await w.remove('categories', id);
        return removed;
      });
    },

    /**
     * يربط الحبة بالكرتونة في صنف واحد (domain/link.js). args: { cartonId, pieceId?, pieceBarcode?, count, piecePrice? }
     * في معاملة واحدة: الصنف بسعر الحبة وباركودها، الكرتونة عبوته، المخزون بالحبات، والمكرر يُدمج ويُحذف.
     */
    async linkPiece({ cartonId, pieceId = null, pieceBarcode = null, count, piecePrice = null }) {
      const carton = await db.products.get(cartonId);
      const piece = pieceId ? await db.products.get(pieceId) : null;
      if (!carton || carton.deleted) throw new Error('الصنف غير موجود');
      const units = (await db.product_units.where('product_id').equals(cartonId).toArray()).filter((u) => !u.deleted);
      const cartonPack = mainPack(units);
      const code = pieceBarcode ? normalizeBarcode(pieceBarcode) : null;
      const st = async (id) => { const x = await db.stock.get(id); return { qty: x?.qty ?? 0, avgCost: x?.avgCost ?? 0, avgFine: x?.avgFine ?? null }; };
      const wh = (id) => db.wh_stock.where('product_id').equals(id).toArray();
      const plan = linkPlan({
        carton, cartonPack, cartonStock: await st(cartonId), piece, pieceStock: piece ? await st(piece.id) : undefined,
        cartonWarehouses: await wh(cartonId), pieceWarehouses: piece ? await wh(piece.id) : [],
        pieceBarcode: code, count, piecePrice, makeId: uuid,
      });
      for (const c of [plan.product.barcode, plan.pack.barcode].filter(Boolean)) {
        const dup = await repo.findByCode(c);
        if (dup && dup.product.id !== cartonId && dup.product.id !== pieceId) throw new Error(`الباركود ${c} مسجّل لـ «${dup.product.name}»`);
      }
      await store.write(async (w) => {
        if (piece) await w.put('products', { ...piece, barcode: null, extra_codes: null, deleted: true });
        // باركودات الحبة الأخرى تنتقل معها. وما كان للكرتونة وهي صنف لا يصير للحبة: يبيعها بسعر حبة
        const codes = splitCodes(plan.product.barcode, [...(plan.factor ? [] : extraCodes(carton)), ...extraCodes(piece)].filter((c) => c !== plan.pack.barcode));
        const p = await w.put('products', { ...plan.product, ...codes });
        if (carton.sell_price !== p.sell_price || carton.cost_price !== p.cost_price) {
          await w.append('price_history', { product_id: p.id, old_sell: carton.sell_price, new_sell: p.sell_price, old_cost: carton.cost_price, new_cost: p.cost_price, reason: 'link' });
        }
        await w.put('product_units', plan.pack);
        for (const m of plan.movements) await w.append('movements', m);
        // به تُعرف الفواتير الأقدم من الربط: إرجاعها وإلغاؤها بالحبات لا بعدد الكراتين (core/links.js)
        if (plan.factor || piece) {
          await w.append('audit_log', { user_id: w.ctx.userId ?? null, action: 'link_piece', entity: 'product', entity_id: cartonId, data: { factor: plan.factor, piece: piece ? piece.id : null } });
        }
      });
      return plan;
    },

    /** «كرتونة لصنف موجود»: يضيف عبوة بباركودها لصنف يُباع بالحبة. */
    async addPack(productId, { barcode, count, sellPrice = null, name = 'كرتونة' }) {
      const prod = await repo.get(productId);
      if (!prod) throw new Error('الصنف غير موجود');
      if (prod.barcode && normalizeBarcode(barcode) === prod.barcode) throw new Error('هذا باركود الحبة نفسها، لا الكرتونة');
      const packs = [...prod.units.filter((u) => u.barcode !== normalizeBarcode(barcode)), { id: uuid(), name, factor: count, barcode: normalizeBarcode(barcode), sell_price: sellPrice }];
      const { units, images, qty, avg_cost, avg_fine, ...rest } = prod;
      return repo.save(rest, { packs });
    },

    /** حذف موديل يحذف مقاساته معه، والتراجع يعيدها. */
    async remove(id) {
      const kids = (await kidsOf(id)).filter((k) => !k.deleted);
      if (!kids.length) return store.remove('products', id);
      return store.write(async (w) => {
        for (const k of kids) await w.remove('products', k.id);
        removedWith.set(id, kids.map((k) => k.id));
        return w.remove('products', id);
      });
    },
    async restore(id) {
      const kids = removedWith.get(id) || [];
      return store.write(async (w) => {
        for (const k of kids) await w.patch('products', k, { deleted: false });
        return w.patch('products', id, { deleted: false });
      });
    },

    /** ما عليه حركة غير رصيده الافتتاحي (بيع، شراء، جرد…): Set. */
    async usedIds() {
      const out = new Set();
      await db.movements.each((m) => { if (m.type !== 'opening') out.add(m.product_id); });
      return out;
    },
    /**
     * حذف جماعي (features/products/bulk.js) على دفعات. الموديل بمقاساته. صنف لا حركة عليه إلا رصيده الافتتاحي (نقل Excel)
     * يخرج رصيده معه، فلا تبقى في المخزون قيمة بضاعة بلا صنف. ما حُذف يُحفظ على الجهاز (meta) ليُرجَع. يرجع { removed }.
     */
    async removeMany(ids, { onProgress = null } = {}) {
      const all = await db.products.toArray(), byId = new Map(all.map((p) => [p.id, p]));
      const kids = new Map();
      for (const p of all) if (p.parent_id && !p.deleted) kids.set(p.parent_id, [...(kids.get(p.parent_id) || []), p.id]);
      const tops = [...new Set(ids)].filter((id) => byId.get(id) && !byId.get(id).deleted);
      const plan = [...new Set(tops.flatMap((id) => [...(kids.get(id) || []), id]))];
      if (!plan.length) return { removed: 0 };
      const used = await repo.usedIds();
      const key = `bulk:${uuid()}`;
      // تُكتب قبل الحذف: توقف التطبيق في المنتصف لا يضيّع ما حُذف
      const log = { key, at: Date.now(), count: tops.length, ids: plan, stock: {} };
      const stock = await stockMap();
      for (const id of plan) { const s = stock.get(id); if (s && s.qty && !used.has(id)) log.stock[id] = { qty: s.qty, ...costFields(knownFine(s, byId.get(id))) }; }
      await db.meta.put({ key: BULK_KEY, value: [log, ...((await db.meta.get(BULK_KEY))?.value || [])].slice(0, BULK_KEEP) });
      for (let i = 0; i < plan.length; i += BULK_CHUNK) {
        await store.write(async (w) => {
          for (const id of plan.slice(i, i + BULK_CHUNK)) {
            const p = await db.products.get(id);
            if (!p || p.deleted) continue;
            const s = log.stock[id];
            if (s) await w.append('movements', { product_id: id, type: 'opening', ...s, qty: -s.qty, note: 'حذف أصناف' });
            await w.remove('products', id);
          }
        });
        if (onProgress) onProgress(Math.min(plan.length, i + BULK_CHUNK), plan.length);
      }
      return { removed: tops.length };
    },
    /** آخر حذف جماعي يمكن إرجاعه: { at, count } أو null. */
    async lastBulk() {
      const v = ((await db.meta.get(BULK_KEY))?.value || [])[0];
      return v ? { at: v.at, count: v.count } : null;
    },
    /** يعيد آخر حذف جماعي بكمياته. صنف صار باركوده لصنف آخر (نُقل الملف من جديد) لا يرجع. يرجع { restored, kept }. */
    async restoreBulk({ onProgress = null } = {}) {
      const logs = (await db.meta.get(BULK_KEY))?.value || [], log = logs[0];
      if (!log) return { restored: 0, kept: 0 };
      const [products, units] = await Promise.all([db.products.toArray(), db.product_units.toArray()]);
      const live = new Set(products.filter((p) => !p.deleted).map((p) => p.id)), codes = new Set();
      for (const p of products) if (!p.deleted) for (const c of [p.barcode, ...extraCodes(p)]) if (c) codes.add(c);
      for (const u of units) if (!u.deleted && u.barcode && live.has(u.product_id)) codes.add(u.barcode);
      const mine = new Map();
      for (const u of units) if (!u.deleted && u.barcode) mine.set(u.product_id, [...(mine.get(u.product_id) || []), u.barcode]);
      let restored = 0, kept = 0;
      for (let i = 0; i < log.ids.length; i += BULK_CHUNK) {
        await store.write(async (w) => {
          for (const id of log.ids.slice(i, i + BULK_CHUNK)) {
            const p = await db.products.get(id);
            if (!p || !p.deleted) continue;
            if ([p.barcode, ...extraCodes(p), ...(mine.get(id) || [])].some((c) => c && codes.has(c))) { kept++; continue; }
            await w.patch('products', id, { deleted: false });
            const s = log.stock[id];
            if (s) await w.append('movements', { product_id: id, type: 'opening', ...s, note: 'إرجاع أصناف محذوفة' });
            if (!p.parent_id) restored++;
          }
        });
        if (onProgress) onProgress(Math.min(log.ids.length, i + BULK_CHUNK), log.ids.length);
      }
      await db.meta.put({ key: BULK_KEY, value: logs.slice(1) });
      return { restored, kept };
    },
    /**
     * «باركود آخر لنفس الصنف»: يُضاف إلى باركوداته (وصنف بلا باركود يصير باركوده الأول). يرجع الصنف بعد الحفظ.
     */
    async addCode(id, raw) {
      const p = await db.products.get(id);
      const code = normalizeBarcode(raw);
      if (!p || p.deleted) throw new Error('الصنف غير موجود');
      if (!code) throw new Error('الباركود غير صحيح');
      return (await repo.save({ ...p, ...splitCodes(p.barcode, [...extraCodes(p), code]) })).product;
    },
    /** «هذا الباركود لمقاس من موديل»: يُكتب على المقاس. لا يستبدل باركودًا حقيقيًا. */
    async setCode(id, raw) {
      const p = await db.products.get(id);
      const code = normalizeBarcode(raw);
      if (!p || p.deleted) throw new Error('الصنف غير موجود');
      if (p.barcode && p.barcode !== code && !isInternalBarcode(p.barcode)) throw new Error(`«${p.name}» له باركود آخر: ${p.barcode}`);
      return (await repo.save({ ...p, barcode: code, internal_code: isInternalBarcode(code) })).product;
    },

    // ---------- التصنيفات ----------
    async categories() {
      return (await db.categories.orderBy('sort').toArray()).filter((c) => !c.deleted);
    },
    async addCategory(name) {
      const n = String(name || '').trim();
      if (!n) throw Object.assign(new Error('invalid'), { errors: { name: 'اكتب اسم التصنيف' } });
      const all = await repo.categories();
      const same = all.find((c) => c.name === n);
      if (same) return same;
      return store.put('categories', { name: n, sort: all.length });
    },
    renameCategory(id, name) {
      return store.patch('categories', id, { name: String(name).trim() });
    },
    removeCategory(id) {
      return store.remove('categories', id);
    },
  };
  return repo;
}
