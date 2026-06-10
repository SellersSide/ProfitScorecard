// parsers.js — one parser per report type. Each returns canonical records.
// All parsers are header-alias driven (see common.js). Aliases are normalised
// (lowercase, parentheticals stripped, non-alphanumerics removed).

import { resolveColumns, num, detectCurrency, ParseError } from "./common.js";

// ---------- targeting / match-type classification ----------

const AUTO_TARGETS = new Set(["closematch", "loosematch", "complements", "substitutes", "*"]);

export function classifyTarget(targeting, matchTypeRaw) {
  const t = String(targeting ?? "").toLowerCase().trim();
  const mt = String(matchTypeRaw ?? "").toLowerCase().trim();
  if (t.startsWith("asin") || t.startsWith("category") || t.startsWith("b0") && t.length === 10) return "product_targets";
  const tNorm = t.replace(/[^a-z*]/g, "");
  if (AUTO_TARGETS.has(tNorm)) return "auto";
  if (mt.includes("exact")) return "exact";
  if (mt.includes("phrase")) return "phrase";
  if (mt.includes("broad")) return "broad";
  if (mt === "-" || mt === "" || mt === "—") return "auto";
  return "broad"; // conservative default
}

// ---------- column specs ----------

const ADS_COMMON = {
  campaign: ["campaignname", "campaign"],
  adGroup: ["adgroupname", "adgroup"],
  impressions: ["impressions"],
  clicks: ["clicks"],
  spend: ["spend", "cost"],
};

const SP_SEARCH_TERM_SPEC = {
  ...ADS_COMMON,
  targeting: ["targeting"],
  matchType: ["matchtype"],
  searchTerm: ["customersearchterm", "searchterm"],
  sales: ["7daytotalsales", "totalsales", "sales"],
  orders: ["7daytotalorders", "totalorders", "orders"],
  units: ["7daytotalunits", "totalunits", "units"],
};

const SB_SEARCH_TERM_SPEC = {
  ...ADS_COMMON,
  targeting: ["targeting"],
  matchType: ["matchtype"],
  searchTerm: ["customersearchterm", "searchterm"],
  sales: ["14daytotalsales", "attributedsales14d", "totalsales", "sales"],
  orders: ["14daytotalorders", "14daytotalordersunits", "attributedconversions14d", "totalorders", "orders"],
};

const SP_TARGETING_SPEC = {
  ...ADS_COMMON,
  targeting: ["targeting"],
  matchType: ["matchtype"],
  sales: ["7daytotalsales", "totalsales", "sales"],
  orders: ["7daytotalorders", "totalorders", "orders"],
};

const SD_TARGETING_SPEC = {
  ...ADS_COMMON,
  targeting: ["targeting"],
  sales: ["14daytotalsales", "attributedsales14d", "totalsales", "sales"],
  orders: ["14daytotalorders", "attributedconversions14d", "totalorders", "orders"],
};

const BUDGET_SPEC = {
  campaign: ["campaignname", "campaign", "campaigns"],
  status: ["status"],
  avgTimeInBudget: ["averagetimeinbudget", "avgtimeinbudget"],
  estMissedSales: ["estimatedmissedsales"],
  estMissedSalesMin: ["estimatedmissedsalesrangemin"],
  estMissedSalesMax: ["estimatedmissedsalesrangemax"],
  estMissedClicks: ["estimatedmissedclicks"],
  currentBudget: ["currentbudget", "dailybudget", "budgetamount", "budget"],
  recommendedBudget: ["recommendedbudget", "suggestedbudget"],
  sales: ["7daytotalsales", "totalsales", "sales"],
};

const ADVERTISED_PRODUCT_SPEC = {
  ...ADS_COMMON,
  sku: ["advertisedsku"],
  asin: ["advertisedasin"],
  sales: ["7daytotalsales", "14daytotalsales", "totalsales", "sales"],
  orders: ["7daytotalorders", "14daytotalorders", "totalorders", "orders"],
  units: ["7daytotalunits", "totalunits", "units"],
};

