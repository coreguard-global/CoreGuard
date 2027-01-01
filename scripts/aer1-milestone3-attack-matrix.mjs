#!/usr/bin/env node
/**
 * aer1-milestone3-attack-matrix.mjs — frozen offline attack matrix for the
 * AER-1 Native Record Bridge (Milestone 3).
 *
 * Run: node scripts/aer1-milestone3-attack-matrix.mjs
 *
 * Node built-ins only. Synthetic fixtures and test keys only. No network,
 * account or wall clock. Every case has a fixed expected result; the script
 * prints PASS/FAIL per case and exits 0 only when all cases match. Output is
 * deterministic and contains no temporary paths.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NativeBridgeError,
  buildMilestone3Fixture,
  buildNativeChain,
  captureNativeDecision,
  claimNativeSingleUse,
  sealNativePack,
  signNativeDecisionBytes,
  signNativeWitness,
} from "../examples/aer1-milestone3/m3.mjs";
import {
  OUTCOME_FULLY_VERIFIED,
  OUTCOME_UNVERIFIED_TIME,
  canonicalJson,
  digest,
  verifyNativeBundle,
} from "../examples/aer1-milestone3/standalone-verify.mjs";
import { SYNTHETIC_SEEDS, defaultAnchor, keypairFromSeed } from "../examples/execution-assurance/assurance.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const BUNDLE_DIR = join(REPO, "interop", "aer1-native-record-bridge", "bundle");
const BASE = buildMilestone3Fixture();
const WITNESS_KEY = keypairFromSeed("22".repeat(32));

const jsonBytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");

function materialize(fixture, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cg-m3-matrix-"));
  const packDir = join(dir, "pack");
  const anchorPath = join(dir, "anchor", "trust-anchor.json");
  mkdirSync(packDir, { recursive: true });
  mkdirSync(dirname(anchorPath), { recursive: true });
  for (const [name, bytes] of Object.entries(fixture.packFiles)) {
    writeFileSync(join(packDir, name), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  }
  writeFileSync(anchorPath, opts.anchorBytes ?? fixture.anchorBytes);
  return { dir, packDir, anchorPath };
}

function verifyPack(packDir, anchorPath, opts = {}) {
  return verifyNativeBundle({
    packDir,
    anchorPath,
    anchorPin: opts.anchorPin ?? digest(readFileSync(anchorPath)),
    manifestPin: opts.manifestPin ?? digest(readFileSync(join(packDir, "manifest.json"))),
    now: opts.now ?? BASE.times.evaluationTime,
    seenDecisions: opts.seenDecisions ?? null,
    witness: opts.witness ?? null,
    witnessPublicKey: opts.witnessPublicKey ?? null,
  });
}

function verifyWith(fixture, opts = {}) {
  const place = materialize(fixture, opts);
  try {
    return verifyPack(place.packDir, place.anchorPath, opts);
  } finally {
    rmSync(place.dir, { recursive: true, force: true });
  }
}

function outcomeClass(result) {
  if (result.exitCode === 0) return result.outcome === OUTCOME_FULLY_VERIFIED ? "FULLY_VERIFIED" : "VERIFIED_TIME_UNVERIFIED";
  if (result.exitCode === 1) return "VERIFICATION_FAILED";
  return "REJECTED";
}

function hasCode(result, code) {
  return result.checks.some((c) => !c.ok && c.code === code) || result.failures.some((f) => f.code === code);
}

function verifyActual(result, code = null) {
  const base = `exit=${result.exitCode} outcome=${outcomeClass(result)} axes=${result.axes.Binding.result}/${result.axes.Attribution.result}/${result.axes.Temporal.result} trusted=${result.trustedTime} replay=${result.replay.state}`;
  return code ? `${base} code=${hasCode(result, code) ? code : "MISSING"}` : base;
}

function withFixture(fixture, fn) {
  const place = materialize(fixture);
  try {
    return fn(place);
  } finally {
    rmSync(place.dir, { recursive: true, force: true });
  }
}

function validWitness(observedAt = "2026-12-29T00:25:00Z") {
  return signNativeWitness({
    decisionId: BASE.native.record.id,
    decisionHash: BASE.native.outputHash,
    executionId: BASE.chain.execution.id,
    executionHash: BASE.chain.execution.output_hash,
    observedAt,
    privateKey: WITNESS_KEY.privateKey,
  });
}

function noChainActual(outcome, policy) {
  const native = captureNativeDecision({
    id: "7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40",
    nonce: "nonce-hold-test",
    createdAt: BASE.times.issuedAt,
    expiresAt: BASE.times.expiresAt,
    toolCall: { name: "pay_merchant", arguments: { merchant: "m1", amountMinor: 500, currency: "USD" } },
    outcome,
    policy,
  });
  let code = "NONE";
  try {
    buildNativeChain({ native, issuer: BASE.issuer, executor: BASE.executor, times: BASE.times });
  } catch (error) {
    code = error instanceof NativeBridgeError ? error.code : (error?.name ?? "ERROR");
  }
  return `decision=${native.record.decision.decision} code=${code}`;
}

const CASES = [
  {
    id: "control-cold-verify-no-witness",
    expect: "exit=0 outcome=VERIFIED_TIME_UNVERIFIED axes=VERIFIED/VERIFIED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED",
    run: () => verifyActual(verifyWith(BASE)),
  },
  {
    id: "control-cold-verify-valid-witness",
    expect: "exit=0 outcome=FULLY_VERIFIED axes=VERIFIED/VERIFIED/VERIFIED trusted=VERIFIED_BY_WITNESS replay=NOT_CHECKED",
    run: () => verifyActual(verifyWith(BASE, { witness: validWitness(), witnessPublicKey: WITNESS_KEY.publicKeyB64u })),
  },
  {
    id: "attack-witness-wrong-key",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=VERIFIED/VERIFIED/FAILED trusted=FAILED replay=NOT_CHECKED code=WITNESS_INVALID",
    run: () => verifyActual(verifyWith(BASE, { witness: validWitness(), witnessPublicKey: keypairFromSeed("33".repeat(32)).publicKeyB64u }), "WITNESS_INVALID"),
  },
  {
    id: "attack-witness-expired",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=VERIFIED/VERIFIED/FAILED trusted=FAILED replay=NOT_CHECKED code=WITNESS_INVALID",
    run: () => verifyActual(verifyWith(BASE, { witness: validWitness("2026-12-30T02:00:00Z"), witnessPublicKey: WITNESS_KEY.publicKeyB64u }), "WITNESS_INVALID"),
  },
  {
    id: "attack-native-bytes-unsealed-tamper",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=FAILED/FAILED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=FILE_HASH_MISMATCH",
    run: () => {
      const tampered = Buffer.from(BASE.packFiles["native_decision.json"].toString("utf8").replace("CoreGuard", "CoreGuarD"), "utf8");
      return verifyActual(verifyWith({ ...BASE, packFiles: { ...BASE.packFiles, "native_decision.json": tampered } }), "FILE_HASH_MISMATCH");
    },
  },
  {
    id: "attack-native-bytes-resealed-tamper",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=FAILED/FAILED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=NATIVE_SIGNATURE_BYTES",
    run: () => {
      const tampered = Buffer.from(BASE.packFiles["native_decision.json"].toString("utf8").replace("CoreGuard", "CoreGuarD"), "utf8");
      const sealed = sealNativePack({ ...BASE.packFiles, "native_decision.json": tampered });
      return verifyActual(verifyWith({ ...BASE, packFiles: sealed.files }), "NATIVE_SIGNATURE_BYTES");
    },
  },
  {
    id: "attack-decision-table-forgery-resigned",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=FAILED/FAILED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=NATIVE_DECISION_TABLE",
    run: () => {
      const forgedRecord = JSON.parse(BASE.native.bytes.toString("utf8"));
      forgedRecord.decision.decision = "ALLOW";
      forgedRecord.decision.outcome = "ABSENT";
      const forgedBytes = Buffer.from(canonicalJson(forgedRecord), "utf8");
      const issuer = keypairFromSeed(SYNTHETIC_SEEDS.issuer);
      const forgedSig = signNativeDecisionBytes({ bytes: forgedBytes, privateKey: issuer.privateKey, keyId: "cg-issuer-1" });
      const sealed = sealNativePack({
        ...BASE.packFiles,
        "native_decision.json": forgedBytes,
        "native_decision.signature.json": jsonBytes(forgedSig),
      });
      return verifyActual(verifyWith({ ...BASE, packFiles: sealed.files }), "NATIVE_DECISION_TABLE");
    },
  },
  {
    id: "attack-signature-wrong-role-executor-key",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=FAILED/FAILED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=KEY_ROLE_MISMATCH",
    run: () => {
      const wrongSig = signNativeDecisionBytes({ bytes: BASE.native.bytes, privateKey: BASE.executor.privateKey, keyId: "zg-executor-1" });
      const sealed = sealNativePack({ ...BASE.packFiles, "native_decision.signature.json": jsonBytes(wrongSig) });
      return verifyActual(verifyWith({ ...BASE, packFiles: sealed.files }), "KEY_ROLE_MISMATCH");
    },
  },
  {
    id: "attack-anchor-key-revoked",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=FAILED/FAILED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=KEY_REVOKED",
    run: () => {
      const revoked = defaultAnchor({ revoked_key_ids: ["cg-issuer-1"] });
      return verifyActual(verifyWith(BASE, { anchorBytes: Buffer.from(JSON.stringify(revoked, null, 2) + "\n", "utf8") }), "KEY_REVOKED");
    },
  },
  {
    id: "attack-anchor-pin-wrong",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=FAILED/FAILED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=ANCHOR_PIN_MISMATCH",
    run: () => verifyActual(verifyWith(BASE, { anchorPin: "sha256:" + "0".repeat(64) }), "ANCHOR_PIN_MISMATCH"),
  },
  {
    id: "attack-manifest-pin-wrong",
    expect: "exit=1 outcome=VERIFICATION_FAILED axes=FAILED/FAILED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=MANIFEST_PIN_MISMATCH",
    run: () => verifyActual(verifyWith(BASE, { manifestPin: "sha256:" + "f".repeat(64) }), "MANIFEST_PIN_MISMATCH"),
  },
  {
    id: "attack-tool-call-nested-argument-changed",
    expect: "exit=2 outcome=REJECTED axes=FAILED/VERIFIED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=OFFER_DECISION_MISMATCH",
    run: () => {
      const changedArgs = {
        name: BASE.native.record.tool_call.name,
        arguments: {
          ...BASE.native.record.tool_call.arguments,
          options: { ...BASE.native.record.tool_call.arguments.options, depth: 3 },
        },
      };
      const attack = buildMilestone3Fixture({ toolCallOverride: changedArgs });
      return verifyActual(verifyWith(attack), "OFFER_DECISION_MISMATCH");
    },
  },
  {
    id: "control-hold-no-chain",
    expect: "decision=HOLD code=DECISION_NOT_EXECUTABLE",
    run: () => noChainActual("UNRESOLVABLE_RECORD", "strict"),
  },
  {
    id: "control-decline-no-chain",
    expect: "decision=DECLINE code=DECISION_NOT_EXECUTABLE",
    run: () => noChainActual("VERIFICATION_FAILED", "strict"),
  },
  {
    id: "control-allow-unverified-no-chain",
    expect: "decision=ALLOW_UNVERIFIED code=DECISION_NOT_EXECUTABLE",
    run: () => noChainActual("ABSENT", "availability"),
  },
  {
    id: "attack-replay-consumed-set",
    expect: "exit=2 outcome=REJECTED axes=VERIFIED/VERIFIED/UNVERIFIED trusted=UNVERIFIED replay=CONSUMED code=REPLAY",
    run: () => withFixture(BASE, ({ dir, packDir, anchorPath }) => {
      const seen = join(dir, "seen.json");
      writeFileSync(seen, JSON.stringify({ consumed: [{ decision_id: BASE.native.record.id }] }) + "\n");
      return verifyActual(verifyPack(packDir, anchorPath, { seenDecisions: seen }), "REPLAY");
    }),
  },
  {
    id: "control-replay-clean-set",
    expect: "exit=0 outcome=VERIFIED_TIME_UNVERIFIED axes=VERIFIED/VERIFIED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CONSUMED",
    run: () => withFixture(BASE, ({ dir, packDir, anchorPath }) => {
      const seen = join(dir, "seen.json");
      writeFileSync(seen, JSON.stringify({ consumed: [{ decision_id: "other-decision" }] }) + "\n");
      return verifyActual(verifyPack(packDir, anchorPath, { seenDecisions: seen }));
    }),
  },
  {
    id: "attack-single-use-double-claim",
    expect: "first=claimed:true second=claimed:false/ALREADY_CONSUMED",
    run: () => {
      const ledger = mkdtempSync(join(tmpdir(), "cg-m3-ledger-"));
      try {
        const claim = { decisionId: BASE.native.record.id, nonce: BASE.native.record.nonce, recordHash: BASE.native.outputHash };
        const first = claimNativeSingleUse(ledger, claim);
        const second = claimNativeSingleUse(ledger, claim);
        return `first=claimed:${first.claimed} second=claimed:${second.claimed}/${second.reason}`;
      } finally {
        rmSync(ledger, { recursive: true, force: true });
      }
    },
  },
  {
    id: "attack-decision-expired-evaluation",
    expect: "exit=2 outcome=REJECTED axes=VERIFIED/VERIFIED/UNVERIFIED trusted=UNVERIFIED replay=NOT_CHECKED code=DECISION_EXPIRED",
    run: () => verifyActual(verifyWith(BASE, { now: "2026-12-29T01:00:01Z" }), "DECISION_EXPIRED"),
  },
  {
    id: "control-committed-bundle-cold-verify",
    expect: "exit=0 outcome=VERIFIED_TIME_UNVERIFIED fail_lines=0",
    run: () => {
      const expectations = JSON.parse(readFileSync(join(BUNDLE_DIR, "expectations.json"), "utf8"));
      const run = spawnSync(process.execPath, [
        join(BUNDLE_DIR, "verify.mjs"),
        join(BUNDLE_DIR, "pack"),
        "--trust-anchor", join(BUNDLE_DIR, "anchor", "trust-anchor.json"),
        "--trust-anchor-pin", expectations.trust_anchor_pin,
        "--expected-manifest-sha256", expectations.manifest_pin,
        "--now", expectations.evaluation_time,
      ], { cwd: BUNDLE_DIR, encoding: "utf8", timeout: 60_000 });
      const stdout = run.stdout || "";
      const failLines = (stdout.match(/^\[FAIL\]/gm) || []).length;
      const outcome = (stdout.split("\n").find((line) => line.startsWith("OUTCOME: ")) || "").replace(/^OUTCOME:\s*/, "");
      const cls = run.status === 0 && outcome === OUTCOME_UNVERIFIED_TIME ? "VERIFIED_TIME_UNVERIFIED" : "OTHER";
      return `exit=${run.status} outcome=${cls} fail_lines=${failLines}`;
    },
  },
];

let failures = 0;
console.log("AER-1 NATIVE RECORD BRIDGE — FROZEN ATTACK MATRIX (Milestone 3)");
console.log(`cases: ${CASES.length} | offline | synthetic fixtures and test keys only`);
for (const c of CASES) {
  let actual;
  let ok = false;
  try {
    actual = String(c.run());
    ok = actual === c.expect;
  } catch (error) {
    actual = `ERROR ${error instanceof NativeBridgeError ? error.code : (error?.name ?? "Error")}`;
  }
  if (!ok) {
    failures += 1;
    console.log(`FAIL ${c.id}`);
    console.log(`  expected: ${c.expect}`);
    console.log(`  actual:   ${actual}`);
  } else {
    console.log(`PASS ${c.id} | ${actual}`);
  }
}
console.log(`ATTACK MATRIX: ${failures === 0 ? "PASS" : "FAIL"} (${CASES.length - failures}/${CASES.length} cases, ${failures} failures)`);
console.log("Boundary: synthetic fixtures and test keys only; no production authorization, trusted clock, distributed replay store or external audit is claimed.");
process.exitCode = failures === 0 ? 0 : 1;
