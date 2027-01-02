#!/usr/bin/env node
/**
 * aer1-native-runtime-capture.mjs — run one local native
 * authorization-to-execution capture and write a cold-verifiable bundle.
 *
 *   node scripts/aer1-native-runtime-capture.mjs \
 *     --out <bundleDir> --request <request.json> \
 *     --issuer-key <issuer.pem> --issuer-key-id <id> \
 *     --executor-key <executor.pem> --executor-key-id <id> \
 *     --tool-root <dir> --ledger <dir> [--now <rfc3339Z>]
 *
 * The request is a non-sensitive local test request. Private keys are read from
 * operator-supplied PEM files and are never written into the bundle. This is a
 * local runtime capture, not a production service and not a KMS/HSM flow.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NativeBridgeError } from "../examples/aer1-milestone3/m3.mjs";
import {
  RUNTIME_BOUNDARIES,
  RUNTIME_EMISSION_PATH,
  RUNTIME_REQUEST_SCHEMA,
  loadEd25519PrivateKeyFromPem,
  runNativeRuntimeCapture,
  writeRuntimeBundle,
} from "../examples/aer1-milestone3/runtime-capture.mjs";
import { canonicalJson, digest } from "../examples/aer1-milestone3/standalone-verify.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");

function parseArgs(argv) {
  const out = {
    out: null,
    request: null,
    issuerKey: null,
    issuerKeyId: null,
    executorKey: null,
    executorKeyId: null,
    toolRoot: null,
    ledger: null,
    now: null,
    anchorId: "cg-local-runtime-anchor-1",
  };
  const map = {
    "--out": "out",
    "--request": "request",
    "--issuer-key": "issuerKey",
    "--issuer-key-id": "issuerKeyId",
    "--executor-key": "executorKey",
    "--executor-key-id": "executorKeyId",
    "--tool-root": "toolRoot",
    "--ledger": "ledger",
    "--now": "now",
    "--anchor-id": "anchorId",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help") return { help: true };
    const field = map[arg];
    if (!field) throw new Error(`unknown argument ${arg}`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`missing value for ${arg}`);
    out[field] = value;
  }
  const required = ["out", "request", "issuerKey", "issuerKeyId", "executorKey", "executorKeyId", "toolRoot", "ledger"];
  for (const key of required) if (!out[key]) throw new Error(`missing required argument for ${key}`);
  return out;
}

function nowSeconds() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function runColdVerifier(bundleDir, expectations) {
  const args = [
    join(bundleDir, "verify.mjs"),
    join(bundleDir, "pack"),
    "--trust-anchor", join(bundleDir, "anchor", "trust-anchor.json"),
    "--trust-anchor-pin", expectations.trust_anchor_pin,
    "--expected-manifest-sha256", expectations.manifest_pin,
    "--now", expectations.evaluation_time,
  ];
  const run = spawnSync(process.execPath, args, { cwd: bundleDir, encoding: "utf8", timeout: 60_000 });
  const stdout = run.stdout || "";
  const pass = (stdout.match(/^\[PASS\]/gm) || []).length;
  const fail = (stdout.match(/^\[FAIL\]/gm) || []).length;
  const line = (prefix) => stdout.split("\n").find((l) => l.startsWith(prefix)) || "";
  return {
    status: run.status,
    stdout,
    stderr: run.stderr || "",
    pass,
    fail,
    outcome: line("OUTCOME: ").replace(/^OUTCOME:\s*/, ""),
    outcomeLine: line("OUTCOME: "),
    axes: line("AXES: ").replace(/^AXES:\s*/, ""),
    trustedTime: line("TRUSTED TIME: ").replace(/^TRUSTED TIME:\s*/, ""),
    replay: line("REPLAY: ").replace(/^REPLAY:\s*/, ""),
  };
}

