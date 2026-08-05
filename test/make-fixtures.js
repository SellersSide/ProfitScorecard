// make-fixtures.js — synthetic Amazon BULK workbook for the test brand "Alpkit"
// (fictional outdoor gear brand, UK marketplace). Sheet names, the Entity column
// and header strings mirror a real bulk export.
//
// The search-term rows are deliberately identical to the v1 report fixtures so the
// hand-computed assertions in test.js still hold after the move to bulk-only.

import XLSX from "xlsx";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
fs.mkdirSync(dir, { recursive: true });

// ---------- column sets (subset of a real bulk file, in real header wording) ----------
const SP_COLS = [
  "Product", "Entity", "Operation", "Campaign ID", "Ad group ID", "Portfolio ID",
  "Campaign name", "Ad group name",
  "Campaign name (Informational only)", "Ad group name (Informational only)",
  "Portfolio name (Informational only)",
  "Targeting type", "State", "Campaign state (Informational only)",
  "Daily budget", "SKU", "ASIN (Informational only)",
  "Bid", "Keyword text", "Match type", "Bidding strategy", "Placement", "Percentage",
  "Product targeting expression", "Resolved product targeting expression (Informational only)",
  "Impressions", "Clicks", "Spend", "Sales", "Orders", "Units",
];

const ST_COLS = [
  "Product", "Campaign ID", "Ad group ID",
  "Campaign name (Informational only)", "Ad group name (Informational only)",
  "Portfolio name (Informational only)", "State", "Campaign state (Informational only)",
  "Bid", "Keyword text", "Match type",
  "Product targeting expression", "Resolved product targeting expression (Informational only)",
  "Customer search term", "Impressions", "Clicks", "Spend", "Sales", "Orders", "Units",
];

const OTHER_COLS = [
  "Product", "Entity", "Operation", "Campaign ID",
  "Campaign name", "Campaign name (Informational only)",
  "State", "Campaign state (Informational only)", "Budget",
  "Impressions", "Clicks", "Spend", "Sales", "Orders", "Units",
];

const PF_COLS = [
  "Product", "Entity", "Operation", "Portfolio ID", "Portfolio name",
  "Budget amount", "Budget currency code", "Budget policy",
  "State (Informational only)", "In Budget (Informational only)",
];

const row = (cols, obj) => {
  const r = {};
  for (const c of cols) r[c] = obj[c] ?? "";
  return r;
};

// ---------- search-term rows (identical data to the v1 fixture) ----------
// [campaign, adGroup, keywordText, matchType, resolvedExpr, searchTerm, imp, clicks, spend, sales, orders, units]
const AUTO = "close-match";
const PT_EXPR = 'asin="B08XYZABC1"';

const stData = [
  // brand exact — efficient
  ["Alpkit | Brand | Exact", "Brand", "alpkit", "Exact", "", "alpkit", 12000, 850, 212.50, 4250.00, 170, 180],
  ["Alpkit | Brand | Exact", "Brand", "alpkit sleeping bag", "Exact", "", "alpkit sleeping bag", 3500, 210, 73.50, 1890.00, 63, 65],
  // non-brand exact winners
  ["NB | Exact | Sleeping", "Sleep", "down sleeping bag", "Exact", "", "down sleeping bag", 8000, 320, 288.00, 1440.00, 36, 38],
  ["NB | Exact | Sleeping", "Sleep", "3 season sleeping bag", "Exact", "", "3 season sleeping bag", 5200, 180, 162.00, 810.00, 18, 19],
  // broad converting 3+ orders but NOT in exact => harvest candidates
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "lightweight sleeping bag backpacking", 4100, 160, 176.00, 640.00, 16, 16],
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "compact sleeping bag camping", 2900, 120, 126.00, 450.00, 9, 9],
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "winter sleeping bag extreme cold", 2100, 85, 110.50, 330.00, 6, 6],
  ["Auto | All", "Auto", "", "", AUTO, "ultralight quilt camping", 1500, 60, 54.00, 225.00, 5, 5],
  ["Auto | All", "Auto", "", "", AUTO, "bivvy bag waterproof", 1100, 40, 32.00, 140.00, 4, 4],
  // 2-order bucket
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "sleeping bag liner silk", 900, 35, 28.00, 80.00, 2, 2],
  ["Auto | All", "Auto", "", "", AUTO, "camping quilt double", 800, 30, 27.00, 90.00, 2, 2],
  // 1-order bucket
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "emergency sleeping bag", 700, 25, 17.50, 35.00, 1, 1],
  ["Auto | All", "Auto", "", "", AUTO, "down quilt", 600, 22, 19.80, 45.00, 1, 1],
  // duplicates: same term converting in 3 campaigns
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "down sleeping bag", 3000, 110, 99.00, 396.00, 9, 9],
  ["Auto | All", "Auto", "", "", AUTO, "down sleeping bag", 2000, 75, 82.50, 247.50, 5, 5],
  // wasted spend: zero-order, >=10 clicks (negative candidates)
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "sleeping bag for dogs", 2500, 95, 85.50, 0, 0, 0],
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "baby sleeping bag", 3100, 140, 119.00, 0, 0, 0],
  ["Auto | All", "Auto", "", "", AUTO, "sleeping bag storage sack", 1200, 45, 33.75, 0, 0, 0],
  ["Auto | All", "Auto", "", "", AUTO, "hammock with mosquito net", 950, 38, 41.80, 0, 0, 0],
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", "sleeping bag wash bag", 600, 18, 12.60, 0, 0, 0],
  // wasted but under the 10-click threshold (must NOT be a negative candidate)
  ["Auto | All", "Auto", "", "", AUTO, "camping pillow", 400, 8, 6.40, 0, 0, 0],
  // product-targeting row
  ["NB | PT | Comp", "PT", "", "", PT_EXPR, "b08xyzabc1", 2200, 66, 59.40, 237.60, 6, 6],
];

