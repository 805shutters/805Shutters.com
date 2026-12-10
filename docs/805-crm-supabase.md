# 805 CRM Supabase setup

The 805 CRM is built for a dedicated 805 Shutters Supabase project. Do not link it to the MTS Supabase project.

## Required environment

Create `.env.local` with the dedicated 805 project values:

```bash
NEXT_PUBLIC_SUPABASE_URL=https://<805-project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<805-anon-key>
SUPABASE_SERVICE_ROLE_KEY=<805-service-role-key>
# Quoter bot bearer secret. Compared as a SHA-256 digest. Empty fails closed.
# Set the real value in Vercel or the Grok vault. Do not commit a live token.
QUOTER_SERVICE_TOKEN=
BOOKING_ALERT_WEBHOOK_URL=<optional-alert-webhook>
BOOKING_EMAIL_FROM="805 Shutters <805@805shutters.com>"
BOOKING_EMAIL_REPLY_TO=805@805shutters.com
BOOKING_STAFF_EMAIL=805@805shutters.com
CRM_APPOINTMENT_ALERT_SMS_NUMBERS=<optional-comma-separated-admin-numbers>
JESSICA_805_SALES_SMS_NUMBER=<optional-jessica-recipient-override>
MIKE_805_SALES_SMS_NUMBER=<optional-michael-recipient-override>
CRM_SOLD_QUOTE_SMS_NUMBERS=<optional-comma-separated-shop-alert-numbers>
CRM_BOOKKEEPING_NOTE_SMS_NUMBERS=805-806-9344
TWILIO_ACCOUNT_SID=<twilio-account-sid>
TWILIO_AUTH_TOKEN=<twilio-auth-token>
TWILIO_FROM_PHONE=<twilio-from-number>
TWILIO_MESSAGING_SERVICE_SID=<optional-twilio-messaging-service>
RESEND_API_KEY=<resend-api-key>
GOOGLE_CALENDAR_ID=805@805shutters.com
GOOGLE_CALENDAR_TIME_ZONE=America/Los_Angeles
GOOGLE_CALENDAR_CLIENT_ID=<google-oauth-client-id>
GOOGLE_CALENDAR_CLIENT_SECRET=<google-oauth-client-secret>
GOOGLE_CALENDAR_REFRESH_TOKEN=<805-calendar-refresh-token>
INSTALLATION_INVOICE_MAILBOX=805shutters@gmail.com
INSTALLATION_INVOICE_GMAIL_QUERY='to:805shutters@gmail.com newer_than:30d ("MTS Installations" OR "Service Report" OR "work reported complete" OR "COD collected" OR invoice OR "amount due" OR "balance due" OR "invoice total")'
INSTALLATION_INVOICE_GMAIL_MAX_RESULTS=50
INSTALLATION_INVOICE_CRON_SECRET=<optional-cron-secret>
MTS_COMPLETED_REPORT_CRON_SECRET=<optional-dedicated-secret; falls back to installation invoice or shared cron secret>
ORDER_COGS_MAILBOX=805shutters@gmail.com
ORDER_COGS_GMAIL_QUERY='to:805shutters@gmail.com newer_than:30d (order OR receipt OR confirmation OR invoice OR "order total" OR "grand total")'
ORDER_COGS_GMAIL_MAX_RESULTS=50
ORDER_COGS_CRON_SECRET=<optional-cron-secret>
GMAIL_805_CLIENT_ID=<google-oauth-client-id-with-gmail-readonly-scope>
GMAIL_805_CLIENT_SECRET=<google-oauth-client-secret>
GMAIL_805_REFRESH_TOKEN=<805-gmail-readonly-refresh-token>
GMAIL_ACCESS_TOKEN_BROKER_URL=<optional-authorized-token-broker>
GMAIL_ACCESS_TOKEN_BROKER_SECRET=<optional-token-broker-secret>
COMMERCIAL_BID_GMAIL_ACCOUNT=805shutters@gmail.com
COMMERCIAL_BID_MAILBOX=805@805shutters.com
COMMERCIAL_BID_GMAIL_QUERY='to:805@805shutters.com newer_than:30d (from:planhubprojects.com OR from:planetbids.com OR from:publicpurchase.com OR from:caleprocure.ca.gov OR from:dgs.ca.gov OR from:eunasolutions.com)'
COMMERCIAL_BID_GMAIL_MAX_RESULTS=50
COMMERCIAL_BID_CRON_SECRET=<optional-cron-secret>
```

## Database

After linking the dedicated project:

