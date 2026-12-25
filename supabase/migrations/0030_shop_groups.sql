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
