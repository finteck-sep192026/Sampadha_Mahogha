-- CARE PaRRVA: a filing whose outcome is not known must not be sent again on a guess.
--
-- When NSE's data centre is reached but its answer is lost (a timeout after the connection was
-- made), the filing may have been received. It used to be recorded as Failed, and the screen
-- offered Send again: a second filing of the same advice. Now such an attempt is still Failed, but
-- flagged "outcome unknown", and it cannot be sent again until an Admin has checked CARE PaRRVA
-- and recorded what they found: received (the report becomes Submitted) or not received (it can
-- be sent again). The decision and its note go in the audit trail.
--
-- The status values themselves do not change, so positions, withdrawal and the lists that read
-- parrva_status behave as before.
begin;

alter table v2.research_reports
  add column parrva_outcome_unknown boolean not null default false;

-- As before, plus: "unknown" → the last attempt may have reached NSE; an Admin has to resolve it.
create or replace function v2.parrva_claim(p_report uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_claimed timestamptz;
  v_unknown boolean;
  v_accepted timestamptz;
begin
  select parrva_status, parrva_claimed_at, parrva_outcome_unknown
    into v_status, v_claimed, v_unknown
    from v2.research_reports where id = p_report for update;
  if not found then
    return jsonb_build_object('result', 'none');
  end if;
  select max(submitted_at) into v_accepted
    from v2.parrva_submissions where report_id = p_report and ok;
  if v_status = 'Submitted' or v_accepted is not null then
    if v_status <> 'Submitted' then
      update v2.research_reports
         set parrva_status = 'Submitted',
             parrva_submitted_at = coalesce(parrva_submitted_at, v_accepted),
             parrva_message = 'Accepted by CARE PaRRVA',
             parrva_claimed_at = null,
             parrva_outcome_unknown = false
       where id = p_report;
    end if;
    return jsonb_build_object('result', 'submitted');
  end if;
  if v_unknown then
    return jsonb_build_object('result', 'unknown');
  end if;
  if v_status = 'Submitting' and v_claimed > now() - interval '5 minutes' then
    return jsonb_build_object('result', 'busy');
  end if;
  update v2.research_reports
     set parrva_status = 'Submitting', parrva_claimed_at = now()
   where id = p_report;
  return jsonb_build_object('result', 'ok',
                            'previous', case when v_status = 'Failed' then 'Failed' else 'Not sent' end);
end $$;

-- Admin records what CARE PaRRVA shows for a filing whose outcome was unknown.
create function v2.resolve_parrva_outcome(p_report_id uuid, p_received boolean, p_note text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r v2.research_reports;
  v_note text := trim(coalesce(p_note, ''));
  v_login text;
begin
  if not v2_private.is_role('admin') then
    raise exception 'Only an Admin can record this' using errcode = '42501';
  end if;
  if p_received is null then
    raise exception 'Say whether CARE PaRRVA shows the filing';
  end if;
  if char_length(v_note) not between 5 and 300 then
    raise exception 'Say what you checked (5 to 300 characters)';
  end if;
  select * into v_r from v2.research_reports where id = p_report_id for update;
  if not found then
    raise exception 'Report not found' using errcode = '42501';
  end if;
  if v_r.voided_at is not null then
    raise exception 'This report is withdrawn, so nothing more can be recorded on it';
  end if;
  if not v_r.parrva_outcome_unknown then
    raise exception 'This report has no CARE PaRRVA filing waiting to be checked';
  end if;
  select login_id into v_login from v2.profiles where id = (select auth.uid());
  update v2.research_reports
     set parrva_outcome_unknown = false,
         parrva_status = case when p_received then 'Submitted' else 'Failed' end,
         parrva_submitted_at = case when p_received then now() else null end,
         parrva_message = left(case when p_received
                                    then 'Recorded as received by ' || v_login || ': ' || v_note
                                    else 'Checked by ' || v_login || ', not received: ' || v_note end, 500),
         parrva_claimed_at = null
   where id = p_report_id;
  perform v2_private.log_audit('report.parrva_resolved', 'research_report', v_r.report_ref,
                               jsonb_build_object('received', p_received, 'note', v_note));
  return jsonb_build_object('report_ref', v_r.report_ref, 'received', p_received);
end $$;

revoke all on function v2.resolve_parrva_outcome(uuid, boolean, text) from public, anon, authenticated;
grant execute on function v2.resolve_parrva_outcome(uuid, boolean, text) to authenticated;

commit;
notify pgrst, 'reload schema';
