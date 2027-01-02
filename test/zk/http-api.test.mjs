/**
 * http-api.test.mjs — the wire surface must be as honest as the module behind it.
 *
 * An HTTP boundary is where a promise usually appears: a 200 with `verified:
 * true`, a `status: "ok"` that silently means "we did not check". These tests
 * pin the opposite: the only verdicts on the wire are the ones the gate can
 * produce, every refusal arrives with its code, authentication and rate limits
 * fail closed, and persistence never upgrades a binding into a proof.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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

const withApi = async (fn, opts = {}) => {
  const app = await startZkApi({ bootstrapKey: true, ...opts });
  const key = app.bootstrapApiKey;
  const call = async (path, body, { apiKey = key, method = undefined } = {}) => {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (apiKey !== null) headers.authorization = `Bearer ${apiKey}`;
    const response = await fetch(`${app.origin}${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers,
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
    await fn({ call, origin: app.origin, app, key });
  } finally {
    await app.close();
  }
};

const tempStore = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-api-"));
  return { dir, dbPath: path.join(dir, "api.db"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test("health states the scope, not a capability", async () => {
  await withApi(async ({ call }) => {
    const health = await call("/v1/health", undefined, { apiKey: null });
    assert.equal(health.status, 200);
    assert.equal(health.body.protocol, "CG-ZK/1");
    assert.equal(health.body.zkClaim, "NONE");
    assert.equal(health.body.proofBackend, "NOT_BUILT");
    assert.equal(health.body.l4Claimable, false);
    assert.equal(health.body.reviewStatus, "ABSENT");
    assert.equal(health.body.auth, "bearer-api-key");
    assert.equal(health.body.persistence, "in-memory");
    assert.ok(health.body.limits.some((limit) => /NOT_PROVEN/.test(limit)));
    assert.ok(health.body.limits.some((limit) => /independent review/.test(limit)));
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

    const missing = await call("/v1/nowhere", undefined, { apiKey: null });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "NOT_FOUND");
    assert.deepEqual(missing.body.operations, [
      "GET /v1/health",
      "POST /v1/seal",
      "POST /v1/verify",
      "GET /v1/records/:id",
      "GET /v1/verifications/:id",
      "POST /v1/subjects/:id/delete",
      "POST /v1/admin/keys/:keyId/rotate",
    ]);
    assert.equal(missing.body.zkClaim, "NONE");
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

test("missing or malformed bearer key is refused before any work, with zkClaim NONE", async () => {
  await withApi(async ({ call, key }) => {
    const noKey = await call("/v1/seal", sealBody(), { apiKey: null });
    assert.equal(noKey.status, 401);
    assert.equal(noKey.body.code, "UNAUTHORIZED");
    assert.equal(noKey.body.zkClaim, "NONE");
    assert.equal(noKey.body.proofBackend, "NOT_BUILT");
    assert.equal(noKey.body.l4Claimable, false);

    const wrongKey = await call("/v1/verify", { envelope: {} }, { apiKey: `cgzk_${"x".repeat(43)}` });
    assert.equal(wrongKey.status, 401);
    assert.equal(wrongKey.body.code, "UNAUTHORIZED");
    assert.ok(!JSON.stringify(wrongKey.body).includes(key), "a response must never echo a configured key");
  });
});

test("revoked and expired keys are refused and key listings never expose secrets", async () => {
  await withApi(async ({ call, app }) => {
    const issued = app.service.issueKey({ label: "temp" });
    assert.equal((await call("/v1/seal", sealBody(), { apiKey: issued.apiKey })).status, 201);
    app.service.revokeKey(issued.keyId, "test");
    const revoked = await call("/v1/seal", sealBody(), { apiKey: issued.apiKey });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.body.code, "UNAUTHORIZED");
    assert.match(revoked.body.reason, /revoked/);

    const expired = app.service.issueKey({ label: "old", expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const expiredRes = await call("/v1/verify", { envelope: {} }, { apiKey: expired.apiKey });
    assert.equal(expiredRes.status, 401);
    assert.match(expiredRes.body.reason, /expired/);

    const listed = app.service.listKeys();
    assert.equal(listed.length >= 3, true);
    const text = JSON.stringify(listed);
    assert.ok(!text.includes(issued.apiKey));
    assert.ok(!text.includes(expired.apiKey));
    assert.ok(!text.includes("keyHash"));
  });
});

test("a key can only call routes in its scopes", async () => {
  await withApi(async ({ call, app }) => {
    const reader = app.service.issueKey({ label: "reader", scopes: ["read"] });
    const forbiddenSeal = await call("/v1/seal", sealBody(), { apiKey: reader.apiKey });
    assert.equal(forbiddenSeal.status, 403);
    assert.equal(forbiddenSeal.body.code, "FORBIDDEN");
    assert.match(forbiddenSeal.body.reason, /seal/);

    const forbiddenVerify = await call("/v1/verify", { envelope: {} }, { apiKey: reader.apiKey });
    assert.equal(forbiddenVerify.status, 403);

    const sealed = await call("/v1/seal", sealBody());
    const recordId = sealed.body.record.recordId;
    const readable = await call(`/v1/records/${recordId}`, undefined, { apiKey: reader.apiKey });
    assert.equal(readable.status, 200);
    assert.equal(readable.body.record.envelope.envelopeDigest, sealed.body.envelope.envelopeDigest);
  });
});

test("per-key rate limit returns 429 with Retry-After and leaves other keys alone", async () => {
  await withApi(
    async ({ call, app, key }) => {
      assert.equal((await call("/v1/seal", sealBody())).status, 201);
      assert.equal((await call("/v1/seal", sealBody())).status, 201);
      const limited = await call("/v1/seal", sealBody());
      assert.equal(limited.status, 429);
      assert.equal(limited.body.code, "RATE_LIMITED");
      assert.equal(limited.body.zkClaim, "NONE");
      assert.ok(Number(limited.headers.get("retry-after")) >= 1);

      const other = app.service.issueKey({ label: "other", rateLimit: 5 });
      assert.notEqual(other.apiKey, key);
      const allowed = await call("/v1/seal", sealBody(), { apiKey: other.apiKey });
      assert.equal(allowed.status, 201);
    },
    { defaultRateLimit: { windowMs: 60_000, maxRequests: 2 } },
  );
});

test("sealed envelopes and verifications survive a restart", async () => {
  const tmp = tempStore();
  try {
    let recordId;
    let verificationId;
    let digest;
    const first = await startZkApi({ storePath: tmp.dbPath, bootstrapKey: true });
    const key = first.bootstrapApiKey;
    const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
    try {
      const sealedRes = await fetch(`${first.origin}/v1/seal`, {
        method: "POST",
        headers,
        body: JSON.stringify(sealBody({ subjectId: "sub-persist", retentionDays: 7 })),
      });
      const sealed = await sealedRes.json();
      assert.equal(sealedRes.status, 201);
      recordId = sealed.record.recordId;
      digest = sealed.envelope.envelopeDigest;

      const verifyRes = await fetch(`${first.origin}/v1/verify`, {
        method: "POST",
        headers,
        body: JSON.stringify({ envelope: sealed.envelope, expectation: { receiptCommitment: DOMAIN.receiptCommitment } }),
      });
      const verified = await verifyRes.json();
      assert.equal(verifyRes.status, 200);
      verificationId = verified.verificationId;
      assert.equal(verified.verdict, "NOT_PROVEN");
    } finally {
      await first.close();
    }

    const second = await startZkApi({ storePath: tmp.dbPath });
    try {
      const get = async (p) => {
        const res = await fetch(`${second.origin}${p}`, { headers: { authorization: `Bearer ${key}` } });
        return { status: res.status, body: await res.json() };
      };
      const record = await get(`/v1/records/${recordId}`);
      assert.equal(record.status, 200);
      assert.equal(record.body.record.envelope.envelopeDigest, digest);
      assert.equal(record.body.record.subjectId, "sub-persist");
      assert.equal(record.body.record.retentionDays, 7);
      assert.equal(record.body.zkClaim, "NONE");

      const verification = await get(`/v1/verifications/${verificationId}`);
      assert.equal(verification.status, 200);
      assert.equal(verification.body.verification.verdict, "NOT_PROVEN");
      assert.equal(verification.body.verification.code, "PROOF_BACKEND_ABSENT");
      assert.equal(verification.body.verification.zkClaim, "NONE");
    } finally {
      await second.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("API keys are stored only as hashes, and revocation persists across restart", async () => {
  const tmp = tempStore();
  try {
    const first = await startZkApi({ storePath: tmp.dbPath, bootstrapKey: true });
    const key = first.bootstrapApiKey;
    const keyId = first.service.listKeys()[0].keyId;
    await first.close();

    const db = new DatabaseSync(tmp.dbPath);
    try {
      const rows = db.prepare("SELECT * FROM zk_api_keys").all();
      assert.equal(rows.length, 1);
      assert.match(rows[0].key_hash, /^sha256:[0-9a-f]{64}$/);
      assert.equal(JSON.stringify(rows).includes(key), false, "plaintext key must not be stored");
    } finally {
      db.close();
    }

    const second = await startZkApi({ storePath: tmp.dbPath });
    second.service.revokeKey(keyId, "compromised");
    const revoked = await fetch(`${second.origin}/v1/seal`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(sealBody()),
    });
    assert.equal(revoked.status, 401);
    assert.equal((await revoked.json()).code, "UNAUTHORIZED");
    await second.close();

    const third = await startZkApi({ storePath: tmp.dbPath, bootstrapKey: true });
    // A fresh bootstrap key can be issued, but the revoked key stays refused.
    const refused = await fetch(`${third.origin}/v1/seal`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(sealBody()),
    });
    assert.equal(refused.status, 401);
    await third.close();
  } finally {
    tmp.cleanup();
  }
});

test("retention expiry and subject deletion remove record and verification access", async () => {
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  await withApi(
    async ({ call }) => {
      const first = await call("/v1/seal", sealBody({ subjectId: "sub-1", retentionDays: 1 }));
      const second = await call("/v1/seal", sealBody({ subjectId: "sub-2", retentionDays: 1 }));
      const firstRecord = first.body.record.recordId;
      const secondRecord = second.body.record.recordId;
      const verificationId = (await call("/v1/verify", { envelope: first.body.envelope })).body.verificationId;

      const deleted = await call("/v1/subjects/sub-1/delete", { reason: "subject_request" });
      assert.equal(deleted.status, 200);
      assert.equal(deleted.body.deletedCount, 1);
      assert.equal((await call(`/v1/records/${firstRecord}`)).status, 404);
      assert.equal((await call(`/v1/records/${secondRecord}`)).status, 200);

      clock += 31 * 24 * 60 * 60 * 1000;
      assert.equal((await call(`/v1/records/${secondRecord}`)).status, 404);
      assert.equal((await call(`/v1/verifications/${verificationId}`)).status, 404);
    },
    { now: () => clock },
  );
});

test("authentication failures are throttled and every refusal keeps zkClaim NONE", async () => {
  await withApi(
    async ({ call, key }) => {
      const bad = (n) => `cgzk_${String(n).repeat(43)}`;
      assert.equal((await call("/v1/seal", sealBody(), { apiKey: bad(1) })).status, 401);
      assert.equal((await call("/v1/seal", sealBody(), { apiKey: bad(2) })).status, 401);
      const throttled = await call("/v1/seal", sealBody(), { apiKey: bad(3) });
      assert.equal(throttled.status, 429);
      assert.equal(throttled.body.code, "RATE_LIMITED");
      assert.equal(throttled.body.zkClaim, "NONE");
      assert.equal(throttled.body.proofBackend, "NOT_BUILT");
      assert.ok(Number(throttled.headers.get("retry-after")) >= 1);

      const validButThrottled = await call("/v1/seal", sealBody(), { apiKey: key });
      assert.equal(validButThrottled.status, 429);
    },
    { authFailureLimit: 2 },
  );
});

test("oversized request body is a 413 that still carries the honest boundary", async () => {
  await withApi(async ({ call }) => {
    const huge = JSON.stringify({ ...sealBody(), padding: "z".repeat(70 * 1024) });
    const tooLarge = await call("/v1/seal", huge);
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.body.code, "REQUEST_TOO_LARGE");
    assert.equal(tooLarge.body.zkClaim, "NONE");
    assert.equal(tooLarge.body.proofBackend, "NOT_BUILT");
  });
});
