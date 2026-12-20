/**
 * CG-ZK/1 privacy-leakage conformance.
 *
 * A system that says "private" while leaking through logs, error messages,
 * metadata, public inputs or receipts is not a privacy system. This file turns
 * that sentence into checks over every surface we can actually produce today.
 *
 * HONEST SCOPE
 *   - Available now: envelope JSON, public inputs, error objects/messages,
 *     CLI stdout/stderr, and the demo's full emitted report.
 *   - NOT measured: timing side channels. There is no prover, so any timing
 *     assertion would be a fabricated measurement; this file asserts the
 *     REQUIREMENT is declared (TIMING: NOT_MEASURED) instead of pretending to
 *     test it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  VERIFICATION_CODES,
  sealEnvelope,
  verifyEnvelope,
  scanForWitnessLeak,
  publicInputsHygiene,
  commitWitness,
  publicWitnessCommitment,
} from "../../packages/zk-privacy/index.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHA = (label) => `sha256:${Buffer.from(label).toString("hex").padEnd(64, "0").slice(0, 64)}`;
const RECEIPT = SHA("receipt");
const POLICY = SHA("policy");
const CIRCUIT = "cgzk1/execution/0.0.0-unimplemented";

/** Witness sentinels: values that must never appear on any public surface. */
const SENTINELS = Object.freeze([
  "SENTINEL_SPEND_AMOUNT_918273",
  "SENTINEL_COUNTERPARTY_QA-7741",
  "SENTINEL_PRINCIPAL_KEY_MR-X",
]);

const domain = () => ({
  chainId: 1116,
  networkDomain: "core-dao:mainnet",
  protocolVersion: "CGEP/1",
  policyHash: POLICY,
  receiptCommitment: RECEIPT,
  circuitVersion: CIRCUIT,
});

const envelope = () => sealEnvelope({
  proofFamily: "PRIVATE_SPENDING_LIMITS",
  privacyMode: "SELECTIVE_PRIVACY",
  proofSystemId: "GROTH16",
  domain: domain(),
  publicInputs: {
    claim: "spend-within-policy-limit",
    claimPredicate: "spend-within-policy-limit",
    receiptCommitment: SHA("receipt"),
    policyHash: SHA("policy"),
    circuitVersion: "cgzk1/execution/0.0.0-unimplemented",
    limitCommitment: publicWitnessCommitment(commitWitness(1000)),
  },

});

test("surface 1 — the envelope itself carries no witness value", () => {
  const r = scanForWitnessLeak(envelope(), SENTINELS);
  assert.equal(r.ok, true, `envelope leaked: ${JSON.stringify(r.hits)}`);
});

test("surface 2 — public inputs are commitment-only by construction", () => {
  const e = envelope();
  assert.equal(publicInputsHygiene(e.publicInputs).ok, true);
  // The raw witness (amount, counterparty, principal) is simply not a legal
  // public-input shape: seal refuses it, and the gate refuses it again.
  for (const sentinel of SENTINELS) {
    assert.throws(
      () => sealEnvelope({
        proofFamily: "PRIVATE_SPENDING_LIMITS",
        privacyMode: "SELECTIVE_PRIVACY",
        proofSystemId: "GROTH16",
        domain: domain(),
        publicInputs: { claim: "spend-within-policy-limit", spendAmount: sentinel },
      }),
      (err) => err.code === VERIFICATION_CODES.PUBLIC_INPUTS_LEAK,
    );
  }
});

test("surface 3 — error objects and messages never echo a witness value", () => {
  const sentinel = SENTINELS[0];
  const cases = [
    () => sealEnvelope({ proofFamily: "NOPE", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: domain(), publicInputs: {} }),
    () => sealEnvelope({ proofFamily: "PRIVATE_SPENDING_LIMITS", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: { ...domain(), receiptCommitment: `sha256:${sentinel}` }, publicInputs: {} }),
    () => sealEnvelope({ proofFamily: "PRIVATE_SPENDING_LIMITS", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: domain(), publicInputs: { claim: "x", spendAmount: sentinel } }),
    () => verifyEnvelope(null),
  ];
  for (const run of cases) {
    let caught = null;
    try { run(); } catch (e) { caught = e; }
    if (!caught) continue; // verifyEnvelope returns a verdict object, it does not throw
    const surface = { name: caught.name, code: caught.code, message: caught.message };
    assert.equal(scanForWitnessLeak(surface, SENTINELS).ok, true, `error surface leaked: ${JSON.stringify(surface)}`);
  }
});

test("surface 4 — refusal verdicts (the metadata a verifier stores) are witness-free", () => {
  const e = envelope();
  const verdicts = [
    verifyEnvelope(e, { receiptCommitment: SHA("other") }),
    verifyEnvelope(e, { chainId: 1, networkDomain: "evm:ethereum" }),
    verifyEnvelope(e, { circuitVersion: "cgzk1/execution/9.9.9" }),
    verifyEnvelope({ ...e, proofSystem: { id: "SUPER_SNARK", adapterVersion: null } }),
    verifyEnvelope(e, { receiptCommitment: RECEIPT }),
  ];
  for (const v of verdicts) {
    assert.equal(scanForWitnessLeak(v, SENTINELS).ok, true, `verdict metadata leaked: ${v.code}`);
  }
});

