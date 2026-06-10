// aggregate.js — builds the audit JSON from parsed report records.
// Logic ported from the audit dashboard skill; benchmarks identical.

import { r2, r0, pct, acos } from "./common.js";
import { scoreAudit, SECTION_WEIGHTS } from "./scoring.js";

export const BENCHMARKS = {
  adMix: { sp: 65, sb: 27.5, sd: 7.5 },          // % of total ad sales
  budgetLimitedFlagPct: 20,
  budgetUpliftPct: 20,                            // heuristic when missed sales absent
  ncSpendMaxPct: 30,                              // <15% for high spenders
  ncSpendMaxPctHigh: 15,
  highSpendThreshold: 150000,                     // monthly, account currency
  sqpImpShareLow: 4,                              // <=4% -> target = category avg, else x1.5
  organicTargetPct: 50,                           // 70% for high spenders
  organicTargetPctHigh: 70,
  repeatRateTarget: 25,
  harvestUpliftPct: 15,                           // projected uplift moving b3 terms to exact
  negativeMinClicks: 10,                          // >=10 clicks, 0 orders -> negative candidate

  // --- profit scorecard capture rates (conservative by design) ---
  wastedSpendRecoveryPct: 35,    // share of flagged negative spend realistically recoverable
  duplicateSavingPct: 15,        // share of duplicate-term spend saved by consolidation
  adMixCapturePct: 15,           // share of benchmark-mix gap capturable in ~90 days
  placementShiftPct: 10,         // share of weaker-placement spend shiftable to ToS
  portfolioRecoveryPct: 25,      // share of inefficient-ASIN spend recoverable
  sqpGapClosurePct: 25,          // share of the click→purchase share gap realistically winnable via ads
  sqpCapPctOfAdSales: 5,         // hard cap on SQP visibility estimate (directional data)
  savingsOverlapDiscountPct: 15, // wastedSpend & portfolio levers overlap; discount combined savings
  defaultMarginPct: 30,          // gross margin used for profit impact on sales increases
};

const outcome = (type, monthly, confidence, assumption) =>
  ({ type, monthly: r2(Math.max(0, monthly)), confidence, assumption });

// ---------- brand inference ----------

const STOPWORDS = new Set(("the a an and or for with of to in on at by from amazon prime pack set new best top".split(" ")));
const GENERIC = new Set(("sp sb sd auto exact broad phrase campaign adgroup group test main brand generic competitor research catchall catch all kw asin".split(" ")));

