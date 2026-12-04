# 805 Shutters bot architecture

This is the 805 bot system: Concierge, Fetch, CRM Writer, Quote Builder, CFO, and Staff Alerts. The message shapes live in `src/lib/bots/contracts/`. Routes do not import that module. Parsing a message does not write a quote, send a text, or move money.

Live behavior comes from the CRM code. Names of bots, jobs, flows, events, and environment variables follow the 805 go-live requirements. Where that note and the code disagree, this page follows the code and says so. Planned messages are not produced on `main`.

Public URLs use `https://www.805shutters.com/` and a trailing slash. A POST without the slash is redirected and the body is dropped. Tokens are named here and never stored in this file.

## Rules

Quote Builder is the only bot that writes quotes, and it writes drafts. The draft response has `status: "draft"` and `sent: false`.

No bot sends a quote to a customer. Quote send routes are staff routes. They are not on any bot allowlist.

No bot charges, refunds, transfers, or disburses money. CRM Writer may record a payment or installation invoice that an email already reported. That insert is a ledger fact. CFO may ask the CRM to send a payment link. The CRM sends it.

805 and MTS stay separate. These bots use the 805 CRM only. They do not use an MTS project, an `MTS_*` variable, a Gmail connector prefixed `mts-`, or the unprefixed `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_PHONE`, or `TWILIO_MESSAGING_SERVICE_SID`. Staff texts use the `TWILIO_805_*` set. The Writer role's table `crm_job_mts_install_links` is an 805 job table. It is not access to MTS.

`EMAIL_INTAKE_BOT_TOKEN`, `QUOTER_SERVICE_TOKEN`, and `FETCH_BOT_TOKEN` must differ from each other and from `CRON_SECRET` and `STAFF_ALERT_BOT_TOKEN`. Two of the three bot tokens with the same value fail closed.

## Concierge

Two 805 roles share this name.

**Concierge Manager** receives one `sales_consult` appointment notice. The CRM cron `GET /api/cron/concierge-appointments/` (`*/2 * * * *`, bearer `CRON_SECRET`) posts the outbox row to `CONCIERGE_MANAGER_WEBHOOK_URL`. The body is signed with `CONCIERGE_MANAGER_WEBHOOK_SECRET`. Headers are `Content-Type`, `X-Hub-Signature-256`, `X-Concierge-Signature`, `X-Concierge-Timestamp`, `X-Concierge-Event-Id`, and `Authorization: Bearer`. The payload is `conciergeAppointmentRequestSchema`: `test`, `event_id`, `job_id`, `customer_name`, `city`, `quote_ids`, `job_number`, `side_mark`, `appointment_start` (Pacific), `appointment_start_utc`, `event_type` (`sales_consult`), `created_at`. The cron treats HTTP status as the result and does not read a body. `conciergeAppointmentResponseSchema` is the acknowledgement the Manager may return.

The outbox trigger inserts a row for `crm_calendar_events.event_type = sales_consult` when the status is not canceled. Install, measure, follow_up, and block stay out. The test fire is `POST /api/crm/concierge-webhook/test/` with `CRON_SECRET`. It sends `test: true` and writes no CRM row. If either webhook variable is missing, the cron leaves the outbox queued.

**Concierge bots** route one question to one specialist. That routing lives in the bots' own instructions, outside this repo. The planned messages are `conciergeSpecialistRequestSchema` and `conciergeSpecialistResponseSchema`. Specialists are Fetch, CRM Writer, Quote Builder, CFO, and Staff Alerts.

When the specialist response is empty, the concierge posts `specialistEmptyEventSchema` to Staff Alerts. The wire `event_type` is `specialist empty` (the go-live check) or `specialist no result`. The go-live check writes that value with a space. Main has no producer and no constant for this event. The staff-alert route would still accept the string, because it is not a sale or signing token. Marked planned.

Concierge calls no CRM RPC. It must not create a quote, allocate an 805 id, message a customer, send a quote, move money, or do a specialist's job. The appointment webhook and the cron do not create quotes.

## Fetch

Fetch is the read-only CRM lookup for bots.

