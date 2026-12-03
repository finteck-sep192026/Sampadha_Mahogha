-- Fetches NSE closing prices for the Cash stock tables every weekday evening: POST
-- {"action":"cron"} to the nse-prices Edge Function at 18:30, 20:30 and 22:30 IST (13:00, 15:00 and
-- 17:00 UTC), Monday to Friday. NSE's end-of-day file is usually out by 17:45 IST; the later runs
-- catch a late file and change nothing when the first one worked.
-- Run in the SQL Editor after deploying nse-prices (npm run deploy:nse). Safe to re-run: the job is
-- replaced, not added twice.
--
-- It sends the mailer's schedule secret (Vault 'mailer_cron_secret', the same value as the
-- MAILER_CRON_SECRET Edge Function secret), so nothing new has to be stored. 4-schedule-mailer.sql
-- says how to create it if it is missing.
--
-- To stop the schedule:
--   select cron.unschedule('nse-prices');

create extension if not exists pg_cron;
create extension if not exists pg_net;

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
  where s.name = 'mailer_cron_secret'
$job$);
