-- Removes what the retired v1 portal (Sampadha-mah) kept in this project: its 16 tables, type and
-- functions in schema public, and its helper schema private. The live portal uses schema v2 only;
-- on 4 Dec 2026 nothing outside v1 depended on these (no foreign keys, views, policies, triggers,
-- scheduled jobs or v2 functions refer to them).
-- Backup taken first, and a restore rehearsed: E:\Sampadha_Mahogha_archive\v1-database-2026-12-04
-- (schema.sql + data/*.json, 167 rows). Kept: public.rls_auto_enable, Supabase's own helper behind
-- the ensure_rls event trigger.
-- One query, so one transaction: all of it is dropped, or none of it.

drop table if exists
  public.audit_log,
  public.cash_recommendations,
  public.client_applications,
  public.client_notifications,
  public.email_log,
  public.multi_recommendations,
  public.otp_consumptions,
  public.payments,
  public.plans,
  public.profiles,
  public.research_deliveries,
  public.research_leg_exits,
  public.research_legs,
  public.research_reports,
  public.strategies,
  public.subscriptions
  cascade;

drop function if exists public.resolve_login(text);
drop function if exists public.submit_client_application(jsonb);
drop function if exists public.decide_client_application(text, boolean);
drop function if exists public.list_research_clients();
drop function if exists public.create_research_draft(text, jsonb, jsonb);
drop function if exists public.close_research_leg(uuid, integer, numeric);
drop function if exists public.mark_notifications_read();
drop function if exists public.send_research_report(uuid, text[], text[]);
-- The private helpers use app_role, so they go before it.
drop schema if exists private cascade;
drop type if exists public.app_role;

notify pgrst, 'reload schema';
