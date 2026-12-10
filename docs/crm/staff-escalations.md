# 805 staff escalation reminders

Texts stay off until `STAFF_TEXT_ALERTS_ENABLED` is the exact string `true`. One run sends at most `STAFF_TEXT_ALERTS_MAX_PER_RUN` Twilio messages (default 3). Items open before go-live are not texted one by one; they become one digest. A sent reminder is permanent. `PAUSED` or any other non-phone in `MIKE_805_SALES_SMS_NUMBER` or `JESSICA_805_SALES_SMS_NUMBER` skips that recipient. If both are unusable, nothing is sent and nothing is marked sent.

This change texts only Mike and Jessica, the existing 805 staff recipients, through the dedicated 805 staff-alert sender (`TWILIO_805_*` only). It does not text customers, and it does not modify job or quote records.

`GET /api/cron/escalations/` runs hourly (`0 * * * *`) and requires `Authorization: Bearer <CRON_SECRET>`. It uses the same validation, queue, quiet-hours handling, leased delivery, and Twilio sender as `POST /api/crm/staff-alert/`. The POST accepts `kind` as an alias for `event_type`; conflicting values are rejected.

The kinds are:

- `quote_not_sent_24h`: a pre-sale job is at least 24 hours old, and no quote has ever been sent to that customer by phone/SMS or email. A send is `crm_quotes.sent_at`, `sent_via` of sms/email/both, status `sent`, or a native delivery attempt in state `sent`. Customers match on phone, email, the same job, or the same name plus street address. One earlier send turns the reminder off for that customer, including a new unsent quote. A sold contract is not a pre-sale reminder.
- `order_not_entered_24h`: a sold contract is at least 24 hours old. The text is sent only after the quote order fields, bookkeeping order fields, applied `ORDER_CONFIRMED` intake, and vendor-order records have all been read and none show a manufacturer order. A review-only portal draft does not count as an entered order. If any of those reads fails, nothing is texted.
- `deposit_missing_24h`: a sold contract at least 24 hours old still requires a deposit. `crm_jobs.deposit_paid` and `crm_quote_bookkeeping_payments` are both read. A recorded deposit or ledger payment clears it. A failed read does not text.
- `shipping_unconfirmed_24h`: an ordered contract has no received date. Stored ship/tracking notices and applied `SHIPPED`/`DELIVERED` intake are wired. A live search of the 805 inbox is not wired, so this stage is logged as unverified and does not text.

Rows already in `crm_staff_alerts` with status `sent` or `held` block that item forever. The old 23-hour window is not used. The 209 reminders sent on 2026-11-28 are therefore not texted again. A failed send is not treated as delivered.

Anything whose clock started before go-live (default `2026-11-29T02:00:00.000Z`, which is 6:00 PM Pacific on 2026-11-28) is stale. Stale rows become at most one digest: `805 REMINDER | Backlog before go-live: …`. They are never one text per row. Unverified checks are upserted into `crm_staff_alert_verifications`.

Messages contain fixed wording, sanitized customer/job labels, elapsed whole hours, and a CRM link. ASCII fields and explicit length bounds keep them under two GSM SMS segments. Quotes use `https://www.805shutters.com/crm/quote/<id>`. **Jobs with no quote have no quote URL or assigned quote number:** they use `805-JOB-<first eight UUID characters>` and `https://www.805shutters.com/crm/job/<job-id>`, which opens the existing job-detail view and preserves the destination through sign-in. Mike selected this behavior for jobs with no quote. It does not create a quote.

Quiet hours are 8 PM–7 AM America/Los_Angeles. The database sets the due time, including DST. The 7 AM staff-alert cron and the daytime hourly cron drain the same queue, and a single run still cannot send more than the cap. Twilio acceptance is logged as `sent`; it is not a carrier delivery receipt.

## Migration

`supabase/migrations/20261129180000_crm_staff_escalations.sql` added the first candidate and enqueue functions. `supabase/migrations/20261129203000_crm_staff_text_policy.sql` adds `customer_key` and `policy_version` on `crm_staff_alerts`, creates `crm_staff_alert_verifications`, and replaces `enqueue_crm_staff_escalation` so sent and held rows block forever. It does not delete or rewrite existing alert rows. Apply it to the 805 CRM project `evuxqsaucmvgyuvjpqlo` only. Do not change env vars from this change; set `STAFF_TEXT_ALERTS_ENABLED=true` later, on purpose.

## Env

| Name | Required to text | Meaning |
| --- | --- | --- |
| `STAFF_TEXT_ALERTS_ENABLED` | yes, exact `true` | Master switch. Unset or anything else sends nothing. |
| `STAFF_TEXT_ALERTS_MAX_PER_RUN` | no | Twilio messages per run. Default 3. Digits only, capped at 20. |
| `STAFF_TEXT_ALERTS_GOLIVE_AT` | no | ISO time. Items open before this are digest-only. Default is the 6:00 PM Pacific backlog run. |
| `MIKE_805_SALES_SMS_NUMBER`, `JESSICA_805_SALES_SMS_NUMBER` | a real phone | `PAUSED` or any non-phone disables that recipient. |
| `TWILIO_805_ACCOUNT_SID`, `TWILIO_805_AUTH_TOKEN`, `TWILIO_805_MESSAGING_SERVICE_SID`, `TWILIO_805_FROM_PHONE` | yes | The only sender. Generic Twilio vars are not used. |
| `CRON_SECRET` | yes | `GET /api/cron/escalations/`. |

## Activation status

Do not change env vars as part of deploying this code. Both staff numbers are currently the literal value `PAUSED`, which also keeps Mercury owner alerts quiet. Leave them that way until Mike replaces each with a real phone number. Texting also stays off until `STAFF_TEXT_ALERTS_ENABLED=true`.

Specialist empty-result texts (`specialist empty` / `specialist no result`) use this same sender, so the kill switch and the Mike/Jessica-only rule apply to them. This repo does not originate that alert. Customer-email staff texts use it too. Mercury, booking, weekly sales, and payment alerts are separate senders and are not retargeted here. No customer is texted by this path, and MTS is not read or written.

The hourly cron needs `CRON_SECRET`, the four `TWILIO_805_*` values, both real staff numbers, and the kill switch. It does not use `STAFF_ALERT_BOT_TOKEN` or Resend. Generic Twilio variables are not used.