- **Input.** `GET /api/crm/fetch/?table=<name>&<one uuid filter>=<uuid>` with `Authorization: Bearer` `FETCH_BOT_TOKEN`. `fetchRequestSchema` is that query as an object. One table, one filter, nothing else.
- **Output.** `fetchResponseSchema`: `{ table, rows }` with at most 20 rows and only the columns in `FETCH_READ_COLUMNS`.
- **Tables.** `crm_jobs` (`id`), `crm_calendar_events` (`id`, `job_id`), `crm_quotes` (`id`, `job_id`), `crm_quote_line_items` (`id`, `quote_id`), `crm_quote_designs` (`id`, `line_item_id`), `sales_quotes` (`id`, `created_job_id`), `sales_quote_line_items` (`id`, `quote_id`), `sales_quote_designs` (`id`, `line_item_id`).
- **RPCs.** None. The handler selects through the server service role. The database role `bot_fetch_readonly` is `SELECT` only, `NOLOGIN`, and has no `EXECUTE`.

Fetch must not insert, update, or delete. It must not return `share_token`, a signature, or a service key. Those columns are not in the select list, and `fetchResponseSchema` rejects them. A recognized Fetch token on any other route is 403.

The live read cannot answer a free-form question. It returns the fixed columns for one id. Stage, balance, and side mark are not a Fetch field group.

## CRM Writer

CRM Writer records one manufacturer or payment email onto an existing 805 job. The bot is also called Email Intake. The token is `EMAIL_INTAKE_BOT_TOKEN`.

- **Input.** `POST /api/crm/email-intake/` . `crmWriterRequestSchema` is `parseEmailIntakeBody` plus the financial parsers in `src/lib/crm/email-intake/schema.ts`. Required: `message_id`, `type`, and `job_number` or `quote_id`. Types are `ORDER_CONFIRMED`, `COST`, `SHIPPED`, `DELIVERED`, `BACKORDER`, `CONTRACT_COPY`, `MEASURE_DOC`, `CUSTOMER_EMAIL`, `INSTALL_INVOICE`, `PAYMENT`, `PAYMENT_VOID`. Job numbers are canonical 805 ids (`805-0172`, `805-A2K`, and the other legacy shapes). Manufacturer is Norman, Onyx, Lotus, or Sundance when present.
- **Output.** `crmWriterOperationalResponseSchema` for the eight non-financial types (`applied`, ids, `writes`, optional `dry_run`). `crmWriterPaymentResponseSchema`, `crmWriterPaymentVoidResponseSchema`, and `crmWriterInvoiceResponseSchema` for the financial types. `crmWriterResponseSchema` is the union.
- **Route writes.** The handler uses the server service role, not `bot_crm_writer`. It updates `crm_jobs` and may write `crm_quote_bookkeeping_entries`, `crm_vendor_order_drafts`, `crm_order_cogs_emails`, `crm_shipping_notices`, `crm_activity_events`, `crm_quote_bookkeeping_payments`, and the installation-invoice audit. `PAYMENT` inserts a bookkeeping payment for a payment that already happened. Purposes are `deposit`, `balance`, `progress`, `full`, and `partial`. Processor `check` is a Mercury check and accepts only `deposit`, `balance`, or `partial`: `payment_type` `check`, label `Check deposit`, `Check balance`, or `Check partial payment`, `external_source` `mercury`, and `external_id` the Mercury transaction id. `progress` and `full` are rejected for a check. `partial` is rejected for stripe, square, and zelle; those processors still accept `deposit`, `balance`, `progress`, and `full`. A check is not capped or split. It does not call the Stripe or Square reconciliation RPCs. `PAYMENT_VOID` sets one existing payment's amount to 0, labels it VOIDED, and writes who, why, and when. It does not delete the row. `INSTALL_INVOICE` records the invoice amount. `BACKORDER` is logged and does not change status. `CONTRACT_COPY` and `MEASURE_DOC` are logged only.
- **Role, when it is used as a login.** `bot_crm_writer` may `SELECT`, `INSERT`, and `UPDATE` on `crm_jobs`, `crm_calendar_events`, `crm_shipping_notices`, `crm_job_mts_install_links`, and `sales_805_appointments`. It may `SELECT` quote tables. No `DELETE`. No `EXECUTE`. The HTTP path does not open that login.
- **RPCs.** The email-intake handler does not call one.

Writer must not write a quote, send a quote, charge a card, send a payment link, or call any route except `POST /api/crm/email-intake/`. `PAYMENT_VOID` corrects a payment recorded without bank evidence. It does not delete the row and it does not send a text.

`805-TEST` is a staff-alert example. Email intake rejects it. A Writer job number has to be a real 805 id.

## Quote Builder

