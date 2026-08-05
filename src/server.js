// server.js — Express API. BULK-ONLY: one Amazon bulk file per audit.
// Persistence via src/store.js: Postgres when DATABASE_URL is set, in-memory otherwise.

import express from "express";
import cors from "cors";
import multer from "multer";
import crypto from "crypto";
import { ParseError, inferMarketplace } from "./common.js";
import { parseBulkWorkbook } from "./bulkParser.js";
import { buildAudit } from "./aggregate.js";
import { createStore } from "./store.js";

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") ?? "*" }));
app.use(express.json());

// One file. Bulk files are larger than single reports, so the cap is raised.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 1 },
});

const store = createStore();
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

/** Parse one bulk file into canonical records. Returns { parsed, fileResult } */
export function processBulkFile(file) {
  const filename = file.originalname ?? "bulk.xlsx";
  try {
    const parsed = parseBulkWorkbook(file.buffer);
    return {
      parsed,
      fileResult: {
        filename,
        status: "ok",
        source: "bulk",
        rows: {
          searchTerms: parsed.sp_search_term.records.length,
          targets: parsed.sp_targeting.records.length,
          products: parsed.advertised_product?.records.length ?? 0,
          placements: parsed.placement?.records.length ?? 0,
          existingNegatives: parsed.negatives?.records.length ?? 0,
        },
      },
    };
  } catch (e) {
    return {
      parsed: null,
      fileResult: {
        filename,
        status: "error",
        code: e.code ?? "UNKNOWN",
        message: e instanceof ParseError ? e.userMessage : `Unexpected problem reading "${filename}".`,
      },
    };
  }
}

// ---------- routes ----------

app.get("/health", (_req, res) => res.json({ ok: true, ingestion: "bulk-only" }));

/** POST /api/audits — multipart, single field "file" (a bulk .xlsx).
 *  Optional body: brand, currency, marketplace, marginPct */
app.post("/api/audits", upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({
      error: "NO_FILE",
      message: "Upload your Amazon bulk file (Sponsored ads → Bulk operations → create a bulk file for the last 30 or 60 days).",
    });
  }

  const { parsed, fileResult } = processBulkFile(file);
  if (!parsed) {
    return res.status(422).json({ error: fileResult.code, message: fileResult.message, fileResult });
  }

  try {
    const audit = buildAudit(parsed, {
      brandOverride: req.body?.brand || undefined,
      currency: req.body?.currency || undefined,
      marginPct: req.body?.marginPct ? Number(req.body.marginPct) : undefined,
    });
    audit.meta.marketplace = req.body?.marketplace || inferMarketplace(audit.meta.currency);
    const auditId = newId();
    audit.auditId = auditId;
    audit.createdAt = new Date().toISOString();
    // The raw bulk file is never stored. Canonical parsed records are kept so
    // /confirm-brand can recompute the brand split; they expire with the audit.
    await store.createAudit(auditId, audit, parsed);
    res.json({ auditId, summary: summarise(audit), fileResult });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "AGGREGATION_FAILED", message: "Something went wrong building your scorecard. Our team has been notified." });
  }
});

/** POST /api/audits/:id/unlock — { email, firstName?, brandName? } */
app.post("/api/audits/:id/unlock", async (req, res) => {
  const entry = await store.getAudit(req.params.id);
  if (!entry) return res.status(404).json({ error: "NOT_FOUND" });
  const { email, firstName, brandName } = req.body ?? {};
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return res.status(400).json({ error: "INVALID_EMAIL", message: "A valid email is required to open your scorecard." });
  }
  const lead = { email: email.toLowerCase().trim(), firstName: firstName ?? null, brandName: brandName ?? null };
  await store.unlockAudit(req.params.id, lead, entry.audit);
  // TODO: push lead to CRM / email platform webhook here
  res.json({ audit: entry.audit });
});

/** GET /api/audits/:id */
app.get("/api/audits/:id", async (req, res) => {
  const entry = await store.getAudit(req.params.id);
  if (!entry) return res.status(404).json({ error: "NOT_FOUND" });
  if (!entry.unlocked) return res.json({ locked: true, summary: summarise(entry.audit) });
  res.json({ audit: entry.audit });
});

/** POST /api/audits/:id/confirm-brand — { confirm: true } or { brand: "newbrand" } */
app.post("/api/audits/:id/confirm-brand", async (req, res) => {
  const entry = await store.getAudit(req.params.id);
  if (!entry) return res.status(404).json({ error: "NOT_FOUND" });
  const { brand, confirm } = req.body ?? {};
  if (confirm === true) {
    entry.audit.meta.inferredBrand.confirmed = true;
    await store.updateAudit(req.params.id, entry.audit);
    return res.json({ audit: entry.audit });
  }
  if (typeof brand === "string" && brand.trim().length >= 2) {
    try {
      const audit = buildAudit(entry.parsed, {
        brandOverride: brand,
        currency: entry.audit.meta.currency,
      });
      audit.meta.marketplace = entry.audit.meta.marketplace ?? inferMarketplace(audit.meta.currency);
      audit.auditId = entry.audit.auditId;
      audit.createdAt = entry.audit.createdAt;
      await store.updateAudit(req.params.id, audit);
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
  store.init().then(() => {
    app.listen(PORT, () => console.log(`audit-tool-api (bulk-only) listening on :${PORT}`));
  }).catch((e) => { console.error("store init failed:", e); process.exit(1); });
}
export { app };
