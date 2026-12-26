/**
 * CoreGuard Verifier
 *
 * Independent verification. Can run without RPC.
 * Recomputes all hashes, validates commitments, checks intent/execution binding.
 */

import {
  canonicalize,
  hashIntent,
  hashPolicy,
  hashTrace,
  hashEvidence,
  hashStateDelta,
  computeReceiptId,
  isCanonicalUintString,
} from "@coreguard/canonical";
import { evaluatePolicy } from "@coreguard/policy";
import { computeCanonicalStateDelta } from "@coreguard/trace";
import { verifyIntentSignature } from "@coreguard/crypto";
import { planTraceReplay } from "@coreguard/replay";

/**
 * Verification check result
 */
export const CheckResult = {
  PASS: "PASS",
  FAIL: "FAIL",
  NOT_RUN: "NOT_RUN",
};

/** Opt-in receipt marker for the state-pinning v2 rule (CGEP/1:STATEPIN2). */
export const STATE_PINNING_SCHEME_V2 = "CGEP/1:STATEPIN2";

/**
 * Required-evidence profile per claimed verification level (P0, closed).
 * Any required check that is not PASS (NOT_RUN/absent) -> UNVERIFIED, never VERIFIED.
 */
export const REQUIRED_BY_LEVEL = {
  L0: ["RECEIPT_COMMITMENT", "STATE_PINNING"],
  L1: ["RECEIPT_COMMITMENT", "STATE_PINNING", "INTENT_HASH", "POLICY_HASH"],
  L2: [
    "RECEIPT_COMMITMENT",
    "STATE_PINNING",
    "INTENT_HASH",
    "POLICY_HASH",
    "TRACE_HASH",
    "INTENT_EXECUTION_BINDING",
  ],
};

/**
 * Levels that exist in the protocol but are NOT claimable in v0.1 (no runtime
 * pathway). Claiming one yields INCONCLUSIVE — matching scripts/anchor-verdict.mjs.
 */
export const UNCLAIMABLE_LEVELS_V = ["L3", "L4"];

/** Evidence that improves confidence but is never required at any level. */
export const OPTIONAL_CHECKS_V = [
  "EVIDENCE_COMMITMENT",
  "SIGNER_AUTHENTICATION",
  "POLICY_EVAL",
  "STATE_DELTA_CANONICAL",
  "REPLAY_CONSISTENCY",
  "TRACE_AVAILABILITY",
];

export const CLAIMABLE_LEVELS_V = Object.keys(REQUIRED_BY_LEVEL);

/**
 * Level self-declaration truth (Phase 0 P0.3).
 *
 * L0/L1/L2 profiles are REQUIRED evidence sets (REQUIRED_BY_LEVEL); an L1
 * claim is a claim about hashes + pinning, NOT a trace proof. L2 additionally
 * requires the canonical execution trace. This helper makes the claim
 * unambiguous: what the level requires, and — when a trace is needed but not
 * available — the explicit reason (never silent).
 */
export function levelTruth(level, evidence = {}) {
  const required = (REQUIRED_BY_LEVEL[level] || []).slice();
  const traceAvailable = evidence.traceAvailability?.status === "TRACE_AVAILABLE";
  const traceRequired = required.includes("TRACE_HASH");

  let reason;
  if (traceRequired && !traceAvailable) {
    reason =
      `L2 requires the canonical execution trace; ${evidence.traceAvailability?.status === "TRACE_UNAVAILABLE" && evidence.traceAvailability.reason
        ? `TRACE_UNAVAILABLE (${evidence.traceAvailability.reason})`
        : "TRACE_UNAVAILABLE"} — evidence cannot reach L2 without it.`;
  } else if (level === "L1") {
    reason = "L1 = committed hashes + state pinning + intent/policy binding; not a trace proof.";
  } else if (level === "L0") {
    reason = "L0 = receipt commitment + state pinning only.";
  } else if (traceRequired) {
    reason = "L2 = L1 evidence + canonical execution trace.";
  } else {
    reason = `Claimed level ${level}.`;
  }

  return { verificationLevel: level, levelReason: reason, required };
}

