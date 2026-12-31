/**
 * CG-ZK/1 — privacy-preserving execution-verification PROTOCOL LAYER.
 *
 * WHAT THIS MODULE IS
 *   The part of CG-ZK/1 that can be true TODAY, and only that part:
 *     1. a canonical proof ENVELOPE for three first-class proof families;
 *     2. a DOMAIN SEPARATION digest that makes a proof for one chain, one
 *        receipt, one policy and one circuit version inert anywhere else;
 *     3. a fail-closed GATE that refuses an envelope that is unbound, replayed
 *        across a domain, or version-drifted — before any proof is even read.
 *
 * WHAT THIS MODULE IS NOT
 *   Not a circuit, prover or verifier. The gate itself evaluates no proof.
 *   A scoped range backend exists beside this module (`sigma-range.mjs`,
 *   SIGMA_RANGE_MODP14, PRIVATE_SPENDING_LIMITS only, self-reviewed) and it
 *   is NOT consumed here; every envelope-gate result keeps the honest
 *   boundary and carries no `proofValid` field. Every result carries:
 *
 *       zkClaim:      "NONE"
 *       proofBackend: "NOT_BUILT"
 *       proofVerdict: "NOT_PROVEN"
 *       l4Verdict:    "INCONCLUSIVE"   (code: LEVEL_UNAVAILABLE)
 *
 *   A correct envelope can therefore NEVER produce `verdict: "VERIFIED"` and
 *   can never upgrade a CoreGuard receipt to L4. The strongest honest outcome
 *   is `bindingVerdict: "VERIFIED"` + `verdict: "NOT_PROVEN"`, i.e. "the
 *   envelope is intact and bound; the privacy claim is still unproven".
 *
 * WHY BINDING IS THE PRODUCT (and not a stepping stone)
 *   A mathematically valid proof that is not bound to a specific receipt, a
 *   specific authorization, a specific policy version, a specific chain domain
 *   and a specific circuit/verification key proves nothing about THIS
 *   execution. Unbound-but-valid is the dominant real-world failure, and it is
 *   checkable without any ZK machinery — so it is checked here, byte-exactly.
 *
 * Design rules carried from the rest of the repository:
 *   - fail-closed: missing evidence is NOT_PROVEN/INVALID, never a pass;
 *   - no default family, no default domain: an unnamed thing is refused;
 *   - domain-separated tagged hashes (leaf vs node separation precedent in
 *     packages/selective-disclosure);
 *   - pure + deterministic: same bytes in, same digest out, no clock, no I/O.
 */

import { createHash, randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { getProofSystem, proofSystemConformance, PROOF_SYSTEM_IDS } from "./proof-systems.mjs";

/* ------------------------------------------------------------------ canon */

export const ZK_PROTOCOL_ID = "CG-ZK/1";
export const ZK_PROTOCOL_VERSION = "0.1";
export const ZK_PROTOCOL_STATUS = "RESEARCH";

const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** Deterministic JSON: sorted keys, no whitespace, no surprises. */
export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonicalJson: non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== "function").sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  throw new TypeError(`canonicalJson: unsupported type ${typeof value}`);
}

/** Tagged digest — the tag is part of the preimage, so digests never collide
 *  across purposes (envelope vs domain vs public inputs). */
export function taggedDigest(tag, payload) {
  return `sha256:${sha256(`${tag}\u0000${canonicalJson(payload)}`)}`;
}

export const DIGEST_TAGS = Object.freeze({
  envelope: "CG-ZK/1/envelope",
  domain: "CG-ZK/1/domain",
  publicInputs: "CG-ZK/1/public-inputs",
  witnessCommitment: "CG-ZK/1/witness-commitment",
  disclosures: "CG-ZK/1/disclosures",
});

export const WITNESS_COMMITMENT_SCHEME = "CG-ZK/1/BLIND-128";
const BLINDING_HEX_RE = /^[0-9a-f]{32}$/;

/** Accept both spellings, store one. Anything else is not a hash. */
export function normalizeHash(value) {
  if (typeof value !== "string") return null;
  const t = value.trim().toLowerCase();
  if (HASH_RE.test(t)) return t;
  if (HEX64_RE.test(t)) return `sha256:${t}`;
  return null;
}

/**
 * Commit to a low-entropy witness with a fresh 128-bit blinding factor. The
 * blinding is secret: publishing it would make a six-digit witness brute-force
 * recoverable again. `publicWitnessCommitment()` strips it for envelope use.
 */
