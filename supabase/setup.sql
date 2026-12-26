-- دفترة كاشير — إعداد الخادم كاملًا (0001_init.sql + 0002_invoice_line_position.sql + 0003_licensing.sql + 0004_accounts.sql + 0005_scale_code.sql + 0006_shop_catalog.sql + 0007_expenses_chat_warehouses.sql + 0008_admin_panel.sql + 0009_ounce_catalog_images.sql + 0010_accounting.sql + 0011_tax_cost_centers.sql + 0012_admin_shop_password.sql + 0013_invoice_contact.sql + 0014_orders.sql + 0015_wholesale_price.sql + 0016_quotes_installments.sql + 0017_loyalty.sql + 0018_assistant_admin.sql + 0019_quiet_shops.sql + 0020_supplier_customer_link.sql + 0021_trial_second_device.sql + 0022_cost_milli.sql + 0023_logout_freeze_delete.sql + 0024_phone_otp.sql + 0025_invoice_notes.sql + 0026_serials.sql + 0027_catalog_variants.sql + 0028_customer_prices.sql + 0029_supplier_orders.sql + 0030_shop_groups.sql + 0031_shared_invoices.sql + 0032_assistant_daily.sql + 0033_extra_codes.sql + 0034_uncosted_sales.sql + 0035_unit_ml.sql)
-- يُبنى تلقائيًا من supabase/migrations — لا تعدّله هنا. آمن لإعادة التشغيل.
-- Supabase Studio ← SQL Editor ← New query ← الصق كل الملف ← Run

-- ===== 0001_init.sql =====
-- ================= دفترة كاشير — مخطط Supabase (المرحلة 1، جاهز للمرحلة 2) =================
-- يُشغَّل على نفس خادم Supabase الخاص بدفترة. كل جداول هذا التطبيق باسم يبدأ بـ cashier_
-- فلا تلمس جداول دفترة (sync_*) ولا تتعارض معها. آمن لإعادة التشغيل.
--
-- المبادئ:
--  * كل سجل يحمل shop_id، و Row Level Security على كل جدول: لا يرى عضو محل إلا محله.
--  * المعرّفات UUID يولّدها الجهاز (يعمل بلا إنترنت)، والخادم يقبلها كما هي.
--  * جداول «آخر تعديل يفوز» (أصناف، زبائن…): updated_at من الجهاز، والخادم يرفض تعديلًا أقدم مما عنده.
--  * جداول «إضافة فقط» (حركات المخزون، الدفعات، القيود، سطور الفواتير): لا تعديل ولا حذف، فلا تعارض.
--  * الحذف علامة deleted = true (لا حذف فعلي) حتى لا يعيد جهاز آخر السجل.
--  * server_seq رقم متزايد يضعه الخادم مع كل كتابة؛ الأجهزة تسحب «ما بعد آخر رقم رأيته».
--    الكتابات في المحل الواحد تُرتَّب بقفل (advisory lock)، فترتيب server_seq = ترتيب الحفظ الفعلي،
--    ولا يفوت جهازًا سجلٌّ حُفظ متأخرًا برقم أصغر.
--  * المال أعداد صحيحة بأصغر وحدة (bigint)، والكميات بالألف (bigint). لا float.
--  * الجدول الوحيد المشترك بين المحلات: cashier_barcode_catalog (باركود + اسم + عدد استخدام فقط).
-- ==============================================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- العدّاد العام للمزامنة
-- ---------------------------------------------------------------------------
create sequence if not exists public.cashier_sync_seq;

-- ---------------------------------------------------------------------------
-- المحلات والأعضاء والأجهزة
-- ---------------------------------------------------------------------------
create table if not exists public.cashier_shops (
  id            uuid primary key,
  shop_id       uuid not null,                       -- = id (حتى يعامل محرك المزامنة كل الجداول بنفس الطريقة)
  name          text not null check (length(name) between 1 and 120),
  shop_type     text not null default 'other',
  phone         text,
  address       text,
  logo_path     text,
  base_currency text not null default 'ILS',
  settings      jsonb not null default '{}'::jsonb,  -- الميزات، أسعار الصرف، تذييل الفاتورة…
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted       boolean not null default false,
  server_seq    bigint,
  server_at     timestamptz,
  constraint cashier_shops_self check (shop_id = id)
);

-- الأدوار: owner الآن؛ manager و cashier للمرحلة 2 (مستخدمون متعددون بصلاحيات)
create table if not exists public.cashier_shop_members (
  shop_id    uuid not null references public.cashier_shops(id) on delete cascade,
  user_id    uuid not null,
  role       text not null default 'owner' check (role in ('owner', 'manager', 'cashier')),
  created_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);
create index if not exists cashier_shop_members_user on public.cashier_shop_members (user_id);

-- كل جهاز له حرف (A, B…) يسبق أرقام فواتيره، فلا تتكرر الأرقام بين الأجهزة
create table if not exists public.cashier_devices (
  id           uuid primary key,
  shop_id      uuid not null references public.cashier_shops(id) on delete cascade,
  user_id      uuid,
  prefix       text not null check (prefix ~ '^[A-Z]{1,3}$'),
  name         text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (shop_id, prefix)
);

