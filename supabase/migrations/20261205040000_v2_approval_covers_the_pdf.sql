-- Second-person approval now covers the exact PDF, not just the report.
--
-- Until now a report was approved before its PDF was stored: the PDF was made in the author's
-- browser afterwards, at signing or sending, so what was signed and sent was not a file anyone
-- had approved. Now:
-- * the PDF is stored before approval (the approver's screen stores it from the report's own
--   data if it is not there yet) and the approver opens that stored file;
-- * approving records which stored file was approved (by its last-changed time), and is refused
--   if the file changed while the approver was reading it;
-- * from then on the report's files are frozen: neither the PDF nor an attachment can be written
--   again, so the approved file is the one that is signed and the one clients receive;
-- * a delivery is refused if the stored PDF is not the approved one.
--
-- Needs 20261205000000 (v2_private.preview_changed_at, the approve function it replaces).
begin;

-- The stored PDF's last-changed time when the report was approved. Null on reports approved
-- before this release: those are not checked.
alter table v2.research_reports add column approved_preview_at timestamptz;

-- A draft approved under the old rule has no stored PDF behind its approval, and from here an
-- approved report's files are frozen: it could be neither signed nor sent. Its approval is
-- cleared, with a line in the audit trail, so it is approved again against the stored file.
-- (One such draft on the live database on 4 Dec 2026; approval was switched off at the time.)
insert into v2.audit_log (action, entity, entity_ref, detail)
select 'report.approval_cleared', 'research_report', report_ref,
       jsonb_build_object('reason', 'Cleared by the 5 Dec 2026 release: approval now covers the stored PDF, so this draft needs approving again',
                          'was_approved_by', approved_by_login)
  from v2.research_reports
 where approved_at is not null and status = 'Draft' and voided_at is null;
update v2.research_reports
   set approved_at = null, approved_by = null, approved_by_login = null
 where approved_at is not null and status = 'Draft' and voided_at is null;

