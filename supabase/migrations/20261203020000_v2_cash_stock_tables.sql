-- Cash Segment stock tables. For each Cash product (TT, MGC, LC, MC, SC, MIC) and frequency
-- (Monthly, Quarterly, Half-Yearly) the analyst keeps one stock list per period:
--   1. At the period's month end: Excel 1, each stock (NSE symbol) with its month-end price.
--   2. On the next working day, after buying: Excel 2, the same stocks with the price paid.
--   3. Every evening the nse-prices Edge Function reads NSE's free end-of-day file and stores the
--      closing price of each stock in a list still being held, so the table shows its return.
-- A list is held from its list date (the last day of its period month) for one month (Monthly),
-- three (Quarterly) or six (Half-Yearly), when the next list replaces it. A finished list shows
-- the close of its last trading day, not today's.
-- Quarterly lists are made at the end of March, June, September and December; half-yearly lists
-- at the end of March and September.
-- Only the Research Analyst and Admin read or write these, through the functions below; the
-- Edge Function writes NSE prices with the service role.

create table v2.cash_portfolios (
  id uuid primary key default gen_random_uuid(),
  product text not null check (product in ('TT', 'MGC', 'LC', 'MC', 'SC', 'MIC')),
  frequency text not null check (frequency in ('Monthly', 'Quarterly', 'Half-Yearly')),
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  list_file text not null,
  list_uploaded_by uuid references v2.profiles (id) on delete set null,
  list_uploaded_at timestamptz not null default now(),
  buy_date date,
  buy_file text,
  buy_uploaded_by uuid references v2.profiles (id) on delete set null,
  buy_uploaded_at timestamptz,
  unique (product, frequency, period),
  constraint cash_portfolios_period_month check (
    frequency = 'Monthly'
    or (frequency = 'Quarterly' and right(period, 2) in ('03', '06', '09', '12'))
    or (frequency = 'Half-Yearly' and right(period, 2) in ('03', '09')))
);

create table v2.cash_portfolio_stocks (
  portfolio_id uuid not null references v2.cash_portfolios (id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z0-9][A-Z0-9&._-]{0,19}$'),
  row_no int not null,
  month_end_price numeric(14, 2) not null check (month_end_price > 0),
  buy_price numeric(14, 2) check (buy_price > 0),
  primary key (portfolio_id, symbol)
);
create index cash_portfolio_stocks_symbol_idx on v2.cash_portfolio_stocks (symbol);

-- NSE closing prices, only for stocks in a list. trade_date is the date inside NSE's file.
create table v2.nse_closes (
  symbol text not null,
  trade_date date not null,
  close_price numeric(14, 2) not null check (close_price > 0),
  series text not null,
  primary key (symbol, trade_date)
);
-- A stock looked for in NSE's file of that day and not there (a wrong symbol, or not traded).
create table v2.nse_not_found (
  symbol text not null,
  trade_date date not null,
  primary key (symbol, trade_date)
);
-- One row per run of the nse-prices Edge Function, for the "last updated" line and its errors.
create table v2.nse_price_runs (
  id uuid primary key default gen_random_uuid(),
  run_at timestamptz not null default now(),
  source text not null check (source in ('schedule', 'manual')),
  trade_date date,
  dates_read date[] not null default '{}',
  symbols int not null default 0,
  prices_saved int not null default 0,
  missing text[] not null default '{}',
  error text
);
create index nse_price_runs_run_at_idx on v2.nse_price_runs (run_at desc);

alter table v2.cash_portfolios enable row level security;
alter table v2.cash_portfolio_stocks enable row level security;
alter table v2.nse_closes enable row level security;
alter table v2.nse_not_found enable row level security;
alter table v2.nse_price_runs enable row level security;
-- No policies: signed-in users reach these only through the functions below.
grant all on v2.cash_portfolios, v2.cash_portfolio_stocks, v2.nse_closes, v2.nse_not_found,
  v2.nse_price_runs to service_role;

