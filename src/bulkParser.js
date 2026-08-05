// bulkParser.js — the ONLY ingestion path. One Amazon "Bulk Export" workbook in,
// canonical records out (same shapes buildAudit() has always consumed).
//
// Why this replaces classify.js + parsers.js: a bulksheet is a single known-shape
// multi-sheet workbook, so column-signature classification is pointless. It also
// carries campaign CONFIG (live bids, existing negatives, placement modifiers,
// targeting) that the report exports never had.
//
// Sheets used:
//   "Sponsored Products Campaigns"  -> split by the Entity column
//        Keyword / Product targeting -> sp_targeting
//        Product ad                  -> advertised_product (ASIN section)
//        Bidding adjustment          -> placement
//        Negative keyword            -> existing negatives (informational)
//        Campaign                    -> campaign config (daily budget, strategy)
//   "SP Search Term Report"         -> sp_search_term  (the required dataset)
//   "Sponsored Brands campaigns"    -> sb  (live Campaign rows only, not drafts)
//   "Sponsored Display campaigns"   -> sd  (live Campaign rows only)
//   "Portfolios"                    -> currency (Budget currency code)
//
// CANNOT be derived from a bulk file: avg-time-in-budget / estimated missed sales
// (Budget report), organic + TACoS (Business Report), Search Query Performance,
// Repeat Purchase. Those sections are excluded from scoring — see scoring.js.

import XLSX from "xlsx";
import { num, ParseError } from "./common.js";

const str = (v) => (v === null || v === undefined ? "" : String(v).trim());

// ---------- targeting / match-type classification ----------
// (moved here from parsers.js — bulk is now the only consumer)

const AUTO_TARGETS = new Set(["closematch", "loosematch", "complements", "substitutes", "*"]);

export function classifyTarget(targeting, matchTypeRaw) {
  const t = String(targeting ?? "").toLowerCase().trim();
  const mt = String(matchTypeRaw ?? "").toLowerCase().trim();
  if (t.startsWith("asin") || t.startsWith("category") || (t.startsWith("b0") && t.length === 10)) return "product_targets";
  const tNorm = t.replace(/[^a-z*]/g, "");
  if (AUTO_TARGETS.has(tNorm)) return "auto";
  if (mt.includes("exact")) return "exact";
  if (mt.includes("phrase")) return "phrase";
  if (mt.includes("broad")) return "broad";
  if (mt === "-" || mt === "" || mt === "—") return "auto";
  return "broad"; // conservative default
}

// Bulk placement labels: "Placement Top", "Placement product page",
// "Placement rest of search", "Placement Amazon Business".
// buildPlacement only models three buckets, so Amazon Business folds into
// rest_of_search rather than being silently dropped.
export function normalisePlacement(p) {
  const x = String(p ?? "").toLowerCase();
  if (x.includes("top")) return "top_of_search";
  if (x.includes("product page") || x.includes("detail page")) return "product_pages";
  if (x.includes("rest of search")) return "rest_of_search";
  if (x.includes("amazon business")) return "rest_of_search";
  return "rest_of_search";
}

// ---------- sheet helpers ----------

const normName = (x) => String(x).toLowerCase().replace(/\s+/g, " ").trim();

function sheetRows(wb, wanted) {
  const name = wb.SheetNames.find((n) => normName(n) === normName(wanted));
  if (!name) return [];
  return XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: "" });
}

// "(Informational only)" name columns are populated on EVERY child row; the
// editable column is only set on the parent. Always prefer the informational one.
const campOf = (r) => str(r["Campaign name (Informational only)"]) || str(r["Campaign name"]);
const groupOf = (r) => str(r["Ad group name (Informational only)"]) || str(r["Ad group name"]);
const pfOf = (r) => str(r["Portfolio name (Informational only)"]);
const exprOf = (r) =>
  str(r["Resolved product targeting expression (Informational only)"]) ||
  str(r["Product targeting expression"]);

const CURRENCY_CODE = { GBP: "£", EUR: "€", USD: "$", JPY: "¥", CAD: "$", AUD: "$" };

const metrics = (r) => ({
  impressions: num(r["Impressions"]),
  clicks: num(r["Clicks"]),
  spend: num(r["Spend"]),
  sales: num(r["Sales"]),
  orders: num(r["Orders"]),
});

// ---------- main ----------

/**
 * @param {Buffer} buffer uploaded .xlsx bulk file
 * @returns {object} parsed — { sp_search_term, sp_targeting, advertised_product,
 *                              placement, sb?, sd?, negatives, campaigns, currency }
 */
