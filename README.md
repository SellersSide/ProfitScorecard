# audit-tool-api

Railway backend for the Amazon PPC audit lead-gen tool. **Ingestion is bulk-only:**
one Amazon bulk file in, audit JSON out (score, opportunity, findings, sections),
served to the Base44 frontend.

## Run locally

```
npm install
npm run fixtures   # generate synthetic bulk-format test workbooks
npm test           # 97 unit + pipeline assertions
bash test/api-test.sh   # live API smoke test
npm start          # serves on :3000
```

## Endpoints

| Method | Path | Notes |
|---|---|---|
| POST | `/api/audits` | multipart, single field **`file`** (a bulk `.xlsx`). Optional body: `brand`, `currency`, `marketplace`, `marginPct`. Returns `{ auditId, summary, fileResult }` |
| POST | `/api/audits/:id/unlock` | `{ email, firstName?, brandName? }` → full audit JSON |
| GET  | `/api/audits/:id` | `{ locked, summary }` until unlocked |
| POST | `/api/audits/:id/confirm-brand` | `{ confirm: true }` or `{ brand: "x" }` (recomputes brand split) |
| GET  | `/health` | |

## Where the prospect gets the file

Seller Central → **Sponsored ads** → Sponsored ads campaigns → **Bulk operations** →
create & download a bulk file for the last 30 or 60 days, with the search-term report
included. That single `.xlsx` is the only upload.

## Architecture

```
src/common.js      header/number/currency parsing utilities
src/bulkParser.js  bulk workbook -> canonical records (+ target/placement classification)
src/aggregate.js   section builders, brand inference, findings  <- business logic lives here
src/scoring.js     weighted score, normalised to available sections
src/server.js      Express API, single-file upload
src/store.js       Postgres when DATABASE_URL is set, in-memory otherwise
```

The raw bulk file is never persisted. Canonical parsed records are kept only to
support brand-correction recompute and expire with the audit (90 days).

## What a bulk file gives you that report exports did not

Live campaign **configuration** alongside performance: current bids, bidding
strategy, placement modifiers already set, existing negative keywords, targeting
state, daily budgets. Harvest recommendations are therefore `confidence: "high"`
(real targeting data) instead of inferred, and already-targeted ASINs are correctly
never re-recommended.

## Sections and availability

| Section | Source | Notes |
|---|---|---|
| wastedSpend, convertingTerms, harvest, matchType | SP search terms + targeting | always present |
| placement | `Bidding adjustment` rows | present when the account has placement rows |
| portfolio (ASIN) | `Product ad` rows | present when the account has product ads |
| adMix | SB / SD campaign rows | only when SB or SD actually delivered |
| budget, organics, repeatPurchase | **not obtainable from a bulk file** | excluded from `SECTION_WEIGHTS`; see `NOT_AVAILABLE_FROM_BULK` |

`coverage.lockedSections` now explains *why* a section is missing (the account has no
such activity) rather than asking for another upload — there is no second upload.

## Deploy to Railway

1. New project → deploy from repo. Railway detects Node; `npm start` is the start command.
2. Env vars: `CORS_ORIGIN=https://your-base44-app.example` (comma-separate multiple).
3. **Region: EU (Amsterdam)** — prospect data is UK/EU; keep processing in-region for GDPR.
4. Add Railway Postgres and run `schema.sql` (or let `store.js` auto-create on boot).
5. Wire the `TODO` in `/unlock` to your CRM/email platform webhook.

## Known limitations

- **Brand inference is the weak point now.** SQP's metadata line used to supply an
  authoritative brand; without it, inference can confidently return a *category*
  word (a real bulk file for a vinyl-rug brand yields `"vinyl"` at 0.9 confidence),
  which mis-splits branded vs non-branded across every section. `meta.needsBrandConfirmation`
  is `true` whenever the brand was not supplied explicitly — the frontend should
  always show the confirm step, and collecting the brand on the form is better still.
- **Currency** comes only from the Portfolios sheet (`Budget currency code`). If the
  bulk file has no portfolios, it falls back to `£` — pass `currency` in the request
  to be safe.
- Date-range parsing not implemented; monthly spend is approximated from report totals.
- Placement "Amazon Business" is folded into `rest_of_search` (buildPlacement models
  three buckets), so its spend is counted rather than dropped.
- Score/coverage validated against fixtures **and** one real bulk export. Compare a
  handful more real accounts against a manual audit before launch.
