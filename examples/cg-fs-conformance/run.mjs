#!/usr/bin/env node
/**
 * CG-FS/1 conformance replay against the public DSHCorrectover first-seen v1
 * vector family.
 *
 * The question this answers is the one DSHCorrectover raised: can a third
 * party recompute the grant snapshot from the grant record alone, without
 * trusting the grantor? Yes. CG-FS/1 stores both the normalized tools/list and
 * its digest in the grant snapshot; this runner recomputes the digest from
 * `grant.tools` with CoreGuard's public normalizer and compares it with the
 * recorded value before it classifies a single case.
 *
 * Family verdicts (BOUND / DRIFT / UNVERIFIABLE) are mapped from that replay.
 * The output also records CoreGuard's own stricter verdict:
 *
 *   BOUND + identical         -> CoreGuard MATCH
 *   BOUND + narrowed          -> CoreGuard FIRST_SEEN (any change needs consent)
 *   DRIFT                     -> CoreGuard FIRST_SEEN
 *   UNVERIFIABLE              -> CoreGuard INVALID / GRANT_DIGEST_MISMATCH
 *
 * The narrowed case is disclosed on purpose: the family asks whether the
 * current surface stays inside the granted surface; CG-FS/1 asks the stricter
 * question whether the grant boundary changed at all. Both answers are shown.
 *
 * Offline, deterministic, no network, no keys, no execution. The fixture is a
 * byte-for-byte copy of DSHCorrectover/mcp-trust-failopen
 * vectors/first-seen-v1.json at sha256
 * f784c52a3f26cbee8a891d180821c38553194198b960dbd7e83ec750193fa46f.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { normalizeGrantManifest, verifyGrantFirstSeen } from "../../packages/agent-commerce/first-seen.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const VECTOR_FAMILY = "first-seen";
export const VECTOR_VERSION = "v1";
export const VECTOR_SHA256 = "f784c52a3f26cbee8a891d180821c38553194198b960dbd7e83ec750193fa46f";
export const DEFAULT_VECTOR_PATH = path.join(HERE, "fixtures", "first-seen-v1.json");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function toolKey(tool) {
  return JSON.stringify([tool.name, tool.hash]);
}

export function loadVectors(file = DEFAULT_VECTOR_PATH) {
  const bytes = fs.readFileSync(file);
  const digest = sha256(bytes);
  const vector = JSON.parse(bytes.toString("utf8"));
  return { vector, digest, path: file };
}

/**
 * Replay one family case.
 *
 * `snapshotRecomputed` is the load-bearing proof: the family snapshot hash is
 * rebuilt from `grant.tools` using the public normalizer, not accepted from
 * the grantor. A mismatch is UNVERIFIABLE before any BOUND/DRIFT decision.
 */
export function evaluateCase(vectorCase) {
  const grant = vectorCase?.grant;
  const current = vectorCase?.current;
  const grantedTools = Array.isArray(grant?.tools) ? grant.tools : null;
  const currentTools = Array.isArray(current?.tools) ? current.tools : null;

  const grantNorm = grantedTools ? normalizeGrantManifest(grantedTools) : null;
  const currentNorm = currentTools ? normalizeGrantManifest(currentTools) : null;

  let snapshotRecomputed = false;
  let familyVerdict = "UNVERIFIABLE";
  let familyDetail = "";

  if (!grantNorm || !grantNorm.ok) {
    familyDetail = "grant tools are missing or malformed";
  } else if (!currentNorm || !currentNorm.ok) {
    familyDetail = "current tools are missing or malformed";
  } else {
    const recomputed = grantNorm.manifestDigest.replace(/^sha256:/, "");
    snapshotRecomputed = recomputed === grant.snapshot_sha256;
    if (!snapshotRecomputed) {
      familyDetail = "recorded snapshot_sha256 does not recompute from grant.tools";
    } else {
      const grantedKeys = new Set(grantedTools.map(toolKey));
      const familyBound = currentTools.every((tool) => grantedKeys.has(toolKey(tool)));
      familyVerdict = familyBound ? "BOUND" : "DRIFT";
      familyDetail = familyBound
        ? "current surface is identical to or inside the granted surface"
        : "current surface has a tool or tool hash that was never granted";
    }
  }

  let coreVerdict = "INVALID";
  let coreCode = "MALFORMED_MANIFEST";
  if (grantNorm && grantNorm.ok && currentNorm && currentNorm.ok && typeof grant.snapshot_sha256 === "string") {
    const recordedDigest = grant.snapshot_sha256.startsWith("sha256:")
      ? grant.snapshot_sha256
      : "sha256:" + grant.snapshot_sha256;
    const core = verifyGrantFirstSeen({
      grant: {
        grantId: vectorCase.id,
        tools: grantedTools,
        manifestDigest: recordedDigest,
      },
      current: currentTools,
    });
    coreVerdict = core.verdict;
    coreCode = core.code;
  }

  const expected = vectorCase.expected;
  return {
    id: vectorCase.id,
    description: vectorCase.desc ?? "",
    expected,
    familyVerdict,
    familyDetail,
    snapshotRecomputed,
    coreVerdict,
    coreCode,
    pass: familyVerdict === expected,
  };
}

