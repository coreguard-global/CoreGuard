// Build the CoreGuard-side synthetic external-input fixture for regression tests.
//
// This is a clearly labelled synthetic fixture derived from the frozen v0.7
// baseline data so the evaluation revision can be tested offline. It is NOT
// Vaultfire's receiver fixture and NOT the independently held expected table.
// The evaluator never reads baseline bundle.json or receiver-expectations.json
// at runtime; only this generated external fixture is supplied, with pins.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE = path.join(HERE, "..", "vaultfire-model-a");
const OUT = path.join(HERE, "synthetic-fixture");

const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
export function buildSyntheticFixture(outDir = OUT) {
  const baselineManifestPin = sha(fs.readFileSync(path.join(BASELINE, "manifest.json")));
  const receiverSource = JSON.parse(fs.readFileSync(path.join(BASELINE, "receiver-expectations.json"), "utf8"));
  // Official evaluation-revision key format: public_key_raw_base64 is the
  // strict base64 of the 32 raw Ed25519 public-key bytes. The frozen v0.7
  // fixture stores DER/SPKI (44 bytes); convert only this external copy.
  const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
  const receiver = JSON.parse(JSON.stringify(receiverSource));
  for (const issuer of receiver.trustedIssuers || []) {
    const der = Buffer.from(issuer.public_key_raw_base64, "base64");
    if (der.length !== 44 || !der.subarray(0, 12).equals(SPKI_PREFIX)) {
      throw new Error("buildSyntheticFixture: baseline issuer key is not Ed25519 SPKI DER");
    }
    issuer.public_key_raw_base64 = der.subarray(12).toString("base64");
  }
  const receiverBytes = Buffer.from(JSON.stringify(receiver, null, 2) + "\n", "utf8");
  const receiverPin = sha(receiverBytes);
  const bundle = JSON.parse(fs.readFileSync(path.join(BASELINE, "bundle.json"), "utf8"));
  const mappingBytes = fs.readFileSync(path.join(HERE, "case-mapping-v1.json"));
  const mappingPin = sha(mappingBytes);

  const evidencePackage = {
    schema: "coreguard.vf-model-a.external-evidence/1",
    synthetic: true,
    note: "CoreGuard regression fixture derived from frozen baseline data. NOT Vaultfire's invented invoice or receiver fixture.",
    baseline_manifest_pin: baselineManifestPin,
    receiver_fixture_sha256: receiverPin,
    cases: bundle.cases.map((c) => ({
      case_id: c.id,
      evidence: c.evidence,
      case_binding: {
        receiver_fixture_sha256: receiverPin,
        request_id: receiver.expected.request_id,
        revision: receiver.expected.revision,
        artifact_digest: receiver.expected.artifact_digest,
      },
    })),
  };
  const evidenceBytes = Buffer.from(JSON.stringify(evidencePackage, null, 2) + "\n", "utf8");
  const evidencePin = sha(evidenceBytes);

  // Test-only comparison table derived from the frozen baseline expected values
  // plus the shared replay contract: a later case whose replay identity matches
  // an earlier accepted case is expected to be HOLD / REPLAY_CONSUMED. The
  // evaluator must never read this file.
  const replayDigestOf = (e) => {
    if (!e || typeof e.review_recipient_id !== "string" || typeof e.request_id !== "string" || typeof e.revision !== "number" || typeof e.handoff_id !== "string") return null;
    const body = { review_recipient_id: e.review_recipient_id, request_id: e.request_id, revision: e.revision, handoff_id: e.handoff_id };
    const canonical = "{" + Object.keys(body).sort().map((k) => JSON.stringify(k) + ":" + JSON.stringify(body[k])).join(",") + "}";
    return sha(Buffer.from(canonical, "utf8"));
  };
  const mapping = JSON.parse(mappingBytes.toString("utf8"));
  const bundleById = Object.fromEntries(bundle.cases.map((c) => [c.id, c]));
  const evidenceById = Object.fromEntries(evidencePackage.cases.map((c) => [c.case_id, c.evidence]));
  const acceptedReplayDigests = new Set();
  const expectedCases = mapping.cases.map((m) => {
    const c = bundleById[m.case_id];
    const evidence = evidenceById[m.evidence_case_id];
    let decision = c.expected.decision;
    let reason = c.expected.reason;
    const replayDigest = replayDigestOf(evidence);
    // Replay is checked after amount/artifact/authority validations and before
    // receipt and issuer attestation validations. Only cases whose baseline
    // reason is at or after the replay gate change to REPLAY_CONSUMED.
    const postReplayReasons = new Set([
      "RECEIPT_INVALID", "RECEIPT_TAMPERED", "RECEIPT_ACTION_MISMATCH",
      "ISSUER_ATTESTATION_MISSING", "ISSUER_ATTESTATION_INVALID", "ISSUER_ALG_UNSUPPORTED",
      "ISSUER_UNTRUSTED", "ISSUER_SIGNATURE_INVALID", "ISSUER_PAYLOAD_INVALID", "ISSUER_TRUST_REGISTRY_INVALID",
      "NO_FINANCIAL_AUTHORITY",
    ]);
    if (decision === "REVIEW_ONLY" && replayDigest) acceptedReplayDigests.add(replayDigest);
    else if (replayDigest && acceptedReplayDigests.has(replayDigest) && postReplayReasons.has(reason)) { decision = "HOLD"; reason = "REPLAY_CONSUMED"; }
    return { case_id: c.id, expected_decision: decision, expected_reason: reason };
  });
  const expectedOutcomes = {
    schema: "coreguard.vf-model-a.expected-outcomes/1",
    synthetic: true,
    note: "CoreGuard regression comparison table. Held outside the evaluator. Not Vaultfire's expected table. Includes shared-replay expectations for duplicate replay identities after an accepted case.",
    receiver_fixture_sha256: receiverPin,
    cases: expectedCases,
  };

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "receiver-expectations.json"), receiverBytes);
  fs.writeFileSync(path.join(outDir, "evidence-package.json"), evidenceBytes);
  fs.writeFileSync(path.join(outDir, "expected-outcomes.synthetic.json"), JSON.stringify(expectedOutcomes, null, 2) + "\n");
  const expectations = {
    schema: "coreguard.vf-model-a.eval-synthetic-expectations/1",
    synthetic: true,
    note: "CoreGuard-side synthetic fixture pins for regression. Vaultfire supplies its own fixture and digest separately.",
    baseline_manifest_pin: baselineManifestPin,
    receiver_fixture_sha256: receiverPin,
    evidence_sha256: evidencePin,
    case_mapping_sha256: mappingPin,
    expected_cases: 34,
    expected_review_only: 2,
    expected_hold: 32,
  };
  fs.writeFileSync(path.join(outDir, "expectations.json"), JSON.stringify(expectations, null, 2) + "\n");
  return { expectations, outDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { expectations } = buildSyntheticFixture();
  console.log("Wrote synthetic-fixture/* (synthetic only, not Vaultfire data)");
  console.log(`baseline_manifest_pin: ${expectations.baseline_manifest_pin}`);
  console.log(`receiver_fixture_sha256: ${expectations.receiver_fixture_sha256}`);
  console.log(`evidence_sha256: ${expectations.evidence_sha256}`);
  console.log(`case_mapping_sha256: ${expectations.case_mapping_sha256}`);
}
