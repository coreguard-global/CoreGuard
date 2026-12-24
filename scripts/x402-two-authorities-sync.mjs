#!/usr/bin/env node
/**
 * x402-two-authorities-sync.mjs — guards the frozen CG-X402-TWO-AUTHORITIES/1
 * packet and proves the Node and Python legs print byte-identical canonical
 * reports over its vectors.
 *
 * Checks:
 *   packet_digest   normalized packet bytes digest to the frozen pin
 *   packet_shape    identity and 11 named vectors
 *   runtime_parity  Node and Python exit 0, print identical bytes, 11/11
 *
 * Usage: node scripts/x402-two-authorities-sync.mjs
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
const PACKET_PATH = join(REPO, "spec", "x402-two-authorities-v0.1.json");
const NODE_LEG = join(REPO, "packages", "x402", "two-authorities.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_two_authorities.py");
const FROZEN_PACKET_SHA256 = "553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b";
const FROZEN_PACKET_BYTES = 17709;
const EXPECTED_IDS = [
  "store-settled-rail-observed",
  "store-settled-rail-absent",
  "rail-malformed-fee-missing",
  "rail-unbound-other-purchase",
  "rail-transaction-mismatch",
  "rail-failed-store-settled",
  "rail-success-store-signed",
  "store-settled-receipt-missing",
  "multi-fault-malformed-beats-unbound-and-mismatch",
  "multi-fault-transaction-mismatch-beats-rail-failed",
  "rail-success-without-store-row",
];

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
let packet;
try {
  packet = JSON.parse(readFileSync(PACKET_PATH, "utf8"));
} catch (error) {
  process.stderr.write(`x402-two-authorities-sync: cannot read packet: ${error.message}\n`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

{
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const digest = sha256(normalized);
  const bytes = Buffer.byteLength(normalized, "utf8");
  const ok = digest === FROZEN_PACKET_SHA256 && bytes === FROZEN_PACKET_BYTES;
  record("packet_digest", ok, `${bytes} bytes · sha256 ${digest.slice(0, 16)}${ok ? "" : ` (pinned ${FROZEN_PACKET_BYTES} / ${FROZEN_PACKET_SHA256.slice(0, 16)})`}`);
}

{
  const vectors = Array.isArray(packet.vectors) ? packet.vectors : [];
  const ids = vectors.map((v) => v.id);
  const ok =
    packet.packetId === "x402-two-authorities-v0.1" &&
    packet.spec === "CG-X402-TWO-AUTHORITIES/1" &&
    ids.length === EXPECTED_IDS.length &&
    ids.every((id, i) => id === EXPECTED_IDS[i]) &&
    Array.isArray(packet.precedence) &&
    packet.precedence.length === 9 &&
    vectors.every((v) => v.expected && typeof v.expected.verdict === "string");
  record("packet_shape", ok, ok ? `${ids.length} vectors · 9 precedence rules · expected view on every vector` : `unexpected shape: ${ids.join(", ")}`);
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
  const ok =
    nodeRun.status === 0 &&
    pyRun.status === 0 &&
    bytesEqual &&
    report?.packet === "x402-two-authorities-v0.1" &&
    report?.spec === "CG-X402-TWO-AUTHORITIES/1" &&
    report?.passed === EXPECTED_IDS.length &&
    report?.failed === 0;
  record(
    "runtime_parity",
    ok,
    ok
      ? `${report.passed}/${report.cases.length} vectors · node and python byte-identical (${Buffer.byteLength(nodeRun.stdout, "utf8")} bytes) · report sha256 ${sha256(nodeRun.stdout)}`
      : `node exit ${nodeRun.status}, python exit ${pyRun.status}, bytes equal ${bytesEqual}, report ${nodeRun.stdout.slice(0, 160)}${nodeRun.stderr ? `, node stderr ${nodeRun.stderr.slice(0, 160)}` : ""}${pyRun.stderr ? `, py stderr ${pyRun.stderr.slice(0, 160)}` : ""}`,
  );
}

const failed = checks.filter((c) => !c.ok);
for (const c of checks) process.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(16)} ${c.detail}\n`);
process.stdout.write(`${checks.length - failed.length}/${checks.length} checks agreed\n`);
process.stdout.write(
  failed.length
    ? "TWO-AUTHORITIES-SYNC: DRIFT\n"
    : "TWO-AUTHORITIES-SYNC OK — the frozen packet, both runtimes and the pinned precedence agree. Agreement is not a finality or safety claim.\n",
);
if (failed.length) process.exitCode = 1;
