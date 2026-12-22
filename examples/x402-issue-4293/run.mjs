/**
 * Self-check for the x402 recovery failure-response reference callbacks.
 * Offline, zero dependencies, deterministic.
 *
 * This checks the mapping contract only (409 in-flight vs 503 unresolved,
 * Retry-After only on 409, no fresh 402 for recovery states). The external
 * wire-level check against an @x402/core checkout is wire-check.ts.
 */

import { recoveryCallbacksSelfCheck } from "./recovery-callbacks.mjs";

const result = recoveryCallbacksSelfCheck();
if (result.ok) {
  console.log(`CG-X402-RECOVERY-RESPONSE SELF-CHECK OK ${result.total}/${result.total}`);
} else {
  console.error("CG-X402-RECOVERY-RESPONSE SELF-CHECK FAIL");
  for (const name of result.failed) console.error(`  - ${name}`);
}
process.exitCode = result.ok ? 0 : 1;
