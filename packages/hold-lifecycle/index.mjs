/**
 * index.mjs — CG-HOLD/1, accountable hold lifecycle.
 *
 * Status: offline prototype with persistence and a timer.
 * - Persistence is a JSON file when storePath is set.
 * - The timer calls escalateExpired on an interval.
 * - The lifecycle is still not integrated into agent-gate decisions.
 * - Automatic expiry and human escalation are not production features.
 */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const HOLD_LIFECYCLE_VERSION = "CG-HOLD/1";
export const HOLD_STATES = Object.freeze(["ACTIVE", "EXPIRED", "ESCALATED", "CLOSED", "RELEASED", "REFUNDED"]);

export function holdReceiptId(input) {
  return `hold_${createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 20)}`;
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
   * PROTOTYPE HARDENING ONLY — NOT AUTHENTICATION.
   *
   * `authority` is a caller-supplied plain object in this in-process prototype.
   * Both `documented: true` and `actorId` are self-asserted and can be forged
   * by anyone who can call this API. This check only prevents accidental
   * non-owner release/closure and obvious typos (UNDOCUMENTED_AUTHORITY / 
   * UNAUTHORIZED_ACTOR). Real documented authority (authenticated actor
   * identity, signed human approval, tamper-evident audit trail) is NOT built
   * — see docs/CG-HOLD-1.md.
   */
  function authorityDenial(authority, hold) {
    if (!authority || typeof authority !== "object") return "UNDOCUMENTED_AUTHORITY";
    if (authority.documented !== true || typeof authority.actorId !== "string" || authority.actorId.length === 0) {
      return "UNDOCUMENTED_AUTHORITY";
    }
    const allowed = [hold.ownerId, hold.backupOwnerId].filter((id) => typeof id === "string" && id.length > 0);
    if (!allowed.includes(authority.actorId)) return "UNAUTHORIZED_ACTOR";
    return null;
  }

  function releaseHold({ holdId, authority, reason = null } = {}) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    if (hold.applicationId && authority && authority.actorId === hold.applicationId) {
      return { ok: false, code: "APPLICATION_CANNOT_RELEASE_OWN_HOLD", holdId };
    }
    const denial = authorityDenial(authority, hold);
    if (denial) {
      return { ok: false, code: denial, holdId };
    }
    if (hold.state === "CLOSED" || hold.state === "RELEASED" || hold.state === "REFUNDED") {
      return { ok: false, code: "HOLD_ALREADY_CLOSED", holdId, state: hold.state };
    }
    hold.state = "RELEASED";
    hold.decision = "ALLOW";
    hold.closedBy = authority.actorId;
    hold.closedReason = reason || "released by documented authority";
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
    const denial = authorityDenial(authority, hold);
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
    hold.closedReason = reason || disposition.toLowerCase();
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
    const denial = authorityDenial(authority, { ownerId: event.ownerId, backupOwnerId: event.backupOwnerId });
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
      authorityModel: "SELF_ASSERTED_PROTOTYPE_HARDENING_NOT_AUTHENTICATION",
      note: "In-process prototype. Not a production service; authority checks are self-asserted, not authentication.",
    };
  }

  function selfCheck() {
    const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
    const created = lifecycle.createHold({
      jobId: "job-1",
      amountCents: 100,
      ownerId: "owner-1",
      backupOwnerId: "owner-2",
      expiresAt: "2026-12-24T01:00:00.000Z",
      applicationId: "app-1",
    });
    const active = lifecycle.status(created.holdId, "2026-12-24T00:30:00.000Z");
    const expired = lifecycle.status(created.holdId, "2026-12-24T02:00:00.000Z");
    const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
    const appRelease = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "app-1", documented: true }, reason: "app tries" });
    const noAuth = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "owner-1", documented: false }, reason: "no docs" });
    const docAuth = { actorId: "owner-1", documented: true };
    const released = lifecycle.releaseHold({ holdId: created.holdId, authority: docAuth, reason: "owner approved" });
    const cases = [
      ["hold is created as HOLD", created.ok && created.state === "ACTIVE" && created.decision === "HOLD"],
      ["active hold stays HOLD", active.state === "ACTIVE" && active.decision === "HOLD" && active.failClosed === true],
      ["expired hold is not ALLOW", expired.state === "EXPIRED" && expired.decision === "HOLD"],
      ["expired hold escalates to human queue", esc.escalated === 1 && esc.events[0].humanQueue === true],
      ["application cannot release its own hold", appRelease.ok === false && appRelease.code === "APPLICATION_CANNOT_RELEASE_OWN_HOLD"],
      ["undocumented authority cannot release", noAuth.ok === false && noAuth.code === "UNDOCUMENTED_AUTHORITY"],
      ["documented owner can release", released.ok === true && released.state === "RELEASED" && released.decision === "ALLOW"],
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
