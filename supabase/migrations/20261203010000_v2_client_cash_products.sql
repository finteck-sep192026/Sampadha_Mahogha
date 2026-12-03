-- Client products for Cash: the six Cash Segment products replace LC, MC, SC and FC on the Add
-- client form and in Admin → Subscriptions → Product prices.
--   Telugu Titans · Mega Cap · Large Cap · Mid Cap · Small Cap · Micro Cap
-- They are stored by name, like the Multi products (Bronze … Rhodium), so applications, emails and
-- approvals show the name. The list itself is CLIENT_CASH_PRODUCTS in Sampadha-v2/role-app.js.
-- A price already set for LC, MC or SC moves to Large Cap, Mid Cap or Small Cap. FC is dropped.
-- On 3 Dec 2026 no application used LC, MC, SC or FC and none of them had a price.
-- Apply this before publishing the site that offers the new names, so their prices can be set.

insert into v2.product_prices (product, segment, price_annual, sort_order) values
  ('Telugu Titans', 'Cash', null, 10),
  ('Mega Cap', 'Cash', null, 15),
  ('Large Cap', 'Cash', (select price_annual from v2.product_prices where product = 'LC'), 20),
  ('Mid Cap', 'Cash', (select price_annual from v2.product_prices where product = 'MC'), 25),
  ('Small Cap', 'Cash', (select price_annual from v2.product_prices where product = 'SC'), 30),
  ('Micro Cap', 'Cash', null, 35)
on conflict (product) do nothing;

delete from v2.product_prices where product in ('LC', 'MC', 'SC', 'FC');
