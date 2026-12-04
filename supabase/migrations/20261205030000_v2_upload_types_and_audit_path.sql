-- Two small hardening changes from the 4 Dec 2026 review.
--
-- 1. The private bucket accepted any image type ('image/*'), which includes SVG: an image format
--    that can carry script. The portal only ever needs PNG and JPEG pictures, PDFs and the weekly
--    master spreadsheets, so the bucket now accepts exactly those. Report attachments get the same
--    rule in their own table.
-- 2. v2_private.audit_log_immutable, the function that keeps the audit trail append-only, was the
--    one function without a fixed search_path (Supabase Security Advisor).
begin;

update storage.buckets
   set allowed_mime_types = array[
     'image/png', 'image/jpeg', 'application/pdf', 'text/csv', 'application/vnd.ms-excel',
     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
 where id = 'v2-research';

-- New and re-registered attachments only (not valid): rows already there are left as they are.
alter table v2.research_attachments
  add constraint research_attachments_safe_type
  check (mime_type in ('image/png', 'image/jpeg', 'application/pdf')) not valid;

alter function v2_private.audit_log_immutable() set search_path = '';

commit;
