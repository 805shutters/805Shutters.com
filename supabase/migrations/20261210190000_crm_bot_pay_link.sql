-- Bot pay-link keys and request log. Not applied by the pull request that adds this file.
-- No key hashes belong here. Registration is a separate step after Mike's tap.
-- crm_settings.value is numeric(14,2), so the off flag is 0. 1 means on.

create table public.crm_bot_pay_keys (
  bot text primary key check (char_length(bot) between 1 and 40),
  key_sha256 text not null check (key_sha256 ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create table public.crm_bot_pay_requests (
  id uuid primary key default gen_random_uuid(),
  ts timestamptz not null default now(),
  bot text not null references public.crm_bot_pay_keys (bot),
  request_id uuid not null unique,
  job_number text not null check (char_length(job_number) between 1 and 40),
  quote_id uuid references public.crm_quotes (id) on delete set null,
  result text not null check (char_length(result) between 1 and 40),
  amount_cents bigint,
  reused boolean,
  dry_run boolean not null
);

create index crm_bot_pay_requests_bot_day_idx
  on public.crm_bot_pay_requests (bot, dry_run, ts);

create index crm_bot_pay_requests_job_day_idx
  on public.crm_bot_pay_requests (job_number, dry_run, ts);

insert into public.crm_settings (key, value)
values ('bot_pay_link', 0)
on conflict (key) do nothing;

alter table public.crm_bot_pay_keys enable row level security;
alter table public.crm_bot_pay_requests enable row level security;

revoke all on public.crm_bot_pay_keys from public, anon, authenticated;
revoke all on public.crm_bot_pay_requests from public, anon, authenticated;
grant all on public.crm_bot_pay_keys to service_role;
grant all on public.crm_bot_pay_requests to service_role;

comment on table public.crm_bot_pay_keys is
  'Hashed bearer keys for POST /api/bot/pay-link. Service role only. No raw keys.';
comment on table public.crm_bot_pay_requests is
  'One row per bot pay-link call. Service role only. No customer phone, email, or address.';
