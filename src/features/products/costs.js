// حفظ تكلفة اليوم وسعره من أي شاشة (أسعار اليوم، سطر السلة، بطاقة الصنف): ما بيع من قبل يبقى بتكلفته.
import { app } from '../../core/app.js';
import { withItemCost } from '../../domain/costing.js';
import { localDay } from '../../domain/offers.js';

/** أول تكلفة تُعرف لأصناف بيعت بلا تكلفة: تُثبَّت لما بيع، فلا يغيّره سعر الغد. first: [{ id, name, cost }] بعملة المحل. */
export async function pinFirstCosts(first) {
  let itemCosts = null;
  for (const x of first) {
    const settings = { itemCosts: itemCosts || app.shop.settings?.itemCosts || {} };
    if (settings.itemCosts[`p:${x.id}`] || !(await app.products.soldBare(x.id))) continue;
    itemCosts = withItemCost(settings, { product_id: x.id, name: x.name }, { c: x.cost });
  }
  if (itemCosts) await app.updateShopSettings({ itemCosts });
}

/** changes: من dailyChanges() في domain/today.js. */
export async function savePrices({ products = [], hand = [] }) {
  const base = app.shop?.base_currency || 'ILS';
  if (products.length) {
    const first = await app.products.setToday(products);
    await pinFirstCosts(first.filter((x) => (x.currency || base) === base));
  }
  let itemCosts = null;
  for (const x of hand) itemCosts = withItemCost({ itemCosts: itemCosts || app.shop.settings?.itemCosts || {} }, { product_id: null, name: x.name }, { c: x.cost }, localDay());
  if (itemCosts) await app.updateShopSettings({ itemCosts });
}
