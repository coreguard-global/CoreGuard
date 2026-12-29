#!/usr/bin/env node
/**
 * x402-intent-fence-prereg.mjs — the pre-registered run of the one case named
 * in the x402 #4198 thread: the cross-purchase intent fence with its own
 * retention rule, held apart from the thread and pinned to the commit that
 * contains the contract.
 *
 * It covers exactly one case:
 *
 *   Two different purchase ids, same owner and intent, first purchase
 *   unresolved. With the opt-in fence composed over the purchase gate:
 *     1. the first purchase reserves and opens the fence;
 *     2. the second purchase id is held (INTENT_FENCE_HELD) and creates no
 *        purchase-gate row — it is not merged into the first purchase;
 *     3. the second purchase id is still held at retainedUntil - 1;
 *     4. at retainedUntil the fence expires, the second purchase id reserves
 *        as a separate purchase, and the expired fence names the old holder.
 *
 * No network, no keys, no settlement, no safety or conformance claim.
 * VERIFIED != SAFE and PASS != SAFE.
 *
 * Usage:
 *   node scripts/x402-intent-fence-prereg.mjs [--json]
 *
 * Exit: 0 the pre-registered case agrees, 1 it disagreed, 2 usage/exec error.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createPurchaseGate, intentDigestOf } from "../packages/x402/idempotency.mjs";
import {
  createFenceMemoryStore,
  createFencedPurchaseGate,
  createIntentFence,
} from "../packages/x402/intent-fence.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const asJson = process.argv.includes("--json");

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

function git(args, fallback) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return fallback;
  }
}

const commit = git(["rev-parse", "HEAD"], "unknown");
const dirtyOut = git(["status", "--porcelain", "--untracked-files=no"], "");
const dirty = dirtyOut !== "";
const dirtyFiles = dirtyOut ? dirtyOut.split("\n").filter(Boolean) : [];

const ctx = { token: "ok" };
const authenticate = (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null);
const digest = intentDigestOf({ resource: "/v1/verify", amountCents: 500 });
const purchaseA = "prereg-fence-A-0001";
const purchaseB = "prereg-fence-B-0002";

let now = 1000;
const gate = createPurchaseGate({
  authenticate,
  clock: () => now,
  maxTimeoutSeconds: 60,
  reservationTtlSeconds: 90,
  artifactRetentionSeconds: 150,
});
const fence = createIntentFence({
  clock: () => now,
  maxTimeoutSeconds: 60,
  reservationTtlSeconds: 90,
  artifactRetentionSeconds: 150,
  fenceRetentionSeconds: 200,
  store: createFenceMemoryStore(),
});
const fenced = createFencedPurchaseGate({ gate, fence, authenticate });

const a = fenced.reserve({ ctx, purchaseId: purchaseA, intentDigest: digest });
const statusAfterA = fence.status({ owner: "buyer-A", intentDigest: digest });
const bWhileOpen = fenced.reserve({ ctx, purchaseId: purchaseB, intentDigest: digest });
const gateRowsWhileHeld = gate.store.size();
const bRowWhileHeld = gate.store.get(`buyer-A\u0000${purchaseB}`);

now = 1199;
const bBeforeExpiry = fenced.reserve({ ctx, purchaseId: purchaseB, intentDigest: digest });
const gateRowsBeforeExpiry = gate.store.size();

now = 1200;
const bAtExpiry = fenced.reserve({ ctx, purchaseId: purchaseB, intentDigest: digest });
const statusAfterExpiry = fence.status({ owner: "buyer-A", intentDigest: digest });
const gateRowsAfterExpiry = gate.store.size();

const ok =
  a.code === "RESERVED" &&
  statusAfterA.state === "OPEN" &&
  statusAfterA.purchaseId === purchaseA &&
  statusAfterA.retainedUntil === 1200 &&
  bWhileOpen.code === "INTENT_FENCE_HELD" &&
  bWhileOpen.heldByPurchaseId === purchaseA &&
  bWhileOpen.retainedUntil === 1200 &&
  gateRowsWhileHeld === 1 &&
  bRowWhileHeld === null &&
  bBeforeExpiry.code === "INTENT_FENCE_HELD" &&
  gateRowsBeforeExpiry === 1 &&
  bAtExpiry.code === "RESERVED" &&
  bAtExpiry.purchaseId === purchaseB &&
  statusAfterExpiry.state === "OPEN" &&
  statusAfterExpiry.purchaseId === purchaseB &&
  statusAfterExpiry.retainedUntil === 1400 &&
  gateRowsAfterExpiry === 2;

const detail = ok
  ? "first purchase reserves and opens the fence; second purchase id is INTENT_FENCE_HELD with no gate row while the fence is active and at retainedUntil - 1; at retainedUntil the fence expires and the second purchase id reserves as a separate purchase"
  : `a=${a.code} statusA=${statusAfterA.state}/${statusAfterA.purchaseId}/${statusAfterA.retainedUntil} held=${bWhileOpen.code}/${bWhileOpen.heldByPurchaseId}/${bWhileOpen.retainedUntil} rowsHeld=${gateRowsWhileHeld} rowB=${bRowWhileHeld === null ? "null" : "present"} heldBefore=${bBeforeExpiry.code} rowsBefore=${gateRowsBeforeExpiry} atExpiry=${bAtExpiry.code}/${bAtExpiry.purchaseId ?? "null"} statusB=${statusAfterExpiry.state}/${statusAfterExpiry.purchaseId}/${statusAfterExpiry.retainedUntil} rowsAfter=${gateRowsAfterExpiry}`;

const checks = [
  {
    id: "cross_purchase_intent_fence",
    ok,
    detail,
  },
];
const failed = checks.filter((c) => !c.ok);
const report = {
  packet: "x402-intent-fence-prereg-v0.1",
  caseId: "cross-purchase-intent-fence",
  commit,
  dirty,
  dirtyFiles,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
  observation: {
    retainedUntil: 1200,
    expiredAt: 1200,
    gateRowsWhileHeld,
    gateRowsBeforeExpiry,
    gateRowsAfterExpiry,
  },
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const reportDigest = sha256(encoded);

if (asJson) {
  process.stdout.write(encoded);
} else {
  console.log(`X402-INTENT-FENCE-PREREG ${report.passed}/${checks.length} — commit ${commit}${dirty ? " (dirty working tree)" : ""}`);
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(32)} ${c.detail}`);
  console.log(`report sha256 ${reportDigest}`);
  console.log("VERIFIED != SAFE · PASS != SAFE — the one pre-registered case above, nothing more.");
}
if (failed.length) process.exitCode = 1;
