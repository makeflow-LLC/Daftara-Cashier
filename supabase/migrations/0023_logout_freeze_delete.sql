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