```bash
npx supabase link --project-ref <805-project-ref>
npx supabase db push
```

This applies:

- `leads` and `lead_events` for website lead capture.
- `crm_profiles` for Google-authenticated CRM users.
- `crm_jobs` for the sales job organizer.
- `crm_quotes` and `crm_quote_items` for quote/bookkeeping work.
- `crm_quote_bookkeeping_entries` for the transferred bookkeeping spreadsheet rows.
- `crm_quote_bookkeeping_payments` for deposits, balance payments, and payment method tracking.
- `crm_quote_bookkeeping_credits` for credits moved between jobs.
- `crm_order_cogs_emails` for Gmail order-total extraction, matching, and review state.
- `crm_commission_payments` for Mike/Jessica commission payment history.
- `crm_accountability_tasks` for durable job-management follow-up work.
- `crm_calendar_events` for sales calendar appointments.
- Public self-booking reads `crm_calendar_events` for unavailable slots and writes booked appointments through the server API.
- `crm_activity_events` for backend audit records when jobs, quotes, bookkeeping rows, and calendar events are created or updated.

## Backend readiness

The CRM backend runs through Next.js API routes under `/api/crm/*`. Browser code only sends the Supabase Google access token; the server verifies that token, checks the allow-list, and then uses the dedicated service-role key for database writes.

CRM access is intentionally limited in code to exactly these three users:

- `805shutters@gmail.com`
- `jessica@805shutters.com`
- `khill31@msn.com`

The Quoter bot is not one of those users and does not get a `crm_profiles` row.
It presents `QUOTER_SERVICE_TOKEN` and can call only the
`/api/crm/quote-front-door/*` routes. The server hashes the environment value
and the bearer token before comparing them. A missing or blank value fails
closed. Put the secret in the Vercel project environment or the Grok vault, not
in the repo. That same secret is the 805 Quote Builder token. Before a write, the bot reads
`GET /api/crm/quote-front-door/customers` once to check the token, retries that
read once on 401 or 403, and stops without writing if the check still fails.

Three database roles split later direct connections. They are created `NOLOGIN`
with no password in the repo. `bot_crm_writer` may insert and update job tables,
and may select, insert, or update the email-intake tables behind
`POST /api/crm/email-intake/` (intake events, bookkeeping entries and payments,
vendor order drafts, order-cost emails, installation-invoice emails, and activity
events). `bot_quote_builder` may insert and update quote, line, and item tables,
and may execute `create_quote_v2_draft`, `mutate_quote_v2_structure`,
`set_sales_quote_line_price`, and the front-door field reads. `bot_fetch_readonly`
may select the job and quote tables. None of the roles is granted `LOGIN` in the
repo. Mike enables `LOGIN` and sets each password out of band.
`set_sales_quote_line_price` has no `auth.role()` check, so a direct
`bot_quote_builder` login could price any unlocked draft line. Do not approve
that login until that is accepted. The migrations do not revoke `service_role`
or `postgres` from tables. HTTP callers still use bearer tokens,
not these roles: `EMAIL_INTAKE_BOT_TOKEN` may `POST /api/crm/email-intake/` only,
`QUOTER_SERVICE_TOKEN` stays on the quote front door, and `FETCH_BOT_TOKEN` may
`GET /api/crm/fetch/` only.

Staff alerts are `POST /api/crm/staff-alert/` with `Authorization: Bearer <STAFF_ALERT_BOT_TOKEN>`.
The route texts `MIKE_805_SALES_SMS_NUMBER` and `JESSICA_805_SALES_SMS_NUMBER` from the
`TWILIO_805_*` account. Required JSON is `customer`, `job_number`, `from_bot`, `event_type`,
and `missing`. Event types with a sale, sold, signed, signing, signature, or accepted token
are rejected with 422. An empty specialist result uses `specialist_empty`, `specialist empty`,
or `specialist no result`. That alert may also include `specialist` (for example Quoter, Fetch,
or CFO), `summary` or `request`, an optional `reason`, and one customer or quote reference.
It uses the same staff recipients and the 805 alert line. It does not text or email the customer.
Quiet hours still hold the text until 7:00 AM Pacific. The same customer, job, missing list,
and event type dedupe for 24 hours.

Use this local readiness check after adding environment values and migrations:

In production the detailed report needs a staff session or `Authorization: Bearer <CRON_SECRET>`.
Without one the route returns only `{ "ok": true }`.

```bash
curl http://127.0.0.1:3000/api/crm/health/
```

The backend is ready when the response has:

