-- سعر خاص لكل زبون. آمن لإعادة التشغيل.
-- سجل واحد لكل زبون وصنف ووحدة (معرّفه مشتق منها على الجهاز، فجهازان يكتبان السعر نفسه يكتبان السجل نفسه).

create table if not exists public.cashier_customer_prices (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  customer_id uuid not null, product_id uuid not null,
  unit_id uuid,                                   -- العبوة؛ null = وحدة الصنف نفسها
  price bigint not null check (price >= 0),
  currency text not null default 'ILS',           -- عملة السعر (عملة الصنف وقت حفظه)
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted boolean not null default false,
  server_seq bigint, server_at timestamptz
);

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_customer_prices', 'lww')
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
      ('cashier_customer_prices', 'lww')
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
