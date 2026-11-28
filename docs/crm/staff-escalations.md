# 805 staff escalation reminders

This change texts only the existing Mike and Jessica staff recipients through the dedicated 805 staff-alert sender. It does not send customer messages or modify job/quote records. The migration and PR require Mike's approval before application/merge.

`GET /api/cron/escalations/` runs hourly (`0 * * * *`) and requires `Authorization: Bearer <CRON_SECRET>`. It uses the same validation, queue, quiet-hours handling, leased delivery, and Twilio sender as `POST /api/crm/staff-alert/`. The POST accepts `kind` as an alias for `event_type`; conflicting values are rejected.

The new kinds are:

- `quote_not_sent_24h`: job creation was at least 24 hours ago and no real quote for that job has been sent or sold. A newer draft does not reset the clock. A sent/sold sibling or a bookkeeping sale suppresses the reminder. Inactive, deleted, and test records are excluded.
- `order_not_entered_24h`: a sale is at least 24 hours old, and the outstanding quote has neither an ordered timestamp/status nor a manufacturer order reference/URL in the quote or its bookkeeping entry. Job-only bookkeeping entries are also checked. Sale time uses `sold_at`, then `signed_at`, then `approved_at`; date-only legacy bookkeeping uses the end of that Pacific date, avoiding premature alerts. Missing sale dates are not guessed from `updated_at`.

One reminder per job per kind is reserved atomically in Postgres. A pending held row blocks another reservation. Sent and failed/partial submissions block another for 23 hours from creation or successful delivery, whichever is later. The lease protects concurrent workers. Failed/uncertain delivery is not blindly retried; the existing lease still allows recovery of abandoned held claims.

Messages contain fixed wording, sanitized customer/job labels, elapsed whole hours, and a CRM link. ASCII fields and explicit length bounds keep them under two GSM SMS segments. Quotes use `https://www.805shutters.com/crm/quote/<id>`. **Jobs with no quote have no quote URL or assigned quote number:** they use `805-JOB-<first eight UUID characters>` and `https://www.805shutters.com/crm/job/<job-id>`, which opens the existing job-detail view and preserves the destination through sign-in. Mike selected this behavior for jobs with no quote. It does not create a quote.

Quiet hours are 8 PM–7 AM America/Los_Angeles. The database sets the due time, including DST. The 7 AM staff-alert cron and daytime hourly cron drain the same queue in leased batches; at most five rows send concurrently. The worker checks quiet hours even for overdue backlog and has a four-minute drain budget, with unfinished held work available to the next run. Twilio acceptance is logged as `sent` under the existing schema; it is not a carrier delivery receipt.

## Migration

`supabase/migrations/20261128223001_crm_staff_escalations.sql` adds three nullable staff-alert fields, an index, and service-role-only candidate/enqueue/claim functions. Existing RLS remains forced. No existing job, quote, or bookkeeping rows are changed. The CLI-created filename was advanced to follow the repository's existing future-dated staff-alert migration.

## Activation status

Production already has `MIKE_805_SALES_SMS_NUMBER`, `JESSICA_805_SALES_SMS_NUMBER`, and `CRON_SECRET`. This task sets `TWILIO_805_FROM_PHONE` and `TWILIO_805_MESSAGING_SERVICE_SID`. `TWILIO_805_ACCOUNT_SID`, `TWILIO_805_AUTH_TOKEN`, and `STAFF_ALERT_BOT_TOKEN` still need secure configuration. The bot token must be generated directly into Vercel and the actual bot vault; do not commit or print it. Generic Twilio variables must never be used for these alerts.

After configuration, redeploy the approved production revision, verify unauthenticated POST returns 401, then submit exactly one authorized `event_type: "reminder"`, `from_bot: "codex-test"` test with the existing required customer/job/missing fields. Check its staff-alert row and, if held, the 7 AM worker outcome. Do not run the new escalation cron against production until this migration and PR have Mike's approval.
