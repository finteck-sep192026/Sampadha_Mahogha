-- Fetches NSE closing prices for the Cash stock tables every weekday evening: POST
-- {"action":"cron"} to the nse-prices Edge Function at 18:30, 20:30 and 22:30 IST (13:00, 15:00 and
-- 17:00 UTC), Monday to Friday. NSE's end-of-day file is usually out by 17:45 IST; the later runs
-- catch a late file and change nothing when the first one worked.
-- Run in the SQL Editor after deploying nse-prices (npm run deploy:nse). Safe to re-run: the job is
-- replaced, not added twice.
--
-- It sends its own secret when there is one: Vault 'nse_prices_cron_secret', the same value as the
-- NSE_PRICES_CRON_SECRET Edge Function secret. Until both exist it sends the mailer's schedule
-- secret (Vault 'mailer_cron_secret' = MAILER_CRON_SECRET; 4-schedule-mailer.sql says how to
-- create that). To give the price job its own secret, with one long random value X:
--   1. select vault.create_secret('X', 'nse_prices_cron_secret');     (SQL Editor)
--   2. set the Edge Function secret NSE_PRICES_CRON_SECRET to X        (Dashboard, or supabase secrets set)
--   3. run this file again, so the schedule picks the new name;
--   4. when a scheduled run has worked, set the Edge Function secret NSE_PRICES_OWN_SECRET_ONLY to
--      true: from then on the mailer's secret no longer opens the price job.
-- Any order of 1 to 3 is safe: until step 4 the function accepts either secret.
--
-- To stop the schedule:
--   select cron.unschedule('nse-prices');

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'mailer_cron_secret') then
    raise exception 'Store mailer_cron_secret in Vault first (see 4-schedule-mailer.sql)';
  end if;
end $$;

select cron.unschedule(jobid) from cron.job where jobname = 'nse-prices';
select cron.schedule('nse-prices', '0 13,15,17 * * 1-5', $job$
  select net.http_post(
    url := 'https://nxtyswlxnmekpvlfuucg.supabase.co/functions/v1/nse-prices',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-cron-secret', s.decrypted_secret),
    body := jsonb_build_object('action', 'cron'),
    timeout_milliseconds := 120000
  )
  from vault.decrypted_secrets s
  where s.name = (select coalesce(
    (select v.name from vault.decrypted_secrets v where v.name = 'nse_prices_cron_secret'),
    'mailer_cron_secret'))
$job$);