- `authConfigured: true`
- `databaseConfigured: true`
- `googleProviderEnabled: true`
- `migrationsReady: true`
- `ready: true`

If `databaseConfigured` is false, `SUPABASE_SERVICE_ROLE_KEY` is missing or empty. Google login can start, but CRM data loading and booking writes will not work until the service-role key is present.

If `googleProviderEnabled` is false, the CRM login button will route back to `/crm?crmAuthError=google-provider-disabled` instead of sending the user to Supabase's raw validation error.

The 805 bookkeeping ledger mirrors the MTS CRM spreadsheet fields:

- customer / quote
- sold date
- total
- deposit due
- deposit paid
- balance paid
- paid total
- credit in / credit out
- payment type
- COGS
- open balance
- Ken cut (with per-row override)
- job expenses
- net profit (Projected until final)
- sales owner
- installation invoice
- manufacturer, order reference, order link, and document link
- notes and status

## Dashboard summary boxes

The CRM header summary is sales and operations only:

- Open Jobs
- Sold Jobs
- Quoted Pipeline
- Sold Pipeline
- Open Balance
- Need To Order
- Missing COGS
- Awaiting Product
- Measure Needed

The header intentionally does not show Ready Install, Customer Files, Payoff Left, Mike Owed, Jessica Owed, or Ken Due Now. Customer Files remains a normal CRM tab. Ken payoff details live in `Ken / Payoff`. Mike/Jessica payment tracking lives in `Commissions`.

`Need To Order` is status-based: sold/approved rows count until they move to `ordered`, even when an order number or manufacturer reference is already present.

`Measure Needed` is job metadata-driven. A Jessica-owned job is flagged automatically when it becomes sold, and the manual `Measure Needed` button can flag any sold job. Flagging the job writes `meta.measure_needed.status = "needed"` on the 805 job and, when `MTS_SUPABASE_URL` plus `MTS_SUPABASE_SERVICE_ROLE_KEY` are configured, creates or reuses a `technical_measure` job card in the MTS CRM for the 805 account. The `Measured` button changes the 805 metadata status to `"measured"` and removes the job from the bucket.

## Profit rules

Implemented in `src/lib/crm/bookkeeping.ts` and covered by `npm test`:

- Net profit = sale total - COGS - Ken cut - installation invoice - job
  expenses (`crm_job_expenses` rows added via `POST /api/crm/expenses`).
- Ken cut is 10% of the sale total. Jobs sold on or after 2026-06-10 that are
  assigned to Jessica are exempt. Rows sold before that date keep the
  historical 10% so imported sheet math never changes. `ken_cut_override` pins
  an explicit amount (use 0 to waive) when the default rule is wrong.
- Mike/Jessica commission is computed in the Commissions tab only after a row
  is closed/paid in full.
- Mike sale: Mike receives 100% of remaining profit after COGS, Ken, install
  invoice, and job expenses.
- Jessica sale: current remaining profit splits 50% Jessica / 50% Mike as soon
  as the salesperson is Jessica. The install invoice is only netted first when a
  matched invoice exists.
- `crm_commission_payments` is the source of truth for payment history. The old
  `jessica_commission_paid_at` checkbox column is historical compatibility data
  and is not the payment ledger.
- Sold rows without a salesperson surface an "Assign salesperson" task in the
  accountability queue and a "Missing sales owner" count in totals.

## Ken / Payoff and Commissions

`Ken / Payoff` owns payoff settings, Ken payment history, payoff remaining,
completed-job accruals, and the Ken-due-now view.

`Commissions` owns Mike/Jessica commission tracking. It shows monthly rollups
for Mike earned/paid/running balance and Jessica earned/paid/running balance,
then individual payment history rows with recipient, paid date, period month,
amount, note, and created-by metadata.

## Installation email puller

MTS installation invoices and completed service reports should be sent to `805shutters@gmail.com`. The CRM can
pull that mailbox from the Bookkeeping tab. The route handler at
`/api/cron/installation-invoices` remains in place.

The hourly Vercel cron for `/api/cron/installation-invoices/` (`7 * * * *`) is retired. 805 Financial owns installation-invoice intake through the 805 CRM Writer.

The puller:

- searches the configured Gmail query for install invoices and completed service reports;
- downloads PDF attachments from the Gmail message and extracts their text;
- extracts the customer full name from invoice text such as
  `Customer Name: ...`, and extracts the final invoice amount from the email
  body or invoice text;
- matches the customer name against sold bookkeeping rows and active sold
  quotes;
