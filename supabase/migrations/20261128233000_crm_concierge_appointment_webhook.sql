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
-- Draft quotes are created later by crm_concierge_ensure_appointment_quote,
-- which calls allocate_805_quote_id('appointment') and quote_side_mark.
-- A draft stays status draft, with sent_at and signed_at null.
-- This migration does not send email, SMS, or any other customer message.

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
  quote_id uuid,
  quote_number text,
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

comment on column public.crm_concierge_webhook_outbox.quote_number is
  '805 quote ID already chosen for this appointment, so a retry does not allocate a second one.';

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

create or replace function public.crm_concierge_quote_is_live(p_status text, p_archived_at timestamptz, p_meta jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_archived_at, null) is null
    and coalesce(p_status, '') not in ('archived', 'lost')
    and coalesce(p_meta->>'deleted_at', '') = ''
    and coalesce(p_meta->>'bookkeeping_deleted_at', '') = '';
$$;

create or replace function public.crm_concierge_phone_key(p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when length(right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10)) = 10
      then right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10)
    else null
  end;
$$;

create or replace function public.crm_concierge_name_key(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(lower(btrim(coalesce(p_name, ''))), '\s+', ' ', 'g'), '');
$$;

create or replace function public.crm_concierge_find_issued_number(
  p_job_id uuid,
  p_phone_key text,
  p_name_key text
)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_number text;
begin
  select nullif(btrim(q.quote_number), '')
    into v_number
  from public.crm_quotes q
  join public.crm_jobs j on j.id = q.job_id
  where public.crm_concierge_quote_is_live(q.status, q.archived_at, q.meta)
    and nullif(btrim(q.quote_number), '') is not null
    and (
      j.id = p_job_id
      or (p_phone_key is not null and public.crm_concierge_phone_key(j.phone) = p_phone_key)
      or (
        p_phone_key is null
        and public.crm_concierge_phone_key(j.phone) is null
        and p_name_key is not null
        and public.crm_concierge_name_key(j.customer_name) = p_name_key
      )
    )
  order by (j.id = p_job_id) desc, q.created_at desc
  limit 1;
  if v_number is not null then
    return v_number;
  end if;

  select nullif(btrim(s.quote_number), '')
    into v_number
  from public.sales_quotes s
  where s.archived_at is null
    and nullif(btrim(s.quote_number), '') is not null
    and (
      s.created_job_id = p_job_id
      or (p_phone_key is not null and public.crm_concierge_phone_key(s.customer_phone) = p_phone_key)
      or (
        p_phone_key is null
        and public.crm_concierge_phone_key(s.customer_phone) is null
        and p_name_key is not null
        and public.crm_concierge_name_key(s.customer_name) = p_name_key
      )
    )
  order by (s.created_job_id = p_job_id) desc, s.created_at desc nulls last
  limit 1;
  if v_number is not null then
    return v_number;
  end if;

  select nullif(btrim(o.quote_number), '')
    into v_number
  from public.crm_concierge_webhook_outbox o
  join public.crm_calendar_events e on e.id = o.event_id
  where e.job_id = p_job_id
    and nullif(btrim(o.quote_number), '') is not null
  order by o.created_at
  limit 1;
  return v_number;
end;
$$;

comment on function public.crm_concierge_find_issued_number(uuid, text, text) is
  '805 quote ID already stored for this job, or for the same customer phone (or the same name when neither job has a phone). Null when none is issued.';

