/**
 * Offline check for the committed x402 PR #4094 verification evidence.
 *
 * Verifies only the committed artifacts: the two measured reports and the
 * reference patch. It does not run x402 code and does not need network access.
 */

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PR_HEAD = "f5b58455f1d352b6a6b52c08457c7b2df349fbf5";

const requiredScenarios = [
  "CONTROL_REPRESENT_THEN_DELIVER",
  "CONTROL_DEFINITE_FAILURE_SIGNS_FRESH",
  "AMBIGUOUS_SNAKE_CASE_REASON_DROPS_HOLD",
  "OVERLAPPING_CALLS_BOTH_SIGN",
  "POST_WINDOW_OVERLAP_BOTH_SIGN_FRESH",
  "HOOK_RECOVERY_REPRESENTS_STALE_PAYLOAD",
  "UNKNOWN_RECONCILE_IS_STICKY",
  "REPRESENTED_RECOVERY_RETURNS_PLAIN_RESPONSE",
  "BODY_DROP_RELEASES_HOLD_BEFORE_CONSUMPTION",
  "CLOCK_SKEW_SIGNS_FRESH_WHILE_OLD_AUTH_VALID_ON_CHAIN",
  "V1_PAYLOAD_NOT_HELD",
  "CAP_EVICTS_LIVE_HOLD",
];

function check(condition, label, failures) {
  if (!condition) failures.push(label);
}

async function main() {
  const failures = [];
  const current = JSON.parse(
    await readFile(resolve(here, "evidence-pr4094-head.json"), "utf8"),
  );
  const fixed = JSON.parse(
    await readFile(resolve(here, "evidence-hardening-local.json"), "utf8"),
  );
  const patch = await readFile(resolve(here, "reference-hardening.patch"), "utf8");

  for (const [name, report, profile, passed, total] of [
    ["head", current, "current", 48, 48],
    ["hardening", fixed, "fixed", 51, 51],
  ]) {
    check(report.target === "x402-foundation/x402 PR #4094", `${name}: target`, failures);
    check(report.prHead === PR_HEAD, `${name}: prHead pin`, failures);
    check(report.profile === profile, `${name}: profile`, failures);
    check(report.scenarioCount === 12, `${name}: scenarioCount`, failures);
    check(report.assertionCount === total, `${name}: assertionCount ${total}`, failures);
    check(report.assertionsPassed === passed, `${name}: assertionsPassed ${passed}`, failures);
    check(report.allAssertionsPass === true, `${name}: allAssertionsPass`, failures);
    const ids = (report.scenarios ?? []).map((s) => s.id);
    for (const id of requiredScenarios) {
      check(ids.includes(id), `${name}: missing scenario ${id}`, failures);
    }
    for (const scenario of report.scenarios ?? []) {
      check(!scenario.harnessError, `${name}: harness error in ${scenario.id}`, failures);
      check(
        Object.values(scenario.assertions ?? {}).every((value) => value === true),
        `${name}: false assertion in ${scenario.id}`,
        failures,
      );
    }
  }

  const fixedById = new Map(fixed.scenarios.map((s) => [s.id, s]));
  const currentById = new Map(current.scenarios.map((s) => [s.id, s]));
  check(
    currentById.get("CAP_EVICTS_LIVE_HOLD")?.observed?.signCalls === 1002,
    "head: cap eviction signs fresh on retry",
    failures,
  );
  check(
    fixedById.get("CAP_EVICTS_LIVE_HOLD")?.observed?.capacityErrorName ===
      "PaymentHoldCapacityError",
    "hardening: capacity fails closed",
    failures,
  );
  check(
    fixedById.get("V1_PAYLOAD_NOT_HELD")?.observed?.signCalls === 1,
    "hardening: v1 payload held in window",
    failures,
  );
  check(
    currentById.get("CLOCK_SKEW_SIGNS_FRESH_WHILE_OLD_AUTH_VALID_ON_CHAIN")?.advisory !==
      undefined,
    "head: clock skew marked advisory",
    failures,
  );
  check(
    fixedById.get("CLOCK_SKEW_SIGNS_FRESH_WHILE_OLD_AUTH_VALID_ON_CHAIN")?.advisory !==
      undefined,
    "hardening: clock skew still marked advisory",
    failures,
  );
  check(patch.includes("PaymentHoldCapacityError"), "patch: capacity error", failures);
  check(patch.includes("releaseHeldPayment"), "patch: release API", failures);
  check(patch.includes("releaseAfterBody"), "patch: body-consumption release", failures);

  console.log(
    `X402-PR4094 EVIDENCE CHECK: head ${current.assertionsPassed}/${current.assertionCount}, hardening ${fixed.assertionsPassed}/${fixed.assertionCount}, failures=${failures.length}`,
  );
  for (const failure of failures) {
    console.log(`  FAIL ${failure}`);
  }
  if (failures.length > 0) {
    process.exitCode = 1;
  } else {
    console.log("X402-PR4094 EVIDENCE CHECK OK");
  }
}

main().catch((error) => {
  console.error(`x402 PR #4094 evidence check failed: ${error && error.stack ? error.stack : error}`);
  process.exitCode = 1;
});
