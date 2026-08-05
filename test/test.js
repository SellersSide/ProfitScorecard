// test.js — end-to-end bulk pipeline test against fixtures, plus unit checks on
// hand-computed values. Run: npm run fixtures && npm test
//
// Ingestion is bulk-only: one workbook -> parseBulkWorkbook -> buildAudit.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { num, ParseError } from "../src/common.js";
import { parseBulkWorkbook, classifyTarget, normalisePlacement } from "../src/bulkParser.js";
import { buildAudit, NOT_AVAILABLE_FROM_BULK } from "../src/aggregate.js";
import { SECTION_WEIGHTS } from "../src/scoring.js";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ✓" : "  ✗ FAIL"} ${name}${ok ? "" : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const close = (name, got, want, tol = 0.01) => {
  const ok = typeof got === "number" && Math.abs(got - want) <= tol;
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ✓" : "  ✗ FAIL"} ${name}${ok ? "" : ` — got ${got}, want ~${want}`}`);
};
const truthy = (name, v) => eq(name, !!v, true);

// ---------- unit: number parsing ----------
console.log("num()");
eq("plain", num(1234.56), 1234.56);
eq("£ UK", num("£1,234.56"), 1234.56);
eq("EU decimal", num("1.234,56"), 1234.56);
eq("percent string", num("4.78%"), 4.78);
eq("dash", num("-"), 0);
eq("thousands comma only", num("8,412"), 8412);

// ---------- unit: bulk classification helpers ----------
console.log("classifyTarget() / normalisePlacement()");
eq("exact keyword", classifyTarget("down sleeping bag", "Exact"), "exact");
eq("broad keyword", classifyTarget("sleeping bag", "Broad"), "broad");
eq("phrase keyword", classifyTarget("sleeping bag", "Phrase"), "phrase");
eq("auto close-match", classifyTarget("close-match", ""), "auto");
eq("auto substitutes", classifyTarget("substitutes", ""), "auto");
eq("asin expression", classifyTarget('asin="B08XYZABC1"', ""), "product_targets");
eq("category expression", classifyTarget('category="Area Rugs"', ""), "product_targets");
eq("bare asin term", classifyTarget("b08xyzabc1", ""), "product_targets");
eq("placement top", normalisePlacement("Placement Top"), "top_of_search");
eq("placement product page", normalisePlacement("Placement product page"), "product_pages");
eq("placement rest", normalisePlacement("Placement rest of search"), "rest_of_search");
eq("amazon business folds to rest", normalisePlacement("Placement Amazon Business"), "rest_of_search");

// ---------- bulk parsing ----------
console.log("parseBulkWorkbook()");
const parsed = parseBulkWorkbook(fs.readFileSync(path.join(dir, "Bulk_Export.xlsx")));
eq("datasets", Object.keys(parsed).sort(),
  ["advertised_product", "campaigns", "negatives", "placement", "sb", "sd", "sp_search_term", "sp_targeting"]);
eq("search term rows", parsed.sp_search_term.records.length, 22);
eq("currency from Portfolios sheet", parsed.sp_search_term.currency, "£");
eq("targeting rows (4 exact + 1 broad + 1 PT)", parsed.sp_targeting.records.length, 6);
eq("product ad rows", parsed.advertised_product.records.length, 4);
eq("placement rows", parsed.placement.records.length, 6);
eq("existing negatives captured", parsed.negatives.records.length, 2);
eq("campaign config rows", parsed.campaigns.records.length, 5);
eq("SB drafts excluded (2 live of 3 rows)", parsed.sb.records.length, 2);
eq("SD live campaigns", parsed.sd.records.length, 2);

const auto = parsed.sp_search_term.records.filter((r) => r.matchClass === "auto");
eq("auto classification count", auto.length, 8);
const pts = parsed.sp_search_term.records.filter((r) => r.matchClass === "product_targets");
eq("product target rows", pts.length, 1);
eq("campaign name resolved from informational column",
  parsed.sp_search_term.records[0].campaign, "Alpkit | Brand | Exact");
eq("bid captured on targets", parsed.sp_targeting.records[0].bid, 0.45);
eq("placement modifier captured", parsed.placement.records[0].modifierPct, 0);

