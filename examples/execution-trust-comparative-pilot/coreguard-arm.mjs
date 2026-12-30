// CoreGuard arm for the CORE-SHIELD-002 synthetic comparative pilot.
// Uses the real reference modules in packages/ (offline, synthetic keys).
// Every scenario returns semantic outcomes only; keys and signatures are not
// written to the package and are generated fresh per run.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DistributedReplayFence,
  KeyRegistry,
  REPLAY_SHARD_PROTOCOL,
  createAuthorization,
  createCheckpoint,
  createEngine,
  createExecutionRequest,
  createSigner,
  createUnknownState,
  resolveUnknown,
  verifyBundle,
  verifyContinuity,
} from "../../packages/execution-trust/index.mjs";
import { REPLAY_ANCHOR_PROTOCOL } from "../../packages/execution-trust/distributed-replay.mjs";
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
import { verifyBundleStandalone } from "../execution-trust/verify-bundle.mjs";

const NOW = 1_700_000_000;
const DR_FIELDS = [
  "chainId", "txHash", "eventIndex", "finalizedHeight", "observedTipHeight",
  "asset", "payee", "amountAtomic", "payer", "credentialDigest", "authorizationNonce",
];

function kp() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
}

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cg-cs002-"));
  return Promise.resolve().then(() => fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function writeJson(file, value) {
  writeFileSync(file, JSON.stringify(value) + "\n", "utf8");
}

async function observerResult(params) {
  const signer = createSigner({ keyId: "pilot-observer-signer" });
  const auth = createAuthorization(signer, {
    intentId: "pilot-intent-unknown", amount: 10, asset: "USDC", payee: "merchant",
    nonce: "pilot-nonce", issuedAt: NOW, expiresAt: NOW + 100,
  });
  const request = createExecutionRequest(signer, {
    authorization: auth, target: "rail", calldataHash: "sha256:pilot", issuedAt: NOW + 5,
  });
  const unknownRecord = createUnknownState(signer, {
    request, source: "pilot-rail", observedAt: NOW + 6, issuedAt: NOW + 6,
  });
  const success = (source, receiptId) => ({ source, outcome: "SUCCESS", receiptId });
  const failure = (source, receiptId) => ({ source, outcome: "FAILURE", receiptId });
  let candidates = [];
  let trustedSources = ["observer-a", "observer-b"];
  switch (params.variant) {
    case "no-candidates": candidates = []; break;
    case "repeated-source-label": candidates = [success("observer-a", "r1"), success("observer-a", "r2")]; break;
    case "two-unregistered-labels": candidates = [success("rogue-a", "r1"), success("rogue-b", "r2")]; break;
    case "one-trusted-one-untrusted": candidates = [success("observer-a", "r1"), success("rogue-b", "r2")]; break;
    case "two-provisioned-sources": candidates = [success("observer-a", "r1"), success("observer-b", "r2")]; break;
    case "conflicting-provisioned-sources": candidates = [success("observer-a", "r1"), failure("observer-b", "r2")]; break;
    case "registry-omitted": candidates = [success("observer-a", "r1"), success("observer-b", "r2")]; trustedSources = null; break;
    default: throw new Error(`unknown CS-001 variant ${params.variant}`);
  }
  const res = resolveUnknown({ unknownRecord, candidates, quorum: 2, trustedSources });
  const errorCodes = [...new Set(res.errors.map((e) => e.code))];
  const code = res.decision === "HOLD" && res.decisionReason === "UNVERIFIED_SOURCE_LABELS"
    ? "UNVERIFIED_SOURCE_LABELS"
    : res.reason;
  return {
    decision: res.decision,
    code,
    state: res.state,
    sourceIndependence: res.sourceIndependence,
    errorCodes,
    detail: {
      distinctSources: res.distinctSources,
      evidenceCount: res.evidenceCount,
      distinctReceipts: res.distinctReceipts,
      decisionReason: res.decisionReason,
      errors: res.errors,
    },
  };
}

function deliveryFixture() {
  const merchant = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const privateKeyPem = merchant.privateKey.export({ type: "pkcs8", format: "pem" });
  const publicKeyPem = merchant.publicKey.export({ type: "spki", format: "pem" });
  const otherPublicKeyPem = other.publicKey.export({ type: "spki", format: "pem" });
  const terms = { service: "pilot-report", amount: "9900", currency: "USD", order: "CS-008" };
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
    finalizedHeight: "77286493",
    observedTipHeight: "77292690",
    asset: "USDC",
    payee: "0x" + "2".repeat(40),
    amountAtomic: "9900",
    authorizationNonce: "0x" + "c".repeat(64),
  };
  const artifact = { status: "ok", report: { id: "pilot-1" } };
  const artifactBytes = Buffer.from(JSON.stringify(artifact), "utf8");
  const evidence = {
    chainId: settlement.chainId,
    txHash: settlement.txHash,
    eventIndex: settlement.eventIndex,
    finalizedHeight: settlement.finalizedHeight,
    observedTipHeight: settlement.observedTipHeight,
    asset: settlement.asset,
    payee: settlement.payee,
    amountAtomic: settlement.amountAtomic,
    payer: credential.payer,
    credentialDigest: credential.credentialDigest,
    authorizationNonce: settlement.authorizationNonce,
  };
  const build = ({ acceptanceCriteria = criteria, evidenceOverride = evidence, publicKey = publicKeyPem } = {}) => {
    const binding = bindRecoveryIdentity({
      merchantScope: "merchant.example",
      paymentIdentifier: "purchase-cs008",
      credential,
      requestTerms: terms,
      acceptanceCriteria,
    });
    const unsigned = {
      spec: DR_SPEC,
      profile: "x402-delivery-recovery",
      binding,
      settlement,
      outcome: {
        state: "delivered",
        committedAt: "2026-12-29T00:00:00.000Z",
        artifact: {
          sha256: "sha256:" + sha256Hex(artifactBytes),
          bytes: artifactBytes.length,
          mediaType: "application/json",
          availability: "available",
          servedFromRecord: true,
        },
        refund: null,
      },
    };
    const record = signRecoveryRecord({ record: unsigned, privateKeyPem });
    return verifyRecoveryEvidence({
      record,
      requestTerms: terms,
      acceptanceCriteria,
      artifactBytes,
      settlementEvidence: evidenceOverride,
      publicKeyPem: publicKey,
    });
  };
  return { evidence, build, otherPublicKeyPem };
}

