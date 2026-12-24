#!/usr/bin/env node
/**
 * x402-fence-release-edges-sync.mjs — guards the separate frozen packet
 * x402-fence-release-edges-v0.1 and proves the Node and Python pre-registered
 * legs print byte-identical canonical reports over its four cases.
 *
 * Checks:
 *   packet_digest   normalized packet bytes digest to the frozen pin
 *   packet_shape    identity, separateCoverage, four case ids, rules, pins
 *   pins            the three earlier packet pins still match the frozen bytes
 *   runtime_parity  Node and Python exit 0, print identical bytes, 4/4
 *   node_stable     two Node runs print identical bytes, exit 0, 4/4
 *
 * Usage: node scripts/x402-fence-release-edges-sync.mjs [--json]
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/error.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const normNL = (s) => (typeof s === "string" ? s.replace(/\r\n/g, "\n") : s);
const PYTHON3 = process.platform === "win32" ? "python" : "python3";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const PACKET_PATH = join(REPO, "spec", "x402-fence-release-edges-v0.1.json");
const NODE_LEG = join(HERE, "x402-fence-release-edges-prereg.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_fence_release_edges_prereg.py");
const FROZEN_PACKET_SHA256 = "a03824e87569965491e3a3a874dd5c239252e319250183be4f390b599b0b4185";
const FROZEN_PACKET_BYTES = 9074;
const EXPECTED_CASE_IDS = [
  "foreign-or-wrong-holder-release",
  "late-settle-after-expiry",
  "new-opened-fence-reserve-fails",
  "independent-fences-other-owner-or-intent",
];

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const asJson = process.argv.includes("--json");

let packet;
try {
  packet = JSON.parse(readFileSync(PACKET_PATH, "utf8"));
} catch (error) {
  process.stderr.write(`x402-fence-release-edges-sync: cannot read packet: ${error.message}\n`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

{
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const digest = sha256(normalized);
  const bytes = Buffer.byteLength(normalized, "utf8");
  const ok = digest === FROZEN_PACKET_SHA256 && bytes === FROZEN_PACKET_BYTES;
  record(
    "packet_digest",
    ok,
    `${bytes} bytes · sha256 ${digest.slice(0, 16)}${ok ? "" : ` (pinned ${FROZEN_PACKET_SHA256.slice(0, 16)}, ${FROZEN_PACKET_BYTES} bytes)`}`,
  );
}

{
  const cases = Array.isArray(packet.cases) ? packet.cases : [];
  const ids = cases.map((c) => c.id);
  const ok =
    packet.packetId === "x402-fence-release-edges-v0.1" &&
    packet.spec === "CG-X402-FENCE-RELEASE/1" &&
    packet.separateCoverage === true &&
    ids.length === EXPECTED_CASE_IDS.length &&
    ids.every((id, i) => id === EXPECTED_CASE_IDS[i]) &&
    Array.isArray(packet.rules) &&
    packet.rules.length === 6 &&
    Array.isArray(packet.notClaimed) &&
    packet.notClaimed.length === 3 &&
    cases.every((c) => c.expect && typeof c.expect === "object");
  record(
    "packet_shape",
    ok,
    ok
      ? `${ids.length} cases · 6 rules · 3 not-claimed lines · separate coverage · expectation on every case`
      : `unexpected packet shape: cases=${ids.join(", ")}`,
  );
}

{
  const pins = packet.pins ?? {};
  const pair = [
    ["spec/x402-fence-release-boundary-v0.1.json", pins.fenceReleaseBoundaryDigest],
    ["spec/x402-intent-fence-v0.1.json", pins.intentFenceDigest],
    ["spec/x402-identical-offer-v0.1.json", pins.identicalOfferDigest],
  ];
  const results = pair.map(([path, pinned]) => {
    const parsed = JSON.parse(readFileSync(join(REPO, path), "utf8"));
    return sha256(JSON.stringify(parsed, null, 2) + "\n") === pinned;
  });
  const ok = results.every(Boolean);
  record(
    "pins",
    ok,
    ok
      ? `3 earlier packet pins agree with the frozen bytes on disk`
      : `packet pin mismatch: ${results.map((r, i) => `${pair[i][0]}=${r}`).join(", ")}`,
  );
}

{
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  env.PYTHONIOENCODING = env.PYTHONIOENCODING || "utf-8";
  const nodeRun = spawnSync(process.execPath, [NODE_LEG, "--json"], { cwd: REPO, encoding: "utf8", env });
  const pyRun = spawnSync(PYTHON3, [PY_LEG, "--json"], { cwd: REPO, encoding: "utf8", env });
  let report = null;
  try {
    report = JSON.parse(nodeRun.stdout);
  } catch {
    report = null;
  }
  const bytesEqual = normNL(nodeRun.stdout) === normNL(pyRun.stdout);
  const ok =
    nodeRun.status === 0 &&
    pyRun.status === 0 &&
    bytesEqual &&
    report?.packet === "x402-fence-release-edges-v0.1" &&
    report?.packetSha256 === FROZEN_PACKET_SHA256 &&
    report?.passed === 4 &&
    report?.failed === 0;
  record(
    "runtime_parity",
    ok,
    ok
      ? `4/4 cases · node and python byte-identical (${Buffer.byteLength(nodeRun.stdout, "utf8")} bytes) · report sha256 ${sha256(nodeRun.stdout)}`
      : `node exit ${nodeRun.status}, python exit ${pyRun.status}, bytes equal ${bytesEqual}, report ${nodeRun.stdout.slice(0, 160)}${nodeRun.stderr ? `, node stderr ${nodeRun.stderr.slice(0, 160)}` : ""}${pyRun.stderr ? `, py stderr ${pyRun.stderr.slice(0, 160)}` : ""}`,
  );
}

{
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const first = spawnSync(process.execPath, [NODE_LEG, "--json"], { cwd: REPO, encoding: "utf8", env });
  const second = spawnSync(process.execPath, [NODE_LEG, "--json"], { cwd: REPO, encoding: "utf8", env });
  let report = null;
  try {
    report = JSON.parse(first.stdout);
  } catch {
    report = null;
  }
  const ok =
    first.status === 0 &&
    second.status === 0 &&
    normNL(first.stdout) === normNL(second.stdout) &&
    report?.packet === "x402-fence-release-edges-v0.1" &&
    report?.passed === 4 &&
    report?.failed === 0;
  record(
    "node_stable",
    ok,
    ok
      ? `4/4 cases · two Node runs byte-identical · report sha256 ${sha256(first.stdout)}`
      : `first exit ${first.status}, second exit ${second.status}, outputs equal ${normNL(first.stdout) === normNL(second.stdout)}, report ${first.stdout.slice(0, 200)}${first.stderr ? `, stderr ${first.stderr.slice(0, 200)}` : ""}`,
  );
}

const failed = checks.filter((c) => !c.ok);
const encoded = JSON.stringify({ packet: packet.packetId, checks, passed: checks.length - failed.length, failed: failed.length }, null, 2) + "\n";
if (asJson) {
  process.stdout.write(encoded);
} else {
  for (const c of checks) process.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(16)} ${c.detail}\n`);
  process.stdout.write(`${checks.length - failed.length}/${checks.length} checks agreed · report sha256 ${sha256(encoded)}\n`);
  process.stdout.write(
    failed.length
      ? "FENCE-RELEASE-EDGES-SYNC: DRIFT\n"
      : "FENCE-RELEASE-EDGES-SYNC OK — the new frozen packet, both runtimes and the earlier packet pins agree. Agreement is not a safety or conformance claim.\n",
  );
}
if (failed.length) process.exitCode = 1;