const PLACEMENT_SPEC = {
  ...ADS_COMMON,
  placement: ["placement"],
  strategy: ["biddingstrategy", "campaignbiddingstrategy"],
  sales: ["7daytotalsales", "14daytotalsales", "totalsales", "sales"],
  orders: ["7daytotalorders", "14daytotalorders", "totalorders", "orders"],
};

const BUSINESS_SPEC = {
  asin: ["childasin", "asin"],
  parentAsin: ["parentasin"],
  title: ["title", "productname", "itemname"],
  sessions: ["sessions", "sessionstotal"],
  pageViews: ["pageviews", "pageviewstotal"],
  buyBoxPct: ["featuredofferbuyboxpercentage", "buyboxpercentage", "featuredoffer"],
  unitsOrdered: ["unitsordered"],
  sales: ["orderedproductsales"],
  totalOrderItems: ["totalorderitems"],
};

const SQP_SPEC = {
  query: ["searchquery"],
  volume: ["searchqueryvolume"],
  impTotal: ["impressionstotalcount", "impressionstotal"],
  impBrand: ["impressionsbrandcount"],
  impBrandPct: ["impressionsbrandshare"],
  clickTotal: ["clickstotalcount", "clickstotal"],
  clickRatePct: ["clicksclickrate", "clickrate"],
  clickBrand: ["clicksbrandcount"],
  clickBrandPct: ["clicksbrandshare"],
  purchTotal: ["purchasestotalcount", "purchasestotal"],
  purchRatePct: ["purchasespurchaserate", "purchaserate"],
  purchBrand: ["purchasesbrandcount"],
  purchBrandPct: ["purchasesbrandshare"],
};

const REPEAT_SPEC = {
  asin: ["asin"],
  title: ["title", "producttitle"],
  orders: ["orders", "totalorders"],
  uniqueCustomers: ["uniquecustomers", "customers"],
  repeatCustomersPct: ["repeatcustomerspercentage", "repeatcustomers", "repeatpurchasepercentage", "repeatorderspercentage"],
  repeatSales: ["repeatorderedproductsales", "repeatpurchasesales"],
};

// ---------- generic row mapper ----------

function mapRows(table, spec, required, type, filename) {
  const { cols, missing } = resolveColumns(table.headers, spec, required);
  if (missing.length) {
    throw new ParseError(
      "MISSING_COLUMNS",
      `"${filename}" doesn't look like a complete ${type} report — missing: ${missing.join(", ")}. Make sure you export the standard report without removing columns.`
    );
  }
  const get = (row, field) => (cols[field] ? row[cols[field]] : "");
  return { cols, get };
}

// ---------- parsers ----------

export function parseSpSearchTerm(table, filename) {
  const { get } = mapRows(table, SP_SEARCH_TERM_SPEC, ["searchTerm", "matchType", "spend"], "SP Search Term", filename);
  const records = table.rows.map((r) => ({
    campaign: String(get(r, "campaign") ?? "").trim(),
    adGroup: String(get(r, "adGroup") ?? "").trim(),
    targeting: String(get(r, "targeting") ?? "").trim(),
    matchClass: classifyTarget(get(r, "targeting"), get(r, "matchType")),
    searchTerm: String(get(r, "searchTerm") ?? "").trim().toLowerCase(),
    impressions: num(get(r, "impressions")),
    clicks: num(get(r, "clicks")),
    spend: num(get(r, "spend")),
    sales: num(get(r, "sales")),
    orders: num(get(r, "orders")),
    units: num(get(r, "units")),
  })).filter((r) => r.searchTerm);
  return { records, currency: detectCurrency(table.rows, table.headers) };
}

