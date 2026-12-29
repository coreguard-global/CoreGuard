#!/usr/bin/env node
/**
 * x402-fence-release-boundary-prereg.mjs — the pre-registered run of the
 * separate boundary packet named in x402 #4198 and in the scope of Argus
 * seal 0040: a fresh purchase id over the same owner and intent at the two
 * documented exits from the cross-purchase intent fence.
 *
 * It covers exactly three cases from the frozen packet:
 *
 *   1. fresh-id-after-terminal-release
 *      The earlier purchase reserves, attaches and settles; the fence is
 *      released; a fresh purchase id reserves as a separate purchase and the
 *      earlier settled row keeps its receipt.
 *   2. fresh-id-held-without-release (control)
 *      Same instant, no terminal release: the fresh purchase id is held with
 *      INTENT_FENCE_HELD and creates no gate row.
 *   3. fresh-id-after-fence-expiry-signed-unsettled
 *      The earlier purchase is signed but unsettled; the fresh purchase id is
 *      held at retainedUntil - 1 and reserves as a separate purchase at
 *      retainedUntil; the earlier SIGNED row keeps its artifact.
 *
 * No network, no keys, no settlement, no safety or conformance claim. This
 * packet is separate coverage; it does not change the verdict or scope of
 * Argus seal 0040, x402-intent-fence-v0.1 or x402-identical-offer-v0.1.
 * VERIFIED != SAFE and PASS != SAFE.
 *
 * Usage:
 *   node scripts/x402-fence-release-boundary-prereg.mjs [--json] [--packet <path>]
 *
 * Exit: 0 the three cases agree with the frozen packet, 1 a case disagreed,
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
const DEFAULT_PACKET = join(REPO, "spec", "x402-fence-release-boundary-v0.1.json");

const PACKET_ID = "x402-fence-release-boundary-v0.1";
const SPEC = "CG-X402-FENCE-RELEASE/1";
const FROZEN_PACKET_SHA256 = "81b1bef778a4d450a0d1b4af129a3a0273104dfda967632aafec7834e19a805e";
const FROZEN_PACKET_BYTES = 5508;
const CASE_IDS = [
  "fresh-id-after-terminal-release",
  "fresh-id-held-without-release",
  "fresh-id-after-fence-expiry-signed-unsettled",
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
    process.stderr.write(`x402-fence-release-boundary-prereg: ${error.message}\n`);
    return 2;
  }
  let packet;
  try {
    packet = JSON.parse(readFileSync(opts.packetPath, "utf8"));
  } catch (error) {
    process.stderr.write(`x402-fence-release-boundary-prereg: cannot read packet: ${error.message}\n`);
    return 2;
  }
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const packetSha = sha256(normalized);
  if (packetSha !== FROZEN_PACKET_SHA256 || Buffer.byteLength(normalized, "utf8") !== FROZEN_PACKET_BYTES) {
    process.stderr.write(
      `x402-fence-release-boundary-prereg: packet digest mismatch: expected ${FROZEN_PACKET_SHA256} (${FROZEN_PACKET_BYTES} bytes), got ${packetSha} (${Buffer.byteLength(normalized, "utf8")} bytes)\n`,
    );
    return 2;
  }
  if (packet.packetId !== PACKET_ID || packet.spec !== SPEC || packet.separateCoverage !== true) {
    process.stderr.write("x402-fence-release-boundary-prereg: packet identity mismatch\n");
    return 2;
  }
  const cases = Array.isArray(packet.cases) ? packet.cases : [];
  const ids = cases.map((c) => c.id);
  if (ids.length !== CASE_IDS.length || ids.some((id, i) => id !== CASE_IDS[i])) {
    process.stderr.write(`x402-fence-release-boundary-prereg: case list mismatch: ${ids.join(", ")}\n`);
    return 2;
  }

  const p = packet.parameters;
  const owner = p.owner;
  const digest = intentDigestOf(p.intent);
  const ctx = { token: "ok" };
  const authenticate = (c) => (c && c.token === "ok" ? { owner } : null);
  const rowKey = (purchaseId) => `${owner}\u0000${purchaseId}`;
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
    });
  };

  // ---- 1. fresh id after terminal release ---------------------------------
  {
    const c = cases[0];
    const s = stack();
    const { earlier, fresh } = c.purchaseIds;
    const first = s.fenced.reserve({ ctx, purchaseId: earlier, intentDigest: digest });
    const attach = s.fenced.attachArtifact({
      ctx,
      purchaseId: earlier,
      intentDigest: digest,
      artifact: { id: "artifact-boundary-A" },
    });
    const settle = s.fenced.markSettled({
      ctx,
      purchaseId: earlier,
      intentDigest: digest,
      receipt: { id: "receipt-boundary-A", transaction: "0xboundary-A" },
    });
    const afterSettle = s.fence.status({ owner, intentDigest: digest });
    const freshResult = s.fenced.reserve({ ctx, purchaseId: fresh, intentDigest: digest });
    const afterFresh = s.fence.status({ owner, intentDigest: digest });
    const earlierRow = s.gate.store.get(rowKey(earlier));
    const freshRow = s.gate.store.get(rowKey(fresh));
    record(0, {
      firstReserve: first.code,
      attach: attach.code,
      settle: settle.code,
      fenceAfterSettle: {
        state: afterSettle.state,
        purchaseId: afterSettle.purchaseId,
        expired: afterSettle.expired,
      },
      freshReserve: freshResult.code,
      fenceAfterFresh: {
        state: afterFresh.state,
        purchaseId: afterFresh.purchaseId,
        retainedUntil: afterFresh.retainedUntil,
      },
      gateRows: s.gate.store.size(),
      earlierRowState: earlierRow?.state ?? null,
      earlierReceiptId: earlierRow?.receipt?.id ?? null,
      freshRowState: freshRow?.state ?? null,
    });
  }

  // ---- 2. fresh id held without release (control) -------------------------
  {
    const c = cases[1];
    const s = stack();
    const { earlier, fresh } = c.purchaseIds;
    const first = s.fenced.reserve({ ctx, purchaseId: earlier, intentDigest: digest });
    const freshResult = s.fenced.reserve({ ctx, purchaseId: fresh, intentDigest: digest });
    const status = s.fence.status({ owner, intentDigest: digest });
    const freshRow = s.gate.store.get(rowKey(fresh));
    record(1, {
      firstReserve: first.code,
      freshReserve: freshResult.code,
      heldByPurchaseId: freshResult.heldByPurchaseId,
      fenceRetainedUntil: status.retainedUntil,
      gateRows: s.gate.store.size(),
      freshRowPresent: freshRow !== null,
    });
  }

  // ---- 3. fresh id after fence expiry, earlier signed and unsettled -------
  {
    const c = cases[2];
    const s = stack();
    const { earlier, fresh } = c.purchaseIds;
    const first = s.fenced.reserve({ ctx, purchaseId: earlier, intentDigest: digest });
    const attach = s.fenced.attachArtifact({
      ctx,
      purchaseId: earlier,
      intentDigest: digest,
      artifact: { id: "artifact-boundary-A" },
    });
    s.clock.now = p.clockStart + p.fenceRetentionSeconds - 1;
    const at1199 = s.fenced.reserve({ ctx, purchaseId: fresh, intentDigest: digest });
    s.clock.now = p.clockStart + p.fenceRetentionSeconds;
    const beforeFresh = s.fence.status({ owner, intentDigest: digest });
    const freshResult = s.fenced.reserve({ ctx, purchaseId: fresh, intentDigest: digest });
    const afterExpiry = s.fence.status({ owner, intentDigest: digest });
    const earlierRow = s.gate.store.get(rowKey(earlier));
    const freshRow = s.gate.store.get(rowKey(fresh));
    record(2, {
      firstReserve: first.code,
      attach: attach.code,
      freshAt1199: at1199.code,
      fenceBeforeFresh: {
        state: beforeFresh.state,
        purchaseId: beforeFresh.purchaseId,
        retainedUntil: beforeFresh.retainedUntil,
        expired: beforeFresh.expired,
      },
      freshAt1200: freshResult.code,
      fenceAfterExpiry: {
        state: afterExpiry.state,
        purchaseId: afterExpiry.purchaseId,
        retainedUntil: afterExpiry.retainedUntil,
      },
      gateRows: s.gate.store.size(),
      earlierRowState: earlierRow?.state ?? null,
      earlierArtifactId: earlierRow?.artifact?.id ?? null,
      freshRowState: freshRow?.state ?? null,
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
    process.stdout.write(`X402-FENCE-RELEASE-PREREG ${report.passed}/${checks.length} — commit ${commit}${dirty ? " (dirty working tree)" : ""}\n`);
    for (const c of checks) process.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(40)} ${c.detail}\n`);
    process.stdout.write(`packet sha256 ${FROZEN_PACKET_SHA256}\n`);
    process.stdout.write(`report sha256 ${reportDigest}\n`);
    process.stdout.write("VERIFIED != SAFE · PASS != SAFE — the three frozen boundary cases above, nothing more.\n");
  }
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = run();
}