export function inferBrand(spRecords) {
  // Campaign tokens count ONCE PER UNIQUE CAMPAIGN — otherwise agency naming
  // conventions repeated on every row (e.g. "AMZPPC") swamp the real brand.
  const skip = (tok) => tok.length < 3 || STOPWORDS.has(tok) || GENERIC.has(tok) || /^\d+$/.test(tok) || /^b0[a-z0-9]{8}$/.test(tok);
  const termScore = new Map();
  for (const r of spRecords) {
    if (r.orders > 0) for (const t of r.searchTerm.split(/[^a-z0-9]+/)) {
      if (!skip(t)) termScore.set(t, (termScore.get(t) ?? 0) + r.orders);
    }
  }
  const campaignTokens = new Set();
  for (const c of new Set(spRecords.map((r) => r.campaign.toLowerCase()))) {
    for (const t of c.split(/[^a-z0-9]+/)) if (!skip(t)) campaignTokens.add(t);
  }
  // brand = highest-ordering search-term token that ALSO appears in campaign names
  const ranked = [...termScore.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked.find(([t]) => campaignTokens.has(t));
  if (!top) {
    // fall back to top term token alone, low confidence
    if (!ranked.length) return { value: null, confidence: 0, confirmed: false };
    return { value: ranked[0][0], confidence: 0.3, confirmed: false };
  }
  const idx = ranked.findIndex(([t]) => t === top[0]);
  const confidence = r2(Math.min(0.9, 0.75 - idx * 0.05 + Math.min(0.15, top[1] / 500)));
  return { value: top[0], confidence: Math.max(0.4, confidence), confirmed: false };
}

export const isBranded = (term, brand) => !!brand && term.includes(brand);

// ---------- section builders ----------

function sumBy(records, fields = ["spend", "sales", "orders", "clicks", "impressions"]) {
  const out = Object.fromEntries(fields.map((f) => [f, 0]));
  for (const r of records) for (const f of fields) out[f] += r[f] ?? 0;
  for (const f of fields) out[f] = r2(out[f]);
  return out;
}

export function buildWastedSpend(sp, brand, monthlySpend) {
  const zero = sp.filter((r) => r.orders === 0);
  const totalNcSpend = r2(zero.reduce((s, r) => s + r.spend, 0));
  const totalSpend = sp.reduce((s, r) => s + r.spend, 0);
  const benchmark = monthlySpend > BENCHMARKS.highSpendThreshold ? BENCHMARKS.ncSpendMaxPctHigh : BENCHMARKS.ncSpendMaxPct;

  // negative candidates: aggregate zero-order terms across campaigns
  const byTerm = new Map();
  for (const r of zero) {
    const e = byTerm.get(r.searchTerm) ?? { term: r.searchTerm, spend: 0, clicks: 0, campaigns: new Set(), matchTypes: new Set() };
    e.spend += r.spend; e.clicks += r.clicks;
    if (r.campaign) e.campaigns.add(r.campaign);
    e.matchTypes.add(r.matchClass);
    byTerm.set(r.searchTerm, e);
  }
  const negativeCandidates = [...byTerm.values()]
    .filter((e) => e.clicks >= BENCHMARKS.negativeMinClicks)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 50)
    .map((e) => ({ term: e.term, spend: r2(e.spend), clicks: e.clicks, campaigns: e.campaigns.size, matchTypes: [...e.matchTypes], branded: isBranded(e.term, brand) }));

  // duplicate converting terms across campaigns
  const convByTerm = new Map();
  for (const r of sp.filter((x) => x.orders > 0 && x.campaign)) {
    const e = convByTerm.get(r.searchTerm) ?? { term: r.searchTerm, campaigns: new Set(), spend: 0, acosList: [] };
    e.campaigns.add(r.campaign); e.spend += r.spend;
    if (r.sales > 0) e.acosList.push((r.spend / r.sales) * 100);
    convByTerm.set(r.searchTerm, e);
  }
  const duplicateTerms = [...convByTerm.values()]
    .filter((e) => e.campaigns.size >= 2)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 25)
    .map((e) => ({ term: e.term, campaignCount: e.campaigns.size, totalSpend: r2(e.spend), bestAcos: e.acosList.length ? r2(Math.min(...e.acosList)) : null, worstAcos: e.acosList.length ? r2(Math.max(...e.acosList)) : null }));

  const allNegCandidates = [...byTerm.values()].filter((e) => e.clicks >= BENCHMARKS.negativeMinClicks);
  const negSpend = allNegCandidates.reduce((s, e) => s + e.spend, 0);
  const dupSpendAll = [...convByTerm.values()].filter((e) => e.campaigns.size >= 2).reduce((s, e) => s + e.spend, 0);
  return {
    totalNcSpend,
    ncPctOfSpend: pct(totalNcSpend, totalSpend),
    benchmarkPct: benchmark,
    negativeCandidates,
    negativeCandidatesTotal: allNegCandidates.length,
    duplicateTerms,
    outcome: outcome("cost_saving", negSpend * (BENCHMARKS.wastedSpendRecoveryPct / 100), "high",
      `${BENCHMARKS.wastedSpendRecoveryPct}% of the ${"$"}${r0(negSpend).toLocaleString()} flagged zero-order spend recovered via negatives — some traffic shifts rather than disappears.`),
    duplicateOutcome: outcome("cost_saving", dupSpendAll * (BENCHMARKS.duplicateSavingPct / 100), "medium",
      `${BENCHMARKS.duplicateSavingPct}% of duplicate-term spend saved by consolidating each term into its best-performing campaign.`),
  };
}

export function buildConvertingTerms(sp, brand) {
  const byTerm = new Map();
  for (const r of sp.filter((x) => x.orders > 0)) {
    const e = byTerm.get(r.searchTerm) ?? { term: r.searchTerm, spend: 0, sales: 0, orders: 0, clicks: 0, matchClasses: new Set() };
    e.spend += r.spend; e.sales += r.sales; e.orders += r.orders; e.clicks += r.clicks;
    e.matchClasses.add(r.matchClass);
    byTerm.set(r.searchTerm, e);
  }
  const rows = [...byTerm.values()].map((e) => ({
    term: e.term, spend: r2(e.spend), sales: r2(e.sales), orders: e.orders, clicks: e.clicks,
    acos: acos(e.spend, e.sales), branded: isBranded(e.term, brand), matchClasses: [...e.matchClasses],
  })).sort((a, b) => b.sales - a.sales);
  return {
    b3: rows.filter((x) => x.orders >= 3),
    b2: rows.filter((x) => x.orders === 2),
    b1: rows.filter((x) => x.orders === 1),
  };
}

const ASIN_RE = /^b0[a-z0-9]{8}$/;

