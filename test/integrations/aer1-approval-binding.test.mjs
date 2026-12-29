// AER-1 Approval-Binding Profile v1 — CoreGuard fail-closed checker tests.
// The six vectors are Brennan Zambo's synthetic profile fixtures, copied unchanged
// into examples/aer1-approval-binding/vectors; negative controls below mutate copies.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  canonicalBytes,
  digest,
  verifyApprovalChain,
} from "../../packages/agent-commerce/aer1-approval-binding.mjs";

const ROOT = process.cwd();
const VECTORS = path.join(ROOT, "examples", "aer1-approval-binding", "vectors");
const CLI = path.join(ROOT, "scripts", "aer1-approval-binding.mjs");
const NAMES = [
  "v1-happy-chain",
  "v2-uncovered-job",
  "v3-tampered-acceptance",
  "v4-refusal-chain",
  "v5-broken-citation",
  "v6-execution-after-refusal",
];

function loadVector(name) {
  const dir = path.join(VECTORS, name);
  const records = {};
  for (const key of ["offer", "acceptance", "execution", "packet"]) {
    const file = path.join(dir, `${key}.json`);
    if (fs.existsSync(file)) records[key] = JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const expected = JSON.parse(fs.readFileSync(path.join(dir, "expected.json"), "utf8"));
  return { records, expected };
}

function payloadOf(record) {
  return JSON.parse(Buffer.from(record.canonical_bytes, "base64").toString("utf8"));
}

function seal(record, payload) {
  const bytes = canonicalBytes(payload);
  const meta = {
    created_at: record.created_at,
    id: record.id,
    provenance_class: record.provenance_class,
    tool: record.tool,
  };
  return {
    ...record,
    canonical_bytes: bytes.toString("base64"),
    canonical_byte_length: bytes.length,
    output_hash: digest(bytes),
    input_hash: digest(canonicalBytes(payload.inputs)),
    metadata_hash: digest(canonicalBytes(meta)),
  };
}

function cite(record) {
  return { id: record.id, output_hash: record.output_hash };
}

// Re-seals existing records and rewires every citation to the current records.
function resealChain(records, { rewire = true } = {}) {
  const out = {};
  if (records.offer) out.offer = seal(records.offer, payloadOf(records.offer));
  if (records.acceptance) {
    const payload = payloadOf(records.acceptance);
    if (rewire && out.offer) {
      payload.inputs.offer = cite(out.offer);
      payload.outputs.offer = cite(out.offer);
    }
    out.acceptance = seal(records.acceptance, payload);
  }
  if (records.execution) {
    const payload = payloadOf(records.execution);
    if (rewire && out.acceptance) payload.inputs.acceptance = cite(out.acceptance);
    out.execution = seal(records.execution, payload);
  }
  if (records.packet) {
    const payload = payloadOf(records.packet);
    if (rewire && out.offer) payload.inputs.offer = cite(out.offer);
    if (rewire && out.acceptance) payload.inputs.acceptance = cite(out.acceptance);
    if (rewire && out.execution) payload.inputs.execution_receipt = cite(out.execution);
    out.packet = seal(records.packet, payload);
  }
  return out;
}

function clone(value) {
  return structuredClone(value);
}

test("all six supplied profile vectors land on their expected outcome and exit class", () => {
  for (const name of NAMES) {
    const { records, expected } = loadVector(name);
    const report = verifyApprovalChain(records);
    if (expected.expected_outcome === "REJECTED") {
      assert.match(report.outcome, /^REJECTED: /, name);
    } else {
      assert.equal(report.outcome, expected.expected_outcome, name);
    }
    const expectedExit = report.outcome === "CHAIN VERIFIED" ? 0 : report.outcome.startsWith("REJECTED:") ? 2 : 1;
    assert.equal(report.exitCode, expectedExit, name);
  }
});

test("CLI verifies a folder of vectors and exits by outcome class", () => {
  const all = spawnSync(process.execPath, [CLI, "--vectors", VECTORS], { cwd: ROOT, encoding: "utf8" });
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.match(all.stdout, /VECTORS: 6\/6 outcomes as expected/);

  const happy = spawnSync(process.execPath, [CLI, path.join(VECTORS, "v1-happy-chain")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(happy.status, 0, happy.stderr);
  assert.match(happy.stdout, /OUTCOME: CHAIN VERIFIED/);

  const rejected = spawnSync(process.execPath, [CLI, path.join(VECTORS, "v2-uncovered-job")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(rejected.status, 2, rejected.stderr);
  assert.match(rejected.stdout, /OUTCOME: REJECTED:/);

  const failed = spawnSync(process.execPath, [CLI, path.join(VECTORS, "v3-tampered-acceptance")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stdout, /OUTCOME: CHAIN VERIFICATION FAILED/);
});

test("a refusal without a recorded reason fails closed even when every hash recomputes", () => {
  const { records } = loadVector("v4-refusal-chain");
  const mutated = clone(records);
  const payload = payloadOf(mutated.acceptance);
  delete payload.outputs.reason;
  mutated.acceptance = seal(mutated.acceptance, payload);
  const report = verifyApprovalChain(mutated);
  assert.equal(report.outcome, "CHAIN VERIFICATION FAILED");
  assert.ok(report.checks.some((check) => check.ok === false && /refusal records a reason/.test(check.name)));
});

test("a job_id mismatch is rejected even when every hash and citation is exact", () => {
  const { records } = loadVector("v1-happy-chain");
  const mutated = clone(records);
  const payload = payloadOf(mutated.acceptance);
  payload.outputs.job_id = "job-someone-else";
  mutated.acceptance = seal(mutated.acceptance, payload);
  const report = verifyApprovalChain(resealChain(mutated));
  assert.match(report.outcome, /^REJECTED: /);
  assert.match(report.outcome, /job_id/);
});

test("missing tool_call on both sides is not treated as coverage", () => {
  const { records } = loadVector("v1-happy-chain");
  const mutated = clone(records);
  const offerPayload = payloadOf(mutated.offer);
  const executionPayload = payloadOf(mutated.execution);
  delete offerPayload.inputs.tool_call;
  delete executionPayload.inputs.tool_call;
  mutated.offer = seal(mutated.offer, offerPayload);
  mutated.execution = seal(mutated.execution, executionPayload);
  const report = verifyApprovalChain(resealChain(mutated));
  assert.equal(report.outcome, "CHAIN VERIFICATION FAILED");
  assert.ok(report.checks.some((check) => check.ok === false && /tool call/.test(check.name)));
});

test("a packet presented without its execution record fails verification", () => {
  const { records } = loadVector("v1-happy-chain");
  const mutated = clone(records);
  delete mutated.execution;
  const report = verifyApprovalChain(mutated);
  assert.equal(report.outcome, "CHAIN VERIFICATION FAILED");
  assert.ok(report.checks.some((check) => check.ok === false && /packet has its execution record/.test(check.name)));
});

test("full committed arguments are compared: an added execution argument is not covered", () => {
  const { records } = loadVector("v1-happy-chain");
  const mutated = clone(records);
  const payload = payloadOf(mutated.execution);
  payload.inputs.tool_call.arguments.limit = 1;
  mutated.execution = seal(mutated.execution, payload);
  const report = verifyApprovalChain(resealChain(mutated));
  assert.match(report.outcome, /^REJECTED: /);
  assert.match(report.outcome, /never covered/);
});

test("input_hash, metadata_hash, canonical bytes, and timestamp form are checked", () => {
  const base = loadVector("v1-happy-chain").records;

  const badInput = clone(base);
  badInput.offer.input_hash = `sha256:${"0".repeat(64)}`;
  assert.equal(verifyApprovalChain(badInput).outcome, "CHAIN VERIFICATION FAILED");

  const badTime = clone(base);
  badTime.offer.created_at = "29-12-2026 18:00";
  badTime.offer = seal(badTime.offer, payloadOf(badTime.offer));
  badTime.acceptance = seal(badTime.acceptance, payloadOf(badTime.acceptance));
  assert.equal(verifyApprovalChain(badTime).outcome, "CHAIN VERIFICATION FAILED");

  const nonCanonical = clone(base);
  const offerPayload = payloadOf(nonCanonical.offer);
  const pretty = Buffer.from(JSON.stringify(offerPayload, null, 2), "utf8");
  nonCanonical.offer.canonical_bytes = pretty.toString("base64");
  nonCanonical.offer.canonical_byte_length = pretty.length;
  nonCanonical.offer.output_hash = digest(pretty);
  nonCanonical.offer.input_hash = digest(canonicalBytes(offerPayload.inputs));
  // Rewire citations without re-canonicalizing the deliberately pretty offer bytes.
  const accPayload = payloadOf(nonCanonical.acceptance);
  accPayload.inputs.offer = { id: nonCanonical.offer.id, output_hash: nonCanonical.offer.output_hash };
  accPayload.outputs.offer = { id: nonCanonical.offer.id, output_hash: nonCanonical.offer.output_hash };
  nonCanonical.acceptance = seal(nonCanonical.acceptance, accPayload);
  const exePayload = payloadOf(nonCanonical.execution);
  exePayload.inputs.acceptance = cite(nonCanonical.acceptance);
  nonCanonical.execution = seal(nonCanonical.execution, exePayload);
  const pktPayload = payloadOf(nonCanonical.packet);
  pktPayload.inputs.offer = { id: nonCanonical.offer.id, output_hash: nonCanonical.offer.output_hash };
  pktPayload.inputs.acceptance = cite(nonCanonical.acceptance);
  pktPayload.inputs.execution_receipt = cite(nonCanonical.execution);
  nonCanonical.packet = seal(nonCanonical.packet, pktPayload);
  const report = verifyApprovalChain(nonCanonical);
  assert.equal(report.outcome, "CHAIN VERIFICATION FAILED");
  assert.ok(report.checks.some((check) => check.ok === false && /not canonical JSON/.test(check.detail)));
});

test("timestamps compare as instants, so an offset timestamp in order is accepted", () => {
  const { records } = loadVector("v1-happy-chain");
  const mutated = clone(records);
  // 19:02:00+01:00 is 18:02:00Z: after the 18:01Z acceptance and before the 18:03Z packet.
  mutated.execution.created_at = "2026-12-29T19:02:00+01:00";
  mutated.execution = seal(mutated.execution, payloadOf(mutated.execution));
  const report = verifyApprovalChain(resealChain(mutated));
  assert.equal(report.outcome, "CHAIN VERIFIED", JSON.stringify(report.checks.filter((c) => !c.ok)));
});

test("malformed input reports failure and does not throw", () => {
  assert.equal(verifyApprovalChain(null).outcome, "CHAIN VERIFICATION FAILED");
  assert.equal(verifyApprovalChain({}).outcome, "CHAIN VERIFICATION FAILED");
  assert.equal(verifyApprovalChain({ offer: {}, acceptance: {} }).outcome, "CHAIN VERIFICATION FAILED");
});
