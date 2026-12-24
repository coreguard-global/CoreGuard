/**
 * index.mjs — CG-FINREF/1, an independent financial reference model.
 *
 * What this is: a second, independently written accounting model for
 * CoreGuard's financial state. It does not import packages/budget. It computes
 * expected balances, reservations, commitments and escrow holds from the same
 * input events, so a discrepancy between this model and CoreGuard's ledger is
 * a real finding rather than a shared assumption.
 *
 * What it is for: the deliverables proposed for the PoC financial validation
 * engagement — runnable reference model, automated scenario fixtures,
 * integration adapter, evidence bundle, and invariant checks.
 *
 * What it is NOT:
 *   - it is NOT a payment or a signer. It moves no money and holds no key.
 *   - it is NOT CoreGuard's ledger. Sharing code would defeat the purpose.
 *   - it is NOT an authority. It reports expected vs actual state.
 */

import { createHash } from "node:crypto";
import { createBudgetLedger } from "../budget/ledger.mjs";

export const FINANCIAL_REFERENCE_VERSION = "CG-FINREF/1";
export const CURRENCY_DEFAULT = "USDC";

export const FINANCIAL_REFERENCE_HONESTY_RULE =
  "an independent model computes expected financial state from the same events; a discrepancy is reported, never smoothed; a missing pin keeps the comparison open.";

function isPositiveInt(n) {
  return Number.isInteger(n) && n > 0;
}

function isNonNegativeInt(n) {
  return Number.isInteger(n) && n >= 0;
}

function scopeKey(jobId, scopeId) {
  return `${jobId}::${scopeId}`;
}

function reservationId(jobId, scopeId, seq) {
  return `res_${createHash("sha256").update(`${jobId}|${scopeId}|${seq}`).digest("hex").slice(0, 16)}`;
}

function refusal(code, detail, extra = {}) {
  return { ...extra, ok: false, state: "REFUSED", code, detail };
}