-- 'YYYY-MM' → the list date, the last day of that month.
create function v2_private.cash_list_date(p_period text) returns date
language sql immutable set search_path = '' as $$
  select (make_date(split_part(p_period, '-', 1)::int, split_part(p_period, '-', 2)::int, 1)
          + interval '1 month')::date - 1
$$;
-- The last day a list is held: one, three or six months after its list date.
create function v2_private.cash_holding_end(p_period text, p_frequency text) returns date
language sql immutable set search_path = '' as $$
  select (make_date(split_part(p_period, '-', 1)::int, split_part(p_period, '-', 2)::int, 1)
          + make_interval(months => 1 + case p_frequency when 'Quarterly' then 3
                                                          when 'Half-Yearly' then 6 else 1 end))::date - 1
$$;

-- The stocks of an uploaded file, [{symbol, price}], checked: 1 to 200 rows, NSE symbols, prices
-- above 0, no stock twice. Raises a message for the analyst; returns the rows in file order.
create function v2_private.cash_stock_input(p_stocks jsonb)
returns table (symbol text, price numeric, n int)
language plpgsql immutable set search_path = '' as $$
declare
  v_bad record;
begin
  if jsonb_typeof(p_stocks) is distinct from 'array' or jsonb_array_length(p_stocks) = 0 then
    raise exception 'The file has no stocks';
  end if;
  if jsonb_array_length(p_stocks) > 200 then
    raise exception 'A list can have at most 200 stocks; this file has %', jsonb_array_length(p_stocks);
  end if;
  select t.n, t.s ->> 'symbol' as sym into v_bad
    from jsonb_array_elements(p_stocks) with ordinality t(s, n)
   where coalesce(t.s ->> 'symbol', '') !~ '^[A-Z0-9][A-Z0-9&._-]{0,19}$'
   order by t.n limit 1;
  if found then
    raise exception 'Stock % ("%") is not an NSE symbol. Use the symbol NSE lists, for example TCS or M&M',
      v_bad.n, coalesce(v_bad.sym, '');
  end if;
  select t.n, t.s ->> 'symbol' as sym into v_bad
    from jsonb_array_elements(p_stocks) with ordinality t(s, n)
   where case when jsonb_typeof(t.s -> 'price') = 'number'
              then (t.s ->> 'price')::numeric <= 0 or (t.s ->> 'price')::numeric >= 100000000
              else true end
   order by t.n limit 1;
  if found then
    raise exception 'Stock % (%): the price must be a number above 0', v_bad.n, v_bad.sym;
  end if;
  select t.s ->> 'symbol' as sym into v_bad
    from jsonb_array_elements(p_stocks) t(s)
   group by t.s ->> 'symbol'
  having count(*) > 1
   limit 1;
  if found then
    raise exception '% is in the file twice', v_bad.sym;
  end if;
  return query
    select t.s ->> 'symbol', round((t.s ->> 'price')::numeric, 2), t.n::int
      from jsonb_array_elements(p_stocks) with ordinality t(s, n);
end $$;
revoke all on function v2_private.cash_stock_input(jsonb) from public;

