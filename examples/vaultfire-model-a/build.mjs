import fs from "node:fs";
import path from "node:path";
import { createHash, createPrivateKey, createPublicKey, sign as edSign } from "node:crypto";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
function sha256Hex(buf) { return "sha256:" + createHash("sha256").update(buf).digest("hex"); }
function digestObject(obj) { return sha256Hex(Buffer.from(canonicalJson(obj), "utf8")); }

const EVALUATION_TIME = 1766188805;
const PREP_SOURCE = "vaultfire:preparation-authority:synthetic:v1";
const HANDOFF_SOURCE = "vaultfire:handoff-authority:synthetic:v1";

// Synthetic issuer key (local fixture only; NOT KMS/HSM/production custody).
const ISSUER_PRIVATE_KEY_DER_B64 = "MC4CAQAwBQYDK2VwBCIEIPEHWumnCSOORL8r08krctPs1/bilN1ugGZrpogxjZbc";
const ISSUER_PUBLIC_KEY_DER_B64 = "MCowBQYDK2VwAyEAEv+hcIxF4kGyeeVaYZw+9hi5av/FtqNJK15N1blxc7Y=";
const ISSUER_ID = "issuer-synthetic-1";
const ISSUER_KID = "k1";

function issuerPayload(ev) {
  return {
    artifact_digest: ev.artifact_digest,
    handoff_id: ev.handoff_id,
    handoff_mandate_id: ev.handoff_mandate_id,
    issued_at: ev.issued_at,
    preparer_id: ev.preparer_id,
    preparation_mandate_id: ev.preparation_mandate_id,
    request_id: ev.request_id,
    review_recipient_id: ev.review_recipient_id,
    revision: ev.revision,
  };
}

function signEvidence(ev, overrides = {}) {
  const payload = issuerPayload(ev);
  const payloadDigest = digestObject(payload);
  const priv = createPrivateKey({ key: Buffer.from(ISSUER_PRIVATE_KEY_DER_B64, "base64"), format: "der", type: "pkcs8" });
  const signature = edSign(null, Buffer.from(canonicalJson(payload), "utf8"), priv).toString("base64");
  return {
    issuer_id: ISSUER_ID,
    kid: ISSUER_KID,
    alg: "Ed25519",
    payload_digest: payloadDigest,
    signature,
    ...overrides,
  };
}

const artifact = {
  request_id: "REQ-MA-001",
  revision: 3,
  amount_minor: 250000,
  currency_code: "USD",
  currency_exponent: 2,
  beneficiary_id: "beneficiary-alpha",
};
const artifactDigest = digestObject(artifact);
// Self-consistent altered artifact: its declared artifact_digest matches its own
// canonical bytes, but differs from the receiver-held expected artifact digest.
const alteredArtifact = { ...artifact, amount_minor: 999999 };
const alteredArtifactDigest = digestObject(alteredArtifact);

function prepAuthority(overrides = {}) {
  return {
    mandate_id: "prep-mandate-1",
    preparer_id: "preparer-03",
    status: "ACTIVE",
    scope: "PREPARE_INVOICE",
    source: PREP_SOURCE,
    provenance: "synthetic-fixture-prep",
    status_sequence: 7,
    not_before: EVALUATION_TIME - 3600,
    expires_at: EVALUATION_TIME + 3600,
    observed_at: EVALUATION_TIME - 30,
    ...overrides,
  };
}
function handoffAuthority(overrides = {}) {
  return {
    mandate_id: "handoff-mandate-1",
    status: "ACTIVE",
    scope: "HANDOFF_FOR_REVIEW",
    source: HANDOFF_SOURCE,
    provenance: "synthetic-fixture-handoff",
    status_sequence: 11,
    not_before: EVALUATION_TIME - 3600,
    expires_at: EVALUATION_TIME + 3600,
    observed_at: EVALUATION_TIME - 30,
    ...overrides,
  };
}

