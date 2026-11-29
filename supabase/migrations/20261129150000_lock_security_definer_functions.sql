-- Lock the SECURITY DEFINER RPCs that anon can execute and that no browser,
-- public quote, or booking client calls. Trigger functions are not changed:
-- crm_capture_installer_revision(), crm_fulfillment_scope_event(), and
-- crm_task_business_event() return trigger and run only from their triggers.
-- search_path is already set on each function named here, so this file does
-- not alter it. No data changes and no role passwords.

revoke all on function public.crm_create_commission_payment_batch(text, date, date, numeric, text, text, jsonb, jsonb)
  from public, anon, authenticated;

grant execute on function public.crm_create_commission_payment_batch(text, date, date, numeric, text, text, jsonb, jsonb)
  to service_role;

revoke all on function public.claim_crm_feedback_request(uuid, integer, text, text)
  from public, anon, authenticated;

grant execute on function public.claim_crm_feedback_request(uuid, integer, text, text)
  to service_role;
