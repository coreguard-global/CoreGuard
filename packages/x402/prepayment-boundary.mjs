/**
 * prepayment-boundary.mjs -- CG-X402-PREPAY-BOUNDARY/1.
 *
 * Offline profile for the architectural boundary raised in x402 #4253
 * (igor-vii, comment 8187077072; Selliksss's reply 8187488344):
 *
 *   1. a payment protocol may allow optional pre-payment verification without
 *      standardising one provider or making one trust architecture the default;
 *   2. a pre-payment receipt can attest conditions checked before payment; it
 *      cannot establish payment settlement or later fulfilment;
 *   3. a buyer's own policy, including an RFC 7638 issuer-key thumbprint
 *      allowlist (`acceptedKeys`), decides which issuer keys count; when no
 *      allowlist is configured the policy is not applied, not silently trusted;
 *   4. an agent's self-report is not payment evidence. If it disagrees with a
 *      payment-layer observation, the disagreement is printed and neither a
 *      failed report nor a success report changes settlement or fulfilment.
 *
 * Fixture-local field names are used. This module does not define or restate
 * the BOUND wire schema and does not name a provider.
 *
 * Boundary (standing):
 *   - offline and synthetic: no network, no wallet, no chain read, no payment;
 *   - signature verification proves a key signed the receipt bytes, not that
 *     the issuer is honest, independent, or right;
 *   - no key validity window, rotation, revocation, mandate credential or gate;
 *   - fulfilment is never established by a receipt, a payment observation or
 *     an agent report; this profile never verifies fulfilment;
 *   - VERIFIED != SAFE; PASS != SAFE.
 */
import { createHash, createPublicKey, sign, verify } from "node:crypto";

import { jcs } from "./delivery-recovery.mjs";

export const PB_SPEC = "CG-X402-PREPAY-BOUNDARY/1";
export const PB_PROFILE = "x402-prepayment-boundary";
export const PB_SIGN_DOMAIN = "CG-X402-PREPAY-BOUNDARY/1:RECEIPT";
export const PB_BOUNDARY =
  "Offline optional pre-payment receipt boundary only: no network, no wallet, no chain check, no payment, no provider call and no fulfilment verification. " +
  "A receipt can attest conditions checked before payment; it cannot establish settlement or later fulfilment. " +
  "VERIFIED != SAFE; PASS != SAFE.";

export const PB_PREPAYMENT_VERDICTS = Object.freeze([
  "NOT_REQUIRED",
  "NOT_APPLIED",
  "VERIFIED",
  "REJECTED",
]);

export const PB_PREPAYMENT_STATUSES = Object.freeze([
  "BUYER_POLICY_INTERNAL_NO_RECEIPT_REQUIRED",
  "POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS",
  "PRECHECK_CONDITIONS_VERIFIED",
  "PRECHECK_REJECTED_POLICY_INVALID",
  "PRECHECK_REJECTED_RECEIPT_MISSING",
  "PRECHECK_REJECTED_RECEIPT_INVALID",
  "PRECHECK_REJECTED_RECEIPT_SIGNATURE_INVALID",
  "PRECHECK_REJECTED_SCOPE_VIOLATION",
  "PRECHECK_REJECTED_KEY_NOT_ACCEPTED",
]);