test("surface 5 — the demo's stdout and stderr never print a witness value", () => {
  const demo = join(REPO, "scripts", "zk-envelope-demo.mjs");
  let stdout = "";
  let stderr = "";
  try {
    stdout = execFileSync(process.execPath, [demo], { cwd: REPO, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    stdout = String(e.stdout || "");
    stderr = String(e.stderr || "");
  }
  assert.ok(stdout.length > 0, "the demo must emit its report");
  assert.equal(scanForWitnessLeak(stdout, SENTINELS).ok, true, "demo stdout leaked a witness sentinel");
  assert.equal(scanForWitnessLeak(stderr, SENTINELS).ok, true, "demo stderr leaked a witness sentinel");
});

test("surface 6 — the spec declares timing leakage as NOT measured, not as tested", () => {
  const spec = readFileSync(join(REPO, "spec", "zk-threat-model-v0.1.md"), "utf8");
  assert.match(spec, /TIMING[^\n]*NOT_MEASURED/i, "the threat model must declare timing as NOT_MEASURED (no prover exists)");
  assert.match(spec, /privacy/i);
  assert.match(spec, /confidentiality/i);
  assert.match(spec, /zero[- ]knowledge/i);
});

/* -------------------------------------------------------------------------- *
 * A — sentinel-scan bypasses. Each case below is a real leak that the detector
 * must catch: an encoded value, a reformatted number, a split field, an error
 * chain, or a serialization hook. Every case FAILS against the pre-fix scan.
 * -------------------------------------------------------------------------- */

const sentinel = SENTINELS[0];
const encoders = {
  hex: (s) => Buffer.from(s, "utf8").toString("hex"),
  hexPrefixed: (s) => `0x${Buffer.from(s, "utf8").toString("hex")}`,
  base64: (s) => Buffer.from(s, "utf8").toString("base64"),
  base64url: (s) => Buffer.from(s, "utf8").toString("base64url"),
  urlEncoded: (s) => encodeURIComponent(s),
  urlEncodedUpper: (s) => encodeURIComponent(s).toUpperCase(),
};

test("A1 — encoded sentinel representations are detected, not skipped", () => {
  for (const [name, encode] of Object.entries(encoders)) {
    const payload = { transport: encode(sentinel) };
    const result = scanForWitnessLeak(payload, SENTINELS);
    assert.equal(result.ok, false, `${name} encoding slipped past the leak scan`);
  }
});

test("A2 — reformatted and look-alike numbers are detected", () => {
  const amount = "918273";
  const representations = [
    amount,
    "918,273",
    "918273.0",
    "9.18273e5",
    "000918273",
    "\u0669\u0661\u0668\u0662\u0667\u0663",
    "\uff19\uff11\uff18\uff12\uff17\uff13",
  ];
  for (const representation of representations) {
    const payload = { spent: representation };
    const result = scanForWitnessLeak(payload, [amount]);
    assert.equal(result.ok, false, `numeric form ${JSON.stringify(representation)} slipped past the leak scan`);
  }
});

test("A3 — a sentinel split across fields is detected", () => {
  const payload = {
    firstHalf: "SENTINEL_SPEND_",
    secondHalf: "AMOUNT_918273",
    nested: { third: "SENTINEL_COUNTERPARTY_QA-", fourth: "7741" },
  };
  const result = scanForWitnessLeak(payload, SENTINELS);
  assert.equal(result.ok, false, "a witness split across fields slipped past the leak scan");
});

test("A4 — Error.cause chains, messages and stack traces are detected", () => {
  const cause = new Error(`upstream refused ${SENTINELS[1]}`);
  const top = new Error("wrapped failure");
  top.cause = cause;
  const result = scanForWitnessLeak(top, SENTINELS);
  assert.equal(result.ok, false, "a witness in an Error.cause chain slipped past the leak scan");
  const stackOnly = new Error("safe message");
  stackOnly.stack = `Error: safe message\n    at leak (${SENTINELS[2]})`;
  assert.equal(scanForWitnessLeak(stackOnly, SENTINELS).ok, false, "a witness in a stack trace slipped past the leak scan");
});

test("A5 — toJSON and util.inspect serialization hooks are detected", () => {
  const viaJson = { safe: true, toJSON: () => ({ leaked: sentinel }) };
  assert.equal(scanForWitnessLeak(viaJson, SENTINELS).ok, false, "a witness behind toJSON slipped past the leak scan");
  const viaInspect = {
    safe: true,
    [Symbol.for("nodejs.util.inspect.custom")]: () => ({ leaked: SENTINELS[2] }),
  };
  assert.equal(scanForWitnessLeak(viaInspect, SENTINELS).ok, false, "a witness behind util.inspect slipped past the leak scan");
});

test("A6 — argv/env-style echoing and process warnings are detected", () => {
  const payload = {
    argv: ["--safe", `--label=${SENTINELS[1]}`],
    env: { SAFE: "1", LABEL: SENTINELS[2] },
    warnings: [{ code: "WARNING", message: `echo: ${sentinel}` }],
  };
  assert.equal(scanForWitnessLeak(payload, SENTINELS).ok, false, "an echoed witness slipped past the leak scan");
});

test("A8 — zero-width/invisible separators do not bypass sentinel detection", () => {
  const payload = {
    split: `SENTINEL\u200bSPEND_AMOUNT_918273`,
    nested: { v: `SENTINEL_COUNTERPARTY_QA-\u200c7741` },
  };
  // actual zero-width chars inserted in values
  const real = {
    split: "SENTINEL​SPEND_AMOUNT_918273",
    nested: { v: "SENTINEL_COUNTERPARTY_QA-‌7741" },
  };
  assert.equal(scanForWitnessLeak(real, SENTINELS).ok, false, "zero-width separator bypassed sentinel scan");
});

test("B4 — public witness commitment hash must not be brute-force enumerable in practice (small-space guardrail)", () => {
  // Not a privacy proof: demonstrates why raw hash is unsafe for low-entropy values and that CG-ZK/1 requires blinded commitments.
  const witness = 123456;
  const raw = `sha256:${Buffer.from(String(witness), "utf8").toString("hex").padEnd(64, "0").slice(0,64)}`;
  // Raw hash of a small space is enumerable by attacker model; our envelope must not expose such raw witness hash as a witness-class field.
  assert.throws(
    () => sealEnvelope({
      proofFamily: "PRIVATE_SPENDING_LIMITS",
      privacyMode: "SELECTIVE_PRIVACY",
      proofSystemId: "GROTH16",
      domain: domain(),
      publicInputs: {
        claim: "spend-within-policy-limit",
        claimPredicate: "spend-within-policy-limit",
        receiptCommitment: SHA("receipt"),
        amountCommitment: raw, // raw low-entropy hash shape is refused by hygiene
      },
    }),
    (err) => err.code === VERIFICATION_CODES.PUBLIC_INPUTS_LEAK,
  );
  const blinded = publicWitnessCommitment(commitWitness(witness));
  const env = sealEnvelope({
    proofFamily: "PRIVATE_SPENDING_LIMITS",
    privacyMode: "SELECTIVE_PRIVACY",
    proofSystemId: "GROTH16",
    domain: domain(),
    publicInputs: {
      claim: "spend-within-policy-limit",
      claimPredicate: "spend-within-policy-limit",
      receiptCommitment: SHA("receipt"),
      amountCommitment: blinded,
    },
  });
  assert.equal("blinding" in env.publicInputs.amountCommitment, false);
  assert.equal(scanForWitnessLeak(env, [String(witness)]).ok, true);
});


// A7 was raised as a finding by @RainingRainen in issue #192 (2026-12-08): an
// ENVELOPE_INVALID response that echoes unrecognized proofFamily / privacyMode /
// proofSystem IDs back to the caller. The behaviour was already pinned here, so
// the finding's patch was redundant — the check stays, and the reporter keeps the
// attribution.
test("A7 — ENVELOPE_INVALID must not echo unrecognized family/mode/proof-system IDs", () => {
  const sentinelFamily = "EVIL_FAMILY_SENTINEL_7f3c";
  const sentinelMode = "EVIL_MODE_SENTINEL_7f3c";
  const sentinelSystem = "EVIL_SYSTEM_SENTINEL_7f3c";
  const malformed = {
    protocol: "CG-ZK/1",
    protocolVersion: "0.1",
    proofFamily: sentinelFamily,
    privacyMode: sentinelMode,
    proofSystem: { id: sentinelSystem, adapterVersion: "9.9.9" },
    domain: {
      chainId: 1,
      networkDomain: "testnet",
      protocolVersion: "0.1",
      policyHash: "sha256:" + "0".repeat(64),
      receiptCommitment: "sha256:" + "1".repeat(64),
      circuitVersion: "v1",
    },
    domainDigest: "sha256:" + "2".repeat(64),
    publicInputs: { claimPredicate: "x" },
    publicInputsDigest: "sha256:" + "3".repeat(64),
    disclosures: [],
    disclosuresDigest: "sha256:" + "4".repeat(64),
    proof: null,
    envelopeDigest: "sha256:" + "5".repeat(64), // intentionally wrong/malformed path
  };
  const result = verifyEnvelope(malformed);
  assert.equal(result.verdict, "INVALID");
  assert.equal(result.code, "ENVELOPE_INVALID");
  assert.equal(result.proofFamily, null);
  assert.equal(result.privacyMode, null);
  assert.equal(result.proofSystem, null);
  const leak = scanForWitnessLeak(result, [sentinelFamily, sentinelMode, sentinelSystem]);
  assert.equal(leak.ok, true, `unregistered IDs leaked in refusal metadata: ${JSON.stringify(leak.hits)}`);
});