-- الاشتراك: يكتبه MakeFlow فقط (من Supabase Studio أو بمفتاح service_role). الأعضاء يقرؤونه.
create table if not exists public.cashier_licenses (
  shop_id       uuid primary key references public.cashier_shops(id) on delete cascade,
  is_active     boolean not null default true,
  plan          text not null default 'trial',          -- trial | monthly | yearly | lifetime …
  trial_ends_at timestamptz,
  expires_at    timestamptz,
  source        text,                                   -- direct | play
  play_token    text,                                   -- رمز شراء Google Play (المرحلة 9)
  note          text,
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- دوال الصلاحيات
-- ---------------------------------------------------------------------------
create or replace function public.cashier_is_member(p_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.cashier_shop_members m
    where m.shop_id = p_shop and m.user_id = auth.uid()
  );
$$;

create or replace function public.cashier_role(p_shop uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role from public.cashier_shop_members m
  where m.shop_id = p_shop and m.user_id = auth.uid();
$$;

create or replace function public.cashier_try_uuid(p text) returns uuid
language plpgsql immutable as $$
begin
  return p::uuid;
exception when others then
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- جداول المحل (كلها: id, shop_id, … , server_seq, server_at)
-- ---------------------------------------------------------------------------

-- الفروع (المرحلة 2). كل محل له فرع رئيسي واحد الآن.
create table if not exists public.cashier_branches (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  name text not null, is_main boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

create table if not exists public.cashier_categories (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  name text not null, color text, sort integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

create table if not exists public.cashier_products (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  name          text not null,
  barcode       text,
  internal_code boolean not null default false,       -- باركود داخلي ولّده التطبيق (لصنف بلا باركود)
  category_id   uuid,
  unit          text not null default 'piece' check (unit in ('piece', 'meter', 'kg', 'gram', 'liter')),
  cost_price    bigint not null default 0,            -- تكلفة الوحدة الأساسية (أصغر وحدة عملة)
  cost_milli    bigint,                                -- التكلفة نفسها بأجزاء الأغورة؛ null = بلا كسر (0022)
  sell_price    bigint not null default 0,
  wholesale_price bigint,                             -- سعر الجملة للوحدة الأساسية؛ null = يُباع بسعر المفرق (0015)
  track_serial  boolean not null default false,       -- لكل قطعة منه رقم خاص: IMEI أو رقم تسلسلي (0026)
  warranty_months integer,                            -- أشهر الضمان المكتوبة على فاتورة الجهاز؛ null = بلا (0026)
  extra_codes   jsonb,                              -- باركودات أخرى للصنف نفسه؛ null = لا (0033)
  currency      text not null default 'ILS',          -- عملة التسعير (إكسسوارات بالدولار مثلًا)
  low_stock     bigint,                               -- حدّ التنبيه بالألف؛ null = الافتراضي
  track_expiry  boolean not null default false,
  expiry_date   date,
  is_quick      boolean not null default false,       -- زر في شبكة البيع السريع
  quick_sort    integer not null default 0,
  parent_id     uuid,                                 -- المرحلة 2: الصنف الأم للمقاسات والألوان
  variant       jsonb,                                -- المرحلة 2: {"size":"L","color":"أحمر"}
  note          text,
  scale_code    text,                                 -- رقم الصنف في الميزان (PLU) لباركود الميزان
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);
create index if not exists cashier_products_barcode on public.cashier_products (shop_id, barcode);

-- عبوات البيع: كرتونة = 24 قطعة (factor = 24000 بالألف)
create table if not exists public.cashier_product_units (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  product_id uuid not null, name text not null,
  factor bigint not null check (factor > 0),
  barcode text, sell_price bigint,
  wholesale_price bigint,                             -- سعر جملة العبوة كاملة؛ null = يُحسب من سعر جملة القطعة (0015)
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);
create index if not exists cashier_product_units_barcode on public.cashier_product_units (shop_id, barcode);

create table if not exists public.cashier_product_images (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  product_id uuid not null,
  path       text not null,                 -- في Storage: <shop_id>/products/<id>.webp
  position   smallint not null default 0,
  width integer, height integer, bytes integer,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

create table if not exists public.cashier_price_history (   -- إضافة فقط
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  product_id uuid not null,
  old_sell bigint, new_sell bigint, old_cost bigint, new_cost bigint,
  reason text,                                   -- manual | bulk | purchase | import
  batch_id uuid,                                 -- تحديث جماعي واحد = دفعة واحدة (للتراجع)
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);

create table if not exists public.cashier_customers (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  name text not null, phone text, note text,
  credit_limit bigint,
  source text,                                   -- daftara عند الاستيراد من دفترة
  external_ref text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

-- كشف حساب الزبون (إضافة فقط). amount موجب = يزيد ما على الزبون، سالب = ينقصه.
create table if not exists public.cashier_customer_entries (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  customer_id uuid not null,
  type text not null check (type in ('opening', 'sale_credit', 'payment', 'return_credit', 'adjustment', 'import')),
  amount bigint not null,
  invoice_id uuid, payment_id uuid, note text,
  plan_id uuid,                                   -- خطة تقسيط تُحسب منها الدفعة (0016)
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);
create index if not exists cashier_customer_entries_customer on public.cashier_customer_entries (shop_id, customer_id);

create table if not exists public.cashier_suppliers (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  name text not null, phone text, note text,
  customer_id uuid,                              -- الزبون المرتبط به إن كان زبونًا أيضًا (0020)
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

-- حساب المورّد (إضافة فقط). amount موجب = يزيد ما على المحل للمورّد.
create table if not exists public.cashier_supplier_entries (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  supplier_id uuid not null,
  type text not null check (type in ('opening', 'purchase', 'payment', 'return', 'adjustment')),
  amount bigint not null,
  invoice_id uuid, payment_id uuid, note text,
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);
create index if not exists cashier_supplier_entries_supplier on public.cashier_supplier_entries (shop_id, supplier_id);

create table if not exists public.cashier_payment_methods (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('cash', 'transfer', 'credit')),
  fee_bp integer not null default 0 check (fee_bp between 0 and 10000),  -- رسوم بنقاط الأساس: 150 = 1.5%
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

-- رأس الفاتورة: يُكتب مرة واحدة؛ التعديل الوحيد المسموح لاحقًا هو الإلغاء (status = void) والملاحظة.
create table if not exists public.cashier_invoices (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  branch_id uuid, device_id uuid,
  number text not null,                           -- A-0042
  seq integer not null,
  type text not null check (type in ('sale', 'sale_return', 'purchase', 'purchase_return')),
  status text not null default 'final' check (status in ('final', 'void')),
  customer_id uuid, supplier_id uuid,
  original_invoice_id uuid,                       -- للمرتجع: الفاتورة الأصلية
  currency text not null default 'ILS',
  subtotal bigint not null default 0,
  discount bigint not null default 0,
  total bigint not null default 0,
  cost_total bigint not null default 0,
  fee_total bigint not null default 0,
  paid bigint not null default 0,
  tax bigint not null default 0,                  -- ضريبة القيمة المضافة ضمن total (0011)
  note text, attachment_path text,
  contact_phone text, contact_address text,       -- جوال الزبون وعنوانه على فاتورة التوصيل (0013)
  notes jsonb,                                    -- ملاحظات الفاتورة وأصنافها (0025)
  created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);
create index if not exists cashier_invoices_number on public.cashier_invoices (shop_id, number);
create index if not exists cashier_invoices_created on public.cashier_invoices (shop_id, created_at);

create table if not exists public.cashier_invoice_lines (  -- إضافة فقط
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  invoice_id uuid not null, product_id uuid, unit_id uuid,
  name text not null,                              -- لقطة من اسم الصنف وقت البيع
  unit text, unit_factor bigint not null default 1000,
  qty bigint not null, unit_price bigint not null,
  discount bigint not null default 0,
  total bigint not null,
  unit_cost bigint not null default 0,
  cost_milli bigint,                               -- unit_cost بأجزاء الأغورة؛ null = بلا كسر (0022)
  position smallint not null default 0,            -- ترتيب السطر كما في السلة
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);
create index if not exists cashier_invoice_lines_invoice on public.cashier_invoice_lines (shop_id, invoice_id);

-- كل دفعة داخلة أو خارجة (إضافة فقط). amount بالعملة الأساسية؛ وإن دُفعت بعملة أخرى نحفظها وسعرها.
create table if not exists public.cashier_payments (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  invoice_id uuid, customer_id uuid, supplier_id uuid, cash_session_id uuid,
  direction text not null check (direction in ('in', 'out')),
  method_id uuid, method_kind text not null check (method_kind in ('cash', 'transfer', 'credit')),
  amount bigint not null,
  fee bigint not null default 0,
  currency text not null default 'ILS',
  amount_currency bigint,                          -- المبلغ بالعملة المدفوعة
  rate bigint,                                     -- سعر الصرف × 1,000,000
  note text, device_id uuid, created_by uuid,
  number text,                                     -- رقم سند القبض لدفعة زبون من دينه (A-V0001)
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);
create index if not exists cashier_payments_invoice on public.cashier_payments (shop_id, invoice_id);

-- حركات المخزون (إضافة فقط). المخزون = مجموع qty لكل صنف.
create table if not exists public.cashier_inventory_movements (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  branch_id uuid, product_id uuid not null,
  type text not null check (type in ('opening', 'purchase', 'sale', 'sale_return', 'purchase_return',
                                     'adjustment', 'damage', 'transfer_in', 'transfer_out')),
  qty bigint not null,                             -- بالوحدة الأساسية، بالألف، بإشارة
  unit_cost bigint,                                -- تكلفة الوحدة الأساسية لحركات الدخول
  cost_milli bigint,                               -- unit_cost بأجزاء الأغورة؛ null = بلا كسر (0022)
  ref_type text, ref_id uuid,                      -- invoice | stock_count | transfer …
  expiry_date date, note text,
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);
create index if not exists cashier_movements_product on public.cashier_inventory_movements (shop_id, product_id);

create table if not exists public.cashier_stock_counts (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  branch_id uuid, status text not null default 'open' check (status in ('open', 'applied', 'cancelled')),
  diff_value bigint not null default 0, note text, applied_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

create table if not exists public.cashier_cash_sessions (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  branch_id uuid, device_id uuid,
  opened_at timestamptz not null, opening_cash bigint not null default 0,
  closed_at timestamptz,
  expected jsonb,                                   -- {method_id: مبلغ}
  counted jsonb,
  difference bigint, note text, closed_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

-- المرحلة 2: المصاريف وصافي الربح
create table if not exists public.cashier_expenses (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  branch_id uuid, category text, amount bigint not null, method_id uuid, cash_session_id uuid,
  note text, attachment_path text, spent_at timestamptz not null default now(),
  employee_id uuid, period text,                   -- للرواتب: الموظف وشهر الراتب (YYYY-MM)
  cost_center uuid,                                -- مركز التكلفة (0011)
  created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

-- المرحلة 2: سجل العمليات (من فعل ماذا) — إضافة فقط
create table if not exists public.cashier_audit_log (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  user_id uuid, device_id uuid, action text not null, entity text, entity_id uuid, data jsonb,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);

-- ---------------------------------------------------------------------------
-- محرك المزامنة على الخادم: ختم server_seq، ورفض التعديل الأقدم، ومنع نقل سجل بين المحلات
-- ---------------------------------------------------------------------------
-- آخر server_seq لكل جدول في كل محل: الجهاز يسأل سؤالًا واحدًا صغيرًا «هل من جديد؟»
-- بدل 20 طلبًا كل مرة (توفير إنترنت وبطارية).
create table if not exists public.cashier_shop_heads (
  shop_id    uuid primary key references public.cashier_shops(id) on delete cascade,
  heads      jsonb not null default '{}'::jsonb,   -- {"cashier_products": 1234, …}
  updated_at timestamptz not null default now()
);

create or replace function public.cashier_sync_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if TG_OP = 'UPDATE' then
    if NEW.shop_id is distinct from OLD.shop_id or NEW.id is distinct from OLD.id then
      raise exception 'cannot move a record between shops' using errcode = '42501';
    end if;
    if TG_ARGV[0] = 'append' then
      return null;                                  -- إضافة فقط: الموجود لا يتغيّر (بصمت)
    end if;
    if NEW.updated_at < OLD.updated_at then
      return null;                                  -- آخر تعديل يفوز: تعديل أقدم من الموجود يُتجاهل
    end if;
    if NEW.updated_at = OLD.updated_at
       and (to_jsonb(NEW) - 'server_seq' - 'server_at') = (to_jsonb(OLD) - 'server_seq' - 'server_at') then
      return null;                                  -- لا تغيير: لا نزيد server_seq بلا داعٍ
    end if;
  end if;
  -- كتابات المحل الواحد بالترتيب حتى الحفظ (commit)، فلا يفوت السحبَ سجلٌّ برقم أصغر
  perform pg_advisory_xact_lock(hashtextextended('cashier:' || NEW.shop_id::text, 0));
  NEW.server_seq := nextval('public.cashier_sync_seq');
  NEW.server_at := now();
  return NEW;
end $$;

-- بعد الحفظ الفعلي فقط (upsert يمر بـ BEFORE INSERT حتى لو انتهى تعديلًا أو تجاهلًا)
create or replace function public.cashier_sync_head() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.cashier_shop_heads as h (shop_id, heads)
  values (NEW.shop_id, jsonb_build_object(TG_TABLE_NAME, NEW.server_seq))
  on conflict (shop_id) do update
    set heads = h.heads || jsonb_build_object(TG_TABLE_NAME, greatest(NEW.server_seq, coalesce((h.heads->>TG_TABLE_NAME)::bigint, 0))),
        updated_at = now();
  return null;
end $$;

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_shops', 'lww'), ('cashier_branches', 'lww'), ('cashier_categories', 'lww'),
      ('cashier_products', 'lww'), ('cashier_product_units', 'lww'), ('cashier_product_images', 'lww'),
      ('cashier_price_history', 'append'), ('cashier_customers', 'lww'), ('cashier_customer_entries', 'append'),
      ('cashier_suppliers', 'lww'), ('cashier_supplier_entries', 'append'), ('cashier_payment_methods', 'lww'),
      ('cashier_invoices', 'lww'), ('cashier_invoice_lines', 'append'), ('cashier_payments', 'append'),
      ('cashier_inventory_movements', 'append'), ('cashier_stock_counts', 'lww'),
      ('cashier_cash_sessions', 'lww'), ('cashier_expenses', 'lww'), ('cashier_audit_log', 'append')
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
    execute format('drop policy if exists member_insert on public.%I', t.tbl);
    execute format('drop policy if exists member_update on public.%I', t.tbl);
    execute format('create policy member_select on public.%I for select to authenticated
                    using (public.cashier_is_member(shop_id))', t.tbl);
    -- محل جديد لا يُنشأ بالإدراج المباشر (لا عضو فيه بعد): بالدالة cashier_create_shop فقط
    execute format('create policy member_insert on public.%I for insert to authenticated
                    with check (public.cashier_is_member(shop_id))', t.tbl);
    if t.mode = 'lww' then
      execute format('grant update on public.%I to authenticated', t.tbl);
      execute format('create policy member_update on public.%I for update to authenticated
                      using (public.cashier_is_member(shop_id)) with check (public.cashier_is_member(shop_id))', t.tbl);
    else
      execute format('revoke update on public.%I from authenticated', t.tbl);
    end if;
    -- لا حذف فعلي لأي أحد عبر الـ API (الحذف علامة deleted)
    execute format('revoke delete on public.%I from authenticated', t.tbl);
  end loop;
end $$;

-- جداول «إضافة فقط» تُرفع بـ ON CONFLICT DO NOTHING (Prefer: resolution=ignore-duplicates)، فلا تحتاج update.

alter table public.cashier_shop_heads enable row level security;
revoke all on public.cashier_shop_heads from anon, authenticated;
grant select on public.cashier_shop_heads to authenticated;
drop policy if exists member_select on public.cashier_shop_heads;
create policy member_select on public.cashier_shop_heads for select to authenticated using (public.cashier_is_member(shop_id));

alter table public.cashier_shop_members enable row level security;
alter table public.cashier_devices enable row level security;
alter table public.cashier_licenses enable row level security;
revoke all on public.cashier_shop_members, public.cashier_devices, public.cashier_licenses from anon, authenticated;
grant select on public.cashier_shop_members, public.cashier_devices, public.cashier_licenses to authenticated;
drop policy if exists member_select on public.cashier_shop_members;
create policy member_select on public.cashier_shop_members for select to authenticated using (public.cashier_is_member(shop_id));
drop policy if exists member_select on public.cashier_devices;
create policy member_select on public.cashier_devices for select to authenticated using (public.cashier_is_member(shop_id));
drop policy if exists member_select on public.cashier_licenses;
create policy member_select on public.cashier_licenses for select to authenticated using (public.cashier_is_member(shop_id));

-- ---------------------------------------------------------------------------
-- إنشاء المحل وتسجيل الجهاز (الجهاز ينشئ المحل وهو بلا إنترنت، ثم يسجّله هنا عند أول اتصال)
-- ---------------------------------------------------------------------------
create or replace function public.cashier_create_shop(
  p_id uuid, p_name text, p_type text, p_currency text default 'ILS', p_trial_days integer default 14
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if exists (select 1 from cashier_shops where id = p_id) then
    if not cashier_is_member(p_id) then
      raise exception 'shop belongs to another account' using errcode = '42501';
    end if;
  else
    insert into cashier_shops (id, shop_id, name, shop_type, base_currency, updated_at)
    values (p_id, p_id, p_name, coalesce(p_type, 'other'), coalesce(p_currency, 'ILS'), 'epoch');
    insert into cashier_shop_members (shop_id, user_id, role) values (p_id, uid, 'owner');
    insert into cashier_licenses (shop_id, plan, trial_ends_at)
    values (p_id, 'trial', now() + make_interval(days => greatest(coalesce(p_trial_days, 14), 0)));
  end if;
  return jsonb_build_object('shop_id', p_id, 'role', cashier_role(p_id));
end $$;

-- يسجّل الجهاز ويعطيه حرفًا. يحاول الحرف المفضّل (الذي استعمله وهو بلا إنترنت) إن كان متاحًا.
create or replace function public.cashier_register_device(p_shop uuid, p_device uuid, p_name text, p_preferred text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  existing text;
  candidate text;
  n integer := 0;
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cashier-devices:' || p_shop::text, 0));
  select prefix into existing from cashier_devices where id = p_device and shop_id = p_shop;
  if existing is not null then
    update cashier_devices set last_seen_at = now(), name = coalesce(p_name, name) where id = p_device;
    return existing;
  end if;
  if p_preferred ~ '^[A-Z]{1,3}$' and not exists (select 1 from cashier_devices where shop_id = p_shop and prefix = p_preferred) then
    candidate := p_preferred;
  else
    loop
      -- 0 → A … 25 → Z، 26 → AA
      candidate := '';
      declare k integer := n + 1; r integer;
      begin
        while k > 0 loop
          r := (k - 1) % 26;
          candidate := chr(65 + r) || candidate;
          k := (k - 1) / 26;
        end loop;
      end;
      exit when not exists (select 1 from cashier_devices where shop_id = p_shop and prefix = candidate);
      n := n + 1;
    end loop;
  end if;
  insert into cashier_devices (id, shop_id, user_id, prefix, name) values (p_device, p_shop, auth.uid(), candidate, p_name);
  return candidate;
end $$;

-- المحلات التي ينتمي إليها المستخدم (للدخول من جهاز جديد)
create or replace function public.cashier_my_shops() returns table (shop_id uuid, name text, role text)
language sql stable security definer set search_path = public as $$
  select s.id, s.name, m.role from cashier_shop_members m join cashier_shops s on s.id = m.shop_id
  where m.user_id = auth.uid() and not s.deleted;
$$;

-- ---------------------------------------------------------------------------
-- كتالوج الباركود المشترك: باركود + اسم + عدد الاستخدام فقط. لا أسعار ولا كميات ولا صور ولا هوية محل.
-- ---------------------------------------------------------------------------
create table if not exists public.cashier_barcode_catalog (
  barcode     text not null check (barcode ~ '^[0-9A-Za-z-]{4,64}$'),
  name        text not null check (length(name) between 1 and 120),
  usage_count integer not null default 1,
  updated_at  timestamptz not null default now(),
  primary key (barcode, name)
);
alter table public.cashier_barcode_catalog enable row level security;
revoke all on public.cashier_barcode_catalog from anon, authenticated;

-- الاسم الأكثر استخدامًا لكل باركود مطلوب
create or replace function public.cashier_catalog_lookup(p_barcodes text[])
returns table (barcode text, name text)
language sql stable security definer set search_path = public as $$
  select distinct on (c.barcode) c.barcode, c.name
  from cashier_barcode_catalog c
  where auth.uid() is not null and c.barcode = any (p_barcodes[1:200])
  order by c.barcode, c.usage_count desc, c.updated_at desc;
$$;

-- المساهمة: [{"barcode":"…","name":"…"}] — يُستدعى عند تسمية صنف بباركود حقيقي (لا الداخلي)
create or replace function public.cashier_catalog_contribute(p_items jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  it jsonb; n integer := 0; b text; nm text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) limit 200 loop
    b := btrim(it->>'barcode');
    nm := btrim(regexp_replace(coalesce(it->>'name', ''), '\s+', ' ', 'g'));
    continue when b !~ '^[0-9A-Za-z-]{4,64}$' or length(nm) not between 1 and 120;
    insert into cashier_barcode_catalog (barcode, name) values (b, nm)
    on conflict (barcode, name) do update set usage_count = cashier_barcode_catalog.usage_count + 1, updated_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.cashier_create_shop(uuid, text, text, text, integer) from public, anon;
revoke all on function public.cashier_register_device(uuid, uuid, text, text) from public, anon;
revoke all on function public.cashier_my_shops() from public, anon;
revoke all on function public.cashier_catalog_lookup(text[]) from public, anon;
revoke all on function public.cashier_catalog_contribute(jsonb) from public, anon;
grant execute on function public.cashier_create_shop(uuid, text, text, text, integer) to authenticated;
grant execute on function public.cashier_register_device(uuid, uuid, text, text) to authenticated;
grant execute on function public.cashier_my_shops() to authenticated;
grant execute on function public.cashier_catalog_lookup(text[]) to authenticated;
grant execute on function public.cashier_catalog_contribute(jsonb) to authenticated;
grant usage on sequence public.cashier_sync_seq to authenticated;

-- ---------------------------------------------------------------------------
-- التخزين: صور الأصناف والشعار وصور فواتير الموردين. خاص؛ كل محل في مجلده <shop_id>/…
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cashier-media', 'cashier-media', false, 1048576, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;

drop policy if exists cashier_media_select on storage.objects;
drop policy if exists cashier_media_insert on storage.objects;
drop policy if exists cashier_media_update on storage.objects;
drop policy if exists cashier_media_delete on storage.objects;
create policy cashier_media_select on storage.objects for select to authenticated
  using (bucket_id = 'cashier-media' and public.cashier_is_member(public.cashier_try_uuid((storage.foldername(name))[1])));
create policy cashier_media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'cashier-media' and public.cashier_is_member(public.cashier_try_uuid((storage.foldername(name))[1])));
create policy cashier_media_update on storage.objects for update to authenticated
  using (bucket_id = 'cashier-media' and public.cashier_is_member(public.cashier_try_uuid((storage.foldername(name))[1])));
create policy cashier_media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'cashier-media' and public.cashier_is_member(public.cashier_try_uuid((storage.foldername(name))[1])));

-- ---------------------------------------------------------------------------
-- للإدارة (MakeFlow، من SQL Editor):
--   المحلات واشتراكاتها:  select s.name, l.* from cashier_licenses l join cashier_shops s on s.id = l.shop_id;
--   تفعيل محل سنة:        update cashier_licenses set plan = 'yearly', is_active = true,
--                           expires_at = now() + interval '1 year', updated_at = now() where shop_id = '…';
--   إيقاف محل:            update cashier_licenses set is_active = false, updated_at = now() where shop_id = '…';
-- ---------------------------------------------------------------------------

-- ===== 0002_invoice_line_position.sql =====
-- ترتيب سطور الفاتورة كما في السلة (للطباعة والمرتجع). لمن شغّل 0001 قبل إضافة العمود. آمن لإعادة التشغيل.
alter table public.cashier_invoice_lines add column if not exists position smallint not null default 0;

-- ===== 0003_licensing.sql =====
-- ================= دفترة كاشير — الترخيص على الخادم =================
-- يُشغَّل بعد 0001 و 0002. آمن لإعادة التشغيل.
--
-- الفكرة: الخادم هو الحَكَم. محل بلا اشتراك سارٍ (ولا تجربة سارية) يقرأ بياناته فقط، ولا يُقبل منه أي رفع.
-- فمن يعدّل كود التطبيق ليتجاوز الفحص لا يحصل على مزامنة ولا نسخ سحابي ولا جهاز ثانٍ.
--
--  * التجربة 30 يومًا، ومرتبطة بالجهاز أيضًا (cashier_device_trials): إعادة التثبيت لا تجدّدها.
--  * التفعيل: إمّا من هنا (جدول cashier_licenses) أو بكود موقَّع من MakeFlow يُسجَّل عبر cashier_license_redeem.
--  * مهلة 3 أيام بعد انتهاء الاشتراك المدفوع.
--
-- إدارة (SQL Editor):
--   تفعيل شهر:  update cashier_licenses set plan='monthly', is_active=true, expires_at=greatest(now(), coalesce(expires_at, now()), coalesce(trial_ends_at, now())) + interval '1 month', updated_at=now() where shop_id='…';
--   تفعيل سنة:  … + interval '1 year' …  plan='yearly'   (يبدأ بعد نهاية التجربة/الاشتراك الحالي، فلا تضيع أيام)
--   إيقاف محل:  update cashier_licenses set is_active=false, updated_at=now() where shop_id='…';
--   كل المحلات:  select s.name, s.phone, l.plan, l.is_active, l.trial_ends_at, l.expires_at from cashier_licenses l join cashier_shops s on s.id=l.shop_id order by l.updated_at desc;
-- =====================================================================

create table if not exists public.cashier_device_trials (
  device_key text primary key check (device_key ~ '^[0-9A-Za-z-]{8,64}$'),
  first_seen timestamptz not null default now(),
  shop_id    uuid
);
alter table public.cashier_device_trials enable row level security;
revoke all on public.cashier_device_trials from anon, authenticated;

-- هل للمحل تجربة سارية أو اشتراك سارٍ (مع مهلة 3 أيام)؟
create or replace function public.cashier_license_ok(p_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select l.is_active and greatest(coalesce(l.expires_at, 'epoch'::timestamptz) + interval '3 days',
                                    coalesce(l.trial_ends_at, 'epoch'::timestamptz)) > now()
    from cashier_licenses l where l.shop_id = p_shop), false);
$$;

create or replace function public.cashier_can_write(p_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.cashier_is_member(p_shop) and public.cashier_license_ok(p_shop);
$$;

-- الكتابة (إدراج وتعديل) في كل جداول المحل تشترط الترخيص؛ القراءة تبقى للعضو دائمًا.
do $$
declare t record;
begin
  for t in
    select * from (values
      ('cashier_shops', 'lww'), ('cashier_branches', 'lww'), ('cashier_categories', 'lww'),
      ('cashier_products', 'lww'), ('cashier_product_units', 'lww'), ('cashier_product_images', 'lww'),
      ('cashier_price_history', 'append'), ('cashier_customers', 'lww'), ('cashier_customer_entries', 'append'),
      ('cashier_suppliers', 'lww'), ('cashier_supplier_entries', 'append'), ('cashier_payment_methods', 'lww'),
      ('cashier_invoices', 'lww'), ('cashier_invoice_lines', 'append'), ('cashier_payments', 'append'),
      ('cashier_inventory_movements', 'append'), ('cashier_stock_counts', 'lww'),
      ('cashier_cash_sessions', 'lww'), ('cashier_expenses', 'lww'), ('cashier_audit_log', 'append')
    ) as x(tbl, mode)
  loop
    execute format('drop policy if exists member_insert on public.%I', t.tbl);
    execute format('create policy member_insert on public.%I for insert to authenticated
                    with check (public.cashier_can_write(shop_id))', t.tbl);
    if t.mode = 'lww' then
      execute format('drop policy if exists member_update on public.%I', t.tbl);
      execute format('create policy member_update on public.%I for update to authenticated
                      using (public.cashier_is_member(shop_id)) with check (public.cashier_can_write(shop_id))', t.tbl);
    end if;
  end loop;
end $$;

drop policy if exists cashier_media_insert on storage.objects;
create policy cashier_media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'cashier-media' and public.cashier_can_write(public.cashier_try_uuid((storage.foldername(name))[1])));
drop policy if exists cashier_media_update on storage.objects;
create policy cashier_media_update on storage.objects for update to authenticated
  using (bucket_id = 'cashier-media' and public.cashier_can_write(public.cashier_try_uuid((storage.foldername(name))[1])));

-- التجربة 30 يومًا
create or replace function public.cashier_create_shop(
  p_id uuid, p_name text, p_type text, p_currency text default 'ILS', p_trial_days integer default 30
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if exists (select 1 from cashier_shops where id = p_id) then
    if not cashier_is_member(p_id) then
      raise exception 'shop belongs to another account' using errcode = '42501';
    end if;
  else
    insert into cashier_shops (id, shop_id, name, shop_type, base_currency, updated_at)
    values (p_id, p_id, p_name, coalesce(p_type, 'other'), coalesce(p_currency, 'ILS'), 'epoch');
    insert into cashier_shop_members (shop_id, user_id, role) values (p_id, uid, 'owner');
    insert into cashier_licenses (shop_id, plan, trial_ends_at)
    values (p_id, 'trial', now() + make_interval(days => least(greatest(coalesce(p_trial_days, 30), 0), 30)));
  end if;
  return jsonb_build_object('shop_id', p_id, 'role', cashier_role(p_id));
end $$;

-- التطبيق يسأل: ما حال اشتراكي؟ (ويسجّل الجهاز: من جرّب سابقًا لا تتجدد تجربته)
create or replace function public.cashier_license_checkin(p_shop uuid, p_device_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare fs timestamptz;
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_device_key ~ '^[0-9A-Za-z-]{8,64}$' then
    insert into cashier_device_trials (device_key, shop_id) values (p_device_key, p_shop) on conflict (device_key) do nothing;
    select first_seen into fs from cashier_device_trials where device_key = p_device_key;
    update cashier_licenses set trial_ends_at = fs + interval '30 days', updated_at = now()
    where shop_id = p_shop and (trial_ends_at is null or trial_ends_at > fs + interval '30 days');
  end if;
  return (select jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                                    'trial_ends_at', l.trial_ends_at, 'server_now', now())
          from cashier_licenses l where l.shop_id = p_shop);
end $$;

-- ---------------------------------------------------------------------------
-- التحقق من توقيع Ed25519 بـ PL/pgSQL (نفس خوارزمية خادم دفترة، بأسماء هذا التطبيق)
-- ---------------------------------------------------------------------------
-- المفتاح العام لـ MakeFlow (نفسه في التطبيق: src/core/license.js). الخاص عند MakeFlow وحدها.
create or replace function public.cashier_license_pubkey() returns bytea
language sql immutable as $$ select decode('LQAGz2YjhZJjLP4/6d91+KqTvqbopt+6rH4Lhumxsqc=', 'base64') $$;

create or replace function public.cashier_ed_le(b bytea) returns numeric
language plpgsql immutable as $$
declare n numeric := 0;
begin
  for i in reverse length(b) - 1 .. 0 loop
    n := n * 256 + get_byte(b, i);
  end loop;
  return n;
end $$;

create or replace function public.cashier_ed_modpow(b numeric, e numeric, m numeric) returns numeric
language plpgsql immutable as $$
declare r numeric := 1;
begin
  b := b % m;
  while e > 0 loop
    if e % 2 = 1 then r := (r * b) % m; end if;
    b := (b * b) % m;
    e := div(e, 2);
  end loop;
  return r;
end $$;

-- جمع نقطتين على المنحنى (إحداثيات ممتدة، صيغة موحّدة تصلح للمضاعفة أيضًا)
create or replace function public.cashier_ed_add(
  x1 numeric, y1 numeric, z1 numeric, t1 numeric,
  x2 numeric, y2 numeric, z2 numeric, t2 numeric,
  out x3 numeric, out y3 numeric, out z3 numeric, out t3 numeric)
language plpgsql immutable as $$
declare
  p  constant numeric := 57896044618658097711785492504343953926634992332820282019728792003956564819949;
  d2 constant numeric := (2 * 37095705934669439343138083508754565189542113879843219016388785533085940283555) % p;
  a numeric; b numeric; c numeric; d numeric; e numeric; f numeric; g numeric; h numeric;
begin
  a := ((y1 - x1 + p) * (y2 - x2 + p)) % p;
  b := ((y1 + x1) * (y2 + x2)) % p;
  c := (((t1 * d2) % p) * t2) % p;
  d := (2 * z1 * z2) % p;
  e := (b - a + p) % p;
  f := (d - c + p) % p;
  g := (d + c) % p;
  h := (b + a) % p;
  x3 := (e * f) % p;
  y3 := (g * h) % p;
  t3 := (e * h) % p;
  z3 := (f * g) % p;
end $$;

create or replace function public.cashier_ed25519_verify(msg bytea, sig bytea, pub bytea) returns boolean
language plpgsql immutable as $$
declare
  p    constant numeric := 57896044618658097711785492504343953926634992332820282019728792003956564819949;
  d    constant numeric := 37095705934669439343138083508754565189542113879843219016388785533085940283555;
  l    constant numeric := 7237005577332262213973186563042994240857116359379907606001950938285454250989;
  sqm1 constant numeric := 19681161376707505956807079304988542015446066515923890162744021073123829784752;
  gx   constant numeric := 15112221349535400772501151409588531511454012693041857206046113283949847762202;
  gy   constant numeric := 46316835694926478169428394003475163141307993866256225615783033603165251855960;
  top  constant numeric := p + 19;   -- 2^255
  ay numeric; ax numeric; asign integer; u numeric; v numeric; v3 numeric; v7 numeric; chk numeric;
  ry numeric; rsign integer; s numeric; h numeric;
  sb integer[] := '{}'; hb integer[] := '{}';
  nax numeric; nat numeric; bt numeric;
  qx numeric := 0; qy numeric := 1; qz numeric := 1; qt numeric := 0;
  zinv numeric; x numeric; y numeric;
begin
  if msg is null or sig is null or pub is null or length(sig) <> 64 or length(pub) <> 32 then
    return false;
  end if;

  -- المفتاح العام A: فك الضغط
  ay := cashier_ed_le(pub);
  asign := get_byte(pub, 31) >> 7;
  if asign = 1 then ay := ay - top; end if;
  if ay >= p then return false; end if;
  u := (ay * ay - 1 + p) % p;
  v := (d * ay % p * ay + 1) % p;
  v3 := v * v % p * v % p;
  v7 := v3 * v3 % p * v % p;
  ax := (u * v3 % p) * cashier_ed_modpow(u * v7 % p, div(p - 5, 8), p) % p;
  chk := v * ax % p * ax % p;
  if chk = u then
    null;
  elsif chk = (p - u) % p then
    ax := ax * sqm1 % p;
  else
    return false;
  end if;
  if (ax % 2)::integer <> asign then ax := (p - ax) % p; end if;

  -- التوقيع: R (نقطة مضغوطة) ثم S
  ry := cashier_ed_le(substring(sig from 1 for 32));
  rsign := get_byte(sig, 31) >> 7;
  if rsign = 1 then ry := ry - top; end if;
  if ry >= p then return false; end if;
  s := cashier_ed_le(substring(sig from 33 for 32));
  if s >= l then return false; end if;
  h := cashier_ed_le(sha512(substring(sig from 1 for 32) || pub || msg)) % l;

  for i in 1 .. 253 loop
    sb[i] := (s % 2)::integer; s := div(s, 2);
    hb[i] := (h % 2)::integer; h := div(h, 2);
  end loop;

  -- Q = [S]B + [h](-A)، ويجب أن يساوي R
  nax := (p - ax) % p;
  nat := nax * ay % p;
  bt := gx * gy % p;
  for i in reverse 253 .. 1 loop
    select a.x3, a.y3, a.z3, a.t3 into qx, qy, qz, qt from cashier_ed_add(qx, qy, qz, qt, qx, qy, qz, qt) a;
    if sb[i] = 1 then
      select a.x3, a.y3, a.z3, a.t3 into qx, qy, qz, qt from cashier_ed_add(qx, qy, qz, qt, gx, gy, 1, bt) a;
    end if;
    if hb[i] = 1 then
      select a.x3, a.y3, a.z3, a.t3 into qx, qy, qz, qt from cashier_ed_add(qx, qy, qz, qt, nax, ay, 1, nat) a;
    end if;
  end loop;

  zinv := cashier_ed_modpow(qz, p - 2, p);
  x := qx * zinv % p;
  y := qy * zinv % p;
  return y = ry and (x % 2)::integer = rsign;
end $$;


create or replace function public.cashier_b64url(p text) returns bytea
language sql immutable as $$
  select decode(translate(p, '-_', '+/') || repeat('=', (4 - length(p) % 4) % 4), 'base64');
$$;

-- يسجّل كود تفعيل موقَّعًا (DCS-…): يتحقق من التوقيع ويمدّ الاشتراك حتى تاريخ الكود.
create or replace function public.cashier_license_redeem(p_shop uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  parts text[]; payload text; fields text[]; until timestamptz;
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_code !~ '^DCS-[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' then raise exception 'bad code' using errcode = '22023'; end if;
  parts := string_to_array(substr(p_code, 5), '.');
  payload := convert_from(cashier_b64url(parts[1]), 'UTF8');
  fields := string_to_array(payload, '|');
  if array_length(fields, 1) <> 3 or fields[2] !~ '^\d{8}$' then raise exception 'bad code' using errcode = '22023'; end if;
  if not cashier_ed25519_verify(convert_to('cashier-license-v1|' || payload, 'UTF8'), cashier_b64url(parts[2]), cashier_license_pubkey()) then
    raise exception 'bad signature' using errcode = '42501';
  end if;
  until := to_timestamp(fields[2] || ' 23:59:59', 'YYYYMMDD HH24:MI:SS');
  update cashier_licenses
  set expires_at = greatest(coalesce(expires_at, 'epoch'::timestamptz), until),
      plan = case when fields[3] = 'y' then 'yearly' else 'monthly' end,
      source = 'code', note = fields[1], updated_at = now()
  where shop_id = p_shop;
  return (select jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                                    'trial_ends_at', l.trial_ends_at, 'server_now', now())
          from cashier_licenses l where l.shop_id = p_shop);
end $$;

-- نسخة Google Play: التطبيق يبلّغ أن الاشتراك سارٍ عند Google (يُمدّ 35 يومًا في كل مرة ما دام ساريًا).
-- ملاحظة: التحقق من Google نفسها (Play Developer API) يُضاف لاحقًا؛ هذا يثق بما يقوله التطبيق.
create or replace function public.cashier_license_play(p_shop uuid, p_token text, p_plan text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if length(coalesce(p_token, '')) < 20 then raise exception 'bad token' using errcode = '22023'; end if;
  update cashier_licenses
  set expires_at = greatest(coalesce(expires_at, 'epoch'::timestamptz), now() + interval '35 days'),
      plan = case when p_plan = 'yearly' then 'yearly' else 'monthly' end,
      source = 'play', play_token = p_token, updated_at = now()
  where shop_id = p_shop;
  return (select jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                                    'trial_ends_at', l.trial_ends_at, 'server_now', now())
          from cashier_licenses l where l.shop_id = p_shop);
end $$;

revoke all on function public.cashier_license_checkin(uuid, text) from public, anon;
revoke all on function public.cashier_license_redeem(uuid, text) from public, anon;
revoke all on function public.cashier_license_play(uuid, text, text) from public, anon;
grant execute on function public.cashier_license_checkin(uuid, text) to authenticated;
grant execute on function public.cashier_license_redeem(uuid, text) to authenticated;
grant execute on function public.cashier_license_play(uuid, text, text) to authenticated;

-- ===== 0004_accounts.sql =====
-- ================= دفترة كاشير — الدخول برقم الهاتف وكلمة سر (بلا رسائل SMS) =================
-- الأجهزة تدخل الخادم مجهولة (anonymous). صاحب المحل يضيف «رقم هاتف + كلمة سر» لمحله مرة واحدة،
-- وعلى جهاز جديد يدخل بهما فيصبح الجهاز عضوًا في المحل وتنزل بياناته كاملة.
--  * كلمة السر لا تُحفظ أبدًا، بل بصمتها (bcrypt عبر pgcrypto).
--  * بعد 5 محاولات خاطئة: انتظار يبدأ بـ 30 ثانية ويتضاعف (حتى 32 دقيقة) — التخمين غير عملي.
--  * نسيت كلمة السر؟ كود إعادة تعيين من MakeFlow: توقيع Ed25519 (نفس مفتاح الاشتراك) على الرقم
--    و«رقم الطلب» المشتق من البصمة الحالية، فيصلح الكود مرة واحدة فقط.
-- آمن لإعادة التشغيل.
-- ==============================================================================================

create table if not exists public.cashier_accounts (
  phone        text primary key check (phone ~ '^[0-9]{9,15}$'),
  shop_id      uuid not null references public.cashier_shops(id) on delete cascade,
  pass_hash    text not null,
  fails        integer not null default 0,
  locked_until timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists cashier_accounts_shop on public.cashier_accounts (shop_id);
alter table public.cashier_accounts enable row level security;
revoke all on public.cashier_accounts from anon, authenticated;

-- رقم الطلب لإعادة التعيين: مشتق من البصمة الحالية (يتغير بعد كل تغيير لكلمة السر)
create or replace function public.cashier_account_request(p_hash text) returns text
language sql immutable set search_path = public, extensions as $$
  select upper(substr(encode(digest('cashier-reset-req|' || p_hash, 'sha256'), 'hex'), 1, 4) || '-' ||
               substr(encode(digest('cashier-reset-req|' || p_hash, 'sha256'), 'hex'), 5, 4));
$$;

-- صاحب المحل يحمي محله برقم وكلمة سر (أو يغيّرهما). الجهاز عضو في المحل أصلًا.
create or replace function public.cashier_account_set(p_shop uuid, p_phone text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if coalesce(cashier_role(p_shop), '') <> 'owner' then raise exception 'not the owner' using errcode = '42501'; end if;
  if p_phone !~ '^[0-9]{9,15}$' then raise exception 'bad phone' using errcode = '22023'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'short password' using errcode = '22023'; end if;
  if exists (select 1 from cashier_accounts where phone = p_phone and shop_id <> p_shop) then
    raise exception 'phone taken' using errcode = '23505';
  end if;
  delete from cashier_accounts where shop_id = p_shop and phone <> p_phone;
  insert into cashier_accounts (phone, shop_id, pass_hash)
  values (p_phone, p_shop, crypt(p_password, gen_salt('bf', 8)))
  on conflict (phone) do update set pass_hash = excluded.pass_hash, fails = 0, locked_until = null, updated_at = now();
  return jsonb_build_object('phone', p_phone);
end $$;

-- الرقم المحفوظ لمحلي (لأي جهاز عضو)
create or replace function public.cashier_account_get(p_shop uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when cashier_is_member(p_shop)
    then (select jsonb_build_object('phone', phone) from cashier_accounts where shop_id = p_shop) end;
$$;

-- الدخول من جهاز جديد: يرجع {ok, shop_id, name} أو {ok:false, reason:'bad'|'locked', wait}
-- (يرجع ولا يرمي خطأ، حتى يُحفظ عدّاد المحاولات الخاطئة)
create or replace function public.cashier_account_login(p_phone text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  a cashier_accounts%rowtype;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into a from cashier_accounts where phone = p_phone for update;
  if not found then
    perform pg_sleep(0.3);
    return jsonb_build_object('ok', false, 'reason', 'bad');
  end if;
  if a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'wait', ceil(extract(epoch from a.locked_until - now())));
  end if;
  if crypt(coalesce(p_password, ''), a.pass_hash) <> a.pass_hash then
    update cashier_accounts set fails = fails + 1,
      locked_until = case when fails + 1 >= 5 then now() + make_interval(secs => 30 * power(2, least(fails + 1 - 5, 6))) end
    where phone = p_phone;
    return jsonb_build_object('ok', false, 'reason', 'bad');
  end if;
  update cashier_accounts set fails = 0, locked_until = null where phone = p_phone;
  insert into cashier_shop_members (shop_id, user_id, role) values (a.shop_id, uid, 'owner')
  on conflict (shop_id, user_id) do nothing;
  return (select jsonb_build_object('ok', true, 'shop_id', s.id, 'name', s.name, 'shop_type', s.shop_type)
          from cashier_shops s where s.id = a.shop_id);
end $$;

-- نسيت كلمة السر (1): رقم الطلب الذي يرسله صاحب المحل لـ MakeFlow (null إن لم يكن الرقم مسجّلًا)
create or replace function public.cashier_account_reset_request(p_phone text) returns text
language sql stable security definer set search_path = public, extensions as $$
  select cashier_account_request(pass_hash) from cashier_accounts where phone = p_phone;
$$;

-- نسيت كلمة السر (2): الكود من MakeFlow + كلمة السر الجديدة
create or replace function public.cashier_account_reset(p_phone text, p_code text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a cashier_accounts%rowtype;
  sig bytea;
begin
  if length(coalesce(p_password, '')) < 6 then raise exception 'short password' using errcode = '22023'; end if;
  select * into a from cashier_accounts where phone = p_phone for update;
  if not found or coalesce(p_code, '') !~ '^DCR-[A-Za-z0-9_-]{80,90}$' then return jsonb_build_object('ok', false); end if;
  sig := cashier_b64url(substr(p_code, 5));
  if length(sig) <> 64 or not cashier_ed25519_verify(
       convert_to('cashier-reset-v1|' || p_phone || '|' || cashier_account_request(a.pass_hash), 'UTF8'), sig, cashier_license_pubkey()) then
    return jsonb_build_object('ok', false);
  end if;
  update cashier_accounts set pass_hash = crypt(p_password, gen_salt('bf', 8)), fails = 0, locked_until = null, updated_at = now()
  where phone = p_phone;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.cashier_account_set(uuid, text, text) from public, anon;
revoke all on function public.cashier_account_get(uuid) from public, anon;
revoke all on function public.cashier_account_login(text, text) from public, anon;
revoke all on function public.cashier_account_reset_request(text) from public, anon;
revoke all on function public.cashier_account_reset(text, text, text) from public, anon;
revoke all on function public.cashier_account_request(text) from public, anon, authenticated;
grant execute on function public.cashier_account_set(uuid, text, text) to authenticated;
grant execute on function public.cashier_account_get(uuid) to authenticated;
grant execute on function public.cashier_account_login(text, text) to authenticated;
grant execute on function public.cashier_account_reset_request(text) to authenticated;
grant execute on function public.cashier_account_reset(text, text, text) to authenticated;

-- ===== 0005_scale_code.sql =====
-- رقم الصنف في الميزان (PLU): ملصق الميزان (EAN-13 يبدأ بـ 20–29) فيه رقم الصنف والوزن أو السعر.
-- لمن شغّل 0001 قبل إضافة العمود. آمن لإعادة التشغيل.
alter table public.cashier_products add column if not exists scale_code text;

-- ===== 0006_shop_catalog.sql =====
-- كتالوج المحل للزبائن (رابط واتساب): صفحة عامة تعرض أصناف المحل وأسعارها فيطلب الزبون على واتساب.
-- دالة قراءة فقط، تعمل بلا تسجيل دخول (anon) لكن فقط إن شغّل صاحب المحل الكتالوج (settings.catalog.enabled).
-- لا تكلفة ولا كميات ولا زبائن ولا أي شيء غير: اسم المحل وهاتفه وعنوانه، والأصناف (اسم، سعر، وحدة، تصنيف، متوفر أم لا).
-- رابط المحل = معرّفه (UUID عشوائي من الجهاز)، فلا يُخمَّن. آمن لإعادة التشغيل.
create or replace function public.cashier_shop_catalog(p_shop uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with s as (
    select id, name, phone, address, base_currency, settings
    from cashier_shops
    where id = p_shop and not deleted and coalesce((settings->'catalog'->>'enabled')::boolean, false)
  ),
  st as (
    select product_id, sum(qty) as q from cashier_inventory_movements
    where shop_id = p_shop and exists (select 1 from s) group by product_id
  ),
  ps as (
    select p.id, p.name, p.sell_price, p.unit, p.category_id, coalesce(st.q, 0) > 0 as available
    from cashier_products p left join st on st.product_id = p.id
    where p.shop_id = p_shop and exists (select 1 from s) and not p.deleted and p.parent_id is null and p.sell_price > 0
  )
  select case when exists (select 1 from s) then jsonb_build_object(
    'name', s.name, 'phone', s.phone, 'address', s.address, 'currency', s.base_currency,
    'message', s.settings->'catalog'->>'message',
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.sort, c.name), '[]'::jsonb)
                   from cashier_categories c where c.shop_id = p_shop and not c.deleted),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'price', x.sell_price, 'unit', x.unit,
                   'category_id', x.category_id, 'available', x.available) order by x.name), '[]'::jsonb)
                 from (select * from ps
                       where ps.available or not coalesce((s.settings->'catalog'->>'hideOutOfStock')::boolean, false)
                       order by ps.name limit 3000) x)
  ) end
  from s
  union all select null where not exists (select 1 from s)
  limit 1;
$$;
revoke all on function public.cashier_shop_catalog(uuid) from public;
grant execute on function public.cashier_shop_catalog(uuid) to anon, authenticated;

-- ===== 0007_expenses_chat_warehouses.sql =====
-- المصاريف والرواتب، سند القبض، والمحادثة الداخلية والتعميمات. آمن لإعادة التشغيل.
--  * المصاريف: الموظف وشهر الراتب (للرواتب)، ومن سجّل المصروف.
--  * سند القبض: رقم لكل دفعة يستلمها المحل من زبون (A-V0001).
--  * المحادثة: رسائل أهل المحل وتعميمات صاحبه وإشعارات قراءتها — إضافة فقط.
--  * المخازن الخارجية لا تحتاج جدولًا جديدًا: المخزن سجل في cashier_branches، وحركاته تحمل branch_id.

alter table public.cashier_expenses add column if not exists employee_id uuid;
alter table public.cashier_expenses add column if not exists period text;
alter table public.cashier_expenses add column if not exists created_by uuid;
alter table public.cashier_payments add column if not exists number text;

create table if not exists public.cashier_messages (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  kind text not null default 'chat' check (kind in ('chat', 'announce', 'read')),
  from_id text,                                    -- owner | معرّف الموظف | dev:<حرف الجهاز> (محل بلا موظفين)
  from_name text,
  to_id text,                                      -- فارغ = لكل أهل المحل، أو معرّف من تُرسل له
  ref_id uuid,                                     -- لإشعار القراءة: التعميم المقروء
  body text not null default '' check (length(body) <= 2000),
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), server_seq bigint, server_at timestamptz
);

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_messages', 'append')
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
    execute format('revoke update, delete on public.%I from authenticated', t.tbl);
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
      ('cashier_messages', 'append')
    ) as x(tbl, mode)
  loop
    execute format('drop policy if exists member_insert on public.%I', t.tbl);
    execute format('create policy member_insert on public.%I for insert to authenticated
                    with check (public.cashier_can_write(shop_id))', t.tbl);
  end loop;
end $$;

-- ===== 0008_admin_panel.sql =====
-- ================= دفترة كاشير — لوحة الإدارة الموحّدة =================
-- يُشغَّل بعد 0001…0007. آمن لإعادة التشغيل.
--
-- ما هو: الدوال التي تقرأ منها وتكتب بها لوحة MakeFlow (https://makeflow.tech/apps/admin/) بدل أوامر
-- SQL اليدوية: كل المحلات واشتراكاتها، تفعيل شهر أو سنة بضغطة مع تسجيل الدفعة، الإيقاف، تاريخ الانتهاء،
-- وكلمة سر جديدة لمن نسيها.
--
-- من يدخل: حساب في Supabase Auth (بريد وكلمة سر) مذكور في جدول makeflow_admins — الجدول نفسه الذي
-- تستعمله لوحة دفترة على هذا الخادم (daftara/supabase/admin.sql)، فالحساب واحد. أجهزة المحلات تدخل
-- الخادم بدور authenticated أيضًا (مجهولة)، لذلك كل دالة هنا تتحقق بنفسها أن المنادي مدير وترفض غيره.
--
-- إعداد المدير (مرة واحدة، إن لم يُعدّ من ملف دفترة):
--   1. Supabase Studio ← Authentication ← Users ← Add user: بريدك وكلمة سر قوية، مع «Auto Confirm User».
--   2. insert into makeflow_admins (user_id, note) select id, 'اسم المدير' from auth.users where email = 'you@example.com' on conflict do nothing;
-- =====================================================================

create table if not exists public.makeflow_admins (
  user_id    uuid primary key,
  note       text,
  created_at timestamptz not null default now()
);
alter table public.makeflow_admins enable row level security;
revoke all on public.makeflow_admins from anon, authenticated;

create or replace function public.makeflow_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.makeflow_admins where user_id = auth.uid());
$$;

create or replace function public.makeflow_need_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.makeflow_is_admin() then
    raise exception 'not an admin' using errcode = '42501';
  end if;
end $$;

-- سجل العمليات: من فعل ماذا ومتى. كل دالة إدارة تغيّر شيئًا تكتب فيه سطرًا باسم المدير المنادي.
-- اسم المدير هو عمود note في makeflow_admins (يعدّله صاحبه من «الإعدادات» في اللوحة)، ويُحفظ نسخةً في
-- السطر نفسه، فيبقى السجل مقروءًا بعد إلغاء الحساب. الجدول مشترك بين دفترة وكاشير (app يميّز).
create table if not exists public.makeflow_admin_log (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  admin_id   uuid,
  admin_name text not null default '',
  app        text not null,
  action     text not null,
  target     text not null default '',
  label      text not null default '',
  details    jsonb not null default '{}'::jsonb
);
create index if not exists makeflow_admin_log_at on public.makeflow_admin_log (at desc);
alter table public.makeflow_admin_log enable row level security;
revoke all on public.makeflow_admin_log from anon, authenticated;

-- تُنادى من دوال الإدارة فقط (بعد makeflow_need_admin)
create or replace function public.makeflow_audit(p_app text, p_action text, p_target text, p_label text, p_details jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into makeflow_admin_log (admin_id, admin_name, app, action, target, label, details)
  values (auth.uid(), coalesce((select nullif(trim(note), '') from makeflow_admins where user_id = auth.uid()), 'مدير'),
          p_app, p_action, coalesce(p_target, ''), left(coalesce(p_label, ''), 200), coalesce(jsonb_strip_nulls(p_details), '{}'::jsonb));
end $$;

-- السجل (الأحدث أولًا) وأسماء المديرين. me = اسم المنادي.
create or replace function public.makeflow_admin_audit(p_limit integer) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return jsonb_build_object(
    'me', (select coalesce(nullif(trim(note), ''), '') from makeflow_admins where user_id = auth.uid()),
    'admins', (select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(nullif(trim(a.note), ''), 'مدير'), 'since', a.created_at,
                 'me', a.user_id = auth.uid()) order by a.created_at), '[]') from makeflow_admins a),
    'log', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]')
            from (select id, at, admin_id, admin_name, app, action, target, label, details
                  from makeflow_admin_log order by id desc limit least(greatest(coalesce(p_limit, 1000), 1), 5000)) x));
end $$;

-- المدير يسمّي نفسه (الاسم الذي يظهر في السجل)
create or replace function public.makeflow_admin_name(p_name text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  if length(trim(coalesce(p_name, ''))) not between 2 and 60 then raise exception 'bad name' using errcode = '22023'; end if;
  update makeflow_admins set note = trim(p_name) where user_id = auth.uid();
  return found;
end $$;

-- دفعات الاشتراك التي فُعّلت من اللوحة (الدخل). التفعيل بكود موقَّع أو من Google Play لا يمرّ من هنا.
create table if not exists public.cashier_admin_payments (
  id         bigserial primary key,
  shop_id    uuid not null references public.cashier_shops(id) on delete cascade,
  plan       text not null check (plan in ('monthly', 'yearly')),
  amount     numeric(10, 2) not null default 0 check (amount >= 0),
  paid_at    timestamptz not null default now(),
  period_from timestamptz not null,
  period_to  timestamptz not null,
  note       text not null default '' check (length(note) <= 300),
  created_by uuid
);
create index if not exists cashier_admin_payments_shop on public.cashier_admin_payments (shop_id, paid_at desc);
alter table public.cashier_admin_payments enable row level security;
revoke all on public.cashier_admin_payments from anon, authenticated;

-- كل المحلات باشتراكاتها، والدفعات، في نداء واحد
create or replace function public.cashier_admin_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return jsonb_build_object(
    'now', now(),
    'shops', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'shop_type', s.shop_type, 'phone', s.phone, 'created_at', s.created_at,
        'account_phone', (select a.phone from cashier_accounts a where a.shop_id = s.id),
        'is_active', l.is_active, 'plan', l.plan, 'trial_ends_at', l.trial_ends_at, 'expires_at', l.expires_at,
        'source', l.source, 'note', l.note, 'updated_at', l.updated_at,
        'devices', (select count(*) from cashier_devices d where d.shop_id = s.id),
        'last_seen', (select max(d.last_seen_at) from cashier_devices d where d.shop_id = s.id),
        'paid', (select coalesce(sum(p.amount), 0) from cashier_admin_payments p where p.shop_id = s.id))
        order by s.created_at desc), '[]')
      from cashier_shops s left join cashier_licenses l on l.shop_id = s.id),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'shop_id', p.shop_id, 'plan', p.plan, 'amount', p.amount, 'paid_at', p.paid_at,
        'period_to', p.period_to, 'note', p.note) order by p.paid_at desc), '[]')
      from cashier_admin_payments p));
end $$;

-- تفعيل أو تجديد: يبدأ من نهاية الاشتراك الحالي أو التجربة إن كانت سارية (فلا تضيع أيام)، ومن الآن إن
-- انتهيا. يسجّل الدفعة ويشغّل المحل إن كان موقوفًا. يرجع تاريخ الانتهاء الجديد.
create or replace function public.cashier_admin_activate(p_shop uuid, p_plan text, p_amount numeric, p_note text) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  l cashier_licenses%rowtype;
  start_at timestamptz; end_at timestamptz;
begin
  perform makeflow_need_admin();
  if p_plan not in ('monthly', 'yearly') then raise exception 'bad plan' using errcode = '22023'; end if;
  if not exists (select 1 from cashier_shops where id = p_shop) then raise exception 'no shop' using errcode = '22023'; end if;
  insert into cashier_licenses (shop_id, plan) values (p_shop, 'trial') on conflict (shop_id) do nothing;
  select * into l from cashier_licenses where shop_id = p_shop for update;
  start_at := greatest(now(), coalesce(l.expires_at, now()), coalesce(l.trial_ends_at, now()));
  end_at := start_at + case when p_plan = 'yearly' then interval '1 year' else interval '1 month' end;
  update cashier_licenses set plan = p_plan, is_active = true, expires_at = end_at, source = 'admin', updated_at = now()
  where shop_id = p_shop;
  insert into cashier_admin_payments (shop_id, plan, amount, period_from, period_to, note, created_by)
  values (p_shop, p_plan, coalesce(p_amount, 0), start_at, end_at, left(coalesce(p_note, ''), 300), auth.uid());
  perform makeflow_audit('cashier', 'shop.activate', p_shop::text, (select name from cashier_shops where id = p_shop),
    jsonb_build_object('plan', p_plan, 'amount', coalesce(p_amount, 0), 'until', end_at));
  return end_at;
end $$;

-- تعديل يدوي: {"is_active": false} يوقف المحل، {"expires_at": "2027-01-01"} يضع تاريخ الانتهاء
-- (null يمحوه)، {"trial_ends_at": …} يمدّ التجربة. ما لم يُذكر لا يتغير.
create or replace function public.cashier_admin_set(p_shop uuid, p_patch jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  update cashier_licenses set
    is_active = case when p_patch ? 'is_active' then (p_patch->>'is_active')::boolean else is_active end,
    expires_at = case when p_patch ? 'expires_at' then (p_patch->>'expires_at')::timestamptz else expires_at end,
    trial_ends_at = case when p_patch ? 'trial_ends_at' then (p_patch->>'trial_ends_at')::timestamptz else trial_ends_at end,
    updated_at = now()
  where shop_id = p_shop;
  if not found then return false; end if;
  perform makeflow_audit('cashier', 'shop.set', p_shop::text, (select name from cashier_shops where id = p_shop), p_patch);
  return true;
end $$;

-- دفعة سُجّلت خطأً: تُحذف من الدخل. تاريخ الاشتراك لا يتغير (عدّله من cashier_admin_set إن لزم).
create or replace function public.cashier_admin_payment_delete(p_id bigint) returns boolean
language plpgsql security definer set search_path = public as $$
declare p cashier_admin_payments%rowtype;
begin
  perform makeflow_need_admin();
  delete from cashier_admin_payments where id = p_id returning * into p;
  if not found then return false; end if;
  perform makeflow_audit('cashier', 'payment.delete', p.shop_id::text, (select name from cashier_shops where id = p.shop_id),
    jsonb_build_object('plan', p.plan, 'amount', p.amount));
  return true;
end $$;

-- صاحب محل نسي كلمة السر: كلمة سر مؤقتة لحسابه، ويُفك قفل المحاولات. (البديل بلا خادم: كود DCR.)
create or replace function public.cashier_admin_reset_password(p_phone text, p_password text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform makeflow_need_admin();
  if length(coalesce(p_password, '')) < 6 then raise exception 'short password' using errcode = '22023'; end if;
  update cashier_accounts set pass_hash = crypt(p_password, gen_salt('bf', 8)), fails = 0, locked_until = null, updated_at = now()
  where phone = p_phone;
  if not found then return false; end if;
  perform makeflow_audit('cashier', 'shop.password', p_phone,
    (select s.name from cashier_shops s join cashier_accounts a on a.shop_id = s.id where a.phone = p_phone), '{}');
  return true;
end $$;

revoke all on function public.makeflow_is_admin() from public, anon;
revoke all on function public.makeflow_need_admin() from public, anon, authenticated;
revoke all on function public.makeflow_audit(text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.makeflow_admin_audit(integer) from public, anon;
revoke all on function public.makeflow_admin_name(text) from public, anon;
grant execute on function public.makeflow_admin_audit(integer) to authenticated;
grant execute on function public.makeflow_admin_name(text) to authenticated;
revoke all on function public.cashier_admin_data() from public, anon;
revoke all on function public.cashier_admin_activate(uuid, text, numeric, text) from public, anon;
revoke all on function public.cashier_admin_set(uuid, jsonb) from public, anon;
revoke all on function public.cashier_admin_payment_delete(bigint) from public, anon;
revoke all on function public.cashier_admin_reset_password(text, text) from public, anon;
grant execute on function public.makeflow_is_admin() to authenticated;
grant execute on function public.cashier_admin_data() to authenticated;
grant execute on function public.cashier_admin_activate(uuid, text, numeric, text) to authenticated;
grant execute on function public.cashier_admin_set(uuid, jsonb) to authenticated;
grant execute on function public.cashier_admin_payment_delete(bigint) to authenticated;
grant execute on function public.cashier_admin_reset_password(text, text) to authenticated;

-- ===== 0009_ounce_catalog_images.sql =====
-- 1) وحدة «أوقية» (ربع كيلو): أصناف تُسعَّر وتُباع بالأوقية لا بالكيلو (بهارات، مكسرات، قهوة…).
-- 2) كتالوج المحل للزبائن: صورة الصنف إن وُجدت (اختيارية).
-- آمن لإعادة التشغيل.

alter table public.cashier_products drop constraint if exists cashier_products_unit_check;
alter table public.cashier_products add constraint cashier_products_unit_check
  check (unit in ('piece', 'meter', 'kg', 'ounce', 'gram', 'liter'));

-- هل كتالوج هذا المحل مفتوح للعموم؟ (لسياسة الصور أدناه؛ لا تكشف شيئًا غير نعم/لا)
create or replace function public.cashier_catalog_open(p_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from cashier_shops
                 where id = p_shop and not deleted and coalesce((settings->'catalog'->>'enabled')::boolean, false));
$$;
revoke all on function public.cashier_catalog_open(uuid) from public;
grant execute on function public.cashier_catalog_open(uuid) to anon, authenticated;

-- صور الأصناف فقط (<shop_id>/products/…) تُقرأ بلا تسجيل دخول، وفقط ما دام صاحب المحل مشغّلًا الكتالوج.
-- الشعار وصور فواتير الموردين وكل مجلد آخر تبقى خاصة، ولا كتابة لغير أهل المحل.
drop policy if exists cashier_media_catalog on storage.objects;
create policy cashier_media_catalog on storage.objects for select to anon
  using (bucket_id = 'cashier-media' and (storage.foldername(name))[2] = 'products'
         and public.cashier_catalog_open(public.cashier_try_uuid((storage.foldername(name))[1])));

-- الكتالوج نفسه كما في 0006، مع 'image': مسار أول صورة للصنف (أو null)
create or replace function public.cashier_shop_catalog(p_shop uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with s as (
    select id, name, phone, address, base_currency, settings
    from cashier_shops
    where id = p_shop and not deleted and coalesce((settings->'catalog'->>'enabled')::boolean, false)
  ),
  st as (
    select product_id, sum(qty) as q from cashier_inventory_movements
    where shop_id = p_shop and exists (select 1 from s) group by product_id
  ),
  im as (
    select distinct on (product_id) product_id, path from cashier_product_images
    where shop_id = p_shop and exists (select 1 from s) and not deleted and path <> ''
    order by product_id, position, created_at
  ),
  ps as (
    select p.id, p.name, p.sell_price, p.unit, p.category_id, coalesce(st.q, 0) > 0 as available, im.path as image
    from cashier_products p left join st on st.product_id = p.id left join im on im.product_id = p.id
    where p.shop_id = p_shop and exists (select 1 from s) and not p.deleted and p.parent_id is null and p.sell_price > 0
  )
  select case when exists (select 1 from s) then jsonb_build_object(
    'name', s.name, 'phone', s.phone, 'address', s.address, 'currency', s.base_currency,
    'message', s.settings->'catalog'->>'message',
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.sort, c.name), '[]'::jsonb)
                   from cashier_categories c where c.shop_id = p_shop and not c.deleted),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'price', x.sell_price, 'unit', x.unit,
                   'category_id', x.category_id, 'available', x.available, 'image', x.image) order by x.name), '[]'::jsonb)
                 from (select * from ps
                       where ps.available or not coalesce((s.settings->'catalog'->>'hideOutOfStock')::boolean, false)
                       order by ps.name limit 3000) x)
  ) end
  from s
  union all select null where not exists (select 1 from s)
  limit 1;