create or replace function public.crm_concierge_ensure_job_draft(
  p_job_id uuid,
  p_source text default 'appointment',
  p_actor_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_source text := nullif(btrim(coalesce(p_source, '')), '');
  v_customer_name text;
  v_city text;
  v_phone_key text;
  v_name_key text;
  v_quote_id uuid;
  v_quote_number text;
  v_stored_side text;
  v_status text;
  v_sent_at timestamptz;
  v_signed_at timestamptz;
  v_number text;
  v_side text;
  v_created boolean := false;
  v_reused boolean := false;
  v_quote_ids jsonb;
begin
  if auth.role() is distinct from 'service_role' and not public.is_805_crm_user() then
    raise exception '805 CRM authentication is required.' using errcode = '42501';
  end if;
  if v_source is null then
    v_source := 'appointment';
  end if;
  if v_source is distinct from 'appointment' and v_source is distinct from 'crm_quote' then
    raise exception 'Quote ID source is not allowed.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('concierge-job-quote:' || p_job_id::text, 0));

  select nullif(btrim(j.customer_name), ''), nullif(btrim(j.city), ''), public.crm_concierge_phone_key(j.phone)
    into v_customer_name, v_city, v_phone_key
  from public.crm_jobs j
  where j.id = p_job_id
  for update;
  if not found then
    raise exception 'CRM job was not found.' using errcode = 'P0002';
  end if;
  v_name_key := public.crm_concierge_name_key(v_customer_name);
  if v_phone_key is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('concierge-customer-phone:' || v_phone_key, 0));
  elsif v_name_key is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('concierge-customer-name:' || v_name_key, 0));
  end if;

  select q.id, nullif(btrim(q.quote_number), ''), nullif(btrim(q.side_mark), ''), q.status, q.sent_at, q.signed_at
    into v_quote_id, v_quote_number, v_stored_side, v_status, v_sent_at, v_signed_at
  from public.crm_quotes q
  where q.job_id = p_job_id
    and public.crm_concierge_quote_is_live(q.status, q.archived_at, q.meta)
  order by (nullif(btrim(q.quote_number), '') is null), q.created_at desc
  limit 1
  for update;

  if v_quote_id is not null and v_quote_number is not null then
    v_number := v_quote_number;
    v_side := coalesce(v_stored_side, public.quote_side_mark(v_customer_name, v_number));
    v_reused := true;
  elsif v_quote_id is not null and v_status = 'draft' and v_sent_at is null and v_signed_at is null then
    v_number := public.crm_concierge_find_issued_number(p_job_id, v_phone_key, v_name_key);
    v_reused := v_number is not null;
    if v_number is null then
      v_number := public.allocate_805_quote_id(v_source);
    end if;
    v_side := coalesce(v_stored_side, public.quote_side_mark(v_customer_name, v_number));
    update public.crm_quotes
    set quote_number = v_number,
        side_mark = v_side,
        side_mark_overridden = false,
        customer_name = coalesce(nullif(btrim(customer_name), ''), v_customer_name)
    where id = v_quote_id
      and status = 'draft'
      and sent_at is null
      and signed_at is null
      and quote_number is null;
    if not found then
      select nullif(btrim(quote_number), ''), nullif(btrim(side_mark), '')
        into v_number, v_side
      from public.crm_quotes
      where id = v_quote_id;
      v_reused := true;
    end if;
  elsif v_quote_id is not null then
    v_reused := true;
  else
    v_number := public.crm_concierge_find_issued_number(p_job_id, v_phone_key, v_name_key);
    v_reused := v_number is not null;
    if v_number is null then
      v_number := public.allocate_805_quote_id(v_source);
    end if;
    v_side := public.quote_side_mark(v_customer_name, v_number);
    insert into public.crm_quotes (
      job_id, status, quote_number, customer_name, side_mark, side_mark_overridden,
      quote_total, materials_cost, labor_cost, discount, tax, deposit_required, balance_due,
      sent_at, signed_at, meta
    ) values (
      p_job_id, 'draft', v_number, v_customer_name, v_side, false,
      0, 0, 0, 0, 0, 0, 0,
      null, null,
      case
        when v_source = 'appointment' then jsonb_build_object('createdVia', 'appointment', 'conciergeDraft', true)
        else jsonb_strip_nulls(jsonb_build_object(
          'createdVia', 'consultation',
          'createdBy', nullif(btrim(coalesce(p_actor_email, '')), '')
        ))
      end
    )
    returning id into v_quote_id;
    v_created := true;
  end if;

  select coalesce(jsonb_agg(q.id order by q.created_at), '[]'::jsonb)
    into v_quote_ids
  from public.crm_quotes q
  where q.job_id = p_job_id
    and public.crm_concierge_quote_is_live(q.status, q.archived_at, q.meta);

  return jsonb_build_object(
    'job_id', p_job_id,
    'quote_id', v_quote_id,
    'quote_ids', v_quote_ids,
    'job_number', v_number,
    'side_mark', v_side,
    'customer_name', v_customer_name,
    'city', v_city,
    'created', v_created,
    'reused', v_reused
  );
