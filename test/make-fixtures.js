// make-fixtures.js — synthetic Amazon-format report files for the test brand "Alpkit"
// (fictional outdoor gear brand, UK marketplace). Headers copied from real export formats.

import XLSX from "xlsx";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
fs.mkdirSync(dir, { recursive: true });

const BRAND = "alpkit";

// ---------- SP Search Term (xlsx, real UK header set) ----------
const spHeaders = ["Start Date","End Date","Portfolio name","Currency","Campaign Name","Ad Group Name","Targeting","Match Type","Customer Search Term","Impressions","Clicks","Click-Thru Rate (CTR)","Cost Per Click (CPC)","Spend","7 Day Total Sales","Total Advertising Cost of Sales (ACoS)","Total Return on Advertising Spend (RoAS)","7 Day Total Orders (#)","7 Day Total Units (#)","7 Day Conversion Rate"];

const spRows = [
  // [campaign, adgroup, targeting, matchType, searchTerm, imp, clicks, spend, sales, orders, units]
  // brand exact - efficient
  ["Alpkit | Brand | Exact","Brand","alpkit","EXACT","alpkit",12000,850,212.50,4250.00,170,180],
  ["Alpkit | Brand | Exact","Brand","alpkit sleeping bag","EXACT","alpkit sleeping bag",3500,210,73.50,1890.00,63,65],
  // non-brand exact winners
  ["NB | Exact | Sleeping","Sleep","down sleeping bag","EXACT","down sleeping bag",8000,320,288.00,1440.00,36,38],
  ["NB | Exact | Sleeping","Sleep","3 season sleeping bag","EXACT","3 season sleeping bag",5200,180,162.00,810.00,18,19],
  // broad terms converting 3+ orders but NOT in exact => harvest candidates
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","lightweight sleeping bag backpacking",4100,160,176.00,640.00,16,16],
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","compact sleeping bag camping",2900,120,126.00,450.00,9,9],
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","winter sleeping bag extreme cold",2100,85,110.50,330.00,6,6],
  ["Auto | All","Auto","*","-","ultralight quilt camping",1500,60,54.00,225.00,5,5],
  ["Auto | All","Auto","*","-","bivvy bag waterproof",1100,40,32.00,140.00,4,4],
  // 2-order bucket
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","sleeping bag liner silk",900,35,28.00,80.00,2,2],
  ["Auto | All","Auto","*","-","camping quilt double",800,30,27.00,90.00,2,2],
  // 1-order bucket
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","emergency sleeping bag",700,25,17.50,35.00,1,1],
  ["Auto | All","Auto","*","-","down quilt",600,22,19.80,45.00,1,1],
  // duplicates: same term converting in 2 campaigns
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","down sleeping bag",3000,110,99.00,396.00,9,9],
  ["Auto | All","Auto","*","-","down sleeping bag",2000,75,82.50,247.50,5,5],
  // wasted spend: zero-order, high clicks (negative candidates)
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","sleeping bag for dogs",2500,95,85.50,0,0,0],
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","baby sleeping bag",3100,140,119.00,0,0,0],
  ["Auto | All","Auto","*","-","sleeping bag storage sack",1200,45,33.75,0,0,0],
  ["Auto | All","Auto","*","-","hammock with mosquito net",950,38,41.80,0,0,0],
  ["NB | Broad | Sleeping","Sleep","sleeping bag","BROAD","sleeping bag wash bag",600,18,12.60,0,0,0],
  // wasted but under click threshold (should NOT be negative candidate)
  ["Auto | All","Auto","*","-","camping pillow",400,8,6.40,0,0,0],
  // product targeting rows
  ["NB | PT | Comp","PT","b08xyzabc1","TARGETING_EXPRESSION","b08xyzabc1",2200,66,59.40,237.60,6,6],
];