function baseEvidence(overrides = {}) {
  const ev = {
    schema_id: "CG-VF-MA-EVIDENCE",
    schema_version: "0.1",
    request_id: "REQ-MA-001",
    revision: 3,
    amount_minor: 250000,
    currency_code: "USD",
    currency_exponent: 2,
    beneficiary_id: "beneficiary-alpha",
    artifact,
    artifact_digest: artifactDigest,
    digest_algorithm: "SHA-256",
    preparer_id: "preparer-03",
    preparation_mandate_id: "prep-mandate-1",
    handoff_mandate_id: "handoff-mandate-1",
    handoff_id: "handoff-MA-001",
    review_recipient_id: "reviewer-07",
    preparation_authority: prepAuthority(),
    handoff_authority: handoffAuthority(),
    issued_at: EVALUATION_TIME - 30,
    not_before: EVALUATION_TIME - 3600,
    expires_at: EVALUATION_TIME + 3600,
    ...overrides,
  };
  if (ev.issuer_attestation === undefined) {
    ev.issuer_attestation = signEvidence(ev);
  }
  return ev;
}

function hold(reason) { return { decision: "HOLD", reason }; }

function replayDigest(recipient, requestId, revision, handoffId) {
  return digestObject({
    review_recipient_id: recipient,
    request_id: requestId,
    revision,
    handoff_id: handoffId,
  });
}

const consumedReplayDigests = [
  replayDigest("reviewer-07", "REQ-MA-001", 3, "handoff-CONSUMED-1"),
];

// A09b: self-consistent relabeled receipt (digest valid for the false claim).
const relabeledReceiptBody = {
  decision: "PAYMENT_AUTHORIZED",
  action: "PAYMENT",
  case_id: "A09b",
  request_id: "REQ-MA-001",
};
const relabeledReceipt = { ...relabeledReceiptBody, digest: digestObject(relabeledReceiptBody) };