end;
$$;

comment on function public.crm_concierge_ensure_job_draft(uuid, text, text) is
  'Get or create one draft crm_quotes row for a job. Reuses an 805 ID already issued for the job or customer. Allocates with allocate_805_quote_id only when none exists. The new row stays draft and is not sent.';

create or replace function public.crm_concierge_ensure_appointment_quote(p_event_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.crm_calendar_events%rowtype;
  v_draft jsonb;
  v_customer text;
  v_city text;
begin
  if auth.role() is distinct from 'service_role' and not public.is_805_crm_user() then
    raise exception '805 CRM authentication is required.' using errcode = '42501';
  end if;

  select *
    into v_event
  from public.crm_calendar_events
  where id = p_event_id;
  if not found then
    return jsonb_build_object('skipped', true, 'event_id', p_event_id);
  end if;
  if not public.crm_concierge_appointment_qualifies(v_event.event_type, v_event.status) then
    return jsonb_build_object(
      'skipped', true,
      'event_id', v_event.id,
      'event_type', v_event.event_type,
      'status', v_event.status
    );
  end if;

  if v_event.job_id is null then
    v_customer := coalesce(
      nullif(btrim(v_event.meta #>> '{appointmentCustomer,name}'), ''),
      nullif(btrim(v_event.meta->>'customer_name'), '')
    );
    v_city := coalesce(
      nullif(btrim(v_event.meta #>> '{appointmentCustomer,city}'), ''),
      nullif(btrim(v_event.meta->>'city'), '')
    );
    return jsonb_build_object(
      'skipped', false,
      'event_id', v_event.id,
      'job_id', null,
      'customer_name', v_customer,
      'city', v_city,
      'quote_ids', '[]'::jsonb,
      'job_number', null,
      'side_mark', null,
      'event_type', v_event.event_type,
      'status', v_event.status,
      'start_at', v_event.start_at,
      'created_at', v_event.created_at,
      'created', false,
      'reused', false
    );
  end if;

  v_draft := public.crm_concierge_ensure_job_draft(v_event.job_id, 'appointment', null);
  update public.crm_concierge_webhook_outbox
  set quote_id = nullif(v_draft->>'quote_id', '')::uuid,
      quote_number = nullif(v_draft->>'job_number', ''),
      updated_at = pg_catalog.now()
  where event_id = v_event.id;

  return v_draft || jsonb_build_object(
    'skipped', false,
    'event_id', v_event.id,
    'event_type', v_event.event_type,
    'status', v_event.status,
    'start_at', v_event.start_at,
    'created_at', v_event.created_at
  );
end;
$$;

comment on function public.crm_concierge_ensure_appointment_quote(uuid) is
  'Idempotent draft for one sales consultation. Calls allocate_805_quote_id with source appointment only when that job or customer has no issued 805 ID. Does not email or text the customer.';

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
revoke all on function public.crm_concierge_quote_is_live(text, timestamptz, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_phone_key(text) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_name_key(text) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_find_issued_number(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_ensure_job_draft(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_ensure_appointment_quote(uuid) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_enqueue_appointment() from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_webhook_claim(integer) from public, anon, authenticated, service_role;
revoke all on function public.crm_concierge_webhook_finish(uuid, uuid, text, text, timestamptz) from public, anon, authenticated, service_role;

grant execute on function public.crm_concierge_enqueue_appointment() to authenticated, service_role;
grant execute on function public.crm_concierge_ensure_job_draft(uuid, text, text) to service_role;
grant execute on function public.crm_concierge_ensure_appointment_quote(uuid) to service_role;
grant execute on function public.crm_concierge_webhook_claim(integer) to service_role;
grant execute on function public.crm_concierge_webhook_finish(uuid, uuid, text, text, timestamptz) to service_role;

notify pgrst, 'reload schema';
