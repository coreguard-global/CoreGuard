#!/usr/bin/env node
/**
 * x402-two-authorities-observations-sync.mjs — guards the frozen
 * CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1 packet, confirms the frozen v0.1 and
 * v0.2 two-authorities packets are untouched, and proves the Node and Python
 * legs print byte-identical canonical reports over its 17 vectors.
 *
 * Checks:
 *   existing_packets_untouched  v0.1 and v0.2 packet bytes and digests still match their pins
 *   packet_digest               normalized new packet bytes digest to the frozen pin
 *   packet_shape                identity, 17 named vectors, 10 precedence rules, 14 rules
 *   runtime_parity              Node and Python exit 0, print identical bytes, 17/17
 *
 * Usage: node scripts/x402-two-authorities-observations-sync.mjs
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
const PACKET_PATH = join(REPO, "spec", "x402-two-authorities-observations-v0.1.json");
const V01_PACKET_PATH = join(REPO, "spec", "x402-two-authorities-v0.1.json");
const V02_PACKET_PATH = join(REPO, "spec", "x402-two-authorities-v0.2.json");
const NODE_LEG = join(REPO, "packages", "x402", "two-authorities-observations.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_two_authorities_observations.py");
const FROZEN_PACKET_SHA256 = "45d8e7a3c963e7c3c76dac9c236352c9670b412af38e9dbda6b5cb7b17066a73";
const FROZEN_PACKET_BYTES = 53737;
const FROZEN_REPORT_SHA256 = "5aae1e7cff00fa87482ede4c3468532c458599e48aa7d56265d397721520d748";
const FROZEN_REPORT_BYTES = 11715;
const V01_PACKET_SHA256 = "553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b";
const V01_PACKET_BYTES = 17709;
const V02_PACKET_SHA256 = "26d445e23c37e7ba6019015dc4c5330b3534ec5fce53249ff1649fe0825ce1fe";
const V02_PACKET_BYTES = 58967;
const EXPECTED_IDS = [
  "two-bound-observations-disagree-success-vs-failed",
  "two-bound-observations-disagree-fee",
  "two-bound-observations-agree-control",
  "two-bound-observations-disagree-order-swapped",
  "one-transaction-two-purchase-ids",
  "one-transaction-two-purchase-ids-order-swapped",
  "one-transaction-single-purchase-control",
  "multi-fault-malformed-beats-unbound-and-failed",
  "multi-fault-unbound-beats-disagree",
  "multi-fault-receipt-missing-beats-disagree",
  "multi-fault-transaction-mismatch-beats-disagree",
  "multi-fault-disagree-beats-multiple-purchases",
  "rail-absent-empty-observation-list",
  "rail-observations-not-list-malformed",
  "store-signed-two-agreeing-success-observations",
  "identical-success-observations-different-consensus-timestamp-disagree",
  "no-store-with-bound-observation",
];

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
let packet;
try {
  packet = JSON.parse(readFileSync(PACKET_PATH, "utf8"));
} catch (error) {
  process.stderr.write(`x402-two-authorities-observations-sync: cannot read packet: ${error.message}\n`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

{
  let ok = false;
  let detail = "existing packet unreadable";
  try {
    const pins = [
      ["v0.1", V01_PACKET_PATH, V01_PACKET_BYTES, V01_PACKET_SHA256],
      ["v0.2", V02_PACKET_PATH, V02_PACKET_BYTES, V02_PACKET_SHA256],
    ];
    const results = [];
    for (const [label, path, bytesPin, shaPin] of pins) {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      const normalized = JSON.stringify(parsed, null, 2) + "\n";
      const bytes = Buffer.byteLength(normalized, "utf8");
      const digest = sha256(normalized);
      results.push({ label, ok: bytes === bytesPin && digest === shaPin, bytes, digest });
    }
    ok = results.every((r) => r.ok);
    detail = results.map((r) => `${r.label} ${r.bytes} bytes ${r.digest.slice(0, 16)}${r.ok ? "" : " (MOVED)"}`).join(" · ");
  } catch (error) {
    detail = `existing packet read error: ${error.message}`;
  }
  record("existing_packets_untouched", ok, detail);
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
  const expectedShapeOk = vectors.every(
    (v) =>
      Array.isArray(v.rows) &&
      Array.isArray(v.expected) &&
      v.expected.length === v.rows.length &&
      v.expected.every(
        (row) =>
          row &&
          typeof row.verdict === "string" &&
          typeof row.reason === "string" &&
          row.railBinding === "caller_asserted_not_observed",
      ),
  );
  const ok =
    packet.packetId === "x402-two-authorities-observations-v0.1" &&
    packet.spec === "CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1" &&
    packet.preRegistered === true &&
    ids.length === EXPECTED_IDS.length &&
    ids.every((id, i) => id === EXPECTED_IDS[i]) &&
    Array.isArray(packet.precedence) &&
    packet.precedence.length === 10 &&
    Array.isArray(packet.rules) &&
    packet.rules.length === 14 &&
    expectedShapeOk &&
    typeof packet.claimBoundary === "string" &&
    packet.claimBoundary.includes("asserted, not observed") &&
    packet.claimBoundary.includes("does not change x402-two-authorities-v0.1, x402-two-authorities-v0.2");
  record(
    "packet_shape",
    ok,
    ok
      ? `${ids.length} vectors · 10 precedence rules · 14 rules · preRegistered=true · asserted binding in every row`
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
  const reportBytes = Buffer.byteLength(nodeRun.stdout, "utf8");
  const ok =
    nodeRun.status === 0 &&
    pyRun.status === 0 &&
    bytesEqual &&
    report?.packet === "x402-two-authorities-observations-v0.1" &&
    report?.spec === "CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1" &&
    report?.passed === EXPECTED_IDS.length &&
    report?.failed === 0 &&
    reportBytes === FROZEN_REPORT_BYTES &&
    reportDigest === FROZEN_REPORT_SHA256;
  record(
    "runtime_parity",
    ok,
    ok
      ? `${report.passed}/${report.cases.length} vectors · node and python byte-identical (${reportBytes} bytes) · report sha256 ${reportDigest}`
      : `node exit ${nodeRun.status}, python exit ${pyRun.status}, bytes equal ${bytesEqual}, report sha256 ${reportDigest}, bytes ${reportBytes}, passed=${report?.passed}${nodeRun.stderr ? `, node stderr ${nodeRun.stderr.slice(0, 160)}` : ""}${pyRun.stderr ? `, py stderr ${pyRun.stderr.slice(0, 160)}` : ""}`,
  );
}

const failed = checks.filter((c) => !c.ok);
for (const c of checks) process.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(26)} ${c.detail}\n`);
process.stdout.write(`${checks.length - failed.length}/${checks.length} checks agreed\n`);
process.stdout.write(
  failed.length
    ? "TWO-AUTHORITIES-OBSERVATIONS-SYNC: DRIFT\n"
    : "TWO-AUTHORITIES-OBSERVATIONS-SYNC OK — the new observations packet, the untouched v0.1/v0.2 packets and both runtimes agree. Agreement is not a finality or safety claim.\n",
);
if (failed.length) process.exitCode = 1;