// error paths
console.log("parser error handling");
try {
  parseBulkWorkbook(fs.readFileSync(path.join(dir, "Not_A_Bulk_File.xlsx")));
  eq("non-bulk file rejected", false, true);
} catch (e) {
  eq("non-bulk file rejected", e instanceof ParseError && e.code, "NOT_A_BULK_FILE");
  truthy("error message mentions Bulk operations", /Bulk operations/i.test(e.userMessage));
}

// ---------- aggregate: full audit ----------
console.log("audit (full bulk file)");
const audit = buildAudit(parsed);

eq("source is bulk", audit.meta.source, "bulk");
eq("sections unavailable from bulk are declared",
  audit.meta.notAvailableFromBulk, NOT_AVAILABLE_FROM_BULK);
eq("no sqp section", audit.sections.sqp, undefined);
eq("no sqp weight", SECTION_WEIGHTS.sqp, undefined);
eq("brand inferred", audit.meta.inferredBrand.value, "alpkit");
truthy("brand confidence > 0.5", audit.meta.inferredBrand.confidence > 0.5);
eq("currency", audit.meta.currency, "£");
close("SP spend total", audit.meta.spTotals.spend, 1866.75);
close("SP sales total", audit.meta.spTotals.sales, 11306.10);

// wasted spend, hand-computed:
// zero-order rows: 85.50+119.00+33.75+41.80+12.60+6.40 = 299.05
close("totalNcSpend", audit.sections.wastedSpend.totalNcSpend, 299.05);
// negative candidates (>=10 clicks): all zero-order terms except "camping pillow" (8 clicks) = 5
eq("negative candidates", audit.sections.wastedSpend.negativeCandidatesTotal, 5);
// flagged negative spend = 299.05 - 6.40 = 292.65; saving = 35%
eq("wasted outcome type", audit.sections.wastedSpend.outcome.type, "cost_saving");
close("wasted saving", audit.sections.wastedSpend.outcome.monthly, 292.65 * 0.35, 0.05);
// duplicate: "down sleeping bag" converts in NB Exact + NB Broad + Auto = 3 campaigns
const dup = audit.sections.wastedSpend.duplicateTerms.find((d) => d.term === "down sleeping bag");
eq("duplicate term campaigns", dup?.campaignCount, 3);
// duplicate spend 288.00+99.00+82.50 = 469.50; saving = 15%
close("duplicate saving", audit.sections.wastedSpend.duplicateOutcome.monthly, 469.50 * 0.15, 0.05);

// converting buckets
eq("b3 count", audit.sections.convertingTerms.b3.length, 10);
eq("b2 count", audit.sections.convertingTerms.b2.length, 2);
eq("b1 count", audit.sections.convertingTerms.b1.length, 2);
const dsb = audit.sections.convertingTerms.b3.find((t) => t.term === "down sleeping bag");
close("down sleeping bag agg sales", dsb.sales, 1440 + 396 + 247.5);
truthy("branded flag on alpkit term", audit.sections.convertingTerms.b3.find((t) => t.term === "alpkit").branded);

// harvest — bulk always supplies real targeting, so confidence is "high" and the
// already-targeted ASIN is correctly NOT recommended again.
// keyword candidates: lightweight, compact, winter extreme, ultralight quilt, bivvy bag = 5
eq("harvest candidates", audit.sections.harvest.candidatesTotal, 5);
eq("harvest PT candidates (B08XYZABC1 already targeted)", audit.sections.harvest.productTargetCandidatesTotal, 0);
eq("harvest confidence", audit.sections.harvest.confidence, "high");
// uplift = 15% of (640+450+330+225+140) = 15% of 1785
close("harvest uplift", audit.sections.harvest.outcome.monthly, 1785 * 0.15, 0.05);

// match type
const mt = audit.sections.matchType.totals;
close("exact spend", mt.exact.spend, 212.50 + 73.50 + 288.00 + 162.00);
truthy("branded block present", audit.sections.matchType.branded.total.spend > 0);
eq("matchType is an enabler (not double counted)", audit.sections.matchType.outcome.type, "enabler");

// ad mix — all three ad types present in the bulk file
eq("admix missing", audit.sections.adMix.missing.length, 0);
close("sb sales share", audit.sections.adMix.types.sb.salesSharePct,
  (3126 / (11306.1 + 3126 + 617)) * 100, 0.5);
// SD runs at 47.5% ACoS vs ~18% account ACoS -> scaling capture is halved
truthy("admix capture halved for inefficient under-indexed type",
  /halved/.test(audit.sections.adMix.outcome.assumption));