/**
 * Determine the receipt verdict from the executed checks and the claimed level.
 * Mirrors scripts/anchor-verdict.mjs semantics (single source of truth):
 *   - Any FAIL (required or optional) -> INVALID (contradiction dominates).
 *   - Missing ANY required evidence (NOT_RUN/absent) -> UNVERIFIED.
 *   - Unknown / unclaimable level    -> UNVERIFIED (never silently VERIFIED).
 *   - VERIFIED only when every required check PASSes and nothing FAILs.
 */
export function evaluateCheckVerdict(level, checks = []) {
  const failed = checks.filter((c) => c.result === CheckResult.FAIL);
  if (failed.length > 0) {
    return {
      verdict: "INVALID",
      code: "CONTRADICTION",
      required: REQUIRED_BY_LEVEL[level] ?? [],
      requiredMissing: [],
      failing: failed.map((c) => c.check),
      reason: "A run check failed — the claim contradicts the evidence.",
    };
  }

  if (!REQUIRED_BY_LEVEL[level]) {
    // Exist-but-unclaimable levels inherit the anchor semantics: INCONCLUSIVE.
    if (UNCLAIMABLE_LEVELS_V.includes(level)) {
      return {
        verdict: "INCONCLUSIVE",
        code: "LEVEL_UNAVAILABLE",
        required: [],
        requiredMissing: [],
        failing: [],
        reason: `Level "${level}" is not claimable in v0.1 — INCONCLUSIVE (no runtime pathway).`,
      };
    }
    return {
      verdict: "UNVERIFIED",
      code: "UNSUPPORTED_LEVEL",
      required: [],
      requiredMissing: [String(level)],
      failing: [],
      reason: `Claimed level "${level}" is not claimable — evidence profile unknown.`,
    };
  }

  const byName = new Map(checks.map((c) => [c.check, c.result]));
  const required = REQUIRED_BY_LEVEL[level];
  const missing = required.filter((name) => byName.get(name) !== CheckResult.PASS);

  if (missing.length > 0) {
    return {
      verdict: "UNVERIFIED",
      code: "MISSING_REQUIRED_EVIDENCE",
      required,
      requiredMissing: missing,
      failing: [],
      reason: `Missing required evidence: ${missing.join(", ")}. Unverified — never VERIFIED.`,
    };
  }

  return {
    verdict: "VERIFIED",
    code: "RECEIPT_INTEGRITY",
    required,
    requiredMissing: [],
    failing: [],
    reason: "All required evidence present and PASS; no contradicting FAIL.",
  };
}

/**
 * Verify an execution receipt independently
 */