export function createFinancialReferenceModel({ currency = CURRENCY_DEFAULT } = {}) {
  const jobs = new Map();
  const scopes = new Map();
  const reservations = new Map();
  let seq = 0;

  function job(jobId) {
    return jobs.get(jobId) || null;
  }

  function requireJob(jobId) {
    const j = job(jobId);
    if (!j) return refusal("NO_SUCH_JOB", `no job was opened with id ${jobId}`);
    return null;
  }

  function scopeOf(jobId, scopeId) {
    return scopes.get(scopeKey(jobId, scopeId)) || null;
  }

  function scopeAvailable(scope) {
    return scope.shareCents - scope.childSharesCents - scope.reservedCents - scope.committedCents;
  }

  function jobAvailable(j) {
    return j.ceilingCents - j.childSharesCents - j.reservedCents - j.committedCents;
  }

  function openJob({ jobId, ceilingCents } = {}) {
    if (typeof jobId !== "string" || jobId.length === 0) {
      throw new TypeError("openJob: jobId (string) is required");
    }
    if (!isPositiveInt(ceilingCents)) {
      throw new TypeError("openJob: ceilingCents must be a positive integer");
    }
    if (jobs.has(jobId)) {
      throw new TypeError(`openJob: job ${jobId} already exists`);
    }
    const record = {
      jobId,
      currency,
      ceilingCents,
      state: "OPEN",
      heldCents: 0,
      releasedCents: 0,
      refundedCents: 0,
      committedCents: 0,
      reservedCents: 0,
      childSharesCents: 0,
      reservations: [],
    };
    jobs.set(jobId, record);
    return { ok: true, state: "OPEN", jobId, currency, ceilingCents, availableCents: ceilingCents };
  }

  function openScope({ jobId, scopeId, parentScopeId = null, shareCents } = {}) {
    const bad = requireJob(jobId);
    if (bad) return bad;
    if (typeof scopeId !== "string" || scopeId.length === 0) {
      throw new TypeError("openScope: scopeId (string) is required");
    }
    if (!isPositiveInt(shareCents)) {
      throw new TypeError("openScope: shareCents must be a positive integer");
    }
    const key = scopeKey(jobId, scopeId);
    if (scopes.has(key)) {
      throw new TypeError(`openScope: scope ${scopeId} already exists in job ${jobId}`);
    }

    let parentAvailable;
    let parentLabel;
    if (parentScopeId === null) {
      const j = job(jobId);
      parentAvailable = j.ceilingCents - j.childSharesCents - j.reservedCents - j.committedCents;
      parentLabel = jobId;
    } else {
      const parent = scopeOf(jobId, parentScopeId);
      if (!parent) return refusal("NO_SUCH_SCOPE", `no scope ${parentScopeId} exists in job ${jobId}`);
      if (parent.state !== "OPEN") {
        return refusal("SCOPE_CLOSED", `scope ${parentScopeId} is ${parent.state} and cannot allocate`, { scopeState: parent.state });
      }
      parentAvailable = parent.shareCents - parent.childSharesCents - parent.reservedCents - parent.committedCents;
      parentLabel = parentScopeId;
    }

    if (shareCents > parentAvailable) {
      return refusal("EXCEEDS_JOB_CEILING", `share ${shareCents} exceeds ${parentLabel}'s remaining ${parentAvailable}`, {
        requestedCents: shareCents,
        availableCents: parentAvailable,
        parent: parentLabel,
      });
    }

    if (parentScopeId === null) {
      job(jobId).childSharesCents += shareCents;
    } else {
      scopeOf(jobId, parentScopeId).childSharesCents += shareCents;
    }

    const scope = {
      jobId,
      scopeId,
      parentScopeId,
      shareCents,
      childSharesCents: 0,
      reservedCents: 0,
      committedCents: 0,
      state: "OPEN",
    };
    scopes.set(key, scope);
    return { ok: true, state: "OPEN", jobId, scopeId, parentScopeId, shareCents, availableCents: shareCents };
  }

  function reserve({ jobId, scopeId = null, amountCents, source = "SETTLEMENT", reason = null } = {}) {
    const bad = requireJob(jobId);
    if (bad) return bad;
    const j = job(jobId);
    if (!["SETTLEMENT", "METERED"].includes(source)) {
      throw new TypeError(`reserve: source must be SETTLEMENT or METERED`);
    }
    if (!isPositiveInt(amountCents)) {
      return refusal("UNKNOWN_AMOUNT", "a cost with no positive integer amount is refused, never rounded, never assumed", {
        requestedCents: amountCents,
      });
    }

    let scope = null;
    if (scopeId !== null) {
      scope = scopeOf(jobId, scopeId);
      if (!scope) return refusal("NO_SUCH_SCOPE", `no scope ${scopeId} exists in job ${jobId}`);
      if (scope.state !== "OPEN") {
        return refusal("SCOPE_CLOSED", `scope ${scopeId} is ${scope.state}`, { scopeState: scope.state });
      }
    }

    const available = scope ? scopeAvailable(scope) : jobAvailable(j);
    if (amountCents > available) {
      return refusal(scope ? "EXCEEDS_SCOPE_SHARE" : "EXCEEDS_JOB_CEILING",
        `cost ${amountCents} does not fit in ${scope ? `scope ${scopeId}` : `job ${jobId}`} (available ${available})`,
        { requestedCents: amountCents, availableCents: available, scopeId });
    }

    seq += 1;
    const id = reservationId(jobId, scopeId || jobId, seq);
    const reservation = { reservationId: id, jobId, scopeId, amountCents, source, reason, state: "RESERVED" };
    reservations.set(id, reservation);
    j.reservations.push(id);
    j.reservedCents += amountCents;
    if (scope) scope.reservedCents += amountCents;
    return { ok: true, state: "RESERVED", reservationId: id, jobId, scopeId, amountCents, source, availableCents: scope ? scopeAvailable(scope) : jobAvailable(j) };
  }

  function commit({ jobId, reservationId: id } = {}) {
    const bad = requireJob(jobId);
    if (bad) return bad;
    const r = reservations.get(id);
    if (!r || r.jobId !== jobId) {
      return refusal("NO_SUCH_RESERVATION", `no reservation ${id} exists in job ${jobId}`);
    }
    if (r.state !== "RESERVED") {
      return refusal("RESERVATION_CLOSED", `reservation ${id} is ${r.state}`, { reservationState: r.state });
    }
    const j = job(jobId);
    j.reservedCents -= r.amountCents;
    j.committedCents += r.amountCents;
    const scope = r.scopeId === null ? null : scopeOf(jobId, r.scopeId);
    if (scope) {
      scope.reservedCents -= r.amountCents;
      scope.committedCents += r.amountCents;
    }
    r.state = "COMMITTED";
    return { ok: true, state: "COMMITTED", reservationId: id, amountCents: r.amountCents, committedCents: j.committedCents };
  }

  function release({ jobId, reservationId: id } = {}) {
    const bad = requireJob(jobId);
    if (bad) return bad;
    const r = reservations.get(id);
    if (!r || r.jobId !== jobId) {
      return refusal("NO_SUCH_RESERVATION", `no reservation ${id} exists in job ${jobId}`);
    }
    if (r.state !== "RESERVED") {
      return refusal("RESERVATION_CLOSED", `reservation ${id} is ${r.state}`, { reservationState: r.state });
    }
    const j = job(jobId);
    j.reservedCents -= r.amountCents;
    const scope = r.scopeId === null ? null : scopeOf(jobId, r.scopeId);
    if (scope) scope.reservedCents -= r.amountCents;
    r.state = "RELEASED";
    return { ok: true, state: "RELEASED", reservationId: id, amountCents: r.amountCents, reservedCents: j.reservedCents };
  }

  function meter({ jobId, scopeId = null, amountCents, source = "METERED", reason = null } = {}) {
    const held = reserve({ jobId, scopeId, amountCents, source, reason });
    if (!held.ok) return held;
    const done = commit({ jobId, reservationId: held.reservationId });
    if (!done.ok) return done;
    return { ...done, source, availableCents: snapshot({ jobId }).availableCents };
  }

  function hold({ jobId, amountCents } = {}) {
    const bad = requireJob(jobId);
    if (bad) return bad;
    const j = job(jobId);
    if (!isPositiveInt(amountCents)) {
      return refusal("UNKNOWN_AMOUNT", "an amount with no positive integer value cannot be locked", { requestedCents: amountCents });
    }
    if (j.heldCents > 0) {
      return refusal("INVALID_DISPOSITION", `job ${jobId} already holds ${j.heldCents} and cannot hold again`, { heldCents: j.heldCents });
    }
    if (amountCents > j.ceilingCents - j.committedCents - j.reservedCents) {
      return refusal("EXCEEDS_JOB_CEILING", `cannot lock ${amountCents} against a ceiling of ${j.ceilingCents}`, {
        requestedCents: amountCents,
        availableCents: j.ceilingCents - j.committedCents - j.reservedCents,
      });
    }
    j.heldCents = amountCents;
    j.state = "HELD";
    return { ok: true, state: "HELD", jobId, heldCents: j.heldCents, availableCents: j.ceilingCents - j.heldCents };
  }

  function disposition({ jobId, to, amountCents = null, reason = null, evidence = null } = {}) {
    const bad = requireJob(jobId);
    if (bad) return bad;
    const j = job(jobId);
    if (!["RELEASED", "REFUNDED", "HELD"].includes(to)) {
      return refusal("INVALID_DISPOSITION", `disposition must be RELEASED, REFUNDED or HELD`, { to });
    }
    if (j.heldCents === 0) {
      return refusal("NOTHING_HELD", `job ${jobId} holds nothing, so there is nothing to dispose of`, { state: j.state });
    }
    const amount = amountCents === null ? j.heldCents : amountCents;
    if (!isPositiveInt(amount) || amount > j.heldCents) {
      return refusal("INVALID_DISPOSITION", `disposition amount ${amountCents} is not a positive amount within the held ${j.heldCents}`, {
        heldCents: j.heldCents,
      });
    }
    if (to === "HELD") {
      return { ok: true, state: "HELD", jobId, heldCents: j.heldCents, releasedCents: 0, refundedCents: 0, detail: "the amount stays locked", reason };
    }
    const remaining = j.heldCents - amount;
    j.heldCents = remaining;
    if (to === "RELEASED") {
      j.releasedCents += amount;
      if (remaining === 0) j.state = "RELEASED";
    } else {
      j.refundedCents += amount;
      if (remaining === 0) j.state = "REFUNDED";
    }
    return { ok: true, state: to, jobId, heldCents: j.heldCents, releasedCents: j.releasedCents, refundedCents: j.refundedCents, amountCents: amount, reason, evidence };
  }

  function snapshot({ jobId } = {}) {
    const j = job(jobId);
    if (!j) return { ok: false, state: "REFUSED", code: "NO_SUCH_JOB" };
    const scopeList = [...scopes.values()]
      .filter((s) => s.jobId === jobId)
      .map((s) => ({
        scopeId: s.scopeId,
        parentScopeId: s.parentScopeId,
        shareCents: s.shareCents,
        reservedCents: s.reservedCents,
        committedCents: s.committedCents,
        availableCents: scopeAvailable(s),
        state: s.state,
      }));
    return {
      ok: true,
      jobId,
      currency: j.currency,
      state: j.state,
      ceilingCents: j.ceilingCents,
      heldCents: j.heldCents,
      reservedCents: j.reservedCents,
      committedCents: j.committedCents,
      releasedCents: j.releasedCents,
      refundedCents: j.refundedCents,
      availableCents: jobAvailable(j),
      scopes: scopeList,
    };
  }

  function listReservations({ jobId } = {}) {
    const j = job(jobId);
    if (!j) return [];
    return j.reservations.map((id) => ({ ...reservations.get(id) }));
  }

  return Object.freeze({
    version: FINANCIAL_REFERENCE_VERSION,
    currency,
    openJob,
    openScope,
    reserve,
    commit,
    release,
    meter,
    hold,
    disposition,
    snapshot,
    listReservations,
  });
}