// placement: top 262 spend / 963 sales = 27.21%; product pages 184 / 456 = 40.35%
close("placement top acos", audit.sections.placement.byPlacement.top_of_search.acos, 27.21, 0.02);
close("placement product page acos", audit.sections.placement.byPlacement.product_pages.acos, 40.35, 0.02);
truthy("placement saving > 0", audit.sections.placement.outcome.monthly > 0);

// portfolio (ASIN section): spend 1000+900+800+100 = 2800; inefficient = 800+100 = 900
eq("portfolio products", audit.sections.portfolio.productsTotal, 4);
close("portfolio inefficient pct", audit.sections.portfolio.inefficientSpendPct, (900 / 2800) * 100, 0.05);
close("portfolio saving", audit.sections.portfolio.outcome.monthly, 900 * 0.25, 0.05);
eq("zero-sale ASIN flagged for pause",
  audit.sections.portfolio.products.find((p) => p.asin === "B0CHILD004").action, "Pause / review targeting");

// sections a bulk file can never fill
eq("budget section null", audit.sections.budget, null);
eq("organics section null", audit.sections.organics, null);
eq("repeatPurchase section null", audit.sections.repeatPurchase, null);

// score & coverage — every weighted section is available from this bulk file
truthy("score 1-100", audit.score.value > 0 && audit.score.value <= 100);
eq("coverage 100% (all weighted sections present)", audit.coverage.pct, 100);
eq("no locked sections", audit.coverage.lockedSections.length, 0);
truthy("findings exist", audit.findings.length >= 3);
truthy("scorecard savings > 0", audit.scorecard.monthlySavings > 0);
truthy("scorecard sales increase > 0", audit.scorecard.monthlySalesIncrease > 0);
// wastedSpend and portfolio levers overlap -> 15% discount applied
eq("overlap discount applied", audit.scorecard.overlapDiscountApplied, 15);
truthy("profit impact = savings + sales*margin",
  Math.abs(audit.scorecard.monthlyProfitImpact -
    (audit.scorecard.monthlySavings + audit.scorecard.monthlySalesIncrease * 0.3)) < 0.05);
truthy("scorecard lines have labels+confidence",
  audit.scorecard.lines.every((l) => l.label && l.type && l.confidence));
truthy("no sqp scorecard line", !audit.scorecard.lines.some((l) => l.section === "sqp"));

// ---------- minimal bulk file (no ads / placements / SB / SD) ----------
console.log("audit (minimal bulk file)");
const minParsed = parseBulkWorkbook(fs.readFileSync(path.join(dir, "Bulk_Export_minimal.xlsx")));
eq("minimal datasets", Object.keys(minParsed).sort(), ["campaigns", "negatives", "sp_search_term", "sp_targeting"]);
const minAudit = buildAudit(minParsed);
truthy("minimal builds", minAudit.score.value > 0);
eq("minimal locked sections", minAudit.coverage.lockedSections.map((l) => l.id).sort(),
  ["adMix", "placement", "portfolio"]);
truthy("locked sections explain why (no upload prompt)",
  minAudit.coverage.lockedSections.every((l) => l.reason && !/upload/i.test(l.reason)));
// available weight = wastedSpend 25 + matchType 15 + harvest 10 = 50 of 70
eq("minimal coverage", minAudit.coverage.pct, Math.round((50 / 70) * 100));
eq("minimal has no overlap discount (no portfolio section)", minAudit.scorecard.overlapDiscountApplied, 0);

// ---------- brand override recompute ----------
console.log("brand override");
const reAudit = buildAudit(parsed, { brandOverride: "skyehigh" });
eq("brand override applied", reAudit.meta.inferredBrand.value, "skyehigh");
truthy("override changes branded flags",
  !reAudit.sections.convertingTerms.b3.find((t) => t.term === "alpkit").branded);
eq("override marked confirmed", reAudit.meta.inferredBrand.confirmed, true);
eq("override clears brand-confirmation prompt", reAudit.meta.needsBrandConfirmation, false);
eq("inferred brand asks for confirmation", audit.meta.needsBrandConfirmation, true);

// currency override (bulk files without a Portfolios sheet)
const usAudit = buildAudit(minParsed, { currency: "$" });
eq("currency override", usAudit.meta.currency, "$");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
