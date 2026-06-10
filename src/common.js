// common.js — shared parsing utilities
// Header-driven, locale-tolerant. Never positional.

import XLSX from "xlsx";
import Papa from "papaparse";

/** Normalise a header for matching: lowercase, strip everything non a-z0-9.
 *  "7 Day Total Sales (£)" -> "7daytotalsales"
 *  "Impressions: Brand Share %" -> "impressionsbrandshare"
 */
export function normHeader(h) {
  return String(h ?? "")
    .toLowerCase()
    .replace(/\(.*?\)/g, "") // drop parenthetical currency/units: "(£)", "(#)", "(%)"
    .replace(/[^a-z0-9]/g, "");
}

/** Resolve a logical field to the actual header in the row set.
 *  aliases: array of normalised alias strings. Returns original header name or null.
 */
export function findHeader(headers, aliases) {
  const map = new Map(headers.map((h) => [normHeader(h), h]));
  for (const a of aliases) {
    if (map.has(a)) return map.get(a);
  }
  // fallback: substring match (handles e.g. "totaladvertisingcostofsalesacos")
  for (const a of aliases) {
    for (const [n, orig] of map) {
      if (n.includes(a) || a.includes(n)) {
        if (n.length && a.length && Math.min(n.length, a.length) >= 6) return orig;
      }
    }
  }
  return null;
}

/** Build a column resolver for a sheet. spec: { field: [aliases...] }
 *  Returns { cols: {field: headerName|null}, missing: [field,...] }
 */
export function resolveColumns(headers, spec, required = []) {
  const cols = {};
  for (const [field, aliases] of Object.entries(spec)) {
    cols[field] = findHeader(headers, aliases);
  }
  const missing = required.filter((f) => !cols[f]);
  return { cols, missing };
}

/** Parse a numeric cell that may be "£1,234.56", "1.234,56", "12.34%", 1234.56, "" */
export function num(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return isFinite(v) ? v : 0;
  let s = String(v).trim();
  if (!s || s === "-" || s === "—" || s.toLowerCase() === "n/a") return 0;
  s = s.replace(/[£$€¥\s%]/g, "").replace(/[A-Za-z]/g, "");
  if (!s) return 0;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    // both present: the later one is the decimal separator
    if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
  } else if (lastComma > -1) {
    // comma only: decimal if followed by 1-2 digits at end, else thousands
    const tail = s.length - lastComma - 1;
    if (tail === 1 || tail === 2) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
  }
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

/** Detect currency symbol from raw cell values / Currency column. Returns "£" | "€" | "$" | null */
export function detectCurrency(rows, headers) {
  const curHeader = findHeader(headers, ["currency"]);
  if (curHeader) {
    for (const r of rows) {
      const c = String(r[curHeader] ?? "").toUpperCase();
      if (c.includes("GBP")) return "£";
      if (c.includes("EUR")) return "€";
      if (c.includes("USD")) return "$";
    }
  }
  const sample = rows.slice(0, 50);
  for (const r of sample) {
    for (const v of Object.values(r)) {
      if (typeof v !== "string") continue;
      if (v.includes("£")) return "£";
      if (v.includes("€")) return "€";
      if (v.includes("$")) return "$";
    }
  }
  return null;
}

const CURRENCY_TO_MARKETPLACE = { "£": "UK", "€": "EU", "$": "US" };
export function inferMarketplace(currency) {
  return CURRENCY_TO_MARKETPLACE[currency] ?? "Unknown";
}

/** Read an uploaded file buffer into { headers: [...], rows: [{header: value}] }.
 *  Supports .xlsx/.xls (first sheet) and .csv/.tsv. Throws ParseError with user-safe message.
 */
export class ParseError extends Error {
  constructor(code, userMessage) {
    super(userMessage);
    this.code = code;
    this.userMessage = userMessage;
  }
}

export function readTable(buffer, filename = "") {
  const ext = (filename.split(".").pop() || "").toLowerCase();
  try {
    if (ext === "csv" || ext === "tsv" || ext === "txt") {
      const text = stripBom(buffer.toString("utf8"));
      const parsed = Papa.parse(text, { header: false, skipEmptyLines: true, delimiter: ext === "tsv" ? "\t" : "" });
      return tableFromMatrix(parsed.data, filename);
    }
    // xlsx / xls / anything else SheetJS can sniff
    const wb = XLSX.read(buffer, { type: "buffer" });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) throw new ParseError("EMPTY_FILE", `"${filename}" appears to be empty.`);
    const matrix = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: true, defval: "" });
    return tableFromMatrix(matrix, filename);
  } catch (e) {
    if (e instanceof ParseError) throw e;
    throw new ParseError("UNREADABLE", `We couldn't read "${filename}". Please upload the original .csv or .xlsx export from Amazon.`);
  }
}

function stripBom(s) {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/** Find the header row (some Amazon exports have title/metadata rows above the header),
 *  then map remaining rows to objects keyed by original header strings.
 */
function tableFromMatrix(matrix, filename) {
  const m = matrix.filter((r) => Array.isArray(r) && r.some((c) => c !== "" && c != null));
  if (!m.length) throw new ParseError("EMPTY_FILE", `"${filename}" appears to be empty.`);
  // header row = row with the MOST non-empty string cells within the first 5 rows
  // (>=3 required). Handles exports with metadata lines above the header, e.g. SQP's
  // `Brand=["x"],Reporting Range=["Monthly"]` line.
  let headerIdx = 0, best = 0;
  for (let i = 0; i < Math.min(5, m.length); i++) {
    const strCells = m[i].filter((c) => typeof c === "string" && c.trim().length > 1).length;
    if (strCells >= 3 && strCells > best) { best = strCells; headerIdx = i; }
  }
  const headers = m[headerIdx].map((h) => String(h ?? "").trim());
  const rows = [];
  for (let i = headerIdx + 1; i < m.length; i++) {
    const row = {};
    let any = false;
    for (let j = 0; j < headers.length; j++) {
      if (!headers[j]) continue;
      const v = m[i][j] ?? "";
      row[headers[j]] = v;
      if (v !== "") any = true;
    }
    if (any) rows.push(row);
  }
  if (!rows.length) throw new ParseError("NO_DATA_ROWS", `"${filename}" has headers but no data rows. Check the date range you exported.`);
  // preHeader: metadata rows above the header (e.g. SQP's Brand=["x"] line)
  const preHeader = m.slice(0, headerIdx).flat().filter((c) => typeof c === "string" && c.trim());
  return { headers: headers.filter(Boolean), rows, preHeader };
}

/** Round helper for money/percent output */
export const r2 = (n) => Math.round(n * 100) / 100;
export const r0 = (n) => Math.round(n);
export const pct = (a, b) => (b > 0 ? r2((a / b) * 100) : 0);
export const acos = (spend, sales) => (sales > 0 ? r2((spend / sales) * 100) : null);