function searchTermSheet() {
  return stData.map(([c, ag, kw, mt, expr, term, imp, clk, spend, sales, orders, units]) =>
    row(ST_COLS, {
      Product: "Sponsored Products",
      "Campaign name (Informational only)": c,
      "Ad group name (Informational only)": ag,
      "Portfolio name (Informational only)": "Main",
      State: "enabled",
      "Campaign state (Informational only)": "enabled",
      "Keyword text": kw,
      "Match type": mt,
      "Resolved product targeting expression (Informational only)": expr,
      "Customer search term": term,
      Impressions: imp, Clicks: clk, Spend: spend, Sales: sales, Orders: orders, Units: units,
    })
  );
}

// ---------- SP Campaigns sheet: Entity-typed config + performance ----------
const campaigns = [
  ["Alpkit | Brand | Exact", "Manual", 10],
  ["NB | Exact | Sleeping", "Manual", 15],
  ["NB | Broad | Sleeping", "Manual", 20],
  ["Auto | All", "Auto", 8],
  ["NB | PT | Comp", "Manual", 6],
];

// Existing targets. 4 exact keywords already live => 5 of the 9 non-ASIN b3 terms
// remain as harvest candidates. The PT expression already covers B08XYZABC1, so
// bulk correctly suppresses a product-target recommendation for it.
const targets = [
  ["Alpkit | Brand | Exact", "Brand", "alpkit", "Exact", "", 0.45],
  ["Alpkit | Brand | Exact", "Brand", "alpkit sleeping bag", "Exact", "", 0.40],
  ["NB | Exact | Sleeping", "Sleep", "down sleeping bag", "Exact", "", 0.90],
  ["NB | Exact | Sleeping", "Sleep", "3 season sleeping bag", "Exact", "", 0.85],
  ["NB | Broad | Sleeping", "Sleep", "sleeping bag", "Broad", "", 0.75],
  ["NB | PT | Comp", "PT", "", "", PT_EXPR, 0.80],
];

const productAds = [
  ["Alpkit | Brand | Exact", "Brand", "ALP-SH500", "B0CHILD001", 1000, 6000, 145],
  ["NB | Exact | Sleeping", "Sleep", "ALP-SH700", "B0CHILD002", 900, 3000, 72],
  ["NB | Broad | Sleeping", "Sleep", "ALP-CC-QLT", "B0CHILD003", 800, 1600, 38],
  ["Auto | All", "Auto", "ALP-HUNKA", "B0CHILD004", 100, 0, 0],
];

const placements = [
  ["NB | Exact | Sleeping", "Placement Top", 3000, 140, 154.00, 693.00, 17],
  ["NB | Exact | Sleeping", "Placement rest of search", 7000, 260, 208.00, 1040.00, 26],
  ["NB | Exact | Sleeping", "Placement product page", 4200, 100, 88.00, 264.00, 8],
  ["NB | Broad | Sleeping", "Placement Top", 2500, 90, 108.00, 270.00, 7],
  ["NB | Broad | Sleeping", "Placement rest of search", 9000, 310, 279.00, 837.00, 21],
  ["NB | Broad | Sleeping", "Placement product page", 5100, 120, 96.00, 192.00, 5],
];