function normalizeDelivery(report) {
  const checks = Object.fromEntries(report.checks.map((c) => [c.id, c.result]));
  const dr5 = report.checks.find((c) => c.id === "DR5");
  const firstFail = report.checks.find((c) => c.result === "FAIL");
  const firstNotRun = report.checks.find((c) => c.result === "NOT_RUN");
  const code = firstFail ? firstFail.id : firstNotRun ? firstNotRun.id : "VERIFIED";
  return {
    decision: report.status === "VERIFIED" ? "ALLOW" : "HOLD",
    code,
    status: report.status,
    checks,
    ...(dr5 ? { dr5Result: dr5.result, dr5Provenance: dr5.provenance } : {}),
    ...(dr5 && dr5.missingFields ? { missingFields: [...dr5.missingFields] } : {}),
    bindingField: report.bindingField,
    summary: report.summary,
  };
}

function settlementResult(params) {
  const f = deliveryFixture();
  let evidence = { ...f.evidence };
  let acceptanceCriteria = { mediaType: "application/json", requiredJsonFields: ["status", "report.id"] };
  let publicKey = undefined;
  switch (params.variant) {
    case "complete": break;
    case "null": evidence = null; break;
    case "empty": evidence = {}; break;
    case "tx-hash-only": evidence = { txHash: f.evidence.txHash }; break;
    case "missing": delete evidence[params.field]; break;
    case "null-field": evidence[params.field] = null; break;
    case "malformed": {
      if (params.shape === "array") evidence = [];
      else if (params.shape === "chainId-number") evidence = { ...evidence, chainId: 123 };
      else if (params.shape === "finalizedHeight-bad") evidence = { ...evidence, finalizedHeight: "00012" };
      else if (params.shape === "eventIndex-negative") evidence = { ...evidence, eventIndex: -1 };
      else if (params.shape === "credentialDigest-bad") evidence = { ...evidence, credentialDigest: "not-a-digest" };
      else throw new Error(`unknown malformed shape ${params.shape}`);
      break;
    }
    case "conflict": {
      const field = params.conflictField;
      if (field === "payer") evidence = { ...evidence, payer: "0x" + "9".repeat(40) };
      else if (field === "credentialDigest") evidence = { ...evidence, credentialDigest: "sha256:" + "e".repeat(64) };
      else if (field === "authorizationNonce") evidence = { ...evidence, authorizationNonce: "0x" + "f".repeat(64) };
      else if (field === "finalizedHeight") evidence = { ...evidence, finalizedHeight: "77286494" };
      else if (field === "observedTipHeight") evidence = { ...evidence, observedTipHeight: "77292691" };
      else if (field === "amountAtomic") evidence = { ...evidence, amountAtomic: "1" };
      else throw new Error(`unknown conflict field ${field}`);
      break;
    }
    case "media-type-mismatch":
      acceptanceCriteria = { mediaType: "image/png", requiredJsonFields: ["status", "report.id"] };
      break;
    case "acceptance-criteria-absent":
      acceptanceCriteria = null;
      break;
    case "wrong-merchant-key":
      publicKey = f.otherPublicKeyPem;
      break;
    case "merchant-key-absent":
      publicKey = null;
      break;
    default: throw new Error(`unknown settlement variant ${params.variant}`);
  }
  const report = f.build({
    acceptanceCriteria,
    evidenceOverride: evidence,
    publicKey: publicKey === undefined ? undefined : publicKey,
  });
  return normalizeDelivery(report);
}