export async function verifyReceipt(receipt, evidenceBundle, intent, policy, trace) {
  const checks = [];
  let replay = null;

  // Fail-closed on a missing/non-object receipt: every required check fails,
  // the verdict is INVALID, and no exception escapes to the caller.
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    const missingCheck = {
      check: "RECEIPT_COMMITMENT",
      result: CheckResult.FAIL,
      detail: "Receipt missing or not an object — commitment cannot be verified",
    };
    const claimedLevel = "L2";
    const verdict = evaluateCheckVerdict(claimedLevel, [missingCheck]);
    return {
      receiptId: receipt && typeof receipt === "object" ? receipt.receiptId : undefined,
      result: verdict.verdict,
      verdict: verdict.verdict,
      verdictCode: verdict.code,
      verificationLevel: claimedLevel,
      required: verdict.required,
      requiredMissing: verdict.requiredMissing,
      failing: verdict.failing,
      checks: [missingCheck],
      replay: undefined,
      verifierVersion: "0.1.0",
      timestamp: String(Math.floor(Date.now() / 1000)),
    };
  }

  // 1. Verify receipt commitment (computed over payload WITHOUT the ID field).
  //    An unhashable/malformed receipt is a FAIL check, never a thrown error.
  const { receiptId, ...payload } = receipt;
  let computedReceiptId = null;
  let commitmentError = null;
  try {
    computedReceiptId = await computeReceiptId(payload);
  } catch (err) {
    commitmentError = err && err.message ? err.message : String(err);
  }
  const receiptValid = commitmentError === null && computedReceiptId === receipt.receiptId;
  checks.push({
    check: "RECEIPT_COMMITMENT",
    result: receiptValid ? CheckResult.PASS : CheckResult.FAIL,
    detail: commitmentError !== null
      ? `Receipt commitment could not be computed: ${commitmentError}`
      : receiptValid
        ? "Receipt commitment matches"
        : "Receipt commitment mismatch — possible tampering",
  });

  // 2. Verify intent hash
  if (intent) {
    try {
      const intentHash = await hashIntent(intent);
      const intentValid = intentHash === receipt.intentHash;
      checks.push({
        check: "INTENT_HASH",
        result: intentValid ? CheckResult.PASS : CheckResult.FAIL,
        detail: intentValid
          ? "Intent hash matches"
          : "Intent hash mismatch — intent may have been modified",
      });
    } catch (err) {
      checks.push({
        check: "INTENT_HASH",
        result: CheckResult.FAIL,
        detail: `Intent hash could not be computed: ${err && err.message ? err.message : err}`,
      });
    }
  } else {
    checks.push({
      check: "INTENT_HASH",
      result: CheckResult.NOT_RUN,
      detail: "Intent not provided for verification",
    });
  }

  // 3. Verify policy hash
  if (policy) {
    try {
      const policyHash = await hashPolicy(policy);
      const policyValid = policyHash === receipt.policyHash;
      checks.push({
        check: "POLICY_HASH",
        result: policyValid ? CheckResult.PASS : CheckResult.FAIL,
        detail: policyValid
          ? "Policy hash matches"
          : "Policy hash mismatch — policy may have been modified",
      });
    } catch (err) {
      checks.push({
        check: "POLICY_HASH",
        result: CheckResult.FAIL,
        detail: `Policy hash could not be computed: ${err && err.message ? err.message : err}`,
      });
    }
  } else {
    checks.push({
      check: "POLICY_HASH",
      result: CheckResult.NOT_RUN,
      detail: "Policy not provided for verification",
    });
  }

  // 4. Verify trace hash
  if (trace) {
    try {
      const traceHash = await hashTrace(trace);
      const traceValid = traceHash === receipt.executionTraceHash;
      checks.push({
        check: "TRACE_HASH",
        result: traceValid ? CheckResult.PASS : CheckResult.FAIL,
        detail: traceValid
          ? "Execution trace hash matches"
          : "Execution trace hash mismatch — trace may have been modified",
      });
    } catch (err) {
      checks.push({
        check: "TRACE_HASH",
        result: CheckResult.FAIL,
        detail: `Execution trace hash could not be computed: ${err && err.message ? err.message : err}`,
      });
    }
  } else {
    checks.push({
      check: "TRACE_HASH",
      result: CheckResult.NOT_RUN,
      detail: "Trace not provided for verification",
    });
  }

  // 5. Verify evidence bundle
  if (evidenceBundle) {
    try {
      const evidenceHash = await hashEvidence(evidenceBundle);
      const evidenceValid = evidenceHash === receipt.evidenceRoot;
      checks.push({
        check: "EVIDENCE_COMMITMENT",
        result: evidenceValid ? CheckResult.PASS : CheckResult.FAIL,
        detail: evidenceValid
          ? "Evidence commitment matches"
          : "Evidence commitment mismatch",
      });
    } catch (err) {
      checks.push({
        check: "EVIDENCE_COMMITMENT",
        result: CheckResult.FAIL,
        detail: `Evidence commitment could not be computed: ${err && err.message ? err.message : err}`,
      });
    }
  }

  // 5b. Verify canonical state-delta commitment (P1) — only when the caller
  //     committed via the CGEP/1:STATEDELTA scheme (explicit opt-in).
  if (evidenceBundle?.stateDeltaScheme === "CGEP/1:STATEDELTA" && trace) {
    try {
      const recomputedDelta = computeCanonicalStateDelta(trace);
      const recomputedHash = await hashStateDelta(recomputedDelta);
      const matches = recomputedHash === evidenceBundle.stateDeltaHash;
      checks.push({
        check: "STATE_DELTA_CANONICAL",
        result: matches ? CheckResult.PASS : CheckResult.FAIL,
        detail: matches
          ? "Canonical state delta commitment matches (CGEP/1:STATEDELTA)"
          : "State delta commitment mismatch — recomputed delta does not rehash",
      });
    } catch (err) {
      checks.push({
        check: "STATE_DELTA_CANONICAL",
        result: CheckResult.FAIL,
        detail: `Canonical state delta could not be recomputed: ${err && err.message ? err.message : err}`,
      });
    }
  }

  // 5c. Deterministic policy re-evaluation (P1) — the committed policy must be
  //     SATISFIED by the observed execution, evaluated from the trace alone.
  if (policy && trace) {
    const policyResult = safePolicyEvaluation(policy, trace, intent);
    const satisfied = policyResult.result === "SATISFIED";
    const failing = satisfied
      ? []
      : policyResult.rules.filter((r) => r.result === "FAIL");
    checks.push({
      check: "POLICY_EVAL",
      result: satisfied ? CheckResult.PASS : CheckResult.FAIL,
      detail: satisfied
        ? "Policy re-evaluation satisfied against observed execution"
        : `Policy violated: ${failing
            .map((r) => `${r.ruleId}(${r.expected})`)
            .join(", ")}`,
    });
  }

  // 5d. Signer authentication (P1) — when the intent carries full
  //     authentication material (signature + signerPubKey), the signature MUST
  //     be valid, in-range, bound to the intent digest and derived from the
  //     committed signer. Empty/partial material -> fail-closed FAIL (the
  //     presence of a signature is never silently ignored). Absent material ->
  //     check omitted (intents are verifiable unsigned at L0/L1).
  if (intent?.signature) {
    try {
      const auth = await verifyIntentSignature(intent);
      checks.push({
        check: "SIGNER_AUTHENTICATION",
        result: auth.valid ? CheckResult.PASS : CheckResult.FAIL,
        detail: auth.valid
          ? `Intent signature valid (${auth.recovered})`
          : `Intent signature invalid: ${auth.reason}`,
      });
    } catch (err) {
      checks.push({
        check: "SIGNER_AUTHENTICATION",
        result: CheckResult.FAIL,
        detail: `Intent signature verification failed: ${err && err.message ? err.message : err}`,
      });
    }
  }

  // 5e. Deterministic replay consistency (P1, L2 tier) — the committed trace
  //     must re-derive a STRUCTURALLY POSSIBLE execution plan: legal DFS call
  //     tree, root identity, gas coherence, canonical integers. A
  //     self-contradictory trace can never be credible evidence.
  if (trace) {
    try {
      replay = await planTraceReplay(trace);
      checks.push({
        check: "REPLAY_CONSISTENCY",
        result: replay.valid ? CheckResult.PASS : CheckResult.FAIL,
        detail: replay.valid
          ? `Replay plan coherent (${replay.frames} frame(s))`
          : `Replay plan contradicts itself: ${replay.errors.join("; ")}`,
      });
    } catch (err) {
      replay = { digestHex: null, frames: 0, valid: false, errors: [String(err && err.message ? err.message : err)] };
      checks.push({
        check: "REPLAY_CONSISTENCY",
        result: CheckResult.FAIL,
        detail: `Replay plan could not be derived: ${replay.errors[0]}`,
      });
    }
  }

  // 5e2. Trace availability (P0.3) — optional, self-declared transparency.
  //      TRACE_AVAILABLE => the block must be well-formed (provider + frames).
  //      TRACE_UNAVAILABLE => declared honestly; the L2 profile then also
  //      REQUIRES TRACE_HASH, so a trace-less L2 claim still lands UNVERIFIED.
  if (receipt.traceAvailability) {
    const ta = receipt.traceAvailability;
    if (ta.status === "TRACE_AVAILABLE") {
      let framesOk = false;
      try {
        framesOk = BigInt(ta.frames || 0) > 0n;
      } catch {
        framesOk = false;
      }
      const wellFormed = Boolean(ta.provider) && framesOk;
      checks.push({
        check: "TRACE_AVAILABILITY",
        result: wellFormed ? CheckResult.PASS : CheckResult.FAIL,
        detail: wellFormed
          ? `Trace available (provider=${ta.provider}, frames=${ta.frames}, depth=${ta.depth ?? "?"})`
          : "traceAvailability declares TRACE_AVAILABLE but lacks a provider or frames>0 — malformed claim",
      });
    } else if (ta.status === "TRACE_UNAVAILABLE") {
      checks.push({
        check: "TRACE_AVAILABILITY",
        result: ta.reason ? CheckResult.PASS : CheckResult.FAIL,
        detail: ta.reason
          ? `Trace unavailable: ${ta.reason}`
          : "traceAvailability declares TRACE_UNAVAILABLE without a reason",
      });
    } else {
      checks.push({
        check: "TRACE_AVAILABILITY",
        result: CheckResult.FAIL,
        detail: `Unknown traceAvailability status "${ta.status}" — must be TRACE_AVAILABLE or TRACE_UNAVAILABLE`,
      });
    }
  }

  // 6. Verify intent/execution binding
  if (intent && trace) {
    try {
      const bindingValid = verifyIntentExecutionBinding(intent, trace, receipt);
      checks.push({
        check: "INTENT_EXECUTION_BINDING",
        result: bindingValid.valid ? CheckResult.PASS : CheckResult.FAIL,
        detail: bindingValid.detail,
      });
    } catch (err) {
      checks.push({
        check: "INTENT_EXECUTION_BINDING",
        result: CheckResult.FAIL,
        detail: `Intent/execution binding could not be evaluated (malformed evidence): ${err && err.message ? err.message : err}`,
      });
    }
  }

  // 7. Verify state pinning
  let statePinning;
  try {
    statePinning = verifyStatePinning(receipt, trace, evidenceBundle);
  } catch (err) {
    statePinning = {
      result: CheckResult.FAIL,
      detail: `State pinning could not be evaluated: ${err && err.message ? err.message : err}`,
    };
  }
  checks.push({
    check: "STATE_PINNING",
    result: statePinning.result === CheckResult.PASS ? CheckResult.PASS : statePinning.result === CheckResult.NOT_RUN ? CheckResult.NOT_RUN : CheckResult.FAIL,
    detail: statePinning.detail,
  });

  // Determine overall result (P0: required-evidence profile per claimed level)
  const claimedLevel = receipt.verificationLevel || "L2";
  const verdict = evaluateCheckVerdict(claimedLevel, checks);
  const result = verdict.verdict;

  return {
    receiptId: receipt.receiptId,
    result,
    verdict: verdict.verdict,
    verdictCode: verdict.code,
    verificationLevel: claimedLevel,
    required: verdict.required,
    requiredMissing: verdict.requiredMissing,
    failing: verdict.failing,
    checks,
    replay: trace ? { digest: replay.digestHex, frames: replay.frames } : undefined,
    verifierVersion: "0.1.0",
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
}

