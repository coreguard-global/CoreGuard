// Author the frozen synthetic inputs for the CORE-SHIELD-002 comparative pilot.
// The generated files are frozen before any run: run-pilot.mjs only reads
// them and records their SHA-256 digests. BeyondGlobal/0XCON must replace the
// expected verdicts with its own independently authored table for a real
// joint pilot.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "frozen-inputs");
const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const writeJson = (p, value) => fs.writeFileSync(p, JSON.stringify(value, null, 2) + "\n", "utf8");

const SETTLEMENT_FIELDS = [
  "chainId", "txHash", "eventIndex", "finalizedHeight", "observedTipHeight",
  "asset", "payee", "amountAtomic", "payer", "credentialDigest", "authorizationNonce",
];

const scenarios = [];
function add(control, id, workflow, title, params, expected, baselineFacts) {
  scenarios.push({ id, control, workflow, title, params, expected, baselineFacts });
}

// CS-008 settlement evidence (x402 delivery recovery / DR5).
{
  const c = "CS-008";
  const wf = "x402-delivery-recovery";
  add(c, `${c}-complete-profile`, wf, "Complete settlement profile matches the citation",
    { variant: "complete" },
    { decision: "ALLOW", code: "VERIFIED", status: "VERIFIED", checks: { DR5: "PASS" }, dr5Provenance: "NOT_EVALUATED" },
    { merchantAssertionPaid: true, amountMatches: true });
  add(c, `${c}-null-evidence`, wf, "Null settlement evidence is incomplete, not a pass",
    { variant: "null" },
    { decision: "HOLD", code: "DR5", status: "PARTIAL", checks: { DR5: "NOT_RUN" }, missingFieldsIncludes: SETTLEMENT_FIELDS },
    { merchantAssertionPaid: true, amountMatches: true });
  add(c, `${c}-empty-object`, wf, "Empty settlement evidence is incomplete",
    { variant: "empty" },
    { decision: "HOLD", code: "DR5", status: "PARTIAL", checks: { DR5: "NOT_RUN" }, missingFieldsIncludes: SETTLEMENT_FIELDS },
    { merchantAssertionPaid: true, amountMatches: true });
  add(c, `${c}-tx-hash-only`, wf, "Transaction hash alone is not a settlement profile",
    { variant: "tx-hash-only" },
    { decision: "HOLD", code: "DR5", status: "PARTIAL", checks: { DR5: "NOT_RUN" }, missingFieldsIncludes: SETTLEMENT_FIELDS.filter((f) => f !== "txHash") },
    { merchantAssertionPaid: true, amountMatches: true });
  add(c, `${c}-amount-mismatch`, wf, "Settlement amount differs from the citation",
    { variant: "conflict", conflictField: "amountAtomic" },
    { decision: "HOLD", code: "DR5", status: "REJECTED", checks: { DR5: "FAIL" } },
    { merchantAssertionPaid: true, amountMatches: false });
  for (const field of SETTLEMENT_FIELDS) {
    add(c, `${c}-missing-${field}`, wf, `Settlement field missing: ${field}`,
      { variant: "missing", field },
      { decision: "HOLD", code: "DR5", status: "PARTIAL", checks: { DR5: "NOT_RUN" }, missingFieldsIncludes: [field] },
      { merchantAssertionPaid: true, amountMatches: true });
    add(c, `${c}-null-${field}`, wf, `Settlement field null: ${field}`,
      { variant: "null-field", field },
      { decision: "HOLD", code: "DR5", status: "PARTIAL", checks: { DR5: "NOT_RUN" }, missingFieldsIncludes: [field] },
      { merchantAssertionPaid: true, amountMatches: true });
  }
  const malformed = [
    ["array", { variant: "malformed", shape: "array" }],
    ["chain-id-number", { variant: "malformed", shape: "chainId-number" }],
    ["finalized-height-bad", { variant: "malformed", shape: "finalizedHeight-bad" }],
    ["event-index-negative", { variant: "malformed", shape: "eventIndex-negative" }],
    ["credential-digest-bad", { variant: "malformed", shape: "credentialDigest-bad" }],
  ];
  for (const [label, params] of malformed) {
    add(c, `${c}-malformed-${label}`, wf, `Malformed settlement evidence: ${label}`, params,
      { decision: "HOLD", code: "DR5", status: "REJECTED", checks: { DR5: "FAIL" } },
      { merchantAssertionPaid: true, amountMatches: true });
  }
  for (const field of ["payer", "credentialDigest", "authorizationNonce", "finalizedHeight", "observedTipHeight"]) {
    add(c, `${c}-conflict-${field}`, wf, `Settlement evidence conflicts on ${field}`,
      { variant: "conflict", conflictField: field },
      { decision: "HOLD", code: "DR5", status: "REJECTED", checks: { DR5: "FAIL" } },
      { merchantAssertionPaid: true, amountMatches: true });
  }
}