$$;
revoke all on function public.cashier_shop_catalog(uuid) from public;
grant execute on function public.cashier_shop_catalog(uuid) to anon, authenticated;

-- ===== 0010_accounting.sql =====
-- المحاسبة: السندات (قبض، صرف، تحويل بين الصناديق، قيد يومية) والشيكات (واردة وصادرة). آمن لإعادة التشغيل.
--  * الصناديق نفسها (خزنة، حساب بنك…) والحسابات الخاصة في cashier_shops.settings — لا جدول لها.
--  * السند يُكتب مرة واحدة؛ التعديل الوحيد المسموح لاحقًا هو الإلغاء (status = void) — كرأس الفاتورة.
--  * الشيك تتغير حالته: بانتظار ← صُرف / رجع / جُيّر / أُلغي. أثره على كشف الزبون أو التاجر قيود «إضافة فقط»
--    في cashier_customer_entries / cashier_supplier_entries تحمل payment_id = رقم الشيك.
--  * ميزان المراجعة ودفتر الأستاذ والميزانية لا تُحفظ: تُحسب على الجهاز من هذه الجداول ومن الفواتير والدفعات.

create table if not exists public.cashier_vouchers (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  number text not null,                           -- A-V0007 قبض، A-S0003 صرف، A-T0001 تحويل، A-J0002 قيد
  seq integer not null,
  type text not null check (type in ('receipt', 'payment', 'transfer', 'journal')),
  status text not null default 'final' check (status in ('final', 'void')),
  amount bigint not null check (amount >= 0),
  account text,                                   -- الصندوق: drawer أو معرّف طريقة دفع أو صندوق (للقبض: إليه، للصرف والتحويل: منه)
  to_account text,                                -- للتحويل: الصندوق المستلم
  contra text,                                    -- الحساب المقابل: owner | capital | other_income | other_expense | acc:<معرّف حساب خاص>
  party_name text check (party_name is null or length(party_name) <= 120),
  ref_table text, ref_id uuid,                    -- سند أثره المالي في سجل آخر (مصروف): expenses + رقمه
  lines jsonb,                                    -- لقيد اليومية: [{"account":"…","debit":0,"credit":0,"note":"…"}]
  note text check (note is null or length(note) <= 500),
  voucher_at timestamptz not null default now(),
  cost_center uuid,                               -- مركز التكلفة (0011)
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);

