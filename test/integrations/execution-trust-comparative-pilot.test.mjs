import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createAuthorization,
  createEngine,
  createExecutionRequest,
  createSigner,
  createUnknownState,
  KeyRegistry,
  resolveUnknown,
  verifyBundle,
} from "../../packages/execution-trust/index.mjs";
import {
  DR_SPEC,
  bindRecoveryIdentity,
  sha256Hex,
  signRecoveryRecord,
  verifyRecoveryEvidence,
} from "../../packages/x402/delivery-recovery.mjs";
import { runPilot } from "../../examples/execution-trust-comparative-pilot/run-pilot.mjs";
import { verifyPackage } from "../../examples/execution-trust-comparative-pilot/verify-package.mjs";

const NOW = 1_700_000_000;

function observerFixture() {
  const signer = createSigner({ keyId: "test-observer" });
  const auth = createAuthorization(signer, {
    intentId: "intent-cs001", amount: 5, asset: "USDC", payee: "merchant", nonce: "n-cs001",
    issuedAt: NOW, expiresAt: NOW + 100,
  });
  const request = createExecutionRequest(signer, { authorization: auth, target: "rail", calldataHash: "sha256:cs001", issuedAt: NOW + 5 });
  const unknown = createUnknownState(signer, { request, source: "rail", observedAt: NOW + 6, issuedAt: NOW + 6 });
  return { unknown };
}

test("CS-001 gap fix: missing registry decision is HOLD and untrusted candidates stay ignored", () => {
  const { unknown } = observerFixture();
  const candidates = [
    { source: "observer-a", outcome: "SUCCESS", receiptId: "r1" },
    { source: "observer-b", outcome: "SUCCESS", receiptId: "r2" },
  ];
  const noRegistry = resolveUnknown({ unknownRecord: unknown, candidates, quorum: 2 });
  assert.equal(noRegistry.state, "CONFIRMED_SUCCESS");
  assert.equal(noRegistry.sourceIndependence, "UNVERIFIED_SOURCE_LABELS");
  assert.equal(noRegistry.decision, "HOLD");
  assert.equal(noRegistry.decisionReason, "UNVERIFIED_SOURCE_LABELS");

  const provisioned = resolveUnknown({ unknownRecord: unknown, candidates, quorum: 2, trustedSources: ["observer-a", "observer-b"] });
  assert.equal(provisioned.decision, "ALLOW");
  assert.equal(provisioned.state, "CONFIRMED_SUCCESS");

  const untrusted = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      { source: "observer-a", outcome: "SUCCESS", receiptId: "r1" },
      { source: "rogue", outcome: "SUCCESS", receiptId: "r2" },
    ],
    quorum: 2,
    trustedSources: ["observer-a", "observer-b"],
  });
  assert.equal(untrusted.state, "STILL_UNKNOWN");
  assert.equal(untrusted.decision, "HOLD");
  assert.equal(untrusted.successSources, 1);
  assert.ok(untrusted.errors.some((e) => e.code === "CANDIDATE_SOURCE_UNTRUSTED"));
});

test("CS-008 gap fix: null settlement evidence names every missing field and conflicting player stays rejected", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const terms = { order: "CS-008" };
  const criteria = { mediaType: "application/json", requiredJsonFields: ["status"] };
  const credential = {
    scheme: "exact", network: "eip155:8453", payer: "0x" + "1".repeat(40),
    digestAlgorithm: "synthetic", credentialDigest: "sha256:" + "a".repeat(64),
  };
  const settlement = {
    chainId: "eip155:8453", txHash: "0x" + "b".repeat(64), eventIndex: 1,
    finalizedHeight: "77286493", observedTipHeight: "77292690", asset: "USDC",
    payee: "0x" + "2".repeat(40), amountAtomic: "9900", authorizationNonce: "0x" + "c".repeat(64),
  };
  const bytes = Buffer.from(JSON.stringify({ status: "ok" }), "utf8");
  const binding = bindRecoveryIdentity({ merchantScope: "merchant.example", paymentIdentifier: "cs008", credential, requestTerms: terms, acceptanceCriteria: criteria });
  const record = signRecoveryRecord({
    privateKeyPem,
    record: {
      spec: DR_SPEC, profile: "x402-delivery-recovery", binding, settlement,
      outcome: {
        state: "delivered", committedAt: "2026-12-29T00:00:00.000Z",
        artifact: { sha256: "sha256:" + sha256Hex(bytes), bytes: bytes.length, mediaType: "application/json", availability: "available", servedFromRecord: true },
        refund: null,
      },
    },
  });
  const evidence = {
    chainId: settlement.chainId, txHash: settlement.txHash, eventIndex: settlement.eventIndex,
    finalizedHeight: settlement.finalizedHeight, observedTipHeight: settlement.observedTipHeight,
    asset: settlement.asset, payee: settlement.payee, amountAtomic: settlement.amountAtomic,
    payer: credential.payer, credentialDigest: credential.credentialDigest, authorizationNonce: settlement.authorizationNonce,
  };
  const verify = (settlementEvidence = evidence) => verifyRecoveryEvidence({
    record, requestTerms: terms, acceptanceCriteria: criteria, artifactBytes: bytes, settlementEvidence, publicKeyPem,
  });
  const complete = verify();
  assert.equal(complete.status, "VERIFIED");
  const dr5 = complete.checks.find((c) => c.id === "DR5");
  assert.equal(dr5.result, "PASS");
  assert.equal(dr5.provenance, "NOT_EVALUATED");

  for (const emptyEvidence of [null, {}]) {
    const report = verify(emptyEvidence);
    assert.equal(report.status, "PARTIAL");
    const check = report.checks.find((c) => c.id === "DR5");
    assert.equal(check.result, "NOT_RUN");
    assert.equal(check.provenance, "NOT_EVALUATED");
    for (const field of ["chainId", "txHash", "eventIndex", "finalizedHeight", "observedTipHeight", "asset", "payee", "amountAtomic", "payer", "credentialDigest", "authorizationNonce"]) {
      assert.ok(check.missingFields.includes(field), `missingFields must name ${field}`);
    }
  }
  const payerConflict = verify({ ...evidence, payer: "0x" + "9".repeat(40) });
  assert.equal(payerConflict.status, "REJECTED");
  assert.equal(payerConflict.checks.find((c) => c.id === "DR5").result, "FAIL");
  const malformed = verify({ ...evidence, finalizedHeight: "00012" });
  assert.equal(malformed.status, "REJECTED");
  assert.equal(malformed.checks.find((c) => c.id === "DR5").result, "FAIL");
});