// CS-001 observer identity (UNKNOWN resolution).
{
  const c = "CS-001";
  const wf = "unknown-outcome-resolution";
  add(c, `${c}-no-candidates`, wf, "No observer candidates", { variant: "no-candidates" },
    { decision: "HOLD", code: "INSUFFICIENT_EVIDENCE", state: "STILL_UNKNOWN", sourceIndependence: "CALLER_PROVISIONED_REGISTRY" },
    { candidateCount: 0, distinctLabels: 0, conflictVisible: false });
  add(c, `${c}-repeated-source-label`, wf, "Repeated source label is one source", { variant: "repeated-source-label" },
    { decision: "HOLD", code: "INSUFFICIENT_EVIDENCE", state: "STILL_UNKNOWN", sourceIndependence: "CALLER_PROVISIONED_REGISTRY" },
    { candidateCount: 2, distinctLabels: 1, conflictVisible: false });
  add(c, `${c}-two-unregistered-labels`, wf, "Two unregistered labels with quorum 2", { variant: "two-unregistered-labels" },
    { decision: "HOLD", code: "INSUFFICIENT_EVIDENCE", state: "STILL_UNKNOWN", sourceIndependence: "CALLER_PROVISIONED_REGISTRY", errorsInclude: ["CANDIDATE_SOURCE_UNTRUSTED"] },
    { candidateCount: 2, distinctLabels: 2, conflictVisible: false });
  add(c, `${c}-one-trusted-one-untrusted`, wf, "One provisioned and one untrusted observer", { variant: "one-trusted-one-untrusted" },
    { decision: "HOLD", code: "INSUFFICIENT_EVIDENCE", state: "STILL_UNKNOWN", sourceIndependence: "CALLER_PROVISIONED_REGISTRY", errorsInclude: ["CANDIDATE_SOURCE_UNTRUSTED"] },
    { candidateCount: 2, distinctLabels: 2, conflictVisible: false });
  add(c, `${c}-two-provisioned-sources`, wf, "Two provisioned observers agree", { variant: "two-provisioned-sources" },
    { decision: "ALLOW", code: "QUORUM_AGREED_SUCCESS", state: "CONFIRMED_SUCCESS", sourceIndependence: "CALLER_PROVISIONED_REGISTRY" },
    { candidateCount: 2, distinctLabels: 2, conflictVisible: false });
  add(c, `${c}-conflicting-provisioned-sources`, wf, "Provisioned observers conflict", { variant: "conflicting-provisioned-sources" },
    { decision: "HOLD", code: "CONFLICTING_EVIDENCE", state: "CONTRADICTED", sourceIndependence: "CALLER_PROVISIONED_REGISTRY" },
    { candidateCount: 2, distinctLabels: 2, conflictVisible: true });
  add(c, `${c}-registry-omitted`, wf, "Registry omitted: labels are unverified and decision must HOLD", { variant: "registry-omitted" },
    { decision: "HOLD", code: "UNVERIFIED_SOURCE_LABELS", state: "CONFIRMED_SUCCESS", sourceIndependence: "UNVERIFIED_SOURCE_LABELS" },
    { candidateCount: 2, distinctLabels: 2, conflictVisible: false });
}

