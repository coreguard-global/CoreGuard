/**
 * index.mjs — CG-HOLD/1, accountable hold lifecycle (OFFLINE_PROTOTYPE).
 *
 * This package is an in-memory prototype. It has no persistence, no timer,
 * and no production human queue. Automatic expiry and human escalation are
 * NOT built here. A hold that expires without a response fails closed.
 *
 * What this is: a hold is not a delay. A hold is a decision that stays
 * unauthorised until a named owner acts, and it expires into a human queue
 * rather than into an ALLOW.
 *
 * Rules:
 *   - DENY is a decision. HOLD is the absence of enough evidence.
 *   - An expired hold never becomes ALLOW. It fails closed.
 *   - The calling application cannot release its own hold.
 *   - Every hold has a named owner, a backup owner, an expiry, and an
 *     escalation time.
 *   - A human change or closure needs documented authority and a verifiable
 *     receipt.
 */

import { createHash, randomUUID } from "node:crypto";

export const HOLD_LIFECYCLE_VERSION = "CG-HOLD/1";
export const HOLD_STATES = Object.freeze(["ACTIVE", "EXPIRED", "ESCALATED", "CLOSED", "RELEASED", "REFUNDED"]);
export const HOLD_DECISIONS = Object.freeze(["HOLD", "DENY", "ALLOW"]);

export function holdReceiptId(input) {
  return `hold_${createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 20)}`;
}

