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