- treats `Service Report` + `COMPLETE` emails as completion signals: the linked
  quote/job is marked `installed`, `next_action` becomes `Collect payment`, and
  the row moves into the Balance Due bucket when an unpaid balance remains;
- writes the invoice amount into `installation_invoice_amount`, stores the
  Gmail URL, marks the install invoice as matched, and lets the existing profit
  rules recompute commissions;
- records every processed message in `crm_installation_invoice_emails`;
- leaves ambiguous names, missing amounts, job-only matches, and conflicting
  existing invoice amounts in `needs_review`.

Use this Gmail OAuth scope for `GMAIL_805_REFRESH_TOKEN`:

```text
https://www.googleapis.com/auth/gmail.modify
```

The MTS report filing job runs independently every ten minutes through
`.github/workflows/mts-completed-report-filing.yml`. It accepts only mail from
`noreply@mtsinstallationsandrepairs.com` to `805shutters@gmail.com` that passes
one complete type-specific contract:

- completed reports require the approved completion subject, a positive
  completion signal, and a completed-service-report PDF;
- scheduled notices require the exact `Customer - Scheduled` subject plus
  structured scheduled status, reason, customer, `####-####` job number, and
  schedule fields; the verified scheduled format has no attachment;
- incomplete reports require the exact `Customer - Incomplete Report` subject,
  standalone incomplete status, `Job incomplete`, structured customer and
  `####-####` job number fields, a positive `Incomplete Work (N)` count, and an
  incomplete-service-report PDF.

Malformed, conflicting, and ambiguous messages remain in the inbox.

Qualified messages are first labeled `805/MTS Completed Reports`,
`805/MTS Scheduled Reports`, or `805/MTS Incomplete Reports` according to the
verified type. The job verifies that label before removing `INBOX`, then
verifies that the label remains and `INBOX` is absent. A failed label operation
never archives. A failed archive leaves a labeled inbox message for the next
run to retry. The first run uses the same inbox query, so it safely files the
existing matching backlog as well as later arrivals.

The LinkedIn profile filing job runs separately every ten minutes through
`.github/workflows/linkedin-profile-filing.yml`. It considers only exact mail
from `messages-noreply@linkedin.com` to `805shutters@gmail.com` that contains
the LinkedIn `email_pymk_02` template marker, a `/comm/in/` profile link, and
the explicit People You May Know subscription footer. This excludes LinkedIn
updates, general notifications, message alerts, and non-LinkedIn mail.

Recognized profile recommendations remain in the inbox when the whole word
`shutters` appears case-insensitively in the subject or recommendation content.
LinkedIn's standard account footer is excluded from that scan because it
identifies every email recipient as `Owner at 805 Shutters`. Other recognized
profile recommendations are labeled `805/LinkedIn Profiles Archived`, the
label is verified, `INBOX` is removed, and the final state is verified.
Unreadable, malformed, and unrecognized messages fail safe and remain visible.

Until `GMAIL_805_CLIENT_ID`, `GMAIL_805_CLIENT_SECRET`,
`GMAIL_805_REFRESH_TOKEN`, and `SUPABASE_SERVICE_ROLE_KEY` are populated
locally/Vercel-side, the puller can be deployed but cannot read the 805 mailbox
or write production matches.

## Order COGS email puller

Product order emails should arrive in the configured 805 Gmail mailbox. The CRM
can pull order COGS from the Bookkeeping tab or through the Vercel cron route at
`/api/cron/order-cogs`.

The automatic order scan runs **every ten minutes**. Vercel is
its only automatic scheduler. Independent Square and peer-payment checks retain
their 8 AM and 8 PM America/Los_Angeles schedule. The GitHub workflow is
manual recovery only. An authorized POST or staff Find COGS can run on demand.

The run:

- searches recent manufacturer mail, including archived/previously labeled mail,
  follows Gmail pagination, and retries persisted unresolved emails even after
  they age out of the recent search;
- extracts the vendor order number, full invoice total and customer identity from
  the email/attachments, treating their content only as source data;
- requires a confident total, exact customer identity, one active sale and one
  unambiguous product group (ONYX targets shutters); mixed or conflicting
  allocations remain in Order COGS review with a reason;
- saves source evidence before using the same `saveProductOrderCost` workflow as
  Job status. The cost and product Ordered check use stable invoice request IDs,
  existing invoice receipts and compare-and-set writes to avoid duplicate costs;
- reloads the Job status data and verifies both the product cost and Ordered
  check before setting `productCompletionVerified` and marking the email applied;