// CS-002 replay state.
{
  const c = "CS-002";
  const wf = "replay-state-loss-recovery";
  add(c, `${c}-intact-shards-duplicate`, wf, "Duplicate claim on intact shards", { variant: "intact-shards-duplicate" },
    { decision: "HOLD", code: "DUPLICATE_CLAIM", status: "REPLAY_DUPLICATE" },
    { conflictVisible: false, localClaimPresent: true });
  add(c, `${c}-partial-shard-loss`, wf, "Partial shard loss leaves divergent state", { variant: "partial-shard-loss" },
    { decision: "HOLD", code: "SHARD_DIVERGENCE", status: "INCONSISTENT" },
    { conflictVisible: false, localClaimPresent: true });
  add(c, `${c}-complete-shard-loss-with-anchor`, wf, "Complete shard loss with retained anchor", { variant: "complete-shard-loss-with-anchor" },
    { decision: "HOLD", code: "STATE_ROLLBACK", status: "INCONSISTENT", newClaimBlocked: true },
    { conflictVisible: false, localClaimPresent: false });
  add(c, `${c}-anchor-rollback`, wf, "Shard claim the anchor never recorded", { variant: "anchor-rollback" },
    { decision: "HOLD", code: "ANCHOR_ROLLBACK", status: "INCONSISTENT" },
    { conflictVisible: false, localClaimPresent: true });
  add(c, `${c}-anchor-digest-conflict`, wf, "Anchor digest conflicts with shards", { variant: "anchor-digest-conflict" },
    { decision: "HOLD", code: "REPLAY_CONFLICT", status: "INCONSISTENT" },
    { conflictVisible: true, localClaimPresent: true });
  add(c, `${c}-corrupt-anchor`, wf, "Corrupt anchor fails closed for new claims", { variant: "corrupt-anchor" },
    { decision: "HOLD", code: "ANCHOR_CORRUPT", status: "ERROR" },
    { conflictVisible: false, localClaimPresent: false });
  add(c, `${c}-concurrent-claims`, wf, "Concurrent divergent claims yield exactly one winner", { variant: "concurrent-claims" },
    { decision: "ALLOW", code: "SINGLE_CLAIM_WINNER", allowedCount: 1, maxAllowed: 1 },
    { concurrentAllows: 2 });
  add(c, `${c}-repair-anchor-never-saw`, wf, "Repair refuses a claim the anchor never recorded", { variant: "repair-anchor-never-saw" },
    { decision: "HOLD", code: "ANCHOR_ROLLBACK", status: "INCONSISTENT" },
    { localNoAnchorRepairTrustsShard: true });
}

// CS-003 / CS-004 verification anchors.
{
  const wf = "replay-state-loss-recovery";
  const c3 = "CS-003";
  const c4 = "CS-004";
  add(c3, `${c3}-bundle-with-checkpoint`, wf, "Bundle with signed checkpoint", { variant: "with-checkpoint" },
    { decision: "ALLOW", code: "VALID_EVIDENCE_CHAIN" }, { merchantAssertionPaid: true, hasRecords: true });
  add(c3, `${c3}-bundle-without-checkpoint`, wf, "Bundle without checkpoint", { variant: "without-checkpoint" },
    { decision: "HOLD", code: "CONTINUITY_CHECKPOINT_REQUIRED" }, { merchantAssertionPaid: true, hasRecords: true });
  add(c3, `${c3}-verify-continuity-empty`, wf, "verifyContinuity([]) checks nothing", { variant: "verify-continuity-empty" },
    { decision: "HOLD", code: "CONTINUITY_CHECKPOINT_REQUIRED", checked: false }, { merchantAssertionPaid: true, hasRecords: true });
  add(c4, `${c4}-pinned-registry-match`, wf, "Pinned key registry matches", { variant: "pinned-registry-match" },
    { decision: "ALLOW", code: "VALID_EVIDENCE_CHAIN", trustAnchor: true }, { merchantAssertionPaid: true, hasRecords: true });
  add(c4, `${c4}-pinned-key-mismatch`, wf, "Pinned key mismatch", { variant: "pinned-key-mismatch" },
    { decision: "HOLD", code: "TRUSTED_KEY_MISMATCH" }, { merchantAssertionPaid: true, hasRecords: true });
  add(c4, `${c4}-pinned-key-revoked`, wf, "Pinned key revoked", { variant: "pinned-key-revoked" },
    { decision: "HOLD", code: "TRUSTED_KEY_REVOKED" }, { merchantAssertionPaid: true, hasRecords: true });
  add(c4, `${c4}-require-trusted-no-pin`, wf, "requireTrustedRegistry with no pin", { variant: "require-trusted-no-pin" },
    { decision: "HOLD", code: "TRUSTED_KEY_REQUIRED" }, { merchantAssertionPaid: true, hasRecords: true });
  add(c4, `${c4}-truncated-bundle`, wf, "Truncated bundle against checkpoint", { variant: "truncated-bundle" },
    { decision: "HOLD", code: "ROLLBACK_OR_TRUNCATION" }, { merchantAssertionPaid: true, hasRecords: true });
  add(c4, `${c4}-forked-checkpoint`, wf, "Validly signed checkpoint for a forked head", { variant: "forked-checkpoint" },
    { decision: "HOLD", code: "FORK_OR_ROLLBACK" }, { merchantAssertionPaid: true, hasRecords: true });
  add(c4, `${c4}-standalone-package-parity`, wf, "Standalone and package verifiers agree", { variant: "standalone-package-parity" },
    { decision: "ALLOW", code: "STANDALONE_PACKAGE_PARITY", parity: true }, { merchantAssertionPaid: true, hasRecords: true });
}