export function commitWitness(value, blinding = randomBytes(16).toString("hex")) {
  if (typeof blinding !== "string" || !BLINDING_HEX_RE.test(blinding)) {
    throw new ZkEnvelopeError(
      "BLINDING_ENTROPY_TOO_LOW",
      "witness commitment requires a 128-bit (32 hex character) blinding factor",
    );
  }
  const digest = taggedDigest(DIGEST_TAGS.witnessCommitment, {
    scheme: WITNESS_COMMITMENT_SCHEME,
    value: canonicalJson(value),
    blinding,
  });
  return Object.freeze({
    scheme: WITNESS_COMMITMENT_SCHEME,
    blindingBits: 128,
    digest,
    blinding,
  });
}

export function verifyWitnessCommitment(commitment, value, blinding) {
  if (!commitment || commitment.scheme !== WITNESS_COMMITMENT_SCHEME || commitment.blindingBits !== 128) {
    return false;
  }
  const expected = commitWitness(value, blinding).digest;
  return normalizeHash(commitment.digest) === expected;
}

export function publicWitnessCommitment(commitment) {
  if (!commitment || commitment.scheme !== WITNESS_COMMITMENT_SCHEME || commitment.blindingBits !== 128) {
    throw new ZkEnvelopeError("WITNESS_COMMITMENT_INVALID", "not a CG-ZK/1 blinded witness commitment");
  }
  if (normalizeHash(commitment.digest) === null) {
    throw new ZkEnvelopeError("WITNESS_COMMITMENT_INVALID", "witness commitment digest is malformed");
  }
  return Object.freeze({ scheme: WITNESS_COMMITMENT_SCHEME, blindingBits: 128, digest: normalizeHash(commitment.digest) });
}

/* ---------------------------------------------------------------- protocol */

/** THREE first-class proof families — not three products. */
export const PROOF_FAMILIES = Object.freeze([
  Object.freeze({
    id: "PRIVATE_EXECUTION_VERIFICATION",
    question: "Did execution conform to the authorization that was granted?",
    proves: "execution fields satisfy the committed authorization, without disclosing them",
    publicClaim: "execution-matches-authorization",
    witnessClass: "execution_evidence + authorization_material + commitment_openings",
    mustNotReveal: ["execution amount", "counterparty", "wallet identity", "raw trace"],
  }),
  Object.freeze({
    id: "PRIVATE_SPENDING_LIMITS",
    question: "Did the spend stay inside the committed policy limit?",
    proves: "spend <= committed limit under the committed policy, without disclosing the amount",
    publicClaim: "spend-within-policy-limit",
    witnessClass: "private_amount + private_limit_parameters + policy_opening",
    mustNotReveal: ["spend amount", "limit value", "budget composition"],
  }),
  Object.freeze({
    id: "PRIVATE_AGENT_AUTHORIZATION",
    question: "Was the agent actually authorized to act, through a valid chain of delegation?",
    proves: "a valid delegation chain reaches this agent for this scope, without publishing identities",
    publicClaim: "agent-authority-chain-valid",
    witnessClass: "delegation_chain + scope_material + signer_openings",
    mustNotReveal: ["principal identity", "agent identity", "delegation contents"],
  }),
]);

export const PROOF_FAMILY_IDS = Object.freeze(PROOF_FAMILIES.map((f) => f.id));
export const getProofFamily = (id) => PROOF_FAMILIES.find((f) => f.id === id) || null;

/** THREE privacy modes. They are different promises, not three strengths. */
export const PRIVACY_MODES = Object.freeze([
  Object.freeze({
    id: "SELECTIVE_PRIVACY",
    promise: "disclose the minimum set a named role needs, prove the rest",
    cannot: "hide network-public fields a chain requires for settlement",
  }),
  Object.freeze({
    id: "FULL_PRIVATE_EXECUTION",
    promise: "hide the whole witness from every party except the prover's owner",
    cannot: "hide settlement facts the ledger publishes, nor prove properties outside the circuit",
  }),
  Object.freeze({
    id: "ADAPTIVE_PRIVACY",
    promise: "select the mode per role, per operation and per verifier",
    cannot: "grant a role a disclosure the policy engine never authorized",
  }),
]);

export const PRIVACY_MODE_IDS = Object.freeze(PRIVACY_MODES.map((m) => m.id));
export const getPrivacyMode = (id) => PRIVACY_MODES.find((m) => m.id === id) || null;

/**
 * Cross-chain domain separation: a proof is valid for ONE domain only.
 * Every field is binding; none is optional and none has a default.
 */
export const DOMAIN_FIELDS = Object.freeze([
  "chainId",
  "networkDomain",
  "protocolVersion",
  "policyHash",
  "receiptCommitment",
  "circuitVersion",
]);

/** Fields that must never appear in public inputs unless suffix-qualified. */
const WITNESS_COMMITMENT_KEY_RE = /(amount|value|recipient|beneficiary|counterparty|balance|secret|witness|salt|memo|address|identity|principal|agent|limit|spend|budget)/i;
const HASH_SUFFIX_RE = /(Hash|Commitment|Digest|Root|Id|Ids|RootHash)$/;