export function createHoldLifecycle({ now = () => new Date().toISOString(), escalationSink = null } = {}) {
  const holds = new Map();
  const escalations = [];

  function createHold({
    jobId = null,
    amountCents,
    ownerId,
    backupOwnerId = null,
    expiresAt,
    escalationAt = null,
    reason = "insufficient evidence",
    applicationId = null,
  } = {}) {
    if (typeof ownerId !== "string" || ownerId.length === 0) {
      throw new TypeError("createHold: ownerId is required");
    }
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
    const hold = {
      holdId: id,
      jobId,
      amountCents,
      ownerId,
      backupOwnerId,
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
    if (state === "ACTIVE" && isExpired(hold, instant)) {
      state = "EXPIRED";
    }
    return {
      ok: true,
      holdId,
      state,
      decision: state === "ACTIVE" ? "HOLD" : state === "EXPIRED" ? "HOLD" : hold.decision,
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
    return { ok: true, escalated: escalated.length, events: escalated };
  }

  function assertAuthority(authority) {
    if (!authority || typeof authority !== "object") return false;
    return authority.documented === true && typeof authority.actorId === "string" && authority.actorId.length > 0;
  }

  function releaseHold({ holdId, authority, reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (hold.applicationId && authority && authority.actorId === hold.applicationId) {
      return { ok: false, code: "APPLICATION_CANNOT_RELEASE_OWN_HOLD", holdId };
    }
    if (!assertAuthority(authority)) {
      return { ok: false, code: "UNDOCUMENTED_AUTHORITY", holdId };
    }
    if (hold.state === "CLOSED" || hold.state === "RELEASED" || hold.state === "REFUNDED") {
      return { ok: false, code: "HOLD_ALREADY_CLOSED", holdId, state: hold.state };
    }
    hold.state = "RELEASED";
    hold.decision = "ALLOW";
    hold.closedBy = authority.actorId;
    hold.closedReason = reason || "released by documented authority";
    hold.ownerResponse = { action: "RELEASE", authority, at: now() };
    return { ok: true, holdId, state: "RELEASED", decision: "ALLOW", closedBy: hold.closedBy };
  }

  function closeHold({ holdId, authority, disposition = "REFUNDED", reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (!["REFUNDED", "CLOSED"].includes(disposition)) {
      return { ok: false, code: "INVALID_DISPOSITION", holdId };
    }
    if (!assertAuthority(authority)) {
      return { ok: false, code: "UNDOCUMENTED_AUTHORITY", holdId };
    }
    if (hold.applicationId && authority.actorId === hold.applicationId) {
      return { ok: false, code: "APPLICATION_CANNOT_CLOSE_OWN_HOLD", holdId };
    }
    hold.state = disposition;
    hold.decision = disposition === "REFUNDED" ? "DENY" : "HOLD";
    hold.closedBy = authority.actorId;
    hold.closedReason = reason || disposition.toLowerCase();
    hold.ownerResponse = { action: disposition, authority, at: now() };
    return { ok: true, holdId, state: hold.state, decision: hold.decision, closedBy: hold.closedBy };
  }

  function pendingEscalations() {
    return escalations.filter((e) => !e.acknowledged);
  }

  function acknowledgeEscalation(eventId, authority) {
    if (!assertAuthority(authority)) return { ok: false, code: "UNDOCUMENTED_AUTHORITY" };
    const event = escalations.find((e) => e.eventId === eventId);
    if (!event) return { ok: false, code: "NO_SUCH_ESCALATION" };
    event.acknowledged = true;
    event.acknowledgedBy = authority.actorId;
    event.acknowledgedAt = now();
    return { ok: true, eventId, acknowledgedBy: authority.actorId };
  }

  function listHolds() {
    return [...holds.values()].map((h) => ({ ...h }));
  }

  function selfCheck() {
    const cases = [];
    const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
    const created = lifecycle.createHold({
      jobId: "job-1",
      amountCents: 100,
      ownerId: "owner-1",
      backupOwnerId: "owner-2",
      expiresAt: "2026-12-24T01:00:00.000Z",
      applicationId: "app-1",
    });
    cases.push(["hold is created as HOLD", created.ok && created.state === "ACTIVE" && created.decision === "HOLD"]);
    const active = lifecycle.status(created.holdId, "2026-12-24T00:30:00.000Z");
    cases.push(["active hold stays HOLD", active.state === "ACTIVE" && active.decision === "HOLD" && active.failClosed === true]);
    const expired = lifecycle.status(created.holdId, "2026-12-24T02:00:00.000Z");
    cases.push(["expired hold is not ALLOW", expired.state === "EXPIRED" && expired.decision === "HOLD"]);
    const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
    cases.push(["expired hold escalates to human queue", esc.escalated === 1 && esc.events[0].humanQueue === true]);
    const appRelease = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "app-1", documented: true }, reason: "app tries" });
    cases.push(["application cannot release its own hold", appRelease.ok === false && appRelease.code === "APPLICATION_CANNOT_RELEASE_OWN_HOLD"]);
    const noAuth = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "owner-1", documented: false }, reason: "no docs" });
    cases.push(["undocumented authority cannot release", noAuth.ok === false && noAuth.code === "UNDOCUMENTED_AUTHORITY"]);
    const docAuth = { actorId: "owner-1", documented: true };
    const released = lifecycle.releaseHold({ holdId: created.holdId, authority: docAuth, reason: "owner approved" });
    cases.push(["documented owner can release", released.ok === true && released.state === "RELEASED" && released.decision === "ALLOW"]);
    const ok = cases.every(([, pass]) => pass);
    return { ok, cases };
  }

  function prototypeStatus() {
    return {
      version: HOLD_LIFECYCLE_VERSION,
      runMode: "OFFLINE_PROTOTYPE",
      persistence: "NOT_BUILT",
      timer: "NOT_BUILT",
      humanQueue: "NOT_BUILT",
      automaticExpiry: "NOT_BUILT",
      humanEscalation: "NOT_BUILT",
      note: "In-memory prototype only.",
    };
  }

  return Object.freeze({
    version: HOLD_LIFECYCLE_VERSION,
    prototypeStatus,
    createHold,
    getHold,
    status,
    escalateExpired,
    releaseHold,
    closeHold,
    pendingEscalations,
    acknowledgeEscalation,
    listHolds,
    selfCheck,
  });
}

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
