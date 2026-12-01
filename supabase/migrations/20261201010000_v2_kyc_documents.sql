-- KYC record with documents.
--
-- KYC was one line of text on the client's profile ("Verified • 06 Nov 2026") with nothing behind
-- it. This adds the documents themselves: each client's PAN card, address proof, bank proof and so
-- on, uploaded by the client or by Admin, with who checked each one, when, and the reason when one
-- is rejected.
-- * Files are private: only the client they belong to and Admin can read them. Sales cannot.
-- * Nothing is ever deleted or replaced. A rejected document stays on record and the client
--   uploads a new one; KYC records have to be kept.
-- * The overall KYC status on the profile is still set by Admin on the Compliance page. This
--   migration does not change it.
begin;

create table v2.kyc_documents (
  id uuid primary key,
  client_id uuid not null references v2.profiles (id) on delete restrict,
  kind text not null check (kind in ('PAN card', 'Aadhaar (masked)', 'Address proof', 'Bank proof',
                                     'Photograph', 'Signature', 'KRA or CKYC record', 'Other')),
  file_name text not null,
  storage_path text not null unique,
  size_bytes bigint not null,
  note text,
  status text not null default 'Submitted' check (status in ('Submitted', 'Verified', 'Rejected')),
  uploaded_by uuid not null references v2.profiles (id),
  uploaded_by_login text not null,
  uploaded_at timestamptz not null default now(),
  reviewed_by uuid references v2.profiles (id),
  reviewed_by_login text,
  reviewed_at timestamptz,
  review_note text
);
create index v2_kyc_documents_client_idx on v2.kyc_documents (client_id, uploaded_at desc);
alter table v2.kyc_documents enable row level security;
create policy kyc_documents_read on v2.kyc_documents for select to authenticated
  using (client_id = (select auth.uid()) or v2_private.is_role('admin'));
grant select on v2.kyc_documents to authenticated;
grant all on v2.kyc_documents to service_role;

-- Files live at kyc/<client id>/<document id>.<pdf|jpg|jpeg|png> in the private bucket.
create function v2_private.kyc_object_owner(p_name text) returns uuid
language sql immutable set search_path = '' as $$
  select case when p_name ~ '^kyc/[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|jpeg|png)$'
              then split_part(p_name, '/', 2)::uuid end
$$;
create policy v2_kyc_files_read on storage.objects for select to authenticated
  using (bucket_id = 'v2-research' and v2_private.kyc_object_owner(name) is not null
         and (v2_private.kyc_object_owner(name) = (select auth.uid())
              or v2_private.is_role('admin')));
create policy v2_kyc_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'v2-research' and v2_private.kyc_object_owner(name) is not null
              and (v2_private.kyc_object_owner(name) = (select auth.uid())
                   or v2_private.is_role('admin')));

-- Registers a file the caller has just uploaded. p_login_id is the client it belongs to; a client
-- leaves it null and can only add to their own record.
create function v2.add_kyc_document(p_id uuid, p_login_id text, p_kind text, p_file_name text,
                                    p_extension text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me v2.profiles;
  v_client v2.profiles;
  v_path text;
  v_size bigint;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  select * into v_me from v2.profiles where id = (select auth.uid()) and is_active;
  if not found or v_me.role not in ('admin', 'client') then
    raise exception 'Only the client or an Admin can add a KYC document' using errcode = '42501';
  end if;
  if v_me.role = 'client' then
    v_client := v_me;
  else
    select * into v_client from v2.profiles
     where role = 'client' and upper(login_id) = upper(trim(coalesce(p_login_id, '')));
    if not found then
      raise exception 'Client % not found', p_login_id;
    end if;
  end if;
  if p_kind is null or p_kind not in ('PAN card', 'Aadhaar (masked)', 'Address proof', 'Bank proof',
                                      'Photograph', 'Signature', 'KRA or CKYC record', 'Other') then
    raise exception 'Choose the kind of document';
  end if;
  if p_extension is null or p_extension not in ('pdf', 'jpg', 'jpeg', 'png') then
    raise exception 'The file must be a PDF, JPG or PNG';
  end if;
  if length(coalesce(v_note, '')) > 300 then
    raise exception 'Keep the note to 300 characters';
  end if;
  v_path := 'kyc/' || v_client.id || '/' || p_id || '.' || p_extension;
  select (metadata ->> 'size')::bigint into v_size from storage.objects
   where bucket_id = 'v2-research' and name = v_path and owner_id = (select auth.uid())::text;
  if not found then
    raise exception 'Upload the file first';
  end if;
  if v_size is null or v_size not between 1 and 10485760 then
    raise exception 'The file must be 10 MB or smaller';
  end if;
  insert into v2.kyc_documents (id, client_id, kind, file_name, storage_path, size_bytes, note,
                                uploaded_by, uploaded_by_login)
  values (p_id, v_client.id, p_kind,
          left(coalesce(nullif(trim(p_file_name), ''), 'document.' || p_extension), 200),
          v_path, v_size, v_note, v_me.id, v_me.login_id);
  perform v2_private.log_audit('kyc.document_added', 'client_profile', v_client.login_id,
                               jsonb_build_object('kind', p_kind, 'by', v_me.role));
  return jsonb_build_object('login_id', v_client.login_id, 'kind', p_kind);
end $$;

-- Admin checks a document against the original and records the result. A decision can be changed
-- later; each change is in the audit trail.
create function v2.review_kyc_document(p_id uuid, p_status text, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_d v2.kyc_documents;
  v_me v2.profiles;
  v_login text;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if not v2_private.is_role('admin') then
    raise exception 'Only an Admin can verify a KYC document' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('Verified', 'Rejected') then
    raise exception 'Choose Verified or Rejected';
  end if;
  if p_status = 'Rejected' and length(coalesce(v_note, '')) < 5 then
    raise exception 'Say why it is rejected: the client sees the reason';
  end if;
  if length(coalesce(v_note, '')) > 300 then
    raise exception 'Keep the note to 300 characters';
  end if;
  select * into v_d from v2.kyc_documents where id = p_id for update;
  if not found then
    raise exception 'Document not found';
  end if;
  select * into v_me from v2.profiles where id = (select auth.uid());
  if v_d.uploaded_by = v_me.id and p_status = 'Verified' then
    raise exception 'You uploaded this document, so another Admin has to verify it';
  end if;
  update v2.kyc_documents
     set status = p_status, reviewed_by = v_me.id, reviewed_by_login = v_me.login_id,
         reviewed_at = now(), review_note = v_note
   where id = p_id;
  select login_id into v_login from v2.profiles where id = v_d.client_id;
  perform v2_private.log_audit('kyc.document_' || lower(p_status), 'client_profile', v_login,
                               jsonb_build_object('kind', v_d.kind, 'note', v_note,
                                                  'was', v_d.status));
  return jsonb_build_object('login_id', v_login, 'kind', v_d.kind, 'status', p_status);
end $$;

revoke all on function v2_private.kyc_object_owner(text) from public, anon;
grant execute on function v2_private.kyc_object_owner(text) to authenticated;
revoke all on function v2.add_kyc_document(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function v2.review_kyc_document(uuid, text, text) from public, anon, authenticated;
grant execute on function v2.add_kyc_document(uuid, text, text, text, text, text) to authenticated;
grant execute on function v2.review_kyc_document(uuid, text, text) to authenticated;

commit;
