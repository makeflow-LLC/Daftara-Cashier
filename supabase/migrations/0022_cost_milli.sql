-- التكلفة بأجزاء الأغورة: علبة 144 حبة بخمسة شواكل = 3.472 أغورة للحبة، تُحفظ 3472 (ألف جزء من الأغورة) بجانب التكلفة الصحيحة.
-- null = لا كسر في التكلفة (أو كتبها جهاز بإصدار أقدم). بلا هذه الأعمدة يعمل التطبيق، ويبقى الكسر على الجهاز الذي كتبه وحده.
-- آمن لإعادة التشغيل.
alter table public.cashier_products add column if not exists cost_milli bigint;
alter table public.cashier_invoice_lines add column if not exists cost_milli bigint;
alter table public.cashier_inventory_movements add column if not exists cost_milli bigint;
