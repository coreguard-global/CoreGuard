import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  attachTimestampProof,
  createEngine,
  createSigner,
  createTimestampProof,
  createWitnessRegistry,
  createWitnessSigner,
  KeyRegistry,
  verifyBundle,
  verifyTimestampProof,
  verifyWitnessReceipt,
  WitnessRegistry,
} from "../../packages/execution-trust/index.mjs";
import { verifyBundleStandalone, verifyTimestampProofStandalone } from "../../examples/execution-trust/verify-bundle.mjs";

const NOW = 1_700_000_000;
const ISSUED_AT = NOW + 50;
const EXPIRES_AT = NOW + 200;

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-timestamp-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

async function makeBundle(dir) {
  const signer = createSigner({ keyId: "signer-ts-1" });
  const registry = new KeyRegistry([signer.registryEntry()]);
  const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
  const auth = await engine.authorize({
    intentId: "intent-ts-001",
    amount: 250,
    asset: "USDC",
    payee: "merchant-ts-001",
    nonce: "nonce-ts-001",
    issuedAt: NOW,
    expiresAt: NOW + 300,
  });
  const request = await engine.requestExecution({
    authorization: auth.record,
    target: "rail:settlement",
    calldataHash: "sha256:ts-calldata",
    issuedAt: NOW + 10,
  });
  await engine.observe({
    request: request.record,
    source: "primary-rpc",
    observedAt: NOW + 20,
    issuedAt: NOW + 20,
  });
  return engine.exportBundle({ issuedAt: NOW + 40 });
}

function makeWitnesses(count = 3) {
  const witnesses = [];
  for (let i = 1; i <= count; i++) {
    witnesses.push(createWitnessSigner({ witnessId: `witness-${i}`, keyId: `witness-key-${i}` }));
  }
  return witnesses;
}

function setupProof(overrides = {}) {
  const witnesses = makeWitnesses(3);
  const registry = createWitnessRegistry(witnesses.map((w) => w.registryEntry()));
  const signers = overrides.signers ?? witnesses.slice(0, 2);
  return { witnesses, registry, signers };
}

async function withProof(fn) {
  return withDir(async (dir) => {
    const bundle = await makeBundle(dir);
    const { witnesses, registry } = setupProof();
    const proof = createTimestampProof({
      checkpoint: bundle.checkpoint,
      registry,
      witnesses: witnesses.slice(0, 2),
      issuedAt: ISSUED_AT,
      expiresAt: EXPIRES_AT,
      required: 2,
    });
    return fn({ dir, bundle, witnesses, registry, proof });
  });
}

test("valid threshold timestamp proof verifies in package and standalone and attaches to a bundle", async () => {
  await withProof(async ({ bundle, registry, proof }) => {
    const direct = verifyTimestampProof(proof, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT });
    assert.equal(direct.ok, true);
    assert.equal(direct.verdict, "VALID_TIMESTAMP_PROOF");
    assert.deepEqual(direct.acceptedWitnessIds, ["witness-1", "witness-2"]);
    assert.equal(direct.required, 2);
    assert.equal(direct.fresh, true);
    assert.equal(direct.boundaries.networkCall, "NOT_PERFORMED");

    const standalone = verifyTimestampProofStandalone(proof, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT });
    assert.equal(standalone.ok, true);
    assert.deepEqual(standalone.acceptedWitnessIds, direct.acceptedWitnessIds);
    assert.equal(standalone.verdict, direct.verdict);

    const withProofBundle = attachTimestampProof(bundle, proof);
    assert.equal(bundle.timestampProof, undefined, "attach must not mutate the input bundle");
    const packaged = verifyBundle(withProofBundle, { now: ISSUED_AT });
    assert.equal(packaged.ok, true);
    assert.equal(packaged.checks.timestamp, true);
    assert.equal(packaged.timestamp.ok, true);
    assert.equal(packaged.timestamp.boundaries.networkCall, "NOT_PERFORMED");

    const independent = verifyBundleStandalone(withProofBundle, { now: ISSUED_AT });
    assert.equal(independent.ok, true);
    assert.equal(independent.checks.timestamp, true);
    assert.deepEqual(independent.checks, packaged.checks);
    assert.equal(independent.timestamp.verdict, packaged.timestamp.verdict);
  });
});

