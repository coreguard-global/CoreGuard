/**
 * Offline assurance baseline for VAR/1 and nachweis/v1 records.
 *
 * The question this answers is narrower than "is this record true": what can a
 * third party with no account, no network and no access to either party's
 * systems establish from the bytes in front of it, and what can it not?
 *
 * Every fact listed under `established_offline` is recomputed here by the
 * repo's own modules (pilot-kit receipt checks, CG-KEYS/1 trust, the
 * CG-PROFILE-NACHWEIS/2 resolver) from committed fixtures. Every entry under
 * `not_established` names a question those checks do not answer and says what
 * external corroboration would be needed. Nothing in this file contacts the
 * network, reads a wall clock or claims to be a Metrecept report.
 *
 * The clock probe is the load-bearing one. A VAR/1 receipt dated 2027-01-01 and
 * signed by the pinned key verifies at a supplied verifier clock of
 * 2026-06-01, because the signed `issued_at` is the signer's own claim and the
 * offline check has no independent notion of "now". That is a property of
 * offline verification, not a bug in the receipt. An append-only clock or
 * witness is what turns "signed" into "existed before time T".
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalize } from "../../packages/canonical/index.js";
import { seededKey, sha256Hex, lineTotal } from "../var1-pilot-kit/lib.mjs";
import { buildReceipt, inspectReceipt } from "../var1-pilot-kit/receipt.mjs";
import { createKeyring, pinKey } from "../../packages/agent-commerce/trust.mjs";
import { resolveNachweisExport } from "../../packages/agent-commerce/profiles/nachweis-v1.mjs";

export const ASSURANCE_VERSION = "VAR1-OFFLINE-ASSURANCE/1";
export const SUPPLIED_NOW = "2026-06-01T00:00:00Z";
export const SYNTHETIC_SEED = "1111111111111111111111111111111111111111111111111111111111111111";
export const VAR1_KEY_ID = "503d8ee46d581c649966569ae095e27041de83322e8e0480e5539e00d2d5d874";
export const VAR1_RECEIPT_ID = "urn:sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00";
export const NACHWEIS_RECEIPT_ID = "3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures");
const NACHWEIS_FIXTURE = path.join(HERE, "..", "..", "test", "fixtures", "nachweis", "demo-allow-reduced.json");

export const BOUNDARY =
  "Offline checks establish mechanical and cryptographic consistency between the supplied bytes, a pinned key and the verifier's own copy of the intent. " +
  "They do not establish who the key holder is, that a policy was effective, that the record existed before any particular time, that an approval was spent only once across all systems, or that goods, services or funds moved. " +
  "No network, no wall clock, no account, no key server.";

export const NACHWEIS_SOURCE = Object.freeze({
  repo: "prokura-network/prokura-verify",
  commit: "eecab7b86ed5f1b66ed40837866602cc8537ed29",
  file: "fixtures/nachweis-demo-allow.json",
  license: "Apache-2.0",
  local: "test/fixtures/nachweis/demo-allow-reduced.json",
  note:
    "Apache-2.0 fixture from Prokura's public demo (Mollie test mode), reduced to the fields covered by the record hash. " +
    "Values are unchanged. Signature, credential and proof material are not in the reduced copy and are not checked here.",
});

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function pinnedKeyring(receipt, options = {}) {
  const publicKeyPem = receipt?.attestation?.issuer?.publicKeyPem;
  if (typeof publicKeyPem !== "string") throw new Error("receipt has no issuer public key");
  const keyring = pinKey(createKeyring({ id: "var1-offline-assurance" }), {
    publicKeyPem,
    issuer: "synthetic var1-pilot-kit key (seed 1111...1111)",
    notBefore: options.notBefore ?? null,
    notAfter: options.notAfter ?? null,
  });
  return keyring;
}

function failedChecks(result) {
  return (result.checks ?? []).filter((c) => !c.ok).map((c) => c.name);
}

function probe(name, question, expected, actual, ok, note) {
  return { name, question, expected, actual, ok: ok === true, ...(note ? { note } : {}) };
}

/** VAR/1: verify the committed receipt and run the probes that bound the claim. */
export function buildVar1Report() {
  const receiptBytes = fs.readFileSync(path.join(FIXTURES, "var1-receipt.json"), "utf8");
  const intent = readJson(path.join(FIXTURES, "var1-intent.json"));
  const receipt = JSON.parse(receiptBytes);
  const body = receipt.body;
  const keyring = pinnedKeyring(receipt);

  const recomputedId = "urn:sha256:" + sha256Hex(Buffer.from(receiptBytes, "utf8"));
  const baseline = inspectReceipt({ bytes: receiptBytes, expectedIntent: intent, keyring });
  const keys = seededKey(SYNTHETIC_SEED);
  const merchant = body.merchant;
  const approvalNonce = body.approval.approval_nonce;
  const executed = body.execution;

  const probes = [];
  probes.push(
    probe(
      "baseline_receipt",
      "Does the committed receipt verify offline against the pinned key and the verifier's own intent?",
      "VERIFIED",
      baseline.outcome,
      baseline.outcome === "VERIFIED" &&
        baseline.drift.length === 0 &&
        recomputedId === VAR1_RECEIPT_ID &&
        keyring.pinned[0].keyId === VAR1_KEY_ID,
      "checks=" + (baseline.checks ?? []).length + ", key_status=" + baseline.keyStatus,
    ),
  );

  const future = buildReceipt({
    merchant,
    approved: intent,
    approvalNonce,
    executed,
    at: "2027-01-01T00:00:00Z",
    privateKeyPem: keys.privateKeyPem,
  });
  const futureResult = inspectReceipt({ bytes: future.bytes, expectedIntent: intent, keyring });
  probes.push(
    probe(
      "future_dated_receipt",
      "Does a receipt signed by the same pinned key for 2027-01-01 verify when the verifier's supplied clock is 2026-06-01?",
      "VERIFIED (the offline check consults no clock; issued_at is the signer's claim)",
      futureResult.outcome,
      futureResult.outcome === "VERIFIED",
      "This is the clock gap named as CLOCK_ANCHOR_MISSING, shown as a result rather than an assertion.",
    ),
  );

  const tampered = JSON.parse(receiptBytes);
  tampered.body.execution.total_minor = 13900;
  const tamperedResult = inspectReceipt({ bytes: canonicalize(tampered), expectedIntent: intent, keyring });
  probes.push(
    probe(
      "unsigned_tamper_total",
      "Does changing the executed total on the supplied bytes fail?",
      "VERIFICATION_FAILED with the body-binding check failing",
      tamperedResult.outcome + " [" + failedChecks(tamperedResult).join("; ") + "]",
      tamperedResult.outcome === "VERIFICATION_FAILED" &&
        failedChecks(tamperedResult).includes("the attestation's subject is the receipt body"),
      null,
    ),
  );

  const driftedExecution = structuredClone(executed);
  driftedExecution.total_minor = 13900;
  const drifted = buildReceipt({
    merchant,
    approved: intent,
    approvalNonce,
    executed: driftedExecution,
    at: SUPPLIED_NOW,
    privateKeyPem: keys.privateKeyPem,
  });
  const driftedResult = inspectReceipt({ bytes: drifted.bytes, expectedIntent: intent, keyring });
  probes.push(
    probe(
      "resigned_drift_total",
      "Does a valid signature over a surcharged execution pass?",
      "VERIFICATION_FAILED with drift naming total_minor",
      driftedResult.outcome + " drift=[" + driftedResult.drift.map((d) => d.field).join(",") + "]",
      driftedResult.outcome === "VERIFICATION_FAILED" &&
        driftedResult.drift.some((d) => d.field === "total_minor"),
      "A correct signature is not a correct execution.",
    ),
  );

  const unpinned = inspectReceipt({ bytes: receiptBytes, expectedIntent: intent, keyring: createKeyring({ id: "empty" }) });
  probes.push(
    probe(
      "unpinned_issuer",
      "What is a valid receipt from a key the verifier has not pinned?",
      "NOT_CHECKED (key_status=unknown)",
      unpinned.outcome + " (key_status=" + unpinned.keyStatus + ")",
      unpinned.outcome === "NOT_CHECKED" && unpinned.keyStatus === "unknown",
      "No pin, no opinion: unknown is not forged.",
    ),
  );

  const earlyKeyring = pinnedKeyring(receipt, { notBefore: "2026-06-02T00:00:00Z" });
  const earlyResult = inspectReceipt({ bytes: receiptBytes, expectedIntent: intent, keyring: earlyKeyring });
  probes.push(
    probe(
      "pin_outside_validity",
      "What does a pin whose validity starts after the signed issued_at say?",
      "VERIFICATION_FAILED (key_status=not-yet-valid)",
      earlyResult.outcome + " (key_status=" + earlyResult.keyStatus + ")",
      earlyResult.outcome === "VERIFICATION_FAILED" && earlyResult.keyStatus === "not-yet-valid",
      "Key status is evaluated at the signed issued_at, so the keyring snapshot is part of the answer.",
    ),
  );

  const otherIntent = structuredClone(intent);
  otherIntent.total_minor = 12000;
  const otherResult = inspectReceipt({ bytes: receiptBytes, expectedIntent: otherIntent, keyring });
  probes.push(
    probe(
      "wrong_expected_intent",
      "Does a valid receipt still verify when the verifier holds a different intent?",
      "VERIFICATION_FAILED",
      otherResult.outcome + " [" + failedChecks(otherResult).join("; ") + "]",
      otherResult.outcome === "VERIFICATION_FAILED" &&
        failedChecks(otherResult).includes("the receipt names the intent the verifier holds"),
      null,
    ),
  );

  const established = [
    {
      fact: "The receipt body has canonical bytes and its digest recomputes.",
      evidence: "body_digest=" + receipt.attestation.subject.digest,
    },
    {
      fact: "The Ed25519 attestation signature verifies over canonical JSON and binds the body digest.",
      evidence: "subject=" + receipt.attestation.subject.kind + " " + receipt.attestation.subject.digest,
    },
    {
      fact: "The issuer key id is pinned by the verifier and trusted at the signed issuedAt.",
      evidence: "key_id=" + receipt.attestation.issuer.keyId + ", key_status=" + baseline.keyStatus,
    },
    {
      fact: "The approval intent digest recomputes, and the receipt names the exact intent the verifier holds.",
      evidence: "intent_digest=" + body.approval.intent_digest,
    },
    {
      fact: "Executed fields equal the approved fields, and the executed total equals the sum of its lines.",
      evidence: "drift=[], total_minor=" + executed.total_minor + ", line_sum=" + lineTotal(executed.items),
    },
    {
      fact: "The content-addressed id equals SHA-256 over the canonical envelope bytes.",
      evidence: "receipt_id=" + recomputedId,
    },
  ];

  const gaps = [
    {
      code: "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
      gap: "A pinned key identifies a key, not a legal entity, a person or an authority.",
      why: "The key id and the self-published public key are inside the record; the pin came from the verifier, and the identity behind it is outside the bytes.",
      needs: "External corroboration of key ownership (contract, registry, DNS, signed key directory) and a defined authority scope.",
    },
    {
      code: "CLOCK_ANCHOR_MISSING",
      gap: "The offline check does not prove when the record existed, or that its signed issued_at is true.",
      why: "The supplied verifier clock is not consulted by the check, and issued_at is chosen and signed by the issuer. The future_dated_receipt probe verifies while dated 2027-01-01 at a supplied clock of 2026-06-01.",
      needs: "An append-only clock or witness that commits to the record digest at a time the issuer does not control, plus a verifier policy for accepting only anchored records.",
    },
    {
      code: "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
      gap: "Key validity and revocation are only as fresh as the keyring snapshot the verifier supplied.",
      why: "The pin_outside_validity probe changes the verdict by changing the keyring window; a key revoked after the snapshot looks trusted until a newer revocation statement is supplied.",
      needs: "A trusted, time-anchored key-status feed or revocation log, and a rule for how fresh the snapshot must be.",
    },
    {
      code: "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
      gap: "The record does not prove that any policy, control or limit was effective at execution time.",
      why: "A receipt records what the merchant signed; it is not a policy decision log and contains no enforcement evidence.",
      needs: "A separate policy-decision record from the enforcing system, or a control test, corroborated independently.",
    },
    {
      code: "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
      gap: "The receipt alone does not prove the approval was not consumed elsewhere.",
      why: "Single use is only as global as the logs a verifier can see; the pilot kit shows logs and conflicts, not a public ledger.",
      needs: "A shared consumption log or witness that the verifier trusts, or an on-chain marker, or an explicit statement that single use is observed locally only.",
    },
    {
      code: "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
      gap: "Nothing here proves that goods or services were delivered or that funds moved on a payment rail.",
      why: "The signature covers the receipt body; delivery and settlement happen in other systems.",
      needs: "Rail settlement evidence and a delivery-conformity check (for example, the DDE/1 gate) from their respective systems.",
    },
  ];

  return {
    profile: "VAR/1",
    subject: {
      receipt_id: recomputedId,
      fixture_receipt_id: VAR1_RECEIPT_ID,
      body_digest: receipt.attestation.subject.digest,
      intent_digest: body.approval.intent_digest,
      issuer_key_id: receipt.attestation.issuer.keyId,
      pinned_key_id: keyring.pinned[0].keyId,
      supplied_now: SUPPLIED_NOW,
    },
    offline_result: baseline.outcome,
    offline_consistency: baseline.outcome,
    verified_existence: "NOT_ESTABLISHED_OFFLINE",
    meaning:
      "Offline consistency only: the supplied receipt, pinned key and verifier intent agree. VERIFIED does not prove the record existed at issued_at or before any supplied clock; issued_at is the signer's own claim.",
    established_offline: established,
    not_established_offline: gaps,
    probes,
  };
}

