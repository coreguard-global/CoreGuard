/**
 * Local reference API and dashboard for Execution Trust.
 *
 * Node http only. This is a product-shape reference server, not a deployed
 * public service: it binds to 127.0.0.1 by default and performs no network
 * calls of its own.
 */

import http from "node:http";
import { ExecutionTrustError } from "./crypto.mjs";

const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new ExecutionTrustError("BODY_TOO_LARGE", "request body exceeds 1MB"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", reject);
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new ExecutionTrustError("INVALID_JSON", "request body is not valid JSON"));
      }
    });
  });
}

function dashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>CoreGuard Execution Trust Dashboard</title>
  <style>
    :root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 2rem; background: #0b1020; color: #e8ecf8; }
    main { max-width: 880px; margin: 0 auto; }
    h1 { font-size: 1.5rem; letter-spacing: -0.02em; }
    .sub { color: #9aa6c8; margin-top: -0.5rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 1rem; margin: 1.5rem 0; }
    .card { background: #141b33; border: 1px solid #263155; border-radius: 12px; padding: 1rem; }
    .label { color: #9aa6c8; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.08em; }
    .value { font-size: 1.5rem; font-weight: 650; margin-top: 0.35rem; }
    pre { background: #10172c; border: 1px solid #263155; border-radius: 12px; padding: 1rem; overflow: auto; font-size: 0.82rem; }
    .pill { display: inline-block; padding: 0.2rem 0.55rem; border-radius: 999px; background: #143d31; color: #8cf0c8; font-size: 0.78rem; }
    footer { color: #9aa6c8; font-size: 0.82rem; margin-top: 1.5rem; }
  </style>
</head>
<body>
<main>
  <h1>CoreGuard Execution Trust</h1>
  <p class="sub">Independent Execution Trust Infrastructure · local reference dashboard</p>
  <span class="pill">networkCall: NOT_PERFORMED</span>
  <div class="grid">
    <div class="card"><div class="label">Records</div><div class="value" id="count">–</div></div>
    <div class="card"><div class="label">Head</div><div class="value" id="head" style="font-size:0.9rem;word-break:break-all">–</div></div>
    <div class="card"><div class="label">Boundaries</div><div class="value" style="font-size:0.9rem">VERIFIED ≠ SAFE</div></div>
  </div>
  <h2 style="font-size:1.05rem">Ledger summary</h2>
  <pre id="summary">Loading…</pre>
  <footer>Refresh to re-read the local evidence chain. No transaction is broadcast by this page.</footer>
</main>
<script>
  fetch('/v1/status').then(r => r.json()).then(s => {
    document.getElementById('count').textContent = String(s.count ?? 0);
    document.getElementById('head').textContent = String(s.head ?? '');
    document.getElementById('summary').textContent = JSON.stringify(s, null, 2);
  }).catch(err => {
    document.getElementById('summary').textContent = 'Status unavailable: ' + err.message;
  });
</script>
</body>
</html>`;
}

/** Create (but do not start) the local HTTP server. */
export function createTrustServer({ engine } = {}) {
  if (!engine || typeof engine.authorize !== "function") {
    throw new ExecutionTrustError("ENGINE_REQUIRED", "ExecutionTrustEngine instance required");
  }
  return http.createServer(async (req, res) => {
    try {
      if (!req.url) return sendJson(res, 400, { ok: false, code: "URL_REQUIRED" });
      const url = new URL(req.url, "http://127.0.0.1");
      const method = req.method || "GET";

      if (method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard")) {
        const html = dashboardHtml();
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-length": Buffer.byteLength(html),
          "cache-control": "no-store",
        });
        res.end(html);
        return;
      }
      if (method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, { status: "OK", protocol: "CG-ET/1", networkCall: "NOT_PERFORMED" });
      }
      if (method === "GET" && url.pathname === "/v1/status") {
        return sendJson(res, 200, await engine.summary());
      }
      if (method === "GET" && url.pathname === "/v1/bundle") {
        return sendJson(res, 200, await engine.exportBundle());
      }
      if (method === "POST" && url.pathname === "/v1/authorize") {
        const body = await readJsonBody(req);
        const result = await engine.authorize(body);
        return sendJson(res, result.status === "APPENDED" ? 201 : 200, {
          ok: true,
          status: result.status,
          record: result.record,
        });
      }
      if (method === "POST" && url.pathname === "/v1/request") {
        const body = await readJsonBody(req);
        const result = await engine.requestExecution(body);
        return sendJson(res, result.status === "APPENDED" ? 201 : 200, {
          ok: true,
          status: result.status,
          record: result.record,
        });
      }
      if (method === "POST" && url.pathname === "/v1/observe") {
        const body = await readJsonBody(req);
        const result = await engine.observe(body);
        return sendJson(res, result.status === "APPENDED" ? 201 : 200, {
          ok: true,
          status: result.status,
          record: result.record,
        });
      }
      if (method === "POST" && url.pathname === "/v1/unknown") {
        const body = await readJsonBody(req);
        const result = await engine.markUnknown(body);
        return sendJson(res, result.status === "APPENDED" ? 201 : 200, {
          ok: true,
          status: result.status,
          record: result.record,
        });
      }
      if (method === "POST" && url.pathname === "/v1/resolve") {
        const body = await readJsonBody(req);
        const result = await engine.resolveUnknown(body);
        return sendJson(res, 200, { ok: true, ...result });
      }
      if (method === "POST" && url.pathname === "/v1/verify") {
        const body = await readJsonBody(req);
        const bundle = body.bundle ?? body;
        return sendJson(res, 200, engine.verify(bundle));
      }
      return sendJson(res, 404, { ok: false, code: "NOT_FOUND", path: url.pathname });
    } catch (error) {
      const code = error instanceof ExecutionTrustError ? error.code : "INTERNAL_ERROR";
      const status = ["IDEMPOTENCY_CONFLICT", "REPLAY_DUPLICATE"].includes(code) ? 409 : 400;
      return sendJson(res, status, {
        ok: false,
        code,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

/** Start the local reference server on an ephemeral port by default. */
export function startTrustServer({ engine, port = 0, host = "127.0.0.1" } = {}) {
  const server = createTrustServer({ engine });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      resolve({
        server,
        host,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