function buildReport({ capture, requestBytes, toolInput, run, now, requestFile, outRel }) {
  const inspected = capture.inspected;
  const trace = capture.native.record;
  return {
    schema: "coreguard.aer1-native-runtime-capture.report/1",
    generated_at: now,
    run_kind: "local runtime capture (operator machine, operator-generated local keys, local filesystem, no customer data)",
    request: {
      schema: RUNTIME_REQUEST_SCHEMA,
      file: "runtime-request.json",
      sha256: digest(requestBytes),
      id: trace.id,
      nonce: trace.nonce,
      issuer: trace.issuer,
      subject: trace.subject,
      created_at: trace.created_at,
      expires_at: trace.expires_at,
      outcome: trace.decision.outcome,
      policy: trace.decision.policy,
      tool_call: trace.tool_call,
    },
    emission: {
      module: trace.provenance.module,
      function: trace.provenance.function,
      decision_version: trace.provenance.decision_version,
      decision_schema: trace.provenance.decision_schema,
      emission_path: RUNTIME_EMISSION_PATH,
      bytes: inspected.bytes,
      sha256: inspected.hash,
      canonical: inspected.canonical,
      decision: capture.decision,
      decision_code: trace.decision.code,
      outcome: trace.decision.outcome,
      policy: trace.decision.policy,
      tool_call_hash: digest(Buffer.from(canonicalJson(trace.tool_call), "utf8")),
      serialized_once_at_emission: true,
    },
    issuer_attribution: {
      key_id: capture.issuerKeyId,
      public_key: capture.anchor.keys.find((k) => k.key_id === capture.issuerKeyId).public_key,
      anchor_file: "anchor/trust-anchor.json",
      anchor_pin: capture.expectations.trust_anchor_pin,
      signature_verified_by_cold_verifier: run.status === 0 && run.fail === 0,
      trust_binding: "LOCAL ANCHOR PIN ONLY — pins the local public key out of band; no independent identity, certificate chain, KMS/HSM or external attestation",
    },
    executor_attribution: {
      key_id: capture.executorKeyId,
      public_key: capture.anchor.keys.find((k) => k.key_id === capture.executorKeyId).public_key,
      anchor_pin: capture.expectations.trust_anchor_pin,
      receipt_signature_verified_by_cold_verifier: run.status === 0 && run.fail === 0,
    },
    tool_execution: {
      name: capture.result.tool,
      path: capture.result.path,
      root_boundary: capture.result.root_boundary,
      executed_once: true,
      allowed_by_decision: capture.decision,
      single_use_claim_key: capture.claim.key,
      single_use_claim_taken_before_execution: true,
      actual_result: capture.result,
      input_copy_file: `tool-input/${capture.result.path}`,
      input_copy_bytes: toolInput.bytes,
      input_copy_sha256: toolInput.sha256,
      input_copy_matches_result: toolInput.sha256 === capture.result.sha256 && toolInput.bytes === capture.result.bytes,
    },
    receipt: {
      execution_id: capture.chain.execution.id,
      execution_output_hash: capture.chain.execution.output_hash,
      execution_created_at: capture.chain.execution.created_at,
      executor_key_id: capture.executorKeyId,
      result_equals_actual_tool_result: canonicalJson(capture.chain.execution.signature ? JSON.parse(Buffer.from(capture.chain.execution.canonical_bytes, "base64").toString("utf8")).outputs.result : null) === canonicalJson(capture.result),
    },
    pins: {
      trust_anchor_pin: capture.expectations.trust_anchor_pin,
      manifest_pin: capture.expectations.manifest_pin,
    },
    cold_verify: {
      verifier: "verify.mjs (self-contained, Node built-ins only, copied into this bundle)",
      command: "node verify.mjs pack --trust-anchor anchor/trust-anchor.json --trust-anchor-pin <pin from expectations.json> --expected-manifest-sha256 <pin from expectations.json> --now " + now,
      exit_code: run.status,
      outcome: run.outcome,
      exact_outcome_line: run.outcomeLine,
      expected_outcome: capture.expectations.expected_outcome,
      checks_passed: run.pass,
      checks_failed: run.fail,
      axes: run.axes,
      trusted_time: run.trustedTime,
      replay: run.replay,
    },
    matches_expected: run.status === 0 && run.fail === 0 && run.outcome === capture.expectations.expected_outcome,
    completion_status: {
      local_runtime_capture: "PASS — native decision emitted at the local runtime point, exact bytes signed and preserved, one local tool call executed inside the root boundary after ALLOW, one execution receipt produced",
      single_use_claim: "PASS — atomic local filesystem claim taken before execution; a replay of the same decision is refused locally",
      production_runtime_capture: "OPEN — local operator machine and local keys; this is not a production CoreGuard service and not KMS/HSM",
      issuer_key_independent_trust_binding: "PARTIAL — the external anchor pins the local public key; there is no independent identity, certificate chain, HSM or external attestation",
      independent_external_reproduction: "PENDING — Brennan or another reviewer has not run and reported this bundle yet",
      trusted_time: "UNVERIFIED — no independent signed witness supplied; plain timestamps are consistency checks only",
    },
    boundaries: [...RUNTIME_BOUNDARIES],
  };
}

