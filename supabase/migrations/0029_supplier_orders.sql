-- طلبيات المحل من التجار: ما طلبه، وما وصل منه يُحسب من فواتير الشراء المرتبطة بها (cashier_invoices.notes.supply).
-- ليست شراءً: لا مخزون ولا دين حتى تصل البضاعة. آمن لإعادة التشغيل.

create table if not exists public.cashier_supplier_orders (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  number text not null,                           -- A-B0003
  seq integer not null,
  status text not null default 'open' check (status in ('open', 'closed', 'cancelled')),   -- closed: الباقي لن يصل
  status_at timestamptz,
  supplier_id uuid not null,
  supplier_name text check (supplier_name is null or length(supplier_name) <= 200),
  items jsonb not null default '[]'::jsonb,       -- [{"product_id":"…","unit_id":null,"name":"…","unit":"piece","factor":1000,"qty":5000}]
  due_date date,                                  -- موعد الوصول المتفق عليه
  note text check (note is null or length(note) <= 500),
  sent_at timestamptz,                            -- آخر مرة أُرسلت للتاجر
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_supplier_orders', 'lww')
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
      ('cashier_supplier_orders', 'lww')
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