export function buildHarvest(convertingTerms, spTargeting /* nullable */) {
  // Keyword terms → exact-match harvest. ASIN "terms" (product-page matches from
  // auto/PT campaigns) → product-targeting harvest. Never tell anyone to put an
  // ASIN into exact match.
  let exactTargets = null;
  let productTargets = null;
  if (spTargeting?.length) {
    exactTargets = new Set(spTargeting.filter((t) => t.matchClass === "exact").map((t) => t.targeting));
    productTargets = new Set();
    for (const t of spTargeting.filter((x) => x.matchClass === "product_targets")) {
      const m = /b0[a-z0-9]{8}/.exec(t.targeting);
      if (m) productTargets.add(m[0]);
    }
  }
  const mk = (t) => ({
    term: t.term, sales: t.sales, acos: t.acos, orders: t.orders, branded: t.branded,
    currentMatchTypes: t.matchClasses.filter((m) => m !== "exact"),
    projectedUplift: r2(t.sales * (BENCHMARKS.harvestUpliftPct / 100)),
  });

  const keywordCandidates = convertingTerms.b3
    .filter((t) => !ASIN_RE.test(t.term))
    .filter((t) => (exactTargets ? !exactTargets.has(t.term) : !t.matchClasses.includes("exact")))
    .map(mk).sort((a, b) => b.projectedUplift - a.projectedUplift);

  const productTargetCandidates = convertingTerms.b3
    .filter((t) => ASIN_RE.test(t.term))
    .filter((t) => (productTargets ? !productTargets.has(t.term) : true))
    .map(mk).sort((a, b) => b.projectedUplift - a.projectedUplift);

  const upliftTotal = [...keywordCandidates, ...productTargetCandidates].reduce((s, c) => s + c.projectedUplift, 0);
  return {
    candidates: keywordCandidates.slice(0, 50),
    candidatesTotal: keywordCandidates.length,
    productTargetCandidates: productTargetCandidates.slice(0, 25),
    productTargetCandidatesTotal: productTargetCandidates.length,
    confidence: exactTargets ? "high" : "inferred_from_search_terms",
    outcome: outcome("sales_increase", upliftTotal, exactTargets ? "high" : "medium",
      `${BENCHMARKS.harvestUpliftPct}% sales uplift on proven 3+ order terms moved to dedicated exact-match keywords / product targets with their own bids.`),
  };
}

function matchTypeBlock(records) {
  const groups = { exact: [], phrase: [], broad: [], auto: [], product_targets: [] };
  for (const r of records) (groups[r.matchClass] ?? groups.broad).push(r);
  const block = {};
  for (const [k, rows] of Object.entries(groups)) {
    const t = sumBy(rows);
    const nc = r2(rows.filter((r) => r.orders === 0).reduce((s, r) => s + r.spend, 0));
    block[k] = { spend: t.spend, sales: t.sales, acos: acos(t.spend, t.sales), ncSpend: nc, ncPct: pct(nc, t.spend) };
  }
  const t = sumBy(records);
  const nc = r2(records.filter((r) => r.orders === 0).reduce((s, r) => s + r.spend, 0));
  block.total = { spend: t.spend, sales: t.sales, acos: acos(t.spend, t.sales), ncSpend: nc, ncPct: pct(nc, t.spend) };
  return block;
}

export function buildMatchType(sp, brand) {
  return {
    totals: matchTypeBlock(sp),
    branded: matchTypeBlock(sp.filter((r) => isBranded(r.searchTerm, brand))),
    nonBranded: matchTypeBlock(sp.filter((r) => !isBranded(r.searchTerm, brand))),
    outcome: { type: "enabler", monthly: 0, confidence: null,
      assumption: "Match-type restructuring is the mechanism behind the wasted-spend and harvest lines — its value is monetised there, not double-counted here." },
  };
}

export function buildAdMix(spTotals, sbTotals /* nullable */, sdTotals /* nullable */) {
  const types = { sp: spTotals, sb: sbTotals, sd: sdTotals };
  const present = Object.entries(types).filter(([, v]) => v);
  const totalSales = present.reduce((s, [, v]) => s + v.sales, 0);
  const out = { benchmark: BENCHMARKS.adMix, types: {}, missing: Object.entries(types).filter(([, v]) => !v).map(([k]) => k) };
  for (const [k, v] of present) {
    out.types[k] = {
      spend: v.spend, sales: v.sales, acos: acos(v.spend, v.sales),
      salesSharePct: pct(v.sales, totalSales),
      benchmarkSharePct: BENCHMARKS.adMix[k],
      projectedSalesAtBenchmark: totalSales ? r2((BENCHMARKS.adMix[k] / 100) * totalSales) : null,
    };
  }
  // outcome: only when all three present — gap on under-indexed types at a
  // conservative capture rate; halved when the under-indexed type is inefficient
  // (you fix ACoS before you scale it)
  let gapTotal = 0;
  let inefficientScaling = false;
  if (!out.missing.length && totalSales > 0) {
    const accountAcos = present.reduce((s, [, v]) => s + v.spend, 0) / totalSales * 100;
    for (const [k, v] of present) {
      const gap = (BENCHMARKS.adMix[k] / 100) * totalSales - v.sales;
      if (gap > 0) {
        gapTotal += gap;
        const a = acos(v.spend, v.sales);
        if (a != null && a > accountAcos * 1.3) inefficientScaling = true;
      }
    }
  }
  let capture = gapTotal * (BENCHMARKS.adMixCapturePct / 100);
  if (inefficientScaling) capture *= 0.5;
  out.outcome = out.missing.length
    ? outcome("sales_increase", 0, "low", "Requires SP, SB and SD reports to quantify.")
    : outcome("sales_increase", capture, "medium",
        `${BENCHMARKS.adMixCapturePct}% of the gap to benchmark ad-type mix captured over ~90 days${inefficientScaling ? ", halved because the under-indexed ad type currently runs above account ACoS — efficiency first, then scale" : ""}.`);
  return out;
}

