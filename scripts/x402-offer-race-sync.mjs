#!/usr/bin/env node
/**
 * x402-offer-race-sync.mjs — prove that the frozen identical-offer race packet
 * (`spec/x402-identical-offer-v0.1.json`) and the executable battery
 * (`packages/x402/offer-race.mjs`) still agree, and that the battery observes
 * both the open window and the fence closing it.
 *
 * The checks, all of which must pass (exit 1 on any disagreement):
 *
 *   packet_digest     the normalized packet bytes still digest to the pin
 *   contract_identity packet id, spec id, dispatch, clock, owner, intent,
 *                     parameters and claim boundary equal the module
 *   cases             the two case definitions equal the module
 *   expectations      the frozen expectations equal the module and every
 *                     observed run (2 cases x fenced wrapper / gate-only control)
 *                     matches its expectation
 *   controls          the gate-only controls prove the battery bites: A10b
 *                     gate-only calls the signer twice with both offers in
 *                     flight, A10b with the fence calls it once and leaves the
 *                     loser rowless, A10a stays at one call because of the key
 *   determinism       every case and mode run twice gives identical bytes
 *
 * Usage:
 *   node scripts/x402-offer-race-sync.mjs [--packet <path>] [--json]
 *
 * `--packet` points the checks at another file, which is how the negative
 * controls in `test/canonicalization/x402-offer-race-sync.test.mjs` prove
 * each check bites on a mutated copy instead of trusting it because it printed OK.
 *
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/error.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  OFFER_RACE_BOUNDARY,
  OFFER_RACE_CASES,
  OFFER_RACE_CLAIM_BOUNDARY,
  OFFER_RACE_CLOCK,
  OFFER_RACE_DISPATCH,
  OFFER_RACE_EXPECTATIONS,
  OFFER_RACE_INTENT,
  OFFER_RACE_OWNER,
  OFFER_RACE_PACKET_DIGEST,
  OFFER_RACE_PACKET_ID,
  OFFER_RACE_PARAMETERS,
  OFFER_RACE_SPEC,
  expectedFor,
  matchesExpectation,
  runOfferRace,
} from "../packages/x402/offer-race.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_PACKET = join(REPO, "spec", "x402-identical-offer-v0.1.json");

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const args = process.argv.slice(2);
const pi = args.indexOf("--packet");
const asJson = args.includes("--json");
const packetPath = pi >= 0 ? resolve(process.cwd(), args[pi + 1] ?? "") : DEFAULT_PACKET;
if (pi >= 0 && !args[pi + 1]) {
  console.error("x402-offer-race-sync: --packet needs a path");
  process.exit(2);
}

let packet;
try {
  packet = JSON.parse(readFileSync(packetPath, "utf8"));
} catch (e) {
  console.error(`x402-offer-race-sync: cannot read packet: ${e.message}`);
  process.exit(2);
}

// Observed runs: each pre-registered case through the fence wrapper and
// through the bare gate as its control. Runs are deterministic by contract.
const observed = {};
for (const def of OFFER_RACE_CASES) {
  observed[`${def.id}:withFence`] = await runOfferRace({ caseId: def.id, withFence: true });
  observed[`${def.id}:gateOnly`] = await runOfferRace({ caseId: def.id, withFence: false });
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

// ---- packet_digest ---------------------------------------------------------
{
  const normalized = JSON.stringify(packet, null, 2) + "\n";
  const digest = sha256(normalized);
  const pinned = digest === OFFER_RACE_PACKET_DIGEST;
  record(
    "packet_digest",
    pinned,
    `${Buffer.byteLength(normalized)} bytes · sha256 ${digest.slice(0, 16)}${pinned ? "" : ` (pinned ${OFFER_RACE_PACKET_DIGEST.slice(0, 16)})`}`,
  );
}

// ---- contract_identity -----------------------------------------------------
{
  const identityOk = same(
    {
      packetId: packet.packetId,
      spec: packet.spec,
      preRegistered: packet.preRegistered,
      boundary: packet.boundary,
      claimBoundary: packet.claimBoundary,
      dispatch: packet.dispatch,
      clock: packet.clock,
      owner: packet.owner,
      intent: packet.intent,
      parameters: packet.parameters,
    },
    {
      packetId: OFFER_RACE_PACKET_ID,
      spec: OFFER_RACE_SPEC,
      preRegistered: true,
      boundary: OFFER_RACE_BOUNDARY,
      claimBoundary: OFFER_RACE_CLAIM_BOUNDARY,
      dispatch: OFFER_RACE_DISPATCH,
      clock: OFFER_RACE_CLOCK,
      owner: OFFER_RACE_OWNER,
      intent: OFFER_RACE_INTENT,
      parameters: OFFER_RACE_PARAMETERS,
    },
  );
  record(
    "contract_identity",
    identityOk,
    identityOk
      ? `${OFFER_RACE_SPEC} · pre-registered · ${packet.cases?.length ?? 0} cases · owner ${OFFER_RACE_OWNER}`
      : `identity mismatch · packetId=${JSON.stringify(packet.packetId)} spec=${JSON.stringify(packet.spec)} claimBoundary=${JSON.stringify(packet.claimBoundary)}`,
  );
}

// ---- cases -----------------------------------------------------------------
{
  const ok = same(packet.cases, OFFER_RACE_CASES);
  record(
    "cases",
    ok,
    ok ? `${OFFER_RACE_CASES.length} case definitions agree with the module (${OFFER_RACE_CASES.map((c) => c.id).join(", ")})` : "packet cases differ from the module",
  );
}

// ---- expectations ----------------------------------------------------------
{
  const declared = same(packet.expectations, OFFER_RACE_EXPECTATIONS);
  const mismatched = [];
  for (const key of Object.keys(observed)) {
    const [caseId, mode] = key.split(":");
    const exp = expectedFor(caseId, mode === "withFence");
    const m = matchesExpectation(observed[key], exp);
    if (!m.ok) mismatched.push(`${key}: ${m.mismatches.join("; ")}`);
  }
  const total = Object.keys(observed).length;
  const ok = declared && mismatched.length === 0;
  record(
    "expectations",
    ok,
    ok
      ? `${total}/${total} observed runs match the frozen expectations · packet expectations equal the module`
      : `${declared ? "" : "packet expectations differ from the module · "}${mismatched.join(" | ")}`,
  );
}

// ---- controls --------------------------------------------------------------
{
  const a10aFence = observed["A10a-explicit-expectation:withFence"];
  const a10aGate = observed["A10a-explicit-expectation:gateOnly"];
  const a10bFence = observed["A10b-first-accepted:withFence"];
  const a10bGate = observed["A10b-first-accepted:gateOnly"];
  const controls = [
    [
      "A10b gate-only control calls the signer twice with both offers in flight (window open)",
      a10bGate.signerCalls === 2 && a10bGate.maxSignerInFlight === 2 && a10bGate.commitments === 2 && a10bGate.gateRows === 2,
    ],
    [
      "A10b with the fence calls the signer once and leaves the loser rowless",
      a10bFence.signerCalls === 1 &&
        a10bFence.commitments === 1 &&
        a10bFence.gateRows === 1 &&
        a10bFence.rowlessOffers === 1 &&
        a10bFence.outcomes.includes("INTENT_FENCE_HELD"),
    ],
    [
      "A10a stays at one signer call in both modes because the explicit key closes the twin",
      a10aFence.signerCalls === 1 &&
        a10aFence.outcomes.includes("PENDING") &&
        a10aGate.signerCalls === 1 &&
        a10aGate.outcomes.includes("PENDING"),
    ],
  ];
  const failed = controls.filter(([, ok]) => !ok).map(([name]) => name);
  record(
    "controls",
    failed.length === 0,
    failed.length === 0
      ? "control shows the open window (A10b gate-only signer 2, in flight 2) and the fence closing it (A10b wrapper signer 1, loser rowless); A10a is closed by the key in both modes (signer 1)"
      : failed.join("; "),
  );
}

// ---- determinism -----------------------------------------------------------
{
  const unstable = [];
  let pairs = 0;
  for (const def of OFFER_RACE_CASES) {
    for (const withFence of [true, false]) {
      pairs += 1;
      const first = JSON.stringify(observed[`${def.id}:${withFence ? "withFence" : "gateOnly"}`]);
      const second = JSON.stringify(await runOfferRace({ caseId: def.id, withFence }));
      if (first !== second) unstable.push(`${def.id}:${withFence ? "withFence" : "gateOnly"}`);
    }
  }
  record(
    "determinism",
    unstable.length === 0,
    unstable.length === 0
      ? `${pairs}/${pairs} case-mode pairs reproduced identically on a second run`
      : `unstable: ${unstable.join(", ")}`,
  );
}

// ---- report ----------------------------------------------------------------
const failed = checks.filter((c) => !c.ok);
const report = {
  packet: OFFER_RACE_PACKET_ID,
  packetPath: packetPath.startsWith(REPO) ? packetPath.slice(REPO.length + 1).replace(/\\/g, "/") : packetPath,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const digest = sha256(encoded);

if (asJson) {
  process.stdout.write(encoded);
} else {
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(20)} ${c.detail}`);
  console.log(`\n${report.passed}/${checks.length} checks agreed · report sha256 ${digest}`);
  console.log(
    failed.length
      ? "OFFER-RACE-SYNC: DRIFT — the frozen identical-offer packet and the battery no longer agree."
      : "OFFER-RACE-SYNC OK — the pre-registered identical-offer battery and its frozen packet agree. Agreement is not a safety or conformance claim.",
  );
}
if (failed.length) {
  console.error(JSON.stringify(failed, null, 2));
  process.exitCode = 1;
}
