# 805 Shutters bot architecture

Status: **proposed v1 contract scaffold**, not a deployed bot system. The executable
contracts are in [`src/lib/bots/contracts.ts`](../../src/lib/bots/contracts.ts).
This change adds schemas, routing rules and a pure balance-timer decision function;
it does not add consumers, schedules, grants, migrations, secret values or customer
sends. Existing HTTP payloads are not replaced by these messages.

## Boundaries

- Only `805shutters/805Shutters.com` and 805 CRM Supabase project
  `evuxqsaucmvgyuvjpqlo`. No MTS code, accounts, databases or messaging credentials.
- Pipeline: **quote → sold → deposit → ordered → shipped → installed → balance paid**.
  `balance_paid` is the wire spelling of balance paid. `deposit` means the required
  deposit has been verified as received, not merely requested.
- One customer-job Concierge; one responsibility per bot. A Concierge routes and
  watches; it does not price, write, reconcile a ledger or send a text itself.
- Quote Builder alone writes quote records. CRM Writer alone writes job records.
  Fetch alone reads CRM data for bots. All other bots, including both writers and
  financial specialists, obtain current state and read-backs through Fetch.
- No bot sends a quote to a customer. No bot charges, transfers, refunds, disburses,
  or otherwise moves money. Recording a verified receipt is not moving money.
- CFO requests a link from the CRM's official payment-link system; it never calls
  payment-provider SDKs or a customer-message tool directly. Existing CRM approval,
  identity, exact-amount and delivery controls must remain in force.
- Staff Alerts is the only texting bot. Recipients are fixed server-side to Mike
  and Jessica; messages carry no arbitrary destination. Use only the complete
  `TWILIO_805_*` set listed below. No unprefixed Twilio or legacy voice fallback in
  the proposed bot adapter. Quiet hours remain 8 PM–7 AM America/Los_Angeles.

## Message identity, validation and delivery

Every message has `version: 1`, `company: "805_shutters"`, `message_id`,
`correlation_id`, `causation_id`, `idempotency_key`, `occurred_at`, `sender`,
`recipient`, `job: { job_number, side_mark }`, `type` and a typed `payload`.
Every object is strict: unknown properties and operations are rejected, not silently
discarded. Amounts use safe nonnegative integer **USD cents**; open balances must
be positive. ISO timestamps include a timezone. IDs are opaque identifiers, not
credentials. Never put tokens, card data or provider credentials on the bus.

Use the CRM's full canonical 805 number, including legacy suffixes, and exact stored
side mark. The number validator reuses `crm/quote-id.ts`; it never guesses a number
from a customer name. Side marks may be overridden, so do not synthesize one or
require that it contains the number. If either key is missing, or they resolve to
different/multiple jobs, quarantine for staff review. Unnumbered jobs need an
approved pre-quote identity contract before joining this bus; do not silently drop
them from operational monitoring. CRM UUID resolution belongs to Fetch.

Write-request routes also constrain operations: Email Intake proposes order/cost/
shipping facts; the installer proposes install marks; CFO proposes payment/link
records and the deposit/balance-paid transitions; the official CRM may propose a
sold transition. Staff may request reviewed job operations. The Concierge routes
source evidence but has no write-request permission. Source producers still need
transport authorization and evidence checks, not just one of these actor labels.

Consumers must authenticate the transport and bind the actual caller to `sender`;
schema parsing alone is not authorization. Validate both the outer message and
the operation's evidence, current job ownership, stage and permissions. A valid
payload cannot authorize a forged ledger event or a write. `replyMatches` verifies
reply type, reversed actors, causation, correlation and **both** job keys, and
requires Fetch to return exactly the requested field groups. Errors and missing
records are explicit results; never substitute an empty object or cached guess.

Use one correlation ID per workflow; causation points at the triggering message
(a root event uses its source event ID). Persist a scoped idempotency key and payload
hash before effects; the same key with different data is a conflict. Retries reuse
the key. Persist action outcomes and leases so concurrent timers cannot duplicate
writes, links or alerts. Dedupe financial actions by source ledger/request identity,
not by timestamp. Read-back failure is `read_back_failed`, never `recorded`.
Writers reconcile an uncertain result through Fetch before retrying an effect.

## Bots

### 1. Concierge