-- For the report's author and Admin: when the stored PDF was last changed (null: none stored).
-- The approval screen reads it before and after opening the PDF, to be sure of what was read.
create function v2.report_pdf_stamp(p_report_id uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when v2_private.owns_report(p_report_id)
              then v2_private.preview_changed_at(p_report_id) end
$$;

create function v2_private.not_approved(p_report_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from v2.research_reports r
                  where r.id = p_report_id and r.approved_at is null)
$$;

-- As in 20261205000000, and: a draft's files can be written only until the report is approved.
create or replace function v2_private.author_may_write(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select ((p_name ~ '^[0-9a-f-]{36}/attachments/[0-2]$' or p_name ~ '^[0-9a-f-]{36}/preview\.pdf$')
          and v2_private.can_edit_draft(v2_private.object_report_id(p_name))
          and v2_private.not_approved(v2_private.object_report_id(p_name)))
      or (v2_private.owns_report(v2_private.object_report_id(p_name))
          and v2_private.replacement_open(v2_private.object_report_id(p_name))
          and (p_name ~ '^[0-9a-f-]{36}/preview\.pdf$'
               or p_name = (select v2_private.archive_path(r)
                              from v2.research_reports r
                             where r.id = v2_private.object_report_id(p_name))))
$$;

create or replace function v2_private.author_may_overwrite(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select ((p_name ~ '^[0-9a-f-]{36}/attachments/[0-2]$' or p_name ~ '^[0-9a-f-]{36}/preview\.pdf$')
          and v2_private.can_edit_draft(v2_private.object_report_id(p_name))
          and v2_private.not_approved(v2_private.object_report_id(p_name)))
      or (p_name ~ '^[0-9a-f-]{36}/preview\.pdf$'
          and v2_private.owns_report(v2_private.object_report_id(p_name))
          and v2_private.replacement_open(v2_private.object_report_id(p_name)))
$$;

-- As in 20261205000000, and: there must be a stored PDF, it must be the one the approver read
-- (p_preview_at, from v2.report_pdf_stamp), and which file was approved is recorded.
drop function v2.approve_research_report(uuid, int);
create function v2.approve_research_report(p_report_id uuid, p_pdf_version int default null,
                                           p_preview_at timestamptz default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r v2.research_reports;
  v_login text;
  v_reason text;
  v_stamp timestamptz;
  v_told int := 0;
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
  if v_r.replacing
     or (v_r.esign_status <> 'Signed' and not v2_private.preview_is_released(v_r)) then
    raise exception 'This report''s PDF is being replaced. Approve it when that is finished.';
  end if;
  if p_pdf_version is not null and p_pdf_version <> v_r.pdf_version then
    raise exception 'This report''s PDF was replaced after you opened it. Open it again and check the new PDF.';
  end if;
  if v_r.approved_at is not null then
    raise exception 'This report is already approved';
  end if;
  if v_r.author_id = (select auth.uid()) then
    raise exception 'You created this report, so another Admin has to approve it';
  end if;
  if exists (select 1 from v2.report_versions v
              where v.report_id = p_report_id and v.version = v_r.pdf_version - 1
                and v.replaced_by = (select auth.uid())) then
    raise exception 'You replaced this report''s PDF, so another Admin has to approve it';
  end if;
  v_stamp := v2_private.preview_changed_at(p_report_id);
  if v_stamp is null then
    raise exception 'This report''s PDF is not stored yet, so there is nothing to approve. Press Approve again to store it.';
  end if;
  if p_preview_at is not null and p_preview_at <> v_stamp then
    raise exception 'The PDF changed while you were reading it. Press Approve again and read the new one.';
  end if;
  select login_id into v_login from v2.profiles where id = (select auth.uid());
  -- A signature asked for before approval was on an earlier copy of the PDF: it is dropped, so
  -- the approved file is the one that gets signed.
  update v2.esign_requests set status = 'Expired'
   where report_id = p_report_id and status = 'Requested';
  update v2.research_reports
     set approved_at = now(), approved_by = (select auth.uid()), approved_by_login = v_login,
         approved_preview_at = v_stamp,
         esign_status = case when esign_status = 'Requested' then 'Unsigned' else esign_status end
   where id = p_report_id;

  select v.reason into v_reason from v2.report_versions v
   where v.report_id = p_report_id and v.notified_at is null
   order by v.version desc limit 1;
  if v_reason is not null then
    v_told := v2_private.notify_report_replaced(p_report_id, v_reason);
  end if;

  perform v2_private.log_audit('report.approved', 'research_report', v_r.report_ref,
                               jsonb_build_object('pdf_version', v_r.pdf_version,
                                                  'pdf_changed_at', v_stamp,
                                                  'clients_told', v_told));
  return jsonb_build_object('report_ref', v_r.report_ref, 'approved_by', v_login,
                            'clients_told', v_told);
end $$;

-- A replaced PDF is a different document: the approval, and which file it covered, are cleared.
create or replace function v2_private.clear_approval_on_new_pdf() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.approved_at := null;
  new.approved_by := null;
  new.approved_by_login := null;
  new.approved_preview_at := null;
  return new;
end $$;

-- As before (20261201000000), and: the stored PDF must still be the approved one.
create or replace function v2_private.delivery_needs_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_r v2.research_reports;
begin
  if not v2_private.second_approval_on() then
    return new;
  end if;
  select * into v_r from v2.research_reports r where r.id = new.report_id;
  if v_r.approved_at is null then
    raise exception 'Report % needs approval by an Admin other than its author before it is sent', v_r.report_ref;
  end if;
  if v_r.approved_preview_at is not null
     and v_r.approved_preview_at is distinct from v2_private.preview_changed_at(v_r.id) then
    raise exception 'Report %: its stored PDF is not the one that was approved, so it cannot be sent. Tell your administrator.', v_r.report_ref;
  end if;
  return new;
end $$;

revoke all on function v2_private.not_approved(uuid) from public, anon, authenticated;
revoke all on function v2.report_pdf_stamp(uuid) from public, anon, authenticated;
grant execute on function v2.report_pdf_stamp(uuid) to authenticated;
revoke all on function v2.approve_research_report(uuid, int, timestamptz) from public, anon, authenticated;
grant execute on function v2.approve_research_report(uuid, int, timestamptz) to authenticated;

commit;
notify pgrst, 'reload schema';