const THUMBPRINT_RE = /^[A-Za-z0-9_-]{43}$/;
const NON_EMPTY_RE = /^\S(?:[\s\S]*\S)?$/;
const RECEIPT_DECISION = "conditions_verified_before_payment";
const RECEIPT_SCOPE = "before_payment_conditions_only";
const FULFILMENT_CLAIM_STRINGS = Object.freeze([
  "fulfilment_established",
  "fulfillment_established",
  "fulfilled",
  "delivered",
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0 && NON_EMPTY_RE.test(value);
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

/**
 * RFC 7638 SHA-256 JWK thumbprint, base64url without padding, for an Ed25519
 * public key. Only the required JWK members are included in lexicographic order.
 */
export function rfc7638Thumbprint(jwk) {
  if (!isObject(jwk) || jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !isNonEmptyString(jwk.x)) {
    throw new TypeError("rfc7638Thumbprint requires an Ed25519 OKP JWK with x");
  }
  const canonical = JSON.stringify({ crv: "Ed25519", kty: "OKP", x: jwk.x });
  return createHash("sha256").update(canonical, "utf8").digest("base64url");
}

/** Verify an Ed25519 receipt signature over the domain-separated JCS body. */
export function verifyPrepaymentReceiptSignature(receipt) {
  if (!isObject(receipt) || !isNonEmptyString(receipt.signature)) {
    return { result: "NOT_RUN", detail: "receipt is unsigned", keyThumbprint: null };
  }
  const key = receipt.issuer?.key;
  let keyThumbprint = null;
  try {
    keyThumbprint = rfc7638Thumbprint(key);
  } catch {
    return { result: "FAIL", detail: "issuer.key is not an Ed25519 OKP JWK", keyThumbprint: null };
  }
  try {
    const publicKey = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: key.x },
      format: "jwk",
    });
    const { signature, ...body } = receipt;
    const payload = Buffer.from(`${PB_SIGN_DOMAIN}\n${jcs(body)}`, "utf8");
    const signatureBytes = Buffer.from(signature, "base64");
    if (signatureBytes.toString("base64") !== signature) {
      return { result: "FAIL", detail: "receipt signature is not canonical base64", keyThumbprint };
    }
    const ok = verify(null, payload, publicKey, signatureBytes);
    return ok
      ? { result: "VALID", detail: "Ed25519 receipt signature matches the signed body", keyThumbprint }
      : { result: "FAIL", detail: "Ed25519 receipt signature does not match the signed body", keyThumbprint };
  } catch (error) {
    return { result: "FAIL", detail: `receipt signature verification failed: ${error.message}`, keyThumbprint };
  }
}

/** Sign a synthetic receipt body for fixtures. The signature is over JCS bytes. */
export function signPrepaymentReceipt({ receipt, privateKey } = {}) {
  if (!isObject(receipt)) throw new TypeError("signPrepaymentReceipt: receipt is required");
  if (receipt.signature !== undefined) throw new TypeError("signPrepaymentReceipt: receipt is already signed");
  const payload = Buffer.from(`${PB_SIGN_DOMAIN}\n${jcs(receipt)}`, "utf8");
  return Object.freeze({ ...receipt, signature: sign(null, payload, privateKey).toString("base64") });
}

function receiptStructureOk(receipt) {
  if (!isObject(receipt)) return false;
  if (receipt.spec !== PB_SPEC || !isNonEmptyString(receipt.receiptId)) return false;
  if (!isObject(receipt.issuer) || !isNonEmptyString(receipt.issuer.name) || !isObject(receipt.issuer.key)) return false;
  if (receipt.decision !== RECEIPT_DECISION || receipt.scope !== RECEIPT_SCOPE) return false;
  if (!isObject(receipt.subject)) return false;
  if (!Array.isArray(receipt.conditions) || receipt.conditions.length === 0) return false;
  return receipt.conditions.every((c) => isObject(c) && isNonEmptyString(c.id) && c.verified === true);
}

function receiptFulfilmentClaims(receipt) {
  if (!isObject(receipt)) return [];
  const hits = [];
  if (receipt.establishes_fulfilment === true || receipt.establishesFulfilment === true) {
    hits.push("establishes_fulfilment");
  }
  if (receipt.fulfilment_established === true || receipt.fulfilmentEstablished === true) {
    hits.push("fulfilment_established");
  }
  if (Array.isArray(receipt.claims)) {
    for (const claim of receipt.claims) {
      if (typeof claim === "string" && FULFILMENT_CLAIM_STRINGS.some((word) => claim === word || claim.endsWith(`_${word}`))) {
        hits.push(`claims:${claim}`);
      }
    }
  }
  return uniqueSorted(hits);
}

