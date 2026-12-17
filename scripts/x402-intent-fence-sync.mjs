#!/usr/bin/env node
/**
 * x402-intent-fence-sync.mjs — prove that the frozen intent-fence v0.1 packet
 * and the executable rules still agree, and exercise the fence decisions on
 * the same vectors the packet carries.
 *
 * The packet is `spec/x402-intent-fence-v0.1.json`; the executable form of its
 * rules is `packages/x402/intent-fence.mjs`. This command checks, and exits 1
 * on every family of disagreements it finds:
 *
 *   packet_digest      the normalized packet bytes still digest to the pin
 *   contract_identity  packet id, spec id, opt-in flag, fence key and purchase-identity rule equal the module
 *   decisions          the four decision names and meanings equal the module
 *   retention          the own-retention rule equals the module and the floor rejects a shorter fence
 *   rules              the seven fence rules equal the module
 *   fence_behaviour    claim, release and status follow the rules, including the held and expiry paths
 *   vectors            every vector equals the module and every case resolves as expected
 *
 * Usage:
 *   node scripts/x402-intent-fence-sync.mjs [--packet <path>] [--json]
 *
 * `--packet` points the checks at another file, which is how the negative
 * controls in `test/canonicalization/x402-intent-fence-sync.test.mjs` prove
 * each check bites on a mutated copy instead of trusting it because it printed OK.
 *
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/error.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  FENCE_DECISIONS,
  FENCE_KEY_RULE,
  FENCE_RETENTION,
  FENCE_RULES,
  INTENT_FENCE_PACKET_ID,
  INTENT_FENCE_SPEC,
  PURCHASE_IDENTITY_RULE,
  VECTORS,
  createFenceMemoryStore,
  createIntentFence,
} from "../packages/x402/intent-fence.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_PACKET = join(REPO, "spec", "x402-intent-fence-v0.1.json");

/** sha256 of the normalized packet bytes; a packet edit must move this on purpose. */
const PACKET_DIGEST = "4fca9076f1b63d0f3540525769806b5132c8ebf6564eaf8f3f63cddb2dbe72cc";

const DIGEST = `sha256:${"1".repeat(64)}`;
const OWNER = "buyer-A";

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const args = process.argv.slice(2);
const pi = args.indexOf("--packet");
const asJson = args.includes("--json");
const packetPath = pi >= 0 ? resolve(process.cwd(), args[pi + 1] ?? "") : DEFAULT_PACKET;
if (pi >= 0 && !args[pi + 1]) {
  console.error("x402-intent-fence-sync: --packet needs a path");
  process.exit(2);
}

