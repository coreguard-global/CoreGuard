/**
 * CoreGuard Policy Engine
 *
 * Deterministic policy evaluation. No heuristics in verification.
 */

import { canonicalize, hashPolicy, securityUint } from "@coreguard/canonical";

/**
 * True when a param is actually present (not null/undefined/empty).
 * NOTE: `params.max ? ...` is a correctness hazard — a max of "0" is falsy
 * and would be treated as "no upper bound". Fixed here (P0.2 audit).
 */
function hasParam(params, key) {
  const v = params?.[key];
  return v !== undefined && v !== null && v !== "";
}

/**
 * Read a canonical CGEP/1 unsigned integer from rule context / params.
 * An ABSENT metric returns null — the rule then FAILS CLOSED (an absent
 * metric never becomes a permissive zero). A PRESENT but malformed value
 * keeps the strict uint guard: securityUint throws (JS Numbers are forbidden),
 * preserving the loud programming-error / MALFORMED_REQUEST contract.
 */
function readUint(value) {
  if (value === undefined || value === null || value === "") return null;
  return BigInt(securityUint("value", value));
}

/** Fail-closed result for a rule whose observed metric is missing/unreadable. */
function unreadable(rule, expected, observed = "missing") {
  const shown = observed === undefined || observed === null || observed === "" ? "missing" : String(observed);
  return {
    ruleId: rule.ruleId,
    result: RuleResult.FAIL,
    severity: rule.severity,
    observed: shown,
    expected,
  };
}

/**
 * Rule result
 */
export const RuleResult = {
  PASS: "PASS",
  FAIL: "FAIL",
};

/**
 * Rule severity
 */
export const Severity = {
  CRITICAL: "CRITICAL",
  HIGH: "HIGH",
  MEDIUM: "MEDIUM",
  LOW: "LOW",
};

/**
 * Evaluate a single rule against execution context
 */
