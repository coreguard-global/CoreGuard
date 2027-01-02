// Tests for the optional OpenBao Transit adapter.
// These tests run against an in-process HTTP mock of the OpenBao Transit API.
// They do not require a running OpenBao server and do not claim a production
// OpenBao deployment, HSM, seal/unseal, HA or backup validation.
import assert from "node:assert/strict";
import http from "node:http";
import { createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";
import test from "node:test";

import { assertKeyProvider, KEY_PROVIDER_METHODS, KmsReferenceError } from "../../examples/key-management-resilience/provider-interface.mjs";
import { createOpenBaoTransitProvider } from "../../examples/key-management-resilience/openbao-transit-provider.mjs";

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}
async function rejectCodeOf(fn) {
  try {
    await fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}

function rawEd25519PublicKey(publicKey) {
  const der = publicKey.export({ type: "spki", format: "der" });
  return der.subarray(der.length - 32);
}

function newKeyVersion(type) {
  if (type === "ed25519") {
    const pair = generateKeyPairSync("ed25519");
    return { privateKey: pair.privateKey, publicKey: pair.publicKey, createdAt: new Date().toISOString() };
  }
  return { secret: randomBytes(32), createdAt: new Date().toISOString() };
}

function keyData(entry) {
  const keys = {};
  for (let i = 0; i < entry.versions.length; i += 1) {
    const v = entry.versions[i];
    keys[String(i + 1)] = entry.type === "ed25519"
      ? { name: "ed25519", public_key: rawEd25519PublicKey(v.publicKey).toString("base64"), creation_time: v.createdAt }
      : Math.floor(Date.parse(v.createdAt) / 1000);
  }
  return {
    name: entry.name,
    type: entry.type,
    latest_version: entry.versions.length,
    keys,
    deletion_allowed: entry.deletionAllowed,
    supports_signing: entry.type === "ed25519",
    supports_encryption: entry.type === "aes256-gcm96",
    supports_decryption: entry.type === "aes256-gcm96",
  };
}

async function createMockOpenBao({ token = "test-openbao-token" } = {}) {
  const keys = new Map();
  const requests = [];
  const state = { unavailable: false };
  const server = http.createServer((req, res) => {
    const send = (status, payload) => {
      const body = payload === undefined ? "" : JSON.stringify(payload);
      res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
    };
    if (state.unavailable) return send(503, { errors: ["service unavailable"] });
    if (req.headers["x-vault-token"] !== token) return send(403, { errors: ["permission denied"] });
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      if (raw.length > 0) {
        try { body = JSON.parse(raw); } catch { return send(400, { errors: ["invalid JSON"] }); }
      }
      const url = new URL(req.url, "http://127.0.0.1");
      const prefix = "/v1/transit/";
      if (!url.pathname.startsWith(prefix)) return send(404, { errors: [] });
      const segments = url.pathname.slice(prefix.length).split("/").filter(Boolean).map(decodeURIComponent);
      requests.push({ method: req.method, segments, body });
      const [area, name, action] = segments;
      if (area === "keys" && name && !action) {
        if (req.method === "POST") {
          if (keys.has(name)) return send(400, { errors: ["key already exists"] });
          const type = body.type ?? "aes256-gcm96";
          if (type !== "ed25519" && type !== "aes256-gcm96") return send(400, { errors: ["unsupported key type"] });
          const entry = { name, type, deletionAllowed: false, versions: [newKeyVersion(type)] };
          keys.set(name, entry);
          return send(200, { data: keyData(entry) });
        }
        if (req.method === "GET") {
          const entry = keys.get(name);
          if (!entry) return send(404, { errors: [] });
          return send(200, { data: keyData(entry) });
        }
        if (req.method === "DELETE") {
          const entry = keys.get(name);
          if (!entry) return send(404, { errors: [] });
          if (!entry.deletionAllowed) return send(400, { errors: ["deletion is not allowed for this key"] });
          keys.delete(name);
          return send(204, undefined);
        }
      }
      if (area === "keys" && name && action === "rotate" && req.method === "POST") {
        const entry = keys.get(name);
        if (!entry) return send(404, { errors: [] });
        entry.versions.push(newKeyVersion(entry.type));
        return send(200, { data: keyData(entry) });
      }
      if (area === "keys" && name && action === "config" && req.method === "POST") {
        const entry = keys.get(name);
        if (!entry) return send(404, { errors: [] });
        if (body.deletion_allowed === true) entry.deletionAllowed = true;
        return send(200, { data: keyData(entry) });
      }
      if (area === "sign" && name && req.method === "POST") {
        const entry = keys.get(name);
        if (!entry || entry.type !== "ed25519") return send(400, { errors: ["encryption key not found"] });
        const version = Number(body.key_version || entry.versions.length);
        const v = entry.versions[version - 1];
        if (!v || !Number.isInteger(version)) return send(400, { errors: ["invalid key version"] });
        const input = Buffer.from(body.input ?? "", "base64");
        const sig = edSign(null, input, v.privateKey).toString("base64");
        return send(200, { data: { key_version: version, signature: `vault:v${version}:${sig}` } });
      }
      if (area === "verify" && name && req.method === "POST") {
        const entry = keys.get(name);
        if (!entry || entry.type !== "ed25519") return send(400, { errors: ["encryption key not found"] });
        const match = /^vault:v([1-9][0-9]*):(.+)$/.exec(body.signature ?? "");
        if (!match) return send(200, { data: { valid: false } });
        const version = Number(match[1]);
        const v = entry.versions[version - 1];
        if (!v) return send(200, { data: { valid: false } });
        const input = Buffer.from(body.input ?? "", "base64");
        const sig = Buffer.from(match[2], "base64");
        let valid = false;
        try { valid = edVerify(null, input, v.publicKey, sig); } catch { valid = false; }
        return send(200, { data: { valid } });
      }
      if (area === "encrypt" && name && req.method === "POST") {
        const entry = keys.get(name);
        if (!entry || entry.type !== "aes256-gcm96") return send(400, { errors: ["encryption key not found"] });
        const version = Number(body.key_version || entry.versions.length);
        const v = entry.versions[version - 1];
        if (!v) return send(400, { errors: ["invalid key version"] });
        const plaintext = Buffer.from(body.plaintext ?? "", "base64");
        const aad = body.associated_data ? Buffer.from(body.associated_data, "base64") : Buffer.alloc(0);
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", v.secret, iv);
        cipher.setAAD(aad);
        const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const payload = Buffer.concat([iv, ct, cipher.getAuthTag()]);
        return send(200, { data: { key_version: version, ciphertext: `vault:v${version}:${payload.toString("base64")}` } });
      }
      if (area === "decrypt" && name && req.method === "POST") {
        const entry = keys.get(name);
        if (!entry || entry.type !== "aes256-gcm96") return send(400, { errors: ["encryption key not found"] });
        const match = /^vault:v([1-9][0-9]*):(.+)$/.exec(body.ciphertext ?? "");
        if (!match) return send(400, { errors: ["invalid ciphertext"] });
        const v = entry.versions[Number(match[1]) - 1];
        if (!v) return send(400, { errors: ["invalid ciphertext"] });
        const payload = Buffer.from(match[2], "base64");
        if (payload.length < 29) return send(400, { errors: ["invalid ciphertext"] });
        const iv = payload.subarray(0, 12);
        const tag = payload.subarray(payload.length - 16);
        const ct = payload.subarray(12, payload.length - 16);
        try {
          const aad = body.associated_data ? Buffer.from(body.associated_data, "base64") : Buffer.alloc(0);
          const decipher = createDecipheriv("aes-256-gcm", v.secret, iv);
          decipher.setAAD(aad);
          decipher.setAuthTag(tag);
          const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]);
          return send(200, { data: { plaintext: plaintext.toString("base64") } });
        } catch {
          return send(400, { errors: ["cipher: message authentication failed"] });
        }
      }
      return send(404, { errors: [] });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    token,
    url: `http://127.0.0.1:${address.port}`,
    requests,
    state,
    hasKey(name) { return keys.has(name); },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function setup(t, extra = {}) {
  const mock = await createMockOpenBao();
  t.after(() => mock.close());
  const events = [];
  const provider = createOpenBaoTransitProvider({
    baseUrl: mock.url,
    token: mock.token,
    keyPrefix: "coreguard-",
    timeoutMs: 1000,
    audit: (event) => events.push(event),
    ...extra,
  });
  t.after(() => provider.dispose());
  return { mock, provider, events };
}

test("OpenBao Transit adapter satisfies provider contract and is scoped as optional production adapter", async (t) => {
  const { mock, provider } = await setup(t);
  assert.equal(assertKeyProvider(provider), provider);
  for (const method of KEY_PROVIDER_METHODS) assert.equal(typeof provider[method], "function");
  assert.equal(provider.exportPrivateKey, undefined);
  assert.equal(provider.getPrivateKey, undefined);
  assert.equal(provider.adapterScope, "OPTIONAL_PRODUCTION_ADAPTER");
  assert.equal(provider.providerKind, "openbao-transit");
  const meta = await provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  assert.equal(meta.versions[0].algorithm, "Ed25519");
  assert.ok(meta.versions[0].publicKeyPem.includes("BEGIN PUBLIC KEY"));
  assert.equal(mock.hasKey("coreguard-sign-1"), true);
  const serialized = JSON.stringify([meta, await provider.getKey("sign-1"), provider.getPublicKey("sign-1"), provider.listKeys()]);
  assert.ok(!serialized.includes("PRIVATE KEY"));
  assert.ok(!("handle" in meta.versions[0]));
  const envelope = await provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  assert.equal(envelope.versions[0].algorithm, "AES-256-GCM");
  assert.equal(mock.hasKey("coreguard-env-1"), true);
  assert.equal(codeOf(() => provider.getPublicKey("env-1")), "KEY_USAGE_MISMATCH");
  assert.equal(await rejectCodeOf(() => provider.createKey({ keyId: "sign-1" })), "KEY_ALREADY_EXISTS");
  assert.equal(await rejectCodeOf(() => provider.createKey({ keyId: "bad/id" })), "KEY_ID_INVALID");
  assert.equal(await rejectCodeOf(() => provider.createKey({ keyId: "x", usage: "OTHER" })), "KEY_USAGE_INVALID");
  assert.equal(await rejectCodeOf(() => provider.getKey("missing")), "KEY_NOT_FOUND");
  assert.equal(await rejectCodeOf(() => provider.sign({ keyId: "env-1", data: "x" })), "KEY_USAGE_MISMATCH");
  assert.equal(await rejectCodeOf(() => provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(16) })), "WRAP_KEY_INVALID");
  assert.equal(await rejectCodeOf(() => provider.unwrapKey({ keyId: "env-1", version: 1, algorithm: "AES-256-GCM", ciphertext: "not-a-transit-ciphertext" })), "WRAPPED_KEY_INVALID");
});

