# Stripe payment staff texts

Each verified live CRM Stripe allocation transactionally creates one `crm_stripe_alerts` row, unique by account and PaymentIntent. Unpaid/test checkouts do not generate a receipt alert.

A live Stripe allocation still inserts one `crm_stripe_alerts` row. The text is sent in that same webhook turn, for that PaymentIntent only. The old two-minute cron is not the sender. `GET /api/cron/stripe-payment-alerts/` stays authenticated and does not scan the queue, so rows already sitting at `queued` are not texted. A database wake on a new alert row calls `POST /api/webhooks/owner-payment-alert` when Vault is configured. That wake also does not read older rows.

Hand-entered cash and check receipts queue `crm_manual_payment_alerts` and use the same owner text. Stripe, Square, Mercury, and imported receipts are skipped, so those payments are not texted twice. Square owner texts stay on the Square webhook: `syncSquareFinance` sends them after a production payment event.

Production requires `STRIPE_OWNER_ALERTS_ENABLED=true`, `STRIPE_PAYMENT_ALERT_TO=+18052985555`, live Stripe configuration, and the existing Twilio credentials. Any other recipient is refused. No card details, customer SMS, or attachments are sent.

Each text names the customer, the quote ref, the amount, the method, and the balance left. A missing name, ref, or balance is the words `Not recorded`.

The sender claims that one alert before calling Twilio. Accepted or delivered rows are never selected again. An ambiguous provider result stays held. The signed Twilio callback records accepted versus delivered separately.

Go live on the 805 project `evuxqsaucmvgyuvjpqlo` only:

1. Merge and deploy this change. Do not reset the five `crm_stripe_alerts` rows that are already `queued`.
2. Apply `supabase/migrations/20261130145948_owner_payment_alerts.sql`.
3. Keep `STRIPE_OWNER_ALERTS_ENABLED=true` and `STRIPE_PAYMENT_ALERT_TO=+18052985555`.
4. For receipts that are not sent by the Stripe webhook or the CRM receipt screen, set Vercel `OWNER_PAYMENT_ALERT_WEBHOOK_SECRET` and the Vault rows `owner_payment_alert_url` (`https://www.805shutters.com/api/webhooks/owner-payment-alert`) and `owner_payment_alert_secret` to that same secret.

One owner smoke text, after that deploy. It does not charge a card, insert a payment, or contact a customer. It sends once to `+18052985555`.

```bash
curl -sS -X POST "https://www.805shutters.com/api/crm/owner-payment-alert-test" \
  -H "Authorization: Bearer $CRON_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"confirm":"SEND_ONE_OWNER_TEST","idempotencyKey":"mike-owner-alert-smoke-1"}'
```

A successful body is `{ "sent": true, "to": "+18052985555", "status": "accepted" }`. The same key returns `already_sent` and does not text again. `disabled` means `STRIPE_OWNER_ALERTS_ENABLED` is not `true`. `invalid_recipient` means `STRIPE_PAYMENT_ALERT_TO` is not `+18052985555`.

Rollback: set `STRIPE_OWNER_ALERTS_ENABLED=false` and redeploy. Preserve queue evidence and payment ledger rows.
