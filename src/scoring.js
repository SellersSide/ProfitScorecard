// scoring.js — account score, normalised to available sections.
// A 40%-coverage audit with clean SP data must NOT look artificially bad:
// score = weighted avg over sections that exist; coverage is reported separately.

import { r0 } from "./common.js";

// Bulk-only weights. budget / organics / sqp / repeatPurchase were removed:
// a bulk file cannot provide avg-time-in-budget, Business Report, Search Query
// Performance or Repeat Purchase data, so scoring them would be dishonest.
// Relative weights of the surviving sections are unchanged from v1.
export const SECTION_WEIGHTS = {
  wastedSpend: 25,
  matchType: 15,
  harvest: 10,
  adMix: 10,
  portfolio: 5,
  placement: 5,
};

const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

/** Each scorer returns 0–100 for its section, or null when not computable. */
const SCORERS = {
  wastedSpend(s) {
    // 100 at 0% NC spend; benchmark pct scores 60; 2x benchmark scores 0
    const bm = s.benchmarkPct;
    if (s.ncPctOfSpend <= bm) return clamp(100 - (s.ncPctOfSpend / bm) * 40);
    return clamp(60 - ((s.ncPctOfSpend - bm) / bm) * 60);
  },
  matchType(s) {
    const t = s.totals;
    const exactShare = t.total.spend > 0 ? (t.exact.spend / t.total.spend) * 100 : 0;
    // healthy: 40%+ of spend in exact. Score linear to 40.
    let score = clamp((exactShare / 40) * 70);
    // bonus: non-brand exact ACoS below non-brand broad ACoS (structure is working)
    const nb = s.nonBranded;
    if (nb.exact.acos != null && nb.broad.acos != null && nb.exact.acos < nb.broad.acos) score += 30;
    else if (nb.exact.acos != null) score += 10;
    return clamp(score);
  },
  harvest(s) {
    const total = s.candidatesTotal + 0.0001;
    // fewer unharvested proven terms = better. 0 candidates -> 100; 20+ -> 0
    return clamp(100 - (s.candidatesTotal / 20) * 100);
  },
  adMix(s) {
    if (s.missing.length) return null; // can't score partial mix fairly
    let dist = 0;
    for (const [k, v] of Object.entries(s.types)) dist += Math.abs(v.salesSharePct - v.benchmarkSharePct);
    // total absolute distance 0 -> 100; 60+ points of drift -> 0
    return clamp(100 - (dist / 60) * 100);
  },
  placement(s) {
    const tos = s.byPlacement.top_of_search;
    const ros = s.byPlacement.rest_of_search;
    if (tos.acos == null || ros.acos == null) return null;
    // ToS should not be wildly less efficient than RoS
    const spread = tos.acos - ros.acos;
    return clamp(80 - spread); // spread 0 -> 80; ToS 30pts worse -> 50; ToS better -> >80
  },
  portfolio(s) {
    // share of spend in efficient (ACoS <= 35%) products
    return clamp(100 - s.inefficientSpendPct);
  },
};

export function scoreAudit(sections) {
  const components = {};
  let weighted = 0;
  let weightUsed = 0;
  for (const [name, weight] of Object.entries(SECTION_WEIGHTS)) {
    const sec = sections[name];
    if (sec == null) continue;
    const sc = SCORERS[name]?.(sec);
    if (sc == null) continue;
    components[name] = r0(sc);
    weighted += sc * weight;
    weightUsed += weight;
  }
  const score = weightUsed ? r0(weighted / weightUsed) : 0;
  return { score, components };
}

export function scoreColour(score) {
  if (score <= 39) return "#e24b4a";
  if (score <= 59) return "#ba7517";
  if (score <= 79) return "#378add";
  return "#639922";
}