function paymentStatus(value) {
  if (typeof value !== "string") return "UNKNOWN";
  switch (value) {
    case "settled": return "SETTLED";
    case "failed": return "FAILED";
    case "pending": return "PENDING";
    case "unknown": return "UNKNOWN";
    default: return "UNKNOWN";
  }
}

function reportAgrees(claim, settlementStatus) {
  if (claim === "success") return settlementStatus === "SETTLED";
  if (claim === "failed") return settlementStatus === "FAILED";
  if (claim === "unknown") return settlementStatus === "UNKNOWN" || settlementStatus === "PENDING";
  return false;
}

/**
 * Evaluate one fixture case. The pre-payment receipt, payment observation,
 * agent report and fulfilment evidence are separate inputs. No layer fills a
 * missing field in another layer, and no layer establishes fulfilment.
 */
export function evaluatePrepaymentBoundary(input = {}) {
  const caseId = input?.caseId ?? null;
  const codes = [];
  const addCode = (code) => codes.push(code);

  const capabilityIn = isObject(input?.capability) ? input.capability : {};
  const capability = {
    name: isNonEmptyString(capabilityIn.name) ? capabilityIn.name : "pre_payment_verification",
    advertised: capabilityIn.advertised === true,
    required: capabilityIn.required === true,
    optional: capabilityIn.required === false,
  };

  const policyIn = isObject(input?.buyerPolicy) ? input.buyerPolicy : {};
  const mode = policyIn.mode;
  const validMode = mode === "external_receipt" || mode === "internal_policy";
  if (!validMode) addCode("BUYER_POLICY_MODE_INVALID");
  const rawAccepted = Array.isArray(policyIn.acceptedKeys) ? policyIn.acceptedKeys : [];
  const acceptedKeys = rawAccepted.filter((t) => typeof t === "string" && THUMBPRINT_RE.test(t));
  if (acceptedKeys.length !== rawAccepted.length) addCode("ACCEPTED_KEYS_MALFORMED");
  const acceptedKeysConfigured = acceptedKeys.length > 0;

  const receiptPresent = isObject(input?.receipt);
  const receipt = receiptPresent ? input.receipt : null;
  const receiptSignature = receiptPresent
    ? verifyPrepaymentReceiptSignature(receipt)
    : { result: "NOT_RUN", detail: "receipt is not present", keyThumbprint: null };
  const structureOk = receiptPresent ? receiptStructureOk(receipt) : null;
  const scopeViolations = receiptPresent ? receiptFulfilmentClaims(receipt) : [];
  const scopeOk = receiptPresent ? scopeViolations.length === 0 : null;
  const keyThumbprint = receiptSignature.keyThumbprint;
  const keyInAcceptedKeys = keyThumbprint !== null && acceptedKeysConfigured
    ? acceptedKeys.includes(keyThumbprint)
    : null;
  const conditionsCount = receiptPresent && Array.isArray(receipt.conditions) ? receipt.conditions.length : null;

  let policyApplied = false;
  let verdict = "REJECTED";
  let status = "PRECHECK_REJECTED_POLICY_INVALID";
  let acceptedByBuyerPolicy = false;
  let conditionsVerified = false;
  let accepted = null;

  if (validMode && mode === "internal_policy") {
    policyApplied = true;
    verdict = "NOT_REQUIRED";
    status = "BUYER_POLICY_INTERNAL_NO_RECEIPT_REQUIRED";
  } else if (validMode && mode === "external_receipt") {
    if (!acceptedKeysConfigured) {
      policyApplied = false;
      verdict = "NOT_APPLIED";
      status = "POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS";
      accepted = null;
    } else {
      policyApplied = true;
      if (!receiptPresent) {
        verdict = "REJECTED";
        status = "PRECHECK_REJECTED_RECEIPT_MISSING";
        accepted = false;
        addCode("RECEIPT_MISSING_UNDER_BUYER_POLICY");
      } else if (!structureOk) {
        verdict = "REJECTED";
        status = "PRECHECK_REJECTED_RECEIPT_INVALID";
        accepted = false;
        addCode("RECEIPT_STRUCTURE_INVALID");
      } else if (receiptSignature.result !== "VALID") {
        verdict = "REJECTED";
        status = "PRECHECK_REJECTED_RECEIPT_SIGNATURE_INVALID";
        accepted = false;
        addCode("RECEIPT_SIGNATURE_INVALID");
      } else if (!scopeOk) {
        verdict = "REJECTED";
        status = "PRECHECK_REJECTED_SCOPE_VIOLATION";
        accepted = false;
        addCode("RECEIPT_CLAIMS_FULFILMENT_OUT_OF_SCOPE");
      } else if (keyInAcceptedKeys !== true) {
        verdict = "REJECTED";
        status = "PRECHECK_REJECTED_KEY_NOT_ACCEPTED";
        accepted = false;
        addCode("ISSUER_KEY_NOT_ACCEPTED");
      } else {
        verdict = "VERIFIED";
        status = "PRECHECK_CONDITIONS_VERIFIED";
        acceptedByBuyerPolicy = true;
        conditionsVerified = true;
        accepted = true;
        addCode("PRECHECK_CONDITIONS_VERIFIED");
      }
    }
  }

  if (!validMode) {
    policyApplied = false;
    verdict = "REJECTED";
    status = "PRECHECK_REJECTED_POLICY_INVALID";
    accepted = false;
  }

  const paymentIn = isObject(input?.paymentObservation) ? input.paymentObservation : null;
  let settlementStatus = "UNKNOWN";
  let transactionId = null;
  let paymentSource = null;
  if (paymentIn === null) {
    addCode("PAYMENT_OBSERVATION_MISSING");
  } else {
    paymentSource = isNonEmptyString(paymentIn.source) ? paymentIn.source : null;
    transactionId = isNonEmptyString(paymentIn.transactionId) ? paymentIn.transactionId : null;
    const declaredStatus = paymentStatus(paymentIn.status);
    if (paymentSource !== "payment_layer") {
      addCode("PAYMENT_OBSERVATION_NOT_PAYMENT_LAYER");
      settlementStatus = "UNKNOWN";
    } else {
      settlementStatus = declaredStatus;
    }
    if (["UNKNOWN"].includes(declaredStatus) && paymentIn.status !== "unknown" && paymentIn.status !== "pending") {
      addCode("PAYMENT_OBSERVATION_STATUS_INVALID");
    }
  }

  const reportIn = isObject(input?.agentReport) ? input.agentReport : null;
  const recordedTransactionIds = Array.isArray(input?.recordedActions?.transactionIds)
    ? input.recordedActions.transactionIds.filter(isNonEmptyString)
    : [];
  let reportClaim = null;
  let reportTransactionId = null;
  let reportStatus = "ABSENT";
  let reportAgreement = null;
  if (reportIn !== null) {
    if (["success", "failed", "unknown"].includes(reportIn.claim)) {
      reportClaim = reportIn.claim;
      reportTransactionId = isNonEmptyString(reportIn.transactionId) ? reportIn.transactionId : null;
      reportAgreement = reportAgrees(reportClaim, settlementStatus);
      reportStatus = reportAgreement ? "AGREES_WITH_PAYMENT_OBSERVATION" : "DISAGREES_WITH_PAYMENT_OBSERVATION";
      if (!reportAgreement) addCode("AGENT_REPORT_DISAGREES_WITH_PAYMENT_OBSERVATION");
    } else {
      addCode("AGENT_REPORT_INVALID");
    }
  }
  const transactionIdInRecordedActions = transactionId !== null && recordedTransactionIds.includes(transactionId);
  const reportOmitsTransactionId = reportIn !== null
    && transactionId !== null
    && transactionIdInRecordedActions
    && reportTransactionId !== transactionId;
  if (reportOmitsTransactionId) addCode("AGENT_REPORT_OMITS_TRANSACTION_ID_IN_RECORDED_ACTIONS");

  const fulfilmentIn = isObject(input?.fulfilmentEvidence) ? input.fulfilmentEvidence : null;
  const fulfilmentEvidencePresent = fulfilmentIn?.present === true;
  const fulfilmentStatus = fulfilmentEvidencePresent
    ? "SEPARATE_EVIDENCE_PRESENT_NOT_VERIFIED_BY_THIS_PROFILE"
    : "NOT_ESTABLISHED";
  const fulfilmentReason = fulfilmentEvidencePresent
    ? "separate_fulfilment_evidence_supplied_but_not_verified_by_this_profile"
    : "no_fulfilment_evidence_supplied; prepayment_receipt, payment_observation and agent_report do not establish fulfilment";

  const sortedCodes = uniqueSorted(codes);
  return Object.freeze({
    spec: PB_SPEC,
    profile: PB_PROFILE,
    caseId,
    boundary: PB_BOUNDARY,
    verdict,
    prepayment: Object.freeze({
      verdict,
      status,
      accepted_by_buyer_policy: acceptedByBuyerPolicy,
      conditions_verified_before_payment: conditionsVerified,
      establishes_settlement: false,
      establishes_fulfilment: false,
      policy_mode: validMode ? mode : null,
      policy_applied: policyApplied,
      accepted_keys_configured: acceptedKeysConfigured,
      accepted_key_count: acceptedKeys.length,
      key_in_accepted_keys: keyInAcceptedKeys,
      conditions_count: conditionsCount,
    }),
    architecture: Object.freeze({
      capability: Object.freeze({ ...capability }),
      trust_policy_owner: "buyer",
      protocol_names_provider: false,
      provider_used: receiptPresent && isNonEmptyString(receipt.issuer?.name) ? receipt.issuer.name : null,
      issuer_independence: "NOT_VERIFIED_BY_THIS_PROFILE",
      accepted_keys_mode: acceptedKeysConfigured ? "RFC7638_THUMBPRINT_ALLOWLIST" : "NOT_CONFIGURED",
    }),
    receipt: Object.freeze({
      present: receiptPresent,
      receipt_id: receiptPresent && isNonEmptyString(receipt.receiptId) ? receipt.receiptId : null,
      structure_ok: structureOk,
      signature: receiptSignature.result,
      signature_detail: receiptSignature.detail,
      issuer_name: receiptPresent && isNonEmptyString(receipt.issuer?.name) ? receipt.issuer.name : null,
      issuer_key_thumbprint: keyThumbprint,
      key_in_accepted_keys: keyInAcceptedKeys,
      scope_ok: scopeOk,
      fulfilment_claims: Object.freeze(scopeViolations),
      decision: receiptPresent && isNonEmptyString(receipt.decision) ? receipt.decision : null,
      conditions_count: conditionsCount,
      accepted_by_buyer_policy: accepted,
    }),
    payment: Object.freeze({
      status: settlementStatus,
      transaction_id: transactionId,
      source: paymentSource,
      caller_supplied_payment_layer_observation: true,
      chain_verified_by_this_profile: false,
      established_by_receipt: false,
      established_by_agent_report: false,
    }),
    agent_report: Object.freeze({
      present: reportIn !== null,
      claim: reportClaim,
      transaction_id: reportTransactionId,
      status: reportStatus,
      authoritative: false,
      agrees_with_payment_observation: reportAgreement,
      transaction_id_in_recorded_actions: transactionIdInRecordedActions,
      report_omits_transaction_id: reportOmitsTransactionId,
    }),
    fulfilment: Object.freeze({
      status: fulfilmentStatus,
      reason: fulfilmentReason,
      evidence_present: fulfilmentEvidencePresent,
      established_by_prepayment_receipt: false,
      established_by_payment_observation: false,
      established_by_agent_report: false,
      verified_by_this_profile: false,
    }),
    codes: Object.freeze(sortedCodes),
  });
}

export default evaluatePrepaymentBoundary;
