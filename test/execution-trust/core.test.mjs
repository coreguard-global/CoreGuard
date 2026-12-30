import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  createSigner,
  KeyRegistry,
  verifyRecordSignature,
  createAuthorization,
  createExecutionRequest,
  createObservation,
  createUnknownState,
  recordDigest,
  validateAuthorizationBinding,
  createEngine,
  createResolution,
  resolveUnknown,
  verifyBundle,
  verifyContinuity,
  verifyEvidenceChain,
  recoverAtomicLog,
  computeEntryHash,
  DistributedReplayFence,
} from "../../packages/execution-trust/index.mjs";
import { verifyBundleStandalone } from "../../examples/execution-trust/verify-bundle.mjs";
import { runPilotAssumptionsCheck } from "../../examples/execution-trust/pilot-assumptions-check.mjs";

const NOW = 1_700_000_000;

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

async function trajectory(engine) {
  const auth = await engine.authorize({
    intentId: "intent-test-001",
    amount: 250,
    asset: "USDC",
    payee: "merchant-test-001",
    nonce: "nonce-test-001",
    issuedAt: NOW,
    expiresAt: NOW + 300,
  });
  const request = await engine.requestExecution({
    authorization: auth.record,
    target: "rail:settlement",
    calldataHash: "sha256:test-calldata",
    issuedAt: NOW + 10,
  });
  const observation = await engine.observe({
    request: request.record,
    source: "primary-rpc",
    observedAt: NOW + 20,
    issuedAt: NOW + 20,
  });
  return { auth, request, observation };
}

test("atomic log validates and appends, ignores duplicate, rejects conflicting signed replay", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "signer-1" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
    const { auth } = await trajectory(engine);
    const state = await engine.log.read();
    assert.equal(state.count, 3);
    assert.equal(state.records[0].seq, 0);
    assert.equal(state.records[1].previousHash, state.records[0].entryHash);

    const duplicate = await engine.log.append(auth.record);
    assert.equal(duplicate.status, "DUPLICATE_IGNORED");
    assert.equal(duplicate.duplicate, true);
    assert.equal((await engine.log.read()).count, 3);

    const conflicting = signer.signRecord({ ...auth.record, amount: auth.record.amount + 1 });
    await assert.rejects(
      () => engine.log.append(conflicting),
      (error) => error.code === "IDEMPOTENCY_CONFLICT"
    );
    assert.equal((await engine.log.read()).count, 3);
  });
});

test("unsigned or tampered record is refused before append when a key registry is configured", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "signer-1" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
    const auth = createAuthorization(signer, {
      intentId: "intent-unsigned",
      amount: 10,
      asset: "USDC",
      payee: "m",
      nonce: "n",
      issuedAt: NOW,
      expiresAt: NOW + 10,
    });
    const unsigned = { ...auth };
    delete unsigned.signature;
    await assert.rejects(() => engine.log.append(unsigned), (error) => error.code === "SIGNATURE_MISSING");
    const tampered = { ...auth, amount: 999 };
    await assert.rejects(() => engine.log.append(tampered), (error) => error.code === "SIGNATURE_INVALID");
    assert.equal((await engine.log.read()).count, 0);
  });
});

test("key rotation keeps old records valid before retirement and refuses after, revocation always refuses", () => {
  const oldSigner = createSigner({ keyId: "k-old" });
  const newSigner = createSigner({ keyId: "k-new" });
  const oldAuth = createAuthorization(oldSigner, {
    intentId: "intent-old",
    amount: 5,
    asset: "USDC",
    payee: "m",
    nonce: "old-n",
    issuedAt: 100,
    expiresAt: 200,
  });
  const rotated = new KeyRegistry([
    { ...oldSigner.registryEntry(), status: "RETIRED", retiredAt: 200 },
    newSigner.registryEntry(),
  ]);
  assert.equal(verifyRecordSignature(oldAuth, rotated).ok, true);
  assert.equal(verifyRecordSignature({ ...oldAuth, issuedAt: 300 }, rotated).code, "KEY_RETIRED");
  const lateSigned = createAuthorization(oldSigner, {
    intentId: "intent-late",
    amount: 5,
    asset: "USDC",
    payee: "m",
    nonce: "late-n",
    issuedAt: 300,
    expiresAt: 400,
  });
  assert.equal(verifyRecordSignature(lateSigned, rotated).code, "KEY_RETIRED");

  const revoked = new KeyRegistry([{ ...oldSigner.registryEntry(), status: "REVOKED" }]);
  assert.equal(verifyRecordSignature(oldAuth, revoked).code, "KEY_REVOKED");
  assert.equal(verifyRecordSignature(oldAuth, new KeyRegistry([newSigner.registryEntry()])).code, "KEY_UNKNOWN");

  const tampered = { ...oldAuth, payee: "attacker" };
  assert.equal(verifyRecordSignature(tampered, rotated).code, "SIGNATURE_INVALID");
});

