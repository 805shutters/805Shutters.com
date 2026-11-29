-- Customer-email staff alerts and SMS replies.
-- Additive only. Not applied to any database by the pull request that adds this file.
-- No drops, no changes to other tables, and no foreign keys.
-- Customer emails keep the existing quiet-hours hold: rows stay held until 7:00 AM Pacific.

alter table public.crm_staff_alerts
  add column email_message_id text,
  add column email_thread_id text,
  add column from_address text,
  add column summary text,
  add column reply_code text,
  add column recipient_phones text[],
  add column email_subject text,
  add column answered_at timestamptz,
  add column answered_by text;

comment on column public.crm_staff_alerts.from_address is
  'Customer email address for a customer_email alert. Stored for the reply. Never included in the staff SMS.';

comment on column public.crm_staff_alerts.summary is
  'Short customer-email summary, at most 600 characters. The staff SMS uses this and not from_address.';

comment on column public.crm_staff_alerts.reply_code is
  'Short code appended to a customer-email SMS so a staff reply can select that alert.';

comment on column public.crm_staff_alerts.recipient_phones is
  'E.164 numbers that were sent the SMS. A reply matches only when the sender is in this list.';

comment on column public.crm_staff_alerts.email_thread_id is
  'Gmail thread id for the customer email, when the sender recorded one.';

comment on column public.crm_staff_alerts.answered_at is
  'When a staff SMS reply was emailed to the customer. Status stays sent.';

alter table public.crm_staff_alerts
  add constraint crm_staff_alerts_customer_email_shape check (
    btrim(event_type) <> 'customer_email'
    or (
      email_message_id is not null
      and email_message_id like '<%>'
      and length(email_message_id) between 3 and 998
      and position(' ' in email_message_id) = 0
      and from_address is not null
      and from_address = lower(from_address)
      and position('@' in from_address) > 1
      and length(from_address) <= 320
      and summary is not null
      and length(summary) between 1 and 600
      and reply_code is not null
      and reply_code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$'
      and (email_subject is null or length(email_subject) <= 180)
      and (
        email_thread_id is null
        or (
          length(email_thread_id) between 1 and 200
          and position(' ' in email_thread_id) = 0
        )
      )
    )
  );

create index crm_staff_alerts_customer_email_reply_idx
  on public.crm_staff_alerts (reply_code, sent_at desc)
  where event_type = 'customer_email' and status = 'sent' and reply_code is not null;

create index crm_staff_alerts_customer_email_open_idx
  on public.crm_staff_alerts (sent_at desc, id)
  where event_type = 'customer_email' and status = 'sent' and answered_at is null;

-- One row per inbound Twilio message so a retried webhook cannot email the customer twice.
create table public.crm_staff_alert_replies (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  twilio_message_sid text not null,
  from_phone text not null,
  reply_text text not null,
  alert_id uuid,
  status text not null,
  outcome text not null default '',
  provider_message_id text,
  constraint crm_staff_alert_replies_sid_key unique (twilio_message_sid),
  constraint crm_staff_alert_replies_sid_present check (length(btrim(twilio_message_sid)) > 0),
  constraint crm_staff_alert_replies_phone_present check (length(btrim(from_phone)) > 0),
  constraint crm_staff_alert_replies_text_present check (length(btrim(reply_text)) > 0),
  constraint crm_staff_alert_replies_status_check check (status in ('pending', 'sent', 'failed'))
);

comment on table public.crm_staff_alert_replies is
  'Inbound staff SMS replies to customer-email alerts. Idempotent on the Twilio MessageSid. Service role only.';

alter table public.crm_staff_alert_replies enable row level security;
alter table public.crm_staff_alert_replies force row level security;

create policy crm_staff_alert_replies_service_role
  on public.crm_staff_alert_replies
  for all
  to service_role
  using (true)
  with check (true);

revoke all on public.crm_staff_alert_replies from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.crm_staff_alert_replies to service_role;

notify pgrst, 'reload schema';
