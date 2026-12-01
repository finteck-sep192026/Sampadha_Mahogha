-- Second-person approval before a report reaches a client.
--
-- Until now the person who wrote a report could send it alone. With this switched on (it is off
-- until an Admin turns it on), a report can be delivered only after an Admin other than its author
-- has approved it. The rule is enforced where a delivery is written, so it covers Multi and Cash,
-- the first send and any later send to more clients, and the broker order that follows a delivery.
-- * Approval is recorded on the report with who and when, and in the audit trail.
-- * Replacing the PDF after approval clears the approval: what was approved is no longer what
--   would be sent.
-- * Signing and filing with CARE PaRRVA are not gated; only delivery to clients is.
begin;

create table v2_private.portal_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references v2.profiles (id)
);
insert into v2_private.portal_settings (key, value) values ('second_approval', 'false');

alter table v2.research_reports
  add column approved_at timestamptz,
  add column approved_by uuid references v2.profiles (id),
  add column approved_by_login text;

create function v2_private.second_approval_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value = 'true'::jsonb from v2_private.portal_settings
                    where key = 'second_approval'), false)
$$;

-- Staff screens read this to show or hide the approval step.
create function v2.report_approval_required() returns boolean
language sql stable security definer set search_path = '' as $$
  select v2_private.is_role('admin', 'ra') and v2_private.second_approval_on()
$$;

create function v2.set_report_approval_required(p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admins int;
begin
  if not v2_private.is_role('admin') then
    raise exception 'Only an Admin can change this' using errcode = '42501';
  end if;
  if p_on is null then
    raise exception 'Say whether approval is required';
  end if;
  select count(*) into v_admins from v2.profiles where role = 'admin' and is_active;
  if p_on and v_admins < 2 then
    raise exception 'Approval needs at least two active Admin logins: one writes or sends, another approves.';
  end if;
  update v2_private.portal_settings
     set value = to_jsonb(p_on), updated_at = now(), updated_by = (select auth.uid())
   where key = 'second_approval';
  perform v2_private.log_audit('settings.second_approval', 'setting', 'second_approval',
                               jsonb_build_object('required', p_on));
  return jsonb_build_object('required', p_on);
end $$;

create function v2.approve_research_report(p_report_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r v2.research_reports;
  v_login text;
begin
  if not v2_private.is_role('admin') then
    raise exception 'Only an Admin can approve a report' using errcode = '42501';
  end if;
  select * into v_r from v2.research_reports where id = p_report_id for update;
  if not found then
    raise exception 'Report not found' using errcode = '42501';
  end if;
  if v_r.voided_at is not null then
    raise exception 'This report is withdrawn';
  end if;
  if v_r.approved_at is not null then
    raise exception 'This report is already approved';
  end if;
  if v_r.author_id = (select auth.uid()) then
    raise exception 'You created this report, so another Admin has to approve it';
  end if;
  select login_id into v_login from v2.profiles where id = (select auth.uid());
  update v2.research_reports
     set approved_at = now(), approved_by = (select auth.uid()), approved_by_login = v_login
   where id = p_report_id;
  perform v2_private.log_audit('report.approved', 'research_report', v_r.report_ref,
                               jsonb_build_object('pdf_version', v_r.pdf_version));
  return jsonb_build_object('report_ref', v_r.report_ref, 'approved_by', v_login);
end $$;

-- A replaced PDF is a different document: it has to be approved again.
create function v2_private.clear_approval_on_new_pdf() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.approved_at := null;
  new.approved_by := null;
  new.approved_by_login := null;
  return new;
end $$;
create trigger research_reports_new_pdf_needs_approval
  before update on v2.research_reports
  for each row
  when (old.approved_at is not null and new.pdf_version is distinct from old.pdf_version)
  execute function v2_private.clear_approval_on_new_pdf();

-- Signed-in users can only read tables in v2, so the approval columns can be written only by the
-- functions above.

create function v2_private.delivery_needs_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_ref text;
begin
  if not v2_private.second_approval_on() then
    return new;
  end if;
  select r.report_ref into v_ref from v2.research_reports r
   where r.id = new.report_id and r.approved_at is null;
  if v_ref is not null then
    raise exception 'Report % needs approval by an Admin other than its author before it is sent', v_ref;
  end if;
  return new;
end $$;
create trigger research_deliveries_need_approval
  before insert on v2.research_deliveries
  for each row execute function v2_private.delivery_needs_approval();

revoke all on v2_private.portal_settings from public, anon, authenticated;
revoke all on function v2_private.second_approval_on() from public, anon, authenticated;
revoke all on function v2_private.delivery_needs_approval() from public, anon, authenticated;
revoke all on function v2_private.clear_approval_on_new_pdf() from public, anon, authenticated;
revoke all on function v2.report_approval_required() from public, anon, authenticated;
revoke all on function v2.set_report_approval_required(boolean) from public, anon, authenticated;
revoke all on function v2.approve_research_report(uuid) from public, anon, authenticated;
grant execute on function v2.report_approval_required() to authenticated;
grant execute on function v2.set_report_approval_required(boolean) to authenticated;
grant execute on function v2.approve_research_report(uuid) to authenticated;

commit;
