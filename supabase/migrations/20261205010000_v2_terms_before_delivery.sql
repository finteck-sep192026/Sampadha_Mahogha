-- No research to a client who has not signed the client agreement.
--
-- SEBI's Master Circular for Research Analysts (para 1.12) says no service until the client has
-- consented to the terms and conditions. Until now the send screens only warned. With this switched
-- on (it is off until an Admin turns it on), a report cannot be delivered to a client who has no
-- signed Client agreement on record (Compliance → documents, Aadhaar eSign). Like second-person
-- approval, the rule sits where a delivery is written, so no screen or function can get round it.
--
-- Before switching it on, Admin sees which active clients would stop receiving research.
begin;

insert into v2_private.portal_settings (key, value) values ('terms_required', 'false');

create function v2_private.terms_required_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value = 'true'::jsonb from v2_private.portal_settings
                    where key = 'terms_required'), false)
$$;

create function v2_private.has_signed_terms(p_client uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from v2.client_documents d
                  where d.client_id = p_client and d.kind = 'Client agreement'
                    and d.status = 'Signed')
$$;

-- For Admin: whether the rule is on, and the active clients with a running subscription who have
-- no signed agreement (the ones it stops, or would stop).
create function v2.terms_gate_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not v2_private.is_role('admin') then
    raise exception 'Only an Admin can see this' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'required', v2_private.terms_required_on(),
    'missing', coalesce((
      select jsonb_agg(jsonb_build_object('login_id', p.login_id, 'name', p.full_name)
                       order by p.login_id)
        from v2.profiles p
       where p.role = 'client' and p.is_active
         and exists (select 1 from v2.subscriptions s
                      where s.client_id = p.id and s.status = 'Active')
         and not v2_private.has_signed_terms(p.id)), '[]'::jsonb));
end $$;

create function v2.set_terms_required(p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_missing int;
begin
  if not v2_private.is_role('admin') then
    raise exception 'Only an Admin can change this' using errcode = '42501';
  end if;
  if p_on is null then
    raise exception 'Say whether a signed agreement is required';
  end if;
  select count(*) into v_missing
    from v2.profiles p
   where p.role = 'client' and p.is_active
     and exists (select 1 from v2.subscriptions s where s.client_id = p.id and s.status = 'Active')
     and not v2_private.has_signed_terms(p.id);
  update v2_private.portal_settings
     set value = to_jsonb(p_on), updated_at = now(), updated_by = (select auth.uid())
   where key = 'terms_required';
  perform v2_private.log_audit('settings.terms_required', 'setting', 'terms_required',
                               jsonb_build_object('required', p_on,
                                                  'clients_without_agreement', v_missing));
  return jsonb_build_object('required', p_on, 'clients_without_agreement', v_missing);
end $$;

create function v2_private.delivery_needs_terms() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_login text;
begin
  if not v2_private.terms_required_on() or v2_private.has_signed_terms(new.client_id) then
    return new;
  end if;
  select login_id into v_login from v2.profiles where id = new.client_id;
  raise exception '% has not signed the client agreement, so research cannot be sent to them. Untick them, or ask an Admin to send them the agreement to sign (Compliance).', coalesce(v_login, 'A client');
end $$;
create trigger research_deliveries_need_terms
  before insert on v2.research_deliveries
  for each row execute function v2_private.delivery_needs_terms();

revoke all on function v2_private.terms_required_on() from public, anon, authenticated;
revoke all on function v2_private.has_signed_terms(uuid) from public, anon, authenticated;
revoke all on function v2_private.delivery_needs_terms() from public, anon, authenticated;
revoke all on function v2.terms_gate_status() from public, anon, authenticated;
revoke all on function v2.set_terms_required(boolean) from public, anon, authenticated;
grant execute on function v2.terms_gate_status() to authenticated;
grant execute on function v2.set_terms_required(boolean) to authenticated;

commit;
notify pgrst, 'reload schema';
