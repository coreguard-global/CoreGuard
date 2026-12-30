import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  DR_SPEC, DR_BOUNDARY, DR_SIGN_DOMAIN,
  acceptanceDigest,
  auditOutcomePartition,
  bindRecoveryIdentity,
  jcs,
  publicKeyId,
  refundIdempotencyKey,
  requestDigest,
  runDeliveryRecoveryPacket,
  sha256Hex,
  signRecoveryRecord,
  verifyRecoveryEvidence,
  verifyRecoveryRecordSignature,
} from "../../packages/x402/delivery-recovery.mjs";

const keys = generateKeyPairSync("ed25519");
const privateKeyPem = keys.privateKey.export({ type: "pkcs8", format: "pem" });
const publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" });
const otherKeys = generateKeyPairSync("ed25519");
const otherPublicKeyPem = otherKeys.publicKey.export({ type: "spki", format: "pem" });

const terms = {
  model: "image-v3",
  prompt: "a lighthouse in a storm, oil painting",
  size: "1024x1024",
  options: { quality: "high", seed: 7, negative: ["text", "watermark"] },
};
const criteria = {
  mediaType: "application/json",
  requiredJsonFields: ["status", "image.url", "image.width"],
};
const credential = {
  scheme: "exact",
  network: "eip155:8453",
  payer: "0x5c2ff2d1e7a4d7f7f9f7c6a5b4c3d2e1f0011223".slice(0, 42),
  digestAlgorithm: "eip712:TransferWithAuthorization",
  credentialDigest: "sha256:" + "a".repeat(64),
};
const settlement = {
  chainId: "eip155:8453",
  txHash: "0x" + "b".repeat(64),
  eventIndex: 1,
  finalizedHeight: "77286493",
  observedTipHeight: "77292690",
  asset: "USDC",
  payee: "0x000000000000000000000000000000000000dEaD",
  amountAtomic: "1000",
  authorizationNonce: "0x" + "c".repeat(64),
};
const artifactObject = { status: "ok", image: { url: "https://example.test/out.png", width: 1024 } };
const artifactBytes = Buffer.from(JSON.stringify(artifactObject), "utf8");
const artifactSha256 = "sha256:" + sha256Hex(artifactBytes);

function binding(alias = "purchase-4774") {
  return bindRecoveryIdentity({
    merchantScope: "merchant.example",
    paymentIdentifier: alias,
    credential,
    requestTerms: terms,
    acceptanceCriteria: criteria,
  });
}

function deliveredRecord({ bytes = artifactBytes, b = binding(), availability = "available", servedFromRecord = true } = {}) {
  return {
    spec: DR_SPEC,
    profile: "x402-delivery-recovery",
    binding: b,
    settlement,
    outcome: {
      state: "delivered",
      committedAt: "2026-12-29T00:00:00.000Z",
      artifact: {
        sha256: "sha256:" + sha256Hex(bytes),
        bytes: bytes.length,
        mediaType: "application/json",
        availability,
        servedFromRecord,
      },
      refund: null,
    },
  };
}

function refundedRecord({ key = refundIdempotencyKey({ orderIdentity: "order-4774", refundEpoch: 1 }) } = {}) {
  return {
    spec: DR_SPEC,
    profile: "x402-delivery-recovery",
    binding: binding(),
    settlement,
    outcome: {
      state: "refunded",
      committedAt: "2026-12-29T00:00:00.000Z",
      artifact: null,
      refund: { settlementRef: "0x" + "d".repeat(64), idempotencyKey: key },
    },
  };
}

const evidence = {
  chainId: settlement.chainId,
  txHash: settlement.txHash,
  eventIndex: settlement.eventIndex,
  asset: settlement.asset,
  payee: settlement.payee,
  amountAtomic: settlement.amountAtomic,
  finalizedHeight: settlement.finalizedHeight,
  observedTipHeight: settlement.observedTipHeight,
  payer: credential.payer,
  credentialDigest: credential.credentialDigest,
  authorizationNonce: settlement.authorizationNonce,
};

function verify(record, overrides = {}) {
  return verifyRecoveryEvidence({
    record,
    requestTerms: terms,
    acceptanceCriteria: criteria,
    artifactBytes: record.outcome.state === "delivered" ? artifactBytes : null,
    settlementEvidence: evidence,
    publicKeyPem,
    ...overrides,
  });
}

