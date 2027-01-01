#!/usr/bin/env node
/**
 * aer1-milestone3-repro.mjs — build and check the AER-1 Native Record Bridge
 * (Milestone 3) reproduction bundle.
 *
 *   node scripts/aer1-milestone3-repro.mjs --write   write bundle + report
 *   node scripts/aer1-milestone3-repro.mjs --check   rebuild in a temp dir,
 *                                                    compare every byte, run the
 *                                                    cold verifier with node alone
 *
 * The bundle runs with Node built-ins only: no CoreGuard account, service,
 * network or repository import. Synthetic inputs and test keys only.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildMilestone3Fixture,
  inspectNativeBytes,
  writeFixtureBundle,
} from "../examples/aer1-milestone3/m3.mjs";
import { digest } from "../examples/aer1-milestone3/standalone-verify.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const OUT_DIR = join(REPO, "interop", "aer1-native-record-bridge");
const BUNDLE_DIR = join(OUT_DIR, "bundle");
const REPORT_JSON = join(OUT_DIR, "report.json");
const REPORT_MD = join(OUT_DIR, "report.md");
const REPLAY_DIR = join(OUT_DIR, "replay");
const REPLAY_CONSUMED = join(REPLAY_DIR, "consumed-decisions.json");
const REPLAY_REPORT_JSON = join(OUT_DIR, "replay-report.json");
const REPLAY_REPORT_MD = join(OUT_DIR, "replay-report.md");

const mode = process.argv.includes("--write") ? "--write" : process.argv.includes("--check") ? "--check" : null;
if (!mode) {
  console.error("usage: node scripts/aer1-milestone3-repro.mjs --write|--check");
  process.exit(2);
}

function listTree(dir, base = dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) listTree(p, base, out);
    else out.push(relative(base, p).split("\\").join("/"));
  }
  return out;
}

function runColdVerifier(bundleDir, expectations, extraArgs = []) {
  const args = [
    join(bundleDir, "verify.mjs"),
    join(bundleDir, "pack"),
    "--trust-anchor", join(bundleDir, "anchor", "trust-anchor.json"),
    "--trust-anchor-pin", expectations.trust_anchor_pin,
    "--expected-manifest-sha256", expectations.manifest_pin,
    "--now", expectations.evaluation_time,
    ...extraArgs,
  ];
  const run = spawnSync(process.execPath, args, { cwd: bundleDir, encoding: "utf8", timeout: 60_000 });
  const stdout = run.stdout || "";
  const pass = (stdout.match(/^\[PASS\]/gm) || []).length;
  const fail = (stdout.match(/^\[FAIL\]/gm) || []).length;
  const outcomeLine = stdout.split("\n").find((line) => line.startsWith("OUTCOME: ")) || "";
  const outcome = outcomeLine.replace(/^OUTCOME:\s*/, "");
  const axesLine = stdout.split("\n").find((line) => line.startsWith("AXES: ")) || "";
  const trustedLine = stdout.split("\n").find((line) => line.startsWith("TRUSTED TIME: ")) || "";
  const replayLine = stdout.split("\n").find((line) => line.startsWith("REPLAY: ")) || "";
  return { status: run.status, stdout, stderr: run.stderr || "", pass, fail, outcome, axesLine, trustedLine, replayLine, args };
}

