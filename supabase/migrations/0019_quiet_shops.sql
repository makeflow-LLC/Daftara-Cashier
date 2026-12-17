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
