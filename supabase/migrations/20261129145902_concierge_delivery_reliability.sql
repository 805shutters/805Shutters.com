-- 805 only. Additive delivery state; no customer/quote writes and no network calls.
-- Existing outbox functions remain for compatibility. The worker uses the fenced
-- finish function below. No existing rows or agents are backfilled by this migration.
alter table public.crm_concierge_webhook_outbox
  add column if not exists customer_key text,
  add column if not exists job_id uuid,
  add column if not exists source_type text not null default 'appointment'
    check (source_type in ('appointment', 'backfill_appointment', 'sales_appointment', 'job'));

create table public.crm_concierge_agents (
  customer_key text primary key check (customer_key like '805:%' and length(customer_key) > 4),
  agent_id text unique,
  lease_token uuid,
  lease_expires_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.crm_concierge_agents enable row level security;
alter table public.crm_concierge_agents force row level security;
create policy concierge_agents_service on public.crm_concierge_agents
  for all to service_role using (true) with check (true);
revoke all on public.crm_concierge_agents from public, anon, authenticated;
grant select, insert, update on public.crm_concierge_agents to service_role;

create function public.crm_concierge_customer_key(p_name text)
returns text language sql immutable set search_path = '' as $$
  select case when btrim(regexp_replace(lower(btrim(coalesce(p_name,''))), '[^a-z0-9]+', ' ', 'g')) <> ''
    then '805:' || btrim(regexp_replace(lower(btrim(p_name)), '[^a-z0-9]+', ' ', 'g')) else '' end;
$$;

-- Configuration failures are not HTTP attempts and must not exhaust the retry budget.
create function public.crm_concierge_configuration_block(p_error text)
returns integer language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  update public.crm_concierge_webhook_outbox
  set last_error = left(p_error,240), updated_at = now()
  where status in ('pending','retry') or (status = 'leased' and lease_expires_at <= now());
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Lock order: outbox, then customer. A unique key serializes different events for
-- one customer across simultaneous cron invocations. The external Calendar
-- fallback must share the manager's atomic customer identity contract (see docs).
create function public.crm_concierge_customer_acquire(p_id uuid, p_lease_token uuid, p_customer_key text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare o public.crm_concierge_webhook_outbox; a public.crm_concierge_agents;
begin
  select * into o from public.crm_concierge_webhook_outbox where id=p_id for update;
  if not found or o.status <> 'leased' or o.lease_token is distinct from p_lease_token
    or o.lease_expires_at <= clock_timestamp() then
    return jsonb_build_object('acquired',false,'agent_id',null);
  end if;
  if p_customer_key not like '805:%' or length(p_customer_key) <= 4 then
    raise exception 'Customer identity is required';
  end if;
  insert into public.crm_concierge_agents(customer_key) values(p_customer_key) on conflict do nothing;
  select * into a from public.crm_concierge_agents where customer_key=p_customer_key for update;
  if a.lease_token is not null and a.lease_token <> p_lease_token and a.lease_expires_at > clock_timestamp() then
    return jsonb_build_object('acquired',false,'agent_id',null);
  end if;
  update public.crm_concierge_webhook_outbox set customer_key=p_customer_key where id=p_id;
  update public.crm_concierge_agents set lease_token=p_lease_token, lease_expires_at=o.lease_expires_at, updated_at=now()
    where customer_key=p_customer_key;
  return jsonb_build_object('acquired',true,'agent_id',a.agent_id);
end;
$$;

create function public.crm_concierge_delivery_finish(
  p_id uuid, p_lease_token uuid, p_outcome text, p_error text,
  p_next_attempt_at timestamptz, p_agent_id text default null
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare o public.crm_concierge_webhook_outbox; a public.crm_concierge_agents; result boolean;
begin
  select * into o from public.crm_concierge_webhook_outbox where id=p_id for update;
  if not found or o.status <> 'leased' or o.lease_token is distinct from p_lease_token
    or o.lease_expires_at <= clock_timestamp() then return false; end if;
  if o.customer_key is not null then
    select * into a from public.crm_concierge_agents where customer_key=o.customer_key for update;
    if p_outcome='sent' then
      if not found or a.lease_token is distinct from p_lease_token or a.lease_expires_at <= clock_timestamp() then return false; end if;
      if nullif(btrim(p_agent_id),'') is null then raise exception 'Verified agent receipt is required'; end if;
      if a.agent_id is not null and a.agent_id <> p_agent_id then raise exception 'Agent identity conflict'; end if;
      update public.crm_concierge_agents set agent_id=p_agent_id where customer_key=o.customer_key;
    end if;
    update public.crm_concierge_agents set lease_token=null,lease_expires_at=null,updated_at=now() where customer_key=o.customer_key and lease_token=p_lease_token;
  elsif p_outcome='sent' then raise exception 'Customer reservation is required';
  end if;
  select public.crm_concierge_webhook_finish(p_id,p_lease_token,p_outcome,p_error,p_next_attempt_at) into result;
  return result;
end;
$$;

-- Read-only candidate inventory. Reuses the CRM customer-file normalization.
-- Deterministic source IDs plus the customer registry make --apply repeatable.
create function public.crm_concierge_backfill_candidates()
returns table(customer_key text, customer_name text, event_id uuid, job_id uuid, source_type text)
language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select public.crm_concierge_customer_key(coalesce(nullif(btrim(j.customer_name),''), e.meta->'appointmentCustomer'->>'name',e.meta->>'customer_name')) as key,
      coalesce(nullif(btrim(j.customer_name),''), e.meta->'appointmentCustomer'->>'name',e.meta->>'customer_name') as name,
      e.id as event_id,e.job_id,'backfill_appointment'::text as source_type,0 as priority,e.created_at
    from public.crm_calendar_events e left join public.crm_jobs j on j.id=e.job_id
    where e.event_type in ('sales_consult','measure','install','follow_up') and e.status not in ('canceled','cancelled')
      and coalesce(j.status,'') not in ('lost','archived')
    union all
    select public.crm_concierge_customer_key(s.customer_name),s.customer_name,s.id,null::uuid,'sales_appointment',1,s.created_at
    from public.sales_805_appointments s
    where s.account_id='72ccf12a-11c0-4261-8ad0-31af8ad0bbfb'::uuid and s.status not in ('canceled','cancelled')
    union all
    select public.crm_concierge_customer_key(j.customer_name),j.customer_name,j.id,j.id,'job',2,j.created_at
    from public.crm_jobs j
    where j.status not in ('lost','archived') and (
      j.appointment_start is not null or j.status in ('sold','ordered','installed','invoiced','closed')
      or exists (select 1 from public.crm_quotes q where q.job_id=j.id and q.archived_at is null
        and q.status not in ('archived','lost')
        and nullif(q.meta->>'deleted_at','') is null and nullif(q.meta->>'bookkeeping_deleted_at','') is null
        and (q.status in ('approved','sold','ordered','received','installed','invoiced','paid','closed','manual','legacy')
          or q.sold_at is not null or q.signed_at is not null or nullif(btrim(q.customer_signature),'') is not null)))
  )
  select distinct on (c.key) c.key,c.name,c.event_id,c.job_id,c.source_type from candidates c
  where c.key <> '' and not exists(select 1 from public.crm_concierge_agents a where a.customer_key=c.key and a.agent_id is not null)
  order by c.key,c.priority,c.created_at,c.event_id;
$$;

-- Rechecks eligibility and registry in the same statement; does not send anything.
create function public.crm_concierge_backfill_enqueue(p_event_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  insert into public.crm_concierge_webhook_outbox(event_id,job_id,source_type,customer_key)
  select c.event_id,c.job_id,c.source_type,c.customer_key from public.crm_concierge_backfill_candidates() c where c.event_id=p_event_id
  on conflict (event_id) do update set status='pending',attempts=0,last_error=null,
    next_attempt_at=now(),lease_token=null,lease_expires_at=null,updated_at=now(),
    source_type=excluded.source_type,job_id=excluded.job_id,customer_key=excluded.customer_key
  where crm_concierge_webhook_outbox.status in ('sent','skipped','failed');
  get diagnostics n = row_count;
  return n=1;
end;
$$;

revoke all on function public.crm_concierge_customer_key(text) from public,anon,authenticated;
revoke all on function public.crm_concierge_configuration_block(text) from public,anon,authenticated;
revoke all on function public.crm_concierge_customer_acquire(uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.crm_concierge_delivery_finish(uuid,uuid,text,text,timestamptz,text) from public,anon,authenticated;
revoke all on function public.crm_concierge_backfill_candidates() from public,anon,authenticated;
revoke all on function public.crm_concierge_backfill_enqueue(uuid) from public,anon,authenticated;
grant execute on function public.crm_concierge_customer_key(text), public.crm_concierge_configuration_block(text),
  public.crm_concierge_customer_acquire(uuid,uuid,text), public.crm_concierge_delivery_finish(uuid,uuid,text,text,timestamptz,text),
  public.crm_concierge_backfill_candidates(), public.crm_concierge_backfill_enqueue(uuid) to service_role;
-- Import a verified Calendar fallback mapping without stealing a live customer lease.
create function public.crm_concierge_register_existing(p_customer_key text,p_agent_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare a public.crm_concierge_agents;
begin
  if nullif(btrim(p_agent_id),'') is null then raise exception 'Agent identity is required'; end if;
  insert into public.crm_concierge_agents(customer_key) values(p_customer_key) on conflict do nothing;
  select * into a from public.crm_concierge_agents where customer_key=p_customer_key for update;
  if a.lease_expires_at > clock_timestamp() then return false; end if;
  if a.agent_id is not null and a.agent_id <> p_agent_id then raise exception 'Agent identity conflict'; end if;
  update public.crm_concierge_agents set agent_id=p_agent_id,updated_at=now() where customer_key=p_customer_key;
  return true;
end;
$$;
revoke all on function public.crm_concierge_register_existing(text,text) from public,anon,authenticated;
grant execute on function public.crm_concierge_register_existing(text,text) to service_role;
notify pgrst,'reload schema';