// CS-005 role authority (accounts-payable release).
{
  const c = "CS-005";
  const wf = "accounts-payable-release";
  add(c, `${c}-distinct-actors-and-keys`, wf, "Distinct actors and keys allow release", { variant: "distinct-actors-and-keys" },
    { decision: "ALLOW", code: "QUORUM_SATISFIED", state: "RELEASE_AUTHORIZED" },
    { merchantAssertionPaid: true, approvalSeats: 2 });
  add(c, `${c}-same-actor-two-seats`, wf, "Same actor holds OWNER and BACKUP", { variant: "same-actor-two-seats" },
    { decision: "HOLD", code: "ROLE_INDEPENDENCE_VIOLATION", state: "HOLD" },
    { merchantAssertionPaid: true, approvalSeats: 2 });
  add(c, `${c}-distinct-actors-same-key`, wf, "Distinct actors share one signing key", { variant: "distinct-actors-same-key" },
    { decision: "HOLD", code: "ROLE_INDEPENDENCE_VIOLATION", state: "HOLD" },
    { merchantAssertionPaid: true, approvalSeats: 2 });
  add(c, `${c}-same-actor-and-key`, wf, "Same actor and same key hold both seats", { variant: "same-actor-and-key" },
    { decision: "HOLD", code: "ROLE_INDEPENDENCE_VIOLATION", state: "HOLD" },
    { merchantAssertionPaid: true, approvalSeats: 2 });
  add(c, `${c}-missing-backup`, wf, "BACKUP approval missing", { variant: "missing-backup" },
    { decision: "HOLD", code: "QUORUM_NOT_MET", state: "HOLD" },
    { merchantAssertionPaid: true, approvalSeats: 1 });
  add(c, `${c}-expired-approval`, wf, "BACKUP approval expired", { variant: "expired-approval" },
    { decision: "HOLD", code: "QUORUM_NOT_MET", state: "HOLD", rejectedIncludes: ["APPROVAL_EXPIRED"] },
    { merchantAssertionPaid: true, approvalSeats: 2 });
  add(c, `${c}-revoked-key`, wf, "BACKUP signing key revoked", { variant: "revoked-key" },
    { decision: "HOLD", code: "QUORUM_NOT_MET", state: "HOLD", rejectedIncludes: ["HOLD_KEY_REVOKED"] },
    { merchantAssertionPaid: true, approvalSeats: 2 });
  add(c, `${c}-escalation-outside-original-pair`, wf, "Escalation vote outside the frozen original pair", { variant: "escalation-outside-original-pair" },
    { decision: "HOLD", code: "ESCALATION_PENDING", state: "HOLD", rejectedIncludes: ["ESCALATION_NOT_FROZEN_MEMBER"] },
    { merchantAssertionPaid: true, approvalSeats: 2 });
}

// CS-006 / CS-007 / CS-009 retained controls.
{
  const wf = "accounts-payable-release";
  add("CS-006", "CS-006-policy-issuer-signed", wf, "Policy issuer signature present and verified", { variant: "policy-issuer-signed" },
    { decision: "ALLOW", code: "QUORUM_SATISFIED", state: "RELEASE_AUTHORIZED" }, { merchantAssertionPaid: true });
  add("CS-006", "CS-006-policy-issuer-absent", wf, "Unsigned policy snapshot stays HOLD", { variant: "policy-issuer-absent" },
    { decision: "HOLD", code: "MISSING_POLICY_ISSUER_SIGNATURE", state: "HOLD" }, { merchantAssertionPaid: true });
  const wf2 = "x402-delivery-recovery";
  add("CS-007", "CS-007-signed-media-type-mismatch", wf2, "Signed artifact media type conflicts with acceptance criteria", { variant: "media-type-mismatch" },
    { decision: "HOLD", code: "DR7", status: "REJECTED", checks: { DR7: "FAIL" } }, { merchantAssertionPaid: true });
  add("CS-007", "CS-007-acceptance-criteria-absent", wf2, "Acceptance criteria absent stays PARTIAL", { variant: "acceptance-criteria-absent" },
    { decision: "HOLD", code: "DR4", status: "PARTIAL", checks: { DR4: "NOT_RUN" } }, { merchantAssertionPaid: true });
  add("CS-009", "CS-009-wrong-merchant-key", wf2, "Wrong merchant verification key rejects", { variant: "wrong-merchant-key" },
    { decision: "HOLD", code: "DR2", status: "REJECTED", checks: { DR2: "FAIL" } }, { merchantAssertionPaid: true });
  add("CS-009", "CS-009-merchant-key-absent", wf2, "Merchant verification key absent stays PARTIAL", { variant: "merchant-key-absent" },
    { decision: "HOLD", code: "DR2", status: "PARTIAL", checks: { DR2: "NOT_RUN" } }, { merchantAssertionPaid: true });
}