function evaluateRule(rule, context) {
  const { type, params } = rule;

  const ctx = (key, fallback) => {
    const v = context[key];
    return v === undefined || v === null || v === "" ? fallback : v;
  };

  switch (type) {
    case "VALUE_LIMIT": {
      const rawValue = ctx("value", null);
      const value = readUint(rawValue);
      const hasMax = hasParam(params, "max");
      const hasMin = hasParam(params, "min");
      if (!hasMax && !hasMin) {
        return unreadable(rule, "at least one bound (min or max)", rawValue);
      }
      const max = hasMax ? readUint(params.max) : null;
      const min = hasMin ? readUint(params.min) : null;
      const expectedMax = max !== null ? `<= ${params.max}` : null;
      const expectedMin = min !== null ? `>= ${params.min}` : null;
      if ((hasMax && max === null) || (hasMin && min === null)) {
        return unreadable(rule, expectedMax || expectedMin, rawValue);
      }
      if (value === null) {
        return unreadable(rule, expectedMax || expectedMin, rawValue);
      }
      if (max !== null && value > max) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: String(rawValue),
          expected: expectedMax,
        };
      }
      if (min !== null && value < min) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: String(rawValue),
          expected: expectedMin,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: String(rawValue),
      };
    }

    case "TARGET_ALLOWLIST": {
      if (!Array.isArray(params?.targets)) return unreadable(rule, "configured targets[]", "missing");
      const allowed = params.targets.map((t) => String(t).toLowerCase());
      const target = ctx("target", "").toLowerCase();
      if (!allowed.includes(target)) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: target,
          expected: `one of [${allowed.join(", ")}]`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: target,
      };
    }

    case "TARGET_DENYLIST": {
      if (!Array.isArray(params?.targets)) return unreadable(rule, "configured targets[]", "missing");
      const denied = params.targets.map((t) => String(t).toLowerCase());
      const target = ctx("target", "").toLowerCase();
      if (denied.includes(target)) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: target,
          expected: `not in [${denied.join(", ")}]`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: target,
      };
    }

    case "RECIPIENT_ALLOWLIST": {
      if (!Array.isArray(params?.addresses)) return unreadable(rule, "configured addresses[]", "missing");
      const allowed = params.addresses.map((a) => String(a).toLowerCase());
      const recipient = ctx("recipient", "").toLowerCase();
      if (!allowed.includes(recipient)) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: recipient,
          expected: `one of [${allowed.join(", ")}]`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: recipient,
      };
    }

    case "RECIPIENT_DENYLIST": {
      if (!Array.isArray(params?.addresses)) return unreadable(rule, "configured addresses[]", "missing");
      const denied = params.addresses.map((a) => String(a).toLowerCase());
      const recipient = ctx("recipient", "").toLowerCase();
      if (denied.includes(recipient)) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: recipient,
          expected: `not in [${denied.join(", ")}]`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: recipient,
      };
    }

    case "SELECTOR_ALLOWLIST": {
      if (!Array.isArray(params?.selectors)) return unreadable(rule, "configured selectors[]", "missing");
      const allowed = params.selectors.map((s) => String(s).toLowerCase());
      const selector = ctx("selector", "").toLowerCase();
      if (!allowed.includes(selector)) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: selector,
          expected: `one of [${allowed.join(", ")}]`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: selector,
      };
    }

    case "SELECTOR_DENYLIST": {
      if (!Array.isArray(params?.selectors)) return unreadable(rule, "configured selectors[]", "missing");
      const denied = params.selectors.map((s) => String(s).toLowerCase());
      const selector = ctx("selector", "").toLowerCase();
      if (denied.includes(selector)) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: selector,
          expected: `not in [${denied.join(", ")}]`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: selector,
      };
    }

    case "MAX_GAS": {
      const rawGas = ctx("gasUsed", null);
      const gasUsed = readUint(rawGas);
      const maxGas = readUint(params?.maxGas);
      if (gasUsed === null || maxGas === null) {
        return unreadable(rule, `<= ${params?.maxGas}`, rawGas);
      }
      if (gasUsed > maxGas) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: String(rawGas),
          expected: `<= ${params.maxGas}`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: String(rawGas),
      };
    }

    case "DEADLINE": {
      const rawTs = ctx("blockTimestamp", null);
      const deadline = readUint(params?.deadline);
      const blockTimestamp = readUint(rawTs);
      if (deadline === null || blockTimestamp === null) {
        return unreadable(rule, `<= ${params?.deadline}`, rawTs);
      }
      if (blockTimestamp > deadline) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: String(blockTimestamp),
          expected: `<= ${params.deadline}`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: String(blockTimestamp),
      };
    }

    case "SLIPPAGE_BPS": {
      const rawSlippage = ctx("slippageBps", null);
      const maxSlippage = readUint(params?.bps);
      const actualSlippage = readUint(rawSlippage);
      if (maxSlippage === null || actualSlippage === null) {
        return unreadable(rule, `<= ${params?.bps}`, rawSlippage);
      }
      if (actualSlippage > maxSlippage) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: String(actualSlippage),
          expected: `<= ${params.bps}`,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: String(actualSlippage),
      };
    }

    case "ORACLE_BOUND": {
      // Guardrail rule (available beyond the minimal six) — floor bps check
      // on an observed execution price relative to a committed reference.
      // An unreadable price or an unconfigured floor FAILS CLOSED.
      const rawPrice = ctx("priceBps", null);
      const expected = `>= ${params?.floorBps} (ref ${params?.ref || "unknown"})`;
      const floorBps = hasParam(params, "floorBps") ? readUint(params.floorBps) : null;
      const priceBps = readUint(rawPrice);
      if (floorBps === null || priceBps === null) {
        return unreadable(rule, expected, rawPrice);
      }
      if (priceBps < floorBps) {
        return {
          ruleId: rule.ruleId,
          result: RuleResult.FAIL,
          severity: rule.severity,
          observed: String(priceBps),
          expected,
        };
      }
      return {
        ruleId: rule.ruleId,
        result: RuleResult.PASS,
        severity: rule.severity,
        observed: String(priceBps),
        expected,
      };
    }

    default:
      return {
        ruleId: rule.ruleId,
        result: RuleResult.FAIL,
        severity: rule.severity,
        observed: "unknown",
        expected: `known rule type`,
      };
  }
}

/**
 * Evaluate a policy against execution context
 */
export function evaluatePolicy(policy, context) {
  const results = policy.rules.map((rule) => evaluateRule(rule, context));
  const allPassed = results.every((r) => r.result === RuleResult.PASS);

  return {
    policyId: policy.policyId,
    result: allPassed ? "SATISFIED" : "VIOLATED",
    rules: results,
  };
}

/**
 * Create a policy
 */
export function createPolicy({ policyId, name, rules }) {
  return {
    version: "CGEP/1",
    policyId,
    name,
    rules,
  };
}

/**
 * Hash a policy
 */
export async function commitPolicy(policy) {
  const canonical = canonicalize(policy);
  const hash = await hashPolicy(policy);
  return { policy, canonical, hash };
}
