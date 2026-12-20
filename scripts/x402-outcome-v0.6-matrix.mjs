#!/usr/bin/env node
/**
 * x402-outcome-v0.6-matrix.mjs — the Node leg of the v0.6 comparability
 * matrix. It reads the frozen x402-settlement-outcome-v0.6 packet and the
 * additive precedence ladder fixture, runs every case through the executable
 * rules module, and prints a deterministic report.
 *
 * A stdlib-only Python port (implementations/python/x402_settlement_outcome_v06.py)
 * runs the same two files through its own rules and must print the same bytes.
 * Two runtimes, one frozen packet: the point is that a bad packet prints the
 * same reason in both, not whichever check ran first.
 *
 * What this is NOT: an implementation of settlement, a gateway, a conformance
 * claim or a safety claim. VERIFIED != SAFE and PASS != SAFE.
 *
 * Usage:
 *   node scripts/x402-outcome-v0.6-matrix.mjs [--packet <path>] [--precedence <path>] [--json]
 *
 * Exit: 0 every case, invariant and the pinned packet digest agree; 1 any
 * disagreement; 2 usage/read/error.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  OUTCOME_PACKET_ID,
  resolvePending,
} from "../spec/x402-settlement-outcome-v0.6.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.6.json");
const DEFAULT_PRECEDENCE = join(REPO, "test", "fixtures", "x402", "outcome-v0.6-precedence.json");
const PACKET_DIGEST_PIN = "4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e";
const SCHEMA = "x402-outcome-v0.6-matrix/1";
const HINT = Object.freeze({
  observedLagBound: "recheck_after_lag_bound",
  lagSeconds: "recheck_after_observed_lag",
  unknown: "recheck_after_next_consensus_observation",
});
const DOWNGRADES = Object.freeze([
  "positions_missing",
  "position_malformed",
  "position_unit_mismatch",
  "rail_missing",
  "rail_mismatch",
]);

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

/** Sorted-key compact JSON; matches Python's json.dumps(sort_keys=True, separators=(",", ":")). */
function stable(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
}

function parseArgs(argv) {
  const out = { packet: DEFAULT_PACKET, precedence: DEFAULT_PRECEDENCE, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--packet" || a === "--precedence") {
      const value = argv[i + 1];
      if (!value) return { error: `${a} needs a path` };
      out[a === "--packet" ? "packet" : "precedence"] = resolve(process.cwd(), value);
      i += 1;
    } else return { error: `unknown argument ${a}` };
  }
  return out;
}

function readJson(path, label) {
  try {
    return { value: JSON.parse(readFileSync(path, "utf8")), raw: readFileSync(path) };
  } catch (e) {
    return { error: `cannot read ${label}: ${e.message}` };
  }
}

function positionUnit(value) {
  if (typeof value !== "string" || value.length === 0) return { ok: false, unit: null };
  const match = /^(0|[1-9][0-9]*)( [a-z][a-z0-9-]*)?(?![\s\S])/.exec(value);
  if (!match) return { ok: false, unit: null };
  return { ok: true, unit: match[2] ? match[2].slice(1) : "" };
}

function comparableEvidence(evidence) {
  const cp = evidence?.consensusPosition;
  const ip = evidence?.indexedPosition;
  const cr = evidence?.consensusRail;
  const ir = evidence?.indexedRail;
  if (typeof cp !== "string" || typeof ip !== "string" || typeof cr !== "string" || typeof ir !== "string") return false;
  if (cr.length === 0 || ir.length === 0 || cr !== ir) return false;
  const a = positionUnit(cp);
  const b = positionUnit(ip);
  return a.ok && b.ok && a.unit === b.unit;
}

const args = parseArgs(process.argv.slice(2));
if (args.error) {
  console.error(`x402-outcome-v0.6-matrix: ${args.error}`);
  process.exit(2);
}

