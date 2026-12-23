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
