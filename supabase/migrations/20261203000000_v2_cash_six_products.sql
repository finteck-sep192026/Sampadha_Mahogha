-- Cash Segment: six products instead of three. An uploaded Cash report is for one of
--   TT Telugu Titans · MGC Mega Cap · LC Large Cap · MC Mid Cap · SC Small Cap · MIC Micro Cap
-- (the same list is CASH_PRODUCTS in Sampadha-v2/cash-segment.js: change both together).
-- Existing reports keep their product and title. New uploads are titled with the product's name,
-- e.g. "Telugu Titans Cash Monthly Report", because clients see the title in their email and
-- under Reports received.
-- The older CSV and research-pack functions (create_cash_report_draft, create_cash_pack_draft) are
-- not offered by the portal any more and stay on LC/MC/SC.
-- Safe to apply before the site is published: the current site only sends LC, MC or SC.

alter table v2.research_reports drop constraint research_reports_cash_product_check;
alter table v2.research_reports add constraint research_reports_cash_product_check
  check (cash_product in ('TT', 'MGC', 'LC', 'MC', 'SC', 'MIC'));

create or replace function v2.create_cash_upload_draft(p_product text, p_frequency text,
                                                       p_file_name text, p_pdf_sha256 text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_ref text := 'CASH-' || nextval('v2_private.report_ref_seq');
  v_product text := upper(trim(coalesce(p_product, '')));
  v_frequency text := trim(coalesce(p_frequency, ''));
  v_file text := trim(coalesce(p_file_name, ''));
  v_name text;
  v_title text;
begin
  if not v2_private.is_role('ra', 'admin') then
    raise exception 'Research workspace access required' using errcode = '42501';
  end if;
  v_name := case v_product
    when 'TT' then 'Telugu Titans'
    when 'MGC' then 'Mega Cap'
    when 'LC' then 'Large Cap'
    when 'MC' then 'Mid Cap'
    when 'SC' then 'Small Cap'
    when 'MIC' then 'Micro Cap'
  end;
  if v_name is null then
    raise exception 'Select Telugu Titans, Mega Cap, Large Cap, Mid Cap, Small Cap or Micro Cap';
  end if;
  if v_frequency not in ('Monthly', 'Quarterly', 'Half-Yearly') then
    raise exception 'Select Monthly, Quarterly or Half-Yearly';
  end if;
  if char_length(v_file) not between 1 and 200 then
    raise exception 'The PDF file name is missing';
  end if;
  if coalesce(p_pdf_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'The PDF fingerprint is missing';
  end if;
  v_title := v_name || ' Cash ' || v_frequency || ' Report';

  insert into v2.research_reports (report_ref, author_id, title, product, sections, content_hash,
                                   segment, cash_product, frequency, source_file, cash_kind)
  values (v_ref, (select auth.uid()), v_title, 'Cash', '{}'::jsonb, p_pdf_sha256,
          'Cash', v_product, v_frequency, v_file, 'upload')
  returning id into v_id;

  perform v2_private.log_audit('report.created', 'research_report', v_ref,
                               jsonb_build_object('segment', 'Cash', 'kind', 'uploaded PDF',
                                                  'product', v_product, 'frequency', v_frequency,
                                                  'file', v_file));
  return jsonb_build_object('id', v_id, 'report_ref', v_ref, 'title', v_title);
end $$;

revoke all on function v2.create_cash_upload_draft(text, text, text, text) from public, anon, authenticated;
grant execute on function v2.create_cash_upload_draft(text, text, text, text) to authenticated;
notify pgrst, 'reload schema';
