-- Aadhaar eSign: show and keep who signed, as on Aadhaar.
--   v2.profiles.esign_name: the name in the person's Aadhaar eSign certificate, learned by the esign
--     Edge Function after their first signing and sent with every later one, so the visible
--     signature box shows the name as on Aadhaar instead of the portal account's name.
--   v2.esign_requests.signer_certificate: the signer certificate's details for each signing
--     (name, organization, state, PIN code, title, issuing CA, serial, validity), as evidence.
-- The Aadhaar number is not in the certificate and is never stored.
alter table v2.profiles add column if not exists esign_name text;
alter table v2.esign_requests add column if not exists signer_certificate jsonb;
notify pgrst, 'reload schema';
