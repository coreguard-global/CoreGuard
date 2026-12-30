// AER-1 Approval-Binding Profile v1 — CoreGuard fail-closed checker tests.
// The six vectors are Brennan Zambo's synthetic profile fixtures, copied unchanged
// into examples/aer1-approval-binding/vectors; negative controls below mutate copies.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  canonicalBytes,
  digest,
  verifyApprovalChain,
  verifyDecisionCoversOffer,
} from "../../packages/agent-commerce/aer1-approval-binding.mjs";

const ROOT = process.cwd();
const VECTORS = path.join(ROOT, "examples", "aer1-approval-binding", "vectors");
const CLI = path.join(ROOT, "scripts", "aer1-approval-binding.mjs");
const RUN_VECTORS_PY = path.join(ROOT, "examples", "aer1-approval-binding", "run_vectors.py");
const PYTHON = process.env.PYTHON || "python3";
const DECISION = path.join(ROOT, "examples", "aer1-decision-binding", "decision.json");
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

// A copy of v1 whose counterparty, responder and executor are the CoreGuard
// decision's subject, so the committed example decision authorizes the offer.
function chainAuthorizedByDecision(decision) {
  const { records } = loadVector("v1-happy-chain");
  const mutated = clone(records);
  const party = decision.subject;
  const offerPayload = payloadOf(mutated.offer);
  offerPayload.inputs.to = party;
  mutated.offer = seal(mutated.offer, offerPayload);
  const accPayload = payloadOf(mutated.acceptance);
  accPayload.inputs.responder = party;
  mutated.acceptance = seal(mutated.acceptance, accPayload);
  const exePayload = payloadOf(mutated.execution);
  exePayload.inputs.executor = party;
  mutated.execution = seal(mutated.execution, exePayload);
  return resealChain(mutated);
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

test("run_vectors.py reproduces the six expected outcomes cold and fails a tampered copy", () => {
  const all = spawnSync(PYTHON, [RUN_VECTORS_PY], { cwd: ROOT, encoding: "utf8" });
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.match(all.stdout, /VECTORS: 6\/6 outcomes as expected/);
  for (const name of NAMES) assert.match(all.stdout, new RegExp(`MATCH ${name}: expected `));

  const happy = spawnSync(PYTHON, [RUN_VECTORS_PY, path.join(VECTORS, "v1-happy-chain")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(happy.status, 0, happy.stdout + happy.stderr);
  assert.match(happy.stdout, /OUTCOME: CHAIN VERIFIED/);

  const rejected = spawnSync(PYTHON, [RUN_VECTORS_PY, path.join(VECTORS, "v2-uncovered-job")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(rejected.status, 2, rejected.stdout + rejected.stderr);
  assert.match(rejected.stdout, /OUTCOME: REJECTED:/);

  const failed = spawnSync(PYTHON, [RUN_VECTORS_PY, path.join(VECTORS, "v3-tampered-acceptance")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /OUTCOME: CHAIN VERIFICATION FAILED/);

  // A copy of the happy chain with one decision-style tool argument changed
  // stays a valid execution record but is rejected as an uncovered job.
  const copyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cg-aer1-vectors-"));
  const copy = path.join(copyRoot, "v1-happy-chain");
  fs.cpSync(path.join(VECTORS, "v1-happy-chain"), copy, { recursive: true });
  const records = {};
  for (const key of ["offer", "acceptance", "execution", "packet"]) {
    records[key] = JSON.parse(fs.readFileSync(path.join(copy, `${key}.json`), "utf8"));
  }
  const exePayload = payloadOf(records.execution);
  exePayload.inputs.tool_call.arguments.symbol = "ETH";
  records.execution = seal(records.execution, exePayload);
  const resealed = resealChain(records);
  for (const key of Object.keys(resealed)) {
    fs.writeFileSync(path.join(copy, `${key}.json`), JSON.stringify(resealed[key], null, 2));
  }
  const tampered = spawnSync(PYTHON, [RUN_VECTORS_PY, copy], { cwd: ROOT, encoding: "utf8" });
  assert.equal(tampered.status, 2, tampered.stdout + tampered.stderr);
  assert.match(tampered.stdout, /OUTCOME: REJECTED: the execution is for a job the acceptance never covered/);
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

test("CoreGuard decision authorizes the offer root: exact tool call, authorized party, allow verdict, not a fixture", () => {
  const decisionBytes = fs.readFileSync(DECISION);
  const decision = JSON.parse(decisionBytes.toString("utf8"));
  const chain = chainAuthorizedByDecision(decision);

  const good = verifyApprovalChain(chain, { decisionBytes });
  assert.equal(good.outcome, "CHAIN VERIFIED", JSON.stringify(good.checks.filter((c) => !c.ok)));
  const check = good.checks.find((c) => c.name === "CoreGuard decision authorizes this offer");
  assert.ok(check?.ok);
  const decisionHash = digest(decisionBytes);
  assert.match(check.detail, new RegExp(decision.id));
  assert.match(check.detail, new RegExp(decisionHash.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  // The committed decision authorizes BTC; the untouched v1 chain offers BTC too,
  // but names agent:bravo, not the decision subject (agent:poc-caller-01).
  const wrongParty = verifyApprovalChain(loadVector("v1-happy-chain").records, { decisionBytes });
  assert.equal(wrongParty.outcome, "CHAIN VERIFICATION FAILED");
  assert.match(wrongParty.checks.find((c) => c.name === "CoreGuard decision authorizes this offer").detail, /counterparty/);

  // A decision that authorizes a different symbol does not cover the offer.
  const eth = { ...decision, tool_call: { name: "live_price", arguments: { symbol: "ETH" } } };
  const ethBytes = canonicalBytes(eth);
  const ethReport = verifyApprovalChain(chain, { decisionBytes: ethBytes });
  assert.equal(ethReport.outcome, "CHAIN VERIFICATION FAILED");
  assert.match(ethReport.checks.find((c) => c.name === "CoreGuard decision authorizes this offer").detail, /authorizes/);

  // A hold verdict is not an authorization.
  const hold = { ...decision, verdict: "hold" };
  const holdReport = verifyApprovalChain(chain, { decisionBytes: canonicalBytes(hold) });
  assert.equal(holdReport.outcome, "CHAIN VERIFICATION FAILED");
  assert.match(holdReport.checks.find((c) => c.name === "CoreGuard decision authorizes this offer").detail, /hold/);

  // A labelled fixture standing in for a decision is not an authority.
  const fixture = { ...decision, fixture: true };
  const fixtureReport = verifyApprovalChain(chain, { decisionBytes: canonicalBytes(fixture) });
  assert.equal(fixtureReport.outcome, "CHAIN VERIFICATION FAILED");
  assert.match(fixtureReport.checks.find((c) => c.name === "CoreGuard decision authorizes this offer").detail, /fixture/);

  // Extra argument on the decision does not broaden the offer (full arguments compare).
  const broader = { ...decision, tool_call: { name: "live_price", arguments: { limit: 1, symbol: "BTC" } } };
  const broaderReport = verifyApprovalChain(chain, { decisionBytes: canonicalBytes(broader) });
  assert.equal(broaderReport.outcome, "CHAIN VERIFICATION FAILED");

  // Authority must precede the offer: a decision issued after the offer is refused.
  const later = { ...decision, created_at: "2026-12-29T20:00:00Z" };
  const laterReport = verifyApprovalChain(chain, { decisionBytes: canonicalBytes(later) });
  assert.equal(laterReport.outcome, "CHAIN VERIFICATION FAILED");
  assert.match(laterReport.checks.find((c) => c.name === "CoreGuard decision authorizes this offer").detail, /after offer/);

  // Non-canonical decision bytes (pretty-printed) fail closed.
  const pretty = Buffer.from(JSON.stringify(decision, null, 2), "utf8");
  const prettyReport = verifyApprovalChain(chain, { decisionBytes: pretty });
  assert.equal(prettyReport.outcome, "CHAIN VERIFICATION FAILED");
  assert.match(prettyReport.checks.find((c) => c.name === "CoreGuard decision authorizes this offer").detail, /canonical/);

  // The pure helper is usable on its own.
  const direct = verifyDecisionCoversOffer(decisionBytes, chain.offer);
  assert.equal(direct.ok, true);
  assert.equal(direct.decisionId, decision.id);
  assert.equal(direct.decisionOutputHash, decisionHash);
  assert.equal(verifyDecisionCoversOffer(42, chain.offer).ok, false);
});

test("CLI --decision binds the committed decision to an authorized chain and fails otherwise", () => {
  const decisionBytes = fs.readFileSync(DECISION);
  const decision = JSON.parse(decisionBytes.toString("utf8"));
  const chain = chainAuthorizedByDecision(decision);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-aer1-decision-chain-"));
  for (const key of ["offer", "acceptance", "execution", "packet"]) {
    fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(chain[key], null, 2));
  }

  const ok = spawnSync(process.execPath, [CLI, dir, "--decision", DECISION], { cwd: ROOT, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /\[PASS\] CoreGuard decision authorizes this offer/);
  assert.match(ok.stdout, /OUTCOME: CHAIN VERIFIED/);

  const unanswered = spawnSync(process.execPath, [CLI, path.join(VECTORS, "v1-happy-chain"), "--decision", DECISION], { cwd: ROOT, encoding: "utf8" });
  assert.equal(unanswered.status, 1, unanswered.stdout + unanswered.stderr);
  assert.match(unanswered.stdout, /\[FAIL\] CoreGuard decision authorizes this offer/);
  assert.match(unanswered.stdout, /OUTCOME: CHAIN VERIFICATION FAILED/);

  const vectors = spawnSync(process.execPath, [CLI, "--vectors", VECTORS, "--decision", DECISION], { cwd: ROOT, encoding: "utf8" });
  assert.equal(vectors.status, 2, vectors.stdout + vectors.stderr);
  assert.match(vectors.stderr, /cannot be combined with --vectors/);

  const missing = spawnSync(process.execPath, [CLI, dir, "--decision", path.join(dir, "absent.json")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(missing.status, 2, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /cannot read decision record/);
});