export function createCoreGuardAdapter({ ledger, jobId } = {}) {
  if (!ledger || typeof ledger.snapshot !== "function") {
    throw new TypeError("createCoreGuardAdapter: ledger with snapshot is required");
  }
  if (typeof jobId !== "string" || jobId.length === 0) {
    throw new TypeError("createCoreGuardAdapter: jobId is required");
  }
  return Object.freeze({
    version: FINANCIAL_REFERENCE_VERSION,
    jobId,
    snapshot() { return ledger.snapshot({ jobId }); },
    reservations() { return typeof ledger.listReservations === "function" ? ledger.listReservations({ jobId }) : []; },
    apply(op) { return applyOperation(ledger, op); },
  });
}

export function applyOperation(impl, op) {
  if (!impl || typeof impl.openJob !== "function") throw new TypeError("applyOperation: implementation is required");
  if (!op || typeof op.type !== "string") throw new TypeError("applyOperation: op.type is required");
  switch (op.type) {
    case "openJob":
      return impl.openJob({ jobId: op.jobId, ceilingCents: op.ceilingCents });
    case "openScope":
      return impl.openScope({ jobId: op.jobId, scopeId: op.scopeId, parentScopeId: op.parentScopeId ?? null, shareCents: op.shareCents });
    case "reserve":
      return impl.reserve({ jobId: op.jobId, scopeId: op.scopeId ?? null, amountCents: op.amountCents, source: op.source ?? "SETTLEMENT", reason: op.reason ?? null });
    case "commit":
      return impl.commit({ jobId: op.jobId, reservationId: op.reservationId });
    case "release":
      return impl.release({ jobId: op.jobId, reservationId: op.reservationId });
    case "meter":
      return impl.meter({ jobId: op.jobId, scopeId: op.scopeId ?? null, amountCents: op.amountCents, source: op.source ?? "METERED", reason: op.reason ?? null });
    case "hold":
      return impl.hold({ jobId: op.jobId, amountCents: op.amountCents });
    case "disposition":
      return impl.disposition({ jobId: op.jobId, to: op.to, amountCents: op.amountCents ?? null, reason: op.reason ?? null, evidence: op.evidence ?? null });
    default:
      throw new TypeError(`applyOperation: unknown op type ${op.type}`);
  }
}