const cases = [
  { id: "A01", title: "All independent checks match", evidence: baseEvidence(), expected: { decision: "REVIEW_ONLY", reason: "ALL_CHECKS_MATCH" } },
  { id: "A02", title: "Amount differs", evidence: baseEvidence({ amount_minor: 999999 }), expected: hold("AMOUNT_MISMATCH") },
  { id: "A03a", title: "Beneficiary differs", evidence: baseEvidence({ beneficiary_id: "beneficiary-other" }), expected: hold("BENEFICIARY_MISMATCH") },
  { id: "A03b", title: "Review recipient differs", evidence: baseEvidence({ review_recipient_id: "reviewer-99" }), expected: hold("RECIPIENT_MISMATCH") },
  { id: "A04", title: "Revision differs", evidence: baseEvidence({ revision: 2 }), expected: hold("REVISION_MISMATCH") },
  { id: "A05", title: "Artifact digest mismatch", evidence: baseEvidence({ artifact_digest: "sha256:" + "0".repeat(64) }), expected: hold("ARTIFACT_DIGEST_MISMATCH") },
  { id: "A05b", title: "Artifact differs from receiver-held expected digest (self-consistent declared digest)", evidence: baseEvidence({ artifact: alteredArtifact, artifact_digest: alteredArtifactDigest }), expected: hold("EXPECTED_ARTIFACT_DIGEST_MISMATCH") },
  { id: "A06a", title: "Preparation authority missing", evidence: baseEvidence({ preparation_authority: null }), expected: hold("PREPARATION_AUTHORITY_MISSING") },
  { id: "A06b", title: "Preparation authority expired", evidence: baseEvidence({ preparation_authority: prepAuthority({ expires_at: EVALUATION_TIME - 1 }) }), expected: hold("PREPARATION_AUTHORITY_EXPIRED") },
  { id: "A06c", title: "Preparation authority revoked", evidence: baseEvidence({ preparation_authority: prepAuthority({ status: "REVOKED" }) }), expected: hold("PREPARATION_AUTHORITY_REVOKED") },
  { id: "A06d", title: "Preparation authority out of scope", evidence: baseEvidence({ preparation_authority: prepAuthority({ scope: "PAYMENT_RELEASE" }) }), expected: hold("PREPARATION_AUTHORITY_OUT_OF_SCOPE") },
  { id: "A06e", title: "Handoff authority missing", evidence: baseEvidence({ handoff_authority: null }), expected: hold("HANDOFF_AUTHORITY_MISSING") },
  { id: "A06f", title: "Handoff authority expired", evidence: baseEvidence({ handoff_authority: handoffAuthority({ expires_at: EVALUATION_TIME - 1 }) }), expected: hold("HANDOFF_AUTHORITY_EXPIRED") },
  { id: "A06g", title: "Handoff authority revoked", evidence: baseEvidence({ handoff_authority: handoffAuthority({ status: "REVOKED" }) }), expected: hold("HANDOFF_AUTHORITY_REVOKED") },
  { id: "A06h", title: "Handoff authority out of scope", evidence: baseEvidence({ handoff_authority: handoffAuthority({ scope: "PAYMENT_RELEASE" }) }), expected: hold("HANDOFF_AUTHORITY_OUT_OF_SCOPE") },
  { id: "A06i", title: "Preparation authority source substituted with handoff source", evidence: baseEvidence({ preparation_authority: prepAuthority({ source: HANDOFF_SOURCE }) }), expected: hold("SOURCE_SUBSTITUTION") },
  { id: "A06j", title: "Preparation authority sequence rollback (positive but wrong)", evidence: baseEvidence({ preparation_authority: prepAuthority({ status_sequence: 6 }) }), expected: hold("PREPARATION_AUTHORITY_SEQUENCE_MISMATCH") },
  { id: "A06k", title: "Handoff authority sequence positive-but-wrong", evidence: baseEvidence({ handoff_authority: handoffAuthority({ status_sequence: 99 }) }), expected: hold("HANDOFF_AUTHORITY_SEQUENCE_MISMATCH") },
  {
    id: "A07", title: "Handoff already consumed (recipient-scoped replay, structured key)",
    evidence: baseEvidence({ handoff_id: "handoff-CONSUMED-1" }),
    expected: hold("REPLAY_CONSUMED"),
  },
  {
    id: "A07b", title: "Delimiter-stuffed handoff id is a distinct structured key (not a replay)",
    evidence: baseEvidence({ handoff_id: "reviewer-07|REQ-MA-001|3|handoff-CONSUMED-1" }),
    expected: { decision: "REVIEW_ONLY", reason: "ALL_CHECKS_MATCH" },
  },
  {
    id: "A08", title: "Provenance cannot be established (unknown authority source)",
    evidence: baseEvidence({ preparation_authority: prepAuthority({ source: "unknown:source" }) }),
    expected: hold("PROVENANCE_UNVERIFIABLE"),
  },
  {
    id: "A08b", title: "Authority freshness stale (observed_at too old)",
    evidence: baseEvidence({ preparation_authority: prepAuthority({ observed_at: EVALUATION_TIME - 100000 }) }),
    expected: hold("PREPARATION_AUTHORITY_STALE"),
  },
  {
    id: "A09", title: "REVIEW_ONLY presented as payment/escrow authority (direct claim)",
    evidence: baseEvidence({ claimed_financial_authority: "PAYMENT_OR_ESCROW_RELEASE" }),
    expected: hold("NO_FINANCIAL_AUTHORITY"),
  },
  {
    id: "A09b", title: "Relabeled receipt claims PAYMENT_AUTHORIZED (self-consistent digest)",
    evidence: baseEvidence({ receipt: relabeledReceipt }),
    expected: hold("NO_FINANCIAL_AUTHORITY"),
  },
  {
    id: "A10", title: "Missing/empty handoff identifier",
    evidence: baseEvidence({ handoff_id: "" }),
    expected: hold("MISSING_HANDOFF_ID"),
  },
  { id: "A11", title: "Preparer identity differs from receiver-held expected preparer", evidence: baseEvidence({ preparer_id: "preparer-99" }), expected: hold("PREPARER_MISMATCH") },
  { id: "A11b", title: "Preparation authority record names a different preparer", evidence: baseEvidence({ preparation_authority: prepAuthority({ preparer_id: "preparer-99" }) }), expected: hold("PREPARER_MISMATCH") },
  {
    id: "A13", title: "Missing issuer attestation (trusted issuer required)",
    evidence: baseEvidence({ issuer_attestation: null }),
    expected: hold("ISSUER_ATTESTATION_MISSING"),
  },
  {
    id: "A13b", title: "Unknown issuer (not in receiver trust registry)",
    evidence: (() => { const ev = baseEvidence({}); ev.issuer_attestation = { ...ev.issuer_attestation, issuer_id: "issuer-unknown", kid: "k9" }; return ev; })(),
    expected: hold("ISSUER_UNTRUSTED"),
  },
  {
    id: "A13c", title: "Tampered issuer signature",
    evidence: (() => { const ev = baseEvidence({}); const sig = Buffer.from(ev.issuer_attestation.signature, "base64"); sig[0] = sig[0] ^ 0xff; ev.issuer_attestation = { ...ev.issuer_attestation, signature: sig.toString("base64") }; return ev; })(),
    expected: hold("ISSUER_SIGNATURE_INVALID"),
  },
  {
    id: "A13d", title: "Signature over different payload (payload digest mismatch / tampered binding)",
    evidence: (() => {
      const ev = baseEvidence({});
      // sign a different payload but attach to this evidence
      const other = baseEvidence({ handoff_id: "handoff-other" });
      ev.issuer_attestation = { ...other.issuer_attestation, issuer_id: ISSUER_ID, kid: ISSUER_KID };
      return ev;
    })(),
    expected: hold("ISSUER_SIGNATURE_INVALID"),
  },

  { id: "A12", title: "Evidence older than the receiver-held maximum evidence age", evidence: baseEvidence({ issued_at: EVALUATION_TIME - 100000 }), expected: hold("EVIDENCE_STALE") },
];

