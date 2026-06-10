// test.js — end-to-end pipeline test against fixtures, plus unit checks
// on hand-computed values. Run: npm run fixtures && npm test

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { readTable, num } from "../src/common.js";
import { classify } from "../src/classify.js";
import { PARSERS } from "../src/parsers.js";
import { buildAudit } from "../src/aggregate.js";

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

// ---------- classify + parse every fixture ----------
console.log("classification");
const files = fs.readdirSync(dir);
const parsed = {};
const expectType = {
  "Sponsored Products Search term report.xlsx": "sp_search_term",
  "Sponsored Brands Search term report.xlsx": "sb_search_term",
  "Sponsored Display Targeting report.xlsx": "sd_targeting",
  "budget_report.csv": "budget",
  "Sponsored Products Placement report.xlsx": "placement",
  "BusinessReport-detail-page-sales-traffic.csv": "business_report",
  "Search_Query_Performance_UK.csv": "sqp",
  "Repeat_Purchase_Behaviour.csv": "repeat_purchase",
};
for (const f of files) {
  const table = readTable(fs.readFileSync(path.join(dir, f)), f);
  const { type, confidence } = classify(table.headers, f);
  eq(`classify ${f}`, type, expectType[f]);
  if (type) parsed[type] = PARSERS[type](table, f);
}

// ---------- parser spot checks (hand-computed from fixtures) ----------
console.log("parser checks");
eq("sp rows", parsed.sp_search_term.records.length, 22);
eq("sp currency", parsed.sp_search_term.currency, "£" /* via Currency col GBP */);
const autoRows = parsed.sp_search_term.records.filter((r) => r.matchClass === "auto");
eq("auto classification count", autoRows.length, 8);
const pt = parsed.sp_search_term.records.filter((r) => r.matchClass === "product_targets");
eq("product target rows", pt.length, 1);
eq("business £ parse", parsed.business_report.records[0].sales, 16478);
eq("budget £ parse", parsed.budget.records[1].estMissedSales, 312.4);

// ---------- aggregate: full audit ----------
console.log("audit (all reports)");
const audit = buildAudit(parsed);

eq("brand inferred", audit.meta.inferredBrand.value, "alpkit");
truthy("brand confidence > 0.5", audit.meta.inferredBrand.confidence > 0.5);

// wasted spend, hand-computed:
// zero-order rows: 85.50+119.00+33.75+41.80+12.60+6.40 = 299.05
close("totalNcSpend", audit.sections.wastedSpend.totalNcSpend, 299.05);
// negative candidates (>=10 clicks): all zero-order terms except "camping pillow" (8 clicks) = 5 terms
eq("negative candidates", audit.sections.wastedSpend.negativeCandidatesTotal, 5);
// flagged negative spend = 299.05 - 6.40 = 292.65; saving = 35% = 102.43
eq("wasted outcome type", audit.sections.wastedSpend.outcome.type, "cost_saving");
close("wasted saving", audit.sections.wastedSpend.outcome.monthly, 292.65 * 0.35, 0.05);
// duplicate: "down sleeping bag" converts in NB Exact + NB Broad + Auto = 3 campaigns
const dup = audit.sections.wastedSpend.duplicateTerms.find((d) => d.term === "down sleeping bag");
eq("duplicate term campaigns", dup?.campaignCount, 3);

// converting buckets:
// b3 terms (>=3 orders, aggregated by term): alpkit(170), alpkit sleeping bag(63), down sleeping bag(36+9+5=50),
// 3 season(18), lightweight(16), compact(9), winter sleeping bag extreme cold(6), ultralight quilt(5),
// bivvy bag(4), b08xyzabc1(6) => 10 terms
eq("b3 count", audit.sections.convertingTerms.b3.length, 10);
eq("b2 count", audit.sections.convertingTerms.b2.length, 2);
eq("b1 count", audit.sections.convertingTerms.b1.length, 2);
const dsb = audit.sections.convertingTerms.b3.find((t) => t.term === "down sleeping bag");
close("down sleeping bag agg sales", dsb.sales, 1440 + 396 + 247.5);
truthy("branded flag on alpkit term", audit.sections.convertingTerms.b3.find((t) => t.term === "alpkit").branded);

