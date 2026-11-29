-- Staff text policy. Additive only: new columns, one log table, and a
-- replaced enqueue function. No alert, job, quote, or payment rows are deleted.
-- Already-sent reminders stay sent and block another text for that item.

alter table public.crm_staff_alerts
  add column if not exists customer_key text,
  add column if not exists policy_version text;

comment on column public.crm_staff_alerts.customer_key is
  'Permanent pre-sale identity. phone:+1..., email:..., or job:<uuid>.';

comment on column public.crm_staff_alerts.policy_version is
  'staff-text-v2 means this row was queued under permanent dedupe.';

create table if not exists public.crm_staff_alert_verifications (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  job_id uuid,
  quote_id uuid,
  event_type text not null,
  stage text not null,
  outcome text not null,
  source_id text,
  detail text,
  dedupe_key text not null,
  constraint crm_staff_alert_verifications_outcome_check
    check (outcome in ('unverified', 'clear', 'missing')),
  constraint crm_staff_alert_verifications_dedupe_key unique (dedupe_key),
  constraint crm_staff_alert_verifications_event_present check (length(btrim(event_type)) > 0),
  constraint crm_staff_alert_verifications_stage_present check (length(btrim(stage)) > 0),
  constraint crm_staff_alert_verifications_dedupe_present check (length(btrim(dedupe_key)) > 0)
);

comment on table public.crm_staff_alert_verifications is
  'Visible log when a post-sale staff text could not be checked. These rows are not texts.';

create index if not exists crm_staff_alert_verifications_open_idx
  on public.crm_staff_alert_verifications (outcome, updated_at desc);

create trigger crm_staff_alert_verifications_set_updated_at
  before update on public.crm_staff_alert_verifications
  for each row execute function public.set_updated_at();

alter table public.crm_staff_alert_verifications enable row level security;
alter table public.crm_staff_alert_verifications force row level security;

create policy crm_staff_alert_verifications_service_role
  on public.crm_staff_alert_verifications
  for all
  to service_role
  using (true)
  with check (true);

revoke all on public.crm_staff_alert_verifications from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.crm_staff_alert_verifications to service_role;

create unique index if not exists crm_staff_alerts_digest_once_idx
  on public.crm_staff_alerts (event_type)
  where event_type = 'staff_alert_digest' and status in ('held', 'sent');

-- Sent and held rows block forever. The previous 23-hour window is gone, so the
-- reminders already sent to Mike and Jessica are not texted again. A failed
-- send is not treated as delivered.
create or replace function public.enqueue_crm_staff_escalation(p_alert jsonb)
returns setof public.crm_staff_alerts
language plpgsql volatile security invoker set search_path = '' as $$
declare
  candidate public.crm_staff_alerts;
  local_now timestamp := now() at time zone 'America/Los_Angeles';
  due timestamptz;
  v_phone text;
  v_email text;
  v_key text;
begin
  candidate := jsonb_populate_record(null::public.crm_staff_alerts, p_alert);
  if candidate.event_type not in (
      'quote_not_sent_24h', 'order_not_entered_24h', 'deposit_missing_24h', 'shipping_unconfirmed_24h'
    )
    or candidate.event_type is null or candidate.job_id is null
    or candidate.open_hours is null or candidate.open_hours < 24 then
    raise exception 'Invalid staff escalation';
  end if;
  if not exists (select 1 from public.crm_jobs j where j.id = candidate.job_id)
    or (candidate.quote_id is not null and not exists (
      select 1 from public.crm_quotes q where q.id = candidate.quote_id and q.job_id = candidate.job_id
    )) then
    raise exception 'Quote does not belong to job';
  end if;

  select right(regexp_replace(coalesce(j.phone, ''), '\D', '', 'g'), 10),
         lower(btrim(coalesce(j.email, '')))
    into v_phone, v_email
  from public.crm_jobs j
  where j.id = candidate.job_id;

  if length(v_phone) = 10 then
    v_key := 'phone:+1' || v_phone;
  elsif length(v_email) > 3 and position('@' in v_email) > 0 then
    v_key := 'email:' || v_email;
  else
    v_key := 'job:' || candidate.job_id::text;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(candidate.job_id::text || ':' || candidate.event_type, 0));
  if exists (
    select 1 from public.crm_staff_alerts a
    where a.event_type = candidate.event_type
      and a.status in ('held', 'sent')
      and (
        a.job_id = candidate.job_id
        or (
          candidate.event_type = 'quote_not_sent_24h'
          and (
            (a.customer_key is not null and a.customer_key = v_key)
            or exists (
              select 1 from public.crm_jobs sent_job
              where sent_job.id = a.job_id
                and (
                  (length(v_phone) = 10 and right(regexp_replace(coalesce(sent_job.phone, ''), '\D', '', 'g'), 10) = v_phone)
                  or (length(v_email) > 3 and position('@' in v_email) > 0 and lower(btrim(coalesce(sent_job.email, ''))) = v_email)
                )
            )
          )
        )
      )
  ) then
    return;
  end if;

  due := case
    when local_now::time < time '07:00' then (local_now::date + time '07:00') at time zone 'America/Los_Angeles'
    when local_now::time >= time '20:00' then (local_now::date + 1 + time '07:00') at time zone 'America/Los_Angeles'
    else now() end;
  return query insert into public.crm_staff_alerts
    (status, customer, job_number, missing, from_bot, event_type, dedupe_key, deliver_at, job_id, quote_id, open_hours, customer_key, policy_version)
  values ('held', candidate.customer, candidate.job_number, candidate.missing, candidate.from_bot,
    candidate.event_type, candidate.dedupe_key, due, candidate.job_id, candidate.quote_id, candidate.open_hours, v_key, 'staff-text-v2')
  returning *;
end;
$$;

revoke all on function public.enqueue_crm_staff_escalation(jsonb) from public, anon, authenticated;
grant execute on function public.enqueue_crm_staff_escalation(jsonb) to service_role;

notify pgrst, 'reload schema';
