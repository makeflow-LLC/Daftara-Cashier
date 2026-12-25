-- أرقام الأجهزة (IMEI والأرقام التسلسلية). آمن لإعادة التشغيل.
-- الباركود يعرّف الموديل، والرقم يعرّف الجهاز نفسه. كل ما يحدث له سطر يُضاف ولا يُعدَّل، وحاله يُحسب من سطوره
-- (src/domain/serials.js). لا قيد فريد على الرقم عمدًا: جهازا كاشير باعا القطعة نفسها بلا إنترنت يُرفع بيعهما كلاهما فيظهر الخطأ.
-- ورقم الجهاز يُنسخ على الفاتورة: cashier_invoices.notes = {"serials": {"0": [{"n": "رقمه", "n2": "الثاني", "w": "نهاية الضمان"}]}}.

alter table public.cashier_products add column if not exists track_serial boolean not null default false;
alter table public.cashier_products add column if not exists warranty_months integer;

create table if not exists public.cashier_serial_entries (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  product_id uuid not null,
  serial text not null check (length(serial) between 4 and 40),
  serial2 text check (serial2 is null or length(serial2) <= 40),   -- IMEI الشريحة الثانية
  type text not null check (type in ('opening', 'purchase', 'sale', 'sale_return', 'sale_void', 'purchase_return', 'purchase_void', 'damage', 'remove', 'info')),
  invoice_id uuid,                                -- الفاتورة التي كتبت السطر
  ref_id uuid,                                    -- الفاتورة التي يعكسها (مرتجع أو إلغاء)
  position smallint,                              -- موضع سطره في الفاتورة
  cost bigint, price bigint,                      -- تكلفة هذا الجهاز وسعره الخاص؛ null = كما هو
  note text check (note is null or length(note) <= 200),
  warranty_until date,
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);
create index if not exists cashier_serial_entries_serial on public.cashier_serial_entries (shop_id, serial);

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_serial_entries', 'append')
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
      ('cashier_serial_entries', 'append')
    ) as x(tbl, mode)
  loop
    execute format('drop policy if exists member_insert on public.%I', t.tbl);
    execute format('create policy member_insert on public.%I for insert to authenticated
                    with check (public.cashier_can_write(shop_id))', t.tbl);
  end loop;
end $$;