- resumes a partial save without adding its invoice twice. Existing manual
  invoices or changed invoice amounts require reconciliation instead of replacement;
- leaves mail in place and sends no external messages from this product workflow;
- records processing/audit failures and deferred work as failed integration runs,
  rather than reporting false success. A bounded run leaves unfinished work for
  the next run; untried and oldest pending attempts are processed first.

Legacy aggregate auto-apply remains disabled in production callers. Square and
peer-payment processors retain their own behavior inside this combined run;
Square also has its independent payment reconciliation schedule.

## Commercial bid opportunity puller

The Commercial Leads & Estimates workspace uses the authorized
`805shutters@gmail.com` Gmail API account to monitor bid mail delivered to the
805 business address, `805@805shutters.com`, from PlanHub, PlanetBids, Public
Purchase, Cal eProcure, and Euna Supplier Network. It is available through the
authenticated `/api/crm/commercial/bid-opportunities` route and the hourly
`/api/cron/commercial-bid-opportunities` schedule.

The puller requires both a bid signal and explicit window-covering scope. It
ignores portal marketing, trials, training, passwords, OTPs, registration and
account notices, generic project digests without visible trade scope, and all
Dodge outreach. Qualified projects enter the commercial ledger as
`review_needed` with portal, project, location, deadline, scope keywords,
solicitation reference, and original Gmail URL. It creates an `estimate_review`
activity only when enough concrete project data is present. It never assigns
pricing or submits a bid, and deduplicates by portal/project and Gmail message.

## Importing the MTS CRM data

All numbers from the MTS CRM (mtsinstallationsandrepairs.lovable.app) migrate
into this backend with `scripts/import_mts_bookkeeping_to_805.mjs`. It needs
`.env.local` with `MTS_SUPABASE_URL`, `MTS_SUPABASE_SERVICE_ROLE_KEY`,
`NEXT_PUBLIC_SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`.

```bash
node scripts/import_mts_bookkeeping_to_805.mjs --dry-run   # row counts only
node scripts/import_mts_bookkeeping_to_805.mjs             # import + verify report
node scripts/import_mts_bookkeeping_to_805.mjs --verify    # compare without writing
```

The import is idempotent (rows carry `external_source`/`external_id` keys, so
re-runs update instead of duplicating). After importing - and any time the
sites look out of sync - run `--verify`: it totals both databases with the
same ledger rules as the CRM and prints a metric-by-metric MTS vs 805 table
(Total Sales, Open Balance, COGS, Installation, Ken, Total Profit, Net
Profit, rows missing COGS) with deltas, so a mismatch points at exactly what
is missing.

## Customer file transfer

Every bookkeeping customer is represented in the CRM as a customer file. The customer file view combines:

- customer contact details
- jobs and quote status
- bookkeeping row history
- products by room/window when quote line items exist
- manufacturer/order details
- contract links from quote share tokens
- uploaded manufacturer or installation document links when present
- notes and open balances

Before importing live MTS data, apply all migrations to the dedicated 805 project. Then add these values to `.env.local`:

```bash
MTS_SUPABASE_URL=<mts-project-url>
MTS_SUPABASE_SERVICE_ROLE_KEY=<mts-service-role-key>
MTS_805_ACCOUNT_ID=72ccf12a-11c0-4261-8ad0-31af8ad0bbfb
CONTRACT_PUBLIC_QUOTE_BASE_URL=https://www.805shutters.com/quote
```

Run a count-only dry run first:

```bash
node scripts/import_mts_bookkeeping_to_805.mjs --dry-run
```

Then run the import:

```bash
node scripts/import_mts_bookkeeping_to_805.mjs
```

The import is keyed by the original MTS ids, so it can be rerun without duplicating imported jobs, quotes, bookkeeping rows, products, or contracts.
Contract links are written to the new 805 quote route when a share token exists. To repoint already-imported contract rows without rereading MTS, run:

```bash
node scripts/import_mts_bookkeeping_to_805.mjs --repair-contract-urls
```

To create CRM job cards for already-imported bookkeeping rows that are missing a linked `crm_jobs` row, run:

```bash
node scripts/import_mts_bookkeeping_to_805.mjs --repair-entry-jobs
```

## Google login

In the dedicated Supabase project, enable Google under Authentication providers. The current 805 project URL is:

```text
https://evuxqsaucmvgyuvjpqlo.supabase.co
```

In Google Cloud, create an OAuth client for the Supabase callback URL:

```text
https://evuxqsaucmvgyuvjpqlo.supabase.co/auth/v1/callback
```

Then paste that Google client ID and client secret into Supabase Auth > Providers > Google and enable the provider.

Add these redirect URLs:

```text
https://www.805shutters.com/crm
http://127.0.0.1:3000/crm
http://localhost:3000/crm
```

Set the Supabase Auth Site URL to:

```text
https://www.805shutters.com
```

After enabling Google, confirm the hosted provider is active:

```bash
curl http://127.0.0.1:3000/api/crm/health/
```

The response should show `googleProviderEnabled: true`.

The public site only exposes the CRM login block at the bottom of the homepage. The CRM itself lives at `/crm` and requires an allowed Google account.

## Google Calendar sync

When `GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` are set, new website self-bookings and CRM-created calendar appointments are also created in Google Calendar. Authentication uses a Google Workspace **service account with domain-wide delegation** (no per-user refresh tokens): the service account impersonates each target calendar's owner via the JWT `sub` claim and creates the event directly on that calendar.

Target calendars come from `GOOGLE_CALENDAR_SYNC_TARGETS` (comma-separated), falling back to `GOOGLE_CALENDAR_ID`:

```text
GOOGLE_CALENDAR_SYNC_TARGETS=805@805shutters.com,jessica@805shutters.com
```

Workspace admin setup (one time):

1. Google Cloud Console — enable the **Google Calendar API** in the 805 project.
2. Create a service account (e.g. `805-calendar-sync`) and enable **domain-wide delegation**.
3. Workspace Admin console → Security → Access and data control → API Controls → Domain-wide Delegation → add the service account's Client ID with the scopes `https://www.googleapis.com/auth/calendar` and `https://www.googleapis.com/auth/calendar.events`.
4. Service account → Keys → Add key (JSON). Copy `client_email` and `private_key` into `GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`.

The CRM stores the created Google event ids and HTML links in `crm_calendar_events.meta` as `googleCalendarEventIds` and `googleCalendarHtmlLinks` (maps keyed by calendar id). Google Calendar sync is intentionally non-blocking: if Google credentials are missing or the Calendar API rejects a request, the website booking and CRM event still save in Supabase and the per-calendar sync outcome is recorded in the booking response, the booking webhook alert, and CRM activity metadata. Confirm the credential is wired with `/api/crm/health` → `googleCalendarSyncConfigured: true`.

## Public self-booking

The homepage button opens a date/time picker. Customers choose date and time first, then provide:

- name
- phone
- address
- number of windows
- optional email, product interest, and notes

When the dedicated service-role key is present, `/api/booking` creates:

- a booked `leads` row
- a scheduled `crm_jobs` row
- a scheduled `crm_calendar_events` row

After the CRM calendar event is saved, `/api/booking` attempts customer SMS confirmation when Twilio is configured, customer email confirmation when an email is supplied and Resend is configured, a staff email to `805@805shutters.com`, admin staff texts through `CRM_APPOINTMENT_ALERT_SMS_NUMBERS`, an assigned-salesperson text through `JESSICA_805_SALES_SMS_NUMBER` or `MIKE_805_SALES_SMS_NUMBER`, and the optional booking webhook alert. Notification failures are logged but do not cancel a successfully saved booking.

Unavailable dates and times are greyed out based on existing CRM calendar events. Sundays and past dates are not bookable by default.

## Customer payment progress

Every recorded receipt contributes to the configured deposit first, then the
remaining balance, regardless of its original purpose label or tender. Original
payment records, provider IDs, amounts, dates and fees remain intact. The same
allocation drives bookkeeping, customer files, green payment checks, and public
payment-link amounts. A partial receipt labeled Balance never closes a job.

Migration `20260919210000_consistent_customer_payment_progress.sql` synchronizes
payment progress in the same database transaction as receipt/credit insertion,
correction, transfer, or removal. It marks a fully covered sold quote paid and its
parent job closed only after every sold ledger under that parent is settled;
pending alternatives do not count as sold ledgers. Returned checks, negative
corrections, credit transfers and increased contract amounts reopen a closure
created by this workflow. Receipt/provider deduplication remains enforced.

`payment_progress` metadata and activity events preserve the settlement evidence
and previous status. Closure dates are observed at reconciliation, not backdated.
Payment closure never writes product/installation completion or erases next actions.
Job status has a Closed filter and customer files show Closed / Paid in full;
Completed continues to require fulfillment evidence. Unmatched provider payments
must be linked to the exact customer ledger before they can affect that file.
