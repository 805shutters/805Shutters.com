# Appointment text notifications

Manual calendar appointments use `MIKE_805_APPOINTMENT_SMS_NUMBER` and
`JESSICA_805_APPOINTMENT_SMS_NUMBER`. Jessica assignments notify both staff;
Mike assignments notify Mike. Omitted appointment settings retain the legacy
sales-number behavior. An explicit empty or invalid appointment setting does
not fall back to the sales number. Do not change the shared sales settings to
enable appointment alerts: they also control escalation and other workflows.

The November 29, 2026 incident was caused by the shared sales numbers being
paused to stop escalation texts. The manual appointment saved and its customer
confirmation was accepted, but the staff alert was skipped before submission.
Dedicated appointment settings isolate those controls. Invalid recipients are
now individually recorded, and the save feedback identifies staff who were
not sent a text. Phone numbers are normalized before deduplication.

The existing authenticated booking cron also reads Twilio delivery receipts for
manual calendar confirmations created within seven days. It uses only the
message SID already recorded in `crm_activity_events.metadata.customerConfirmation`.
It never sends or retries a message. `sent: true` retains its original meaning
(provider accepted the submission); `delivered: true` is set only for a provider
status of `delivered` or `read`. A delivery receipt is not proof that a person
read a standard SMS.

Receipts add `providerStatus`, `deliveryFinal`, `deliveryErrorCode`,
`deliveryCheckedAt`, and a sanitized `deliveryLookupError`. A failed lookup does
not change the prior provider status. The worker checks up to five messages per
run, throttles pending lookups to five minutes, and preserves concurrent changes
with a comparison against the original activity metadata. Terminal receipts stop
polling. It does not modify the appointment, customer, or calendar sync.

Existing customer confirmations must be checked before considering any resend.
The Concierge Manager webhook is a separate integration; enabling appointment
SMS does not configure or release its pending queue.