| Property | Contract |
| --- | --- |
| Job | Watch exactly one job's stage and route questions to its responsible specialist. |
| Trigger | Validated stage handoff, a question, an approved stage deadline, or the installed-balance timers. |
| Inputs | Job key; `stage_handoff`; Fetch results; specialist replies; durable timer/action state. |
| Outputs | `fetch_request`, `specialist_question`, `balance_open`, and `staff_alert` (`specialist_empty`, `stage_gap`, `balance_unpaid`). |
| Tools / permissions | Fetch and message dispatch only; no database, quote write, SMS, payment-provider or customer-send tool. |
| Failure mode | On specialist empty/error/timeout, persist one `specialist_empty` for that question and failed specialist. On missing/ambiguous CRM identity or unavailable Fetch, stop decisions and surface an operational failure; never infer a balance or stage. |

### 2. 805 Fetch

| Property | Contract |
| --- | --- |
| Job | Resolve and return CRM records for every bot, read-only. |
| Trigger | `fetch_request` with job number, side mark and requested field groups. |
| Inputs | `fields`: any nonempty unique selection of `job`, `stage`, `quote`, `payments`. |
| Outputs | `fetch_result`: `found` with exactly those typed groups and a read timestamp; `not_found`; or `error`. A missing quote on an existing job is `quote: null`. |
| Tools / permissions | Narrow read-only CRM query surface; no SQL supplied by callers, arbitrary tables, writes or customer contact fields. |
| Failure mode | Missing job → `not_found`; ambiguous/mismatched identity → conflict; failed query → unavailable. Never report a query failure as not found or an empty record as success. |

The normalized `job` group can include typed order/cost/shipment records, an
installation mark and recorded official-link references; `payments` can include
verified receipts. Those facts allow Writer to compare expected values during
read-back. Optional omitted facts mean unavailable/not requested, not an empty
list or proof of absence. A Writer must fail read-back if the required fact is absent.

### 3. CRM Writer

| Property | Contract |
| --- | --- |
| Job | Record validated job facts and return verified record IDs. |
| Trigger | `write_request` with evidence and an idempotency key. |
| Inputs | Order, cost, shipping, install, externally confirmed payment, adjacent stage transition, or official payment-link record reference. |
| Outputs | `write_result: recorded` only after Fetch verifies the written record and expected fields; then `stage_handoff` for a committed stage transition. Otherwise a typed error. |
| Tools / permissions | Approved job-write operations and Fetch read-back; no quote authoring, raw provider calls, quote sends or money movement. |
| Failure mode | Invalid evidence, stale stage or conflicting identity → reject before write. A failed read-back leaves the outcome unresolved and prevents downstream handoff until reconciled. Never replay a payment blindly. |

### 4. Quote Builder

| Property | Contract |
| --- | --- |
| Job | Turn priced lines supplied by quoters into a draft quote. |
| Trigger | `quote_draft_request` from an authenticated quoter. |
| Inputs | Job key and nonempty priced lines: line ID, description, quantity, USD unit price and pricing-source reference. |
| Outputs | `quote_draft_result: draft` with draft quote ID, or a typed error. Answers quote questions within this responsibility using Fetch. |
| Tools / permissions | Scoped quote-write operations and Fetch. No repricing by guess, job mutation, customer send or payment tool. |
| Failure mode | Missing/invalid pricing, duplicate/conflicting line identity, stale inputs or uncertain write → fail and reconcile, never fabricate a line or return a sent quote. |

### 5. CFO / 805 Financial

| Property | Contract |
| --- | --- |
| Job | Reconcile the deposit and balance stages against the CRM ledger. |
| Trigger | Verified `ledger_event`, `balance_open` (human label **BALANCE OPEN**), or a financial specialist question. |
| Inputs | Ledger identity, job key, amount due from Fetch and event provenance; never a model-estimated amount. |
| Outputs | `payment_link_request` to the official CRM system; `write_request` to record the resulting link or verified payment/stage; `financial_mismatch` to Staff Alerts for Mike and Jessica. |
| Tools / permissions | Fetch, validated CRM link request and CRM Writer dispatch only. No provider credentials, direct database changes or fund movement. |
| Failure mode | Identity, amount, currency, duplicate or freshness mismatch → flag Mike (with Jessica copied), stop link work and require reconciliation. A paid balance suppresses link creation. Uncertain link creation is looked up before any retry. |

### 6. Staff Alerts