test("bundles without a timestamp proof keep the existing result shape unless a timestamp is required", async () => {
  await withDir(async (dir) => {
    const bundle = await makeBundle(dir);
    const packaged = verifyBundle(bundle);
    const standalone = verifyBundleStandalone(bundle);
    assert.equal(packaged.ok, true);
    assert.equal(standalone.ok, true);
    assert.equal("timestamp" in packaged.checks, false);
    assert.equal("timestamp" in packaged, false);
    assert.equal("timestamp" in standalone.checks, false);
    assert.equal("timestamp" in standalone, false);

    for (const result of [
      verifyBundle(bundle, { requireTimestamp: true, now: ISSUED_AT }),
      verifyBundleStandalone(bundle, { requireTimestamp: true, now: ISSUED_AT }),
    ]) {
      assert.equal(result.ok, false);
      assert.equal(result.checks.timestamp, false);
      assert.equal(result.errors.some((e) => e.code === "TIMESTAMP_PROOF_REQUIRED"), true);
      assert.equal(result.timestamp.ok, false);
    }
  });
});

test("duplicate witnesses and duplicate registry identities are refused", async () => {
  await withDir(async (dir) => {
    const bundle = await makeBundle(dir);
    const { witnesses, registry } = setupProof();
    assert.throws(
      () =>
        createTimestampProof({
          checkpoint: bundle.checkpoint,
          registry,
          witnesses: [witnesses[0], witnesses[0]],
          issuedAt: ISSUED_AT,
          expiresAt: EXPIRES_AT,
          required: 1,
        }),
      (error) => error.code === "DUPLICATE_WITNESS"
    );
    assert.throws(
      () => new WitnessRegistry([witnesses[0].registryEntry(), { ...witnesses[1].registryEntry(), publicKey: witnesses[0].publicKey }]),
      (error) => error.code === "DUPLICATE_PUBLIC_KEY"
    );
    assert.throws(
      () => new WitnessRegistry([witnesses[0].registryEntry(), { ...witnesses[1].registryEntry(), witnessId: witnesses[0].witnessId }]),
      (error) => error.code === "DUPLICATE_WITNESS_ID"
    );
    assert.throws(
      () => new WitnessRegistry([witnesses[0].registryEntry(), { ...witnesses[1].registryEntry(), keyId: witnesses[0].keyId }]),
      (error) => error.code === "DUPLICATE_KEY_ID"
    );
  });
});

test("duplicate receipt for one witness cannot fill a quorum or slip past a full quorum", async () => {
  await withProof(async ({ bundle, witnesses, registry, proof }) => {
    const duplicated = { ...proof, receipts: [proof.receipts[0], proof.receipts[0]] };
    for (const result of [
      verifyTimestampProof(duplicated, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT }),
      verifyTimestampProofStandalone(duplicated, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT }),
    ]) {
      assert.equal(result.ok, false);
      assert.deepEqual(result.acceptedWitnessIds, ["witness-1"]);
      assert.equal(result.errors.some((e) => e.code === "DUPLICATE_WITNESS"), true);
      assert.equal(result.errors.some((e) => e.code === "INSUFFICIENT_QUORUM"), true);
    }

    const threeOfThree = createTimestampProof({
      checkpoint: bundle.checkpoint,
      registry,
      witnesses,
      issuedAt: ISSUED_AT,
      expiresAt: EXPIRES_AT,
      required: 2,
    });
    const withDuplicate = { ...threeOfThree, receipts: [...threeOfThree.receipts, threeOfThree.receipts[0]] };
    for (const result of [
      verifyTimestampProof(withDuplicate, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT }),
      verifyTimestampProofStandalone(withDuplicate, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT }),
    ]) {
      assert.equal(result.ok, false);
      assert.equal(result.errors.some((e) => e.code === "DUPLICATE_WITNESS"), true);
      assert.equal(result.acceptedWitnessIds.length, 3);
    }
  });
});