function spCampaignSheet() {
  const out = [];
  for (const [name, ttype, budget] of campaigns) {
    out.push(row(SP_COLS, {
      Product: "Sponsored Products", Entity: "Campaign",
      "Campaign name": name, "Campaign name (Informational only)": name,
      "Portfolio name (Informational only)": "Main",
      "Targeting type": ttype, State: "enabled", "Campaign state (Informational only)": "enabled",
      "Daily budget": budget, "Bidding strategy": "Dynamic bids - down only",
    }));
  }
  for (const [c, ag, kw, mt, expr, bid] of targets) {
    out.push(row(SP_COLS, {
      Product: "Sponsored Products", Entity: kw ? "Keyword" : "Product targeting",
      "Campaign name (Informational only)": c, "Ad group name (Informational only)": ag,
      "Portfolio name (Informational only)": "Main",
      State: "enabled", "Campaign state (Informational only)": "enabled",
      Bid: bid, "Keyword text": kw, "Match type": mt,
      "Resolved product targeting expression (Informational only)": expr,
    }));
  }
  for (const [c, ag, sku, asin, spend, sales, orders] of productAds) {
    out.push(row(SP_COLS, {
      Product: "Sponsored Products", Entity: "Product ad",
      "Campaign name (Informational only)": c, "Ad group name (Informational only)": ag,
      "Portfolio name (Informational only)": "Main",
      State: "enabled", "Campaign state (Informational only)": "enabled",
      SKU: sku, "ASIN (Informational only)": asin,
      Impressions: 0, Clicks: 0, Spend: spend, Sales: sales, Orders: orders, Units: orders,
    }));
  }
  for (const [c, plc, imp, clk, spend, sales, orders] of placements) {
    out.push(row(SP_COLS, {
      Product: "Sponsored Products", Entity: "Bidding adjustment",
      "Campaign name (Informational only)": c,
      "Portfolio name (Informational only)": "Main",
      "Bidding strategy": "Dynamic bids - down only", Placement: plc, Percentage: 0,
      Impressions: imp, Clicks: clk, Spend: spend, Sales: sales, Orders: orders,
    }));
  }
  // pre-existing negatives (informational — proves they are captured)
  for (const kw of ["baby sleeping bag", "sleeping bag for dogs"]) {
    out.push(row(SP_COLS, {
      Product: "Sponsored Products", Entity: "Negative keyword",
      "Campaign name (Informational only)": "NB | Broad | Sleeping",
      "Ad group name (Informational only)": "Sleep",
      State: "enabled", "Keyword text": kw, "Match type": "Negative exact",
    }));
  }
  return out;
}

// ---------- SB / SD ----------
function sbSheet() {
  return [
    row(OTHER_COLS, {
      Product: "Sponsored Brands", Entity: "Campaign", "Campaign name": "SB | Brand Video",
      "Campaign name (Informational only)": "SB | Brand Video", State: "enabled",
      Budget: 40, Impressions: 9000, Clicks: 420, Spend: 189.00, Sales: 2310.00, Orders: 66, Units: 68,
    }),
    row(OTHER_COLS, {
      Product: "Sponsored Brands", Entity: "Campaign", "Campaign name": "SB | NB | Sleeping",
      "Campaign name (Informational only)": "SB | NB | Sleeping", State: "enabled",
      Budget: 35, Impressions: 10000, Clicks: 300, Spend: 354.00, Sales: 816.00, Orders: 19, Units: 19,
    }),
    // a draft must be ignored by the parser
    row(OTHER_COLS, {
      Product: "Sponsored Brands", Entity: "Draft campaign", "Campaign name": "SB | Draft",
      "Campaign name (Informational only)": "SB | Draft", State: "draft",
      Impressions: 0, Clicks: 0, Spend: 0, Sales: 0, Orders: 0, Units: 0,
    }),
  ];
}

function sdSheet() {
  return [
    row(OTHER_COLS, {
      Product: "Sponsored Display", Entity: "Campaign", "Campaign name": "SD | Retarget",
      "Campaign name (Informational only)": "SD | Retarget", State: "enabled",
      Budget: 25, Impressions: 52000, Clicks: 310, Spend: 217.00, Sales: 465.00, Orders: 11, Units: 11,
    }),
    row(OTHER_COLS, {
      Product: "Sponsored Display", Entity: "Campaign", "Campaign name": "SD | Comp ASINs",
      "Campaign name (Informational only)": "SD | Comp ASINs", State: "enabled",
      Budget: 15, Impressions: 18000, Clicks: 95, Spend: 76.00, Sales: 152.00, Orders: 4, Units: 4,
    }),
  ];
}

function pfSheet() {
  return [
    row(PF_COLS, {
      Product: "Portfolios", Entity: "Portfolio", "Portfolio ID": "40913882696935",
      "Portfolio name": "Main", "Budget currency code": "GBP", "Budget policy": "No cap",
      "State (Informational only)": "enabled", "In Budget (Informational only)": "In Budget",
    }),
  ];
}

// ---------- write ----------
function write(file, sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows, cols] of sheets) {
    const ws = XLSX.utils.json_to_sheet(rows, { header: cols });
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  XLSX.writeFile(wb, path.join(dir, file));
}

// full account: SP + SB + SD + placements + product ads
write("Bulk_Export.xlsx", [
  ["Portfolios", pfSheet(), PF_COLS],
  ["Sponsored Products Campaigns", spCampaignSheet(), SP_COLS],
  ["Sponsored Brands campaigns", sbSheet(), OTHER_COLS],
  ["Sponsored Display campaigns", sdSheet(), OTHER_COLS],
  ["SP Search Term Report", searchTermSheet(), ST_COLS],
]);

// minimal account: SP search terms + targets only (no ads/placements/SB/SD)
write("Bulk_Export_minimal.xlsx", [
  ["Sponsored Products Campaigns",
    spCampaignSheet().filter((r) => ["Campaign", "Keyword", "Product targeting"].includes(r.Entity)),
    SP_COLS],
  ["SP Search Term Report", searchTermSheet(), ST_COLS],
]);

// not a bulk file at all (error-path test)
write("Not_A_Bulk_File.xlsx", [["Sheet1", [{ a: 1, b: 2 }], ["a", "b"]]]);

console.log("bulk fixtures written to", dir);
