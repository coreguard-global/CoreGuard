/**
 * Decision trace for a handover verdict (CG-HANDOVER-TRACE/1).
 *
 * The trace answers the question the verdict alone cannot: did the independent
 * read change what a receiver would do, and which check moved it?
 *
 * Two decisions are recorded, each with its basis:
 *
 *   decision_before  the issuer's summary only: status and receipt_checks as
 *                    published, with no recomputation and no reading of the
 *                    not_checked list. This is the "trust the record" baseline.
 *   decision_after   the same policy applied to the observer's verdict.
 *
 * The receiver here is a published policy, not an independent agent. The trace
 * says so in `receiver` and `limits`; it demonstrates that the decision is a
 * function of the verdict, not that a third party acted on it.
 */

import { createHash } from "node:crypto";
import { canonicalJson } from "./observer.mjs";

export const TRACE_VERSION = "CG-HANDOVER-TRACE/1";

const sha256 = (value) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

const successStatuses = new Set(["accepted", "complete", "completed", "success", "verified"]);

/**
 * buildDecisionTrace(verdict, decision, { receiver, baselinePolicy })
 *
 * `verdict` is a CG-HANDOVER/1 verdict, `decision` the receiver policy result
 * for it. Pure: every field comes from those two objects.
 */
export function buildDecisionTrace(verdict, decision, { receiver = "policy-simulation:receiver.mjs", baselinePolicy = "issuer_summary" } = {}) {
  if (!verdict || typeof verdict !== "object") throw new TypeError("buildDecisionTrace requires a verdict");
  if (!decision || typeof decision !== "object") throw new TypeError("buildDecisionTrace requires a decision");

  const claims = verdict.issuerClaims?.receiptChecks ?? null;
  const status = verdict.handover?.status ?? null;
  const checked = Number.isFinite(claims?.checked) ? claims.checked : null;
  const issuerNotChecked = Number.isFinite(claims?.not_checked) ? claims.not_checked : null;

  const before =
    checked !== null && checked > 0 && successStatuses.has(String(status))
      ? {
          decision: "proceed",
          basis:
            `issuer summary only: status=${status}, receipt_checks.checked=${checked}` +
            (issuerNotChecked === null ? "" : `, not_checked=${issuerNotChecked} (listed but not interpreted)`),
        }
      : {
          decision: "request_more_evidence",
          basis: `issuer summary only: no successful check block (status=${status}, checked=${checked ?? "absent"})`,
        };

  const after = { decision: decision.decision, reasons: decision.reasons ?? [] };
  const changed = before.decision !== after.decision;
  const mover = changed ? findMover(verdict, after) : null;

  const trace = {
    trace_version: TRACE_VERSION,
    handover_id: verdict.handover?.id ?? null,
    verdict_digest: verdict.verdictDigest ?? null,
    verdict_outcome: verdict.outcome ?? null,
    observer: verdict.observer ?? null,
    read_at: verdict.readAt ?? null,
    receiver,
    // Who owns the policy is a field, not a footnote: the trace must never read
    // as a third party's independent judgement.
    receiver_kind: "our_own_policy",
    receiver_note:
      "the receiver is our own published policy (receiver.mjs), not an independent agent; no third party has consumed this verdict",
    policy: {
      baseline: baselinePolicy,
      after: decision.policy ?? null,
    },
    decision_before: before,
    decision_after: after,
    // The step or commitment that actually moved the decision. A trace that
    // names only the verdict digest cannot be audited back to its mover.
    mover,
    changed,
    reason: changed ? after.reasons[0] ?? "decision changed with no named reason" : null,
    action_taken: after.decision,
    simulated: true,
    limits: Object.freeze([
      "the receiver is a published policy, not an independent agent",
      "decision_before reads the issuer summary and does not recompute the record",
      "a changed decision is evidence about this policy, not about a third party's behaviour",
      ...(verdict.notEstablished ?? []),
    ]),
  };
  // Content address for the trace itself: recompute it from the file and any
  // edited field shows up. This is tamper-evidence, not a signature.
  return Object.freeze({ ...trace, trace_digest: sha256(Buffer.from(canonicalJson(trace), "utf8")) });
}

/**
 * findMover — bind the decision change to the first named reason and, when
 * that reason is a step, to the step's index, receipt id, outcome and status.
 * Prose reasons stay as they are; the structured fields are what a second
 * receiver can compare without parsing English.
 */
