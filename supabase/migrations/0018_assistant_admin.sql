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
