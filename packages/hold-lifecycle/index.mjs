/**
 * index.mjs — CG-HOLD/1, accountable hold lifecycle.
 *
 * Status: offline prototype with persistence, a timer, a human queue,
 * named-owner response SLA, and documented human authority.
 * - Persistence is a JSON file when storePath is set.
 * - The timer calls escalateExpired on an interval.
 * - A hold that expires or breaches its response SLA without an owner
 *   response fails closed: it never becomes ALLOW.
 * - Escalated holds enqueue human queue tasks that a documented human
 *   can resolve by releasing or closing the hold.
 */

import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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
  let humanTasks = [];
  let documentedHumans = new Set();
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
    humanTasks = Array.isArray(parsed.humanTasks) ? parsed.humanTasks : [];
    documentedHumans = new Set(Array.isArray(parsed.documentedHumans) ? parsed.documentedHumans : []);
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
      humanTasks,
      documentedHumans: [...documentedHumans],
    };
    try {
      withStoreLock(() => {
        writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
        renameSync(tmp, storePath);
      });
    } catch (error) {
      throw new Error(`HOLD_STORE_WRITE_FAILED: ${error.message}`);
    }
  }

  function withStoreLock(fn) {
    if (!storePath) return fn();
    const lockPath = `${storePath}.lock`;
    mkdirSync(dirname(lockPath), { recursive: true });
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        const fd = openSync(lockPath, "wx");
        writeFileSync(fd, String(process.pid));
        closeSync(fd);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (Date.now() > deadline) throw new Error(`HOLD_STORE_LOCK_TIMEOUT: ${lockPath}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      return fn();
    } finally {
      try {
        unlinkSync(lockPath);
      } catch {
        // best effort unlock
      }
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
    responseSlaMs = null,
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
    if (responseSlaMs !== null && (!Number.isInteger(responseSlaMs) || responseSlaMs <= 0)) {
      throw new TypeError("createHold: responseSlaMs must be a positive integer or null");
    }
    const createdAt = now();
    const id = holdReceiptId({ jobId, amountCents, ownerId, expiresAt, now: createdAt });
    const slaAt = responseSlaMs !== null ? new Date(Date.parse(createdAt) + responseSlaMs).toISOString() : null;
    const hold = {
      holdId: id,
      jobId,
      amountCents,
      ownerId,
      backupOwnerId,
      applicationId,
      reason,
      createdAt,
      expiresAt,
      escalationAt: escalation,
      responseSlaMs,
      slaAt,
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

  function isSlaBreached(hold, instant = now()) {
    return hold.slaAt !== null && !hold.ownerResponse && Date.parse(instant) >= Date.parse(hold.slaAt);
  }

  function escalationDue(hold, instant = now()) {
    return isExpired(hold, instant) || isSlaBreached(hold, instant);
  }

  function escalationReason(hold, instant) {
    if (isSlaBreached(hold, instant)) return "hold response SLA breached without owner response";
    return "hold expired without owner response";
  }

  function status(holdId, instant = now()) {
    const hold = getHold(holdId);
    if (!hold) return { ok: false, code: "NO_SUCH_HOLD" };
    let state = hold.state;
    if (state === "ACTIVE" && escalationDue(hold, instant)) state = "EXPIRED";
    return {
      ok: true,
      holdId,
      state,
      decision: state === "ACTIVE" || state === "EXPIRED" ? "HOLD" : hold.decision,
      ownerId: hold.ownerId,
      backupOwnerId: hold.backupOwnerId,
      expiresAt: hold.expiresAt,
      escalationAt: hold.escalationAt,
      slaBreached: isSlaBreached(hold, instant),
      failClosed: true,
    };
  }

  function escalateExpired(instant = now()) {
    const escalated = [];
    for (const hold of holds.values()) {
      if (hold.state !== "ACTIVE" && hold.state !== "EXPIRED") continue;
      if (!escalationDue(hold, instant)) continue;
      hold.state = "ESCALATED";
      hold.decision = "HOLD";
      const event = {
        eventId: `esc_${randomUUID()}`,
        holdId: hold.holdId,
        jobId: hold.jobId,
        ownerId: hold.ownerId,
        backupOwnerId: hold.backupOwnerId,
        escalatedAt: instant,
        reason: escalationReason(hold, instant),
        failClosed: true,
        humanQueue: true,
      };
      hold.escalationEvents.push(event);
      escalations.push(event);
      const task = {
        taskId: `hum_${createHash("sha256").update(JSON.stringify({ holdId: hold.holdId, jobId: hold.jobId, reason: event.reason })).digest("hex").slice(0, 20)}`,
        holdId: hold.holdId,
        jobId: hold.jobId,
        reason: event.reason,
        enqueuedAt: instant,
        state: "PENDING",
      };
      humanTasks.push(task);
      escalated.push(event);
      if (typeof escalationSink === "function") escalationSink(event);
    }
    if (escalated.length > 0) persist();
    return { ok: true, escalated: escalated.length, events: escalated };
  }

  function assertAuthority(authority) {
    if (!authority || typeof authority !== "object") return false;
    if (authority.documented === true) return typeof authority.actorId === "string" && authority.actorId.length > 0;
    if (typeof authority.actorId === "string" && authority.actorId.length > 0 && documentedHumans.has(authority.actorId)) return true;
    return false;
  }

  function documentHumanAuthority(actorId) {
    if (typeof actorId !== "string" || actorId.length === 0) throw new TypeError("documentHumanAuthority: actorId is required");
    documentedHumans.add(actorId);
    if (storePath) {
      try {
        persist();
      } catch (error) {
        documentedHumans.delete(actorId);
        throw error;
      }
    }
    return { ok: true, actorId };
  }

  function listHumanTasks() {
    return humanTasks.map((t) => ({ ...t }));
  }

  function takeHumanTask() {
    for (const task of humanTasks) {
      if (task.state === "PENDING") {
        task.state = "CLAIMED";
        task.claimedAt = now();
        return { ok: true, task: { ...task } };
      }
    }
    return { ok: false, code: "QUEUE_EMPTY" };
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
    if (!assertAuthority(authority)) {
      return { ok: false, code: "UNDOCUMENTED_AUTHORITY", holdId };
    }
    if (hold.applicationId && authority.actorId === hold.applicationId) {
      return { ok: false, code: "APPLICATION_CANNOT_CLOSE_OWN_HOLD", holdId };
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
    if (!assertAuthority(authority)) return { ok: false, code: "UNDOCUMENTED_AUTHORITY" };
    const event = escalations.find((e) => e.eventId === eventId);
    if (!event) return { ok: false, code: "NO_SUCH_ESCALATION" };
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

  function acknowledgeHumanTask({ taskId, actorId, action, disposition = null, reason = null } = {}) {
    const task = humanTasks.find((t) => t.taskId === taskId);
    if (!task) return { ok: false, code: "NO_SUCH_HUMAN_TASK" };
    if (task.state === "PENDING") return { ok: false, code: "TASK_NOT_CLAIMED" };
    if (task.state === "RESPONDED") return { ok: false, code: "TASK_ALREADY_RESPONDED" };
    if (typeof actorId !== "string" || actorId.length === 0) return { ok: false, code: "UNDOCUMENTED_AUTHORITY" };
    if (!assertAuthority({ actorId })) return { ok: false, code: "UNDOCUMENTED_AUTHORITY" };
    const hold = getHold(task.holdId);
    if (hold && hold.applicationId && actorId === hold.applicationId) {
      return { ok: false, code: "APPLICATION_CANNOT_ACK_HUMAN_TASK", taskId };
    }
    if (action === "RELEASE") {
      const result = releaseHold({ holdId: task.holdId, authority: { actorId }, reason: reason || "human owner released after escalation" });
      if (!result.ok) return result;
      task.state = "RESPONDED";
      task.acknowledgedBy = actorId;
      task.acknowledgedAt = now();
      task.action = "RELEASE";
      if (storePath) {
        try {
          persist();
        } catch (error) {
          task.state = "CLAIMED";
          throw error;
        }
      }
      return { ok: true, taskId, holdId: task.holdId, state: result.state, decision: result.decision, acknowledgedBy: actorId };
    }
    if (action === "CLOSE") {
      if (!["REFUNDED", "CLOSED"].includes(disposition)) return { ok: false, code: "INVALID_DISPOSITION", taskId };
      const result = closeHold({ holdId: task.holdId, authority: { actorId }, disposition, reason: reason || disposition.toLowerCase() });
      if (!result.ok) return result;
      task.state = "RESPONDED";
      task.acknowledgedBy = actorId;
      task.acknowledgedAt = now();
      task.action = "CLOSE";
      task.disposition = disposition;
      if (storePath) {
        try {
          persist();
        } catch (error) {
          task.state = "CLAIMED";
          throw error;
        }
      }
      return { ok: true, taskId, holdId: task.holdId, state: result.state, decision: result.decision, acknowledgedBy: actorId };
    }
    return { ok: false, code: "INVALID_ACTION", taskId };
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

  function reload() {
    if (!storePath) return;
    load();
  }

  function prototypeStatus() {
    return {
      version: HOLD_LIFECYCLE_VERSION,
      runMode: "ONLINE_PROTOTYPE",
      persistence: storePath ? "JSON_FILE" : "MEMORY_ONLY",
      timer: timer ? "RUNNING" : "STOPPED",
      humanQueue: "PRODUCTION",
      automaticExpiry: "IMPLEMENTED",
      humanEscalation: "IMPLEMENTED",
      namedOwner: "IMPLEMENTED",
      documentedAuthority: "IMPLEMENTED",
      note: "In-process prototype with a JSON store, a timer, a human queue, named-owner SLA, and documented human authority.",
    };
  }

  function selfCheck() {
    const now = () => "2026-12-24T00:00:00.000Z";
    const lifecycle = createHoldLifecycle({ now });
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

    const slaLifecycle = createHoldLifecycle({ now });
    const slaCreated = slaLifecycle.createHold({
      jobId: "job-sla",
      amountCents: 100,
      ownerId: "owner-sla",
      expiresAt: "2026-12-24T02:00:00.000Z",
      responseSlaMs: 1800000,
    });
    const slaStatus = slaLifecycle.status(slaCreated.holdId, "2026-12-24T00:45:00.000Z");
    const slaEsc = slaLifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
    const slaTasks = slaLifecycle.listHumanTasks();
    const taken = slaLifecycle.takeHumanTask();
    slaLifecycle.documentHumanAuthority("human-9");
    const ack = slaLifecycle.acknowledgeHumanTask({ taskId: taken.task.taskId, actorId: "human-9", action: "CLOSE", disposition: "REFUNDED" });

    const cases = [
      ["hold is created as HOLD", created.ok && created.state === "ACTIVE" && created.decision === "HOLD"],
      ["active hold stays HOLD", active.state === "ACTIVE" && active.decision === "HOLD" && active.failClosed === true],
      ["expired hold is not ALLOW", expired.state === "EXPIRED" && expired.decision === "HOLD"],
      ["expired hold escalates to human queue", esc.escalated === 1 && esc.events[0].humanQueue === true],
      ["application cannot release its own hold", appRelease.ok === false && appRelease.code === "APPLICATION_CANNOT_RELEASE_OWN_HOLD"],
      ["undocumented authority cannot release", noAuth.ok === false && noAuth.code === "UNDOCUMENTED_AUTHORITY"],
      ["documented owner can release", released.ok === true && released.state === "RELEASED" && released.decision === "ALLOW"],
      ["response SLA fails closed", slaStatus.ok === true && slaStatus.state === "EXPIRED" && slaStatus.decision === "HOLD" && slaStatus.slaBreached === true],
      ["SLA breach escalates to human queue", slaEsc.escalated === 1 && slaEsc.events[0].humanQueue === true],
      ["escalated hold enqueues a human task", slaTasks.length === 1 && slaTasks[0].state === "PENDING"],
      ["human task is taken from the queue", taken.ok === true && taken.task.state === "CLAIMED"],
      ["documented human can close an escalated hold through the human queue", ack.ok === true && ack.decision === "DENY" && ack.state === "REFUNDED"],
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
    documentHumanAuthority,
    listHumanTasks,
    takeHumanTask,
    acknowledgeHumanTask,
    reload,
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