function findMover(verdict, after) {
  const reason = after.reasons?.[0] ?? null;
  if (!reason) return null;
  const stepMatch = reason.match(/^step\s*\[?(\d+)\]?\s*\(([^)]+)\)/);
  if (stepMatch) {
    const index = Number(stepMatch[1]);
    const receiptId = stepMatch[2].trim();
    const step = (verdict.steps ?? []).find((s) => s.index === index) ?? (verdict.steps ?? []).find((s) => s.receiptId === receiptId) ?? null;
    return {
      kind: "step",
      index,
      receipt_id: step?.receiptId ?? receiptId,
      outcome: step?.outcome ?? null,
      status: step?.status ?? null,
      tool: step?.tool ?? null,
      reason,
    };
  }
  const scope = /steps_digest/.test(reason)
    ? "steps_digest"
    : /metadata_hash/.test(reason)
      ? "metadata_hash"
      : /merkle/i.test(reason)
        ? "merkle_root"
        : null;
  return {
    kind: scope ? "commitment" : "verdict",
    scope,
    index: null,
    receipt_id: null,
    outcome: verdict.outcome ?? null,
    status: verdict.handover?.status ?? null,
    reason,
  };
}

/**
 * compareDecisionTraces — line-by-line comparison of two receiver traces.
 * The verdict rests on the handover id, both decisions and the structured mover
 * field. `reason` is review context only: it never decides the verdict label,
 * and no mover is inferred from its wording. A missing mover stays DIVERGENT
 * (a missing record fails loud); two complete records with both movers present
 * and different decisions are POLICY_DIVERGENT. Verdict digests are not
 * compared either, because each binds a verdict to its own read time and
 * observer; a reader recomputes it from the report instead.
 */
export function compareDecisionTraces(left, right) {
  if (!left || typeof left !== "object") throw new TypeError("compareDecisionTraces requires a left trace");
  if (!right || typeof right !== "object") throw new TypeError("compareDecisionTraces requires a right trace");
  const decisionOf = (v) => (typeof v === "string" ? v : v?.decision ?? null);
  const hasMoverField = (t) => Object.prototype.hasOwnProperty.call(t, "mover");
  const moverOf = (t) => (hasMoverField(t) && t.mover && typeof t.mover === "object" ? t.mover : null);
  const fingerprint = (m) => (m ? [m.kind, m.scope ?? m.index ?? "", m.receipt_id ?? ""].join(":") : null);
  const row = (field, a, b) => ({
    field,
    left: a,
    right: b,
    status: a === null && b === null ? "MATCH" : a === null || b === null ? "ONE_SIDED" : a === b ? "MATCH" : "DIFF",
  });
  const rows = [
    row("handover_id", left.handover_id ?? null, right.handover_id ?? null),
    row("decision_before", decisionOf(left.decision_before), decisionOf(right.decision_before)),
    row("decision_after", decisionOf(left.decision_after), decisionOf(right.decision_after)),
    row("reason", left.reason ?? null, right.reason ?? null),
    row("mover", fingerprint(moverOf(left)), fingerprint(moverOf(right))),
  ];
  const handoverAgrees = rows[0].status === "MATCH";
  const divergent = rows.slice(1).some((r) => r.field !== "reason" && r.status !== "MATCH");
  // Mover provenance only. Null or an absent mover field is a missing record,
  // not a policy disagreement. Reason wording is never consulted here.
  const bothMoversPresent = moverOf(left) !== null && moverOf(right) !== null;
  const complete = (t) => hasMoverField(t)
    && typeof t.changed === "boolean"
    && decisionOf(t.decision_after) !== null;
  const bothComplete = complete(left) && complete(right);
  const decisionsDiffer = rows.find((r) => r.field === "decision_after").status !== "MATCH";
  const verdict = !handoverAgrees ? "INCOMPARABLE"
    : !divergent ? "IDENTICAL"
      : !bothMoversPresent ? "DIVERGENT"
        : bothComplete && decisionsDiffer ? "POLICY_DIVERGENT"
          : "DIVERGENT";
  return {
    spec: TRACE_VERSION,
    type: "receiver_trace_comparison",
    rows,
    verdict,
    basis: "mover provenance only; reason wording never decides the label",
    note: "verdict_digest is not compared: it binds a verdict to its read time and observer; recompute each digest from its report instead.",
    boundary: "DIVERGENT means a missing mover record; POLICY_DIVERGENT means two complete records whose policies disagreed. Neither is a failure of either party.",
  };
}