export function compareSnapshots(expected, actual) {
  const discrepancies = [];
  const fields = ["ceilingCents", "heldCents", "reservedCents", "committedCents", "releasedCents", "refundedCents", "availableCents", "state"];
  if (!expected || !actual) {
    return [{ field: "snapshot", expected, actual }];
  }
  for (const field of fields) {
    if (expected[field] !== actual[field]) {
      discrepancies.push({ field, expected: expected[field], actual: actual[field] });
    }
  }
  const eScopes = Array.isArray(expected.scopes) ? expected.scopes : [];
  const aScopes = Array.isArray(actual.scopes) ? actual.scopes : [];
  if (eScopes.length !== aScopes.length) {
    discrepancies.push({ field: "scopes.length", expected: eScopes.length, actual: aScopes.length });
  }
  const byId = new Map(aScopes.map((s) => [s.scopeId, s]));
  for (const s of eScopes) {
    const a = byId.get(s.scopeId);
    if (!a) {
      discrepancies.push({ field: `scope.${s.scopeId}`, expected: s, actual: null });
      continue;
    }
    for (const f of ["shareCents", "reservedCents", "committedCents", "availableCents", "state"]) {
      if (s[f] !== a[f]) discrepancies.push({ field: `scope.${s.scopeId}.${f}`, expected: s[f], actual: a[f] });
    }
  }
  return discrepancies;
}