Quote Builder saves one draft through the quote front door. The token is `QUOTER_SERVICE_TOKEN`. The draft is attributed to the active `crm_profiles` row named by `QUOTER_SERVICE_ACTOR_EMAIL`. When that variable is unset, the code uses `jessica@805shutters.com`.

Allowed paths, and no others:

| Method | Path |
| --- | --- |
| GET | `/api/crm/quote-front-door/customers/` |
| POST | `/api/crm/quote-front-door/next-field/` |
| POST | `/api/crm/quote-front-door/validate/` |
| POST | `/api/crm/quote-front-door/read-back/` |
| POST | `/api/crm/quote-front-door/draft/` |
| POST | `/api/crm/quote-front-door/batch-next-field/` |
| POST | `/api/crm/quote-front-door/batch-validate/` |

- **Draft input.** `quoteBuilderDraftRequestSchema`: `manufacturer`, `category`, `customer`, optional `spec`, `idempotencyKey`, and optional quote-build-v1 `schema`, `lines`, and `shipping`. Shipping is `quoteBuildShippingSchema`, which calls `parseQuoteBuildV1`. Basis is `per_line`. A shade quote cannot carry that shipping row. The same shipping object is what `POST /api/crm/sales-quotes/v2` parses for a staff session. The Quote Builder token cannot call that route.
- **Draft output.** `quoteBuilderDraftResponseSchema`. Saved quotes are drafts with `sent: false`. A refusal is `saved: false` and `quote: null`, still with `sent: false`. When shipping is stored, the body adds `quoteBuild` totals.
- **RPCs the front door may call.** `quote_next_required_field`, `quote_validate_tapped_value`, and `create_quote_v2_draft`. After a draft with shipping, `mutate_quote_v2_structure` and `set_sales_quote_line_price` run only for that shipping line (`isQuoteBuildShippingRpc`).
- **Reads.** `crm_customers`, `crm_jobs`, `sales_805_appointments`, `crm_calendar_events`, `quote_category_field_sequence`, `quote_catalog_field_choice`, `sales_quotes`. The only quote update is `sales_quotes.front_door_readback` and `created_job_id` on the draft that actor saved.
- **Role.** `bot_quote_builder` may insert and update quote tables and select job tables. No `DELETE`. No `EXECUTE`. The HTTP path still uses the service role after the token check.

Quote Builder must not send a quote, mark a quote sold, call `create_mobile_quote_v2_draft`, call `quote_category_field_sequence_write`, change the field sequence, or move money. `create_mobile_quote_v2_draft` is the staff `POST /api/crm/sales-quotes/v2` path when `createdJobId` is set.

## CFO

CFO receives ledger facts. It does not write the CRM and it does not move money.

The CRM triggers call `cfo_ledger.enqueue`. That function reads Vault names `cfo_ledger_webhook_url` and `cfo_ledger_webhook_secret`. If either is missing, it returns and the CRM write still commits. The POST is queued by `pg_net` after commit. Headers are `Content-Type`, `x-ledger-secret`, `x-ledger-signature`, `X-Hub-Signature-256` (`sha256=` plus the hex HMAC of the exact posted JSON text), and `Authorization: Bearer`. Bots must not call `cfo_ledger.enqueue`. Execute is revoked from `public`, `anon`, `authenticated`, and `service_role`.

`cfoLedgerRequestSchema` is the four trigger payloads:

| `event_type` | When | `amount_kind` |
| --- | --- | --- |
| `quote_sold` | A quote first becomes a recorded sale (`sold` through `paid`, or `signed_at` set). Later status moves do not fire again. | `quote_total` |
| `payment_closed` | `meta.payment_progress.closed` flips to true. | `balance_due` |
| `bookkeeping_payment` | A row is inserted in `crm_quote_bookkeeping_payments`. | `payment_amount` |
| `stripe_allocation` | A row is inserted in `crm_stripe_allocations`. | `payment_amount` |

The payloads carry quote id, job id, quote number, customer name, amounts, and Stripe ids. They do not carry phone, email, or address. `cfoLedgerResponseSchema` is `{ received: true, event_type }`. Enqueue does not read it.

The go-live note lists recorded sales, bookkeeping payments, and Stripe allocations. The code also emits `payment_closed`. This page includes it because the trigger is on `main`.

The planned balance path is below. It is not a ledger webhook and it is not on `main`.

## Staff Alerts

Staff Alerts texts Mike and Jessica. It is a CRM route, not a writer.