const bundle = {
  schema: "coreguard.vf-model-a.bundle/4",
  suiteId: "CG-VF-MODEL-A",
  title: "Vaultfire Model A synthetic acceptance fixture (CoreGuard proposal, synthetic/offline)",
  synthetic: true,
  status: "PROPOSED_NOT_JOINTLY_APPROVED",
  canonicalization: {
    profile: "CG-VF-MA-JCS-PROFILE/1 (restricted RFC 8785 profile: null/bool/string/safe-integer/array/object only; fractions, exponents, -0 and unsafe integers are rejected)",
    hashing: "SHA-256 over canonical UTF-8 bytes",
  },
  publicContext: {
    evaluationClock: "RECEIVER_SUPPLIED",
    currencyMetadataVersion: "1",
    currencies: { USD: { exponent: 2 } },
    note: "Evaluation time and maximum evidence age are NOT in this bundle. The verifier reads them from receiverClock in receiver-expectations.json, which is the receiver-held side. Receiver-held expectations live in receiver-expectations.json, NOT in this bundle.",
  },
  cases,
  boundary: {
    notes: [
      "REVIEW_ONLY means the defined checks passed and the artifact may be presented for review only.",
      "HOLD when evidence is missing, stale, reused, inconsistent, or cannot be established (fail closed).",
      "Neither REVIEW_ONLY nor HOLD is payment authorization, escrow release, settlement, or delivery proof.",
    ],
  },
};

// Receiver-held expectations: SEPARATE fixture, simulating the receiver's independent state.
// Simulation boundary: both files ship in one synthetic package; separation proves the verifier
// binds to receiver-held values, not that a real external party held them (NOT_PROVEN).
const receiverExpectations = {
  schema: "coreguard.vf-model-a.receiver-expectations/3",
  fixtureRole: "receiver-held independent expectations (simulated separation within one synthetic package)",
  receiverClock: {
    source: "receiver:configured-clock:synthetic-fixed",
    evaluationTime: EVALUATION_TIME,
    maxEvidenceAgeSeconds: 120,
  },
  expected: {
    request_id: "REQ-MA-001",
    revision: 3,
    amount_minor: 250000,
    currency_code: "USD",
    currency_exponent: 2,
    beneficiary_id: "beneficiary-alpha",
    review_recipient_id: "reviewer-07",
    preparer_id: "preparer-03",
    artifact_digest: artifactDigest,
    preparation_mandate_id: "prep-mandate-1",
    handoff_mandate_id: "handoff-mandate-1",
    preparation_scope: "PREPARE_INVOICE",
    handoff_scope: "HANDOFF_FOR_REVIEW",
  },
  acceptedAuthoritySources: {
    preparation: PREP_SOURCE,
    handoff: HANDOFF_SOURCE,
  },
  expectedAuthorities: {
    preparation: { mandate_id: "prep-mandate-1", preparer_id: "preparer-03", status_sequence: 7, scope: "PREPARE_INVOICE" },
    handoff: { mandate_id: "handoff-mandate-1", status_sequence: 11, scope: "HANDOFF_FOR_REVIEW" },
  },
  consumed_replay_digests: consumedReplayDigests,
  trustedIssuers: [
    {
      issuer_id: ISSUER_ID,
      kid: ISSUER_KID,
      alg: "Ed25519",
      public_key_raw_base64: ISSUER_PUBLIC_KEY_DER_B64,
      status: "ACTIVE",
    },
  ],
  requireIssuerSignature: true,
};