export function evaluateVectors(vector) {
  const cases = Array.isArray(vector?.cases) ? vector.cases : [];
  const results = cases.map(evaluateCase);
  return {
    family: vector?.family ?? null,
    version: vector?.version ?? null,
    caseCount: cases.length,
    passed: results.filter((r) => r.pass).length,
    ok: results.length > 0 && results.every((r) => r.pass),
    cases: results,
  };
}

export function runVectors(file = DEFAULT_VECTOR_PATH) {
  const { vector, digest, path: source } = loadVectors(file);
  const evaluation = evaluateVectors(vector);
  const familyOk = evaluation.family === VECTOR_FAMILY;
  const versionOk = evaluation.version === VECTOR_VERSION;
  const digestOk = digest === VECTOR_SHA256;
  return {
    ...evaluation,
    vectorSha256: digest,
    vectorSha256Expected: VECTOR_SHA256,
    source,
    familyOk,
    versionOk,
    digestOk,
    ok: familyOk && versionOk && digestOk && evaluation.ok,
  };
}

function print(result) {
  console.log("CG-FS/1 CONFORMANCE - DSHCorrectover first-seen v1");
  console.log("vector          " + result.vectorSha256 + " (" + (result.digestOk ? "PIN MATCH" : "PIN MISMATCH") + ")");
  console.log("family          " + result.family + "/" + result.version + (result.familyOk && result.versionOk ? "" : " (UNEXPECTED)"));
  for (const item of result.cases) {
    console.log(
      item.id.padEnd(22) +
        " expected " +
        String(item.expected).padEnd(12) +
        " family " +
        String(item.familyVerdict).padEnd(12) +
        " core " +
        (item.coreVerdict + "/" + item.coreCode).padEnd(32) +
        " snapshot " +
        (item.snapshotRecomputed ? "RECOMPUTED" : "NOT-RECOMPUTABLE") +
        " - " +
        (item.pass ? "PASS" : "FAIL"),
    );
  }
  console.log(
    "RESULT: " +
      result.passed +
      "/" +
      result.caseCount +
      " PASS - snapshots recomputed from the grant record alone: " +
      result.cases.filter((c) => c.snapshotRecomputed).length +
      "/" +
      result.caseCount +
      " - exit " +
      (result.ok ? "0" : "1"),
  );
}

function main() {
  const args = process.argv.slice(2);
  const fileIndex = args.indexOf("--file");
  const file = fileIndex >= 0 && args[fileIndex + 1] ? path.resolve(args[fileIndex + 1]) : DEFAULT_VECTOR_PATH;
  try {
    const result = runVectors(file);
    print(result);
    process.exitCode = result.ok ? 0 : 1;
  } catch (err) {
    console.error("CG-FS/1 conformance replay failed: " + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
