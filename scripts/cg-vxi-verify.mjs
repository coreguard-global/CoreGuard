#!/usr/bin/env node
/**
 * CG-VXI independent verifier (CLI).
 *
 *   node scripts/cg-vxi-verify.mjs <sealed.json> <receipt.json>
 *
 * Recomputes every digest from the presented bytes and checks the binding
 * without trusting the producer's success response. Exit 0 = binding holds;
 * exit 1 = refusal with named problems; exit 2 = usage/IO error.
 * Common-mode warning: this verifier shares the canonical-JSON routine
 * concept with the sealer (same repo); independence is procedural (fresh
 * recomputation over presented bytes), not implementation-diverse.
 */
import { readFileSync } from "node:fs";
import { verifyBinding } from "../packages/agent-commerce/cg-vxi.mjs";

const [sealedPath, receiptPath] = process.argv.slice(2);
if (!sealedPath || !receiptPath) {
  console.error("usage: node scripts/cg-vxi-verify.mjs <sealed.json> <receipt.json>");
  process.exit(2);
}
let sealed, receipt;
try {
  sealed = JSON.parse(readFileSync(sealedPath, "utf8"));
  receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
} catch (error) {
  console.error(`CG-VXI-VERIFY: ERROR ${error.message}`);
  process.exit(2);
}
const result = verifyBinding(sealed, receipt);
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
