/**
 * index.mjs — CG-HOLD/1, accountable hold lifecycle.
 *
 * Status: offline prototype with persistence and a timer.
 * - Persistence is a JSON file when storePath is set.
 * - The timer calls escalateExpired on an interval.
 * - The lifecycle is still not integrated into agent-gate decisions.
 * - Automatic expiry and human escalation are not production features.
 */

import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign as edSign, verify as edVerify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const HOLD_LIFECYCLE_VERSION = "CG-HOLD/1";
export const HOLD_STATES = Object.freeze(["ACTIVE", "EXPIRED", "ESCALATED", "CLOSED", "RELEASED", "REFUNDED"]);
export const HOLD_APPROVAL_DOMAIN = "CGEP/1:HOLD_APPROVAL";
export const HOLD_APPROVAL_VERSION = "CG-HOLD/1";
export const HOLD_APPROVAL_ACTIONS = Object.freeze(["RELEASE", "CLOSE", "REFUND", "ACK_ESCALATION", "ROTATE_KEY", "REVOKE_KEY", "BIND_IDENTITY", "REATTEST_IDENTITY", "REVOKE_IDENTITY"]);
export const HOLD_AUTHORITY_ROLES = Object.freeze(["OWNER", "BACKUP"]);
export const HOLD_KEY_STATUSES = Object.freeze(["ACTIVE", "ROTATED", "REVOKED"]);
export const HOLD_IDENTITY_DOMAIN = "CGEP/1:HOLD_IDENTITY";
export const HOLD_IDENTITY_VERSION = "CG-HOLD/1";
export const HOLD_IDENTITY_SCHEME = "CG-HOLD/1:IDENTITY1";
export const HOLD_IDENTITY_ASSURANCES = Object.freeze(["DECLARED", "ATTESTED", "VERIFIED"]);
export const HOLD_IDENTITY_ACCEPTED_ASSURANCES = Object.freeze(["ATTESTED", "VERIFIED"]);
const APPROVAL_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function holdReceiptId(input) {
  return `hold_${createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 20)}`;
}

/**
 * Canonical digest for a hold approval. The signed message binds the actor,
 * the hold, the action (and disposition / escalation event when relevant),
 * the reason, and the validity window. A signature cannot be replayed on a
 * different hold, action, disposition, reason, or after expiresAt.
 */
export function holdApprovalDigest({
  action = null,
  holdId = null,
  actorId = null,
  keyId = null,
  role = null,
  newKeyId = null,
  disposition = null,
  eventId = null,
  reason = null,
  issuedAt = null,
  expiresAt = null,
  identityBindingId = null,
  claimDigest = null,
} = {}) {
  const payload = {
    domain: HOLD_APPROVAL_DOMAIN,
    version: HOLD_APPROVAL_VERSION,
    action,
    holdId,
    actorId,
    keyId,
    role,
    newKeyId,
    disposition,
    eventId,
    reason,
    issuedAt,
    expiresAt,
  };
  if (identityBindingId !== null) payload.identityBindingId = identityBindingId;
  if (claimDigest !== null) payload.claimDigest = claimDigest;
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Stable key id for a hold authority key: sha256 over the SPKI DER bytes of
 * the Ed25519 public key, prefixed with "sha256:". Accepts a PEM public key,
 * a PEM private key, or a KeyObject. The key id is bound into approvals and
 * key-change events so a revoked or rotated key has no ambiguity.
 */
export function holdKeyId(publicKey) {
  if (!publicKey) {
    throw new TypeError("holdKeyId: public key is required");
  }
  let key;
  try {
    key = createPublicKey(publicKey);
  } catch {
    throw new TypeError("holdKeyId: must be an Ed25519 SPKI PEM public key or KeyObject");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new TypeError("holdKeyId: must be an Ed25519 SPKI PEM public key or KeyObject");
  }
  const der = key.export({ type: "spki", format: "der" });
  return `sha256:${createHash("sha256").update(der).digest("hex")}`;
}

/**
 * Sign a hold approval with an Ed25519 private key (PEM KeyObject or PEM
 * string). Returns the `authority` object accepted by releaseHold, closeHold
 * and acknowledgeEscalation. Production callers should sign outside the
 * hold process (KMS / hardware key); this helper is the reference signer.
 */
export function signHoldApproval({
  action,
  holdId,
  actorId,
  disposition = null,
  eventId = null,
  reason = null,
  issuedAt,
  expiresAt,
  privateKey,
  role = null,
  newPublicKey = null,
  newKeyId = null,
  identityBindingId = null,
  claimDigest = null,
} = {}) {
  if (!HOLD_APPROVAL_ACTIONS.includes(action)) {
    throw new TypeError(`signHoldApproval: action must be one of ${HOLD_APPROVAL_ACTIONS.join(", ")}`);
  }
  const keyChangeAction = action === "ROTATE_KEY" || action === "REVOKE_KEY";
  const identityAdminAction = action === "BIND_IDENTITY" || action === "REATTEST_IDENTITY" || action === "REVOKE_IDENTITY";
  const roleScopedAction = keyChangeAction || identityAdminAction;
  if (roleScopedAction) {
    if (!HOLD_AUTHORITY_ROLES.includes(role)) {
      throw new TypeError(`signHoldApproval: role must be one of ${HOLD_AUTHORITY_ROLES.join(", ")} for ${action}`);
    }
    if (disposition !== null || eventId !== null) {
      throw new TypeError(`signHoldApproval: disposition/eventId are not valid for ${action}`);
    }
  } else if (role !== null) {
    throw new TypeError("signHoldApproval: role is only valid for ROTATE_KEY, REVOKE_KEY, BIND_IDENTITY, REATTEST_IDENTITY and REVOKE_IDENTITY");
  }
  if ((identityBindingId === null) !== (claimDigest === null)) {
    throw new TypeError("signHoldApproval: identityBindingId and claimDigest must be provided together");
  }
  if (identityBindingId !== null && (typeof identityBindingId !== "string" || identityBindingId.length === 0)) {
    throw new TypeError("signHoldApproval: identityBindingId must be a non-empty string");
  }
  if (claimDigest !== null && (typeof claimDigest !== "string" || claimDigest.length === 0)) {
    throw new TypeError("signHoldApproval: claimDigest must be a non-empty string");
  }
  if (action === "ROTATE_KEY") {
    if (!newPublicKey && !newKeyId) {
      throw new TypeError("signHoldApproval: newPublicKey is required for ROTATE_KEY");
    }
    const derivedNewKeyId = newPublicKey ? holdKeyId(newPublicKey) : newKeyId;
    if (newKeyId !== null && newPublicKey !== null && newKeyId !== derivedNewKeyId) {
      throw new TypeError("signHoldApproval: newKeyId does not match newPublicKey");
    }
    newKeyId = derivedNewKeyId;
  } else if (newPublicKey !== null || newKeyId !== null) {
    throw new TypeError("signHoldApproval: newPublicKey/newKeyId is only valid for ROTATE_KEY");
  }
  if (typeof holdId !== "string" || holdId.length === 0) throw new TypeError("signHoldApproval: holdId is required");
  if (typeof actorId !== "string" || actorId.length === 0) throw new TypeError("signHoldApproval: actorId is required");
  if (typeof issuedAt !== "string" || Number.isNaN(Date.parse(issuedAt))) {
    throw new TypeError("signHoldApproval: issuedAt must be an ISO instant");
  }
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) {
    throw new TypeError("signHoldApproval: expiresAt must be an ISO instant");
  }
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) {
    throw new RangeError("signHoldApproval: expiresAt must be after issuedAt");
  }
  if (!privateKey) throw new TypeError("signHoldApproval: privateKey is required");
  const keyId = holdKeyId(privateKey);
  const identityFields = identityBindingId !== null ? { identityBindingId, claimDigest } : {};
  const digest = holdApprovalDigest({ action, holdId, actorId, keyId, role, newKeyId, disposition, eventId, reason, issuedAt, expiresAt, ...identityFields });
  const signature = edSign(null, Buffer.from(digest, "utf8"), privateKey).toString("hex");
  return { actorId, keyId, issuedAt, expiresAt, signature, ...identityFields };
}

/**
 * Canonical digest for an identity claim. It binds the attester, actor id,
 * role, verified subject, authority key id, provider/assurance/evidence digest,
 * and the hold (or hold request digest before the hold id exists).
 */
