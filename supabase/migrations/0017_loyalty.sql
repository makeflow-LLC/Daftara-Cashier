-- نقاط الولاء. آمن لإعادة التشغيل.
-- حركات نقاط الزبون (إضافة فقط): points موجبة (كسب، رد، هدية) أو سالبة (صرف، سحب)، ورصيده مجموعها.
-- القاعدة (كل كم = نقطة، وكل كم نقطة = كم خصمًا) في إعدادات المحل settings.loyalty.

create table if not exists public.cashier_loyalty_entries (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  customer_id uuid not null,
  type text not null check (type in ('earn', 'redeem', 'unearn', 'restore', 'adjust')),
  points integer not null,
  amount bigint not null default 0,               -- redeem/restore: قيمة الخصم. earn: إجمالي الفاتورة
  invoice_id uuid,
  note text check (note is null or length(note) <= 200),
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);
create index if not exists cashier_loyalty_entries_customer on public.cashier_loyalty_entries (shop_id, customer_id);

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_loyalty_entries', 'append')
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
    execute format('grant select, insert on public.%I to authenticated', t.tbl);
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
      ('cashier_loyalty_entries', 'append')
    ) as x(tbl, mode)
  loop
    execute format('drop policy if exists member_insert on public.%I', t.tbl);
    execute format('create policy member_insert on public.%I for insert to authenticated
                    with check (public.cashier_can_write(shop_id))', t.tbl);
  end loop;
end $$;