| Property | Contract |
| --- | --- |
| Job | Deliver staff-only alert texts on the dedicated 805 line. |
| Trigger | A validated `staff_alert` event. |
| Inputs | `specialist_empty`, `balance_unpaid`, approved `stage_gap`, or `financial_mismatch`, always with the job key. |
| Outputs | `staff_delivery` with separate Mike/Jessica outcomes: held, accepted, delivered, failed, unknown or deduped. Provider acceptance is not delivery. |
| Tools / permissions | Dedicated 805 SMS adapter; fixed server-side recipients; persistent alert queue and delivery receipts. No customer recipient or payment/quote tool. |
| Failure mode | Quiet hours → hold until 7 AM PT. Invalid/incomplete dedicated configuration → fail closed. Partial or uncertain send → reconcile each recipient without duplicating the successful send. No fallback account/channel. |

## A. Concierge → specialist

| Current stage | Responsible specialist | Typical question |
| --- | --- | --- |
| quote | Quote Builder | Is the priced draft ready? |
| sold | CFO | What deposit is still required? |
| deposit | CFO | Is the deposit reconciled and the job cleared for ordering? |
| ordered | CRM Writer | Has the manufacturer order/cost been recorded? |
| shipped | CRM Writer | What shipping or installation fact is recorded? |
| installed | CFO | Is the remaining balance open? |
| balance paid | CFO | Does the ledger reconcile to zero due? |

The stage table is `STAGE_SPECIALIST`. Questions outside that specialist's job need
an explicit future routing extension, not permission expansion. The Concierge
supplies the question, stage and deadline; the specialist reads through Fetch and
returns an evidence-backed `answered` result or explicit `empty` / `error`.
The dispatcher synthesizes a `timeout` result at the stored deadline if no valid
reply arrived. Blank answers are invalid and take the empty path. Late replies
cannot cause a second alert or reopen a completed question.

All three failure paths emit **`event_type: specialist_empty`** with envelope job
number/side mark and payload stage, question, specialist, question ID and reason.
The alert is to **both Mike and Jessica**. Dedupe by job + question ID + specialist,
so one timeout and a late error do not send twice. Sanitize the question before SMS:
no prices, phone numbers or card details; keep full restricted context in CRM audit
data and include a CRM link if the safe summary needs truncation. The typed event
defines semantics; a separate adapter must supply the legacy staff-alert wire fields.

```mermaid
sequenceDiagram
    participant C as Job Concierge
    participant S as Stage specialist
    participant F as 805 Fetch
    participant A as Staff Alerts
    participant M as Mike and Jessica
    C->>S: specialist_question (job key, stage, question, deadline)
    S->>F: fetch_request (job key, fields)
    F-->>S: found / not_found / error
    alt Evidence-backed answer
        S-->>C: specialist_result answered
    else Empty, error, or deadline elapsed
        C->>A: specialist_empty (job, stage, question, specialist, reason)
        Note over A: Dedupe; hold during 8 PM–7 AM PT
        A->>M: Dedicated 805 staff text
        A-->>C: staff_delivery (one status per recipient)
    end
```

## B. Installed job with unpaid balance: exactly two actions

1. CRM Writer records a verified installation and emits the installed handoff after
   read-back. Persist this installation cycle's timestamp and workflow identity.
2. At **installed +24 elapsed hours**, Concierge requests fresh stage and payments
   from Fetch. If zero due, stop. If still installed with positive due, persist and
   send exactly one **BALANCE OPEN** to CFO with CRM amount due and ledger reference.
3. CFO fetches again to verify identity, amount and currency. If it still agrees,
   request one balance link through the official CRM system. Any customer delivery
   remains governed by that system's approval flow; this scaffold sends nothing.
   CFO sends its returned link-record reference to CRM Writer, which records the
   reference and performs Fetch read-back. A link is never evidence of payment.
4. At **BALANCE OPEN +another 24 elapsed hours**, Concierge checks fresh payments.
   If still unpaid and installed, emit one `balance_unpaid` to Staff Alerts. Persist
   that action even if delivery is held by quiet hours. If paid, stop. **No other
   balance nudges, repeat links, daily reminders or automatic collection attempts.**

