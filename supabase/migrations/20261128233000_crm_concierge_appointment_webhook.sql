-- Notify the 805 Concierge Manager when a sales consultation is booked.
-- Additive only: a new outbox, functions, and one AFTER INSERT trigger.
-- No drops, no backfill, and no updates to existing rows at migration time.
-- No webhook URL or secret is stored here. The Vercel cron reads
-- CONCIERGE_MANAGER_WEBHOOK_URL and CONCIERGE_MANAGER_WEBHOOK_SECRET.
-- If either is unset, the cron leaves the outbox alone.
--
-- Classification (crm_calendar_events columns from 20260603000000):
--   event_type in (sales_consult, measure, install, follow_up, block)
--   status in (scheduled, complete, canceled, rescheduled)
-- A consult/sales appointment is event_type sales_consult.
-- install, measure, follow_up, and block are not consultations.
-- canceled and cancelled are excluded. scheduled, rescheduled, and complete
-- sales consultations are included.
--
-- The trigger only enqueues. It cannot fail the calendar insert.
-- This migration does not create quotes, allocate 805 IDs, or send
-- email, SMS, or any other customer message. The cron reads existing
-- job and quote rows when it builds the payload.

create table public.crm_concierge_webhook_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  status text not null default 'pending',
  attempts integer not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_concierge_webhook_outbox_event_id_key unique (event_id),
  constraint crm_concierge_webhook_outbox_status_check check (
    status in ('pending', 'leased', 'retry', 'sent', 'failed', 'skipped')
  ),
  constraint crm_concierge_webhook_outbox_attempts_check check (attempts >= 0 and attempts <= 8)
);

comment on table public.crm_concierge_webhook_outbox is
  'One Concierge Manager delivery per crm_calendar_events id. Service role only. A sent row is never sent again.';

create index crm_concierge_webhook_outbox_due_idx
  on public.crm_concierge_webhook_outbox (next_attempt_at, id)
  where status in ('pending', 'retry', 'leased');

alter table public.crm_concierge_webhook_outbox enable row level security;
alter table public.crm_concierge_webhook_outbox force row level security;

create policy crm_concierge_webhook_outbox_service_role
  on public.crm_concierge_webhook_outbox
  for all
  to service_role
  using (true)
  with check (true);

revoke all on public.crm_concierge_webhook_outbox from public, anon, authenticated, service_role;
grant select, insert, update on public.crm_concierge_webhook_outbox to service_role;

create or replace function public.crm_concierge_appointment_qualifies(p_event_type text, p_status text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(btrim(coalesce(p_event_type, ''))) = 'sales_consult'
    and lower(btrim(coalesce(p_status, ''))) not in ('canceled', 'cancelled');
$$;

comment on function public.crm_concierge_appointment_qualifies(text, text) is
  'True for a crm_calendar_events sales_consult that is not canceled. install, measure, follow_up, and block are excluded.';

create or replace function public.crm_concierge_enqueue_appointment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.crm_concierge_appointment_qualifies(new.event_type, new.status) then
    return new;
  end if;
  insert into public.crm_concierge_webhook_outbox (event_id)
  values (new.id)
  on conflict (event_id) do nothing;
  return new;
exception
  when others then
    raise warning 'crm_concierge_enqueue_skipped sqlstate=%', sqlstate;
    return new;
end;
$$;

comment on function public.crm_concierge_enqueue_appointment() is
  'AFTER INSERT enqueue only. ON CONFLICT DO NOTHING. Any error is warned with sqlstate and does not block the calendar insert.';

create trigger crm_calendar_events_concierge_enqueue
  after insert on public.crm_calendar_events
  for each row
  execute function public.crm_concierge_enqueue_appointment();

create or replace function public.crm_concierge_webhook_claim(p_limit integer default 20)
returns setof public.crm_concierge_webhook_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 25);
begin
  if auth.role() is distinct from 'service_role' and not public.is_805_crm_user() then
    raise exception '805 CRM authentication is required.' using errcode = '42501';
  end if;

  update public.crm_concierge_webhook_outbox
  set status = 'failed',
      last_error = 'Delivery stopped after 8 attempts.',
      lease_token = null,
      lease_expires_at = null,
      updated_at = pg_catalog.now()
  where status = 'leased'
    and lease_expires_at <= pg_catalog.now()
    and attempts >= 8;

  return query
  with due as (
    select o.id
    from public.crm_concierge_webhook_outbox o
    where o.attempts < 8
      and (
        (
          o.status in ('pending', 'retry')
          and o.next_attempt_at <= pg_catalog.now()
          and (o.lease_expires_at is null or o.lease_expires_at <= pg_catalog.now())
        )
        or (o.status = 'leased' and o.lease_expires_at <= pg_catalog.now())
      )
    order by o.next_attempt_at, o.id
    for update skip locked
    limit v_limit
  )
  update public.crm_concierge_webhook_outbox o
  set status = 'leased',
      lease_token = pg_catalog.gen_random_uuid(),
      lease_expires_at = pg_catalog.now() + interval '90 seconds',
      attempts = o.attempts + 1,
      updated_at = pg_catalog.now()
  from due
  where o.id = due.id
  returning o.*;
end;
$$;

comment on function public.crm_concierge_webhook_claim(integer) is
  'Claim due Concierge outbox rows with a 90 second lease. Expired leases are claimable again until 8 attempts.';

create or replace function public.crm_concierge_webhook_finish(
  p_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_error text,
  p_next_attempt_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_outcome text := p_outcome;
  v_attempts integer;
  v_updated integer;
begin
  if auth.role() is distinct from 'service_role' and not public.is_805_crm_user() then
    raise exception '805 CRM authentication is required.' using errcode = '42501';
  end if;
  if v_outcome not in ('sent', 'retry', 'failed', 'skipped') then
    raise exception 'Concierge delivery outcome is not allowed.' using errcode = '22023';
  end if;

  select attempts
    into v_attempts
  from public.crm_concierge_webhook_outbox
  where id = p_id
    and lease_token = p_lease_token
    and status = 'leased'
  for update;
  if not found then
    return false;
  end if;
  if v_outcome = 'retry' and v_attempts >= 8 then
    v_outcome := 'failed';
  end if;

  update public.crm_concierge_webhook_outbox
  set status = v_outcome,
      next_attempt_at = case
        when v_outcome = 'retry' then coalesce(p_next_attempt_at, pg_catalog.now() + interval '2 minutes')
        else next_attempt_at
      end,
      sent_at = case when v_outcome = 'sent' then pg_catalog.now() else sent_at end,
      last_error = case
        when v_outcome = 'sent' then null
        else left(nullif(btrim(coalesce(p_error, '')), ''), 240)
      end,
      lease_token = null,
      lease_expires_at = null,
      updated_at = pg_catalog.now()
  where id = p_id
    and lease_token = p_lease_token
    and status = 'leased';
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

comment on function public.crm_concierge_webhook_finish(uuid, uuid, text, text, timestamptz) is
  'Finish one leased Concierge delivery. A mismatched lease token does not change the row.';

revoke all on function public.crm_concierge_appointment_qualifies(text, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_enqueue_appointment() from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_webhook_claim(integer) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_webhook_finish(uuid, uuid, text, text, timestamptz) from public, anon, authenticated, service_role;

grant execute on function public.crm_concierge_enqueue_appointment() to authenticated, service_role;
grant execute on function public.crm_concierge_webhook_claim(integer) to service_role;
grant execute on function public.crm_concierge_webhook_finish(uuid, uuid, text, text, timestamptz) to service_role;

notify pgrst, 'reload schema';
