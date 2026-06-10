// classify.js — column-signature report classifier.
// Filename is a tiebreaker only; headers decide.

import { normHeader } from "./common.js";

export const REPORT_TYPES = [
  "advertised_product",
  "sp_search_term",
  "sp_targeting",
  "sb_search_term",
  "sd_targeting",
  "budget",
  "placement",
  "business_report",
  "sqp",
  "repeat_purchase",
];

/** Each rule: { type, all: [...normalised header fragments that must ALL be present],
 *  none: [...fragments that must NOT be present], score-priority by array order } */
const RULES = [
  {
    type: "sqp",
    all: ["searchquery", "searchqueryvolume"],
  },
  {
    type: "advertised_product",
    all: ["advertisedasin"],
  },
  {
    type: "repeat_purchase",
    anyOf: ["repeatcustomer", "repeatpurchase", "uniquecustomer"],
    all: ["asin"],
  },
  {
    type: "business_report",
    all: ["sessions", "orderedproductsales"],
  },
  {
    type: "budget",
    anyOf: ["averagetimeinbudget", "estimatedmissedsales", "recommendedbudget"],
  },
  {
    type: "placement",
    all: ["placement"],
    anyOf: ["biddingstrategy", "campaignbiddingstrategy"],
  },
  {
    type: "sd_targeting",
    all: ["targeting"],
    anyOf: ["viewableimpressions", "14daytotalsales", "viewthrough"],
    none: ["customersearchterm", "matchtype"],
  },
  {
    type: "sb_search_term",
    all: ["customersearchterm"],
    anyOf: ["14daytotalsales", "14daytotalorders", "attributedsales14d", "viewableimpressions"],
  },
  {
    type: "sp_search_term",
    all: ["customersearchterm", "matchtype"],
  },
  {
    type: "sp_targeting",
    all: ["targeting", "matchtype"],
    none: ["customersearchterm", "placement"],
  },
];

const FILENAME_HINTS = [
  ["sqp", ["sqp", "searchqueryperformance", "search_query"]],
  ["advertised_product", ["advertisedproduct", "advertised_product"]],
  ["repeat_purchase", ["repeatpurchase", "repeat_purchase"]],
  ["business_report", ["businessreport", "salesandtraffic", "detailpage"]],
  ["budget", ["budget"]],
  ["placement", ["placement"]],
  ["sd_targeting", ["sponsoreddisplay", "sd_"]],
  ["sb_search_term", ["sponsoredbrands", "sb_"]],
  ["sp_targeting", ["targeting"]],
  ["sp_search_term", ["searchterm", "search_term"]],
];

function hasFragment(normSet, fragment) {
  for (const h of normSet) if (h.includes(fragment)) return true;
  return false;
}

/** Returns { type, confidence } — type null if unclassifiable. */
export function classify(headers, filename = "") {
  const normSet = headers.map(normHeader);
  const matches = [];
  for (const rule of RULES) {
    if (rule.all && !rule.all.every((f) => hasFragment(normSet, f))) continue;
    if (rule.anyOf && !rule.anyOf.some((f) => hasFragment(normSet, f))) continue;
    if (rule.none && rule.none.some((f) => hasFragment(normSet, f))) continue;
    matches.push(rule.type);
  }
  if (matches.length === 1) return { type: matches[0], confidence: 0.95 };
  if (matches.length > 1) {
    // disambiguate with filename
    const fn = filename.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const [type, hints] of FILENAME_HINTS) {
      if (matches.includes(type) && hints.some((h) => fn.includes(h.replace(/[^a-z0-9]/g, "")))) {
        return { type, confidence: 0.85 };
      }
    }
    return { type: matches[0], confidence: 0.6 }; // rule order = specificity order
  }
  // no header match: last-resort filename guess, low confidence -> needsAssignment in UI
  const fn = filename.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const [type, hints] of FILENAME_HINTS) {
    if (hints.some((h) => fn.includes(h.replace(/[^a-z0-9]/g, "")))) {
      return { type, confidence: 0.3 };
    }
  }
  return { type: null, confidence: 0 };
}