test("proof-carrying bindings reject stale authorization, tampered fields and missing receipt", () => {
  const signer = createSigner({ keyId: "signer-bind" });
  const auth = createAuthorization(signer, {
    intentId: "intent-bind",
    amount: 42,
    asset: "USDC",
    payee: "merchant-bind",
    nonce: "bind-nonce",
    issuedAt: NOW,
    expiresAt: NOW + 10,
  });
  const request = createExecutionRequest(signer, {
    authorization: auth,
    target: "rail",
    calldataHash: "sha256:calldata",
    issuedAt: NOW + 5,
  });
  const observation = createObservation(signer, {
    request,
    outcome: "SUCCESS",
    source: "rpc",
    receiptId: "receipt-1",
    observedAt: NOW + 6,
    issuedAt: NOW + 6,
  });
  assert.equal(validateAuthorizationBinding(auth, request, observation).ok, true);
  assert.equal(recordDigest(auth), request.authorizationDigest);
  assert.equal(recordDigest(request), observation.requestDigest);

  assert.throws(
    () => createExecutionRequest(signer, { authorization: auth, target: "rail", calldataHash: "sha256:c", issuedAt: NOW + 11 }),
    (error) => error.code === "AUTHORIZATION_EXPIRED"
  );
  assert.throws(
    () => createObservation(signer, { request, outcome: "SUCCESS", source: "rpc", observedAt: NOW + 6 }),
    (error) => error.code === "FIELD_REQUIRED"
  );
  const badRequest = { ...request, payee: "attacker" };
  assert.equal(validateAuthorizationBinding(auth, badRequest, observation).ok, false);
  const badObservation = { ...observation, requestDigest: recordDigest(badRequest) };
  assert.equal(validateAuthorizationBinding(auth, request, badObservation).ok, false);
  const unknown = createObservation(signer, { request, source: "rpc", observedAt: NOW + 6 });
  assert.equal(unknown.outcome, "UNKNOWN");
  assert.equal(unknown.receiptId, null);
});

test("UNKNOWN resolution never defaults to success and requires distinct quorum evidence", () => {
  const signer = createSigner({ keyId: "signer-unknown" });
  const auth = createAuthorization(signer, {
    intentId: "intent-unknown",
    amount: 10,
    asset: "USDC",
    payee: "m",
    nonce: "n",
    issuedAt: NOW,
    expiresAt: NOW + 100,
  });
  const request = createExecutionRequest(signer, {
    authorization: auth,
    target: "rail",
    calldataHash: "sha256:c",
    issuedAt: NOW + 5,
  });
  const unknown = createUnknownState(signer, { request, source: "primary", observedAt: NOW + 6, issuedAt: NOW + 6 });

  const none = resolveUnknown({ unknownRecord: unknown, candidates: [], quorum: 2 });
  assert.equal(none.state, "STILL_UNKNOWN");
  assert.equal(none.neverDefaultedToSuccess, true);

  const oneSourceTwice = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r1" },
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r2" },
    ],
    quorum: 2,
  });
  assert.equal(oneSourceTwice.state, "STILL_UNKNOWN");
  assert.equal(oneSourceTwice.distinctSources, 1);

  const conflictingSameSource = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r1" },
      { source: "rpc-a", outcome: "FAILURE", receiptId: "r2" },
    ],
    quorum: 2,
  });
  assert.equal(conflictingSameSource.state, "CONTRADICTED");

  const conflictingSources = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r1" },
      { source: "rpc-b", outcome: "FAILURE", receiptId: "r2" },
    ],
    quorum: 2,
  });
  assert.equal(conflictingSources.state, "CONTRADICTED");

  const quorum = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r1" },
      { source: "rpc-b", outcome: "SUCCESS", receiptId: "r2" },
    ],
    quorum: 2,
  });
  assert.equal(quorum.state, "CONFIRMED_SUCCESS");
  assert.throws(
    () => createResolution(signer, { unknownRecord: unknown, resolution: none, issuedAt: NOW + 7 }),
    (error) => error.code === "RESOLUTION_NOT_TERMINAL"
  );
  const resolution = createResolution(signer, { unknownRecord: unknown, resolution: quorum, issuedAt: NOW + 8 });
  assert.equal(resolution.kind, "RESOLUTION");
  assert.equal(resolution.state, "CONFIRMED_SUCCESS");

  const failure = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      { source: "rpc-a", outcome: "FAILURE", receiptId: "r1" },
      { source: "rpc-b", outcome: "FAILURE", receiptId: "r2" },
    ],
    quorum: 2,
  });
  assert.equal(failure.state, "CONFIRMED_FAILURE");

  // CORE-SHIELD-001 CS-001: provisioned observer identities filter quorum.
  const untrusted = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      { source: "rpc-a", outcome: "SUCCESS", receiptId: "r1" },
      { source: "rogue", outcome: "SUCCESS", receiptId: "r2" },
    ],
    quorum: 2,
    trustedSources: ["rpc-a", "rpc-b"],
  });
  assert.equal(untrusted.state, "STILL_UNKNOWN");
  assert.equal(untrusted.successSources, 1);
  assert.equal(untrusted.sourceIndependence, "CALLER_PROVISIONED_REGISTRY");
  assert.ok(untrusted.errors.some((e) => e.code === "CANDIDATE_SOURCE_UNTRUSTED"));
  assert.equal(none.sourceIndependence, "UNVERIFIED_SOURCE_LABELS");
  assert.throws(
    () => resolveUnknown({ unknownRecord: unknown, candidates: [], quorum: 2, trustedSources: "rpc-a" }),
    (error) => error.code === "TRUSTED_SOURCES_INVALID"
  );
});