export function parseSbSearchTerm(table, filename) {
  const { get } = mapRows(table, SB_SEARCH_TERM_SPEC, ["searchTerm", "spend"], "SB Search Term", filename);
  const records = table.rows.map((r) => ({
    campaign: String(get(r, "campaign") ?? "").trim(),
    searchTerm: String(get(r, "searchTerm") ?? "").trim().toLowerCase(),
    matchClass: classifyTarget(get(r, "targeting"), get(r, "matchType")),
    impressions: num(get(r, "impressions")),
    clicks: num(get(r, "clicks")),
    spend: num(get(r, "spend")),
    sales: num(get(r, "sales")),
    orders: num(get(r, "orders")),
  })).filter((r) => r.searchTerm);
  return { records, currency: detectCurrency(table.rows, table.headers) };
}

export function parseSpTargeting(table, filename) {
  const { get } = mapRows(table, SP_TARGETING_SPEC, ["targeting", "spend"], "SP Targeting", filename);
  const records = table.rows.map((r) => ({
    campaign: String(get(r, "campaign") ?? "").trim(),
    adGroup: String(get(r, "adGroup") ?? "").trim(),
    targeting: String(get(r, "targeting") ?? "").trim().toLowerCase(),
    matchClass: classifyTarget(get(r, "targeting"), get(r, "matchType")),
    impressions: num(get(r, "impressions")),
    clicks: num(get(r, "clicks")),
    spend: num(get(r, "spend")),
    sales: num(get(r, "sales")),
    orders: num(get(r, "orders")),
  })).filter((r) => r.targeting);
  return { records };
}

export function parseSdTargeting(table, filename) {
  const { get } = mapRows(table, SD_TARGETING_SPEC, ["spend"], "SD Targeting", filename);
  const records = table.rows.map((r) => ({
    campaign: String(get(r, "campaign") ?? "").trim(),
    targeting: String(get(r, "targeting") ?? "").trim(),
    impressions: num(get(r, "impressions")),
    clicks: num(get(r, "clicks")),
    spend: num(get(r, "spend")),
    sales: num(get(r, "sales")),
    orders: num(get(r, "orders")),
  }));
  return { records };
}

export function parseBudget(table, filename) {
  const { get } = mapRows(table, BUDGET_SPEC, ["campaign"], "Budget", filename);
  const records = table.rows.map((r) => {
    const explicit = num(get(r, "estMissedSales"));
    const min = num(get(r, "estMissedSalesMin"));
    const max = num(get(r, "estMissedSalesMax"));
    return {
      campaign: String(get(r, "campaign") ?? "").trim(),
      status: String(get(r, "status") ?? "").trim().toUpperCase(),
      avgTimeInBudget: num(get(r, "avgTimeInBudget")), // %
      estMissedSales: explicit || (min + max) / 2, // midpoint when only range given
      estMissedClicks: num(get(r, "estMissedClicks")),
      currentBudget: num(get(r, "currentBudget")),
      recommendedBudget: num(get(r, "recommendedBudget")),
      sales: num(get(r, "sales")),
    };
  }).filter((r) => r.campaign && (!r.status || r.status === "ENABLED"));
  return { records };
}

export function parseAdvertisedProduct(table, filename) {
  const { get } = mapRows(table, ADVERTISED_PRODUCT_SPEC, ["asin", "spend"], "Advertised Product", filename);
  const records = table.rows.map((r) => ({
    campaign: String(get(r, "campaign") ?? "").trim(),
    adGroup: String(get(r, "adGroup") ?? "").trim(),
    sku: String(get(r, "sku") ?? "").trim(),
    asin: String(get(r, "asin") ?? "").trim().toUpperCase(),
    impressions: num(get(r, "impressions")),
    clicks: num(get(r, "clicks")),
    spend: num(get(r, "spend")),
    sales: num(get(r, "sales")),
    orders: num(get(r, "orders")),
    units: num(get(r, "units")),
  })).filter((r) => r.asin);
  return { records, currency: detectCurrency(table.rows, table.headers) };
}

const PLACEMENT_MAP = [
  [/top of search|placementtop|top-of-search/i, "top_of_search"],
  [/product page|detail page/i, "product_pages"],
  [/rest of search|other/i, "rest_of_search"],
];
export function normalisePlacement(p) {
  const s = String(p ?? "");
  for (const [re, val] of PLACEMENT_MAP) if (re.test(s)) return val;
  return "rest_of_search";
}

