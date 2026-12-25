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
export const HOLD_APPROVAL_ACTIONS = Object.freeze(["RELEASE", "CLOSE", "REFUND", "ACK_ESCALATION", "ROTATE_KEY", "REVOKE_KEY"]);
export const HOLD_AUTHORITY_ROLES = Object.freeze(["OWNER", "BACKUP"]);
export const HOLD_KEY_STATUSES = Object.freeze(["ACTIVE", "ROTATED", "REVOKED"]);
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
} = {}) {
  if (!HOLD_APPROVAL_ACTIONS.includes(action)) {
    throw new TypeError(`signHoldApproval: action must be one of ${HOLD_APPROVAL_ACTIONS.join(", ")}`);
  }
  const keyChangeAction = action === "ROTATE_KEY" || action === "REVOKE_KEY";
  if (keyChangeAction) {
    if (!HOLD_AUTHORITY_ROLES.includes(role)) {
      throw new TypeError(`signHoldApproval: role must be one of ${HOLD_AUTHORITY_ROLES.join(", ")} for ${action}`);
    }
    if (disposition !== null || eventId !== null) {
      throw new TypeError(`signHoldApproval: disposition/eventId are not valid for ${action}`);
    }
  } else if (role !== null) {
    throw new TypeError("signHoldApproval: role is only valid for ROTATE_KEY and REVOKE_KEY");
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
  const digest = holdApprovalDigest({ action, holdId, actorId, keyId, role, newKeyId, disposition, eventId, reason, issuedAt, expiresAt });
  const signature = edSign(null, Buffer.from(digest, "utf8"), privateKey).toString("hex");
  return { actorId, keyId, issuedAt, expiresAt, signature };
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
  return hold;
}

export function createHoldLifecycle({
  storePath = null,
  now = () => new Date().toISOString(),
  escalationSink = null,
  autoEscalateIntervalMs = null,
} = {}) {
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
    const createdAt = now();
    const id = holdReceiptId({ jobId, amountCents, ownerId, expiresAt, now: createdAt });
    if (holds.has(id)) {
      // Never overwrite an existing hold (a closed/released hold would be
      // silently re-opened as ACTIVE). Fail closed on an id collision.
      return { ok: false, code: "HOLD_ID_COLLISION", holdId: id };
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
    return { ok: true, holdId: id, state: "ACTIVE", decision: "HOLD" };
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
  function rotateAuthorityKey({ holdId, role, newPublicKey, authority, reason = null } = {}) {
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
    const previousAuthorityKeys = JSON.parse(JSON.stringify(hold.authorityKeys));
    const previousKeyEvents = JSON.parse(JSON.stringify(hold.keyEvents));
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
    try {
      persist();
    } catch (error) {
      hold.authorityKeys = previousAuthorityKeys;
      hold.keyEvents = previousKeyEvents;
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
    try {
      persist();
    } catch (error) {
      hold.authorityKeys = previousAuthorityKeys;
      hold.keyEvents = previousKeyEvents;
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
      runMode: "OFFLINE_PROTOTYPE",
      persistence: storePath ? "JSON_FILE" : "MEMORY_ONLY",
      timer: timer ? "RUNNING" : "STOPPED",
      humanQueue: "NOT_PRODUCTION",
      automaticExpiry: "IMPLEMENTED_IN_PROCESS",
      humanEscalation: "IMPLEMENTED_IN_PROCESS",
      authorityModel: "ED25519_SIGNED_APPROVAL_BOUND_TO_HOLD",
      authorityAssurance: "SIGNATURE_VERIFIED_AGAINST_HOLD_REGISTERED_KEY",
      keyRotation: "IMPLEMENTED_IN_PROCESS",
      keyRevocation: "IMPLEMENTED_IN_PROCESS",
      note: "In-process prototype. Not a production service. Hold approvals are Ed25519 signatures bound to hold/action/actor and checked against keys registered on the hold. Owner and backup keys rotate or revoke only through signed approvals bound to the hold; a rotated or revoked key cannot approve later actions. External identity and key provisioning are not production features.",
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
