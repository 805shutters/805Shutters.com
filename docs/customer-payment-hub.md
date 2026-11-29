# Customer Payments in Payment Hub

Customer Payments shares the Customer Info / Payments queue and exact quote/job linkage. The default list shows every sold contract with a verified positive ledger balance, including archived and closed work. Each row displays the same current stage as Job Status. All customers also allows review of paid and unsold records; payment links are disabled for those without an eligible linked sale. Payment History retains the existing transactions, ledger corrections, reconciliation, requests, and payout views.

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

The default left panel is Outstanding payments. Membership and amounts use the canonical Customer Info / Payments ledger, independent of whether any link was sent, its checkout status, delivery history availability, or history limits. Each contract stays separate even when a customer has several jobs. Sold archived/closed and unlinked balances remain visible, while existing payment-send eligibility restrictions still apply. Fully paid and unsold records are excluded. Unknown balances are explicitly flagged and excluded from totals rather than treated as paid.

Rows show the current canonical Job Status stage, outstanding amount, sale date, and elapsed time since sale, sorted oldest sale first. This is not a guessed due date. Missing sale dates are labeled and sorted last. Optional first/last link-send history is shown separately; resends never reset the sale age. History absence says “No recent link send recorded.” The latest 1,000 checkout records and 500 send audits affect annotations only, never financial-list coverage.

Additional safety review for ledger-driven membership: no changes to balances, allocation, provider calls, POST validation, authorization, or send eligibility. Archived debt is visible but still requires restoration before sending. Read-only production reconciliation verified 805-0413 ($560) and 805-0258 ($1,140), including received payments and transferred credits; neither had a recorded Stripe request. Regression coverage includes these two separate contracts, no send history, history errors, archived debt, unknown balances, partial payments, and a deposit link smaller than the total balance.