/**
 * Verify intent/execution binding
 *
 * Every intent field that has a machine-observable counterpart in the trace is
 * enforced when BOTH sides are present (traces normalized before P1 may lack
 * nonce/gas fields — absence is not a violation, but presence IS enforced).
 * A committed field can never be silently skipped when the evidence is there.
 */
function verifyIntentExecutionBinding(intent, trace, receipt) {
  const violations = [];

  // Check target
  if (intent.target && trace.to) {
    if (intent.target.toLowerCase() !== trace.to.toLowerCase()) {
      violations.push({
        field: "target",
        expected: intent.target,
        observed: trace.to,
      });
    }
  }

  // Check signer/sender — the executor must be the committed signer
  if (intent.signer && trace.from) {
    if (intent.signer.toLowerCase() !== trace.from.toLowerCase()) {
      violations.push({
        field: "signer",
        expected: intent.signer,
        observed: trace.from,
      });
    }
  }

  // Check selector — the invoked function must be the committed selector
  if (intent.selector && trace.calldata && trace.calldata.length >= 10) {
    const observedSelector = trace.calldata.slice(0, 10).toLowerCase();
    if (intent.selector.toLowerCase() !== observedSelector) {
      violations.push({
        field: "selector",
        expected: intent.selector,
        observed: observedSelector,
      });
    }
  }

  // Check value
  if (intent.amount && trace.value) {
    if (BigInt(intent.amount) < BigInt(trace.value)) {
      violations.push({
        field: "value",
        expected: `<= ${intent.amount}`,
        observed: trace.value,
      });
    }
  }

  // Check recipient (from calldata decode if TRANSFER)
  if (intent.recipient && intent.action === "TRANSFER") {
    const calldataRecipient = extractRecipientFromCalldata(
      trace.calldata,
      intent.selector
    );
    if (calldataRecipient) {
      if (intent.recipient.toLowerCase() !== calldataRecipient.toLowerCase()) {
        violations.push({
          field: "recipient",
          expected: intent.recipient,
          observed: calldataRecipient,
        });
      }
    }
  }

  // Check nonce — anti-replay binding when the trace carries the sender nonce
  if (
    intent.nonce !== undefined &&
    intent.nonce !== null &&
    trace.nonce !== undefined &&
    trace.nonce !== null
  ) {
    if (String(intent.nonce).toLowerCase() !== String(trace.nonce).toLowerCase()) {
      violations.push({
        field: "nonce",
        expected: String(intent.nonce),
        observed: String(trace.nonce),
      });
    }
  }

  // Check validity window — authorization freshness against the mined block
  if (trace.blockTimestamp !== undefined && trace.blockTimestamp !== null) {
    const mined = BigInt(trace.blockTimestamp || "0");
    if (intent.validAfter !== undefined && intent.validAfter !== "") {
      if (BigInt(intent.validAfter) > mined) {
        violations.push({
          field: "validAfter",
          expected: `>= ${intent.validAfter}`,
          observed: String(trace.blockTimestamp),
        });
      }
    }
    if (intent.validUntil !== undefined && intent.validUntil !== "") {
      if (BigInt(intent.validUntil) < mined) {
        violations.push({
          field: "validUntil",
          expected: `<= ${intent.validUntil}`,
          observed: String(trace.blockTimestamp),
        });
      }
    }
  }

  // Check chain binding — intent and receipt must commit to the same chainId
  if (intent.chainId && receipt && receipt.chainId) {
    if (String(intent.chainId) !== String(receipt.chainId)) {
      violations.push({
        field: "chainId",
        expected: String(intent.chainId),
        observed: String(receipt.chainId),
      });
    }
  }

  if (violations.length > 0) {
    return {
      valid: false,
      detail: `Intent/execution mismatch: ${violations.map((v) => v.field).join(", ")}`,
      violations,
    };
  }

  return { valid: true, detail: "Execution matches committed intent" };
}