export function buildBudget(budgetRecords) {
  const total = budgetRecords.length;
  const limited = budgetRecords.filter((r) => r.avgTimeInBudget > 0 && r.avgTimeInBudget < 100);
  const missedFromReport = r2(budgetRecords.reduce((s, r) => s + r.estMissedSales, 0));
  return {
    totalCampaigns: total,
    limitedCampaigns: limited.length,
    limitedPct: pct(limited.length, total),
    flag: pct(limited.length, total) > BENCHMARKS.budgetLimitedFlagPct,
    missedSales: missedFromReport > 0 ? missedFromReport : null,
    worstCampaigns: limited.sort((a, b) => a.avgTimeInBudget - b.avgTimeInBudget).slice(0, 10)
      .map((r) => ({ campaign: r.campaign, avgTimeInBudget: r2(r.avgTimeInBudget), estMissedSales: r2(r.estMissedSales) || null, currentBudget: r.currentBudget || null, recommendedBudget: r.recommendedBudget || null })),
    outcome: missedFromReport > 0
      ? outcome("sales_increase", missedFromReport, "high",
          "Amazon's own missed-sales estimate (midpoint of reported range) for campaigns running out of budget.")
      : outcome("sales_increase", 0, "low", "Report did not include estimated missed sales."),
  };
}

export function buildPlacement(placementRecords) {
  const byPlacement = {};
  for (const p of ["top_of_search", "rest_of_search", "product_pages"]) {
    const rows = placementRecords.filter((r) => r.placement === p);
    const t = sumBy(rows);
    byPlacement[p] = { ...t, acos: acos(t.spend, t.sales), cvr: pct(t.orders, t.clicks) };
  }
  const byStrategy = {};
  for (const r of placementRecords) {
    const key = r.strategy || "Unknown";
    byStrategy[key] ??= { top_of_search: { spend: 0, sales: 0 }, rest_of_search: { spend: 0, sales: 0 }, product_pages: { spend: 0, sales: 0 } };
    byStrategy[key][r.placement].spend += r.spend;
    byStrategy[key][r.placement].sales += r.sales;
  }
  for (const s of Object.values(byStrategy)) for (const p of Object.values(s)) { p.spend = r2(p.spend); p.sales = r2(p.sales); p.acos = acos(p.spend, p.sales); }

  const byCampaign = new Map();
  for (const r of placementRecords) {
    const e = byCampaign.get(r.campaign) ?? { campaign: r.campaign, strategy: r.strategy, spend: 0, sales: 0 };
    e.spend += r.spend; e.sales += r.sales;
    byCampaign.set(r.campaign, e);
  }
  // outcome: shift a slice of weaker-placement spend to ToS efficiency
  const tos = byPlacement.top_of_search;
  const weak = [byPlacement.rest_of_search, byPlacement.product_pages].filter((p) => p.acos != null);
  let saving = 0;
  if (tos.acos != null && weak.length) {
    for (const p of weak) {
      if (p.acos > tos.acos) {
        const shifted = p.spend * (BENCHMARKS.placementShiftPct / 100);
        saving += shifted * (1 - tos.acos / p.acos);
      }
    }
  }
  return {
    byPlacement, byStrategy,
    campaigns: [...byCampaign.values()].sort((a, b) => b.spend - a.spend).slice(0, 25)
      .map((c) => ({ ...c, spend: r2(c.spend), sales: r2(c.sales), acos: acos(c.spend, c.sales) })),
    outcome: outcome("cost_saving", saving, "medium",
      `${BENCHMARKS.placementShiftPct}% of spend in weaker placements shifted to top-of-search efficiency via placement bid adjustments.`),
  };
}

export function buildOrganics(business, adTotals, monthlySpend) {
  const totalSales = r2(business.reduce((s, r) => s + r.sales, 0));
  const adSales = adTotals.sales;
  const adSpend = adTotals.spend;
  const organicTarget = monthlySpend > BENCHMARKS.highSpendThreshold ? BENCHMARKS.organicTargetPctHigh : BENCHMARKS.organicTargetPct;
  const organicSales = Math.max(0, totalSales - adSales);
  return {
    totalSales, adSales, adSpend,
    tacos: pct(adSpend, totalSales),
    adDependencyPct: pct(adSales, totalSales),
    organicSharePct: pct(organicSales, totalSales),
    benchmark: { organicTargetPct: organicTarget },
    flag: pct(organicSales, totalSales) < organicTarget,
    topAsins: business.sort((a, b) => b.sales - a.sales).slice(0, 15)
      .map((r) => ({ asin: r.asin, title: r.title.slice(0, 80), sessions: r.sessions, unitsOrdered: r.unitsOrdered, sales: r2(r.sales), cvr: pct(r.unitsOrdered, r.sessions), buyBoxPct: r.buyBoxPct })),
    outcome: { type: "enabler", monthly: 0, confidence: null,
      assumption: "Organic share grows as a by-product of the harvest and visibility actions (sales velocity drives rank) — monetised in those lines." },
    note: "ASIN-level ad attribution (quadrant view) requires SP Targeting + Business Report with campaign→ASIN mapping; v1 shows account-level TACoS.",
  };
}

