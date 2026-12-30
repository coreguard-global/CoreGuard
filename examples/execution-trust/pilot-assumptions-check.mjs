/**
 * CORE-SHIELD-001 conditional pilot: replay, identity and authority
 * assumptions, checked against the current reference code.
 *
 * Offline only: Node built-ins, synthetic keys, temporary files. No network,
 * no wallet, no chain access. A passing run shows the reference controls
 * enforce the agreed assumptions; it is not an audit or a production
 * approval.
 */

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DistributedReplayFence,
  KeyRegistry,
  createAuthorization,
  createEngine,
  createExecutionRequest,
  createSigner,
  createUnknownState,
  resolveUnknown,
  verifyBundle,
  verifyContinuity,
} from "../../packages/execution-trust/index.mjs";
import {
  createPolicySnapshot,
  evaluateHoldDecisions,
  signHoldDecision,
} from "../../packages/hold-lifecycle/policy-authority.mjs";
import {
  DR_SPEC,
  bindRecoveryIdentity,
  sha256Hex,
  signRecoveryRecord,
  verifyRecoveryEvidence,
} from "../../packages/x402/delivery-recovery.mjs";

const NOW = 1_700_000_000;

function check(gates, id, assumption, fn) {
  try {
    const observed = fn();
    gates.push({ id, assumption, ok: observed.ok === true, observed: observed.detail ?? null });
  } catch (error) {
    gates.push({ id, assumption, ok: false, observed: `error: ${error?.message ?? String(error)}` });
  }
}

async function checkAsync(gates, id, assumption, fn) {
  try {
    const observed = await fn();
    gates.push({ id, assumption, ok: observed.ok === true, observed: observed.detail ?? null });
  } catch (error) {
    gates.push({ id, assumption, ok: false, observed: `error: ${error?.message ?? String(error)}` });
  }
}

function kp() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
}

function settlementFixture() {
  const keys = generateKeyPairSync("ed25519");
  const privateKeyPem = keys.privateKey.export({ type: "pkcs8", format: "pem" });
  const publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" });
  const terms = { service: "pilot-report", amount: "9900", currency: "USD" };
  const criteria = { mediaType: "application/json", requiredJsonFields: ["status", "report.id"] };
  const credential = {
    scheme: "exact",
    network: "eip155:8453",
    payer: "0x" + "1".repeat(40),
    digestAlgorithm: "synthetic",
    credentialDigest: "sha256:" + "a".repeat(64),
  };
  const settlement = {
    chainId: "eip155:8453",
    txHash: "0x" + "b".repeat(64),
    eventIndex: 1,
    finalizedHeight: "100",
    observedTipHeight: "110",
    asset: "USDC",
    payee: "0x" + "2".repeat(40),
    amountAtomic: "99000000",
    authorizationNonce: "0x" + "c".repeat(64),
  };
  const evidence = {
    ...settlement,
    payer: credential.payer,
    credentialDigest: credential.credentialDigest,
  };
  const artifactBytes = Buffer.from(JSON.stringify({ status: "ok", report: { id: "pilot-report-001" } }));
  const binding = bindRecoveryIdentity({
    merchantScope: "pilot.example",
    paymentIdentifier: "pilot-payment-001",
    credential,
    requestTerms: terms,
    acceptanceCriteria: criteria,
  });
  const record = signRecoveryRecord({
    privateKeyPem,
    record: {
      spec: DR_SPEC,
      profile: "x402-delivery-recovery",
      binding,
      settlement,
      outcome: {
        state: "delivered",
        committedAt: "2026-12-30T00:00:00.000Z",
        artifact: {
          sha256: "sha256:" + sha256Hex(artifactBytes),
          bytes: artifactBytes.length,
          mediaType: "application/json",
          availability: "available",
          servedFromRecord: true,
        },
        refund: null,
      },
    },
  });
  return { record, evidence, terms, criteria, artifactBytes, publicKeyPem };
}

