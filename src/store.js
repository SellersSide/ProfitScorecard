// store.js — audit/lead persistence.
// With DATABASE_URL: Postgres (tables auto-created on boot, schema matches schema.sql).
// Without: in-memory Map (dev/test only — data lost on restart).

import pg from "pg";

const TTL_DAYS = 90;

// ---------- Postgres ----------

class PgStore {
  constructor(url) {
    this.pool = new pg.Pool({ connectionString: url, max: 5 });
  }
  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS audits (
        id          TEXT PRIMARY KEY,
        audit_json  JSONB NOT NULL,
        parsed_json JSONB,
        unlocked    BOOLEAN NOT NULL DEFAULT FALSE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at  TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '${TTL_DAYS} days'
      );
      CREATE TABLE IF NOT EXISTS leads (
        id            BIGSERIAL PRIMARY KEY,
        audit_id      TEXT REFERENCES audits(id) ON DELETE SET NULL,
        email         TEXT NOT NULL,
        first_name    TEXT,
        brand_name    TEXT,
        account_score INT,
        profit_impact NUMERIC,
        currency      TEXT,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_leads_email ON leads (email);
      CREATE INDEX IF NOT EXISTS idx_audits_expires ON audits (expires_at);
    `);
    // hourly expiry sweep
    setInterval(() => {
      this.pool.query("DELETE FROM audits WHERE expires_at < now()").catch((e) => console.error("expiry sweep:", e.message));
    }, 3600 * 1000).unref();
    console.log("store: postgres ready");
  }
  async createAudit(id, audit, parsed) {
    await this.pool.query(
      "INSERT INTO audits (id, audit_json, parsed_json) VALUES ($1, $2, $3)",
      [id, audit, parsed]
    );
  }
  async getAudit(id) {
    const { rows } = await this.pool.query(
      "SELECT audit_json, parsed_json, unlocked FROM audits WHERE id = $1 AND expires_at > now()", [id]
    );
    if (!rows.length) return null;
    return { audit: rows[0].audit_json, parsed: rows[0].parsed_json, unlocked: rows[0].unlocked };
  }
  async updateAudit(id, audit) {
    await this.pool.query("UPDATE audits SET audit_json = $2 WHERE id = $1", [id, audit]);
  }
  async unlockAudit(id, lead, audit) {
    await this.pool.query("UPDATE audits SET unlocked = TRUE WHERE id = $1", [id]);
    await this.pool.query(
      `INSERT INTO leads (audit_id, email, first_name, brand_name, account_score, profit_impact, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, lead.email, lead.firstName, lead.brandName, audit.score.value, audit.scorecard.monthlyProfitImpact, audit.meta.currency]
    );
  }
}

// ---------- in-memory fallback ----------

class MemoryStore {
  constructor() {
    this.map = new Map();
    setInterval(() => {
      const cutoff = Date.now() - TTL_DAYS * 24 * 3600 * 1000;
      for (const [id, e] of this.map) if (e.createdAt < cutoff) this.map.delete(id);
    }, 3600 * 1000).unref();
  }
  async init() { console.log("store: in-memory (set DATABASE_URL for persistence)"); }
  async createAudit(id, audit, parsed) { this.map.set(id, { audit, parsed, unlocked: false, createdAt: Date.now() }); }
  async getAudit(id) { return this.map.get(id) ?? null; }
  async updateAudit(id, audit) { const e = this.map.get(id); if (e) e.audit = audit; }
  async unlockAudit(id, lead) { const e = this.map.get(id); if (e) { e.unlocked = true; e.lead = lead; } }
}

export function createStore() {
  return process.env.DATABASE_URL ? new PgStore(process.env.DATABASE_URL) : new MemoryStore();
}
