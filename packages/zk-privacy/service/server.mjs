import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { PROOF_FAMILIES, PROOF_FAMILY_IDS, PRIVACY_MODE_IDS, sealEnvelope, verifyEnvelope } from "../index.mjs";
import { PROOF_SYSTEM_IDS } from "../proof-systems.mjs";
import { createRedactedLogger, safeMetricLabels, redactValue } from "./redaction.mjs";
import { openZkServiceStore } from "./store.mjs";
import { createRetentionStore, normalizeRetentionDays } from "./retention.mjs";

const MAX_BODY_BYTES = 64 * 1024;

const json = (res, status, payload) => {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
};

const readBody = (req) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error("request body too large"), { code: "REQUEST_TOO_LARGE" })); req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on("end", () => {
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.trim() === "") return resolve({});
    try { resolve(JSON.parse(text)); } catch { reject(Object.assign(new Error("body is not JSON"), { code: "ENVELOPE_INVALID" })); }
  });
  req.on("error", reject);
});

export function createZkLeakageService({
  storePath = ":memory:",
  tenantId = "default",
  sentinels = [],
  loggerSink = console,
} = {}) {
  const store = openZkServiceStore(storePath);
  const logger = createRedactedLogger({ sink: loggerSink, sentinels, service: "zk-leakage-service" });
  const retention = createRetentionStore({ storage: store, tenantId, sentinels });
  const metricAllowed = ["route", "method", "status", "code", "outcome"];
  const metricValues = {
    route: ["/v1/health","/v1/seal","/v1/verify","/v1/records","/v1/records/:id","/v1/subjects/:id/delete","/v1/retention/purge","/v1/metrics","/v1/audit"],
    method: ["GET","POST"],
    outcome: ["ok","refused","error"],
  };

  const observe = (route, method, status, code, outcome) => {
    const labels = safeMetricLabels({ route, method, status: String(status), code: code ?? "none", outcome }, metricAllowed, metricValues);
    store.incrMetric(tenantId, "http_requests_total", labels, 1);
  };

  const health = () => ({
    ok: true,
    protocol: "CG-ZK/1",
    service: "zk-leakage-service",
    zkClaim: "NONE",
    proofBackend: "NOT_BUILT",
    l4Claimable: false,
    boundaries: {
      witnessLogging: "redacted-by-sentinel-scan; sentinel config required for known secrets; not a proof of absence",
      valueDerivedMetricLabels: "rejected; fixed allowlist only",
      crossRequestWitnessCache: "none",
      retention: "configurable per record; expired records purged/tombstoned",
      deletion: "subject deletion endpoint available",
      timing: "NOT_MEASURED",
    },
    limits: [
      "No ZK prover/verifier backend exists; verdicts are binding/inconclusive as defined by CG-ZK/1.",
      "Redaction is best-effort over configured sentinels and known surfaces; VERIFIED != SAFE.",
      "No fabricated timing measurements.",
    ],
  });

  const server = createServer(async (req, res) => {
    const requestId = req.headers["x-request-id"] ? String(req.headers["x-request-id"]).slice(0,128) : randomUUID();
    const url = new URL(req.url, "http://localhost");
    const method = req.method || "GET";
    const routeKey = normalizeRoute(url.pathname);

    const finish = (status, payload, code = payload?.code ?? null, outcome = status < 400 ? "ok" : "refused") => {
      observe(routeKey, method, status, code, outcome);
      logger.info("http.response", { requestId, route: routeKey, method, status, code: code ?? "none", outcome });
      return json(res, status, payload);
    };

    try {
      if (method === "GET" && url.pathname === "/v1/health") {
        return finish(200, health());
      }
      if (method === "GET" && url.pathname === "/v1/metrics") {
        return finish(200, { ok: true, metrics: store.listMetrics(tenantId) });
      }
      if (method === "GET" && url.pathname === "/v1/audit") {
        const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("limit") ?? 100)));
        return finish(200, { ok: true, entries: store.listAudit(tenantId, limit) });
      }
      if (method === "POST" && url.pathname === "/v1/retention/purge") {
        const body = await readBody(req);
        const out = retention.purgeExpired({ actor: body.actor ?? "system", requestId, source: "api" });
        return finish(200, { ok: true, ...out });
      }
      if (method === "POST" && url.pathname === "/v1/seal") {
        const body = await readBody(req);
        try {
          const envelope = sealEnvelope({
            proofFamily: body.proofFamily,
            privacyMode: body.privacyMode,
            proofSystemId: body.proofSystemId,
            domain: body.domain,
            publicInputs: body.publicInputs,
            disclosures: body.disclosures ?? [],
          });
          const maybeStore = body.store === true;
          let record = null;
          if (maybeStore) {
            record = retention.putRecord({
              kind: "sealed_envelope",
              subjectId: body.subjectId ?? null,
              actor: body.actor ?? "caller",
              retentionDays: body.retentionDays,
              payload: { envelopeDigest: envelope.envelopeDigest, proofFamily: envelope.proofFamily, privacyMode: envelope.privacyMode },
              requestId, source: "api",
            });
          }
          return finish(201, { ok: true, envelope, record, zkClaim: "NONE", proofBackend: "NOT_BUILT" });
        } catch (error) {
          return finish(400, { ok: false, code: error.code ?? "ENVELOPE_INVALID", reason: error.message, zkClaim: "NONE", proofBackend: "NOT_BUILT" }, error.code ?? "ENVELOPE_INVALID");
        }
      }
      if (method === "POST" && url.pathname === "/v1/verify") {
        const body = await readBody(req);
        if (!body || typeof body.envelope !== "object" || body.envelope === null) {
          return finish(400, { ok: false, code: "ENVELOPE_INVALID", reason: "body.envelope is required", zkClaim: "NONE", proofBackend: "NOT_BUILT" }, "ENVELOPE_INVALID");
        }
        const result = verifyEnvelope(body.envelope, body.expectation ?? {});
        if (body.store === true) {
          retention.putRecord({
            kind: "verification_result",
            subjectId: body.subjectId ?? null,
            actor: body.actor ?? "caller",
            retentionDays: body.retentionDays,
            payload: {
              verdict: result.verdict,
              bindingVerdict: result.bindingVerdict,
              code: result.code ?? null,
              envelopeDigest: result.envelopeDigest ?? null,
            },
            requestId, source: "api",
          });
        }
        return finish(200, result, result.code ?? null, result.verdict === "INVALID" ? "refused" : "ok");
      }

      const recMatch = url.pathname.match(/^\/v1\/records\/([^/]+)$/);
      if (method === "GET" && recMatch) {
        const rec = retention.getRecord(decodeURIComponent(recMatch[1]));
        if (!rec) return finish(404, { ok: false, code: "NOT_FOUND", reason: "record not found" }, "NOT_FOUND");
        return finish(200, { ok: true, record: rec });
      }
      const delMatch = url.pathname.match(/^\/v1\/subjects\/([^/]+)\/delete$/);
      if (method === "POST" && delMatch) {
        const body = await readBody(req);
        const out = retention.deleteSubject({ subjectId: decodeURIComponent(delMatch[1]), actor: body.actor ?? "subject", reason: body.reason ?? "subject_request", requestId, source: "api" });
        return finish(200, out);
      }

      return finish(404, { ok: false, code: "NOT_FOUND", operations: [
        "GET /v1/health", "POST /v1/seal", "POST /v1/verify", "GET /v1/metrics", "GET /v1/audit",
        "GET /v1/records/:id", "POST /v1/subjects/:id/delete", "POST /v1/retention/purge"
      ] }, "NOT_FOUND");
    } catch (error) {
      const code = error.code === "REQUEST_TOO_LARGE" ? "REQUEST_TOO_LARGE" : "INTERNAL_ERROR";
      const status = error.code === "REQUEST_TOO_LARGE" ? 413 : 500;
      logger.error("http.error", { requestId, route: routeKey, method, code });
      return finish(status, { ok: false, code, reason: status === 500 ? "internal error" : error.message }, code, "error");
    }
  });

  return { server, store, logger, retention, health, tenantId };
}

