-- Client documents (agreements and consents signed with Aadhaar eSign in Compliance) get what
-- research reports have:
--   • v2.client_documents.signer_certificate: the signer certificate's details (name as on
--     Aadhaar, state, PIN, issuing CA, serial, validity), written by the client-esign function;
--   • the public and in-portal Verify pages recognise a signed document by its fingerprint
--     (client_documents.signed_sha256), as they do reports. Details only for an exact match.
alter table v2.client_documents add column if not exists signer_certificate jsonb;
create index if not exists client_documents_signed_sha256_idx on v2.client_documents (signed_sha256);

create or replace function v2.verify_signed_report(p_sha256 text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with fp as (
    select lower(coalesce(p_sha256, '')) as h
  ), report as (
    select e.*, r.report_ref, r.segment, r.cash_product, r.frequency, r.title, r.voided_at
      from v2.esign_requests e
      join v2.research_reports r on r.id = e.report_id, fp
     where fp.h ~ '^[0-9a-f]{64}$' and e.signed_sha256 = fp.h and e.status = 'Signed'
     order by e.signed_at desc
     limit 1
  ), doc as (
    select d.*
      from v2.client_documents d, fp
     where fp.h ~ '^[0-9a-f]{64}$' and d.signed_sha256 = fp.h and d.status = 'Signed'
     order by d.signed_at desc
     limit 1
  )
  select coalesce(
    (select jsonb_build_object(
       'found', true,
       'kind', 'report',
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
       from report h),
    (select jsonb_build_object(
       'found', true,
       'kind', 'document',
       'reportRef', d.doc_ref,
       'title', d.title,
       'signedAt', d.signed_at,
       'signer', coalesce(d.signer_certificate ->> 'commonName', d.signer_name),
       'signerFromCertificate', coalesce(d.signer_certificate ? 'commonName', false),
       'issuer', d.signer_certificate ->> 'issuer',
       'nsdlTransaction', d.nsdl_transaction,
       'provider', 'Aadhaar eSign (NSDL) through FinAnalyz',
       'sha256', d.signed_sha256,
       'latest', true,
       'withdrawnAt', null,
       'firm', 'Sampadha, SEBI-registered Research Analyst INH000031107')
       from doc d),
    jsonb_build_object('found', false))
$$;
revoke all on function v2.verify_signed_report(text) from public;
grant execute on function v2.verify_signed_report(text) to anon, authenticated;
notify pgrst, 'reload schema';
