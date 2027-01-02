#!/usr/bin/env node
/**
 * zk-api-stub.mjs — CLI entry for the CG-ZK/1 HTTP surface.
 *
 * The implementation lives in packages/zk-privacy/service/api.mjs (reference
 * production surface: bearer API keys hashed at rest, SQLite persistence,
 * per-key rate limits, retention and subject deletion). This file keeps the
 * historical script path and adds the operational CLI.
 *
 * Boundary: zkClaim=NONE, proofBackend=NOT_BUILT, l4Claimable=false until an
 * independent review exists (GAP-REVIEW). Keys are API authentication keys,
 * not signing keys: sealing binds a claim, it does not sign or prove one.
 *
 * Usage:
 *   node scripts/zk-api-stub.mjs --store ./zk-api.db --create-key --label ops [--tenant default] [--scopes seal,verify,read,delete,admin] [--rate-limit 60] [--expires-days 90]
 *   node scripts/zk-api-stub.mjs --store ./zk-api.db --list-keys [--tenant default]
 *   node scripts/zk-api-stub.mjs --store ./zk-api.db --revoke-key <keyId> [--tenant default] [--reason ...]
 *   node scripts/zk-api-stub.mjs --store ./zk-api.db --rotate-key <keyId> [--tenant default] [--grace-seconds 0] [--reason rotated]
 *   node scripts/zk-api-stub.mjs --store ./zk-api.db --listen 8788 [--host 127.0.0.1] [--tls-cert <pem>] [--tls-key <pem>] [--tls-ca <pem>] [--tls-min-version TLSv1.2|TLSv1.3] [--tls-client-auth]
 *   node scripts/zk-api-stub.mjs --self-check      # in-process round trip, exit 1 on drift
 *
 * When serving, ZK_API_KEY (if set) is hashed and registered idempotently; the
 * plaintext is never printed or persisted. Binds 127.0.0.1 by default.
 * TLS can be enabled in-process with --tls-cert/--tls-key (or ZK_API_TLS_CERT,
 * ZK_API_TLS_KEY, ZK_API_TLS_CA, ZK_API_TLS_MIN_VERSION, ZK_API_TLS_CLIENT_AUTH)
 * or terminated at a reverse proxy (deploy/zk-api-tls.conf).
 */

import { pathToFileURL } from "node:url";
import { PROOF_FAMILIES, PROOF_FAMILY_IDS, PRIVACY_MODE_IDS } from "../packages/zk-privacy/index.mjs";
import { PROOF_SYSTEM_IDS } from "../packages/zk-privacy/proof-systems.mjs";
import {
  ZK_API_REVIEW_STATUS,
  ZK_API_SCOPES,
  createZkApiService,
  healthOf,
  startZkApi,
} from "../packages/zk-privacy/service/api.mjs";

export {
  createZkApiServer,
  createZkApiService,
  healthOf,
  sealRequest,
  verifyRequest,
  startZkApi,
  hashApiKey,
  ZK_API_REVIEW_STATUS,
  ZK_API_ZK_CLAIM,
  ZK_API_PROOF_BACKEND,
} from "../packages/zk-privacy/service/api.mjs";

const flag = (args, name, fallback = undefined) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

const requireFlag = (args, name) => {
  const value = flag(args, name);
  if (value === undefined || value === "") {
    process.stderr.write(`ZK-API: ERROR  ${name} is required\n`);
    process.exit(2);
  }
  return value;
};

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const args = isMain ? process.argv.slice(2) : [];

