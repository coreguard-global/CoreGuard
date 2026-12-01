/**
 * CoreGuard Verification Profile — `coreguard-verification/1`
 *
 * Independent verification infrastructure. Offline; no hosted check; no
 * issuer-side trust; nothing is inferred from prose. A wallet or product that
 * verifies internally can still interop with or compare against this profile,
 * or ignore it; using it implies no endorsement, partnership, funding, merge,
 * compensation, or customer relationship.
 *
 * Hard boundary: CONFORMANCE OK != VERIFIED; VERIFIED != SAFE; nothing here
 * establishes safety, correctness, settlement, or adoption.
 */
import { checkDeclaredPolicy } from "../handover-observer/trace.mjs";

export const PROFILE_VERSION = "coreguard-verification/1";
export const RESULTS = Object.freeze(["not declared", "no mismatch", "mismatch", "can't tell"]);
export const NOT_CHECKED_REASONS = Object.freeze(["not_checked", "not_attempted", "outside_scope", "verification_failed", "absent", "unknown"]);
export const MOVER_KINDS = Object.freeze(["step", "commitment", "verdict", "unknown"]);

/**
 * Adapter: normalize a verdict + optional receiver policy into the profile.
 * Pure; reads only caller-supplied data; no network; no issuer-side info;
 * `receiver_policy` absent => "not declared" (never inferred from behaviour).
 */
export function adapt(input = {}) {
  const verdict = input.verdict ?? {};
  const trace = input.trace ?? null;
  const declared = input.declared ?? verdict.receiver_policy ?? null; // null => not declared
  const receiverPolicyResult = trace ? checkDeclaredPolicy(declared ?? null, trace, verdict) : "can't tell";
  // Fail-closed (item 1): nothing is inferred; a MISSING field is not an empty
  // field and not "no issue". Anything not_checked / invalid / unknown /
  // can't tell / not declared stays a non-claim. notCheckedKnown/outcomeKnown
  // disambiguate "empty list" from "we don't know"; failClosed is always true.
  const notCheckedKnown = Array.isArray(verdict.notChecked);
  const outcomeKnown = typeof verdict.outcome === "string";
  const notCheckedClean = notCheckedKnown
    ? verdict.notChecked.every((e) => e && typeof e === "object" && typeof e.scope === "string" && typeof e.reason === "string")
    : false;
  return {
    profile: PROFILE_VERSION,
    observer: typeof verdict.observer === "string" ? verdict.observer : undefined,
    readAt: typeof verdict.readAt === "string" ? verdict.readAt : undefined,
    source: typeof input.source === "string" ? input.source : undefined,
    outcome: typeof verdict.outcome === "string" ? verdict.outcome : "unknown",
    notChecked: notCheckedKnown ? verdict.notChecked : [],
    notCheckedKnown,                 // false = we don't know, NOT "no issues"
    notCheckedWellFormed: notCheckedClean,
    outcomeKnown,                    // false = outcome missing, NOT verified
    failClosed: true,                // anything missing/invalid/unknown/not checked => no claim
    mover: trace && trace.mover && typeof trace.mover === "object" ? trace.mover : null,
    receiver_policy: declared === "hold" || declared === "carry" ? declared : null,
    receiverPolicyResult,
    verifiedNotSafe: "VERIFIED != SAFE; CONFORMANCE OK != VERIFIED; not an endorsement",
  };
}

/** Conformance kit: run fixture cases; a fixture with no expectation, or a mismatch, FAILS. */
export function runConformance(cases = []) {
  if (!Array.isArray(cases) || cases.length === 0) return { ok: false, error: "no fixtures", total: 0, passed: 0, results: [] };
  const results = cases.map((c) => {
    const expect = c && c.expect;
    if (!c || typeof c.name !== "string" || !expect) return { name: c?.name ?? "?", ok: false, error: "fixture missing name or expect" };
    const got = checkDeclaredPolicy(c.input?.declared ?? null, c.input?.trace ?? null, c.input?.verdict ?? {});
    return { name: c.name, ok: got === expect.result, expect: expect.result, got };
  });
  const passed = results.filter((r) => r.ok).length;
  return { ok: passed === results.length, total: results.length, passed, results, profile: PROFILE_VERSION };
}