test("CG-X402-DR/1 declares the evidence boundary and no network/chain primitives", () => {
  assert.equal(DR_SPEC, "CG-X402-DR/1");
  assert.equal(DR_SIGN_DOMAIN, "CG-X402-DR/1:OUTCOME");
  assert.match(DR_BOUNDARY, /single record cannot prove the absence of a second settlement/);
  const src = awaitReadSource();
  assert.doesNotMatch(src, /\bfetch\s*\(/);
  assert.doesNotMatch(src, /https?\.request\s*\(/);
});

const sourcePath = fileURLToPath(new URL("../../packages/x402/delivery-recovery.mjs", import.meta.url));
const packetPath = fileURLToPath(new URL("../../spec/x402-delivery-recovery-v0.1.json", import.meta.url));
function awaitReadSource() {
  return readFileSync(sourcePath, "utf8");
}

test("JCS is byte-stable across key order and fails closed on non-I-JSON", () => {
  assert.equal(jcs({ b: 2, a: 1 }), '{"a":1,"b":2}');
  assert.equal(requestDigest(terms), requestDigest({ ...terms, options: { seed: 7, negative: ["text", "watermark"], quality: "high" } }));
  assert.notEqual(requestDigest(terms), requestDigest({ ...terms, prompt: "a different prompt" }));
  assert.throws(() => jcs({ bad: "\uD800" }), /unpaired high surrogate/);
  assert.throws(() => jcs({ bad: Number.MAX_SAFE_INTEGER + 1 }), /unsafe integer/);
  assert.throws(() => jcs({ bad: Infinity }), /non-finite number/);
});

test("paymentIdentifier is binding context, not the credential identity", () => {
  const a = binding("alias-a");
  const b = binding("alias-b");
  assert.equal(a.requestDigest, b.requestDigest);
  assert.notEqual(a.paymentIdentifier, b.paymentIdentifier);
  assert.throws(() => bindRecoveryIdentity({
    merchantScope: "merchant.example",
    paymentIdentifier: "x",
    credential: { ...credential, credentialDigest: "not-a-digest" },
    requestTerms: terms,
  }), /credentialDigest/);
});

test("a signed delivered record verifies, but still does not prove one settlement", () => {
  const record = signRecoveryRecord({ record: deliveredRecord(), privateKeyPem });
  const report = verify(record);
  assert.equal(report.status, "VERIFIED");
  assert.equal(report.summary.fail, 0);
  assert.equal(report.checks.find((c) => c.id === "DR2").result, "PASS");
  assert.equal(report.properties.recoveryMarker, true);
  assert.equal(report.properties.retrievable, true);
  assert.equal(report.properties.recoveredWithoutSecondSettlement, "NOT_PROVEN_BY_SINGLE_RECORD");
  assert.equal(report.bindingField, null);
});

test("a reordered request still verifies; a changed term is a 409-shaped binding failure", () => {
  const record = signRecoveryRecord({ record: deliveredRecord(), privateKeyPem });
  const reordered = { options: terms.options, size: terms.size, prompt: terms.prompt, model: terms.model };
  assert.equal(verify(record, { requestTerms: reordered }).status, "VERIFIED");
  const changed = verify(record, { requestTerms: { ...terms, prompt: "same prompt, different terms" } });
  assert.equal(changed.status, "REJECTED");
  assert.equal(changed.bindingField, "requestDigest");
  assert.equal(changed.checks.find((c) => c.id === "DR3").result, "FAIL");
});

test("a different credential cannot return the first buyer's outcome", () => {
  const record = signRecoveryRecord({ record: deliveredRecord(), privateKeyPem });
  const changed = verify(record, { settlementEvidence: { ...evidence, credentialDigest: "sha256:" + "e".repeat(64) } });
  assert.equal(changed.status, "REJECTED");
  assert.equal(changed.bindingField, "credentialDigest");
  assert.equal(changed.checks.find((c) => c.id === "DR5").result, "FAIL");
});

test("artifact tampering and length drift are rejected by readback", () => {
  const record = signRecoveryRecord({ record: deliveredRecord(), privateKeyPem });
  const tampered = Buffer.concat([artifactBytes, Buffer.from(" ")]);
  const digestFail = verify(record, { artifactBytes: tampered });
  assert.equal(digestFail.status, "REJECTED");
  assert.equal(digestFail.checks.find((c) => c.id === "DR6").result, "FAIL");
});

test("an intact artifact that misses a pre-committed field is delivered but not conforming", () => {
  const lacking = Buffer.from(JSON.stringify({ status: "ok", image: { width: 1024 } }), "utf8");
  const record = signRecoveryRecord({ record: deliveredRecord({ bytes: lacking }), privateKeyPem });
  const report = verify(record, { artifactBytes: lacking });
  assert.equal(report.status, "REJECTED");
  assert.equal(report.checks.find((c) => c.id === "DR6").result, "PASS");
  assert.equal(report.checks.find((c) => c.id === "DR7").result, "FAIL");
  assert.match(report.checks.find((c) => c.id === "DR7").detail, /image\.url/);
});

test("delivered and refunded cannot both be terminal", () => {
  const record = deliveredRecord();
  record.outcome.refund = { settlementRef: "0x" + "d".repeat(64), idempotencyKey: "key" };
  const report = verify(record);
  assert.equal(report.status, "REJECTED");
  assert.equal(report.checks[0].id, "DR1");
  assert.match(report.checks[0].detail, /must not carry a refund/);
});

test("a finalized height above the observed tip is not a citation", () => {
  const record = deliveredRecord();
  record.settlement = { ...record.settlement, finalizedHeight: "77292691", observedTipHeight: "77292690" };
  const report = verify(record);
  assert.equal(report.status, "REJECTED");
  assert.match(report.checks[0].detail, /must not exceed observedTipHeight/);
});

test("a signed refund record verifies only with the deterministic persisted key", () => {
  const record = signRecoveryRecord({ record: refundedRecord(), privateKeyPem });
  const good = verify(record, { artifactBytes: null, refundIdentity: { orderIdentity: "order-4774", refundEpoch: 1 } });
  assert.equal(good.status, "VERIFIED");
  assert.equal(good.properties.outcome, "refunded");
  const bad = verify(record, { artifactBytes: null, refundIdentity: { orderIdentity: "order-4774", refundEpoch: 2 } });
  assert.equal(bad.status, "REJECTED");
  assert.equal(bad.bindingField, "refundIdempotencyKey");
});

test("unsigned evidence is partial, never verified; a wrong key is rejected", () => {
  const unsigned = deliveredRecord();
  const partial = verify(unsigned);
  assert.equal(partial.status, "PARTIAL");
  assert.equal(partial.checks.find((c) => c.id === "DR2").result, "NOT_RUN");
  const signed = signRecoveryRecord({ record: deliveredRecord(), privateKeyPem });
  const wrongKey = verify(signed, { publicKeyPem: otherPublicKeyPem });
  assert.equal(wrongKey.status, "REJECTED");
  assert.equal(wrongKey.checks.find((c) => c.id === "DR2").result, "FAIL");
});

test("settlement evidence mismatch is named, not smoothed over", () => {
  const record = signRecoveryRecord({ record: deliveredRecord(), privateKeyPem });
  const report = verify(record, { settlementEvidence: { ...evidence, txHash: "0x" + "f".repeat(64) } });
  assert.equal(report.status, "REJECTED");
  assert.equal(report.bindingField, "settlementReference");

  // CORE-SHIELD-001 CS-008: incomplete settlement evidence is never VERIFIED.
  const completeRecord = signRecoveryRecord({ record: deliveredRecord(), privateKeyPem });
  const complete = verify(completeRecord);
  assert.equal(complete.status, "VERIFIED");
  assert.equal(complete.checks.find((c) => c.id === "DR5").provenance, "NOT_EVALUATED");

  const empty = verify(completeRecord, { settlementEvidence: {} });
  assert.equal(empty.status, "PARTIAL");
  const emptyDr5 = empty.checks.find((c) => c.id === "DR5");
  assert.equal(emptyDr5.result, "NOT_RUN");
  assert.ok(emptyDr5.missingFields.includes("chainId"));
  assert.ok(emptyDr5.missingFields.includes("payer"));

  const hashOnly = verify(completeRecord, { settlementEvidence: { txHash: evidence.txHash } });
  assert.equal(hashOnly.status, "PARTIAL");
  assert.equal(hashOnly.checks.find((c) => c.id === "DR5").result, "NOT_RUN");
  assert.notEqual(hashOnly.status, "VERIFIED");

  for (const field of Object.keys(evidence)) {
    const withoutField = { ...evidence };
    delete withoutField[field];
    const missing = verify(completeRecord, { settlementEvidence: withoutField });
    assert.equal(missing.status, "PARTIAL", `missing ${field}`);
    assert.equal(missing.checks.find((c) => c.id === "DR5").result, "NOT_RUN", `missing ${field}`);
    const nulled = verify(completeRecord, { settlementEvidence: { ...evidence, [field]: null } });
    assert.equal(nulled.status, "PARTIAL", `null ${field}`);
    assert.equal(nulled.checks.find((c) => c.id === "DR5").result, "NOT_RUN", `null ${field}`);
  }

  for (const bad of [
    { ...evidence, eventIndex: "1" },
    { ...evidence, finalizedHeight: "01" },
    { ...evidence, credentialDigest: "not-a-digest" },
    { ...evidence, payer: "0x" + "9".repeat(40) },
    { ...evidence, credentialDigest: "sha256:" + "e".repeat(64) },
    { ...evidence, finalizedHeight: "1" },
    { ...evidence, observedTipHeight: "1" },
    { ...evidence, authorizationNonce: "0x" + "f".repeat(64) },
  ]) {
    const malformed = verify(completeRecord, { settlementEvidence: bad });
    assert.equal(malformed.status, "REJECTED", JSON.stringify(bad));
    assert.equal(malformed.checks.find((c) => c.id === "DR5").result, "FAIL", JSON.stringify(bad));
  }

  const nonObject = verify(completeRecord, { settlementEvidence: "0x" + "b".repeat(64) });
  assert.equal(nonObject.status, "REJECTED");
  assert.equal(nonObject.checks.find((c) => c.id === "DR5").result, "FAIL");
});

test("availability is separate from delivered: missing bytes do not rewrite the outcome", () => {
  const record = signRecoveryRecord({ record: deliveredRecord({ availability: "missing" }), privateKeyPem });
  const report = verify(record);
  assert.equal(report.status, "VERIFIED");
  assert.equal(report.properties.outcome, "delivered");
  assert.equal(report.properties.retrievable, false);
});

test("portable JSON packet reproduces every vector", () => {
  const packet = JSON.parse(readFileSync(packetPath, "utf8"));
  assert.equal(packet.spec, DR_SPEC);
  assert.equal(packet.packetId, "x402-delivery-recovery-v0.1");
  const report = runDeliveryRecoveryPacket(packet);
  assert.equal(report.failed, 0);
  assert.equal(report.passed, 10);
  assert.equal(report.cases.length, 10);
});

test("outcome partition is a set identity, not a sum", () => {
  const ok = auditOutcomePartition({
    paidIds: ["p1", "p2", "p3"],
    deliveredIds: ["p1"],
    refundedIds: ["p2"],
    pendingIds: ["p3"],
    unknownIds: [],
  });
  assert.equal(ok.code, "PARTITION_OK");
  assert.equal(ok.ok, true);

  const missing = auditOutcomePartition({ paidIds: ["p1", "p2"], deliveredIds: ["p1"] });
  assert.equal(missing.code, "PARTITION_MISSING");

  const overlap = auditOutcomePartition({ paidIds: ["p1"], deliveredIds: ["p1"], refundedIds: ["p1"] });
  assert.equal(overlap.code, "PARTITION_DOUBLE_COUNT");

  const duplicate = auditOutcomePartition({ paidIds: ["p1"], deliveredIds: ["p1", "p1"] });
  assert.equal(duplicate.code, "PARTITION_DOUBLE_COUNT");

  const foreign = auditOutcomePartition({ paidIds: ["p1"], deliveredIds: ["p2"] });
  assert.equal(foreign.code, "PARTITION_FOREIGN_ID");
});