function buildReport(fixture, run) {
  const inspected = inspectNativeBytes(fixture.native.bytes);
  const decision = inspected.record.decision;
  return {
    schema: "coreguard.aer1-native-record-bridge.report/1",
    generated_from: "deterministic synthetic fixture (no wall clock, no network)",
    fixture: "SYNTHETIC — inputs and keys are test fixtures; decision computed by the real CG-DECIDE/1 code path",
    evaluation_time: fixture.expectations.evaluation_time,
    native_decision: {
      id: inspected.record.id,
      nonce: inspected.record.nonce,
      bytes: inspected.bytes,
      sha256: inspected.hash,
      canonical: inspected.canonical,
      provenance_module: inspected.record.provenance.module,
      provenance_function: inspected.record.provenance.function,
      decision_version: decision.decisionVersion,
      outcome: decision.outcome,
      policy: decision.policy,
      decision: decision.decision,
    },
    signature: {
      schema: fixture.signature.schema,
      alg: fixture.signature.alg,
      key_id: fixture.signature.key_id,
      signed_bytes_sha256: fixture.signature.signed_bytes_sha256,
      verified_by_cold_verifier: run.status === 0 && run.fail === 0,
    },
    pins: {
      trust_anchor_pin: fixture.expectations.trust_anchor_pin,
      manifest_pin: fixture.expectations.manifest_pin,
    },
    cold_verify: {
      verifier: "verify.mjs (self-contained, Node built-ins only)",
      command: "node verify.mjs pack --trust-anchor anchor/trust-anchor.json --trust-anchor-pin <pin> --expected-manifest-sha256 <pin> --now <time>",
      exit_code: run.status,
      outcome: run.outcome,
      expected_outcome: fixture.expectations.expected_outcome,
      checks_passed: run.pass,
      checks_failed: run.fail,
      axes: run.axesLine.replace(/^AXES:\s*/, ""),
      trusted_time: run.trustedLine.replace(/^TRUSTED TIME:\s*/, ""),
      replay: run.replayLine.replace(/^REPLAY:\s*/, ""),
    },
    matches_expected: run.status === 0 && run.outcome === fixture.expectations.expected_outcome && run.fail === 0,
    completion_status: {
      synthetic_reference_bundle: "PASS — package bytes, signatures, chain binding and cold verifier checks",
      genuine_native_runtime_capture: "OPEN — needs a real CoreGuard runtime decision with real inputs; synthetic inputs and test keys are not presented as genuine",
      recorded_replay_refusal_run: "PASS — separate replay-report.json uses a verifier-owned consumed set and exits 2",
      independent_external_reproduction: "PENDING — Brennan or another reviewer has not run and reported this package yet",
      ci_evidence: "docs/AER1-MILESTONE3-CI-EVIDENCE.md lists verified GitHub run URLs; no claim is made for commits with no visible run",
    },
    boundaries: [
      "Synthetic inputs and test keys only; no customer data and no payment.",
      "The native decision object is computed by packages/agent-commerce/decision.mjs (CG-DECIDE/1), then serialized once; exact bytes are hashed and pinned.",
      "Signature attribution proves possession of the issuer key pinned in the external trust anchor, not who operated it.",
      "Tool-call binding covers the full canonical arguments object, not only the tool name.",
      "Trusted time is UNVERIFIED without an independent signed witness; plain timestamps are consistency checks only.",
      "Replay enforcement is an atomic local filesystem claim or verifier-owned consumed set; not distributed consensus.",
      "A passing run proves bytes, key possession and one covered chain; it does not prove the work was correct or the policy was fair.",
      "Verification covers these records only; it does not prove or prevent effects in external execution systems.",
    ],
  };
}

function serializeReportJson(report) {
  return JSON.stringify(report, null, 2) + "\n";
}

function buildReplayReport(fixture, run, consumedBytes) {
  const outcome = run.outcome;
  const replayLine = run.replayLine;
  const axes = run.axesLine.replace(/^AXES:\s*/, "");
  const trusted = run.trustedLine.replace(/^TRUSTED TIME:\s*/, "");
  const replay = replayLine.replace(/^REPLAY:\s*/, "");
  const rejected = run.status === 2 && outcome.startsWith("REJECTED:");
  return {
    schema: "coreguard.aer1-native-record-bridge.replay-report/1",
    purpose: "Separate recorded cold verification run that supplies a verifier-owned consumed-decision set. It is not the no-replay cold report.json run.",
    consumed_set_file: "replay/consumed-decisions.json",
    consumed_set_sha256: digest(consumedBytes),
    command: "node verify.mjs pack --trust-anchor anchor/trust-anchor.json --trust-anchor-pin <pin> --expected-manifest-sha256 <pin> --now <time> --seen-decisions replay/consumed-decisions.json",
    exit_code: run.status,
    outcome,
    replay_state: replay,
    axes,
    trusted_time: trusted,
    failed_check_codes: replay.startsWith("CONSUMED") ? ["REPLAY"] : [],
    exact_output_lines: run.stdout.split("\n").filter((line) => line.startsWith("[FAIL] ") || line.startsWith("AXES: ") || line.startsWith("TRUSTED TIME: ") || line.startsWith("REPLAY: ") || line.startsWith("OUTCOME: ")),
    matches_expected: rejected && replay.startsWith("CONSUMED"),
  };
}

function serializeReplayJson(report) {
  return JSON.stringify(report, null, 2) + "\n";
}

