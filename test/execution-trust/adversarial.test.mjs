import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  canonicalJson,
  createSigner,
  KeyRegistry,
  verifyRecordSignature,
  createAuthorization,
  createExecutionRequest,
  createObservation,
  createUnknownState,
  createResolution,
  resolveUnknown,
  recordDigest,
  validateRequestBinding,
  createEngine,
  createCheckpoint,
  verifyBundle,
  verifyEvidenceChain,
  computeEntryHash,
  GENESIS_HASH,
  AtomicEvidenceLog,
  recoverAtomicLog,
  DistributedReplayFence,
  startTrustServer,
  RECORD_SCHEMA,
} from "../../packages/execution-trust/index.mjs";
import { verifyBundleStandalone } from "../../examples/execution-trust/verify-bundle.mjs";

const NOW = 1_700_000_000;

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-adv-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function freshEngine(dir, signer, registry) {
  return createEngine({
    filePath: join(dir, "log.json"),
    signer,
    keyRegistry: registry,
    now: () => NOW,
  });
}

async function baseTrajectory(dir, keyId = "adv-signer") {
  const signer = createSigner({ keyId });
  const registry = new KeyRegistry([signer.registryEntry()]);
  const engine = freshEngine(dir, signer, registry);
  const auth = await engine.authorize({
    intentId: "adv-intent-001",
    amount: 100,
    asset: "USDC",
    payee: "merchant-adv",
    nonce: "adv-nonce-001",
    issuedAt: NOW,
    expiresAt: NOW + 300,
  });
  const request = await engine.requestExecution({
    authorization: auth.record,
    target: "rail:settlement",
    calldataHash: "sha256:adv-calldata",
    issuedAt: NOW + 10,
  });
  return { signer, registry, engine, auth: auth.record, request: request.record };
}

function bundleFromRecords(signer, registry, records, issuedAt = NOW + 500) {
  let previousHash = GENESIS_HASH;
  const entries = records.map((record, seq) => {
    const entryHash = computeEntryHash(seq, previousHash, record);
    const entry = { seq, previousHash, record, entryHash };
    previousHash = entryHash;
    return entry;
  });
  return {
    protocol: "CG-ET/1:BUNDLE",
    version: 1,
    keyRegistry: registry.toJSON(),
    records: entries,
    checkpoint: createCheckpoint(signer, entries, { issuedAt }),
  };
}

test("signed request that violates authorization binding is rejected by both verifiers", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "req-attack-signer" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const cases = [
      { name: "amount", patch: { amount: 999 }, code: "REQUEST_BINDING_MISMATCH" },
      { name: "payee", patch: { payee: "attacker-payee" }, code: "REQUEST_BINDING_MISMATCH" },
      { name: "expired", patch: { issuedAt: NOW + 301 }, code: "AUTHORIZATION_EXPIRED" },
    ];
    for (const item of cases) {
      const caseDir = join(dir, item.name);
      mkdirSync(caseDir, { recursive: true });
      const engine = freshEngine(caseDir, signer, registry);
      const auth = await engine.authorize({
        intentId: `intent-${item.name}`,
        amount: 100,
        asset: "USDC",
        payee: "merchant",
        nonce: `nonce-${item.name}`,
        issuedAt: NOW,
        expiresAt: NOW + 300,
      });
      const base = createExecutionRequest(signer, {
        authorization: auth.record,
        target: "rail:settlement",
        calldataHash: "sha256:calldata",
        issuedAt: NOW + 10,
      });
      const forged = signer.signRecord({
        ...base,
        ...item.patch,
        idempotencyKey: `attack-request-${item.name}`,
      });
      assert.equal(validateRequestBinding(auth.record, forged).ok, false, item.name);
      const appended = await engine.log.append(forged);
      assert.equal(appended.status, "APPENDED", item.name);
      const bundle = await engine.exportBundle({ issuedAt: NOW + 400 });
      const packageResult = verifyBundle(bundle);
      const standaloneResult = verifyBundleStandalone(bundle);
      assert.equal(packageResult.ok, false, `${item.name}: ${JSON.stringify(packageResult.errors)}`);
      assert.equal(standaloneResult.ok, false, `${item.name}: ${JSON.stringify(standaloneResult.errors)}`);
      assert.ok(packageResult.errors.some((e) => e.code === item.code), `package ${item.name}`);
      assert.ok(standaloneResult.errors.some((e) => e.code === item.code), `standalone ${item.name}`);
    }
  });
});

