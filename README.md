# 805 Shutters website rebuild workspace

This repo is a working area for rebuilding and improving 805shutters.com search
visibility, conversion tracking, and paid social readiness.

This checkout is the source for the new Next.js App Router site deployed on
Vercel. Use `https://805-one.vercel.app` to verify the new site. The old
`https://www.805shutters.com/` WordPress site may still exist separately, but it
is not the deployment target for normal code changes in this repo.

## Rebuild workflow

```bash
npm install
npm run dev
npm run typecheck
npm run build
npm run deploy:vercel
npm run migration:inventory
npm run supabase:start
npm run supabase:reset
```

- `src/app/` - Next.js App Router pages, API routes, sitemap, and robots.
- `src/components/` - shared site layout, service cards, tracking scripts, and
  consultation form UI.
- `src/lib/site-data.ts` - route/content map for the rebuilt site.
- `supabase/` - local Supabase config and lead-capture database migration.
- `migration/` - generated current URL inventory and redirect draft queue.
- `docs/vercel-rebuild-prep.md` - launch prep, env vars, and DNS cutover gates.
- `docs/account-bootstrap.md` - account setup for the standalone 805 GitHub,
  Supabase, and Vercel ownership.
- `docs/supabase-lead-capture.md` - lead-capture schema and API route notes.

Production deploys for this repo go to the Vercel project `805`. The stable
verification URL is `https://805-one.vercel.app`.

## Quoter service

The Quoter is a server-to-server caller. It does not sign in through Supabase.
Staff CRM sessions stay on `requireCrmUser`, which refuses this bearer. On the
five front-door routes the draft is attributed to the active `crm_profiles`
row named by `QUOTER_SERVICE_ACTOR_EMAIL`, defaulting to `jessica@805shutters.com`.
The bot sends `Authorization: Bearer <token>`. The server reads
`QUOTER_SERVICE_TOKEN`, hashes that value and the presented token, and compares
the digests with a timing-safe compare. If the variable is missing or blank,
the check fails closed and the bearer is not a Quoter token.

The token is accepted only on these routes:

- `GET /api/crm/quote-front-door/customers`
- `POST /api/crm/quote-front-door/next-field`
- `POST /api/crm/quote-front-door/validate`
- `POST /api/crm/quote-front-door/read-back`
- `POST /api/crm/quote-front-door/draft`
- `POST /api/crm/quote-front-door/batch-next-field`
- `POST /api/crm/quote-front-door/batch-validate`

The draft write calls `create_quote_v2_draft` for that staff actor and stores
the read-back on `sales_quotes.front_door_readback`. The quote stays a draft.
Button saves call `mutate_quote_v2_structure` on that draft for the same actor.

### quote-build-v1 shipping

The same draft body may include optional `lines` and `shipping`. This is the
`quote-build-v1` contract. Omit `shipping` and the draft is unchanged. When
`shipping` is present it is one row, not a rate table:

```json
{
  "schema": "quote-build-v1",
  "lines": [
    { "productType": "Shutters", "manufacturer": "Onyx", "merchandise": "400.00" },
    { "productType": "Shutters", "manufacturer": "Onyx", "merchandise": "250.00" }
  ],
  "shipping": { "amount": "20.00", "manufacturer": "Onyx", "basis": "per_line", "lineCount": 2 }
}
```

The Quote Builder computes `amount`. The CRM checks that it is zero or more,
at most $2000.00, and that `lineCount` matches `lines` when lines are sent.
It writes one `Shipping` line for that amount and includes it in the quote
total. A later line edit prices that same row again so the total still
includes it. Shade quotes do not use this row. Their only shipping charge
remains the automatic $14 per shade unit, plus $25 installation per shade
unit. A shipping row on a shade quote is rejected and nothing is saved.
The bot cannot send a quote, a payment link, an email, or a text, and it
cannot write `quote_category_field_sequence` or `quote_sequence_field_alias`.

### Client contract

Before any write, make one read call to check the token. Use
`GET /api/crm/quote-front-door/customers` with no search params. That call does
not create a customer and does not save a draft. If the read returns 401 or
403, retry that same read once. If it fails again, stop and report the status.
Do not send the write. The helper is `runQuoterFrontDoorCall` in
`src/lib/crm/quoter-service-client.ts`. A later write that returns 401 or 403
is retried once and then stopped the same way.

### Where the secret goes

Do not put the token in the repo, in a migration, or in a client bundle. Set
`QUOTER_SERVICE_TOKEN` in the Vercel project environment for the `805`
deployment, or in the Grok vault. This repository does not create a live secret.
Leave the value blank in `.env.example`.

## Sales quote contract PDF

Internal bots can fetch the customer contract for a sales quote, including a
draft, without a CRM sign-in.