function editRecord(exportDoc, kind, id, patch) {
  const copy = structuredClone(exportDoc);
  const record = copy.records.find((r) => r.kind === kind && (!id || r.id === id));
  if (!record) throw new Error("fixture has no " + kind + " record");
  Object.assign(record, patch);
  return copy;
}

function probeCodes(expected, result) {
  const actual = { ok: result.ok, codes: result.codes };
  const want = { ok: expected.ok, codes: expected.codes };
  return { actual: actual, ok: JSON.stringify(actual) === JSON.stringify(want) };
}

/** nachweis/v1: resolve the public Prokura demo export and probe its boundary. */
export function buildNachweisReport() {
  const exportDoc = readJson(NACHWEIS_FIXTURE);
  const baseline = resolveNachweisExport(exportDoc, NACHWEIS_RECEIPT_ID);
  const decisionId = baseline.decision?.id;
  const recordId = baseline.record?.id;

  const probes = [];
  const add = (name, question, expected, result, note) => {
    const cmp = probeCodes(expected, result);
    probes.push(
      probe(
        name,
        question,
        "ok=" + expected.ok + " codes=[" + expected.codes.join(", ") + "]",
        "ok=" + result.ok + " codes=[" + result.codes.join(", ") + "]",
        cmp.ok,
        note ?? null,
      ),
    );
  };

  add(
    "baseline_resolution",
    "Does the committed export resolve the receipt_id and recompute every record reached?",
    { ok: true, codes: [] },
    baseline,
    "decision=" + baseline.decision?.decision + " reasons=[" + (baseline.decision?.reasons ?? []).join(",") + "] intent=" + baseline.intent,
  );
  add(
    "edited_amount",
    "Does an execution amount changed from the approved intent fail?",
    { ok: false, codes: ["HASH_MISMATCH", "AMOUNT_DRIFT"] },
    resolveNachweisExport(editRecord(exportDoc, "execution", recordId, { amount: "120.00" }), NACHWEIS_RECEIPT_ID),
    null,
  );
  add(
    "swapped_payee",
    "Does a payee value swapped on the execution fail?",
    { ok: false, codes: ["HASH_MISMATCH", "PAYEE_DRIFT"] },
    resolveNachweisExport(
      editRecord(exportDoc, "execution", recordId, {
        payee: { type: "domain", value: "attacker.example", name: "Attacker" },
      }),
      NACHWEIS_RECEIPT_ID,
    ),
    null,
  );
  add(
    "tampered_decision",
    "Does rewriting the decision record reached through refId fail even though the execution hash still matches its id?",
    { ok: false, codes: ["REF_HASH_MISMATCH"] },
    resolveNachweisExport(
      editRecord(exportDoc, "pay", decisionId, { decision: "deny", reasons: ["OVER_LIMIT"] }),
      NACHWEIS_RECEIPT_ID,
    ),
    "A resolver that trusted the record landed on through refId would return ok=true here.",
  );
  add(
    "unknown_receipt_id",
    "Does an id that names no record fail closed?",
    { ok: false, codes: ["RECORD_NOT_FOUND"] },
    resolveNachweisExport(exportDoc, "0".repeat(64)),
    null,
  );

  const established = [
    {
      fact: "The id names an execution record and the record hash recomputes to receipt_id under the nachweis/v1 record-hash rule.",
      evidence: "receipt_id=" + NACHWEIS_RECEIPT_ID + ", record=" + recordId,
    },
    {
      fact: "Every record reached through refId is recomputed; the decision record hash recomputes.",
      evidence: "reached=" + (baseline.reached ?? []).map((r) => r.kind + ":" + r.hash).join(", "),
    },
    {
      fact: "intentHash is derived from decision.intent on the records that carry an intent, not compared as two stored strings.",
      evidence: "intent=" + baseline.intent + ", intent_hash=" + (exportDoc.records.find((r) => r.id === decisionId)?.intentHash ?? "n/a"),
    },
    {
      fact: "The optional drift layer finds no amount, currency, rail or payee drift between execution and approved intent.",
      evidence: "drift=[" + (baseline.drift ?? []).join(",") + "]",
    },
    {
      fact: "The recomputed decision record reads allow with reason OK.",
      evidence: "decision=" + baseline.decision?.decision + ", reasons=[" + (baseline.decision?.reasons ?? []).join(",") + "]",
    },
  ];

  const gaps = [
    {
      code: "SIGNATURE_NOT_CHECKED_BY_RESOLVER",
      gap: "This resolver recomputes hashes; it does not verify the Ed25519 server signature or the mandate credential.",
      why: "Recomputation catches an edited record, not one rewritten with a fresh hash by someone who can sign or alter the export.",
      needs: "A signature verifier with a pinned server key (Prokura's or an independent one), plus credential proof verification.",
    },
    {
      code: "REVOCATION_STATUS_NOT_CHECKED",
      gap: "The credential's revocation status is not consulted.",
      why: "credentialStatus points at a remote status list; an offline check of this export does not fetch or validate it.",
      needs: "A fetched and verified status-list snapshot, with freshness anchored or stated.",
    },
    {
      code: "LOOKUP_ORIGIN_NOT_ESTABLISHED",
      gap: "The holder supplies the export; offline verification cannot confirm the issuer still serves this record or that the export is complete.",
      why: "There is no public lookup by hash in this path, and completeness is relative to the set the issuer publishes.",
      needs: "An issuer-served, signed or anchored export, or a lookup response with a stated freshness bound.",
    },
    {
      code: "CLOCK_ANCHOR_MISSING",
      gap: "createdAt and exportedAt are issuer-asserted strings; nothing offline proves the records existed at those times.",
      why: "The export contains no Merkle/OTS or witness proof in the reduced copy, and the resolver consults no clock.",
      needs: "An append-only clock or witness over the export or its records, with inclusion checked by the verifier.",
    },
    {
      code: "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
      gap: "The export names DIDs, a mandate and a principal, but not who is accountable for the signing key.",
      why: "A DID or key identifies a key; authority and legal responsibility need corroboration outside the record.",
      needs: "A pinned key directory or mandate credential tied to an accountable legal entity.",
    },
    {
      code: "POLICY_AND_DELIVERY_NOT_ESTABLISHED",
      gap: "The decision field records what the gate answered; it does not prove policy effectiveness, delivery, or rail settlement.",
      why: "gateState and rail fields are assertions inside the issuer's export; delivery and money movement happen elsewhere.",
      needs: "Separate policy/control evidence, delivery conformity evidence and rail settlement records.",
    },
  ];

  return {
    profile: "nachweis/v1",
    source: NACHWEIS_SOURCE,
    subject: {
      receipt_id: NACHWEIS_RECEIPT_ID,
      record_id: recordId,
      record_kind: baseline.record?.kind ?? null,
      record_hash: baseline.record?.hash ?? null,
      decision_id: decisionId,
      decision_kind: baseline.decision?.kind ?? null,
      decision: baseline.decision?.decision ?? null,
      reasons: baseline.decision?.reasons ?? [],
      intent: baseline.intent ?? null,
      drift: baseline.drift ?? [],
    },
    offline_result: baseline.ok ? "ok" : "failed",
    offline_consistency: baseline.ok ? "ok" : "failed",
    verified_existence: "NOT_ESTABLISHED_OFFLINE",
    meaning:
      "Offline consistency only: the reachable records recompute and match the verifier's supplied export. No independent existence time is proven; createdAt and exportedAt are issuer assertions.",
    established_offline: established,
    not_established_offline: gaps,
    probes,
  };
}

