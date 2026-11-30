-- Owner texts for hand-entered cash and check, and a wake for a new Stripe alert.
-- Additive. Not applied to production by the pull request that adds this file.
-- Does not update, send, or delete existing crm_stripe_alerts rows.
-- Stripe, Square, Mercury, and import receipts are not queued here.
--
-- Vault names to create after review (values stay in Vault):
--   owner_payment_alert_url
--   owner_payment_alert_secret
-- The secret must match Vercel OWNER_PAYMENT_ALERT_WEBHOOK_SECRET.
-- If either Vault value is missing, the payment still commits and no HTTP call is made.
-- The app also sends from the Stripe webhook and the CRM receipt screens.

create table public.crm_manual_payment_alerts (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null unique references public.crm_quote_bookkeeping_payments(id),
  status text not null default 'queued' check (
    status in ('queued', 'sending', 'accepted', 'delivered', 'failed', 'unknown')
  ),
  body text,
  provider_sid text unique,
  provider_status text,
  error text,
  created_at timestamptz not null default now(),
  attempted_at timestamptz,
  delivered_at timestamptz
);

comment on table public.crm_manual_payment_alerts is
  'One owner text per hand-entered cash or check receipt. Service role only. Stripe and Square receipts are not inserted here.';

create index crm_manual_payment_alerts_queued_idx
  on public.crm_manual_payment_alerts (created_at, id)
  where status = 'queued';

alter table public.crm_manual_payment_alerts enable row level security;
alter table public.crm_manual_payment_alerts force row level security;

create policy crm_manual_payment_alerts_service_role
  on public.crm_manual_payment_alerts
  for all
  to service_role
  using (true)
  with check (true);

revoke all on public.crm_manual_payment_alerts from public, anon, authenticated;
grant select, insert, update, delete on public.crm_manual_payment_alerts to service_role;

create table public.crm_owner_payment_alert_tests (
  idempotency_key text primary key,
  body text not null,
  status text not null check (status in ('sending', 'accepted', 'failed', 'unknown')),
  provider_sid text,
  error text,
  created_at timestamptz not null default now(),
  constraint crm_owner_payment_alert_tests_key_check check (
    idempotency_key ~ '^mike-owner-alert-smoke-[a-z0-9-]{1,40}$'
  )
);

comment on table public.crm_owner_payment_alert_tests is
  'One-shot owner smoke texts. The key blocks a second send. Service role only. No customer and no payment row.';

alter table public.crm_owner_payment_alert_tests enable row level security;
alter table public.crm_owner_payment_alert_tests force row level security;

create policy crm_owner_payment_alert_tests_service_role
  on public.crm_owner_payment_alert_tests
  for all
  to service_role
  using (true)
  with check (true);

revoke all on public.crm_owner_payment_alert_tests from public, anon, authenticated;
grant select, insert, update, delete on public.crm_owner_payment_alert_tests to service_role;

create or replace function public.wake_owner_payment_alert(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_url text;
  v_secret text;
  v_headers jsonb;
begin
  begin
    select ds.decrypted_secret
      into v_url
    from vault.decrypted_secrets ds
    where ds.name = 'owner_payment_alert_url'
    order by ds.updated_at desc nulls last, ds.created_at desc nulls last, ds.id desc
    limit 1;

    select ds.decrypted_secret
      into v_secret
    from vault.decrypted_secrets ds
    where ds.name = 'owner_payment_alert_secret'
    order by ds.updated_at desc nulls last, ds.created_at desc nulls last, ds.id desc
    limit 1;

    if nullif(btrim(coalesce(v_url, '')), '') is null
       or nullif(btrim(coalesce(v_secret, '')), '') is null then
      return;
    end if;

    v_headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-owner-alert-secret', v_secret
    );

    execute 'select net.http_post($1, $2, $3::jsonb, $4, $5)'
      using v_url, p_payload, '{}'::jsonb, v_headers, 15000;
  exception
    when undefined_table or invalid_schema_name then
      return;
    when others then
      raise warning 'owner_payment_alert_wake_failed sqlstate=%', sqlstate;
  end;