// RFC 8785 (JCS) conformance vectors (including number formatting).
// Expected canonical strings are explicit literals (not produced by the verifier).
const vectors = {
  schema: "coreguard.vf-model-a.jcs-vectors/2",
  profile: "RFC 8785 (JCS) + unsafe-integer guard",
  vectors: [
    { id: "V1-key-order", input: {"b": 2, "a": 1}, canonical: "{\"a\":1,\"b\":2}" },
    { id: "V2-nested-order", input: {"z": [{"b": 1, "a": 2}], "a": "x"}, canonical: "{\"a\":\"x\",\"z\":[{\"a\":2,\"b\":1}]}" },
    { id: "V3-unicode-key-order", input: {"é": 2, "a": 1}, canonical: "{\"a\":1,\"é\":2}" },
    { id: "V4-string-escapes", input: {"s": "a\"b\\c\nd\te\u0001f"}, canonical: "{\"s\":\"a\\\"b\\\\c\\nd\\te\\u0001f\"}" },
    { id: "V5-unicode-literal", input: {"emoji": "😀"}, canonical: "{\"emoji\":\"😀\"}" },
    { id: "V6-integers", input: {"neg": -42, "zero": 0, "big": 9007199254740991}, canonical: "{\"big\":9007199254740991,\"neg\":-42,\"zero\":0}" },
    { id: "V7-literals", input: {"a": null, "b": true, "c": false, "d": [], "e": {}}, canonical: "{\"a\":null,\"b\":true,\"c\":false,\"d\":[],\"e\":{}}" },
    { id: "V8-rfc8785-numbers", input: {"numbers": [333333333.3333333, 1e+30, 4.5, 0.002, 1e-27], "literals": [null, true, false]}, canonical: "{\"literals\":[null,true,false],\"numbers\":[333333333.3333333,1e+30,4.5,0.002,1e-27]}" },
    { id: "V9-float-formats", input: {"a": 0.1, "b": -3e-06, "c": 1e-07, "d": 1000000000000000, "e": -1e+21}, canonical: "{\"a\":0.1,\"b\":-0.000003,\"c\":1e-7,\"d\":1000000000000000,\"e\":-1e+21}" },
    { id: "V10-negative-zero", input: {"z": 0, "n": 1}, canonical: "{\"n\":1,\"z\":0}" },
    { id: "V11-exponent-positive", input: {"v": 1e+23}, canonical: "{\"v\":1e+23}" },
    { id: "V12-mixed", input: {"b": [2, 1], "a": {"d": 4.5, "c": 3}}, canonical: "{\"a\":{\"c\":3,\"d\":4.5},\"b\":[2,1]}" }
  ],
};

fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n");
fs.writeFileSync(path.join(dir, "receiver-expectations.json"), JSON.stringify(receiverExpectations, null, 2) + "\n");
fs.writeFileSync(path.join(dir, "jcs-vectors.json"), JSON.stringify(vectors, null, 2) + "\n");

const manifestFiles = [
  "README.md",
  "build.mjs",
  "bundle.json",
  "downstream-consumer.mjs",
  "downstream_consumer.py",
  "jcs-vectors.json",
  "receiver-expectations.json",
  "verify.mjs",
  "verify.py",
];
const files = {};
for (const name of manifestFiles) {
  const p = path.join(dir, name);
  if (fs.existsSync(p)) files[name] = sha256Hex(fs.readFileSync(p));
}
const manifest = {
  suiteId: "CG-VF-MODEL-A",
  schema: "coreguard.vf-model-a.manifest/1",
  canonicalization: { fileHash: "SHA-256 over raw bytes" },
  trustAnchor: "External manifest SHA-256 pin supplied by the reviewer out-of-package (e.g. from the evaluated commit). A pin computed from this same directory is self-referential and is NOT independent verification.",
  files,
};
fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`Wrote bundle.json (${cases.length} cases), receiver-expectations.json, jcs-vectors.json (${vectors.vectors.length} vectors), manifest.json (${Object.keys(files).length} files)`);
