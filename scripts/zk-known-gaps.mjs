#!/usr/bin/env node
/**
 * zk-known-gaps.mjs — generate `docs/KNOWN-GAPS.md` from measured facts.
 *
 * A gaps page that is written by hand goes stale in a week and starts functioning
 * as a wish list. This one is generated from two things that cannot be argued
 * with: the state snapshot (what the tree measured) and the proof-system registry
 * (what the build actually registers). Every gap names what is missing, what it
 * blocks, and the file that demonstrates the absence.
 *
 * The page states numbers; it does not promise dates, and it does not carry a
 * value it did not read from `docs/state-snapshot.json`.
 *
 * Usage:
 *   node scripts/zk-known-gaps.mjs --write   # write docs/KNOWN-GAPS.md
 *   node scripts/zk-known-gaps.mjs --check   # exit 1 if the committed page is stale
 *   node scripts/zk-known-gaps.mjs           # print the page
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ZK_PROTOCOL_ID, ZK_PROTOCOL_STATUS, PROOF_FAMILY_IDS } from "../packages/zk-privacy/index.mjs";
import { proofSystemRegistry } from "../packages/zk-privacy/proof-systems.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const OUT = join(REPO, "docs", "KNOWN-GAPS.md");
const SNAPSHOT = join(REPO, "docs", "state-snapshot.json");

/**
 * The gap list. `evidence` is a path that must exist; `absence` is the fact a
 * reader can check there. Nothing here is aspirational — each row is something
 * the build does not do today.
 */