```
GET /api/crm/sales-quotes/{id}/pdf/
x-805-bot-token: <CRM_BOT_PDF_TOKEN>
```

Use the trailing slash. This site redirects an unsashed path, and a redirect
can drop the header. `{id}` is the sales quote UUID. Any other method returns
405. A non-UUID id returns 400. An unknown id returns 404. A missing or wrong
token returns 401 with an empty body. If `CRM_BOT_PDF_TOKEN` is unset or blank,
the route returns 503 and does not render.

The response is `application/pdf` from the same customer contract document as
the quote contract preview (`CustomerContractDocument`), printed with the
existing Puppeteer and `@sparticuz/chromium` path. Internal option keys,
`design.notes`, and other staff fields stay off the page through the customer
contract helpers. The route only selects `sales_quotes`,
`sales_quote_line_items`, and `sales_quote_designs`. It does not change the
quote, write an event, or send email or SMS.

Set `CRM_BOT_PDF_TOKEN` in the Vercel project environment. Do not put the value
in the repo, a query string, or a client bundle. Leave it blank in
`.env.example`.

## Deploy to Vercel

The deploy command validates the app, pushes `main`, waits for the GitHub-backed
Vercel production build for the current commit, and verifies the public Vercel
URL.

```bash
npm run deploy:vercel
```

It intentionally deploys from GitHub/Vercel instead of uploading the local
working tree, so untracked local files are not accidentally published.

## Current artifacts

- `package.json` - Next/Vercel rebuild scripts and dependencies.
- `docs/account-bootstrap.md` - setup steps for the standalone 805 GitHub,
  Supabase, and Vercel ownership.
- `docs/supabase-lead-capture.md` - Supabase lead table and API integration.
- `docs/seo-action-plan.md` - prioritized SEO and conversion work queue.
- `docs/wordpress-update-queue.md` - exact WordPress page edits and copy.
- `docs/local-seo-keyword-map.md` - target keyword and internal-link map.
- `docs/30-day-seo-sprint.md` - execution plan for the first month.
- `docs/tracking-cleanup.md` - Meta Pixel, GA4, Google Ads event cleanup.
- `docs/vercel-rebuild-prep.md` - migration checklist and launch gates.
- `docs/meta-social-ad-plan.md` - Facebook/Instagram advertising setup and
  campaign structure.
- `docs/facebook-heavy-launch-plan.md` - heavy Meta launch structure, budgets,
  gates, and optimization rules.
- `docs/meta-ads-manager-build-steps.md` - click-by-click Meta Ads Manager
  launch guide.
- `content/wordpress/` - WordPress-ready copy, H1s, and metadata updates.
- `content/ads/` - Meta/Facebook/Instagram ad copy and campaign setup.
- `scripts/audit_site.py` - dependency-free crawler/auditor for the live site.
- `scripts/generate_migration_inventory.py` - converts audit output into
  migration CSVs.
- `scripts/generate_meta_creatives.mjs` - generates starter Meta ad creative
  exports into `public/ads/`.
- `scripts/publish_wp_page.py` - authenticated WordPress REST helper for
  creating/updating a page from local HTML.
- `reports/lighthouse-home-mobile.json` - Lighthouse baseline for the homepage.
- `reports/lighthouse-home-desktop.json` - Lighthouse desktop baseline.

## Rerun the audit

```bash
python3 scripts/audit_site.py --base-url https://www.805shutters.com --output reports/site-audit.json --markdown reports/site-audit.md
```

## Regenerate migration inventory

```bash
npm run migration:inventory
```

## Generate starter Meta ad creatives

```bash
node scripts/generate_meta_creatives.mjs
```

Outputs are written to `public/ads/` in 4:5, 1:1, and 9:16 ratios.

## Rerun Lighthouse

```bash
npx --yes lighthouse https://www.805shutters.com/ \
  --output=json \
  --output-path=reports/lighthouse-home-mobile.json \
  --quiet \
  --chrome-flags="--headless=new --no-sandbox" \
  --only-categories=performance,seo,accessibility,best-practices \
  --form-factor=mobile \
  --screenEmulation.mobile=true \
  --screenEmulation.width=390 \
  --screenEmulation.height=844 \
  --screenEmulation.deviceScaleFactor=3 \
  --throttling-method=simulate
```

## Publish the paid-social landing page as a WordPress draft

Requires a WordPress application password for a user with page-edit permission.

```bash
WP_USER='your-user' \
WP_APP_PASSWORD='xxxx xxxx xxxx xxxx xxxx xxxx' \
python3 scripts/publish_wp_page.py \
  --slug free-window-treatment-consultation \
  --title 'Free Window Treatment Consultation in Ventura County' \
  --content-file content/wordpress/free-window-treatment-consultation.html \
  --status draft
```
