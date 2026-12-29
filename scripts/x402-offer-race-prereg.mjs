#!/usr/bin/env node
/**
 * x402-offer-race-prereg.mjs — the pre-registered run of CG-X402-OFFER-RACE/1:
 * the two identical-offer cases (A10a explicit expectation, A10b first-accepted)
 * against the optional fenced purchase gate wrapper, with the bare purchase
 * gate as each case's control.
 *
 * The scenario is frozen in `spec/x402-identical-offer-v0.1.json`; this script
 * re-derives the packet digest and refuses to run if it disagrees with the
 * pin, so the shape cannot move without a deliberate packet change.
 *
 * Sealed: the report carries no clock, runtime version or network data, so two
 * runs on the same commit print the same bytes and digest. `--seal <file>`
 * writes the sealed envelope; `--verify <file>` recomputes the digest offline
 * and never reruns the battery.
 *
 * Usage:
 *   node scripts/x402-offer-race-prereg.mjs [--json] [--seal <file>]
 *   node scripts/x402-offer-race-prereg.mjs --verify <sealed-file>
 *
 * Exit: 0 the two cases and their controls agree (or the seal verifies),
 *       1 a case disagreed (or the seal mismatched), 2 usage/read/error.
 * VERIFIED != SAFE and PASS != SAFE.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  OFFER_RACE_CASES,
  OFFER_RACE_CLAIM_BOUNDARY,
  OFFER_RACE_PACKET_DIGEST,
  OFFER_RACE_PACKET_ID,
  OFFER_RACE_SPEC,
  expectedFor,
  matchesExpectation,
  runOfferRace,
} from "../packages/x402/offer-race.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const PACKET_PATH = join(REPO, "spec", "x402-identical-offer-v0.1.json");

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const si = argv.indexOf("--seal");
const sealPath = si >= 0 ? resolve(process.cwd(), argv[si + 1] ?? "") : null;
const vi = argv.indexOf("--verify");
const verifyPath = vi >= 0 ? resolve(process.cwd(), argv[vi + 1] ?? "") : null;
if (si >= 0 && !argv[si + 1]) {
  console.error("x402-offer-race-prereg: --seal needs a path");
  process.exit(2);
}
if (vi >= 0 && !argv[vi + 1]) {
  console.error("x402-offer-race-prereg: --verify needs a path");
  process.exit(2);
}

// ---- --verify: offline seal check, no battery run ---------------------------
if (verifyPath) {
  let seal;
  try {
    seal = JSON.parse(readFileSync(verifyPath, "utf8"));
  } catch (e) {
    console.error(`x402-offer-race-prereg: cannot read sealed file: ${e.message}`);
    process.exit(2);
  }
  const recomputed = seal && seal.report ? sha256(JSON.stringify(seal.report, null, 2) + "\n") : null;
  const reportOk =
    seal &&
    seal.spec === OFFER_RACE_SPEC &&
    seal.report &&
    Number.isInteger(seal.report.passed) &&
    Array.isArray(seal.report.cases) &&
    seal.report.passed === seal.report.cases.length &&
    seal.report.failed === 0 &&
    seal.report.cases.every((c) => c.ok === true);
  const digestOk = recomputed !== null && recomputed === seal.reportSha256;
  const ok = Boolean(reportOk && digestOk);
  if (ok) {
    console.log(`SEAL OK — ${seal.report.passed}/${seal.report.cases.length} sealed under report sha256 ${recomputed}`);
    console.log("VERIFIED != SAFE · PASS != SAFE — a matching seal proves the report bytes did not change.");
  } else {
    console.error(
      `SEAL MISMATCH — ${digestOk ? "digest matches" : `digest ${recomputed ?? "missing"} != sealed ${seal?.reportSha256 ?? "missing"}`}${reportOk ? "" : " · report is not a green two-case run"}`,
    );
    process.exitCode = 1;
  }
  exit();
}
function exit() {
  if (process.exitCode === undefined) process.exit(0);
  process.exit(process.exitCode);
}

// ---- pre-registration pin ---------------------------------------------------
{
  let packet;
  try {
    packet = JSON.parse(readFileSync(PACKET_PATH, "utf8"));
  } catch (e) {
    console.error(`x402-offer-race-prereg: cannot read frozen packet: ${e.message}`);
    process.exit(2);
  }
  const digest = sha256(JSON.stringify(packet, null, 2) + "\n");
  if (digest !== OFFER_RACE_PACKET_DIGEST) {
    console.error(
      `x402-offer-race-prereg: frozen packet digest ${digest} != pin ${OFFER_RACE_PACKET_DIGEST}; the pre-registered shape moved`,
    );
    process.exit(2);
  }
}

function git(args, fallback) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return fallback;
  }
}

const commit = git(["rev-parse", "HEAD"], "unknown");
const dirtyOut = git(["status", "--porcelain", "--untracked-files=no"], "");
const dirty = dirtyOut !== "";
const dirtyFiles = dirtyOut ? dirtyOut.split("\n").filter(Boolean) : [];

const cases = [];
for (const def of OFFER_RACE_CASES) {
  const run = await runOfferRace({ caseId: def.id, withFence: true });
  const control = await runOfferRace({ caseId: def.id, withFence: false });
  const exp = expectedFor(def.id, true);
  const cexp = expectedFor(def.id, false);
  const m = matchesExpectation(run, exp);
  const cm = matchesExpectation(control, cexp);
  const ok = m.ok && cm.ok;
  const mismatches = [...m.mismatches, ...cm.mismatches.map((x) => `control ${x}`)];
  cases.push({
    id: def.id,
    ok,
    detail:
      `signer=${run.signerCalls}/${exp.signerCalls} commitments=${run.commitments}/${exp.commitments} ` +
      `gateRows=${run.gateRows}/${exp.gateRows} outcomes=${run.outcomes.join(",")} · ` +
      `control gate-only signer=${control.signerCalls}/${cexp.signerCalls} ` +
      `commitments=${control.commitments}/${cexp.commitments} outcomes=${control.outcomes.join(",")}`,
    observation: {
      fenced: {
        signerCalls: run.signerCalls,
        maxSignerInFlight: run.maxSignerInFlight,
        commitments: run.commitments,
        gateRows: run.gateRows,
        rowlessOffers: run.rowlessOffers,
        outcomes: run.outcomes,
        replayCode: run.replayCode,
        settled: run.settled,
        fenceAfterSettle: run.fenceAfterSettle,
      },
      gateOnly: {
        signerCalls: control.signerCalls,
        maxSignerInFlight: control.maxSignerInFlight,
        commitments: control.commitments,
        gateRows: control.gateRows,
        rowlessOffers: control.rowlessOffers,
        outcomes: control.outcomes,
        replayCode: control.replayCode,
        settled: control.settled,
      },
    },
    mismatches,
  });
}

const failed = cases.filter((c) => !c.ok);
const report = {
  packet: "x402-identical-offer-prereg-v0.1",
  spec: OFFER_RACE_SPEC,
  packetDigest: OFFER_RACE_PACKET_DIGEST,
  commit,
  dirty,
  dirtyFiles,
  cases,
  passed: cases.length - failed.length,
  failed: failed.length,
  claimBoundary: OFFER_RACE_CLAIM_BOUNDARY,
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const reportDigest = sha256(encoded);

let sealedSha = null;
if (sealPath) {
  const seal = {
    seal: "x402-identical-offer-seal-v0.1",
    spec: OFFER_RACE_SPEC,
    packetId: OFFER_RACE_PACKET_ID,
    packetDigest: OFFER_RACE_PACKET_DIGEST,
    commit,
    report,
    reportSha256: reportDigest,
  };
  const sealEncoded = JSON.stringify(seal, null, 2) + "\n";
  writeFileSync(sealPath, sealEncoded, "utf8");
  sealedSha = sha256(sealEncoded);
}

if (asJson) {
  process.stdout.write(encoded);
} else {
  console.log(
    `X402-OFFER-RACE-PREREG ${report.passed}/${cases.length} — commit ${commit}${dirty ? " (dirty working tree)" : ""}`,
  );
  for (const c of cases) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(32)} ${c.detail}`);
  console.log(`report sha256 ${reportDigest}`);
  if (sealPath) console.log(`seal written: ${sealPath} · envelope sha256 ${sealedSha}`);
  console.log(
    "VERIFIED != SAFE · PASS != SAFE — the two pre-registered cases above and their gate-only controls, nothing more.",
  );
}
if (failed.length) process.exitCode = 1;
