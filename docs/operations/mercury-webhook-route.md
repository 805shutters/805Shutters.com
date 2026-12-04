# Mercury webhook

Target: `https://www.805shutters.com/api/webhooks/mercury` (no trailing slash).

The route authenticates Mercury and stores the event. It does not create or update `crm_quote_bookkeeping_payments`. CRM Writer records a check through `POST /api/crm/email-intake/` with `type: PAYMENT` and `processor: check`, and corrects one with `type: PAYMENT_VOID`.

## Authentication

- Header: `Mercury-Signature`.
- Unsigned or bad signature: 401, before JSON parsing, database access, logging, or a wake.
- `MERCURY_WEBHOOK_SECRET` missing: 503. No replacement secret is invented here.
- Accepted signatures are raw-body hex HMAC-SHA256, or Mercury's `t=<unix>,v1=<hex>` form with a five-minute timestamp check. Comparison is constant-time.
- Malformed authenticated JSON, or a transaction event with no id: 400.
- `webhook.verification` and any other non-transaction event: 200 `{ received: true, ignored: true }`. No database write and no wake.
- Logs are event type and transaction id only. The body, headers, signature, secret, and customer fields are not logged.

## Durable write

A `transaction.created` or `transaction.updated` event is stored in `crm_mercury_events`. A positive amount is also merged into `crm_bank_credits` (one row per Mercury transaction id). A replay of the same event id is 200 `{ duplicate: true }` and does not wake again.

A posted or failed `checkDeposit` never inserts or updates `crm_quote_bookkeeping_payments`. The route does not call `insertReceivedPayment` or the owner/staff SMS sender. `STAFF_TEXT_ALERTS_ENABLED` and `MERCURY_OWNER_ALERTS_TWILIO_805_ENABLED` are not read here.

A database failure is 503 so Mercury can retry. The event lease is released.

## Banker wake

After the event and bank credit are saved, the route may POST a wake. The wake is optional. No URL is hardcoded.

| Name | Rule |
|---|---|
| `MERCURY_BANKER_WAKE_URL` | Absolute http(s) URL. Unset skips the wake. The webhook still returns 200. |
| `MERCURY_BANKER_WAKE_SECRET` | HMAC key for the wake only. Unset skips the wake. Not Mercury's webhook secret. |

The wake runs only for `transaction.created` and `transaction.updated`.

- A `checkDeposit` wakes when `status` is `sent`, `cleared`, `failed`, or `reversed`.
- Any other positive credit wakes when `status` is `sent` or `cleared`. Stripe, Square, and card credits are labeled from the Mercury counterparty, bank description, memo, and card kind. Everything else is `otherCredit`.
- Pending events are stored and not woken. Negative amounts and other debits are not woken.

Headers:

- `Authorization: Bearer <MERCURY_BANKER_WAKE_SECRET>`
- `X-805-Banker-Signature: t=<unix seconds>,v1=<hex>`

The hex is HMAC-SHA256 of `timestamp + "." + raw JSON body`, using `MERCURY_BANKER_WAKE_SECRET`. That secret is not `MERCURY_WEBHOOK_SECRET`.

Body:

```json
{
  "eventType": "transaction.updated",
  "transactionId": "mercury transaction id",
  "status": "sent",
  "amount": 1250.5,
  "accountLast4": "9012",
  "checkNumber": "1008",
  "counterpartyName": "Jane Doe",
  "kind": "checkDeposit",
  "context": "MERCURY BANK EVENT | transaction.updated | mercury transaction id | sent | $1250.50 | acct ••9012 | check #1008 | Jane Doe"
}
```

`kind` is `checkDeposit`, `stripePayout`, `squarePayout`, `cardPayout`, or `otherCredit`. `accountLast4` is the last four digits of an account number found on the transaction, or null. The full account number, account id, signature, and secrets are not in the body. `checkNumber` and `counterpartyName` are null when Mercury did not send them. `context` omits an account, check, or counterparty part when that value is missing.

A non-2xx wake is a failure. The webhook logs `Mercury banker wake failed.` and still returns 200. Each wake also logs one `{ bankerWake, status }` info line (`ok`, `failed`, or `skipped`) with the HTTP status. The log does not include the URL, secret, signature, or body.

`POST /api/webhooks/mercury/test-wake/` (trailing slash) posts one fixed test wake. It requires `Authorization: Bearer <MERCURY_BANKER_TEST_TOKEN>`. An unset test token, or an unset wake URL or secret, returns 503 `{ skipped: "unconfigured" }`. A missing or wrong token returns 401. The test route writes no `crm_mercury_events`, `crm_bank_credits`, or payment rows and sends no texts.

## Check payment and void

CRM Writer, not this route, writes the payment row.

`PAYMENT` with `processor: check` inserts one row: `payment_type` `check`, `payment_label` `Check deposit`, `Check balance`, or `Check partial payment` from `purpose` (`deposit`, `balance`, or `partial`), `external_source` `mercury`, `external_id` the Mercury transaction id. `progress` and `full` are rejected. The same `external_id` does not insert a second row. `check_number` is stored in `notes`. `stripe_account_id` is not required. A partial check is not capped or split.

`PAYMENT_VOID` requires the payment id and a reason. It sets `amount` to 0, sets the label to the original label plus ` VOIDED` (or `VOIDED`), and appends a note with who, why, and when. The row is not deleted. `crm_receipt_payment_progress` recalculates `depositComplete`, `depositPaid`, `job.deposit_paid`, and the balance from the zero amount.
