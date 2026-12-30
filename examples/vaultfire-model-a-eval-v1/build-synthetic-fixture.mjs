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
  const receiverBytes = fs.readFileSync(path.join(BASELINE, "receiver-expectations.json"));
  const receiver = JSON.parse(receiverBytes.toString("utf8"));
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

  // Test-only comparison table derived from the frozen baseline expected values.
  // The evaluator must never read this file.
  const expectedOutcomes = {
    schema: "coreguard.vf-model-a.expected-outcomes/1",
    synthetic: true,
    note: "CoreGuard regression comparison table. Held outside the evaluator. Not Vaultfire's expected table.",
    receiver_fixture_sha256: receiverPin,
    cases: bundle.cases.map((c) => ({
      case_id: c.id,
      expected_decision: c.expected.decision,
      expected_reason: c.expected.reason,
    })),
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