export function parseBulkWorkbook(buffer) {
  let wb;
  try {
    wb = XLSX.read(buffer, { type: "buffer" });
  } catch {
    throw new ParseError("UNREADABLE", "We couldn't read that file. Please upload the original .xlsx bulk file from Amazon.");
  }

  const spRows = sheetRows(wb, "Sponsored Products Campaigns");
  const stRows = sheetRows(wb, "SP Search Term Report");

  // Is this actually a bulk file? Give a useful error, not a cryptic one.
  if (!spRows.length && !stRows.length) {
    throw new ParseError(
      "NOT_A_BULK_FILE",
      "That doesn't look like an Amazon bulk file. In Seller Central go to Sponsored ads → Bulk operations, create a bulk file for the last 30 or 60 days, and upload the .xlsx you get."
    );
  }
  if (!stRows.length) {
    throw new ParseError(
      "NO_SEARCH_TERMS",
      "Your bulk file has no Sponsored Products search-term rows. When you create the bulk file, tick \"Include search term report\" and choose a date range with delivery."
    );
  }

  const byEntity = (e) => spRows.filter((r) => str(r.Entity) === e);

  // ---- sp_targeting: Keyword + Product targeting ----
  const keywords = byEntity("Keyword").map((r) => {
    const targeting = str(r["Keyword text"]);
    return {
      campaign: campOf(r), adGroup: groupOf(r),
      targeting: targeting.toLowerCase(),
      matchClass: classifyTarget(targeting, r["Match type"]),
      bid: num(r["Bid"]), state: str(r["State"]),
      ...metrics(r),
    };
  });
  const productTargets = byEntity("Product targeting").map((r) => {
    const targeting = exprOf(r);
    return {
      campaign: campOf(r), adGroup: groupOf(r),
      targeting: targeting.toLowerCase(),
      matchClass: classifyTarget(targeting, r["Match type"]),
      bid: num(r["Bid"]), state: str(r["State"]),
      ...metrics(r),
    };
  });
  const spTargeting = [...keywords, ...productTargets].filter((r) => r.targeting);

  // ---- sp_search_term (required) ----
  const spSearchTerm = stRows
    .map((r) => {
      const targeting = str(r["Keyword text"]) || exprOf(r);
      return {
        campaign: campOf(r), adGroup: groupOf(r),
        targeting,
        matchClass: classifyTarget(targeting, r["Match type"]),
        searchTerm: str(r["Customer search term"]).toLowerCase(),
        ...metrics(r),
        units: num(r["Units"]),
      };
    })
    .filter((r) => r.searchTerm);

  if (!spSearchTerm.length) {
    throw new ParseError("NO_DATA_ROWS", "Your bulk file's search-term sheet has headers but no data. Check the date range you exported.");
  }

  // ---- advertised_product (ASIN section) ----
  const advertised = byEntity("Product ad")
    .map((r) => ({
      campaign: campOf(r), adGroup: groupOf(r),
      sku: str(r["SKU"]),
      asin: str(r["ASIN (Informational only)"] || r["ASIN"]).toUpperCase(),
      ...metrics(r),
      units: num(r["Units"]),
    }))
    .filter((r) => r.asin);

  // ---- placement ----
  const placement = byEntity("Bidding adjustment")
    .filter((r) => str(r["Placement"]))
    .map((r) => ({
      campaign: campOf(r),
      placement: normalisePlacement(r["Placement"]),
      placementRaw: str(r["Placement"]),
      strategy: str(r["Bidding strategy"]),
      modifierPct: num(r["Percentage"]),
      ...metrics(r),
    }));

  // ---- existing negatives (informational: avoids recommending duplicates) ----
  const negatives = byEntity("Negative keyword").map((r) => ({
    campaign: campOf(r), adGroup: groupOf(r),
    keyword: str(r["Keyword text"]).toLowerCase(),
    matchType: str(r["Match type"]),
  }));

  // ---- campaign config ----
  const campaigns = byEntity("Campaign").map((r) => ({
    campaign: campOf(r),
    portfolio: pfOf(r),
    targetingType: str(r["Targeting type"]),
    strategy: str(r["Bidding strategy"]),
    dailyBudget: num(r["Daily budget"]),
    state: str(r["State"]) || str(r["Campaign state (Informational only)"]),
    ...metrics(r),
  }));

  // ---- SB / SD: live Campaign entity rows only (bulk includes "Draft campaign") ----
  const liveCampaigns = (rows) =>
    rows
      .filter((r) => str(r.Entity) === "Campaign")
      .map((r) => ({ campaign: campOf(r), state: str(r["State"]), ...metrics(r) }));

  const sb = liveCampaigns(sheetRows(wb, "Sponsored Brands campaigns"));
  const sd = liveCampaigns(sheetRows(wb, "Sponsored Display campaigns"));

  // ---- currency: only the Portfolios sheet carries a currency code ----
  let currency = null;
  for (const r of sheetRows(wb, "Portfolios")) {
    const code = str(r["Budget currency code"]).toUpperCase();
    if (code && CURRENCY_CODE[code]) { currency = CURRENCY_CODE[code]; break; }
  }

  const parsed = {
    sp_search_term: { records: spSearchTerm, currency },
    sp_targeting: { records: spTargeting },
  };
  if (advertised.length) parsed.advertised_product = { records: advertised, currency };
  if (placement.length) parsed.placement = { records: placement };
  // Only attach SB/SD when they actually delivered — an all-zero row set would
  // drag the ad-mix benchmark against an account that simply isn't running them.
  if (sb.some((r) => r.spend > 0 || r.sales > 0)) parsed.sb = { records: sb };
  if (sd.some((r) => r.spend > 0 || r.sales > 0)) parsed.sd = { records: sd };
  parsed.negatives = { records: negatives };
  parsed.campaigns = { records: campaigns };

  return parsed;
}

export default parseBulkWorkbook;