/**
 * Build the deterministic policy context from the trace alone (P1).
 * Mirrors the pipeline's evaluatePolicy context so the verifier re-evaluates
 * the committed policy identically without trusting a stored evaluation.
 */
/**
 * Fail-closed policy re-evaluation. An unreadable policy/trace pair is a
 * contradiction (named POLICY_EVAL_ERROR → INVALID), never a verifier crash:
 * a hostile trace must not be able to abort verification by throwing.
 */
function safePolicyEvaluation(policy, trace, intent) {
  try {
    return evaluatePolicy(policy, policyContextFromTrace(intent, trace));
  } catch (e) {
    return {
      policyId: policy && policy.policyId,
      result: "VIOLATED",
      rules: [{
        ruleId: "POLICY_EVAL_ERROR",
        result: "FAIL",
        severity: "CRITICAL",
        observed: "unreadable",
        expected: "evaluable policy/trace",
        detail: e && e.message ? e.message : String(e),
      }],
    };
  }
}

function policyContextFromTrace(intent, trace) {
  const calldata = trace.calldata || "0x";
  const selector = calldata.slice(0, 10).toLowerCase();
  let recipient = null;
  if (selector === "0xa9059cbb" && calldata.length >= 74) {
    recipient = "0x" + calldata.slice(34, 74);
  } else if (selector === "0x23b872dd" && calldata.length >= 138) {
    recipient = "0x" + calldata.slice(98, 138);
  }
  return {
    value: trace.value ?? intent?.amount ?? "0",
    target: trace.to || "0x",
    recipient: recipient || intent?.recipient || "0x",
    selector,
    blockTimestamp: trace.blockTimestamp || "0",
    slippageBps: trace.slippageBps || "0",
    gasUsed: trace.gasUsed || "0",
    priceBps: trace.priceBps || "10000",
  };
}