if (isMain && args.includes("--self-check")) {
  const app = await startZkApi({ bootstrapKey: true });
  const token = app.bootstrapApiKey;
  const call = async (path, body, { token: t = token, rawBody = undefined } = {}) => {
    const headers = {};
    if (body !== undefined || rawBody !== undefined) headers["content-type"] = "application/json";
    if (t !== null) headers.authorization = `Bearer ${t}`;
    const response = await fetch(`${app.origin}${path}`, {
      method: body === undefined && rawBody === undefined ? "GET" : "POST",
      headers,
      body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  const checks = [];
  const expect = (label, actual, wanted) => checks.push({ label, ok: actual === wanted, actual, wanted });

  const health = await call("/v1/health", undefined, { token: null });
  expect("health 200", health.status, 200);
  expect("health zkClaim", health.body.zkClaim, "NONE");
  expect("health backend", health.body.proofBackend, "NOT_BUILT");
  expect("health review", health.body.reviewStatus, "ABSENT");

  const unauthenticated = await call("/v1/seal", { proofFamily: PROOF_FAMILY_IDS[0] }, { token: null });
  expect("seal requires key", unauthenticated.status, 401);
  expect("401 keeps zkClaim", unauthenticated.body.zkClaim, "NONE");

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
  expect("seal persists record", typeof sealed.body.record?.recordId, "string");

  const verified = await call("/v1/verify", { envelope: sealed.body.envelope, expectation: { receiptCommitment: domain.receiptCommitment } });
  expect("verify 200", verified.status, 200);
  expect("binding", verified.body.bindingVerdict, "VERIFIED");
  expect("never proven", verified.body.verdict, "NOT_PROVEN");
  expect("l4", verified.body.l4Verdict, "INCONCLUSIVE");
  expect("verify persisted", typeof verified.body.verificationId, "string");

  const record = await call(`/v1/records/${sealed.body.record.recordId}`);
  expect("record readable", record.status, 200);
  expect("record keeps zkClaim", record.body.zkClaim, "NONE");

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
  for (const check of checks) {
    process.stdout.write(
      `${check.ok ? "ok  " : "FAIL"} ${check.label}${check.ok ? "" : ` (got ${JSON.stringify(check.actual)}, wanted ${JSON.stringify(check.wanted)})`}\n`,
    );
  }
  process.stdout.write(`ZK-API-STUB: ${failed.length === 0 ? "PASS" : "FAIL"} (${checks.length - failed.length}/${checks.length} checks)\n`);
  process.exitCode = failed.length === 0 ? 0 : 1;
} else if (isMain && args.includes("--create-key")) {
  const storePath = requireFlag(args, "--store");
  const svc = createZkApiService({ storePath });
  try {
    const scopes = flag(args, "--scopes") ? String(flag(args, "--scopes")).split(",").map((s) => s.trim()).filter(Boolean) : undefined;
    const rateLimit = flag(args, "--rate-limit");
    const expiresDays = flag(args, "--expires-days");
    const expiresAt = expiresDays !== undefined ? new Date(Date.now() + Number(expiresDays) * 86400000).toISOString() : undefined;
    const issued = svc.issueKey({
      label: flag(args, "--label", null),
      scopes,
      rateLimit: rateLimit !== undefined ? Number(rateLimit) : undefined,
      expiresAt,
      tenantId: flag(args, "--tenant", undefined),
    });
    process.stdout.write(`${JSON.stringify({ keyId: issued.keyId, apiKey: issued.apiKey, record: issued.record, notice: "Store this apiKey now; only its SHA-256 hash is kept." }, null, 2)}\n`);
  } finally {
    svc.close();
  }
} else if (isMain && args.includes("--list-keys")) {
  const storePath = requireFlag(args, "--store");
  const svc = createZkApiService({ storePath });
  try {
    process.stdout.write(`${JSON.stringify({ keys: svc.listKeys({ tenantId: flag(args, "--tenant", undefined) }) }, null, 2)}\n`);
  } finally {
    svc.close();
  }
} else if (isMain && args.includes("--revoke-key")) {
  const storePath = requireFlag(args, "--store");
  const keyId = requireFlag(args, "--revoke-key");
  const svc = createZkApiService({ storePath });
  try {
    const record = svc.revokeKey(keyId, flag(args, "--reason", "revoked"), { tenantId: flag(args, "--tenant", undefined) });
    process.stdout.write(`${JSON.stringify({ revoked: record }, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`ZK-API: ERROR  ${error.code ?? "ERROR"}: ${error.message}\n`);
    process.exitCode = 1;
  } finally {
    svc.close();
  }
} else if (isMain && args.includes("--rotate-key")) {
  const storePath = requireFlag(args, "--store");
  const keyId = requireFlag(args, "--rotate-key");
  const svc = createZkApiService({ storePath });
  try {
    const graceSeconds = flag(args, "--grace-seconds");
    const rotated = svc.rotateKey(keyId, {
      reason: flag(args, "--reason", "rotated"),
      graceSeconds: graceSeconds !== undefined ? Number(graceSeconds) : 0,
      tenantId: flag(args, "--tenant", undefined),
    });
    process.stdout.write(`${JSON.stringify({ ...rotated, notice: "Store replacement.apiKey now; only its SHA-256 hash is kept." }, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`ZK-API: ERROR  ${error.code ?? "ERROR"}: ${error.message}\n`);
    process.exitCode = 1;
  } finally {
    svc.close();
  }
} else if (isMain && args.includes("--listen")) {
  const port = Number(flag(args, "--listen", "8788"));
  const host = String(flag(args, "--host", "127.0.0.1"));
  const storePath = requireFlag(args, "--store");
  const tlsCert = flag(args, "--tls-cert", process.env.ZK_API_TLS_CERT);
  const tlsKey = flag(args, "--tls-key", process.env.ZK_API_TLS_KEY);
  const tlsCa = flag(args, "--tls-ca", process.env.ZK_API_TLS_CA);
  const tlsMinVersion = flag(args, "--tls-min-version", process.env.ZK_API_TLS_MIN_VERSION);
  const tlsClientAuth = args.includes("--tls-client-auth") || String(process.env.ZK_API_TLS_CLIENT_AUTH ?? "").toLowerCase() === "true";
  const tls = tlsCert !== undefined || tlsKey !== undefined || tlsCa !== undefined || tlsMinVersion !== undefined || tlsClientAuth
    ? {
        certPath: tlsCert,
        keyPath: tlsKey,
        caPath: tlsCa,
        minVersion: tlsMinVersion,
        requestCert: tlsClientAuth,
      }
    : undefined;
  try {
    const app = await startZkApi({
      port,
      host,
      storePath,
      bootstrapKey: process.env.ZK_API_KEY || undefined,
      tls,
    });
    process.stdout.write(
      `ZK-API: listening on ${app.origin} (transport ${app.transport ?? "http"}, zkClaim ${healthOf().zkClaim}, proofBackend ${healthOf().proofBackend}, auth bearer-api-key, tenantIsolation enforced-per-key, store ${storePath})\n`,
    );
  } catch (error) {
    process.stderr.write(`ZK-API: ERROR  ${error.code ?? "ERROR"}: ${error.message}\n`);
    process.exitCode = 1;
  }
} else if (isMain) {
  process.stdout.write(`${JSON.stringify(healthOf(), null, 2)}\n`);
  process.stdout.write(
    `ZK-API: status RESEARCH · zkClaim NONE · proofBackend NOT_BUILT · reviewStatus ${ZK_API_REVIEW_STATUS}\n` +
      `Pass --listen <port> --store <path> to serve, --create-key --store <path> to issue a key, or --self-check to verify the round trip. Scopes: ${ZK_API_SCOPES.join(", ")}.\n`,
  );
}