test("signed resolution is rejected when bindings or quorum counts are forged", async () => {
  await withDir(async (dir) => {
    const scenarios = [
      { name: "intent", field: "intentId", value: "attacker-intent", code: "RESOLUTION_INTENT_MISMATCH" },
      { name: "request", field: "requestId", value: "attacker-request", code: "RESOLUTION_REQUEST_MISMATCH" },
      { name: "quorum", forgedCounts: true, code: "QUORUM_NOT_MET" },
    ];
    for (const item of scenarios) {
      const caseDir = join(dir, item.name);
      mkdirSync(caseDir, { recursive: true });
      const signer = createSigner({ keyId: `res-attack-${item.name}` });
      const registry = new KeyRegistry([signer.registryEntry()]);
      const engine = freshEngine(caseDir, signer, registry);
      const auth = await engine.authorize({
        intentId: `intent-${item.name}`,
        amount: 50,
        asset: "USDC",
        payee: "merchant",
        nonce: `nonce-${item.name}`,
        issuedAt: NOW,
        expiresAt: NOW + 300,
      });
      const request = await engine.requestExecution({
        authorization: auth.record,
        target: "rail",
        calldataHash: "sha256:c",
        issuedAt: NOW + 5,
      });
      const observation = await engine.observe({
        request: request.record,
        source: "primary",
        observedAt: NOW + 10,
        issuedAt: NOW + 10,
      });
      let resolutionRecord;
      if (item.forgedCounts) {
        resolutionRecord = createResolution(signer, {
          unknownRecord: observation.record,
          resolution: {
            state: "CONFIRMED_SUCCESS",
            unknownDigest: recordDigest(observation.record),
            reason: "FORGED_WITHOUT_QUORUM",
            quorum: 2,
            evidenceCount: 1,
            distinctSources: 1,
          },
          issuedAt: NOW + 20,
        });
      } else {
        const decision = resolveUnknown({
          unknownRecord: observation.record,
          candidates: [
            { source: "rpc-a", outcome: "SUCCESS", receiptId: "r1" },
            { source: "rpc-b", outcome: "SUCCESS", receiptId: "r2" },
          ],
          quorum: 2,
        });
        const original = createResolution(signer, {
          unknownRecord: observation.record,
          resolution: decision,
          issuedAt: NOW + 20,
        });
        resolutionRecord = signer.signRecord({
          ...original,
          [item.field]: item.value,
          idempotencyKey: `attack-resolution-${item.name}`,
        });
      }
      assert.equal((await engine.log.append(resolutionRecord)).status, "APPENDED", item.name);
      const bundle = await engine.exportBundle({ issuedAt: NOW + 40 });
      const packageResult = verifyBundle(bundle);
      const standaloneResult = verifyBundleStandalone(bundle);
      assert.equal(packageResult.ok, false, `${item.name}: ${JSON.stringify(packageResult.errors)}`);
      assert.equal(standaloneResult.ok, false, `${item.name}: ${JSON.stringify(standaloneResult.errors)}`);
      assert.ok(packageResult.errors.some((e) => e.code === item.code), `package ${item.name}`);
      assert.ok(standaloneResult.errors.some((e) => e.code === item.code), `standalone ${item.name}`);
    }
  });
});

test("signed records with wrong or missing schema are rejected by both verifiers", async () => {
  await withDir(async (dir) => {
    for (const [name, schema] of [["wrong", "attacker.record/9"], ["missing", undefined]]) {
      const caseDir = join(dir, name);
      mkdirSync(caseDir, { recursive: true });
      const signer = createSigner({ keyId: `schema-${name}` });
      const registry = new KeyRegistry([signer.registryEntry()]);
      const engine = freshEngine(caseDir, signer, registry);
      const auth = createAuthorization(signer, {
        intentId: `schema-intent-${name}`,
        amount: 10,
        asset: "USDC",
        payee: "merchant",
        nonce: `schema-nonce-${name}`,
        issuedAt: NOW,
        expiresAt: NOW + 100,
      });
      const { signature: _signature, ...payload } = auth;
      if (schema === undefined) delete payload.schema;
      else payload.schema = schema;
      const badRecord = signer.signRecord({ ...payload, idempotencyKey: `attack-schema-${name}` });
      assert.equal((await engine.log.append(badRecord)).status, "APPENDED");
      const bundle = await engine.exportBundle({ issuedAt: NOW + 200 });
      const packageResult = verifyBundle(bundle);
      const standaloneResult = verifyBundleStandalone(bundle);
      assert.equal(packageResult.ok, false, name);
      assert.equal(standaloneResult.ok, false, name);
      assert.ok(packageResult.errors.some((e) => e.code === "RECORD_SCHEMA_INVALID"), `package ${name}`);
      assert.ok(standaloneResult.errors.some((e) => e.code === "RECORD_SCHEMA_INVALID"), `standalone ${name}`);
    }
  });
});

