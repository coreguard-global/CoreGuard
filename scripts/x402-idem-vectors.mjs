#!/usr/bin/env node
/**
 * x402-idem-vectors.mjs — run the two reservation vectors promised in the
 * x402 #4198 thread through both harnesses, check byte parity, check the
 * normative paragraph, and exercise the persistent store.
 *
 * Checks, exit 1 on the first family of disagreements:
 *
 *   vectors_digest     the normalized vectors bytes still digest to the pin
 *   vectors_run        Node and Python harnesses both accept the pinned expectations
 *   byte_parity        the two harnesses print byte-identical output
 *   a10a_replay        same key + same terms returns the stored receipt, one settlement
 *   a10b_conflict      same key + different terms is a named conflict, no replay
 *   persistent_store   createSqliteIdemStore survives restart and two connections
 *   http_mapping       codes map to 200/409/503 settlement_unknown and never 402
 *   malformed_identifier  malformed is its own named answer, separate from absent
 *   normative_text     the spec states the five answers and names the vectors
 *
 * Usage:
 *   node scripts/x402-idem-vectors.mjs [--vectors <path>] [--spec <path>] [--json]
 *
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/exec error.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  HTTP_STATUS_MAP,
  classifyIdempotencyKey,
  createPurchaseGate,
  createSqliteIdemStore,
  httpStatusFor,
  intentDigestOf,
} from "../packages/x402/idempotency.mjs";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_VECTORS = join(REPO, "spec", "x402-idempotency-reservation-v0.1.json");
const DEFAULT_SPEC = join(REPO, "spec", "x402-idempotency-reservation-v0.1.md");
const NODE_RUNNER = join(HERE, "x402-matrix-run.mjs");
const PYTHON_HARNESS = join(REPO, "implementations", "python", "x402_idempotency.py");

/** sha256 of the normalized vectors bytes; a vector edit must move this on purpose. */
const VECTORS_DIGEST = "a3e0062c1fb2c68089ea4d0dcf43bcf491ba8a8cac1855a8431d46e730520d08";

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

const args = process.argv.slice(2);
const vi = args.indexOf("--vectors");
const si = args.indexOf("--spec");
const asJson = args.includes("--json");
const vectorsPath = vi >= 0 ? resolve(process.cwd(), args[vi + 1] ?? "") : DEFAULT_VECTORS;
const specPath = si >= 0 ? resolve(process.cwd(), args[si + 1] ?? "") : DEFAULT_SPEC;
if ((vi >= 0 && !args[vi + 1]) || (si >= 0 && !args[si + 1])) {
  console.error("x402-idem-vectors: --vectors and --spec each need a path");
  process.exit(2);
}