/* ------------------------------------------------------------------ domain */

/**
 * Canonical domain digest. Refuses to compute anything until all six binding
 * fields are present and well-formed: an under-specified domain is how
 * cross-chain replay happens.
 */
export function domainDigestOf(domain) {
  const missing = [];
  if (!domain || typeof domain !== "object" || Array.isArray(domain)) {
    return { ok: false, digest: null, missing: [...DOMAIN_FIELDS], reason: "domain is missing; fail-closed" };
  }
  for (const field of DOMAIN_FIELDS) {
    const v = domain[field];
    if (v === undefined || v === null || v === "") missing.push(field);
  }
  if (missing.length > 0) {
    return { ok: false, digest: null, missing, reason: `domain is under-specified; missing ${missing.join(", ")}` };
  }

  const chainId = domain.chainId;
  const chainIdOk = (typeof chainId === "number" && Number.isSafeInteger(chainId) && chainId >= 0)
    || (typeof chainId === "string" && /^[a-z0-9][a-z0-9._:-]*$/i.test(chainId));
  if (!chainIdOk) {
    return { ok: false, digest: null, missing: [], reason: "domain.chainId must be a safe integer or a named chain reference" };
  }
  for (const field of ["networkDomain", "protocolVersion", "circuitVersion"]) {
    if (typeof domain[field] !== "string" || domain[field].trim().length === 0) {
      return { ok: false, digest: null, missing: [], reason: `domain.${field} must be a non-empty string` };
    }
  }
  const policyHash = normalizeHash(domain.policyHash);
  const receiptCommitment = normalizeHash(domain.receiptCommitment);
  if (!policyHash) return { ok: false, digest: null, missing: [], reason: "domain.policyHash is not a sha-256 hash" };
  if (!receiptCommitment) return { ok: false, digest: null, missing: [], reason: "domain.receiptCommitment is not a sha-256 hash" };

  const canonical = {
    chainId,
    networkDomain: domain.networkDomain,
    protocolVersion: domain.protocolVersion,
    policyHash,
    receiptCommitment,
    circuitVersion: domain.circuitVersion,
  };
  return { ok: true, digest: taggedDigest(DIGEST_TAGS.domain, canonical), missing: [], reason: "domain fully specified", canonical };
}

/* ---------------------------------------------------------- public inputs */

/**
 * Public-input hygiene: witness-class fields may only appear as commitments,
 * hashes, digests, roots or ids. This is the cheapest real privacy control we
 * have without a circuit — it stops the envelope from becoming a leak.
 */
