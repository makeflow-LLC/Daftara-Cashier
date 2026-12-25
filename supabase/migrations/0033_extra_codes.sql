-- أكثر من باركود للصنف الواحد: قائمة أرقام غير باركوده الأول (["7290…", "6281…"]) أو null. آمن لإعادة التشغيل.
alter table public.cashier_products add column if not exists extra_codes jsonb;
