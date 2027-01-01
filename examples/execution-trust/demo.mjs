#!/usr/bin/env node
/**
 * Live offline demonstration of Independent Execution Trust Infrastructure.
 * Shows: authorization -> request -> UNKNOWN -> explicit resolution -> replay
 * refusal -> tamper detection -> crash recovery. No network, no deployment.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEngine,
  createSigner,
  KeyRegistry,
  verifyBundle,
  recoverAtomicLog,
  DistributedReplayFence,
  createWitnessSigner,
  createWitnessRegistry,
  createTimestampProof,
  attachTimestampProof,
} from "../../packages/execution-trust/index.mjs";
import { verifyBundleStandalone } from "./verify-bundle.mjs";

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-demo-"));
  try {
    const logPath = join(dir, "evidence-log.json");
    const now = 1_700_000_000;
    const signer = createSigner({ keyId: "demo-signer-1", notBefore: 0 });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: logPath, signer, keyRegistry: registry, now: () => now });

    const auth = await engine.authorize({
      intentId: "intent-demo-001",
      amount: 250,
      asset: "USDC",
      payee: "merchant-demo-001",
      nonce: "demo-nonce-001",
      issuedAt: now,
      expiresAt: now + 300,
    });
    const request = await engine.requestExecution({
      authorization: auth.record,
      target: "rail:settlement",
      calldataHash: "sha256:demo-calldata",
      issuedAt: now + 10,
    });
    const observed = await engine.observe({
      request: request.record,
      source: "primary-rpc",
      observedAt: now + 20,
      issuedAt: now + 20,
    });
    const stillUnknown = await engine.resolveUnknown({
      unknownRecord: observed.record,
      candidates: [{ source: "primary-rpc", outcome: "UNKNOWN" }],
      quorum: 2,
      issuedAt: now + 21,
    });
    const resolved = await engine.resolveUnknown({
      unknownRecord: observed.record,
      candidates: [
        { source: "rpc-a", outcome: "SUCCESS", receiptId: "receipt-a" },
        { source: "rpc-b", outcome: "SUCCESS", receiptId: "receipt-b" },
      ],
      quorum: 2,
      issuedAt: now + 30,
    });

    const replayAuth = await engine.log.append(auth.record);

    const staleAuth = await engine.authorize({
      intentId: "intent-demo-stale",
      amount: 250,
      asset: "USDC",
      payee: "merchant-demo-001",
      nonce: "demo-nonce-stale",
      issuedAt: now,
      expiresAt: now + 5,
    });
    let staleAuthorization = null;
    try {
      await engine.requestExecution({
        authorization: staleAuth.record,
        target: "rail:settlement",
        calldataHash: "sha256:demo-stale-calldata",
        issuedAt: now + 10,
      });
    } catch (error) {
      staleAuthorization = error?.code ?? "UNKNOWN_ERROR";
    }
    const fence = new DistributedReplayFence([
      join(dir, "shard-a.json"),
      join(dir, "shard-b.json"),
      join(dir, "shard-c.json"),
    ]);
    const claimFirst = await fence.claim({ intentId: "intent-demo-001", digest: "sha256:demo-claim", now });
    const claimReplay = await fence.claim({ intentId: "intent-demo-001", digest: "sha256:demo-claim", now: now + 1 });
    const claimConflict = await fence.claim({ intentId: "intent-demo-001", digest: "sha256:other-claim", now: now + 2 });

    const bundle = await engine.exportBundle({ issuedAt: now + 40 });
    const valid = verifyBundle(bundle);
    const independentValid = verifyBundleStandalone(bundle);
    const tampered = JSON.parse(JSON.stringify(bundle));
    tampered.records[0].record.amount = 9999;
    const tamperCheck = verifyBundle(tampered);
    const independentTamperCheck = verifyBundleStandalone(tampered);

    // Distributed trusted timestamp: 2-of-3 independent witnesses sign the checkpoint digest.
    const witnessSigners = [1, 2, 3].map((n) => createWitnessSigner({ witnessId: `demo-witness-${n}`, keyId: `demo-witness-key-${n}` }));
    const witnessRegistry = createWitnessRegistry(witnessSigners.map((w) => w.registryEntry()));
    const timestampProof = createTimestampProof({
      checkpoint: bundle.checkpoint,
      registry: witnessRegistry,
      witnesses: witnessSigners.slice(0, 2),
      issuedAt: now + 45,
      expiresAt: now + 360,
      required: 2,
    });
    const timedBundle = attachTimestampProof(bundle, timestampProof);
    const timedValid = verifyBundle(timedBundle, { now: now + 50 });
    const timedStandalone = verifyBundleStandalone(timedBundle, { now: now + 50 });
    const tamperedTimestamp = JSON.parse(JSON.stringify(timedBundle));
    tamperedTimestamp.timestampProof.receipts[1].issuedAt += 1;
    const timedTamperCheck = verifyBundle(tamperedTimestamp, { now: now + 50 });
    const timedStandaloneTamperCheck = verifyBundleStandalone(tamperedTimestamp, { now: now + 50 });
    // Simulate an interrupted write: unreferenced temp residue next to the complete log.
    writeFileSync(join(dir, ".evidence-log.json.tmp.99999.deadbeef"), "{\"protocol\":", "utf8");
    const recovered = await recoverAtomicLog(logPath, { keyRegistry: registry });

    const summary = {
      demo: "CG-ET/1",
      authorization: auth.record.authorizationId,
      request: request.record.requestId,
      unknownObservation: observed.record.observationId,
      unresolvedBeforeEvidence: stillUnknown.status,
      resolvedAfterQuorum: resolved.status,
      replayAuthStatus: replayAuth.status,
      staleAuthorization,
      replayFence: {
        first: claimFirst.status,
        duplicate: claimReplay.status,
        conflict: claimConflict.status,
      },
      validBundle: valid.ok,
      independentValidBundle: independentValid.ok,
      independentVerifierMatches: valid.ok === independentValid.ok && tamperCheck.ok === independentTamperCheck.ok,
      tamperedBundle: tamperCheck.ok,
      independentTamperedBundle: independentTamperCheck.ok,
      validTimestampProof: timedValid.ok === true && timedValid.checks.timestamp === true,
      independentTimestampMatches:
        timedValid.ok === timedStandalone.ok &&
        timedValid.checks.timestamp === timedStandalone.checks.timestamp &&
        timedTamperCheck.ok === timedStandaloneTamperCheck.ok,
      timestampAcceptedWitnesses: timedValid.timestamp?.acceptedWitnessIds ?? [],
      tamperedTimestampBundle: timedTamperCheck.ok,
      expiredTimestampBundle: verifyBundle(timedBundle, { now: now + 361 }).ok,
      recoveryStatus: recovered.status,
      cleanedTempFiles: recovered.cleanedTempFiles,
      recordsRecovered: recovered.count,
      boundaries: { networkCall: "NOT_PERFORMED", verifiedNotSafe: true },
    };
    console.log("DEMO: CoreGuard Execution Trust");
    console.log(`DEMO: unknown-before-evidence=${summary.unresolvedBeforeEvidence}`);
    console.log(`DEMO: resolved-after-quorum=${summary.resolvedAfterQuorum}`);
    console.log(`DEMO: replay-auth=${summary.replayAuthStatus}`);
    console.log(`DEMO: stale-authorization=${summary.staleAuthorization ?? "NOT_REJECTED"}`);
    console.log(`DEMO: replay-fence=${claimFirst.status}/${claimReplay.status}/${claimConflict.status}`);
    console.log(`DEMO: valid-bundle=${summary.validBundle} tampered-bundle=${summary.tamperedBundle}`);
    console.log(`DEMO: independent-verifier-match=${summary.independentVerifierMatches}`);
    console.log(`DEMO: timestamp-proof=${summary.validTimestampProof} tampered-timestamp=${summary.tamperedTimestampBundle}`);
    console.log(`DEMO: independent-timestamp-match=${summary.independentTimestampMatches}`);
    console.log(`DEMO: recovery=${summary.recoveryStatus} cleaned-temp=${summary.cleanedTempFiles}`);
    console.log(JSON.stringify(summary, null, 2));
    const ok =
      summary.unresolvedBeforeEvidence === "STILL_UNKNOWN" &&
      summary.resolvedAfterQuorum === "CONFIRMED_SUCCESS" &&
      summary.replayAuthStatus === "DUPLICATE_IGNORED" &&
      summary.staleAuthorization === "AUTHORIZATION_EXPIRED" &&
      summary.replayFence.first === "ACCEPTED" &&
      summary.replayFence.duplicate === "REPLAY_DUPLICATE" &&
      summary.replayFence.conflict === "CONFLICT" &&
      summary.validBundle === true &&
      summary.independentVerifierMatches === true &&
      summary.tamperedBundle === false &&
      summary.validTimestampProof === true &&
      summary.independentTimestampMatches === true &&
      summary.timestampAcceptedWitnesses.length === 2 &&
      summary.tamperedTimestampBundle === false &&
      summary.expiredTimestampBundle === false &&
      summary.recoveryStatus === "RECOVERED" &&
      summary.cleanedTempFiles >= 1 &&
      summary.recordsRecovered >= 5;
    process.exitCode = ok ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