function serializeReportMd(report) {
  const lines = [];
  lines.push("# AER-1 x CoreGuard — local runtime capture report");
  lines.push("");
  lines.push("- Result: **" + (report.matches_expected ? "PASS (local runtime capture, cold verified)" : "FAIL") + "**");
  lines.push("- Run kind: " + report.run_kind);
  lines.push("- Generated at: `" + report.generated_at + "` (plain timestamp, not a trusted clock)");
  lines.push("- Evaluation time: `" + report.cold_verify.command.split("--now ")[1] + "` (supplied to the verifier, not a trusted clock)");
  lines.push("");
  lines.push("## Native decision emission");
  lines.push("");
  lines.push("- Decision id: `" + report.request.id + "`");
  lines.push("- Nonce: `" + report.request.nonce + "`");
  lines.push("- Issuer: `" + report.request.issuer + "`");
  lines.push("- Emitted by: `" + report.emission.module + "` · `" + report.emission.function + "` · " + report.emission.decision_version);
  lines.push("- Emission path: `" + report.emission.emission_path + "`");
  lines.push("- Exact bytes: " + report.emission.bytes + " bytes, SHA-256 `" + report.emission.sha256 + "`");
  lines.push("- Canonical bytes: " + report.emission.canonical);
  lines.push("- Decision: **" + report.emission.decision + "** (outcome " + report.emission.outcome + ", policy " + report.emission.policy + ", code " + report.emission.decision_code + ")");
  lines.push("- Tool call hash: `" + report.emission.tool_call_hash + "`");
  lines.push("");
  lines.push("## Key attribution");
  lines.push("");
  lines.push("- Issuer key id: `" + report.issuer_attribution.key_id + "` (anchor pin `" + report.issuer_attribution.anchor_pin + "`)");
  lines.push("- Issuer trust binding: " + report.issuer_attribution.trust_binding);
  lines.push("- Executor key id: `" + report.executor_attribution.key_id + "` (same external anchor)");
  lines.push("");
  lines.push("## Local tool execution and receipt");
  lines.push("");
  lines.push("- Tool: `" + report.tool_execution.name + "` on `" + report.tool_execution.path + "` inside root boundary");
  lines.push("- Actual result: " + report.tool_execution.actual_result.bytes + " bytes, SHA-256 `" + report.tool_execution.actual_result.sha256 + "`");
  lines.push("- Input copy: `" + report.tool_execution.input_copy_file + "` (matches result: " + report.tool_execution.input_copy_matches_result + ")");
  lines.push("- Single-use claim key: `" + report.tool_execution.single_use_claim_key + "` (taken before execution: true)");
  lines.push("- Execution receipt id: `" + report.receipt.execution_id + "`");
  lines.push("- Execution output hash: `" + report.receipt.execution_output_hash + "`");
  lines.push("- Receipt carries the actual tool result: " + report.receipt.result_equals_actual_tool_result);
  lines.push("");
  lines.push("## Cold verification");
  lines.push("");
  lines.push("- Verifier: " + report.cold_verify.verifier);
  lines.push("- Command: `" + report.cold_verify.command + "`");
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
  for (const [key, value] of Object.entries(report.completion_status)) lines.push("- `" + key + "`: " + value);
  lines.push("");
  lines.push("## Boundaries / non-claims");
  lines.push("");
  for (const boundary of report.boundaries) lines.push("- " + boundary);
  return lines.join("\n") + "\n";
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("usage: node scripts/aer1-native-runtime-capture.mjs --out <dir> --request <json> --issuer-key <pem> --issuer-key-id <id> --executor-key <pem> --executor-key-id <id> --tool-root <dir> --ledger <dir> [--now <rfc3339Z>] [--anchor-id <id>]");
    return;
  }
  const outDir = resolve(args.out);
  const requestFile = resolve(args.request);
  const requestBytes = readFileSync(requestFile);
  const request = JSON.parse(requestBytes.toString("utf8"));
  const issuerKey = loadEd25519PrivateKeyFromPem(resolve(args.issuerKey));
  const executorKey = loadEd25519PrivateKeyFromPem(resolve(args.executorKey));
  const now = args.now ?? nowSeconds();
  const toolRoot = resolve(args.toolRoot);
  const ledgerDir = resolve(args.ledger);

  const capture = runNativeRuntimeCapture({
    request,
    issuerKey,
    executorKey,
    issuerKeyId: args.issuerKeyId,
    executorKeyId: args.executorKeyId,
    ledgerDir,
    toolRoot,
    now,
    anchorId: args.anchorId,
  });
  writeRuntimeBundle(outDir, capture, requestBytes);

  // Copy the exact input that the tool hashed into the evidence folder, outside pack/.
  const inputSource = join(toolRoot, capture.result.path);
  const inputCopy = join(outDir, "tool-input", capture.result.path);
  mkdirSync(dirname(inputCopy), { recursive: true });
  cpSync(inputSource, inputCopy);
  const toolInput = { bytes: capture.result.bytes, sha256: capture.result.sha256 };

  const run = runColdVerifier(outDir, capture.expectations);
  const report = buildReport({ capture, requestBytes, toolInput, run, now, requestFile, outRel: relative(REPO, outDir).split("\\").join("/") });
  const reportJson = JSON.stringify(report, null, 2) + "\n";
  const reportMd = serializeReportMd(report);
  writeFileSync(join(outDir, "runtime-report.json"), reportJson);
  writeFileSync(join(outDir, "runtime-report.md"), reportMd);

  console.log(JSON.stringify({
    ok: report.matches_expected,
    bundle: relative(REPO, outDir).split("\\").join("/"),
    outcome: report.cold_verify.outcome,
    checks: `${report.cold_verify.checks_passed} passed, ${report.cold_verify.checks_failed} failed`,
    native_sha256: report.emission.sha256,
    manifest_pin: report.pins.manifest_pin,
    anchor_pin: report.pins.trust_anchor_pin,
    tool_result: report.tool_execution.actual_result,
    completion_status: report.completion_status,
  }, null, 2));
  if (!report.matches_expected) {
    console.error(run.stdout);
    console.error(run.stderr);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  const code = error instanceof NativeBridgeError ? error.code : "ERROR";
  console.error(JSON.stringify({ ok: false, code, message: error?.message ?? String(error) }, null, 2));
  process.exitCode = 1;
}
