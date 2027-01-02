// AER-1 x CoreGuard — local runtime capture path tests.
// Operator-generated local keys, local filesystem, no customer data.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  NativeBridgeError,
  sealNativePack,
  signNativeDecisionBytes,
} from "../../examples/aer1-milestone3/m3.mjs";
import {
  loadEd25519PrivateKeyFromPem,
  localFileSha256Tool,
  runNativeRuntimeCapture,
  writeRuntimeBundle,
} from "../../examples/aer1-milestone3/runtime-capture.mjs";
import {
  OUTCOME_UNVERIFIED_TIME,
  canonicalJson,
  digest,
  verifyNativeBundle,
} from "../../examples/aer1-milestone3/standalone-verify.mjs";

const ROOT = process.cwd();
const COMMITTED_RUNTIME_DIR = path.join(ROOT, "interop", "aer1-native-record-bridge", "runtime-local-2027-01-02");

function makeKey(dir, name) {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const pemPath = path.join(dir, `${name}.pem`);
  fs.writeFileSync(pemPath, privateKey.export({ format: "pem", type: "pkcs8" }));
  return { ...loadEd25519PrivateKeyFromPem(pemPath), pemPath };
}

function makeRequest(overrides = {}) {
  return {
    schema: "coreguard.aer1-native-runtime.request/1",
    id: "91a7c2e4-3f5b-4c6d-8a9b-0c1d2e3f4a5b",
    issuer: "CoreGuard Local Runtime",
    subject: "agent:local-runtime-capture-test",
    nonce: "nonce-runtime-capture-test-0001",
    createdAt: "2027-01-02T00:00:00Z",
    expiresAt: "2027-01-02T01:00:00Z",
    outcome: "VERIFIED",
    policy: "strict",
    jobId: "job-aer1-runtime-test-1",
    to: "agent:local-executor",
    toolCall: { name: "local_file_sha256", arguments: { path: "sample.txt" } },
    ...overrides,
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-aer1-runtime-"));
  const toolRoot = path.join(dir, "root");
  fs.mkdirSync(toolRoot, { recursive: true });
  const sample = Buffer.from("local runtime capture sample input\n", "utf8");
  fs.writeFileSync(path.join(toolRoot, "sample.txt"), sample);
  fs.writeFileSync(path.join(dir, "outside.txt"), "outside the root boundary\n");
  return {
    dir,
    toolRoot,
    sample,
    ledger: path.join(dir, "ledger"),
    keys: {
      issuerKey: makeKey(dir, "issuer"),
      executorKey: makeKey(dir, "executor"),
    },
  };
}

function captureOnce(ctx, overrides = {}, extra = {}) {
  const request = makeRequest(overrides);
  const toolCalls = { count: 0 };
  const capture = runNativeRuntimeCapture({
    request,
    issuerKey: ctx.keys.issuerKey,
    executorKey: ctx.keys.executorKey,
    issuerKeyId: "local-issuer-1",
    executorKeyId: "local-executor-1",
    ledgerDir: ctx.ledger,
    toolRoot: ctx.toolRoot,
    now: "2027-01-02T00:00:10Z",
    toolExecutor: extra.toolExecutor ?? ((args) => {
      toolCalls.count += 1;
      return localFileSha256Tool({ rootDir: ctx.toolRoot, args });
    }),
    ...extra.options,
  });
  return { request, capture, toolCalls };
}

function verifyWritten(bundleDir, capture) {
  return verifyNativeBundle({
    packDir: path.join(bundleDir, "pack"),
    anchorPath: path.join(bundleDir, "anchor", "trust-anchor.json"),
    anchorPin: capture.expectations.trust_anchor_pin,
    manifestPin: capture.expectations.manifest_pin,
    now: capture.expectations.evaluation_time,
  });
}

function resealedFixture(capture, overrides) {
  const sealed = sealNativePack({ ...capture.packFiles, ...overrides });
  return sealed.files;
}

test("runtime capture emits once, executes one local tool call and cold-verifies", () => {
  const ctx = setup();
  try {
    const { capture, toolCalls } = captureOnce(ctx);
    assert.equal(toolCalls.count, 1, "tool ran exactly once");
    assert.equal(capture.decision, "ALLOW");
    assert.equal(capture.native.bytes.toString("utf8"), canonicalJson(capture.native.record));
    assert.equal(capture.native.outputHash, digest(capture.native.bytes));
    assert.ok(capture.packFiles["native_decision.json"].equals(capture.native.bytes), "pack stores the exact emitted bytes");
    assert.equal(capture.result.tool, "local_file_sha256");
    assert.equal(capture.result.path, "sample.txt");
    assert.equal(capture.result.bytes, ctx.sample.length);
    assert.equal(capture.result.sha256, digest(ctx.sample));
    assert.equal(capture.result.root_boundary, "confined");

    const execPayload = JSON.parse(Buffer.from(capture.chain.execution.canonical_bytes, "base64").toString("utf8"));
    assert.deepEqual(execPayload.outputs.result, capture.result, "receipt carries the actual tool result");
    assert.deepEqual(execPayload.inputs.tool_call, capture.request.toolCall, "receipt carries the decision-covered tool call");
    assert.equal(capture.claim.claimed, true);

    const bundleDir = path.join(ctx.dir, "bundle");
    writeRuntimeBundle(bundleDir, capture);
    const res = verifyWritten(bundleDir, capture);
    assert.equal(res.exitCode, 0, JSON.stringify(res.failures) + JSON.stringify(res.rejection));
    assert.equal(res.outcome, OUTCOME_UNVERIFIED_TIME);
    assert.equal(res.axes.Binding.result, "VERIFIED");
    assert.equal(res.axes.Attribution.result, "VERIFIED");
    assert.equal(res.axes.Temporal.result, "UNVERIFIED");

    const run = spawnSync(process.execPath, [
      path.join(bundleDir, "verify.mjs"),
      path.join(bundleDir, "pack"),
      "--trust-anchor", path.join(bundleDir, "anchor", "trust-anchor.json"),
      "--trust-anchor-pin", capture.expectations.trust_anchor_pin,
      "--expected-manifest-sha256", capture.expectations.manifest_pin,
      "--now", capture.expectations.evaluation_time,
    ], { cwd: bundleDir, encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /OUTCOME: NATIVE RECORD VERIFIED \(TRUSTED TIME UNVERIFIED\)/);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test("replay is refused before a second tool execution", () => {
  const ctx = setup();
  try {
    const first = captureOnce(ctx);
    assert.equal(first.toolCalls.count, 1);
    let secondCalls = 0;
    assert.throws(
      () => runNativeRuntimeCapture({
        request: makeRequest(),
        issuerKey: ctx.keys.issuerKey,
        executorKey: ctx.keys.executorKey,
        issuerKeyId: "local-issuer-1",
        executorKeyId: "local-executor-1",
        ledgerDir: ctx.ledger,
        toolRoot: ctx.toolRoot,
        now: "2027-01-02T00:00:10Z",
        toolExecutor: () => {
          secondCalls += 1;
          return first.capture.result;
        },
      }),
      (error) => error instanceof NativeBridgeError && error.code === "ALREADY_CONSUMED"
    );
    assert.equal(secondCalls, 0, "replay did not run the tool");
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test("HOLD, DECLINE and ALLOW_UNVERIFIED refuse before claim and tool execution", () => {
  const cases = [
    { outcome: "UNRESOLVABLE_RECORD", policy: "strict" },
    { outcome: "VERIFICATION_FAILED", policy: "strict" },
    { outcome: "ABSENT", policy: "availability" },
  ];
  for (const c of cases) {
    const ctx = setup();
    try {
      let calls = 0;
      assert.throws(
        () => runNativeRuntimeCapture({
          request: makeRequest(c),
          issuerKey: ctx.keys.issuerKey,
          executorKey: ctx.keys.executorKey,
          issuerKeyId: "local-issuer-1",
          executorKeyId: "local-executor-1",
          ledgerDir: ctx.ledger,
          toolRoot: ctx.toolRoot,
          now: "2027-01-02T00:00:10Z",
          toolExecutor: () => {
            calls += 1;
            return { tool: "local_file_sha256" };
          },
        }),
        (error) => error instanceof NativeBridgeError && error.code === "DECISION_NOT_EXECUTABLE"
      );
      assert.equal(calls, 0, "non-ALLOW did not execute the tool");
      assert.equal(fs.existsSync(ctx.ledger) ? fs.readdirSync(ctx.ledger).length : 0, 0, "non-ALLOW did not claim single use");
    } finally {
      fs.rmSync(ctx.dir, { recursive: true, force: true });
    }
  }
});

test("tool path confinement and unsupported tools fail closed", () => {
  const ctx = setup();
  try {
    let calls = 0;
    assert.throws(
      () => runNativeRuntimeCapture({
        request: makeRequest({ toolCall: { name: "local_file_sha256", arguments: { path: "../outside.txt" } } }),
        issuerKey: ctx.keys.issuerKey,
        executorKey: ctx.keys.executorKey,
        issuerKeyId: "local-issuer-1",
        executorKeyId: "local-executor-1",
        ledgerDir: path.join(ctx.dir, "ledger-escape"),
        toolRoot: ctx.toolRoot,
        now: "2027-01-02T00:00:10Z",
        toolExecutor: () => {
          calls += 1;
          return {};
        },
      }),
      (error) => error instanceof NativeBridgeError && error.code === "TOOL_PATH_OUTSIDE_ROOT"
    );
    assert.equal(calls, 0, "path outside root did not run the tool");

    assert.throws(
      () => runNativeRuntimeCapture({
        request: makeRequest({ toolCall: { name: "shell_exec", arguments: { path: "sample.txt" } } }),
        issuerKey: ctx.keys.issuerKey,
        executorKey: ctx.keys.executorKey,
        issuerKeyId: "local-issuer-1",
        executorKeyId: "local-executor-1",
        ledgerDir: path.join(ctx.dir, "ledger-tool"),
        toolRoot: ctx.toolRoot,
        now: "2027-01-02T00:00:10Z",
      }),
      (error) => error instanceof NativeBridgeError && error.code === "UNSUPPORTED_TOOL"
    );
    assert.equal(fs.existsSync(path.join(ctx.dir, "ledger-tool")), false, "unsupported tool refused before emission and claim");
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test("changed decision and changed tool call mismatch are rejected", () => {
  const ctx = setup();
  try {
    const { capture } = captureOnce(ctx);
    const issuer = ctx.keys.issuerKey;

    // Changed decision: claims ALLOW for a failed verification; re-signed with the pinned issuer key.
    const changed = JSON.parse(capture.native.bytes.toString("utf8"));
    changed.decision.outcome = "VERIFICATION_FAILED";
    changed.decision.decision = "ALLOW";
    changed.decision.verified = true;
    const changedBytes = Buffer.from(canonicalJson(changed), "utf8");
    const changedSig = signNativeDecisionBytes({ bytes: changedBytes, privateKey: issuer.privateKey, keyId: "local-issuer-1" });
    const changedFiles = resealedFixture(capture, {
      "native_decision.json": changedBytes,
      "native_decision.signature.json": Buffer.from(JSON.stringify(changedSig, null, 2) + "\n", "utf8"),
    });
    const changedDir = path.join(ctx.dir, "changed");
    writeRuntimeBundle(changedDir, capture);
    for (const [name, bytes] of Object.entries(changedFiles)) fs.writeFileSync(path.join(changedDir, "pack", name), bytes);
    const changedRes = verifyNativeBundle({
      packDir: path.join(changedDir, "pack"),
      anchorPath: path.join(changedDir, "anchor", "trust-anchor.json"),
      anchorPin: capture.expectations.trust_anchor_pin,
      manifestPin: digest(changedFiles["manifest.json"]),
      now: capture.expectations.evaluation_time,
    });
    assert.equal(changedRes.exitCode, 1);
    assert.ok(changedRes.failures.some((f) => f.code === "NATIVE_DECISION_TABLE"), JSON.stringify(changedRes.failures));

    // Mismatch: signed native decision covers a different tool-call argument than the receipt.
    const drift = JSON.parse(capture.native.bytes.toString("utf8"));
    drift.tool_call.arguments.path = "other.txt";
    const driftBytes = Buffer.from(canonicalJson(drift), "utf8");
    const driftSig = signNativeDecisionBytes({ bytes: driftBytes, privateKey: issuer.privateKey, keyId: "local-issuer-1" });
    const driftScope = JSON.parse(capture.packFiles["scope.json"]);
    driftScope.decision_hash = digest(driftBytes);
    const driftFiles = resealedFixture(capture, {
      "native_decision.json": driftBytes,
      "native_decision.signature.json": Buffer.from(JSON.stringify(driftSig, null, 2) + "\n", "utf8"),
      "scope.json": Buffer.from(JSON.stringify(driftScope, null, 2) + "\n", "utf8"),
    });
    const driftDir = path.join(ctx.dir, "drift");
    writeRuntimeBundle(driftDir, capture);
    for (const [name, bytes] of Object.entries(driftFiles)) fs.writeFileSync(path.join(driftDir, "pack", name), bytes);
    const driftRes = verifyNativeBundle({
      packDir: path.join(driftDir, "pack"),
      anchorPath: path.join(driftDir, "anchor", "trust-anchor.json"),
      anchorPin: capture.expectations.trust_anchor_pin,
      manifestPin: digest(driftFiles["manifest.json"]),
      now: capture.expectations.evaluation_time,
    });
    assert.equal(driftRes.exitCode, 2);
    assert.ok(driftRes.rejection.some((r) => /decision|tool call/.test(r)), JSON.stringify(driftRes.rejection));
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test("committed local runtime bundle cold-verifies and stays honest", () => {
  assert.ok(fs.existsSync(COMMITTED_RUNTIME_DIR), `missing committed runtime bundle ${COMMITTED_RUNTIME_DIR}`);
  const expectations = JSON.parse(fs.readFileSync(path.join(COMMITTED_RUNTIME_DIR, "expectations.json"), "utf8"));
  const report = JSON.parse(fs.readFileSync(path.join(COMMITTED_RUNTIME_DIR, "runtime-report.json"), "utf8"));
  assert.equal(expectations.provenance_kind, "local_runtime_capture");
  assert.equal(expectations.synthetic, false);
  const res = verifyNativeBundle({
    packDir: path.join(COMMITTED_RUNTIME_DIR, "pack"),
    anchorPath: path.join(COMMITTED_RUNTIME_DIR, "anchor", "trust-anchor.json"),
    anchorPin: expectations.trust_anchor_pin,
    manifestPin: expectations.manifest_pin,
    now: expectations.evaluation_time,
  });
  assert.equal(res.exitCode, 0, JSON.stringify(res.failures) + JSON.stringify(res.rejection));
  assert.equal(res.outcome, OUTCOME_UNVERIFIED_TIME);
  assert.equal(report.matches_expected, true);
  assert.equal(report.completion_status.production_runtime_capture.startsWith("OPEN"), true);
  assert.equal(report.completion_status.independent_external_reproduction.startsWith("PENDING"), true);
  assert.equal(report.completion_status.trusted_time.startsWith("UNVERIFIED"), true);
  assert.equal(report.completion_status.issuer_key_independent_trust_binding.startsWith("PARTIAL"), true);
  assert.equal(report.tool_execution.input_copy_matches_result, true);
  const input = fs.readFileSync(path.join(COMMITTED_RUNTIME_DIR, report.tool_execution.input_copy_file));
  assert.equal(digest(input), report.tool_execution.actual_result.sha256);
  assert.equal(input.length, report.tool_execution.actual_result.bytes);

  // No private key material is stored in the committed bundle.
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(p) : [p];
  });
  for (const file of walk(COMMITTED_RUNTIME_DIR)) {
    assert.equal(/PRIVATE KEY/.test(fs.readFileSync(file, "utf8")), false, `private key marker found in ${file}`);
  }
});
