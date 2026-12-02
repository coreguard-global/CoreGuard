/**
 * http-api.test.mjs — the wire surface must be as honest as the module behind it.
 *
 * An HTTP boundary is where a promise usually appears: a 200 with `verified:
 * true`, a `status: "ok"` that silently means "we did not check". These tests
 * pin the opposite: the only verdicts on the wire are the ones the gate can
 * produce, and every refusal arrives with its code rather than a generic error.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { startZkApi } from "../../scripts/zk-api-stub.mjs";
import { PROOF_FAMILIES, PROOF_FAMILY_IDS, PRIVACY_MODE_IDS } from "../../packages/zk-privacy/index.mjs";
import { PROOF_SYSTEM_IDS } from "../../packages/zk-privacy/proof-systems.mjs";

const DOMAIN = Object.freeze({
  chainId: 1116,
  networkDomain: "core-dao:mainnet",
  protocolVersion: "CGEP/1",
  policyHash: `sha256:${"a".repeat(64)}`,
  receiptCommitment: `sha256:${"b".repeat(64)}`,
  circuitVersion: "cgzk1/execution/0.0.0-unimplemented",
});

const sealBody = (overrides = {}) => ({
  proofFamily: PROOF_FAMILY_IDS[0],
  privacyMode: PRIVACY_MODE_IDS[0],
  proofSystemId: PROOF_SYSTEM_IDS[0],
  domain: DOMAIN,
  publicInputs: { claim: "http/test", claimPredicate: PROOF_FAMILIES[0].publicClaim },
  ...overrides,
});

const withApi = async (fn) => {
  const app = await startZkApi();
  const call = async (path, body) => {
    const response = await fetch(`${app.origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    return { status: response.status, body: parsed, headers: response.headers };
  };
  try {
    await fn({ call, origin: app.origin });
  } finally {
    await app.close();
  }
};

test("health states the scope, not a capability", async () => {
  await withApi(async ({ call }) => {
    const health = await call("/v1/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.protocol, "CG-ZK/1");
    assert.equal(health.body.zkClaim, "NONE");
    assert.equal(health.body.proofBackend, "NOT_BUILT");
    assert.equal(health.body.l4Claimable, false);
    assert.ok(health.body.limits.some((limit) => /NOT_PROVEN/.test(limit)));
    assert.equal(health.headers.get("cache-control"), "no-store");
  });
});

test("seal returns the canonical envelope and never a claim", async () => {
  await withApi(async ({ call }) => {
    const sealed = await call("/v1/seal", sealBody());
    assert.equal(sealed.status, 201);
    assert.equal(sealed.body.ok, true);
    assert.equal(sealed.body.zkClaim, "NONE");
    assert.equal(sealed.body.proofBackend, "NOT_BUILT");
    assert.match(sealed.body.envelope.envelopeDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(sealed.body.envelope.publicInputsDigest, sealed.body.envelope.publicInputsDigest.toLowerCase());
  });
});

test("verify returns the two axes and refuses to upgrade either", async () => {
  await withApi(async ({ call }) => {
    const sealed = await call("/v1/seal", sealBody());
    const verified = await call("/v1/verify", { envelope: sealed.body.envelope, expectation: { receiptCommitment: DOMAIN.receiptCommitment } });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.bindingVerdict, "VERIFIED");
    assert.equal(verified.body.verdict, "NOT_PROVEN");
    assert.equal(verified.body.l4Verdict, "INCONCLUSIVE");
    // A bound envelope still names the backend it would need: that is a code,
    // not a silent pass.
    assert.equal(verified.body.code, "PROOF_BACKEND_ABSENT");
    assert.equal(verified.body.checks.proofBackendPresent, false);
    assert.ok(!("proofValid" in verified.body), "there is no proofValid field, on the wire or in the module");
  });
});

test("cross-chain replay is a code on the wire, not a 500", async () => {
  await withApi(async ({ call }) => {
    const sealed = await call("/v1/seal", sealBody());
    const replayed = await call("/v1/verify", { envelope: sealed.body.envelope, expectation: { chainId: 1, networkDomain: "evm:ethereum" } });
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.verdict, "INVALID");
    assert.equal(replayed.body.code, "DOMAIN_MISMATCH");
  });
});

test("a witness-class field is refused at seal with its own code", async () => {
  await withApi(async ({ call }) => {
    const leaked = await call("/v1/seal", sealBody({ publicInputs: { claim: "http/test", spendAmount: 42 } }));
    assert.equal(leaked.status, 400);
    assert.equal(leaked.body.ok, false);
    assert.equal(leaked.body.code, "PUBLIC_INPUTS_LEAK");
    assert.equal(leaked.body.zkClaim, "NONE");
  });
});

test("malformed input is a 400 with a reason, and an unknown route is a 404 that lists the routes", async () => {
  await withApi(async ({ call }) => {
    const notJson = await call("/v1/seal", "{not json");
    assert.equal(notJson.status, 400);
    assert.equal(notJson.body.code, "ENVELOPE_INVALID");

    const noEnvelope = await call("/v1/verify", {});
    assert.equal(noEnvelope.status, 400);
    assert.equal(noEnvelope.body.code, "ENVELOPE_INVALID");

    const missing = await call("/v1/nowhere", {});
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "NOT_FOUND");
    assert.deepEqual(missing.body.operations, ["GET /v1/health", "POST /v1/seal", "POST /v1/verify"]);
  });
});

test("an unregistered proof system is refused by name", async () => {
  await withApi(async ({ call }) => {
    const sealed = await call("/v1/seal", sealBody());
    const swapped = JSON.parse(JSON.stringify(sealed.body.envelope));
    swapped.proofSystem = { ...swapped.proofSystem, id: "NOT_A_REGISTERED_SYSTEM" };
    const verified = await call("/v1/verify", { envelope: swapped });
    assert.equal(verified.body.verdict, "INVALID");
    assert.match(String(verified.body.code), /PROOF_SYSTEM|ENVELOPE_INVALID/);
  });
});
