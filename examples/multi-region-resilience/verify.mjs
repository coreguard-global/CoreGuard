#!/usr/bin/env node
// Independent verifier for a CG-MR/1 simulation result file.
// Reads only the result JSON and uses node:crypto; imports no CoreGuard module.
// Usage: node examples/multi-region-resilience/verify.mjs /tmp/mr-result.json

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const BACKUP_SCHEMA = "coreguard.multi-region-resilience.backup/1";
const RESULT_SCHEMA = "coreguard.multi-region-resilience.result/1";

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

function digestObject(value) {
  return "sha256:" + createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function checkBackup(backup, label, errors) {
  if (!backup || typeof backup !== "object" || Array.isArray(backup)) {
    errors.push(`${label}: backup object missing`);
    return;
  }
  if (backup.schema !== BACKUP_SCHEMA) errors.push(`${label}: backup schema mismatch`);
  if (!Number.isInteger(backup.epoch) || backup.epoch < 0) errors.push(`${label}: backup epoch invalid`);
  if (!Array.isArray(backup.entries)) {
    errors.push(`${label}: backup entries missing`);
    return;
  }
  const contiguous = backup.entries.every((entry, index) => entry && entry.seq === index + 1
    && typeof entry.requestId === "string" && entry.requestId.length > 0
    && typeof entry.payloadDigest === "string" && entry.payloadDigest.length > 0);
  if (!contiguous) errors.push(`${label}: backup entries are not contiguous`);
  if (backup.digest !== digestObject(backup.entries)) errors.push(`${label}: backup digest does not match entries`);
}

function main() {
  const inputPath = process.argv[2] ? path.resolve(process.argv[2]) : null;
  if (!inputPath) {
    console.error("usage: node examples/multi-region-resilience/verify.mjs <result.json>");
    process.exitCode = 2;
    return;
  }
  const result = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const errors = [];

  if (result.schema !== RESULT_SCHEMA) errors.push("unexpected result schema");
  if (result.synthetic !== true) errors.push("result is not marked synthetic");
  if (result.quorum !== 2 || !Array.isArray(result.regions) || result.regions.length !== 3) {
    errors.push("result must describe a three-region quorum-2 simulation");
  }
  const boundary = result.boundaryDeclaration;
  if (!boundary || typeof boundary !== "object") {
    errors.push("boundary declaration missing");
  } else {
    for (const flag of ["syntheticOnly", "offline", "sameHostFilesystem", "simulatedPartitions", "noProductionDeployment", "noNetworkCalls", "notRealMultiRegionHA", "noConsensusProtocol"]) {
      if (boundary[flag] !== true) errors.push(`boundary flag not true: ${flag}`);
    }
    if (boundary.productionStatus !== "HOLD") errors.push("boundary productionStatus must stay HOLD");
  }

  const records = Array.isArray(result.results) ? result.results : [];
  if (records.length === 0) errors.push("no result records");
  if (!result.summary || result.summary.scenarios !== records.length) errors.push("summary.scenarios does not match results length");
  if (!result.summary || result.summary.matched !== records.filter((r) => r.match === true).length) errors.push("summary.matched does not match verified records");
  if (!result.summary || result.summary.mismatched !== 0) errors.push("summary reports mismatched scenarios");
  if (!result.summary || !Array.isArray(result.summary.invariantViolations) || result.summary.invariantViolations.length !== 0) {
    errors.push("summary contains invariant violations");
  }

  for (const record of records) {
    const id = record.id || "record";
    if (typeof record.id !== "string" || typeof record.group !== "string" || typeof record.title !== "string") {
      errors.push(`${id}: record fields missing`);
    }
    if (!record.observed || typeof record.observed !== "object") errors.push(`${id}: observed result missing`);
    if (record.match !== true) errors.push(`${id}: expected/observed mismatch`);
    if (record.observed?.decision === "HOLD" && record.observed?.committedUnchanged === false) {
      errors.push(`${id}: HOLD changed committed state`);
    }
    if (record.observed?.decision === "COMMITTED" && typeof record.observed?.acks === "number" && record.observed.acks < 2) {
      errors.push(`${id}: committed result has fewer than quorum acks`);
    }
    if (record.artifacts && record.artifacts.backup !== null && record.artifacts.backup !== undefined) {
      checkBackup(record.artifacts.backup, id, errors);
    }
  }

  console.log(`Independent verification: ${inputPath}`);
  console.log(`  synthetic boundary: ${boundary?.productionStatus === "HOLD" ? "declared (production HOLD)" : "MISSING"}`);
  console.log(`  records verified: ${records.length}`);
  console.log(`  expected outcomes matched: ${records.filter((r) => r.match === true).length}/${records.length}`);
  console.log(`  backup digests recomputed: ${records.filter((r) => r.artifacts?.backup).length}`);
  if (errors.length > 0) {
    for (const error of errors.slice(0, 25)) console.log(`  FAIL: ${error}`);
    console.log(`INDEPENDENT VERIFICATION: FAIL (${errors.length} errors)`);
    process.exitCode = 1;
    return;
  }
  console.log("INDEPENDENT VERIFICATION: PASS");
  console.log("Boundary: local synthetic simulation only; not a production multi-region deployment, not a consensus protocol, and not an availability or disaster-recovery guarantee.");
}

main();
