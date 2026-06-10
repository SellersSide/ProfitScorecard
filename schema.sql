-- schema.sql — Railway Postgres. v1 runs in-memory; wire this up before launch
-- so audits survive restarts and leads are never lost.

CREATE TABLE IF NOT EXISTS audits (
  id            TEXT PRIMARY KEY,            -- aud_xxxx
  audit_json    JSONB NOT NULL,              -- full audit contract
  parsed_json   JSONB,                       -- canonical parsed records (for confirm-brand recompute)
  unlocked      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '90 days'
);

CREATE TABLE IF NOT EXISTS leads (
  id            BIGSERIAL PRIMARY KEY,
  audit_id      TEXT REFERENCES audits(id) ON DELETE SET NULL,
  email         TEXT NOT NULL,
  first_name    TEXT,
  brand_name    TEXT,
  account_score INT,
  opportunity   NUMERIC,
  currency      TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_leads_email ON leads (email);
CREATE INDEX IF NOT EXISTS idx_audits_expires ON audits (expires_at);

-- Retention job (Railway cron or pg_cron):
-- DELETE FROM audits WHERE expires_at < now();
-- Leads are kept; audits expire.