test("proof for a different checkpoint or altered head is rejected", async () => {
  await withProof(async ({ bundle, registry, proof }) => {
    const otherCheckpoint = { ...bundle.checkpoint, head: "sha256:different-head" };
    for (const result of [
      verifyTimestampProof(proof, { checkpoint: otherCheckpoint, witnessRegistry: registry, now: ISSUED_AT }),
      verifyTimestampProofStandalone(proof, { checkpoint: otherCheckpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT }),
    ]) {
      assert.equal(result.ok, false);
      assert.equal(result.errors.some((e) => e.code === "CHECKPOINT_DIGEST_MISMATCH"), true);
      assert.equal(result.errors.some((e) => e.code === "CHECKPOINT_HEAD_MISMATCH"), true);
    }

    const alteredHead = { ...proof, head: "sha256:attacker-head" };
    for (const result of [
      verifyTimestampProof(alteredHead, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT }),
      verifyTimestampProofStandalone(alteredHead, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT }),
    ]) {
      assert.equal(result.ok, false);
      assert.equal(result.errors.some((e) => e.code === "CHECKPOINT_HEAD_MISMATCH" || e.code === "CHECKPOINT_DIGEST_MISMATCH"), true);
    }

    const noCheckpoint = verifyTimestampProof(proof, { witnessRegistry: registry, now: ISSUED_AT });
    assert.equal(noCheckpoint.ok, false);
    assert.equal(noCheckpoint.errors.some((e) => e.code === "CHECKPOINT_REQUIRED"), true);
  });
});

test("tampered witness receipts are rejected and the witness is excluded from the quorum", async () => {
  await withProof(async ({ bundle, registry, proof }) => {
    const tampered = JSON.parse(JSON.stringify(proof));
    tampered.receipts[1].issuedAt = ISSUED_AT + 1;
    for (const result of [
      verifyTimestampProof(tampered, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT }),
      verifyTimestampProofStandalone(tampered, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT }),
    ]) {
      assert.equal(result.ok, false);
      assert.deepEqual(result.acceptedWitnessIds, ["witness-1"]);
      assert.equal(result.errors.some((e) => e.code === "SIGNATURE_INVALID"), true);
      assert.equal(result.errors.some((e) => e.code === "INSUFFICIENT_QUORUM"), true);
    }

    const forgedField = JSON.parse(JSON.stringify(proof));
    forgedField.receipts[0].head = "sha256:forged-head";
    const fieldCheck = verifyTimestampProof(forgedField, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT });
    assert.equal(fieldCheck.ok, false);
    assert.equal(fieldCheck.errors.some((e) => e.code === "SIGNATURE_INVALID" || e.code === "CHECKPOINT_HEAD_MISMATCH"), true);
  });
});

test("revoked, retired and expired witness keys fail closed", async () => {
  await withProof(async ({ bundle, witnesses, proof }) => {
    const revokedRegistry = createWitnessRegistry([
      witnesses[0].registryEntry(),
      { ...witnesses[1].registryEntry(), status: "REVOKED" },
      witnesses[2].registryEntry(),
    ]);
    const retiredRegistry = createWitnessRegistry([
      witnesses[0].registryEntry(),
      { ...witnesses[1].registryEntry(), status: "RETIRED", retiredAt: ISSUED_AT - 10 },
      witnesses[2].registryEntry(),
    ]);
    const expiredRegistry = createWitnessRegistry([
      witnesses[0].registryEntry(),
      { ...witnesses[1].registryEntry(), notAfter: ISSUED_AT - 10 },
      witnesses[2].registryEntry(),
    ]);

    const cases = [
      [revokedRegistry, "KEY_REVOKED"],
      [retiredRegistry, "KEY_RETIRED"],
      [expiredRegistry, "KEY_EXPIRED"],
    ];
    for (const [registry, code] of cases) {
      for (const result of [
        verifyTimestampProof(proof, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT }),
        verifyTimestampProofStandalone(proof, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT }),
      ]) {
        assert.equal(result.ok, false);
        assert.deepEqual(result.acceptedWitnessIds, ["witness-1"]);
        assert.equal(result.errors.some((e) => e.code === code), true);
        assert.equal(result.errors.some((e) => e.code === "INSUFFICIENT_QUORUM"), true);
      }
    }

    const activeRegistry = createWitnessRegistry(witnesses.map((w) => w.registryEntry()));
    const createdAt = createTimestampProof({
      checkpoint: bundle.checkpoint,
      registry: activeRegistry,
      witnesses: [witnesses[0], witnesses[1]],
      issuedAt: ISSUED_AT,
      expiresAt: EXPIRES_AT,
      required: 2,
    });
    assert.equal(createdAt.protocol, "CG-ET/1:TIMESTAMP-PROOF");
  });
});