const packetRead = readJson(args.packet, "packet");
const precedenceRead = readJson(args.precedence, "precedence fixture");
if (packetRead.error || precedenceRead.error) {
  console.error(`x402-outcome-v0.6-matrix: ${packetRead.error ?? precedenceRead.error}`);
  process.exit(2);
}
const packet = packetRead.value;
const precedenceFixture = precedenceRead.value;

const normalizedPacketBytes = Buffer.from(JSON.stringify(packet, null, 2) + "\n", "utf8");
const packetDigest = sha256(normalizedPacketBytes);
const packetDigestOk = packetDigest === PACKET_DIGEST_PIN;

// ---- vector cases from the frozen packet ----------------------------------
const vectorCases = [];
for (const vector of packet.vectors ?? []) {
  const cases = vector.cases ?? [];
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    const observed = resolvePending({ evidence: c.evidence });
    const expected = c.expected ?? {};
    const expectedKeys = Object.keys(expected);
    const match =
      expectedKeys.length > 0 &&
      expectedKeys.every((key) => stable(observed[key]) === stable(expected[key]));
    vectorCases.push({
      id: `${vector.id}#${i}`,
      vector: vector.id,
      case: i,
      evidence: c.evidence,
      observed,
      expected,
      match,
    });
  }
}
const vectorMismatches = vectorCases.filter((c) => !c.match).map((c) => c.id);

// ---- precedence ladder -----------------------------------------------------
const precedenceCases = [];
for (const c of precedenceFixture.cases ?? []) {
  const observed = resolvePending({ evidence: c.evidence });
  precedenceCases.push({
    id: c.id,
    evidence: c.evidence,
    observed,
    expected: c.expected,
    match: stable(observed) === stable(c.expected),
  });
}
const precedenceMismatches = precedenceCases.filter((c) => !c.match).map((c) => c.id);

// ---- invariants over every indexer_lag case -------------------------------
const allCases = [...vectorCases, ...precedenceCases];
const lagCases = allCases.filter((c) => c.evidence?.kind === "indexer_lag");
const downgraded = lagCases.filter(
  (c) => c.observed?.lag && Object.prototype.hasOwnProperty.call(c.observed.lag, "lagBoundProvenanceDowngrade"),
);
const claimedBound = lagCases.filter(
  (c) => c.observed?.lag?.lagBoundProvenance === "claimed_by_indexer" && c.observed.lag.lagBoundSeconds !== undefined,
);
const unknownDistance = lagCases.filter((c) => c.observed?.lag?.known === false);
const earnedObserved = lagCases.filter((c) => c.observed?.lag?.lagBoundProvenance === "observed_by_client");
const neverAsserted = lagCases.filter((c) => c.evidence?.lagBoundProvenance !== "observed_by_client");

