-- اختبارات المخطط: العزل بين المحلات، آخر تعديل يفوز، الإضافة فقط، الأجهزة، الكتالوج، التخزين.
\set ON_ERROR_STOP 1
\set A '''aaaaaaaa-0000-0000-0000-000000000001'''
\set B '''bbbbbbbb-0000-0000-0000-000000000002'''
\set S1 '''11111111-1111-1111-1111-111111111111'''
\set S2 '''22222222-2222-2222-2222-222222222222'''

create or replace function pg_temp.expect_error(q text, label text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'EXPECTED ERROR but succeeded: %', label;
exception when others then
  if sqlerrm like 'EXPECTED ERROR%' then raise; end if;
  raise notice 'ok (blocked): % — %', label, sqlerrm;
end $$;

create or replace function pg_temp.check(ok boolean, label text) returns text language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'CHECK FAILED: %', label; end if;
  return 'ok: ' || label;
end $$;

set role authenticated;

-- ===== المستخدم A ينشئ المحل S1 ويكتب فيه
select set_config('request.jwt.claim.sub', :A, false);
select public.cashier_create_shop(:S1, 'بقالة أبو أحمد', 'grocery');
select public.cashier_create_shop(:S1, 'بقالة أبو أحمد', 'grocery');  -- مكرر: لا يفشل
do $$ begin assert (select count(*) from cashier_licenses) = 1, 'license row'; end $$;
do $$ begin assert (select plan from cashier_licenses) = 'trial', 'trial'; end $$;

-- رفع المحل نفسه بعد الإنشاء (updated_at أحدث من epoch)
insert into cashier_shops (id, shop_id, name, shop_type, updated_at)
values (:S1, :S1, 'بقالة أبو أحمد', 'grocery', '2026-01-01T10:00:00Z')
on conflict (id) do update set name = excluded.name, updated_at = excluded.updated_at;
do $$ begin assert (select updated_at from cashier_shops) = '2026-01-01T10:00:00Z', 'shop pushed'; end $$;

insert into cashier_products (id, shop_id, name, sell_price, updated_at)
values ('00000000-0000-0000-0000-0000000000a1', :S1, 'سكر', 500, '2026-01-01T10:00:00Z')
on conflict (id) do update set name = excluded.name, sell_price = excluded.sell_price, updated_at = excluded.updated_at;

-- آخر تعديل يفوز: تعديل أقدم يُتجاهل
insert into cashier_products (id, shop_id, name, sell_price, updated_at)
values ('00000000-0000-0000-0000-0000000000a1', :S1, 'سكر قديم', 400, '2026-01-01T09:00:00Z')
on conflict (id) do update set name = excluded.name, sell_price = excluded.sell_price, updated_at = excluded.updated_at;
do $$ begin assert (select sell_price from cashier_products) = 500, 'older edit ignored'; end $$;
select server_seq as seq1 from cashier_products \gset
-- تعديل أحدث يُطبَّق ويرفع server_seq
insert into cashier_products (id, shop_id, name, sell_price, updated_at)
values ('00000000-0000-0000-0000-0000000000a1', :S1, 'سكر', 550, '2026-01-02T09:00:00Z')
on conflict (id) do update set name = excluded.name, sell_price = excluded.sell_price, updated_at = excluded.updated_at;
do $$ begin assert (select sell_price from cashier_products) = 550, 'newer edit applied'; end $$;
select server_seq as seq2 from cashier_products \gset
select pg_temp.check(:seq2 > :seq1, 'server_seq increases');
-- نفس السجل تمامًا: لا يتغيّر server_seq
insert into cashier_products (id, shop_id, name, sell_price, updated_at)
values ('00000000-0000-0000-0000-0000000000a1', :S1, 'سكر', 550, '2026-01-02T09:00:00Z')
on conflict (id) do update set name = excluded.name, sell_price = excluded.sell_price, updated_at = excluded.updated_at;
select pg_temp.check((select server_seq from cashier_products) = :seq2, 'no-op keeps seq');

select pg_temp.check((select (heads->>'cashier_products')::bigint from cashier_shop_heads) = :seq2, 'shop heads track products');

-- إضافة فقط: الحركة مرتين = مرة واحدة، ولا تعديل
insert into cashier_inventory_movements (id, shop_id, product_id, type, qty, unit_cost)
values ('00000000-0000-0000-0000-0000000000b1', :S1, '00000000-0000-0000-0000-0000000000a1', 'purchase', 10000, 300)
on conflict (id) do nothing;
insert into cashier_inventory_movements (id, shop_id, product_id, type, qty, unit_cost)
values ('00000000-0000-0000-0000-0000000000b1', :S1, '00000000-0000-0000-0000-0000000000a1', 'purchase', 99999, 300)
on conflict (id) do nothing;
do $$ begin assert (select sum(qty) from cashier_inventory_movements) = 10000, 'append idempotent'; end $$;
select pg_temp.expect_error($q$update cashier_inventory_movements set qty = 1$q$, 'update append-only');
select pg_temp.expect_error($q$delete from cashier_products$q$, 'hard delete');
select pg_temp.expect_error($q$insert into cashier_inventory_movements (id, shop_id, product_id, type, qty) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', gen_random_uuid(), 'gift', 1)$q$, 'bad movement type');

-- أرقام الأجهزة (0026): إضافة فقط؛ وبيعان للرقم نفسه من جهازين يُقبلان (التطبيق يكشف التعارض)
insert into cashier_serial_entries (id, shop_id, product_id, serial, type, invoice_id) values
  ('00000000-0000-0000-0000-0000000005e1', :S1, '00000000-0000-0000-0000-0000000000a1', '490154203237518', 'sale', gen_random_uuid()),
  ('00000000-0000-0000-0000-0000000005e2', :S1, '00000000-0000-0000-0000-0000000000a1', '490154203237518', 'sale', gen_random_uuid());
select pg_temp.check((select count(*) from cashier_serial_entries) = 2, 'the same phone sold on two tills: both rows kept');
select pg_temp.check((select (heads->>'cashier_serial_entries')::bigint from cashier_shop_heads) > 0, 'shop heads track serials');
select pg_temp.expect_error($q$update cashier_serial_entries set serial = 'CHANGED'$q$, 'update serials');
select pg_temp.expect_error($q$insert into cashier_serial_entries (id, shop_id, product_id, serial, type) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', gen_random_uuid(), '490154203237518', 'gift')$q$, 'bad serial entry type');
select set_config('request.jwt.claim.sub', :B, false);
select pg_temp.check((select count(*) from cashier_serial_entries) = 0, 'serials of another shop are hidden');
select pg_temp.expect_error($q$insert into cashier_serial_entries (id, shop_id, product_id, serial, type) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', gen_random_uuid(), '490154203237518', 'sale')$q$, 'serials into another shop');
select set_config('request.jwt.claim.sub', :A, false);

-- أسعار الزبائن الخاصة (0028): آخر تعديل يفوز، ومحل آخر لا يراها ولا يكتب فيها
insert into cashier_customer_prices (id, shop_id, customer_id, product_id, price, updated_at)
values ('00000000-0000-0000-0000-0000000006c1', :S1, gen_random_uuid(), '00000000-0000-0000-0000-0000000000a1', 2400, '2026-02-01T00:00:00Z');
update cashier_customer_prices set price = 2300, updated_at = '2026-02-02T00:00:00Z';
update cashier_customer_prices set price = 9900, updated_at = '2026-01-01T00:00:00Z';
select pg_temp.check((select price from cashier_customer_prices) = 2300, 'customer price: the latest edit wins');
select pg_temp.check((select (heads->>'cashier_customer_prices')::bigint from cashier_shop_heads) > 0, 'shop heads track customer prices');
select pg_temp.expect_error($q$delete from cashier_customer_prices$q$, 'hard delete of a customer price');
-- طلبية تاجر (0029): آخر تعديل يغلب، لا حذف نهائي، ولا يراها محل آخر
insert into cashier_supplier_orders (id, shop_id, number, seq, supplier_id, items, updated_at)
values ('a5a5a5a5-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'A-B0001', 1, gen_random_uuid(), '[{"product_id": null, "name": "أرز", "factor": 1000, "qty": 5000}]', '2026-02-01T00:00:00Z');
update cashier_supplier_orders set status = 'closed', updated_at = '2026-02-02T00:00:00Z';
update cashier_supplier_orders set status = 'open', updated_at = '2026-01-01T00:00:00Z';
select pg_temp.check((select status from cashier_supplier_orders) = 'closed', 'supplier order: the latest edit wins');
select pg_temp.check((select (heads->>'cashier_supplier_orders')::bigint from cashier_shop_heads) > 0, 'shop heads track supplier orders');
select pg_temp.expect_error($q$delete from cashier_supplier_orders$q$, 'hard delete of a supplier order');
select pg_temp.expect_error($q$update cashier_supplier_orders set status = 'lost', updated_at = '2026-03-01T00:00:00Z'$q$, 'an unknown supplier order status');
select set_config('request.jwt.claim.sub', :B, false);
select pg_temp.check((select count(*) from cashier_customer_prices) = 0, 'customer prices of another shop are hidden');
select pg_temp.check((select count(*) from cashier_supplier_orders) = 0, 'supplier orders of another shop are hidden');
select pg_temp.expect_error($q$insert into cashier_supplier_orders (id, shop_id, number, seq, supplier_id) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'A-B0002', 2, gen_random_uuid())$q$, 'a supplier order in another shop');
select pg_temp.expect_error($q$insert into cashier_customer_prices (id, shop_id, customer_id, product_id, price) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', gen_random_uuid(), gen_random_uuid(), 1)$q$, 'customer price into another shop');
select set_config('request.jwt.claim.sub', :A, false);

-- المحادثة والتعميمات (0007): إضافة فقط، ونوع معروف، ونص لا يتجاوز 2000 حرف
insert into cashier_messages (id, shop_id, kind, from_id, from_name, body)
values ('00000000-0000-0000-0000-0000000000e1', :S1, 'announce', 'owner', 'أبو أحمد', 'الدوام من 9')
on conflict (id) do nothing;
insert into cashier_messages (id, shop_id, kind, from_id, from_name, to_id, body)
values ('00000000-0000-0000-0000-0000000000e2', :S1, 'chat', 'owner', 'أبو أحمد', 'm1', 'رسالة خاصة')
on conflict (id) do nothing;
insert into cashier_messages (id, shop_id, kind, from_id, body)
values ('00000000-0000-0000-0000-0000000000e1', :S1, 'announce', 'owner', 'نص آخر')
on conflict (id) do nothing;
do $$ begin assert (select body from cashier_messages where kind = 'announce') = 'الدوام من 9', 'message append idempotent'; end $$;
do $$ begin assert (select heads ? 'cashier_messages' from cashier_shop_heads where shop_id = '11111111-1111-1111-1111-111111111111'), 'messages head tracked for pull'; end $$;
select pg_temp.expect_error($q$update cashier_messages set body = 'عُدّلت'$q$, 'message is append-only');
select pg_temp.expect_error($q$delete from cashier_messages$q$, 'message hard delete');
select pg_temp.expect_error($q$insert into cashier_messages (id, shop_id, kind, body) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'spam', 'x')$q$, 'bad message kind');
select pg_temp.expect_error($q$insert into cashier_messages (id, shop_id, body) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', repeat('x', 2001))$q$, 'message too long');
-- المصاريف: راتب موظف بشهره، وسند القبض برقمه
insert into cashier_expenses (id, shop_id, category, amount, employee_id, period, updated_at)
values ('00000000-0000-0000-0000-0000000000f1', :S1, 'salary', 200000, '00000000-0000-0000-0000-0000000000f9', '2026-11', '2026-01-01T10:00:00Z')
on conflict (id) do update set amount = excluded.amount, updated_at = excluded.updated_at;
insert into cashier_payments (id, shop_id, direction, method_kind, amount, number)
values ('00000000-0000-0000-0000-0000000000f2', :S1, 'in', 'cash', 4000, 'A-V0001') on conflict (id) do nothing;
do $$ begin assert (select period from cashier_expenses) = '2026-11' and (select number from cashier_payments) = 'A-V0001', 'salary period and receipt number stored'; end $$;

-- السندات والشيكات (0010): آخر تعديل يفوز، أنواع وحالات معروفة، ولا حذف فعلي
insert into cashier_vouchers (id, shop_id, number, seq, type, amount, account, contra, updated_at)
values ('00000000-0000-0000-0000-0000000000c1', :S1, 'A-S0001', 1, 'payment', 50000, 'drawer', 'owner', '2026-01-01T10:00:00Z')
on conflict (id) do update set status = excluded.status, updated_at = excluded.updated_at;
insert into cashier_vouchers (id, shop_id, number, seq, type, amount, account, contra, status, updated_at)
values ('00000000-0000-0000-0000-0000000000c1', :S1, 'A-S0001', 1, 'payment', 50000, 'drawer', 'owner', 'void', '2026-01-02T10:00:00Z')
on conflict (id) do update set status = excluded.status, updated_at = excluded.updated_at;
insert into cashier_vouchers (id, shop_id, number, seq, type, amount, account, contra, status, updated_at)
values ('00000000-0000-0000-0000-0000000000c1', :S1, 'A-S0001', 1, 'payment', 50000, 'drawer', 'owner', 'final', '2025-12-31T10:00:00Z')
on conflict (id) do update set status = excluded.status, updated_at = excluded.updated_at;
do $$ begin assert (select status from cashier_vouchers) = 'void', 'voucher void wins over an older edit'; end $$;
insert into cashier_cheques (id, shop_id, direction, number, bank, amount, due_date, party_type, party_name, updated_at)
values ('00000000-0000-0000-0000-0000000000c2', :S1, 'in', '100245', 'بنك فلسطين', 120000, '2026-12-15', 'customer', 'أبو خالد', '2026-01-01T10:00:00Z')
on conflict (id) do update set status = excluded.status, updated_at = excluded.updated_at;
update cashier_cheques set status = 'cleared', status_at = now(), account = 'drawer', updated_at = '2026-01-03T10:00:00Z';
do $$ begin assert (select status from cashier_cheques) = 'cleared', 'cheque status changes'; end $$;
do $$ begin assert (select heads ? 'cashier_vouchers' and heads ? 'cashier_cheques' from cashier_shop_heads where shop_id = '11111111-1111-1111-1111-111111111111'), 'voucher and cheque heads tracked for pull'; end $$;
-- الضريبة ومركز التكلفة (0011)
insert into cashier_invoices (id, shop_id, number, seq, type, total, tax, updated_at)
values ('00000000-0000-0000-0000-0000000000c3', :S1, 'A-0001', 1, 'sale', 11600, 1600, '2026-01-01T10:00:00Z') on conflict (id) do nothing;
update cashier_expenses set cost_center = '00000000-0000-0000-0000-0000000000c9', updated_at = '2026-01-04T10:00:00Z';
update cashier_vouchers set cost_center = '00000000-0000-0000-0000-0000000000c9', updated_at = '2026-01-04T10:00:00Z';
do $$ begin assert (select tax from cashier_invoices where number = 'A-0001') = 1600 and (select cost_center from cashier_expenses) is not null and (select cost_center from cashier_vouchers) is not null, 'invoice tax and cost centres stored'; end $$;
-- دفتر الطلبيات (0014) والجوال والعنوان على الفاتورة (0013)
insert into cashier_orders (id, shop_id, number, seq, customer_name, phone, title, due_date, total, deposits, updated_at)
values ('00000000-0000-0000-0000-0000000000d1', :S1, 'A-D0001', 1, 'أم علي', '0599123456', 'كروت شخصية', '2026-12-20', 10000, '[{"voucher_id":"00000000-0000-0000-0000-0000000000c1","amount":3000,"dir":"in"}]', '2026-01-01T10:00:00Z');
update cashier_orders set status = 'ready', status_at = now(), updated_at = '2026-01-02T10:00:00Z';
update cashier_invoices set contact_phone = '0599123456', contact_address = 'الرمال', notes = '{"memo":"قبل المغرب","lines":{"0":"بلا سكر"}}', updated_at = '2026-01-05T10:00:00Z' where number = 'A-0001';
do $$ begin assert (select status = 'ready' and delivery = 'pickup' and jsonb_array_length(deposits) = 1 from cashier_orders), 'order stored and its status changes'; end $$;
do $$ begin assert (select heads ? 'cashier_orders' from cashier_shop_heads where shop_id = '11111111-1111-1111-1111-111111111111'), 'order head tracked for pull'; end $$;
do $$ begin assert (select contact_address from cashier_invoices where number = 'A-0001') = 'الرمال', 'invoice contact stored'; end $$;
do $$ begin assert (select notes->>'memo' = 'قبل المغرب' and notes->'lines'->>'0' = 'بلا سكر' from cashier_invoices where number = 'A-0001'), 'invoice notes stored'; end $$;
select pg_temp.expect_error($q$delete from cashier_orders$q$, 'order hard delete');
select pg_temp.expect_error($q$insert into cashier_orders (id, shop_id, number, seq, status) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'A-D2', 2, 'lost')$q$, 'bad order status');
select pg_temp.expect_error($q$insert into cashier_orders (id, shop_id, number, seq, total) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'A-D3', 3, -5)$q$, 'order total cannot be negative');
select pg_temp.expect_error($q$delete from cashier_vouchers$q$, 'voucher hard delete');
select pg_temp.expect_error($q$delete from cashier_cheques$q$, 'cheque hard delete');
select pg_temp.expect_error($q$insert into cashier_vouchers (id, shop_id, number, seq, type, amount) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'A-X1', 1, 'gift', 1)$q$, 'bad voucher type');
select pg_temp.expect_error($q$insert into cashier_cheques (id, shop_id, direction, amount, due_date) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'in', 0, '2026-12-01')$q$, 'cheque amount must be positive');
select pg_temp.expect_error($q$insert into cashier_cheques (id, shop_id, direction, amount, due_date, status) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'in', 5, '2026-12-01', 'lost')$q$, 'bad cheque status');