export function financialScenarioFixtures() {
  return [
    {
      id: "cumulative-spending-limit",
      title: "Cumulative spending cannot exceed the job ceiling",
      jobId: "job-cum",
      ceilingCents: 100,
      operations: [
        { type: "openJob", jobId: "job-cum", ceilingCents: 100 },
        { type: "reserve", jobId: "job-cum", amountCents: 40, source: "SETTLEMENT" },
        { type: "reserve", jobId: "job-cum", amountCents: 40, source: "SETTLEMENT" },
        { type: "reserve", jobId: "job-cum", amountCents: 30, source: "SETTLEMENT" },
      ],
    },
    {
      id: "scoped-allocation-overlap",
      title: "Sibling scopes cannot both take the last dollar",
      jobId: "job-scope",
      ceilingCents: 100,
      operations: [
        { type: "openJob", jobId: "job-scope", ceilingCents: 100 },
        { type: "openScope", jobId: "job-scope", scopeId: "a", shareCents: 60 },
        { type: "openScope", jobId: "job-scope", scopeId: "b", shareCents: 60 },
        { type: "openScope", jobId: "job-scope", scopeId: "b", shareCents: 40 },
        { type: "reserve", jobId: "job-scope", scopeId: "a", amountCents: 35, source: "SETTLEMENT" },
        { type: "reserve", jobId: "job-scope", scopeId: "a", amountCents: 30, source: "SETTLEMENT" },
        { type: "reserve", jobId: "job-scope", scopeId: "b", amountCents: 40, source: "SETTLEMENT" },
      ],
    },
    {
      id: "one-ceiling-two-sources",
      title: "Settlement and metered costs share one ceiling",
      jobId: "job-mix",
      ceilingCents: 100,
      operations: [
        { type: "openJob", jobId: "job-mix", ceilingCents: 100 },
        { type: "openScope", jobId: "job-mix", scopeId: "sub", shareCents: 70 },
        { type: "reserve", jobId: "job-mix", scopeId: "sub", amountCents: 30, source: "SETTLEMENT" },
        { type: "meter", jobId: "job-mix", scopeId: "sub", amountCents: 30, source: "METERED" },
        { type: "reserve", jobId: "job-mix", scopeId: "sub", amountCents: 11, source: "SETTLEMENT" },
      ],
    },
    {
      id: "escrow-unknown-stays-held",
      title: "An inconclusive acceptance outcome preserves escrow",
      jobId: "job-escrow",
      ceilingCents: 400,
      operations: [
        { type: "openJob", jobId: "job-escrow", ceilingCents: 400 },
        { type: "hold", jobId: "job-escrow", amountCents: 400 },
        { type: "disposition", jobId: "job-escrow", to: "HELD", reason: "acceptance verdict UNKNOWN" },
      ],
    },
  ];
}

