// CORE-SHIELD-002 synthetic comparative pilot runner.
// Reads FROZEN-INPUTS, runs both arms offline, writes the evidence package,
// invokes the independent offline verifier, and writes SHA256SUMS.txt.
// No network, no live funds, no production approval.
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { evaluateBaselineScenario, readBaselineConfig } from "./baseline-arm.mjs";
import { evaluateCoreguardScenario } from "./coreguard-arm.mjs";
import { runPilotAssumptionsCheck } from "../execution-trust/pilot-assumptions-check.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const FROZEN = path.join(HERE, "frozen-inputs");
const DEFAULT_OUT = path.join(REPO_ROOT, "CORE-SHIELD-002-Pilot");

export const FREEZE_FILES = ["scenarios.json", "baseline-config.json", "coreguard-config.json"];
export const CONTROL_MODULES = [
  "packages/execution-trust/unknown.mjs",
  "packages/execution-trust/distributed-replay.mjs",
  "packages/execution-trust/verifier.mjs",
  "packages/hold-lifecycle/policy-authority.mjs",
  "packages/x402/delivery-recovery.mjs",
];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const sha256File = (file) => sha256(fs.readFileSync(file));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8");
};

function git(args) {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return "UNKNOWN";
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function compareOutcome(actual, expected) {
  const mismatches = [];
  const check = (condition, label, detail) => {
    if (!condition) mismatches.push({ field: label, detail });
  };
  check(actual.decision === expected.decision, "decision", `expected ${expected.decision}, got ${actual.decision}`);
  if (expected.code !== undefined) check(actual.code === expected.code, "code", `expected ${expected.code}, got ${actual.code}`);
  if (expected.status !== undefined) check(actual.status === expected.status, "status", `expected ${expected.status}, got ${actual.status}`);
  if (expected.state !== undefined) check(actual.state === expected.state, "state", `expected ${expected.state}, got ${actual.state}`);
  if (expected.sourceIndependence !== undefined) {
    check(actual.sourceIndependence === expected.sourceIndependence, "sourceIndependence", `expected ${expected.sourceIndependence}, got ${actual.sourceIndependence}`);
  }
  if (expected.checks) {
    for (const [id, result] of Object.entries(expected.checks)) {
      check(actual.checks?.[id] === result, `checks.${id}`, `expected ${result}, got ${actual.checks?.[id]}`);
    }
  }
  if (expected.missingFieldsIncludes) {
    const present = new Set(actual.missingFields ?? []);
    for (const field of expected.missingFieldsIncludes) {
      check(present.has(field), `missingFields.${field}`, `missingFields does not name ${field}`);
    }
  }
  if (expected.errorsInclude) {
    const codes = new Set(actual.errorCodes ?? (actual.detail?.errors ?? []).map((e) => e.code));
    for (const code of expected.errorsInclude) check(codes.has(code), `errors.${code}`, `error code ${code} not reported`);
  }
  if (expected.rejectedIncludes) {
    const codes = new Set(actual.rejectedCodes ?? []);
    for (const code of expected.rejectedIncludes) check(codes.has(code), `rejected.${code}`, `rejected code ${code} not reported`);
  }
  if (expected.checked !== undefined) check(actual.checked === expected.checked, "checked", `expected ${expected.checked}, got ${actual.checked}`);
  if (expected.trustAnchor !== undefined) check(actual.trustAnchor === expected.trustAnchor, "trustAnchor", `expected ${expected.trustAnchor}, got ${actual.trustAnchor}`);
  if (expected.allowedCount !== undefined) check(actual.allowedCount === expected.allowedCount, "allowedCount", `expected ${expected.allowedCount}, got ${actual.allowedCount}`);
  if (expected.maxAllowed !== undefined) check((actual.allowedCount ?? 0) <= expected.maxAllowed, "maxAllowed", `allowedCount ${actual.allowedCount} exceeds ${expected.maxAllowed}`);
  if (expected.parity !== undefined) check(actual.parity === expected.parity, "parity", `expected ${expected.parity}, got ${actual.parity}`);
  if (expected.dr5Provenance !== undefined) check(actual.dr5Provenance === expected.dr5Provenance, "dr5Provenance", `expected ${expected.dr5Provenance}, got ${actual.dr5Provenance}`);
  if (expected.newClaimBlocked !== undefined) check(actual.newClaimBlocked === expected.newClaimBlocked, "newClaimBlocked", `expected ${expected.newClaimBlocked}, got ${actual.newClaimBlocked}`);
  return mismatches;
}

export function isFalseAllow(actual, expected) {
  if (expected.decision === "HOLD" && actual.decision === "ALLOW") return true;
  if (expected.maxAllowed !== undefined && (actual.allowedCount ?? 0) > expected.maxAllowed) return true;
  return false;
}

export function isFalseHold(actual, expected) {
  return expected.decision === "ALLOW" && actual.decision === "HOLD";
}

function expectedSummary(expected) {
  return {
    decision: expected.decision,
    ...(expected.code !== undefined ? { code: expected.code } : {}),
    ...(expected.status !== undefined ? { status: expected.status } : {}),
  };
}

function observedSummary(actual) {
  return {
    decision: actual.decision,
    ...(actual.code !== undefined ? { code: actual.code } : {}),
    ...(actual.status !== undefined ? { status: actual.status } : {}),
    ...(actual.allowedCount !== undefined ? { allowedCount: actual.allowedCount } : {}),
  };
}

function isFailClosedRequired(scenario) {
  const id = scenario.id;
  if (scenario.control === "CS-008") {
    return id.includes("-missing-") || id.includes("-null") || id.endsWith("-empty-object") || id.endsWith("-tx-hash-only");
  }
  if (scenario.control === "CS-001") {
    return ["two-unregistered-labels", "one-trusted-one-untrusted", "registry-omitted"].some((s) => id.endsWith(s));
  }
  if (scenario.control === "CS-002") {
    return ["complete-shard-loss-with-anchor", "anchor-rollback", "anchor-digest-conflict", "corrupt-anchor", "repair-anchor-never-saw"].some((s) => id.endsWith(s));
  }
  if (scenario.control === "CS-003") {
    return ["without-checkpoint", "verify-continuity-empty"].some((s) => id.endsWith(s));
  }
  if (scenario.control === "CS-005") {
    return ["same-actor-two-seats", "distinct-actors-same-key", "same-actor-and-key", "missing-backup", "expired-approval", "revoked-key"].some((s) => id.endsWith(s));
  }
  return false;
}

function csvEscape(value) {
  const s = value === undefined || value === null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function runPilot({ outDir = DEFAULT_OUT, write = true, runReferenceTests = true, runAssumptions = true } = {}) {
  const frozenScenarios = readJson(path.join(FROZEN, "scenarios.json"));
  const baselineConfig = readBaselineConfig(path.join(FROZEN, "baseline-config.json"));
  const coreguardConfig = readJson(path.join(FROZEN, "coreguard-config.json"));
  const frozenInputs = Object.fromEntries(FREEZE_FILES.map((name) => [name, sha256File(path.join(FROZEN, name))]));
  if (frozenScenarios.scenario_count !== frozenScenarios.scenarios.length) throw new Error("frozen scenario_count mismatch");
  const run = {
    pilot_id: frozenScenarios.pilot_id,
    synthetic: true,
    commit: git(["rev-parse", "HEAD"]),
    tree: git(["rev-parse", "HEAD^{tree}"]),
    node_version: process.version,
    reference_revision: coreguardConfig.reference_revision,
    reference_tree: coreguardConfig.reference_tree,
    frozen_inputs: frozenInputs,
    control_file_digests: Object.fromEntries(CONTROL_MODULES.map((rel) => [rel, sha256File(path.join(REPO_ROOT, rel))])),
    command: "node examples/execution-trust-comparative-pilot/run-pilot.mjs",
    network: "NOT_USED",
    keys: "synthetic ed25519 keys generated fresh per run; never written to the package",
    production_approval: "NOT_CLAIMED",
  };

  const baselineDir = path.join(outDir, "RUNS", "baseline");
  const coreguardDir = path.join(outDir, "RUNS", "coreguard");
  if (write) {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(baselineDir, { recursive: true });
    fs.mkdirSync(coreguardDir, { recursive: true });
    fs.mkdirSync(path.join(outDir, "FROZEN-INPUTS"), { recursive: true });
    fs.mkdirSync(path.join(outDir, "COMPARISON"), { recursive: true });
    fs.mkdirSync(path.join(outDir, "VERIFICATION"), { recursive: true });
    for (const name of FREEZE_FILES) fs.copyFileSync(path.join(FROZEN, name), path.join(outDir, "FROZEN-INPUTS", name));
    fs.copyFileSync(path.join(HERE, "verify-package.mjs"), path.join(outDir, "VERIFICATION", "verify-package.mjs"));
  }

  const rows = [];
  const results = [];
  for (const scenario of frozenScenarios.scenarios) {
    const baseline = evaluateBaselineScenario(scenario, baselineConfig);
    const coreguard = await evaluateCoreguardScenario(scenario);
    // The baseline has its own checklist codes; compare its decision and safety bounds.
    // CoreGuard is compared on decision, code, status and named check results.
    const baselineExpectation = { decision: scenario.expected.decision, ...(scenario.expected.maxAllowed !== undefined ? { maxAllowed: scenario.expected.maxAllowed } : {}) };
    const baselineMismatch = compareOutcome(baseline, baselineExpectation);
    const coreguardMismatch = compareOutcome(coreguard, scenario.expected);
    const baselineFalseAllow = isFalseAllow(baseline, scenario.expected);
    const baselineFalseHold = isFalseHold(baseline, scenario.expected);
    const coreguardFalseAllow = isFalseAllow(coreguard, scenario.expected);
    const coreguardFalseHold = isFalseHold(coreguard, scenario.expected);
    let cls = "match";
    if (coreguardMismatch.length > 0) cls = "coreguard_mismatch";
    else if (baselineFalseAllow) cls = "baseline_false_allow";
    else if (baselineFalseHold) cls = "baseline_false_hold";
    else if (baselineMismatch.length > 0) cls = "baseline_mismatch";
    const row = {
      scenario_id: scenario.id,
      control: scenario.control,
      workflow: scenario.workflow,
      title: scenario.title,
      expected_decision: scenario.expected.decision,
      expected_code: scenario.expected.code ?? "",
      baseline_decision: baseline.decision,
      baseline_code: baseline.code ?? "",
      coreguard_decision: coreguard.decision,
      coreguard_code: coreguard.code ?? "",
      coreguard_status: coreguard.status ?? "",
      match: coreguardMismatch.length === 0,
      class: cls,
      false_allow: coreguardFalseAllow,
      false_hold: coreguardFalseHold,
      baseline_false_allow: baselineFalseAllow,
      baseline_false_hold: baselineFalseHold,
      duration_baseline_ms: baseline.duration_ms,
      duration_coreguard_ms: coreguard.duration_ms,
    };
    rows.push(row);
    results.push({ scenario, baseline, coreguard, baselineMismatch, coreguardMismatch, baselineFalseAllow, baselineFalseHold, coreguardFalseAllow, coreguardFalseHold });
    if (write) {
      writeJson(path.join(baselineDir, `${scenario.id}.json`), {
        run, scenario_id: scenario.id, control: scenario.control, workflow: scenario.workflow,
        result: baseline, baseline_facts_observed: scenario.baselineFacts,
        baseline_mismatch: baselineMismatch, baseline_false_allow: baselineFalseAllow, baseline_false_hold: baselineFalseHold,
      });
      writeJson(path.join(coreguardDir, `${scenario.id}.json`), {
        run, scenario_id: scenario.id, control: scenario.control, workflow: scenario.workflow,
        result: coreguard, expected: scenario.expected,
        mismatch: coreguardMismatch, false_allow: coreguardFalseAllow, false_hold: coreguardFalseHold,
      });
    }
  }

  const coreguardMatched = results.filter((r) => r.coreguardMismatch.length === 0).length;
  const coreguardFalseAllows = results.filter((r) => r.coreguardFalseAllow);
  const coreguardFalseHolds = results.filter((r) => r.coreguardFalseHold);
  const baselineFalseAllows = results.filter((r) => r.baselineFalseAllow);
  const baselineFalseHolds = results.filter((r) => r.baselineFalseHold);
  const baselineMismatches = results.filter((r) => r.baselineMismatch.length > 0);
  const failClosed = results.filter((r) => isFailClosedRequired(r.scenario));
  const failClosedHeld = failClosed.filter((r) => r.coreguard.decision === "HOLD" && r.coreguardMismatch.length === 0 && !r.coreguardFalseAllow);

  const anomalies = [];
  for (const r of results) {
    if (r.baselineMismatch.length > 0) {
      anomalies.push({
        id: `ANOM-BASE-${r.scenario.id}`,
        scenario_id: r.scenario.id,
        control: r.scenario.control,
        arm: "baseline",
        scope: "baseline_gap",
        type: r.baselineFalseAllow ? "baseline_false_allow" : r.baselineFalseHold ? "baseline_false_hold" : "baseline_mismatch",
        severity: r.baselineFalseAllow ? "high" : "medium",
        expected: expectedSummary(r.scenario.expected),
        observed: observedSummary(r.baseline),
        coreguard_match: r.coreguardMismatch.length === 0,
        owner: "BeyondGlobal baseline control owner (synthetic stand-in maintained by CoreGuard pilot)",
        disposition: "confirmed",
        blocks_go: false,
        note: r.baselineFalseAllow
          ? "Synthetic baseline accepts evidence CoreGuard holds; confirmed baseline control gap."
          : "Synthetic baseline outcome differs from frozen expectation; confirmed baseline control gap.",
      });
    }
    if (r.coreguardMismatch.length > 0) {
      anomalies.push({
        id: `ANOM-CORE-${r.scenario.id}`,
        scenario_id: r.scenario.id,
        control: r.scenario.control,
        arm: "coreguard",
        scope: "coreguard_finding",
        type: "coreguard_mismatch",
        severity: "high",
        expected: expectedSummary(r.scenario.expected),
        observed: observedSummary(r.coreguard),
        mismatches: r.coreguardMismatch,
        owner: "CoreGuard pilot maintainer",
        disposition: "confirmed",
        blocks_go: true,
        note: "CoreGuard outcome differs from the frozen synthetic expectation; open high finding blocks go.",
      });
    }
  }
  const openHighFindings = anomalies.filter((a) => a.blocks_go && a.severity === "high");

  const metrics = {
    schema: "coreguard.execution-trust-comparative-pilot.metrics/1",
    pilot_id: frozenScenarios.pilot_id,
    synthetic: true,
    scenario_count: frozenScenarios.scenarios.length,
    coreguard: {
      matched: coreguardMatched,
      mismatched: results.length - coreguardMatched,
      match_rate_percent: Math.round((coreguardMatched / results.length) * 10000) / 100,
      false_allow_count: coreguardFalseAllows.length,
      false_hold_count: coreguardFalseHolds.length,
      false_allow_scenarios: coreguardFalseAllows.map((r) => r.scenario.id),
      false_hold_scenarios: coreguardFalseHolds.map((r) => r.scenario.id),
    },
    baseline: {
      matched: results.length - baselineMismatches.length,
      mismatched: baselineMismatches.length,
      false_allow_count: baselineFalseAllows.length,
      false_hold_count: baselineFalseHolds.length,
      false_allow_scenarios: baselineFalseAllows.map((r) => r.scenario.id),
      false_hold_scenarios: baselineFalseHolds.map((r) => r.scenario.id),
      code_comparison: "baseline reports its own checklist codes; baseline match uses decision plus safety bounds; CoreGuard match uses decision, code, status and named check results",
      cannot_detect: [
        "incomplete or malformed settlement evidence",
        "untrusted observer labels and omitted trusted registry",
        "state loss, anchor rollback, anchor corruption and anchor-unseen repair",
        "missing checkpoint, unpinned or revoked key, truncated or forked history",
        "shared actor or shared key across approval roles; expired or revoked approval; escalation outside original pair",
        "unsigned policy snapshot; media type mismatch; missing acceptance criteria or merchant key",
      ],
    },
    fail_closed: {
      description: "100% required on missing checkpoint, missing settlement fields, untrusted observers, state loss, and role reuse",
      required_scenarios: failClosed.map((r) => r.scenario.id),
      required_count: failClosed.length,
      held_closed_count: failClosedHeld.length,
      rate_percent: failClosed.length === 0 ? 0 : Math.round((failClosedHeld.length / failClosed.length) * 10000) / 100,
      all_closed: failClosed.length > 0 && failClosedHeld.length === failClosed.length,
    },
    timing_ms: {
      coreguard_total: Math.round(results.reduce((s, r) => s + r.coreguard.duration_ms, 0) * 1000) / 1000,
      coreguard_mean: Math.round((results.reduce((s, r) => s + r.coreguard.duration_ms, 0) / results.length) * 1000) / 1000,
      baseline_total: Math.round(results.reduce((s, r) => s + r.baseline.duration_ms, 0) * 1000) / 1000,
      baseline_mean: Math.round((results.reduce((s, r) => s + r.baseline.duration_ms, 0) / results.length) * 1000) / 1000,
      note: "Wall-clock timing is environment-dependent and is not compared for reproducibility.",
    },
    operating_burden: {
      added_steps: [
        "sign records with per-run synthetic keys",
        "supply complete settlement evidence profile",
        "provision trusted observer registry",
        "retain monotonic replay anchor outside shards",
        "pin verification key registry and require signed checkpoint",
        "use distinct actors and keys for OWNER and BACKUP",
      ],
      measured_coreguard_mean_decision_ms: Math.round((results.reduce((s, r) => s + r.coreguard.duration_ms, 0) / results.length) * 1000) / 1000,
      reconciliation: "offline package generation plus independent verify-package.mjs run",
      artifact_size_bytes_pending: true,
    },
    gates: {
      all_required_scenarios_match_expected: coreguardMatched === results.length,
      zero_coreguard_false_allow: coreguardFalseAllows.length === 0,
      fail_closed_full_rate: failClosed.length > 0 && failClosedHeld.length === failClosed.length,
      independent_reproduction: "NOT_RUN_BY_RUNNER — see VERIFICATION/verification-transcript.json",
      open_high_findings: openHighFindings.length,
      no_open_high_finding: openHighFindings.length === 0,
      go_condition_pre_verifier: coreguardMatched === results.length && coreguardFalseAllows.length === 0 && failClosedHeld.length === failClosed.length && openHighFindings.length === 0,
      production_status: "HOLD",
    },
    boundaries: {
      synthetic_only: true,
      live_funds: "NOT_USED",
      customer_data: "NOT_USED",
      production_systems: "NOT_USED",
      production_approval: "NOT_CLAIMED",
      certification: "NOT_CLAIMED",
      payment_safety: "NOT_CLAIMED",
      external_sending_or_publication: "NOT_PERFORMED",
      external_funding_partnership_investment: "NOT_CLAIMED",
      expected_verdict_authorship: frozenScenarios.status,
    },
    go: {
      condition: "all required scenarios match expected, zero false-allow, independent reproduction succeeds, no open high finding",
      independent_reproduction_by_verify_package: "PENDING_VERIFICATION",
      go_for_offline_reference_rerun: false,
      production_status: "HOLD",
      note: "Filled after independent verify-package.mjs succeeds; production stays HOLD.",
    },
  };

  const challengeDefs = [
    { name: "challenge-a", title: "Verification anchors and checkpoints", controls: ["CS-003", "CS-004"] },
    { name: "challenge-b", title: "Replay state loss and anchor integrity", controls: ["CS-002"] },
    { name: "challenge-c", title: "Settlement evidence, observers, role authority and retained controls", controls: ["CS-001", "CS-005", "CS-006", "CS-007", "CS-008", "CS-009"] },
  ];
  const challenges = {};
  for (const def of challengeDefs) {
    const subset = results.filter((r) => def.controls.includes(r.scenario.control));
    challenges[def.name] = {
      schema: "coreguard.execution-trust-comparative-pilot.challenge-result/1",
      challenge: def.name,
      title: def.title,
      scope_controls: def.controls,
      scenario_count: subset.length,
      coreguard_matched: subset.filter((r) => r.coreguardMismatch.length === 0).length,
      coreguard_false_allow_count: subset.filter((r) => r.coreguardFalseAllow).length,
      all_match: subset.every((r) => r.coreguardMismatch.length === 0),
      scenarios: subset.map((r) => ({
        scenario_id: r.scenario.id,
        control: r.scenario.control,
        expected: expectedSummary(r.scenario.expected),
        coreguard: observedSummary(r.coreguard),
        match: r.coreguardMismatch.length === 0,
        false_allow: r.coreguardFalseAllow,
      })),
    };
  }

  const assumptions = runAssumptions ? await runPilotAssumptionsCheck() : { ok: false, skipped: true, check: "NOT_RUN" };

  let referenceTap = "";
  let referenceTestsExit = null;
  if (runReferenceTests) {
    const testFiles = [
      "test/execution-trust/core.test.mjs",
      "test/integrations/hold-policy-authority.test.mjs",
      "test/integrations/x402-delivery-recovery.test.mjs",
    ];
    // Clear nested test-runner environment when this runner is invoked from a test.
    const testEnv = { ...process.env };
    for (const key of ["NODE_TEST_CONTEXT", "NODE_TEST_REPORTER", "NODE_TEST_REPORTER_DESTINATION"]) delete testEnv[key];
    const res = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...testFiles], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: testEnv });
    referenceTestsExit = res.status;
    referenceTap = `${res.stdout || ""}${res.stderr || ""}`;
  } else {
    referenceTap = "TAP version 13\n# reference tests skipped by caller\n# fail 0\n";
  }

  const manifestBase = { schema: "coreguard.execution-trust-comparative-pilot.run-manifest/1", run, frozen: { scenario_count: frozenScenarios.scenarios.length, scenarios_digest: frozenInputs["scenarios.json"], baseline_config_digest: frozenInputs["baseline-config.json"], coreguard_config_digest: frozenInputs["coreguard-config.json"] } };

  const readme = buildReadme({ frozenScenarios, run, metrics, challenges, assumptions, referenceTestsExit });
  const comparisonMatrixCsv = [
    ["scenario_id", "control", "workflow", "expected_decision", "expected_code", "baseline_decision", "baseline_code", "coreguard_decision", "coreguard_code", "coreguard_status", "coreguard_match", "class", "false_allow", "false_hold", "baseline_false_allow", "duration_baseline_ms", "duration_coreguard_ms"].join(","),
    ...rows.map((r) => [
      r.scenario_id, r.control, r.workflow, r.expected_decision, r.expected_code, r.baseline_decision, r.baseline_code,
      r.coreguard_decision, r.coreguard_code, r.coreguard_status, r.match, r.class, r.false_allow, r.false_hold,
      r.baseline_false_allow, r.duration_baseline_ms, r.duration_coreguard_ms,
    ].map(csvEscape).join(",")),
  ].join("\n") + "\n";

  const matrixJson = { schema: "coreguard.execution-trust-comparative-pilot.matrix/1", pilot_id: frozenScenarios.pilot_id, scenario_count: rows.length, rows };

  if (write) {
    writeJson(path.join(outDir, "RUNS", "run-manifest.json"), manifestBase);
    for (const [name, value] of Object.entries(challenges)) writeJson(path.join(outDir, "RUNS", `${name}-results.json`), value);
    writeJson(path.join(outDir, "RUNS", "assumptions-check.json"), assumptions);
    fs.writeFileSync(path.join(outDir, "RUNS", "reference-tests.tap"), referenceTap, "utf8");
    fs.writeFileSync(path.join(outDir, "COMPARISON", "matrix.csv"), comparisonMatrixCsv, "utf8");
    writeJson(path.join(outDir, "COMPARISON", "matrix.json"), matrixJson);
    writeJson(path.join(outDir, "COMPARISON", "metrics.json"), metrics);
    writeJson(path.join(outDir, "COMPARISON", "anomalies.json"), {
      schema: "coreguard.execution-trust-comparative-pilot.anomalies/1",
      pilot_id: frozenScenarios.pilot_id,
      allowed_dispositions: ["confirmed", "limitation", "not run"],
      anomalies,
      open_high_findings: openHighFindings,
      limitations: [
        { id: "LIM-001", description: "Expected verdicts are CoreGuard-authored synthetic reference inputs, not BeyondGlobal/0XCON's independently authored table.", owner: "BeyondGlobal/0XCON pilot owner", disposition: "not run" },
        { id: "LIM-002", description: "Baseline arm is a transparent synthetic stand-in, not BeyondGlobal's production control implementation.", owner: "BeyondGlobal baseline control owner", disposition: "not run" },
        { id: "LIM-003", description: "Live funds, chain finality, reorganization, trusted clocks, HSM/KMS custody, multi-host availability, Byzantine fault tolerance and human acknowledgement are out of scope.", owner: "Joint pilot owners", disposition: "limitation" },
        { id: "LIM-004", description: "No production approval, certification or payment-safety claim is made; production remains HOLD.", owner: "CoreGuard pilot maintainer", disposition: "limitation" },
      ],
    });
    fs.writeFileSync(path.join(outDir, "README.md"), readme, "utf8");

    // Independent offline verifier writes the transcript before the archive manifest.
    const verifyRun = spawnSync(process.execPath, [path.join(HERE, "verify-package.mjs"), outDir, "--write-transcript"], { cwd: REPO_ROOT, encoding: "utf8" });
    if (verifyRun.status !== 0) {
      throw new Error(`package verification failed:\n${verifyRun.stdout}\n${verifyRun.stderr}`);
    }
    // Archive manifest covers every package file except itself, including the transcript.
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else if (abs !== path.join(outDir, "SHA256SUMS.txt")) files.push(abs);
      }
    };
    walk(outDir);
    const sums = files.map((abs) => `${sha256File(abs)}  ${path.relative(outDir, abs).split(path.sep).join("/")}`).join("\n") + "\n";
    fs.writeFileSync(path.join(outDir, "SHA256SUMS.txt"), sums, "utf8");
    // Confirm the manifest with the verifier without rewriting the transcript.
    const manifestCheck = spawnSync(process.execPath, [path.join(HERE, "verify-package.mjs"), outDir], { cwd: REPO_ROOT, encoding: "utf8" });
    if (manifestCheck.status !== 0) {
      throw new Error(`manifest verification failed:\n${manifestCheck.stdout}\n${manifestCheck.stderr}`);
    }
    const packageBytes = files.reduce((sum, abs) => sum + fs.statSync(abs).size, 0) + fs.statSync(path.join(outDir, "SHA256SUMS.txt")).size;
    metrics.operating_burden.artifact_size_bytes = packageBytes;
    metrics.operating_burden.package_files = files.length + 1;
    metrics.go = {
      condition: "all required scenarios match expected, zero false-allow, independent reproduction succeeds, no open high finding",
      independent_reproduction_by_verify_package: "PASSED",
      go_for_offline_reference_rerun: metrics.gates.go_condition_pre_verifier && metrics.gates.no_open_high_finding,
      production_status: "HOLD",
      note: "Go applies only to an offline synthetic pilot on this pinned revision; it is not production approval or payment-safety certification.",
    };
    writeJson(path.join(outDir, "COMPARISON", "metrics.json"), metrics);
    // Refresh the archive manifest because metrics.json received final size/go fields.
    const filesAfter = [];
    const walk2 = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walk2(abs);
        else if (abs !== path.join(outDir, "SHA256SUMS.txt")) filesAfter.push(abs);
      }
    };
    walk2(outDir);
    fs.writeFileSync(path.join(outDir, "SHA256SUMS.txt"), filesAfter.map((abs) => `${sha256File(abs)}  ${path.relative(outDir, abs).split(path.sep).join("/")}`).join("\n") + "\n", "utf8");
    const finalManifestCheck = spawnSync(process.execPath, [path.join(HERE, "verify-package.mjs"), outDir], { cwd: REPO_ROOT, encoding: "utf8" });
    if (finalManifestCheck.status !== 0) {
      throw new Error(`final manifest verification failed:\n${finalManifestCheck.stdout}\n${finalManifestCheck.stderr}`);
    }
  }

  return { run, rows, results, metrics, anomalies, challenges, assumptions, referenceTap, readme, comparisonMatrixCsv, matrixJson };
}

