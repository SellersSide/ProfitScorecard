# audit-tool-api

Railway backend for the Amazon PPC audit lead-gen tool. Parses Amazon advertising
report exports, builds the audit JSON (score, £ opportunity, findings, sections),
serves it to the Base44 frontend. See `audit-tool-build-spec.md` for the full contract.

## Run locally

```
npm install
npm run fixtures   # generate synthetic Amazon-format test reports
npm test           # 53 unit + pipeline assertions
bash test/api-test.sh   # live API smoke test
npm start          # serves on :3000
```

## Endpoints

| Method | Path | Notes |
|---|---|---|
| POST | `/api/audits` | multipart `files[]`; optional `typeHints` JSON field `{filename: reportType}` for the "needs assignment" flow. Returns `{ auditId, summary, fileResults }` |
| POST | `/api/audits/:id/unlock` | `{ email, firstName?, brandName? }` → full audit JSON |
| GET  | `/api/audits/:id` | `{ locked, summary }` until unlocked |
| POST | `/api/audits/:id/confirm-brand` | `{ confirm: true }` or `{ brand: "x" }` (recomputes brand split) |
| GET  | `/health` | |

## Deploy to Railway

1. New project → deploy from repo. Railway detects Node; `npm start` is the start command.
2. Env vars: `CORS_ORIGIN=https://your-base44-app.example` (comma-separate multiple).
3. **Region: EU (Amsterdam)** — prospect data is UK/EU; keep processing in-region for GDPR.
4. Before launch: add Railway Postgres, run `schema.sql`, and replace the in-memory
   Map in `src/server.js` with pg queries (the store is isolated to ~15 lines).
5. Wire the `TODO` in `/unlock` to your CRM/email platform webhook.

## Architecture

```
src/common.js     header normalisation, alias resolution, number/currency parsing
src/classify.js   column-signature report classifier (filename = tiebreaker only)
src/parsers.js    9 parsers → canonical records
src/aggregate.js  section builders, brand inference, findings  ← business logic lives here
src/scoring.js    weighted score, normalised to available sections
src/server.js     Express API, in-memory store (pg-ready)
```

Raw uploaded files are never persisted. Canonical parsed records are kept only to
support brand-correction recompute and expire with the audit (90 days).

## Known v1 limitations

- Score/coverage tested on synthetic fixtures only — **validate against real client
  report sets and compare to a manual audit before launch** (build-spec §7).
- Budget uplift heuristic not applied when the report lacks "Estimated Missed Sales"
  (needs campaign-sales join — v1.1).
- ASIN quadrant view requires campaign→ASIN mapping — v1 shows account TACoS only.
- Date-range parsing not implemented; monthly spend is approximated from report totals.
- SB "search term" vs SP disambiguation relies on 14-day columns; verify against a
  real SB export, formats drift.
