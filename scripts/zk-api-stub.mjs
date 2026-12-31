#!/usr/bin/env node
/**
 * zk-api-stub.mjs — the smallest honest wire surface for CG-ZK/1.
 *
 * An integrator should be able to start from something that answers, not from a
 * document. This server exposes exactly two operations and one health probe,
 * and it is the same gate behind all three:
 *
 *   GET  /v1/health   → what protocol this is, that no backend exists
 *   POST /v1/seal     → canonical envelope, or the code that refused it
 *   POST /v1/verify   → bindingVerdict / verdict / code / l4Verdict / zkClaim
 *
 * What it cannot do, by construction: produce a proof, accept a proof, or return
 * a verdict other than NOT_PROVEN. A request that would need a backend gets
 * `PROOF_BACKEND_ABSENT` rather than a fabricated success.
 *
 * Usage:
 *   node scripts/zk-api-stub.mjs --listen 8788     # local stub, prints its origin
 *   node scripts/zk-api-stub.mjs --self-check      # in-process round trip, exit 1 on drift
 *
 * No network egress, no persistence, no keys. Binds 127.0.0.1 by default.
 */

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { PROOF_FAMILIES, PROOF_FAMILY_IDS, PRIVACY_MODE_IDS, sealEnvelope, verifyEnvelope } from "../packages/zk-privacy/index.mjs";
import { PROOF_SYSTEM_IDS } from "../packages/zk-privacy/proof-systems.mjs";

const MAX_BODY_BYTES = 64 * 1024;

const json = (res, status, payload) => {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  res.end(body);
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("request body too large"), { code: "REQUEST_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error("body is not JSON"), { code: "ENVELOPE_INVALID" }));
      }
    });
    req.on("error", reject);
  });

/** Health is the whole claim, stated once. */
export const healthOf = () => ({
  protocol: "CG-ZK/1",
  protocolVersion: "0.1",
  status: "RESEARCH",
  zkClaim: "NONE",
  proofBackend: "NOT_BUILT",
  l4Claimable: false,
  operations: ["POST /v1/seal", "POST /v1/verify"],
  families: [...PROOF_FAMILY_IDS],
  privacyModes: [...PRIVACY_MODE_IDS],
  proofSystems: [...PROOF_SYSTEM_IDS],
  limits: [
    "The envelope gate consumes no proof backend; every verdict is NOT_PROVEN. A scoped range backend (SIGMA_RANGE_MODP14) exists separately and is not exposed by this stub.",
    "Sealing binds a claim; it does not prove one.",
    "This stub holds no keys and reaches no network.",
  ],
});

/** Seal one envelope. A refusal is returned as 400 plus the code, never as 500. */
export function sealRequest(body) {
  try {
    const envelope = sealEnvelope({
      proofFamily: body.proofFamily,
      privacyMode: body.privacyMode,
      proofSystemId: body.proofSystemId,
      domain: body.domain,
      publicInputs: body.publicInputs,
      disclosures: body.disclosures ?? [],
    });
    return { status: 201, payload: { ok: true, envelope, zkClaim: "NONE", proofBackend: "NOT_BUILT" } };
  } catch (error) {
    return { status: 400, payload: { ok: false, code: error.code ?? "ENVELOPE_INVALID", reason: error.message, zkClaim: "NONE", proofBackend: "NOT_BUILT" } };
  }
}

/** Verify one envelope against an expectation. The verdict is never upgraded. */
export function verifyRequest(body) {
  if (!body || typeof body.envelope !== "object" || body.envelope === null) {
    return { status: 400, payload: { ok: false, code: "ENVELOPE_INVALID", reason: "body.envelope is required", zkClaim: "NONE", proofBackend: "NOT_BUILT" } };
  }
  const result = verifyEnvelope(body.envelope, body.expectation ?? {});
  return {
    status: 200,
    payload: {
      bindingVerdict: result.bindingVerdict,
      verdict: result.verdict,
      code: result.code ?? null,
      l4Verdict: result.l4Verdict,
      zkClaim: result.zkClaim,
      proofBackend: result.proofBackend,
      checks: result.checks,
      envelopeDigest: result.envelopeDigest ?? null,
    },
  };
}