end
$fn$;

comment on function public.wake_owner_payment_alert(jsonb) is
  'POST one owner-payment wake. URL and secret come from Vault. Missing Vault or a missing value returns. A later error is logged and does not roll back the payment.';

revoke all on function public.wake_owner_payment_alert(jsonb) from public, anon, authenticated, service_role;

create or replace function public.queue_manual_owner_payment_alert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if new.payment_type not in ('cash', 'check') then
    return new;
  end if;
  if lower(btrim(coalesce(new.external_source, ''))) not in ('', 'payment_hub_cash', 'payment_hub_check') then
    return new;
  end if;
  if coalesce(new.meta, '{}'::jsonb) ? 'stripe_payment_intent_id'
     or coalesce(new.meta, '{}'::jsonb) ? 'square_payment_id'
     or coalesce(new.meta, '{}'::jsonb) ? 'mercury_transaction_id' then
    return new;
  end if;
  if to_regclass('public.crm_stripe_allocations') is not null
     and exists (
       select 1 from public.crm_stripe_allocations allocation
       where allocation.ledger_payment_id = new.id
     ) then
    return new;
  end if;
  if to_regclass('public.crm_square_allocations') is not null
     and exists (
       select 1 from public.crm_square_allocations allocation
       where allocation.ledger_payment_id = new.id
     ) then
    return new;
  end if;

  insert into public.crm_manual_payment_alerts (payment_id)
  values (new.id)
  on conflict (payment_id) do nothing;

  perform public.wake_owner_payment_alert(jsonb_build_object('kind', 'manual', 'payment_id', new.id));
  return new;
exception
  when others then
    raise warning 'manual_owner_payment_alert_failed sqlstate=%', sqlstate;
    return new;
end
$fn$;

comment on function public.queue_manual_owner_payment_alert() is
  'AFTER insert of a hand-entered cash or check receipt. Queues one owner text and wakes the app. Stripe, Square, Mercury, and imports are ignored.';

revoke all on function public.queue_manual_owner_payment_alert() from public, anon, authenticated;
grant execute on function public.queue_manual_owner_payment_alert() to service_role;

drop trigger if exists crm_quote_bookkeeping_payments_owner_alert on public.crm_quote_bookkeeping_payments;
create trigger crm_quote_bookkeeping_payments_owner_alert
  after insert on public.crm_quote_bookkeeping_payments
  for each row execute function public.queue_manual_owner_payment_alert();

create or replace function public.wake_stripe_owner_payment_alert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  perform public.wake_owner_payment_alert(jsonb_build_object('kind', 'stripe', 'alert_id', new.id));
  return new;
exception
  when others then
    raise warning 'stripe_owner_payment_alert_wake_failed sqlstate=%', sqlstate;
    return new;
end
$fn$;

comment on function public.wake_stripe_owner_payment_alert() is
  'AFTER insert of one crm_stripe_alerts row. Wakes the app for that new alert only. Does not scan or resend older queued rows.';

revoke all on function public.wake_stripe_owner_payment_alert() from public, anon, authenticated;
grant execute on function public.wake_stripe_owner_payment_alert() to service_role;

do $stripe_alert_wake$
begin
  if to_regclass('public.crm_stripe_alerts') is null then
    raise notice 'crm_stripe_alerts is absent. Stripe owner wake was not attached.';
    return;
  end if;
  execute 'drop trigger if exists crm_stripe_alerts_owner_wake on public.crm_stripe_alerts';
  execute 'create trigger crm_stripe_alerts_owner_wake after insert on public.crm_stripe_alerts for each row execute function public.wake_stripe_owner_payment_alert()';
end
$stripe_alert_wake$;

notify pgrst, 'reload schema';