test("standalone verifier rejects unknown key lifecycle status just like the package verifier", async () => {
  await withDir(async (dir) => {
    const { engine } = await baseTrajectory(dir, "key-status-signer");
    const bundle = await engine.exportBundle({ issuedAt: NOW + 40 });
    const mutated = JSON.parse(JSON.stringify(bundle));
    mutated.keyRegistry.keys[0].status = "SUSPENDED";
    const packageResult = verifyBundle(mutated);
    const standaloneResult = verifyBundleStandalone(mutated);
    assert.equal(packageResult.ok, false);
    assert.equal(standaloneResult.ok, false);
    assert.ok(packageResult.errors.some((e) => e.code === "KEY_REGISTRY_INVALID"));
    assert.ok(standaloneResult.errors.some((e) => e.code === "KEY_STATUS_INVALID"));
  });
});

test("malformed signature and duplicate idempotency key in a signed bundle fail closed", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "bundle-attack-signer" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const base = {
      schema: RECORD_SCHEMA,
      kind: "AUTHORIZATION",
      asset: "USDC",
      payee: "merchant",
      policyVersion: "execution-trust-policy-v1",
      expiresAt: NOW + 100,
      issuedAt: NOW,
    };
    const first = signer.signRecord({
      ...base,
      intentId: "dup-1",
      authorizationId: "auth-1",
      amount: 1,
      nonce: "n1",
      idempotencyKey: "same-idempotency-key",
    });
    const second = signer.signRecord({
      ...base,
      intentId: "dup-2",
      authorizationId: "auth-2",
      amount: 2,
      nonce: "n2",
      idempotencyKey: "same-idempotency-key",
    });
    const duplicateBundle = bundleFromRecords(signer, registry, [first, second]);
    for (const result of [verifyBundle(duplicateBundle), verifyBundleStandalone(duplicateBundle)]) {
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.code === "REPLAY_DUPLICATE"));
    }

    const valid = createAuthorization(signer, {
      intentId: "malformed-sig-intent",
      amount: 10,
      asset: "USDC",
      payee: "merchant",
      nonce: "n3",
      issuedAt: NOW,
      expiresAt: NOW + 100,
    });
    const malformed = { ...valid, signature: { ...valid.signature, value: "AA" } };
    const malformedBundle = bundleFromRecords(signer, registry, [malformed]);
    for (const result of [verifyBundle(malformedBundle), verifyBundleStandalone(malformedBundle)]) {
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.code.startsWith("SIGNATURE")));
    }
  });
});

