import { createHash } from "node:crypto";
import { canonicalize } from "@coreguard/canonical";

/**
 * Generic, partner-neutral fail-closed commitment verification primitives.
 *
 * Canonicalization profile: project CGEP/1 canonicalize() bytes (UTF-8), as
 * implemented by @coreguard/canonical. NOT a claim of RFC 8785 compliance.
 * RFC8785_NOT_VERIFIED.
 */
export const DIGEST_ALGORITHM = "SHA-256";
export const DIGEST_PREFIX = "sha256:";
const SHA256_RE = /^sha256:[a-f0-9]{64}$/;

function isNonEmptyString(v) {
  return typeof v === "string" && v.length > 0;
}

function isObjectRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function sha256Digest(bytes) {
  return DIGEST_PREFIX + createHash("sha256").update(bytes).digest("hex");
}

export function digestCanonicalValue(value) {
  // canonicalize() throws on unsupported/ambiguous values (fail closed).
  const canonical = canonicalize(value);
  return { digest: sha256Digest(Buffer.from(canonical, "utf8")), canonical };
}

export function isValidSha256Digest(value) {
  return typeof value === "string" && SHA256_RE.test(value);
}

/**
 * Fail-closed artifact commitment check.
 * Receiver-expected digest MUST be independently supplied (not derived from evidence).
 * Inputs are not mutated.
 */
export function verifyArtifactCommitment(input) {
  if (!isObjectRecord(input)) return { ok: false, reason: "INPUT_INVALID" };
  const { artifact, declaredDigest, expectedDigest, digestAlgorithm = DIGEST_ALGORITHM } = input;

  if (digestAlgorithm !== DIGEST_ALGORITHM) return { ok: false, reason: "UNSUPPORTED_DIGEST_ALGORITHM" };

  if (expectedDigest === undefined || expectedDigest === null || expectedDigest === "") {
    return { ok: false, reason: "EXPECTED_ARTIFACT_DIGEST_MISSING" };
  }
  if (!isValidSha256Digest(expectedDigest)) {
    return { ok: false, reason: "EXPECTED_ARTIFACT_DIGEST_INVALID" };
  }

  if (declaredDigest === undefined || declaredDigest === null || declaredDigest === "") {
    return { ok: false, reason: "DECLARED_ARTIFACT_DIGEST_MISSING" };
  }
  if (!isValidSha256Digest(declaredDigest)) {
    return { ok: false, reason: "DECLARED_ARTIFACT_DIGEST_INVALID" };
  }

  let computed;
  try {
    computed = digestCanonicalValue(artifact).digest;
  } catch {
    return { ok: false, reason: "ARTIFACT_DIGEST_COMPUTATION_FAILED" };
  }

  if (computed !== declaredDigest) {
    return { ok: false, reason: "DECLARED_ARTIFACT_DIGEST_MISMATCH", computedDigest: computed };
  }
  if (computed !== expectedDigest || declaredDigest !== expectedDigest) {
    return { ok: false, reason: "EXPECTED_ARTIFACT_DIGEST_MISMATCH", computedDigest: computed };
  }
  return { ok: true, reason: "ARTIFACT_DIGEST_MATCH", computedDigest: computed };
}

/**
 * Fail-closed three-way actor identity binding.
 * Generic names: evidenceActorId / receiverExpectedActorId / authorityActorId.
 * (Mapping: "preparer" is one domain-specific actor role.)
 */
export function verifyActorIdentityBinding(input) {
  if (!isObjectRecord(input)) return { ok: false, reason: "INPUT_INVALID" };
  const { evidenceActorId, receiverExpectedActorId, authorityActorId } = input;

  if (!isNonEmptyString(receiverExpectedActorId)) {
    return { ok: false, reason: missingOrInvalidReason(receiverExpectedActorId, "EXPECTED_ACTOR_ID") };
  }
  if (!isNonEmptyString(evidenceActorId)) {
    return { ok: false, reason: missingOrInvalidReason(evidenceActorId, "EVIDENCE_ACTOR_ID") };
  }
  if (!isNonEmptyString(authorityActorId)) {
    return { ok: false, reason: missingOrInvalidReason(authorityActorId, "AUTHORITY_ACTOR_ID") };
  }

  if (evidenceActorId !== receiverExpectedActorId) return { ok: false, reason: "ACTOR_ID_MISMATCH" };
  if (authorityActorId !== receiverExpectedActorId) return { ok: false, reason: "ACTOR_ID_MISMATCH" };
  return { ok: true, reason: "ACTOR_ID_MATCH" };
}

function missingOrInvalidReason(value, field) {
  if (value === undefined || value === null || value === "") return `${field}_MISSING`;
  return `${field}_INVALID`;
}