create table if not exists public.cashier_cheques (
  id uuid primary key, shop_id uuid not null references public.cashier_shops(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),   -- in شيك استلمته، out شيك أعطيته
  number text, bank text,
  amount bigint not null check (amount > 0),
  due_date date not null,
  party_type text not null default 'other' check (party_type in ('customer', 'supplier', 'other')),
  party_id uuid, party_name text,
  status text not null default 'pending' check (status in ('pending', 'cleared', 'bounced', 'endorsed', 'cancelled')),
  status_at timestamptz,
  account text,                                   -- عند الصرف: الصندوق الذي دخله المال أو خرج منه
  endorsed_to uuid, endorsed_name text,           -- التجيير: التاجر الذي أُعطي له الشيك
  note text check (note is null or length(note) <= 500),
  device_id uuid, created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted boolean not null default false, server_seq bigint, server_at timestamptz
);
create index if not exists cashier_cheques_due on public.cashier_cheques (shop_id, due_date);

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cashier_vouchers', 'lww'), ('cashier_cheques', 'lww')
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
      ('cashier_vouchers', 'lww'), ('cashier_cheques', 'lww')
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

-- ===== 0011_tax_cost_centers.sql =====
-- الضريبة ومراكز التكلفة. آمن لإعادة التشغيل.
--  * tax: ضريبة القيمة المضافة في الفاتورة (بيع، مرتجع، شراء، مرتجع شراء). جزء من total؛ صفر لمن لا يعمل بالضريبة.
--    إعداد الضريبة نفسه (النسبة، شاملة أم مضافة، رقم المشتغل المرخّص) في cashier_shops.settings.tax.
--  * cost_center: مركز التكلفة (قسم، فرع، سيارة، مشروع) لمصروف أو سند. المراكز نفسها في cashier_shops.settings.costCenters،
--    وإيراد كل مركز من تصنيفات الأصناف المربوطة به — فلا عمود في الفواتير.

alter table public.cashier_invoices add column if not exists tax bigint not null default 0;
alter table public.cashier_expenses add column if not exists cost_center uuid;
alter table public.cashier_vouchers add column if not exists cost_center uuid;

-- ===== 0012_admin_shop_password.sql =====
-- لوحة الإدارة: كلمة سر لمحل من اللوحة، سواء كان له حساب أم لا. آمن لإعادة التشغيل.
--  * محل بلا حساب (صاحبه لم يحمِ محله برقم وكلمة سر): يُنشأ حسابه بالرقم الذي يكتبه المدير.
--    جهاز صاحب المحل يجد الحساب وحده عند الفتح التالي (cashier_account_get)، فلا يُطلب منه شيء،
--    وعلى جهاز جديد يدخل بالرقم وكلمة السر فينزل محله كاملًا.
--  * محل له حساب: تتغير كلمة سره (ويتغير رقمه إن كتب المدير رقمًا آخر)، ويُفك قفل المحاولات.
-- يرجع {phone, created}.

create or replace function public.cashier_admin_shop_password(p_shop uuid, p_phone text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  old_phone text;
  new_phone text;
begin
  perform makeflow_need_admin();
  if not exists (select 1 from cashier_shops where id = p_shop) then raise exception 'no shop' using errcode = '22023'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'short password' using errcode = '22023'; end if;
  select phone into old_phone from cashier_accounts where shop_id = p_shop for update;
  new_phone := coalesce(nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), ''), old_phone);
  if new_phone is null or new_phone !~ '^[0-9]{9,15}$' then raise exception 'bad phone' using errcode = '22023'; end if;
  if exists (select 1 from cashier_accounts where phone = new_phone and shop_id <> p_shop) then
    raise exception 'phone taken' using errcode = '23505';
  end if;
  delete from cashier_accounts where shop_id = p_shop and phone <> new_phone;
  insert into cashier_accounts (phone, shop_id, pass_hash)
  values (new_phone, p_shop, crypt(p_password, gen_salt('bf', 8)))
  on conflict (phone) do update set pass_hash = excluded.pass_hash, fails = 0, locked_until = null, updated_at = now();
  perform makeflow_audit('cashier', 'shop.password', p_shop::text, (select name from cashier_shops where id = p_shop),
    jsonb_build_object('phone', new_phone, 'created', old_phone is null,
      'old_phone', case when old_phone is distinct from new_phone then old_phone end));
  return jsonb_build_object('phone', new_phone, 'created', old_phone is null);
end $$;

revoke all on function public.cashier_admin_shop_password(uuid, text, text) from public, anon;
grant execute on function public.cashier_admin_shop_password(uuid, text, text) to authenticated;

-- ===== 0013_invoice_contact.sql =====
-- جوال الزبون وعنوانه على فاتورة البيع (اختياريان): فاتورة التوصيل يأخذها المندوب بدل ورقة ثانية.
-- يُكتبان على الفاتورة نفسها ولا يغيّران بطاقة الزبون. لمن شغّل 0001 قبل إضافة العمودين. آمن لإعادة التشغيل.
alter table public.cashier_invoices add column if not exists contact_phone text;
alter table public.cashier_invoices add column if not exists contact_address text;

-- ===== 0014_orders.sql =====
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

-- ===== 0015_wholesale_price.sql =====
-- سعر الجملة: سعر ثانٍ للصنف (للوحدة الأساسية) ولعبوته (للكرتونة كاملة)، يُباع به لزبائن الجملة.
-- null = لا سعر جملة له، فيُباع بسعر المفرق حتى في فاتورة الجملة. لمن شغّل 0001 قبل إضافة العمودين. آمن لإعادة التشغيل.
alter table public.cashier_products add column if not exists wholesale_price bigint;
alter table public.cashier_product_units add column if not exists wholesale_price bigint;

-- ===== 0016_quotes_installments.sql =====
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

-- ===== 0017_loyalty.sql =====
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

-- ===== 0018_assistant_admin.sql =====
-- المساعد الذكي من لوحة الإدارة (1.31.2): الخادم يحفظ «المساعد حتى» لكل محل، ويعطي أجهزة المحل كود
-- المساعد الموقَّع عند كل مزامنة (checkin ← ai_code)، فيُفعَّل على الجهاز وحده بلا رسالة ولا كود يُلصق.

alter table public.cashier_licenses add column if not exists ai_until timestamptz;

-- p_kind: monthly_ai / yearly_ai = اشتراك شهر/سنة ومعه المساعد (يمدّ الاشتراك كما cashier_admin_activate)،
-- ai = المساعد وحده حتى نهاية الاشتراك الحالي، off = إيقاف المساعد. يرجع «المساعد حتى» (أو null).
create or replace function public.cashier_admin_ai(p_shop uuid, p_kind text, p_amount numeric, p_note text) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare l cashier_licenses%rowtype; until timestamptz;
begin
  perform makeflow_need_admin();
  if p_kind not in ('monthly_ai', 'yearly_ai', 'ai', 'off') then raise exception 'bad plan' using errcode = '22023'; end if;
  if not exists (select 1 from cashier_shops where id = p_shop) then raise exception 'no shop' using errcode = '22023'; end if;
  if p_kind in ('monthly_ai', 'yearly_ai') then
    until := cashier_admin_activate(p_shop, case when p_kind = 'yearly_ai' then 'yearly' else 'monthly' end, p_amount,
                                    left('مع المساعد الذكي' || case when coalesce(p_note, '') <> '' then ' — ' || p_note else '' end, 300));
  elsif p_kind = 'ai' then
    select * into l from cashier_licenses where shop_id = p_shop for update;
    until := l.expires_at;
    if until is null or until <= now() then raise exception 'no subscription' using errcode = 'P0001'; end if;
    if coalesce(p_amount, 0) > 0 then
      insert into cashier_admin_payments (shop_id, plan, amount, period_from, period_to, note, created_by)
      values (p_shop, coalesce(nullif(l.plan, 'trial'), 'monthly'), p_amount, now(), until,
              left('المساعد الذكي' || case when coalesce(p_note, '') <> '' then ' — ' || p_note else '' end, 300), auth.uid());
    end if;
  end if;
  update cashier_licenses set ai_until = until, updated_at = now() where shop_id = p_shop;
  perform makeflow_audit('cashier', 'shop.ai', p_shop::text, (select name from cashier_shops where id = p_shop),
    jsonb_build_object('plan', p_kind, 'amount', coalesce(p_amount, 0), 'until', until));
  return until;
end $$;

