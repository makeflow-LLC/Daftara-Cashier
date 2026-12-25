-- 0033 — ربح المحلات بلا ما لا تُعرف تكلفته: سطر تكلفته صفر معناه «لا نعرف كم كلّف» لا «مجاني» (كما في src/domain/costing.js).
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
