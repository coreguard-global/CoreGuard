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
export const HOLD_APPROVAL_ACTIONS = Object.freeze(["RELEASE", "CLOSE", "REFUND", "ACK_ESCALATION"]);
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
    disposition,
    eventId,
    reason,
    issuedAt,
    expiresAt,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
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
} = {}) {
  if (!HOLD_APPROVAL_ACTIONS.includes(action)) {
    throw new TypeError(`signHoldApproval: action must be one of ${HOLD_APPROVAL_ACTIONS.join(", ")}`);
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
  const digest = holdApprovalDigest({ action, holdId, actorId, disposition, eventId, reason, issuedAt, expiresAt });
  const signature = edSign(null, Buffer.from(digest, "utf8"), privateKey).toString("hex");
  return { actorId, issuedAt, expiresAt, signature };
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
    holds = new Map(Object.entries(parsed.holds));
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
    const id = holdReceiptId({ jobId, amountCents, ownerId, expiresAt, now: now() });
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
      applicationId,
      reason,
      createdAt: now(),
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
   * digest bound to this hold, action, actor, disposition/event and reason.
   * The public key is taken ONLY from the key registered on the hold (or its
   * escalation event) at creation time; a caller-supplied key is never trusted.
   * Fail-closed codes: UNDOCUMENTED_AUTHORITY (unsigned/malformed authority),
   * UNAUTHORIZED_ACTOR (actor is not owner/backup), HOLD_AUTHORITY_UNCONFIGURED
   * (no Ed25519 key registered for that actor), INVALID_APPROVAL (bad validity
   * window), APPROVAL_EXPIRED, INVALID_APPROVAL_SIGNATURE.
   */
  function authorityDenial(authority, hold, context) {
    if (!authority || typeof authority !== "object") return "UNDOCUMENTED_AUTHORITY";
    const { actorId, issuedAt, expiresAt, signature } = authority;
    if (
      typeof actorId !== "string" || actorId.length === 0 ||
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
    const publicKeyPem = actorId === hold.ownerId ? hold.ownerPublicKey ?? null : hold.backupOwnerPublicKey ?? null;
    if (!publicKeyPem) return "HOLD_AUTHORITY_UNCONFIGURED";
    let publicKey;
    try {
      publicKey = createPublicKey(publicKeyPem);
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

  function pendingEscalations() {
    return escalations.filter((e) => !e.acknowledged);
  }

  function acknowledgeEscalation(eventId, authority) {
    const event = escalations.find((e) => e.eventId === eventId);
    if (!event) return { ok: false, code: "NO_SUCH_ESCALATION" };
    const denial = authorityDenial(
      authority,
      {
        holdId: event.holdId,
        ownerId: event.ownerId,
        backupOwnerId: event.backupOwnerId,
        ownerPublicKey: event.ownerPublicKey ?? null,
        backupOwnerPublicKey: event.backupOwnerPublicKey ?? null,
      },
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
      note: "In-process prototype. Not a production service. Hold approvals are Ed25519 signatures bound to hold/action/actor and checked against keys registered on the hold; external identity and key provisioning are not production features.",
    };
  }

  function selfCheck() {
    const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
    const ownerKeys = generateKeyPairSync("ed25519");
    const strangerKeys = generateKeyPairSync("ed25519");
    const ownerPublicKey = ownerKeys.publicKey.export({ type: "spki", format: "pem" });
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
    const cases = [
      ["hold is created as HOLD", created.ok && created.state === "ACTIVE" && created.decision === "HOLD"],
      ["active hold stays HOLD", active.state === "ACTIVE" && active.decision === "HOLD" && active.failClosed === true],
      ["expired hold is not ALLOW", expired.state === "EXPIRED" && expired.decision === "HOLD"],
      ["expired hold escalates to human queue", esc.escalated === 1 && esc.events[0].humanQueue === true],
      ["application cannot release its own hold", appRelease.ok === false && appRelease.code === "APPLICATION_CANNOT_RELEASE_OWN_HOLD"],
      ["self-asserted authority cannot release", noAuth.ok === false && noAuth.code === "UNDOCUMENTED_AUTHORITY"],
      ["forged signature cannot release", forged.ok === false && forged.code === "INVALID_APPROVAL_SIGNATURE"],
      ["signed owner approval can release", released.ok === true && released.state === "RELEASED" && released.decision === "ALLOW"],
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