-- checkin كما كان، ومعه ai_until وكود المساعد الموقَّع لهذا الجهاز (إن كان مفتاح التوقيع على هذا الخادم)
create or replace function public.cashier_license_checkin(p_shop uuid, p_device_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare fs timestamptz; l cashier_licenses%rowtype; payload text; ai_code text := '';
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_device_key ~ '^[0-9A-Za-z-]{8,64}$' then
    insert into cashier_device_trials (device_key, shop_id) values (p_device_key, p_shop) on conflict (device_key) do nothing;
    select first_seen into fs from cashier_device_trials where device_key = p_device_key;
    update cashier_licenses set trial_ends_at = fs + interval '30 days', updated_at = now()
    where shop_id = p_shop and (trial_ends_at is null or trial_ends_at > fs + interval '30 days');
  end if;
  select * into l from cashier_licenses where shop_id = p_shop;
  if l.ai_until > now() and l.is_active is not false and p_device_key ~ '^[0-9A-Za-z-]{8,64}$'
     and to_regprocedure('public.makeflow_sign(text,text)') is not null
     and to_regprocedure('public.cashier_device_code(text)') is not null then
    begin
      execute 'select cashier_device_code($1)' into payload using p_device_key;
      payload := payload || '|' || to_char(l.ai_until at time zone 'Asia/Hebron', 'YYYYMMDD') || '|'
        || case when l.plan = 'yearly' then 'ya' else 'ma' end;
      execute 'select ''DCS-'' || makeflow_b64url(convert_to($1, ''UTF8'')) || ''.'' || makeflow_sign(''cashier'', ''cashier-license-v1|'' || $1)'
        into ai_code using payload;
    exception when others then ai_code := '';
    end;
  end if;
  return jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                            'trial_ends_at', l.trial_ends_at, 'server_now', now(),
                            'ai_until', l.ai_until, 'ai_code', coalesce(ai_code, ''));
end $$;

-- لوحة الإدارة: ai_until مع كل محل
create or replace function public.cashier_admin_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return jsonb_build_object(
    'now', now(),
    'shops', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'shop_type', s.shop_type, 'phone', s.phone, 'created_at', s.created_at,
        'account_phone', (select a.phone from cashier_accounts a where a.shop_id = s.id),
        'is_active', l.is_active, 'plan', l.plan, 'trial_ends_at', l.trial_ends_at, 'expires_at', l.expires_at,
        'ai_until', l.ai_until,
        'source', l.source, 'note', l.note, 'updated_at', l.updated_at,
        'devices', (select count(*) from cashier_devices d where d.shop_id = s.id),
        'last_seen', (select max(d.last_seen_at) from cashier_devices d where d.shop_id = s.id),
        'paid', (select coalesce(sum(p.amount), 0) from cashier_admin_payments p where p.shop_id = s.id))
        order by s.created_at desc), '[]')
      from cashier_shops s left join cashier_licenses l on l.shop_id = s.id),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'shop_id', p.shop_id, 'plan', p.plan, 'amount', p.amount, 'paid_at', p.paid_at,
        'period_to', p.period_to, 'note', p.note) order by p.paid_at desc), '[]')
      from cashier_admin_payments p));
end $$;

revoke all on function public.cashier_admin_ai(uuid, text, numeric, text) from public, anon;
grant execute on function public.cashier_admin_ai(uuid, text, numeric, text) to authenticated;
revoke all on function public.cashier_license_checkin(uuid, text) from public, anon;
grant execute on function public.cashier_license_checkin(uuid, text) to authenticated;
revoke all on function public.cashier_admin_data() from public, anon;
grant execute on function public.cashier_admin_data() to authenticated;

-- ===== 0019_quiet_shops.sql =====
-- ================= تسجيلات التجربة الفارغة (1.33.0) =================
-- 1) التطبيق لا يرفع محلًا جديدًا إلى الخادم حتى يُستعمل فعلًا (أول فاتورة بيع أو 3 أصناف أو حساب أو اشتراك).
--    هذا الملف لا يلزم لذلك؛ هو للوحة الإدارة:
-- 2) جهاز ترك محلًا فارغًا وبدأ محلًا آخر (أعاد التثبيت أو دخل بحسابه): الفارغ يُعلَّم «استُبدل» (replaced_by)
--    فتخفيه اللوحة بلا حذف شيء. الجهاز يُعرف بمفتاح الترخيص (cashier_device_trials) الذي لا يتغير بإعادة التثبيت.
-- 3) لوحة الإدارة تأخذ مع كل محل عدد فواتير البيع والأصناف و replaced_by، فتفصل المحلات الفارغة عن الحقيقية.

alter table public.cashier_device_trials add column if not exists last_shop_id uuid;
alter table public.cashier_licenses add column if not exists replaced_by uuid;

-- محل لم يُستعمل: بلا حساب، بلا فاتورة بيع، لم يُدفع له ولم يُفعَّل، وعضو واحد فقط
create or replace function public.cashier_shop_empty(p_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from cashier_accounts where shop_id = p_shop)
     and not exists (select 1 from cashier_invoices where shop_id = p_shop and type = 'sale')
     and not exists (select 1 from cashier_admin_payments where shop_id = p_shop)
     and not exists (select 1 from cashier_licenses where shop_id = p_shop and (expires_at is not null or plan <> 'trial' or is_active = false))
     and (select count(*) from cashier_shop_members where shop_id = p_shop) <= 1
$$;

-- checkin كما في 0018، ومعه: آخر محل لهذا الجهاز، وتعليم محله السابق الفارغ «استُبدل»
create or replace function public.cashier_license_checkin(p_shop uuid, p_device_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare fs timestamptz; prev uuid; l cashier_licenses%rowtype; payload text; ai_code text := '';
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_device_key ~ '^[0-9A-Za-z-]{8,64}$' then
    insert into cashier_device_trials (device_key, shop_id, last_shop_id) values (p_device_key, p_shop, p_shop) on conflict (device_key) do nothing;
    select first_seen, coalesce(last_shop_id, shop_id) into fs, prev from cashier_device_trials where device_key = p_device_key;
    update cashier_licenses set trial_ends_at = fs + interval '30 days', updated_at = now()
    where shop_id = p_shop and (trial_ends_at is null or trial_ends_at > fs + interval '30 days');
    if prev is distinct from p_shop then
      if prev is not null and cashier_shop_empty(prev) then
        update cashier_licenses set replaced_by = p_shop where shop_id = prev and replaced_by is null;
      end if;
      update cashier_device_trials set last_shop_id = p_shop where device_key = p_device_key;
    end if;
  end if;
  -- المحل يُستعمل الآن: لم يعد «مستبدلًا» (رجع إليه الجهاز)
  update cashier_licenses set replaced_by = null where shop_id = p_shop and replaced_by is not null;
  select * into l from cashier_licenses where shop_id = p_shop;
  if l.ai_until > now() and l.is_active is not false and p_device_key ~ '^[0-9A-Za-z-]{8,64}$'
     and to_regprocedure('public.makeflow_sign(text,text)') is not null
     and to_regprocedure('public.cashier_device_code(text)') is not null then
    begin
      execute 'select cashier_device_code($1)' into payload using p_device_key;
      payload := payload || '|' || to_char(l.ai_until at time zone 'Asia/Hebron', 'YYYYMMDD') || '|'
        || case when l.plan = 'yearly' then 'ya' else 'ma' end;
      execute 'select ''DCS-'' || makeflow_b64url(convert_to($1, ''UTF8'')) || ''.'' || makeflow_sign(''cashier'', ''cashier-license-v1|'' || $1)'
        into ai_code using payload;
    exception when others then ai_code := '';
    end;
  end if;
  return jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                            'trial_ends_at', l.trial_ends_at, 'server_now', now(),
                            'ai_until', l.ai_until, 'ai_code', coalesce(ai_code, ''));
end $$;

-- لوحة الإدارة: ومع كل محل عدد فواتير البيع والأصناف، و replaced_by
create or replace function public.cashier_admin_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return jsonb_build_object(
    'now', now(),
    'shops', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'shop_type', s.shop_type, 'phone', s.phone, 'created_at', s.created_at,
        'account_phone', (select a.phone from cashier_accounts a where a.shop_id = s.id),
        'is_active', l.is_active, 'plan', l.plan, 'trial_ends_at', l.trial_ends_at, 'expires_at', l.expires_at,
        'ai_until', l.ai_until, 'replaced_by', l.replaced_by,
        'source', l.source, 'note', l.note, 'updated_at', l.updated_at,
        'devices', (select count(*) from cashier_devices d where d.shop_id = s.id),
        'last_seen', (select max(d.last_seen_at) from cashier_devices d where d.shop_id = s.id),
        'sales', (select count(*) from cashier_invoices i where i.shop_id = s.id and i.type = 'sale'),
        'products', (select count(*) from cashier_products p where p.shop_id = s.id and not p.deleted),
        'paid', (select coalesce(sum(p.amount), 0) from cashier_admin_payments p where p.shop_id = s.id))
        order by s.created_at desc), '[]')
      from cashier_shops s left join cashier_licenses l on l.shop_id = s.id),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'shop_id', p.shop_id, 'plan', p.plan, 'amount', p.amount, 'paid_at', p.paid_at,
        'period_to', p.period_to, 'note', p.note) order by p.paid_at desc), '[]')
      from cashier_admin_payments p));
end $$;

revoke all on function public.cashier_shop_empty(uuid) from public, anon, authenticated;
revoke all on function public.cashier_license_checkin(uuid, text) from public, anon;
grant execute on function public.cashier_license_checkin(uuid, text) to authenticated;
revoke all on function public.cashier_admin_data() from public, anon;
grant execute on function public.cashier_admin_data() to authenticated;

-- ===== 0020_supplier_customer_link.sql =====
-- الزبون تاجر أيضًا: حساب التاجر المرتبط بزبون (تشتري منه كما تبيعه). null = تاجر فقط.
-- لمن شغّل 0001 قبل إضافة العمود. بلا هذا العمود يعمل الربط على الجهاز نفسه ولا ينتقل لبقية الأجهزة حتى يُضاف. آمن لإعادة التشغيل.
alter table public.cashier_suppliers add column if not exists customer_id uuid;

-- ===== 0021_trial_second_device.sql =====
-- جهاز ثانٍ ينضم إلى محل جديد لا يُنهي تجربته: كان جوال جرّب التطبيق قبل شهرين يدخل بحساب محل أُنشئ اليوم على
-- الحاسوب، فتُحسب تجربة المحل من أول استعمال للجوال وتنتهي على كل الأجهزة. التقصير (حتى لا تتجدد التجربة بإعادة
-- إنشاء المحل على الجهاز نفسه) يبقى للمحل الذي ليس فيه إلا هذا الجهاز.
create or replace function public.cashier_license_checkin(p_shop uuid, p_device_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare fs timestamptz; prev uuid; l cashier_licenses%rowtype; payload text; ai_code text := '';
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_device_key ~ '^[0-9A-Za-z-]{8,64}$' then
    insert into cashier_device_trials (device_key, shop_id, last_shop_id) values (p_device_key, p_shop, p_shop) on conflict (device_key) do nothing;
    select first_seen, coalesce(last_shop_id, shop_id) into fs, prev from cashier_device_trials where device_key = p_device_key;
    update cashier_licenses set trial_ends_at = fs + interval '30 days', updated_at = now()
    where shop_id = p_shop and (trial_ends_at is null
      or (trial_ends_at > fs + interval '30 days' and (select count(*) from cashier_devices where shop_id = p_shop) <= 1));
    if prev is distinct from p_shop then
      if prev is not null and cashier_shop_empty(prev) then
        update cashier_licenses set replaced_by = p_shop where shop_id = prev and replaced_by is null;
      end if;
      update cashier_device_trials set last_shop_id = p_shop where device_key = p_device_key;
    end if;
  end if;
  -- المحل يُستعمل الآن: لم يعد «مستبدلًا» (رجع إليه الجهاز)
  update cashier_licenses set replaced_by = null where shop_id = p_shop and replaced_by is not null;
  select * into l from cashier_licenses where shop_id = p_shop;
  if l.ai_until > now() and l.is_active is not false and p_device_key ~ '^[0-9A-Za-z-]{8,64}$'
     and to_regprocedure('public.makeflow_sign(text,text)') is not null
     and to_regprocedure('public.cashier_device_code(text)') is not null then
    begin
      execute 'select cashier_device_code($1)' into payload using p_device_key;
      payload := payload || '|' || to_char(l.ai_until at time zone 'Asia/Hebron', 'YYYYMMDD') || '|'
        || case when l.plan = 'yearly' then 'ya' else 'ma' end;
      execute 'select ''DCS-'' || makeflow_b64url(convert_to($1, ''UTF8'')) || ''.'' || makeflow_sign(''cashier'', ''cashier-license-v1|'' || $1)'
        into ai_code using payload;
    exception when others then ai_code := '';
    end;
  end if;
  return jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                            'trial_ends_at', l.trial_ends_at, 'server_now', now(),
                            'ai_until', l.ai_until, 'ai_code', coalesce(ai_code, ''));
end $$;

-- ===== 0022_cost_milli.sql =====
-- التكلفة بأجزاء الأغورة: علبة 144 حبة بخمسة شواكل = 3.472 أغورة للحبة، تُحفظ 3472 (ألف جزء من الأغورة) بجانب التكلفة الصحيحة.
-- null = لا كسر في التكلفة (أو كتبها جهاز بإصدار أقدم). بلا هذه الأعمدة يعمل التطبيق، ويبقى الكسر على الجهاز الذي كتبه وحده.
-- آمن لإعادة التشغيل.
alter table public.cashier_products add column if not exists cost_milli bigint;
alter table public.cashier_invoice_lines add column if not exists cost_milli bigint;
alter table public.cashier_inventory_movements add column if not exists cost_milli bigint;

-- ===== 0023_logout_freeze_delete.sql =====
-- ================= تسجيل الخروج، وتجميد الحساب وحذفه من لوحة الإدارة (1.48.0) =================
-- آمن لإعادة التشغيل.
--  * الخروج: الجهاز يترك عضوية المحل على الخادم (cashier_account_logout) بعد أن يرفع ما عليه.
--  * التجميد: is_active = false كما كان «الإيقاف» (قراءة فقط ولا رفع)، ومعه الآن: لا يدخل الحساب أي جهاز.
--  * الحذف: cashier_admin_delete_shop يحذف المحل وكل بياناته نهائيًا. دفعاته تبقى في الدخل، ويبقى سطر
--    باسمه في cashier_deleted_shops حتى تعرف أجهزته أنه حُذف، ولا ترفعه من جديد.

create table if not exists public.cashier_deleted_shops (
  shop_id    uuid primary key,
  name       text not null default '',
  phone      text,
  deleted_at timestamptz not null default now(),
  deleted_by uuid
);
alter table public.cashier_deleted_shops enable row level security;
revoke all on public.cashier_deleted_shops from anon, authenticated;

-- الدخل لا ينقص بحذف محل: الدفعات تبقى (كانت تُحذف معه)
alter table public.cashier_admin_payments drop constraint if exists cashier_admin_payments_shop_id_fkey;

create or replace function public.cashier_create_shop(
  p_id uuid, p_name text, p_type text, p_currency text default 'ILS', p_trial_days integer default 30
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if exists (select 1 from cashier_shops where id = p_id) then
    if not cashier_is_member(p_id) then
      raise exception 'shop belongs to another account' using errcode = '42501';
    end if;
  else
    -- محل حُذف من لوحة الإدارة لا يعود من جهاز ما زالت بياناته عليه (أو من نسخة احتياطية)
    if exists (select 1 from cashier_deleted_shops where shop_id = p_id) then
      raise exception 'shop deleted' using errcode = '42501';
    end if;
    insert into cashier_shops (id, shop_id, name, shop_type, base_currency, updated_at)
    values (p_id, p_id, p_name, coalesce(p_type, 'other'), coalesce(p_currency, 'ILS'), 'epoch');
    insert into cashier_shop_members (shop_id, user_id, role) values (p_id, uid, 'owner');
    insert into cashier_licenses (shop_id, plan, trial_ends_at)
    values (p_id, 'trial', now() + make_interval(days => least(greatest(coalesce(p_trial_days, 30), 0), 30)));
  end if;
  return jsonb_build_object('shop_id', p_id, 'role', cashier_role(p_id));
end $$;

create or replace function public.cashier_license_checkin(p_shop uuid, p_device_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare fs timestamptz; prev uuid; l cashier_licenses%rowtype; payload text; ai_code text := '';
begin
  -- المحل حُذف من لوحة الإدارة: جهازه يعرف ذلك فيتوقف (الإصدارات الأقدم تراه «موقوفًا»)
  if not cashier_is_member(p_shop) and exists (select 1 from cashier_deleted_shops where shop_id = p_shop) then
    return jsonb_build_object('is_active', false, 'deleted', true, 'plan', null, 'expires_at', null,
                              'trial_ends_at', null, 'server_now', now(), 'ai_until', null, 'ai_code', '');
  end if;
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_device_key ~ '^[0-9A-Za-z-]{8,64}$' then
    insert into cashier_device_trials (device_key, shop_id, last_shop_id) values (p_device_key, p_shop, p_shop) on conflict (device_key) do nothing;
    select first_seen, coalesce(last_shop_id, shop_id) into fs, prev from cashier_device_trials where device_key = p_device_key;
    update cashier_licenses set trial_ends_at = fs + interval '30 days', updated_at = now()
    where shop_id = p_shop and (trial_ends_at is null
      or (trial_ends_at > fs + interval '30 days' and (select count(*) from cashier_devices where shop_id = p_shop) <= 1));
    if prev is distinct from p_shop then
      if prev is not null and cashier_shop_empty(prev) then
        update cashier_licenses set replaced_by = p_shop where shop_id = prev and replaced_by is null;
      end if;
      update cashier_device_trials set last_shop_id = p_shop where device_key = p_device_key;
    end if;
  end if;
  -- المحل يُستعمل الآن: لم يعد «مستبدلًا» (رجع إليه الجهاز)
  update cashier_licenses set replaced_by = null where shop_id = p_shop and replaced_by is not null;
  select * into l from cashier_licenses where shop_id = p_shop;
  if l.ai_until > now() and l.is_active is not false and p_device_key ~ '^[0-9A-Za-z-]{8,64}$'
     and to_regprocedure('public.makeflow_sign(text,text)') is not null
     and to_regprocedure('public.cashier_device_code(text)') is not null then
    begin
      execute 'select cashier_device_code($1)' into payload using p_device_key;
      payload := payload || '|' || to_char(l.ai_until at time zone 'Asia/Hebron', 'YYYYMMDD') || '|'
        || case when l.plan = 'yearly' then 'ya' else 'ma' end;
      execute 'select ''DCS-'' || makeflow_b64url(convert_to($1, ''UTF8'')) || ''.'' || makeflow_sign(''cashier'', ''cashier-license-v1|'' || $1)'
        into ai_code using payload;
    exception when others then ai_code := '';
    end;
  end if;
  return jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                            'trial_ends_at', l.trial_ends_at, 'server_now', now(),
                            'ai_until', l.ai_until, 'ai_code', coalesce(ai_code, ''));
end $$;

create or replace function public.cashier_account_login(p_phone text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  a cashier_accounts%rowtype;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into a from cashier_accounts where phone = p_phone for update;
  if not found then
    perform pg_sleep(0.3);
    return jsonb_build_object('ok', false, 'reason', 'bad');
  end if;
  if a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'wait', ceil(extract(epoch from a.locked_until - now())));
  end if;
  if crypt(coalesce(p_password, ''), a.pass_hash) <> a.pass_hash then
    update cashier_accounts set fails = fails + 1,
      locked_until = case when fails + 1 >= 5 then now() + make_interval(secs => 30 * power(2, least(fails + 1 - 5, 6))) end
    where phone = p_phone;
    return jsonb_build_object('ok', false, 'reason', 'bad');
  end if;
  update cashier_accounts set fails = 0, locked_until = null where phone = p_phone;
  -- الحساب مجمّد من لوحة الإدارة: كلمة السر صحيحة، لكن لا يدخله جهاز جديد حتى يُفكّ التجميد
  if exists (select 1 from cashier_licenses where shop_id = a.shop_id and is_active = false) then
    return jsonb_build_object('ok', false, 'reason', 'frozen');
  end if;
  insert into cashier_shop_members (shop_id, user_id, role) values (a.shop_id, uid, 'owner')
  on conflict (shop_id, user_id) do nothing;
  return (select jsonb_build_object('ok', true, 'shop_id', s.id, 'name', s.name, 'shop_type', s.shop_type)
          from cashier_shops s where s.id = a.shop_id);
end $$;

-- الخروج من هذا الجهاز. لا يخرج من محل بلا حساب: لا طريق للرجوع إليه.
create or replace function public.cashier_account_logout(p_shop uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not cashier_is_member(p_shop) then return false; end if;
  if not exists (select 1 from cashier_accounts where shop_id = p_shop) then
    raise exception 'no account' using errcode = '22023';
  end if;
  delete from cashier_shop_members where shop_id = p_shop and user_id = auth.uid();
  return true;
end $$;

-- حذف محل وكل بياناته نهائيًا. p_confirm = اسم المحل كما هو (حتى لا يُحذف محل بضغطة خاطئة)، والمحل يجب أن
-- يكون مجمّدًا أولًا. الصور تُمسح سجلاتها فلا يصل إليها أحد.
create or replace function public.cashier_admin_delete_shop(p_shop uuid, p_confirm text) returns boolean
language plpgsql security definer set search_path = public as $$
declare s cashier_shops%rowtype; acc text; n_sales bigint; n_products bigint;
begin
  perform makeflow_need_admin();
  select * into s from cashier_shops where id = p_shop for update;
  if not found then return false; end if;
  if trim(coalesce(p_confirm, '')) <> trim(s.name) then raise exception 'name mismatch' using errcode = '22023'; end if;
  if not exists (select 1 from cashier_licenses where shop_id = p_shop and is_active = false) then
    raise exception 'not frozen' using errcode = '22023';
  end if;
  select phone into acc from cashier_accounts where shop_id = p_shop;
  select count(*) into n_sales from cashier_invoices where shop_id = p_shop and type = 'sale';
  select count(*) into n_products from cashier_products where shop_id = p_shop and not deleted;
  insert into cashier_deleted_shops (shop_id, name, phone, deleted_by) values (p_shop, s.name, coalesce(acc, s.phone), auth.uid())
  on conflict (shop_id) do update set name = excluded.name, phone = excluded.phone, deleted_at = now(), deleted_by = excluded.deleted_by;
  begin
    perform set_config('storage.allow_delete_query', 'true', true); -- Supabase الأحدث يمنع الحذف المباشر بدونها
    delete from storage.objects where bucket_id = 'cashier-media' and name like p_shop::text || '/%';
  exception when others then null; -- الصور لا توقف الحذف: مجلدها لا يقرؤه أحد بعد زوال العضوية
  end;
  delete from cashier_shops where id = p_shop; -- والباقي يُحذف معه (on delete cascade)
  perform makeflow_audit('cashier', 'shop.delete', p_shop::text, s.name,
    jsonb_build_object('phone', coalesce(acc, s.phone), 'sales', n_sales, 'products', n_products));
  return true;
end $$;

-- لوحة الإدارة: ومعها المحلات المحذوفة (لأسماء دفعاتها)
create or replace function public.cashier_admin_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return jsonb_build_object(
    'now', now(),
    'shops', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'shop_type', s.shop_type, 'phone', s.phone, 'created_at', s.created_at,
        'account_phone', (select a.phone from cashier_accounts a where a.shop_id = s.id),
        'is_active', l.is_active, 'plan', l.plan, 'trial_ends_at', l.trial_ends_at, 'expires_at', l.expires_at,
        'ai_until', l.ai_until, 'replaced_by', l.replaced_by,
        'source', l.source, 'note', l.note, 'updated_at', l.updated_at,
        'devices', (select count(*) from cashier_devices d where d.shop_id = s.id),
        'last_seen', (select max(d.last_seen_at) from cashier_devices d where d.shop_id = s.id),
        'sales', (select count(*) from cashier_invoices i where i.shop_id = s.id and i.type = 'sale'),
        'products', (select count(*) from cashier_products p where p.shop_id = s.id and not p.deleted),
        'paid', (select coalesce(sum(p.amount), 0) from cashier_admin_payments p where p.shop_id = s.id))
        order by s.created_at desc), '[]')
      from cashier_shops s left join cashier_licenses l on l.shop_id = s.id),
    'deleted', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.shop_id, 'name', x.name, 'phone', x.phone, 'deleted_at', x.deleted_at) order by x.deleted_at desc), '[]')
      from cashier_deleted_shops x where not exists (select 1 from cashier_shops s where s.id = x.shop_id)),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'shop_id', p.shop_id, 'plan', p.plan, 'amount', p.amount, 'paid_at', p.paid_at,
        'period_to', p.period_to, 'note', p.note) order by p.paid_at desc), '[]')
      from cashier_admin_payments p));