export function createZkApiServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/v1/health") return json(res, 200, healthOf());
    if (req.method !== "POST" || (url.pathname !== "/v1/seal" && url.pathname !== "/v1/verify")) {
      return json(res, 404, { ok: false, code: "NOT_FOUND", operations: ["GET /v1/health", "POST /v1/seal", "POST /v1/verify"] });
    }
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      return json(res, error.code === "REQUEST_TOO_LARGE" ? 413 : 400, { ok: false, code: error.code, reason: error.message });
    }
    const routed = url.pathname === "/v1/seal" ? sealRequest(body) : verifyRequest(body);
    return json(res, routed.status, routed.payload);
  });
}

export async function startZkApi({ port = 0, host = "127.0.0.1" } = {}) {
  const server = createZkApiServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    server,
    origin: `http://${host}:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Only a direct invocation serves or self-checks; importing this file is inert. */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const args = isMain ? process.argv.slice(2) : [];
if (isMain && args.includes("--self-check")) {
  const app = await startZkApi();
  const call = async (path, body) => {
    const response = await fetch(`${app.origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const checks = [];
  const expect = (label, actual, wanted) => checks.push({ label, ok: actual === wanted, actual, wanted });

  const health = await call("/v1/health");
  expect("health 200", health.status, 200);
  expect("health zkClaim", health.body.zkClaim, "NONE");
  expect("health backend", health.body.proofBackend, "NOT_BUILT");

  const domain = {
    chainId: 1116,
    networkDomain: "core-dao:mainnet",
    protocolVersion: "CGEP/1",
    policyHash: `sha256:${"1".repeat(64)}`,
    receiptCommitment: `sha256:${"2".repeat(64)}`,
    circuitVersion: "cgzk1/execution/0.0.0-unimplemented",
  };
  const sealed = await call("/v1/seal", {
    proofFamily: PROOF_FAMILY_IDS[0],
    privacyMode: PRIVACY_MODE_IDS[0],
    proofSystemId: PROOF_SYSTEM_IDS[0],
    domain,
    publicInputs: { claim: "api/self-check", claimPredicate: PROOF_FAMILIES[0].publicClaim },
  });
  expect("seal 201", sealed.status, 201);
  expect("seal has envelope", typeof sealed.body.envelope, "object");

  const verified = await call("/v1/verify", { envelope: sealed.body.envelope, expectation: { receiptCommitment: domain.receiptCommitment } });
  expect("verify 200", verified.status, 200);
  expect("binding", verified.body.bindingVerdict, "VERIFIED");
  expect("never proven", verified.body.verdict, "NOT_PROVEN");
  expect("l4", verified.body.l4Verdict, "INCONCLUSIVE");

  const refused = await call("/v1/verify", { envelope: sealed.body.envelope, expectation: { chainId: 1, networkDomain: "evm:ethereum" } });
  expect("cross-chain refusal code", refused.body.code, "DOMAIN_MISMATCH");

  const leak = await call("/v1/seal", {
    proofFamily: PROOF_FAMILY_IDS[1],
    privacyMode: PRIVACY_MODE_IDS[0],
    proofSystemId: PROOF_SYSTEM_IDS[0],
    domain,
    publicInputs: { claim: "api/self-check", spendAmount: 5 },
  });
  expect("witness refused at seal", leak.body.code, "PUBLIC_INPUTS_LEAK");

  await app.close();
  const failed = checks.filter((check) => !check.ok);
  for (const check of checks) process.stdout.write(`${check.ok ? "ok  " : "FAIL"} ${check.label}${check.ok ? "" : ` (got ${JSON.stringify(check.actual)}, wanted ${JSON.stringify(check.wanted)})`}\n`);
  process.stdout.write(`ZK-API-STUB: ${failed.length === 0 ? "PASS" : "FAIL"} (${checks.length - failed.length}/${checks.length} checks)\n`);
  process.exitCode = failed.length === 0 ? 0 : 1;
} else if (isMain && args.includes("--listen")) {
  const port = Number(args[args.indexOf("--listen") + 1] ?? 8788);
  const app = await startZkApi({ port });
  process.stdout.write(`ZK-API-STUB: listening on ${app.origin} (zkClaim NONE, proofBackend NOT_BUILT)\n`);
} else if (isMain) {
  process.stdout.write(`${JSON.stringify(healthOf(), null, 2)}\n`);
  process.stdout.write("ZK-API-STUB: pass --listen <port> to serve, or --self-check to verify the round trip\n");
}
