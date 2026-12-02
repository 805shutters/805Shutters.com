# Mercury owner alert SMS

This sender can text the owner. The Mercury webhook does not call it. A check deposit is stored as a bank credit, and CRM Writer records or voids the payment. `MERCURY_OWNER_ALERTS_TWILIO_805_ENABLED` is unchanged.

## Flag

`MERCURY_OWNER_ALERTS_TWILIO_805_ENABLED`

The flag is off unless the value is exactly `true`. Off keeps today's `sendSms({ ownerAlert: true })` call to `MIKE_805_SALES_SMS_NUMBER`, including its no-op when that sender is not configured.

## 805 Twilio, flag on

The sender reads only these existing names:

| Name | Rule |
|---|---|
| `TWILIO_805_ACCOUNT_SID` | `^AC[0-9a-f]{32}$` |
| `TWILIO_805_AUTH_TOKEN` | Required. Never logged. |
| `TWILIO_805_MESSAGING_SERVICE_SID` | Must start with `MG60d4` |
| `TWILIO_805_FROM_PHONE` | E.164. Must not be the shared owner-alert sender. |
| `MIKE_805_SALES_SMS_NUMBER` | The only destination. Must be a configured owner or staff number. |

`JESSICA_805_SALES_SMS_NUMBER` is a staff number on the allowlist. It is not an extra recipient. A phone in the deposit, the customer name, or the message body is never the destination.

The sender does not read `MTS_*`, `VOICE_805_STAFF_SMS_*`, or the unprefixed `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_PHONE`, and `TWILIO_MESSAGING_SERVICE_SID` variables. It does not fall back to them when 805 config is missing.

Missing or invalid 805 config logs a fixed error with no secret and does not call Twilio. The webhook does not call this sender, so that config does not change the webhook status. A 5xx or dropped request from this sender is treated as uncertain and is not retried.