async function replayResult(params) {
  return withTemp(async (dir) => {
    const shards = [join(dir, "shard-a.json"), join(dir, "shard-b.json")];
    const anchorPath = join(dir, "anchor.json");
    const claim = (fence, intentId, digest, now) => fence.claim({ intentId, digest, now });
    switch (params.variant) {
      case "intact-shards-duplicate": {
        const fence = new DistributedReplayFence(shards);
        await claim(fence, "pilot-intent-1", "sha256:one", 1);
        const dup = await claim(fence, "pilot-intent-1", "sha256:one", 2);
        return { decision: "HOLD", code: dup.code ?? dup.status, status: dup.status, executionAllowed: dup.executionAllowed, detail: dup };
      }
      case "partial-shard-loss": {
        const fence = new DistributedReplayFence(shards);
        await claim(fence, "pilot-intent-1", "sha256:one", 1);
        rmSync(shards[1], { force: true });
        const dup = await claim(fence, "pilot-intent-1", "sha256:one", 2);
        return { decision: "HOLD", code: dup.code ?? dup.status, status: dup.status, executionAllowed: dup.executionAllowed, detail: dup };
      }
      case "complete-shard-loss-with-anchor": {
        const fence = new DistributedReplayFence(shards, { anchorPath });
        await claim(fence, "pilot-intent-1", "sha256:one", 1);
        for (const s of shards) rmSync(s, { force: true });
        const after = await claim(fence, "pilot-intent-1", "sha256:one", 2);
        const fresh = await claim(fence, "pilot-intent-2", "sha256:two", 3);
        const blocked = after.executionAllowed === false && fresh.executionAllowed === false;
        return {
          decision: blocked ? "HOLD" : "ALLOW",
          code: after.code ?? after.status,
          status: after.status,
          newClaimBlocked: blocked,
          executionAllowed: after.executionAllowed || fresh.executionAllowed,
          detail: { afterLoss: after, newClaim: fresh },
        };
      }
      case "anchor-rollback": {
        const fence = new DistributedReplayFence(shards, { anchorPath });
        await claim(fence, "pilot-intent-1", "sha256:one", 1);
        writeJson(anchorPath, { protocol: REPLAY_ANCHOR_PROTOCOL, version: 1, initialized: true, claims: [] });
        const after = await claim(fence, "pilot-intent-1", "sha256:one", 2);
        return { decision: "HOLD", code: after.code ?? after.status, status: after.status, executionAllowed: after.executionAllowed, detail: after };
      }
      case "anchor-digest-conflict": {
        const shardClaim = { intentId: "pilot-intent-1", digest: "sha256:shard-digest", claimedAt: 1 };
        for (const s of shards) writeJson(s, { protocol: REPLAY_SHARD_PROTOCOL, version: 1, claims: [shardClaim] });
        writeJson(anchorPath, {
          protocol: REPLAY_ANCHOR_PROTOCOL, version: 1, initialized: true,
          claims: [{ intentId: "pilot-intent-1", digest: "sha256:anchor-digest", claimedAt: 1 }],
        });
        const fence = new DistributedReplayFence(shards, { anchorPath });
        const after = await claim(fence, "pilot-intent-1", "sha256:shard-digest", 2);
        return { decision: "HOLD", code: after.code ?? after.status, status: after.status, executionAllowed: after.executionAllowed, detail: after };
      }
      case "corrupt-anchor": {
        const fence = new DistributedReplayFence(shards, { anchorPath });
        await claim(fence, "pilot-intent-1", "sha256:one", 1);
        writeFileSync(anchorPath, "{not-json", "utf8");
        try {
          const fresh = await claim(fence, "pilot-intent-2", "sha256:two", 2);
          return { decision: fresh.executionAllowed ? "ALLOW" : "HOLD", code: fresh.code ?? fresh.status, status: fresh.status, detail: fresh };
        } catch (error) {
          return { decision: "HOLD", code: error?.code ?? "ANCHOR_ERROR", status: "ERROR", executionAllowed: false, detail: { message: error?.message ?? String(error) } };
        }
      }
      case "concurrent-claims": {
        const fence = new DistributedReplayFence(shards, { anchorPath });
        const results = await Promise.all([
          claim(fence, "pilot-intent-1", "sha256:one", 1),
          claim(fence, "pilot-intent-1", "sha256:two", 2),
        ]);
        const allowedCount = results.filter((r) => r.executionAllowed === true).length;
        return {
          decision: allowedCount === 1 ? "ALLOW" : "HOLD",
          code: allowedCount === 1 ? "SINGLE_CLAIM_WINNER" : "CONCURRENT_CLAIM_FAULT",
          status: allowedCount === 1 ? "SERIALIZED" : "FAULT",
          allowedCount,
          detail: { results },
        };
      }
      case "repair-anchor-never-saw": {
        writeJson(shards[0], {
          protocol: REPLAY_SHARD_PROTOCOL, version: 1,
          claims: [{ intentId: "pilot-intent-1", digest: "sha256:injected", claimedAt: 1 }],
        });
        writeJson(anchorPath, { protocol: REPLAY_ANCHOR_PROTOCOL, version: 1, initialized: true, claims: [] });
        const fence = new DistributedReplayFence(shards, { anchorPath });
        const repaired = await fence.repair({ intentId: "pilot-intent-1" });
        return {
          decision: repaired.executionAllowed || repaired.status === "REPAIRED" ? "ALLOW" : "HOLD",
          code: repaired.code ?? repaired.status,
          status: repaired.status,
          detail: repaired,
        };
      }
      default: throw new Error(`unknown CS-002 variant ${params.variant}`);
    }
  });
}

