# Customer Payments in Payment Hub

Customer Payments shares the Customer Info / Payments queue and exact quote/job linkage. The default list shows sold, unarchived orders with money outstanding. All customers also allows review of paid, archived, and unsold records; payment links are disabled for those without an eligible linked sale. Payment History retains the existing transactions, ledger corrections, reconciliation, requests, and payout views.

Staff can request the remaining deposit, remaining balance, entire amount owed, or an exact amount from $0.01 through the total outstanding. The panel shows the recipient, chosen channel, amount and actual message copy before the explicit send action. Full/custom requests retain the existing balance payment classification; the shared ledger still allocates received money against the deposit first. Creating a link does not record a receipt.

## Payment safety review

- Existing CRM authentication, exact quote/job checks, contact preferences, server ledger checks, and Square integration remain authoritative.
- Received payments and transferred credits reduce the amount available to request. The server rejects changed full amounts, malformed currency, and custom amounts above the current outstanding amount before provider calls.
- One durable request key freezes customer, amount and channel for an attempted send. Rechecking the same attempt cannot silently resend or switch providers. Acceptance and delivery remain distinct.
- No migration, credential, pricing, refund, ledger allocation, or webhook changes are required.
- Local browser fixtures use synthetic customers and mocked providers. Production verification reviews the interface and amount choices without sending customer messages.

Validation includes amount and API tests, existing mobile and payment-history regression tests, duplicate/uncertain-send browser coverage, and layouts at 1440, 1024 and 390 pixels, plus repository typecheck, full tests and production build.

## Payment-link workspace and resends

The customer list now sits beside a dedicated request composer, with an outstanding-payment overview, email/text contact cards, message preview, and recent link activity. On phones, selecting a customer brings the composer above the list. Missing contact details, unlinked sales, and paid orders have explicit states.

An accepted send no longer locks every customer action. `Resend link` opens a fresh review and refreshes balances; it preserves the last accepted amount and channel when still valid. The final send creates a new delivery request key. Unconfirmed attempts retain their original key through `Check send status`, so checking cannot silently submit a second message. The existing Stripe service reuses an eligible open checkout and revalidates payment state before delivery.

The authenticated customer endpoint accepts `includeActivity=true` to return the latest 500 send audit records. The composer shows up to eight matching records; absence from this recent window does not establish that a link was never sent. Recipients are masked on read; checkout URLs, provider IDs, and staff identities are excluded. Activity-read failures are shown explicitly and pause new sends until a refresh succeeds.

Additional payment safety review: POST authorization, contact opt-outs, server amount validation, checkout reconciliation, ledger allocation, and provider delivery idempotency are unchanged. The change only enables a deliberate new delivery after an accepted attempt and adds a bounded authenticated read of an existing audit table. No database migration or production customer sends are needed to validate it.

The default left panel is Outstanding payment links, sorted by the first accepted send (oldest first). Each customer shows link amount, first-send date, elapsed days, and latest send. Selecting their name opens the composer on the right; All customers remains available for new requests. Successful sends refresh both the ledger and outstanding list.

Outstanding entries are derived from the configured Stripe account/mode's recorded checkout status and accepted delivery records, not from an unpaid customer balance alone. Paid, processing, review, creating, and never-sent requests are excluded. Only the latest checkout per exact quote/job is eligible, so an older request cannot reappear after its replacement is paid. Expired links are labeled. The age uses the first accepted delivery of the unpaid request, including expired checkouts replaced for the same amount and purpose; resends do not reset it. A paid request or changed amount/purpose ends that age chain. The read is bounded to 1,000 recent checkouts, with an explicit coverage note if that limit is reached; provider state is rechecked by the existing send service. No provider operations or database writes occur when loading this list.