// harvest: b3 terms not in exact (no SP targeting uploaded -> inferred):
// keyword candidates: lightweight, compact, winter extreme, ultralight quilt, bivvy bag = 5
// ASIN term b08xyzabc1 -> product-targeting candidate, not keyword
eq("harvest candidates", audit.sections.harvest.candidatesTotal, 5);
eq("harvest PT candidates", audit.sections.harvest.productTargetCandidatesTotal, 1);
eq("harvest confidence", audit.sections.harvest.confidence, "inferred_from_search_terms");

// budget: 5 campaigns, 3 limited (<100% time in budget) = 60%
eq("budget limited", audit.sections.budget.limitedCampaigns, 3);
close("budget limitedPct", audit.sections.budget.limitedPct, 60);
close("budget missed sales", audit.sections.budget.missedSales, 312.4 + 489.1 + 156.3);
truthy("budget flag", audit.sections.budget.flag);

// ad mix present with all three
eq("admix missing", audit.sections.adMix.missing.length, 0);
// SP sales total from fixtures = 11,306.10; SB = 3,126; SD = 617
close("sb sales share", audit.sections.adMix.types.sb.salesSharePct,
  (3126 / (11306.1 + 3126 + 617)) * 100, 0.5);

// organics: total £36,088; ad sales = SP only in spTotals => check tacos uses sp spend
close("organics totalSales", audit.sections.organics.totalSales, 16478 + 8890 + 4420 + 6300);

// sqp: weighted brand imp share; alpkit query has 80% share but small volume
truthy("sqp built", audit.sections.sqp.brandImpShare > 0);
eq("sqp target multiplier", audit.sections.sqp.targetMultiplier, 1.0); // weighted share well under 4
truthy("sqp top non-branded excludes alpkit query", !audit.sections.sqp.topNonBranded.some((q) => q.query.includes("alpkit")));

// score & coverage
truthy("score 1-100", audit.score.value > 0 && audit.score.value <= 100);
eq("coverage 95% (portfolio locked, no advertised product fixture)", audit.coverage.pct, 95);
truthy("findings exist", audit.findings.length >= 3);
truthy("scorecard savings > 0", audit.scorecard.monthlySavings > 0);
truthy("scorecard sales increase > 0", audit.scorecard.monthlySalesIncrease > 0);
truthy("profit impact = savings + sales*margin", Math.abs(audit.scorecard.monthlyProfitImpact - (audit.scorecard.monthlySavings + audit.scorecard.monthlySalesIncrease * 0.3)) < 0.05);
truthy("scorecard lines have labels+confidence", audit.scorecard.lines.every((l) => l.label && l.type && l.confidence));
truthy("enablers listed (matchType, organics)", audit.scorecard.enablers.length >= 2);
truthy("overlap discount NOT applied (no portfolio fixture)", audit.scorecard.overlapDiscountApplied === 0);

// ---------- SP-only audit (the minimum path) ----------
console.log("audit (SP only)");
const spOnly = buildAudit({ sp_search_term: parsed.sp_search_term });
truthy("sp-only builds", spOnly.score.value > 0);
eq("sp-only locked sections", spOnly.coverage.lockedSections.length, 7); // portfolio, adMix, budget, placement, organics, sqp, repeatPurchase
eq("sp-only coverage", spOnly.coverage.pct, 48); // (25+15+10) of 105
truthy("locked teaser present", spOnly.coverage.lockedSections.every((l) => l.teaser.length > 0 || l.id === "convertingTerms"));

// brand override recompute
const reAudit = buildAudit({ sp_search_term: parsed.sp_search_term }, { brandOverride: "skyehigh" });
eq("brand override applied", reAudit.meta.inferredBrand.value, "skyehigh");
truthy("override changes branded flags", !reAudit.sections.convertingTerms.b3.find((t) => t.term === "alpkit").branded);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