end $$;

revoke all on function public.cashier_account_logout(uuid) from public, anon;
grant execute on function public.cashier_account_logout(uuid) to authenticated;
revoke all on function public.cashier_admin_delete_shop(uuid, text) from public, anon;
grant execute on function public.cashier_admin_delete_shop(uuid, text) to authenticated;

-- ===== 0024_phone_otp.sql =====
-- ================= تأكيد رقم الجوال برمز SMS، واستعادة كلمة السر به (1.49.0) =================
-- آمن لإعادة التشغيل.
--  * الرمز 6 أرقام، يصلح 10 دقائق و5 محاولات، ولا يُحفظ منه إلا بصمته. يصنعه الخادم ويرسله هو عبر TweetSMS:
--    مفتاح الشركة محفوظ في cashier_sms_config ولا ترجعه أي دالة، ولا يصل إلى التطبيق ولا إلى الكود.
--  * المفتاح يُكتب من لوحة الإدارة ← الإعدادات ← «رسائل تأكيد الجوال». قبله لا يتغير شيء على أحد.
--  * استعادة كلمة السر بالرمز لرقم مؤكد فقط: رقم كُتب خطأً قد يكون لغريب، فيبقى طريق واتساب.
--  * الحدود: رمز كل دقيقة و5 في اليوم للرقم، وسقف يومي لكل الرسائل حتى لا يُستنزف الرصيد.
-- يلزم الإضافة http (موجودة في صورة Supabase). إن تعذّر تفعيلها يكتمل الملف، وتقول اللوحة ذلك.

do $$ begin
  create extension if not exists http with schema extensions;
exception when others then raise notice 'http extension is not available: %', sqlerrm;
end $$;

create table if not exists public.cashier_sms_config (
  id        boolean primary key default true check (id),
  url       text not null default 'https://tweetsms.ps/api.php/maan/sendsms',
  api_key   text not null default '',
  sender    text not null default 'MakeFlow',
  enabled   boolean not null default true,
  daily_cap integer not null default 200,
  last_ok   timestamptz,
  last_fail timestamptz,
  last_error text
);
insert into public.cashier_sms_config (id) values (true) on conflict (id) do nothing;

create table if not exists public.cashier_otps (
  id         bigint generated always as identity primary key,
  phone      text not null,
  purpose    text not null check (purpose in ('verify', 'reset')),
  shop_id    uuid not null references public.cashier_shops(id) on delete cascade,
  code_hash  text not null,
  tries      integer not null default 0,
  sent       boolean not null default false,
  used       boolean not null default false,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists cashier_otps_phone on public.cashier_otps (phone, created_at desc);
create index if not exists cashier_otps_at on public.cashier_otps (created_at);

alter table public.cashier_sms_config enable row level security;
alter table public.cashier_otps enable row level security;
revoke all on public.cashier_sms_config, public.cashier_otps from anon, authenticated;

alter table public.cashier_accounts add column if not exists verified_at timestamptz;

-- هل نستطيع إرسال رمز إلى هذا الرقم؟ جوالات فلسطين فقط (059 / 056 / 05x): غيرها يبقى كما كان
create or replace function public.cashier_otp_ready(p_phone text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_phone ~ '^97[02]5[0-9]{8}$', false)
     and exists (select 1 from cashier_sms_config where enabled and api_key <> '')
     and exists (select 1 from pg_extension where extname = 'http');
$$;

-- إرسال رسالة. يرجع null إن قبلتها الشركة، وإلا سبب الرفض (لا يرمي خطأ، ولا يكتب المفتاح في أي مكان).
create or replace function public.cashier_sms_send(p_phone text, p_text text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare c cashier_sms_config%rowtype; st integer; body text; j jsonb; err text;
begin
  select * into c from cashier_sms_config;
  begin
    perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '3');
    perform http_set_curlopt('CURLOPT_TIMEOUT_MS', '6000'); -- أقل من مهلة الطلب في Supabase (8 ثوانٍ)
    select r.status, r.content into st, body from http_post(c.url::varchar,
      ('api_key=' || urlencode(c.api_key::varchar) || '&sender=' || urlencode(c.sender::varchar) ||
       '&message=' || urlencode(p_text::varchar) || '&to=972' || substr(p_phone, 4))::varchar,
      'application/x-www-form-urlencoded'::varchar) r;
    body := trim(coalesce(body, ''));
    if st not between 200 and 299 then err := 'HTTP ' || st;
    elsif body like '{%' then
      j := body::jsonb;
      if lower(coalesce(j->>'status', '')) in ('error', 'failed', 'fail', 'false') or coalesce(j->>'code', '') like '-%' then
        err := coalesce(j->>'code', '') || ' ' || coalesce(j->>'desc', j->>'msg', 'refused');
      end if;
    elsif body !~ '^[0-9]' then err := 'unexpected reply: ' || left(body, 80); -- الصيغة القديمة: رقم موجب = قُبلت
    end if;
  exception when others then err := left(sqlerrm, 160);
  end;
  if err is not null and c.api_key <> '' then err := replace(err, c.api_key, '***'); end if;
  if err is null then update cashier_sms_config set last_ok = clock_timestamp() where id;
  else update cashier_sms_config set last_fail = clock_timestamp(), last_error = left(err, 200) where id; end if;
  return err;
end $$;

-- يصنع رمزًا ويرسله: {ok:true, wait:60} أو {ok:false, reason: off|wait|limit|failed, wait}
create or replace function public.cashier_otp_send(p_phone text, p_purpose text, p_shop uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare last_at timestamptz; n integer; total integer; code text; rid bigint; b bytea;
begin
  if not cashier_otp_ready(p_phone) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
  perform pg_advisory_xact_lock(hashtext('cashier-otp'), hashtext(p_phone)); -- ضغطتان معًا: رسالة واحدة
  delete from cashier_otps where created_at < now() - interval '2 days';
  select max(created_at) filter (where sent), count(*) into last_at, n
    from cashier_otps where phone = p_phone and created_at > now() - interval '1 day';
  if last_at > clock_timestamp() - interval '60 seconds' then
    return jsonb_build_object('ok', false, 'reason', 'wait', 'wait', ceil(60 - extract(epoch from clock_timestamp() - last_at)));
  end if;
  select count(*) into total from cashier_otps where sent and created_at > now() - interval '1 day';
  if n >= 5 or total >= (select daily_cap from cashier_sms_config) then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;
  b := gen_random_bytes(4);
  code := lpad((((get_byte(b, 0)::bigint << 24) + (get_byte(b, 1) << 16) + (get_byte(b, 2) << 8) + get_byte(b, 3)) % 1000000)::text, 6, '0');
  insert into cashier_otps (phone, purpose, shop_id, code_hash) values (p_phone, p_purpose, p_shop, crypt(code, gen_salt('bf', 6)))
  returning id into rid;
  if cashier_sms_send(p_phone, 'رمز دفترة كاشير: ' || code || E'\nلا تعطه لأحد.') is not null then
    return jsonb_build_object('ok', false, 'reason', 'failed');
  end if;
  update cashier_otps set sent = true where id = rid;
  return jsonb_build_object('ok', true, 'wait', 60);
end $$;

-- يفحص آخر رمز أُرسل: 'ok' | 'bad' | 'expired' (انتهى، أو استُعمل، أو 5 محاولات خاطئة). يرجع ولا يرمي، فيُحفظ العدّاد.
create or replace function public.cashier_otp_check(p_phone text, p_purpose text, p_shop uuid, p_code text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare o cashier_otps%rowtype;
begin
  select * into o from cashier_otps where phone = p_phone and purpose = p_purpose and shop_id = p_shop and sent
    order by id desc limit 1 for update;
  if not found or o.used or o.tries >= 5 or o.created_at < clock_timestamp() - interval '10 minutes' then return 'expired'; end if;
  if crypt(coalesce(p_code, ''), o.code_hash) <> o.code_hash then
    update cashier_otps set tries = tries + 1 where id = o.id;
    return case when o.tries + 1 >= 5 then 'expired' else 'bad' end;
  end if;
  update cashier_otps set used = true where id = o.id;
  return 'ok';
end $$;

-- الرقم المحفوظ لمحلي، وهل هو مؤكد، وهل يمكن تأكيده الآن
create or replace function public.cashier_account_get(p_shop uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when cashier_is_member(p_shop)
    then (select jsonb_build_object('phone', phone, 'verified', verified_at is not null, 'otp', cashier_otp_ready(phone))
          from cashier_accounts where shop_id = p_shop) end;
$$;

-- تأكيد رقم حساب محلي: إرسال الرمز، ثم إدخاله
create or replace function public.cashier_phone_send(p_shop uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a cashier_accounts%rowtype;
begin
  if coalesce(cashier_role(p_shop), '') <> 'owner' then raise exception 'not the owner' using errcode = '42501'; end if;
  select * into a from cashier_accounts where shop_id = p_shop;
  if not found then raise exception 'no account' using errcode = '22023'; end if;
  if a.verified_at is not null then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
  return cashier_otp_send(a.phone, 'verify', p_shop);
end $$;

create or replace function public.cashier_phone_confirm(p_shop uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a cashier_accounts%rowtype; r text;
begin
  if coalesce(cashier_role(p_shop), '') <> 'owner' then raise exception 'not the owner' using errcode = '42501'; end if;
  select * into a from cashier_accounts where shop_id = p_shop;
  if not found then raise exception 'no account' using errcode = '22023'; end if;
  if a.verified_at is not null then return jsonb_build_object('ok', true); end if;
  r := cashier_otp_check(a.phone, 'verify', p_shop, p_code);
  if r <> 'ok' then return jsonb_build_object('ok', false, 'reason', r); end if;
  update cashier_accounts set verified_at = now() where phone = a.phone and shop_id = p_shop;
  return jsonb_build_object('ok', true);
end $$;

-- نسيت كلمة السر: رمز إلى الرقم المؤكد، ثم الرمز مع كلمة السر الجديدة. (طريق واتساب يبقى لمن لا يصله الرمز)
create or replace function public.cashier_reset_send(p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a cashier_accounts%rowtype;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into a from cashier_accounts where phone = p_phone;
  if not found then return jsonb_build_object('ok', false, 'reason', 'unknown'); end if;
  if a.verified_at is null then return jsonb_build_object('ok', false, 'reason', 'unverified'); end if;
  return cashier_otp_send(a.phone, 'reset', a.shop_id);
end $$;

create or replace function public.cashier_reset_confirm(p_phone text, p_code text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare a cashier_accounts%rowtype; r text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'short password' using errcode = '22023'; end if;
  select * into a from cashier_accounts where phone = p_phone and verified_at is not null for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'expired'); end if;
  r := cashier_otp_check(a.phone, 'reset', a.shop_id, p_code);
  if r <> 'ok' then return jsonb_build_object('ok', false, 'reason', r); end if;
  update cashier_accounts set pass_hash = crypt(p_password, gen_salt('bf', 8)), fails = 0, locked_until = null, updated_at = now()
  where phone = a.phone;
  return jsonb_build_object('ok', true);
end $$;

-- لوحة الإدارة: إعداد الرسائل. المفتاح يُكتب ولا يُقرأ (آخر 4 خانات فقط).
create or replace function public.cashier_admin_sms() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return (select jsonb_build_object('has_key', api_key <> '', 'key_end', right(api_key, 4), 'sender', sender, 'enabled', enabled,
      'daily_cap', daily_cap, 'last_ok', last_ok, 'last_fail', last_fail, 'last_error', last_error,
      'http', exists (select 1 from pg_extension where extname = 'http'),
      'today', (select count(*) from cashier_otps where sent and created_at > now() - interval '1 day'),
      'verified', (select count(*) from cashier_accounts where verified_at is not null),
      'accounts', (select count(*) from cashier_accounts)) from cashier_sms_config);
end $$;

create or replace function public.cashier_admin_sms_set(p_key text, p_sender text, p_enabled boolean, p_cap integer) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  if trim(coalesce(p_key, '')) <> '' and trim(p_key) !~ '^[A-Za-z0-9_.-]{16,200}$' then raise exception 'bad key' using errcode = '22023'; end if;
  if trim(coalesce(p_sender, '')) = '' then raise exception 'no sender' using errcode = '22023'; end if;
  update cashier_sms_config set api_key = coalesce(nullif(trim(coalesce(p_key, '')), ''), api_key), sender = trim(p_sender),
    enabled = coalesce(p_enabled, enabled), daily_cap = least(greatest(coalesce(p_cap, daily_cap), 1), 5000)
  where id; -- Supabase (safeupdate) يرفض UPDATE بلا WHERE في طلبات الواجهة
  perform makeflow_audit('cashier', 'sms.set', '', '', jsonb_build_object('key', trim(coalesce(p_key, '')) <> '', 'sender', trim(p_sender), 'enabled', p_enabled, 'cap', p_cap));
  return true;
end $$;

-- رسالة تجربة من اللوحة: null = قُبلت، أو سبب الرفض كما قالته الشركة
create or replace function public.cashier_admin_sms_test(p_phone text) returns text
language plpgsql security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  if coalesce(p_phone, '') !~ '^97[02]5[0-9]{8}$' then raise exception 'bad phone' using errcode = '22023'; end if;
  if not exists (select 1 from pg_extension where extname = 'http') then return 'http extension is not enabled'; end if;
  return cashier_sms_send(p_phone, 'رسالة تجربة من دفترة كاشير: الإرسال يعمل.');
end $$;

-- لوحة الإدارة: ومع كل محل هل أكّد صاحبه رقمه
create or replace function public.cashier_admin_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return jsonb_build_object(
    'now', now(),
    'shops', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'shop_type', s.shop_type, 'phone', s.phone, 'created_at', s.created_at,
        'account_phone', (select a.phone from cashier_accounts a where a.shop_id = s.id),
        'phone_verified', (select a.verified_at is not null from cashier_accounts a where a.shop_id = s.id),
        'is_active', l.is_active, 'plan', l.plan, 'trial_ends_at', l.trial_ends_at, 'expires_at', l.expires_at,
        'ai_until', l.ai_until, 'replaced_by', l.replaced_by,
        'source', l.source, 'note', l.note, 'updated_at', l.updated_at,
        'devices', (select count(*) from cashier_devices d where d.shop_id = s.id),
        'last_seen', (select max(d.last_seen_at) from cashier_devices d where d.shop_id = s.id),
        'sales', (select count(*) from cashier_invoices i where i.shop_id = s.id and i.type = 'sale'),
        'products', (select count(*) from cashier_products p where p.shop_id = s.id and not p.deleted),
        'paid', (select coalesce(sum(p.amount), 0) from cashier_admin_payments p where p.shop_id = s.id))
        order by s.created_at desc), '[]')
      from cashier_shops s left join cashier_licenses l on l.shop_id = s.id),
    'deleted', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.shop_id, 'name', x.name, 'phone', x.phone, 'deleted_at', x.deleted_at) order by x.deleted_at desc), '[]')
      from cashier_deleted_shops x where not exists (select 1 from cashier_shops s where s.id = x.shop_id)),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'shop_id', p.shop_id, 'plan', p.plan, 'amount', p.amount, 'paid_at', p.paid_at,
        'period_to', p.period_to, 'note', p.note) order by p.paid_at desc), '[]')
      from cashier_admin_payments p));
end $$;

