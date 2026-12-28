#!/usr/bin/env node
/**
 * Commercial pilot runner (offline, deterministic).
 *
 * Reads one pilot case, exercises the trust workflow, and writes a verifiable
 * pilot evidence package: report, bundle, verifier transcripts and manifest.
 * No network call, no payment, no deployment and no external audit claim.
 */

import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  createEngine,
  createExecutionRequest,
  DistributedReplayFence,
  isUnknownRecord,
  KeyRegistry,
  recordDigest,
  recoverAtomicLog,
  resolveUnknown,
  sha256Hex,
  verifyBundle,
} from "../packages/execution-trust/index.mjs";
import { verifyBundleStandalone } from "../examples/execution-trust/verify-bundle.mjs";

const PILOT_CASE_PROTOCOL = "CG-ET/1:PILOT-CASE";
const PILOT_REPORT_PROTOCOL = "CG-ET/1:PILOT-REPORT";
const PILOT_MANIFEST_PROTOCOL = "CG-ET/1:PILOT-MANIFEST";
const PILOT_REPORT_VERSION = 2;
const FIXTURE_SIGNER_KEY_ID = "pilot-reference-signer-1";
const FIXTURE_KEY_SEED_LABEL = "coreguard-execution-trust-pilot-reference-key-v2";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STANDALONE_VERIFIER = join(REPO_ROOT, "examples/execution-trust/verify-bundle.mjs");

const CRITERIA = [
  { id: "C1", key: "unknownNeverSuccess", requirement: "UNKNOWN and pre-quorum attempts never become success without explicit decisive quorum." },
  { id: "C2", key: "evidenceQuorumResolves", requirement: "A distinct-source quorum resolves UNKNOWN explicitly with quorum metadata." },
  { id: "C3", key: "contradictionDetected", requirement: "Disagreeing evidence produces CONTRADICTED instead of a guessed outcome." },
  { id: "C4", key: "replayIgnored", requirement: "An identical replay of an accepted record is ignored without a second write." },
  { id: "C5", key: "conflictRejected", requirement: "Same idempotency key with a different signed payload is rejected." },
  { id: "C6", key: "distributedReplayBlocked", requirement: "Duplicate and conflicting distributed replay claims are blocked on every shard." },
  { id: "C7", key: "staleAuthorizationRejected", requirement: "A request issued after authorization expiry is rejected by name." },
  { id: "C8", key: "bundleVerified", requirement: "The exported evidence bundle passes the package and standalone verifiers." },
  { id: "C9", key: "independentVerifierMatches", requirement: "Package, standalone function and standalone CLI verifiers return the same verdict." },
  { id: "C10", key: "tamperDetected", requirement: "Altered and truncated bundles are rejected by both verifiers." },
  { id: "C11", key: "authorizationBindingEnforced", requirement: "A validly signed request with a mismatched authorization field is rejected as a binding failure." },
  { id: "C12", key: "crashRecoveryPassed", requirement: "Orphan temp residue is cleaned, the intact chain recovers and a later append succeeds." },
  { id: "C13", key: "noSecretMaterial", requirement: "The evidence bundle contains no private key material." },
  { id: "C14", key: "evidenceQualityPassed", requirement: "Every record is signed and hash-linked, with no unresolved UNKNOWN left in the final bundle." },
];

/**
 * Deterministic public fixture signer.
 *
 * The seed is public test material used only so that the reference pilot
 * package and its committed evidence are byte-for-byte reproducible. It is
 * NOT a secret and must never be used for customer or production records.
 */
