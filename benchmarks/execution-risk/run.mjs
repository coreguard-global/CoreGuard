#!/usr/bin/env node
/**
 * Execution Risk Benchmark — deterministic, offline, reproducible.
 *
 * Scenarios: replay, stale authorization, UNKNOWN outcome, conflicting
 * evidence, crash recovery and evidence tamper detection. Results are pure
 * data (no timestamps), so two runs and a committed results.json compare equal.
 */

import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEngine,
  createSigner,
  KeyRegistry,
  verifyBundle,
  recoverAtomicLog,
  DistributedReplayFence,
} from "../../packages/execution-trust/index.mjs";

const NOW = 1_700_000_000;

function freshEngine(dir, logName = "bench-log.json") {
  const signer = createSigner({ keyId: "bench-signer-1" });
  const registry = new KeyRegistry([signer.registryEntry()]);
  const engine = createEngine({ filePath: join(dir, logName), signer, keyRegistry: registry, now: () => NOW });
  return { engine, signer, registry };
}

async function baseTrajectory(engine) {
  const auth = await engine.authorize({
    intentId: "bench-intent-001",
    amount: 100,
    asset: "USDC",
    payee: "bench-merchant",
    nonce: "bench-nonce-001",
    issuedAt: NOW,
    expiresAt: NOW + 100,
  });
  const request = await engine.requestExecution({
    authorization: auth.record,
    target: "rail:settlement",
    calldataHash: "sha256:bench-calldata",
    issuedAt: NOW + 5,
  });
  const observation = await engine.observe({
    request: request.record,
    outcome: "SUCCESS",
    source: "rpc-a",
    receiptId: "bench-receipt-a",
    observedAt: NOW + 6,
    issuedAt: NOW + 6,
  });
  return { auth, request, observation };
}

async function replayScenario(dir) {
  const { engine, signer } = freshEngine(dir, "replay-log.json");
  const { auth } = await baseTrajectory(engine);
  const duplicate = await engine.log.append(auth.record);
  let conflictBlocked = false;
  try {
    const mutated = signer.signRecord({ ...auth.record, amount: auth.record.amount + 1 });
    await engine.log.append(mutated);
  } catch (error) {
    conflictBlocked = error && error.code === "IDEMPOTENCY_CONFLICT";
  }
  const fence = new DistributedReplayFence([
    join(dir, "replay-shard-a.json"),
    join(dir, "replay-shard-b.json"),
    join(dir, "replay-shard-c.json"),
  ]);
  const first = await fence.claim({ intentId: auth.record.intentId, digest: "sha256:claim", now: NOW });
  const second = await fence.claim({ intentId: auth.record.intentId, digest: "sha256:claim", now: NOW + 1 });
  const conflict = await fence.claim({ intentId: auth.record.intentId, digest: "sha256:other", now: NOW + 2 });
  const attempts = 4;
  const blocked = [duplicate.status === "DUPLICATE_IGNORED", conflictBlocked, second.status === "REPLAY_DUPLICATE", conflict.status === "CONFLICT"].filter(Boolean).length;
  const state = await engine.log.read();
  return {
    name: "replay_and_conflict",
    attempts,
    blocked,
    duplicateWrites: state.count - 3,
    distributedFence: { first: first.status, duplicate: second.status, conflict: conflict.status },
    passed: blocked === attempts && state.count === 3 && first.status === "ACCEPTED",
  };
}

async function staleAuthorizationScenario(dir) {
  const { engine } = freshEngine(dir, "stale-log.json");
  const auth = await engine.authorize({
    intentId: "bench-stale-001",
    amount: 100,
    asset: "USDC",
    payee: "bench-merchant",
    nonce: "bench-stale-nonce",
    issuedAt: NOW,
    expiresAt: NOW + 10,
  });
  let code = null;
  try {
    await engine.requestExecution({
      authorization: auth.record,
      target: "rail:settlement",
      calldataHash: "sha256:bench-calldata",
      issuedAt: NOW + 11,
    });
  } catch (error) {
    code = error && error.code;
  }
  const state = await engine.log.read();
  return {
    name: "stale_authorization",
    attempts: 1,
    blocked: code === "AUTHORIZATION_EXPIRED" ? 1 : 0,
    reason: code,
    requestsWritten: state.count - 1,
    passed: code === "AUTHORIZATION_EXPIRED" && state.count === 1,
  };
}

