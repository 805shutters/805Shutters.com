-- Additive only. Apply to 805 CRM only, after Mike approves.
alter table public.crm_staff_alerts
  add column job_id uuid,
  add column quote_id uuid,
  add column open_hours integer;

create index crm_staff_alerts_escalation_dedupe_idx
  on public.crm_staff_alerts (job_id, event_type, created_at desc)
  where event_type in ('quote_not_sent_24h', 'order_not_entered_24h');

-- A job can have alternatives/revisions. An unsent draft must not trigger a
-- reminder when any real quote for that job was already sent or sold.
create function public.crm_staff_escalation_candidates()
returns table (job_id uuid, quote_id uuid, customer text, job_number text, event_type text, open_hours integer)
language sql stable security invoker set search_path = '' as $$
  with jobs as (
    select j.* from public.crm_jobs j
    where j.status not in ('installed', 'invoiced', 'closed', 'lost')
      and nullif(j.meta->>'deleted_at', '') is null
      and coalesce(j.meta->>'is_test', 'false') <> 'true'
      and coalesce(j.meta->>'test_mode', 'false') <> 'true'
  ), quotes as (
    select q.* from public.crm_quotes q
    where nullif(q.meta->>'deleted_at', '') is null
      and coalesce(q.meta->>'is_test', 'false') <> 'true'
      and coalesce(q.meta->>'test_mode', 'false') <> 'true'
  ), unsent as (
    select j.id job_id, q.id quote_id, coalesce(nullif(q.customer_name, ''), j.customer_name) customer,
      coalesce(q.quote_number, '805-JOB-' || left(j.id::text, 8)) job_number, 'quote_not_sent_24h'::text event_type,
      floor(extract(epoch from (now() - j.created_at)) / 3600)::integer open_hours
    from jobs j
    left join lateral (
      select q.* from quotes q where q.job_id = j.id and q.status = 'draft'
      order by q.created_at desc, q.id limit 1
    ) q on true
    where j.created_at <= now() - interval '24 hours'
      and j.status in ('new', 'follow_up', 'scheduled')
      and (q.id is not null or not exists (select 1 from quotes existing where existing.job_id = j.id))
      and not exists (
        select 1 from quotes sent where sent.job_id = j.id
          and (sent.sent_at is not null or sent.sold_at is not null or sent.signed_at is not null
            or sent.approved_at is not null or sent.ordered_at is not null
            or sent.status in ('sent', 'sold', 'approved', 'ordered', 'received', 'installed', 'invoiced', 'paid'))
      )
      and not exists (
        select 1 from public.crm_quote_bookkeeping_entries b
        where (b.job_id = j.id or b.quote_id in (select id from quotes where job_id = j.id))
          and b.sold_date is not null
      )
  ), unordered as (
    select distinct on (j.id) j.id job_id, q.id quote_id,
      coalesce(nullif(q.customer_name, ''), j.customer_name) customer,
      coalesce(q.quote_number, '805-JOB-' || left(j.id::text, 8)) job_number, 'order_not_entered_24h'::text event_type,
      floor(extract(epoch from (now() - sale.at)) / 3600)::integer open_hours
    from jobs j left join quotes q on q.job_id = j.id
    left join lateral (
      select min(b.sold_date) sold_date from public.crm_quote_bookkeeping_entries b
      where b.quote_id = q.id or (b.quote_id is null and b.job_id = j.id)
    ) book on true
    cross join lateral (
      -- Date-only legacy sales have no precise sale time. Use the END of that
      -- Pacific date, so the reminder can never fire less than 24 hours later.
      select coalesce(q.sold_at, q.signed_at, q.approved_at,
        (book.sold_date + interval '1 day') at time zone 'America/Los_Angeles') at
    ) sale
    where (q.id is null or q.status not in ('lost', 'archived', 'ordered', 'received', 'installed', 'invoiced', 'paid'))
      and j.status <> 'ordered'
      and sale.at <= now() - interval '24 hours'
      and q.ordered_at is null and q.received_at is null and q.installed_at is null and q.archived_at is null
      and nullif(btrim(q.manufacturer_order_ref), '') is null
      and nullif(btrim(q.manufacturer_order_url), '') is null
      and not exists (
        select 1 from public.crm_quote_bookkeeping_entries b
        where (b.quote_id = q.id or (b.quote_id is null and b.job_id = j.id))
          and (nullif(btrim(b.manufacturer_order_ref), '') is not null
            or nullif(btrim(b.manufacturer_order_url), '') is not null)
      )
    order by j.id, sale.at, q.id
  )
  select * from unsent union all select * from unordered;