test("crash recovery removes orphan temp files, returns intact chain, and fails closed on corrupt log", async () => {
  await withDir(async (dir) => {
    const logPath = join(dir, "log.json");
    const signer = createSigner({ keyId: "signer-recover" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: logPath, signer, keyRegistry: registry, now: () => NOW });
    await trajectory(engine);
    writeFileSync(join(dir, ".log.json.tmp.999.deadbeef"), "{\"half\":", "utf8");
    const recovered = await recoverAtomicLog(logPath, { keyRegistry: registry });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.status, "RECOVERED");
    assert.equal(recovered.count, 3);
    assert.equal(recovered.cleanedTempFiles, 1);
    assert.equal(readdirSync(dir).some((name) => name.includes(".tmp.")), false);

    writeFileSync(logPath, "{\"protocol\":\"CG-ET/1:EVIDENCE-LOG\",\"records\":[", "utf8");
    const corrupt = await recoverAtomicLog(logPath, { keyRegistry: registry });
    assert.equal(corrupt.ok, false);
    assert.equal(corrupt.status, "LOG_CORRUPT");
  });
});

test("evidence chain verification detects gaps, hash tamper and duplicate keys", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "signer-chain" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
    await trajectory(engine);
    const state = await engine.log.read();
    assert.equal(verifyEvidenceChain(state.records, { keyRegistry: registry }).ok, true);

    const gap = JSON.parse(JSON.stringify(state.records));
    gap[1].seq = 2;
    assert.equal(verifyEvidenceChain(gap, { keyRegistry: registry }).ok, false);

    const hashTamper = JSON.parse(JSON.stringify(state.records));
    hashTamper[0].record.amount = 999;
    const hashCheck = verifyEvidenceChain(hashTamper, { keyRegistry: registry });
    assert.equal(hashCheck.ok, false);
    assert.ok(hashCheck.errors.some((e) => e.code === "ENTRY_HASH_MISMATCH" || e.code === "SIGNATURE_INVALID"));

    const duplicate = JSON.parse(JSON.stringify(state.records));
    duplicate.push({ ...duplicate[0], seq: 3, previousHash: duplicate[2].entryHash });
    duplicate[3].entryHash = computeEntryHash(3, duplicate[2].entryHash, duplicate[3].record);
    assert.ok(verifyEvidenceChain(duplicate, { keyRegistry: registry }).errors.some((e) => e.code === "REPLAY_DUPLICATE"));
  });
});

