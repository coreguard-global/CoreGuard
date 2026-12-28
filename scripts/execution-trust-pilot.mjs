#!/usr/bin/env node
/**
 * Commercial pilot runner (offline, deterministic).
 * Reads one pilot case, exercises the trust workflow and writes a verifiable
 * acceptance report. No network call and no deployment is performed.
 */

import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEngine,
  createSigner,
  KeyRegistry,
  verifyBundle,
  recordDigest,
} from "../packages/execution-trust/index.mjs";
import { verifyBundleStandalone } from "../examples/execution-trust/verify-bundle.mjs";

function parseArgs(argv) {
  const args = { casePath: null, outDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--case") args.casePath = argv[++i];
    else if (argv[i] === "--out") args.outDir = argv[++i];
  }
  return args;
}

export async function runPilot(caseData) {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-pilot-"));
  try {
    const signer = createSigner({ keyId: "pilot-signer-1" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({
      filePath: join(dir, "pilot-log.json"),
      signer,
      keyRegistry: registry,
      now: () => caseData.issuedAt,
    });
    const auth = await engine.authorize({
      intentId: caseData.intentId,
      amount: caseData.amount,
      asset: caseData.asset,
      payee: caseData.payee,
      nonce: caseData.nonce,
      issuedAt: caseData.issuedAt,
      expiresAt: caseData.expiresAt,
    });
    const request = await engine.requestExecution({
      authorization: auth.record,
      target: caseData.target,
      calldataHash: caseData.calldataHash,
      issuedAt: caseData.issuedAt + 10,
    });
    const observed = await engine.observe({
      request: request.record,
      source: caseData.sources[0],
      observedAt: caseData.issuedAt + 20,
      issuedAt: caseData.issuedAt + 20,
    });

    const unresolved = await engine.resolveUnknown({
      unknownRecord: observed.record,
      candidates: [{ source: caseData.sources[0], outcome: "UNKNOWN" }],
      quorum: caseData.quorum,
      issuedAt: caseData.issuedAt + 21,
    });
    const candidateEvidence = caseData.sources.slice(0, caseData.quorum).map((source, i) => ({
      source,
      outcome: "SUCCESS",
      receiptId: `pilot-receipt-${i + 1}`,
    }));
    const resolved = await engine.resolveUnknown({
      unknownRecord: observed.record,
      candidates: candidateEvidence,
      quorum: caseData.quorum,
      issuedAt: caseData.issuedAt + 30,
    });

    const replayAuth = await engine.log.append(auth.record);
    const duplicatePayload = signer.signRecord({ ...auth.record, amount: caseData.amount + 1 });
    let conflictingReplayRejected = false;
    try {
      await engine.log.append(duplicatePayload);
    } catch (error) {
      conflictingReplayRejected = error && error.code === "IDEMPOTENCY_CONFLICT";
    }

    const staleAuth = await engine.authorize({
      intentId: `${caseData.intentId}-stale`,
      amount: caseData.amount,
      asset: caseData.asset,
      payee: caseData.payee,
      nonce: `${caseData.nonce}-stale`,
      issuedAt: caseData.issuedAt,
      expiresAt: caseData.issuedAt + 5,
    });
    let staleRejected = false;
    try {
      await engine.requestExecution({
        authorization: staleAuth.record,
        target: caseData.target,
        calldataHash: caseData.calldataHash,
        issuedAt: caseData.issuedAt + 10,
      });
    } catch (error) {
      staleRejected = error && error.code === "AUTHORIZATION_EXPIRED";
    }

    const bundle = await engine.exportBundle({ issuedAt: caseData.issuedAt + 40 });
    const packageVerify = verifyBundle(bundle);
    const independentVerify = verifyBundleStandalone(bundle);
    const tampered = JSON.parse(JSON.stringify(bundle));
    tampered.records[0].record.payee = "attacker-controlled";
    const tamperedPackage = verifyBundle(tampered);
    const tamperedIndependent = verifyBundleStandalone(tampered);

    const acceptance = {
      unknownNeverSuccess: unresolved.status === "STILL_UNKNOWN",
      evidenceQuorumResolves: resolved.status === "CONFIRMED_SUCCESS" && resolved.resolution.neverDefaultedToSuccess === true,
      replayIgnored: replayAuth.status === "DUPLICATE_IGNORED",
      conflictRejected: conflictingReplayRejected,
      staleAuthorizationRejected: staleRejected,
      bundleVerified: packageVerify.ok === true,
      independentVerifierMatches: packageVerify.ok === independentVerify.ok,
      tamperDetected: packageVerify.ok === true && tamperedPackage.ok === false && tamperedIndependent.ok === false,
    };
    const allPassed = Object.values(acceptance).every(Boolean);
    return {
      protocol: "CG-ET/1:PILOT-REPORT",
      version: 1,
      caseId: caseData.caseId,
      status: allPassed ? "PILOT_REPORT_READY" : "PILOT_FINDINGS",
      acceptance,
      metrics: {
        unknownCases: 1,
        unknownResolvedExplicitly: resolved.status === "CONFIRMED_SUCCESS" ? 1 : 0,
        replayAttempts: 2,
        replayBlocked: (replayAuth.status === "DUPLICATE_IGNORED" ? 1 : 0) + (conflictingReplayRejected ? 1 : 0),
        staleAttempts: 1,
        staleBlocked: staleRejected ? 1 : 0,
        tamperAttempts: 1,
        tamperDetected: tamperedPackage.ok === false ? 1 : 0,
        recordsInBundle: bundle.records.length,
        reconcileSteps: 2,
      },
      recordDigests: {
        authorization: recordDigest(auth.record),
        request: recordDigest(request.record),
        unknown: recordDigest(observed.record),
        resolution: resolved.record ? recordDigest(resolved.record) : null,
      },
      boundaries: {
        networkCall: "NOT_PERFORMED",
        deployment: "NOT_DEPLOYED",
        externalAudit: "NOT_PERFORMED",
        verifiedNotSafe: true,
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const casePath = args.casePath ?? "examples/execution-trust/pilot-case.json";
  const caseData = JSON.parse(readFileSync(casePath, "utf8"));
  const report = await runPilot(caseData);
  if (args.outDir) {
    mkdirSync(args.outDir, { recursive: true });
    writeFileSync(join(args.outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    const lines = [
      `# CoreGuard Execution Trust pilot report`,
      ``,
      `Case: ${report.caseId}`,
      `Status: ${report.status}`,
      `Network call: ${report.boundaries.networkCall}`,
      `Deployment: ${report.boundaries.deployment}`,
      `External audit: ${report.boundaries.externalAudit}`,
      ``,
      `## Acceptance`,
      ...Object.entries(report.acceptance).map(([key, value]) => `- ${key}: ${value ? "PASS" : "FAIL"}`),
      ``,
      `## Metrics`,
      ...Object.entries(report.metrics).map(([key, value]) => `- ${key}: ${value}`),
      ``,
    ];
    writeFileSync(join(args.outDir, "report.md"), `${lines.join("\n")}\n`, "utf8");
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
