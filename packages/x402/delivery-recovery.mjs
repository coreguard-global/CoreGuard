/**
 * delivery-recovery.mjs — CG-X402-DR/1, a portable evidence profile for
 * paid-but-undelivered x402 fulfillment (issue #4774).
 *
 * The gap this file closes is narrow and deliberate. A merchant can say
 * "delivered" in its own database; a buyer cannot check that claim after the
 * HTTP response is gone. This module defines a signed recovery record that
 * separates three things the #4774 thread kept mixing:
 *
 *   1. what the seller asserts  -> an Ed25519 signature over this record;
 *   2. what the chain proves    -> a settlement citation a stranger can re-read
 *                                  (chain, transaction, event index, finalized
 *                                  height, payer, payee, amount);
 *   3. what the buyer agreed to -> a canonical request digest and an optional
 *                                  acceptance-criteria digest committed before
 *                                  payment.
 *
 * The record is evidence, not recovery itself. It does not run a lease, call a
 * chain, refund money, or decide whether work is good. It makes a recovery
 * response checkable offline, and it refuses to call a marker proof.
 *
 * Boundary (standing):
 *   - no network, no wallet, no chain client, no settlement, no refund;
 *   - no claim that a single record proves "no second settlement" — that
 *     property is observable only across a pair plus ledger evidence;
 *   - no claim that an intact artifact is an acceptable artifact. Acceptance
 *     criteria are checked only when the buyer supplies them;
 *   - DR5 requires the complete settlement evidence profile. An absent or
 *     partial citation is NOT_RUN, never PASS (CORE-SHIELD-001 CS-008);
 *   - VERIFIED != SAFE and PASS != SAFE.
 */
import { createHash, createPublicKey, sign, verify } from "node:crypto";

export const DR_SPEC = "CG-X402-DR/1";
export const DR_PROFILE = "x402-delivery-recovery";
export const DR_SIGN_DOMAIN = "CG-X402-DR/1:OUTCOME";
export const DR_BOUNDARY =
  "Portable recovery evidence only: no network, no chain check, no settlement, no refund, no lease. " +
  "A single record cannot prove the absence of a second settlement. VERIFIED != SAFE; PASS != SAFE.";

export const DR_STATES = Object.freeze(["delivered", "refunded"]);
export const DR_AVAILABILITY = Object.freeze(["available", "missing"]);
// Mandatory cold-check settlement evidence profile (CORE-SHIELD-001 CS-008).
// A settlement citation is not complete unless every field below is supplied.
// authorizationNonce is additionally required when the record commits one.
export const DR_SETTLEMENT_EVIDENCE_FIELDS = Object.freeze([
  "chainId",
  "txHash",
  "eventIndex",
  "finalizedHeight",
  "observedTipHeight",
  "asset",
  "payee",
  "amountAtomic",
  "payer",
  "credentialDigest",
]);
export const DR_BINDING_FIELDS = Object.freeze([
  "paymentIdentifier",
  "credentialDigest",
  "requestDigest",
  "acceptanceDigest",
  "settlementReference",
  "refundIdempotencyKey",
]);

const DIGEST_RE = /^(?:sha256:[0-9a-f]{64}|0x[0-9a-f]{64})$/;
const UINT_RE = /^(?:0|[1-9][0-9]*)$/;
const NON_EMPTY_RE = /^\S(?:[\s\S]*\S)?$/;

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.length > 0 && NON_EMPTY_RE.test(v);
}

function isCanonicalUint(v) {
  return typeof v === "string" && UINT_RE.test(v);
}