Use elapsed time, not calendar dates, through DST. If the first check ran late, the
second waits a full 24 hours after that actual BALANCE OPEN. `nextBalanceAction`
tests these rules but is pure; the runtime must atomically claim the action and
persist state/outbox together. Never advance the timer on a failed/unknown Fetch
read. A payment arriving between check and link execution must be rechecked by CRM
and suppress the link. Reinstall/reopen events must not reset the workflow without
an explicit staff decision. Generic `stage_gap` excludes installed and balance paid
so it cannot create extra unpaid-balance reminders.

```mermaid
sequenceDiagram
    participant W as CRM Writer
    participant C as Job Concierge
    participant F as 805 Fetch
    participant CFO as CFO
    participant CRM as Official CRM payment-link system
    participant A as Staff Alerts
    W->>C: installed handoff after read-back
    Note over C: Wait 24 hours
    C->>F: Read stage and payments
    F-->>C: Current amount due
    alt Positive balance and still installed
        C->>CFO: BALANCE OPEN once
        CFO->>F: Recheck ledger and amount
        CFO->>CRM: payment_link_request
        CRM-->>CFO: created record reference / error
        CFO->>W: Record official link reference
        W->>F: Read back recorded reference
        Note over C: Wait another 24 hours from BALANCE OPEN
        C->>F: Recheck payments
        alt Still unpaid
            C->>A: balance_unpaid once for Mike and Jessica
        end
    end
```

## C. Stage handoffs and gaps

| Handoff | Who fires / evidence | Who records | Who acts after read-back |
| --- | --- | --- | --- |
| quote → sold | Staff's accepted sale in the official CRM; no bot sends or signs a quote | CRM Writer records the job-stage fact; quote changes remain Quote Builder's responsibility | Concierge routes deposit reconciliation to CFO |
| sold → deposit | Verified ledger receipt; CFO reconciles required deposit through Fetch | CRM Writer records the receipt and deposit stage, deduped by ledger source | Concierge routes the verified order evidence when available; it never places an order |
| deposit → ordered | Email Intake or staff provides manufacturer order confirmation | CRM Writer records order reference, time and confirmed cost evidence | Concierge watches ordered stage |
| ordered → shipped | Email Intake or staff provides shipping evidence | CRM Writer records shipping fact and stage | Concierge watches shipped stage |
| shipped → installed | Installer or staff verifies completed installation | CRM Writer records install mark/time and stage | Concierge starts the single balance workflow |
| installed → balance paid | Verified final receipt; CFO reconciles zero due through Fetch | CRM Writer records the receipt and balance-paid stage | Concierge closes timers and stops nudges |

Emit `stage_handoff` only after the stage write has been read back. All transitions
are adjacent and compare against the existing stage; skipped/backward transitions
require explicit staff reconciliation, not an invented transition. Normal sale and
signing events are not staff-alert events.

A gap is a job whose stage age reaches its **approved** limit without the required
handoff evidence. Stage limits for quote, sold, deposit, ordered and shipped are
not supplied by this request: leave them unset/disabled, never invent defaults.
Once approved, `stage_gap` requires stage entry time, check time and positive limit.
Deduplicate per stage-entry cycle and policy; retries are not additional nudges.
The older unmerged escalation proposal in PR #134 is separate: its 24-hour quote
and manufacturer-order checks must not be mistaken for all pipeline stage SLAs.

## Contract inventory

| Message type | Sender → recipient | Required meaning |
| --- | --- | --- |
| `specialist_question` / `specialist_result` | Concierge ↔ mapped specialist | Stage question/deadline; evidenced answer or empty/error/timeout |
| `fetch_request` / `fetch_result` | Bot ↔ Fetch | Job key + field groups; typed record/not found/error |
| `write_request` / `write_result` | Authorized producer ↔ CRM Writer | Bounded job operation with evidence; verified record ID/error |
| `quote_draft_request` / `quote_draft_result` | Quoter ↔ Quote Builder | Priced lines; draft ID/error only |
| `ledger_event` | Trusted CRM adapter → CFO | Normalized sold/deposit/balance/adjustment with ledger reference |
| `balance_open` | Concierge → CFO | Installed timestamp, 24-hour check, positive CRM amount due |
| `payment_link_request` / `payment_link_result` | CFO ↔ official CRM system | Exact quote/ledger/expected amount; official link-record ID/error |
| `stage_handoff` | CRM Writer → Concierge | Adjacent recorded transition and evidence |
| `staff_alert` / `staff_delivery` | Concierge or CFO ↔ Staff Alerts | Fixed-recipient typed event; independent Mike/Jessica status |