test("OpenBao Transit signing lifecycle verifies historical signatures after rotation", async (t) => {
  const { mock, provider, events } = await setup(t);
  await provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const first = await provider.sign({ keyId: "sign-1", data: "receipt-v1" });
  assert.equal(first.version, 1);
  assert.equal(first.signature.length, 88);
  assert.equal((await provider.verify({ keyId: "sign-1", data: "receipt-v1", signature: first.signature })).ok, true);
  assert.equal((await provider.verify({ keyId: "sign-1", data: "tampered", signature: first.signature })).code, "SIGNATURE_INVALID");
  const rotated = await provider.rotateKey("sign-1");
  assert.equal(rotated.activeVersion, 2);
  assert.equal(rotated.versions[0].status, "RETIRED");
  assert.equal(rotated.versions[1].status, "ACTIVE");
  assert.notEqual(rotated.versions[0].publicKeyPem, rotated.versions[1].publicKeyPem);
  const oldCheck = await provider.verify({ keyId: "sign-1", version: 1, data: "receipt-v1", signature: first.signature });
  assert.equal(oldCheck.ok, true);
  assert.equal(oldCheck.keyStatus, "RETIRED");
  assert.equal(await rejectCodeOf(() => provider.sign({ keyId: "sign-1", version: 1, data: "x" })), "KEY_VERSION_NOT_ACTIVE");
  const second = await provider.sign({ keyId: "sign-1", data: "receipt-v2" });
  assert.equal(second.version, 2);
  assert.equal((await provider.verify({ keyId: "sign-1", data: "receipt-v2", signature: second.signature })).ok, true);
  assert.equal((await provider.verify({ keyId: "sign-1", version: 2, data: "receipt-v1", signature: first.signature })).code, "SIGNATURE_INVALID");
  const signRequests = mock.requests.filter((r) => r.segments[0] === "sign");
  assert.deepEqual(signRequests.map((r) => r.body.key_version), [1, 2]);
  assert.equal(events.filter((e) => e.type === "KEY_ROTATED").length, 1);
});

