-- Email intake log, plus the shipping-notice fields the intake bot records.
-- Additive only. Not applied to production by the pull request that adds this file.
-- The manufacturer check is replaced with a wider allow-list (Sundance added).
-- No table drops, no column drops, no deletes, and no data changes.

create table public.crm_email_intake_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  message_id text not null,
  event_type text not null,
  job_number text,
  quote_id uuid,
  job_id uuid,
  manufacturer text,
  order_ref text,
  http_status integer not null,
  applied boolean not null,
  result jsonb not null,
  payload jsonb not null,
  constraint crm_email_intake_events_message_id_unique unique (message_id),
  constraint crm_email_intake_events_message_id_present check (length(btrim(message_id)) > 0),
  constraint crm_email_intake_events_type_check check (
    event_type in (
      'ORDER_CONFIRMED',
      'COST',
      'SHIPPED',
      'DELIVERED',
      'BACKORDER',
      'CONTRACT_COPY',
      'MEASURE_DOC',
      'CUSTOMER_EMAIL'
    )
  ),
  constraint crm_email_intake_events_http_status_check check (http_status between 200 and 599)
);

comment on table public.crm_email_intake_events is
  'Results from POST /api/crm/email-intake/. message_id is the bot dedupe key. Service role only. A repeat message returns the stored result.';

comment on column public.crm_email_intake_events.result is
  'The JSON body returned for this message_id. A repeat request returns this body with HTTP 409.';

create index crm_email_intake_events_quote_idx
  on public.crm_email_intake_events (quote_id, created_at desc);

create trigger crm_email_intake_events_set_updated_at
  before update on public.crm_email_intake_events
  for each row execute function public.set_updated_at();

alter table public.crm_email_intake_events enable row level security;
alter table public.crm_email_intake_events force row level security;

create policy crm_email_intake_events_service_role
  on public.crm_email_intake_events
  for all
  to service_role
  using (true)
  with check (true);

alter table public.crm_shipping_notices
  add column if not exists carrier text,
  add column if not exists tracking text,
  add column if not exists eta date;

comment on column public.crm_shipping_notices.carrier is
  'Carrier from an email-intake SHIPPED notice. Null until a notice names one.';
comment on column public.crm_shipping_notices.tracking is
  'Tracking number from an email-intake SHIPPED notice. Null until a notice names one.';
comment on column public.crm_shipping_notices.eta is
  'ETA date from an email-intake SHIPPED notice.';

-- Widen the allow-list. Existing Norman, Onyx, and Lotus rows stay valid.
alter table public.crm_shipping_notices
  drop constraint if exists crm_shipping_notices_manufacturer_check;

alter table public.crm_shipping_notices
  add constraint crm_shipping_notices_manufacturer_check
  check (manufacturer in ('Norman', 'Onyx', 'Lotus', 'Sundance'));