function createFixtureSigner() {
  const seed = createHash("sha256").update(FIXTURE_KEY_SEED_LABEL, "utf8").digest();
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const signingKey = createPrivateKey({ key: Buffer.concat([pkcs8Prefix, seed]), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(signingKey).export({ type: "spki", format: "pem" }).toString();
  const signer = {
    keyId: FIXTURE_SIGNER_KEY_ID,
    publicKey,
    registryEntry() {
      return {
        keyId: FIXTURE_SIGNER_KEY_ID,
        publicKey,
        status: "ACTIVE",
        notBefore: 0,
        notAfter: null,
        retiredAt: null,
        revokedAt: null,
      };
    },
    sign(payload) {
      return {
        alg: "Ed25519",
        keyId: FIXTURE_SIGNER_KEY_ID,
        value: cryptoSign(null, Buffer.from(canonicalJson(payload), "utf8"), signingKey).toString("base64url"),
      };
    },
    signRecord(record) {
      const { signature: _ignored, ...payload } = record;
      return { ...payload, signature: signer.sign(payload) };
    },
  };
  return signer;
}

function containsSecretMaterial(text) {
  const pemMarker = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  return text.includes(pemMarker) || /"privateKey"\s*:/.test(text) || /"secretKey"\s*:/.test(text);
}

function errorCode(error) {
  return error && typeof error.code === "string" && error.code.length > 0 ? error.code : "UNKNOWN_ERROR";
}

function errorCodes(result) {
  return [...new Set((result?.errors ?? []).map((entry) => entry.code).filter(Boolean))].sort();
}

function verificationSummary(result) {
  return {
    ok: result?.ok === true,
    verdict: result?.verdict ?? "INVALID",
    recordCount: Number.isInteger(result?.recordCount) ? result.recordCount : null,
    head: typeof result?.head === "string" ? result.head : null,
    checks: result?.checks ?? null,
    errorCodes: errorCodes(result),
  };
}

function assertPilotCase(caseData) {
  if (!caseData || caseData.protocol !== PILOT_CASE_PROTOCOL || caseData.version !== 2) {
    throw new Error(`pilot case must use protocol ${PILOT_CASE_PROTOCOL} version 2`);
  }
  if (!Array.isArray(caseData.payments) || caseData.payments.length < 2) {
    throw new Error("pilot case must include the clean and uncertain payment events");
  }
  for (const role of ["clean_success", "timeout_unknown_resolved"]) {
    if (!caseData.payments.some((payment) => payment.role === role)) {
      throw new Error(`pilot case is missing payment role: ${role}`);
    }
  }
  if (!Number.isInteger(caseData.policy?.quorum) || caseData.policy.quorum < 1) {
    throw new Error("pilot case policy.quorum must be a positive integer");
  }
  if (!Array.isArray(caseData.policy?.sources)) {
    throw new Error("pilot case policy.sources must be an array");
  }
}

function paymentAuthorizationFields(payment, policyVersion) {
  return {
    intentId: payment.intentId,
    amount: payment.amount,
    asset: payment.asset,
    payee: payment.payee,
    nonce: payment.nonce,
    issuedAt: payment.issuedAt,
    expiresAt: payment.expiresAt,
    policyVersion,
  };
}

async function executePilot(caseData) {
  assertPilotCase(caseData);
  const dir = mkdtempSync(join(tmpdir(), "cg-et-pilot-"));
  try {
    const signer = createFixtureSigner();
    const registry = new KeyRegistry([signer.registryEntry()]);
    const policy = caseData.policy;
    const clock = caseData.clock;
    const cleanPayment = caseData.payments.find((payment) => payment.role === "clean_success");
    const uncertainPayment = caseData.payments.find((payment) => payment.role === "timeout_unknown_resolved");
    const engine = createEngine({
      filePath: join(dir, "pilot-evidence-log.json"),
      signer,
      keyRegistry: registry,
      now: () => clock.start,
    });

    // 1. Clean payment: valid authorization -> execution request -> confirmed receipt.
    const cleanAuth = await engine.authorize(paymentAuthorizationFields(cleanPayment, policy.policyVersion));
    const cleanRequest = await engine.requestExecution({
      authorization: cleanAuth.record,
      target: cleanPayment.target,
      calldataHash: cleanPayment.calldataHash,
      issuedAt: cleanPayment.requestAt,
    });
    const cleanObservation = await engine.observe({
      request: cleanRequest.record,
      outcome: cleanPayment.observation.outcome,
      source: cleanPayment.observation.source,
      receiptId: cleanPayment.observation.receiptId,
      observedAt: cleanPayment.observation.observedAt,
      issuedAt: cleanPayment.observation.observedAt,
      detail: cleanPayment.observation.detail ?? null,
    });

    // 2. Uncertain payment: timeout observation stays UNKNOWN until explicit quorum.
    const unknownAuth = await engine.authorize(paymentAuthorizationFields(uncertainPayment, policy.policyVersion));
    const unknownRequest = await engine.requestExecution({
      authorization: unknownAuth.record,
      target: uncertainPayment.target,
      calldataHash: uncertainPayment.calldataHash,
      issuedAt: uncertainPayment.requestAt,
    });
    const unknownObservation = await engine.observe({
      request: unknownRequest.record,
      outcome: uncertainPayment.observation.outcome,
      source: uncertainPayment.observation.source,
      receiptId: uncertainPayment.observation.receiptId,
      observedAt: uncertainPayment.observation.observedAt,
      issuedAt: uncertainPayment.observation.observedAt,
      detail: uncertainPayment.observation.detail ?? null,
    });

    const reconciliationSteps = Array.isArray(uncertainPayment.reconciliation?.steps)
      ? uncertainPayment.reconciliation.steps
      : [];
    const resolutionChecks = [];
    let finalResolution = null;
    for (let index = 0; index < reconciliationSteps.length; index++) {
      const step = reconciliationSteps[index];
      const pure = resolveUnknown({
        unknownRecord: unknownObservation.record,
        candidates: step.candidates,
        quorum: policy.quorum,
      });
      resolutionChecks.push({
        label: step.label,
        at: step.at,
        expectedState: step.expect,
        actualState: pure.state,
        reason: pure.reason,
        quorum: pure.quorum,
        evidenceCount: pure.evidenceCount,
        distinctSources: pure.distinctSources,
        successSources: pure.successSources,
        failureSources: pure.failureSources,
        conflictingSources: pure.conflictingSources,
        neverDefaultedToSuccess: pure.neverDefaultedToSuccess === true,
        passed: pure.state === step.expect,
      });
      if (index === reconciliationSteps.length - 1) {
        finalResolution = await engine.resolveUnknown({
          unknownRecord: unknownObservation.record,
          candidates: step.candidates,
          quorum: policy.quorum,
          issuedAt: step.resolutionIssuedAt ?? step.at,
        });
      }
    }

    // 3. Stale authorization: authorization is validly signed, request after expiry is refused.
    const stale = caseData.controls.staleAuthorization;
    const staleAuth = await engine.authorize(paymentAuthorizationFields(stale, policy.policyVersion));
    const beforeStaleAttempt = (await engine.log.read()).count;
    let staleCode = null;
    try {
      await engine.requestExecution({
        authorization: staleAuth.record,
        target: stale.target,
        calldataHash: stale.calldataHash,
        issuedAt: stale.requestAt,
      });
    } catch (error) {
      staleCode = errorCode(error);
    }
    const afterStaleAttempt = (await engine.log.read()).count;

    // 4. Journal-level replay: identical payload ignored, different signed payload refused.
    const beforeReplay = (await engine.log.read()).count;
    const duplicateReplay = await engine.log.append(cleanAuth.record);
    let journalConflictCode = null;
    const conflictingRecord = signer.signRecord({
      ...cleanAuth.record,
      amount: caseData.controls.replay.mutatedAmount,
    });
    try {
      await engine.log.append(conflictingRecord);
    } catch (error) {
      journalConflictCode = errorCode(error);
    }
    const afterReplay = (await engine.log.read()).count;

    // 5. Distributed replay fence across three independent shard files.
    const distributed = caseData.controls.distributedReplay;
    const fence = new DistributedReplayFence(
      distributed.shards.map((shardName) => join(dir, shardName))
    );
    const conflictDigest = `sha256:${sha256Hex(`${distributed.digest}:conflict`)}`;
    const firstClaim = await fence.claim({
      intentId: distributed.intentId,
      digest: distributed.digest,
      now: cleanPayment.requestAt,
    });
    const duplicateClaim = await fence.claim({
      intentId: distributed.intentId,
      digest: distributed.digest,
      now: cleanPayment.requestAt + 1,
    });
    const conflictClaim = await fence.claim({
      intentId: distributed.intentId,
      digest: conflictDigest,
      now: cleanPayment.requestAt + 2,
    });

    // 6. Export the final valid bundle and verify it three ways.
    const finalStep = reconciliationSteps[reconciliationSteps.length - 1] ?? {};
    const bundleIssuedAt = (finalStep.resolutionIssuedAt ?? finalStep.at ?? unknownObservation.record.observedAt) + 60;
    const bundle = await engine.exportBundle({ issuedAt: bundleIssuedAt });
    const packageVerification = verifyBundle(bundle);
    const standaloneVerification = verifyBundleStandalone(bundle);

    const preparedBundlePath = join(dir, "prepared-bundle.json");
    const bundleText = `${JSON.stringify(bundle, null, 2)}\n`;
    writeFileSync(preparedBundlePath, bundleText, "utf8");
    const cliRun = spawnSync(process.execPath, [STANDALONE_VERIFIER, "--bundle", preparedBundlePath], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    let cliResult = null;
    try {
      cliResult = JSON.parse(cliRun.stdout);
    } catch {
      cliResult = null;
    }

    // 7. Negative controls: altered bundle, truncated rollback, and a signed binding forgery.
    const tamperedBundle = JSON.parse(JSON.stringify(bundle));
    const firstAuthEntry = tamperedBundle.records.find((entry) => entry.record.kind === "AUTHORIZATION");
    if (firstAuthEntry) firstAuthEntry.record.payee = caseData.controls.tamper.mutatedPayee;
    const tamperedPackage = verifyBundle(tamperedBundle);
    const tamperedStandalone = verifyBundleStandalone(tamperedBundle);

    const truncatedBundle = JSON.parse(JSON.stringify(bundle));
    truncatedBundle.records = truncatedBundle.records.slice(0, Math.max(0, truncatedBundle.records.length - 2));
    const truncatedPackage = verifyBundle(truncatedBundle);
    const truncatedStandalone = verifyBundleStandalone(truncatedBundle);

    const bindingEngine = createEngine({
      filePath: join(dir, "binding-attack-log.json"),
      signer,
      keyRegistry: registry,
      now: () => cleanPayment.issuedAt,
    });
    const bindingAuth = await bindingEngine.authorize(paymentAuthorizationFields(cleanPayment, policy.policyVersion));
    const validBoundRequest = createExecutionRequest(signer, {
      authorization: bindingAuth.record,
      target: cleanPayment.target,
      calldataHash: cleanPayment.calldataHash,
      issuedAt: cleanPayment.requestAt,
    });
    const forgedRequest = signer.signRecord({
      ...validBoundRequest,
      amount: caseData.controls.bindingAttack.mutatedAmount,
    });
    await bindingEngine.log.append(forgedRequest);
    const bindingBundle = await bindingEngine.exportBundle({ issuedAt: cleanPayment.requestAt + 30 });
    const bindingPackage = verifyBundle(bindingBundle);
    const bindingStandalone = verifyBundleStandalone(bindingBundle);

    // 8. Crash recovery: orphan temp residue next to a complete log, then a successful append.
    const recovery = caseData.controls.crashRecovery;
    const recoveryLogPath = join(dir, "recovery-log.json");
    const recoveryEngine = createEngine({
      filePath: recoveryLogPath,
      signer,
      keyRegistry: registry,
      now: () => recovery.probe.issuedAt,
    });
    const probeAuth = await recoveryEngine.authorize(paymentAuthorizationFields(recovery.probe, policy.policyVersion));
    const probeRequest = await recoveryEngine.requestExecution({
      authorization: probeAuth.record,
      target: recovery.probe.target,
      calldataHash: recovery.probe.calldataHash,
      issuedAt: recovery.probe.requestAt,
    });
    await recoveryEngine.observe({
      request: probeRequest.record,
      outcome: "SUCCESS",
      source: recovery.probe.source,
      receiptId: recovery.probe.receiptId,
      observedAt: recovery.probe.observedAt,
      issuedAt: recovery.probe.observedAt,
      detail: "Recovery probe settlement confirmed before the simulated interrupted write.",
    });
    writeFileSync(join(dir, ".recovery-log.json.tmp.99999.deadbeef"), "{\"protocol\":", "utf8");
    const recoveryResult = await recoverAtomicLog(recoveryLogPath, { keyRegistry: registry });
    const postRecoveryAuth = await recoveryEngine.authorize(
      paymentAuthorizationFields(recovery.postRecovery, policy.policyVersion)
    );
    const recoveryBundle = await recoveryEngine.exportBundle({
      issuedAt: recovery.postRecovery.issuedAt + 10,
    });
    const recoveryPackage = verifyBundle(recoveryBundle);
    const recoveryStandalone = verifyBundleStandalone(recoveryBundle);

    // 9. Evidence quality and measured logical timings.
    const recordKinds = {};
    for (const entry of bundle.records) {
      recordKinds[entry.record.kind] = (recordKinds[entry.record.kind] ?? 0) + 1;
    }
    const signedRecords = bundle.records.filter(
      (entry) => typeof entry.record?.signature?.value === "string" && entry.record.signature.value.length > 0
    ).length;
    const unknownRecords = bundle.records.filter((entry) => isUnknownRecord(entry.record));
    const resolvedUnknownDigests = new Set(
      bundle.records
        .filter((entry) => entry.record.kind === "RESOLUTION")
        .map((entry) => entry.record.unknownDigest)
    );
    const unresolvedUnknownRecords = unknownRecords.filter(
      (entry) => !resolvedUnknownDigests.has(recordDigest(entry.record))
    ).length;

    const preQuorumChecks = resolutionChecks.slice(0, -1);
    const finalCheck = resolutionChecks[resolutionChecks.length - 1] ?? null;
    const unknownAt = uncertainPayment.observation.observedAt;
    const resolvedAt = finalStep.resolutionIssuedAt ?? finalStep.at ?? unknownAt;
    const requestAt = uncertainPayment.requestAt;

    const acceptance = {
      unknownNeverSuccess:
        preQuorumChecks.length >= 3 &&
        preQuorumChecks.every((check) => check.passed && check.actualState !== "CONFIRMED_SUCCESS"),
      evidenceQuorumResolves:
        finalCheck?.passed === true &&
        finalResolution?.status === "CONFIRMED_SUCCESS" &&
        finalResolution?.resolution?.neverDefaultedToSuccess === true &&
        finalResolution?.record?.state === "CONFIRMED_SUCCESS",
      contradictionDetected: resolutionChecks.some(
        (check) => check.expectedState === "CONTRADICTED" && check.actualState === "CONTRADICTED"
      ),
      replayIgnored: duplicateReplay.status === "DUPLICATE_IGNORED" && afterReplay === beforeReplay,
      conflictRejected: journalConflictCode === "IDEMPOTENCY_CONFLICT" && afterReplay === beforeReplay,
      distributedReplayBlocked:
        firstClaim.status === "ACCEPTED" &&
        firstClaim.executionAllowed === true &&
        duplicateClaim.status === "REPLAY_DUPLICATE" &&
        duplicateClaim.executionAllowed === false &&
        conflictClaim.status === "CONFLICT" &&
        conflictClaim.executionAllowed === false,
      staleAuthorizationRejected:
        staleCode === "AUTHORIZATION_EXPIRED" && afterStaleAttempt === beforeStaleAttempt,
      bundleVerified:
        packageVerification.ok === true &&
        standaloneVerification.ok === true &&
        bundle.records.length === 8 &&
        packageVerification.recordCount === 8,
      independentVerifierMatches:
        packageVerification.ok === standaloneVerification.ok &&
        packageVerification.verdict === standaloneVerification.verdict &&
        cliRun.status === 0 &&
        cliResult?.ok === true &&
        cliResult?.verdict === packageVerification.verdict &&
        cliResult?.recordCount === packageVerification.recordCount,
      tamperDetected:
        packageVerification.ok === true &&
        tamperedPackage.ok === false &&
        tamperedStandalone.ok === false &&
        truncatedPackage.ok === false &&
        truncatedStandalone.ok === false &&
        tamperedPackage.errors.length > 0 &&
        truncatedPackage.errors.length > 0,
      authorizationBindingEnforced:
        bindingPackage.ok === false &&
        bindingStandalone.ok === false &&
        errorCodes(bindingPackage).includes("REQUEST_BINDING_MISMATCH") &&
        errorCodes(bindingStandalone).includes("REQUEST_BINDING_MISMATCH"),
      crashRecoveryPassed:
        recoveryResult.ok === true &&
        recoveryResult.status === "RECOVERED" &&
        recoveryResult.cleanedTempFiles >= 1 &&
        recoveryResult.count === 3 &&
        postRecoveryAuth.status === "APPENDED" &&
        recoveryPackage.ok === true &&
        recoveryStandalone.ok === true,
      noSecretMaterial: !containsSecretMaterial(bundleText),
      evidenceQualityPassed:
        signedRecords === bundle.records.length &&
        unresolvedUnknownRecords === 0 &&
        packageVerification.checks?.chain === true &&
        packageVerification.checks?.signatures === true &&
        packageVerification.checks?.proofCarrying === true &&
        packageVerification.checks?.replayResistance === true &&
        packageVerification.checks?.unknownSemantics === true &&
        packageVerification.checks?.continuity === true,
    };
    const allPassed = Object.values(acceptance).every(Boolean);

    const criteria = CRITERIA.map((criterion) => ({
      id: criterion.id,
      key: criterion.key,
      requirement: criterion.requirement,
      result: acceptance[criterion.key] ? "PASS" : "FAIL",
    }));

    const report = {
      protocol: PILOT_REPORT_PROTOCOL,
      version: PILOT_REPORT_VERSION,
      caseId: caseData.caseId,
      caseTitle: caseData.title,
      caseKind: caseData.caseKind,
      product: caseData.product,
      customerAttached: caseData.customerAttached === true,
      status: allPassed ? "PILOT_REPORT_READY" : "PILOT_FINDINGS",
      acceptance,
      criteria,
      metrics: {
        unknownCases: 1,
        unknownResolvedExplicitly: finalResolution?.status === "CONFIRMED_SUCCESS" ? 1 : 0,
        unknownRemainingOpen: unresolvedUnknownRecords,
        reconciliationSteps: reconciliationChecksCount(resolutionChecks),
        reconcileSteps: reconciliationChecksCount(resolutionChecks),
        replayAttempts: 2,
        replayBlocked:
          (duplicateReplay.status === "DUPLICATE_IGNORED" ? 1 : 0) +
          (journalConflictCode === "IDEMPOTENCY_CONFLICT" ? 1 : 0),
        distributedReplayAttempts: 2,
        distributedReplayBlocked:
          (duplicateClaim.status === "REPLAY_DUPLICATE" && duplicateClaim.executionAllowed === false ? 1 : 0) +
          (conflictClaim.status === "CONFLICT" && conflictClaim.executionAllowed === false ? 1 : 0),
        staleAttempts: 1,
        staleBlocked: staleCode === "AUTHORIZATION_EXPIRED" && afterStaleAttempt === beforeStaleAttempt ? 1 : 0,
        tamperAttempts: 2,
        tamperDetected:
          (tamperedPackage.ok === false && tamperedStandalone.ok === false ? 1 : 0) +
          (truncatedPackage.ok === false && truncatedStandalone.ok === false ? 1 : 0),
        bindingAttempts: 1,
        bindingDetected:
          bindingPackage.ok === false &&
          bindingStandalone.ok === false &&
          errorCodes(bindingPackage).includes("REQUEST_BINDING_MISMATCH")
            ? 1
            : 0,
        crashRecoveryAttempts: 1,
        crashRecovered: recoveryResult.ok === true && recoveryResult.status === "RECOVERED" ? 1 : 0,
        recordsInBundle: bundle.records.length,
        signedRecords,
        unresolvedUnknownRecordsInBundle: unresolvedUnknownRecords,
        productionWallClockMeasured: false,
      },
      latency: {
        mode: "logical_clock",
        measuredFromWallClock: false,
        clockStart: clock.start,
        timeoutSeconds: clock.timeoutSeconds,
        cleanConfirmationSeconds: cleanPayment.observation.observedAt - cleanPayment.requestAt,
        unknownDetectionSeconds: unknownAt - requestAt,
        reconciliationSeconds: resolvedAt - unknownAt,
        requestToResolutionSeconds: resolvedAt - requestAt,
        note: "Deterministic logical-clock durations derived from case event offsets; this offline reference case does not measure production wall-clock latency.",
      },
      evidenceQuality: {
        recordKinds,
        signedRecords,
        hashLinkedRecords: bundle.records.length,
        proofCarryingChecksPassed: packageVerification.checks?.proofCarrying === true,
        chainChecksPassed: packageVerification.checks?.chain === true,
        signatureChecksPassed: packageVerification.checks?.signatures === true,
        replayResistancePassed: packageVerification.checks?.replayResistance === true,
        unknownSemanticsPassed: packageVerification.checks?.unknownSemantics === true,
        continuityChecksPassed: packageVerification.checks?.continuity === true,
        unresolvedUnknownRecordsInBundle: unresolvedUnknownRecords,
      },
      verification: {
        packageVerifier: verificationSummary(packageVerification),
        standaloneVerifier: verificationSummary(standaloneVerification),
        standaloneCli: {
          exitCode: cliRun.status,
          ok: cliResult?.ok === true,
          verdict: cliResult?.verdict ?? "INVALID",
          recordCount: Number.isInteger(cliResult?.recordCount) ? cliResult.recordCount : null,
          matchesPackage: cliResult?.ok === packageVerification.ok && cliResult?.verdict === packageVerification.verdict,
        },
      },
      negativeControls: {
        tamperedPayee: {
          mutation: "AUTHORIZATION.payee",
          packageOk: tamperedPackage.ok === true,
          packageVerdict: tamperedPackage.verdict,
          packageErrorCodes: errorCodes(tamperedPackage),
          standaloneOk: tamperedStandalone.ok === true,
          standaloneVerdict: tamperedStandalone.verdict,
          standaloneErrorCodes: errorCodes(tamperedStandalone),
        },
        truncatedRollback: {
          originalRecords: bundle.records.length,
          truncatedRecords: truncatedBundle.records.length,
          packageOk: truncatedPackage.ok === true,
          packageVerdict: truncatedPackage.verdict,
          packageErrorCodes: errorCodes(truncatedPackage),
          standaloneOk: truncatedStandalone.ok === true,
          standaloneVerdict: truncatedStandalone.verdict,
          standaloneErrorCodes: errorCodes(truncatedStandalone),
        },
        bindingAttack: {
          mutation: "EXECUTION_REQUEST.amount vs AUTHORIZATION.amount",
          originalAmount: cleanPayment.amount,
          mutatedAmount: caseData.controls.bindingAttack.mutatedAmount,
          packageOk: bindingPackage.ok === true,
          packageVerdict: bindingPackage.verdict,
          packageErrorCodes: errorCodes(bindingPackage),
          standaloneOk: bindingStandalone.ok === true,
          standaloneVerdict: bindingStandalone.verdict,
          standaloneErrorCodes: errorCodes(bindingStandalone),
        },
      },
      reconciliation: {
        quorum: policy.quorum,
        distinctSources: policy.sources,
        checks: resolutionChecks,
        finalStatus: finalResolution?.status ?? "UNRESOLVED",
        finalReason: finalResolution?.resolution?.reason ?? "NO_TERMINAL_RESOLUTION",
        finalDistinctSources: finalResolution?.resolution?.distinctSources ?? 0,
        neverDefaultedToSuccess: finalResolution?.resolution?.neverDefaultedToSuccess === true,
      },
      distributedReplay: {
        shardCount: distributed.shards.length,
        firstClaim: firstClaim.status,
        duplicateClaim: duplicateClaim.status,
        conflictClaim: conflictClaim.status,
        duplicateBlocked: duplicateClaim.executionAllowed === false,
        conflictBlocked: conflictClaim.executionAllowed === false,
      },
      crashRecovery: {
        status: recoveryResult.status,
        cleanedTempFiles: recoveryResult.cleanedTempFiles,
        recordsRecovered: recoveryResult.count,
        postRecoveryAppend: postRecoveryAuth.status,
        recoveredBundlePackageOk: recoveryPackage.ok === true,
        recoveredBundleStandaloneOk: recoveryStandalone.ok === true,
      },
      recordDigests: {
        cleanAuthorization: recordDigest(cleanAuth.record),
        cleanRequest: recordDigest(cleanRequest.record),
        cleanObservation: recordDigest(cleanObservation.record),
        unknownAuthorization: recordDigest(unknownAuth.record),
        unknownRequest: recordDigest(unknownRequest.record),
        unknownObservation: recordDigest(unknownObservation.record),
        staleAuthorization: recordDigest(staleAuth.record),
        resolution: finalResolution?.record ? recordDigest(finalResolution.record) : null,
      },
      case: caseData,
      boundaries: {
        networkCall: "NOT_PERFORMED",
        deployment: "NOT_DEPLOYED",
        externalAudit: "NOT_PERFORMED",
        externalPilot: "NOT_PERFORMED",
        paidPilot: "NOT_PERFORMED",
        customerData: "NONE",
        dataOrigin: "synthetic_reference_case",
        verifiedNotSafe: true,
      },
      limits: [
        "Reference case uses synthetic data and logical timestamps; no customer data, customer integration or production wall-clock measurement is included.",
        "Offline workflow only: no network call, no payment instruction, no transaction broadcast and no contract deployment was performed.",
        "No independent third-party security audit has been performed; internal adversarial tests are not a substitute.",
        "VERIFIED != SAFE: a valid evidence chain proves record integrity and bindings, not payment safety, settlement finality or absence of fraud.",
        "The fixture signing key is a public deterministic test key; a customer pilot must use customer-controlled key custody outside this repository.",
      ],
    };

    return {
      report,
      bundle,
      packageVerification,
      standaloneVerification,
      cliResult,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function reconciliationChecksCount(checks) {
  return Array.isArray(checks) ? checks.length : 0;
}

/** Run the pilot case and return only the deterministic report. */
export async function runPilot(caseData) {
  const executed = await executePilot(caseData);
  return executed.report;
}

function renderReportMarkdown(report) {
  const acceptanceRows = report.criteria
    .map((criterion) => `| ${criterion.id} | ${criterion.requirement} | ${criterion.result} |`)
    .join("\n");
  const resolutionRows = report.reconciliation.checks
    .map(
      (check) =>
        `| ${check.label} | ${check.expectedState} | ${check.actualState} | ${check.distinctSources} | ${check.reason} |`
    )
    .join("\n");
  const verificationRows = [
    ["Package verifier", report.verification.packageVerifier],
    ["Standalone verifier", report.verification.standaloneVerifier],
  ]
    .map(
      ([name, result]) =>
        `| ${name} | ${result.ok ? "PASS" : "FAIL"} | \`${result.verdict}\` | ${result.recordCount ?? "-"} |`
    )
    .join("\n");
  const negativeRows = [
    ["Tampered payee", report.negativeControls.tamperedPayee],
    ["Truncated rollback", report.negativeControls.truncatedRollback],
    ["Signed binding forgery", report.negativeControls.bindingAttack],
  ]
    .map(
      ([name, result]) =>
        `| ${name} | rejected in package verifier: ${result.packageOk ? "NO" : "YES"}; standalone: ${result.standaloneOk ? "NO" : "YES"} | ${result.packageErrorCodes.join(", ")} |`
    )
    .join("\n");
  const recordKindRows = Object.entries(report.evidenceQuality.recordKinds)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, count]) => `| ${kind} | ${count} |`)
    .join("\n");
  return `# CoreGuard Execution Trust — Prepared Pilot Report

**Case:** ${report.caseTitle} (\`${report.caseId}\`)  
**Status:** \`${report.status}\`  
**Case kind:** \`${report.caseKind}\` — synthetic reference case, no customer data, no customer pilot performed.  
**Product:** ${report.product}

## Executive readout

- Acceptance criteria: **${report.criteria.filter((criterion) => criterion.result === "PASS").length}/${report.criteria.length} PASS**.
- Evidence bundle: **${report.metrics.recordsInBundle} signed records**, verified by the package verifier and the standalone zero-import verifier.
- UNKNOWN control: **1 execution stayed explicit UNKNOWN** until a distinct-source quorum resolved it; ${report.metrics.reconciliationSteps} deterministic reconciliation checks were recorded.
- Replay and stale authorization controls: **${report.metrics.replayBlocked + report.metrics.distributedReplayBlocked} replay attempts blocked**, **${report.metrics.staleBlocked} stale request blocked**, **${report.metrics.bindingDetected} signed binding forgery rejected**.
- Integrity controls: **${report.metrics.tamperDetected} tampering attempts rejected**; crash recovery cleaned residue and accepted a later append.
- Boundaries: \`networkCall: ${report.boundaries.networkCall}\`, \`deployment: ${report.boundaries.deployment}\`, \`externalAudit: ${report.boundaries.externalAudit}\`, \`paidPilot: ${report.boundaries.paidPilot}\`, \`VERIFIED != SAFE\`.

## Case definition

- Flow: ${report.caseTitle}.
- Policy: \`${report.case.policy.policyVersion}\`, quorum ${report.case.policy.quorum} of distinct decisive sources (${report.case.policy.sources.join(", ")}).
- Clock: logical start \`${report.case.clock.startIso}\` (${report.case.clock.start}); timeout ${report.case.clock.timeoutSeconds}s. Logical timestamps make the report deterministic; production wall-clock latency was not measured.
- Data origin: ${report.case.dataOrigin}

## Acceptance criteria

| ID | Criterion | Result |
|---|---|---|
${acceptanceRows}

## UNKNOWN reconciliation

| Step | Expected | Observed | Distinct sources | Reason |
|---|---|---|---|---|
${resolutionRows}

Final status: \`${report.reconciliation.finalStatus}\` (${report.reconciliation.finalReason}); distinct sources: ${report.reconciliation.finalDistinctSources}; never defaulted to success: ${report.reconciliation.neverDefaultedToSuccess}.

## Measured logical timings

| Measure | Logical seconds |
|---|---|
| Clean payment confirmation after request | ${report.latency.cleanConfirmationSeconds} |
| UNKNOWN detection after request | ${report.latency.unknownDetectionSeconds} |
| Reconciliation after UNKNOWN detection | ${report.latency.reconciliationSeconds} |
| Request to explicit resolution | ${report.latency.requestToResolutionSeconds} |

These are deterministic offsets from the case clock, not production wall-clock measurements.

## Evidence quality

| Record kind | Count |
|---|---|
${recordKindRows}

- Signed records: ${report.evidenceQuality.signedRecords}/${report.metrics.recordsInBundle}; hash-linked: ${report.evidenceQuality.hashLinkedRecords}/${report.metrics.recordsInBundle}.
- Unresolved UNKNOWN records remaining in the final bundle: ${report.evidenceQuality.unresolvedUnknownRecordsInBundle}.

## Independent verification

| Verifier | Result | Verdict | Records |
|---|---|---|---|
${verificationRows}
| Standalone CLI | ${report.verification.standaloneCli.exitCode === 0 ? "PASS" : "FAIL"} | \`${report.verification.standaloneCli.verdict}\` | ${report.verification.standaloneCli.recordCount ?? "-"} |

## Negative controls

| Control | Detection | Package error codes |
|---|---|---|
${negativeRows}

## Crash recovery

- Recovery status: \`${report.crashRecovery.status}\`; orphan temp files cleaned: ${report.crashRecovery.cleanedTempFiles}; records recovered: ${report.crashRecovery.recordsRecovered}.
- Post-recovery append: \`${report.crashRecovery.postRecoveryAppend}\`; recovered bundle verifies: package ${report.crashRecovery.recoveredBundlePackageOk ? "PASS" : "FAIL"}, standalone ${report.crashRecovery.recoveredBundleStandaloneOk ? "PASS" : "FAIL"}.

## Reproduce and verify offline

\`\`\`text
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json --out <pilot-dir>
$ node examples/execution-trust/verify-bundle.mjs --bundle <pilot-dir>/bundle.json
$ node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>
\`\`\`

The evidence directory contains \`bundle.json\`, package and standalone verification transcripts, this report (JSON and Markdown), and \`pilot-manifest.json\` with SHA-256 digests of every artifact.

## Boundaries and limits

${report.limits.map((limit) => `- ${limit}`).join("\n")}
`;
}

function writePackageArtifacts(outDir, executed) {
  const reportText = `${JSON.stringify(executed.report, null, 2)}\n`;
  const bundleText = `${JSON.stringify(executed.bundle, null, 2)}\n`;
  const packageText = `${JSON.stringify(executed.packageVerification, null, 2)}\n`;
  const standaloneText = `${JSON.stringify(executed.standaloneVerification, null, 2)}\n`;
  const reportMarkdown = renderReportMarkdown(executed.report);
  const readme = `# Prepared Pilot Evidence Package\n\n**Case:** ${executed.report.caseTitle} (\`${executed.report.caseId}\`)  \n**Status:** \`${executed.report.status}\`  \n**Data:** ${executed.report.boundaries.dataOrigin}; no customer data and no customer pilot.\n\n## Files\n\n| File | Role |\n|---|---|\n| \`bundle.json\` | Signed, hash-linked evidence bundle with continuity checkpoint |\n| \`report.json\` | Machine-readable pilot report and acceptance criteria |\n| \`report.md\` | Human-readable pilot readout |\n| \`verification-package.json\` | Package verifier transcript |\n| \`verification-standalone.json\` | Standalone zero-import verifier transcript |\n| \`pilot-manifest.json\` | SHA-256 digests of every artifact above and the case digest |\n\n## Verify offline\n\n\`\`\`text\n$ node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>\n$ node examples/execution-trust/verify-bundle.mjs --bundle <pilot-dir>/bundle.json\n\`\`\`\n\nThe verifier uses only Node built-ins and the standalone verifier. It checks artifact digests, the bundle verdict, report readiness, declared boundaries, transcript parity and the absence of private key material.\n\n## Boundaries\n\nNo network call, payment, transaction broadcast, contract deployment or external audit was performed. \`VERIFIED != SAFE\`: a valid evidence chain does not prove payment safety or settlement finality. The bundle uses a public deterministic fixture signing key and must not be used as production key material.\n`;
  const files = {
    "README.md": readme,
    "bundle.json": bundleText,
    "verification-package.json": packageText,
    "verification-standalone.json": standaloneText,
    "report.json": reportText,
    "report.md": reportMarkdown,
  };
  mkdirSync(outDir, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(outDir, name), contents, "utf8");
  }
  const fileDigests = {};
  for (const name of Object.keys(files).sort()) {
    fileDigests[name] = `sha256:${sha256Hex(files[name])}`;
  }
  const caseData = executed.report.case;
  const manifest = {
    protocol: PILOT_MANIFEST_PROTOCOL,
    version: 1,
    caseId: executed.report.caseId,
    caseDigest: `sha256:${sha256Hex(canonicalJson(caseData))}`,
    files: fileDigests,
    verification: {
      bundle: "bundle.json",
      packageTranscript: "verification-package.json",
      standaloneTranscript: "verification-standalone.json",
    },
    boundaries: executed.report.boundaries,
  };
  writeFileSync(join(outDir, "pilot-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

/**
 * Run the pilot and write a complete evidence package.
 * The output is deterministic for a given case and repository tree.
 */
export async function writePilotPackage(caseData, outDir) {
  if (typeof outDir !== "string" || outDir.length === 0) {
    throw new Error("outDir is required");
  }
  const executed = await executePilot(caseData);
  const manifest = writePackageArtifacts(outDir, executed);
  return { report: executed.report, manifest };
}

function parseArgs(argv) {
  const args = { casePath: null, outDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--case") args.casePath = argv[++i];
    else if (argv[i] === "--out") args.outDir = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const casePath = args.casePath ?? "examples/execution-trust/pilot-case.json";
  const caseData = JSON.parse(readFileSync(casePath, "utf8"));
  let report;
  if (args.outDir) {
    const result = await writePilotPackage(caseData, args.outDir);
    report = result.report;
  } else {
    report = await runPilot(caseData);
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.status === "PILOT_REPORT_READY" ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith("execution-trust-pilot.mjs")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}
