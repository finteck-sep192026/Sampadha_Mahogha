-- Phase 2, part two (a): sign-in is harder to probe, and the audit trail has one way in.
--
-- 1. Wrong passwords and wrong email codes at sign-in are counted by the portal itself, not only
--    by Supabase Auth, over 15 minutes. Passwords: 10 for one ID, or 40 from one network address.
--    Email codes: 10 for one ID from one network address, or 40 from that address; never for the
--    ID alone, so nobody else's wrong tries can stop a person signing in with their emailed code.
--    A try is counted before it is made, in one step with the check, and the count is taken back
--    if the try succeeds. Only hashes are stored.
-- 2. The audit trail: server functions lose the right to insert rows directly. Every server
--    function now writes through v2.audit_write (20261206000000), and no database function
--    inserts as the caller, so this takes nothing away that is in use.
begin;

-- ───────────── 1. failed sign-in tries ─────────────
create table v2_private.login_attempts (
  id bigint generated always as identity primary key,
  key text not null,
  at timestamptz not null default now()
);
create index v2_login_attempts_key_at_idx on v2_private.login_attempts (key, at);
alter table v2_private.login_attempts enable row level security;
revoke all on v2_private.login_attempts from public, anon, authenticated;

-- One sign-in try. p_keys: the first key is allowed 10 tries in 15 minutes, any later key 40; a
-- null key is not counted. Returns null when a key is over its limit (the try must not be made),
-- otherwise the ids of the rows that count this try, to hand to login_attempt_ok if it succeeds.
-- Tries on the same key wait for each other, so a burst cannot slip under the limit.
create function v2.login_attempt_begin(p_keys text[]) returns bigint[]
language plpgsql security definer set search_path = '' as $$
declare
  v_key text;
  v_n int := 0;
  v_ids bigint[] := '{}';
  v_id bigint;
begin
  -- Locks are taken in one order (sorted), so two tries sharing keys cannot deadlock.
  for v_key in select distinct k from unnest(p_keys) as k
                where k is not null and char_length(k) between 1 and 100 order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('v2.login:' || v_key, 0));
  end loop;
  foreach v_key in array coalesce(p_keys, '{}') loop
    v_n := v_n + 1;
    continue when v_key is null or char_length(v_key) not between 1 and 100;
    if (select count(*) from v2_private.login_attempts a
         where a.key = v_key and a.at > now() - interval '15 minutes')
       >= (case when v_n = 1 then 10 else 40 end) then
      return null;
    end if;
  end loop;
  foreach v_key in array coalesce(p_keys, '{}') loop
    continue when v_key is null or char_length(v_key) not between 1 and 100;
    insert into v2_private.login_attempts (key) values (v_key) returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;
  delete from v2_private.login_attempts where at < now() - interval '1 day';
  return v_ids;
end $$;

-- The try succeeded: it was not a wrong try.
create function v2.login_attempt_ok(p_ids bigint[]) returns void
language sql security definer set search_path = '' as $$
  delete from v2_private.login_attempts where id = any (p_ids)
$$;

revoke all on function v2.login_attempt_begin(text[]) from public, anon, authenticated;
revoke all on function v2.login_attempt_ok(bigint[]) from public, anon, authenticated;
grant execute on function v2.login_attempt_begin(text[]) to service_role;
grant execute on function v2.login_attempt_ok(bigint[]) to service_role;

-- ───────────── 2. the audit trail has one way in ─────────────
revoke insert on v2.audit_log from service_role;

commit;
notify pgrst, 'reload schema';