test("OpenBao Transit envelope wrap/unwrap rotates and rejects tampering", async (t) => {
  const { mock, provider, events } = await setup(t);
  await provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const plaintext = Buffer.alloc(32, 9);
  const wrappedV1 = await provider.wrapKey({ keyId: "env-1", plaintextKey: plaintext });
  assert.equal(wrappedV1.version, 1);
  assert.equal(wrappedV1.algorithm, "AES-256-GCM");
  assert.ok(wrappedV1.ciphertext.startsWith("vault:v1:"));
  assert.ok(!("iv" in wrappedV1) && !("tag" in wrappedV1));
  assert.deepEqual(await provider.unwrapKey(wrappedV1), plaintext);
  const payload = Buffer.from(wrappedV1.ciphertext.split(":")[2], "base64");
  payload[12] ^= 0x01;
  const tampered = { ...wrappedV1, ciphertext: `vault:v1:${payload.toString("base64")}` };
  assert.equal(await rejectCodeOf(() => provider.unwrapKey(tampered)), "WRAP_AUTH_FAILED");
  assert.equal(await rejectCodeOf(() => provider.unwrapKey({ ...wrappedV1, version: 2 })), "WRAPPED_KEY_INVALID");
  const rotated = await provider.rotateKey("env-1");
  assert.equal(rotated.activeVersion, 2);
  const wrappedV2 = await provider.wrapKey({ keyId: "env-1", plaintextKey: plaintext });
  assert.equal(wrappedV2.version, 2);
  assert.ok(wrappedV2.ciphertext.startsWith("vault:v2:"));
  assert.deepEqual(await provider.unwrapKey(wrappedV1), plaintext);
  assert.deepEqual(await provider.unwrapKey(wrappedV2), plaintext);
  const encryptRequests = mock.requests.filter((r) => r.segments[0] === "encrypt");
  assert.deepEqual(encryptRequests.map((r) => r.body.key_version), [1, 2]);
  assert.equal(events.filter((e) => e.type === "KEY_WRAPPED").length, 2);
  assert.equal(events.filter((e) => e.type === "KEY_UNWRAPPED").length, 3);
});