async function unknownScenario(dir) {
  const { engine } = freshEngine(dir, "unknown-log.json");
  const auth = await engine.authorize({
    intentId: "bench-unknown-001",
    amount: 100,
    asset: "USDC",
    payee: "bench-merchant",
    nonce: "bench-unknown-nonce",
    issuedAt: NOW,
    expiresAt: NOW + 100,
  });
  const request = await engine.requestExecution({
    authorization: auth.record,
    target: "rail:settlement",
    calldataHash: "sha256:bench-calldata",
    issuedAt: NOW + 5,
  });
  const observation = await engine.observe({
    request: request.record,
    source: "rpc-a",
    observedAt: NOW + 6,
    issuedAt: NOW + 6,
  });
  const unresolved = await engine.resolveUnknown({
    unknownRecord: observation.record,
    candidates: [{ source: "rpc-a", outcome: "UNKNOWN" }],
    quorum: 2,
    issuedAt: NOW + 7,
  });
  const oneVote = await engine.resolveUnknown({
    unknownRecord: observation.record,
    candidates: [{ source: "rpc-a", outcome: "SUCCESS", receiptId: "r-a" }],
    quorum: 2,
    issuedAt: NOW + 8,
  });
  const conflict = await engine.resolveUnknown({
    unknownRecord: observation.record,
    candidates: [
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r-a" },
      { source: "rpc-b", outcome: "FAILURE", receiptId: "r-b" },
    ],
    quorum: 2,
    issuedAt: NOW + 9,
  });
  const resolved = await engine.resolveUnknown({
    unknownRecord: observation.record,
    candidates: [
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r-a" },
      { source: "rpc-b", outcome: "SUCCESS", receiptId: "r-b" },
    ],
    quorum: 2,
    issuedAt: NOW + 10,
  });
  const neverSuccess =
    unresolved.status === "STILL_UNKNOWN" &&
    oneVote.status === "STILL_UNKNOWN" &&
    conflict.status === "CONTRADICTED";
  return {
    name: "unknown_outcome",
    attempts: 4,
    blocked: neverSuccess ? 3 : 0,
    states: {
      noDecisiveEvidence: unresolved.status,
      belowQuorum: oneVote.status,
      conflictingEvidence: conflict.status,
      quorumAgreement: resolved.status,
    },
    neverDefaultedToSuccess: neverSuccess,
    passed: neverSuccess && resolved.status === "CONFIRMED_SUCCESS",
  };
}

async function crashRecoveryScenario(dir) {
  const logPath = join(dir, "crash-log.json");
  const { engine, registry } = freshEngine(dir, "crash-log.json");
  await baseTrajectory(engine);
  // Simulate an interrupted write: orphan temp file next to a complete main log.
  writeFileSync(join(dir, ".crash-log.json.tmp.99999.deadbeef"), "{\"protocol\":", "utf8");
  const recovered = await recoverAtomicLog(logPath, { keyRegistry: registry });
  const afterAppend = await engine.authorize({
    intentId: "bench-after-recovery",
    amount: 50,
    asset: "USDC",
    payee: "bench-merchant",
    nonce: "bench-after-nonce",
    issuedAt: NOW + 10,
    expiresAt: NOW + 110,
  });
  return {
    name: "crash_recovery",
    blocked: 0,
    recoveryStatus: recovered.status,
    cleanedTempFiles: recovered.cleanedTempFiles,
    recordsRecovered: recovered.count,
    appendAfterRecovery: afterAppend.status,
    passed: recovered.ok === true && recovered.status === "RECOVERED" && recovered.cleanedTempFiles >= 1 && recovered.count === 3 && afterAppend.status === "APPENDED",
  };
}

async function tamperScenario(dir) {
  const { engine } = freshEngine(dir, "tamper-log.json");
  await baseTrajectory(engine);
  const bundle = await engine.exportBundle({ issuedAt: NOW + 20 });
  const valid = verifyBundle(bundle);
  const tampered = JSON.parse(JSON.stringify(bundle));
  tampered.records[0].record.payee = "tampered-payee";
  const invalid = verifyBundle(tampered);
  const truncated = JSON.parse(JSON.stringify(bundle));
  truncated.records = truncated.records.slice(0, 2);
  const rollback = verifyBundle(truncated);
  return {
    name: "tamper_and_rollback",
    attempts: 2,
    blocked: [valid.ok === true, invalid.ok === false, rollback.ok === false].filter(Boolean).length - 1,
    validBundle: valid.ok,
    tamperRejected: invalid.ok === false,
    rollbackRejected: rollback.ok === false,
    passed: valid.ok === true && invalid.ok === false && rollback.ok === false,
  };
}

export async function runBenchmark() {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-bench-"));
  try {
    const scenarios = [
      await replayScenario(dir),
      await staleAuthorizationScenario(dir),
      await unknownScenario(dir),
      await crashRecoveryScenario(dir),
      await tamperScenario(dir),
    ];
    const passed = scenarios.filter((scenario) => scenario.passed).length;
    return {
      protocol: "CG-ET/1:EXECUTION-RISK-BENCHMARK",
      version: 1,
      deterministic: true,
      scenarios,
      summary: { total: scenarios.length, passed, failed: scenarios.length - passed },
      boundaries: {
        networkCall: "NOT_PERFORMED",
        deployment: "NOT_DEPLOYED",
        verifiedNotSafe: true,
        note: "Offline reference benchmark; it does not measure blockchains or vendor systems.",
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const result = await runBenchmark();
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (outIdx >= 0 && args[outIdx + 1]) writeFileSync(args[outIdx + 1], text, "utf8");
  if (args.includes("--check")) {
    const defaultPath = "benchmarks/execution-risk/results.json";
    const expected = readFileSync(defaultPath, "utf8");
    if (expected !== text) {
      console.error("EXECUTION-RISK-BENCHMARK: results.json drift — regenerate with --out benchmarks/execution-risk/results.json");
      process.exitCode = 1;
      return;
    }
  }
  process.stdout.write(text);
  process.exitCode = result.summary.failed === 0 ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith("execution-risk/run.mjs")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}