test("COREGUARD_REQUIRE_FLOCK=1 refuses directory fallback when the lock helper is missing", async () => {
  if (process.platform === "win32") return;
  await withDir(async (dir) => {
    const lockPath = join(dir, "required.lock");
    const moduleUrl = new URL("../../packages/execution-trust/lock.mjs", import.meta.url).href;
    const script = `
      import { acquireFileLock } from ${JSON.stringify(moduleUrl)};
      try {
        const lock = await acquireFileLock(${JSON.stringify(lockPath)}, { timeoutMs: 1500 });
        console.log(JSON.stringify({ ok: true, kind: lock.kind }));
        await lock.release();
      } catch (error) {
        console.log(JSON.stringify({ ok: false, code: error.code, message: error.message }));
        process.exitCode = 1;
      }
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        COREGUARD_REQUIRE_FLOCK: "1",
        COREGUARD_PYTHON: join(dir, "missing-python-binary"),
      },
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const parsed = JSON.parse(result.stdout.trim());
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, "FLOCK_REQUIRED");
  });
});

test("directory fallback still serializes concurrent multi-process appends when flock is unavailable", async () => {
  if (process.platform === "win32") return;
  await withDir(async (dir) => {
    const logPath = join(dir, "fallback-log.json");
    const runWorker = (workerId, perWorker) =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["test/execution-trust/append-worker.mjs", logPath, workerId, String(perWorker), "unique"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              COREGUARD_PYTHON: join(dir, "missing-python-binary"),
              COREGUARD_REQUIRE_FLOCK: "",
            },
            stdio: ["ignore", "pipe", "pipe"],
          }
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
        child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
        child.on("error", reject);
        child.on("exit", (code) => {
          if (code !== 0) return reject(new Error(`fallback worker ${workerId} exited ${code}: ${stderr}`));
          resolve(JSON.parse(stdout.trim()));
        });
      });
    const results = await Promise.all([runWorker("f0", 4), runWorker("f1", 4)]);
    for (const result of results) {
      assert.equal(result.statuses.length, 4);
      assert.ok(result.statuses.every((status) => status === "APPENDED"), JSON.stringify(result));
    }
    const log = new AtomicEvidenceLog(logPath);
    const state = await log.read();
    assert.equal(state.count, 8);
    assert.equal(verifyEvidenceChain(state.records, { requireSignatures: false }).ok, true);
  });
});

test("distributed replay fence rejects aliased shard paths, duplicate shard claims and corrupt shards", async () => {
  await withDir(async (dir) => {
    const canonical = join(dir, "shard.json");
    assert.throws(
      () => new DistributedReplayFence([canonical, `${dir}/nested/../shard.json`]),
      (error) => error.code === "SHARDS_DUPLICATE"
    );

    const a = join(dir, "dup-a.json");
    const b = join(dir, "dup-b.json");
    const claim = { intentId: "dup-intent", digest: "sha256:same", claimedAt: 1 };
    writeFileSync(a, JSON.stringify({ protocol: "CG-ET/1:REPLAY-SHARD", version: 1, claims: [claim, claim] }), "utf8");
    writeFileSync(b, JSON.stringify({ protocol: "CG-ET/1:REPLAY-SHARD", version: 1, claims: [claim] }), "utf8");
    const duplicateFence = new DistributedReplayFence([a, b]);
    const duplicate = await duplicateFence.claim({ intentId: "dup-intent", digest: "sha256:same", now: 2 });
    assert.equal(duplicate.status, "INCONSISTENT");
    assert.equal(duplicate.executionAllowed, false);

    const corrupt = join(dir, "corrupt.json");
    const clean = join(dir, "clean.json");
    writeFileSync(corrupt, "{not-json", "utf8");
    writeFileSync(clean, JSON.stringify({ protocol: "CG-ET/1:REPLAY-SHARD", version: 1, claims: [] }), "utf8");
    const corruptFence = new DistributedReplayFence([corrupt, clean]);
    await assert.rejects(
      () => corruptFence.claim({ intentId: "new-intent", digest: "sha256:new", now: 1 }),
      (error) => error.code === "SHARD_CORRUPT"
    );
  });
});

test("UNKNOWN resolver rejects invalid quorum values and ignores malformed/non-decisive candidates", () => {
  const signer = createSigner({ keyId: "unknown-attack-signer" });
  const auth = createAuthorization(signer, {
    intentId: "unknown-attack-intent",
    amount: 10,
    asset: "USDC",
    payee: "merchant",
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
  for (const quorum of [0, -1, 1.5, NaN, Infinity, "2", null]) {
    assert.throws(
      () => resolveUnknown({ unknownRecord: unknown, candidates: [], quorum }),
      (error) => error.code === "QUORUM_INVALID",
      String(quorum)
    );
  }
  const resolution = resolveUnknown({
    unknownRecord: unknown,
    candidates: [
      null,
      { source: "", outcome: "SUCCESS", receiptId: "r-empty-source" },
      { source: "s1", outcome: "UNKNOWN" },
      { source: "s2", outcome: "SUCCESS", receiptId: "" },
      { source: "s3", outcome: "SUCCESS", receiptId: "r-valid" },
    ],
    quorum: 2,
  });
  assert.equal(resolution.state, "STILL_UNKNOWN");
  assert.equal(resolution.successSources, 1);
  assert.ok(resolution.errors.some((e) => e.code === "CANDIDATE_INVALID"));
  assert.ok(resolution.errors.some((e) => e.code === "CANDIDATE_SOURCE_MISSING"));
  assert.ok(resolution.errors.some((e) => e.code === "CANDIDATE_RECEIPT_MISSING"));
  assert.throws(
    () => resolveUnknown({ unknownRecord: auth, candidates: [], quorum: 2 }),
    (error) => error.code === "UNKNOWN_RECORD_REQUIRED"
  );
});

test("atomic log refuses append and recovery on corrupt or hash-tampered on-disk logs", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "corrupt-log-signer" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const auth = createAuthorization(signer, {
      intentId: "corrupt-append-intent",
      amount: 10,
      asset: "USDC",
      payee: "merchant",
      nonce: "n",
      issuedAt: NOW,
      expiresAt: NOW + 100,
    });

    const corruptDir = join(dir, "corrupt");
    mkdirSync(corruptDir, { recursive: true });
    const corruptPath = join(corruptDir, "log.json");
    writeFileSync(corruptPath, "{\"protocol\":\"CG-ET/1:EVIDENCE-LOG\",\"records\":[", "utf8");
    const corruptEngine = freshEngine(corruptDir, signer, registry);
    await assert.rejects(() => corruptEngine.log.append(auth), (error) => error.code === "LOG_CORRUPT");
    const recovered = await recoverAtomicLog(corruptPath, { keyRegistry: registry });
    assert.equal(recovered.ok, false);
    assert.equal(recovered.status, "LOG_CORRUPT");

    const tamperedDir = join(dir, "tampered");
    mkdirSync(tamperedDir, { recursive: true });
    const tamperedEngine = freshEngine(tamperedDir, signer, registry);
    await tamperedEngine.log.append(auth);
    const tamperedPath = join(tamperedDir, "log.json");
    const state = JSON.parse(readFileSync(tamperedPath, "utf8"));
    state.records[0].entryHash = "sha256:deadbeef";
    writeFileSync(tamperedPath, JSON.stringify(state), "utf8");
    const second = createAuthorization(signer, {
      intentId: "tampered-second-intent",
      amount: 11,
      asset: "USDC",
      payee: "merchant",
      nonce: "n2",
      issuedAt: NOW,
      expiresAt: NOW + 100,
    });
    await assert.rejects(() => tamperedEngine.log.append(second), (error) => error.code === "LOG_CORRUPT");
    await assert.rejects(() => tamperedEngine.log.read(), (error) => error.code === "LOG_CORRUPT");
  });
});

test("local HTTP API blocks oversized bodies and prototype-pollution payloads without corrupting state", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "http-attack-signer" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = freshEngine(dir, signer, registry);
    const started = await startTrustServer({ engine });
    try {
      let blocked = false;
      try {
        const response = await fetch(`${started.url}/v1/authorize`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ padding: "x".repeat(1024 * 1024 + 64) }),
        });
        blocked = response.status === 400;
        await response.text().catch(() => {});
      } catch {
        blocked = true;
      }
      assert.equal(blocked, true);
      assert.equal((await engine.log.read()).count, 0);

      const raw = `{"__proto__":{"polluted":true},"intentId":"proto-intent","amount":1,"asset":"USDC","payee":"merchant","nonce":"proto-nonce","issuedAt":${NOW},"expiresAt":${NOW + 100}}`;
      const polluteResponse = await fetch(`${started.url}/v1/authorize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      });
      assert.equal(polluteResponse.status, 201);
      assert.equal(Object.prototype.polluted, undefined);
      assert.equal((await engine.log.read()).count, 1);
      const bundle = await engine.exportBundle({ issuedAt: NOW + 200 });
      assert.equal(verifyBundle(bundle).ok, true);
    } finally {
      await started.close();
    }
  });
});

test("canonical JSON rejects non-finite numbers and malformed signature values fail closed", () => {
  assert.throws(() => canonicalJson({ amount: Infinity }), (error) => error.code === "NON_FINITE_NUMBER");
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));
  const signer = createSigner({ keyId: "malformed-sig-signer" });
  const registry = new KeyRegistry([signer.registryEntry()]);
  const auth = createAuthorization(signer, {
    intentId: "malformed-sig-intent",
    amount: 1,
    asset: "USDC",
    payee: "merchant",
    nonce: "n",
    issuedAt: NOW,
    expiresAt: NOW + 10,
  });
  for (const value of ["not-base64!", "", "AA", "x".repeat(1000)]) {
    const result = verifyRecordSignature({ ...auth, signature: { ...auth.signature, value } }, registry);
    assert.equal(result.ok, false, `value=${value.slice(0, 12)}`);
  }
  assert.equal(
    verifyRecordSignature({ ...auth, signature: { ...auth.signature, alg: "RSA" } }, registry).code,
    "SIGNATURE_ALG_UNSUPPORTED"
  );
  assert.equal(verifyRecordSignature(null, registry).code, "RECORD_INVALID");
  assert.equal(verifyRecordSignature(auth, null).code, "REGISTRY_INVALID");
});
