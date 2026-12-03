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
