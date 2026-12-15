-- سعر الجملة: سعر ثانٍ للصنف (للوحدة الأساسية) ولعبوته (للكرتونة كاملة)، يُباع به لزبائن الجملة.
-- null = لا سعر جملة له، فيُباع بسعر المفرق حتى في فاتورة الجملة. لمن شغّل 0001 قبل إضافة العمودين. آمن لإعادة التشغيل.
alter table public.cashier_products add column if not exists wholesale_price bigint;
alter table public.cashier_product_units add column if not exists wholesale_price bigint;
