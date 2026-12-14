-- دفتر الطلبيات: طلبية تُستلم الآن (من المحل أو واتساب أو فيسبوك…) وتُسلَّم لاحقًا بعد تجهيزها — مطبعة، خياطة، صيانة، حلويات.
-- الطلبية ليست بيعًا: لا مخزون ولا إيراد حتى تُسلَّم فتصير فاتورة بيع عادية (invoice_id).
-- العربون سند قبض في cashier_vouchers مقابله حساب «عربون الطلبيات» (contra = deposits)؛ عند التسليم يخرج بسند صرف
-- ويُسجَّل في الفاتورة بطريقته نفسها. deposits هنا مراجع تلك السندات فقط، والمدفوع يُحسب من السندات القائمة.
-- آمن لإعادة التشغيل.

create table if not exists public.cashier_orders (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  number text not null,                           -- A-D0007
  seq integer not null,
  status text not null default 'new' check (status in ('new', 'working', 'ready', 'delivered', 'cancelled')),
  status_at timestamptz,
  customer_id uuid,                               -- زبون له حساب (اختياري)
  customer_name text check (customer_name is null or length(customer_name) <= 120),
  phone text check (phone is null or length(phone) <= 40),
  address text check (address is null or length(address) <= 300),
  channel text,                                   -- shop | whatsapp | facebook | instagram | other
  title text check (title is null or length(title) <= 120),      -- نوع الطلبية: كروت، دفتر فواتير، بنر…
  details text check (details is null or length(details) <= 2000),
  due_date date,                                  -- موعد التسليم
  delivery text not null default 'pickup' check (delivery in ('pickup', 'delivery')),
  total bigint not null default 0 check (total >= 0),            -- السعر المتفق عليه
  deposits jsonb not null default '[]'::jsonb,    -- [{"voucher_id":"…","amount":0,"dir":"in|out"}]
  invoice_id uuid,                                -- فاتورة التسليم
  note text check (note is null or length(note) <= 500),
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);
create index if not exists cashier_orders_due on public.cashier_orders (shop_id, due_date);

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_orders', 'lww')
    ) as x(tbl, mode)
  loop
    execute format('drop trigger if exists sync_stamp on public.%I', t.tbl);
    execute format('create trigger sync_stamp before insert or update on public.%I
                    for each row execute function public.cashier_sync_stamp(%L)', t.tbl, t.mode);
    execute format('drop trigger if exists sync_head on public.%I', t.tbl);
    execute format('create trigger sync_head after insert or update on public.%I
                    for each row execute function public.cashier_sync_head()', t.tbl);
    execute format('create index if not exists %I on public.%I (shop_id, server_seq)', t.tbl || '_pull', t.tbl);
    execute format('alter table public.%I enable row level security', t.tbl);
    execute format('revoke all on public.%I from anon', t.tbl);
    execute format('grant select, insert, update on public.%I to authenticated', t.tbl);
    execute format('revoke delete on public.%I from authenticated', t.tbl);
    execute format('drop policy if exists member_select on public.%I', t.tbl);
    execute format('create policy member_select on public.%I for select to authenticated
                    using (public.cashier_is_member(shop_id))', t.tbl);
  end loop;
end $$;

-- الكتابة تشترط الترخيص كباقي جداول المحل (0003)
do $$
declare t record;
begin
  for t in
    select * from (values
      ('cashier_orders', 'lww')
    ) as x(tbl, mode)
  loop
    execute format('drop policy if exists member_insert on public.%I', t.tbl);
    execute format('create policy member_insert on public.%I for insert to authenticated
                    with check (public.cashier_can_write(shop_id))', t.tbl);
    execute format('drop policy if exists member_update on public.%I', t.tbl);
    execute format('create policy member_update on public.%I for update to authenticated
                    using (public.cashier_is_member(shop_id)) with check (public.cashier_can_write(shop_id))', t.tbl);
  end loop;
end $$;
