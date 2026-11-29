-- 805 only. Apply after Mike confirms; keep bot roles NOLOGIN until reviewed.
-- Timestamp sorts after 20261129140000_bot_single_writer_roles.sql.
-- This SECURITY DEFINER function records commission payments. Only the
-- authenticated server may invoke it; granting service_role alone did not
-- remove PostgreSQL's default PUBLIC EXECUTE or Supabase's explicit grants.
-- crm_capture_installer_revision, crm_fulfillment_scope_event, and
-- crm_task_business_event are trigger functions. Their EXECUTE grants stay
-- unchanged so the table owner can still fire them.
revoke all on function public.crm_create_commission_payment_batch(
  text, date, date, numeric, text, text, jsonb, jsonb
) from public, anon, authenticated;

grant execute on function public.crm_create_commission_payment_batch(
  text, date, date, numeric, text, text, jsonb, jsonb
) to service_role;

-- Restore the access intended by the quote-builder migrations: authenticated
-- CRM requests and the server, not anonymous requests or arbitrary SQL roles.
-- Function bodies, RLS policies, and authenticated grants stay unchanged.
revoke all on function public.is_805_crm_user() from public, anon;
revoke all on function public.is_805_sales_quote(uuid) from public, anon;
revoke all on function public.is_805_sales_quote_line_item(uuid) from public, anon;
revoke all on function public.next_quote_number(text) from public, anon;
grant execute on function public.is_805_crm_user() to authenticated, service_role;
grant execute on function public.is_805_sales_quote(uuid) to authenticated, service_role;
grant execute on function public.is_805_sales_quote_line_item(uuid) to authenticated, service_role;
grant execute on function public.next_quote_number(text) to authenticated, service_role;

-- The integration route authenticates callers and uses the service client.
-- A PUBLIC revoke alone did not remove the explicit Supabase client grants.
revoke all on function public.claim_crm_feedback_request(uuid, integer, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_crm_feedback_request(uuid, integer, text, text)
  to service_role;
