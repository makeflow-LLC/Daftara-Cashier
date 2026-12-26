-- وحدة «مل»: صنف يُشترى باللتر ويُباع مجزأً (أدوية بيطرية، عطور، منظفات). المخزون بالمل واللتر عبوة 1000.
alter table public.cashier_products drop constraint if exists cashier_products_unit_check;
alter table public.cashier_products add constraint cashier_products_unit_check
  check (unit in ('piece', 'meter', 'kg', 'ounce', 'gram', 'liter', 'ml'));
