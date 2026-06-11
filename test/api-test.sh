#!/usr/bin/env bash
# api-test.sh — live API smoke test. Run from the repo root: bash test/api-test.sh
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIX="$ROOT/test/fixtures"

node "$ROOT/src/server.js" > /tmp/server.log 2>&1 &
SRV=$!
sleep 1.5

RESP=$(curl -s -X POST http://localhost:3000/api/audits \
  -F "files=@$FIX/Sponsored Products Search term report.xlsx" \
  -F "files=@$FIX/budget_report.csv" \
  -F "files=@$FIX/Search_Query_Performance_UK.csv")
ID=$(echo "$RESP" | node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(0)).auditId ?? '')")
echo "auditId: $ID"
echo "$RESP" | node -e "const d=JSON.parse(require('fs').readFileSync(0));console.log('summary:',JSON.stringify(d.summary))"

echo "--- GET before unlock (expect locked:true):"
curl -s "http://localhost:3000/api/audits/$ID" | node -e "const d=JSON.parse(require('fs').readFileSync(0));console.log('locked:',d.locked,'| summary score:',d.summary?.accountScore)"

echo "--- unlock:"
curl -s -X POST "http://localhost:3000/api/audits/$ID/unlock" -H "Content-Type: application/json" \
  -d '{"email":"test@brand.co.uk","firstName":"Sam"}' | node -e "
const d=JSON.parse(require('fs').readFileSync(0)).audit;
console.log('score',d.score.value,'| profit £'+d.scorecard.monthlyProfitImpact+'/mo','| coverage',d.coverage.pct+'%');
d.findings.forEach(f=>console.log('  -',f.severity+':',f.title,(f.value?'£'+f.value:'')));
console.log('locked sections:',d.coverage.lockedSections.map(l=>l.id).join(', '));"

echo "--- bad email (expect INVALID_EMAIL):"
curl -s -X POST "http://localhost:3000/api/audits/$ID/unlock" -H "Content-Type: application/json" -d '{"email":"nope"}' | node -e "console.log(JSON.parse(require('fs').readFileSync(0)).error)"

echo "--- confirm-brand override to 'skyehigh':"
curl -s -X POST "http://localhost:3000/api/audits/$ID/confirm-brand" -H "Content-Type: application/json" -d '{"brand":"skyehigh"}' | node -e "
const d=JSON.parse(require('fs').readFileSync(0)).audit;
console.log('brand now:',d.meta.inferredBrand.value,'| confirmed:',d.meta.inferredBrand.confirmed,'| score:',d.score.value)"

echo "--- SP missing (expect SP_REQUIRED):"
curl -s -X POST http://localhost:3000/api/audits -F "files=@$FIX/budget_report.csv" | node -e "console.log(JSON.parse(require('fs').readFileSync(0)).error)"

echo "--- unknown file (expect needs_assignment + ok):"
printf "a,b,c\n1,2,3\n" > /tmp/random.csv
curl -s -X POST http://localhost:3000/api/audits -F "files=@/tmp/random.csv" -F "files=@$FIX/Sponsored Products Search term report.xlsx" | node -e "
const d=JSON.parse(require('fs').readFileSync(0));
d.fileResults.forEach(f=>console.log(' ',f.filename,'->',f.status))"

kill $SRV 2>/dev/null
echo "done"
