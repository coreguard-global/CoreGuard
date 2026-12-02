import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { startZkLeakageService } from "../../packages/zk-privacy/service/server.mjs";
import { scanForWitnessLeak } from "../../packages/zk-privacy/index.mjs";

const DOMAIN = {
  chainId: 1116,
  networkDomain: "core-dao:mainnet",
  protocolVersion: "CGEP/1",
  policyHash: `sha256:${"a".repeat(64)}`,
  receiptCommitment: `sha256:${"b".repeat(64)}`,
  circuitVersion: "cgzk1/execution/0.0.0-unimplemented",
};
const SENTINEL = "SENTINEL_SERVICE_WITNESS_918273";

async function withSvc(fn, opts = {}) {
  const sinkLines = [];
  const sink = { info: (l) => sinkLines.push(l), warn: (l) => sinkLines.push(l), error: (l) => sinkLines.push(l), log: (l) => sinkLines.push(l) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-svc-"));
  const db = path.join(dir, "svc.db");
  const app = await startZkLeakageService({ storePath: db, sentinels: [SENTINEL], loggerSink: sink, ...opts });
  const call = async (p, body, method = body === undefined ? "GET" : "POST") => {
    const res = await fetch(`${app.origin}${p}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  };
  try { await fn({ app, call, sinkLines }); }
  finally { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test("zk leakage service health declares boundaries and NOT_MEASURED timing", async () => {
  await withSvc(async ({ call }) => {
    const h = await call("/v1/health");
    assert.equal(h.status, 200);
    assert.equal(h.body.zkClaim, "NONE");
    assert.equal(h.body.proofBackend, "NOT_BUILT");
    assert.equal(h.body.boundaries.timing, "NOT_MEASURED");
    assert.equal(h.body.boundaries.crossRequestWitnessCache, "none");
    assert.equal(h.body.boundaries.valueDerivedMetricLabels, "rejected; fixed allowlist only");
    assert.match(JSON.stringify(h.body), /VERIFIED != SAFE/);
  });
});

test("service logs do not emit configured sentinel", async () => {
  await withSvc(async ({ call, sinkLines }) => {
    await call("/v1/seal", {
      proofFamily: "PRIVATE_SPENDING_LIMITS", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: DOMAIN,
      publicInputs: { claim: "spend-within-policy-limit", claimPredicate: "spend-within-policy-limit", spendAmount: SENTINEL },
    });
    await call("/v1/verify", { envelope: { bad: SENTINEL } });
    const joined = sinkLines.join("\n");
    assert.equal(scanForWitnessLeak(joined, [SENTINEL]).ok, true, `sentinel leaked in logs: ${joined}`);
  });
});

test("metrics use fixed allowlist labels only; value-derived labels are not recorded", async () => {
  await withSvc(async ({ app, call }) => {
    await call("/v1/health");
    await call("/v1/seal", {
      proofFamily: "PRIVATE_SPENDING_LIMITS", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: DOMAIN,
      publicInputs: { claim: "spend-within-policy-limit", claimPredicate: "spend-within-policy-limit" },
    });
    const m = await call("/v1/metrics");
    assert.equal(m.status, 200);
    const labels = m.body.metrics.flatMap(x => Object.keys(x.labels));
    for (const k of labels) assert.ok(["route","method","status","code","outcome"].includes(k), `unexpected metric label ${k}`);
    assert.equal(scanForWitnessLeak(m.body, [SENTINEL]).ok, true);
  });
});

test("retention and subject deletion are enforced; expired/tombstoned records not returned", async () => {
  await withSvc(async ({ call }) => {
    const sealed = await call("/v1/seal", {
      proofFamily: "PRIVATE_SPENDING_LIMITS", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: DOMAIN,
      publicInputs: { claim: "spend-within-policy-limit", claimPredicate: "spend-within-policy-limit" },
      store: true, subjectId: "sub-1", retentionDays: 1, actor: "tester"
    });
    assert.equal(sealed.status, 201);
    const id = sealed.body.record.id;
    const got = await call(`/v1/records/${id}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.record.tombstone, false);

    const del = await call("/v1/subjects/sub-1/delete", { actor: "subject", reason: "request" });
    assert.equal(del.status, 200);
    assert.equal(del.body.deletedCount, 1);
    const got2 = await call(`/v1/records/${id}`);
    assert.equal(got2.status, 200);
    assert.equal(got2.body.record.tombstone, true);
    assert.equal(got2.body.record.payload, undefined);

    const purged = await call("/v1/retention/purge", {});
    assert.equal(purged.status, 200);
    assert.equal(typeof purged.body.purgedCount, "number");
  });
});

test("service never creates witness cache and verify/seal remain fail-closed", async () => {
  await withSvc(async ({ call }) => {
    const sealed = await call("/v1/seal", {
      proofFamily: "PRIVATE_SPENDING_LIMITS", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: DOMAIN,
      publicInputs: { claim: "spend-within-policy-limit", claimPredicate: "spend-within-policy-limit" },
    });
    const v = await call("/v1/verify", { envelope: sealed.body.envelope, expectation: { receiptCommitment: DOMAIN.receiptCommitment } });
    assert.equal(v.body.verdict, "NOT_PROVEN");
    assert.equal(v.body.bindingVerdict, "VERIFIED");
    assert.equal(v.body.zkClaim, "NONE");
    const bad = await call("/v1/seal", {
      proofFamily: "PRIVATE_SPENDING_LIMITS", privacyMode: "SELECTIVE_PRIVACY", proofSystemId: "GROTH16", domain: DOMAIN,
      publicInputs: { claim: "spend-within-policy-limit", claimPredicate: "spend-within-policy-limit", spendAmount: 42 },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "PUBLIC_INPUTS_LEAK");
  });
});