-- Excel 1: saves the list for a product, frequency and period, or replaces it. Buy prices already
-- entered stay for the stocks still in the list.
create function v2.save_cash_portfolio_list(p_product text, p_frequency text, p_period text,
                                            p_file_name text, p_stocks jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_product text := upper(trim(coalesce(p_product, '')));
  v_frequency text := trim(coalesce(p_frequency, ''));
  v_period text := trim(coalesce(p_period, ''));
  v_file text := trim(coalesce(p_file_name, ''));
  v_id uuid;
  v_count int;
  v_kept int;
begin
  if not v2_private.is_role('ra', 'admin') then
    raise exception 'Research workspace access required' using errcode = '42501';
  end if;
  if v_product not in ('TT', 'MGC', 'LC', 'MC', 'SC', 'MIC') then
    raise exception 'Choose the product';
  end if;
  if v_frequency not in ('Monthly', 'Quarterly', 'Half-Yearly') then
    raise exception 'Choose Monthly, Quarterly or Half-Yearly';
  end if;
  if v_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Choose the list date';
  end if;
  if v_frequency = 'Quarterly' and right(v_period, 2) not in ('03', '06', '09', '12') then
    raise exception 'A quarterly list is made at the end of March, June, September or December';
  end if;
  if v_frequency = 'Half-Yearly' and right(v_period, 2) not in ('03', '09') then
    raise exception 'A half-yearly list is made at the end of March or September';
  end if;
  if v_period > to_char(v2_private.today_ist(), 'YYYY-MM') then
    raise exception 'That month has not come yet';
  end if;
  if char_length(v_file) not between 1 and 200 then
    raise exception 'The file name is missing';
  end if;
  perform 1 from v2_private.cash_stock_input(p_stocks);

  insert into v2.cash_portfolios (product, frequency, period, list_file, list_uploaded_by)
  values (v_product, v_frequency, v_period, v_file, (select auth.uid()))
  on conflict (product, frequency, period) do update
    set list_file = excluded.list_file, list_uploaded_by = excluded.list_uploaded_by,
        list_uploaded_at = now()
  returning id into v_id;

  delete from v2.cash_portfolio_stocks c
   where c.portfolio_id = v_id
     and c.symbol not in (select i.symbol from v2_private.cash_stock_input(p_stocks) i);
  insert into v2.cash_portfolio_stocks (portfolio_id, symbol, row_no, month_end_price)
  select v_id, i.symbol, i.n, i.price from v2_private.cash_stock_input(p_stocks) i
  on conflict (portfolio_id, symbol) do update
    set row_no = excluded.row_no, month_end_price = excluded.month_end_price;

  select count(*), count(c.buy_price) into v_count, v_kept
    from v2.cash_portfolio_stocks c where c.portfolio_id = v_id;
  perform v2_private.log_audit('cash.stock_list_uploaded', 'cash_portfolio',
                               v_product || ' ' || v_frequency || ' ' || v_period,
                               jsonb_build_object('stocks', v_count, 'file', v_file));
  return jsonb_build_object('id', v_id, 'stocks', v_count, 'buyPricesKept', v_kept);
end $$;

-- Excel 2: the price each stock was bought at, on the first working day after the list date.
-- Uploading again replaces every buy price of the list.
create function v2.save_cash_portfolio_buy(p_id uuid, p_buy_date date, p_file_name text,
                                           p_stocks jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_p v2.cash_portfolios;
  v_file text := trim(coalesce(p_file_name, ''));
  v_list_date date;
  v_end date;
  v_unknown text;
  v_bought int;
  v_missing text[];
begin
  if not v2_private.is_role('ra', 'admin') then
    raise exception 'Research workspace access required' using errcode = '42501';
  end if;
  select * into v_p from v2.cash_portfolios where id = p_id for update;
  if not found then
    raise exception 'That stock list no longer exists';
  end if;
  v_list_date := v2_private.cash_list_date(v_p.period);
  v_end := v2_private.cash_holding_end(v_p.period, v_p.frequency);
  if p_buy_date is null then
    raise exception 'Enter the date the stocks were bought';
  end if;
  if p_buy_date <= v_list_date then
    raise exception 'The buy date must be after the list date, %', to_char(v_list_date, 'FMDD Mon YYYY');
  end if;
  if p_buy_date > v_end then
    raise exception 'The buy date must be on or before %, when this list is replaced',
      to_char(v_end, 'FMDD Mon YYYY');
  end if;
  if p_buy_date > v2_private.today_ist() then
    raise exception 'The buy date cannot be in the future';
  end if;
  if char_length(v_file) not between 1 and 200 then
    raise exception 'The file name is missing';
  end if;
  select string_agg(i.symbol, ', ' order by i.n) into v_unknown
    from v2_private.cash_stock_input(p_stocks) i
   where not exists (select 1 from v2.cash_portfolio_stocks c
                      where c.portfolio_id = p_id and c.symbol = i.symbol);
  if v_unknown is not null then
    raise exception 'Not in this list: %. The buy file must have the same stocks as the month-end list',
      v_unknown;
  end if;

  update v2.cash_portfolio_stocks c set buy_price = null where c.portfolio_id = p_id;
  update v2.cash_portfolio_stocks c set buy_price = i.price
    from v2_private.cash_stock_input(p_stocks) i
   where c.portfolio_id = p_id and c.symbol = i.symbol;
  update v2.cash_portfolios
     set buy_date = p_buy_date, buy_file = v_file, buy_uploaded_by = (select auth.uid()),
         buy_uploaded_at = now()
   where id = p_id;

  select count(c.buy_price),
         coalesce(array_agg(c.symbol order by c.row_no) filter (where c.buy_price is null), '{}')
    into v_bought, v_missing
    from v2.cash_portfolio_stocks c where c.portfolio_id = p_id;
  perform v2_private.log_audit('cash.buy_prices_uploaded', 'cash_portfolio',
                               v_p.product || ' ' || v_p.frequency || ' ' || v_p.period,
                               jsonb_build_object('bought', v_bought, 'buy_date', p_buy_date,
                                                  'file', v_file));
  return jsonb_build_object('bought', v_bought, 'notBought', to_jsonb(v_missing));
end $$;

create function v2.delete_cash_portfolio(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_p v2.cash_portfolios;
begin
  if not v2_private.is_role('ra', 'admin') then
    raise exception 'Research workspace access required' using errcode = '42501';
  end if;
  delete from v2.cash_portfolios where id = p_id returning * into v_p;
  if not found then
    raise exception 'That stock list no longer exists';
  end if;
  perform v2_private.log_audit('cash.stock_list_deleted', 'cash_portfolio',
                               v_p.product || ' ' || v_p.frequency || ' ' || v_p.period,
                               jsonb_build_object('file', v_p.list_file));
  return jsonb_build_object('deleted', true);
end $$;

-- Every list, for the Product / Frequency / Period dropdowns.
create function v2.cash_portfolio_lists()
returns table (id uuid, product text, frequency text, period text, list_date date,
               holding_end date, list_file text, list_uploaded_at timestamptz,
               list_uploaded_by text, buy_date date, buy_file text, buy_uploaded_at timestamptz,
               stocks int, bought int)
language sql stable security definer set search_path = '' as $$
  select p.id, p.product, p.frequency, p.period, v2_private.cash_list_date(p.period),
         v2_private.cash_holding_end(p.period, p.frequency), p.list_file, p.list_uploaded_at,
         u.login_id, p.buy_date, p.buy_file, p.buy_uploaded_at,
         (select count(*)::int from v2.cash_portfolio_stocks s where s.portfolio_id = p.id),
         (select count(s.buy_price)::int from v2.cash_portfolio_stocks s where s.portfolio_id = p.id)
    from v2.cash_portfolios p
    left join v2.profiles u on u.id = p.list_uploaded_by
   where v2_private.is_role('ra', 'admin')
   order by p.product, p.frequency, p.period desc
$$;

-- One list's stocks with NSE's latest close: the newest close from the list date up to today,
-- or up to the end of the holding period for a finished list.
create function v2.cash_portfolio_table(p_id uuid)
returns table (symbol text, row_no int, month_end_price numeric, buy_price numeric,
               nse_close numeric, nse_date date, not_on_nse boolean)
language sql stable security definer set search_path = '' as $$
  select s.symbol, s.row_no, s.month_end_price, s.buy_price, c.close_price, c.trade_date,
         c.close_price is null
           and exists (select 1 from v2.nse_not_found m
                        where m.symbol = s.symbol
                          and m.trade_date >= v2_private.cash_list_date(p.period))
    from v2.cash_portfolios p
    join v2.cash_portfolio_stocks s on s.portfolio_id = p.id
    left join lateral (
      select n.close_price, n.trade_date
        from v2.nse_closes n
       where n.symbol = s.symbol
         and n.trade_date >= v2_private.cash_list_date(p.period)
         and n.trade_date <= least(v2_private.today_ist(),
                                   v2_private.cash_holding_end(p.period, p.frequency))
       order by n.trade_date desc
       limit 1) c on true
   where p.id = p_id and v2_private.is_role('ra', 'admin')
   order by s.row_no
$$;

-- The "NSE prices" line: the last run, the last good one, and whether the evening job is set up.
create function v2.nse_price_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_scheduled boolean;
begin
  if not v2_private.is_role('ra', 'admin') then
    return null;
  end if;
  begin
    execute 'select exists (select 1 from cron.job where jobname = ''nse-prices'')' into v_scheduled;
  exception when others then
    v_scheduled := null;
  end;
  return jsonb_build_object(
    'scheduled', v_scheduled,
    'last', (select to_jsonb(r) from (
               select x.run_at, x.source, x.trade_date, x.prices_saved, x.missing, x.error
                 from v2.nse_price_runs x order by x.run_at desc limit 1) r),
    'lastOk', (select to_jsonb(r) from (
                 select x.run_at, x.trade_date, x.prices_saved
                   from v2.nse_price_runs x
                  where x.error is null and x.trade_date is not null
                  order by x.run_at desc limit 1) r));
end $$;

-- For the nse-prices Edge Function (service role): which symbols need today's close (lists still
-- being held), and which finished lists still lack the close of their last day.
create function v2.nse_price_needs() returns jsonb
language sql stable security definer set search_path = '' as $$
  with s as (
    select st.symbol, v2_private.cash_holding_end(p.period, p.frequency) as holding_end
      from v2.cash_portfolios p
      join v2.cash_portfolio_stocks st on st.portfolio_id = p.id
  ), past as (
    select s.holding_end, array_agg(distinct s.symbol) as symbols
      from s
     where s.holding_end < v2_private.today_ist()
       and not exists (select 1 from v2.nse_closes n
                        where n.symbol = s.symbol
                          and n.trade_date between s.holding_end - 10 and s.holding_end)
       and not exists (select 1 from v2.nse_not_found m
                        where m.symbol = s.symbol
                          and m.trade_date between s.holding_end - 10 and s.holding_end)
     group by s.holding_end
  )
  select jsonb_build_object(
    'active', coalesce((select jsonb_agg(distinct s.symbol) from s
                         where s.holding_end >= v2_private.today_ist()), '[]'::jsonb),
    'past', coalesce((select jsonb_agg(jsonb_build_object('date', past.holding_end,
                                                          'symbols', past.symbols)
                                       order by past.holding_end desc)
                        from past), '[]'::jsonb))
$$;

revoke all on function v2.save_cash_portfolio_list(text, text, text, text, jsonb) from public, anon;
revoke all on function v2.save_cash_portfolio_buy(uuid, date, text, jsonb) from public, anon;
revoke all on function v2.delete_cash_portfolio(uuid) from public, anon;
revoke all on function v2.cash_portfolio_lists() from public, anon;
revoke all on function v2.cash_portfolio_table(uuid) from public, anon;
revoke all on function v2.nse_price_status() from public, anon;
revoke all on function v2.nse_price_needs() from public, anon, authenticated;
grant execute on function v2.save_cash_portfolio_list(text, text, text, text, jsonb) to authenticated;
grant execute on function v2.save_cash_portfolio_buy(uuid, date, text, jsonb) to authenticated;
grant execute on function v2.delete_cash_portfolio(uuid) to authenticated;
grant execute on function v2.cash_portfolio_lists() to authenticated;
grant execute on function v2.cash_portfolio_table(uuid) to authenticated;
grant execute on function v2.nse_price_status() to authenticated;
grant execute on function v2.nse_price_needs() to service_role;

notify pgrst, 'reload schema';
