-- Replacing a sent report's PDF: close the gaps found in the 4 Dec 2026 review.
--
-- Before this, "Replace" opened the report for writing with no record, no time limit and no way to
-- close it again, and the new PDF reached clients the moment it was uploaded:
-- * a replacement that was started and never finished left the PDF clients read, and every archived
--   earlier version, open to being overwritten with nothing in the audit trail;
-- * with second-person approval on, the new PDF was readable by clients before anyone approved it,
--   because approval is checked when a delivery is written and a replacement writes none.
--
-- Now:
-- * starting a replacement is in the audit trail, lasts 15 minutes, and can be cancelled;
-- * the report remembers which stored PDF its clients were given (by the file's last-changed
--   time). The moment that file is changed, clients cannot read it, and it cannot be signed, until
--   the replacement is finished: versioned, and its clients told. This holds however the change
--   got there (an upload that outlived its window, or a replacement abandoned half way);
-- * an archived version can be written once and never overwritten, and only as the version being
--   replaced (a signed copy and an unsigned copy of one version are kept apart); finishing checks
--   the archive file is really there;
-- * with second-person approval on, clients cannot read a replaced PDF (unsigned or signed), and
--   are not told about it, until an Admin approves it who is neither the report's author nor the
--   person who replaced it.
--
-- Not covered here: before a report's FIRST send, the PDF is still made in the author's browser
-- after approval, so approval covers the report's contents, not a stored file. See FIX-PLAN.md 2.18.
begin;

-- replacing_since: when the 15-minute window was last opened.
-- preview_released_at: the last-changed time of the stored PDF that clients were given. Set the
-- first time a replacement is started and again each time one is finished; null means the PDF
-- has never been through a replacement and is not checked.
-- replacement_untold: a replaced PDF whose clients have not been told yet (it is waiting for
-- approval), and replacement_by: who replaced it last. Kept on the report so the staff lists
-- can show it, and offer Approve only to someone who may.
alter table v2.research_reports
  add column replacing_since timestamptz,
  add column preview_released_at timestamptz,
  add column replacement_untold boolean not null default false,
  add column replacement_by uuid references v2.profiles (id);
alter table v2.report_versions add column notified_at timestamptz;
update v2.report_versions set notified_at = replaced_at;

-- A replacement left open before this release has no start time and nobody watching it: close it
-- and say so in the audit trail. (A withdrawn report is frozen and cannot be updated; its flag
-- stays, and its stored PDF stays closed to clients below.) Checked on 4 Dec 2026: no report on
-- the live database was mid-replacement, so this closes nothing there.
insert into v2.audit_log (action, entity, entity_ref, detail)
select 'report.replace_cancelled', 'research_report', report_ref,
       jsonb_build_object('reason', 'Closed by the 5 Dec 2026 release: it was left open with no time limit')
  from v2.research_reports where replacing and voided_at is null;
update v2.research_reports set replacing = false where replacing and voided_at is null;

-- Where the copy of the PDF being replaced is kept. A version can exist unsigned and then signed
-- without its number changing, so the two never share a file.
create function v2_private.archive_path(p_report v2.research_reports) returns text
language sql stable set search_path = '' as $$
  select p_report.id::text || '/archive/v' || p_report.pdf_version ||
         case when p_report.esign_status = 'Signed' then '-signed' else '' end || '.pdf'
$$;

create function v2_private.replacement_open(p_report_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from v2.research_reports r
                  where r.id = p_report_id and r.replacing
                    and r.replacing_since > now() - interval '15 minutes')
$$;