export function parsePlacement(table, filename) {
  const { get } = mapRows(table, PLACEMENT_SPEC, ["placement", "spend"], "Placement", filename);
  const records = table.rows.map((r) => ({
    campaign: String(get(r, "campaign") ?? "").trim(),
    placement: normalisePlacement(get(r, "placement")),
    placementRaw: String(get(r, "placement") ?? "").trim(),
    strategy: String(get(r, "strategy") ?? "").trim(),
    impressions: num(get(r, "impressions")),
    clicks: num(get(r, "clicks")),
    spend: num(get(r, "spend")),
    sales: num(get(r, "sales")),
    orders: num(get(r, "orders")),
  }));
  return { records };
}

export function parseBusinessReport(table, filename) {
  const { get } = mapRows(table, BUSINESS_SPEC, ["asin", "sales"], "Business Report", filename);
  const records = table.rows.map((r) => ({
    asin: String(get(r, "asin") ?? "").trim().toUpperCase(),
    title: String(get(r, "title") ?? "").trim(),
    sessions: num(get(r, "sessions")),
    pageViews: num(get(r, "pageViews")),
    buyBoxPct: num(get(r, "buyBoxPct")),
    unitsOrdered: num(get(r, "unitsOrdered")),
    sales: num(get(r, "sales")),
  })).filter((r) => r.asin);
  return { records, currency: detectCurrency(table.rows, table.headers) };
}

export function parseSqp(table, filename) {
  const { get } = mapRows(table, SQP_SPEC, ["query", "volume"], "Search Query Performance", filename);
  // SQP exports carry the brand in a metadata line above the header: Brand=["Hayabusa"]
  let brandHint = null;
  for (const cell of table.preHeader ?? []) {
    const m = /brand\s*=\s*\[?"?([^"\],]+)/i.exec(cell);
    if (m) { brandHint = m[1].trim().toLowerCase(); break; }
  }
  const records = table.rows.map((r) => ({
    query: String(get(r, "query") ?? "").trim().toLowerCase(),
    volume: num(get(r, "volume")),
    impTotal: num(get(r, "impTotal")),
    impBrand: num(get(r, "impBrand")),
    impBrandPct: num(get(r, "impBrandPct")),
    clickTotal: num(get(r, "clickTotal")),
    clickRatePct: num(get(r, "clickRatePct")),
    clickBrand: num(get(r, "clickBrand")),
    clickBrandPct: num(get(r, "clickBrandPct")),
    purchTotal: num(get(r, "purchTotal")),
    purchRatePct: num(get(r, "purchRatePct")),
    purchBrand: num(get(r, "purchBrand")),
    purchBrandPct: num(get(r, "purchBrandPct")),
  })).filter((r) => r.query);
  return { records, brandHint };
}

export function parseRepeatPurchase(table, filename) {
  const { get } = mapRows(table, REPEAT_SPEC, ["asin"], "Repeat Purchase", filename);
  const records = table.rows.map((r) => ({
    asin: String(get(r, "asin") ?? "").trim().toUpperCase(),
    title: String(get(r, "title") ?? "").trim(),
    orders: num(get(r, "orders")),
    uniqueCustomers: num(get(r, "uniqueCustomers")),
    repeatCustomersPct: num(get(r, "repeatCustomersPct")),
    repeatSales: num(get(r, "repeatSales")),
  })).filter((r) => r.asin);
  return { records };
}

export const PARSERS = {
  advertised_product: parseAdvertisedProduct,
  sp_search_term: parseSpSearchTerm,
  sp_targeting: parseSpTargeting,
  sb_search_term: parseSbSearchTerm,
  sd_targeting: parseSdTargeting,
  budget: parseBudget,
  placement: parsePlacement,
  business_report: parseBusinessReport,
  sqp: parseSqp,
  repeat_purchase: parseRepeatPurchase,
};