test("insufficient quorum is rejected for both embedded and requested thresholds", async () => {
  await withProof(async ({ bundle, witnesses, registry, proof }) => {
    const twoOfThree = createTimestampProof({
      checkpoint: bundle.checkpoint,
      registry,
      witnesses: witnesses.slice(0, 3),
      issuedAt: ISSUED_AT,
      expiresAt: EXPIRES_AT,
      required: 3,
    });
    const missingOne = { ...twoOfThree, receipts: twoOfThree.receipts.slice(0, 2) };
    for (const result of [
      verifyTimestampProof(missingOne, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT }),
      verifyTimestampProofStandalone(missingOne, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT }),
    ]) {
      assert.equal(result.ok, false);
      assert.equal(result.acceptedWitnessIds.length, 2);
      assert.equal(result.errors.some((e) => e.code === "INSUFFICIENT_QUORUM"), true);
    }
    for (const result of [
      verifyTimestampProof(proof, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: ISSUED_AT, required: 3 }),
      verifyTimestampProofStandalone(proof, { checkpoint: bundle.checkpoint, witnessRegistry: registry.toJSON(), now: ISSUED_AT, required: 3 }),
    ]) {
      assert.equal(result.ok, false);
      assert.equal(result.required, 3);
      assert.equal(result.errors.some((e) => e.code === "INSUFFICIENT_QUORUM"), true);
    }
  });
});

test("future-dated proofs, expired proofs and missed deadlines are rejected", async () => {
  await withProof(async ({ bundle, registry, proof }) => {
    const early = verifyTimestampProof(proof, {
      checkpoint: bundle.checkpoint,
      witnessRegistry: registry,
      now: ISSUED_AT - 120,
      maxClockSkew: 60,
    });
    assert.equal(early.ok, false);
    assert.equal(early.errors.some((e) => e.code === "TIMESTAMP_IN_FUTURE"), true);
    const standaloneEarly = verifyTimestampProofStandalone(proof, {
      checkpoint: bundle.checkpoint,
      witnessRegistry: registry.toJSON(),
      now: ISSUED_AT - 120,
      maxClockSkew: 60,
    });
    assert.equal(standaloneEarly.errors.some((e) => e.code === "TIMESTAMP_IN_FUTURE"), true);

    const withinSkew = verifyTimestampProof(proof, {
      checkpoint: bundle.checkpoint,
      witnessRegistry: registry,
      now: ISSUED_AT - 30,
      maxClockSkew: 60,
    });
    assert.equal(withinSkew.ok, true);

    const expired = verifyTimestampProof(proof, { checkpoint: bundle.checkpoint, witnessRegistry: registry, now: EXPIRES_AT + 1 });
    assert.equal(expired.ok, false);
    assert.equal(expired.fresh, false);
    assert.equal(expired.errors.some((e) => e.code === "TIMESTAMP_PROOF_EXPIRED"), true);
    const standaloneExpired = verifyTimestampProofStandalone(proof, {
      checkpoint: bundle.checkpoint,
      witnessRegistry: registry.toJSON(),
      now: EXPIRES_AT + 1,
    });
    assert.equal(standaloneExpired.errors.some((e) => e.code === "TIMESTAMP_PROOF_EXPIRED"), true);

    const late = verifyTimestampProof(proof, {
      checkpoint: bundle.checkpoint,
      witnessRegistry: registry,
      now: ISSUED_AT,
      deadline: ISSUED_AT - 1,
    });
    assert.equal(late.ok, false);
    assert.equal(late.deadlineMet, false);
    assert.equal(late.errors.some((e) => e.code === "DEADLINE_NOT_SATISFIED"), true);
    const standaloneLate = verifyTimestampProofStandalone(proof, {
      checkpoint: bundle.checkpoint,
      witnessRegistry: registry.toJSON(),
      now: ISSUED_AT,
      deadline: ISSUED_AT - 1,
    });
    assert.equal(standaloneLate.errors.some((e) => e.code === "DEADLINE_NOT_SATISFIED"), true);

    const onTime = verifyTimestampProof(proof, {
      checkpoint: bundle.checkpoint,
      witnessRegistry: registry,
      now: ISSUED_AT,
      deadline: ISSUED_AT,
    });
    assert.equal(onTime.ok, true);
    assert.equal(onTime.deadlineMet, true);
  });
});

