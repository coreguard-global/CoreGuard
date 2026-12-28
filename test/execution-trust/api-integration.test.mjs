import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  createEngine,
  createSigner,
  KeyRegistry,
  startTrustServer,
} from "../../packages/execution-trust/index.mjs";
import { runPilot } from "../../scripts/execution-trust-pilot.mjs";
import { buildProofPackage } from "../../scripts/execution-trust-proof.mjs";
import { runBenchmark } from "../../benchmarks/execution-risk/run.mjs";
import { sha256Hex } from "../../packages/execution-trust/crypto.mjs";

const NOW = 1_700_000_000;

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-api-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("local HTTP API exposes health, workflow endpoints, bundle verification and dashboard", async () => {
  await withDir(async (dir) => {
    const signer = createSigner({ keyId: "api-signer-1" });
    const registry = new KeyRegistry([signer.registryEntry()]);
    const engine = createEngine({ filePath: join(dir, "api-log.json"), signer, keyRegistry: registry, now: () => NOW });
    const started = await startTrustServer({ engine });
    try {
      const health = await fetch(`${started.url}/health`).then((r) => r.json());
      assert.equal(health.status, "OK");
      assert.equal(health.networkCall, "NOT_PERFORMED");

      const dashboard = await fetch(`${started.url}/`).then((r) => r.text());
      assert.match(dashboard, /CoreGuard Execution Trust Dashboard/);
      assert.match(dashboard, /networkCall: NOT_PERFORMED/);

      const authResponse = await fetch(`${started.url}/v1/authorize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          intentId: "api-intent-001",
          amount: 120,
          asset: "USDC",
          payee: "merchant-api",
          nonce: "api-nonce",
          issuedAt: NOW,
          expiresAt: NOW + 300,
        }),
      });
      assert.equal(authResponse.status, 201);
      const auth = (await authResponse.json()).record;

      const requestResponse = await fetch(`${started.url}/v1/request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authorization: auth,
          target: "rail:settlement",
          calldataHash: "sha256:api-calldata",
          issuedAt: NOW + 10,
        }),
      });
      assert.equal(requestResponse.status, 201);
      const request = (await requestResponse.json()).record;

      const observationResponse = await fetch(`${started.url}/v1/observe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          request,
          source: "primary-rpc",
          observedAt: NOW + 20,
          issuedAt: NOW + 20,
        }),
      });
      assert.equal(observationResponse.status, 201);
      const observation = (await observationResponse.json()).record;
      assert.equal(observation.outcome, "UNKNOWN");

      const unresolvedResponse = await fetch(`${started.url}/v1/resolve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          unknownRecord: observation,
          candidates: [{ source: "rpc-a", outcome: "UNKNOWN" }],
          quorum: 2,
          issuedAt: NOW + 21,
        }),
      });
      const unresolved = await unresolvedResponse.json();
      assert.equal(unresolved.status, "STILL_UNKNOWN");

      const resolvedResponse = await fetch(`${started.url}/v1/resolve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          unknownRecord: observation,
          candidates: [
            { source: "rpc-a", outcome: "SUCCESS", receiptId: "api-r1" },
            { source: "rpc-b", outcome: "SUCCESS", receiptId: "api-r2" },
          ],
          quorum: 2,
          issuedAt: NOW + 30,
        }),
      });
      const resolved = await resolvedResponse.json();
      assert.equal(resolved.status, "CONFIRMED_SUCCESS");

      const bundleResponse = await fetch(`${started.url}/v1/bundle`);
      const bundle = await bundleResponse.json();
      assert.equal(bundle.protocol, "CG-ET/1:BUNDLE");
      const verifyResponse = await fetch(`${started.url}/v1/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bundle }),
      });
      const verified = await verifyResponse.json();
      assert.equal(verified.ok, true);
      assert.equal(verified.verdict, "VALID_EVIDENCE_CHAIN");

      const status = await fetch(`${started.url}/v1/status`).then((r) => r.json());
      assert.equal(status.count, 4);

      const badJson = await fetch(`${started.url}/v1/authorize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      });
      assert.equal(badJson.status, 400);
      const missing = await fetch(`${started.url}/v1/nope`);
      assert.equal(missing.status, 404);
    } finally {
      await started.close();
    }
  });
});

test("pilot runner emits an all-pass offline acceptance report without deployment or network", async () => {
  const caseData = JSON.parse(readFileSync("examples/execution-trust/pilot-case.json", "utf8"));
  const report = await runPilot(caseData);
  assert.equal(report.protocol, "CG-ET/1:PILOT-REPORT");
  assert.equal(report.version, 2);
  assert.equal(report.caseId, caseData.caseId);
  assert.equal(report.caseKind, "reference_case_synthetic");
  assert.equal(report.status, "PILOT_REPORT_READY");
  assert.equal(Object.keys(report.acceptance).length, 14);
  assert.equal(Object.values(report.acceptance).every(Boolean), true);
  assert.equal(report.criteria.every((criterion) => criterion.result === "PASS"), true);
  assert.equal(report.metrics.unknownCases, 1);
  assert.equal(report.metrics.unknownResolvedExplicitly, 1);
  assert.equal(report.metrics.replayAttempts, 2);
  assert.equal(report.metrics.replayBlocked, 2);
  assert.equal(report.metrics.distributedReplayAttempts, 2);
  assert.equal(report.metrics.distributedReplayBlocked, 2);
  assert.equal(report.metrics.staleBlocked, 1);
  assert.equal(report.metrics.tamperDetected, 2);
  assert.equal(report.metrics.bindingDetected, 1);
  assert.equal(report.metrics.crashRecovered, 1);
  assert.equal(report.metrics.recordsInBundle, 8);
  assert.equal(report.metrics.signedRecords, 8);
  assert.equal(report.metrics.unresolvedUnknownRecordsInBundle, 0);
  assert.equal(report.metrics.productionWallClockMeasured, false);
  assert.equal(report.latency.mode, "logical_clock");
  assert.equal(report.latency.unknownDetectionSeconds, 60);
  assert.equal(report.verification.packageVerifier.ok, true);
  assert.equal(report.verification.standaloneVerifier.ok, true);
  assert.equal(report.verification.standaloneCli.ok, true);
  assert.equal(report.verification.standaloneCli.matchesPackage, true);
  assert.equal(report.boundaries.networkCall, "NOT_PERFORMED");
  assert.equal(report.boundaries.deployment, "NOT_DEPLOYED");
  assert.equal(report.boundaries.externalAudit, "NOT_PERFORMED");
  assert.equal(report.boundaries.externalPilot, "NOT_PERFORMED");
  assert.equal(report.boundaries.paidPilot, "NOT_PERFORMED");
  assert.equal(report.boundaries.customerData, "NONE");
  assert.equal(report.boundaries.verifiedNotSafe, true);
});

test("execution risk benchmark is deterministic and matches the committed results", async () => {
  const fresh = await runBenchmark();
  assert.equal(fresh.summary.failed, 0, JSON.stringify(fresh.scenarios));
  assert.equal(fresh.summary.passed, fresh.summary.total);
  assert.equal(fresh.deterministic, true);
  assert.equal(fresh.boundaries.networkCall, "NOT_PERFORMED");
  const committed = readFileSync("benchmarks/execution-risk/results.json", "utf8");
  assert.equal(`${JSON.stringify(fresh, null, 2)}\n`, committed);
  const cli = spawnSync(process.execPath, ["benchmarks/execution-risk/run.mjs", "--check"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
});

test("technical proof package builder writes deterministic hashed artifacts", async () => {
  await withDir(async (dir) => {
    const outA = join(dir, "proof-a");
    const outB = join(dir, "proof-b");
    const first = await buildProofPackage({ outDir: outA });
    const second = await buildProofPackage({ outDir: outB });
    assert.deepEqual(first, second);
    assert.equal(first.protocol, "CG-ET/1:TECHNICAL-PROOF-PACKAGE");
    assert.equal(first.summary.benchmarkFailed, 0);
    assert.equal(first.summary.benchmarkPassed, first.summary.benchmarkTotal);
    assert.equal(first.summary.pilotStatus, "PILOT_REPORT_READY");
    assert.equal(first.summary.pilotAcceptancePassed, 14);
    assert.equal(first.summary.pilotAcceptanceTotal, 14);
    assert.equal(first.summary.pilotBundleRecords, 8);
    assert.equal(first.summary.pilotIndependentVerifierOk, true);
    assert.equal(first.artifacts["pilot/bundle.json"].startsWith("sha256:"), true);
    assert.equal(first.artifacts["pilot/pilot-manifest.json"].startsWith("sha256:"), true);
    assert.equal(first.boundaries.networkCall, "NOT_PERFORMED");
    assert.equal(first.boundaries.deployment, "NOT_DEPLOYED");
    assert.equal(first.boundaries.externalAudit, "NOT_PERFORMED");
    for (const [name, expected] of Object.entries(first.artifacts)) {
      assert.equal(`sha256:${sha256Hex(readFileSync(join(outA, name)))}`, expected);
    }
    for (const [file, expected] of Object.entries(first.sourceDigests)) {
      assert.equal(`sha256:${sha256Hex(readFileSync(file))}`, expected);
    }
    assert.deepEqual(JSON.parse(readFileSync(join(outA, "manifest.json"), "utf8")), first);
  });
});

test("live offline demonstration runs end to end and exits zero", () => {
  const cli = spawnSync(process.execPath, ["examples/execution-trust/demo.mjs"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /DEMO: unknown-before-evidence=STILL_UNKNOWN/);
  assert.match(cli.stdout, /DEMO: resolved-after-quorum=CONFIRMED_SUCCESS/);
  assert.match(cli.stdout, /DEMO: replay-fence=ACCEPTED\/REPLAY_DUPLICATE\/CONFLICT/);
  assert.match(cli.stdout, /DEMO: valid-bundle=true tampered-bundle=false/);
  assert.match(cli.stdout, /DEMO: recovery=RECOVERED/);
});