-- Creating a file. Draft: attachments and the preview PDF. Open replacement: the preview PDF, and
-- the archive copy of exactly the version being replaced.
create or replace function v2_private.author_may_write(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select ((p_name ~ '^[0-9a-f-]{36}/attachments/[0-2]$' or p_name ~ '^[0-9a-f-]{36}/preview\.pdf$')
          and v2_private.can_edit_draft(v2_private.object_report_id(p_name)))
      or (v2_private.owns_report(v2_private.object_report_id(p_name))
          and v2_private.replacement_open(v2_private.object_report_id(p_name))
          and (p_name ~ '^[0-9a-f-]{36}/preview\.pdf$'
               or p_name = (select v2_private.archive_path(r)
                              from v2.research_reports r
                             where r.id = v2_private.object_report_id(p_name))))
$$;

-- Changing a file that exists. The same, without archives: an archived version never changes.
create function v2_private.author_may_overwrite(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select ((p_name ~ '^[0-9a-f-]{36}/attachments/[0-2]$' or p_name ~ '^[0-9a-f-]{36}/preview\.pdf$')
          and v2_private.can_edit_draft(v2_private.object_report_id(p_name)))
      or (p_name ~ '^[0-9a-f-]{36}/preview\.pdf$'
          and v2_private.owns_report(v2_private.object_report_id(p_name))
          and v2_private.replacement_open(v2_private.object_report_id(p_name)))
$$;

drop policy v2_research_update on storage.objects;
create policy v2_research_update on storage.objects for update to authenticated
  using (bucket_id = 'v2-research' and v2_private.author_may_overwrite(name))
  with check (bucket_id = 'v2-research' and v2_private.author_may_overwrite(name));

-- A replaced PDF whose clients have not been told yet, while second-person approval is on: it is
-- waiting for an Admin. (Keyed on "not told", not on "not approved": a PDF replaced while approval
-- was off was released then, and stays released if approval is switched on later.)
create function v2_private.replacement_awaits_approval(p_report_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select v2_private.second_approval_on()
     and exists (select 1 from v2.report_versions v
                  where v.report_id = p_report_id and v.notified_at is null)
$$;

-- When the report's stored PDF was last changed (null: there is none).
create function v2_private.preview_changed_at(p_report_id uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select o.updated_at from storage.objects o
   where o.bucket_id = 'v2-research' and o.name = p_report_id::text || '/preview.pdf'
$$;

-- The stored PDF is the one clients were given: never replaced, or unchanged since it was released.
create function v2_private.preview_is_released(p_report v2.research_reports) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_report.preview_released_at is null then not p_report.replacing
              else p_report.preview_released_at is not distinct from
                   v2_private.preview_changed_at(p_report.id) end
$$;

-- Delivered clients read the signed PDF of a signed report, and the stored PDF of an unsigned one
-- as long as it is the PDF they were given. Neither is readable while a replaced PDF awaits approval.
create or replace function v2_private.may_read_object(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select v2_private.owns_report(v2_private.object_report_id(p_name))
      or (p_name ~ '^[0-9a-f-]{36}/signed\.pdf$'
          and v2_private.can_see_report(v2_private.object_report_id(p_name))
          and not v2_private.replacement_awaits_approval(v2_private.object_report_id(p_name))
          and exists (select 1 from v2.research_reports r
                       where r.id = v2_private.object_report_id(p_name)
                         and r.esign_status = 'Signed'))
      or (p_name ~ '^[0-9a-f-]{36}/preview\.pdf$'
          and v2_private.can_see_report(v2_private.object_report_id(p_name))
          and not v2_private.replacement_awaits_approval(v2_private.object_report_id(p_name))
          and exists (select 1 from v2.research_reports r
                       where r.id = v2_private.object_report_id(p_name)
                         and r.esign_status <> 'Signed'
                         and v2_private.preview_is_released(r)))
$$;

-- A signature can only be asked for, or recorded, on the PDF the clients were given: not while a
-- replacement is open, and not on a stored PDF that was changed without the replacement being
-- finished. The eSign function checks first; this is the backstop.
create function v2_private.sign_needs_released_pdf() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.esign_status is distinct from old.esign_status
     and new.esign_status in ('Requested', 'Signed')
     and (old.replacing or not v2_private.preview_is_released(old)) then
    raise exception 'This report''s PDF is being replaced. Finish the replacement (Replace PDF) before it is signed.';
  end if;
  return new;
end $$;
create trigger research_reports_sign_needs_released_pdf
  before update of esign_status on v2.research_reports
  for each row execute function v2_private.sign_needs_released_pdf();

-- Tells every client who holds the report that its PDF changed. Returns how many were told.
create function v2_private.notify_report_replaced(p_report_id uuid, p_reason text) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_title text;
  v_client record;
  v_count int := 0;
begin
  -- Claimed first, so two callers at once cannot both tell the clients.
  update v2.report_versions set notified_at = now()
   where report_id = p_report_id and notified_at is null;
  if not found then
    return 0;
  end if;
  update v2.research_reports set replacement_untold = false
   where id = p_report_id and replacement_untold;
  select title into v_title from v2.research_reports where id = p_report_id;
  for v_client in
    select p.id, p.full_name, p.email from v2.research_deliveries d
      join v2.profiles p on p.id = d.client_id where d.report_id = p_report_id
  loop
    v_count := v_count + 1;
    insert into v2.email_log (mail_ref, report_id, recipient_id, recipient_email, recipient_name,
                              subject, mail_type, body, created_by)
    values ('MAIL-' || nextval('v2_private.mail_ref_seq'), p_report_id, v_client.id, v_client.email,
            v_client.full_name, 'Updated report: ' || v_title, 'Research report',
            'Your research report ' || v_title || ' has been updated. Reason: ' || p_reason ||
            E'\n\nThe new PDF is available under Reports received. No new broker order has been sent.',
            (select auth.uid()));
    insert into v2.client_notifications (alert_ref, client_id, channel, title, detail)
    values ('ALT-' || nextval('v2_private.mail_ref_seq'), v_client.id, 'In-app',
            'Research report updated',
            v_title || ' has a new PDF under Reports received. Reason: ' || p_reason);
  end loop;
  return v_count;
end $$;

create or replace function v2.begin_report_replacement(p_report_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_report v2.research_reports;
begin
  if not v2_private.owns_report(p_report_id) then
    raise exception 'Only the report''s author or Admin can replace it' using errcode = '42501';
  end if;
  select * into v_report from v2.research_reports where id = p_report_id for update;
  if v_report.voided_at is not null then
    raise exception 'This report is withdrawn, so its PDF cannot be replaced';
  end if;
  if not exists (select 1 from v2.research_deliveries where report_id = p_report_id) then
    raise exception 'This report has not been sent to any client';
  end if;
  -- Which stored PDF the clients have is noted the first time only. "Replace again" just reopens
  -- the window, so a change made since is never taken for the PDF they were given.
  update v2.research_reports
     set replacing = true, replacing_since = now(),
         preview_released_at = coalesce(preview_released_at,
                                        v2_private.preview_changed_at(p_report_id))
   where id = p_report_id;
  perform v2_private.log_audit('report.replace_started', 'research_report', v_report.report_ref,
                               jsonb_build_object('version', v_report.pdf_version,
                                                  'was_signed', v_report.esign_status = 'Signed',
                                                  'reopened', v_report.replacing));
  return jsonb_build_object('version', v_report.pdf_version,
                            'source', coalesce(v_report.signed_pdf_path,
                                               p_report_id::text || '/preview.pdf'),
                            'archive', v2_private.archive_path(v_report));
end $$;

-- Closes a replacement that was started and not carried through. Refused once the stored PDF has
-- been changed: from then on the only honest way out is to finish, which versions it and tells
-- the clients.
create function v2.cancel_report_replacement(p_report_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_report v2.research_reports;
begin
  if not v2_private.owns_report(p_report_id) then
    raise exception 'Only the report''s author or Admin can do this' using errcode = '42501';
  end if;
  select * into v_report from v2.research_reports where id = p_report_id for update;
  if not v_report.replacing or v_report.voided_at is not null then
    return jsonb_build_object('cancelled', false);
  end if;
  if v2_private.preview_changed_at(p_report_id) is distinct from v_report.preview_released_at then
    raise exception 'The PDF has already been changed. Press Replace again and finish, so clients are told.';
  end if;
  -- preview_released_at stays: if an upload started before this lands afterwards, the changed
  -- PDF is closed to clients until a replacement is finished.
  update v2.research_reports set replacing = false, replacing_since = null where id = p_report_id;
  perform v2_private.log_audit('report.replace_cancelled', 'research_report', v_report.report_ref,
                               jsonb_build_object('version', v_report.pdf_version));
  return jsonb_build_object('cancelled', true);
end $$;

create or replace function v2.finish_report_replacement(p_report_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_report v2.research_reports;
  v_reason text := trim(coalesce(p_reason, ''));
  v_archive text;
  v_new timestamptz;
  v_wait boolean;
  v_count int := 0;
begin
  if not v2_private.owns_report(p_report_id) then
    raise exception 'Only the report''s author or Admin can replace it' using errcode = '42501';
  end if;
  if char_length(v_reason) not between 5 and 300 then
    raise exception 'Say why the report is being replaced (5 to 300 characters)';
  end if;
  select * into v_report from v2.research_reports where id = p_report_id for update;
  if not v_report.replacing then
    raise exception 'Start the replacement again';
  end if;
  if v_report.replacing_since is null
     or v_report.replacing_since <= now() - interval '15 minutes' then
    raise exception 'The replacement was started more than 15 minutes ago. Press Replace again.';
  end if;
  v_archive := v2_private.archive_path(v_report);
  if not exists (select 1 from storage.objects o
                  where o.bucket_id = 'v2-research' and o.name = v_archive) then
    raise exception 'The earlier PDF was not archived. Press Replace again.';
  end if;
  v_new := v2_private.preview_changed_at(p_report_id);
  if v_new is null or v_new is not distinct from v_report.preview_released_at then
    raise exception 'The new PDF was not uploaded. Press Replace again.';
  end if;
  -- Read under a lock, so approval being switched off at this moment cannot leave these clients
  -- untold.
  select value = 'true'::jsonb into v_wait from v2_private.portal_settings
   where key = 'second_approval' for share;
  v_wait := coalesce(v_wait, false);
  -- A signature asked for on the earlier PDF must not be completed onto this one.
  update v2.esign_requests set status = 'Expired'
   where report_id = p_report_id and status = 'Requested';

  insert into v2.report_versions (report_id, version, archive_path, was_signed, reason, replaced_by)
  values (p_report_id, v_report.pdf_version, v_archive,
          v_report.esign_status = 'Signed', v_reason, (select auth.uid()));
  update v2.research_reports
     set replacing = false, replacing_since = null, preview_released_at = v_new,
         replacement_untold = true, replacement_by = (select auth.uid()),
         pdf_version = pdf_version + 1,
         esign_status = 'Unsigned', signed_at = null, signer_name = null, signed_pdf_path = null,
         approved_at = null, approved_by = null, approved_by_login = null
   where id = p_report_id;

  -- With approval on, clients are told when the new PDF is approved (approve_research_report).
  if not v_wait then
    v_count := v2_private.notify_report_replaced(p_report_id, v_reason);
  end if;

  perform v2_private.log_audit('report.replaced', 'research_report', v_report.report_ref,
                               jsonb_build_object('version', v_report.pdf_version + 1,
                                                  'was_signed', v_report.esign_status = 'Signed',
                                                  'clients', v_count, 'reason', v_reason,
                                                  'awaiting_approval', v_wait));
  return jsonb_build_object('clients', v_count, 'awaiting_approval', v_wait);
end $$;

-- As before, and: approving a replaced PDF is what releases it to the clients who hold the report.
-- The screen says which version the Admin was looking at; if the PDF was replaced meanwhile, the
-- approval is refused rather than given to a PDF nobody saw.
drop function v2.approve_research_report(uuid);
create function v2.approve_research_report(p_report_id uuid, p_pdf_version int default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r v2.research_reports;
  v_login text;
  v_reason text;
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
  select login_id into v_login from v2.profiles where id = (select auth.uid());
  update v2.research_reports
     set approved_at = now(), approved_by = (select auth.uid()), approved_by_login = v_login
   where id = p_report_id;

  select v.reason into v_reason from v2.report_versions v
   where v.report_id = p_report_id and v.notified_at is null
   order by v.version desc limit 1;
  if v_reason is not null then
    v_told := v2_private.notify_report_replaced(p_report_id, v_reason);
  end if;

  perform v2_private.log_audit('report.approved', 'research_report', v_r.report_ref,
                               jsonb_build_object('pdf_version', v_r.pdf_version,
                                                  'clients_told', v_told));
  return jsonb_build_object('report_ref', v_r.report_ref, 'approved_by', v_login,
                            'clients_told', v_told);
end $$;

-- Switching approval off releases any replaced PDF that was waiting, so its clients are told too.
create or replace function v2.set_report_approval_required(p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_admins int;
  v_waiting record;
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
  if not p_on then
    for v_waiting in
      select distinct on (v.report_id) v.report_id, v.reason
        from v2.report_versions v join v2.research_reports r on r.id = v.report_id
       where v.notified_at is null and r.voided_at is null
       order by v.report_id, v.version desc
    loop
      perform v2_private.notify_report_replaced(v_waiting.report_id, v_waiting.reason);
    end loop;
  end if;
  perform v2_private.log_audit('settings.second_approval', 'setting', 'second_approval',
                               jsonb_build_object('required', p_on));
  return jsonb_build_object('required', p_on);
end $$;

revoke all on function v2_private.archive_path(v2.research_reports) from public, anon, authenticated;
revoke all on function v2_private.replacement_awaits_approval(uuid) from public, anon, authenticated;
revoke all on function v2_private.replacement_open(uuid) from public, anon, authenticated;
revoke all on function v2_private.preview_changed_at(uuid) from public, anon, authenticated;
revoke all on function v2_private.preview_is_released(v2.research_reports) from public, anon, authenticated;
revoke all on function v2_private.sign_needs_released_pdf() from public, anon, authenticated;
revoke all on function v2.approve_research_report(uuid, int) from public, anon, authenticated;
grant execute on function v2.approve_research_report(uuid, int) to authenticated;
revoke all on function v2_private.notify_report_replaced(uuid, text) from public, anon, authenticated;
revoke all on function v2_private.author_may_overwrite(text) from public, anon;
grant execute on function v2_private.author_may_overwrite(text) to authenticated;
revoke all on function v2.cancel_report_replacement(uuid) from public, anon, authenticated;
grant execute on function v2.cancel_report_replacement(uuid) to authenticated;

commit;
notify pgrst, 'reload schema';