/** Reject values that cannot have one deterministic I-JSON encoding. */
export function assertIJson(value, path = "$") {
  if (value === null) return value;
  const type = typeof value;
  if (type === "string") {
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(i + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) {
          throw new TypeError(`${path}: unpaired high surrogate`);
        }
        i += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        throw new TypeError(`${path}: unpaired low surrogate`);
      }
    }
    return value;
  }
  if (type === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path}: non-finite number`);
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new TypeError(`${path}: unsafe integer; pass exact integers as decimal strings`);
    }
    return value;
  }
  if (type === "boolean") return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) assertIJson(value[i], `${path}[${i}]`);
    return value;
  }
  if (isObject(value)) {
    for (const key of Object.keys(value)) {
      assertIJson(key, `${path}.<key>`);
      assertIJson(value[key], `${path}.${key}`);
    }
    return value;
  }
  throw new TypeError(`${path}: unsupported JSON value (${type})`);
}

/** RFC 8785-style JSON Canonicalization Scheme (JCS) serialization. */
export function jcs(value) {
  assertIJson(value);
  if (value === null) return "null";
  if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => jcs(v)).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + jcs(value[k])).join(",") + "}";
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function digestOfBytes(bytes) {
  return "sha256:" + sha256Hex(Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), "utf8"));
}

export function requestDigest(terms) {
  return digestOfBytes(jcs(terms));
}

export function acceptanceDigest(criteria) {
  return digestOfBytes(jcs(criteria));
}

export function refundIdempotencyKey({ orderIdentity, refundEpoch }) {
  if (!isNonEmptyString(orderIdentity)) throw new TypeError("refundIdempotencyKey: orderIdentity is required");
  if (!Number.isInteger(refundEpoch) || refundEpoch < 1) {
    throw new TypeError("refundIdempotencyKey: refundEpoch must be an integer >= 1");
  }
  return digestOfBytes(jcs({ spec: DR_SPEC, orderIdentity, refundEpoch }));
}

function normalizeDigest(value) {
  return typeof value === "string" ? value.toLowerCase() : value;
}

export function publicKeyId(publicKeyPem) {
  const key = publicKeyPem && typeof publicKeyPem === "object" && publicKeyPem.type === "public"
    ? publicKeyPem
    : createPublicKey(publicKeyPem);
  return "sha256:" + sha256Hex(key.export({ type: "spki", format: "der" }));
}

/**
 * Bind the client-held recovery identity to the original terms. The alias
 * (paymentIdentifier) is binding context, never identity; the credential digest
 * is scheme-defined by the verifier that checked the payment.
 */
export function bindRecoveryIdentity({
  merchantScope,
  paymentIdentifier,
  credential,
  requestTerms,
  acceptanceCriteria = null,
} = {}) {
  if (!isNonEmptyString(merchantScope)) throw new TypeError("bindRecoveryIdentity: merchantScope is required");
  if (!isNonEmptyString(paymentIdentifier)) throw new TypeError("bindRecoveryIdentity: paymentIdentifier is required");
  if (!isObject(credential)) throw new TypeError("bindRecoveryIdentity: credential is required");
  for (const field of ["scheme", "network", "payer", "digestAlgorithm", "credentialDigest"]) {
    if (!isNonEmptyString(credential[field])) throw new TypeError(`bindRecoveryIdentity: credential.${field} is required`);
  }
  if (!DIGEST_RE.test(credential.credentialDigest)) {
    throw new TypeError("bindRecoveryIdentity: credential.credentialDigest must be sha256:<64hex> or 0x<64hex>");
  }
  if (!isObject(requestTerms)) throw new TypeError("bindRecoveryIdentity: requestTerms must be an object");
  const binding = {
    merchantScope,
    paymentIdentifier,
    credential: Object.freeze({ ...credential }),
    requestDigest: requestDigest(requestTerms),
    acceptanceDigest: acceptanceCriteria === null ? null : acceptanceDigest(acceptanceCriteria),
  };
  return Object.freeze(binding);
}

function unsignedBody(record) {
  const { signature, ...body } = record;
  return body;
}

export function signRecoveryRecord({ record, privateKeyPem, keyId = null }) {
  if (!isObject(record)) throw new TypeError("signRecoveryRecord: record is required");
  if (record.signature !== undefined) throw new TypeError("signRecoveryRecord: record is already signed");
  validateRecord(record);
  const signer = {
    algorithm: "Ed25519",
    keyId: keyId ?? publicKeyId(privateKeyPem),
  };
  const body = { ...record, signer };
  const payload = Buffer.from(`${DR_SIGN_DOMAIN}\n${jcs(body)}`, "utf8");
  const signature = sign(null, payload, privateKeyPem).toString("base64");
  return Object.freeze({ ...body, signature });
}

export function verifyRecoveryRecordSignature(record, publicKeyPem) {
  if (!isObject(record) || typeof record.signature !== "string" || record.signature.length === 0) {
    return { result: "NOT_RUN", detail: "record is unsigned" };
  }
  if (!isObject(record.signer) || record.signer.algorithm !== "Ed25519") {
    return { result: "FAIL", detail: "signer must declare Ed25519" };
  }
  try {
    const key = createPublicKey(publicKeyPem);
    const expectedKeyId = publicKeyId(publicKeyPem);
    if (record.signer.keyId !== expectedKeyId) {
      return { result: "FAIL", detail: `signer.keyId ${record.signer.keyId} != public key ${expectedKeyId}` };
    }
    const payload = Buffer.from(`${DR_SIGN_DOMAIN}\n${jcs(unsignedBody(record))}`, "utf8");
    const ok = verify(null, payload, key, Buffer.from(record.signature, "base64"));
    return ok ? { result: "PASS", detail: "Ed25519 signature matches the signed body" }
      : { result: "FAIL", detail: "Ed25519 signature does not match the signed body" };
  } catch (err) {
    return { result: "FAIL", detail: `signature verification failed: ${err.message}` };
  }
}

function recordErrors(record) {
  const errors = [];
  if (!isObject(record)) return ["record must be an object"];
  if (record.spec !== DR_SPEC) errors.push(`spec must be ${DR_SPEC}`);
  if (record.profile !== DR_PROFILE) errors.push(`profile must be ${DR_PROFILE}`);
  const b = record.binding;
  if (!isObject(b)) {
    errors.push("binding is required");
  } else {
    for (const field of ["merchantScope", "paymentIdentifier", "requestDigest"]) {
      if (!isNonEmptyString(b[field])) errors.push(`binding.${field} is required`);
    }
    if (isNonEmptyString(b.requestDigest) && !DIGEST_RE.test(b.requestDigest)) errors.push("binding.requestDigest is malformed");
    if (b.acceptanceDigest !== null && b.acceptanceDigest !== undefined && !DIGEST_RE.test(b.acceptanceDigest)) {
      errors.push("binding.acceptanceDigest is malformed");
    }
    if (!isObject(b.credential)) {
      errors.push("binding.credential is required");
    } else {
      for (const field of ["scheme", "network", "payer", "digestAlgorithm", "credentialDigest"]) {
        if (!isNonEmptyString(b.credential[field])) errors.push(`binding.credential.${field} is required`);
      }
      if (isNonEmptyString(b.credential.credentialDigest) && !DIGEST_RE.test(b.credential.credentialDigest)) {
        errors.push("binding.credential.credentialDigest is malformed");
      }
    }
  }

  const s = record.settlement;
  if (!isObject(s)) {
    errors.push("settlement is required");
  } else {
    for (const field of ["chainId", "txHash", "asset", "payee", "amountAtomic"]) {
      if (!isNonEmptyString(s[field])) errors.push(`settlement.${field} is required`);
    }
    if (!Number.isInteger(s.eventIndex) || s.eventIndex < 0) errors.push("settlement.eventIndex must be an integer >= 0");
    if (!isCanonicalUint(s.finalizedHeight)) errors.push("settlement.finalizedHeight must be a canonical decimal string");
    if (!isCanonicalUint(s.observedTipHeight)) errors.push("settlement.observedTipHeight must be a canonical decimal string");
    if (isCanonicalUint(s.finalizedHeight) && isCanonicalUint(s.observedTipHeight)) {
      if (BigInt(s.finalizedHeight) > BigInt(s.observedTipHeight)) {
        errors.push("settlement.finalizedHeight must not exceed observedTipHeight");
      }
    }
    if (s.authorizationNonce !== undefined && s.authorizationNonce !== null && !isNonEmptyString(s.authorizationNonce)) {
      errors.push("settlement.authorizationNonce must be a non-empty string when present");
    }
  }

  const o = record.outcome;
  if (!isObject(o)) {
    errors.push("outcome is required");
  } else if (!DR_STATES.includes(o.state)) {
    errors.push("outcome.state must be delivered or refunded");
  } else if (typeof o.committedAt !== "string" || !Number.isFinite(Date.parse(o.committedAt))) {
    errors.push("outcome.committedAt must be a parseable timestamp");
  } else if (o.state === "delivered") {
    if (o.refund !== null && o.refund !== undefined) errors.push("delivered outcome must not carry a refund");
    const a = o.artifact;
    if (!isObject(a)) {
      errors.push("delivered outcome requires artifact");
    } else {
      if (!isNonEmptyString(a.sha256) || !DIGEST_RE.test(a.sha256)) errors.push("artifact.sha256 is malformed");
      if (!Number.isInteger(a.bytes) || a.bytes < 0) errors.push("artifact.bytes must be an integer >= 0");
      if (!isNonEmptyString(a.mediaType)) errors.push("artifact.mediaType is required");
      if (!DR_AVAILABILITY.includes(a.availability)) errors.push("artifact.availability must be available or missing");
      if (typeof a.servedFromRecord !== "boolean") errors.push("artifact.servedFromRecord must be boolean");
    }
  } else {
    if (o.artifact !== null && o.artifact !== undefined) errors.push("refunded outcome must not carry an artifact");
    const r = o.refund;
    if (!isObject(r)) {
      errors.push("refunded outcome requires refund");
    } else {
      if (!isNonEmptyString(r.settlementRef)) errors.push("refund.settlementRef is required");
      if (!isNonEmptyString(r.idempotencyKey)) errors.push("refund.idempotencyKey is required");
    }
  }
  return errors;
}

export function validateRecord(record) {
  const errors = recordErrors(record);
  if (errors.length > 0) throw new TypeError(`invalid recovery record: ${errors.join("; ")}`);
  return true;
}

function checkRecord(record) {
  const errors = recordErrors(record);
  return errors.length === 0 ? null : errors.join("; ");
}

function valueAtPath(value, path) {
  let current = value;
  for (const part of path.split(".")) {
    if (!isObject(current) && !Array.isArray(current)) return { found: false };
    if (!(part in current)) return { found: false };
    current = current[part];
  }
  return { found: true, value: current };
}

/**
 * Cold-check settlement evidence against the record's citation.
 *
 * CS-008: an object that merely omits contradictory fields must never PASS.
 * Every field of the mandatory profile is required:
 *   - absent / null / empty string  -> NOT_RUN (the citation was not checked)
 *   - malformed (wrong type or shape) -> FAIL
 *   - present but different          -> FAIL
 * Provenance of the evidence (who observed it, against which chain tip) is
 * never established here and is reported separately by the caller.
 */
function settlementCheck(record, evidence) {
  const required = [...DR_SETTLEMENT_EVIDENCE_FIELDS];
  if (record.settlement.authorizationNonce !== undefined && record.settlement.authorizationNonce !== null) {
    required.push("authorizationNonce");
  }
  if (evidence === null || evidence === undefined) {
    // CS-008: null/absent evidence names the entire missing profile; it is
    // never an empty detail that could be mistaken for a checked citation.
    return {
      result: "NOT_RUN",
      bindingField: "settlementReference",
      missingFields: Object.freeze([...required]),
      detail: `no settlement evidence supplied; missing ${required.join(", ")}`,
    };
  }
  if (!isObject(evidence)) {
    return { result: "FAIL", bindingField: "settlementReference", detail: "settlement evidence must be an object" };
  }
  const missing = [];
  const present = (field) => {
    const value = evidence[field];
    if (value === undefined || value === null) return false;
    if (typeof value === "string" && value.trim().length === 0) return false;
    return true;
  };
  for (const field of required) {
    if (!present(field)) missing.push(field);
  }

  const stringFields = ["chainId", "txHash", "asset", "payee", "amountAtomic", "payer", "credentialDigest", "authorizationNonce"];
  for (const field of stringFields) {
    if (!present(field)) continue;
    if (typeof evidence[field] !== "string") {
      return { result: "FAIL", bindingField: "settlementReference", detail: `settlement evidence ${field} must be a string` };
    }
  }
  for (const field of ["finalizedHeight", "observedTipHeight"]) {
    if (!present(field)) continue;
    if (!isCanonicalUint(evidence[field])) {
      return { result: "FAIL", bindingField: "settlementReference", detail: `settlement evidence ${field} must be a canonical decimal string` };
    }
  }
  if (present("eventIndex") && (!Number.isInteger(evidence.eventIndex) || evidence.eventIndex < 0)) {
    return { result: "FAIL", bindingField: "settlementReference", detail: "settlement evidence eventIndex must be an integer >= 0" };
  }
  if (present("credentialDigest") && !DIGEST_RE.test(evidence.credentialDigest)) {
    return { result: "FAIL", bindingField: "credentialDigest", detail: "settlement evidence credentialDigest is malformed" };
  }

  const pairs = [
    ["chainId", record.settlement.chainId, evidence.chainId],
    ["txHash", record.settlement.txHash, evidence.txHash],
    ["eventIndex", record.settlement.eventIndex, evidence.eventIndex],
    ["asset", record.settlement.asset, evidence.asset],
    ["payee", record.settlement.payee, evidence.payee],
    ["amountAtomic", record.settlement.amountAtomic, evidence.amountAtomic],
  ];
  const mismatch = pairs.find(([field, a, b]) => present(field) && String(a) !== String(b));
  if (mismatch) {
    return {
      result: "FAIL",
      bindingField: "settlementReference",
      detail: `settlement.${mismatch[0]} ${JSON.stringify(mismatch[1])} != evidence ${JSON.stringify(mismatch[2])}`,
    };
  }
  if (present("payer") && evidence.payer !== record.binding.credential.payer) {
    return { result: "FAIL", bindingField: "credentialDigest", detail: "settlement evidence payer differs from the bound credential payer" };
  }
  if (present("credentialDigest") && normalizeDigest(evidence.credentialDigest) !== normalizeDigest(record.binding.credential.credentialDigest)) {
    return { result: "FAIL", bindingField: "credentialDigest", detail: "settlement evidence credential digest differs from the bound credential digest" };
  }
  if (record.settlement.authorizationNonce && present("authorizationNonce") &&
      evidence.authorizationNonce !== record.settlement.authorizationNonce) {
    return { result: "FAIL", bindingField: "credentialDigest", detail: "authorization nonce differs from the bound credential" };
  }
  if (present("finalizedHeight") && evidence.finalizedHeight !== record.settlement.finalizedHeight) {
    return { result: "FAIL", bindingField: "settlementReference", detail: "finalized height differs from the citation" };
  }
  if (present("observedTipHeight") && evidence.observedTipHeight !== record.settlement.observedTipHeight) {
    return { result: "FAIL", bindingField: "settlementReference", detail: "observed tip height differs from the citation" };
  }
  if (missing.length > 0) {
    return {
      result: "NOT_RUN",
      bindingField: "settlementReference",
      missingFields: Object.freeze(missing),
      detail: `settlement evidence is incomplete; missing ${missing.join(", ")}`,
    };
  }
  return { result: "PASS", detail: "complete settlement profile matches the supplied cold-check evidence" };
}

/**
 * Verify one recovery record. Inputs are caller-supplied evidence; nothing is
 * fetched. Every check has PASS / FAIL / NOT_RUN, and NOT_RUN is never treated
 * as a pass.
 */
export function verifyRecoveryEvidence({
  record,
  requestTerms = null,
  acceptanceCriteria = null,
  artifactBytes = null,
  settlementEvidence = null,
  publicKeyPem = null,
  refundIdentity = null,
} = {}) {
  const checks = [];
  const add = (id, name, result, extra = {}) => {
    checks.push(Object.freeze({ id, name, result, ...extra }));
  };

  const structureError = checkRecord(record);
  if (structureError) {
    add("DR1", "STRUCTURE", "FAIL", { detail: structureError });
    return finish(record, checks, null);
  }
  add("DR1", "STRUCTURE", "PASS", { detail: "record shape is valid" });

  const signature = publicKeyPem === null
    ? { result: "NOT_RUN", detail: "no public key supplied" }
    : verifyRecoveryRecordSignature(record, publicKeyPem);
  add("DR2", "SIGNATURE", signature.result, { detail: signature.detail });

  let bindingField = null;
  if (requestTerms === null) {
    add("DR3", "REQUEST_BINDING", "NOT_RUN", { detail: "original request terms not supplied" });
  } else {
    let actual;
    try {
      actual = requestDigest(requestTerms);
    } catch (err) {
      actual = null;
      add("DR3", "REQUEST_BINDING", "FAIL", { bindingField: "requestDigest", detail: err.message });
    }
    if (actual !== null) {
      const ok = actual === record.binding.requestDigest;
      if (!ok) bindingField = "requestDigest";
      add("DR3", "REQUEST_BINDING", ok ? "PASS" : "FAIL", {
        bindingField: ok ? null : "requestDigest",
        detail: ok ? "JCS request digest matches the binding" : `request digest ${actual} != bound ${record.binding.requestDigest}`,
      });
    }
  }

  if (record.binding.acceptanceDigest === null || record.binding.acceptanceDigest === undefined) {
    add("DR4", "ACCEPTANCE_BINDING", "NOT_RUN", { detail: "no acceptance criteria were committed" });
  } else if (acceptanceCriteria === null) {
    add("DR4", "ACCEPTANCE_BINDING", "NOT_RUN", { detail: "acceptance criteria not supplied" });
  } else {
    let actual;
    try {
      actual = acceptanceDigest(acceptanceCriteria);
    } catch (err) {
      actual = null;
      add("DR4", "ACCEPTANCE_BINDING", "FAIL", { bindingField: "acceptanceDigest", detail: err.message });
    }
    if (actual !== null) {
      const ok = actual === record.binding.acceptanceDigest;
      if (!ok) bindingField = bindingField ?? "acceptanceDigest";
      add("DR4", "ACCEPTANCE_BINDING", ok ? "PASS" : "FAIL", {
        bindingField: ok ? null : "acceptanceDigest",
        detail: ok ? "acceptance criteria match the pre-payment digest" : `acceptance digest ${actual} != bound ${record.binding.acceptanceDigest}`,
      });
    }
  }

  const settlement = settlementCheck(record, settlementEvidence);
  if (settlement.bindingField && bindingField === null) bindingField = settlement.bindingField;
  add("DR5", "SETTLEMENT_CITATION", settlement.result, {
    bindingField: settlement.bindingField ?? null,
    detail: settlement.detail,
    ...(settlement.missingFields ? { missingFields: settlement.missingFields } : {}),
    provenance: "NOT_EVALUATED",
  });

  if (record.outcome.state === "delivered") {
    if (artifactBytes === null) {
      add("DR6", "ARTIFACT_DIGEST", "NOT_RUN", { detail: "artifact bytes not supplied" });
    } else {
      const bytes = Buffer.isBuffer(artifactBytes) ? artifactBytes : Buffer.from(String(artifactBytes), "utf8");
      const actual = digestOfBytes(bytes);
      const okDigest = actual === record.outcome.artifact.sha256;
      const okLength = bytes.length === record.outcome.artifact.bytes;
      add("DR6", "ARTIFACT_DIGEST", okDigest && okLength ? "PASS" : "FAIL", {
        detail: okDigest
          ? (okLength ? "artifact digest and byte length match" : `artifact length ${bytes.length} != recorded ${record.outcome.artifact.bytes}`)
          : `artifact digest ${actual} != recorded ${record.outcome.artifact.sha256}`,
      });

      if (acceptanceCriteria !== null && Array.isArray(acceptanceCriteria.requiredJsonFields) &&
          acceptanceCriteria.requiredJsonFields.length > 0) {
        const problems = [];
        if (acceptanceCriteria.mediaType && acceptanceCriteria.mediaType !== record.outcome.artifact.mediaType) {
          problems.push(`media type ${record.outcome.artifact.mediaType} != accepted ${acceptanceCriteria.mediaType}`);
        }
        let parsed = null;
        try {
          parsed = JSON.parse(bytes.toString("utf8"));
        } catch {
          problems.push("artifact is not parseable JSON");
        }
        if (parsed !== null) {
          for (const path of acceptanceCriteria.requiredJsonFields) {
            if (!isNonEmptyString(path)) {
              problems.push("requiredJsonFields contains a non-string path");
            } else if (!valueAtPath(parsed, path).found) {
              problems.push(`required field ${path} is missing`);
            }
          }
        }
        add("DR7", "DELIVERABLE_CONFORMANCE", problems.length === 0 ? "PASS" : "FAIL", {
          detail: problems.length === 0 ? "artifact carries every pre-committed field" : problems.join("; "),
        });
      } else {
        add("DR7", "DELIVERABLE_CONFORMANCE", "NOT_RUN", { detail: "no required JSON fields were committed" });
      }
    }
  } else {
    add("DR6", "ARTIFACT_DIGEST", "PASS", { detail: "refund outcome has no artifact" });
    if (refundIdentity === null) {
      add("DR7", "REFUND_KEY", "NOT_RUN", { detail: "refund identity not supplied" });
    } else {
      let expected;
      try {
        expected = refundIdempotencyKey(refundIdentity);
      } catch (err) {
        expected = null;
        add("DR7", "REFUND_KEY", "FAIL", { detail: err.message });
      }
      if (expected !== null) {
        const ok = expected === record.outcome.refund.idempotencyKey;
        add("DR7", "REFUND_KEY", ok ? "PASS" : "FAIL", {
          bindingField: ok ? null : "refundIdempotencyKey",
          detail: ok ? "refund key is the persisted deterministic key" : "refund key is not the deterministic key for this order/epoch",
        });
      }
    }
  }

  return finish(record, checks, bindingField);
}

function finish(record, checks, bindingField) {
  const failed = checks.filter((c) => c.result === "FAIL");
  const notRun = checks.filter((c) => c.result === "NOT_RUN");
  const status = failed.length > 0 ? "REJECTED" : notRun.length > 0 ? "PARTIAL" : "VERIFIED";
  const delivered = record && record.outcome && record.outcome.state === "delivered";
  return Object.freeze({
    spec: DR_SPEC,
    boundary: DR_BOUNDARY,
    status,
    checks,
    bindingField: bindingField ?? (failed.find((c) => c.bindingField)?.bindingField ?? null),
    summary: {
      pass: checks.filter((c) => c.result === "PASS").length,
      fail: failed.length,
      notRun: notRun.length,
    },
    properties: {
      recoveryMarker: delivered ? record.outcome.artifact.servedFromRecord === true : false,
      retrievable: delivered && record.outcome.artifact.availability === "available",
      outcome: record && record.outcome ? record.outcome.state : null,
      recoveredWithoutSecondSettlement: "NOT_PROVEN_BY_SINGLE_RECORD",
      acceptedByBuyer: "NOT_RECORDED",
    },
  });
}

/**
 * Partition accounting. Sets are keyed on the same paid-id namespace; totals
 * are not enough because one paid id can appear in two rows and still balance.
 */
export function auditOutcomePartition({
  paidIds = [],
  deliveredIds = [],
  refundedIds = [],
  pendingIds = [],
  unknownIds = [],
} = {}) {
  const names = { paidIds, deliveredIds, refundedIds, pendingIds, unknownIds };
  for (const [name, ids] of Object.entries(names)) {
    if (!Array.isArray(ids)) return partitionResult("PARTITION_INPUT_INVALID", { detail: `${name} must be an array` });
    for (const id of ids) {
      if (!isNonEmptyString(id)) return partitionResult("PARTITION_INPUT_INVALID", { detail: `${name} contains a non-string id` });
    }
  }
  const seenOutcome = new Map();
  const duplicate = [];
  for (const [name, ids] of Object.entries({ deliveredIds, refundedIds, pendingIds, unknownIds })) {
    for (const id of ids) {
      if (seenOutcome.has(id)) duplicate.push(id);
      else seenOutcome.set(id, name);
    }
  }
  const paid = new Set(paidIds);
  const delivered = new Set(deliveredIds);
  const refunded = new Set(refundedIds);
  const pending = new Set(pendingIds);
  const unknown = new Set(unknownIds);
  const overlaps = [];
  const buckets = [["delivered", delivered], ["refunded", refunded], ["pending", pending], ["unknown", unknown]];
  for (let i = 0; i < buckets.length; i += 1) {
    for (let j = i + 1; j < buckets.length; j += 1) {
      for (const id of buckets[i][1]) {
        if (buckets[j][1].has(id)) overlaps.push(id);
      }
    }
  }
  const foreign = [...new Set([...delivered, ...refunded, ...pending, ...unknown].filter((id) => !paid.has(id)))];
  const covered = new Set([...delivered, ...refunded, ...pending, ...unknown]);
  const missing = [...paid].filter((id) => !covered.has(id));
  const duplicateInSet = duplicate.length > 0;
  if (duplicateInSet || overlaps.length > 0) {
    return partitionResult("PARTITION_DOUBLE_COUNT", { duplicate, overlaps });
  }
  if (foreign.length > 0) return partitionResult("PARTITION_FOREIGN_ID", { foreign });
  if (missing.length > 0) return partitionResult("PARTITION_MISSING", { missing });
  return partitionResult("PARTITION_OK", {
    paid: paid.size,
    delivered: delivered.size,
    refunded: refunded.size,
    pending: pending.size,
    unknown: unknown.size,
  });
}

export function evaluateVector(vector) {
  if (!isObject(vector) || !isNonEmptyString(vector.kind)) return { ok: false, detail: "vector.kind is required" };
  const input = isObject(vector.input) ? vector.input : {};
  switch (vector.kind) {
    case "jcs":
      return { ok: true, actual: jcs(input.value) };
    case "requestDigest":
      return { ok: true, actual: requestDigest(input.terms) };
    case "acceptanceDigest":
      return { ok: true, actual: acceptanceDigest(input.criteria) };
    case "refundIdempotencyKey":
      return { ok: true, actual: refundIdempotencyKey(input) };
    case "partition":
      return { ok: true, actual: auditOutcomePartition(input).code };
    default:
      return { ok: false, detail: `unknown vector kind: ${vector.kind}` };
  }
}

export function runDeliveryRecoveryPacket(packet) {
  const vectors = Array.isArray(packet?.vectors) ? packet.vectors : [];
  const cases = [];
  let passed = 0;
  for (const vector of vectors) {
    let evaluated;
    try {
      evaluated = evaluateVector(vector);
    } catch (err) {
      evaluated = { ok: false, detail: err.message };
    }
    const ok = evaluated.ok && evaluated.actual === vector.expected;
    if (ok) passed += 1;
    cases.push({
      id: vector.id ?? null,
      ok,
      actual: evaluated.actual ?? null,
      expected: vector.expected ?? null,
      detail: evaluated.detail ?? null,
    });
  }
  return Object.freeze({
    spec: DR_SPEC,
    packet: packet?.packetId ?? null,
    cases,
    passed,
    failed: cases.length - passed,
  });
}

function partitionResult(code, extra = {}) {
  return Object.freeze({
    spec: DR_SPEC,
    code,
    ok: code === "PARTITION_OK",
    boundary: DR_BOUNDARY,
    ...extra,
  });
}