- **Input.** `POST /api/crm/staff-alert/` with `STAFF_ALERT_BOT_TOKEN`. `staffAlertRequestSchema` is `parseStaffAlertBody`, then the handler's sale and signing rejection. Required: `customer`, `job_number`, `from_bot`, `event_type`, `missing`. When `event_type` normalizes to `customer email`, the body also needs `email_message_id`, `from_address`, and `summary` (600 characters). Optional: `email_thread_id`, `email_subject`.
- **Output.** `staffAlertResponseSchema`: `{ status: "sent", id, sids }`, `{ status: "held", id, deliver_at }`, `{ status: "deduped", id }`, `{ status: "rejected", id, error }`, or `{ status: "failed", id, error }`.
- **Recipients.** `MIKE_805_SALES_SMS_NUMBER` and `JESSICA_805_SALES_SMS_NUMBER`. The route texts both. The body cannot choose a phone. Both sends must succeed.
- **Quiet hours.** 8:00 PM through 6:59 AM America/Los_Angeles. 7:00 AM sends. Held rows go out from `GET /api/cron/staff-alerts/` at `0 14,15 * * *` UTC, bearer `CRON_SECRET`. The claim function `claim_due_crm_staff_alerts` is service role. Bots do not call it.
- **Dedupe.** The same customer, job, missing list, event, and email id is `deduped` for 24 hours.
- **SMS configuration.** `TWILIO_805_ACCOUNT_SID`, `TWILIO_805_AUTH_TOKEN`, `TWILIO_805_MESSAGING_SERVICE_SID`, `TWILIO_805_FROM_PHONE`. If any one of the four is set, all four must be valid. The account SID matches `^AC[0-9a-f]{32}$`. The messaging service SID must start with the prefix checked in `src/lib/crm/staff-alert.ts`. The from-number must not be the owner-alert sender. When none of the four are set, the code falls back to `VOICE_805_STAFF_SMS_ACCOUNT_SID`, `VOICE_805_STAFF_SMS_AUTH_TOKEN`, `VOICE_805_STAFF_SMS_MESSAGING_SERVICE_SID`, and `VOICE_805_STAFF_SMS_FROM`.
- **Replies.** `POST /api/twilio/805-staff-sms/inbound/` checks `X-Twilio-Signature` with `TWILIO_805_AUTH_TOKEN`. Optional pin: `TWILIO_805_STAFF_SMS_INBOUND_URL`. A staff reply to a customer-email alert is emailed by the CRM through `RESEND_API_KEY` (from `RESEND_FROM`, else `BOOKING_EMAIL_FROM`). That send is the CRM, not the alert bot.

Staff Alerts must not text a customer, text a sale or a contract signing, send a quote, or send a payment link. Event types whose tokens include sale, sold, signed, signing, signature, or accepted are rejected, unless a payment token (`payment`, `paid`, `deposit`) sits next to a sale token. The Quote Builder token on this route is 403.

## A. Concierge to a specialist, then an empty result

The appointment webhook is live. The specialist handoff is planned.

```mermaid
sequenceDiagram
  participant CRM
  participant Manager as Concierge Manager
  participant Concierge
  participant Specialist
  participant Alerts as Staff Alerts
  participant Staff as Mike and Jessica
  CRM->>Manager: sales_consult appointment webhook
  Note over Concierge,Specialist: Planned. Not produced on main.
  Concierge->>Specialist: specialist_request
  alt Specialist returns a result
    Specialist-->>Concierge: specialist_response empty false
  else Specialist comes back empty
    Specialist-->>Concierge: specialist_response empty true
    Concierge->>Alerts: event_type specialist empty
    Alerts->>Staff: Text both numbers, or hold until 7:00 AM Pacific
  end
```

## B. Unpaid balance, planned

This path is not on `main` and it is not the go-live 24-hour item. Draft PR 134, not merged, queues staff alerts when a job has no quote sent after 24 hours or a sale has no manufacturer order after 24 hours. That draft is a different flow. Do not treat it as `balance_unpaid_24h`.

The unpaid-balance path:

1. Concierge sends `balanceOpenEventSchema` (`event: "BALANCE_OPEN"`) to CFO. This is not a staff text and not a `cfo_ledger` event.
2. CFO sends `paymentLinkRequestedEventSchema` (`event: "payment_link_requested"`, `purpose: "balance"`) to the CRM. The CRM sends the customer link through the staff payment-link routes: `POST /api/crm/quotes/[id]/payment-link/` and `POST /api/crm/sales-quotes/[id]/payment-link/`. Both require a staff session and call `sendQuotePaymentLinkToCustomer` or `sendSalesQuotePaymentLinkToCustomer`. The bot does not receive a URL to forward. `paymentLinkRequestedResponseSchema` is `{ accepted: true, sender: "crm", quote_id }`.
3. If the balance is still unpaid 24 hours after that request, Concierge posts `balanceUnpaid24hEventSchema` (`event_type: "balance_unpaid_24h"`, `hours_unpaid: 24`) to Staff Alerts. Mike and Jessica get that text. The payment link was the customer message. This staff text is the follow-up after the wait.

```mermaid
sequenceDiagram
  participant Concierge
  participant CFO
  participant CRM as CRM payment-link routes
  participant Customer
  participant Alerts as Staff Alerts
  participant Staff as Mike and Jessica
  Note over Concierge,Staff: Planned. Not produced on main.
  Concierge->>CFO: BALANCE_OPEN
  CFO->>CRM: payment_link_requested
  Note over CFO,CRM: CFO does not send the link and does not move money
  CRM->>Customer: Official payment-link email or text
  Note over Concierge: 24 hours later, balance still unpaid
  Concierge->>Alerts: balance_unpaid_24h
  Alerts->>Staff: Text both numbers
```

## Environment names

These are names the code reads. This page does not say which are set in production.

| Bot or route | Names |
| --- | --- |
| CRM Writer | `EMAIL_INTAKE_BOT_TOKEN` |
| Fetch | `FETCH_BOT_TOKEN` |
| Quote Builder | `QUOTER_SERVICE_TOKEN`, optional `QUOTER_SERVICE_ACTOR_EMAIL` |
| Staff Alerts | `STAFF_ALERT_BOT_TOKEN`, `TWILIO_805_ACCOUNT_SID`, `TWILIO_805_AUTH_TOKEN`, `TWILIO_805_MESSAGING_SERVICE_SID`, `TWILIO_805_FROM_PHONE`, `MIKE_805_SALES_SMS_NUMBER`, `JESSICA_805_SALES_SMS_NUMBER`, optional `TWILIO_805_STAFF_SMS_INBOUND_URL` |
| Staff-alert fallback, only when no `TWILIO_805_*` value is set | `VOICE_805_STAFF_SMS_ACCOUNT_SID`, `VOICE_805_STAFF_SMS_AUTH_TOKEN`, `VOICE_805_STAFF_SMS_MESSAGING_SERVICE_SID`, `VOICE_805_STAFF_SMS_FROM` |
| Customer reply email after a staff text | `RESEND_API_KEY`, `RESEND_FROM` or `BOOKING_EMAIL_FROM` |
| Concierge Manager | `CONCIERGE_MANAGER_WEBHOOK_URL`, `CONCIERGE_MANAGER_WEBHOOK_SECRET` |
| Crons and the concierge test route | `CRON_SECRET` |
| CFO Vault rows, not Vercel variables | `cfo_ledger_webhook_url`, `cfo_ledger_webhook_secret` |

Bot-side setting names for those same values are not in this repo. Database login passwords for `bot_crm_writer`, `bot_quote_builder`, and `bot_fetch_readonly` are not in this repo. The roles exist as `NOLOGIN`.

`crm_create_commission_payment_batch` is still executable by `PUBLIC`. None of these bots may call it. Locking that function is a separate migration and is not part of this contract.

## Contract names

`quoteBuildShippingSchema` reuses `parseQuoteBuildV1` for the shipping field.

`conciergeAppointmentRequestSchema`
`conciergeAppointmentResponseSchema`
`conciergeSpecialistRequestSchema`
`conciergeSpecialistResponseSchema`
`fetchRequestSchema`
`fetchResponseSchema`
`crmWriterRequestSchema`
`crmWriterOperationalResponseSchema`
`crmWriterPaymentResponseSchema`
`crmWriterPaymentVoidResponseSchema`
`crmWriterInvoiceResponseSchema`
`crmWriterResponseSchema`
`quoteBuilderDraftRequestSchema`
`quoteBuilderDraftResponseSchema`
`cfoLedgerRequestSchema`
`cfoLedgerResponseSchema`
`staffAlertRequestSchema`
`staffAlertResponseSchema`
`specialistEmptyEventSchema`
`balanceOpenEventSchema`
`paymentLinkRequestedEventSchema`
`paymentLinkRequestedResponseSchema`
`balanceUnpaid24hEventSchema`