/**
 * Extract recipient from ERC-20 transfer calldata
 */
function extractRecipientFromCalldata(calldata, selector) {
  // transfer(address,uint256) = 0xa9059cbb
  // transferFrom(address,address,uint256) = 0x23b872dd
  if (!calldata || calldata.length < 10) return null;

  const actualSelector = calldata.slice(0, 10);

  if (actualSelector === "0xa9059cbb" && calldata.length >= 74) {
    return "0x" + calldata.slice(34, 74);
  }

  if (actualSelector === "0x23b872dd" && calldata.length >= 138) {
    return "0x" + calldata.slice(98, 138);
  }

  return null;
}

const PIN_BLOCK_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

function normalizePin(pin) {
  return {
    blockNumber: pin && pin.blockNumber !== undefined && pin.blockNumber !== null ? String(pin.blockNumber) : null,
    blockHash: pin && typeof pin.blockHash === "string" ? pin.blockHash.toLowerCase() : null,
  };
}

function wellFormedPin(pin) {
  if (!pin || typeof pin !== "object") return false;
  const n = normalizePin(pin);
  return (
    n.blockNumber !== null &&
    isCanonicalUintString(n.blockNumber) &&
    n.blockHash !== null &&
    PIN_BLOCK_HASH_RE.test(pin.blockHash)
  );
}