export function buildSqp(sqpRecords, sp, brand, aov = 0, adSales = 0) {
  const totVol = sqpRecords.reduce((s, r) => s + r.volume, 0) || 1;
  const wAvg = (field) => r2(sqpRecords.reduce((s, r) => s + r[field] * r.volume, 0) / totVol);
  const brandImpShare = wAvg("impBrandPct");
  const targetMultiplier = brandImpShare <= BENCHMARKS.sqpImpShareLow ? 1.0 : 1.5;
  const catCtr = wAvg("clickRatePct");
  const catCr = wAvg("purchRatePct");
  const totImp = sqpRecords.reduce((s, r) => s + r.impTotal, 0);
  const totImpBrand = sqpRecords.reduce((s, r) => s + r.impBrand, 0);
  const totClicks = sqpRecords.reduce((s, r) => s + r.clickTotal, 0);
  const totClicksBrand = sqpRecords.reduce((s, r) => s + r.clickBrand, 0);
  const totPurch = sqpRecords.reduce((s, r) => s + r.purchTotal, 0);
  const totPurchBrand = sqpRecords.reduce((s, r) => s + r.purchBrand, 0);
  const brandCtr = totImpBrand > 0 ? r2((totClicksBrand / totImpBrand) * 100) : null;
  const brandCr = totClicksBrand > 0 ? r2((totPurchBrand / totClicksBrand) * 100) : null;

  // join SQP non-branded queries to ad spend
  const adByTerm = new Map();
  for (const r of sp) {
    const e = adByTerm.get(r.searchTerm) ?? { spend: 0, sales: 0 };
    e.spend += r.spend; e.sales += r.sales;
    adByTerm.set(r.searchTerm, e);
  }
  const topNonBranded = sqpRecords
    .filter((r) => !isBranded(r.query, brand))
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 10)
    .map((r) => {
      const ad = adByTerm.get(r.query);
      return {
        query: r.query, volume: r.volume, brandImpPct: r2(r.impBrandPct), brandPurchases: r.purchBrand,
        adSpend: ad ? r2(ad.spend) : 0, adSales: ad ? r2(ad.sales) : 0, adAcos: ad ? acos(ad.spend, ad.sales) : null,
      };
    });

  return {
    brandImpShare,
    brandClickShare: pct(totClicksBrand, totClicks),
    brandPurchShare: pct(totPurchBrand, totPurch),
    catCtr, brandCtr, catCr, brandCr,
    targetMultiplier,
    targetCtr: r2(catCtr * targetMultiplier),
    targetCr: r2(catCr * targetMultiplier),
    outcome: (() => {
      // Where the brand's click share outruns its purchase-conversion share on big
      // non-branded queries, visibility investment converts — estimate winning purchases
      // up to click-share level on the top 10 queries only. Directional by nature; capped.
      let incr = 0;
      for (const r of sqpRecords.filter((x) => !isBranded(x.query, brand)).sort((a, b) => b.volume - a.volume).slice(0, 10)) {
        const gapPct = Math.max(0, r.clickBrandPct - r.purchBrandPct);
        incr += r.purchTotal * (gapPct / 100) * (BENCHMARKS.sqpGapClosurePct / 100) * aov;
      }
      const cap = adSales * (BENCHMARKS.sqpCapPctOfAdSales / 100);
      return outcome("sales_increase", Math.min(incr, cap), "low",
        `Brand closes ${BENCHMARKS.sqpGapClosurePct}% of its click-to-purchase share gap on the top 10 non-branded queries (at account AOV${incr > cap ? `; capped at ${BENCHMARKS.sqpCapPctOfAdSales}% of current ad sales` : ""}). Directional — price and competition drive the rest.`);
    })(),
    categoryQueries: sqpRecords.sort((a, b) => b.volume - a.volume).slice(0, 25).map((r) => ({
      query: r.query, volume: r.volume, brandImpPct: r2(r.impBrandPct), brandClickPct: r2(r.clickBrandPct),
      brandPurchPct: r2(r.purchBrandPct),
      sqpScore: r2((r.purchBrandPct || 0) - (r.impBrandPct || 0)), // +ve = converts above visibility
      branded: isBranded(r.query, brand),
    })),
    topNonBranded,
  };
}

