-- Phase 2, part one: the records a research analyst has to keep cannot be deleted by accident.
--
-- 1. Deleting a login used to delete that client's subscriptions, payments, risk profiles, signed
--    documents, consents, alerts and the record of every report delivered to them; deleting a
--    report would have taken its recommendations, exits, filings and signatures with it. SEBI
--    expects these kept for years. Now the database refuses: a login with records cannot be
--    deleted (turn its access off instead), and a report with records cannot be deleted
--    (withdraw it instead). Short-lived technical rows (sign-in codes, Gmail tokens and links,
--    one-time links) still go with the login.
-- 2. The audit trail: server-side code could still update, delete or empty it, and wrote the
--    actor's login as free text. Those rights are removed, emptying is blocked for everyone, and
--    v2.audit_write records an entry from the actor's id, looking the login up itself.
--    (Server functions keep the right to insert until every one of them uses audit_write.)
-- 3. Changes to the broker order addresses are now in the audit trail.
-- 4. A Cash working file can be deleted only by the person who uploaded it, or an Admin.
-- 5. One application PDF cannot be attached to two applications (attaching a PDF is what lets
--    its submitter read it back, so claiming another application's file is refused).
-- 6. email_log.last_tried_at: when a failed email was last tried, so the mailer can space its
--    retries from the last try.
begin;

-- ───────────── 1. records are kept ─────────────
alter table v2.subscriptions
  drop constraint subscriptions_client_id_fkey,
  add constraint subscriptions_client_id_fkey
    foreign key (client_id) references v2.profiles (id) on delete restrict;
alter table v2.payments
  drop constraint payments_client_id_fkey,
  add constraint payments_client_id_fkey
    foreign key (client_id) references v2.profiles (id) on delete restrict;
alter table v2.risk_profiles
  drop constraint risk_profiles_client_id_fkey,
  add constraint risk_profiles_client_id_fkey
    foreign key (client_id) references v2.profiles (id) on delete restrict;
alter table v2.client_documents
  drop constraint client_documents_client_id_fkey,
  add constraint client_documents_client_id_fkey
    foreign key (client_id) references v2.profiles (id) on delete restrict;
alter table v2.broker_email_consents
  drop constraint broker_email_consents_client_id_fkey,
  add constraint broker_email_consents_client_id_fkey
    foreign key (client_id) references v2.profiles (id) on delete restrict;
alter table v2.client_notifications
  drop constraint client_notifications_client_id_fkey,
  add constraint client_notifications_client_id_fkey
    foreign key (client_id) references v2.profiles (id) on delete restrict;
alter table v2.research_deliveries
  drop constraint research_deliveries_client_id_fkey,
  add constraint research_deliveries_client_id_fkey
    foreign key (client_id) references v2.profiles (id) on delete restrict,
  drop constraint research_deliveries_report_id_fkey,
  add constraint research_deliveries_report_id_fkey
    foreign key (report_id) references v2.research_reports (id) on delete restrict;
alter table v2.research_legs
  drop constraint research_legs_report_id_fkey,
  add constraint research_legs_report_id_fkey
    foreign key (report_id) references v2.research_reports (id) on delete restrict;
alter table v2.research_leg_exits
  drop constraint research_leg_exits_leg_id_fkey,
  add constraint research_leg_exits_leg_id_fkey
    foreign key (leg_id) references v2.research_legs (id) on delete restrict;
alter table v2.research_attachments
  drop constraint research_attachments_report_id_fkey,
  add constraint research_attachments_report_id_fkey
    foreign key (report_id) references v2.research_reports (id) on delete restrict;
alter table v2.cash_report_rows
  drop constraint cash_report_rows_report_id_fkey,
  add constraint cash_report_rows_report_id_fkey
    foreign key (report_id) references v2.research_reports (id) on delete restrict;
alter table v2.parrva_submissions
  drop constraint parrva_submissions_report_id_fkey,
  add constraint parrva_submissions_report_id_fkey
    foreign key (report_id) references v2.research_reports (id) on delete restrict;
alter table v2.esign_requests
  drop constraint esign_requests_report_id_fkey,
  add constraint esign_requests_report_id_fkey
    foreign key (report_id) references v2.research_reports (id) on delete restrict;
alter table v2.report_versions
  drop constraint report_versions_report_id_fkey,
  add constraint report_versions_report_id_fkey
    foreign key (report_id) references v2.research_reports (id) on delete restrict;

-- ───────────── 2. the audit trail ─────────────
revoke update, delete, truncate on v2.audit_log from service_role, authenticated, anon;

-- The row trigger already refuses UPDATE and DELETE for everyone; this refuses TRUNCATE too.
create trigger audit_log_no_truncate before truncate on v2.audit_log
  for each statement execute function v2_private.audit_log_immutable();

-- For server functions (service role only): one entry, with the actor's login read from their
-- profile rather than passed in.
create function v2.audit_write(p_actor uuid, p_action text, p_entity text, p_ref text,
                               p_detail jsonb default '{}')
returns void
language sql security definer set search_path = '' as $$
  insert into v2.audit_log (actor_id, actor_login, action, entity, entity_ref, detail)
  select p_actor, (select login_id from v2.profiles where id = p_actor),
         p_action, p_entity, p_ref, coalesce(p_detail, '{}'::jsonb)
$$;
revoke all on function v2.audit_write(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function v2.audit_write(uuid, text, text, text, jsonb) to service_role;

-- ───────────── 3. broker order addresses ─────────────
create function v2_private.audit_broker_desk() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform v2_private.log_audit('broker_desk.removed', 'broker_desk', old.name,
                                 jsonb_build_object('order_email', old.order_email,
                                                    'order_cc', old.order_cc));
    return old;
  end if;
  if tg_op = 'INSERT' then
    perform v2_private.log_audit('broker_desk.added', 'broker_desk', new.name,
                                 jsonb_build_object('order_email', new.order_email,
                                                    'order_cc', new.order_cc));
  elsif old.order_email is distinct from new.order_email
     or old.order_cc is distinct from new.order_cc then
    perform v2_private.log_audit('broker_desk.changed', 'broker_desk', new.name,
                                 jsonb_build_object('order_email', new.order_email,
                                                    'order_cc', new.order_cc,
                                                    'was_order_email', old.order_email,
                                                    'was_order_cc', old.order_cc));
  end if;
  return new;
end $$;
create trigger broker_desks_audited
  after insert or update or delete on v2.broker_desks
  for each row execute function v2_private.audit_broker_desk();
revoke all on function v2_private.audit_broker_desk() from public, anon, authenticated;

-- ───────────── 4. Cash working files ─────────────
drop policy cash_files_delete on v2.cash_files;
create policy cash_files_delete on v2.cash_files for delete to authenticated
  using (v2_private.is_role('admin')
         or (v2_private.is_role('ra') and uploaded_by = (select auth.uid())));

create function v2_private.may_delete_cash_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select v2_private.is_role('admin')
      or (v2_private.is_role('ra')
          and exists (select 1 from v2.cash_files f
                       where f.storage_path = p_name and f.uploaded_by = (select auth.uid())))
$$;
revoke all on function v2_private.may_delete_cash_file(text) from public, anon;
grant execute on function v2_private.may_delete_cash_file(text) to authenticated;

drop policy v2_cash_files_delete on storage.objects;
create policy v2_cash_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'v2-research' and v2_private.is_cash_file_object(name)
         and v2_private.may_delete_cash_file(name));

-- ───────────── 5. application PDFs ─────────────
-- Checked where the application is written, so it holds however the row gets there.
create function v2_private.application_pdf_is_own() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.pdf_path is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.pdf_path is not distinct from old.pdf_path then
    return new;
  end if;
  if exists (select 1 from v2.client_applications a
              where a.pdf_path = new.pdf_path and a.id <> new.id) then
    raise exception 'That PDF already belongs to another application. Create the PDF again and resubmit.';
  end if;
  return new;
end $$;
create trigger client_applications_pdf_is_own
  before insert or update of pdf_path on v2.client_applications
  for each row execute function v2_private.application_pdf_is_own();
revoke all on function v2_private.application_pdf_is_own() from public, anon, authenticated;

-- ───────────── 6. email retries ─────────────
alter table v2.email_log add column last_tried_at timestamptz;

commit;
notify pgrst, 'reload schema';
