#!/usr/bin/env node
/** Sequential conformance across EVERY product. Honest statuses only. */
import { runSequenceConformance } from "./products.mjs";
const r = runSequenceConformance();
for (const p of r.perProduct) {
  console.log(`${p.product}: contract=${p.contractVerdictCode} kit=${p.kitOk ? "PASS" : "FAIL"}(${p.kitPassed}/${p.kitTotal}) productOutputSchemaVerified=${p.productOutputSchemaVerified}`);
}
console.log(`\nSEQUENCE ${r.total} products; CONTRACT_COMPLETE ${r.contractComplete}/${r.total}; kit PASS ${r.kitPass}/${r.total}; ${r.profile}`);
console.log(r.note);
process.exit(r.contractComplete === r.total && r.kitPass === r.total ? 0 : 1);
