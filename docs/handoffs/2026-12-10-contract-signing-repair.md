# Customer contract signing and card checkout

## Goal
Diagnose the reported Mac signing/payment failure and release a verified repair. Work is isolated from the dirty canonical checkout.

## Findings
- Production initially matched origin/main `4946076c`. Both reported customer's active contracts were unsigned, current native deliveries, with matching displayed and database-computed totals. Customer records are not copied into this handoff.
- Recent signatures exist in production, including native deliveries. No general signing outage was established.
- The inspected link's recent request logs showed page loads but no acceptance POST. A safe unsigned checkout request reproduced HTTP 409: the interface offered card payment although the server requires a saved signature first.
- Existing synthetic signing tests passed in Chromium and WebKit before changes. The customer's exact browser/version and original signing symptom remain unconfirmed.

## Implementation and safety review
- Unsigned card action now directs focus and scrolling to the signature form without creating a checkout request. It explains the prerequisite explicitly.
- Instructions explain that the entered full name is the typed signature and that the agreement checkbox and Sign & approve button complete signing.
- Successful signature confirmation brings the card button into view and focuses it. No automatic checkout, consent, signature, or payment submission.
- Checkout requests suppress duplicate submissions, time out after 30 seconds, show accessible visible errors, and allow retry. Server authorization, consent/total checks, prices, payment amounts, destinations, and money movement are unchanged.
- React review: hooks unconditional, focus changes after rendering, transient in-flight guard in a ref, error live region, no dependency or bundle additions.

## Plan and verification
- [x] Inspect production deployment, contract records, request logs, calculation, and controls.
- [x] Reproduce unsigned checkout rejection without signing or charging a customer.
- [x] Implement focused guidance, handoff, and checkout recovery.
- [x] 42 local browser checks passed in Chromium/WebKit at phone, tablet, and short desktop sizes, including typed/drawn signing, consent, subset totals, dropped responses, payment ordering, network errors, timeout, and duplicate suppression. Acceptance/checkout responses are mocked; these are not real transactions.
- [x] Lockfile dependency install, typecheck, production build, and 42 browser checks passed. Updated rendering expectations pass 31/31. The release command must finish the full regression suite before pushing. Initial shared dependencies lacked tsx; replaced them with the exact lockfile install. An earlier full-suite run was stopped after correcting three obsolete text expectations; it is not counted as passing.
- [x] Inspected local short-desktop and mobile controls; unsigned card action focuses the signature section.
- [ ] Review scoped diff, commit/push, deploy project 805, verify production domain and customer record preservation.
- [ ] Customer retry is needed to confirm the original device-specific symptom is resolved; do not claim it was reproduced.

## Owner correction: preserve the original experience
- Mike rejected the changed signing guidance and payment-button behavior and requested the same experience as before. This supersedes the earlier guidance changes.
- Restored the original signing text, original Pay deposit with card label, original card action, and original focus/scroll behavior. The signature form is byte-for-byte identical to the pre-repair source.
- Retained only checkout duplicate-request protection, timeout recovery, robust invalid-response handling, and accessible error announcement. Server signing prerequisites, consent, totals, and payment destinations are unchanged.
- Adjusted synthetic browser checks to verify the original controls and server prerequisite, plus signed checkout, retry, timeout, and typed/drawn signatures. All 42 Chromium/WebKit browser checks and 31 rendering tests passed. Full release validation and publication pending.