test("OpenBao Transit revocation deletes keys and fails closed for sign, verify, rotate, wrap and unwrap", async (t) => {
  const { mock, provider, events } = await setup(t);
  await provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  await provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const signature = await provider.sign({ keyId: "sign-1", data: "receipt" });
  const wrapped = await provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 7) });
  const revokedSign = await provider.revokeKey("sign-1", { reason: "test-revoke" });
  assert.equal(revokedSign.status, "REVOKED");
  assert.equal(revokedSign.revokedReason, "test-revoke");
  assert.equal(mock.hasKey("coreguard-sign-1"), false);
  const deleteRequests = mock.requests.filter((r) => r.method === "DELETE" && r.segments[0] === "keys");
  assert.equal(deleteRequests.length, 1);
  assert.equal(await rejectCodeOf(() => provider.sign({ keyId: "sign-1", data: "x" })), "KEY_REVOKED");
  assert.equal((await provider.verify({ keyId: "sign-1", data: "receipt", signature: signature.signature })).code, "KEY_REVOKED");
  assert.equal(await rejectCodeOf(() => provider.rotateKey("sign-1")), "KEY_REVOKED");
  const revokedEnv = await provider.revokeKey("env-1");
  assert.equal(revokedEnv.status, "REVOKED");
  assert.equal(mock.hasKey("coreguard-env-1"), false);
  assert.equal(await rejectCodeOf(() => provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 1) })), "KEY_REVOKED");
  assert.equal(await rejectCodeOf(() => provider.unwrapKey(wrapped)), "KEY_REVOKED");
  assert.equal(await rejectCodeOf(() => provider.rotateKey("env-1")), "KEY_REVOKED");
  assert.equal((await provider.revokeKey("sign-1")).status, "REVOKED");
  assert.equal(events.filter((e) => e.type === "KEY_REVOKED").length, 2);
  assert.ok(!JSON.stringify(events).includes(mock.token));
});