export function identityClaimDigest({
  attesterId = null,
  actorId = null,
  role = null,
  subjectId = null,
  keyId = null,
  provider = null,
  assurance = null,
  evidenceDigest = null,
  holdId = null,
  requestDigest = null,
  requestNonce = null,
  issuedAt = null,
  expiresAt = null,
} = {}) {
  const payload = {
    domain: HOLD_IDENTITY_DOMAIN,
    version: HOLD_IDENTITY_VERSION,
    attesterId,
    actorId,
    role,
    subjectId,
    keyId,
    provider,
    assurance,
    evidenceDigest,
    holdId,
    requestDigest,
    requestNonce,
    issuedAt,
    expiresAt,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Digest of a hold creation request before holdId exists. Identity claims used
 * at createHold are signed over this digest, so a claim cannot be replayed on
 * another job, amount, owner/backup id, key, expiry or application. The
 * caller-supplied requestNonce is unique per request and is included here and
 * in the signed identity claim so an identical later request cannot reuse it.
 */
export function holdRequestDigest({
  jobId = null,
  amountCents = null,
  ownerId = null,
  backupOwnerId = null,
  expiresAt = null,
  escalationAt = null,
  applicationId = null,
  ownerPublicKey = null,
  backupOwnerPublicKey = null,
  requestNonce = null,
  nonce = null,
} = {}) {
  if (requestNonce !== null && nonce !== null && requestNonce !== nonce) {
    throw new TypeError("holdRequestDigest: requestNonce and nonce disagree");
  }
  const resolvedNonce = requestNonce ?? nonce;
  if (typeof resolvedNonce !== "string" || resolvedNonce.trim().length === 0) {
    throw new TypeError("holdRequestDigest: requestNonce is required");
  }
  const payload = {
    domain: "CGEP/1:HOLD_REQUEST",
    version: HOLD_IDENTITY_VERSION,
    jobId,
    amountCents,
    ownerId,
    backupOwnerId,
    ownerKeyId: ownerPublicKey ? holdKeyId(ownerPublicKey) : null,
    backupKeyId: backupOwnerPublicKey ? holdKeyId(backupOwnerPublicKey) : null,
    expiresAt,
    escalationAt: escalationAt ?? expiresAt ?? null,
    applicationId,
    requestNonce: resolvedNonce,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Reference signer for an identity claim (the offline stand-in for a WebAuthn
 * or SSO verifier). The attester private key signs a claim that an external
 * verifier already checked the human subject and key possession. The hold
 * lifecycle verifies this claim against its configured attester allowlist.
 */
export function signIdentityClaim({
  attesterId,
  actorId,
  role,
  subjectId,
  publicKey = null,
  keyId = null,
  provider = "attester",
  assurance = "ATTESTED",
  evidenceDigest,
  holdId = null,
  requestDigest = null,
  requestNonce = null,
  nonce = null,
  issuedAt,
  expiresAt,
  privateKey,
} = {}) {
  if (typeof attesterId !== "string" || attesterId.length === 0) throw new TypeError("signIdentityClaim: attesterId is required");
  if (typeof actorId !== "string" || actorId.length === 0) throw new TypeError("signIdentityClaim: actorId is required");
  if (!HOLD_AUTHORITY_ROLES.includes(role)) {
    throw new TypeError(`signIdentityClaim: role must be one of ${HOLD_AUTHORITY_ROLES.join(", ")}`);
  }
  if (typeof subjectId !== "string" || subjectId.length === 0) throw new TypeError("signIdentityClaim: subjectId is required");
  if (!HOLD_IDENTITY_ACCEPTED_ASSURANCES.includes(assurance)) {
    throw new TypeError(`signIdentityClaim: assurance must be one of ${HOLD_IDENTITY_ACCEPTED_ASSURANCES.join(", ")}`);
  }
  if (typeof provider !== "string" || provider.length === 0) throw new TypeError("signIdentityClaim: provider is required");
  if (typeof evidenceDigest !== "string" || evidenceDigest.length === 0) throw new TypeError("signIdentityClaim: evidenceDigest is required");
  const hasHoldId = typeof holdId === "string" && holdId.length > 0;
  const hasRequestDigest = typeof requestDigest === "string" && requestDigest.length > 0;
  if (hasHoldId === hasRequestDigest) {
    throw new TypeError("signIdentityClaim: exactly one of holdId or requestDigest is required");
  }
  if (requestNonce !== null && nonce !== null && requestNonce !== nonce) {
    throw new TypeError("signIdentityClaim: requestNonce and nonce disagree");
  }
  const resolvedNonce = requestNonce ?? nonce;
  if (hasRequestDigest && (typeof resolvedNonce !== "string" || resolvedNonce.trim().length === 0)) {
    throw new TypeError("signIdentityClaim: requestNonce is required with requestDigest");
  }
  if (hasHoldId && resolvedNonce !== null && resolvedNonce !== undefined) {
    throw new TypeError("signIdentityClaim: requestNonce is only valid with requestDigest");
  }
  if (typeof issuedAt !== "string" || Number.isNaN(Date.parse(issuedAt))) {
    throw new TypeError("signIdentityClaim: issuedAt must be an ISO instant");
  }
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) {
    throw new TypeError("signIdentityClaim: expiresAt must be an ISO instant");
  }
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) {
    throw new RangeError("signIdentityClaim: expiresAt must be after issuedAt");
  }
  if (!privateKey) throw new TypeError("signIdentityClaim: privateKey is required");
  if (!publicKey && !keyId) throw new TypeError("signIdentityClaim: publicKey (or keyId) is required");
  const derivedKeyId = publicKey ? holdKeyId(publicKey) : keyId;
  if (typeof derivedKeyId !== "string" || derivedKeyId.length === 0) {
    throw new TypeError("signIdentityClaim: keyId is required");
  }
  if (publicKey && keyId !== null && keyId !== derivedKeyId) {
    throw new TypeError("signIdentityClaim: keyId does not match publicKey");
  }
  const payload = {
    attesterId,
    actorId,
    role,
    subjectId,
    keyId: derivedKeyId,
    provider,
    assurance,
    evidenceDigest,
    holdId: hasHoldId ? holdId : null,
    requestDigest: hasRequestDigest ? requestDigest : null,
    requestNonce: hasRequestDigest ? resolvedNonce : null,
    issuedAt,
    expiresAt,
  };
  const digest = identityClaimDigest(payload);
  const signature = edSign(null, Buffer.from(digest, "utf8"), privateKey).toString("hex");
  return { ...payload, signature };
}

function validateHoldPublicKey(label, pem) {
  if (pem === null || pem === undefined) return null;
  if (typeof pem !== "string" || pem.trim().length === 0) {
    throw new TypeError(`${label} must be an Ed25519 SPKI PEM public key`);
  }
  let key;
  try {
    key = createPublicKey(pem);
  } catch {
    throw new TypeError(`${label} must be an Ed25519 SPKI PEM public key`);
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new TypeError(`${label} must be an Ed25519 SPKI PEM public key`);
  }
  return pem;
}

function keyEntry(publicKeyPem, { registeredAt = null, addedBy = null } = {}) {
  return {
    keyId: holdKeyId(publicKeyPem),
    publicKey: publicKeyPem,
    status: "ACTIVE",
    registeredAt,
    addedBy,
    endedAt: null,
    endedBy: null,
    reason: null,
  };
}

function buildAuthorityKeys(ownerPublicKey, backupOwnerPublicKey, registeredAt = null) {
  return {
    OWNER: ownerPublicKey ? [keyEntry(ownerPublicKey, { registeredAt })] : [],
    BACKUP: backupOwnerPublicKey ? [keyEntry(backupOwnerPublicKey, { registeredAt })] : [],
  };
}

function activeAuthorityKey(hold, role) {
  const entries = hold.authorityKeys?.[role] ?? [];
  return entries.find((entry) => entry.status === "ACTIVE") ?? null;
}

function approvalIdentityFieldsFor(hold, authority) {
  if (hold.identityScheme !== HOLD_IDENTITY_SCHEME) return {};
  const signerRole = authority?.actorId === hold.ownerId ? "OWNER" : "BACKUP";
  const binding = hold.identityBindings?.[signerRole] ?? null;
  if (!binding || !binding.bindingId || !binding.claimDigest) return {};
  return { identityBindingId: binding.bindingId, claimDigest: binding.claimDigest };
}

function unboundIdentityBinding(role, actorId = null, keyId = null) {
  return {
    bindingId: null,
    role,
    actorId,
    keyId,
    status: "UNBOUND",
    subjectId: null,
    provider: null,
    assurance: null,
    evidenceDigest: null,
    claimDigest: null,
    attesterId: null,
    requestNonce: null,
    issuedAt: null,
    expiresAt: null,
    boundAt: null,
    endedAt: null,
    endedBy: null,
    reason: null,
    claim: null,
  };
}

function verifiedIdentityBinding({ holdId, role, actorId, keyId, claim, boundAt }) {
  const claimDigest = identityClaimDigest({
    attesterId: claim.attesterId,
    actorId: claim.actorId,
    role: claim.role,
    subjectId: claim.subjectId,
    keyId: claim.keyId,
    provider: claim.provider,
    assurance: claim.assurance,
    evidenceDigest: claim.evidenceDigest,
    holdId: claim.holdId ?? null,
    requestDigest: claim.requestDigest ?? null,
    requestNonce: claim.requestNonce ?? null,
    issuedAt: claim.issuedAt,
    expiresAt: claim.expiresAt,
  });
  const bindingId = `idb_${createHash("sha256")
    .update(JSON.stringify({ holdId, role, actorId, subjectId: claim.subjectId, keyId, claimDigest }))
    .digest("hex")
    .slice(0, 20)}`;
  return {
    bindingId,
    role,
    actorId,
    keyId,
    status: "VERIFIED",
    subjectId: claim.subjectId,
    provider: claim.provider,
    assurance: claim.assurance,
    evidenceDigest: claim.evidenceDigest,
    claimDigest,
    attesterId: claim.attesterId,
    requestNonce: claim.requestNonce ?? null,
    issuedAt: claim.issuedAt,
    expiresAt: claim.expiresAt,
    boundAt,
    endedAt: null,
    endedBy: null,
    reason: null,
    claim,
  };
}

function normalizeIdentityAttesters(entries) {
  if (entries === null || entries === undefined) return [];
  if (!Array.isArray(entries)) throw new TypeError("createHoldLifecycle: identityAttesters must be an array");
  return entries.map((entry, index) => {
    if (!entry || typeof entry !== "object" || typeof entry.attesterId !== "string" || entry.attesterId.length === 0) {
      throw new TypeError(`createHoldLifecycle: identityAttesters[${index}].attesterId is required`);
    }
    const pem = validateHoldPublicKey(`createHoldLifecycle: identityAttesters[${index}].publicKey`, entry.publicKey);
    if (!pem) throw new TypeError(`createHoldLifecycle: identityAttesters[${index}].publicKey is required`);
    return { attesterId: entry.attesterId, publicKey: pem };
  });
}

function identityClaimDenial(claim, attesters, expected) {
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) return "INVALID_IDENTITY_ATTESTATION";
  const {
    attesterId, actorId, role, subjectId, keyId, provider, assurance, evidenceDigest,
    holdId = null, requestDigest = null, requestNonce = null, issuedAt, expiresAt, signature,
  } = claim;
  if (
    typeof attesterId !== "string" || attesterId.length === 0 ||
    typeof actorId !== "string" || actorId.length === 0 ||
    !HOLD_AUTHORITY_ROLES.includes(role) ||
    typeof subjectId !== "string" || subjectId.length === 0 ||
    typeof keyId !== "string" || keyId.length === 0 ||
    typeof provider !== "string" || provider.length === 0 ||
    typeof assurance !== "string" ||
    typeof evidenceDigest !== "string" || evidenceDigest.length === 0 ||
    typeof issuedAt !== "string" || typeof expiresAt !== "string" ||
    typeof signature !== "string"
  ) {
    return "INVALID_IDENTITY_ATTESTATION";
  }
  if (!HOLD_IDENTITY_ACCEPTED_ASSURANCES.includes(assurance)) return "INVALID_IDENTITY_ATTESTATION";
  if (role !== expected.role) return "INVALID_IDENTITY_ATTESTATION";
  if (actorId !== expected.actorId) return "IDENTITY_ACTOR_MISMATCH";
  if (keyId !== expected.keyId) return "IDENTITY_KEY_MISMATCH";
  if (expected.holdId) {
    if (requestDigest !== null || holdId !== expected.holdId || requestNonce !== null) return "INVALID_IDENTITY_ATTESTATION";
  } else {
    if (
      holdId !== null ||
      typeof expected.requestDigest !== "string" || requestDigest !== expected.requestDigest ||
      typeof expected.requestNonce !== "string" || expected.requestNonce.length === 0 ||
      typeof requestNonce !== "string" || requestNonce.length === 0 || requestNonce !== expected.requestNonce
    ) {
      return "INVALID_IDENTITY_ATTESTATION";
    }
  }
  if (Number.isNaN(Date.parse(issuedAt)) || Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.parse(issuedAt)) {
    return "INVALID_IDENTITY_ATTESTATION";
  }
  const nowMs = Date.parse(expected.nowIso);
  if (Number.isNaN(nowMs)) return "INVALID_IDENTITY_ATTESTATION";
  if (Date.parse(issuedAt) > nowMs + APPROVAL_CLOCK_SKEW_MS) return "INVALID_IDENTITY_ATTESTATION";
  if (Date.parse(expiresAt) <= nowMs) return "IDENTITY_ATTESTATION_EXPIRED";
  if (!/^[0-9a-fA-F]{128}$/.test(signature)) return "INVALID_IDENTITY_ATTESTATION";
  const candidates = attesters.filter((attester) => attester.attesterId === attesterId);
  if (candidates.length === 0) return "IDENTITY_ATTESTER_UNCONFIGURED";
  const digest = identityClaimDigest({
    attesterId, actorId, role, subjectId, keyId, provider, assurance, evidenceDigest,
    holdId, requestDigest, requestNonce, issuedAt, expiresAt,
  });
  let valid = false;
  for (const attester of candidates) {
    try {
      const publicKey = createPublicKey(attester.publicKey);
      if (edVerify(null, Buffer.from(digest, "utf8"), publicKey, Buffer.from(signature, "hex"))) {
        valid = true;
        break;
      }
    } catch {
      valid = false;
    }
  }
  if (!valid) return "INVALID_IDENTITY_ATTESTATION";
  return null;
}

function normalizeHold(hold) {
  if (!hold.authorityKeys || typeof hold.authorityKeys !== "object") {
    hold.authorityKeys = { OWNER: [], BACKUP: [] };
  }
  const legacyFields = { OWNER: "ownerPublicKey", BACKUP: "backupOwnerPublicKey" };
  for (const role of HOLD_AUTHORITY_ROLES) {
    if (!Array.isArray(hold.authorityKeys[role])) hold.authorityKeys[role] = [];
    const field = legacyFields[role];
    if (hold.authorityKeys[role].length === 0 && typeof hold[field] === "string" && hold[field].length > 0) {
      hold.authorityKeys[role].push(keyEntry(hold[field], { registeredAt: hold.createdAt ?? null }));
    }
  }
  if (!Array.isArray(hold.keyEvents)) hold.keyEvents = [];
  if (hold.identityScheme === undefined || hold.identityScheme === null) hold.identityScheme = "UNBOUND";
  if (typeof hold.identityRequired !== "boolean") hold.identityRequired = false;
  if (hold.identityRequestDigest === undefined) hold.identityRequestDigest = null;
  if (hold.requestNonce === undefined) hold.requestNonce = null;
  if (!hold.identityBindings || typeof hold.identityBindings !== "object") hold.identityBindings = {};
  for (const role of HOLD_AUTHORITY_ROLES) {
    const actorId = role === "OWNER" ? hold.ownerId : hold.backupOwnerId;
    const entries = hold.authorityKeys?.[role] ?? [];
    const active = entries.find((entry) => entry.status === "ACTIVE") ?? entries[entries.length - 1] ?? null;
    if (!hold.identityBindings[role] || typeof hold.identityBindings[role] !== "object") {
      hold.identityBindings[role] = unboundIdentityBinding(role, actorId ?? null, active?.keyId ?? null);
    }
  }
  if (!Array.isArray(hold.identityEvents)) hold.identityEvents = [];
  return hold;
}

export function createHoldLifecycle({
  storePath = null,
  now = () => new Date().toISOString(),
  escalationSink = null,
  autoEscalateIntervalMs = null,
  identityAttesters = [],
  identityStatusResolver = null,
} = {}) {
  const attesters = normalizeIdentityAttesters(identityAttesters);
  if (identityStatusResolver !== null && typeof identityStatusResolver !== "function") {
    throw new TypeError("createHoldLifecycle: identityStatusResolver must be a function");
  }
  let holds = new Map();
  let escalations = [];
  let timer = null;

  function load() {
    if (!storePath || !existsSync(storePath)) return;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(storePath, "utf8"));
    } catch (error) {
      throw new Error(`HOLD_STORE_UNREADABLE: ${error.message}`);
    }
    if (!parsed || typeof parsed !== "object" || !parsed.holds || typeof parsed.holds !== "object") {
      throw new Error("HOLD_STORE_INVALID");
    }
    holds = new Map(Object.entries(parsed.holds).map(([id, hold]) => [id, normalizeHold(hold)]));
    escalations = Array.isArray(parsed.escalations) ? parsed.escalations : [];
  }

  function persist() {
    if (!storePath) return;
    const dir = dirname(storePath);
    if (dir && dir !== "." && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${storePath}.tmp`;
    const payload = {
      version: HOLD_LIFECYCLE_VERSION,
      holds: Object.fromEntries(holds),
      escalations,
    };
    try {
      writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
      renameSync(tmp, storePath);
    } catch (error) {
      throw new Error(`HOLD_STORE_WRITE_FAILED: ${error.message}`);
    }
  }

  load();

  function identityStatusDenial(binding) {
    if (typeof identityStatusResolver !== "function") return null;
    let result;
    try {
      result = identityStatusResolver(binding);
    } catch {
      return "IDENTITY_STATUS_UNAVAILABLE";
    }
    if (!result || typeof result !== "object" || typeof result.status !== "string") {
      return "IDENTITY_STATUS_UNAVAILABLE";
    }
    if (result.status === "ACTIVE") return null;
    if (result.status === "REVOKED") return "IDENTITY_REVOKED";
    if (result.status === "EXPIRED") return "IDENTITY_ATTESTATION_EXPIRED";
    return "IDENTITY_STATUS_UNAVAILABLE";
  }

  function createHold({
    jobId = null,
    amountCents,
    ownerId,
    backupOwnerId = null,
    expiresAt,
    escalationAt = null,
    reason = "insufficient evidence",
    applicationId = null,
    ownerPublicKey = null,
    backupOwnerPublicKey = null,
    identityRequired = false,
    identityScheme = null,
    ownerIdentityClaim = null,
    backupIdentityClaim = null,
    requestNonce = null,
  } = {}) {
    if (typeof ownerId !== "string" || ownerId.length === 0) {
      throw new TypeError("createHold: ownerId is required");
    }
    const ownerKey = validateHoldPublicKey("createHold: ownerPublicKey", ownerPublicKey);
    const backupKey = validateHoldPublicKey("createHold: backupOwnerPublicKey", backupOwnerPublicKey);
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new TypeError("createHold: amountCents must be a positive integer");
    }
    if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) {
      throw new TypeError("createHold: expiresAt must be an ISO instant");
    }
    const escalation = escalationAt || expiresAt;
    if (Number.isNaN(Date.parse(escalation))) {
      throw new TypeError("createHold: escalationAt must be an ISO instant");
    }
    if (identityScheme !== null && identityScheme !== HOLD_IDENTITY_SCHEME) {
      throw new TypeError(`createHold: identityScheme must be ${HOLD_IDENTITY_SCHEME}`);
    }
    if (typeof identityRequired !== "boolean") {
      throw new TypeError("createHold: identityRequired must be a boolean");
    }
    const identityMode = identityRequired === true || identityScheme === HOLD_IDENTITY_SCHEME || Boolean(ownerIdentityClaim) || Boolean(backupIdentityClaim);
    let ownerClaim = null;
    let backupClaim = null;
    let identityRequestDigest = null;
    let requestNonceValue = null;
    if (requestNonce !== null && requestNonce !== undefined) {
      if (typeof requestNonce !== "string" || requestNonce.trim().length === 0) {
        if (identityMode) return { ok: false, code: "HOLD_REQUEST_NONCE_REQUIRED" };
        throw new TypeError("createHold: requestNonce must be a non-empty string");
      }
      requestNonceValue = requestNonce;
    }
    if (identityMode) {
      if (requestNonceValue === null) return { ok: false, code: "HOLD_REQUEST_NONCE_REQUIRED" };
      const nonceReused = [...holds.values()].some((existing) => existing.requestNonce === requestNonceValue);
      if (nonceReused) return { ok: false, code: "HOLD_REQUEST_NONCE_REPLAY" };
      identityRequestDigest = holdRequestDigest({
        jobId, amountCents, ownerId, backupOwnerId, expiresAt, escalationAt: escalation, applicationId,
        ownerPublicKey: ownerKey, backupOwnerPublicKey: backupKey, requestNonce: requestNonceValue,
      });
      if (ownerKey) {
        if (!ownerIdentityClaim) return { ok: false, code: "HOLD_IDENTITY_UNVERIFIED" };
        const ownerDenial = identityClaimDenial(ownerIdentityClaim, attesters, {
          role: "OWNER", actorId: ownerId, keyId: holdKeyId(ownerKey),
          requestDigest: identityRequestDigest, requestNonce: requestNonceValue, nowIso: now(),
        });
        if (ownerDenial) return { ok: false, code: ownerDenial };
        ownerClaim = ownerIdentityClaim;
      } else if (identityRequired === true) {
        return { ok: false, code: "HOLD_AUTHORITY_UNCONFIGURED" };
      }
      if (backupKey && backupOwnerId) {
        if (!backupIdentityClaim) return { ok: false, code: "HOLD_IDENTITY_UNVERIFIED" };
        const backupDenial = identityClaimDenial(backupIdentityClaim, attesters, {
          role: "BACKUP", actorId: backupOwnerId, keyId: holdKeyId(backupKey),
          requestDigest: identityRequestDigest, requestNonce: requestNonceValue, nowIso: now(),
        });
        if (backupDenial) return { ok: false, code: backupDenial };
        backupClaim = backupIdentityClaim;
      }
      if (ownerClaim && backupClaim && ownerClaim.subjectId === backupClaim.subjectId) {
        return { ok: false, code: "DUPLICATE_IDENTITY_SUBJECT" };
      }
    }
    const createdAt = now();
    const id = identityMode
      ? holdReceiptId({ jobId, amountCents, ownerId, expiresAt, now: createdAt, requestNonce: requestNonceValue })
      : holdReceiptId({ jobId, amountCents, ownerId, expiresAt, now: createdAt });
    if (holds.has(id)) {
      // Never overwrite an existing hold (a closed/released hold would be
      // silently re-opened as ACTIVE). Fail closed on an id collision.
      return { ok: false, code: "HOLD_ID_COLLISION", holdId: id };
    }
    let ownerBinding = unboundIdentityBinding("OWNER", ownerId, ownerKey ? holdKeyId(ownerKey) : null);
    let backupBinding = unboundIdentityBinding("BACKUP", backupOwnerId, backupKey ? holdKeyId(backupKey) : null);
    const identityEvents = [];
    if (identityMode && ownerClaim && ownerKey) {
      ownerBinding = verifiedIdentityBinding({
        holdId: id, role: "OWNER", actorId: ownerId, keyId: holdKeyId(ownerKey), claim: ownerClaim, boundAt: createdAt,
      });
      identityEvents.push({
        eventId: `idevt_${randomUUID()}`,
        holdId: id,
        action: "BIND_IDENTITY",
        role: "OWNER",
        actorId: ownerId,
        subjectId: ownerBinding.subjectId,
        keyId: ownerBinding.keyId,
        claimDigest: ownerBinding.claimDigest,
        attesterId: ownerBinding.attesterId,
        requestNonce: ownerBinding.requestNonce,
        reason: "bound at hold creation",
        at: createdAt,
        claim: ownerClaim,
      });
    }
    if (identityMode && backupClaim && backupKey && backupOwnerId) {
      backupBinding = verifiedIdentityBinding({
        holdId: id, role: "BACKUP", actorId: backupOwnerId, keyId: holdKeyId(backupKey), claim: backupClaim, boundAt: createdAt,
      });
      identityEvents.push({
        eventId: `idevt_${randomUUID()}`,
        holdId: id,
        action: "BIND_IDENTITY",
        role: "BACKUP",
        actorId: backupOwnerId,
        subjectId: backupBinding.subjectId,
        keyId: backupBinding.keyId,
        claimDigest: backupBinding.claimDigest,
        attesterId: backupBinding.attesterId,
        requestNonce: backupBinding.requestNonce,
        reason: "bound at hold creation",
        at: createdAt,
        claim: backupClaim,
      });
    }
    const hold = {
      holdId: id,
      jobId,
      amountCents,
      ownerId,
      backupOwnerId,
      ownerPublicKey: ownerKey,
      backupOwnerPublicKey: backupKey,
      authorityKeys: buildAuthorityKeys(ownerKey, backupKey, createdAt),
      keyEvents: [],
      identityScheme: identityMode ? HOLD_IDENTITY_SCHEME : "UNBOUND",
      identityRequired: identityMode,
      identityRequestDigest,
      requestNonce: requestNonceValue,
      identityBindings: { OWNER: ownerBinding, BACKUP: backupBinding },
      identityEvents,
      applicationId,
      reason,
      createdAt,
      expiresAt,
      escalationAt: escalation,
      state: "ACTIVE",
      decision: "HOLD",
      ownerResponse: null,
      closedBy: null,
      closedReason: null,
      escalationEvents: [],
    };
    holds.set(id, hold);
    try {
      persist();
    } catch (error) {
      holds.delete(id);
      throw error;
    }
    return { ok: true, holdId: id, state: "ACTIVE", decision: "HOLD", requestNonce: requestNonceValue };
  }

  function getHold(holdId) {
    return holds.get(holdId) || null;
  }

  function isExpired(hold, instant = now()) {
    return Date.parse(instant) >= Date.parse(hold.expiresAt);
  }

  function status(holdId, instant = now()) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    let state = hold.state;
    if (state === "ACTIVE" && isExpired(hold, instant)) state = "EXPIRED";
    return {
      ok: true,
      holdId,
      state,
      decision: state === "ACTIVE" || state === "EXPIRED" ? "HOLD" : hold.decision,
      ownerId: hold.ownerId,
      backupOwnerId: hold.backupOwnerId,
      expiresAt: hold.expiresAt,
      escalationAt: hold.escalationAt,
      failClosed: true,
    };
  }

  function escalateExpired(instant = now()) {
    const escalated = [];
    for (const hold of holds.values()) {
      if (hold.state !== "ACTIVE" && hold.state !== "EXPIRED") continue;
      if (!isExpired(hold, instant)) continue;
      if (Date.parse(instant) < Date.parse(hold.escalationAt)) continue;
      hold.state = "ESCALATED";
      hold.decision = "HOLD";
      const event = {
        eventId: `esc_${randomUUID()}`,
        holdId: hold.holdId,
        jobId: hold.jobId,
        ownerId: hold.ownerId,
        backupOwnerId: hold.backupOwnerId,
        ownerPublicKey: hold.ownerPublicKey ?? null,
        backupOwnerPublicKey: hold.backupOwnerPublicKey ?? null,
        escalatedAt: instant,
        reason: "hold expired without owner response",
        failClosed: true,
        humanQueue: true,
      };
      hold.escalationEvents.push(event);
      escalations.push(event);
      escalated.push(event);
      if (typeof escalationSink === "function") escalationSink(event);
    }
    if (escalated.length > 0) persist();
    return { ok: true, escalated: escalated.length, events: escalated };
  }

  /**
   * Real signed-approval authentication (Ed25519), not a self-asserted flag.
   *
   * The authority object must carry a signature over the canonical approval
   * digest bound to this hold, action, actor, signing key id, role/new key id
   * for key changes, disposition/event and reason. The public key is taken ONLY
   * from the key registry stored on the hold (or its escalation event); a
   * caller-supplied key is never trusted. A key whose status is ROTATED or
   * REVOKED can never approve again.
   * Fail-closed codes: UNDOCUMENTED_AUTHORITY (unsigned/malformed authority),
   * UNAUTHORIZED_ACTOR (actor is not owner/backup), HOLD_AUTHORITY_UNCONFIGURED
   * (no Ed25519 key registered for that actor), HOLD_KEY_REVOKED (signing key
   * was rotated out or revoked), INVALID_APPROVAL (bad validity window),
   * APPROVAL_EXPIRED, INVALID_APPROVAL_SIGNATURE.
   */
  function authorityDenial(authority, hold, context) {
    if (!authority || typeof authority !== "object") return "UNDOCUMENTED_AUTHORITY";
    const { actorId, keyId, issuedAt, expiresAt, signature } = authority;
    if (
      typeof actorId !== "string" || actorId.length === 0 ||
      typeof keyId !== "string" || keyId.length === 0 ||
      typeof issuedAt !== "string" || typeof expiresAt !== "string" ||
      typeof signature !== "string"
    ) {
      return "UNDOCUMENTED_AUTHORITY";
    }
    if (Number.isNaN(Date.parse(issuedAt)) || Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.parse(issuedAt)) {
      return "INVALID_APPROVAL";
    }
    const allowed = [hold.ownerId, hold.backupOwnerId].filter((id) => typeof id === "string" && id.length > 0);
    if (!allowed.includes(actorId)) return "UNAUTHORIZED_ACTOR";
    const role = actorId === hold.ownerId ? "OWNER" : "BACKUP";
    const entries = hold.authorityKeys?.[role] ?? [];
    if (entries.length === 0) return "HOLD_AUTHORITY_UNCONFIGURED";
    const entry = entries.find((candidate) => candidate.keyId === keyId);
    // A key that is not registered for this hold/actor is treated exactly like
    // a bad signature: the caller cannot learn whether a key exists.
    if (!entry) return "INVALID_APPROVAL_SIGNATURE";
    if (entry.status !== "ACTIVE") return "HOLD_KEY_REVOKED";
    let approvalIdentity = null;
    if (hold.identityScheme === HOLD_IDENTITY_SCHEME && context.action !== "BIND_IDENTITY") {
      const binding = hold.identityBindings?.[role] ?? null;
      if (!binding || binding.status === "UNBOUND" || binding.keyId !== entry.keyId || binding.actorId !== actorId) {
        return "HOLD_IDENTITY_UNVERIFIED";
      }
      if (binding.status === "KEY_INACTIVE") return "HOLD_KEY_REVOKED";
      if (context.action === "REATTEST_IDENTITY") {
        // Re-attestation is the recovery path for expired or locally revoked bindings.
      } else {
        if (binding.status !== "VERIFIED") return "IDENTITY_REVOKED";
        if (Date.parse(binding.expiresAt) <= Date.parse(now())) return "IDENTITY_ATTESTATION_EXPIRED";
        const statusDenial = identityStatusDenial(binding);
        if (statusDenial) return statusDenial;
      }
      approvalIdentity = { identityBindingId: binding.bindingId, claimDigest: binding.claimDigest };
      if (authority.identityBindingId !== approvalIdentity.identityBindingId || authority.claimDigest !== approvalIdentity.claimDigest) {
        return "IDENTITY_BINDING_MISMATCH";
      }
    }
    let publicKey;
    try {
      publicKey = createPublicKey(entry.publicKey);
    } catch {
      return "HOLD_AUTHORITY_UNCONFIGURED";
    }
    if (publicKey.asymmetricKeyType !== "ed25519") return "HOLD_AUTHORITY_UNCONFIGURED";
    const nowMs = Date.parse(now());
    if (Date.parse(issuedAt) > nowMs + APPROVAL_CLOCK_SKEW_MS) return "INVALID_APPROVAL";
    if (Date.parse(expiresAt) <= nowMs) return "APPROVAL_EXPIRED";
    if (!/^[0-9a-fA-F]{128}$/.test(signature)) return "INVALID_APPROVAL_SIGNATURE";
    const digest = holdApprovalDigest({
      action: context.action ?? null,
      holdId: context.holdId ?? hold.holdId ?? null,
      actorId,
      keyId,
      role: context.role ?? null,
      newKeyId: context.newKeyId ?? null,
      disposition: context.disposition ?? null,
      eventId: context.eventId ?? null,
      reason: context.reason ?? null,
      issuedAt,
      expiresAt,
      identityBindingId: approvalIdentity?.identityBindingId ?? null,
      claimDigest: approvalIdentity?.claimDigest ?? null,
    });
    let valid = false;
    try {
      valid = edVerify(null, Buffer.from(digest, "utf8"), publicKey, Buffer.from(signature, "hex"));
    } catch {
      valid = false;
    }
    if (!valid) return "INVALID_APPROVAL_SIGNATURE";
    return null;
  }

  function releaseHold({ holdId, authority, reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (hold.applicationId && authority && authority.actorId === hold.applicationId) {
      return { ok: false, code: "APPLICATION_CANNOT_RELEASE_OWN_HOLD", holdId };
    }
    const effectiveReason = reason || "released by signed approval";
    const denial = authorityDenial(authority, hold, { action: "RELEASE", holdId, reason: effectiveReason });
    if (denial) {
      return { ok: false, code: denial, holdId };
    }
    if (hold.state === "CLOSED" || hold.state === "RELEASED" || hold.state === "REFUNDED") {
      return { ok: false, code: "HOLD_ALREADY_CLOSED", holdId, state: hold.state };
    }
    hold.state = "RELEASED";
    hold.decision = "ALLOW";
    hold.closedBy = authority.actorId;
    hold.closedReason = effectiveReason;
    hold.ownerResponse = { action: "RELEASE", authority, at: now() };
    try {
      persist();
    } catch (error) {
      hold.state = "ESCALATED";
      hold.decision = "HOLD";
      throw error;
    }
    return { ok: true, holdId, state: "RELEASED", decision: "ALLOW", closedBy: hold.closedBy };
  }

  function closeHold({ holdId, authority, disposition = "REFUNDED", reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (!["REFUNDED", "CLOSED"].includes(disposition)) {
      return { ok: false, code: "INVALID_DISPOSITION", holdId };
    }
    if (hold.applicationId && authority && authority.actorId === hold.applicationId) {
      return { ok: false, code: "APPLICATION_CANNOT_CLOSE_OWN_HOLD", holdId };
    }
    const effectiveReason = reason || disposition.toLowerCase();
    const denial = authorityDenial(authority, hold, {
      action: disposition === "REFUNDED" ? "REFUND" : "CLOSE",
      holdId,
      disposition,
      reason: effectiveReason,
    });
    if (denial) {
      return { ok: false, code: denial, holdId };
    }
    if (hold.state === "CLOSED" || hold.state === "RELEASED" || hold.state === "REFUNDED") {
      return { ok: false, code: "HOLD_ALREADY_CLOSED", holdId, state: hold.state };
    }
    const previousState = hold.state;
    const previousDecision = hold.decision;
    hold.state = disposition;
    hold.decision = disposition === "REFUNDED" ? "DENY" : "HOLD";
    hold.closedBy = authority.actorId;
    hold.closedReason = effectiveReason;
    hold.ownerResponse = { action: disposition, authority, at: now() };
    try {
      persist();
    } catch (error) {
      hold.state = previousState;
      hold.decision = previousDecision;
      throw error;
    }
    return { ok: true, holdId, state: hold.state, decision: hold.decision, closedBy: hold.closedBy };
  }

  /**
   * Rotate the active OWNER or BACKUP key on a hold. The caller must submit a
   * ROTATE_KEY approval signed by an ACTIVE owner or backup key for THIS hold,
   * bound to role and newKeyId. The old key becomes ROTATED (permanently
   * unusable for later approvals) and the new key becomes ACTIVE. A key id that
   * is already anywhere in the hold's registry (including revoked keys) cannot
   * be registered again. Fail closed: INVALID_AUTHORITY_ROLE,
   * KEY_ALREADY_REGISTERED, HOLD_AUTHORITY_UNCONFIGURED, plus the approval
   * denial codes.
   */
  function rotateAuthorityKey({ holdId, role, newPublicKey, authority, reason = null, newIdentityClaim = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (!HOLD_AUTHORITY_ROLES.includes(role)) {
      return { ok: false, code: "INVALID_AUTHORITY_ROLE", holdId };
    }
    const validatedKey = validateHoldPublicKey("rotateAuthorityKey: newPublicKey", newPublicKey);
    if (!validatedKey) throw new TypeError("rotateAuthorityKey: newPublicKey is required");
    const newKeyId = holdKeyId(validatedKey);
    const registered = [...hold.authorityKeys.OWNER, ...hold.authorityKeys.BACKUP];
    if (registered.some((entry) => entry.keyId === newKeyId)) {
      return { ok: false, code: "KEY_ALREADY_REGISTERED", holdId, role, keyId: newKeyId };
    }
    const previous = activeAuthorityKey(hold, role);
    if (!previous) return { ok: false, code: "HOLD_AUTHORITY_UNCONFIGURED", holdId, role };
    const effectiveReason = reason || `rotated ${role.toLowerCase()} authority key`;
    const denial = authorityDenial(authority, hold, {
      action: "ROTATE_KEY",
      holdId,
      role,
      newKeyId,
      reason: effectiveReason,
    });
    if (denial) return { ok: false, code: denial, holdId };
    let rotatedIdentityClaim = null;
    if (hold.identityScheme === HOLD_IDENTITY_SCHEME) {
      const previousBinding = hold.identityBindings?.[role] ?? null;
      const roleActorId = role === "OWNER" ? hold.ownerId : hold.backupOwnerId;
      if (!previousBinding || previousBinding.status !== "VERIFIED" || previousBinding.keyId !== previous.keyId) {
        return { ok: false, code: "HOLD_IDENTITY_UNVERIFIED", holdId, role };
      }
      if (Date.parse(previousBinding.expiresAt) <= Date.parse(now())) {
        return { ok: false, code: "IDENTITY_ATTESTATION_EXPIRED", holdId, role };
      }
      const signerRole = authority.actorId === hold.ownerId ? "OWNER" : "BACKUP";
      if (signerRole !== role) {
        const targetStatusDenial = identityStatusDenial(previousBinding);
        if (targetStatusDenial) return { ok: false, code: targetStatusDenial, holdId, role };
      }
      if (!newIdentityClaim) return { ok: false, code: "HOLD_IDENTITY_UNVERIFIED", holdId, role };
      const claimDenial = identityClaimDenial(newIdentityClaim, attesters, {
        role, actorId: roleActorId, keyId: newKeyId, holdId, nowIso: now(),
      });
      if (claimDenial) return { ok: false, code: claimDenial, holdId, role };
      if (newIdentityClaim.subjectId !== previousBinding.subjectId) {
        return { ok: false, code: "IDENTITY_SUBJECT_MISMATCH", holdId, role };
      }
      rotatedIdentityClaim = newIdentityClaim;
    }
    const previousAuthorityKeys = JSON.parse(JSON.stringify(hold.authorityKeys));
    const previousKeyEvents = JSON.parse(JSON.stringify(hold.keyEvents));
    const previousIdentityBindings = JSON.parse(JSON.stringify(hold.identityBindings));
    const previousIdentityEvents = JSON.parse(JSON.stringify(hold.identityEvents));
    const previousOwnerPublicKey = hold.ownerPublicKey;
    const previousBackupPublicKey = hold.backupOwnerPublicKey;
    const at = now();
    const approvalDigest = holdApprovalDigest({
      action: "ROTATE_KEY",
      holdId,
      actorId: authority.actorId,
      keyId: authority.keyId,
      role,
      newKeyId,
      reason: effectiveReason,
      issuedAt: authority.issuedAt,
      expiresAt: authority.expiresAt,
      ...approvalIdentityFieldsFor(hold, authority),
    });
    previous.status = "ROTATED";
    previous.endedAt = at;
    previous.endedBy = authority.actorId;
    previous.reason = effectiveReason;
    hold.authorityKeys[role].push({
      keyId: newKeyId,
      publicKey: validatedKey,
      status: "ACTIVE",
      registeredAt: at,
      addedBy: authority.actorId,
      endedAt: null,
      endedBy: null,
      reason: null,
    });
    if (role === "OWNER") hold.ownerPublicKey = validatedKey;
    else hold.backupOwnerPublicKey = validatedKey;
    const keyEvent = {
      eventId: `keyevt_${randomUUID()}`,
      holdId,
      action: "ROTATE_KEY",
      role,
      actorId: authority.actorId,
      signerKeyId: authority.keyId,
      previousKeyId: previous.keyId,
      newKeyId,
      reason: effectiveReason,
      approvalDigest,
      at,
      authority,
    };
    hold.keyEvents.push(keyEvent);
    let rotatedBinding = null;
    if (hold.identityScheme === HOLD_IDENTITY_SCHEME && rotatedIdentityClaim) {
      const previousBinding = hold.identityBindings[role];
      previousBinding.status = "SUPERSEDED";
      previousBinding.endedAt = at;
      previousBinding.endedBy = authority.actorId;
      previousBinding.reason = effectiveReason;
      rotatedBinding = verifiedIdentityBinding({
        holdId,
        role,
        actorId: role === "OWNER" ? hold.ownerId : hold.backupOwnerId,
        keyId: newKeyId,
        claim: rotatedIdentityClaim,
        boundAt: at,
      });
      hold.identityBindings[role] = rotatedBinding;
      hold.identityEvents.push({
        eventId: `idevt_${randomUUID()}`,
        holdId,
        action: "ROTATE_KEY",
        role,
        actorId: authority.actorId,
        previousKeyId: previous.keyId,
        newKeyId,
        subjectId: rotatedBinding.subjectId,
        claimDigest: rotatedBinding.claimDigest,
        attesterId: rotatedBinding.attesterId,
        reason: effectiveReason,
        approvalDigest,
        at,
        authority,
      });
    }
    try {
      persist();
    } catch (error) {
      hold.authorityKeys = previousAuthorityKeys;
      hold.keyEvents = previousKeyEvents;
      hold.identityBindings = previousIdentityBindings;
      hold.identityEvents = previousIdentityEvents;
      hold.ownerPublicKey = previousOwnerPublicKey;
      hold.backupOwnerPublicKey = previousBackupPublicKey;
      throw error;
    }
    return {
      ok: true,
      holdId,
      role,
      previousKeyId: previous.keyId,
      keyId: newKeyId,
      subjectId: rotatedBinding?.subjectId ?? null,
      keyEventId: keyEvent.eventId,
      keyEvents: hold.keyEvents.length,
    };
  }

  /**
   * Revoke the active OWNER or BACKUP key on a hold. The caller must submit a
   * REVOKE_KEY approval signed by an ACTIVE owner or backup key for THIS hold,
   * bound to role. Revocation is permanent for the hold: the key status becomes
   * REVOKED, its key id can never be re-registered, and every later approval
   * signed by it fails with HOLD_KEY_REVOKED even inside its validity window.
   * Fail closed: INVALID_AUTHORITY_ROLE, HOLD_AUTHORITY_UNCONFIGURED,
   * HOLD_KEY_ALREADY_REVOKED, plus the approval denial codes.
   */
  function revokeAuthorityKey({ holdId, role, authority, reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (!HOLD_AUTHORITY_ROLES.includes(role)) {
      return { ok: false, code: "INVALID_AUTHORITY_ROLE", holdId };
    }
    const entries = hold.authorityKeys?.[role] ?? [];
    if (entries.length === 0) return { ok: false, code: "HOLD_AUTHORITY_UNCONFIGURED", holdId, role };
    const current = activeAuthorityKey(hold, role);
    if (!current) return { ok: false, code: "HOLD_KEY_ALREADY_REVOKED", holdId, role };
    const effectiveReason = reason || `revoked ${role.toLowerCase()} authority key`;
    const denial = authorityDenial(authority, hold, {
      action: "REVOKE_KEY",
      holdId,
      role,
      reason: effectiveReason,
    });
    if (denial) return { ok: false, code: denial, holdId };
    const previousAuthorityKeys = JSON.parse(JSON.stringify(hold.authorityKeys));
    const previousKeyEvents = JSON.parse(JSON.stringify(hold.keyEvents));
    const previousIdentityBindings = JSON.parse(JSON.stringify(hold.identityBindings));
    const previousIdentityEvents = JSON.parse(JSON.stringify(hold.identityEvents));
    const previousOwnerPublicKey = hold.ownerPublicKey;
    const previousBackupPublicKey = hold.backupOwnerPublicKey;
    const at = now();
    const approvalDigest = holdApprovalDigest({
      action: "REVOKE_KEY",
      holdId,
      actorId: authority.actorId,
      keyId: authority.keyId,
      role,
      reason: effectiveReason,
      issuedAt: authority.issuedAt,
      expiresAt: authority.expiresAt,
      ...approvalIdentityFieldsFor(hold, authority),
    });
    current.status = "REVOKED";
    current.endedAt = at;
    current.endedBy = authority.actorId;
    current.reason = effectiveReason;
    if (role === "OWNER") hold.ownerPublicKey = null;
    else hold.backupOwnerPublicKey = null;
    const keyEvent = {
      eventId: `keyevt_${randomUUID()}`,
      holdId,
      action: "REVOKE_KEY",
      role,
      actorId: authority.actorId,
      signerKeyId: authority.keyId,
      previousKeyId: current.keyId,
      newKeyId: null,
      reason: effectiveReason,
      approvalDigest,
      at,
      authority,
    };
    hold.keyEvents.push(keyEvent);
    if (hold.identityScheme === HOLD_IDENTITY_SCHEME && hold.identityBindings?.[role]) {
      const binding = hold.identityBindings[role];
      binding.status = "KEY_INACTIVE";
      binding.endedAt = at;
      binding.endedBy = authority.actorId;
      binding.reason = effectiveReason;
      hold.identityEvents.push({
        eventId: `idevt_${randomUUID()}`,
        holdId,
        action: "REVOKE_KEY",
        role,
        actorId: authority.actorId,
        keyId: current.keyId,
        subjectId: binding.subjectId,
        claimDigest: binding.claimDigest,
        attesterId: binding.attesterId,
        reason: effectiveReason,
        approvalDigest,
        at,
        authority,
      });
    }
    try {
      persist();
    } catch (error) {
      hold.authorityKeys = previousAuthorityKeys;
      hold.keyEvents = previousKeyEvents;
      hold.identityBindings = previousIdentityBindings;
      hold.identityEvents = previousIdentityEvents;
      hold.ownerPublicKey = previousOwnerPublicKey;
      hold.backupOwnerPublicKey = previousBackupPublicKey;
      throw error;
    }
    return {
      ok: true,
      holdId,
      role,
      revokedKeyId: current.keyId,
      keyEventId: keyEvent.eventId,
      keyEvents: hold.keyEvents.length,
    };
  }

  /**
   * Bind an already registered ACTIVE owner/backup key on an existing hold to
   * an attester-signed human identity claim. Requires both a BIND_IDENTITY
   * approval signed by the ACTIVE key of that same role and a matching
   * attester-signed claim bound to this hold, role, actor id and key id.
   * Enables identity binding for the hold; the other role stays UNBOUND and
   * must be bound by the same procedure before it can approve anything.
   * Fail closed: INVALID_AUTHORITY_ROLE, HOLD_AUTHORITY_UNCONFIGURED,
   * HOLD_KEY_ALREADY_REVOKED, IDENTITY_BINDING_ALREADY_VERIFIED,
   * UNAUTHORIZED_ACTOR, plus the approval and identity claim denial codes.
   */
  function bindAuthorityIdentity({ holdId, role, claim, authority, reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (!HOLD_AUTHORITY_ROLES.includes(role)) {
      return { ok: false, code: "INVALID_AUTHORITY_ROLE", holdId };
    }
    const entries = hold.authorityKeys?.[role] ?? [];
    if (entries.length === 0) return { ok: false, code: "HOLD_AUTHORITY_UNCONFIGURED", holdId, role };
    const current = activeAuthorityKey(hold, role);
    if (!current) return { ok: false, code: "HOLD_KEY_ALREADY_REVOKED", holdId, role };
    const existing = hold.identityBindings?.[role] ?? null;
    if (existing && existing.status !== "UNBOUND") {
      return { ok: false, code: "IDENTITY_BINDING_ALREADY_VERIFIED", holdId, role };
    }
    const actorId = role === "OWNER" ? hold.ownerId : hold.backupOwnerId;
    if (typeof actorId !== "string" || actorId.length === 0) {
      return { ok: false, code: "UNAUTHORIZED_ACTOR", holdId, role };
    }
    const effectiveReason = reason || `bound ${role.toLowerCase()} identity`;
    const denial = authorityDenial(authority, hold, {
      action: "BIND_IDENTITY", holdId, role, reason: effectiveReason,
    });
    if (denial) return { ok: false, code: denial, holdId };
    if (authority.actorId !== actorId || authority.keyId !== current.keyId) {
      return { ok: false, code: "UNAUTHORIZED_ACTOR", holdId, role };
    }
    const claimDenial = identityClaimDenial(claim, attesters, {
      role, actorId, keyId: current.keyId, holdId, nowIso: now(),
    });
    if (claimDenial) return { ok: false, code: claimDenial, holdId, role };
    const otherRole = role === "OWNER" ? "BACKUP" : "OWNER";
    const otherBinding = hold.identityBindings?.[otherRole] ?? null;
    if (otherBinding && otherBinding.status === "VERIFIED" && otherBinding.subjectId === claim.subjectId) {
      return { ok: false, code: "DUPLICATE_IDENTITY_SUBJECT", holdId, role };
    }
    const previousIdentityScheme = hold.identityScheme;
    const previousIdentityRequired = hold.identityRequired;
    const previousIdentityBindings = JSON.parse(JSON.stringify(hold.identityBindings));
    const previousIdentityEvents = JSON.parse(JSON.stringify(hold.identityEvents));
    const at = now();
    const approvalDigest = holdApprovalDigest({
      action: "BIND_IDENTITY",
      holdId,
      actorId: authority.actorId,
      keyId: authority.keyId,
      role,
      reason: effectiveReason,
      issuedAt: authority.issuedAt,
      expiresAt: authority.expiresAt,
      ...approvalIdentityFieldsFor(hold, authority),
    });
    const binding = verifiedIdentityBinding({ holdId, role, actorId, keyId: current.keyId, claim, boundAt: at });
    hold.identityScheme = HOLD_IDENTITY_SCHEME;
    hold.identityRequired = true;
    hold.identityBindings[role] = binding;
    const identityEvent = {
      eventId: `idevt_${randomUUID()}`,
      holdId,
      action: "BIND_IDENTITY",
      role,
      actorId,
      subjectId: binding.subjectId,
      keyId: binding.keyId,
      claimDigest: binding.claimDigest,
      attesterId: binding.attesterId,
      reason: effectiveReason,
      approvalDigest,
      at,
      authority,
      claim,
    };
    hold.identityEvents.push(identityEvent);
    try {
      persist();
    } catch (error) {
      hold.identityScheme = previousIdentityScheme;
      hold.identityRequired = previousIdentityRequired;
      hold.identityBindings = previousIdentityBindings;
      hold.identityEvents = previousIdentityEvents;
      throw error;
    }
    return {
      ok: true,
      holdId,
      role,
      bindingId: binding.bindingId,
      subjectId: binding.subjectId,
      keyId: binding.keyId,
      identityEventId: identityEvent.eventId,
    };
  }

  /**
   * Re-attest an existing owner/backup identity binding for the same human and
   * the same ACTIVE key. Requires a REATTEST_IDENTITY approval signed by the
   * target role's ACTIVE key and a fresh attester-signed claim bound to this
   * hold, role, actor id and key id with the same subjectId. The previous
   * binding becomes SUPERSEDED and a new VERIFIED binding replaces it.
   * Fail closed: INVALID_AUTHORITY_ROLE, HOLD_AUTHORITY_UNCONFIGURED,
   * HOLD_KEY_ALREADY_REVOKED, HOLD_IDENTITY_UNVERIFIED, IDENTITY_SUBJECT_MISMATCH,
   * DUPLICATE_IDENTITY_SUBJECT, plus approval/claim/resolver denial codes.
   */
  function reattestAuthorityIdentity({ holdId, role, claim, authority, reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (!HOLD_AUTHORITY_ROLES.includes(role)) {
      return { ok: false, code: "INVALID_AUTHORITY_ROLE", holdId };
    }
    const entries = hold.authorityKeys?.[role] ?? [];
    if (entries.length === 0) return { ok: false, code: "HOLD_AUTHORITY_UNCONFIGURED", holdId, role };
    const current = activeAuthorityKey(hold, role);
    if (!current) return { ok: false, code: "HOLD_KEY_ALREADY_REVOKED", holdId, role };
    const existing = hold.identityBindings?.[role] ?? null;
    if (!existing || existing.status === "UNBOUND") {
      return { ok: false, code: "HOLD_IDENTITY_UNVERIFIED", holdId, role };
    }
    if (existing.status === "KEY_INACTIVE") return { ok: false, code: "HOLD_KEY_REVOKED", holdId, role };
    const actorId = role === "OWNER" ? hold.ownerId : hold.backupOwnerId;
    if (typeof actorId !== "string" || actorId.length === 0) {
      return { ok: false, code: "UNAUTHORIZED_ACTOR", holdId, role };
    }
    const effectiveReason = reason || `re-attested ${role.toLowerCase()} identity`;
    const statusDenial = identityStatusDenial(existing);
    if (statusDenial) return { ok: false, code: statusDenial, holdId, role };
    const denial = authorityDenial(authority, hold, {
      action: "REATTEST_IDENTITY", holdId, role, reason: effectiveReason,
    });
    if (denial) return { ok: false, code: denial, holdId };
    if (authority.actorId !== actorId || authority.keyId !== current.keyId) {
      return { ok: false, code: "UNAUTHORIZED_ACTOR", holdId, role };
    }
    const claimDenial = identityClaimDenial(claim, attesters, {
      role, actorId, keyId: current.keyId, holdId, nowIso: now(),
    });
    if (claimDenial) return { ok: false, code: claimDenial, holdId, role };
    if (claim.subjectId !== existing.subjectId) {
      return { ok: false, code: "IDENTITY_SUBJECT_MISMATCH", holdId, role };
    }
    const otherRole = role === "OWNER" ? "BACKUP" : "OWNER";
    const otherBinding = hold.identityBindings?.[otherRole] ?? null;
    if (otherBinding && otherBinding.status === "VERIFIED" && otherBinding.subjectId === claim.subjectId) {
      return { ok: false, code: "DUPLICATE_IDENTITY_SUBJECT", holdId, role };
    }
    const previousIdentityBindings = JSON.parse(JSON.stringify(hold.identityBindings));
    const previousIdentityEvents = JSON.parse(JSON.stringify(hold.identityEvents));
    const previousBindingId = existing.bindingId;
    const at = now();
    const approvalDigest = holdApprovalDigest({
      action: "REATTEST_IDENTITY",
      holdId,
      actorId: authority.actorId,
      keyId: authority.keyId,
      role,
      reason: effectiveReason,
      issuedAt: authority.issuedAt,
      expiresAt: authority.expiresAt,
      ...approvalIdentityFieldsFor(hold, authority),
    });
    existing.status = "SUPERSEDED";
    existing.endedAt = at;
    existing.endedBy = authority.actorId;
    existing.reason = effectiveReason;
    const binding = verifiedIdentityBinding({ holdId, role, actorId, keyId: current.keyId, claim, boundAt: at });
    hold.identityBindings[role] = binding;
    hold.identityScheme = HOLD_IDENTITY_SCHEME;
    hold.identityRequired = true;
    const identityEvent = {
      eventId: `idevt_${randomUUID()}`,
      holdId,
      action: "REATTEST_IDENTITY",
      role,
      actorId: authority.actorId,
      subjectId: binding.subjectId,
      keyId: binding.keyId,
      claimDigest: binding.claimDigest,
      attesterId: binding.attesterId,
      previousBindingId,
      reason: effectiveReason,
      approvalDigest,
      at,
      authority,
      claim,
    };
    hold.identityEvents.push(identityEvent);
    try {
      persist();
    } catch (error) {
      hold.identityBindings = previousIdentityBindings;
      hold.identityEvents = previousIdentityEvents;
      throw error;
    }
    return {
      ok: true,
      holdId,
      role,
      bindingId: binding.bindingId,
      subjectId: binding.subjectId,
      keyId: binding.keyId,
      previousBindingId,
      identityEventId: identityEvent.eventId,
    };
  }

  /**
   * Revoke the identity binding of an owner/backup role without changing its
   * authority key. Requires a REVOKE_IDENTITY approval signed by an ACTIVE
   * owner/backup key and bound to the target role. Later approvals by that
   * role fail with IDENTITY_REVOKED until the binding is re-attested or the key
   * is rotated with a fresh claim.
   */
  function revokeIdentityBinding({ holdId, role, authority, reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (!HOLD_AUTHORITY_ROLES.includes(role)) {
      return { ok: false, code: "INVALID_AUTHORITY_ROLE", holdId };
    }
    const binding = hold.identityBindings?.[role] ?? null;
    if (!binding || binding.status === "UNBOUND") {
      return { ok: false, code: "HOLD_IDENTITY_UNVERIFIED", holdId, role };
    }
    if (binding.status === "REVOKED") {
      return { ok: false, code: "IDENTITY_BINDING_ALREADY_REVOKED", holdId, role };
    }
    const effectiveReason = reason || `revoked ${role.toLowerCase()} identity binding`;
    const denial = authorityDenial(authority, hold, {
      action: "REVOKE_IDENTITY", holdId, role, reason: effectiveReason,
    });
    if (denial) return { ok: false, code: denial, holdId };
    const previousIdentityBindings = JSON.parse(JSON.stringify(hold.identityBindings));
    const previousIdentityEvents = JSON.parse(JSON.stringify(hold.identityEvents));
    const at = now();
    const approvalDigest = holdApprovalDigest({
      action: "REVOKE_IDENTITY",
      holdId,
      actorId: authority.actorId,
      keyId: authority.keyId,
      role,
      reason: effectiveReason,
      issuedAt: authority.issuedAt,
      expiresAt: authority.expiresAt,
      ...approvalIdentityFieldsFor(hold, authority),
    });
    binding.status = "REVOKED";
    binding.endedAt = at;
    binding.endedBy = authority.actorId;
    binding.reason = effectiveReason;
    const identityEvent = {
      eventId: `idevt_${randomUUID()}`,
      holdId,
      action: "REVOKE_IDENTITY",
      role,
      actorId: authority.actorId,
      subjectId: binding.subjectId,
      keyId: binding.keyId,
      claimDigest: binding.claimDigest,
      attesterId: binding.attesterId,
      bindingId: binding.bindingId,
      reason: effectiveReason,
      approvalDigest,
      at,
      authority,
    };
    hold.identityEvents.push(identityEvent);
    try {
      persist();
    } catch (error) {
      hold.identityBindings = previousIdentityBindings;
      hold.identityEvents = previousIdentityEvents;
      throw error;
    }
    return {
      ok: true,
      holdId,
      role,
      bindingId: binding.bindingId,
      status: "REVOKED",
      identityEventId: identityEvent.eventId,
    };
  }

  function pendingEscalations() {
    return escalations.filter((e) => !e.acknowledged);
  }

  function acknowledgeEscalation(eventId, authority) {
    const event = escalations.find((e) => e.eventId === eventId);
    if (!event) return { ok: false, code: "NO_SUCH_ESCALATION" };
    // Prefer the hold's live key registry so rotation/revocation after the
    // escalation event is honored. Fall back to the keys copied onto the event
    // only when the hold record itself is absent (older stores).
    const hold = holds.get(event.holdId) || null;
    const target = hold || {
      holdId: event.holdId,
      ownerId: event.ownerId,
      backupOwnerId: event.backupOwnerId,
      authorityKeys: buildAuthorityKeys(
        event.ownerPublicKey ?? null,
        event.backupOwnerPublicKey ?? null,
        event.escalatedAt ?? null
      ),
    };
    const denial = authorityDenial(
      authority,
      target,
      { action: "ACK_ESCALATION", holdId: event.holdId, eventId, reason: null }
    );
    if (denial) return { ok: false, code: denial };
    event.acknowledged = true;
    event.acknowledgedBy = authority.actorId;
    event.acknowledgedAt = now();
    try {
      persist();
    } catch (error) {
      event.acknowledged = false;
      delete event.acknowledgedBy;
      delete event.acknowledgedAt;
      throw error;
    }
    return { ok: true, eventId, acknowledgedBy: authority.actorId };
  }

  function listHolds() {
    return [...holds.values()].map((h) => ({ ...h }));
  }

  function startTimer(intervalMs = 1000) {
    if (timer) return timer;
    timer = setInterval(() => {
      try {
        escalateExpired(now());
      } catch {
        // Fail closed: a timer error does not create an ALLOW.
      }
    }, intervalMs);
    return timer;
  }

  function stopTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function prototypeStatus() {
    return {
      version: HOLD_LIFECYCLE_VERSION,
      runMode: "REFERENCE_IN_PROCESS",
      persistence: storePath ? "JSON_FILE" : "MEMORY_ONLY",
      timer: timer ? "RUNNING" : "STOPPED",
      humanQueue: "IMPLEMENTED_REFERENCE_FILE_BACKED",
      slaEnforcement: "IMPLEMENTED_REFERENCE",
      automaticExpiry: "IMPLEMENTED_IN_PROCESS",
      humanEscalation: "IMPLEMENTED_IN_PROCESS",
      namedOwnerSla: "IMPLEMENTED_REFERENCE",
      authorityModel: "ED25519_SIGNED_APPROVAL_BOUND_TO_HOLD",
      authorityAssurance: "SIGNATURE_VERIFIED_AGAINST_HOLD_REGISTERED_KEY",
      keyRotation: "IMPLEMENTED_IN_PROCESS",
      keyRevocation: "IMPLEMENTED_IN_PROCESS",
      kmsProviderInterface: "IMPLEMENTED_REFERENCE",
      identityBinding: "IMPLEMENTED_IN_PROCESS",
      identityModel: "ATTESTER_SIGNED_IDENTITY_CLAIM_BOUND_TO_HOLD_KEY",
      identityProviderIntegration: "REFERENCE_VERIFIERS_IMPLEMENTED_OFFLINE",
      webauthnReferenceVerifier: "IMPLEMENTED_REFERENCE_OFFLINE",
      oidcReferenceVerifier: "IMPLEMENTED_REFERENCE_OFFLINE",
      identityStatusFeed: "IMPLEMENTED_REFERENCE_OFFLINE",
      agentGateIntegration: "IMPLEMENTED_REFERENCE",
      productionHostedServices: "NOT_BUILT",
      liveWebAuthnOidcProvider: "NOT_CONNECTED_REFERENCE_ONLY",
      externalKmsHsm: "NOT_CONNECTED_REFERENCE_ONLY",
      note: "Reference/in-process implementation (not a hosted production service). Hold approvals are Ed25519 signatures bound to hold/action/actor and checked against keys registered on the hold. File-backed review queue + named-owner SLA enforcement + reference KMS provider interface + reference identity status feed + reference WebAuthn/OIDC verifiers are implemented for offline/integration testing. Live IdP/WebAuthn ceremony, external KMS/HSM, and hosted production queue/SLA services are not connected.",
    };
  }

  function selfCheck() {
    const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
    const ownerKeys = generateKeyPairSync("ed25519");
    const backupKeys = generateKeyPairSync("ed25519");
    const nextBackupKeys = generateKeyPairSync("ed25519");
    const strangerKeys = generateKeyPairSync("ed25519");
    const ownerPublicKey = ownerKeys.publicKey.export({ type: "spki", format: "pem" });
    const backupPublicKey = backupKeys.publicKey.export({ type: "spki", format: "pem" });
    const nextBackupPublicKey = nextBackupKeys.publicKey.export({ type: "spki", format: "pem" });
    const created = lifecycle.createHold({
      jobId: "job-1",
      amountCents: 100,
      ownerId: "owner-1",
      backupOwnerId: "owner-2",
      ownerPublicKey,
      expiresAt: "2026-12-24T01:00:00.000Z",
      applicationId: "app-1",
    });
    const active = lifecycle.status(created.holdId, "2026-12-24T00:30:00.000Z");
    const expired = lifecycle.status(created.holdId, "2026-12-24T02:00:00.000Z");
    const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
    const appRelease = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "app-1" }, reason: "app tries" });
    const noAuth = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "owner-1", documented: true }, reason: "owner approved" });
    const forged = lifecycle.releaseHold({
      holdId: created.holdId,
      authority: signHoldApproval({
        action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
        issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T01:00:00.000Z", privateKey: strangerKeys.privateKey,
      }),
      reason: "owner approved",
    });
    const signedAuth = signHoldApproval({
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
      issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T01:00:00.000Z", privateKey: ownerKeys.privateKey,
    });
    const released = lifecycle.releaseHold({ holdId: created.holdId, authority: signedAuth, reason: "owner approved" });
    const rotating = lifecycle.createHold({
      jobId: "job-2",
      amountCents: 50,
      ownerId: "owner-1",
      backupOwnerId: "owner-2",
      ownerPublicKey,
      backupOwnerPublicKey: backupPublicKey,
      expiresAt: "2026-12-24T01:00:00.000Z",
    });
    const revokeAuth = signHoldApproval({
      action: "REVOKE_KEY", role: "OWNER", holdId: rotating.holdId, actorId: "owner-2",
      reason: "owner key compromised",
      issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T01:00:00.000Z",
      privateKey: backupKeys.privateKey,
    });
    const revoked = lifecycle.revokeAuthorityKey({
      holdId: rotating.holdId, role: "OWNER", authority: revokeAuth, reason: "owner key compromised",
    });
    const revokedOwnerRelease = lifecycle.releaseHold({
      holdId: rotating.holdId,
      reason: "owner approved",
      authority: signHoldApproval({
        action: "RELEASE", holdId: rotating.holdId, actorId: "owner-1", reason: "owner approved",
        issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T01:00:00.000Z",
        privateKey: ownerKeys.privateKey,
      }),
    });
    const rotateAuth = signHoldApproval({
      action: "ROTATE_KEY", role: "BACKUP", newPublicKey: nextBackupPublicKey,
      holdId: rotating.holdId, actorId: "owner-2", reason: "routine rotation",
      issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T01:00:00.000Z",
      privateKey: backupKeys.privateKey,
    });
    const rotated = lifecycle.rotateAuthorityKey({
      holdId: rotating.holdId, role: "BACKUP", newPublicKey: nextBackupPublicKey,
      authority: rotateAuth, reason: "routine rotation",
    });
    const rotatedOutRelease = lifecycle.releaseHold({
      holdId: rotating.holdId,
      reason: "backup approved",
      authority: signHoldApproval({
        action: "RELEASE", holdId: rotating.holdId, actorId: "owner-2", reason: "backup approved",
        issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T01:00:00.000Z",
        privateKey: backupKeys.privateKey,
      }),
    });
    const rotatedRelease = lifecycle.releaseHold({
      holdId: rotating.holdId,
      reason: "backup approved",
      authority: signHoldApproval({
        action: "RELEASE", holdId: rotating.holdId, actorId: "owner-2", reason: "backup approved",
        issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T01:00:00.000Z",
        privateKey: nextBackupKeys.privateKey,
      }),
    });
    const attesterKeys = generateKeyPairSync("ed25519");
    const attesterPublicKey = attesterKeys.publicKey.export({ type: "spki", format: "pem" });
    const identityLifecycle = createHoldLifecycle({
      now: () => "2026-12-24T00:00:00.000Z",
      identityAttesters: [{ attesterId: "idp-1", publicKey: attesterPublicKey }],
    });
    const identityRequest = {
      jobId: "job-identity",
      amountCents: 75,
      ownerId: "owner-1",
      backupOwnerId: null,
      expiresAt: "2026-12-24T01:00:00.000Z",
      escalationAt: "2026-12-24T01:00:00.000Z",
      applicationId: null,
      ownerPublicKey,
      backupOwnerPublicKey: null,
      requestNonce: "req-nonce-selfcheck-1",
    };
    const ownerClaim = signIdentityClaim({
      attesterId: "idp-1",
      actorId: "owner-1",
      role: "OWNER",
      subjectId: "sub-owner-1",
      publicKey: ownerPublicKey,
      provider: "webauthn",
      assurance: "ATTESTED",
      evidenceDigest: "sha256:identity-evidence-1",
      requestDigest: holdRequestDigest(identityRequest),
      requestNonce: identityRequest.requestNonce,
      issuedAt: "2026-12-24T00:00:00.000Z",
      expiresAt: "2026-12-24T01:00:00.000Z",
      privateKey: attesterKeys.privateKey,
    });
    const identityCreated = identityLifecycle.createHold({
      ...identityRequest,
      identityRequired: true,
      ownerIdentityClaim: ownerClaim,
    });
    const identityReplay = identityLifecycle.createHold({
      ...identityRequest,
      identityRequired: true,
      ownerIdentityClaim: ownerClaim,
    });
    let identityRelease = { ok: false, code: "CREATE_FAILED" };
    let identityBound = false;
    if (identityCreated.ok) {
      const identityHold = identityLifecycle.getHold(identityCreated.holdId);
      const ownerBinding = identityHold?.identityBindings?.OWNER;
      identityBound = ownerBinding?.status === "VERIFIED";
      identityRelease = identityLifecycle.releaseHold({
        holdId: identityCreated.holdId,
        reason: "owner approved",
        authority: signHoldApproval({
          action: "RELEASE",
          holdId: identityCreated.holdId,
          actorId: "owner-1",
          reason: "owner approved",
          issuedAt: "2026-12-24T00:00:00.000Z",
          expiresAt: "2026-12-24T01:00:00.000Z",
          privateKey: ownerKeys.privateKey,
          identityBindingId: ownerBinding?.bindingId ?? null,
          claimDigest: ownerBinding?.claimDigest ?? null,
        }),
      });
    }
    const bindRequest = {
      jobId: "job-bind-identity",
      amountCents: 60,
      ownerId: "owner-1",
      ownerPublicKey,
      expiresAt: "2026-12-24T01:00:00.000Z",
      applicationId: null,
    };
    const bindHold = identityLifecycle.createHold(bindRequest);
    let boundIdentity = { ok: false };
    if (bindHold.ok) {
      const bindClaim = signIdentityClaim({
        attesterId: "idp-1",
        actorId: "owner-1",
        role: "OWNER",
        subjectId: "sub-owner-1",
        publicKey: ownerPublicKey,
        provider: "oidc-sso",
        assurance: "ATTESTED",
        evidenceDigest: "sha256:identity-evidence-2",
        holdId: bindHold.holdId,
        issuedAt: "2026-12-24T00:00:00.000Z",
        expiresAt: "2026-12-24T01:00:00.000Z",
        privateKey: attesterKeys.privateKey,
      });
      boundIdentity = identityLifecycle.bindAuthorityIdentity({
        holdId: bindHold.holdId,
        role: "OWNER",
        claim: bindClaim,
        reason: "bind identity",
        authority: signHoldApproval({
          action: "BIND_IDENTITY",
          role: "OWNER",
          holdId: bindHold.holdId,
          actorId: "owner-1",
          reason: "bind identity",
          issuedAt: "2026-12-24T00:00:00.000Z",
          expiresAt: "2026-12-24T01:00:00.000Z",
          privateKey: ownerKeys.privateKey,
        }),
      });
    }
    const cases = [
      ["hold is created as HOLD", created.ok && created.state === "ACTIVE" && created.decision === "HOLD"],
      ["active hold stays HOLD", active.state === "ACTIVE" && active.decision === "HOLD" && active.failClosed === true],
      ["expired hold is not ALLOW", expired.state === "EXPIRED" && expired.decision === "HOLD"],
      ["expired hold escalates to human queue", esc.escalated === 1 && esc.events[0].humanQueue === true],
      ["application cannot release its own hold", appRelease.ok === false && appRelease.code === "APPLICATION_CANNOT_RELEASE_OWN_HOLD"],
      ["self-asserted authority cannot release", noAuth.ok === false && noAuth.code === "UNDOCUMENTED_AUTHORITY"],
      ["forged signature cannot release", forged.ok === false && forged.code === "INVALID_APPROVAL_SIGNATURE"],
      ["signed owner approval can release", released.ok === true && released.state === "RELEASED" && released.decision === "ALLOW"],
      ["backup can revoke a compromised owner key", revoked.ok === true && revoked.role === "OWNER" && typeof revoked.revokedKeyId === "string"],
      ["revoked owner key cannot approve release", revokedOwnerRelease.ok === false && revokedOwnerRelease.code === "HOLD_KEY_REVOKED"],
      ["backup key rotates by signed approval", rotated.ok === true && rotated.role === "BACKUP" && typeof rotated.previousKeyId === "string" && typeof rotated.keyId === "string"],
      ["rotated-out key cannot approve release", rotatedOutRelease.ok === false && rotatedOutRelease.code === "HOLD_KEY_REVOKED"],
      ["rotated-in key can release", rotatedRelease.ok === true && rotatedRelease.state === "RELEASED" && rotatedRelease.decision === "ALLOW"],
      ["identity-bound hold records verified subject", identityCreated.ok === true && identityBound === true],
      ["reused identity request nonce is rejected", identityReplay.ok === false && identityReplay.code === "HOLD_REQUEST_NONCE_REPLAY"],
      ["identity-bound hold releases with signed owner approval", identityRelease.ok === true && identityRelease.state === "RELEASED" && identityRelease.decision === "ALLOW"],
      ["existing hold binds identity with signed approval and attester claim", boundIdentity.ok === true && boundIdentity.subjectId === "sub-owner-1"],
    ];
    const ok = cases.every(([, pass]) => pass);
    return { ok, cases };
  }

  if (autoEscalateIntervalMs) startTimer(autoEscalateIntervalMs);

  return Object.freeze({
    version: HOLD_LIFECYCLE_VERSION,
    prototypeStatus,
    status,
    createHold,
    getHold,
    statusHold: status,
    escalateExpired,
    releaseHold,
    closeHold,
    rotateAuthorityKey,
    revokeAuthorityKey,
    bindAuthorityIdentity,
    reattestAuthorityIdentity,
    revokeIdentityBinding,
    pendingEscalations,
    acknowledgeEscalation,
    listHolds,
    startTimer,
    stopTimer,
    selfCheck,
  });
}

// Back-compat aliases for tests and callers.
// The hold status function is exposed as `statusHold` above; keep `status` as prototype status.

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--self-check") || args.length === 0) {
    const lifecycle = createHoldLifecycle();
    const result = lifecycle.selfCheck();
    console.log(`HOLD LIFECYCLE — ${HOLD_LIFECYCLE_VERSION}`);
    for (const [label, pass] of result.cases) console.log(`  ${pass ? "PASS" : "FAIL"}  ${label}`);
    console.log(`\nHOLD LIFECYCLE SELF-CHECK: ${result.ok ? "PASS" : "FAIL"}`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  console.log("usage: node packages/hold-lifecycle/index.mjs --self-check");
  process.exitCode = 2;
}

export function status() {
  const lifecycle = createHoldLifecycle();
  return lifecycle.prototypeStatus();
}

export function selfCheck() {
  const lifecycle = createHoldLifecycle();
  return lifecycle.selfCheck();
}

if (process.argv[1] && process.argv[1].endsWith("index.mjs")) main();


// Policy-bound authority (CG-HOLD/POLICY/1 reference)
export * from './policy-authority.mjs';