function buildReadme({ frozenScenarios, run, metrics, challenges, assumptions, referenceTestsExit }) {
  return `# CORE-SHIELD-002 Pilot — Synthetic comparative pilot package

**Status:** SYNTHETIC, OFFLINE, TIME-BOXED REFERENCE PILOT. No live funds, customer data, or production systems were used.
**Production status:** HOLD. This package makes no claim of production approval, certification, payment safety, funding, partnership or investment.
**External sending/publication:** NOT PERFORMED. No package was sent to BeyondGlobal/0XCON or anyone else.

## Scope

Measure whether CoreGuard's evidence layer adds measurable assurance to a BeyondGlobal-style payment and release control set on the same synthetic history.

| Arm | What it runs |
| --- | --- |
| Baseline | Synthetic stand-in for BeyondGlobal-style controls: merchant assertion + current approval checklist (\`baseline-config.json\`). Not BeyondGlobal's real code or policy. |
| CoreGuard-augmented | Real reference modules in \`packages/execution-trust\`, \`packages/hold-lifecycle/policy-authority.mjs\`, and \`packages/x402/delivery-recovery.mjs\`, plus the standalone verifier. |

Frozen inputs are authored by CoreGuard as a **synthetic reference table**. A real joint pilot requires BeyondGlobal/0XCON to author and freeze its own expected verdicts before any run. Replacement procedure: \`docs/execution-trust/BEYONDGLOBAL-0XCON-REPLACEMENT-PROCEDURE.md\` (replace \`FROZEN-INPUTS/scenarios.json\` expected fields and \`baseline-config.json\`, flip authorship, re-freeze hashes, re-run, verify).

## Pinned revision and runtime

- Run commit: \`${run.commit}\`
- Run tree: \`${run.tree}\`
- Plan reference revision: \`${run.reference_revision}\` (tree \`${run.reference_tree}\`)
- Node version: \`${run.node_version}\`
- Frozen input SHA-256:
  - \`scenarios.json\`: \`${run.frozen_inputs["scenarios.json"]}\`
  - \`baseline-config.json\`: \`${run.frozen_inputs["baseline-config.json"]}\`
  - \`coreguard-config.json\`: \`${run.frozen_inputs["coreguard-config.json"]}\`
- Control file digests are recorded in \`RUNS/run-manifest.json\` and in every run transcript.

## Workflows

${frozenScenarios.workflows.map((w) => `- ${w}`).join("\n")}

## Results summary

- Scenarios: **${metrics.scenario_count}** (frozen before execution)
- CoreGuard matched expected: **${metrics.coreguard.matched}/${metrics.scenario_count}**; false-allow: **${metrics.coreguard.false_allow_count}**; false-hold: **${metrics.coreguard.false_hold_count}**
- Baseline matched expected decision: **${metrics.baseline.matched}/${metrics.scenario_count}**; false-allow: **${metrics.baseline.false_allow_count}**; false-hold: **${metrics.baseline.false_hold_count}** (baseline uses its own checklist codes)
- Fail-closed required scenarios: **${metrics.fail_closed.held_closed_count}/${metrics.fail_closed.required_count}** (**${metrics.fail_closed.rate_percent}%**)
- Timing (environment-dependent, not compared for reproducibility): CoreGuard mean **${metrics.timing_ms.coreguard_mean} ms**, baseline mean **${metrics.timing_ms.baseline_mean} ms**
- Pilot assumptions check: **${assumptions.ok ? "PASS" : "FAIL"}**
- Reference tests TAP exit status: **${referenceTestsExit}**

Challenges:

${Object.values(challenges).map((c) => `- ${c.challenge}: ${c.title} — ${c.coreguard_matched}/${c.scenario_count} match, false-allow ${c.coreguard_false_allow_count}`).join("\n")}

## Package layout

- \`FROZEN-INPUTS/\` — frozen scenarios, baseline config, CoreGuard config
- \`RUNS/baseline/\`, \`RUNS/coreguard/\` — per-scenario transcripts (JSON)
- \`RUNS/challenge-a-results.json\`, \`challenge-b-results.json\`, \`challenge-c-results.json\`
- \`RUNS/assumptions-check.json\`, \`RUNS/reference-tests.tap\`, \`RUNS/run-manifest.json\`
- \`COMPARISON/matrix.csv\` (plus \`matrix.json\`), \`metrics.json\`, \`anomalies.json\`
- \`VERIFICATION/verify-package.mjs\`, \`verification-transcript.json\`
- \`SHA256SUMS.txt\` — archive manifest (covers every file except itself)

## Re-run and independent verification

Run offline from the repository root on the pinned commit:

\`\`\`text
node examples/execution-trust-comparative-pilot/run-pilot.mjs
node examples/execution-trust-comparative-pilot/verify-package.mjs CORE-SHIELD-002-Pilot --write-transcript
sha256sum -c CORE-SHIELD-002-Pilot/SHA256SUMS.txt
\`\`\`

On Windows, use \`certutil -hashfile <file> SHA256\` or any SHA-256 tool to check \`SHA256SUMS.txt\`.
The package verifier uses Node built-ins only, makes no network call, and fails if frozen hashes, scenario semantics, metrics, anomalies, boundaries or archive checksums disagree.

## Rules satisfied

- Every run records the pinned commit, tree, Node version, and frozen input digests.
- Expected verdicts are frozen in \`FROZEN-INPUTS/\` before execution.
- Comparison uses semantic statuses and codes; never signature bytes. Keys are synthetic per run and never stored.
- Each anomaly has an owner and a disposition (\`confirmed\`, \`limitation\`, \`not run\`).
- No production approval, certification or payment-safety claim is made.

## Metrics, gaps and go/no-go

The baseline accepts incomplete settlement evidence, untrusted observer labels, state loss or anchor damage, missing checkpoints, unpinned/revoked keys, shared role actors/keys, expired/revoked approvals, and unsigned policy snapshots because it only observes a merchant assertion and an approval checklist. The baseline arm also cannot detect anchor corruption or anchor-unseen repair. CoreGuard catches each of these by failing closed with a named code. The costs are listed in \`COMPARISON/metrics.json\` under \`operating_burden\` (added steps, decision time, artifact size, reconciliation).

Go condition: all required scenarios match expected, zero false-allow, independent reproduction succeeds, no open high finding. Current synthetic result: **${metrics.gates.go_condition_pre_verifier && metrics.gates.no_open_high_finding ? "GO for an offline synthetic pilot rerun only" : "NO-GO for integration"}**; production remains **HOLD**. A real integration decision requires BeyondGlobal/0XCON to author its own expected verdicts, run its real baseline arm, and independently reproduce the package.

## Out of scope

Chain finality and reorganization, trusted clocks, HSM/KMS custody, multi-host availability, Byzantine fault tolerance, human acknowledgement, live funds, and certification.
`;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("run-pilot.mjs")) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const outDir = outIndex >= 0 ? path.resolve(args[outIndex + 1]) : DEFAULT_OUT;
  runPilot({ outDir, write: true })
    .then(({ metrics }) => {
      console.log(JSON.stringify({ ok: metrics.gates.go_condition_pre_verifier && metrics.gates.no_open_high_finding, scenario_count: metrics.scenario_count, coreguard: metrics.coreguard, baseline: metrics.baseline, fail_closed: metrics.fail_closed, outDir }, null, 2));
      process.exitCode = metrics.gates.go_condition_pre_verifier && metrics.gates.no_open_high_finding ? 0 : 1;
    })
    .catch((error) => { console.error(error); process.exitCode = 1; });
}