/** Full report: both profiles, their probes and the named gaps, with no wall clock. */
export function buildBaselineReport() {
  const var1 = buildVar1Report();
  const nachweis = buildNachweisReport();
  const allProbes = [...var1.probes, ...nachweis.probes];
  return {
    tool: "CoreGuard offline assurance baseline",
    version: ASSURANCE_VERSION,
    supplied_now: SUPPLIED_NOW,
    boundary: BOUNDARY,
    verification_scope: {
      offline_consistency:
        "What the supplied bytes, the pinned key and the verifier's own intent establish mechanically without a network or wall clock.",
      verified_existence: "NOT_ESTABLISHED_OFFLINE",
      headline_risks: [
        {
          code: "OFFLINE_VERIFIED_IS_NOT_TIME_PROOF",
          statement:
            "A VERIFIED result is offline consistency, not verified existence. A receipt dated 2027-01-01 returns VERIFIED at a supplied clock of 2026-06-01 because issued_at is the signer's own claim and an offline check has no independent now.",
          evidence: "future_dated_receipt probe and CLOCK_ANCHOR_MISSING gap",
        },
        {
          code: "PIN_VALIDITY_EVALUATED_AT_SIGNED_ISSUED_AT",
          statement:
            "Issuer key validity is judged against the signed issued_at, not an independent current time. That is correct offline semantics and a headline risk: a changed keyring window changes the verdict, and revocation is only as fresh as the supplied snapshot.",
          evidence: "pin_outside_validity probe and KEY_STATUS_FRESHNESS_NOT_ESTABLISHED gap",
        },
      ],
    },
    what_this_is_not:
      "Not a Metrecept report, not an NDA-scoped assurance engagement, not a certification, not a legal opinion, and not evidence of delivery, settlement or authority.",
    source_pins: {
      var1_fixture: "examples/var1-offline-assurance/fixtures/var1-receipt.json (synthetic var1-pilot-kit key, seed 1111...1111, clock " + SUPPLIED_NOW + ")",
      nachweis_fixture: NACHWEIS_SOURCE,
    },
    records: {
      var1: var1,
      nachweis_v1: nachweis,
    },
    summary: {
      profiles: 2,
      probes_total: allProbes.length,
      probes_as_expected: allProbes.filter((p) => p.ok).length,
      established_offline_facts: var1.established_offline.length + nachweis.established_offline.length,
      named_gaps: var1.not_established_offline.length + nachweis.not_established_offline.length,
    },
  };
}

export function serializeReport(report) {
  return JSON.stringify(report, null, 2) + "\n";
}
