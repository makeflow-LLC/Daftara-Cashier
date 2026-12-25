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