test("OpenBao Transit unavailability fails closed with PROVIDER_UNAVAILABLE and leaves state unchanged", async (t) => {
  const { mock, provider } = await setup(t);
  await provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  await provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const signature = await provider.sign({ keyId: "sign-1", data: "receipt" });
  const wrapped = await provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 5) });
  mock.state.unavailable = true;
  assert.equal(await rejectCodeOf(() => provider.createKey({ keyId: "sign-2" })), "PROVIDER_UNAVAILABLE");
  assert.equal(await rejectCodeOf(() => provider.getKey("sign-2")), "KEY_NOT_FOUND");
  assert.equal(await rejectCodeOf(() => provider.sign({ keyId: "sign-1", data: "receipt" })), "PROVIDER_UNAVAILABLE");
  assert.deepEqual(await provider.verify({ keyId: "sign-1", data: "receipt", signature: signature.signature }), { ok: false, code: "PROVIDER_UNAVAILABLE" });
  assert.equal(await rejectCodeOf(() => provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 5) })), "PROVIDER_UNAVAILABLE");
  assert.equal(await rejectCodeOf(() => provider.unwrapKey(wrapped)), "PROVIDER_UNAVAILABLE");
  assert.equal(await rejectCodeOf(() => provider.rotateKey("sign-1")), "PROVIDER_UNAVAILABLE");
  assert.equal((await provider.getKey("sign-1")).activeVersion, 1);
  mock.state.unavailable = false;
  assert.equal((await provider.verify({ keyId: "sign-1", data: "receipt", signature: signature.signature })).ok, true);
  assert.equal((await provider.rotateKey("sign-1")).activeVersion, 2);
});

test("OpenBao Transit revocation during unavailability blocks local use and finishes on retry", async (t) => {
  const { mock, provider, events } = await setup(t);
  await provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signature = await provider.sign({ keyId: "sign-1", data: "receipt" });
  mock.state.unavailable = true;
  assert.equal(await rejectCodeOf(() => provider.revokeKey("sign-1", { reason: "outage" })), "PROVIDER_UNAVAILABLE");
  const local = await provider.getKey("sign-1");
  assert.equal(local.status, "REVOKED");
  assert.equal(mock.hasKey("coreguard-sign-1"), true);
  assert.equal(await rejectCodeOf(() => provider.sign({ keyId: "sign-1", data: "x" })), "KEY_REVOKED");
  assert.equal((await provider.verify({ keyId: "sign-1", data: "receipt", signature: signature.signature })).code, "KEY_REVOKED");
  assert.equal(await rejectCodeOf(() => provider.rotateKey("sign-1")), "KEY_REVOKED");
  mock.state.unavailable = false;
  const retried = await provider.revokeKey("sign-1", { reason: "outage" });
  assert.equal(retried.status, "REVOKED");
  assert.equal(mock.hasKey("coreguard-sign-1"), false);
  assert.equal(events.filter((e) => e.type === "KEY_REVOKED").length, 1);
  assert.equal(await rejectCodeOf(() => provider.sign({ keyId: "sign-1", data: "x" })), "KEY_REVOKED");
});

test("OpenBao Transit rejects auth failures and network errors with explicit codes", async (t) => {
  const mock = await createMockOpenBao();
  t.after(() => mock.close());
  const badToken = "wrong-token";
  const provider = createOpenBaoTransitProvider({ baseUrl: mock.url, token: badToken, keyPrefix: "coreguard-" });
  t.after(() => provider.dispose());
  let authError;
  try { await provider.createKey({ keyId: "sign-1" }); } catch (error) { authError = error; }
  assert.equal(authError?.code, "PROVIDER_AUTH_FAILED");
  assert.ok(!String(authError?.message).includes(badToken));

  const offline = createOpenBaoTransitProvider({
    baseUrl: "http://127.0.0.1:8200",
    token: "offline-token",
    fetchImpl: async () => { throw new Error("connect ECONNREFUSED"); },
  });
  t.after(() => offline.dispose());
  assert.equal(await rejectCodeOf(() => offline.createKey({ keyId: "sign-1" })), "PROVIDER_UNAVAILABLE");
  assert.equal(await rejectCodeOf(() => offline.getKey("sign-1")), "KEY_NOT_FOUND");
});