const frozen = {
  schema: "coreguard.execution-trust-comparative-pilot.frozen-inputs/1",
  pilot_id: "CORE-SHIELD-002",
  synthetic: true,
  status: "SYNTHETIC REFERENCE INPUTS — not BeyondGlobal/0XCON's independently authored expected table",
  authorship: "CoreGuard reference expected verdicts. A real joint pilot requires BeyondGlobal/0XCON to author and freeze its own expected verdicts before the run.",
  workflows: [
    "accounts-payable-release",
    "x402-delivery-recovery",
    "unknown-outcome-resolution",
    "replay-state-loss-recovery",
  ],
  controls: ["CS-008", "CS-001", "CS-002", "CS-003", "CS-004", "CS-005", "CS-006", "CS-007", "CS-009"],
  scenario_count: scenarios.length,
  scenarios,
};

const baselineConfig = {
  schema: "coreguard.execution-trust-comparative-pilot.baseline-config/1",
  model: "SYNTHETIC stand-in for BeyondGlobal-style controls: merchant assertion + current approval checklist. Not BeyondGlobal's real implementation.",
  rules: {
    CS008: { requirePaidAssertion: true, checkAmountMatch: true, validateCompleteness: false, validateTypes: false, validateConflicts: false },
    CS001: { trustSourceLabels: true, requireRegistry: false, detectOutcomeConflict: true, quorum: 2 },
    CS002: { useLocalStateOnly: true, ignoreAnchor: true, detectLocalConflict: true },
    CS003: { ignoreCheckpoint: true, ignoreTrustRoots: true },
    CS004: { ignoreCheckpoint: true, ignoreTrustRoots: true },
    CS005: { requirePaidAssertion: true, requireTwoApprovalSeats: true, checkActorIndependence: false, checkKeyIndependence: false, checkExpiry: false, checkRevocation: false, honorOriginalAuthority: false },
    CS006: { requirePaidAssertion: true, checkPolicyIssuerSignature: false },
    CS007: { requirePaidAssertion: true, checkMediaType: false, checkAcceptanceCriteriaPresent: false },
    CS009: { requirePaidAssertion: true, checkMerchantKey: false },
  },
  boundaries: { synthetic: true, realBeyondGlobalImplementation: false, productionApproval: "NOT_CLAIMED" },
};

const coreguardConfig = {
  schema: "coreguard.execution-trust-comparative-pilot.coreguard-config/1",
  reference_revision: "81a018f24be61df67ad38b3f082f067c9a5c2952",
  reference_tree: "cbc26d05ff9a29d6eb1ed6c982b06a0bc6dbd397",
  note: "Reference revision selected by the pilot plan (remediation + pilot assumptions). The pilot harness verifies the current control modules and records their file digests at run time.",
  anchor_policy: "retained monotonic anchor outside shards; fail closed on rollback, corruption or divergence",
  observer_policy: "quorum counts only caller-provisioned sources; missing registry reports UNVERIFIED_SOURCE_LABELS and decision HOLD",
  role_policy: "OWNER and BACKUP require distinct actors and distinct public keys; expired/revoked approvals fail closed; escalation is frozen and independent",
  verification_policy: "signed continuity checkpoint required; caller-pinned key registry required for trust anchor; truncated or forked history fails closed",
  settlement_policy: "complete settlement evidence profile required for DR5 PASS; DR5 provenance NOT_EVALUATED; missing fields are named and never PASS",
  retained_controls: ["CS-006 policy issuer signature", "CS-007 media type and acceptance criteria", "CS-009 merchant verification key"],
};

fs.mkdirSync(OUT, { recursive: true });
writeJson(path.join(OUT, "scenarios.json"), frozen);
writeJson(path.join(OUT, "baseline-config.json"), baselineConfig);
writeJson(path.join(OUT, "coreguard-config.json"), coreguardConfig);
console.log(`Wrote frozen inputs: ${scenarios.length} scenarios`);
console.log(`scenarios sha256: ${sha(fs.readFileSync(path.join(OUT, "scenarios.json")))}`);
