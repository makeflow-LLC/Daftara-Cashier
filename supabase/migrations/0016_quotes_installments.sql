-- عروض الأسعار والتقسيط. آمن لإعادة التشغيل.
-- عرض السعر: سلة محفوظة بأسعارها تُرسل للزبون قبل أن يقرر — ليس بيعًا: لا مخزون ولا مال حتى يصير فاتورة (invoice_id).
-- خطة التقسيط: جدول مواعيد فوق دين الزبون (الدين نفسه قيود في cashier_customer_entries كالمعتاد)،
-- والدفعة عن الخطة تحمل plan_id في قيد الزبون.

create table if not exists public.cashier_quotes (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  number text not null,                           -- A-E0007
  seq integer not null,
  status text not null default 'open' check (status in ('open', 'accepted', 'cancelled')),
  status_at timestamptz,
  customer_id uuid,                               -- زبون له حساب (اختياري)
  customer_name text check (customer_name is null or length(customer_name) <= 120),
  phone text check (phone is null or length(phone) <= 40),
  lines jsonb not null default '[]'::jsonb,       -- [{product_id, unit_id, name, unit, factor, qty, unit_price, discount}]
  discount jsonb,                                 -- خصم الفاتورة كما كُتب: {"type":"percent|amount","value":0}
  subtotal bigint not null default 0,
  discount_total bigint not null default 0,
  tax bigint not null default 0,
  total bigint not null default 0 check (total >= 0),
  valid_until date,                               -- العرض صالح حتى
  invoice_id uuid,                                -- الفاتورة التي صار إليها
  note text check (note is null or length(note) <= 500),
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

create table if not exists public.cashier_installment_plans (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  number text not null,                           -- A-K0003
  seq integer not null,
  customer_id uuid not null,
  invoice_id uuid,                                -- فاتورة البيع الآجل المقسَّطة (اختياري)
  total bigint not null check (total > 0),
  count integer not null check (count between 2 and 60),
  period text not null default 'month' check (period in ('month', 'week')),
  first_due date not null,
  schedule jsonb not null default '[]'::jsonb,    -- [{"due":"2027-01-15","amount":25000}]
  status text not null default 'active' check (status in ('active', 'cancelled')),
  status_at timestamptz,
  note text check (note is null or length(note) <= 500),
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);
create index if not exists cashier_installment_plans_customer on public.cashier_installment_plans (shop_id, customer_id);

alter table public.cashier_customer_entries add column if not exists plan_id uuid;

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_quotes', 'lww'),
      ('cashier_installment_plans', 'lww')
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
      ('cashier_quotes', 'lww'),
      ('cashier_installment_plans', 'lww')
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