function spSheet() {
  const rows = spRows.map(([camp, ag, tgt, mt, term, imp, clk, spend, sales, orders, units]) => ({
    "Start Date":"2026-05-01","End Date":"2026-05-31","Portfolio name":"Main","Currency":"GBP",
    "Campaign Name":camp,"Ad Group Name":ag,"Targeting":tgt,"Match Type":mt,"Customer Search Term":term,
    "Impressions":imp,"Clicks":clk,
    "Click-Thru Rate (CTR)": imp? (clk/imp): 0,
    "Cost Per Click (CPC)": clk? spend/clk : 0,
    "Spend":spend,"7 Day Total Sales":sales,
    "Total Advertising Cost of Sales (ACoS)": sales? spend/sales : "",
    "Total Return on Advertising Spend (RoAS)": spend? sales/spend : "",
    "7 Day Total Orders (#)":orders,"7 Day Total Units (#)":units,
    "7 Day Conversion Rate": clk? orders/clk : 0,
  }));
  const ws = XLSX.utils.json_to_sheet(rows, { header: spHeaders });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sponsored Product Search Term");
  XLSX.writeFile(wb, path.join(dir, "Sponsored Products Search term report.xlsx"));
}

// ---------- SB Search Term (xlsx) ----------
function sbSheet() {
  const rows = [
    ["SB | Brand Video","alpkit","EXACT","alpkit",9000,420,189.00,2310.00,66],
    ["SB | NB | Sleeping","sleeping bag","BROAD","best sleeping bag uk",6000,180,216.00,540.00,12],
    ["SB | NB | Sleeping","sleeping bag","BROAD","sleeping bags",4000,120,138.00,276.00,7],
  ].map(([camp, tgt, mt, term, imp, clk, spend, sales, orders]) => ({
    "Currency":"GBP","Campaign Name":camp,"Targeting":tgt,"Match Type":mt,"Customer Search Term":term,
    "Impressions":imp,"Clicks":clk,"Spend":spend,"14 Day Total Sales":sales,"14 Day Total Orders (#)":orders,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "SB Search Term");
  XLSX.writeFile(wb, path.join(dir, "Sponsored Brands Search term report.xlsx"));
}

// ---------- SD Targeting (xlsx) ----------
function sdSheet() {
  const rows = [
    ["SD | Retarget","views=(asinView)",52000,310,217.00,465.00,11,180000],
    ["SD | Comp ASINs","asin=B07COMP0001",18000,95,76.00,152.00,4,60000],
  ].map(([camp, tgt, imp, clk, spend, sales, orders, vimp]) => ({
    "Currency":"GBP","Campaign Name":camp,"Targeting":tgt,"Impressions":imp,"Viewable Impressions":vimp,
    "Clicks":clk,"Spend":spend,"14 Day Total Sales":sales,"14 Day Total Orders (#)":orders,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "SD Targeting");
  XLSX.writeFile(wb, path.join(dir, "Sponsored Display Targeting report.xlsx"));
}

// ---------- Budget (csv with £ values) ----------
function budgetCsv() {
  const lines = [
    `"Campaign Name","Status","Current budget","Average Time in Budget","Estimated Missed Sales","Recommended budget"`,
    `"Alpkit | Brand | Exact","Enabled","£10.00","100","£0.00","£10.00"`,
    `"NB | Exact | Sleeping","Enabled","£15.00","62","£312.40","£28.00"`,
    `"NB | Broad | Sleeping","Enabled","£20.00","48","£489.10","£45.00"`,
    `"Auto | All","Enabled","£8.00","71","£156.30","£14.00"`,
    `"NB | PT | Comp","Enabled","£6.00","100","£0.00","£6.00"`,
  ];
  fs.writeFileSync(path.join(dir, "budget_report.csv"), lines.join("\n"));
}

// ---------- Placement (xlsx) ----------
function placementSheet() {
  const rows = [
    ["NB | Exact | Sleeping","Dynamic bids - down only","Placement Top (search results)",3000,140,154.00,693.00,17],
    ["NB | Exact | Sleeping","Dynamic bids - down only","Placement Rest Of Search (search results)",7000,260,208.00,1040.00,26],
    ["NB | Exact | Sleeping","Dynamic bids - down only","Placement Product Page",4200,100,88.00,264.00,8],
    ["NB | Broad | Sleeping","Dynamic bids - down only","Placement Top (search results)",2500,90,108.00,270.00,7],
    ["NB | Broad | Sleeping","Dynamic bids - down only","Placement Rest Of Search (search results)",9000,310,279.00,837.00,21],
    ["NB | Broad | Sleeping","Dynamic bids - down only","Placement Product Page",5100,120,96.00,192.00,5],
  ].map(([camp, strat, plc, imp, clk, spend, sales, orders]) => ({
    "Currency":"GBP","Campaign Name":camp,"Bidding strategy":strat,"Placement":plc,
    "Impressions":imp,"Clicks":clk,"Spend":spend,"7 Day Total Sales":sales,"7 Day Total Orders (#)":orders,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Placement");
  XLSX.writeFile(wb, path.join(dir, "Sponsored Products Placement report.xlsx"));
}

// ---------- Business Report (csv with £ and % strings, real column names) ----------
function businessCsv() {
  const lines = [
    `"(Parent) ASIN","(Child) ASIN","Title","Sessions - Total","Page Views - Total","Featured Offer (Buy Box) Percentage","Units Ordered","Unit Session Percentage","Ordered Product Sales","Total Order Items"`,
    `"B0PARENT01","B0CHILD001","Alpkit SkyeHigh 500 Down Sleeping Bag - 3 Season","8,412","11,203","94%","402","4.78%","£16,478.00","389"`,
    `"B0PARENT01","B0CHILD002","Alpkit SkyeHigh 700 Down Sleeping Bag - Winter","4,108","5,322","91%","156","3.80%","£8,890.00","151"`,
    `"B0PARENT02","B0CHILD003","Alpkit Cloud Cover Quilt - Ultralight","2,944","3,710","97%","98","3.33%","£4,420.00","95"`,
    `"B0PARENT03","B0CHILD004","Alpkit Hunka Bivvy Bag - Waterproof","3,655","4,481","99%","210","5.75%","£6,300.00","204"`,
  ];
  fs.writeFileSync(path.join(dir, "BusinessReport-detail-page-sales-traffic.csv"), lines.join("\n"));
}

// ---------- SQP (csv, colon-style headers) ----------
function sqpCsv() {
  const lines = [
    `"Search Query","Search Query Score","Search Query Volume","Impressions: Total Count","Impressions: Brand Count","Impressions: Brand Share %","Clicks: Total Count","Clicks: Click Rate %","Clicks: Brand Count","Clicks: Brand Share %","Purchases: Total Count","Purchases: Purchase Rate %","Purchases: Brand Count","Purchases: Brand Share %"`,
    `"sleeping bag","1","182000","9,400,000","112,800","1.2","117,500","1.25","3,290","2.8","6,463","5.5","420","6.5"`,
    `"down sleeping bag","2","41000","2,150,000","64,500","3.0","26,875","1.25","1,344","5.0","1,478","5.5","118","8.0"`,
    `"3 season sleeping bag","3","22000","1,030,000","41,200","4.0","12,875","1.25","772","6.0","708","5.5","64","9.0"`,
    `"alpkit sleeping bag","4","6500","310,000","248,000","80.0","3,875","1.25","3,488","90.0","213","5.5","198","93.0"`,
    `"winter sleeping bag","5","18000","890,000","8,900","1.0","11,125","1.25","223","2.0","612","5.5","18","3.0"`,
  ];
  fs.writeFileSync(path.join(dir, "Search_Query_Performance_UK.csv"), lines.join("\n"));
}

// ---------- Repeat Purchase (csv) ----------
function repeatCsv() {
  const lines = [
    `"ASIN","Product Title","Orders","Unique Customers","Repeat Customers Percentage","Repeat Ordered Product Sales"`,
    `"B0CHILD001","Alpkit SkyeHigh 500 Down Sleeping Bag","402","389","3.2","£527.00"`,
    `"B0CHILD004","Alpkit Hunka Bivvy Bag","210","196","6.7","£422.00"`,
  ];
  fs.writeFileSync(path.join(dir, "Repeat_Purchase_Behaviour.csv"), lines.join("\n"));
}

spSheet(); sbSheet(); sdSheet(); budgetCsv(); placementSheet(); businessCsv(); sqpCsv(); repeatCsv();
console.log("fixtures written to", dir);
