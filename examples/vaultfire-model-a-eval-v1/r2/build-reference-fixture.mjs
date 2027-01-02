// Build the deterministic VF-CG-02-R2 reference fixture/sidecar files.
//
// This is a SYNTHETIC reference for the R2 contract, not Vaultfire's fixture.
// It keeps the /4 receiver schema and the frozen 34-case mapping, uses a
// distinct synthetic fixture identity and issuer, and carries a fresh consumed
// replay digest with its A07 supplement. The original receiver is referenced
// for lineage only and is never modified.
//
// Run from the repository root:
//   node examples/vaultfire-model-a-eval-v1/r2/build-reference-fixture.mjs
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EVAL_DIR = path.join(HERE, "..");
const ROOT = path.resolve(EVAL_DIR, "..", "..");
const OUT_DIR = path.join(HERE, "reference");
const ORIGINAL_RECEIVER = path.join(ROOT, "examples", "vaultfire-model-a-receiver-fixture", "receiver-expectations.json");
const BASELINE_MANIFEST = path.join(ROOT, "examples", "vaultfire-model-a", "manifest.json");
const MAPPING = path.join(EVAL_DIR, "case-mapping-v1.json");
const REVISION_MANIFEST = path.join(EVAL_DIR, "manifest.json");

const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}
const digestObject = (obj) => sha(Buffer.from(canonicalize(obj), "utf8"));
const writeJson = (file, value) => {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.writeFileSync(file, bytes);
  return sha(bytes);
};

const originalBytes = fs.readFileSync(ORIGINAL_RECEIVER);
const original = JSON.parse(originalBytes.toString("utf8"));
const originalPin = sha(originalBytes);
const baselinePin = sha(fs.readFileSync(BASELINE_MANIFEST));
const mappingPin = sha(fs.readFileSync(MAPPING));
const revisionPin = sha(fs.readFileSync(REVISION_MANIFEST));

const preimage = "vf-r2-synthetic-consumed-handoff-01";
const artifact = {
  request_id: "VF-CG-R2-4817",
  revision: 4,
  amount_minor: 5200,
  currency_code: "USD",
  currency_exponent: 2,
  beneficiary_id: "vf-r2-synthetic-vendor-11",
};
const expected = {
  ...artifact,
  artifact_digest: digestObject(artifact),
  review_recipient_id: "vf-r2-synthetic-reviewer-14",
  preparer_id: "vf-r2-synthetic-preparer-27",
  preparation_mandate_id: "vf-r2-synthetic-prep-41",
  handoff_mandate_id: "vf-r2-synthetic-handoff-42",
  preparation_scope: "PREPARE_INVOICE",
  handoff_scope: "HANDOFF_FOR_REVIEW",
};
const replayDigest = (handoffId) => digestObject({
  review_recipient_id: expected.review_recipient_id,
  request_id: expected.request_id,
  revision: expected.revision,
  handoff_id: handoffId,
});
const structuredDigest = replayDigest(preimage);
const a07bHandoff = `${expected.review_recipient_id}|${expected.request_id}|${expected.revision}|${preimage}`;
const a07bDigest = replayDigest(a07bHandoff);

const r2Receiver = {
  schema: "coreguard.vf-model-a.receiver-expectations/4",
  fixtureRole: "CoreGuard synthetic VF-CG-02-R2 reference receiver fixture (fictional inputs; not Vaultfire's fixture). Distinct identity and issuer; original evaluation stays NOT_EVALUATED.",
  receiverClock: {
    source: "receiver:configured-clock:vf-r2-synthetic-fixed",
    evaluationTime: 1800003600,
    maxEvidenceAgeSeconds: original.receiverClock.maxEvidenceAgeSeconds,
  },
  currencyMetadata: {
    version: original.currencyMetadata.version,
    currencies: { USD: { exponent: 2 } },
  },
  expected,
  acceptedAuthoritySources: {
    preparation: "vaultfire:local-test:r2:prep:vf-r2-rx-1",
    handoff: "vaultfire:local-test:r2:handoff:vf-r2-rx-1",
  },
  expectedAuthorities: {
    preparation: {
      mandate_id: expected.preparation_mandate_id,
      preparer_id: expected.preparer_id,
      status_sequence: 19,
      scope: expected.preparation_scope,
    },
    handoff: {
      mandate_id: expected.handoff_mandate_id,
      status_sequence: 23,
      scope: expected.handoff_scope,
    },
  },
  consumed_replay_digests: [structuredDigest],
  trustedIssuers: [
    {
      issuer_id: "vf-r2-synthetic-issuer-1",
      kid: "vf-r2-test-k1",
      alg: "Ed25519",
      public_key_raw_base64: "fPhF3vZ6KxngcaYSUFeNV9Yb6iu4XVs3HhdrQ7+0QnE=",
      status: "ACTIVE",
    },
  ],
  requireIssuerSignature: true,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
const receiverPath = path.join(OUT_DIR, "r2-receiver-expectations.json");
const receiverPin = writeJson(receiverPath, r2Receiver);

const supplement = {
  schema: "coreguard.vf-model-a.a07-supplement/1",
  experiment: "VF-CG-02-R2",
  receiver_fixture_sha256: receiverPin,
  a07_handoff_preimage: preimage,
  structured_replay_digest: structuredDigest,
  a07b_handoff_id: a07bHandoff,
  a07b_structured_replay_digest: a07bDigest,
  a07b_distinct: a07bDigest !== structuredDigest,
};
const supplementPin = writeJson(path.join(OUT_DIR, "r2-a07-supplement.json"), supplement);

const runManifest = {
  schema: "coreguard.vf-model-a.r2-run-manifest/1",
  experiment: "VF-CG-02-R2",
  original_evaluation_status: "NOT_EVALUATED",
  lineage: {
    original_fixture_identity: "VF-CG-02-original",
    original_receiver_sha256: originalPin,
    note: "Lineage only. The original receiver fixture, mapping, pins and expected outcomes are unchanged and the original evaluation stays NOT_EVALUATED.",
  },
  r2_fixture_identity: "VF-CG-02-R2-reference",
  r2_receiver_sha256: receiverPin,
  a07_supplement_sha256: supplementPin,
  upstream_revision_manifest_pin: revisionPin,
  baseline_manifest_pin: baselinePin,
  case_mapping_sha256: mappingPin,
  receiver_schema: r2Receiver.schema,
  case_count: 34,
};
const manifestPin = writeJson(path.join(OUT_DIR, "r2-run-manifest.json"), runManifest);
console.log(JSON.stringify({
  receiverPin,
  supplementPin,
  manifestPin,
  originalPin,
  a07StructuredDigest: structuredDigest,
  a07bStructuredDigest: a07bDigest,
  upstreamRevisionPin: revisionPin,
  baselinePin,
  mappingPin,
}, null, 2));