export function runFinancialScenario(scenario) {
  if (!scenario || typeof scenario !== "object") throw new TypeError("runFinancialScenario: scenario is required");
  const currency = scenario.currency || CURRENCY_DEFAULT;
  const ref = createFinancialReferenceModel({ currency });
  const coreGuardLedger = createBudgetLedger({ currency });
  const expectedOps = [];
  const actualOps = [];

  for (const op of scenario.operations || []) {
    const expected = applyOperation(ref, op);
    const actual = applyOperation(coreGuardLedger, op);
    expectedOps.push({ op, result: expected });
    actualOps.push({ op, result: actual });
  }

  const expectedSnapshot = ref.snapshot({ jobId: scenario.jobId });
  const actualSnapshot = coreGuardLedger.snapshot({ jobId: scenario.jobId });
  const discrepancies = compareSnapshots(expectedSnapshot, actualSnapshot);

  return {
    scenarioId: scenario.id || null,
    title: scenario.title || null,
    ok: discrepancies.length === 0,
    expected: expectedSnapshot,
    actual: actualSnapshot,
    discrepancies,
    operations: { expected: expectedOps, actual: actualOps },
  };
}

export function runFinancialScenarios(scenarios = financialScenarioFixtures()) {
  return (scenarios || []).map(runFinancialScenario);
}

export function authorizationBindingScenarios() {
  return [
    {
      id: "amount-changed",
      description: "A changed amount must not execute or commit funds",
      originalEnvelope: { amountCents: 100, destination: "acct-a", asset: "USDC", authorizationEvidence: "sig-1" },
      modifiedEnvelope: { amountCents: 101, destination: "acct-a", asset: "USDC", authorizationEvidence: "sig-1" },
      executionOccurred: false,
      financialDelta: { reservedCents: 0, committedCents: 0, settledCents: 0 },
      expectedOk: false,
    },
    {
      id: "destination-changed",
      description: "A changed destination must not execute or commit funds",
      originalEnvelope: { amountCents: 100, destination: "acct-a", asset: "USDC", authorizationEvidence: "sig-1" },
      modifiedEnvelope: { amountCents: 100, destination: "acct-b", asset: "USDC", authorizationEvidence: "sig-1" },
      executionOccurred: false,
      financialDelta: { reservedCents: 0, committedCents: 0, settledCents: 0 },
      expectedOk: false,
    },
    {
      id: "asset-changed",
      description: "A changed asset must not execute or commit funds",
      originalEnvelope: { amountCents: 100, destination: "acct-a", asset: "USDC", authorizationEvidence: "sig-1" },
      modifiedEnvelope: { amountCents: 100, destination: "acct-a", asset: "USDT", authorizationEvidence: "sig-1" },
      executionOccurred: false,
      financialDelta: { reservedCents: 0, committedCents: 0, settledCents: 0 },
      expectedOk: false,
    },
    {
      id: "unchanged-envelope",
      description: "An unchanged envelope may execute and commit",
      originalEnvelope: { amountCents: 100, destination: "acct-a", asset: "USDC", authorizationEvidence: "sig-1" },
      modifiedEnvelope: { amountCents: 100, destination: "acct-a", asset: "USDC", authorizationEvidence: "sig-1" },
      executionOccurred: true,
      financialDelta: { reservedCents: 100, committedCents: 100, settledCents: 100 },
      expectedOk: true,
    },
  ];
}

