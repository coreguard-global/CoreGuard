/**
 * http-api-production.test.mjs — tenant isolation, key rotation and TLS for the
 * CG-ZK/1 HTTP surface.
 *
 * These tests pin fail-closed behavior: a key can never read or delete another
 * tenant's records, rotation issues a replacement in the same tenant and makes
 * the old key stop working (immediately or after a bounded grace window), and
 * TLS refuses weak or incomplete configuration instead of falling back to HTTP.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { startZkApi } from "../../scripts/zk-api-stub.mjs";
import { PROOF_FAMILIES, PROOF_FAMILY_IDS, PRIVACY_MODE_IDS } from "../../packages/zk-privacy/index.mjs";
import { PROOF_SYSTEM_IDS } from "../../packages/zk-privacy/proof-systems.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const STUB = path.join(REPO, "scripts", "zk-api-stub.mjs");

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
  publicInputs: { claim: "http/production", claimPredicate: PROOF_FAMILIES[0].publicClaim },
  ...overrides,
});

const call = async (origin, pathName, body, apiKey) => {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const response = await fetch(`${origin}${pathName}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json(), headers: response.headers };
};

const tempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const makeSelfSignedCert = (dir) => {
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
    ],
    { stdio: "ignore" },
  );
  return { keyPath, certPath };
};

const httpsJson = (url, { method = "GET", headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers,
        rejectUnauthorized: false,
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text), headers: res.headers }));
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });

test("tenant isolation: keys cannot read, list or delete another tenant's data", async () => {
  const app = await startZkApi({ bootstrapKey: true });
  try {
    const a = app.service.issueKey({ label: "tenant-a-key", tenantId: "tenant-a", scopes: ["seal", "verify", "read", "delete"] });
    const b = app.service.issueKey({ label: "tenant-b-key", tenantId: "tenant-b", scopes: ["seal", "verify", "read", "delete"] });

    const sealed = await call(app.origin, "/v1/seal", sealBody({ subjectId: "shared-subject" }), a.apiKey);
    assert.equal(sealed.status, 201);
    assert.equal(sealed.body.record.tenantId, "tenant-a");
    const recordId = sealed.body.record.recordId;

    const verified = await call(app.origin, "/v1/verify", { envelope: sealed.body.envelope }, a.apiKey);
    assert.equal(verified.status, 200);
    const verificationId = verified.body.verificationId;

    assert.equal((await call(app.origin, `/v1/records/${recordId}`, undefined, a.apiKey)).status, 200);
    assert.equal((await call(app.origin, `/v1/records/${recordId}`, undefined, b.apiKey)).status, 404);
    assert.equal((await call(app.origin, `/v1/verifications/${verificationId}`, undefined, a.apiKey)).status, 200);
    assert.equal((await call(app.origin, `/v1/verifications/${verificationId}`, undefined, b.apiKey)).status, 404);

    const crossDelete = await call(app.origin, "/v1/subjects/shared-subject/delete", { reason: "cross-tenant" }, b.apiKey);
    assert.equal(crossDelete.status, 200);
    assert.equal(crossDelete.body.deletedCount, 0);
    assert.equal((await call(app.origin, `/v1/records/${recordId}`, undefined, a.apiKey)).status, 200);

    assert.deepEqual(app.service.listKeys({ tenantId: "tenant-a" }).map((k) => k.keyId), [a.keyId]);
    assert.deepEqual(app.service.listKeys({ tenantId: "tenant-b" }).map((k) => k.keyId), [b.keyId]);
    assert.equal(app.service.listKeys().some((k) => k.keyId === a.keyId || k.keyId === b.keyId), false);

    assert.throws(() => app.service.revokeKey(a.keyId), (error) => error.code === "KEY_NOT_FOUND");
    assert.throws(() => app.service.rotateKey(a.keyId), (error) => error.code === "KEY_NOT_FOUND");
  } finally {
    await app.close();
  }
});

test("key rotation issues a replacement and revokes the old key immediately by default", async () => {
  const app = await startZkApi({ bootstrapKey: true });
  try {
    const original = app.service.issueKey({ label: "rotating", tenantId: "tenant-rot", scopes: ["seal", "read"], rateLimit: 7 });
    const rotated = app.service.rotateKey(original.keyId, { tenantId: "tenant-rot", reason: "scheduled" });

    assert.equal(rotated.rotated, true);
    assert.equal(rotated.tenantId, "tenant-rot");
    assert.equal(rotated.graceSeconds, 0);
    assert.notEqual(rotated.replacement.apiKey, original.apiKey);
    assert.equal(rotated.replacement.record.tenantId, "tenant-rot");
    assert.deepEqual(rotated.replacement.record.scopes, ["seal", "read"]);
    assert.equal(rotated.replacement.record.rateLimit, 7);
    assert.ok(rotated.previous.revokedAt);
    assert.equal(rotated.previous.revocationReason, "scheduled");

    const oldSeal = await call(app.origin, "/v1/seal", sealBody(), original.apiKey);
    assert.equal(oldSeal.status, 401);
    assert.match(oldSeal.body.reason, /revoked/);
    const newSeal = await call(app.origin, "/v1/seal", sealBody(), rotated.replacement.apiKey);
    assert.equal(newSeal.status, 201);
    assert.equal(newSeal.body.record.tenantId, "tenant-rot");

    const listed = app.service.listKeys({ tenantId: "tenant-rot" });
    assert.equal(listed.length, 2);
    assert.equal(JSON.stringify(listed).includes(rotated.replacement.apiKey), false);
    assert.equal(JSON.stringify(listed).includes("keyHash"), false);
  } finally {
    await app.close();
  }
});

test("admin HTTP key rotation is authenticated, tenant-scoped, audited, and revokes the old key", async () => {
  const app = await startZkApi({ bootstrapKey: true });
  try {
    const adminA = app.service.issueKey({ label: "admin-a", tenantId: "tenant-a", scopes: ["admin"] });
    const readerA = app.service.issueKey({ label: "reader-a", tenantId: "tenant-a", scopes: ["seal"] });
    const targetA = app.service.issueKey({ label: "target-a", tenantId: "tenant-a", scopes: ["seal"], rateLimit: 9 });
    const targetB = app.service.issueKey({ label: "target-b", tenantId: "tenant-b", scopes: ["seal"] });

    const noAuth = await call(app.origin, `/v1/admin/keys/${targetA.keyId}/rotate`, {}, undefined);
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.body.code, "UNAUTHORIZED");
    assert.equal(noAuth.body.zkClaim, "NONE");

    const noScope = await call(app.origin, `/v1/admin/keys/${targetA.keyId}/rotate`, { reason: "nope" }, readerA.apiKey);
    assert.equal(noScope.status, 403);
    assert.equal(noScope.body.code, "FORBIDDEN");
    assert.equal(noScope.body.zkClaim, "NONE");

    const auditAfterForbidden = app.service.listAuditEvents({ tenantId: "tenant-a" });
    assert.equal(auditAfterForbidden.length, 1);
    assert.equal(auditAfterForbidden[0].actorKeyId, readerA.keyId);
    assert.equal(auditAfterForbidden[0].targetKeyId, targetA.keyId);
    assert.equal(auditAfterForbidden[0].outcome, "denied");
    assert.equal(auditAfterForbidden[0].code, "FORBIDDEN");

    const rotated = await call(
      app.origin,
      `/v1/admin/keys/${targetA.keyId}/rotate`,
      { reason: "http-test", graceSeconds: 0 },
      adminA.apiKey,
    );
    assert.equal(rotated.status, 200);
    assert.equal(rotated.body.ok, true);
    assert.equal(rotated.body.rotated, true);
    assert.equal(rotated.body.tenantId, "tenant-a");
    assert.equal(rotated.body.graceSeconds, 0);
    assert.equal(rotated.body.zkClaim, "NONE");
    assert.equal(rotated.body.proofBackend, "NOT_BUILT");
    assert.equal(rotated.body.l4Claimable, false);
    assert.notEqual(rotated.body.replacement.apiKey, targetA.apiKey);
    assert.deepEqual(rotated.body.replacement.record.scopes, ["seal"]);
    assert.equal(rotated.body.replacement.record.rateLimit, 9);
    assert.ok(rotated.body.previous.revokedAt);

    assert.equal((await call(app.origin, "/v1/seal", sealBody(), targetA.apiKey)).status, 401);
    const replacementSeal = await call(app.origin, "/v1/seal", sealBody(), rotated.body.replacement.apiKey);
    assert.equal(replacementSeal.status, 201);
    assert.equal(replacementSeal.body.record.tenantId, "tenant-a");

    const auditA = app.service.listAuditEvents({ tenantId: "tenant-a" });
    const allowed = auditA.find((e) => e.outcome === "allowed");
    assert.ok(allowed);
    assert.equal(allowed.actorKeyId, adminA.keyId);
    assert.equal(allowed.targetKeyId, targetA.keyId);
    assert.equal(allowed.action, "key.rotate");
    assert.equal(allowed.requestId !== null, true);
    assert.equal(allowed.detail.reason, "http-test");
    assert.equal(allowed.detail.replacementKeyId, rotated.body.replacement.keyId);
    const auditJson = JSON.stringify(auditA);
    assert.equal(auditJson.includes(rotated.body.replacement.apiKey), false);
    assert.equal(auditJson.includes("keyHash"), false);

    const crossTenant = await call(app.origin, `/v1/admin/keys/${targetB.keyId}/rotate`, { reason: "cross" }, adminA.apiKey);
    assert.equal(crossTenant.status, 404);
    assert.equal(crossTenant.body.code, "NOT_FOUND");
    assert.equal(crossTenant.body.zkClaim, "NONE");
    assert.equal(app.service.listKeys({ tenantId: "tenant-b" }).some((k) => k.keyId === targetB.keyId && !k.revokedAt), true);
    assert.equal(app.service.listAuditEvents({ tenantId: "tenant-b" }).length, 0);
    const crossAudit = app.service.listAuditEvents({ tenantId: "tenant-a" }).find((e) => e.targetKeyId === targetB.keyId);
    assert.ok(crossAudit);
    assert.equal(crossAudit.outcome, "denied");
    assert.equal(crossAudit.code, "KEY_NOT_FOUND");

    const badGrace = await call(app.origin, `/v1/admin/keys/${readerA.keyId}/rotate`, { graceSeconds: 31 * 24 * 60 * 60 }, adminA.apiKey);
    assert.equal(badGrace.status, 400);
    assert.equal(badGrace.body.code, "ROTATION_INVALID");
  } finally {
    await app.close();
  }
});

test("admin HTTP rotation audit events persist across restart", async () => {
  const dir = tempDir("zk-api-audit-");
  try {
    const dbPath = path.join(dir, "api.db");
    const first = await startZkApi({ storePath: dbPath, bootstrapKey: true });
    let rotated;
    try {
      const admin = first.service.issueKey({ label: "admin", tenantId: "tenant-audit", scopes: ["admin"] });
      const target = first.service.issueKey({ label: "target", tenantId: "tenant-audit", scopes: ["read"] });
      rotated = await call(first.origin, `/v1/admin/keys/${target.keyId}/rotate`, { reason: "persist" }, admin.apiKey);
      assert.equal(rotated.status, 200);
      assert.equal(first.service.listAuditEvents({ tenantId: "tenant-audit" }).length, 1);
    } finally {
      await first.close();
    }
    const second = await startZkApi({ storePath: dbPath });
    try {
      const events = second.service.listAuditEvents({ tenantId: "tenant-audit" });
      assert.equal(events.length, 1);
      assert.equal(events[0].outcome, "allowed");
      assert.equal(events[0].detail.reason, "persist");
      assert.equal(events[0].detail.replacementKeyId, rotated.body.replacement.keyId);
      assert.equal(JSON.stringify(events).includes(rotated.body.replacement.apiKey), false);
    } finally {
      await second.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("key rotation supports a bounded overlap window, then the old key expires", async () => {
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  const app = await startZkApi({ bootstrapKey: true, now: () => clock });
  try {
    const original = app.service.issueKey({ label: "overlap", tenantId: "tenant-grace", scopes: ["seal"] });
    const rotated = app.service.rotateKey(original.keyId, { tenantId: "tenant-grace", graceSeconds: 60 });
    assert.equal(rotated.graceSeconds, 60);
    assert.equal(rotated.previous.revokedAt, null);
    assert.ok(Date.parse(rotated.previous.expiresAt) > clock);

    assert.equal((await call(app.origin, "/v1/seal", sealBody(), original.apiKey)).status, 201);
    assert.equal((await call(app.origin, "/v1/seal", sealBody(), rotated.replacement.apiKey)).status, 201);

    clock += 61_000;
    const expired = await call(app.origin, "/v1/seal", sealBody(), original.apiKey);
    assert.equal(expired.status, 401);
    assert.match(expired.body.reason, /expired/);
    assert.equal((await call(app.origin, "/v1/seal", sealBody(), rotated.replacement.apiKey)).status, 201);
    assert.throws(
      () => app.service.rotateKey(rotated.replacement.keyId, { tenantId: "tenant-grace", graceSeconds: 31 * 24 * 60 * 60 }),
      (error) => error.code === "ROTATION_INVALID",
    );
  } finally {
    await app.close();
  }
});

test("TLS configuration fails closed on missing material, weak versions and bad PEMs", async () => {
  const dir = tempDir("zk-api-tls-bad-");
  try {
    const { certPath, keyPath } = makeSelfSignedCert(dir);
    const certPem = fs.readFileSync(certPath, "utf8");

    await assert.rejects(
      () => startZkApi({ bootstrapKey: true, tls: { certPath } }),
      (error) => error.code === "TLS_CONFIG_INVALID" && /private key is required/.test(error.message),
    );
    await assert.rejects(
      () => startZkApi({ bootstrapKey: true, tls: { certPath, keyPath, minVersion: "TLSv1.1" } }),
      (error) => error.code === "TLS_CONFIG_INVALID" && /TLSv1\.2/.test(error.message),
    );
    await assert.rejects(
      () => startZkApi({ bootstrapKey: true, tls: { cert: certPem, key: `-----BEGIN ${["PRIVATE", "KEY"].join(" ")}-----\nnot-a-key\n-----END ${["PRIVATE", "KEY"].join(" ")}-----` } }),
      (error) => error.code === "TLS_CONFIG_INVALID" && /invalid/.test(error.message),
    );
    await assert.rejects(
      () => startZkApi({ bootstrapKey: true, tls: { certPath, keyPath, requestCert: true } }),
      (error) => error.code === "TLS_CONFIG_INVALID" && /requires ca/.test(error.message),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HTTPS serves health and seal when TLS certificate and key are configured", async () => {
  const dir = tempDir("zk-api-tls-");
  try {
    const { certPath, keyPath } = makeSelfSignedCert(dir);
    const app = await startZkApi({
      bootstrapKey: true,
      tls: { certPath, keyPath, minVersion: "TLSv1.2" },
    });
    try {
      assert.match(app.origin, /^https:\/\//);
      assert.equal(app.transport, "tls");
      const health = await httpsJson(`${app.origin}/v1/health`);
      assert.equal(health.status, 200);
      assert.equal(health.body.zkClaim, "NONE");
      assert.equal(health.body.transport, "tls");
      assert.deepEqual(health.body.tls, { minVersion: "TLSv1.2", clientAuth: "none" });
      assert.equal(health.body.tenantIsolation, "enforced-per-key");

      const sealed = await httpsJson(`${app.origin}/v1/seal`, {
        method: "POST",
        headers: { authorization: `Bearer ${app.bootstrapApiKey}`, "content-type": "application/json" },
        body: JSON.stringify(sealBody()),
      });
      assert.equal(sealed.status, 201);
      assert.equal(sealed.body.ok, true);
      assert.equal(sealed.body.zkClaim, "NONE");
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("key rotation CLI works per tenant and deployment TLS config pins TLS 1.2+ and loopback", () => {
  const dir = tempDir("zk-api-cli-");
  try {
    const db = path.join(dir, "api.db");
    const created = spawnSync(process.execPath, [STUB, "--store", db, "--create-key", "--label", "cli", "--tenant", "tenant-cli", "--scopes", "seal,read"], { encoding: "utf8" });
    assert.equal(created.status, 0, created.stderr);
    const issued = JSON.parse(created.stdout);

    const rotatedRun = spawnSync(process.execPath, [STUB, "--store", db, "--rotate-key", issued.keyId, "--tenant", "tenant-cli", "--reason", "cli-test"], { encoding: "utf8" });
    assert.equal(rotatedRun.status, 0, rotatedRun.stderr);
    const rotated = JSON.parse(rotatedRun.stdout);
    assert.equal(rotated.tenantId, "tenant-cli");
    assert.equal(rotated.previous.revokedAt !== null, true);
    assert.notEqual(rotated.replacement.apiKey, issued.apiKey);

    const listed = spawnSync(process.execPath, [STUB, "--store", db, "--list-keys", "--tenant", "tenant-cli"], { encoding: "utf8" });
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(listed.stdout.includes(rotated.replacement.apiKey), false);

    const nginx = fs.readFileSync(path.join(REPO, "deploy", "zk-api-tls.conf"), "utf8");
    assert.match(nginx, /ssl_protocols TLSv1\.2 TLSv1\.3;/);
    assert.match(nginx, /ssl_certificate\s+\/etc\/coreguard\/zk-api\/tls\/fullchain\.pem;/);
    assert.match(nginx, /ssl_certificate_key\s+\/etc\/coreguard\/zk-api\/tls\/privkey\.pem;/);
    assert.match(nginx, /proxy_pass http:\/\/127\.0\.0\.1:8788;/);
    assert.match(nginx, /client_max_body_size 64k;/);
    const env = fs.readFileSync(path.join(REPO, "deploy", "zk-api-tls.env.example"), "utf8");
    assert.match(env, /ZK_API_TLS_CERT=/);
    assert.match(env, /ZK_API_TLS_KEY=/);
    assert.match(env, /ZK_API_TLS_MIN_VERSION=TLSv1\.2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