function serializeReplayMd(report) {
  const lines = [];
  lines.push("# AER-1 Native Record Bridge — recorded replay refusal run");
  lines.push("");
  lines.push("- Result: **" + (report.matches_expected ? "PASS (replay rejected)" : "FAIL") + "**");
  lines.push("- Purpose: " + report.purpose);
  lines.push("- Consumed set file: `" + report.consumed_set_file + "` (SHA-256 `" + report.consumed_set_sha256 + "`)");
  lines.push("- Exit code: " + report.exit_code);
  lines.push("- Outcome: `" + report.outcome + "`");
  lines.push("- Replay: `" + report.replay_state + "`");
  lines.push("- Axes: " + report.axes);
  lines.push("- Trusted time: " + report.trusted_time);
  lines.push("");
  lines.push("## Exact key output lines");
  lines.push("");
  for (const line of report.exact_output_lines) lines.push("    " + line);
  return lines.join("\n") + "\n";
}

function serializeReportMd(report) {
  const lines = [];
  lines.push("# AER-1 Native Record Bridge — independent reproduction run report");
  lines.push("");
  lines.push("- Result: **" + (report.matches_expected ? "PASS" : "FAIL") + "**");
  lines.push("- Fixture: " + report.fixture);
  lines.push("- Evaluation time: `" + report.evaluation_time + "` (supplied by the verifier, not a trusted clock)");
  lines.push("");
  lines.push("## Native decision");
  lines.push("");
  lines.push("- Decision id: `" + report.native_decision.id + "`");
  lines.push("- Nonce: `" + report.native_decision.nonce + "`");
  lines.push("- Exact bytes: " + report.native_decision.bytes + " bytes, SHA-256 `" + report.native_decision.sha256 + "`");
  lines.push("- Canonical bytes: " + report.native_decision.canonical);
  lines.push("- Produced by: `" + report.native_decision.provenance_module + "` · `" + report.native_decision.provenance_function + "` · " + report.native_decision.decision_version);
  lines.push("- Decision: **" + report.native_decision.decision + "** (outcome " + report.native_decision.outcome + ", policy " + report.native_decision.policy + ")");
  lines.push("");
  lines.push("## Signature attribution");
  lines.push("");
  lines.push("- Algorithm: " + report.signature.alg + " over the exact decision bytes");
  lines.push("- Pinned key id: `" + report.signature.key_id + "` (anchor is outside the pack)");
  lines.push("- Verified by cold verifier: " + report.signature.verified_by_cold_verifier);
  lines.push("");
  lines.push("## Cold verification");
  lines.push("");
  lines.push("- Verifier: " + report.cold_verify.verifier);
  lines.push("- Exit code: " + report.cold_verify.exit_code);
  lines.push("- Outcome: `" + report.cold_verify.outcome + "`");
  lines.push("- Checks: " + report.cold_verify.checks_passed + " passed, " + report.cold_verify.checks_failed + " failed");
  lines.push("- Axes: " + report.cold_verify.axes);
  lines.push("- Trusted time: " + report.cold_verify.trusted_time);
  lines.push("- Replay: " + report.cold_verify.replay);
  lines.push("");
  lines.push("## Pins");
  lines.push("");
  lines.push("- Trust anchor pin: `" + report.pins.trust_anchor_pin + "`");
  lines.push("- Manifest pin: `" + report.pins.manifest_pin + "`");
  lines.push("");
  lines.push("## Completion status (honest)");
  lines.push("");
  lines.push("- Synthetic reference bundle: " + report.completion_status.synthetic_reference_bundle);
  lines.push("- Genuine native runtime capture: " + report.completion_status.genuine_native_runtime_capture);
  lines.push("- Recorded replay refusal run: " + report.completion_status.recorded_replay_refusal_run);
  lines.push("- Independent external reproduction: " + report.completion_status.independent_external_reproduction);
  lines.push("- CI evidence: " + report.completion_status.ci_evidence);
  lines.push("");
  lines.push("## Boundaries / non-claims");
  lines.push("");
  for (const boundary of report.boundaries) lines.push("- " + boundary);
  return lines.join("\n") + "\n";
}