/**
 * checkDeclaredPolicy(declared, trace, verdict)
 *
 * A bundle may declare `receiver_policy`: "hold" when one step that was not
 * accepted holds the whole record, "carry" when that step travels as not
 * accepted work product and the record can still proceed. This checks one
 * trace against its own declaration, before any two traces are compared.
 *
 * Four answers, and none of them is inferred from prose:
 *
 *   "not declared"  no value on the bundle; nothing is filled in from behaviour
 *   "no mismatch"   the trace did what its declaration allows
 *   "mismatch"      the trace did something the declaration forbids
 *   "can't tell"    the inputs do not carry the field this answer needs
 *
 * The verdict is required beside the trace: whether a step was accepted lives
 * in `verdict.steps[].outcome`, and whether a commitment was unchecked lives in
 * `verdict.notChecked`. A trace alone has only the mover's outcome, so reading
 * it alone would mean guessing from the reason string, which is the failure
 * mode this check exists to end.
 */
export const DECLARED_POLICY_RESULTS = Object.freeze({
  noMismatch: "no mismatch",
  mismatch: "mismatch",
  notDeclared: "not declared",
  cantTell: "can't tell",
});

export function checkDeclaredPolicy(declared, trace, verdict) {
  if (declared === null || declared === undefined) return DECLARED_POLICY_RESULTS.notDeclared;
  if (declared !== "hold" && declared !== "carry") {
    throw new TypeError(`receiver_policy must be "hold" or "carry", got ${JSON.stringify(declared)}`);
  }
  if (!trace || typeof trace !== "object") throw new TypeError("checkDeclaredPolicy requires a decision trace");

  const after = trace.decision_after?.decision ?? null;

  if (after === "proceed") {
    const steps = verdict?.steps;
    // An empty or missing step list is not "every step was accepted": there is
    // no acceptance to read, so the check refuses to claim one.
    if (!Array.isArray(steps) || steps.length === 0) return DECLARED_POLICY_RESULTS.cantTell;
    if (steps.some((step) => typeof step?.outcome !== "string")) return DECLARED_POLICY_RESULTS.cantTell;
    if (declared === "carry") return DECLARED_POLICY_RESULTS.noMismatch;
    // "hold" declared and the trace proceeded: allowed only if every step was
    // accepted, because there was nothing for the policy to hold on.
    return steps.some((step) => step.outcome !== "verified")
      ? DECLARED_POLICY_RESULTS.mismatch
      : DECLARED_POLICY_RESULTS.noMismatch;
  }

  const mover = trace.mover ?? null;
  if (!mover || typeof mover.kind !== "string") return DECLARED_POLICY_RESULTS.cantTell;

  // A hold driven by a step that was not accepted is exactly what "carry"
  // forbids and exactly what "hold" requires.
  if (mover.kind === "step") {
    return declared === "carry" ? DECLARED_POLICY_RESULTS.mismatch : DECLARED_POLICY_RESULTS.noMismatch;
  }

  // A commitment hold is compatible with either declaration ONLY when the
  // verdict carries an in-scope `notChecked` entry for THIS receiver's own
  // hold. Matching is by scope, not by reason prose; `decide()` skips only
  // `outside_scope`, and we skip only that reason too. Nothing here requires
  // `reason === "not_checked"`. "carry" governs steps, not commitments, but a
  // "carry" receiver still cannot call a commitment hold "no mismatch" with
  // nothing in scope to point at. An `outside_scope` entry for another
  // receiver, or no matching entry, is "can't tell", not "no mismatch".
  if (mover.kind === "commitment") {
    const list = Array.isArray(verdict?.notChecked) ? verdict.notChecked : null;
    if (list === null) return DECLARED_POLICY_RESULTS.cantTell;
    const scope = typeof mover.scope === "string" ? mover.scope : null;
    const matching = list.filter(
      (e) => e && typeof e === "object"
        && (scope === null || e.scope === scope)
        && e.reason !== "outside_scope",
    );
    if (matching.length > 0) return DECLARED_POLICY_RESULTS.noMismatch;
    return declared === "carry" ? DECLARED_POLICY_RESULTS.cantTell : DECLARED_POLICY_RESULTS.noMismatch;
  }

  return DECLARED_POLICY_RESULTS.cantTell;
}