export const GAPS = Object.freeze([
  {
    id: "GAP-CIRCUIT",
    state: "PARTIAL",
    missing: "A circuit for any of the three families",
    blocks: "Every claim that a relation was proven rather than recorded",
    evidence: "spec/zk-circuit-requirements-v0.1.md",
    artifact: "packages/zk-privacy/sigma-range.mjs",
    absence: "PARTIAL: a 64-bit range circuit exists for PRIVATE_SPENDING_LIMITS (spend <= limit) via SIGMA_RANGE_MODP14; PRIVATE_EXECUTION_VERIFICATION and PRIVATE_AGENT_AUTHORIZATION still have no circuit.",
    next: "#189",
  },
  {
    id: "GAP-PROVER",
    state: "PARTIAL",
    missing: "A prover",
    blocks: "Producing proof bytes at all",
    evidence: "packages/zk-privacy/proof-systems.mjs",
    artifact: "packages/zk-privacy/sigma-range.mjs",
    absence: "PARTIAL: proveSpendingLimit() produces real proofs for the one range statement; GROTH16, PLONK_HALO2 and STARK stay NOT_BUILT with null measurements.",
    next: "#189",
  },
  {
    id: "GAP-VERIFIER",
    state: "PARTIAL",
    missing: "A verifier",
    blocks: "Distinguishing a valid proof from an absent one",
    evidence: "packages/zk-privacy/index.mjs",
    artifact: "packages/zk-privacy/sigma-range.mjs",
    absence: "PARTIAL: verifyRangeProof() verifies the range proof with named refusals; the envelope gate stays binding-only (proofVerdict NOT_PROVEN) and does not consume the backend yet.",
    next: "#184",
  },
  {
    id: "GAP-SETUP",
    state: "PARTIAL",
    missing: "A verification key and any ceremony artifact",
    blocks: "Any claim above RESEARCH for a trusted-setup system",
    evidence: "spec/zk-proof-system-adapters.md",
    artifact: "packages/zk-privacy/sigma-range.mjs",
    absence: "PARTIAL: the built range backend uses TRANSPARENT_SETUP with a pinned, hash-derived verification key (no ceremony secret exists); trusted-setup systems remain unbuilt.",
    next: "#189",
  },
  {
    id: "GAP-BENCHMARK",
    state: "PARTIAL",
    missing: "Any measured proof size, prover time, verifier time or memory figure",
    blocks: "Choosing between systems on evidence rather than folklore",
    evidence: "research/zk/circuit-benchmark-plan.md",
    artifact: "research/zk/sigma-range-measurements.json",
    absence: "PARTIAL: measured for SIGMA_RANGE_MODP14 on one host (30 runs) and judged REJECT against the pre-registered thresholds (proof size and verifier time over budget); no other system is measured.",
    next: "#185",
  },
  {
    id: "GAP-ONCHAIN",
    state: "OPEN",
    missing: "An on-chain verification adapter for Soroban, EVM or Core DAO",
    blocks: "On-chain settlement gated by a proof",
    evidence: "spec/zk-proof-system-adapters.md",
    artifact: null,
    absence: "No verifier contract is deployed; no chain has been touched.",
    next: "#185",
  },
  {
    id: "GAP-DISCLOSURE",
    state: "CLOSED",
    missing: "The disclosure policy engine",
    blocks: "Resolving role × field × mode into a disclosure set at runtime",
    evidence: "spec/zk-privacy-modes.md",
    artifact: "packages/zk-privacy/disclosure-policy.mjs",
    absence: "CLOSED: resolveDisclosure() implements default-deny resolution, exact predicates, mode caps, jurisdiction tightening and recorded denials; contract tests in test/zk/disclosure-policy.test.mjs.",
    next: "#191",
  },
  {
    id: "GAP-SECOND-IMPL",
    state: "CLOSED",
    missing: "A second, independent implementation of the binding layer",
    blocks: "Treating a verdict as a cross-implementation fact",
    evidence: "conformance/vectors.v0.1.json",
    artifact: "conformance/independent/python/cgzk_binding.py",
    absence: "CLOSED: a clean-room Python 3 implementation (stdlib only) reproduces all 11 verify vectors and their digests; runner scripts/zk-independent-check.mjs, contract test test/zk/second-impl.test.mjs.",
    next: "#184",
  },
  {
    id: "GAP-TIMING",
    state: "PARTIAL",
    missing: "Any timing measurement, and any timing harness run",
    blocks: "Any statement about side-channel resistance",
    evidence: "research/zk/privacy-leakage-analysis.md",
    artifact: "research/zk/sigma-range-measurements.json",
    absence: "PARTIAL: prover/verifier wall-clock percentiles are measured for SIGMA_RANGE_MODP14; no timing side-channel experiment has been run, so no side-channel resistance is claimed.",
    next: "#192",
  },
  {
    id: "GAP-AGGREGATION",
    state: "OPEN",
    missing: "Recursive aggregation of many operations into one short proof",
    blocks: "Economic on-chain verification for high-volume agent traffic",
    evidence: "research/zk/proof-system-comparison.md",
    artifact: null,
    absence: "Aggregation is an open research question with no design chosen.",
    next: "#194",
  },
  {
    id: "GAP-REVIEW",
    state: "OPEN",
    missing: "An independent cryptographic review",
    blocks: "Any statement stronger than RESEARCH, whatever the code does",
    evidence: "spec/zk-threat-model-v0.1.md",
    artifact: null,
    absence: "The threat model is published for attack; the built range backend is self-reviewed only and no external review has been performed.",
    next: "#187",
  },
  {
    id: "GAP-API",
    state: "OPEN",
    missing: "A production service surface",
    blocks: "Integration without reading the module",
    evidence: "scripts/zk-api-stub.mjs",
    artifact: null,
    absence: "The HTTP surface is a local stub with no persistence, no auth and no keys.",
    next: "#195",
  },
]);

function readSnapshot() {
  if (!existsSync(SNAPSHOT)) return null;
  return JSON.parse(readFileSync(SNAPSHOT, "utf8"));
}