External actors (`crm`, `staff`, `quoter`, `email_intake`, `installer`) identify
authenticated event sources, not new bots with broad CRM permissions. Record
schemas are normalized field groups, not raw database rows. An adapter is required
to map each source and verify each evidence reference.

## Existing surfaces and integration work still required

This assessment is based on repository `main` at `119673ce`, not a live credential
or registration audit. This PR does not change any surface listed here.

| Existing source | What is present | What must be integrated before launch |
| --- | --- | --- |
| `src/lib/crm/bot-single-writers.ts`, `/api/crm/fetch/` | Scoped Fetch reads using UUID filters | Resolve number + side mark; typed stage/ledger balances; read-back of write/link records. Current allowlist cannot satisfy the full contract. |
| `src/lib/crm/email-intake.ts`, `email-intake/` | Writer intake for orders, costs, shipping and financial records | Map typed requests, install/stage/link records, idempotent read-back. Existing implementation also updates quote bookkeeping columns: reconcile that ownership with Quote Builder before enforcing the proposed strict boundary. |
| `src/lib/crm/quoter-service-auth.ts` | Quote Builder token and allowed front-door routes | A draft-only bus adapter; transport identity and deny customer sends explicitly. |
| `supabase/migrations/20261128120000_cfo_ledger_webhook_triggers.sql` | CFO ledger webhook events | Validate signature, normalize existing event payloads and use Fetch for current balances; do not mistake bus `ledger_event` for SQL's wire format. |
| `/api/crm/quotes/[id]/card-payment-link/`, `docs/mobile-payment-links.md` | Official staff-authenticated payment-link flow with customer delivery effects | A narrowly authorized CFO request adapter/approval step; existing bot token is not entitled to call it. Never bypass confirmation or use this route as a harmless preview. |
| `src/lib/crm/staff-alert.ts`, `/api/crm/staff-alert/` | Fixed staff recipients, generic event handling and quiet-hour queue | Map `specialist_empty` and other bus payloads to required legacy fields; safe SMS rendering, per-recipient reconciliation and strict `TWILIO_805_*` configuration. The existing route accepts generic event names but does not consume this bus envelope. |
| `supabase/migrations/20261129140000_bot_single_writer_roles.sql` | Narrow bot role scaffolding | Review grants and pending function hardening before login; this PR creates no login or grants. |

### Verified configuration names only

These names exist in the cited repo implementations; **no new environment names
are proposed**. Listing a name does not assert it is configured in Production.

| Component | Existing names |
| --- | --- |
| Fetch | `FETCH_BOT_TOKEN` |
| CRM Writer | `EMAIL_INTAKE_BOT_TOKEN` |
| Quote Builder | `QUOTER_SERVICE_TOKEN` |
| Staff alert authentication | `STAFF_ALERT_BOT_TOKEN` |
| Dedicated 805 SMS (all required) | `TWILIO_805_ACCOUNT_SID`, `TWILIO_805_AUTH_TOKEN`, `TWILIO_805_MESSAGING_SERVICE_SID`, `TWILIO_805_FROM_PHONE` |
| Fixed staff recipients | `MIKE_805_SALES_SMS_NUMBER`, `JESSICA_805_SALES_SMS_NUMBER` |
| Existing cron authentication | `CRON_SECRET` |
| CFO Supabase Vault entries (not environment variables) | `cfo_ledger_webhook_url`, `cfo_ledger_webhook_secret` |

The existing staff sender has a dedicated voice-account fallback; the proposed bot
adapter must reject missing `TWILIO_805_*` instead of using that fallback. Other
bots' own vault setting names, dispatcher URLs, timeout settings and new scheduler
names are unconfirmed and intentionally absent. Store secrets only in the appropriate
Vercel production environment or actual bot vault; never in these contracts.

## Open decisions for Mike

1. Approve each non-balance stage's time limit and the specialist response timeout.
2. Confirm the job number/side-mark policy for jobs with no draft or missing side mark;
   retain an explicit staff exception queue until there is a supported identity.
3. Confirm how CFO's one payment-link request enters the official CRM approval flow
   and who authorizes any customer delivery. No extra nudges are allowed.
4. Confirm deployment identities/endpoints for the external bots and resolve ownership
   of existing quote-stored job facts before enabling consumers. Do not guess their
   vault variable names or grant broad service access as a workaround.