const fixture = buildMilestone3Fixture();
let temp = null;
let replayTempFile = null;
let targetBundle = BUNDLE_DIR;
try {
  if (mode === "--check") {
    temp = mkdtempSync(join(tmpdir(), "cg-aer1-m3-"));
    targetBundle = temp;
    writeFixtureBundle(targetBundle, fixture);
    const consumedDir = mkdtempSync(join(tmpdir(), "cg-aer1-m3-consumed-"));
    replayTempFile = join(consumedDir, "consumed-decisions.json");
  } else {
    writeFixtureBundle(targetBundle, fixture);
  }

  const run = runColdVerifier(targetBundle, fixture.expectations);
  const report = buildReport(fixture, run);
  const reportJson = serializeReportJson(report);
  const reportMd = serializeReportMd(report);
  const consumed = { schema: "coreguard.aer1-native-record-bridge.consumed-set/1", consumed: [{ decision_id: fixture.native.record.id, nonce: fixture.native.record.nonce }] };
  const consumedBytes = Buffer.from(JSON.stringify(consumed, null, 2) + "\n", "utf8");
  const consumedPath = mode === "--write" ? REPLAY_CONSUMED : replayTempFile;
  if (mode === "--write") {
    mkdirSync(REPLAY_DIR, { recursive: true });
    writeFileSync(consumedPath, consumedBytes);
  } else {
    writeFileSync(consumedPath, consumedBytes);
  }
  const replayRun = runColdVerifier(targetBundle, fixture.expectations, ["--seen-decisions", consumedPath]);
  const replayReport = buildReplayReport(fixture, replayRun, consumedBytes);
  const replayJson = serializeReplayJson(replayReport);
  const replayMd = serializeReplayMd(replayReport);

  if (!report.matches_expected || !replayReport.matches_expected) {
    console.error("cold verification did not match the expected outcome");
    console.error(run.stdout);
    console.error(run.stderr);
    process.exitCode = 1;
  } else if (mode === "--write") {
    writeFileSync(REPORT_JSON, reportJson);
    writeFileSync(REPORT_MD, reportMd);
    writeFileSync(REPLAY_REPORT_JSON, replayJson);
    writeFileSync(REPLAY_REPORT_MD, replayMd);
    console.log(JSON.stringify({
      ok: true,
      bundle: relative(REPO, BUNDLE_DIR).split("\\").join("/"),
      files: listTree(BUNDLE_DIR).length,
      outcome: run.outcome,
      checks: `${run.pass} passed, ${run.fail} failed`,
      replay_outcome: replayRun.outcome,
      replay_exit_code: replayRun.status,
      native_sha256: report.native_decision.sha256,
      manifest_pin: report.pins.manifest_pin,
      anchor_pin: report.pins.trust_anchor_pin,
    }, null, 2));
  } else {
    const problems = [];
    const committedFiles = listTree(BUNDLE_DIR);
    const freshFiles = listTree(targetBundle);
    if (JSON.stringify(committedFiles) !== JSON.stringify(freshFiles)) {
      problems.push(`bundle file set differs: committed ${JSON.stringify(committedFiles)}, fresh ${JSON.stringify(freshFiles)}`);
    }
    for (const rel of committedFiles) {
      const a = readFileSync(join(BUNDLE_DIR, rel));
      const b = readFileSync(join(targetBundle, rel));
      if (!a.equals(b)) problems.push(`bundle file differs: ${rel}`);
    }
    for (const [label, path, text] of [["report.json", REPORT_JSON, reportJson], ["report.md", REPORT_MD, reportMd], ["replay-report.json", REPLAY_REPORT_JSON, replayJson], ["replay-report.md", REPLAY_REPORT_MD, replayMd]]) {
      let committed = "";
      try { committed = readFileSync(path, "utf8"); } catch { problems.push(`${label} is missing`); continue; }
      if (committed !== text) problems.push(`${label} differs from a fresh build`);
    }
    let committedConsumed = null;
    try { committedConsumed = readFileSync(REPLAY_CONSUMED); } catch { problems.push("replay/consumed-decisions.json is missing"); }
    if (committedConsumed && !committedConsumed.equals(consumedBytes)) problems.push("replay/consumed-decisions.json differs from a fresh build");
    console.log(JSON.stringify({
      ok: problems.length === 0,
      mode: "check",
      verified_outcome: run.outcome,
      replay_outcome: replayRun.outcome,
      replay_exit_code: replayRun.status,
      checks: `${run.pass} passed, ${run.fail} failed`,
      committed_files: committedFiles.length,
      problems,
    }, null, 2));
    if (problems.length > 0 || !report.matches_expected) process.exitCode = 1;
  }
} finally {
  if (temp) rmSync(temp, { recursive: true, force: true });
  if (replayTempFile) rmSync(dirname(replayTempFile), { recursive: true, force: true });
}