test("bundle verification accepts a valid trajectory and rejects tamper, rollback, revocation and reference breaks", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "signer-bundle" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
    const { observation } = await trajectory(engine);
    const resolved = await engine.resolveUnknown({
      unknownRecord: observation.record,
      candidates: [
        { source: "rpc-a", outcome: "SUCCESS", receiptId: "r1" },
        { source: "rpc-b", outcome: "SUCCESS", receiptId: "r2" },
      ],
      quorum: 2,
      issuedAt: NOW + 30,
    });
    assert.equal(resolved.status, "CONFIRMED_SUCCESS");

    const bundle = await engine.exportBundle({ issuedAt: NOW + 40 });
    const valid = verifyBundle(bundle);
    assert.equal(valid.ok, true, JSON.stringify(valid.errors));
    assert.equal(valid.verdict, "VALID_EVIDENCE_CHAIN");
    assert.equal(valid.checks.proofCarrying, true);
    assert.equal(valid.checks.continuity, true);
    assert.equal(valid.checks.unknownSemantics, true);
    assert.equal(valid.boundaries.networkCall, "NOT_PERFORMED");

    // CORE-SHIELD-001 CS-003 / CS-004: fail closed without a checkpoint and pin trust roots.
    const noCheckpoint = verifyContinuity([]);
    assert.equal(noCheckpoint.ok, false);
    assert.equal(noCheckpoint.checked, false);
    assert.ok(noCheckpoint.errors.some((e) => e.code === "CONTINUITY_CHECKPOINT_REQUIRED"));
    const pinned = verifyBundle(bundle, { trustedKeyRegistry: bundle.keyRegistry });
    assert.equal(pinned.ok, true);
    assert.equal(pinned.checks.trustAnchor, true);
    assert.equal(verifyBundle(bundle, { requireTrustedRegistry: true }).ok, false);
    const otherPinned = { protocol: "CG-ET/1:KEY-REGISTRY", version: 1, keys: [{ ...bundle.keyRegistry.keys[0], publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n" }] };
    const mismatchBundle = verifyBundle(bundle, { trustedKeyRegistry: otherPinned });
    assert.equal(mismatchBundle.ok, false);
    assert.ok(mismatchBundle.errors.some((e) => e.code === "TRUSTED_KEY_MISMATCH"));

    const tampered = JSON.parse(JSON.stringify(bundle));
    tampered.records[0].record.payee = "attacker";
    assert.equal(verifyBundle(tampered).ok, false);

    const rollback = JSON.parse(JSON.stringify(bundle));
    rollback.records = rollback.records.slice(0, 2);
    const rollbackCheck = verifyBundle(rollback);
    assert.equal(rollbackCheck.ok, false);
    assert.ok(rollbackCheck.errors.some((e) => e.code === "ROLLBACK_OR_TRUNCATION"));

    const forked = JSON.parse(JSON.stringify(bundle));
    forked.checkpoint.head = "sha256:forged-head";
    assert.equal(verifyBundle(forked).ok, false);

    const revoked = JSON.parse(JSON.stringify(bundle));
    revoked.keyRegistry.keys[0].status = "REVOKED";
    assert.equal(verifyBundle(revoked).checks.signatures, false);
    assert.equal(verifyBundle(revoked).ok, false);

    const brokenReference = JSON.parse(JSON.stringify(bundle));
    brokenReference.records[1].record.authorizationDigest = "sha256:missing";
    assert.equal(verifyBundle(brokenReference).ok, false);

    const empty = { ...bundle, records: [] };
    assert.equal(verifyBundle(empty).ok, false);

    // CORE-SHIELD-001 conditional pilot assumptions (replay, identity, authority,
    // settlement evidence and trust anchors) hold together on the current code.
    const pilot = await runPilotAssumptionsCheck();
    assert.equal(pilot.ok, true, JSON.stringify(pilot.gates.filter((gate) => !gate.ok)));
    assert.deepEqual(pilot.gates.map((gate) => gate.id), ["A1", "A2", "A3", "A4", "A5"]);
  });
});

test("standalone verifier agrees with package verifier and CLI exits by verdict", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "signer-independent" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
    await trajectory(engine);
    const bundle = await engine.exportBundle({ issuedAt: NOW + 40 });
    const packageResult = verifyBundle(bundle);
    const standaloneResult = verifyBundleStandalone(bundle);
    assert.equal(packageResult.ok, true);
    assert.equal(standaloneResult.ok, packageResult.ok);
    assert.equal(standaloneResult.verdict, packageResult.verdict);

    const tampered = JSON.parse(JSON.stringify(bundle));
    tampered.records[0].record.amount = 1;
    assert.equal(verifyBundle(tampered).ok, false);
    assert.equal(verifyBundleStandalone(tampered).ok, false);

    const truncated = JSON.parse(JSON.stringify(bundle));
    truncated.records = truncated.records.slice(0, 1);
    assert.equal(verifyBundle(truncated).ok, false);
    assert.equal(verifyBundleStandalone(truncated).ok, false);

    const validPath = join(dir, "valid.json");
    const badPath = join(dir, "bad.json");
    writeFileSync(validPath, JSON.stringify(bundle), "utf8");
    writeFileSync(badPath, JSON.stringify(tampered), "utf8");
    const cli = spawnSync(process.execPath, ["packages/execution-trust/verify-cli.mjs", "--bundle", validPath], { encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(JSON.parse(cli.stdout).ok, true);
    const cliBad = spawnSync(process.execPath, ["packages/execution-trust/verify-cli.mjs", "--bundle", badPath], { encoding: "utf8" });
    assert.equal(cliBad.status, 1);
    assert.equal(JSON.parse(cliBad.stdout).ok, false);
  });
});

