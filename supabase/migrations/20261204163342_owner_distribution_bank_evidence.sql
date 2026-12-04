-- Evidence only. No payment, transfer, notification, or customer-ledger writes.
create table public.crm_mercury_transactions (
  id text primary key,
  account_id text,
  amount numeric(14,2),
  status text,
  counterparty_name text,
  note text,
  posted_at timestamptz,
  kind text,
  last_event_id text,
  raw jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.crm_mercury_transactions enable row level security;
revoke all on public.crm_mercury_transactions from public, anon, authenticated;
grant select, insert, update on public.crm_mercury_transactions to service_role;
create policy mercury_transaction_service_only on public.crm_mercury_transactions
  for all to service_role using (true) with check (true);
create index crm_mercury_transactions_posted on public.crm_mercury_transactions(posted_at desc);
alter table public.crm_mercury_events
  add column wake_status text,
  add column wake_http_status integer,
  add column wake_attempted_at timestamptz;
alter table public.crm_mercury_events add constraint crm_mercury_wake_status_check
  check (wake_status in ('pending','accepted','failed','unconfigured','not_applicable'));
comment on column public.crm_mercury_events.wake_status is
  'HTTP delivery evidence only; accepted is not downstream processing or a bank transfer. Null means historical outcome unknown. Pending/failed require review; no automatic replay to a money-moving bot.';