-- الأجهزة: A للجهاز الأول، B للثاني، ونفس الجهاز يحتفظ بحرفه
do $$ begin
  assert public.cashier_register_device('11111111-1111-1111-1111-111111111111', 'dddddddd-0000-0000-0000-000000000001', 'جوال 1', 'A') = 'A', 'first device A';
  assert public.cashier_register_device('11111111-1111-1111-1111-111111111111', 'dddddddd-0000-0000-0000-000000000002', 'جوال 2', 'A') = 'B', 'second device B';
  assert public.cashier_register_device('11111111-1111-1111-1111-111111111111', 'dddddddd-0000-0000-0000-000000000001', null, null) = 'A', 'same device keeps A';
end $$;

-- الكتالوج المشترك
select public.cashier_catalog_contribute('[{"barcode":"7290000000017","name":"سكر  السلطان"},{"barcode":"x","name":"bad"}]');
select public.cashier_catalog_contribute('[{"barcode":"7290000000017","name":"سكر السلطان"}]');
do $$ begin assert (select name from public.cashier_catalog_lookup(array['7290000000017'])) = 'سكر السلطان', 'catalog lookup'; end $$;
select pg_temp.expect_error($q$select * from cashier_barcode_catalog$q$, 'catalog table not directly readable');

-- التخزين في مجلد المحل فقط
insert into storage.objects (bucket_id, name) values ('cashier-media', '11111111-1111-1111-1111-111111111111/products/x.webp');

-- ===== المستخدم B: محل آخر، لا يرى ولا يكتب في S1
select set_config('request.jwt.claim.sub', :B, false);
select public.cashier_create_shop(:S2, 'ملابس', 'clothing');
do $$ begin assert (select count(*) from cashier_products) = 0, 'B sees no S1 products'; end $$;
do $$ begin assert (select count(*) from cashier_shops) = 1, 'B sees only own shop'; end $$;
do $$ begin assert (select count(*) from cashier_inventory_movements) = 0, 'B sees no S1 movements'; end $$;
do $$ begin assert (select count(*) from cashier_messages) = 0 and (select count(*) from cashier_expenses) = 0, 'B sees no S1 messages or expenses'; end $$;
select pg_temp.expect_error($q$insert into cashier_messages (id, shop_id, kind, body) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'chat', 'hack')$q$, 'B writes a message into S1');
do $$ begin assert (select count(*) from cashier_vouchers) = 0 and (select count(*) from cashier_cheques) = 0, 'B sees no S1 vouchers or cheques'; end $$;
select pg_temp.expect_error($q$insert into cashier_cheques (id, shop_id, direction, amount, due_date) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'out', 5, '2026-12-01')$q$, 'B writes a cheque into S1');
do $$ begin assert (select count(*) from storage.objects) = 0, 'B sees no S1 images'; end $$;
do $$ begin assert (select count(*) from cashier_shop_heads where shop_id = '11111111-1111-1111-1111-111111111111') = 0, 'B sees no S1 heads'; end $$;
select pg_temp.expect_error($q$insert into cashier_products (id, shop_id, name) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'hack')$q$, 'B writes into S1');
select pg_temp.expect_error($q$insert into cashier_products (id, shop_id, name, updated_at) values ('00000000-0000-0000-0000-0000000000a1', '22222222-2222-2222-2222-222222222222', 'steal', '2030-01-01') on conflict (id) do update set shop_id = excluded.shop_id, name = excluded.name, updated_at = excluded.updated_at$q$, 'B overwrites S1 row by id');
select pg_temp.expect_error($q$select public.cashier_create_shop('11111111-1111-1111-1111-111111111111', 'x', 'other')$q$, 'B claims S1');
select pg_temp.expect_error($q$select public.cashier_register_device('11111111-1111-1111-1111-111111111111', gen_random_uuid(), 'x')$q$, 'B registers device in S1');
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('cashier-media', '11111111-1111-1111-1111-111111111111/products/y.webp')$q$, 'B uploads into S1 folder');
select pg_temp.expect_error($q$insert into cashier_shops (id, shop_id, name) values ('33333333-3333-3333-3333-333333333333', '33333333-3333-3333-3333-333333333333', 'direct')$q$, 'shop without RPC');
select pg_temp.expect_error($q$update cashier_licenses set plan = 'lifetime'$q$, 'member edits license');
do $$ begin assert (select name from public.cashier_catalog_lookup(array['7290000000017'])) = 'سكر السلطان', 'catalog shared across shops'; end $$;