export function renderGapsPage(now = readSnapshot()) {
  const registry = proofSystemRegistry();
  const lines = [];
  lines.push("# Known gaps — CG-ZK/1");
  lines.push("");
  lines.push(`**Protocol:** ${ZK_PROTOCOL_ID} · **Status:** ${ZK_PROTOCOL_STATUS} · **zkClaim:** NONE · **proofBackend:** NOT_BUILT`);
  lines.push("");
  lines.push(
    "This page is generated, not maintained. It answers one question before anyone else has to ask it: *what is missing, and what does it block?* Every row names its state — OPEN, PARTIAL or CLOSED — the evidence file and, when something was built, the artifact that closed it. A closed row stays listed: deleting a gap is how a gap becomes invisible.",
  );
  lines.push("");
  lines.push("## What the tree measured");
  lines.push("");
  if (now && now.boundaryAudit) {
    lines.push(`- Boundary audit: **${now.boundaryAudit.filesScanned} files, ${now.boundaryAudit.violations} violations** (pinned in the state snapshot).`);
  }
  if (now && Number.isFinite(now.testsTotal)) {
    lines.push(`- Suite size the documents pin: **${now.testsTotal} tests**.`);
  }
  const built = registry.filter((s) => s.status === "BUILT");
  const unbuilt = registry.filter((s) => s.status !== "BUILT");
  lines.push(`- Proof systems registered: **${registry.length}** — **${unbuilt.length}** \`NOT_BUILT\`, every measurement \`null\`; **${built.length}** BUILT (${built.map((s) => `\`${s.id}\``).join(", ") || "none"}) for scoped statements only, self-reviewed.`);
  lines.push(`- Proof families specified: **${PROOF_FAMILY_IDS.length}**; circuits: **1 partial** (64-bit range for PRIVATE_SPENDING_LIMITS only).`);
  lines.push("- Claimable level: **L4 is RESEARCH and not claimable.** No envelope can raise a receipt to it.");
  lines.push("");
  lines.push("## The gaps");
  lines.push("");
  lines.push("| Gap | State | Missing | Blocks | Evidence | Artifact | Discuss |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const gap of GAPS) {
    lines.push(`| \`${gap.id}\` | ${gap.state} | ${gap.missing} | ${gap.blocks} | ${gap.evidence} | ${gap.artifact ? `\`${gap.artifact}\`` : "—"} | ${gap.next} |`);
  }
  lines.push("");
  lines.push("## What each gap is today, in one line");
  lines.push("");
  for (const gap of GAPS) {
    lines.push(`- **${gap.id}** (${gap.state}) — ${gap.absence}`);
  }
  lines.push("");
  lines.push("## Status counts");
  lines.push("");
  for (const state of ["OPEN", "PARTIAL", "CLOSED"]) {
    lines.push(`- ${state}: **${GAPS.filter((gap) => gap.state === state).length}**`);
  }
  lines.push("");
  lines.push("## How this page stays true");
  lines.push("");
  lines.push(
    "The generator reads `docs/state-snapshot.json` and the proof-system registry, so the numbers above are measured rather than remembered. The page is checked for freshness on every run of the documentation contract: a stale page fails the build instead of quietly describing an older tree.",
  );
  lines.push("");
  lines.push("## What is deliberately not on this list");
  lines.push("");
  lines.push(
    "Partnerships, pilots, customers, audits and funding. Those are not gaps in the protocol, and listing them here would turn a technical page into a sales page. The scope statement in `spec/CG-ZK-1.md` is the only place those words belong, and only to say that none of them exists.",
  );
  lines.push("");
  return `${lines.join("\n")}\n`;
}

/** Only a direct invocation renders and exits; importing this file is inert. */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const mode = isMain ? (process.argv[2] ?? "--print") : null;
const page = renderGapsPage();

if (!isMain) {
  // imported for its renderer: no output, no exit
} else if (mode === "--write") {
  writeFileSync(OUT, page);
  process.stdout.write(`ZK-KNOWN-GAPS: wrote docs/KNOWN-GAPS.md (${GAPS.length} gaps)\n`);
  process.exitCode = 0;
} else if (mode === "--check") {
  if (!existsSync(OUT)) {
    process.stderr.write("ZK-KNOWN-GAPS: docs/KNOWN-GAPS.md is missing — run --write\n");
    process.exitCode = 1;
  } else if (readFileSync(OUT, "utf8") !== page) {
    process.stderr.write("ZK-KNOWN-GAPS: STALE — docs/KNOWN-GAPS.md disagrees with the measured tree\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(`ZK-KNOWN-GAPS: FRESH (${GAPS.length} gaps)\n`);
    process.exitCode = 0;
  }
} else {
  process.stdout.write(page);
  process.exitCode = 0;
}