const invariantChecks = [
  {
    id: "indexer-lag-cases-stay-settlement_pending",
    checked: lagCases.length,
    ok: lagCases.length > 0 && lagCases.every((c) => c.observed?.outcome === "settlement_pending"),
  },
  {
    id: "downgraded-bound-never-earns-the-bound-hint",
    checked: downgraded.length,
    ok:
      downgraded.length > 0 &&
      downgraded.every(
        (c) =>
          c.observed.lag.lagBoundProvenance === "claimed_by_indexer" &&
          DOWNGRADES.includes(c.observed.lag.lagBoundProvenanceDowngrade) &&
          c.observed.nextCheckHint !== HINT.observedLagBound,
      ),
  },
  {
    id: "downgrade-is-never-a-rejection-or-error",
    checked: downgraded.length,
    ok:
      downgraded.length > 0 &&
      downgraded.every(
        (c) =>
          c.observed.outcome === "settlement_pending" &&
          stable(Object.keys(c.observed).sort()) === stable(["lag", "nextCheckHint", "outcome"]),
      ),
  },
  {
    id: "claimed-bound-never-earns-the-observed-hint",
    checked: claimedBound.length,
    ok:
      claimedBound.length > 0 &&
      claimedBound.every(
        (c) =>
          c.observed.nextCheckHint !== HINT.observedLagBound &&
          (c.evidence?.lagBoundProvenance === "observed_by_client" ||
            !Object.prototype.hasOwnProperty.call(c.observed.lag, "lagBoundProvenanceDowngrade")),
      ),
  },
  {
    id: "unknown-distance-is-never-zero",
    checked: unknownDistance.length,
    ok:
      unknownDistance.length > 0 &&
      unknownDistance.every(
        (c) =>
          stable(c.observed.lag) === stable({ known: false }) &&
          c.observed.nextCheckHint === HINT.unknown,
      ),
  },
  {
    id: "observed-is-earned-only-by-comparable-positions-and-equal-rails",
    checked: earnedObserved.length,
    ok:
      earnedObserved.length > 0 &&
      earnedObserved.every(
        (c) => comparableEvidence(c.evidence) && c.observed.nextCheckHint === HINT.observedLagBound,
      ),
  },
  {
    id: "never-asserted-observed-carries-no-downgrade-field",
    checked: neverAsserted.length,
    ok:
      neverAsserted.length > 0 &&
      neverAsserted.every(
        (c) => !Object.prototype.hasOwnProperty.call(c.observed?.lag ?? {}, "lagBoundProvenanceDowngrade"),
      ),
  },
];
const failedInvariants = invariantChecks.filter((c) => !c.ok).map((c) => c.id);

const passed =
  packetDigestOk &&
  vectorMismatches.length === 0 &&
  precedenceMismatches.length === 0 &&
  failedInvariants.length === 0;

const report = {
  schema: SCHEMA,
  packet: OUTCOME_PACKET_ID,
  packetBytes: normalizedPacketBytes.length,
  packetDigest,
  packetDigestOk,
  precedenceFixture: precedenceFixture.id ?? null,
  precedenceFixtureDigest: sha256(precedenceRead.raw),
  vectorCases,
  vectorSummary: {
    cases: vectorCases.length,
    match: vectorCases.length - vectorMismatches.length,
    mismatch: vectorMismatches.length,
    mismatches: vectorMismatches,
  },
  precedenceCases,
  precedenceSummary: {
    cases: precedenceCases.length,
    match: precedenceCases.length - precedenceMismatches.length,
    mismatch: precedenceMismatches.length,
    mismatches: precedenceMismatches,
  },
  invariantChecks,
  invariantSummary: {
    checks: invariantChecks.length,
    ok: invariantChecks.length - failedInvariants.length,
    failed: failedInvariants,
  },
  passed,
};

if (args.json) {
  process.stdout.write(`${stable(report)}\n`);
} else {
  console.log(
    `X402-OUTCOME-V0.6-MATRIX ${report.vectorSummary.match}/${report.vectorSummary.cases} vector cases · ` +
      `${report.precedenceSummary.match}/${report.precedenceSummary.cases} precedence cases · ` +
      `${report.invariantSummary.ok}/${report.invariantSummary.checks} invariants · packet sha256 ${packetDigest}`,
  );
  if (!packetDigestOk) console.log(`FAIL packet_digest observed ${packetDigest} expected ${PACKET_DIGEST_PIN}`);
  for (const id of vectorMismatches) console.log(`FAIL vector ${id}`);
  for (const id of precedenceMismatches) console.log(`FAIL precedence ${id}`);
  for (const id of failedInvariants) console.log(`FAIL invariant ${id}`);
  console.log(
    passed
      ? "OUTCOME-V0.6-MATRIX OK — two runtimes, one frozen packet, same bytes. Agreement with the packet is not a safety claim."
      : "OUTCOME-V0.6-MATRIX DRIFT — the packet, the precedence ladder, an invariant or the pinned digest disagreed.",
  );
}
if (!passed) process.exitCode = 1;