-- ===== الترخيص: الخادم هو الحَكَم
reset role;
-- مفتاح اختبار بدل مفتاح MakeFlow (المفتاح الخاص الحقيقي ليس هنا)
create or replace function public.cashier_license_pubkey() returns bytea
language sql immutable as $$ select decode('6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=', 'base64') $$;
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false);
select pg_temp.check((public.cashier_license_checkin(:S1, 'DEV-AAAA-0001')->>'plan') = 'trial', 'checkin returns trial');
select pg_temp.check(public.cashier_license_ok(:S1), 'trial is valid');
-- انتهت التجربة: القراءة تبقى، والكتابة تُرفض
reset role;
update cashier_licenses set trial_ends_at = now() - interval '1 day' where shop_id = :S1;
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false);
select pg_temp.check((select count(*) from cashier_products) = 1, 'expired shop still reads its data');
select pg_temp.expect_error($q$insert into cashier_products (id, shop_id, name) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'بعد الانتهاء')$q$, 'expired shop cannot insert');
select pg_temp.expect_error($q$insert into cashier_inventory_movements (id, shop_id, product_id, type, qty) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', gen_random_uuid(), 'sale', -1000)$q$, 'expired shop cannot append');
select pg_temp.expect_error($q$insert into cashier_messages (id, shop_id, kind, body) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'chat', 'بعد الانتهاء')$q$, 'expired shop cannot send messages');
select pg_temp.expect_error($q$insert into cashier_vouchers (id, shop_id, number, seq, type, amount) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'A-S0002', 2, 'payment', 5)$q$, 'expired shop cannot write vouchers');
select pg_temp.expect_error($q$update cashier_cheques set status = 'bounced', updated_at = now() where true$q$, 'expired shop cannot update cheques');
select pg_temp.expect_error($q$update cashier_products set name = 'x', updated_at = now() where true$q$, 'expired shop cannot update');
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('cashier-media', '11111111-1111-1111-1111-111111111111/products/z.webp')$q$, 'expired shop cannot upload');
-- كود مزوَّر يُرفض، والكود الموقَّع يفتح المحل
select pg_temp.expect_error($q$select public.cashier_license_redeem('11111111-1111-1111-1111-111111111111', 'DCS-QUJDREUtRkdISkt8MjE5OTEyMzF8eQ.y1YxGU1U2XP3c-CDNQ2_wpAh5gioa20ZyDwWV4UZXCgffhjJw3_PqTRzso43jfbTuTColQ8gDRfej2RoxwzgBQ')$q$, 'forged code (date changed)');
select pg_temp.expect_error($q$select public.cashier_license_redeem('11111111-1111-1111-1111-111111111111', 'hello')$q$, 'garbage code');
select pg_temp.check((public.cashier_license_redeem(:S1, 'DCS-QUJDREUtRkdISkt8MjA5OTEyMzF8eQ.y1YxGU1U2XP3c-CDNQ2_wpAh5gioa20ZyDwWV4UZXCgffhjJw3_PqTRzso43jfbTuTColQ8gDRfej2RoxwzgBQ')->>'plan') = 'yearly', 'signed code activates');
insert into cashier_products (id, shop_id, name, updated_at) values ('00000000-0000-0000-0000-0000000000a9', :S1, 'بعد التفعيل', now());
select pg_temp.check((select count(*) from cashier_products) = 2, 'activated shop writes again');
-- إيقاف من الإدارة يغلب أي اشتراك
reset role;
update cashier_licenses set is_active = false where shop_id = :S1;
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false);
select pg_temp.expect_error($q$insert into cashier_products (id, shop_id, name) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'موقوف')$q$, 'blocked shop cannot write');
reset role;
update cashier_licenses set is_active = true where shop_id = :S1;
-- جهاز جرّب قبل 40 يومًا: محل جديد عليه لا يأخذ تجربة جديدة
update cashier_device_trials set first_seen = now() - interval '40 days' where device_key = 'DEV-AAAA-0001';
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false);
select public.cashier_create_shop('44444444-4444-4444-4444-444444444444', 'محل ثانٍ', 'other');
select pg_temp.check(public.cashier_license_ok('44444444-4444-4444-4444-444444444444'), 'new shop starts with a trial');
select public.cashier_license_checkin('44444444-4444-4444-4444-444444444444', 'DEV-AAAA-0001');
select pg_temp.check(not public.cashier_license_ok('44444444-4444-4444-4444-444444444444'), 'reinstall on the same device does not renew the trial');
select pg_temp.expect_error($q$select public.cashier_license_checkin('22222222-2222-2222-2222-222222222222', 'DEV-AAAA-0001')$q$, 'checkin for another shop');
select pg_temp.expect_error($q$select * from cashier_device_trials$q$, 'device trials not readable');

-- ===== الدخول برقم الهاتف وكلمة سر
reset role;
update cashier_licenses set is_active = true where shop_id = :S1;
set role authenticated;
select set_config('request.jwt.claim.sub', :B, false);
select pg_temp.expect_error($q$select public.cashier_account_set('11111111-1111-1111-1111-111111111111', '970599000111', 'secret123')$q$, 'only the owner protects the shop');
select set_config('request.jwt.claim.sub', :A, false);
select pg_temp.expect_error($q$select public.cashier_account_set('11111111-1111-1111-1111-111111111111', '970599000111', '123')$q$, 'short password');
select public.cashier_account_set(:S1, '970599000111', 'secret123');
select pg_temp.check((public.cashier_account_get(:S1)->>'phone') = '970599000111', 'phone saved');
select pg_temp.expect_error($q$select public.cashier_account_set('44444444-4444-4444-4444-444444444444', '970599000111', 'other123')$q$, 'phone used by another shop');
reset role;
select pg_temp.check((select pass_hash from cashier_accounts where phone = '970599000111') like '$2a$%', 'password stored as bcrypt');
set role authenticated;
-- جهاز جديد (مستخدم مجهول جديد C)
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-000000000003', false);
select pg_temp.check((select count(*) from cashier_products) = 0, 'new device sees nothing before login');
select pg_temp.check((public.cashier_account_login('970599000111', 'wrong')->>'ok')::boolean = false, 'wrong password refused');
select pg_temp.check((public.cashier_account_login('970500000000', 'secret123')->>'reason') = 'bad', 'unknown phone refused');
select pg_temp.check((public.cashier_account_login('970599000111', 'secret123')->>'shop_id') = '11111111-1111-1111-1111-111111111111', 'right password logs in');
select pg_temp.check((select count(*) from cashier_products) >= 1, 'new device now reads the shop');
select pg_temp.check(public.cashier_is_member(:S1), 'new device is a member');
-- التخمين: 5 أخطاء ← قفل مؤقت حتى بكلمة السر الصحيحة
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000004', false);
select public.cashier_account_login('970599000111', 'guess' || g) from generate_series(1, 5) g;
select pg_temp.check((public.cashier_account_login('970599000111', 'secret123')->>'reason') = 'locked', 'locked after 5 wrong tries');
select pg_temp.check(not public.cashier_is_member(:S1), 'locked device is not a member');
-- نسيت كلمة السر: كود موقَّع (مفتاح الاختبار) على الرقم ورقم الطلب
reset role;
update cashier_accounts set pass_hash = 'fixed-test-hash' where phone = '970599000111';
set role authenticated;
select pg_temp.check(public.cashier_account_reset_request('970599000111') = '07E4-6405', 'request code');
select pg_temp.check((public.cashier_account_reset('970599000111', 'DCR-' || repeat('A', 86), 'newpass1')->>'ok')::boolean = false, 'forged reset code refused');
select pg_temp.check((public.cashier_account_reset('970599000111', 'DCR-XvXWHTknwsbvQEP60E2G3YcpXEsxwAIFcdzl6GUj5oBgcHhaQxWjiqLseyCZNwx4whHzV_pOVdcx3NpwZTyNAw', 'newpass1')->>'ok')::boolean, 'signed reset code accepted');
select pg_temp.check((public.cashier_account_reset('970599000111', 'DCR-XvXWHTknwsbvQEP60E2G3YcpXEsxwAIFcdzl6GUj5oBgcHhaQxWjiqLseyCZNwx4whHzV_pOVdcx3NpwZTyNAw', 'again99')->>'ok')::boolean = false, 'reset code works once');
select pg_temp.check((public.cashier_account_login('970599000111', 'newpass1')->>'ok')::boolean, 'new password works and unlocks');
reset role;
select pg_temp.expect_error($q$set role authenticated; select * from cashier_accounts$q$, 'accounts table not readable');
reset role;

-- ===== بلا تسجيل دخول (anon)
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.expect_error($q$select * from cashier_products$q$, 'anon reads products');
select pg_temp.expect_error($q$select public.cashier_catalog_lookup(array['7290000000017'])$q$, 'anon catalog');
reset role;
-- ===== كتالوج المحل العام (رابط واتساب)
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.check(public.cashier_shop_catalog(:S1) is null, 'catalog off by default: nothing public');
select pg_temp.check(public.cashier_shop_catalog('99999999-0000-0000-0000-000000000000') is null, 'unknown shop: nothing');
reset role;
update cashier_shops set settings = settings || '{"catalog": {"enabled": true, "message": "أهلًا"}}'::jsonb where id = :S1;
insert into cashier_products (id, shop_id, name, sell_price, cost_price) values
  ('00000000-0000-0000-0000-0000000000c1', :S1, 'زيت', 1800, 1500),
  ('00000000-0000-0000-0000-0000000000c2', :S1, 'بلا سعر', 0, 0)
