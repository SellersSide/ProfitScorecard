#!/usr/bin/env bash
# api-test.sh — live API smoke test (bulk-only). Run from the repo root: bash test/api-test.sh
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIX="$ROOT/test/fixtures"

node "$ROOT/src/server.js" > /tmp/server.log 2>&1 &
SRV=$!
sleep 1.5

echo "--- health:"
curl -s http://localhost:3000/health

echo ""
echo "--- POST /api/audits with a bulk file:"
RESP=$(curl -s -X POST http://localhost:3000/api/audits -F "file=@$FIX/Bulk_Export.xlsx")
ID=$(echo "$RESP" | node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(0)).auditId ?? '')")
echo "auditId: $ID"
echo "$RESP" | node -e "
const d=JSON.parse(require('fs').readFileSync(0));
console.log('summary:',JSON.stringify(d.summary));
console.log('rows parsed:',JSON.stringify(d.fileResult.rows));"

echo "--- GET before unlock (expect locked:true):"
curl -s "http://localhost:3000/api/audits/$ID" | node -e "const d=JSON.parse(require('fs').readFileSync(0));console.log('locked:',d.locked,'| summary score:',d.summary?.accountScore)"

echo "--- unlock:"
curl -s -X POST "http://localhost:3000/api/audits/$ID/unlock" -H "Content-Type: application/json" \
  -d '{"email":"test@brand.co.uk","firstName":"Sam"}' | node -e "
const d=JSON.parse(require('fs').readFileSync(0)).audit;
console.log('score',d.score.value,'| profit '+d.meta.currency+d.scorecard.monthlyProfitImpact+'/mo','| coverage',d.coverage.pct+'%');
d.findings.forEach(f=>console.log('  -',f.severity+':',f.title,(f.value?d.meta.currency+f.value:'')));
console.log('locked sections:',d.coverage.lockedSections.map(l=>l.id).join(', ')||'(none)');
console.log('not available from bulk:',d.meta.notAvailableFromBulk.join(', '));"

echo "--- bad email (expect INVALID_EMAIL):"
curl -s -X POST "http://localhost:3000/api/audits/$ID/unlock" -H "Content-Type: application/json" -d '{"email":"nope"}' | node -e "console.log(JSON.parse(require('fs').readFileSync(0)).error)"

echo "--- confirm-brand override to 'skyehigh':"
curl -s -X POST "http://localhost:3000/api/audits/$ID/confirm-brand" -H "Content-Type: application/json" -d '{"brand":"skyehigh"}' | node -e "
const d=JSON.parse(require('fs').readFileSync(0)).audit;
console.log('brand now:',d.meta.inferredBrand.value,'| confirmed:',d.meta.inferredBrand.confirmed,'| score:',d.score.value)"

echo "--- no file (expect NO_FILE):"
curl -s -X POST http://localhost:3000/api/audits | node -e "console.log(JSON.parse(require('fs').readFileSync(0)).error)"

echo "--- not a bulk file (expect NOT_A_BULK_FILE):"
curl -s -X POST http://localhost:3000/api/audits -F "file=@$FIX/Not_A_Bulk_File.xlsx" | node -e "
const d=JSON.parse(require('fs').readFileSync(0));console.log(d.error,'-',d.message)"

echo "--- minimal bulk file (expect locked sections):"
curl -s -X POST http://localhost:3000/api/audits -F "file=@$FIX/Bulk_Export_minimal.xlsx" | node -e "
const d=JSON.parse(require('fs').readFileSync(0));
console.log('score:',d.summary.accountScore,'| coverage:',d.summary.coveragePct+'%')"

kill $SRV 2>/dev/null
echo "done"