export function buildPortfolio(advertised) {
  const byAsin = new Map();
  for (const r of advertised) {
    const e = byAsin.get(r.asin) ?? { asin: r.asin, sku: r.sku, spend: 0, sales: 0, orders: 0, clicks: 0 };
    e.spend += r.spend; e.sales += r.sales; e.orders += r.orders; e.clicks += r.clicks;
    byAsin.set(r.asin, e);
  }
  const products = [...byAsin.values()].map((e) => {
    const a = acos(e.spend, e.sales);
    let action;
    if (e.sales === 0 && e.spend > 20) action = "Pause / review targeting";
    else if (a == null) action = "Monitor";
    else if (a < 20) action = "Scale — increase budget";
    else if (a <= 35) action = "Maintain";
    else action = "Optimise — cut waste";
    return { asin: e.asin, sku: e.sku, spend: r2(e.spend), sales: r2(e.sales), orders: e.orders, acos: a, action };
  }).sort((x, y) => (x.acos ?? 9999) - (y.acos ?? 9999)); // best to worst, null-ACoS last

  const totalSpend = products.reduce((s, p) => s + p.spend, 0);
  const inefficientSpend = products.filter((p) => p.acos == null || p.acos > 35).reduce((s, p) => s + p.spend, 0);
  return {
    products: products.slice(0, 50),
    productsTotal: products.length,
    totalSpend: r2(totalSpend),
    inefficientSpendPct: pct(inefficientSpend, totalSpend),
    outcome: outcome("cost_saving", inefficientSpend * (BENCHMARKS.portfolioRecoveryPct / 100), "medium",
      `${BENCHMARKS.portfolioRecoveryPct}% of spend on products running above 35% ACoS (or with no sales) recovered via bid and target optimisation.`),
  };
}

export function buildRepeatPurchase(records) {
  const orders = records.reduce((s, r) => s + r.orders, 0);
  const wAvg = orders > 0 ? r2(records.reduce((s, r) => s + r.repeatCustomersPct * r.orders, 0) / orders) : 0;
  return {
    repeatRatePct: wAvg,
    benchmark: BENCHMARKS.repeatRateTarget,
    applicable: null, // category-dependent; UI lets user toggle
    byAsin: records.sort((a, b) => b.orders - a.orders).slice(0, 15)
      .map((r) => ({ asin: r.asin, title: r.title.slice(0, 80), orders: r.orders, repeatCustomersPct: r2(r.repeatCustomersPct) })),
  };
}

// ---------- findings ----------

export function buildFindings(sections, currency) {
  const f = [];
  const c = currency ?? "";
  const ws = sections.wastedSpend;
  if (ws) {
    if (ws.ncPctOfSpend > ws.benchmarkPct) {
      f.push({ id: "wasted-spend", section: "wastedSpend", severity: ws.ncPctOfSpend > ws.benchmarkPct * 1.5 ? "danger" : "warning",
        title: `${ws.ncPctOfSpend}% of SP spend converts to nothing`,
        detail: `${c}${ws.totalNcSpend.toLocaleString()} went to search terms with zero orders (benchmark: under ${ws.benchmarkPct}%). ${ws.negativeCandidatesTotal} terms qualify for negatives.`,
        value: ws.outcome.monthly, valueType: "saving" });
    } else {
      f.push({ id: "wasted-spend-ok", section: "wastedSpend", severity: "success",
        title: `Non-converting spend under control at ${ws.ncPctOfSpend}%`,
        detail: `Below the ${ws.benchmarkPct}% benchmark.`, value: 0 });
    }
    if (ws.duplicateTerms.length >= 5) {
      f.push({ id: "duplicates", section: "wastedSpend", severity: "warning",
        title: `${ws.duplicateTerms.length}+ search terms converting in multiple campaigns`,
        detail: `Likely keyword cannibalisation — the same term is being bid on from ${ws.duplicateTerms[0].campaignCount}+ campaigns.`, value: 0 });
    }
  }
  const h = sections.harvest;
  if (h && (h.candidatesTotal > 0 || h.productTargetCandidatesTotal > 0)) {
    const parts = [];
    if (h.candidatesTotal) parts.push(`${h.candidatesTotal} proven search terms not in exact match`);
    if (h.productTargetCandidatesTotal) parts.push(`${h.productTargetCandidatesTotal} converting ASINs not product-targeted`);
    f.push({ id: "harvest", section: "harvest", severity: (h.candidatesTotal + h.productTargetCandidatesTotal) > 10 ? "danger" : "warning",
      title: parts.join(" + "),
      detail: `Terms and ASINs with 3+ orders still running only via broad/phrase/auto. Harvesting them into dedicated targets is the fastest win available.`,
      value: h.outcome.monthly, valueType: "sales" });
  }
  const b = sections.budget;
  if (b?.flag) {
    f.push({ id: "budget", section: "budget", severity: "danger",
      title: `${b.limitedPct}% of campaigns are running out of budget`,
      detail: b.missedSales ? `Amazon estimates ${c}${b.missedSales.toLocaleString()} in missed sales.` : `Above the ${BENCHMARKS.budgetLimitedFlagPct}% benchmark — sales are being left on the table daily.`,
      value: b.missedSales ?? 0, valueType: "sales" });
  }
  const am = sections.adMix;
  if (am && !am.missing.length) {
    const under = Object.entries(am.types).filter(([, v]) => v.salesSharePct < v.benchmarkSharePct * 0.5);
    if (under.length) {
      f.push({ id: "admix", section: "adMix", severity: "warning",
        title: `${under.map(([k]) => k.toUpperCase()).join(" + ")} significantly under-indexed`,
        detail: `Ad type mix is far from the ${BENCHMARKS.adMix.sp}/${BENCHMARKS.adMix.sb}/${BENCHMARKS.adMix.sd} benchmark.`,
        value: am.outcome.monthly, valueType: "sales" });
    }
  }
  const o = sections.organics;
  if (o?.flag) {
    f.push({ id: "organics", section: "organics", severity: "warning",
      title: `Organic share at ${o.organicSharePct}% — below the ${o.benchmark.organicTargetPct}% target`,
      detail: `TACoS is ${o.tacos}%. The account is over-reliant on paid traffic.`, value: 0 });
  }
  const sq = sections.sqp;
  if (sq && sq.brandImpShare < BENCHMARKS.sqpImpShareLow && sq.brandPurchShare > sq.brandImpShare * 1.5) {
    f.push({ id: "sqp", section: "sqp", severity: "warning",
      title: `Brand converts ${r2(sq.brandPurchShare / Math.max(sq.brandImpShare, 0.01))}x above its visibility`,
      detail: `Purchase share ${sq.brandPurchShare}% vs impression share ${sq.brandImpShare}% — the listing converts, it just isn't seen. Visibility spend is justified.`, value: 0 });
  }
  const rp = sections.repeatPurchase;
  if (rp && rp.repeatRatePct > 0 && rp.repeatRatePct < BENCHMARKS.repeatRateTarget) {
    f.push({ id: "repeat", section: "repeatPurchase", severity: "warning",
      title: `Repeat purchase rate ${rp.repeatRatePct}% vs ${BENCHMARKS.repeatRateTarget}% benchmark`,
      detail: `If this is a consumable, retention is underperforming — Subscribe & Save and post-purchase flows are likely gaps.`, value: 0 });
  }
  // rank: danger first, then by value
  const sevRank = { danger: 0, warning: 1, success: 2 };
  return f.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || (b.value ?? 0) - (a.value ?? 0)).slice(0, 6);
}