revoke all on function public.cashier_otp_ready(text), public.cashier_sms_send(text, text), public.cashier_otp_send(text, text, uuid),
  public.cashier_otp_check(text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.cashier_phone_send(uuid), public.cashier_phone_confirm(uuid, text), public.cashier_reset_send(text),
  public.cashier_reset_confirm(text, text, text), public.cashier_admin_sms(), public.cashier_admin_sms_set(text, text, boolean, integer),
  public.cashier_admin_sms_test(text) from public, anon;
grant execute on function public.cashier_phone_send(uuid), public.cashier_phone_confirm(uuid, text), public.cashier_reset_send(text),
  public.cashier_reset_confirm(text, text, text), public.cashier_admin_sms(), public.cashier_admin_sms_set(text, text, boolean, integer),
  public.cashier_admin_sms_test(text) to authenticated;

-- ===== 0025_invoice_notes.sql =====
-- ملاحظات فاتورة البيع: {"memo": "ملاحظة على الفاتورة كلها", "lines": {"0": "ملاحظة على السطر الأول"}}، أو null بلا ملاحظات.
-- ملاحظات الأصناف على الفاتورة لا على سطورها: السطور إضافة فقط لا يُعاد رفعها، والفاتورة تُرفع من جديد وحدها بعد تحديث الخادم.
-- آمن لإعادة التشغيل.
alter table public.cashier_invoices add column if not exists notes jsonb;

-- ===== 0026_serials.sql =====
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

-- ===== 0027_catalog_variants.sql =====
-- 0027 — كتالوج واتساب والمقاسات والألوان: الموديل (صنف تحته مقاسات) بلا مخزون بنفسه،
-- فيظهر «متوفرًا» ما دام في مقاساته أو ألوانه كمية. لا جديد لمن لا يستعمل المقاسات.
-- (الأعمدة parent_id و variant و expiry_date موجودة منذ 0001.)
-- آمن لإعادة التشغيل.

create or replace function public.cashier_shop_catalog(p_shop uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with s as (
    select id, name, phone, address, base_currency, settings
    from cashier_shops
    where id = p_shop and not deleted and coalesce((settings->'catalog'->>'enabled')::boolean, false)
  ),
  mv as (
    select product_id, sum(qty) as q from cashier_inventory_movements
    where shop_id = p_shop and exists (select 1 from s) group by product_id
  ),
  -- كمية الموديل = مجموع الموجود من مقاساته (والصنف العادي كميته وحده)
  st as (
    select coalesce(k.parent_id, k.id) as product_id, sum(case when k.parent_id is null then mv.q else greatest(mv.q, 0) end) as q
    from mv join cashier_products k on k.id = mv.product_id and k.shop_id = p_shop and not k.deleted
    group by 1
  ),
  im as (
    select distinct on (product_id) product_id, path from cashier_product_images
    where shop_id = p_shop and exists (select 1 from s) and not deleted and path <> ''
    order by product_id, position, created_at
  ),
  ps as (
    select p.id, p.name, p.sell_price, p.unit, p.category_id, coalesce(st.q, 0) > 0 as available, im.path as image
    from cashier_products p left join st on st.product_id = p.id left join im on im.product_id = p.id
    where p.shop_id = p_shop and exists (select 1 from s) and not p.deleted and p.parent_id is null and p.sell_price > 0
  )
  select case when exists (select 1 from s) then jsonb_build_object(
    'name', s.name, 'phone', s.phone, 'address', s.address, 'currency', s.base_currency,
    'message', s.settings->'catalog'->>'message',
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.sort, c.name), '[]'::jsonb)
                   from cashier_categories c where c.shop_id = p_shop and not c.deleted),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'price', x.sell_price, 'unit', x.unit,
                   'category_id', x.category_id, 'available', x.available, 'image', x.image) order by x.name), '[]'::jsonb)
                 from (select * from ps
                       where ps.available or not coalesce((s.settings->'catalog'->>'hideOutOfStock')::boolean, false)
                       order by ps.name limit 3000) x)
  ) end
  from s
  union all select null where not exists (select 1 from s)
  limit 1;
$$;
revoke all on function public.cashier_shop_catalog(uuid) from public;
grant execute on function public.cashier_shop_catalog(uuid) to anon, authenticated;

-- ===== 0028_customer_prices.sql =====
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

-- ===== 0029_supplier_orders.sql =====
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

-- ===== 0030_shop_groups.sql =====
-- ================= عدة محلات لصاحب واحد (1.61.0) =================
-- آمن لإعادة التشغيل.
--  * المجموعة: محل رئيسي (root) ومعه محلات صاحبه. الرئيسي له حساب (رقم وكلمة سر)، والفرع قد لا يكون له:
--    يُدخل من المجموعة، أو يُعطى حسابًا خاصًا به لمن يديره (فلا يرى غيره).
--  * من يرى المجموعة: جهاز عضو في أحد محلاتها كتب كلمة سر المحل الرئيسي مرة (cashier_group_unlock).
--    كلمة سر الفرع وحدها لا تفتح المجموعة: مدير الفرع لا يرى مبيعات باقي المحلات.
--  * كل محل على الجهاز له جلسة مستقلة (auth.uid مختلف)، فالانتقال بينها برمز يُستعمل مرة خلال 10 دقائق.

create table if not exists public.cashier_group_shops (
  shop_id  uuid primary key references public.cashier_shops(id) on delete cascade,
  root_id  uuid not null references public.cashier_shops(id) on delete cascade,
  added_at timestamptz not null default now()
);
create index if not exists cashier_group_shops_root on public.cashier_group_shops (root_id);

create table if not exists public.cashier_group_access (
  user_id    uuid not null,
  root_id    uuid not null references public.cashier_shops(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, root_id)
);

create table if not exists public.cashier_group_tokens (
  hash       text primary key,
  root_id    uuid not null references public.cashier_shops(id) on delete cascade,
  target     uuid references public.cashier_shops(id) on delete cascade,  -- المحل الذي يُدخل، أو null = ضمّ محل إلى المجموعة
  expires_at timestamptz not null
);

alter table public.cashier_group_shops enable row level security;
alter table public.cashier_group_access enable row level security;
alter table public.cashier_group_tokens enable row level security;
revoke all on public.cashier_group_shops, public.cashier_group_access, public.cashier_group_tokens from anon, authenticated;

create or replace function public.cashier_group_root(p_shop uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce((select root_id from cashier_group_shops where shop_id = p_shop), p_shop);
$$;

create or replace function public.cashier_group_ok(p_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select cashier_is_member(p_shop)
     and exists (select 1 from cashier_group_access where user_id = auth.uid() and root_id = cashier_group_root(p_shop));
$$;

-- كلمة سر المحل الرئيسي، مرة لكل جهاز. نفس قفل المحاولات الخاطئة في تسجيل الدخول.
create or replace function public.cashier_group_unlock(p_shop uuid, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare root uuid; a cashier_accounts%rowtype;
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  root := cashier_group_root(p_shop);
  select * into a from cashier_accounts where shop_id = root for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_account'); end if;
  if a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'wait', ceil(extract(epoch from a.locked_until - now())));
  end if;
  if crypt(coalesce(p_password, ''), a.pass_hash) <> a.pass_hash then
    update cashier_accounts set fails = fails + 1,
      locked_until = case when fails + 1 >= 5 then now() + make_interval(secs => 30 * power(2, least(fails + 1 - 5, 6))) end
    where shop_id = root;
    return jsonb_build_object('ok', false, 'reason', 'bad');
  end if;
  update cashier_accounts set fails = 0, locked_until = null where shop_id = root;
  insert into cashier_group_access (user_id, root_id) values (auth.uid(), root) on conflict do nothing;
  return jsonb_build_object('ok', true, 'root', root);
end $$;

-- محلات المجموعة: open = هل فُتحت على هذا الجهاز. بلا فتح يُعرف فقط أن هذا المحل فرع واسم الرئيسي.
create or replace function public.cashier_group_list(p_shop uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare root uuid;
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  root := cashier_group_root(p_shop);
  if not cashier_group_ok(p_shop) then
    return jsonb_build_object('open', false, 'root', root, 'branch', root <> p_shop,
      'account', exists (select 1 from cashier_accounts where shop_id = root),
      -- في المحل الرئيسي فقط: مدير الفرع لا يُقال له كم محلًا عند صاحبه
      'size', case when root = p_shop then (select count(*) from cashier_group_shops where root_id = root) else 0 end);
  end if;
  return jsonb_build_object('open', true, 'root', root, 'branch', root <> p_shop, 'account', true, 'shops', (
    select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'type', s.shop_type, 'currency', s.base_currency,
        'root', s.id = root, 'phone', (select phone from cashier_accounts a where a.shop_id = s.id),
        'active', (select is_active from cashier_licenses l where l.shop_id = s.id)) order by (s.id = root) desc, s.name), '[]'::jsonb)
    from cashier_shops s where s.id = root or s.id in (select shop_id from cashier_group_shops where root_id = root)));
end $$;

-- أرقام كل محل في فترة: من السجلات المرفوعة فقط (ما لم يرفعه جهاز بلا إنترنت يظهر حين يُرفع).
create or replace function public.cashier_group_summary(p_shop uuid, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare root uuid;
begin
  if not cashier_group_ok(p_shop) then raise exception 'group is locked' using errcode = '42501'; end if;
  root := cashier_group_root(p_shop);
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'currency', s.base_currency, 'root', s.id = root,
      'sales', i.sales, 'returns', i.returns, 'count', i.n, 'profit', i.profit, 'credit', i.credit,
      'cash', p.cash, 'app', p.app, 'expenses', e.total, 'owed', c.total, 'owing', d.total, 'last_sale', i2.at)
      order by (s.id = root) desc, s.name), '[]'::jsonb)
    from cashier_shops s
    cross join lateral (
      select coalesce(sum(total) filter (where type = 'sale'), 0) sales,
             coalesce(sum(total) filter (where type = 'sale_return'), 0) returns,
             count(*) filter (where type = 'sale') n,
             coalesce(sum(case when type = 'sale' then total - tax - cost_total - fee_total else -(total - tax - cost_total) end), 0) profit,
             coalesce(sum(case when type = 'sale' then total - paid else -(total - paid) end), 0) credit
      from cashier_invoices x where x.shop_id = s.id and x.type in ('sale', 'sale_return') and x.status = 'final' and not x.deleted
        and x.created_at >= p_from and x.created_at < p_to) i
    cross join lateral (select max(created_at) at from cashier_invoices x where x.shop_id = s.id and x.type = 'sale' and not x.deleted) i2
    cross join lateral (
      select coalesce(sum(case when direction = 'in' then amount else -amount end) filter (where method_kind = 'cash'), 0) cash,
             coalesce(sum(case when direction = 'in' then amount else -amount end) filter (where method_kind = 'transfer'), 0) app
      from cashier_payments x where x.shop_id = s.id and x.supplier_id is null and x.created_at >= p_from and x.created_at < p_to) p
    cross join lateral (select coalesce(sum(amount), 0) total from cashier_expenses x
      where x.shop_id = s.id and not x.deleted and x.spent_at >= p_from and x.spent_at < p_to) e
    cross join lateral (select coalesce(sum(greatest(b, 0)), 0) total from (select sum(n.amount) b from cashier_customer_entries n
      join cashier_customers k on k.id = n.customer_id and k.shop_id = s.id and not k.deleted where n.shop_id = s.id group by n.customer_id) q) c
    cross join lateral (select coalesce(sum(greatest(b, 0)), 0) total from (select sum(n.amount) b from cashier_supplier_entries n
      join cashier_suppliers k on k.id = n.supplier_id and k.shop_id = s.id and not k.deleted where n.shop_id = s.id group by n.supplier_id) q) d
    where s.id = root or s.id in (select shop_id from cashier_group_shops where root_id = root));
end $$;

-- رمز يُستعمل مرة: p_target = محل في المجموعة ندخله، أو null = لضمّ محل آخر إليها.
create or replace function public.cashier_group_token(p_shop uuid, p_target uuid default null) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare root uuid; t text;
begin
  if not cashier_group_ok(p_shop) then raise exception 'group is locked' using errcode = '42501'; end if;
  root := cashier_group_root(p_shop);
  if p_target is not null and p_target <> root
     and not exists (select 1 from cashier_group_shops where shop_id = p_target and root_id = root) then
    raise exception 'not in the group' using errcode = '42501';
  end if;
  delete from cashier_group_tokens where expires_at < now();
  t := encode(gen_random_bytes(24), 'hex');
  insert into cashier_group_tokens (hash, root_id, target, expires_at)
  values (encode(digest(t, 'sha256'), 'hex'), root, p_target, now() + interval '10 minutes');
  return t;
end $$;