test("distributed replay fence fails closed on divergence and rejects duplicate/conflict", async () => {
  await withDir(async (dir) => {
    const shards = [join(dir, "shard-a.json"), join(dir, "shard-b.json"), join(dir, "shard-c.json")];
    const fence = new DistributedReplayFence(shards);
    const first = await fence.claim({ intentId: "intent-replay", digest: "sha256:claim-a", now: 1 });
    assert.equal(first.status, "ACCEPTED");
    assert.equal(first.executionAllowed, true);
    assert.equal((await fence.claim({ intentId: "intent-replay", digest: "sha256:claim-a", now: 2 })).status, "REPLAY_DUPLICATE");
    assert.equal((await fence.claim({ intentId: "intent-replay", digest: "sha256:claim-b", now: 3 })).status, "CONFLICT");

    // Simulate a crashed writer that reached only one shard.
    const divergedShards = [join(dir, "div-a.json"), join(dir, "div-b.json"), join(dir, "div-c.json")];
    writeFileSync(divergedShards[0], JSON.stringify({ protocol: "CG-ET/1:REPLAY-SHARD", version: 1, claims: [{ intentId: "intent-div", digest: "sha256:div", claimedAt: 1 }] }), "utf8");
    writeFileSync(divergedShards[1], JSON.stringify({ protocol: "CG-ET/1:REPLAY-SHARD", version: 1, claims: [] }), "utf8");
    writeFileSync(divergedShards[2], JSON.stringify({ protocol: "CG-ET/1:REPLAY-SHARD", version: 1, claims: [] }), "utf8");
    const divFence = new DistributedReplayFence(divergedShards);
    const inconsistent = await divFence.claim({ intentId: "intent-div", digest: "sha256:div", now: 2 });
    assert.equal(inconsistent.status, "INCONSISTENT");
    assert.equal(inconsistent.executionAllowed, false);
    const repaired = await divFence.repair({ intentId: "intent-div" });
    assert.equal(repaired.status, "REPAIRED");
    assert.equal((await divFence.claim({ intentId: "intent-div", digest: "sha256:div", now: 3 })).status, "REPLAY_DUPLICATE");

    const concurrentShards = [join(dir, "c-a.json"), join(dir, "c-b.json")];
    const concurrent = new DistributedReplayFence(concurrentShards);
    const results = await Promise.all([
      concurrent.claim({ intentId: "intent-concurrent", digest: "sha256:one", now: 1 }),
      concurrent.claim({ intentId: "intent-concurrent", digest: "sha256:two", now: 2 }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["ACCEPTED", "CONFLICT"]);

    // CORE-SHIELD-001 CS-002: a retained anchor turns total state loss into a fail-closed result.
    const anchorPath = join(dir, "replay-anchor.json");
    const anchoredShards = [join(dir, "an-a.json"), join(dir, "an-b.json")];
    const anchored = new DistributedReplayFence(anchoredShards, { anchorPath });
    assert.equal((await anchored.claim({ intentId: "intent-anchor", digest: "sha256:anchor", now: 1 })).status, "ACCEPTED");
    for (const shard of anchoredShards) rmSync(shard, { force: true });
    const lossFence = new DistributedReplayFence(anchoredShards, { anchorPath });
    const lost = await lossFence.claim({ intentId: "intent-anchor", digest: "sha256:anchor", now: 2 });
    assert.equal(lost.status, "INCONSISTENT");
    assert.equal(lost.code, "STATE_ROLLBACK");
    assert.equal(lost.executionAllowed, false);
    const newAfterLoss = await lossFence.claim({ intentId: "intent-new", digest: "sha256:new", now: 3 });
    assert.equal(newAfterLoss.executionAllowed, false);
  });
});
