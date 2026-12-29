#!/usr/bin/env node
/**
 * x402-fence-release-edges-prereg.mjs — Node leg of the pre-registered run for
 * the separate frozen packet x402-fence-release-edges-v0.1.
 *
 * Four cases from the frozen packet:
 *
 *   1. foreign-or-wrong-holder-release
 *   2. late-settle-after-expiry
 *   3. new-opened-fence-reserve-fails
 *   4. independent-fences-other-owner-or-intent
 *
 * No network, no keys, no settlement, no safety or conformance claim. This
 * packet is separate coverage; it does not change x402-intent-fence-v0.1,
 * x402-identical-offer-v0.1, x402-fence-release-boundary-v0.1,
 * x402-two-authorities-v0.1 or Argus seal 0040. VERIFIED != SAFE and
 * PASS != SAFE.
 *
 * Usage:
 *   node scripts/x402-fence-release-edges-prereg.mjs [--json] [--packet <path>]
 *
 * Exit: 0 the four cases agree with the frozen packet, 1 a case disagreed,
 * 2 usage, read error or packet digest/identity refusal.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createPurchaseGate, intentDigestOf } from "../packages/x402/idempotency.mjs";
import {
  createFenceMemoryStore,
  createFencedPurchaseGate,
  createIntentFence,
} from "../packages/x402/intent-fence.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_PACKET = join(REPO, "spec", "x402-fence-release-edges-v0.1.json");

const PACKET_ID = "x402-fence-release-edges-v0.1";
const SPEC = "CG-X402-FENCE-RELEASE/1";
const FROZEN_PACKET_SHA256 = "a03824e87569965491e3a3a874dd5c239252e319250183be4f390b599b0b4185";
const FROZEN_PACKET_BYTES = 9074;
const CASE_IDS = [
  "foreign-or-wrong-holder-release",
  "late-settle-after-expiry",
  "new-opened-fence-reserve-fails",
  "independent-fences-other-owner-or-intent",
];

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const sortValue = (value) => {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortValue(value[k])]));
  }
  return value;
};
const canon = (value) => JSON.stringify(sortValue(value));

function parseArgs(argv) {
  const opts = { asJson: false, packetPath: DEFAULT_PACKET };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") opts.asJson = true;
    else if (arg === "--packet") {
      if (!argv[i + 1]) throw new Error("--packet needs a path");
      opts.packetPath = resolve(process.cwd(), argv[i++ + 1]);
    } else throw new Error(`unknown argument ${arg}`);
  }
  return opts;
}

function git(args, fallback) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return fallback;
  }
}

function run() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`x402-fence-release-edges-prereg: ${error.message}\n`);
    return 2;
  }
  let packet;
  try {
    packet = JSON.parse(readFileSync(opts.packetPath, "utf8"));
  } catch (error) {
    process.stderr.write(`x402-fence-release-edges-prereg: cannot read packet: ${error.message}\n`);
    return 2;
  }
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const packetSha = sha256(normalized);
  if (packetSha !== FROZEN_PACKET_SHA256 || Buffer.byteLength(normalized, "utf8") !== FROZEN_PACKET_BYTES) {
    process.stderr.write(
      `x402-fence-release-edges-prereg: packet digest mismatch: expected ${FROZEN_PACKET_SHA256} (${FROZEN_PACKET_BYTES} bytes), got ${packetSha} (${Buffer.byteLength(normalized, "utf8")} bytes)\n`,
    );
    return 2;
  }
  if (packet.packetId !== PACKET_ID || packet.spec !== SPEC || packet.separateCoverage !== true) {
    process.stderr.write("x402-fence-release-edges-prereg: packet identity mismatch\n");
    return 2;
  }
  const cases = Array.isArray(packet.cases) ? packet.cases : [];
  const ids = cases.map((c) => c.id);
  if (ids.length !== CASE_IDS.length || ids.some((id, i) => id !== CASE_IDS[i])) {
    process.stderr.write(`x402-fence-release-edges-prereg: case list mismatch: ${ids.join(", ")}\n`);
    return 2;
  }

  const p = packet.parameters;
  const digest = intentDigestOf(p.intent);
  const digest2 = intentDigestOf(p.secondIntent);
  const ctx = { token: "ok" };
  const ctxB = { token: "ok-B" };
  const authenticate = (c) => {
    if (c && c.token === "ok") return { owner: p.owner };
    if (c && c.token === "ok-B") return { owner: p.secondOwner };
    return null;
  };
  const rowKey = (owner, purchaseId) => `${owner}\u0000${purchaseId}`;
  const stack = () => {
    const clock = { now: p.clockStart };
    const gate = createPurchaseGate({
      authenticate,
      clock: () => clock.now,
      maxTimeoutSeconds: p.maxTimeoutSeconds,
      reservationTtlSeconds: p.reservationTtlSeconds,
      artifactRetentionSeconds: p.artifactRetentionSeconds,
    });
    const fence = createIntentFence({
      clock: () => clock.now,
      maxTimeoutSeconds: p.maxTimeoutSeconds,
      reservationTtlSeconds: p.reservationTtlSeconds,
      artifactRetentionSeconds: p.artifactRetentionSeconds,
      fenceRetentionSeconds: p.fenceRetentionSeconds,
      store: createFenceMemoryStore(),
    });
    const fenced = createFencedPurchaseGate({ gate, fence, authenticate });
    return { clock, gate, fence, fenced };
  };
  const fullStatus = (s) => ({
    state: s.state,
    purchaseId: s.purchaseId,
    retainedUntil: s.retainedUntil,
    expired: s.expired,
  });
  const shortStatus = (s) => ({
    state: s.state,
    purchaseId: s.purchaseId,
    expired: s.expired,
  });

  const checks = [];
  const record = (index, observed) => {
    const c = cases[index];
    const ok = canon(observed) === canon(c.expect);
    checks.push({
      id: c.id,
      ok,
      detail: ok
        ? `agrees with the frozen packet · gate rows ${observed.gateRows}`
        : `observed ${canon(observed)} · expected ${canon(c.expect)}`,
      observation: observed,
    });
  };

  // ---- 1. foreign or wrong-holder release ---------------------------------
  {
    const c = cases[0];
    const s = stack();
    const { earlier, fresh } = c.purchaseIds;
    const reserveA = s.fenced.reserve({ ctx, purchaseId: earlier, intentDigest: digest });
    const releaseWrongPurchaseId = s.fence.release({
      owner: p.owner,
      intentDigest: digest,
      purchaseId: fresh,
    });
    const releaseWrongOwner = s.fence.release({
      owner: p.secondOwner,
      intentDigest: digest,
      purchaseId: earlier,
    });
    const releaseWrongIntent = s.fence.release({
      owner: p.owner,
      intentDigest: digest2,
      purchaseId: earlier,
    });
    const status = s.fence.status({ owner: p.owner, intentDigest: digest });
    const aRow = s.gate.store.get(rowKey(p.owner, earlier));
    const freshResult = s.fenced.reserve({ ctx, purchaseId: fresh, intentDigest: digest });
    record(0, {
      reserveA: reserveA.code,
      releaseWrongPurchaseId: releaseWrongPurchaseId.code,
      releaseWrongOwner: releaseWrongOwner.code,
      releaseWrongIntent: releaseWrongIntent.code,
      fenceAfterAttempts: fullStatus(status),
      gateRows: s.gate.store.size(),
      aRowState: aRow?.state ?? null,
      aRowReceiptId: aRow?.receipt?.id ?? null,
      freshReserve: freshResult.code,
      freshHeldByPurchaseId: freshResult.heldByPurchaseId ?? null,
    });
  }

  // ---- 2. late settle after fence expiry ----------------------------------
  {
    const c = cases[1];
    const s = stack();
    const { earlier, fresh, third } = c.purchaseIds;
    const reserveA = s.fenced.reserve({ ctx, purchaseId: earlier, intentDigest: digest });
    const attachA = s.fenced.attachArtifact({
      ctx,
      purchaseId: earlier,
      intentDigest: digest,
      artifact: { id: "artifact-edges-A" },
    });
    s.clock.now = p.clockStart + p.fenceRetentionSeconds;
    const freshResult = s.fenced.reserve({ ctx, purchaseId: fresh, intentDigest: digest });
    s.clock.now = p.clockStart + p.fenceRetentionSeconds + 1;
    const lateSettleA = s.fenced.markSettled({
      ctx,
      purchaseId: earlier,
      intentDigest: digest,
      receipt: { id: "receipt-edges-A", transaction: "0xedges-A" },
    });
    const fenceAfterLateSettle = s.fence.status({ owner: p.owner, intentDigest: digest });
    const thirdReserve = s.fenced.reserve({ ctx, purchaseId: third, intentDigest: digest });
    const lateReleaseA = s.fence.release({
      owner: p.owner,
      intentDigest: digest,
      purchaseId: earlier,
      reason: "late",
    });
    const fenceAfterLateRelease = s.fence.status({ owner: p.owner, intentDigest: digest });
    const aRow = s.gate.store.get(rowKey(p.owner, earlier));
    const bRow = s.gate.store.get(rowKey(p.owner, fresh));
    const cRow = s.gate.store.get(rowKey(p.owner, third));
    record(1, {
      reserveA: reserveA.code,
      attachA: attachA.code,
      freshAt1200: freshResult.code,
      lateSettleA: lateSettleA.code,
      fenceAfterLateSettle: fullStatus(fenceAfterLateSettle),
      thirdReserve: thirdReserve.code,
      thirdHeldByPurchaseId: thirdReserve.heldByPurchaseId ?? null,
      lateReleaseA: lateReleaseA.code,
      fenceAfterLateRelease: fullStatus(fenceAfterLateRelease),
      gateRows: s.gate.store.size(),
      aRowState: aRow?.state ?? null,
      aReceiptId: aRow?.receipt?.id ?? null,
      bRowState: bRow?.state ?? null,
      cRowPresent: cRow !== null,
    });
  }

  // ---- 3. new opened fence, gate reserve fails ----------------------------
  {
    const c = cases[2];
    const s = stack();
    const { earlier, failed, next } = c.purchaseIds;
    const reserveA = s.fenced.reserve({ ctx, purchaseId: earlier, intentDigest: digest });
    const attachA = s.fenced.attachArtifact({
      ctx,
      purchaseId: earlier,
      intentDigest: digest,
      artifact: { id: "artifact-edges-A" },
    });
    const settleA = s.fenced.markSettled({
      ctx,
      purchaseId: earlier,
      intentDigest: digest,
      receipt: { id: "receipt-edges-A", transaction: "0xedges-A" },
    });
    const seedB = s.gate.reserve({ ctx, purchaseId: failed, intentDigest: digest });
    s.clock.now = p.clockStart + 1;
    const reserveB = s.fenced.reserve({ ctx, purchaseId: failed, intentDigest: digest });
    const fenceAfterFailedOpen = s.fence.status({ owner: p.owner, intentDigest: digest });
    const gateRowsAfterFailedOpen = s.gate.store.size();
    const freshResult = s.fenced.reserve({ ctx, purchaseId: next, intentDigest: digest });
    const fenceAfterFresh = s.fence.status({ owner: p.owner, intentDigest: digest });
    const aRow = s.gate.store.get(rowKey(p.owner, earlier));
    const bRow = s.gate.store.get(rowKey(p.owner, failed));
    const freshRow = s.gate.store.get(rowKey(p.owner, next));
    record(2, {
      reserveA: reserveA.code,
      attachA: attachA.code,
      settleA: settleA.code,
      seedB: seedB.code,
      reserveB: reserveB.code,
      fenceAfterFailedOpen: fullStatus(fenceAfterFailedOpen),
      gateRowsAfterFailedOpen,
      aRowState: aRow?.state ?? null,
      aReceiptId: aRow?.receipt?.id ?? null,
      bRowState: bRow?.state ?? null,
      freshReserve: freshResult.code,
      fenceAfterFresh: {
        state: fenceAfterFresh.state,
        purchaseId: fenceAfterFresh.purchaseId,
        retainedUntil: fenceAfterFresh.retainedUntil,
      },
      gateRows: s.gate.store.size(),
      freshRowState: freshRow?.state ?? null,
    });
  }

  // ---- 4. independent fences by owner or intent ---------------------------
  {
    const c = cases[3];
    const s = stack();
    const { first, otherOwner, otherIntent } = c.purchaseIds;
    const reserveA = s.fenced.reserve({ ctx, purchaseId: first, intentDigest: digest });
    const reserveOtherOwner = s.fenced.reserve({ ctx: ctxB, purchaseId: otherOwner, intentDigest: digest });
    const reserveOtherIntent = s.fenced.reserve({ ctx, purchaseId: otherIntent, intentDigest: digest2 });
    const attachA = s.fenced.attachArtifact({
      ctx,
      purchaseId: first,
      intentDigest: digest,
      artifact: { id: "artifact-edges-A" },
    });
    const fenceA = s.fence.status({ owner: p.owner, intentDigest: digest });
    const fenceOtherOwner = s.fence.status({ owner: p.secondOwner, intentDigest: digest });
    const fenceOtherIntent = s.fence.status({ owner: p.owner, intentDigest: digest2 });
    const fenceStoreSize = s.fence.store.size();
    const settleA = s.fenced.markSettled({
      ctx,
      purchaseId: first,
      intentDigest: digest,
      receipt: { id: "receipt-edges-A", transaction: "0xedges-A" },
    });
    const fenceAAfterSettle = s.fence.status({ owner: p.owner, intentDigest: digest });
    const fenceOtherOwnerAfterSettle = s.fence.status({ owner: p.secondOwner, intentDigest: digest });
    const fenceOtherIntentAfterSettle = s.fence.status({ owner: p.owner, intentDigest: digest2 });
    const aRow = s.gate.store.get(rowKey(p.owner, first));
    const otherOwnerRow = s.gate.store.get(rowKey(p.secondOwner, otherOwner));
    const otherIntentRow = s.gate.store.get(rowKey(p.owner, otherIntent));
    record(3, {
      reserveA: reserveA.code,
      reserveOtherOwner: reserveOtherOwner.code,
      reserveOtherIntent: reserveOtherIntent.code,
      attachA: attachA.code,
      fenceA: fullStatus(fenceA),
      fenceOtherOwner: fullStatus(fenceOtherOwner),
      fenceOtherIntent: fullStatus(fenceOtherIntent),
      fenceStoreSize,
      settleA: settleA.code,
      fenceAAfterSettle: shortStatus(fenceAAfterSettle),
      fenceOtherOwnerAfterSettle: shortStatus(fenceOtherOwnerAfterSettle),
      fenceOtherIntentAfterSettle: shortStatus(fenceOtherIntentAfterSettle),
      gateRows: s.gate.store.size(),
      aRowState: aRow?.state ?? null,
      aReceiptId: aRow?.receipt?.id ?? null,
      otherOwnerRowState: otherOwnerRow?.state ?? null,
      otherIntentRowState: otherIntentRow?.state ?? null,
    });
  }

  const failed = checks.filter((c) => !c.ok);
  const commit = git(["rev-parse", "HEAD"], "unknown");
  const dirtyOut = git(["status", "--porcelain", "--untracked-files=no"], "");
const dirty = dirtyOut !== "";
const dirtyFiles = dirtyOut ? dirtyOut.split("\n").filter(Boolean) : [];
  const report = {
    packet: PACKET_ID,
    spec: SPEC,
    packetSha256: FROZEN_PACKET_SHA256,
    commit,
    dirty,
  dirtyFiles,
    checks,
    passed: checks.length - failed.length,
    failed: failed.length,
  };
  const encoded = JSON.stringify(report, null, 2) + "\n";
  const reportDigest = sha256(encoded);

  if (opts.asJson) {
    process.stdout.write(encoded);
  } else {
    process.stdout.write(`X402-FENCE-RELEASE-EDGES-PREREG ${report.passed}/${checks.length} — commit ${commit}${dirty ? " (dirty working tree)" : ""}\n`);
    for (const c of checks) process.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(40)} ${c.detail}\n`);
    process.stdout.write(`packet sha256 ${FROZEN_PACKET_SHA256}\n`);
    process.stdout.write(`report sha256 ${reportDigest}\n`);
    process.stdout.write("VERIFIED != SAFE · PASS != SAFE — the four frozen edge cases above, nothing more.\n");
  }
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = run();
}