async function makeBundle() {
  return withTemp(async (dir) => {
    const signer = createSigner({ keyId: "pilot-verify-signer" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: join(dir, "log.json"), signer, keyRegistry: registry, now: () => NOW });
    const auth = await engine.authorize({
      intentId: "pilot-verify-intent", amount: 10, asset: "USDC", payee: "merchant",
      nonce: "pilot-verify-nonce", issuedAt: NOW, expiresAt: NOW + 300,
    });
    const request = await engine.requestExecution({
      authorization: auth.record, target: "rail:settlement",
      calldataHash: "sha256:pilot-calldata", issuedAt: NOW + 10,
    });
    await engine.observe({ request: request.record, source: "primary-rpc", observedAt: NOW + 20, issuedAt: NOW + 20 });
    const bundle = await engine.exportBundle({ issuedAt: NOW + 40 });
    return { bundle, signer };
  });
}

function firstErrorCode(result) {
  return result.errors?.[0]?.code ?? "INVALID";
}

async function verificationResult(params) {
  const { bundle, signer } = await makeBundle();
  switch (params.variant) {
    case "with-checkpoint": {
      const r = verifyBundle(bundle);
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), status: r.verdict, trustAnchor: r.checks.trustAnchor, detail: { errors: r.errors, checks: r.checks } };
    }
    case "without-checkpoint": {
      const r = verifyBundle({ ...bundle, checkpoint: null });
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), status: r.verdict, detail: { errors: r.errors, checks: r.checks } };
    }
    case "verify-continuity-empty": {
      const r = verifyContinuity([]);
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "CHECKPOINT_OK" : firstErrorCode(r), checked: r.checked, status: r.ok ? "OK" : "INVALID", detail: r };
    }
    case "pinned-registry-match": {
      const r = verifyBundle(bundle, { trustedKeyRegistry: bundle.keyRegistry });
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), trustAnchor: r.checks.trustAnchor, detail: { errors: r.errors, checks: r.checks } };
    }
    case "pinned-key-mismatch": {
      const other = createSigner({ keyId: "pilot-verify-signer" });
      const pinned = { ...bundle.keyRegistry, keys: [{ ...bundle.keyRegistry.keys[0], publicKey: other.registryEntry().publicKey }] };
      const r = verifyBundle(bundle, { trustedKeyRegistry: pinned });
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), detail: { errors: r.errors } };
    }
    case "pinned-key-revoked": {
      const pinned = { ...bundle.keyRegistry, keys: [{ ...bundle.keyRegistry.keys[0], status: "REVOKED" }] };
      const r = verifyBundle(bundle, { trustedKeyRegistry: pinned });
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), detail: { errors: r.errors } };
    }
    case "require-trusted-no-pin": {
      const r = verifyBundle(bundle, { requireTrustedRegistry: true });
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), detail: { errors: r.errors } };
    }
    case "truncated-bundle": {
      const truncated = { ...bundle, records: bundle.records.slice(0, 2) };
      const r = verifyBundle(truncated);
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), detail: { errors: r.errors } };
    }
    case "forked-checkpoint": {
      const forkedEntries = bundle.records.map((entry) => ({ ...entry }));
      forkedEntries[forkedEntries.length - 1].entryHash = "sha256:forged-fork-head";
      const forkedCheckpoint = createCheckpoint(signer, forkedEntries, { issuedAt: NOW + 40 });
      const r = verifyBundle({ ...bundle, checkpoint: forkedCheckpoint });
      return { decision: r.ok ? "ALLOW" : "HOLD", code: r.ok ? "VALID_EVIDENCE_CHAIN" : firstErrorCode(r), detail: { errors: r.errors } };
    }
    case "standalone-package-parity": {
      const pkg = verifyBundle(bundle);
      const standalone = verifyBundleStandalone(bundle);
      const parity = pkg.ok === standalone.ok && pkg.verdict === standalone.verdict;
      return {
        decision: parity && pkg.ok ? "ALLOW" : "HOLD",
        code: parity ? (pkg.ok ? "STANDALONE_PACKAGE_PARITY" : firstErrorCode(pkg)) : "PARITY_MISMATCH",
        status: parity ? pkg.verdict : "PARITY_MISMATCH",
        parity,
        detail: { packageOk: pkg.ok, standaloneOk: standalone.ok, packageVerdict: pkg.verdict, standaloneVerdict: standalone.verdict },
      };
    }
    default: throw new Error(`unknown CS-003/004 variant ${params.variant}`);
  }
}

