-- pg_net (what the schedules use to call the server functions) was installed in the public
-- schema. It cannot be moved, so it is removed and installed again in the extensions schema,
-- where Supabase puts it by default. Its functions stay in the schema "net", so the three
-- schedules (mailer, NSE prices, subscription housekeeping) call it exactly as before.
-- Does nothing where pg_net is missing or already outside public.
--
-- Run this on its own, after 20261207000000. If it fails, nothing changes and nothing else
-- depends on it. A request the mailer schedule queued in the same second may be dropped; the
-- next run, a minute later, does the same work. Afterwards, check that the mailer schedule still
-- runs (System health: "Emails waiting to go"); if calls stop, run: select net.worker_restart();
do $$
begin
  if exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
              where e.extname = 'pg_net' and n.nspname = 'public') then
    drop extension pg_net;
    create extension pg_net with schema extensions;
  end if;
end $$;
