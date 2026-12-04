-- Aadhaar eSign evidence from the provider, for report signings (v2.esign_requests) and client
-- document signings (v2.client_documents):
--   nsdl_transaction    NSDL's transaction number for the signature, read from the signed file's
--                       name (surepass_…_nsdl_<number>.pdf); the reference NSDL and the eSign
--                       provider know the signature by.
--   provider_file_name  the signed file's name as FinAnalyz served it.
--   provider_reply      FinAnalyz's full /status (and, once signed, /download) replies, with
--                       links cut to their address so no temporary download key is kept.
-- Written by the esign and client-esign Edge Functions from 20261204 on; earlier signings have
-- only the four status fields in provider_status.
alter table v2.esign_requests
  add column if not exists nsdl_transaction text,
  add column if not exists provider_file_name text,
  add column if not exists provider_reply jsonb;
alter table v2.client_documents
  add column if not exists nsdl_transaction text,
  add column if not exists provider_file_name text,
  add column if not exists provider_reply jsonb;
notify pgrst, 'reload schema';