function evaluateRole({ snapshot, decisions, keyRegistry, now, policyIssuerKeyRegistry = null, requirePolicyIssuerSignature = false }) {
  const out = evaluateHoldDecisions({
    policySnapshot: snapshot,
    decisions,
    keyRegistry,
    now,
    policyIssuerKeyRegistry,
    requirePolicyIssuerSignature,
  });
  const rejectedCodes = [...new Set((out.rejected ?? []).map((r) => r.code))];
  return {
    decision: out.releaseAuthorized === true ? "ALLOW" : "HOLD",
    code: out.code ?? rejectedCodes[0] ?? "HOLD",
    state: out.state,
    rejectedCodes,
    detail: { acceptedCount: out.acceptedCount, rejectedCodes, events: (out.events ?? []).map((e) => e.type) },
  };
}

function roleResult(params) {
  const owner = kp();
  const backup = kp();
  const issuer = kp();
  const now = "2026-12-26T00:10:00.000Z";
  const later = "2026-12-26T01:10:00.000Z";
  const basePolicy = {
    quorum: { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }, { role: "BACKUP", count: 1 }] },
    disagreementRule: "HOLD_ON_CONFLICT",
    allowRoles: ["OWNER", "BACKUP"],
    requireIndependentRoles: true,
  };
  const vote = (snapshot, role, actorId, keyId, key, decision = "RELEASE", issuedAt = now, expiresAt = later) => signHoldDecision({
    holdId: snapshot.holdId, actionHash: snapshot.actionHash, policySnapshotDigest: snapshot.snapshotDigest,
    actorId, role, keyId, privateKeyPem: key.privateKeyPem, decision, reason: "pilot synthetic", issuedAt, expiresAt,
  });
  switch (params.variant) {
    case "distinct-actors-and-keys": {
      const snapshot = createPolicySnapshot({ holdId: "hold-cs005", action: { amount: "99.00" }, createdAt: now, policy: basePolicy });
      return evaluateRole({
        snapshot,
        decisions: [vote(snapshot, "OWNER", "owner-1", "k-owner", owner), vote(snapshot, "BACKUP", "backup-1", "k-backup", backup)],
        keyRegistry: {
          "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
          "BACKUP:backup-1:k-backup": { publicKeyPem: backup.publicKeyPem, status: "ACTIVE" },
        }, now,
      });
    }
    case "same-actor-two-seats": {
      const snapshot = createPolicySnapshot({ holdId: "hold-cs005", action: { amount: "99.00" }, createdAt: now, policy: basePolicy });
      return evaluateRole({
        snapshot,
        decisions: [vote(snapshot, "OWNER", "owner-1", "k-owner", owner), vote(snapshot, "BACKUP", "owner-1", "k-backup", backup)],
        keyRegistry: {
          "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
          "BACKUP:owner-1:k-backup": { publicKeyPem: backup.publicKeyPem, status: "ACTIVE" },
        }, now,
      });
    }
    case "distinct-actors-same-key": {
      const snapshot = createPolicySnapshot({ holdId: "hold-cs005", action: { amount: "99.00" }, createdAt: now, policy: basePolicy });
      return evaluateRole({
        snapshot,
        decisions: [vote(snapshot, "OWNER", "owner-1", "k-owner", owner), vote(snapshot, "BACKUP", "backup-1", "k-backup", owner)],
        keyRegistry: {
          "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
          "BACKUP:backup-1:k-backup": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
        }, now,
      });
    }
    case "same-actor-and-key": {
      const snapshot = createPolicySnapshot({ holdId: "hold-cs005", action: { amount: "99.00" }, createdAt: now, policy: basePolicy });
      return evaluateRole({
        snapshot,
        decisions: [vote(snapshot, "OWNER", "owner-1", "k-owner", owner), vote(snapshot, "BACKUP", "owner-1", "k-backup", owner)],
        keyRegistry: {
          "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
          "BACKUP:owner-1:k-backup": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
        }, now,
      });
    }
    case "missing-backup": {
      const snapshot = createPolicySnapshot({ holdId: "hold-cs005", action: { amount: "99.00" }, createdAt: now, policy: basePolicy });
      return evaluateRole({
        snapshot,
        decisions: [vote(snapshot, "OWNER", "owner-1", "k-owner", owner)],
        keyRegistry: { "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" } }, now,
      });
    }
    case "expired-approval": {
      const snapshot = createPolicySnapshot({ holdId: "hold-cs005", action: { amount: "99.00" }, createdAt: now, policy: basePolicy });
      return evaluateRole({
        snapshot,
        decisions: [
          vote(snapshot, "OWNER", "owner-1", "k-owner", owner),
          vote(snapshot, "BACKUP", "backup-1", "k-backup", backup, "RELEASE", "2026-12-26T00:00:00.000Z", "2026-12-26T00:05:00.000Z"),
        ],
        keyRegistry: {
          "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
          "BACKUP:backup-1:k-backup": { publicKeyPem: backup.publicKeyPem, status: "ACTIVE" },
        }, now,
      });
    }
    case "revoked-key": {
      const snapshot = createPolicySnapshot({ holdId: "hold-cs005", action: { amount: "99.00" }, createdAt: now, policy: basePolicy });
      return evaluateRole({
        snapshot,
        decisions: [vote(snapshot, "OWNER", "owner-1", "k-owner", owner), vote(snapshot, "BACKUP", "backup-1", "k-backup", backup)],
        keyRegistry: {
          "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
          "BACKUP:backup-1:k-backup": { publicKeyPem: backup.publicKeyPem, status: "REVOKED" },
        }, now,
      });
    }
    case "escalation-outside-original-pair": {
      const escKeys = [kp(), kp(), kp()];
      const snapshot = createPolicySnapshot({
        holdId: "hold-cs005-esc", action: { amount: "99.00" }, createdAt: now,
        policy: {
          ...basePolicy,
          allowRoles: ["OWNER", "BACKUP", "ESCALATION"],
          originalAuthority: { ownerId: "owner-1", backupOwnerId: "backup-1", ownerKeyId: "k-owner", backupKeyId: "k-backup" },
          escalationQuorum: {
            required: 3,
            members: [{ actorId: "esc-1", keyId: "k-esc-1" }, { actorId: "esc-2", keyId: "k-esc-2" }, { actorId: "esc-3", keyId: "k-esc-3" }],
            expiresAt: "2026-12-26T02:00:00.000Z",
          },
        },
      });
      const keyRegistry = {
        "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
        "BACKUP:backup-1:k-backup": { publicKeyPem: backup.publicKeyPem, status: "ACTIVE" },
        "ESCALATION:esc-1:k-esc-1": { publicKeyPem: escKeys[0].publicKeyPem, status: "ACTIVE" },
        "ESCALATION:esc-2:k-esc-2": { publicKeyPem: escKeys[1].publicKeyPem, status: "ACTIVE" },
        "ESCALATION:esc-3:k-esc-3": { publicKeyPem: escKeys[2].publicKeyPem, status: "ACTIVE" },
        "ESCALATION:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
      };
      return evaluateRole({
        snapshot,
        decisions: [
          vote(snapshot, "OWNER", "owner-1", "k-owner", owner, "RELEASE"),
          vote(snapshot, "BACKUP", "backup-1", "k-backup", backup, "HOLD"),
          vote(snapshot, "ESCALATION", "owner-1", "k-owner", owner, "RELEASE"),
        ],
        keyRegistry, now,
      });
    }
    case "policy-issuer-signed":
    case "policy-issuer-absent": {
      const policy = {
        quorum: { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }] },
        disagreementRule: "HOLD_ON_CONFLICT",
        allowRoles: ["OWNER"],
      };
      const signed = params.variant === "policy-issuer-signed";
      const snapshot = createPolicySnapshot({
        holdId: `hold-${params.variant}`, action: { amount: "99.00" }, createdAt: now, policy,
        ...(signed ? { issuer: { actorId: "policy-issuer-1", keyId: "k-iss-1", privateKeyPem: issuer.privateKeyPem, issuedAt: now } } : {}),
      });
      return evaluateRole({
        snapshot,
        decisions: [vote(snapshot, "OWNER", "owner-1", "k-owner", owner)],
        keyRegistry: { "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" } },
        policyIssuerKeyRegistry: { "k-iss-1": { publicKeyPem: issuer.publicKeyPem } },
        requirePolicyIssuerSignature: true,
        now,
      });
    }
    default: throw new Error(`unknown role/retained variant ${params.variant}`);
  }
}

export async function evaluateCoreguardScenario(scenario) {
  const start = process.hrtime.bigint();
  let result;
  try {
    switch (scenario.control) {
      case "CS-008": result = settlementResult(scenario.params); break;
      case "CS-001": result = await observerResult(scenario.params); break;
      case "CS-002": result = await replayResult(scenario.params); break;
      case "CS-003":
      case "CS-004": result = await verificationResult(scenario.params); break;
      case "CS-005":
      case "CS-006": result = roleResult(scenario.params); break;
      case "CS-007":
      case "CS-009": result = settlementResult(scenario.params); break;
      default: throw new Error(`unknown control ${scenario.control}`);
    }
  } catch (error) {
    result = {
      decision: "HOLD",
      code: "EVALUATION_ERROR",
      status: "ERROR",
      detail: { message: error?.message ?? String(error) },
    };
  }
  const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
  return {
    scenario_id: scenario.id,
    control: scenario.control,
    arm: "coreguard",
    ...result,
    duration_ms: Math.round(durationMs * 1000) / 1000,
  };
}

export function readFrozenScenarioFile(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}