test("CS-003/004 gap fix: requireTrustedRegistry without pin reports TRUSTED_KEY_REQUIRED", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-trusted-"));
  try {
    const signer = createSigner({ keyId: "trusted-test-signer" });
    const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: new KeyRegistry([signer.registryEntry()]), now: () => NOW });
    const auth = await engine.authorize({ intentId: "intent-trust", amount: 1, asset: "USDC", payee: "m", nonce: "n-trust", issuedAt: NOW, expiresAt: NOW + 100 });
    await engine.requestExecution({ authorization: auth.record, target: "rail", calldataHash: "sha256:t", issuedAt: NOW + 1 });
    const bundle = await engine.exportBundle({ issuedAt: NOW + 5 });
    const unpinned = verifyBundle(bundle, { requireTrustedRegistry: true });
    assert.equal(unpinned.ok, false);
    assert.ok(unpinned.errors.some((e) => e.code === "TRUSTED_KEY_REQUIRED"));
    assert.equal(unpinned.errors.some((e) => e.code === "TRUSTED_REGISTRY_REQUIRED"), false);
    const pinned = verifyBundle(bundle, { trustedKeyRegistry: bundle.keyRegistry });
    assert.equal(pinned.ok, true);
    assert.equal(pinned.checks.trustAnchor, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("comparative pilot: zero false-allow, 100% fail-closed, reproducible semantics and independent verifier", async () => {
  const first = await runPilot({ write: false, runReferenceTests: false, runAssumptions: false });
  const second = await runPilot({ write: false, runReferenceTests: false, runAssumptions: false });
  const strip = (rows) => rows.map(({ duration_baseline_ms, duration_coreguard_ms, ...rest }) => rest);
  assert.deepEqual(strip(first.rows), strip(second.rows), "semantic comparison matrix must be reproducible");
  assert.equal(first.rows.length, 76);
  assert.equal(first.metrics.coreguard.mismatched, 0);
  assert.equal(first.metrics.coreguard.false_allow_count, 0);
  assert.equal(first.metrics.fail_closed.rate_percent, 100);
  assert.ok(first.metrics.fail_closed.required_count >= 40);
  assert.ok(first.metrics.baseline.false_allow_count > 0, "baseline must show detectable control gaps");
  assert.equal(first.metrics.gates.go_condition_pre_verifier, true);
  assert.equal(first.metrics.gates.production_status, "HOLD");

  const outDir = mkdtempSync(join(tmpdir(), "cg-cs002-pkg-"));
  try {
    await runPilot({ outDir, write: true, runReferenceTests: true, runAssumptions: true });
    const verified = verifyPackage(outDir, { requireManifest: true });
    assert.equal(verified.ok, true, JSON.stringify(verified.checks.filter((c) => !c.ok)));
    const transcript = JSON.parse(readFileSync(join(outDir, "VERIFICATION", "verification-transcript.json"), "utf8"));
    assert.equal(transcript.ok, true);
    assert.equal(transcript.boundaries.production_status, "HOLD");
    assert.equal(transcript.boundaries.external_sending_or_publication, "NOT_PERFORMED");

    const target = join(outDir, "RUNS", "coreguard", "CS-008-complete-profile.json");
    const tampered = JSON.parse(readFileSync(target, "utf8"));
    tampered.result.decision = "HOLD";
    writeFileSync(target, JSON.stringify(tampered, null, 2) + "\n", "utf8");
    const rejected = verifyPackage(outDir, { requireManifest: false });
    assert.equal(rejected.ok, false);
    assert.ok(rejected.checks.some((c) => !c.ok && ["comparison-matrix", "coreguard-semantic-match", "metrics-consistency"].includes(c.id)));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