let packet;
try {
  packet = JSON.parse(readFileSync(packetPath, "utf8"));
} catch (e) {
  console.error(`x402-intent-fence-sync: cannot read packet: ${e.message}`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

// ---- packet_digest ---------------------------------------------------------
{
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const digest = sha256(normalized);
  const pinned = digest === PACKET_DIGEST;
  record(
    "packet_digest",
    pinned,
    `${Buffer.byteLength(normalized)} bytes · sha256 ${digest.slice(0, 16)}${pinned ? "" : ` (pinned ${PACKET_DIGEST.slice(0, 16)})`}`,
  );
}

// ---- contract_identity -----------------------------------------------------
{
  const ok =
    packet.packetId === INTENT_FENCE_PACKET_ID &&
    packet.spec === INTENT_FENCE_SPEC &&
    packet.separateContract === true &&
    packet.purchaseIdentity === PURCHASE_IDENTITY_RULE &&
    packet.fenceKey === FENCE_KEY_RULE;
  record(
    "contract_identity",
    ok,
    ok
      ? `${INTENT_FENCE_SPEC} · separate contract · fence key: ${FENCE_KEY_RULE}`
      : `identity mismatch · packetId=${JSON.stringify(packet.packetId)} spec=${JSON.stringify(packet.spec)} separateContract=${JSON.stringify(packet.separateContract)} fenceKey=${JSON.stringify(packet.fenceKey)}`,
  );
}

// ---- decisions -------------------------------------------------------------
{
  const ok = same(packet.decisions, FENCE_DECISIONS);
  record(
    "decisions",
    ok,
    ok
      ? `${FENCE_DECISIONS.length} decisions agree with the module (${FENCE_DECISIONS.map((d) => d.name).join(", ")})`
      : "packet decisions differ from the module",
  );
}

// ---- retention -------------------------------------------------------------
{
  const contractOk = same(packet.retention, FENCE_RETENTION);
  const behaviour = [];
  try {
    const floorFence = createIntentFence({
      maxTimeoutSeconds: 60,
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
      fenceRetentionSeconds: 150,
      store: createFenceMemoryStore(),
    });
    behaviour.push(["floor accepted (max(90+60, 150) = 150)", floorFence.floorSeconds === 150 && floorFence.fenceRetentionSeconds === 150]);
    let lowThrew = false;
    try {
      createIntentFence({
        maxTimeoutSeconds: 60,
        reservationTtlSeconds: 90,
        artifactRetentionSeconds: 150,
        fenceRetentionSeconds: 149,
        store: createFenceMemoryStore(),
      });
    } catch {
      lowThrew = true;
    }
    behaviour.push(["fenceRetentionSeconds below the floor is rejected", lowThrew]);
    const higher = createIntentFence({
      clock: () => 1000,
      maxTimeoutSeconds: 60,
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
      fenceRetentionSeconds: 200,
      store: createFenceMemoryStore(),
    });
    const opened = higher.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-A-0001" });
    behaviour.push(["own retention is used, not the artifact floor", opened.code === "FENCE_OPENED" && opened.retainedUntil === 1200]);
    behaviour.push(["expiry is not a refusal", (() => {
      const fence = createIntentFence({
        clock: () => 1200,
        maxTimeoutSeconds: 60,
        reservationTtlSeconds: 90,
        artifactRetentionSeconds: 150,
        fenceRetentionSeconds: 200,
        store: higher.store,
      });
      const r = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-B-0002" });
      return r.code === "FENCE_OPENED" && r.retainedUntil === 1400 && r.replacedExpiredPurchaseId === "fence-A-0001";
    })()]);
    const released = createIntentFence({
      clock: () => 1000,
      maxTimeoutSeconds: 60,
      reservationTtlSeconds: 90,
      fenceRetentionSeconds: 200,
      store: createFenceMemoryStore(),
    });
    released.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-A-0001" });
    released.release({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-A-0001" });
    const afterRelease = released.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-B-0002" });
    behaviour.push(["released fence allows a new purchase id", afterRelease.code === "FENCE_OPENED" && afterRelease.replacedReleasedPurchaseId === "fence-A-0001"]);
  } catch (e) {
    behaviour.push([`threw: ${e.message}`, false]);
  }
  const failed = behaviour.filter(([, ok]) => !ok).map(([name]) => name);
  const ok = contractOk && failed.length === 0;
  record(
    "retention",
    ok,
    ok
      ? `rule agrees · ${behaviour.length}/${behaviour.length} retention cases agree · own field, floor never inherited`
      : `${contractOk ? "" : "packet retention differs from the module · "}${failed.join(", ")}`,
  );
}

// ---- rules -----------------------------------------------------------------
{
  const ok = same(packet.rules, FENCE_RULES);
  record(
    "rules",
    ok,
    ok ? `${FENCE_RULES.length} fence rules agree with the module` : "packet rules differ from the module",
  );
}

// ---- fence_behaviour -------------------------------------------------------
{
  let now = 1000;
  const store = createFenceMemoryStore();
  const fence = createIntentFence({
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
    fenceRetentionSeconds: 200,
    store,
  });
  const cases = [];
  const a = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-A-0001" });
  cases.push(["claim opens a fence for the first purchase", a.code === "FENCE_OPENED" && a.retainedUntil === 1200 && store.size() === 1]);
  const samePurchase = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-A-0001" });
  cases.push(["same purchase id sees the fence as its own", samePurchase.code === "FENCE_SAME_PURCHASE" && samePurchase.heldByPurchaseId === "fence-A-0001"]);
  const held = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-B-0002" });
  cases.push(["different purchase id is held while unresolved", held.code === "FENCE_HELD" && held.heldByPurchaseId === "fence-A-0001" && held.retainedUntil === 1200 && store.size() === 1]);
  const otherOwner = fence.claim({ owner: "buyer-B", intentDigest: DIGEST, purchaseId: "fence-C-0003" });
  cases.push(["another owner has a separate fence", otherOwner.code === "FENCE_OPENED"]);
  const wrongRelease = fence.release({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-B-0002" });
  cases.push(["only the holder can release the fence", wrongRelease.code === "FENCE_NOT_HOLDER"]);
  now = 1199;
  const before = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-B-0002" });
  cases.push(["held at retainedUntil - 1", before.code === "FENCE_HELD"]);
  now = 1200;
  const expired = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-B-0002" });
  cases.push(["expired fence opens for the new purchase id", expired.code === "FENCE_OPENED" && expired.replacedExpiredPurchaseId === "fence-A-0001" && expired.retainedUntil === 1400]);
  const status = fence.status({ owner: OWNER, intentDigest: DIGEST });
  cases.push(["status reports the new holder and boundary", status.state === "OPEN" && status.purchaseId === "fence-B-0002" && status.expired === false]);
  const released = fence.release({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-B-0002", reason: "settled" });
  const afterRelease = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: "fence-D-0004" });
  cases.push(["release permits a later separate purchase", released.code === "FENCE_RELEASED" && afterRelease.code === "FENCE_OPENED" && afterRelease.replacedReleasedPurchaseId === "fence-B-0002"]);
  const invalid = fence.claim({ owner: OWNER, intentDigest: "not-a-digest", purchaseId: "fence-E-0005" });
  cases.push(["malformed intent digest is rejected", invalid.code === "INVALID_INTENT_DIGEST"]);

  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  record(
    "fence_behaviour",
    failed.length === 0,
    failed.length === 0 ? `${cases.length}/${cases.length} fence cases agree` : failed.join(", "),
  );
}

// ---- vectors ---------------------------------------------------------------
{
  const vectors = Array.isArray(packet.vectors) ? packet.vectors : [];
  const match = same(vectors, VECTORS);
  let now = 1000;
  const fence = createIntentFence({
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
    fenceRetentionSeconds: 200,
    store: createFenceMemoryStore(),
  });
  const behaviour = [];
  for (const vector of vectors) {
    for (const c of vector.cases ?? []) {
      if (Number.isFinite(c.at)) now = c.at;
      const got = fence.claim({ owner: OWNER, intentDigest: DIGEST, purchaseId: c.purchaseId });
      const expected = c.expected ?? {};
      const ok = Object.keys(expected).length > 0 && Object.entries(expected).every(([k, v]) => same(got[k], v));
      behaviour.push([`${vector.id}: ${c.name} -> ${JSON.stringify(expected)}`, ok, got]);
    }
  }
  const failedCases = behaviour.filter(([, ok]) => !ok).map(([name]) => name);
  const ok = match && failedCases.length === 0;
  record(
    "vectors",
    ok,
    ok
      ? `${vectors.length} vector · ${behaviour.length}/${behaviour.length} cases resolve as expected (held while unresolved, expires at its own retention boundary, new purchase id stays a separate purchase)`
      : `${match ? "" : "vectors differ from the module · "}${failedCases.join(", ")}`,
  );
}

// ---- report ----------------------------------------------------------------
const failed = checks.filter((c) => !c.ok);
const report = {
  packet: INTENT_FENCE_PACKET_ID,
  packetPath: packetPath.startsWith(REPO) ? packetPath.slice(REPO.length + 1).replace(/\\/g, "/") : packetPath,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const digest = sha256(encoded);

if (asJson) {
  process.stdout.write(encoded);
} else {
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(20)} ${c.detail}`);
  console.log(`\n${report.passed}/${checks.length} checks agreed · report sha256 ${digest}`);
  console.log(
    failed.length
      ? "INTENT-FENCE-SYNC: DRIFT — the packet and the fence rules no longer agree."
      : "INTENT-FENCE-SYNC OK — the separate fence contract and its executable rules agree. Agreement is not a safety or conformance claim.",
  );
}
if (failed.length) {
  console.error(JSON.stringify(failed, null, 2));
  process.exitCode = 1;
}
