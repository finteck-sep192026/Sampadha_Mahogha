-- Public report verification (Sampadha-v2/verify.html): anyone holding a signed report PDF can
-- check it is genuine without signing in. The page computes the file's SHA-256 in the browser (the
-- file is never uploaded) and asks verify_signed_report(); only an exact match returns details.
--   v2.esign_requests.signed_sha256: the fingerprint of each signed PDF, written by the esign Edge
--   Function; earlier signings are filled in from the audit trail ('report.esigned' entries carry
--   the provider session id and the signed file's fingerprint).
-- A report signed again (a replaced PDF) keeps every signed version: an older copy is still
-- recognised and reported as replaced.

alter table v2.esign_requests add column if not exists signed_sha256 text
  check (signed_sha256 ~ '^[0-9a-f]{64}$');
update v2.esign_requests e
   set signed_sha256 = a.detail ->> 'signed_pdf_sha256'
  from v2.audit_log a
 where a.action = 'report.esigned'
   and a.detail ->> 'client_id' = e.document_id
   and a.detail ->> 'signed_pdf_sha256' ~ '^[0-9a-f]{64}$'
   and e.signed_sha256 is null;
create index if not exists esign_requests_signed_sha256_idx on v2.esign_requests (signed_sha256);

create or replace function v2.verify_signed_report(p_sha256 text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with hit as (
    select e.*, r.report_ref, r.segment, r.cash_product, r.frequency, r.title, r.voided_at
      from v2.esign_requests e
      join v2.research_reports r on r.id = e.report_id
     where lower(coalesce(p_sha256, '')) ~ '^[0-9a-f]{64}$'
       and e.signed_sha256 = lower(p_sha256)
       and e.status = 'Signed'
     order by e.signed_at desc
     limit 1
  )
  select coalesce(
    (select jsonb_build_object(
       'found', true,
       'reportRef', h.report_ref,
       'segment', h.segment,
       'product', h.cash_product,
       'frequency', h.frequency,
       'title', h.title,
       'signedAt', h.signed_at,
       'signer', coalesce(h.signer_certificate ->> 'commonName', h.signer_name),
       'signerFromCertificate', coalesce(h.signer_certificate ? 'commonName', false),
       'issuer', h.signer_certificate ->> 'issuer',
       'nsdlTransaction', h.nsdl_transaction,
       'provider', 'Aadhaar eSign (NSDL) through FinAnalyz',
       'sha256', h.signed_sha256,
       'latest', not exists (select 1 from v2.esign_requests n
                              where n.report_id = h.report_id and n.status = 'Signed'
                                and n.signed_at > h.signed_at),
       'withdrawnAt', h.voided_at,
       'firm', 'Sampadha, SEBI-registered Research Analyst INH000031107')
       from hit h),
    jsonb_build_object('found', false))
$$;
revoke all on function v2.verify_signed_report(text) from public;
grant execute on function v2.verify_signed_report(text) to anon, authenticated;
notify pgrst, 'reload schema';
