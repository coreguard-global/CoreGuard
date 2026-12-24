#!/usr/bin/env node
/**
 * x402-two-authorities-v02-sync.mjs — guards the frozen CG-X402-TWO-AUTHORITIES/2
 * packet, confirms the frozen v0.1 packet is untouched, and proves the Node
 * and Python legs print byte-identical canonical reports over its vectors.
 *
 * Checks:
 *   v01_untouched   v0.1 packet bytes and digest still match their frozen pin
 *   packet_digest   normalized v0.2 packet bytes digest to the frozen pin
 *   packet_shape    identity, 18 named vectors, 13 precedence rules
 *   runtime_parity  Node and Python exit 0, print identical bytes, 18/18
 *
 * Usage: node scripts/x402-two-authorities-v02-sync.mjs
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
const PACKET_PATH = join(REPO, "spec", "x402-two-authorities-v0.2.json");
const V01_PACKET_PATH = join(REPO, "spec", "x402-two-authorities-v0.1.json");
const NODE_LEG = join(REPO, "packages", "x402", "two-authorities-v0.2.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_two_authorities_v02.py");
const FROZEN_PACKET_SHA256 = "26d445e23c37e7ba6019015dc4c5330b3534ec5fce53249ff1649fe0825ce1fe";
const FROZEN_PACKET_BYTES = 58967;
const FROZEN_REPORT_SHA256 = "445168a4ceebbaaa83fe13a8789414fc77c0a0c0c6722dec26cb8fb3aedf2b7f";
const V01_PACKET_SHA256 = "553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b";
const V01_PACKET_BYTES = 17709;
const EXPECTED_IDS = [
  "store-settled-top-level-split-observed",
  "store-settled-child-entry-split-observed",
  "store-settled-duplicate-entries-ambiguous",
  "store-settled-rail-absent-within-window",
  "store-settled-rail-absent-after-coverage",
  "store-signed-rail-absent-after-coverage",
  "store-settled-payee-mismatch-floor-edge",
  "store-settled-payee-wrong-account",
  "store-settled-rail-failed-consensus-fee",
  "store-signed-rail-failed-pending",
  "store-settled-large-amount-exact-split",
  "rail-unbound-other-intent",
  "rail-malformed-fee-missing",
  "multi-fault-malformed-beats-unbound-and-failed",
  "multi-fault-ambiguous-beats-receipt-missing",
  "rail-entry-missing-selector",
  "store-signed-rail-success-observed",
  "rail-success-without-store-row",
];

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
let packet;
try {
  packet = JSON.parse(readFileSync(PACKET_PATH, "utf8"));
} catch (error) {
  process.stderr.write(`x402-two-authorities-v02-sync: cannot read packet: ${error.message}\n`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

{
  let ok = false;
  let detail = "v0.1 packet unreadable";
  try {
    const v01 = JSON.parse(readFileSync(V01_PACKET_PATH, "utf8"));
    const normalized = JSON.stringify(v01, null, 2) + "\n";
    const digest = sha256(normalized);
    const bytes = Buffer.byteLength(normalized, "utf8");
    ok = digest === V01_PACKET_SHA256 && bytes === V01_PACKET_BYTES;
    detail = `${bytes} bytes · sha256 ${digest.slice(0, 16)}${ok ? " (unchanged)" : " (v0.1 moved)"}`;
  } catch (error) {
    detail = `v0.1 read error: ${error.message}`;
  }
  record("v01_untouched", ok, detail);
}

{
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const digest = sha256(normalized);
  const bytes = Buffer.byteLength(normalized, "utf8");
  const ok = digest === FROZEN_PACKET_SHA256 && bytes === FROZEN_PACKET_BYTES;
  record(
    "packet_digest",
    ok,
    `${bytes} bytes · sha256 ${digest.slice(0, 16)}${ok ? "" : ` (pinned ${FROZEN_PACKET_BYTES} / ${FROZEN_PACKET_SHA256.slice(0, 16)})`}`,
  );
}

{
  const vectors = Array.isArray(packet.vectors) ? packet.vectors : [];
  const ids = vectors.map((v) => v.id);
  const ok =
    packet.packetId === "x402-two-authorities-v0.2" &&
    packet.spec === "CG-X402-TWO-AUTHORITIES/2" &&
    ids.length === EXPECTED_IDS.length &&
    ids.every((id, i) => id === EXPECTED_IDS[i]) &&
    Array.isArray(packet.precedence) &&
    packet.precedence.length === 13 &&
    Array.isArray(packet.rules) &&
    packet.rules.length >= 16 &&
    vectors.every(
      (v) =>
        v.expected &&
        typeof v.expected.verdict === "string" &&
        v.expected.railBinding === "caller_asserted_not_observed",
    ) &&
    typeof packet.claimBoundary === "string" &&
    packet.claimBoundary.includes("asserted, not observed");
  record(
    "packet_shape",
    ok,
    ok
      ? `${ids.length} vectors · 13 precedence rules · asserted binding marked in every view`
      : `unexpected shape: ${ids.join(", ")}`,
  );
}

{
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  env.PYTHONIOENCODING = env.PYTHONIOENCODING || "utf-8";
  const nodeRun = spawnSync(process.execPath, [NODE_LEG, "--packet", PACKET_PATH], { cwd: REPO, encoding: "utf8", env });
  const pyRun = spawnSync(PYTHON3, [PY_LEG, "--packet", PACKET_PATH], { cwd: REPO, encoding: "utf8", env });
  let report = null;
  try {
    report = JSON.parse(nodeRun.stdout);
  } catch {
    report = null;
  }
  const bytesEqual = normNL(nodeRun.stdout) === normNL(pyRun.stdout);
  const reportDigest = sha256(nodeRun.stdout);
  const ok =
    nodeRun.status === 0 &&
    pyRun.status === 0 &&
    bytesEqual &&
    report?.packet === "x402-two-authorities-v0.2" &&
    report?.spec === "CG-X402-TWO-AUTHORITIES/2" &&
    report?.passed === EXPECTED_IDS.length &&
    report?.failed === 0 &&
    reportDigest === FROZEN_REPORT_SHA256;
  record(
    "runtime_parity",
    ok,
    ok
      ? `${report.passed}/${report.cases.length} vectors · node and python byte-identical (${Buffer.byteLength(nodeRun.stdout, "utf8")} bytes) · report sha256 ${reportDigest}`
      : `node exit ${nodeRun.status}, python exit ${pyRun.status}, bytes equal ${bytesEqual}, report sha256 ${reportDigest}, report ${nodeRun.stdout.slice(0, 160)}${nodeRun.stderr ? `, node stderr ${nodeRun.stderr.slice(0, 160)}` : ""}${pyRun.stderr ? `, py stderr ${pyRun.stderr.slice(0, 160)}` : ""}`,
  );
}

const failed = checks.filter((c) => !c.ok);
for (const c of checks) process.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(16)} ${c.detail}\n`);
process.stdout.write(`${checks.length - failed.length}/${checks.length} checks agreed\n`);
process.stdout.write(
  failed.length
    ? "TWO-AUTHORITIES-V02-SYNC: DRIFT\n"
    : "TWO-AUTHORITIES-V02-SYNC OK — the frozen v0.2 packet, the untouched v0.1 packet and both runtimes agree. Agreement is not a finality or safety claim.\n",
);
if (failed.length) process.exitCode = 1;
