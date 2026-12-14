-- جوال الزبون وعنوانه على فاتورة البيع (اختياريان): فاتورة التوصيل يأخذها المندوب بدل ورقة ثانية.
-- يُكتبان على الفاتورة نفسها ولا يغيّران بطاقة الزبون. لمن شغّل 0001 قبل إضافة العمودين. آمن لإعادة التشغيل.
alter table public.cashier_invoices add column if not exists contact_phone text;
alter table public.cashier_invoices add column if not exists contact_address text;