export function publicInputsHygiene(publicInputs) {
  const violations = [];
  const walk = (value, path) => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}[${i}]`));
      return;
    }
    for (const [key, v] of Object.entries(value)) {
      const here = path ? `${path}.${key}` : key;
      if (WITNESS_COMMITMENT_KEY_RE.test(key)) {
        if (!HASH_SUFFIX_RE.test(key)) {
          violations.push({ path: here, reason: "witness-class field in public inputs without a commitment/hash suffix" });
        } else if (v && typeof v === "object" && "blinding" in v) {
          violations.push({ path: `${here}.blinding`, reason: "witness blinding must never be published in public inputs" });
        } else if (v && typeof v === "object" && v.scheme === WITNESS_COMMITMENT_SCHEME && v.blindingBits === 128 && normalizeHash(v.digest)) {
          // A blinded commitment is the one legal witness-class shape.
        } else {
          violations.push({ path: here, reason: "witness-class commitment must use CG-ZK/1/BLIND-128 (128-bit secret blinding)" });
        }
      }
      walk(v, here);
    }
  };
  if (publicInputs === null || typeof publicInputs !== "object" || Array.isArray(publicInputs)) {
    return { ok: false, violations: [{ path: "", reason: "public inputs must be an object" }] };
  }
  walk(publicInputs, "");
  return { ok: violations.length === 0, violations };
}

export const GRANULARITY_LEVELS = Object.freeze({
  RAW: "RAW",
  PRED: "PRED",
  COMMIT: "COMMIT",
  HIDE: "HIDE",
  PER_ROLE: "PER_ROLE",
});

const FULL_PRIVATE_HIDDEN = Object.freeze([
  ["limitCommitment", (k) => /^limitCommitment$/i.test(k)],
  ["spend amount", (k) => /^(spendAmount|spend|amount|value)$/i.test(k)],
  ["counterparty", (k) => /^counterparty/i.test(k) && !/(Commitment|Hash|Predicate)$/i.test(k)],
  ["identity", (k) => /^(identity|principalIdentity|agentIdentity)$/i.test(k)],
  ["execution evidence root", (k) => /^(evidenceRoot|executionEvidenceRoot)$/i.test(k)],
  ["delegation depth", (k) => /^delegationDepth$/i.test(k)],
]);

const SELECTIVE_HIDDEN = Object.freeze([
  ["identity", (k) => /^(identity|principalIdentity|agentIdentity)$/i.test(k)],
]);

const DISCLOSURE_FORMS = new Set(["RAW", "PREDICATE", "COMMITMENT", "RANGE", "ABSENT"]);
const DISCLOSURE_ROLES = new Set(["OWNER", "COUNTERPARTY", "ACCOUNTANT", "AUDITOR", "AUDITOR_REVIEWER", "NETWORK", "CORE_GUARD", "REGULATOR"]);

export function validateGranularity(proofFamily, privacyMode, publicInputs, disclosures = []) {
  const family = getProofFamily(proofFamily);
  if (!family) return { ok: false, code: "FAMILY_UNKNOWN", reason: "proofFamily is not registered" };
  if (!getPrivacyMode(privacyMode)) return { ok: false, code: "PRIVACY_MODE_UNKNOWN", reason: "privacyMode is not registered" };
  if (!publicInputs || typeof publicInputs !== "object" || Array.isArray(publicInputs)) {
    return { ok: false, code: "GRANULARITY_INVALID", reason: "public inputs must be an object" };
  }
  if (publicInputs.claimPredicate !== family.publicClaim) {
    return { ok: false, code: "GRANULARITY_INVALID", reason: `claimPredicate must be exactly ${JSON.stringify(family.publicClaim)}` };
  }

  const hiddenFields = privacyMode === "FULL_PRIVATE_EXECUTION"
    ? FULL_PRIVATE_HIDDEN
    : privacyMode === "SELECTIVE_PRIVACY"
      ? SELECTIVE_HIDDEN
      : [];
  for (const key of Object.keys(publicInputs)) {
    for (const [label, matches] of hiddenFields) {
      if (matches(key)) {
        return { ok: false, code: "GRANULARITY_INVALID", reason: `${label} must be HIDE in ${privacyMode}` };
      }
    }
  }

  const disclosuresDigest = taggedDigest(DIGEST_TAGS.disclosures, Array.isArray(disclosures) ? disclosures : []);
  if (privacyMode === "ADAPTIVE_PRIVACY") {
    if (!Array.isArray(disclosures) || disclosures.length === 0) {
      return { ok: false, code: "GRANULARITY_INVALID", reason: "adaptive privacy requires a resolved disclosure set; default is DENY" };
    }
    for (const entry of disclosures) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return { ok: false, code: "GRANULARITY_INVALID", reason: "each disclosure must be an object" };
      }
      if (!DISCLOSURE_ROLES.has(String(entry.role).toUpperCase())) {
        return { ok: false, code: "GRANULARITY_INVALID", reason: `unknown disclosure role: ${entry.role}` };
      }
      if (typeof entry.field !== "string" || entry.field.length === 0) {
        return { ok: false, code: "GRANULARITY_INVALID", reason: "each disclosure must name a field" };
      }
      if (!DISCLOSURE_FORMS.has(entry.form)) {
        return { ok: false, code: "GRANULARITY_INVALID", reason: `unknown disclosure form: ${entry.form}` };
      }
      if (entry.form === "PREDICATE" && (typeof entry.predicate !== "string" || entry.predicate.length === 0)) {
        return { ok: false, code: "GRANULARITY_INVALID", reason: "PREDICATE disclosures must carry an exact predicate string" };
      }
    }
  }

  return { ok: true, code: null, reason: null, disclosuresDigest };
}

export function publicInputsDigestOf(publicInputs) {
  return taggedDigest(DIGEST_TAGS.publicInputs, publicInputs);
}

/* ---------------------------------------------------------------- envelope */

const ENVELOPE_TOP_FIELDS = Object.freeze([
  "protocol",
  "protocolVersion",
  "proofFamily",
  "privacyMode",
  "proofSystem",
  "domain",
  "domainDigest",
  "publicInputs",
  "publicInputsDigest",
  "disclosures",
  "disclosuresDigest",
  "proof",
]);

export class ZkEnvelopeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ZkEnvelopeError";
    this.code = code;
  }
}

/** Digest of the envelope EXCLUDING the proof bytes and the digest itself. */
export function envelopeDigestOf(envelope) {
  const body = {};
  for (const key of ENVELOPE_TOP_FIELDS) {
    if (key === "proof") continue;
    if (envelope[key] !== undefined) body[key] = envelope[key];
  }
  return taggedDigest(DIGEST_TAGS.envelope, body);
}

/**
 * Seal an envelope. Refuses (throws ZkEnvelopeError) instead of filling a
 * default: no default family, no default privacy mode, no default domain.
 */
export function sealEnvelope({
  proofFamily,
  privacyMode,
  proofSystemId,
  domain,
  publicInputs,
  disclosures = [],
} = {}) {
  if (!getProofFamily(proofFamily)) {
    throw new ZkEnvelopeError("FAMILY_UNKNOWN", "proofFamily must be one of the three registered CG-ZK/1 proof families");
  }
  if (!getPrivacyMode(privacyMode)) {
    throw new ZkEnvelopeError("PRIVACY_MODE_UNKNOWN", "privacyMode must be a registered CG-ZK/1 privacy mode");
  }
  if (!PROOF_SYSTEM_IDS.includes(proofSystemId)) {
    throw new ZkEnvelopeError("PROOF_SYSTEM_UNKNOWN", "proofSystemId must be a registered proof system (registration is not support)");
  }
  const d = domainDigestOf(domain);
  if (!d.ok) throw new ZkEnvelopeError("DOMAIN_INVALID", d.reason);
  const hygiene = publicInputsHygiene(publicInputs);
  if (!hygiene.ok) throw new ZkEnvelopeError("PUBLIC_INPUTS_LEAK", "public inputs carry witness-class fields; refuse to seal");
  const granularity = validateGranularity(proofFamily, privacyMode, publicInputs, disclosures);
  if (!granularity.ok) throw new ZkEnvelopeError(granularity.code, granularity.reason);

  const envelope = {
    protocol: ZK_PROTOCOL_ID,
    protocolVersion: ZK_PROTOCOL_VERSION,
    proofFamily,
    privacyMode,
    proofSystem: { id: proofSystemId, adapterVersion: getProofSystem(proofSystemId).adapterVersion },
    domain: d.canonical,
    domainDigest: d.digest,
    publicInputs,
    publicInputsDigest: publicInputsDigestOf(publicInputs),
    disclosures: Array.isArray(disclosures) ? [...disclosures] : [],
    disclosuresDigest: granularity.disclosuresDigest,
    proof: null,
  };
  envelope.envelopeDigest = envelopeDigestOf(envelope);
  return envelope;
}

/* ------------------------------------------------------------------- gate */

export const VERIFICATION_CODES = Object.freeze({
  ENVELOPE_INVALID: "ENVELOPE_INVALID",
  PROTOCOL_MISMATCH: "PROTOCOL_MISMATCH",
  FAMILY_UNKNOWN: "FAMILY_UNKNOWN",
  PRIVACY_MODE_UNKNOWN: "PRIVACY_MODE_UNKNOWN",
  PROOF_SYSTEM_UNKNOWN: "PROOF_SYSTEM_UNKNOWN",
  DOMAIN_INVALID: "DOMAIN_INVALID",
  DOMAIN_MISMATCH: "DOMAIN_MISMATCH",
  COMMITMENT_MISMATCH: "COMMITMENT_MISMATCH",
  POLICY_MISMATCH: "POLICY_MISMATCH",
  CIRCUIT_VERSION_MISMATCH: "CIRCUIT_VERSION_MISMATCH",
  PROTOCOL_VERSION_MISMATCH: "PROTOCOL_VERSION_MISMATCH",
  PUBLIC_INPUTS_MISMATCH: "PUBLIC_INPUTS_MISMATCH",
  PUBLIC_INPUTS_LEAK: "PUBLIC_INPUTS_LEAK",
  GRANULARITY_INVALID: "GRANULARITY_INVALID",
  DISCLOSURE_DIGEST_MISMATCH: "DISCLOSURE_DIGEST_MISMATCH",
  PROOF_BACKEND_ABSENT: "PROOF_BACKEND_ABSENT",
  LEVEL_UNAVAILABLE: "LEVEL_UNAVAILABLE",
});

/**
 * Fail-closed gate.
 *
 * expectation (all optional, but anything supplied is PINNED):
 *   { chainId, networkDomain, protocolVersion, policyHash, receiptCommitment,
 *     circuitVersion, proofFamily, proofSystemId, privacyMode }
 *
 * Result shape is deliberately two-axis:
 *   bindingVerdict  VERIFIED | INVALID  — is this envelope intact and bound?
 *   proofVerdict    NOT_PROVEN          — always, until a real backend exists
 *   l4Verdict       INCONCLUSIVE        — always, L4 is not claimable
 *   verdict         INVALID | NOT_PROVEN — the only values a caller may gate on
 */
export function verifyEnvelope(envelope, expectation = {}) {
  const checks = {
    envelopeIntegrity: false,
    protocolPinned: false,
    familyRegistered: false,
    privacyModeRegistered: false,
    proofSystemRegistered: false,
    adapterConforms: false,
    domainBound: false,
    domainPinned: false,
    commitmentPinned: false,
    policyPinned: false,
    circuitVersionPinned: false,
    protocolVersionPinned: false,
    publicInputsBound: false,
    publicInputsClean: false,
    granularityValid: false,
    disclosureDigestBound: false,
    proofBackendPresent: false,
  };

  const registeredFamily = (value) => (getProofFamily(value) ? value : null);
  const registeredMode = (value) => (getPrivacyMode(value) ? value : null);
  const registeredSystem = (value) => {
    const id = value && typeof value === "object" ? value.id : value;
    return typeof id === "string" && PROOF_SYSTEM_IDS.includes(id) ? id : null;
  };
  const fail = (code, reason) => ({
    protocol: ZK_PROTOCOL_ID,
    protocolVersion: ZK_PROTOCOL_VERSION,
    protocolStatus: ZK_PROTOCOL_STATUS,
    proofFamily: registeredFamily(envelope && envelope.proofFamily),
    privacyMode: registeredMode(envelope && envelope.privacyMode),
    proofSystem: registeredSystem(envelope && envelope.proofSystem),
    bindingVerdict: "INVALID",
    proofVerdict: "NOT_PROVEN",
    l4Verdict: "INCONCLUSIVE",
    l4Code: VERIFICATION_CODES.LEVEL_UNAVAILABLE,
    verdict: "INVALID",
    zkClaim: "NONE",
    proofBackend: "NOT_BUILT",
    checks,
    code,
    reason,
  });

  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return fail(VERIFICATION_CODES.ENVELOPE_INVALID, "envelope is not an object; fail-closed");
  }
  for (const field of ENVELOPE_TOP_FIELDS) {
    if (field === "proof") continue;
    if (envelope[field] === undefined || envelope[field] === null) {
      return fail(VERIFICATION_CODES.ENVELOPE_INVALID, `envelope is missing required field: ${field}`);
    }
  }
  if (envelope.protocol !== ZK_PROTOCOL_ID) {
    return fail(VERIFICATION_CODES.PROTOCOL_MISMATCH, `envelope protocol is not ${ZK_PROTOCOL_ID}`);
  }
  if (typeof envelope.envelopeDigest !== "string") {
    return fail(VERIFICATION_CODES.ENVELOPE_INVALID, "envelopeDigest is missing");
  }
  if (normalizeHash(envelope.envelopeDigest) === null) {
    return fail(VERIFICATION_CODES.ENVELOPE_INVALID, "envelopeDigest is malformed");
  }
  checks.envelopeIntegrity = envelopeDigestOf(envelope) === normalizeHash(envelope.envelopeDigest);
  if (!checks.envelopeIntegrity) {
    return fail(VERIFICATION_CODES.ENVELOPE_INVALID, "envelopeDigest does not recompute; envelope was modified after sealing");
  }

  checks.protocolPinned = envelope.protocolVersion === ZK_PROTOCOL_VERSION;
  if (!checks.protocolPinned) {
    return fail(VERIFICATION_CODES.PROTOCOL_VERSION_MISMATCH, "envelope protocolVersion is not the pinned protocol version");
  }

  checks.familyRegistered = Boolean(getProofFamily(envelope.proofFamily));
  if (!checks.familyRegistered) {
    return fail(VERIFICATION_CODES.FAMILY_UNKNOWN, "proofFamily is not a registered CG-ZK/1 family");
  }
  checks.privacyModeRegistered = Boolean(getPrivacyMode(envelope.privacyMode));
  if (!checks.privacyModeRegistered) {
    return fail(VERIFICATION_CODES.PRIVACY_MODE_UNKNOWN, "privacyMode is not a registered CG-ZK/1 mode");
  }

  const systemId = envelope.proofSystem && envelope.proofSystem.id;
  const conformance = proofSystemConformance(systemId);
  checks.proofSystemRegistered = conformance.registered;
  if (!checks.proofSystemRegistered) {
    return fail(VERIFICATION_CODES.PROOF_SYSTEM_UNKNOWN, "proofSystem.id is not registered; registration is not support");
  }
  checks.adapterConforms = conformance.conforms === true;

  const domain = domainDigestOf(envelope.domain);
  if (!domain.ok) {
    return fail(VERIFICATION_CODES.DOMAIN_INVALID, domain.reason);
  }
  checks.domainBound = domain.digest === normalizeHash(envelope.domainDigest);
  if (!checks.domainBound) {
    return fail(VERIFICATION_CODES.DOMAIN_INVALID, "domainDigest does not recompute from the declared domain");
  }

  const hygiene = publicInputsHygiene(envelope.publicInputs);
  checks.publicInputsClean = hygiene.ok;
  if (!hygiene.ok) {
    return fail(VERIFICATION_CODES.PUBLIC_INPUTS_LEAK, `public inputs carry witness-class fields: ${hygiene.violations.map((v) => v.path).join(", ")}`);
  }
  checks.publicInputsBound = publicInputsDigestOf(envelope.publicInputs) === normalizeHash(envelope.publicInputsDigest);
  if (!checks.publicInputsBound) {
    return fail(VERIFICATION_CODES.PUBLIC_INPUTS_MISMATCH, "publicInputsDigest does not recompute");
  }

  const granularity = validateGranularity(envelope.proofFamily, envelope.privacyMode, envelope.publicInputs, envelope.disclosures);
  checks.granularityValid = granularity.ok;
  if (!granularity.ok) {
    return fail(granularity.code, granularity.reason);
  }
  checks.disclosureDigestBound = normalizeHash(envelope.disclosuresDigest) === granularity.disclosuresDigest;
  if (!checks.disclosureDigestBound) {
    return fail(VERIFICATION_CODES.DISCLOSURE_DIGEST_MISMATCH, "disclosuresDigest does not recompute; resolved disclosure set was widened after sealing");
  }

  // Cross-chain / cross-context replay protection: any supplied expectation is
  // an identity pin. A proof for another chain or another receipt is INVALID,
  // never "probably fine".
  const pin = (field, expect, actual, code, label) => {
    if (expect === undefined || expect === null) return null;
    const normalizedExpect = code === VERIFICATION_CODES.POLICY_MISMATCH || code === VERIFICATION_CODES.COMMITMENT_MISMATCH
      ? normalizeHash(expect)
      : expect;
    const normalizedActual = code === VERIFICATION_CODES.POLICY_MISMATCH || code === VERIFICATION_CODES.COMMITMENT_MISMATCH
      ? normalizeHash(actual)
      : actual;
    if (normalizedExpect !== normalizedActual) return fail(code, `${label} does not match the pinned expectation; replay refused`);
    return true;
  };

  const c1 = pin("chainId", expectation.chainId, envelope.domain.chainId, VERIFICATION_CODES.DOMAIN_MISMATCH, "chainId");
  if (c1 && c1.verdict === "INVALID") return c1;
  const c2 = pin("networkDomain", expectation.networkDomain, envelope.domain.networkDomain, VERIFICATION_CODES.DOMAIN_MISMATCH, "networkDomain");
  if (c2 && c2.verdict === "INVALID") return c2;
  checks.domainPinned = true;

  const c3 = pin("receiptCommitment", expectation.receiptCommitment, envelope.domain.receiptCommitment, VERIFICATION_CODES.COMMITMENT_MISMATCH, "receiptCommitment");
  if (c3 && c3.verdict === "INVALID") return c3;
  checks.commitmentPinned = true;

  const c4 = pin("policyHash", expectation.policyHash, envelope.domain.policyHash, VERIFICATION_CODES.POLICY_MISMATCH, "policyHash");
  if (c4 && c4.verdict === "INVALID") return c4;
  checks.policyPinned = true;

  const c5 = pin("circuitVersion", expectation.circuitVersion, envelope.domain.circuitVersion, VERIFICATION_CODES.CIRCUIT_VERSION_MISMATCH, "circuitVersion");
  if (c5 && c5.verdict === "INVALID") return c5;
  checks.circuitVersionPinned = true;

  const c6 = pin("protocolVersion", expectation.protocolVersion, envelope.domain.protocolVersion, VERIFICATION_CODES.PROTOCOL_VERSION_MISMATCH, "domain.protocolVersion");
  if (c6 && c6.verdict === "INVALID") return c6;
  checks.protocolVersionPinned = true;

  if (expectation.proofFamily !== undefined && expectation.proofFamily !== envelope.proofFamily) {
    return fail(VERIFICATION_CODES.FAMILY_UNKNOWN, "proofFamily does not match the pinned expectation");
  }
  if (expectation.proofSystemId !== undefined && expectation.proofSystemId !== systemId) {
    return fail(VERIFICATION_CODES.PROOF_SYSTEM_UNKNOWN, "proofSystem does not match the pinned expectation");
  }
  if (expectation.privacyMode !== undefined && expectation.privacyMode !== envelope.privacyMode) {
    return fail(VERIFICATION_CODES.PRIVACY_MODE_UNKNOWN, "privacyMode does not match the pinned expectation");
  }

  // From here the envelope is intact and BOUND. This gate still evaluates no
  // proof: the scoped range backend in sigma-range.mjs is separate and is not
  // consumed here, so the aggregate proof verdict stays NOT_PROVEN.
  checks.proofBackendPresent = envelope.proof !== null
    && typeof envelope.proof === "object"
    && Object.keys(envelope.proof).length > 0
    && checks.adapterConforms;

  return {
    protocol: ZK_PROTOCOL_ID,
    protocolVersion: ZK_PROTOCOL_VERSION,
    protocolStatus: ZK_PROTOCOL_STATUS,
    proofFamily: envelope.proofFamily,
    privacyMode: envelope.privacyMode,
    proofSystem: systemId,
    domainDigest: normalizeHash(envelope.domainDigest),
    envelopeDigest: normalizeHash(envelope.envelopeDigest),
    bindingVerdict: "VERIFIED",
    proofVerdict: "NOT_PROVEN",
    l4Verdict: "INCONCLUSIVE",
    l4Code: VERIFICATION_CODES.LEVEL_UNAVAILABLE,
    verdict: "NOT_PROVEN",
    zkClaim: "NONE",
    proofBackend: "NOT_BUILT",
    checks,
    code: VERIFICATION_CODES.PROOF_BACKEND_ABSENT,
    reason: checks.proofBackendPresent
      ? "envelope is bound, but the envelope gate consumes no proof backend; ZK claim stays NONE"
      : "envelope is intact and bound to its receipt, policy, chain domain and circuit version; the envelope gate consumes no proof backend, so nothing is proven about privacy or execution",
  };
}

/* ------------------------------------------------------------ leak probing */

/**
 * Leak probe used by tests and CI tooling: given a payload (an envelope, an
 * error object, a log line, a receipt) and a set of witness sentinels, report
 * every occurrence with the surface it appeared on. It is a detector, not a
 * guarantee — a system that says "private" while leaking through errors is not
 * private, so this check exists as a first-class test surface.
 */
export function scanForWitnessLeak(payload, sentinels = []) {
  const needles = (Array.isArray(sentinels) ? sentinels : [])
    .filter((s) => typeof s === "string" && s.length > 0);

  const normalize = (text) => String(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u00ad]/g, "")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

  const representations = (needle) => {
    const out = new Set([normalize(needle)]);
    const bytes = Buffer.from(needle, "utf8");
    out.add(normalize(bytes.toString("hex")));
    out.add(normalize(`0x${bytes.toString("hex")}`));
    out.add(normalize(bytes.toString("base64")));
    out.add(normalize(bytes.toString("base64url")));
    out.add(normalize(encodeURIComponent(needle)));
    out.add(normalize(encodeURIComponent(needle).toUpperCase()));
    return [...out].filter((s) => s.length > 0);
  };

  const numbers = needles
    .map((n) => n.replace(/[\s,_]/g, ""))
    .filter((n) => /^\d+$/.test(n))
    .map((n) => Number(n));

  const strings = [];
  const values = [];
  const seen = new WeakSet();
  const collect = (value) => {
    if (typeof value === "string") {
      strings.push(value);
      values.push(value);
      return;
    }
    if (value === null || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);

    if (value instanceof Error || (typeof value.message === "string" && typeof value.stack === "string")) {
      strings.push(value.message, value.stack);
      if (value.cause !== undefined) collect(value.cause);
    }
    if (typeof value.toJSON === "function") {
      try {
        const serialized = value.toJSON();
        strings.push(canonicalJson(serialized));
        collect(serialized);
      } catch {
        strings.push("[toJSON failed]");
      }
    }
    if (Array.isArray(value)) {
      value.forEach(collect);
      return;
    }
    for (const [key, val] of Object.entries(value)) {
      strings.push(key);
      collect(val);
    }
  };
  collect(payload);

  let canonical = "";
  let inspected = "";
  try { canonical = canonicalJson(payload); } catch { canonical = "[unserializable]"; }
  try { inspected = inspect(payload, { depth: null, breakLength: Infinity, customInspect: true }); } catch { inspected = "[uninspectable]"; }

  const norm = [canonical, inspected, strings.join(""), values.join("")].map(normalize);
  const compact = (t) => t.replace(/[^a-z0-9]/g, "");
  const haystacks = [...norm, ...norm.map(compact)];
  const hits = [];
  const seenSentinels = new Set();
  const addHit = (sentinel, at, surface) => {
    if (seenSentinels.has(sentinel)) return;
    seenSentinels.add(sentinel);
    hits.push({ sentinel, at, surface });
  };
  for (const [surface, haystack] of haystacks.entries()) {
    for (const needle of needles) {
      const forms = representations(needle);
      const compactNeedle = compact(normalize(needle));
      if (compactNeedle.length >= 8) forms.push(compactNeedle);
      for (const form of forms) {
        let from = 0;
        for (;;) {
          const at = haystack.indexOf(form, from);
          if (at === -1) break;
          addHit(needle, at, surface);
          from = at + form.length;
        }
      }
    }
    if (numbers.length > 0) {
      const numberRe = /\d[\d,._\s]*(?:e[+-]?\d+)?/gi;
      for (const match of haystack.matchAll(numberRe)) {
        const value = Number(match[0].replace(/[\s,_]/g, ""));
        if (numbers.includes(value)) {
          addHit(String(value), match.index, surface);
        }
      }
    }
  }
  return { ok: hits.length === 0, hits };
}