on conflict (id) do nothing;
insert into cashier_products (id, shop_id, name, sell_price, deleted) values ('00000000-0000-0000-0000-0000000000c3', :S1, 'محذوف', 900, true) on conflict (id) do nothing;
insert into cashier_inventory_movements (id, shop_id, product_id, type, qty) values ('00000000-0000-0000-0000-0000000000d1', :S1, '00000000-0000-0000-0000-0000000000c1', 'opening', 5000)
on conflict (id) do nothing;
set role anon;
select pg_temp.check(public.cashier_shop_catalog(:S1)->>'name' = 'بقالة أبو أحمد', 'catalog on: shop name public');
select pg_temp.check(public.cashier_shop_catalog(:S1)->>'message' = 'أهلًا', 'welcome message');
select pg_temp.check((select bool_and(p ? 'price' and not (p ? 'cost_price') and not (p ? 'qty')) from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p), 'prices yes, cost and quantity never');
select pg_temp.check(not exists (select 1 from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' in ('بلا سعر', 'محذوف')), 'no deleted or unpriced items');
select pg_temp.check((select (p->>'available')::boolean from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' = 'زيت'), 'in stock flag');
select pg_temp.check(public.cashier_shop_catalog(:S2) is null, 'other shop (catalog off) stays private');
reset role;
update cashier_shops set settings = settings || '{"catalog": {"enabled": true, "hideOutOfStock": true}}'::jsonb where id = :S1;
set role anon;
select pg_temp.check(not exists (select 1 from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where not (p->>'available')::boolean), 'hide out of stock');
select pg_temp.check(exists (select 1 from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' = 'زيت'), 'in-stock item still shown');
reset role;
-- 0027: موديل بمقاساته — يظهر مرة واحدة، ومتوفر ما دام في أحدها كمية (ولو بِيع مقاس آخر بأكثر من الموجود)
insert into cashier_products (id, shop_id, name, sell_price, variant) values ('00000000-0000-0000-0000-0000000027a1', :S1, 'تيشيرت', 5000, '{"sizes": ["S", "M"], "colors": []}') on conflict (id) do nothing;
insert into cashier_products (id, shop_id, name, sell_price, parent_id, variant) values
  ('00000000-0000-0000-0000-0000000027a2', :S1, 'تيشيرت — S', 5000, '00000000-0000-0000-0000-0000000027a1', '{"size": "S"}'),
  ('00000000-0000-0000-0000-0000000027a3', :S1, 'تيشيرت — M', 5000, '00000000-0000-0000-0000-0000000027a1', '{"size": "M"}')
on conflict (id) do nothing;
set role anon;
select pg_temp.check(not exists (select 1 from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' like 'تيشيرت%'), 'model without stock: hidden with the rest');
reset role;
insert into cashier_inventory_movements (id, shop_id, product_id, type, qty) values
  ('00000000-0000-0000-0000-0000000027b2', :S1, '00000000-0000-0000-0000-0000000027a2', 'sale', -9000),
  ('00000000-0000-0000-0000-0000000027b3', :S1, '00000000-0000-0000-0000-0000000027a3', 'opening', 2000)
on conflict (id) do nothing;
set role anon;
select pg_temp.check((select array_agg(p->>'name') from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' like 'تيشيرت%') = array['تيشيرت'], 'catalog: the model once, available through its sizes');
reset role;

-- ===== 0009: وحدة الأوقية، وصورة الصنف في الكتالوج
insert into cashier_products (id, shop_id, name, sell_price, unit) values ('00000000-0000-0000-0000-0000000000c4', :S1, 'زعتر', 500, 'ounce') on conflict (id) do nothing;
select pg_temp.expect_error($q$insert into cashier_products (id, shop_id, name, unit) values (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'x', 'box')$q$, 'unknown unit');
-- 0035: دواء يُباع بالمل (لا يظهر في الكتالوج: محذوف بعد الفحص)
insert into cashier_products (id, shop_id, name, sell_price, unit, deleted) values ('00000000-0000-0000-0000-0000000035a1', :S1, 'دواء بالمل', 30, 'ml', true) on conflict (id) do nothing;
insert into cashier_inventory_movements (id, shop_id, product_id, type, qty) values ('00000000-0000-0000-0000-0000000000d2', :S1, '00000000-0000-0000-0000-0000000000c4', 'opening', 8000) on conflict (id) do nothing;
insert into cashier_product_images (id, shop_id, product_id, path, position) values
  ('00000000-0000-0000-0000-0000000000e1', :S1, '00000000-0000-0000-0000-0000000000c1', '11111111-1111-1111-1111-111111111111/products/00000000-0000-0000-0000-0000000000e1.webp', 1),
  ('00000000-0000-0000-0000-0000000000e2', :S1, '00000000-0000-0000-0000-0000000000c1', '11111111-1111-1111-1111-111111111111/products/00000000-0000-0000-0000-0000000000e2.webp', 0)
on conflict (id) do nothing;
insert into storage.objects (bucket_id, name) values
  ('cashier-media', '11111111-1111-1111-1111-111111111111/products/00000000-0000-0000-0000-0000000000e2_t.webp'),
  ('cashier-media', '11111111-1111-1111-1111-111111111111/logo.webp'),
  ('cashier-media', '11111111-1111-1111-1111-111111111111/purchases/inv.webp'),
  ('cashier-media', '22222222-2222-2222-2222-222222222222/products/other.webp');
set role anon;
select pg_temp.check((select p->>'unit' from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' = 'زعتر') = 'ounce', 'catalog: sold by the ounce');
select pg_temp.check((select p->>'image' from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' = 'زيت') like '%e2.webp', 'catalog: first image of the product');
select pg_temp.check((select p->'image' from jsonb_array_elements(public.cashier_shop_catalog(:S1)->'products') p where p->>'name' = 'زعتر') = 'null'::jsonb, 'catalog: image is optional');
select pg_temp.check((select count(*) from storage.objects) > 0 and (select bool_and(name like '11111111-1111-1111-1111-111111111111/products/%') from storage.objects),
  'anon reads product images of an open catalog only (no logo, no purchase photos, no other shop)');
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('cashier-media', '11111111-1111-1111-1111-111111111111/products/anon.webp')$q$, 'anon uploads');
reset role;
update cashier_shops set settings = jsonb_set(settings, '{catalog,enabled}', 'false') where id = :S1;
set role anon;
select pg_temp.check((select count(*) from storage.objects) = 0, 'catalog off: images private again');
reset role;
update cashier_shops set settings = jsonb_set(settings, '{catalog,enabled}', 'true') where id = :S1;

-- ===== لوحة الإدارة الموحّدة (0008): للمدير المذكور في makeflow_admins وحده
\set ADM '''dddddddd-0000-0000-0000-00000000000d'''
insert into makeflow_admins (user_id, note) values (:ADM, 'test');
update cashier_licenses set is_active = true, plan = 'trial', expires_at = null, trial_ends_at = now() + interval '10 days' where shop_id = :S1;
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false);
select pg_temp.check(not public.makeflow_is_admin(), 'a shop owner is not an admin');
select pg_temp.expect_error($q$select public.cashier_admin_data()$q$, 'owner reads all shops');
select pg_temp.expect_error($q$select public.cashier_admin_activate('11111111-1111-1111-1111-111111111111', 'yearly', 0, '')$q$, 'owner activates own shop');
select pg_temp.expect_error($q$select public.cashier_admin_set('11111111-1111-1111-1111-111111111111', '{"expires_at": "2099-01-01"}')$q$, 'owner extends own shop');
select pg_temp.expect_error($q$select public.cashier_admin_reset_password('970599000111', 'hacked123')$q$, 'owner resets a password');
select pg_temp.expect_error($q$select public.cashier_admin_payment_delete(1)$q$, 'owner deletes a payment');
select pg_temp.expect_error($q$select * from cashier_admin_payments$q$, 'payments not readable');
select pg_temp.expect_error($q$select * from makeflow_admins$q$, 'admins not readable');
select pg_temp.expect_error($q$select public.makeflow_need_admin()$q$, 'internal check not callable');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.check(public.makeflow_is_admin(), 'the listed account is an admin');
select pg_temp.check(jsonb_array_length(public.cashier_admin_data()->'shops') >= 2, 'admin sees every shop');
select pg_temp.check((select s->>'account_phone' from jsonb_array_elements(public.cashier_admin_data()->'shops') s where s->>'id' = '11111111-1111-1111-1111-111111111111') = '970599000111', 'with its account phone');
select pg_temp.check(public.cashier_admin_data()::text not like '%$2a$%', 'and never a password hash');
-- التفعيل أثناء التجربة يبدأ بعد نهايتها (لا تضيع أيام)، والتجديد يُضاف إلى ما تبقّى
select pg_temp.check(abs(extract(epoch from public.cashier_admin_activate(:S1, 'monthly', 30, 'نقدًا') - ((now() + interval '10 days') + interval '1 month'))) < 60, 'a month starts after the trial');
select pg_temp.check(public.cashier_admin_activate(:S1, 'yearly', 300, '') > now() + interval '1 year' + interval '1 month', 'renewing adds to what is left');
select pg_temp.expect_error($q$select public.cashier_admin_activate('11111111-1111-1111-1111-111111111111', 'lifetime', 0, '')$q$, 'unknown plan');
select pg_temp.expect_error($q$select public.cashier_admin_activate('99999999-9999-9999-9999-999999999999', 'monthly', 0, '')$q$, 'unknown shop');
select pg_temp.check(jsonb_array_length(public.cashier_admin_data()->'payments') = 2, 'both payments are recorded');
select pg_temp.check((select (s->>'paid')::numeric from jsonb_array_elements(public.cashier_admin_data()->'shops') s where s->>'id' = '11111111-1111-1111-1111-111111111111') = 330, 'and summed per shop');
select pg_temp.check(public.cashier_admin_set(:S1, '{"is_active": false}'), 'admin stops a shop');
reset role;
select pg_temp.check(not public.cashier_license_ok(:S1) and (select plan = 'yearly' and source = 'admin' and expires_at > now() from cashier_licenses where shop_id = :S1), 'stopped shop is refused, its dates are kept');
set role authenticated;
select pg_temp.check(public.cashier_admin_set(:S1, '{"is_active": true, "expires_at": "2000-01-01T00:00:00Z", "trial_ends_at": null}'), 'admin sets the dates by hand');
reset role;
select pg_temp.check(not public.cashier_license_ok(:S1) and (select trial_ends_at is null from cashier_licenses where shop_id = :S1), 'an expiry in the past ends the subscription');
set role authenticated;
select pg_temp.check(public.cashier_admin_set(:S1, '{"expires_at": null, "trial_ends_at": "2099-01-01T00:00:00Z"}'), 'admin extends the trial');
select pg_temp.check(public.cashier_license_ok(:S1), 'the shop works again');
select pg_temp.check(public.cashier_admin_payment_delete((select (p->>'id')::bigint from jsonb_array_elements(public.cashier_admin_data()->'payments') p limit 1)), 'a wrong payment is deleted');
select pg_temp.check(jsonb_array_length(public.cashier_admin_data()->'payments') = 1, 'only that one');
select pg_temp.expect_error($q$select public.cashier_admin_reset_password('970599000111', '123')$q$, 'short temporary password');
select pg_temp.check(public.cashier_admin_reset_password('970599000111', 'temp4567'), 'admin sets a temporary password');
select pg_temp.check(not public.cashier_admin_reset_password('970500000000', 'temp4567'), 'unknown phone changes nothing');
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-00000000000e', false);
select pg_temp.check((public.cashier_account_login('970599000111', 'temp4567')->>'ok')::boolean, 'the owner signs in with it');
-- كلمة سر من اللوحة لمحل بلا حساب (0012): يُنشأ حسابه، وجهاز صاحبه يجده وحده
select set_config('request.jwt.claim.sub', :B, false);
select pg_temp.check(public.cashier_account_get(:S2) is null, 'shop 2 has no account yet');
select pg_temp.expect_error($q$select public.cashier_admin_shop_password('22222222-2222-2222-2222-222222222222', '970599000222', 'mine1234')$q$, 'owner sets a password from the panel function');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.expect_error($q$select public.cashier_admin_shop_password('22222222-2222-2222-2222-222222222222', '970599000222', '123')$q$, 'panel: short password');
select pg_temp.expect_error($q$select public.cashier_admin_shop_password('22222222-2222-2222-2222-222222222222', '12', 'temp4567')$q$, 'panel: bad phone');
select pg_temp.expect_error($q$select public.cashier_admin_shop_password('22222222-2222-2222-2222-222222222222', null, 'temp4567')$q$, 'panel: no account and no phone');
select pg_temp.expect_error($q$select public.cashier_admin_shop_password('99999999-9999-9999-9999-999999999999', '970599000222', 'temp4567')$q$, 'panel: unknown shop');
select pg_temp.expect_error($q$select public.cashier_admin_shop_password('22222222-2222-2222-2222-222222222222', '970599000111', 'temp4567')$q$, 'panel: phone of another shop');
select pg_temp.check(public.cashier_admin_shop_password(:S2, '+970 599-000-222', 'new45678') = '{"phone": "970599000222", "created": true}'::jsonb, 'panel creates the account of a shop without one');
select pg_temp.check((select s->>'account_phone' from jsonb_array_elements(public.cashier_admin_data()->'shops') s where s->>'id' = '22222222-2222-2222-2222-222222222222') = '970599000222', 'the panel shows it');
select set_config('request.jwt.claim.sub', :B, false);
select pg_temp.check((public.cashier_account_get(:S2)->>'phone') = '970599000222', 'the owner''s device finds its account by itself');
select set_config('request.jwt.claim.sub', 'ffffffff-0000-0000-0000-00000000000f', false);
select pg_temp.check((public.cashier_account_login('970599000222', 'new45678')->>'shop_id') = '22222222-2222-2222-2222-222222222222', 'a new device signs in with it');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.check(public.cashier_admin_shop_password(:S2, '', 'again789') = '{"phone": "970599000222", "created": false}'::jsonb, 'no phone: the account keeps its own and gets the new password');
select pg_temp.check(public.cashier_admin_shop_password(:S2, '970599000333', 'moved789')->>'phone' = '970599000333', 'panel moves the account to another phone');
select set_config('request.jwt.claim.sub', 'ffffffff-0000-0000-0000-00000000001f', false);
select pg_temp.check((public.cashier_account_login('970599000222', 'moved789')->>'ok')::boolean = false, 'the old phone no longer signs in');
select pg_temp.check((public.cashier_account_login('970599000333', 'moved789')->>'ok')::boolean, 'the new phone does');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.check((select count(*) = 3 and bool_and(l->>'label' = 'ملابس') from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l where l->>'target' = '22222222-2222-2222-2222-222222222222'), 'each one is logged with the shop');
select pg_temp.check(public.makeflow_admin_audit(1000)::text not like '%new45678%' and public.makeflow_admin_audit(1000)::text not like '%moved789%', 'without the password');
reset role;

-- سجل العمليات: كل تغيير من اللوحة يُكتب باسم المدير
set role authenticated;
select set_config('request.jwt.claim.sub', :A, false);
select pg_temp.expect_error($q$select public.makeflow_admin_audit(100)$q$, 'owner reads the operations log');
select pg_temp.expect_error($q$select public.makeflow_audit('cashier', 'forged', '', '', '{}')$q$, 'owner writes a log line');
select pg_temp.expect_error($q$select * from makeflow_admin_log$q$, 'log table not readable');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.expect_error($q$select public.makeflow_audit('cashier', 'forged', '', '', '{}')$q$, 'even an admin cannot write a log line directly');
select pg_temp.check((select bool_and(a in (select l->>'action' from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l)) from unnest(array['shop.activate', 'shop.set', 'payment.delete', 'shop.password']) a), 'every kind of change is logged');
select pg_temp.check((select bool_and(l->>'admin_name' = 'test' and l->>'app' = 'cashier') from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l), 'with the admin who made it');
select pg_temp.check((select count(*) = 2 and bool_and(l->>'label' = 'بقالة أبو أحمد' and l->'details' ? 'until') and sum((l->'details'->>'amount')::numeric) = 330 from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l where l->>'action' = 'shop.activate'), 'activations carry the shop, amount and new end date');
select pg_temp.check(public.makeflow_admin_audit(1000)::text not like '%temp4567%', 'a password reset line never holds the password');
select pg_temp.check((select count(*) = 0 from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l where l->>'target' = '970500000000'), 'a change that touched nothing leaves no line');
select pg_temp.check(public.makeflow_admin_name('سارة'), 'an admin names herself');
select pg_temp.check(public.makeflow_admin_audit(1)->>'me' = 'سارة', 'and the panel reads the name back');
reset role;

-- ===== 0019: محل تجربة فارغ تركه الجهاز لمحل جديد يُعلَّم «استُبدل» (فتخفيه اللوحة)، ولا يُحذف شيء
\set S5 '''55555555-5555-5555-5555-555555555555'''
\set S6 '''66666666-6666-6666-6666-666666666666'''
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-00000000000c', false);
select public.cashier_create_shop(:S5, 'input text', 'other');
select public.cashier_license_checkin(:S5, 'DEV-CCCC-0005');
-- أعاد التثبيت: جلسة جديدة ومحل جديد على نفس الجهاز
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c2', false);
select public.cashier_create_shop(:S6, 'WEAR HOUSE', 'clothes');
select public.cashier_license_checkin(:S6, 'DEV-CCCC-0005');
select set_config('request.jwt.claim.sub', :ADM, false);
create temp view pg_temp.shops as select s->>'id' id, s->>'replaced_by' replaced_by, s->>'sales' sales, s->>'products' products from jsonb_array_elements(public.cashier_admin_data()->'shops') s;
select pg_temp.check((select replaced_by from pg_temp.shops where id = '55555555-5555-5555-5555-555555555555') = '66666666-6666-6666-6666-666666666666', 'an empty shop left on the device is marked replaced');
select pg_temp.check((select replaced_by is null from pg_temp.shops where id = '66666666-6666-6666-6666-666666666666'), 'the new shop is not');
select pg_temp.check((select sales = '0' and products = '0' from pg_temp.shops where id = '55555555-5555-5555-5555-555555555555'), 'the panel gets sales and product counts');
select pg_temp.check((select sales ~ '^[0-9]+$' and products ~ '^[0-9]+$' from pg_temp.shops where id = '11111111-1111-1111-1111-111111111111'), 'for every shop');
select pg_temp.check((select replaced_by is null from pg_temp.shops where id = '11111111-1111-1111-1111-111111111111'), 'a shop in use is never marked, even after its device moved on');
-- الجهاز رجع إلى المحل الأول: يعود ظاهرًا، والذي تركه (فارغ) يُعلَّم
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-00000000000c', false);
select public.cashier_license_checkin(:S5, 'DEV-CCCC-0005');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.check((select replaced_by is null from pg_temp.shops where id = '55555555-5555-5555-5555-555555555555'), 'a shop its device returns to is shown again');
select pg_temp.check((select replaced_by from pg_temp.shops where id = '66666666-6666-6666-6666-666666666666') = '55555555-5555-5555-5555-555555555555', 'and the one it left is marked');
reset role;
select pg_temp.check((select count(*) from cashier_shops where id in (:S5, :S6)) = 2, 'nothing is deleted');
select pg_temp.expect_error($q$set role authenticated; select public.cashier_shop_empty('55555555-5555-5555-5555-555555555555')$q$, 'internal check not callable');
reset role;

-- ===== 0021: جهاز قديم ينضم إلى محل جديد لا يُنهي تجربته، والمحل الوحيد الجهاز تُحسب تجربته من أول استعمال للجهاز
\set S7 '''77777777-7777-7777-7777-777777777777'''
insert into cashier_device_trials (device_key, first_seen) values ('DEV-OLD-0007', now() - interval '40 days');
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c7', false);
select public.cashier_create_shop(:S7, 'محل جديد', 'other');
select public.cashier_register_device(:S7, '77777777-0000-0000-0000-000000000001', 'حاسوب', 'A');
select public.cashier_register_device(:S7, '77777777-0000-0000-0000-000000000002', 'جوال قديم', 'B');
select public.cashier_license_checkin(:S7, 'DEV-OLD-0007');
select pg_temp.check(public.cashier_license_ok(:S7), 'an old second device does not end a new shop''s trial');
reset role;
delete from cashier_devices where id = '77777777-0000-0000-0000-000000000002';
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c7', false);
select public.cashier_license_checkin(:S7, 'DEV-OLD-0007');
select pg_temp.check(not public.cashier_license_ok(:S7), 'a shop with one old device still gets no new trial');
reset role;

-- ===== 0023: الخروج، وتجميد الحساب، وحذفه
\set S8 '''88888888-8888-8888-8888-888888888888'''
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c8', false);
select public.cashier_create_shop(:S8, 'محل للحذف', 'other');
select pg_temp.expect_error($q$select public.cashier_account_logout('88888888-8888-8888-8888-888888888888')$q$, 'logging out of a shop without an account');
select public.cashier_account_set(:S8, '970599000888', 'secret88');
insert into cashier_products (id, shop_id, name, updated_at) values ('88888888-0000-0000-0000-00000000000a', :S8, 'موز', now());
insert into storage.objects (bucket_id, name) values ('cashier-media', '88888888-8888-8888-8888-888888888888/products/x.webp');
select pg_temp.check(public.cashier_account_logout(:S8), 'the device logs out');
select pg_temp.check(not public.cashier_is_member(:S8), 'after logout the device is not a member');
select pg_temp.check((select count(*) = 0 from cashier_products where shop_id = :S8), 'and reads nothing');
select pg_temp.check(not public.cashier_account_logout(:S8), 'a second logout changes nothing');
select pg_temp.check((public.cashier_account_login('970599000888', 'secret88')->>'ok')::boolean, 'and signs in again with the password');
select pg_temp.expect_error($q$select public.cashier_admin_delete_shop('88888888-8888-8888-8888-888888888888', 'محل للحذف')$q$, 'owner deletes a shop from the panel function');
select pg_temp.expect_error($q$select * from cashier_deleted_shops$q$, 'deleted shops not readable');
select set_config('request.jwt.claim.sub', :ADM, false);
select public.cashier_admin_activate(:S8, 'monthly', 30, '');
select pg_temp.expect_error($q$select public.cashier_admin_delete_shop('88888888-8888-8888-8888-888888888888', 'محل للحذف')$q$, 'a shop that is not frozen is not deleted');
select public.cashier_admin_set(:S8, '{"is_active": false}');
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000d8', false);
select pg_temp.check(public.cashier_account_login('970599000888', 'secret88')->>'reason' = 'frozen', 'no device signs in to a frozen account');
select pg_temp.check(not public.cashier_is_member(:S8), 'nor becomes a member');
select pg_temp.check(public.cashier_account_login('970599000888', 'wrong')->>'reason' = 'bad', 'and a wrong password is not told that it is frozen');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.expect_error($q$select public.cashier_admin_delete_shop('88888888-8888-8888-8888-888888888888', 'محل آخر')$q$, 'the name must match');
reset role;
create temp table before as select (select count(*) from cashier_shops) shops, (select count(*) from cashier_products where shop_id <> :S8) products, (select count(*) from cashier_admin_payments) pays;
set role authenticated;
select pg_temp.check(public.cashier_admin_delete_shop(:S8, 'محل للحذف'), 'admin deletes a frozen shop');
select pg_temp.check(not public.cashier_admin_delete_shop(:S8, 'محل للحذف'), 'deleting it again changes nothing');
select pg_temp.check((select l->'details'->>'products' = '1' and l->>'label' = 'محل للحذف' from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l where l->>'action' = 'shop.delete'), 'the deletion is logged once');
select pg_temp.check((select x->>'name' = 'محل للحذف' and x->>'phone' = '970599000888' from jsonb_array_elements(public.cashier_admin_data()->'deleted') x), 'the panel lists it as deleted');
select pg_temp.check((select count(*) = 1 from jsonb_array_elements(public.cashier_admin_data()->'payments') p where p->>'shop_id' = '88888888-8888-8888-8888-888888888888'), 'its payment stays in the income');
reset role;
select pg_temp.check((select b.shops - 1 = (select count(*) from cashier_shops) and b.products = (select count(*) from cashier_products) and b.pays = (select count(*) from cashier_admin_payments) from before b), 'only that shop is gone');
select pg_temp.check(not exists (select 1 from cashier_accounts where shop_id = :S8) and not exists (select 1 from cashier_shop_members where shop_id = :S8) and not exists (select 1 from storage.objects where name like '88888888-%'), 'with its account, members and images');
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c8', false);
select pg_temp.check((select (r->>'deleted')::boolean and not (r->>'is_active')::boolean from public.cashier_license_checkin(:S8, 'DEV-DEL-0008') r), 'its device learns that it was deleted');
select pg_temp.expect_error($q$select public.cashier_create_shop('88888888-8888-8888-8888-888888888888', 'محل للحذف', 'other')$q$, 'a device cannot bring the deleted shop back');
select pg_temp.expect_error($q$select public.cashier_license_checkin('99999999-9999-9999-9999-999999999999', 'DEV-DEL-0008')$q$, 'an unknown shop is still refused');
reset role;

-- ===== 0024: تأكيد الجوال برمز SMS واستعادة كلمة السر. الإضافة http غير موجودة على Postgres العادي: نبدّل الإرسال وحده
create temp table sms (id serial, phone text, body text);
grant all on sms to public; grant usage on sequence sms_id_seq to public;
create or replace function public.cashier_otp_ready(p_phone text) returns boolean language sql stable security definer set search_path = public as
  $$ select coalesce(p_phone ~ '^97[02]5[0-9]{8}$', false) and exists (select 1 from cashier_sms_config where enabled and api_key <> '') $$;
create or replace function public.cashier_sms_send(p_phone text, p_text text) returns text language plpgsql security definer as
  $$ begin if (select sender from public.cashier_sms_config) = 'DOWN' then return 'down'; end if;
     insert into pg_temp.sms (phone, body) values (p_phone, p_text); return null; end $$;
create function pg_temp.code() returns text language sql as $$ select substring(body from '[0-9]{6}') from sms order by id desc limit 1 $$;
create function pg_temp.wrong() returns text language sql as $$ select case when pg_temp.code() = '000000' then '111111' else '000000' end $$;
\set S9 '''99999999-9999-9999-9999-999999999990'''
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c9', false);
select public.cashier_create_shop(:S9, 'محل الرمز', 'other');
select pg_temp.expect_error($q$select public.cashier_phone_send('99999999-9999-9999-9999-999999999990')$q$, 'confirming a phone without an account');
select public.cashier_account_set(:S9, '970599000999', 'secret99');
select pg_temp.check(public.cashier_account_get(:S9) = '{"phone": "970599000999", "verified": false, "otp": false}', 'without a key nothing is asked of anyone');
select pg_temp.check(public.cashier_phone_send(:S9)->>'reason' = 'off', 'and nothing is sent');
select pg_temp.expect_error($q$select public.cashier_admin_sms_set('0123456789abcdef0123', 'X', true, 10)$q$, 'an owner changes the SMS settings');
select pg_temp.expect_error($q$select public.cashier_admin_sms()$q$, 'an owner reads the SMS settings');
select pg_temp.expect_error($q$select public.cashier_admin_sms_test('970599000999')$q$, 'an owner sends a test');
select pg_temp.expect_error($q$select * from cashier_sms_config$q$, 'the SMS key table is closed');
select pg_temp.expect_error($q$select * from cashier_otps$q$, 'the codes table is closed');
select pg_temp.expect_error($q$select public.cashier_sms_send('970599000999', 'x')$q$, 'nobody sends free text');
select pg_temp.expect_error($q$select public.cashier_otp_send('970599000999', 'verify', '99999999-9999-9999-9999-999999999990')$q$, 'nor a code directly');
select pg_temp.expect_error($q$select public.cashier_otp_check('970599000999', 'verify', '99999999-9999-9999-9999-999999999990', '1')$q$, 'nor checks one directly');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.expect_error($q$select public.cashier_admin_sms_set('short', 'X', true, 10)$q$, 'a malformed key');
select public.cashier_admin_sms_set('0123456789abcdefWXYZ', 'MakeFlow', true, 50);
select public.cashier_admin_sms_set('', 'MakeFlow', true, 50);
select pg_temp.check((select (x->>'has_key')::boolean and x->>'key_end' = 'WXYZ' and x::text not like '%0123456789%' from public.cashier_admin_sms() x), 'the panel never reads the key back; empty keeps it');
select pg_temp.check((select l::text not like '%WXYZ%' from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l where l->>'action' = 'sms.set' limit 1), 'the key is not in the log');
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c9', false);
select pg_temp.check((public.cashier_account_get(:S9)->>'otp')::boolean, 'with a key the phone can be confirmed');
select pg_temp.check(public.cashier_reset_send('970599000999')->>'reason' = 'unverified', 'no reset by SMS to a phone that was never confirmed');
select pg_temp.check((public.cashier_phone_send(:S9)->>'ok')::boolean, 'a code is sent');
select pg_temp.check((select phone = '970599000999' and length(body) <= 70 from sms order by id desc limit 1), 'to the account phone, in one message');
select pg_temp.check(public.cashier_phone_send(:S9)->>'reason' = 'wait', 'not again within a minute');
select pg_temp.check(public.cashier_phone_confirm(:S9, pg_temp.wrong())->>'reason' = 'bad', 'a wrong code');
select pg_temp.check(public.cashier_reset_confirm('970599000999', pg_temp.code(), 'hacked99')->>'ok' = 'false', 'a confirmation code does not reset the password');
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000d9', false);
select pg_temp.expect_error($q$select public.cashier_phone_send('99999999-9999-9999-9999-999999999990')$q$, 'a stranger asks for a code');
select pg_temp.expect_error($q$select public.cashier_phone_confirm('99999999-9999-9999-9999-999999999990', '1')$q$, 'a stranger confirms');
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c9', false);
select pg_temp.check((public.cashier_phone_confirm(:S9, pg_temp.code())->>'ok')::boolean, 'the right code confirms');
select pg_temp.check((public.cashier_account_get(:S9)->>'verified')::boolean, 'and it is remembered');
select pg_temp.check(public.cashier_phone_send(:S9)->>'reason' = 'done', 'a confirmed phone is not asked again');
select public.cashier_account_set(:S9, '970599000999', 'secret9b');
select pg_temp.check((public.cashier_account_get(:S9)->>'verified')::boolean, 'a new password keeps it');
-- نسيت كلمة السر، من جهاز غريب عن المحل
reset role; update cashier_otps set created_at = created_at - interval '2 minutes'; set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000d9', false);
select pg_temp.check(public.cashier_reset_send('970599111222')->>'reason' = 'unknown', 'an unknown phone gets no message');
select pg_temp.check((public.cashier_reset_send('970599000999')->>'ok')::boolean, 'a confirmed phone gets a reset code');
select pg_temp.expect_error(format($q$select public.cashier_reset_confirm('970599000999', '%s', '123')$q$, pg_temp.code()), 'a short password');
select public.cashier_reset_confirm('970599000999', pg_temp.wrong(), 'newpass9') from generate_series(1, 4);
select pg_temp.check(public.cashier_reset_confirm('970599000999', pg_temp.wrong(), 'newpass9')->>'reason' = 'expired', 'five wrong tries end the code');
select pg_temp.check(public.cashier_reset_confirm('970599000999', pg_temp.code(), 'newpass9')->>'reason' = 'expired', 'even the right one is refused then');
reset role; update cashier_otps set created_at = created_at - interval '2 minutes'; set role authenticated;
select pg_temp.check((public.cashier_reset_send('970599000999')->>'ok')::boolean, 'a second reset code');
reset role; update cashier_otps set created_at = created_at - interval '11 minutes'; set role authenticated;
select pg_temp.check(public.cashier_reset_confirm('970599000999', pg_temp.code(), 'newpass9')->>'reason' = 'expired', 'a code dies after ten minutes');
select pg_temp.check((public.cashier_reset_send('970599000999')->>'ok')::boolean, 'a third');
select pg_temp.check((public.cashier_reset_confirm('970599000999', pg_temp.code(), 'newpass9')->>'ok')::boolean, 'the right code sets the new password');
select pg_temp.check(public.cashier_reset_confirm('970599000999', pg_temp.code(), 'newpass8')->>'reason' = 'expired', 'once only');
select pg_temp.check(not public.cashier_is_member(:S9), 'the code alone does not let a device in');
select pg_temp.check(public.cashier_account_login('970599000999', 'secret9b')->>'reason' = 'bad', 'the old password is gone');
select pg_temp.check((public.cashier_account_login('970599000999', 'newpass9')->>'ok')::boolean, 'the new one signs in');
reset role; update cashier_otps set created_at = created_at - interval '2 minutes'; set role authenticated;
select pg_temp.check((public.cashier_reset_send('970599000999')->>'ok')::boolean, 'a fifth message today');
reset role; update cashier_otps set created_at = created_at - interval '2 minutes'; set role authenticated;
select pg_temp.check(public.cashier_reset_send('970599000999')->>'reason' = 'limit', 'and no sixth');
-- تغيير الرقم يعيد طلب التأكيد، ورقم ليس جوالًا فلسطينيًا لا يُطلب منه شيء، والسقف اليومي، وعطل الشركة
select public.cashier_account_set(:S9, '962791234567', 'secret9c');
select pg_temp.check(public.cashier_account_get(:S9) = '{"phone": "962791234567", "verified": false, "otp": false}', 'a foreign phone is not asked');
select public.cashier_account_set(:S9, '972599000998', 'secret9c');
select pg_temp.check(public.cashier_account_get(:S9) = '{"phone": "972599000998", "verified": false, "otp": true}', 'a new phone must be confirmed again');
select set_config('request.jwt.claim.sub', :ADM, false);
select public.cashier_admin_sms_set('', 'DOWN', true, 50);
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c9', false);
select pg_temp.check(public.cashier_phone_send(:S9)->>'reason' = 'failed', 'a provider failure is told');
select set_config('request.jwt.claim.sub', :ADM, false);
select public.cashier_admin_sms_set('', 'MakeFlow', true, 1);
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c9', false);
select pg_temp.check(public.cashier_phone_send(:S9)->>'reason' = 'limit', 'the daily cap protects the balance');
select set_config('request.jwt.claim.sub', :ADM, false);
select public.cashier_admin_sms_set('', 'MakeFlow', true, 50);
select set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-0000000000c9', false);
select pg_temp.check((public.cashier_phone_send(:S9)->>'ok')::boolean, 'after a failure there is no waiting');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.check((select x->>'phone_verified' = 'false' from jsonb_array_elements(public.cashier_admin_data()->'shops') x where x->>'id' = '99999999-9999-9999-9999-999999999990'), 'the panel shows who has confirmed');
reset role;

-- ================= عدة محلات لصاحب واحد (0030) =================
\set MAIN '''a1000000-0000-0000-0000-000000000001'''
\set BR '''a1000000-0000-0000-0000-000000000002'''
\set OTH '''a1000000-0000-0000-0000-000000000003'''
set role authenticated;
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000001', false); -- جلسة المحل الرئيسي على جهاز صاحبه
select public.cashier_create_shop(:MAIN, 'المحل الرئيسي', 'grocery');
select pg_temp.check(public.cashier_group_unlock(:MAIN, 'x')->>'reason' = 'no_account', 'a main shop without an account cannot open a group');
select public.cashier_account_set(:MAIN, '970599300001', 'mainpass');
select pg_temp.check((public.cashier_group_list(:MAIN)->>'open')::boolean is false, 'the group is closed until the password is typed');
select pg_temp.expect_error($q$select public.cashier_group_token('a1000000-0000-0000-0000-000000000001')$q$, 'no token from a closed group');
select pg_temp.expect_error($q$select public.cashier_group_summary('a1000000-0000-0000-0000-000000000001', now() - interval '1 day', now())$q$, 'no numbers from a closed group');
select pg_temp.check(public.cashier_group_unlock(:MAIN, 'wrong')->>'reason' = 'bad', 'a wrong password');
select pg_temp.check((public.cashier_group_unlock(:MAIN, 'mainpass')->>'ok')::boolean, 'the main password opens it');
select public.cashier_group_token(:MAIN) as jt \gset
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000002', false); -- جلسة الفرع على الجهاز نفسه
select public.cashier_create_shop(:BR, 'فرع البلد', 'grocery');
select pg_temp.expect_error($q$select public.cashier_account_logout('a1000000-0000-0000-0000-000000000002')$q$, 'a lone shop without an account cannot be left');
select pg_temp.check((public.cashier_group_join(:BR, :'jt')->>'ok')::boolean, 'the branch joins with the token');
select pg_temp.check(public.cashier_group_join(:BR, :'jt')->>'reason' = 'expired', 'a token works once');
select pg_temp.check(jsonb_array_length(public.cashier_group_list(:BR)->'shops') = 2, 'both are listed from the branch');
insert into cashier_customers (id, shop_id, name) values ('a1000000-0000-0000-0000-0000000000c1', :BR, 'زبون');
insert into cashier_invoices (id, shop_id, number, seq, type, total, subtotal, cost_total, tax, fee_total, paid) values
  ('a1000000-0000-0000-0000-0000000000f1', :BR, 'A-1', 1, 'sale', 10000, 10000, 7000, 0, 100, 6000),
  ('a1000000-0000-0000-0000-0000000000f2', :BR, 'A-2', 1, 'sale_return', 1000, 1000, 700, 0, 0, 1000);
insert into cashier_payments (id, shop_id, invoice_id, direction, method_kind, amount) values
  ('a1000000-0000-0000-0000-0000000000e1', :BR, 'a1000000-0000-0000-0000-0000000000f1', 'in', 'cash', 4000),
  ('a1000000-0000-0000-0000-0000000000e2', :BR, 'a1000000-0000-0000-0000-0000000000f1', 'in', 'transfer', 2000),
  ('a1000000-0000-0000-0000-0000000000e3', :BR, 'a1000000-0000-0000-0000-0000000000f2', 'out', 'cash', 1000);
insert into cashier_customer_entries (id, shop_id, customer_id, type, amount) values ('a1000000-0000-0000-0000-0000000000d1', :BR, 'a1000000-0000-0000-0000-0000000000c1', 'sale_credit', 4000);
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000001', false);
select pg_temp.check((select (x->>'sales')::int = 10000 and (x->>'returns')::int = 1000 and (x->>'count')::int = 1 and (x->>'profit')::int = 2600 and (x->>'cash')::int = 3000
  and (x->>'app')::int = 2000 and (x->>'credit')::int = 4000 and (x->>'owed')::int = 4000 from jsonb_array_elements(public.cashier_group_summary(:MAIN, now() - interval '1 hour', now() + interval '1 hour')) x where x->>'id' = :BR), 'the numbers of the branch');
-- ما بيع بلا تكلفة (0034): بطاقة الصنف، ثم ما حدّده صاحب المحل، ثم لا يدخل الربح
select pg_temp.expect_error($q$select * from public.cashier_missing_costs('a1000000-0000-0000-0000-000000000002', now() - interval '1 day', now())$q$, 'the cost helper is not callable from an app');
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000002', false);
update cashier_shops set settings = settings || '{"itemCosts": {"n:دجاجه": {"name": "دجاجة", "c": 1900, "d": "2999-01-01", "h": [{"c": 1200, "d": "2020-01-01"}, {"c": 900}]}, "n:طباعه": {"name": "طباعة", "m": 10000}, "n:خرده": {"name": "خردة", "m": 2000}}}'::jsonb where id = :BR;
insert into cashier_products (id, shop_id, name, cost_price, sell_price) values ('a1000000-0000-0000-0000-0000000000b1', :BR, 'رز', 300, 500);
insert into cashier_invoices (id, shop_id, number, seq, type, total, subtotal, discount, cost_total, tax, paid) values
  ('a1000000-0000-0000-0000-0000000000f3', :BR, 'A-3', 2, 'sale', 9000, 10000, 1000, 0, 0, 9000),
  ('a1000000-0000-0000-0000-0000000000f4', :BR, 'A-4', 2, 'sale_return', 1000, 1000, 0, 0, 0, 1000);
insert into cashier_invoice_lines (id, shop_id, invoice_id, product_id, name, unit_factor, qty, unit_price, total) values
  ('a1000000-0000-0000-0000-000000000011', :BR, 'a1000000-0000-0000-0000-0000000000f3', null, 'دجاجةٌ  ', 1000, 2000, 1800, 3600),
  ('a1000000-0000-0000-0000-000000000012', :BR, 'a1000000-0000-0000-0000-0000000000f3', 'a1000000-0000-0000-0000-0000000000b1', 'رز', 6000, 1000, 2400, 2400),
  ('a1000000-0000-0000-0000-000000000013', :BR, 'a1000000-0000-0000-0000-0000000000f3', null, 'طباعة', 1000, 1000, 500, 500),
  ('a1000000-0000-0000-0000-000000000014', :BR, 'a1000000-0000-0000-0000-0000000000f3', null, 'خردة', 1000, 1000, 500, 500),
  ('a1000000-0000-0000-0000-000000000015', :BR, 'a1000000-0000-0000-0000-0000000000f3', null, 'شيء لا نعرفه', 1000, 1000, 2500, 2500),
  ('a1000000-0000-0000-0000-000000000016', :BR, 'a1000000-0000-0000-0000-0000000000f3', null, 'توصيل البيرة', 1000, 1000, 500, 500),
  ('a1000000-0000-0000-0000-000000000017', :BR, 'a1000000-0000-0000-0000-0000000000f4', null, 'شيء لا نعرفه', 1000, 1000, 1000, 1000);
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000001', false);
-- 2600 + (9000 − دجاج 2400 − رز 1800 − خردة 360 − مجهول 2250) − (1000 − 1000)
select pg_temp.check((select (x->>'profit')::int = 2600 + 2190 and (x->>'uncosted')::int = 2250 - 1000
  from jsonb_array_elements(public.cashier_group_summary(:MAIN, now() - interval '1 hour', now() + interval '1 hour')) x where x->>'id' = :BR), 'sales without a cost are not all profit');
select pg_temp.check((select count(*) from cashier_invoices where shop_id = :BR) = 0, 'the group does not open the rows themselves');
-- مدير الفرع: يدخل بحساب الفرع، فلا يرى المجموعة ولا يدخل غير محله
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000002', false);
select public.cashier_account_set(:BR, '970599300002', 'branchpass');
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000003', false);
select pg_temp.check((public.cashier_account_login('970599300002', 'branchpass')->>'ok')::boolean, 'the branch manager signs in');
select pg_temp.check(public.cashier_group_list(:BR) ? 'shops' is false, 'and does not see the other shops');
select pg_temp.expect_error($q$select public.cashier_group_summary('a1000000-0000-0000-0000-000000000002', now() - interval '1 day', now())$q$, 'nor their numbers');
select pg_temp.expect_error($q$select public.cashier_group_token('a1000000-0000-0000-0000-000000000002', 'a1000000-0000-0000-0000-000000000001')$q$, 'nor enters them');
select pg_temp.check(public.cashier_group_unlock(:BR, 'branchpass')->>'reason' = 'bad', 'the branch password does not open the group');
select pg_temp.expect_error($q$select public.cashier_group_unlock('a1000000-0000-0000-0000-000000000001', 'mainpass')$q$, 'nor from a shop one is not in');
-- جهاز جديد لصاحب المحل: يدخل الرئيسي، يفتح المجموعة، ويدخل الفرع بلا كلمة سره
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000004', false);
select public.cashier_account_login('970599300001', 'mainpass');
select public.cashier_group_unlock(:MAIN, 'mainpass');
select public.cashier_group_token(:MAIN, :BR) as et \gset
select pg_temp.expect_error($q$select public.cashier_group_token('a1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111')$q$, 'only shops of the group');
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000005', false);
select pg_temp.check(public.cashier_group_enter('nonsense')->>'reason' = 'expired', 'a made-up token');
select pg_temp.check(public.cashier_group_enter(:'et')->>'shop_id' = :BR, 'the token lets the new session into the branch');
select pg_temp.check(public.cashier_is_member(:BR) and not public.cashier_is_member(:MAIN), 'that shop and no other');
-- محل له حساب يُضمّ ثم يُفصل، ومجموعتان لا تختلطان
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000006', false);
select public.cashier_create_shop(:OTH, 'محل ثالث', 'other');
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000004', false);
select public.cashier_group_token(:MAIN) as jt \gset
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000006', false);
select pg_temp.check((public.cashier_group_join(:OTH, :'jt')->>'ok')::boolean, 'a third shop joins');
select pg_temp.check(public.cashier_group_leave(:OTH, :OTH)->>'reason' = 'no_account', 'a shop with no account cannot be cut off');
select pg_temp.check(public.cashier_group_leave(:OTH, :MAIN)->>'reason' = 'root', 'nor the main shop');
select pg_temp.check(public.cashier_account_logout(:OTH), 'a branch without an account can be left on a device');
select pg_temp.expect_error($q$select public.cashier_group_list('a1000000-0000-0000-0000-000000000003')$q$, 'and is closed after that');
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000004', false);
select pg_temp.check((public.cashier_group_leave(:MAIN, :BR)->>'ok')::boolean, 'a branch with an account is cut off');
select pg_temp.check(jsonb_array_length(public.cashier_group_list(:MAIN)->'shops') = 2, 'two are left');
select pg_temp.expect_error($q$select * from cashier_group_tokens$q$, 'tokens are not readable');

-- ---------- فاتورة واحدة في دفترين (0031) ----------
\set WS '''b1000000-0000-0000-0000-000000000001'''
\set GR '''b1000000-0000-0000-0000-000000000002'''
\set XX '''b1000000-0000-0000-0000-000000000003'''
\set CU '''b2000000-0000-0000-0000-000000000001'''
\set I1 '''b3000000-0000-0000-0000-000000000001'''
\set I2 '''b3000000-0000-0000-0000-000000000002'''
\set DOC '''{"v":1,"from":{"name":"جملة"},"balance":9000,"lines":[{"n":"كولا","q":12000}]}'''
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000001', false);
select public.cashier_create_shop(:WS, 'جملة النور', 'grocery');
select public.cashier_share_send(:WS, :I1, :CU, :DOC)->>'code' as c1 \gset
select pg_temp.check(length(:'c1') = 12, 'a shared invoice gets a code');
select pg_temp.check(public.cashier_share_send(:WS, :I1, :CU, :DOC)->>'code' = :'c1', 'sending again keeps the code');
select pg_temp.expect_error($q$select public.cashier_share_send('b1000000-0000-0000-0000-000000000001', gen_random_uuid(), null, '{"lines":[]}')$q$, 'an empty invoice is refused');
select pg_temp.expect_error($q$select * from cashier_shared_invoices$q$, 'the table is not readable');
select pg_temp.expect_error($q$select public.cashier_share_code()$q$, 'codes are made by the server only');
select pg_temp.check(public.cashier_share_take(:WS, :'c1')->>'reason' = 'own', 'the sender cannot receive it');
-- الرابط بلا حساب
reset role; set role anon;
select pg_temp.check((public.cashier_share_open(lower(:'c1'))->'doc') ? 'balance' is false, 'the link does not show the balance');
select pg_temp.check(public.cashier_share_open('AAAAAAAAAAAA') is null, 'a made-up code opens nothing');
select pg_temp.expect_error($q$select public.cashier_share_news('b1000000-0000-0000-0000-000000000001')$q$, 'a visitor sees no list');
reset role; set role authenticated;
-- محل عنده التطبيق
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000002', false);
select public.cashier_create_shop(:GR, 'بقالة', 'grocery');
select pg_temp.expect_error($q$select public.cashier_share_take('b1000000-0000-0000-0000-000000000001', 'x')$q$, 'only for a shop one is in');
select pg_temp.check((public.cashier_share_take(:GR, :'c1')->'doc'->>'balance')::int = 9000, 'the shop takes it, balance included');
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000003', false);
select public.cashier_create_shop(:XX, 'محل آخر', 'other');
select pg_temp.check(public.cashier_share_take(:XX, :'c1')->>'reason' = 'taken', 'one shop only');
select pg_temp.check(public.cashier_share_answer(:'c1', '{"lines":[]}', :XX)->>'reason' = 'taken', 'nobody else answers it');
select pg_temp.check(public.cashier_share_answer(:'c1', '{"lines":[]}')->>'reason' = 'taken', 'nor the link, once taken');
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000002', false);
select pg_temp.check((public.cashier_share_answer(:'c1', '{"lines":[{"i":0,"q":10000}]}', :GR)->>'ok')::boolean, 'the shop says what arrived');
select pg_temp.check((public.cashier_share_answer(:'c1', '{"lines":[{"i":0,"q":11000}]}', :GR)->>'ok')::boolean, 'and may correct it');
-- الفاتورة التالية تصل وحدها
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000001', false);
select pg_temp.check(public.cashier_share_news(:WS)->'sent'->0->'answer'->'lines'->0->>'q' = '11000', 'the wholesaler sees the answer');
select pg_temp.check(public.cashier_share_news(:WS)->'partners'->0->>'customer_id' = :CU, 'and that the customer is linked');
select pg_temp.check((public.cashier_share_send(:WS, :I2, :CU, :DOC)->>'linked')::boolean, 'the next one goes straight to the shop');
select public.cashier_share_send(:WS, gen_random_uuid(), null, :DOC)->>'code' as c3 \gset
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000002', false);
select pg_temp.check(jsonb_array_length(public.cashier_share_news(:GR)->'inbox') = 2, 'both are in the shop''s list');
select pg_temp.check(jsonb_array_length(public.cashier_share_news(:GR, now() + interval '1 minute')->'inbox') = 0, 'and asked for only what is new since');
select pg_temp.check(public.cashier_share_stop(:GR, :WS), 'the shop stops the link');
-- إلغاء، وجواب من الرابط مرة واحدة
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000001', false);
select pg_temp.check(jsonb_array_length(public.cashier_share_news(:WS)->'partners') = 0, 'the link is gone');
select pg_temp.check(public.cashier_share_cancel(:WS, :I2), 'a voided invoice is cancelled');
reset role; set role anon;
select pg_temp.check((public.cashier_share_answer(:'c3', '{"lines":[]}')->>'ok')::boolean, 'a shop without the app answers from the link');
select pg_temp.check(public.cashier_share_answer(:'c3', '{"lines":[]}')->>'reason' = 'answered', 'once');
reset role; set role authenticated;
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000002', false);
select pg_temp.check(public.cashier_share_news(:GR)->'inbox'->0->>'status' = 'cancelled', 'the shop sees it was cancelled');
reset role;

-- ===== 0032: باقة أسئلة يومية للمساعد من اللوحة، لمحل في التجربة
\set S9 '''99999999-aaaa-4aaa-8aaa-999999999932'''
set role authenticated;
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000032', false);
select public.cashier_create_shop(:S9, 'محل الباقة', 'other');
select pg_temp.check(public.cashier_license_checkin(:S9, '')->'ai_daily' = 'null'::jsonb, 'no package by default');
select pg_temp.expect_error($q$select public.cashier_admin_ai_daily('99999999-aaaa-4aaa-8aaa-999999999932', 30, null)$q$, 'an owner gives his shop a package');
select set_config('request.jwt.claim.sub', :ADM, false);
select pg_temp.expect_error($q$select public.cashier_admin_ai_daily('99999999-aaaa-4aaa-8aaa-999999999932', 5, null)$q$, 'fewer than the free questions');
select pg_temp.expect_error($q$select public.cashier_admin_ai_daily('99999999-aaaa-4aaa-8aaa-999999999932', 30, now() - interval '1 day')$q$, 'a package that already ended');
select pg_temp.expect_error($q$select public.cashier_admin_ai_daily(gen_random_uuid(), 30, null)$q$, 'a package for an unknown shop');
select pg_temp.check(public.cashier_admin_ai_daily(:S9, 30, now() + interval '7 days'), 'admin gives a trial shop 30 a day');
select pg_temp.check((select s->>'ai_daily' = '30' and s->>'ai_daily_until' is not null and s->>'plan' = 'trial' and s->>'expires_at' is null and (s->>'paid')::numeric = 0
  from jsonb_array_elements(public.cashier_admin_data()->'shops') s where s->>'id' = '99999999-aaaa-4aaa-8aaa-999999999932'), 'the panel shows it, and the trial is untouched');
select pg_temp.check((select l->'details'->>'daily' = '30' from jsonb_array_elements(public.makeflow_admin_audit(1000)->'log') l where l->>'action' = 'shop.ai_daily'), 'and it is logged');
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000032', false);
select pg_temp.check((select r->>'ai_daily' = '30' and r->>'ai_until' is null and r->>'ai_code' = '' from public.cashier_license_checkin(:S9, 'DEV-PACK-0032') r), 'the shop is told at check-in');
reset role;
update cashier_licenses set ai_daily_until = now() - interval '1 minute' where shop_id = :S9;
set role authenticated;
select pg_temp.check(public.cashier_license_checkin(:S9, '')->'ai_daily' = 'null'::jsonb, 'it ends by itself');
select set_config('request.jwt.claim.sub', :ADM, false);
select public.cashier_admin_ai_daily(:S9, 0, null);
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000032', false);
select pg_temp.check(public.cashier_license_checkin(:S9, '')->>'ai_daily' = '0', 'without a limit, and without an end date');
select set_config('request.jwt.claim.sub', :ADM, false);
select public.cashier_admin_ai_daily(:S9, null, null);
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-0000-0000-000000000032', false);
select pg_temp.check(public.cashier_license_checkin(:S9, '')->'ai_daily' = 'null'::jsonb, 'removed');
reset role;

\echo ALL SCHEMA TESTS PASSED
