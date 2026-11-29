# 805 staff escalation reminders

This change texts only Mike and Jessica, the existing 805 staff recipients, through the dedicated 805 staff-alert sender (`TWILIO_805_*` only). It does not text customers, and it does not modify job or quote records. Do not merge this PR or apply its migration until Mike says so.

`GET /api/cron/escalations/` runs hourly (`0 * * * *`) and requires `Authorization: Bearer <CRON_SECRET>`. It uses the same validation, queue, quiet-hours handling, leased delivery, and Twilio sender as `POST /api/crm/staff-alert/`. The POST accepts `kind` as an alias for `event_type`; conflicting values are rejected.

The new kinds are:

- `quote_not_sent_24h`: job creation was at least 24 hours ago and no real quote for that job has been sent or sold. A newer draft does not reset the clock. A sent/sold sibling or a bookkeeping sale suppresses the reminder. Inactive, deleted, and test records are excluded.
- `order_not_entered_24h`: a sale is at least 24 hours old, and the outstanding quote has neither an ordered timestamp/status nor a manufacturer order reference/URL in the quote or its bookkeeping entry. Job-only bookkeeping entries are also checked. Sale time uses `sold_at`, then `signed_at`, then `approved_at`; date-only legacy bookkeeping uses the end of that Pacific date, avoiding premature alerts. Missing sale dates are not guessed from `updated_at`.

One reminder per job per kind is reserved atomically in Postgres. A pending held row blocks another reservation. Sent and failed/partial submissions block another for 23 hours from creation or successful delivery, whichever is later. The lease protects concurrent workers. Failed/uncertain delivery is not blindly retried; the existing lease still allows recovery of abandoned held claims.

Messages contain fixed wording, sanitized customer/job labels, elapsed whole hours, and a CRM link. ASCII fields and explicit length bounds keep them under two GSM SMS segments. Quotes use `https://www.805shutters.com/crm/quote/<id>`. **Jobs with no quote have no quote URL or assigned quote number:** they use `805-JOB-<first eight UUID characters>` and `https://www.805shutters.com/crm/job/<job-id>`, which opens the existing job-detail view and preserves the destination through sign-in. Mike selected this behavior for jobs with no quote. It does not create a quote.

Quiet hours are 8 PM–7 AM America/Los_Angeles. The database sets the due time, including DST. The 7 AM staff-alert cron and daytime hourly cron drain the same queue in leased batches; at most five rows send concurrently. The worker checks quiet hours even for overdue backlog and has a four-minute drain budget, with unfinished held work available to the next run. Twilio acceptance is logged as `sent` under the existing schema; it is not a carrier delivery receipt.

## Migration

`supabase/migrations/20261129180000_crm_staff_escalations.sql` adds three nullable staff-alert fields, an index, and service-role-only candidate/enqueue/claim functions. Existing RLS remains forced. No existing job, quote, or bookkeeping rows are changed. The filename sorts after `20261129140000_bot_single_writer_roles.sql`, the newest migration on main. It stays unapplied until Mike confirms. Function-execution locks for commission payments and feedback claims belong to PR 146, not this change.

## Activation status

Production already has `MIKE_805_SALES_SMS_NUMBER`, `JESSICA_805_SALES_SMS_NUMBER`, `CRON_SECRET`, `TWILIO_805_FROM_PHONE`, and `TWILIO_805_MESSAGING_SERVICE_SID`, all marked Sensitive. `TWILIO_805_ACCOUNT_SID`, `TWILIO_805_AUTH_TOKEN`, and `STAFF_ALERT_BOT_TOKEN` still need secure configuration. The bot token must be generated directly into Vercel and the actual Grok Bot vault; do not commit or print it. Generic Twilio variables must never be used for these alerts. `RESEND_API_KEY` is present but is not used to send these staff alerts.

The merge with current main preserves the existing customer-email reply behavior and the 11 cron schedules already on main, including the on-hold in-house payments schedule. The hourly escalation cron is the twelfth. Retired schedules stay retired: stripe-payments, square-payments, stripe-payment-alerts, ken-payment-review, overdue-alerts, weekly-sales, and installation-invoices. Configuring the existing SMS inbound route enables customer-email replies; it does not acknowledge these reminders. A concierge empty-specialist alert uses `specialist empty` or `specialist no result` on the existing staff-alert POST. This repo does not send that alert. Mercury's existing routing is outside this change.

After configuration, redeploy only with Mike's approval. The staff-alert check is the existing go-live test: unauthenticated `POST /api/crm/staff-alert/` returns 401 once `STAFF_ALERT_BOT_TOKEN` is set, then one authorized `event_type` of `specialist empty` (not a sale, signing, or accepted event) to Mike and Jessica. Do not run `/api/cron/escalations/` against production until Mike approves this PR and its migration. The hourly cron needs `CRON_SECRET` plus the four `TWILIO_805_*` values and both staff numbers. It does not use `STAFF_ALERT_BOT_TOKEN`, Resend, or the unprefixed Twilio account.