/**
 * Verify state pinning consistency.
 *
 * Legacy v1 (no `statePinningScheme`): presence check only, unchanged.
 * v2 (`statePinningScheme === "CGEP/1:STATEPIN2"`):
 *   R1 wells-formed pins  R2 execution ↔ receipt block  R3 execution ↔ trace
 *   block  R4 simulation pin distinct from execution pin  R5 evidence pins match.
 */
function verifyStatePinning(receipt, trace, evidenceBundle) {
  const scheme = receipt.statePinningScheme;
  if (scheme === undefined || scheme === null) {
    const valid = !!(
      receipt.simulation &&
      receipt.simulation.blockNumber &&
      receipt.simulation.blockHash &&
      receipt.execution &&
      receipt.execution.blockNumber &&
      receipt.execution.blockHash
    );
    return {
      result: valid ? CheckResult.PASS : CheckResult.FAIL,
      detail: valid ? "State pinning is consistent" : "State pinning inconsistency detected",
      violations: [],
    };
  }

  if (scheme !== STATE_PINNING_SCHEME_V2) {
    return {
      result: CheckResult.FAIL,
      detail: `State pinning inconsistency detected: unknown statePinningScheme "${scheme}"`,
      violations: [{ rule: "R1", code: "STATE_PINNING_UNKNOWN_SCHEME", field: "statePinningScheme", observed: scheme }],
    };
  }

  const violations = [];
  const add = (rule, code, field, expected, observed) =>
    violations.push({ rule, code, field, expected: expected === undefined ? null : expected, observed: observed === undefined ? null : observed });

  const sim = receipt.simulation;
  const exec = receipt.execution;

  const safeStringify = (value) => {
    try { return JSON.stringify(value ?? null) ?? "null"; } catch { return "[unserializable]"; }
  };
  // R1 — well-formed pins (canonical block number, 32-byte hex block hash).
  if (!wellFormedPin(sim)) {
    add("R1", "STATE_PINNING_MALFORMED", "simulation", "blockNumber canonical uint + 0x-prefixed 32-byte blockHash", safeStringify(sim));
  }
  if (!wellFormedPin(exec)) {
    add("R1", "STATE_PINNING_MALFORMED", "execution", "blockNumber canonical uint + 0x-prefixed 32-byte blockHash", safeStringify(exec));
  }
  if (violations.length > 0) {
    return {
      result: CheckResult.FAIL,
      detail: `State pinning inconsistency detected: ${violations.map((v) => `${v.code}(${v.field})`).join(", ")}`,
      violations,
    };
  }

  const simPin = normalizePin(sim);
  const execPin = normalizePin(exec);

  // R2 — execution pin must be the receipt's own block.
  const receiptBlockHash = String(receipt.blockHash ?? "").toLowerCase();
  const receiptBlockNumber = String(receipt.blockNumber ?? "");
  if (execPin.blockHash !== receiptBlockHash) {
    add("R2", "STATE_PINNING_EXECUTION_BLOCK_MISMATCH", "execution.blockHash", receiptBlockHash, execPin.blockHash);
  }
  if (execPin.blockNumber !== receiptBlockNumber) {
    add("R2", "STATE_PINNING_EXECUTION_NUMBER_MISMATCH", "execution.blockNumber", receiptBlockNumber, execPin.blockNumber);
  }

  // R4 — simulation pin must be distinct from the execution pin.
  if (simPin.blockHash === execPin.blockHash) {
    add("R4", "STATE_PINNING_SIMULATION_EQ_EXECUTION_HASH", "simulation.blockHash", "different from execution.blockHash", simPin.blockHash);
  }
  if (simPin.blockNumber === execPin.blockNumber) {
    add("R4", "STATE_PINNING_SIMULATION_EQ_EXECUTION_NUMBER", "simulation.blockNumber", "different from execution.blockNumber", simPin.blockNumber);
  }

  // R5 — evidence bundle pins, when supplied, must match the receipt pins.
  if (evidenceBundle) {
    const evExec = normalizePin(evidenceBundle.execution);
    const evSim = normalizePin(evidenceBundle.simulation);
    if (evExec.blockHash !== execPin.blockHash) {
      add("R5", "STATE_PINNING_EVIDENCE_PIN_MISMATCH", "evidence.execution.blockHash", execPin.blockHash, evExec.blockHash);
    }
    if (evExec.blockNumber !== execPin.blockNumber) {
      add("R5", "STATE_PINNING_EVIDENCE_PIN_MISMATCH", "evidence.execution.blockNumber", execPin.blockNumber, evExec.blockNumber);
    }
    if (evSim.blockHash !== simPin.blockHash) {
      add("R5", "STATE_PINNING_EVIDENCE_PIN_MISMATCH", "evidence.simulation.blockHash", simPin.blockHash, evSim.blockHash);
    }
    if (evSim.blockNumber !== simPin.blockNumber) {
      add("R5", "STATE_PINNING_EVIDENCE_PIN_MISMATCH", "evidence.simulation.blockNumber", simPin.blockNumber, evSim.blockNumber);
    }
  }

  // R3 — execution pin must be the trace's block. No trace => NOT_RUN (never VERIFIED).
  if (trace) {
    const tracePin = normalizePin(trace);
    if (tracePin.blockHash !== execPin.blockHash) {
      add("R3", "STATE_PINNING_TRACE_BLOCK_MISMATCH", "trace.blockHash", execPin.blockHash, tracePin.blockHash);
    }
    if (tracePin.blockNumber !== execPin.blockNumber) {
      add("R3", "STATE_PINNING_TRACE_NUMBER_MISMATCH", "trace.blockNumber", execPin.blockNumber, tracePin.blockNumber);
    }
  }

  if (violations.length > 0) {
    return {
      result: CheckResult.FAIL,
      detail: `State pinning inconsistency detected: ${violations.map((v) => `${v.code}(${v.field})`).join(", ")}`,
      violations,
    };
  }
  if (!trace) {
    return {
      result: CheckResult.NOT_RUN,
      detail: "State pinning requires the trace (CGEP/1:STATEPIN2): trace block binding not checked",
      violations: [],
    };
  }
  return {
    result: CheckResult.PASS,
    detail: "State pinning is consistent (CGEP/1:STATEPIN2: execution ↔ receipt ↔ trace; simulation pin distinct)",
    violations: [],
  };
}
