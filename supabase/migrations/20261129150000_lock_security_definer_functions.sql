-- Lock the SECURITY DEFINER RPCs that anon can execute and that no browser,
-- public quote, or booking client calls. Trigger functions are not changed:
-- crm_capture_installer_revision(), crm_fulfillment_scope_event(), and
-- crm_task_business_event() return trigger and run only from their triggers.
-- Both locked functions already have search_path = public in production.
-- If a locked function is missing search_path, set it to public. An existing
-- search_path is left unchanged. Trigger functions are not altered.
-- No data changes and no role passwords.

revoke all on function public.crm_create_commission_payment_batch(text, date, date, numeric, text, text, jsonb, jsonb)
  from public, anon, authenticated;

grant execute on function public.crm_create_commission_payment_batch(text, date, date, numeric, text, text, jsonb, jsonb)
  to service_role;

revoke all on function public.claim_crm_feedback_request(uuid, integer, text, text)
  from public, anon, authenticated;

grant execute on function public.claim_crm_feedback_request(uuid, integer, text, text)
  to service_role;

do $$
declare
  rec record;
begin
  for rec in
    select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('crm_create_commission_payment_batch', 'claim_crm_feedback_request')
      and not exists (
        select 1
        from unnest(coalesce(p.proconfig, array[]::text[])) as cfg
        where cfg like 'search_path=%'
      )
  loop
    execute format(
      'alter function %I.%I(%s) set search_path = public',
      rec.nspname,
      rec.proname,
      rec.args
    );
  end loop;
end $$;
