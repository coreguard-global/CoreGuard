#!/usr/bin/env node
/**
 * x402-fence-release-boundary-sync.mjs — guards the separate frozen boundary
 * packet and its pre-registered run.
 *
 * Checks:
 *   packet_digest   normalized packet bytes digest to the frozen pin
 *   packet_shape    identity, separateCoverage, three case ids, rules, pins
 *   pins            x402-intent-fence-v0.1 and x402-identical-offer-v0.1 digests
 *                   still match the bytes on disk
 *   prereg_stable   two runs of the pre-registered script print identical JSON,
 *                   exit 0, and report 3/3 with zero failures
 *
 * Usage: node scripts/x402-fence-release-boundary-sync.mjs [--json]
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/error.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const PACKET_PATH = join(REPO, "spec", "x402-fence-release-boundary-v0.1.json");
const PREREG = join(HERE, "x402-fence-release-boundary-prereg.mjs");
const FROZEN_PACKET_SHA256 = "81b1bef778a4d450a0d1b4af129a3a0273104dfda967632aafec7834e19a805e";
const FROZEN_PACKET_BYTES = 5508;
const EXPECTED_CASE_IDS = [
  "fresh-id-after-terminal-release",
  "fresh-id-held-without-release",
  "fresh-id-after-fence-expiry-signed-unsettled",
];

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const asJson = process.argv.includes("--json");

let packet;
try {
  packet = JSON.parse(readFileSync(PACKET_PATH, "utf8"));
} catch (error) {
  process.stderr.write(`x402-fence-release-boundary-sync: cannot read packet: ${error.message}\n`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

{
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const digest = sha256(normalized);
  const bytes = Buffer.byteLength(normalized, "utf8");
  const ok = digest === FROZEN_PACKET_SHA256 && bytes === FROZEN_PACKET_BYTES;
  record("packet_digest", ok, `${bytes} bytes · sha256 ${digest.slice(0, 16)}${ok ? "" : ` (pinned ${FROZEN_PACKET_SHA256.slice(0, 16)}, ${FROZEN_PACKET_BYTES} bytes)`}`);
}

{
  const cases = Array.isArray(packet.cases) ? packet.cases : [];
  const ids = cases.map((c) => c.id);
  const ok =
    packet.packetId === "x402-fence-release-boundary-v0.1" &&
    packet.spec === "CG-X402-FENCE-RELEASE/1" &&
    packet.separateCoverage === true &&
    ids.length === EXPECTED_CASE_IDS.length &&
    ids.every((id, i) => id === EXPECTED_CASE_IDS[i]) &&
    Array.isArray(packet.rules) &&
    packet.rules.length === 5 &&
    Array.isArray(packet.notClaimed) &&
    packet.notClaimed.length === 3;
  record("packet_shape", ok, ok ? `${ids.length} cases · 5 rules · 3 not-claimed lines · separate coverage` : `unexpected packet shape: cases=${ids.join(", ")}`);
}

{
  const pins = packet.pins ?? {};
  const pair = [
    ["spec/x402-intent-fence-v0.1.json", pins.intentFenceDigest],
    ["spec/x402-identical-offer-v0.1.json", pins.identicalOfferDigest],
  ];
  const results = pair.map(([path, pinned]) => {
    const parsed = JSON.parse(readFileSync(join(REPO, path), "utf8"));
    return sha256(JSON.stringify(parsed, null, 2) + "\n") === pinned;
  });
  const ok = results.every(Boolean);
  record("pins", ok, ok ? `2 packet pins agree with the frozen bytes on disk` : `packet pin mismatch: ${results.map((r, i) => `${pair[i][0]}=${r}`).join(", ")}`);
}

{
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const first = spawnSync(process.execPath, [PREREG, "--json"], { cwd: REPO, encoding: "utf8", env });
  const second = spawnSync(process.execPath, [PREREG, "--json"], { cwd: REPO, encoding: "utf8", env });
  let report = null;
  try {
    report = JSON.parse(first.stdout);
  } catch {
    report = null;
  }
  const ok =
    first.status === 0 &&
    second.status === 0 &&
    first.stdout === second.stdout &&
    report?.packet === "x402-fence-release-boundary-v0.1" &&
    report?.packetSha256 === FROZEN_PACKET_SHA256 &&
    report?.passed === 3 &&
    report?.failed === 0;
  record(
    "prereg_stable",
    ok,
    ok
      ? `3/3 cases · two runs byte-identical · report sha256 ${sha256(first.stdout)}`
      : `first exit ${first.status}, second exit ${second.status}, outputs equal ${first.stdout === second.stdout}, report ${first.stdout.slice(0, 200)}${first.stderr ? `, stderr ${first.stderr.slice(0, 200)}` : ""}`,
  );
}

const failed = checks.filter((c) => !c.ok);
const encoded = JSON.stringify({ packet: packet.packetId, checks, passed: checks.length - failed.length, failed: failed.length }, null, 2) + "\n";
if (asJson) {
  process.stdout.write(encoded);
} else {
  for (const c of checks) process.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(16)} ${c.detail}\n`);
  process.stdout.write(`${checks.length - failed.length}/${checks.length} checks agreed · report sha256 ${sha256(encoded)}\n`);
  process.stdout.write(failed.length ? "FENCE-RELEASE-BOUNDARY-SYNC: DRIFT\n" : "FENCE-RELEASE-BOUNDARY-SYNC OK — the separate boundary packet and its pre-registered run agree. Agreement is not a safety or conformance claim.\n");
}
if (failed.length) process.exitCode = 1;