let vectors;
let spec;
try {
  vectors = JSON.parse(readFileSync(vectorsPath, "utf8"));
  spec = readFileSync(specPath, "utf8");
} catch (e) {
  console.error(`x402-idem-vectors: cannot read input: ${e.message}`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

// ---- vectors_digest --------------------------------------------------------
{
  const normalized = JSON.stringify(vectors, null, 2) + "\n";
  const digest = sha256(normalized);
  const pinned = digest === VECTORS_DIGEST;
  record(
    "vectors_digest",
    pinned,
    `${Buffer.byteLength(normalized)} bytes · sha256 ${digest.slice(0, 16)}${pinned ? "" : ` (pinned ${VECTORS_DIGEST.slice(0, 16)})`}`,
  );
}

// ---- vectors_run + byte_parity ---------------------------------------------
let nodeOut = null;
let pyOut = null;
{
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  env.PYTHONIOENCODING = env.PYTHONIOENCODING || "utf-8";
  const a = spawnSync(process.execPath, [NODE_RUNNER, vectorsPath, "--check"], { cwd: REPO, encoding: "utf8", env });
  const b = spawnSync(PYTHON3, [PYTHON_HARNESS, "--matrix", vectorsPath, "--check"], { cwd: REPO, encoding: "utf8", env });
  const ok = a.status === 0 && b.status === 0;
  record(
    "vectors_run",
    ok,
    ok
      ? "Node and Python harnesses both accept the pinned expectations"
      : `node exit ${a.status}${a.stderr ? ` (${a.stderr.trim().split("\n")[0]})` : ""} · python exit ${b.status}${b.stderr ? ` (${b.stderr.trim().split("\n")[0]})` : ""}`,
  );
  if (ok) {
    nodeOut = a.stdout;
    pyOut = b.stdout;
  }
  // Normalize CRLF for Windows Python stdout; byte-identical on Linux unchanged.
  const normNL = (s) => (typeof s === "string" ? s.replace(/\r\n/g, "\n") : s);
  const nodeOutN = normNL(nodeOut);
  const pyOutN = normNL(pyOut);
  const parity = ok && nodeOutN === pyOutN;
  record(
    "byte_parity",
    parity,
    parity ? `both harnesses printed ${Buffer.byteLength(nodeOut)} identical bytes` : "harness outputs differ or did not run",
  );
}

// ---- a10a_replay + a10b_conflict -------------------------------------------
{
  let parsed = null;
  try { parsed = nodeOut ? JSON.parse(nodeOut) : null; } catch { parsed = null; }
  const a10a = parsed?.cases?.find((c) => c.name === "A10a-same-key-same-terms");
  const a10b = parsed?.cases?.find((c) => c.name === "A10b-same-key-different-terms");
  const a10aCodes = a10a ? a10a.results.map((r) => r.code) : [];
  const a10aLast = a10a?.results?.at(-1);
  const a10aOk =
    JSON.stringify(a10aCodes) === JSON.stringify(["CONSTRUCTED", "RESERVED", "SIGNED", "SETTLED", "RECEIPT_REPLAY"]) &&
    a10aLast?.replay === true &&
    a10aLast?.receipt === "receipt-a10a" &&
    a10aLast?.artifact === "artifact-a10a" &&
    a10aCodes.filter((c) => c === "RESERVED").length === 1;
  record(
    "a10a_replay",
    a10aOk,
    a10aOk
      ? "same key + same terms: one reservation, one settlement, duplicate gets the stored receipt"
      : `A10a codes [${a10aCodes.join(", ")}] last ${JSON.stringify(a10aLast ?? null)}`,
  );

  const a10bCodes = a10b ? a10b.results.map((r) => r.code) : [];
  const a10bLast = a10b?.results?.at(-1);
  const a10bOk =
    JSON.stringify(a10bCodes) === JSON.stringify(["CONSTRUCTED", "RESERVED", "SIGNED", "INTENT_MISMATCH"]) &&
    a10bLast?.artifact === null &&
    a10bLast?.replay === false &&
    typeof a10bLast?.storedIntentDigest === "string" &&
    typeof a10bLast?.incomingIntentDigest === "string" &&
    a10bLast.storedIntentDigest !== a10bLast.incomingIntentDigest &&
    !a10bCodes.includes("REPLAY") &&
    !a10bCodes.includes("RECEIPT_REPLAY");
  record(
    "a10b_conflict",
    a10bOk,
    a10bOk
      ? "same key + different terms: named conflict with both digests, no replay, no second artifact"
      : `A10b codes [${a10bCodes.join(", ")}] last ${JSON.stringify(a10bLast ?? null)}`,
  );
}

// ---- persistent_store ------------------------------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), "x402-idem-vectors-"));
  const db = join(dir, "idem.db");
  try {
    const ctx = { token: "ok" };
    const authenticate = (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null);
    const digest = intentDigestOf({ resource: "/v1/verify", amountCents: 500 });

    const s1 = createSqliteIdemStore({ dbPath: db });
    const g1 = createPurchaseGate({ store: s1, authenticate, clock: () => 1000, maxTimeoutSeconds: 60, reservationTtlSeconds: 90 });
    const r1 = g1.reserve({ ctx, purchaseId: "persist-0001", intentDigest: digest });
    const a1 = g1.attachArtifact({ ctx, purchaseId: "persist-0001", intentDigest: digest, artifact: { id: "artifact-p1" } });
    const m1 = g1.markSettled({ ctx, purchaseId: "persist-0001", intentDigest: digest, receipt: { id: "receipt-p1", outcome: "OBSERVED" } });
    s1.close();

    const s2 = createSqliteIdemStore({ dbPath: db });
    const g2 = createPurchaseGate({ store: s2, authenticate, clock: () => 1010, maxTimeoutSeconds: 60, reservationTtlSeconds: 90 });
    const replay = g2.reserve({ ctx, purchaseId: "persist-0001", intentDigest: digest });
    const restartOk =
      r1.code === "RESERVED" && a1.code === "SIGNED" && m1.code === "SETTLED" &&
      replay.code === "RECEIPT_REPLAY" && replay.receipt?.id === "receipt-p1" && replay.artifact?.id === "artifact-p1";

    // Two connections to the same file: one reservation wins, the other sees PENDING.
    const sA = createSqliteIdemStore({ dbPath: db });
    const sB = createSqliteIdemStore({ dbPath: db });
    const gA = createPurchaseGate({ store: sA, authenticate, clock: () => 1000, maxTimeoutSeconds: 60, reservationTtlSeconds: 90 });
    const gB = createPurchaseGate({ store: sB, authenticate, clock: () => 1000, maxTimeoutSeconds: 60, reservationTtlSeconds: 90 });
    const first = gA.reserve({ ctx, purchaseId: "persist-0002", intentDigest: digest });
    const second = gB.reserve({ ctx, purchaseId: "persist-0002", intentDigest: digest });
    const twoConnOk = first.code === "RESERVED" && second.code === "PENDING" && sA.size() === 2;
    sA.close();
    sB.close();
    s2.close();

    record(
      "persistent_store",
      restartOk && twoConnOk,
      restartOk && twoConnOk
        ? "SQLite store: settled receipt replays after restart; two connections yield one RESERVED and one PENDING"
        : `restart ${restartOk ? "ok" : `got ${replay.code}`} · two-connection ${twoConnOk ? "ok" : `got ${first.code}/${second.code}`}`,
    );
  } catch (e) {
    record("persistent_store", false, `SQLite store check threw: ${e.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- http_mapping ----------------------------------------------------------
{
  const cases = [
    ["REPLAY", 200, "replay"],
    ["RECEIPT_REPLAY", 200, "replay"],
    ["INTENT_MISMATCH", 409, "intent_mismatch"],
    ["RECEIPT_CONFLICT", 409, "receipt_conflict"],
    ["PENDING", 503, "settlement_pending"],
    ["UNKNOWN_RECONCILE_REQUIRED", 503, "settlement_unknown"],
    ["MALFORMED_IDENTIFIER", 400, "malformed_identifier"],
  ];
  const failed = [];
  for (const [code, status, bodyCode] of cases) {
    const r = httpStatusFor(code);
    if (r.status !== status || r.code !== bodyCode) failed.push(`${code} -> ${r.status} ${r.code}`);
  }
  const never402 = Object.values(HTTP_STATUS_MAP).every((r) => r.status !== 402);
  let unknownThrows = false;
  try { httpStatusFor("NOT_A_CODE"); } catch { unknownThrows = true; }
  const ok = failed.length === 0 && never402 && unknownThrows;
  record(
    "http_mapping",
    ok,
    ok
      ? `${cases.length} codes map to 200/409/503 settlement_unknown and no mapped code returns 402`
      : `${failed.join(", ")}${never402 ? "" : " · a code maps to 402"}${unknownThrows ? "" : " · unknown code did not throw"}`,
  );
}

// ---- malformed_identifier --------------------------------------------------
{
  const absent = classifyIdempotencyKey(undefined);
  const short = classifyIdempotencyKey("short");
  const valid = classifyIdempotencyKey("a".repeat(16));
  const badChars = classifyIdempotencyKey("not a valid key at all!!");
  const ok =
    absent.code === "absent" && absent.present === false &&
    short.code === "malformed_identifier" && short.present === true &&
    valid.code === "ok" && valid.key === "a".repeat(16) &&
    badChars.code === "malformed_identifier" &&
    httpStatusFor("MALFORMED_IDENTIFIER").status === 400;
  record(
    "malformed_identifier",
    ok,
    ok
      ? "absent is not malformed; malformed_identifier is its own named answer (400)"
      : `absent=${absent.code} short=${short.code} valid=${valid.code} badChars=${badChars.code}`,
  );
}

// ---- normative_text --------------------------------------------------------
{
  const required = [
    "X-Idempotency-Key",
    "per-purchase UUID",
    "409",
    "503",
    "settlement_unknown",
    "malformed_identifier",
    "RECEIPT_CONFLICT",
    "compareAndSet",
    "x402-idem-regression.mjs",
    "httpStatusFor",
    "createSqliteIdemStore",
    "A10a-same-key-same-terms",
    "A10b-same-key-different-terms",
  ];
  const missing = required.filter((term) => !spec.includes(term));
  record(
    "normative_text",
    missing.length === 0,
    missing.length === 0
      ? `spec states all ${required.length} required terms`
      : `spec is missing: ${missing.join(", ")}`,
  );
}

// ---- report ----------------------------------------------------------------
const failed = checks.filter((c) => !c.ok);
const report = {
  packet: vectors.packetId ?? "x402-idempotency-reservation-v0.1",
  vectorsPath: vectorsPath.startsWith(REPO) ? vectorsPath.slice(REPO.length + 1).replace(/\\/g, "/") : vectorsPath,
  specPath: specPath.startsWith(REPO) ? specPath.slice(REPO.length + 1).replace(/\\/g, "/") : specPath,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const digest = sha256(encoded);

if (asJson) {
  process.stdout.write(encoded);
} else {
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(18)} ${c.detail}`);
  console.log(`\n${report.passed}/${checks.length} checks agreed · report sha256 ${digest}`);
  console.log(
    failed.length
      ? "IDEM-VECTORS: DRIFT — the vectors, the harnesses, the spec or the persistent store no longer agree."
      : "IDEM-VECTORS OK — A10a/A10b, byte parity, the normative text and the persistent store agree. Agreement is not a safety or conformance claim.",
  );
}
if (failed.length) {
  console.error(JSON.stringify(failed, null, 2));
  process.exitCode = 1;
}