async function gateReplay(gates) {
  await checkAsync(gates, "A1", "Replay state: retained anchor refuses a claim after complete shard loss", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-pilot-assumptions-"));
    try {
      const shards = [join(dir, "shard-a.json"), join(dir, "shard-b.json")];
      const anchorPath = join(dir, "anchor.json");
      const fence = new DistributedReplayFence(shards, { anchorPath });
      const first = await fence.claim({ intentId: "pilot-intent-1", digest: "sha256:pilot-one", now: 1 });
      for (const shard of shards) rmSync(shard, { force: true });
      const afterLoss = await new DistributedReplayFence(shards, { anchorPath })
        .claim({ intentId: "pilot-intent-1", digest: "sha256:pilot-one", now: 2 });
      const newIntent = await new DistributedReplayFence(shards, { anchorPath })
        .claim({ intentId: "pilot-intent-2", digest: "sha256:pilot-two", now: 3 });
      const ok = first.status === "ACCEPTED" && first.executionAllowed === true &&
        afterLoss.status === "INCONSISTENT" && afterLoss.code === "STATE_ROLLBACK" &&
        afterLoss.executionAllowed === false && newIntent.executionAllowed === false;
      return { ok, detail: `first=${first.status}; afterLoss=${afterLoss.status}/${afterLoss.code}; newIntent=${newIntent.status}/${newIntent.code}` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

function gateObservers(gates) {
  check(gates, "A2", "Observer identity: only provisioned sources count toward UNKNOWN quorum", () => {
    const signer = createSigner({ keyId: "pilot-observer-signer" });
    const auth = createAuthorization(signer, {
      intentId: "pilot-intent-unknown",
      amount: 10,
      asset: "USDC",
      payee: "merchant",
      nonce: "pilot-nonce",
      issuedAt: NOW,
      expiresAt: NOW + 100,
    });
    const request = createExecutionRequest(signer, {
      authorization: auth,
      target: "rail",
      calldataHash: "sha256:pilot",
      issuedAt: NOW + 5,
    });
    const unknown = createUnknownState(signer, { request, source: "pilot-rail", observedAt: NOW + 6, issuedAt: NOW + 6 });
    const candidates = [
      { source: "observer-a", outcome: "SUCCESS", receiptId: "receipt-a" },
      { source: "unregistered", outcome: "SUCCESS", receiptId: "receipt-b" },
    ];
    const rejected = resolveUnknown({ unknownRecord: unknown, candidates, quorum: 2, trustedSources: ["observer-a", "observer-b"] });
    const accepted = resolveUnknown({
      unknownRecord: unknown,
      candidates: [candidates[0], { source: "observer-b", outcome: "SUCCESS", receiptId: "receipt-c" }],
      quorum: 2,
      trustedSources: ["observer-a", "observer-b"],
    });
    const ok = rejected.state === "STILL_UNKNOWN" && rejected.successSources === 1 &&
      rejected.errors.some((e) => e.code === "CANDIDATE_SOURCE_UNTRUSTED") &&
      accepted.state === "CONFIRMED_SUCCESS" && accepted.sourceIndependence === "CALLER_PROVISIONED_REGISTRY";
    return { ok, detail: `untrustedQuorum=${rejected.state}; trustedQuorum=${accepted.state}` };
  });
}

function gateAuthority(gates) {
  check(gates, "A3", "Role authority: OWNER and BACKUP seats need distinct actors and distinct keys", () => {
    const now = "2026-12-30T00:00:00.000Z";
    const later = "2026-12-30T01:00:00.000Z";
    const owner = kp();
    const backup = kp();
    const snap = createPolicySnapshot({
      holdId: "pilot-hold-1",
      action: { type: "PAYOUT", amount: "99.00", currency: "USD", to: "pilot-merchant" },
      createdAt: now,
      policy: {
        quorum: { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }, { role: "BACKUP", count: 1 }] },
        disagreementRule: "HOLD_ON_CONFLICT",
        allowRoles: ["OWNER", "BACKUP"],
        requireIndependentRoles: true,
      },
    });
    const vote = (role, actorId, keyId, key) => signHoldDecision({
      holdId: snap.holdId,
      actionHash: snap.actionHash,
      policySnapshotDigest: snap.snapshotDigest,
      actorId,
      role,
      keyId,
      privateKeyPem: key.privateKeyPem,
      decision: "RELEASE",
      reason: "pilot synthetic",
      issuedAt: now,
      expiresAt: later,
    });
    const run = (backupId, backupKey) => evaluateHoldDecisions({
      policySnapshot: snap,
      decisions: [vote("OWNER", "owner-1", "k-owner", owner), vote("BACKUP", backupId, "k-backup", backupKey)],
      now,
      keyRegistry: {
        "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
        [`BACKUP:${backupId}:k-backup`]: { publicKeyPem: backupKey.publicKeyPem, status: "ACTIVE" },
      },
    });
    const independent = run("backup-1", backup);
    const sameActor = run("owner-1", backup);
    const sameKey = run("backup-1", owner);
    const ok = independent.state === "RELEASE_AUTHORIZED" &&
      sameActor.state === "HOLD" && sameActor.code === "ROLE_INDEPENDENCE_VIOLATION" &&
      sameKey.state === "HOLD" && sameKey.code === "ROLE_INDEPENDENCE_VIOLATION";
    return { ok, detail: `independent=${independent.state}; sameActor=${sameActor.code}; sameKey=${sameKey.code}` };
  });
}

function gateSettlement(gates) {
  check(gates, "A4", "Settlement evidence: only a complete matching profile yields DR5 PASS", () => {
    const f = settlementFixture();
    const verify = (settlementEvidence) => verifyRecoveryEvidence({
      record: f.record,
      requestTerms: f.terms,
      acceptanceCriteria: f.criteria,
      artifactBytes: f.artifactBytes,
      settlementEvidence,
      publicKeyPem: f.publicKeyPem,
    });
    const dr5 = (report) => report.checks.find((c) => c.id === "DR5");
    const complete = verify(f.evidence);
    const empty = verify({});
    const hashOnly = verify({ txHash: f.evidence.txHash });
    const mismatch = verify({ ...f.evidence, amountAtomic: "1" });
    const ok = complete.status === "VERIFIED" && dr5(complete).result === "PASS" &&
      dr5(complete).provenance === "NOT_EVALUATED" &&
      empty.status === "PARTIAL" && dr5(empty).result === "NOT_RUN" &&
      hashOnly.status === "PARTIAL" && dr5(hashOnly).result === "NOT_RUN" &&
      mismatch.status === "REJECTED" && dr5(mismatch).result === "FAIL";
    return { ok, detail: `complete=${complete.status}/${dr5(complete).result}; empty=${empty.status}/${dr5(empty).result}; hashOnly=${hashOnly.status}/${dr5(hashOnly).result}; mismatch=${mismatch.status}/${dr5(mismatch).result}` };
  });
}

async function gateVerification(gates) {
  await checkAsync(gates, "A5", "Verification anchor: checkpoint required and caller-pinned keys enforced", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-pilot-verify-"));
    try {
      const signer = createSigner({ keyId: "pilot-verify-signer" });
      const registry = new KeyRegistry([signer.registryEntry()]);
      const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
      await engine.authorize({
        intentId: "pilot-verify-intent",
        amount: 10,
        asset: "USDC",
        payee: "merchant",
        nonce: "pilot-verify-nonce",
        issuedAt: NOW,
        expiresAt: NOW + 300,
      });
      const bundle = await engine.exportBundle({ issuedAt: NOW + 40 });
      const valid = verifyBundle(bundle);
      const pinned = verifyBundle(bundle, { trustedKeyRegistry: bundle.keyRegistry });
      const withoutCheckpoint = verifyBundle({ ...bundle, checkpoint: null });
      const continuity = verifyContinuity([]);
      const wrongPinned = verifyBundle(bundle, {
        trustedKeyRegistry: {
          protocol: "CG-ET/1:KEY-REGISTRY",
          version: 1,
          keys: [{ ...bundle.keyRegistry.keys[0], publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n" }],
        },
      });
      const ok = valid.ok === true && valid.checks.trustAnchor === false &&
        pinned.ok === true && pinned.checks.trustAnchor === true &&
        withoutCheckpoint.ok === false && withoutCheckpoint.errors.some((e) => e.code === "CONTINUITY_CHECKPOINT_REQUIRED") &&
        continuity.ok === false && continuity.checked === false &&
        wrongPinned.ok === false && wrongPinned.errors.some((e) => e.code === "TRUSTED_KEY_MISMATCH");
      return { ok, detail: `valid=${valid.ok}; pinned=${pinned.ok}/${pinned.checks.trustAnchor}; noCheckpoint=${withoutCheckpoint.ok}; wrongPin=${wrongPinned.ok}` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

export async function runPilotAssumptionsCheck() {
  const gates = [];
  await gateReplay(gates);
  gateObservers(gates);
  gateAuthority(gates);
  gateSettlement(gates);
  await gateVerification(gates);
  return {
    check: "CORE-SHIELD-001-PILOT-ASSUMPTIONS",
    ok: gates.every((g) => g.ok),
    gates,
    boundaries: {
      scope: "synthetic offline reference checks only",
      networkCall: "NOT_PERFORMED",
      productionApproval: "NOT_CLAIMED",
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("pilot-assumptions-check.mjs")) {
  const result = await runPilotAssumptionsCheck();
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