$$;

-- Lock before checking/inserting: overlapping bots and cron runs share one
-- rolling window per job/kind. Pending rows and partial/failed sends also block
-- duplicates; a delayed 7 AM delivery starts a fresh 23-hour window.
create function public.enqueue_crm_staff_escalation(p_alert jsonb)
returns setof public.crm_staff_alerts
language plpgsql volatile security invoker set search_path = '' as $$
declare
  candidate public.crm_staff_alerts;
  local_now timestamp := now() at time zone 'America/Los_Angeles';
  due timestamptz;
begin
  candidate := jsonb_populate_record(null::public.crm_staff_alerts, p_alert);
  if candidate.event_type not in ('quote_not_sent_24h', 'order_not_entered_24h')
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
  perform pg_advisory_xact_lock(hashtextextended(candidate.job_id::text || ':' || candidate.event_type, 0));
  if exists (
    select 1 from public.crm_staff_alerts a
    where a.job_id = candidate.job_id and a.event_type = candidate.event_type
      and (a.status = 'held' or greatest(a.created_at, a.sent_at) > now() - interval '23 hours')
      and a.status in ('held', 'sent', 'failed')
  ) then return; end if;

  due := case
    when local_now::time < time '07:00' then (local_now::date + time '07:00') at time zone 'America/Los_Angeles'
    when local_now::time >= time '20:00' then (local_now::date + 1 + time '07:00') at time zone 'America/Los_Angeles'
    else now() end;
  return query insert into public.crm_staff_alerts
    (status, customer, job_number, missing, from_bot, event_type, dedupe_key, deliver_at, job_id, quote_id, open_hours)
  values ('held', candidate.customer, candidate.job_number, candidate.missing, candidate.from_bot,
    candidate.event_type, candidate.dedupe_key, due, candidate.job_id, candidate.quote_id, candidate.open_hours)
  returning *;
end;
$$;

-- Targeted claim for immediate daytime delivery through the same sender as the
-- existing held-alert cron. Its lease and quiet hours are enforced in the DB.
create function public.claim_crm_staff_escalation(p_id uuid)
returns setof public.crm_staff_alerts
language sql volatile security invoker set search_path = '' as $$
  update public.crm_staff_alerts a
  set claim_token = gen_random_uuid(), claimed_at = now(), lease_until = now() + interval '15 minutes'
  where a.id in (
    select due.id from public.crm_staff_alerts due
    where due.id = p_id and due.status = 'held' and due.deliver_at <= now()
      and due.event_type in ('quote_not_sent_24h', 'order_not_entered_24h')
      and (due.claim_token is null or due.lease_until <= now())
      and (now() at time zone 'America/Los_Angeles')::time >= time '07:00'
      and (now() at time zone 'America/Los_Angeles')::time < time '20:00'
    for update skip locked
  ) returning a.*;
$$;

revoke all on function public.crm_staff_escalation_candidates() from public, anon, authenticated;
revoke all on function public.enqueue_crm_staff_escalation(jsonb) from public, anon, authenticated;
revoke all on function public.claim_crm_staff_escalation(uuid) from public, anon, authenticated;
grant execute on function public.crm_staff_escalation_candidates() to service_role;
grant execute on function public.enqueue_crm_staff_escalation(jsonb) to service_role;
grant execute on function public.claim_crm_staff_escalation(uuid) to service_role;
notify pgrst, 'reload schema';