// ---------- top-level orchestration ----------

const SECTION_REPORT_MAP = {
  wastedSpend: ["sp_search_term"],
  portfolio: ["advertised_product"],
  convertingTerms: ["sp_search_term"],
  harvest: ["sp_search_term"],
  matchType: ["sp_search_term"],
  adMix: ["sp_search_term", "sb_search_term", "sd_targeting"],
  budget: ["budget"],
  placement: ["placement"],
  organics: ["business_report"],
  sqp: ["sqp"],
  repeatPurchase: ["repeat_purchase"],
};

const SECTION_TEASERS = {
  portfolio: "Upload your Advertised Product report to see which products to scale, maintain, or cut.",
  adMix: "Upload your SB and SD reports to see your ad type mix vs the 65/27.5/7.5 benchmark.",
  budget: "Upload your Budget report to see missed sales from out-of-budget campaigns.",
  placement: "Upload your Placement report to see top-of-search vs product page efficiency.",
  organics: "Upload your Business Report to see TACoS and your organic vs paid split.",
  sqp: "Upload your Search Query Performance report to see your brand's share of category demand.",
  repeatPurchase: "Upload your Repeat Purchase report to benchmark customer retention.",
};

export function buildAudit(parsed, opts = {}) {
  // parsed: { sp_search_term: {records, currency}, budget: {records}, ... }
  const sp = parsed.sp_search_term?.records;
  if (!sp?.length) throw new Error("SP Search Term report is required");

  // Brand priority: user override > SQP metadata line > inference from campaigns/terms
  const brand = opts.brandOverride
    ? { value: String(opts.brandOverride).toLowerCase().trim(), confidence: 1, confirmed: true }
    : parsed.sqp?.brandHint
      ? { value: parsed.sqp.brandHint, confidence: 0.92, confirmed: false, source: "sqp_metadata" }
      : inferBrand(sp);
  const b = brand.value;

  const currency = parsed.sp_search_term.currency ?? parsed.business_report?.currency ?? "£";
  const spTotals = sumBy(sp);
  const monthlySpend = spTotals.spend; // proxy; refine with date range when parsing dates

  const sections = {};
  sections.wastedSpend = buildWastedSpend(sp, b, monthlySpend);
  sections.convertingTerms = buildConvertingTerms(sp, b);
  sections.harvest = buildHarvest(sections.convertingTerms, parsed.sp_targeting?.records ?? null);
  sections.matchType = buildMatchType(sp, b);

  const sbTotals = parsed.sb_search_term ? sumBy(parsed.sb_search_term.records) : null;
  const sdTotals = parsed.sd_targeting ? sumBy(parsed.sd_targeting.records) : null;
  sections.adMix = (sbTotals || sdTotals) ? buildAdMix(spTotals, sbTotals, sdTotals) : null;

  sections.budget = parsed.budget ? buildBudget(parsed.budget.records) : null;
  sections.portfolio = parsed.advertised_product ? buildPortfolio(parsed.advertised_product.records) : null;
  sections.placement = parsed.placement ? buildPlacement(parsed.placement.records) : null;
  // TACoS must include ALL ad spend/sales, not just SP
  const allAdTotals = {
    spend: r2(spTotals.spend + (sbTotals?.spend ?? 0) + (sdTotals?.spend ?? 0)),
    sales: r2(spTotals.sales + (sbTotals?.sales ?? 0) + (sdTotals?.sales ?? 0)),
  };
  sections.organics = parsed.business_report ? buildOrganics(parsed.business_report.records, allAdTotals, monthlySpend) : null;
  const aov = spTotals.orders > 0 ? spTotals.sales / spTotals.orders : 0;
  sections.sqp = parsed.sqp ? buildSqp(parsed.sqp.records, sp, b, aov, allAdTotals.sales) : null;
  sections.repeatPurchase = parsed.repeat_purchase ? buildRepeatPurchase(parsed.repeat_purchase.records) : null;

  const findings = buildFindings(sections, currency);
  const { score, components } = scoreAudit(sections);

  const availableWeight = Object.entries(SECTION_WEIGHTS).reduce((s, [k, w]) => s + (sections[k] != null ? w : 0), 0);
  const totalWeight = Object.values(SECTION_WEIGHTS).reduce((a, x) => a + x, 0);

  const uploaded = Object.keys(parsed);
  const lockedSections = Object.entries(SECTION_REPORT_MAP)
    .filter(([sec]) => sections[sec] == null)
    .map(([sec, reports]) => ({
      id: sec,
      requiresReports: reports.filter((r) => !uploaded.includes(r)),
      teaser: SECTION_TEASERS[sec] ?? "",
    }));

  // ---------- profit scorecard ----------
  const SCORECARD_LABELS = {
    wastedSpend: "Cut non-converting spend",
    wastedSpendDuplicates: "Consolidate duplicate targets",
    harvest: "Harvest proven winners into exact match",
    adMix: "Rebalance ad type mix",
    budget: "Fix out-of-budget campaigns",
    placement: "Shift spend to top-of-search",
    portfolio: "Optimise high-ACoS products",
    sqp: "Win visibility on top category queries",
  };
  const lines = [];
  for (const [k, sec] of Object.entries(sections)) {
    if (!sec?.outcome) continue;
    if (sec.outcome.type !== "enabler" && sec.outcome.monthly > 0) {
      lines.push({ section: k, label: SCORECARD_LABELS[k] ?? k, ...sec.outcome });
    }
    if (sec.duplicateOutcome?.monthly > 0) {
      lines.push({ section: k, label: SCORECARD_LABELS.wastedSpendDuplicates, ...sec.duplicateOutcome });
    }
  }
  const marginPct = opts.marginPct ?? BENCHMARKS.defaultMarginPct;
  for (const l of lines) {
    l.profitMonthly = r2(l.type === "cost_saving" ? l.monthly : l.monthly * (marginPct / 100));
  }
  // Low-confidence lines are shown as directional upside but EXCLUDED from headline
  // totals — the headline must survive scrutiny on a sales call.
  const counted = lines.filter((l) => l.confidence !== "low");
  let totalSavings = counted.filter((l) => l.type === "cost_saving").reduce((s, l) => s + l.monthly, 0);
  // wasted-spend negatives and portfolio bid cuts partially target the same dollars
  const overlapApplied = sections.wastedSpend?.outcome?.monthly > 0 && sections.portfolio?.outcome?.monthly > 0;
  if (overlapApplied) totalSavings *= 1 - BENCHMARKS.savingsOverlapDiscountPct / 100;
  const totalSalesIncrease = counted.filter((l) => l.type === "sales_increase").reduce((s, l) => s + l.monthly, 0);
  const profitImpact = r2(totalSavings + totalSalesIncrease * (marginPct / 100));
  const directionalUpside = r2(lines.filter((l) => l.confidence === "low").reduce((s, l) => s + l.monthly, 0));
  const enablers = Object.entries(sections)
    .filter(([, v]) => v?.outcome?.type === "enabler")
    .map(([k, v]) => ({ section: k, note: v.outcome.assumption }));

  const scorecard = {
    monthlySavings: r2(totalSavings),
    monthlySalesIncrease: r2(totalSalesIncrease),
    monthlyProfitImpact: profitImpact,
    directionalUpside,
    marginAssumptionPct: marginPct,
    overlapDiscountApplied: overlapApplied ? BENCHMARKS.savingsOverlapDiscountPct : 0,
    lines: lines.sort((a, b) => b.profitMonthly - a.profitMonthly),
    enablers,
    note: "Savings reduce ad cost directly. Sales increases convert to profit at your gross margin (adjustable). Low-confidence estimates are shown as directional upside and excluded from headline totals.",
  };

  return {
    meta: {
      currency,
      marketplace: opts.marketplace ?? null,
      reportsUploaded: uploaded,
      inferredBrand: brand,
      spTotals,
      monthlySpendBand: monthlySpend > 150000 ? "150k+" : monthlySpend > 25000 ? "25k-150k" : monthlySpend > 5000 ? "5k-25k" : "0-5k",
    },
    score: { value: score, components },
    scorecard,
    coverage: {
      pct: r0((availableWeight / totalWeight) * 100),
      unlockedSections: Object.keys(sections).filter((k) => sections[k] != null),
      lockedSections,
    },
    findings,
    sections,
  };
}