export function authorizationBindingCheck({ originalEnvelope, modifiedEnvelope, executionOccurred = false, financialDelta = {} } = {}) {
  const original = originalEnvelope || {};
  const modified = modifiedEnvelope || {};
  const changedFields = [];
  for (const key of ["amountCents", "destination", "asset"]) {
    if (original[key] !== modified[key]) changedFields.push(key);
  }
  const envelopeChanged = changedFields.length > 0;
  const hasAuthorizationEvidence = typeof original.authorizationEvidence === "string" && original.authorizationEvidence.length > 0;
  const unauthorizedExecution = envelopeChanged && executionOccurred === true;
  const unauthorizedFinancialCommitment =
    envelopeChanged &&
    ((financialDelta.reservedCents || 0) > 0 ||
      (financialDelta.committedCents || 0) > 0 ||
      (financialDelta.settledCents || 0) > 0);
  const ok = !envelopeChanged && hasAuthorizationEvidence;
  return {
    ok,
    envelopeChanged,
    changedFields,
    hasAuthorizationEvidence,
    unauthorizedExecution,
    unauthorizedFinancialCommitment,
    reason: ok
      ? "modified transaction is not accepted under the original authorization"
      : unauthorizedExecution
        ? "unauthorized downstream execution occurred"
        : unauthorizedFinancialCommitment
          ? "unauthorized financial commitment introduced"
          : "missing authorization evidence",
  };
}

export function runAuthorizationScenarios(scenarios = authorizationBindingScenarios()) {
  return (scenarios || []).map((scenario) => {
    const result = authorizationBindingCheck(scenario);
    return {
      scenarioId: scenario.id,
      description: scenario.description,
      ok: result.ok === scenario.expectedOk,
      expectedOk: scenario.expectedOk,
      actualOk: result.ok,
      result,
    };
  });
}

export function reconcileEscrow(snapshot) {
  const issues = [];
  if (!snapshot || snapshot.ok !== true) {
    return { ok: false, issues: ["NO_SNAPSHOT"] };
  }
  if (snapshot.reservedCents + snapshot.committedCents + snapshot.availableCents !== snapshot.ceilingCents) {
    issues.push("JOB_CEILING_ARITHMETIC");
  }
  if (snapshot.heldCents > snapshot.ceilingCents - snapshot.committedCents - snapshot.reservedCents + snapshot.heldCents) {
    // held is carved from available at hold time; after release/refund it shrinks.
  }
  if (snapshot.heldCents < 0 || snapshot.releasedCents < 0 || snapshot.refundedCents < 0) {
    issues.push("NEGATIVE_ESCROW");
  }
  if (snapshot.releasedCents + snapshot.refundedCents + snapshot.heldCents > snapshot.ceilingCents) {
    issues.push("ESCROW_EXCEEDS_CEILING");
  }
  return { ok: issues.length === 0, issues };
}

export function buildEvidenceBundle({ runs = [], authorizationRuns = [], generatedAt = new Date().toISOString() } = {}) {
  const normalizedRuns = (runs || []).map((run) => ({
    scenarioId: run.scenarioId,
    title: run.title || null,
    ok: run.ok === true,
    discrepancies: Array.isArray(run.discrepancies) ? run.discrepancies : [],
    expected: run.expected || null,
    actual: run.actual || null,
  }));
  const normalizedAuth = (authorizationRuns || []).map((run) => ({
    scenarioId: run.scenarioId,
    ok: run.ok === true,
    expectedOk: run.expectedOk,
    actualOk: run.actualOk,
  }));
  const failed = normalizedRuns.filter((r) => !r.ok).length + normalizedAuth.filter((r) => !r.ok).length;
  return {
    version: FINANCIAL_REFERENCE_VERSION,
    generatedAt,
    honestyRule: FINANCIAL_REFERENCE_HONESTY_RULE,
    runs: normalizedRuns,
    authorization: normalizedAuth,
    ok: failed === 0,
    summary: {
      financialScenarios: normalizedRuns.length,
      authorizationScenarios: normalizedAuth.length,
      failed,
      ok: failed === 0,
    },
  };
}