function normalizeRoute(pathname) {
  if (/^\/v1\/records\/[^/]+$/.test(pathname)) return "/v1/records/:id";
  if (/^\/v1\/subjects\/[^/]+\/delete$/.test(pathname)) return "/v1/subjects/:id/delete";
  return pathname;
}

export async function startZkLeakageService(opts = {}) {
  const svc = createZkLeakageService(opts);
  await new Promise((resolve, reject) => { svc.server.once("error", reject); svc.server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve); });
  const address = svc.server.address();
  return {
    ...svc,
    origin: `http://${opts.host ?? "127.0.0.1"}:${address.port}`,
    close: () => new Promise((resolve) => { svc.server.close(() => { try { svc.store.close(); } catch {} resolve(); }); }),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const portIdx = args.indexOf("--port");
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 8790;
  const hostIdx = args.indexOf("--host");
  const host = hostIdx >= 0 ? String(args[hostIdx + 1]) : "127.0.0.1";
  const storeIdx = args.indexOf("--store");
  const storePath = storeIdx >= 0 ? String(args[storeIdx + 1]) : ":memory:";
  const app = await startZkLeakageService({ port, host, storePath });
  process.stdout.write(`ZK-LEAKAGE-SERVICE: listening on ${app.origin} (zkClaim NONE, proofBackend NOT_BUILT)\n`);
}
