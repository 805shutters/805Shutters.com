# 805 concierge delivery and recovery

Scope: `805shutters/805Shutters.com`, Vercel project `805`, Supabase
`evuxqsaucmvgyuvjpqlo` only. No changes to any other business/project.

## Root cause and production evidence

The previous worker returned `skipped: unconfigured` **before claiming rows** if
either manager setting was absent. It warned once per warm process, returned HTTP
200, and wrote neither `last_error` nor integration health. That explains pending
rows with zero attempts and no error; it does not prove the cron was invoked.

Read-only inspection on 2026-11-29 confirmed both reported event IDs were pending,
with `attempts = 0`, null leases, and null `last_error`:

- `dad06088-428b-460e-abf0-82087794aad2`
- `4a065504-947a-4522-b39a-91294b1d86cd`

Production deployment `dpl_Gpk9qE5GjmfdsaNBU76YqpDYBhCP` was READY at commit
`bc7f3b250edaf141ea45d0b03baf89384fba359b`. Its `vercel.json` schedules
`GET /api/cron/concierge-appointments/` every two minutes (`*/2 * * * *`).
Available runtime logs did **not** establish a successful scheduled invocation;
the longer log query timed out. Do not equate a deployed schedule with a verified
execution. The new heartbeat below makes future runs observable. No production
rows, settings, or deployments were changed during this investigation.

## Worker behavior

- Missing URL/secret: log the missing variable names every run, annotate waiting
  rows without consuming delivery attempts, return 503, and record failed health.
- Health uses the existing `crm_activity_events` / integration-health path and
  processor `concierge-appointments` (visible in the existing CRM health panel).
  Each cron invocation records running then succeeded/failed and numeric counts.
- Claim one row just before delivery; stop starting work after 25 seconds within
  the 60-second function. Each HTTP request has a 10-second timeout. Existing
  `FOR UPDATE SKIP LOCKED` claims retain their 90-second lease.
- A service-only `crm_concierge_agents` registry leases each customer key across
  different events. Completion requires the current, unexpired outbox and customer
  leases. A stale worker cannot record success or overwrite a newer mapping.
- Reconcile with the manager before creating. Reuse an existing local or remote
  agent. A durable receipt is required; a bare 2xx is insufficient.
- Retry after 2, 4, 8, 16, 32, then 60 minutes, capped at eight attempts. A lost
  acknowledgement is reconciled on retry before another create request.
- No staff-alert/SMS producer is called. `STAFF_TEXT_ALERTS_ENABLED` remains the
  existing default-off gate; this change does not enable it or run text tests.

## Required manager contract (external deployment prerequisite)

The manager and its Calendar hourly fallback live outside this repository. Their
actual implementation and Kane/Mo Asim agent inventory could not be verified here.
The tests cover those existing-agent cases with simulated responses. **Do not
enable delivery until the manager implements and verifies this contract.** An old
POST-only endpoint now fails visibly and safely instead of risking duplicates.

`customer_key` uses the existing CRM customer-file normalization: lowercase the
name, replace non-ASCII-alphanumeric runs with spaces, trim, and prefix `805:`.
For example, `Mo Asim` becomes `805:mo asim`. The manager must reconcile its older
Calendar-created agents using customer identity, CRM job/event IDs, and supplied
Google Calendar event IDs. Ambiguous names/aliases must fail lookup for manual
reconciliation. The manager must not claim absence merely because an old agent
lacks the new key.

The configured HTTPS URL must accept a **read-only GET** with query parameters
`operation=lookup`, `customer_key`, `event_id`, optional `job_id`, and repeated
`calendar_event_id`. Authenticate using `Authorization: Bearer <configured secret>`.
The existing signature headers are also sent (HMAC of an empty body on GET).
Only return this response after checking the complete fallback inventory:

```json
{
  "customer_key": "805:example customer",
  "lookup_complete": true,
  "idempotency_supported": true,
  "agent_id": null
}
```

Return an existing agent's stable ID instead of null when matched. Unsupported,
incomplete, ambiguous, or failed lookups must not report successful absence.

POST uses the existing signed appointment body plus `customer_key` and
`calendar_event_ids`, `Idempotency-Key: <customer_key>`,
`X-Concierge-Operation: ensure-agent`, and `X-Concierge-Event-Id: <event_id>`.
The manager **and Calendar fallback** must atomically resolve/create using the
same customer uniqueness constraint and retain event deduplication. This is
required even after caller timeouts or expired leases: a local lease alone cannot
prevent an external server from completing a timed-out request. Return only after
durably associating the agent:

```json
{
  "accepted": true,
  "customer_key": "805:example customer",
  "event_id": "original-event-id",
  "agent_id": "stable-manager-agent-id"
}
```

Backfilled sold jobs without a calendar event use the job UUID as `event_id`,
`event_type: customer_backfill`, and empty appointment timestamps when unknown.
Backfilled appointments can also be `measure`, `install`, or `follow_up`.
The inventory also includes non-canceled `sales_805_appointments` scoped to the
805 account, including appointments that were never mirrored into the CRM calendar.
Signed/sold quote evidence counts even when the parent job status has not advanced;
archived/deleted quotes do not qualify a job by themselves.
The normal insert trigger still queues only non-canceled sales consultations.
The existing explicitly invoked `test: true` route is a test notification, not a
customer-creation path; the receiver must continue respecting that flag.

## Release and production verification

1. Review/apply the additive migration
   `supabase/migrations/20261129145902_concierge_delivery_reliability.sql` to the
   **805 project only**. It adds state/RPCs; it does not enqueue or send anything.
   Its CLI-generated timestamp precedes some existing future-dated migrations.
   If the CLI requires `--include-all`, inspect its dry-run list first and apply
   only this reviewed addition; do not reset or repair production migration history.
2. Upgrade and validate the external manager/fallback contract, including resolving
   Kane and Mo Asim to their existing agents.
3. Set these Vercel **Production** values, then deploy this change:
   - `CONCIERGE_MANAGER_WEBHOOK_URL`: the actual manager HTTPS endpoint.
   - `CONCIERGE_MANAGER_WEBHOOK_SECRET`: the shared secret accepted by that manager.
   - Verify existing `CRON_SECRET`, `NEXT_PUBLIC_SUPABASE_URL` (805), and
     `SUPABASE_SERVICE_ROLE_KEY`. No new staff/Fetch/Mercury token is required by
     this worker. Do not enable `STAFF_TEXT_ALERTS_ENABLED` for verification.
4. Confirm the cron is enabled in Vercel, wait for a scheduled run, and inspect
   `[concierge] drain completed` logs and the health query below. A manual invocation
   is not evidence the scheduler runs. Check `lastAttemptAt` advances every two
   minutes and both reported rows acquire attempts or a clear configuration error.
5. Verify the manager's returned agent IDs match its existing inventory. A sent
   row means a durable agent mapping was verified, not that anyone was texted.

Read-only health query (805 database only):

```sql
select created_at, action, metadata
from public.crm_activity_events
where metadata->>'processor' = 'concierge-appointments'
order by created_at desc
limit 20;

select event_id, status, attempts, last_error, next_attempt_at, sent_at
from public.crm_concierge_webhook_outbox
where event_id in ('dad06088-428b-460e-abf0-82087794aad2',
                   '4a065504-947a-4522-b39a-91294b1d86cd');
```

## One-time backfill

After applying the migration, use a protected, untracked env file containing the
805 Supabase URL/service key and the manager URL/secret. Do not put values in shell
arguments, paste them into chat, or commit the file. Run from the repository root:

```sh
node --env-file=/secure/805.env --import tsx scripts/backfill-concierge.ts
```

This defaults to **dry run**. It prints one candidate per normalized customer with
an appointment or sold job and no local agent mapping. It performs only database
reads and manager GET lookups, reports `existing`, `missing`, or `unverified`, and
writes nothing. Missing manager configuration still permits an inventory, with
unverified rows. Any unverified lookup blocks the entire apply phase before writes.

Review the list, then explicitly opt in:

```sh
node --env-file=/secure/805.env --import tsx scripts/backfill-concierge.ts --apply
```

Apply registers verified existing fallback agents and enqueues confirmed missing
customers. Deterministic event IDs and unique customer mappings make reruns safe.
Already-pending events stay queued; terminal rows can be requeued for reconciliation.
The script never POSTs to the manager or sends SMS, but **the running cron may
deliver queued work immediately after apply**. Do not apply until the receiver is
ready. The script rejects any Supabase origin other than the 805 project.

## Validation

Worker/route tests cover missing settings, health failures without SMS, fallback
agent reuse, receipt validation, lost acknowledgements, backoff, and deadline
handling. PGlite executes both outbox migrations and tests lease fencing, customer
uniqueness, retry eligibility, service-only privileges, and repeatable backfill.
Planner tests verify default dry-run makes no writes and unverified lookup blocks
apply. Use `npm run typecheck`, `npm test -- --maxWorkers=2`, and `npm run build`.