test("single witness receipt verification reports valid and invalid receipts", async () => {
  await withProof(async ({ registry, proof }) => {
    const valid = verifyWitnessReceipt(proof.receipts[0], registry, { now: ISSUED_AT });
    assert.equal(valid.ok, true);
    assert.equal(valid.witnessId, "witness-1");
    const revokedRegistry = createWitnessRegistry([
      { ...registry.get("witness-1"), status: "REVOKED" },
      ...registry.list().filter((entry) => entry.witnessId !== "witness-1"),
    ]);
    const revoked = verifyWitnessReceipt(proof.receipts[0], revokedRegistry, { now: ISSUED_AT });
    assert.equal(revoked.ok, false);
    assert.equal(revoked.errors.some((e) => e.code === "KEY_REVOKED"), true);
  });
});

test("bundle and standalone CLI verify timestamp proofs with the same flags and exit codes", async () => {
  await withDir(async (dir) => {
    const bundle = await makeBundle(dir);
    const { witnesses, registry } = setupProof();
    const proof = createTimestampProof({
      checkpoint: bundle.checkpoint,
      registry,
      witnesses: witnesses.slice(0, 2),
      issuedAt: ISSUED_AT,
      expiresAt: EXPIRES_AT,
      required: 2,
    });
    const bundlePath = join(dir, "bundle.json");
    writeFileSync(bundlePath, `${JSON.stringify(attachTimestampProof(bundle, proof), null, 2)}\n`, "utf8");
    const registryPath = join(dir, "witness-registry.json");
    writeFileSync(registryPath, `${JSON.stringify(registry.toJSON(), null, 2)}\n`, "utf8");

    const cliArgs = [
      "--bundle",
      bundlePath,
      "--require-timestamp",
      "--witness-registry",
      registryPath,
      "--now",
      String(ISSUED_AT),
      "--deadline",
      String(ISSUED_AT),
      "--required",
      "2",
    ];
    for (const script of ["examples/execution-trust/verify-bundle.mjs", "packages/execution-trust/verify-cli.mjs"]) {
      const pass = spawnSync(process.execPath, [script, ...cliArgs], { encoding: "utf8" });
      assert.equal(pass.status, 0, `${script}: ${pass.stderr || pass.stdout}`);
      const passResult = JSON.parse(pass.stdout);
      assert.equal(passResult.ok, true);
      assert.equal(passResult.checks.timestamp, true);
      assert.equal(passResult.timestamp.verdict, "VALID_TIMESTAMP_PROOF");

      const fail = spawnSync(
        process.execPath,
        [script, "--bundle", bundlePath, "--require-timestamp", "--witness-registry", registryPath, "--now", String(EXPIRES_AT + 5)],
        { encoding: "utf8" }
      );
      assert.equal(fail.status, 1, `${script} must fail closed for an expired proof`);
      const failResult = JSON.parse(fail.stdout);
      assert.equal(failResult.ok, false);
      assert.equal(failResult.checks.timestamp, false);
      assert.equal(failResult.errors.some((e) => e.code === "TIMESTAMP_PROOF_EXPIRED"), true);
    }
  });
});

test("timestamp verification is offline and the standalone verifier keeps zero package imports", () => {
  const timestampsSource = readFileSync("packages/execution-trust/timestamps.mjs", "utf8");
  const standaloneSource = readFileSync("examples/execution-trust/verify-bundle.mjs", "utf8");
  assert.equal(/from\s+["']node:(http|https|net|tls|dgram|dns)/.test(timestampsSource), false);
  assert.equal(/fetch\s*\(|XMLHttpRequest|WebSocket/.test(timestampsSource), false);
  assert.equal(/from\s+["']\.\.\/\.\.\/packages\//.test(standaloneSource), false);
  assert.equal(/from\s+["']\.\.\/\.\.\/\.\.\/packages\//.test(standaloneSource), false);
  assert.match(standaloneSource, /from "node:crypto"/);
  assert.match(standaloneSource, /from "node:fs"/);
});