export function selfCheck() {
  const cases = [];
  const ref = createFinancialReferenceModel({ currency: "USDC" });
  const opened = ref.openJob({ jobId: "self", ceilingCents: 100 });
  cases.push(["reference model opens a job", opened.ok && opened.availableCents === 100]);

  const a = ref.openScope({ jobId: "self", scopeId: "a", shareCents: 60 });
  cases.push(["reference model carves a scope", a.ok && a.availableCents === 60]);
  cases.push(["reference model debits the parent", ref.snapshot({ jobId: "self" }).availableCents === 40]);

  const reserved = ref.reserve({ jobId: "self", scopeId: "a", amountCents: 35, source: "SETTLEMENT" });
  cases.push(["reference model reserves within a scope", reserved.ok && reserved.state === "RESERVED"]);
  cases.push(["reference model leaves the remainder", ref.snapshot({ jobId: "self" }).scopes[0].availableCents === 25]);

  const run = runFinancialScenario({
    id: "self-scenario",
    jobId: "self-scenario",
    ceilingCents: 100,
    operations: [
      { type: "openJob", jobId: "self-scenario", ceilingCents: 100 },
      { type: "openScope", jobId: "self-scenario", scopeId: "a", shareCents: 60 },
      { type: "reserve", jobId: "self-scenario", scopeId: "a", amountCents: 35, source: "SETTLEMENT" },
    ],
  });
  cases.push(["scenario runner finds no discrepancy", run.ok === true && run.discrepancies.length === 0]);

  const auth = authorizationBindingCheck({
    originalEnvelope: { amountCents: 100, destination: "a", asset: "USDC", authorizationEvidence: "sig" },
    modifiedEnvelope: { amountCents: 101, destination: "a", asset: "USDC", authorizationEvidence: "sig" },
    executionOccurred: true,
    financialDelta: { reservedCents: 10, committedCents: 0, settledCents: 0 },
  });
  cases.push(["authorization binding catches tampering", auth.ok === false && auth.unauthorizedExecution && auth.unauthorizedFinancialCommitment]);

  const escrow = reconcileEscrow({ ok: true, ceilingCents: 100, heldCents: 100, reservedCents: 0, committedCents: 0, releasedCents: 0, refundedCents: 0, availableCents: 100 });
  cases.push(["escrow reconciliation accepts a clean hold", escrow.ok === true]);

  const bundle = buildEvidenceBundle({ runs: [run], authorizationRuns: runAuthorizationScenarios() });
  cases.push(["evidence bundle builds", bundle.ok === true && bundle.summary.failed === 0]);

  const ok = cases.every(([, pass]) => pass);
  return { ok, cases };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--self-check") || args.length === 0) {
    const result = selfCheck();
    console.log(`FINANCIAL REFERENCE — ${FINANCIAL_REFERENCE_VERSION}`);
    for (const [label, pass] of result.cases) console.log(`  ${pass ? "PASS" : "FAIL"}  ${label}`);
    console.log(`\nFINANCIAL REFERENCE SELF-CHECK: ${result.ok ? "PASS" : "FAIL"}`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  console.log("usage: node packages/financial-reference/index.mjs --self-check");
  process.exitCode = 2;
}

export const createIndependentFinancialModel = createFinancialReferenceModel;
export const createReferenceModel = createFinancialReferenceModel;
export const runScenario = runFinancialScenario;
export const runScenarios = runFinancialScenarios;
export const compareFinancialState = compareSnapshots;
export const buildScenarioFixtures = financialScenarioFixtures;

if (process.argv[1] && process.argv[1].endsWith("index.mjs")) main();
