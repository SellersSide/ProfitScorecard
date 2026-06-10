// server.js — Express API per build spec §1.
// Store: in-memory Map for dev; swap to Postgres via store.js when DATABASE_URL set (schema.sql provided).

import express from "express";
import cors from "cors";
import multer from "multer";
import crypto from "crypto";
import { readTable, ParseError, detectCurrency, inferMarketplace } from "./common.js";
import { classify } from "./classify.js";
import { PARSERS } from "./parsers.js";
import { buildAudit } from "./aggregate.js";

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") ?? "*" }));
app.use(express.json());

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024, files: 12 },
});

// ---------- store (in-memory; replace with pg) ----------
const audits = new Map(); // id -> { audit, parsedTypes, unlocked, lead, createdAt }
const AUDIT_TTL_MS = 90 * 24 * 3600 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, a] of audits) if (now - a.createdAt > AUDIT_TTL_MS) audits.delete(id);
}, 3600 * 1000).unref();

const newId = () => "aud_" + crypto.randomBytes(6).toString("base64url");

// ---------- helpers ----------

function summarise(audit) {
  return {
    accountScore: audit.score.value,
    monthlySavings: audit.scorecard.monthlySavings,
    monthlySalesIncrease: audit.scorecard.monthlySalesIncrease,
    monthlyProfitImpact: audit.scorecard.monthlyProfitImpact,
    currency: audit.meta.currency,
    findingsCount: audit.findings.length,
    coveragePct: audit.coverage.pct,
  };
}

/** Classify + parse all uploaded files. Returns { parsed, fileResults } */
function processFiles(files, typeHints = {}) {
  const parsed = {};
  const fileResults = [];
  for (const f of files) {
    const name = f.originalname;
    let result = { filename: name, type: null, status: "ok", rows: 0, message: null };
    try {
      const table = readTable(f.buffer, name);
      const hint = typeHints[name];
      const cls = hint ? { type: hint, confidence: 1 } : classify(table.headers, name);
      if (!cls.type || cls.confidence < 0.5) {
        result.status = "needs_assignment";
        result.message = `We couldn't identify "${name}". Which report is this?`;
        fileResults.push(result);
        continue;
      }
      if (parsed[cls.type]) {
        result.status = "duplicate";
        result.type = cls.type;
        result.message = `You've already uploaded a ${cls.type} report — "${name}" was skipped.`;
        fileResults.push(result);
        continue;
      }
      const parser = PARSERS[cls.type];
      const out = parser(table, name);
      parsed[cls.type] = out;
      result.type = cls.type;
      result.rows = out.records.length;
      result.confidence = cls.confidence;
    } catch (e) {
      result.status = "error";
      result.message = e instanceof ParseError ? e.userMessage : `Unexpected problem reading "${name}".`;
      result.code = e.code ?? "UNKNOWN";
    }
    fileResults.push(result);
  }
  return { parsed, fileResults };
}

// ---------- routes ----------

app.get("/health", (_req, res) => res.json({ ok: true }));

/** POST /api/audits — multipart: files[] (+ optional JSON field "typeHints": {filename: type}) */
app.post("/api/audits", upload.array("files"), (req, res) => {
  if (!req.files?.length) {
    return res.status(400).json({ error: "NO_FILES", message: "Upload at least your SP Search Term report." });
  }
  let typeHints = {};
  try { if (req.body.typeHints) typeHints = JSON.parse(req.body.typeHints); } catch { /* ignore */ }

  const { parsed, fileResults } = processFiles(req.files, typeHints);

  if (!parsed.sp_search_term) {
    return res.status(422).json({
      error: "SP_REQUIRED",
      message: "The SP Search Term report is required to run an audit.",
      fileResults,
    });
  }

  try {
    const audit = buildAudit(parsed);
    audit.meta.marketplace = inferMarketplace(audit.meta.currency);
    const auditId = newId();
    audit.auditId = auditId;
    audit.createdAt = new Date().toISOString();
    // Raw files are never stored. Canonical parsed records are kept so
    // /confirm-brand can recompute the brand split; they expire with the audit.
    audits.set(auditId, { audit, parsed, unlocked: false, lead: null, createdAt: Date.now() });
    res.json({ auditId, summary: summarise(audit), fileResults });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "AGGREGATION_FAILED", message: "Something went wrong building your audit. Our team has been notified." });
  }
});

/** POST /api/audits/:id/unlock — { email, firstName?, brandName? } */
app.post("/api/audits/:id/unlock", (req, res) => {
  const entry = audits.get(req.params.id);
  if (!entry) return res.status(404).json({ error: "NOT_FOUND" });
  const { email, firstName, brandName } = req.body ?? {};
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return res.status(400).json({ error: "INVALID_EMAIL", message: "A valid email is required to open your audit." });
  }
  entry.unlocked = true;
  entry.lead = { email: email.toLowerCase().trim(), firstName: firstName ?? null, brandName: brandName ?? null, unlockedAt: new Date().toISOString() };
  // TODO: push lead to CRM / email platform webhook here
  res.json({ audit: entry.audit });
});

/** GET /api/audits/:id */
app.get("/api/audits/:id", (req, res) => {
  const entry = audits.get(req.params.id);
  if (!entry) return res.status(404).json({ error: "NOT_FOUND" });
  if (!entry.unlocked) return res.json({ locked: true, summary: summarise(entry.audit) });
  res.json({ audit: entry.audit });
});

/** POST /api/audits/:id/confirm-brand — { confirm: true } or { brand: "newbrand" } */
app.post("/api/audits/:id/confirm-brand", (req, res) => {
  const entry = audits.get(req.params.id);
  if (!entry) return res.status(404).json({ error: "NOT_FOUND" });
  const { brand, confirm } = req.body ?? {};
  if (confirm === true) {
    entry.audit.meta.inferredBrand.confirmed = true;
    return res.json({ audit: entry.audit });
  }
  if (typeof brand === "string" && brand.trim().length >= 2) {
    try {
      const audit = buildAudit(entry.parsed, { brandOverride: brand });
      audit.meta.marketplace = inferMarketplace(audit.meta.currency);
      audit.auditId = entry.audit.auditId;
      audit.createdAt = entry.audit.createdAt;
      entry.audit = audit;
      return res.json({ audit });
    } catch (e) {
      console.error(e);
      return res.status(500).json({ error: "RECOMPUTE_FAILED" });
    }
  }
  res.status(400).json({ error: "BAD_REQUEST", message: "Send { confirm: true } or { brand: \"yourbrand\" }." });
});

const PORT = process.env.PORT || 3000;
if (process.env.NODE_ENV !== "test") {
  app.listen(PORT, () => console.log(`audit-tool-api listening on :${PORT}`));
}
export { app, processFiles };