-- يضمّ محلي إلى المجموعة التي أُخذ منها الرمز.
create or replace function public.cashier_group_join(p_shop uuid, p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare g uuid; mine uuid;
begin
  if coalesce(cashier_role(p_shop), '') <> 'owner' then raise exception 'not the owner' using errcode = '42501'; end if;
  delete from cashier_group_tokens where hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and target is null and expires_at > now() returning root_id into g;
  if g is null then return jsonb_build_object('ok', false, 'reason', 'expired'); end if;
  select root_id into mine from cashier_group_shops where shop_id = p_shop;
  if (mine is not null and mine <> g) or (g <> p_shop and exists (select 1 from cashier_group_shops where root_id = p_shop and shop_id <> p_shop)) then
    return jsonb_build_object('ok', false, 'reason', 'other_group');
  end if;
  if (select count(*) from cashier_group_shops where root_id = g) >= 40 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
  insert into cashier_group_shops (shop_id, root_id) values (g, g) on conflict (shop_id) do nothing;
  insert into cashier_group_shops (shop_id, root_id) values (p_shop, g) on conflict (shop_id) do update set root_id = excluded.root_id;
  insert into cashier_group_access (user_id, root_id) values (auth.uid(), g) on conflict do nothing;
  return jsonb_build_object('ok', true, 'root', g);
end $$;

-- يدخل هذا الجهاز محلًا من المجموعة (بلا كلمة سره): الجواب كجواب cashier_account_login.
create or replace function public.cashier_group_enter(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare t cashier_group_tokens%rowtype;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  delete from cashier_group_tokens where hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and target is not null and expires_at > now() returning * into t;
  if t.hash is null then return jsonb_build_object('ok', false, 'reason', 'expired'); end if;
  if exists (select 1 from cashier_licenses where shop_id = t.target and is_active = false) then
    return jsonb_build_object('ok', false, 'reason', 'frozen');
  end if;
  insert into cashier_shop_members (shop_id, user_id, role) values (t.target, auth.uid(), 'owner') on conflict (shop_id, user_id) do nothing;
  insert into cashier_group_access (user_id, root_id) values (auth.uid(), t.root_id) on conflict do nothing;
  return (select jsonb_build_object('ok', true, 'shop_id', s.id, 'name', s.name, 'shop_type', s.shop_type, 'root', t.root_id,
      'phone', (select phone from cashier_accounts a where a.shop_id = s.id))
    from cashier_shops s where s.id = t.target);
end $$;

-- يفصل محلًا عن المجموعة (باعه صاحبه مثلًا). بلا حساب له لا يُفصل: لا يبقى طريق للرجوع إليه.
create or replace function public.cashier_group_leave(p_shop uuid, p_target uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare root uuid;
begin
  if not cashier_group_ok(p_shop) then raise exception 'group is locked' using errcode = '42501'; end if;
  root := cashier_group_root(p_shop);
  if p_target = root then return jsonb_build_object('ok', false, 'reason', 'root'); end if;
  if not exists (select 1 from cashier_group_shops where shop_id = p_target and root_id = root) then return jsonb_build_object('ok', true); end if;
  if not exists (select 1 from cashier_accounts where shop_id = p_target) then return jsonb_build_object('ok', false, 'reason', 'no_account'); end if;
  delete from cashier_group_shops where shop_id = p_target;
  delete from cashier_group_shops where shop_id = root and not exists (select 1 from cashier_group_shops where root_id = root and shop_id <> root);
  return jsonb_build_object('ok', true);
end $$;

-- الخروج من محل: فرع بلا حساب يُرجع إليه من المجموعة، فيُسمح بالخروج منه.
create or replace function public.cashier_account_logout(p_shop uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare root uuid;
begin
  if not cashier_is_member(p_shop) then return false; end if;
  root := cashier_group_root(p_shop);
  if not exists (select 1 from cashier_accounts where shop_id in (p_shop, root)) then
    raise exception 'no account' using errcode = '22023';
  end if;
  delete from cashier_shop_members where shop_id = p_shop and user_id = auth.uid();
  delete from cashier_group_access where user_id = auth.uid() and root_id = root;
  return true;
end $$;

do $$
declare f text;
begin
  foreach f in array array['cashier_group_root(uuid)', 'cashier_group_ok(uuid)', 'cashier_group_unlock(uuid,text)', 'cashier_group_list(uuid)',
    'cashier_group_summary(uuid,timestamptz,timestamptz)', 'cashier_group_token(uuid,uuid)', 'cashier_group_join(uuid,text)',
    'cashier_group_enter(text)', 'cashier_group_leave(uuid,uuid)', 'cashier_account_logout(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke execute on function public.cashier_group_root(uuid) from authenticated;
revoke execute on function public.cashier_group_ok(uuid) from authenticated;

-- ===== 0031_shared_invoices.sql =====
-- ================= فاتورة واحدة في دفترين (1.62.0) =================
-- آمن لإعادة التشغيل.
--  * التاجر يرسل فاتورة بيع إلى زبونه برابط فيه رمز (12 حرفًا). من معه الرمز يراها ويؤكد ما وصله منها، ولو بلا تطبيق.
--  * زبون عنده التطبيق يُدخلها دفتره (take): تصير له وحده، ويُربط محله بهذا الزبون عند التاجر (cashier_shop_partners)،
--    ففواتيره التالية من هذا التاجر تصله في التطبيق بلا رابط.
--  * لا يُقرأ الجدول مباشرة: كل شيء من الدوال. doc فيها ما على الفاتورة المطبوعة فقط (بلا تكلفة ولا ربح).

create table if not exists public.cashier_shared_invoices (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  from_shop   uuid not null references public.cashier_shops(id) on delete cascade,
  invoice_id  uuid not null,
  customer_id uuid,
  to_shop     uuid references public.cashier_shops(id) on delete set null,
  doc         jsonb not null,
  status      text not null default 'sent' check (status in ('sent', 'answered', 'cancelled')),
  answer      jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (from_shop, invoice_id)
);
create index if not exists cashier_shared_to on public.cashier_shared_invoices (to_shop, created_at desc) where to_shop is not null;
create index if not exists cashier_shared_from on public.cashier_shared_invoices (from_shop, updated_at desc);

create table if not exists public.cashier_shop_partners (
  from_shop   uuid not null references public.cashier_shops(id) on delete cascade,
  customer_id uuid not null,
  to_shop     uuid not null references public.cashier_shops(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (from_shop, customer_id)
);

alter table public.cashier_shared_invoices enable row level security;
alter table public.cashier_shop_partners enable row level security;
revoke all on public.cashier_shared_invoices, public.cashier_shop_partners from anon, authenticated;

-- رمز بلا حروف تلتبس (0 O 1 I L U): 30 حرفًا في 12 خانة
create or replace function public.cashier_share_code() returns text
language plpgsql volatile security definer set search_path = public, extensions as $$
declare b bytea; a constant text := '23456789ABCDEFGHJKMNPQRSTVWXYZ'; c text := '';
begin
  while length(c) < 12 loop
    b := gen_random_bytes(16);
    for i in 0..15 loop
      if get_byte(b, i) < 240 and length(c) < 12 then c := c || substr(a, get_byte(b, i) % 30 + 1, 1); end if; -- 240 = 8×30: بلا انحياز
    end loop;
  end loop;
  return c;
end $$;

-- التاجر: يرسل فاتورة (أو يعيد إرسالها فيبقى رمزها). الزبون المربوط بمحل تصله في التطبيق.
create or replace function public.cashier_share_send(p_shop uuid, p_invoice uuid, p_customer uuid, p_doc jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s cashier_shared_invoices%rowtype; dest uuid;
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_doc is null or jsonb_typeof(p_doc->'lines') is distinct from 'array' or jsonb_array_length(p_doc->'lines') not between 1 and 300
     or pg_column_size(p_doc) > 100000 then
    raise exception 'bad document' using errcode = '22023';
  end if;
  select * into s from cashier_shared_invoices where from_shop = p_shop and invoice_id = p_invoice;
  if found then
    if s.status = 'cancelled' then update cashier_shared_invoices set status = 'sent', answer = null, updated_at = now() where id = s.id; s.status := 'sent'; end if;
    return jsonb_build_object('ok', true, 'code', s.code, 'status', s.status, 'linked', s.to_shop is not null);
  end if;
  if (select count(*) from cashier_shared_invoices where from_shop = p_shop and created_at > now() - interval '1 day') >= 1000 then
    return jsonb_build_object('ok', false, 'reason', 'many');
  end if;
  select to_shop into dest from cashier_shop_partners where from_shop = p_shop and customer_id = p_customer;
  insert into cashier_shared_invoices (code, from_shop, invoice_id, customer_id, to_shop, doc)
    values (cashier_share_code(), p_shop, p_invoice, p_customer, dest, p_doc)
    on conflict (from_shop, invoice_id) do update set updated_at = now()
    returning * into s;
  return jsonb_build_object('ok', true, 'code', s.code, 'status', s.status, 'linked', s.to_shop is not null);
end $$;

-- أُلغيت الفاتورة عند التاجر: لا يُدخلها أحد بعد ذلك، ومن أدخلها يرى أنها أُلغيت.
create or replace function public.cashier_share_cancel(p_shop uuid, p_invoice uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  update cashier_shared_invoices set status = 'cancelled', updated_at = now() where from_shop = p_shop and invoice_id = p_invoice and status <> 'cancelled';
  return found;
end $$;

-- صفحة الرابط (بلا حساب). رصيد الزبون (balance) لا يظهر هنا: يراه المحل المربوط في تطبيقه فقط.
create or replace function public.cashier_share_open(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('doc', doc - 'balance', 'status', status, 'answer', answer, 'taken', to_shop is not null, 'at', created_at)
  from cashier_shared_invoices where code = upper(p_code) and created_at > now() - interval '180 days';
$$;

-- المحل الذي وصلته: يأخذها إلى دفتره، ويُربط بالتاجر.
create or replace function public.cashier_share_take(p_shop uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s cashier_shared_invoices%rowtype;
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  select * into s from cashier_shared_invoices where code = upper(p_code) and created_at > now() - interval '180 days' for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
  if s.from_shop = p_shop then return jsonb_build_object('ok', false, 'reason', 'own'); end if;
  if s.to_shop is not null and s.to_shop <> p_shop then return jsonb_build_object('ok', false, 'reason', 'taken'); end if;
  if s.status = 'cancelled' then return jsonb_build_object('ok', false, 'reason', 'cancelled'); end if;
  if s.to_shop is null then
    update cashier_shared_invoices set to_shop = p_shop, updated_at = now() where id = s.id;
    if s.customer_id is not null then
      insert into cashier_shop_partners (from_shop, customer_id, to_shop) values (s.from_shop, s.customer_id, p_shop)
        on conflict (from_shop, customer_id) do nothing; -- زبون مربوط بمحل لا يحوّله رابط أُعيد إرساله
    end if;
  end if;
  return jsonb_build_object('ok', true, 'code', s.code, 'from', s.from_shop, 'doc', s.doc, 'status', s.status, 'answer', s.answer, 'at', s.created_at);
end $$;

-- ما وصل فعلًا. من التطبيق: المحل الذي أخذها، ويصحّح جوابه. من الرابط بلا تطبيق: مرة واحدة.
create or replace function public.cashier_share_answer(p_code text, p_answer jsonb, p_shop uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s cashier_shared_invoices%rowtype;
begin
  if p_answer is null or jsonb_typeof(p_answer) <> 'object' or pg_column_size(p_answer) > 30000 then raise exception 'bad answer' using errcode = '22023'; end if;
  select * into s from cashier_shared_invoices where code = upper(p_code) and created_at > now() - interval '180 days' for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
  if s.status = 'cancelled' then return jsonb_build_object('ok', false, 'reason', 'cancelled'); end if;
  if s.to_shop is not null then
    if p_shop is distinct from s.to_shop or not cashier_is_member(p_shop) then return jsonb_build_object('ok', false, 'reason', 'taken'); end if;
  elsif s.status = 'answered' then return jsonb_build_object('ok', false, 'reason', 'answered');
  end if;
  update cashier_shared_invoices set status = 'answered', answer = p_answer, updated_at = now() where id = s.id;
  return jsonb_build_object('ok', true);
end $$;

-- الجديد للمحل: ما وصله وما أرسله وحاله (90 يومًا)، وزبائنه المربوطون بمحلاتهم. p_since: ما تغيّر بعد آخر سؤال فقط.
create or replace function public.cashier_share_news(p_shop uuid, p_since timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := greatest(coalesce(p_since, '-infinity'), now() - interval '90 days');
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  return jsonb_build_object('now', now() - interval '10 seconds',
    'inbox', coalesce((select jsonb_agg(jsonb_build_object('code', x.code, 'from', x.from_shop, 'doc', x.doc, 'status', x.status, 'answer', x.answer, 'at', x.created_at) order by x.created_at desc)
      from (select * from cashier_shared_invoices where to_shop = p_shop and updated_at > since order by created_at desc limit 60) x), '[]'::jsonb),
    'sent', coalesce((select jsonb_agg(jsonb_build_object('invoice_id', x.invoice_id, 'code', x.code, 'status', x.status, 'answer', x.answer, 'linked', x.to_shop is not null,
        'to', (select left(name, 80) from cashier_shops where id = x.to_shop), 'at', x.updated_at) order by x.updated_at desc)
      from (select * from cashier_shared_invoices where from_shop = p_shop and updated_at > since order by updated_at desc limit 200) x), '[]'::jsonb),
    'partners', coalesce((select jsonb_agg(jsonb_build_object('customer_id', customer_id, 'at', created_at)) from cashier_shop_partners where from_shop = p_shop), '[]'::jsonb));
end $$;

-- يوقف وصول فواتير تاجر (من جهة المحل)، أو إرسالها إلى زبون (من جهة التاجر).
create or replace function public.cashier_share_stop(p_shop uuid, p_from uuid default null, p_customer uuid default null) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_from is not null then delete from cashier_shop_partners where from_shop = p_from and to_shop = p_shop;
  else delete from cashier_shop_partners where from_shop = p_shop and customer_id = p_customer; end if;
  return found;
end $$;

do $$
declare f text;
begin
  foreach f in array array['cashier_share_code()', 'cashier_share_send(uuid,uuid,uuid,jsonb)', 'cashier_share_cancel(uuid,uuid)', 'cashier_share_open(text)',
    'cashier_share_take(uuid,text)', 'cashier_share_answer(text,jsonb,uuid)', 'cashier_share_news(uuid,timestamptz)', 'cashier_share_stop(uuid,uuid,uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke execute on function public.cashier_share_code() from authenticated;
grant execute on function public.cashier_share_open(text) to anon;
grant execute on function public.cashier_share_answer(text, jsonb, uuid) to anon;

-- ===== 0032_assistant_daily.sql =====
-- ================= باقة أسئلة يومية للمساعد الذكي من لوحة الإدارة (1.63.0) =================
-- آمن لإعادة التشغيل. لأي محل، ولو كان في التجربة أو بلا اشتراك: لا تمسّ الاشتراك ولا تُسجَّل دفعة.
--  ai_daily: null = لا باقة (10 أسئلة مجانية لكل جهاز)، 11–200 = أسئلة المحل كله في اليوم، 0 = بلا حد.
--  ai_daily_until: آخر موعدها، أو null = حتى تُلغى من اللوحة.
-- العدّ والحد في وسيط المساعد (site/ai/)، ويعرف الباقة من checkin بجلسة المحل نفسه.

alter table public.cashier_licenses add column if not exists ai_daily integer;
alter table public.cashier_licenses add column if not exists ai_daily_until timestamptz;

create or replace function public.cashier_admin_ai_daily(p_shop uuid, p_daily integer, p_until timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  if p_daily is not null and p_daily <> 0 and p_daily not between 11 and 200 then raise exception 'bad count' using errcode = '22023'; end if;
  if p_daily is not null and p_until <= now() then raise exception 'bad date' using errcode = '22023'; end if;
  if not exists (select 1 from cashier_shops where id = p_shop) then raise exception 'no shop' using errcode = '22023'; end if;
  insert into cashier_licenses (shop_id, plan) values (p_shop, 'trial') on conflict (shop_id) do nothing;
  update cashier_licenses set ai_daily = p_daily, ai_daily_until = case when p_daily is not null then p_until end, updated_at = now()
  where shop_id = p_shop;
  perform makeflow_audit('cashier', 'shop.ai_daily', p_shop::text, (select name from cashier_shops where id = p_shop),
    jsonb_build_object('daily', p_daily, 'until', case when p_daily is not null then p_until end));
  return true;
end $$;

-- checkin كما في 0023، ومعه ai_daily (الباقة السارية الآن، أو null)
create or replace function public.cashier_license_checkin(p_shop uuid, p_device_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare fs timestamptz; prev uuid; l cashier_licenses%rowtype; payload text; ai_code text := '';
begin
  -- المحل حُذف من لوحة الإدارة: جهازه يعرف ذلك فيتوقف (الإصدارات الأقدم تراه «موقوفًا»)
  if not cashier_is_member(p_shop) and exists (select 1 from cashier_deleted_shops where shop_id = p_shop) then
    return jsonb_build_object('is_active', false, 'deleted', true, 'plan', null, 'expires_at', null,
                              'trial_ends_at', null, 'server_now', now(), 'ai_until', null, 'ai_code', '');
  end if;
  if not cashier_is_member(p_shop) then raise exception 'not a member' using errcode = '42501'; end if;
  if p_device_key ~ '^[0-9A-Za-z-]{8,64}$' then
    insert into cashier_device_trials (device_key, shop_id, last_shop_id) values (p_device_key, p_shop, p_shop) on conflict (device_key) do nothing;
    select first_seen, coalesce(last_shop_id, shop_id) into fs, prev from cashier_device_trials where device_key = p_device_key;
    update cashier_licenses set trial_ends_at = fs + interval '30 days', updated_at = now()
    where shop_id = p_shop and (trial_ends_at is null
      or (trial_ends_at > fs + interval '30 days' and (select count(*) from cashier_devices where shop_id = p_shop) <= 1));
    if prev is distinct from p_shop then
      if prev is not null and cashier_shop_empty(prev) then
        update cashier_licenses set replaced_by = p_shop where shop_id = prev and replaced_by is null;
      end if;
      update cashier_device_trials set last_shop_id = p_shop where device_key = p_device_key;
    end if;
  end if;
  -- المحل يُستعمل الآن: لم يعد «مستبدلًا» (رجع إليه الجهاز)
  update cashier_licenses set replaced_by = null where shop_id = p_shop and replaced_by is not null;
  select * into l from cashier_licenses where shop_id = p_shop;
  if l.ai_until > now() and l.is_active is not false and p_device_key ~ '^[0-9A-Za-z-]{8,64}$'
     and to_regprocedure('public.makeflow_sign(text,text)') is not null
     and to_regprocedure('public.cashier_device_code(text)') is not null then
    begin
      execute 'select cashier_device_code($1)' into payload using p_device_key;
      payload := payload || '|' || to_char(l.ai_until at time zone 'Asia/Hebron', 'YYYYMMDD') || '|'
        || case when l.plan = 'yearly' then 'ya' else 'ma' end;
      execute 'select ''DCS-'' || makeflow_b64url(convert_to($1, ''UTF8'')) || ''.'' || makeflow_sign(''cashier'', ''cashier-license-v1|'' || $1)'
        into ai_code using payload;
    exception when others then ai_code := '';
    end;
  end if;
  return jsonb_build_object('is_active', l.is_active, 'plan', l.plan, 'expires_at', l.expires_at,
                            'trial_ends_at', l.trial_ends_at, 'server_now', now(),
                            'ai_until', l.ai_until, 'ai_code', coalesce(ai_code, ''),
                            'ai_daily', case when l.ai_daily_until is null or l.ai_daily_until > now() then l.ai_daily end);
end $$;

-- لوحة الإدارة كما في 0024، ومع كل محل باقته
create or replace function public.cashier_admin_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform makeflow_need_admin();
  return jsonb_build_object(
    'now', now(),
    'shops', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'shop_type', s.shop_type, 'phone', s.phone, 'created_at', s.created_at,
        'account_phone', (select a.phone from cashier_accounts a where a.shop_id = s.id),
        'phone_verified', (select a.verified_at is not null from cashier_accounts a where a.shop_id = s.id),
        'is_active', l.is_active, 'plan', l.plan, 'trial_ends_at', l.trial_ends_at, 'expires_at', l.expires_at,
        'ai_until', l.ai_until, 'ai_daily', l.ai_daily, 'ai_daily_until', l.ai_daily_until, 'replaced_by', l.replaced_by,
        'source', l.source, 'note', l.note, 'updated_at', l.updated_at,
        'devices', (select count(*) from cashier_devices d where d.shop_id = s.id),
        'last_seen', (select max(d.last_seen_at) from cashier_devices d where d.shop_id = s.id),
        'sales', (select count(*) from cashier_invoices i where i.shop_id = s.id and i.type = 'sale'),
        'products', (select count(*) from cashier_products p where p.shop_id = s.id and not p.deleted),
        'paid', (select coalesce(sum(p.amount), 0) from cashier_admin_payments p where p.shop_id = s.id))
        order by s.created_at desc), '[]')
      from cashier_shops s left join cashier_licenses l on l.shop_id = s.id),
    'deleted', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.shop_id, 'name', x.name, 'phone', x.phone, 'deleted_at', x.deleted_at) order by x.deleted_at desc), '[]')
      from cashier_deleted_shops x where not exists (select 1 from cashier_shops s where s.id = x.shop_id)),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'shop_id', p.shop_id, 'plan', p.plan, 'amount', p.amount, 'paid_at', p.paid_at,
        'period_to', p.period_to, 'note', p.note) order by p.paid_at desc), '[]')
      from cashier_admin_payments p));
end $$;

revoke all on function public.cashier_admin_ai_daily(uuid, integer, timestamptz) from public, anon;
grant execute on function public.cashier_admin_ai_daily(uuid, integer, timestamptz) to authenticated;
revoke all on function public.cashier_license_checkin(uuid, text) from public, anon;
grant execute on function public.cashier_license_checkin(uuid, text) to authenticated;
revoke all on function public.cashier_admin_data() from public, anon;
grant execute on function public.cashier_admin_data() to authenticated;

-- ===== 0033_extra_codes.sql =====
-- أكثر من باركود للصنف الواحد: قائمة أرقام غير باركوده الأول (["7290…", "6281…"]) أو null. آمن لإعادة التشغيل.
alter table public.cashier_products add column if not exists extra_codes jsonb;

-- ===== 0034_uncosted_sales.sql =====
-- 0034 — ربح المحلات بلا ما لا تُعرف تكلفته: سطر تكلفته صفر معناه «لا نعرف كم كلّف» لا «مجاني» (كما في src/domain/costing.js).
--   تكلفته مما حدّده صاحب المحل (settings.itemCosts، بتكلفة يوم البيع: d وh)، وإلا من بطاقة صنفه، وإلا لا يدخل الربح ويُعاد وحده في «uncosted».
-- آمن لإعادة التشغيل. لا يغيّر أي سجل.

-- مثل normalizeArabic في src/domain/product.js: مفتاح الاسم في settings.itemCosts.
create or replace function public.cashier_norm_name(t text) returns text language sql immutable parallel safe set search_path = pg_catalog as $$
  select btrim(regexp_replace(lower(translate(regexp_replace(coalesce(t, ''), '[\u064B-\u065F\u0670\u0640]', '', 'g'),
    'أإآٱةىؤئ٠١٢٣٤٥٦٧٨٩', 'ااااهيوي0123456789')), '\s+', ' ', 'g'))
$$;

-- لكل فاتورة فيها سطر بلا تكلفة: cost ما ينقص تكلفتها، وunknown منه ما لا تُعرف تكلفته (صافي ثمنه، فربحه صفر).
create or replace function public.cashier_missing_costs(p_shop uuid, p_from timestamptz, p_to timestamptz)
returns table (invoice_id uuid, cost numeric, unknown numeric)
language sql stable security definer set search_path = public as $$
  with book as (
    select b.key, v.n, v.e->>'d' d,
           case when jsonb_typeof(v.e->'c') = 'number' and (v.e->>'c')::numeric > 0 then (v.e->>'c')::numeric end c,
           case when jsonb_typeof(v.e->'m') = 'number' and (v.e->>'m')::numeric between 0 and 10000 then (v.e->>'m')::numeric end m
    from cashier_shops s, jsonb_each(case when jsonb_typeof(s.settings->'itemCosts') = 'object' then s.settings->'itemCosts' else '{}'::jsonb end) b,
      jsonb_array_elements(jsonb_build_array(b.value) || case when jsonb_typeof(b.value->'h') = 'array' then b.value->'h' else '[]'::jsonb end) with ordinality v(e, n)
    where s.id = p_shop and jsonb_typeof(b.value) = 'object' and jsonb_typeof(v.e) = 'object'
  ), bare as (
    select l.invoice_id, l.product_id, l.qty, to_char(i.created_at at time zone 'Asia/Hebron', 'YYYY-MM-DD') as day, coalesce(nullif(l.unit_factor, 0), 1000)::numeric factor,
           case when i.subtotal > 0 then round(greatest(l.total, 0)::numeric * (i.total - i.tax) / i.subtotal) else 0 end net,
           case when l.product_id is null then cashier_norm_name(l.name) end norm,
           case when p.currency is null or i.currency is null or p.currency = i.currency then
             case when p.cost_milli > 0 and round(p.cost_milli / 1000.0) = p.cost_price then p.cost_milli else p.cost_price * 1000 end end card
    from cashier_invoices i
    join cashier_invoice_lines l on l.shop_id = p_shop and l.invoice_id = i.id
    left join cashier_products p on p.id = l.product_id and p.shop_id = p_shop
    where i.shop_id = p_shop and i.type in ('sale', 'sale_return') and i.status = 'final' and not i.deleted
      and i.created_at >= p_from and i.created_at < p_to and coalesce(l.unit_cost, 0) = 0 and coalesce(l.cost_milli, 0) = 0
  ), known as (
    select x.invoice_id, x.net, case
        when b.c is not null then round(x.qty * b.c * case when x.product_id is null then 1 else x.factor / 1000 end / 1000)
        when b.m is not null then x.net - round(x.net * b.m / 10000)
        when x.card > 0 then round(x.qty * x.card * x.factor / 1000000000)
        when x.norm ~ '^توصيل( |$)' then 0 end cost
    from bare x left join lateral (
      select k.c, k.m from book k where k.key = case when x.product_id is null then 'n:' || x.norm else 'p:' || x.product_id end and (k.c is not null or k.m is not null)
      order by (k.d is null or x.day >= k.d) desc, case when k.d is null or x.day >= k.d then k.n else -k.n end limit 1) b on true
  )
  select k.invoice_id, sum(coalesce(k.cost, k.net)), sum(case when k.cost is null then k.net else 0 end) from known k group by k.invoice_id
$$;
revoke all on function public.cashier_missing_costs(uuid, timestamptz, timestamptz) from public, anon, authenticated;

-- أرقام كل محل في فترة: من السجلات المرفوعة فقط (ما لم يرفعه جهاز بلا إنترنت يظهر حين يُرفع).
create or replace function public.cashier_group_summary(p_shop uuid, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare root uuid;
begin
  if not cashier_group_ok(p_shop) then raise exception 'group is locked' using errcode = '42501'; end if;
  root := cashier_group_root(p_shop);
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'currency', s.base_currency, 'root', s.id = root,
      'sales', i.sales, 'returns', i.returns, 'count', i.n, 'profit', i.profit, 'uncosted', i.uncosted, 'credit', i.credit,
      'cash', p.cash, 'app', p.app, 'expenses', e.total, 'owed', c.total, 'owing', d.total, 'last_sale', i2.at)
      order by (s.id = root) desc, s.name), '[]'::jsonb)
    from cashier_shops s
    cross join lateral (
      select coalesce(sum(total) filter (where type = 'sale'), 0) sales,
             coalesce(sum(total) filter (where type = 'sale_return'), 0) returns,
             count(*) filter (where type = 'sale') n,
             coalesce(sum(case when type = 'sale' then total - tax - cost_total - fee_total - coalesce(u.cost, 0) else -(total - tax - cost_total - coalesce(u.cost, 0)) end), 0) profit,
             coalesce(sum(case when type = 'sale' then u.unknown else -u.unknown end), 0) uncosted,
             coalesce(sum(case when type = 'sale' then total - paid else -(total - paid) end), 0) credit
      from cashier_invoices x left join cashier_missing_costs(s.id, p_from, p_to) u on u.invoice_id = x.id
      where x.shop_id = s.id and x.type in ('sale', 'sale_return') and x.status = 'final' and not x.deleted
        and x.created_at >= p_from and x.created_at < p_to) i
    cross join lateral (select max(created_at) at from cashier_invoices x where x.shop_id = s.id and x.type = 'sale' and not x.deleted) i2
    cross join lateral (
      select coalesce(sum(case when direction = 'in' then amount else -amount end) filter (where method_kind = 'cash'), 0) cash,
             coalesce(sum(case when direction = 'in' then amount else -amount end) filter (where method_kind = 'transfer'), 0) app
      from cashier_payments x where x.shop_id = s.id and x.supplier_id is null and x.created_at >= p_from and x.created_at < p_to) p
    cross join lateral (select coalesce(sum(amount), 0) total from cashier_expenses x
      where x.shop_id = s.id and not x.deleted and x.spent_at >= p_from and x.spent_at < p_to) e
    cross join lateral (select coalesce(sum(greatest(b, 0)), 0) total from (select sum(n.amount) b from cashier_customer_entries n
      join cashier_customers k on k.id = n.customer_id and k.shop_id = s.id and not k.deleted where n.shop_id = s.id group by n.customer_id) q) c
    cross join lateral (select coalesce(sum(greatest(b, 0)), 0) total from (select sum(n.amount) b from cashier_supplier_entries n
      join cashier_suppliers k on k.id = n.supplier_id and k.shop_id = s.id and not k.deleted where n.shop_id = s.id group by n.supplier_id) q) d
    where s.id = root or s.id in (select shop_id from cashier_group_shops where root_id = root));
end $$;

-- ===== 0035_unit_ml.sql =====
-- وحدة «مل»: صنف يُشترى باللتر ويُباع مجزأً (أدوية بيطرية، عطور، منظفات). المخزون بالمل واللتر عبوة 1000.
alter table public.cashier_products drop constraint if exists cashier_products_unit_check;
alter table public.cashier_products add constraint cashier_products_unit_check
  check (unit in ('piece', 'meter', 'kg', 'ounce', 'gram', 'liter', 'ml'));

select 'دفترة كاشير: تم تجهيز الخادم ✓' as result;
