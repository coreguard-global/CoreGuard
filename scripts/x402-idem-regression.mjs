#!/usr/bin/env node
/**
 * x402-idem-regression.mjs — the narrow regression run promised in the
 * x402 #4198 thread, pinned to the commit that contains it.
 *
 * It covers the three original cases explicitly and nothing else:
 *
 *   1. intent identity       same purchase id + same intent while unresolved
 *                            is PENDING; a new purchase id over the same
 *                            intent is a separate purchase (the documented
 *                            boundary of CG-X402-IDEM/1).
 *   2. concurrent terminal   two SQLite connections race the SIGNED and
 *      transitions           SETTLED transitions; exactly one write wins and
 *                            the loser gets a named conflict, never a silent
 *                            overwrite.
 *   3. retention expiry      the same purchase id is EXPIRED after
 *                            retainedUntil; a fresh purchase id over the
 *                            same intent reserves independently. Retention
 *                            expiry ends same-id replay, not purchase identity.
 *
 * No network, no keys, no settlement, no safety or conformance claim.
 * VERIFIED != SAFE and PASS != SAFE.
 *
 * Usage:
 *   node scripts/x402-idem-regression.mjs [--json]
 *
 * Exit: 0 all three checks agree, 1 a check disagreed, 2 usage/exec error.
 */
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createMemoryStore,
  createPurchaseGate,
  createSqliteIdemStore,
  intentDigestOf,
} from "../packages/x402/idempotency.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const IDEM_URL = pathToFileURL(join(REPO, "packages", "x402", "idempotency.mjs")).href;
const asJson = process.argv.includes("--json");

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ctx = { token: "ok" };
const authenticate = (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null);
const digest = intentDigestOf({ resource: "/v1/verify", amountCents: 500 });

function git(args, fallback) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return fallback;
  }
}

const commit = git(["rev-parse", "HEAD"], "unknown");
const dirtyOut = git(["status", "--porcelain", "--untracked-files=no"], "");
const dirty = dirtyOut !== "";
const dirtyFiles = dirtyOut ? dirtyOut.split("\n").filter(Boolean) : [];

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

// ---- 1. intent identity ----------------------------------------------------
{
  let now = 1000;
  const store = createMemoryStore();
  const gate = createPurchaseGate({
    store,
    authenticate,
    clock: () => now,
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
  });
  const first = gate.reserve({ ctx, purchaseId: "reg-intent-0001", intentDigest: digest });
  const sameWhileUnresolved = gate.reserve({ ctx, purchaseId: "reg-intent-0001", intentDigest: digest });
  const freshId = gate.reserve({ ctx, purchaseId: "reg-intent-0002", intentDigest: digest });
  const ok =
    first.code === "RESERVED" &&
    sameWhileUnresolved.code === "PENDING" &&
    sameWhileUnresolved.replay === true &&
    freshId.code === "RESERVED" &&
    freshId.purchaseId === "reg-intent-0002" &&
    store.size() === 2;
  record(
    "intent_identity",
    ok,
    ok
      ? "same id + same intent while unresolved => PENDING; new purchase id + same intent => RESERVED (purchase id is the identity; a new id is a separate purchase by design)"
      : `first=${first.code} same=${sameWhileUnresolved.code} newId=${freshId.code} rows=${store.size()}`,
  );
}

// ---- 2. concurrent terminal transitions -----------------------------------
const CHILD_SOURCE = `
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createPurchaseGate, createSqliteIdemStore } from ${JSON.stringify(IDEM_URL)};
const store = createSqliteIdemStore({ dbPath: process.env.DB });
const gate = createPurchaseGate({
  store,
  authenticate: (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null),
  clock: () => 1000,
  maxTimeoutSeconds: 60,
  reservationTtlSeconds: 90,
});
writeFileSync(process.env.READY, "ready");
while (!existsSync(process.env.GO)) await delay(5);
const ctx = { token: "ok" };
let r;
if (process.env.OP === "settle") {
  r = gate.markSettled({
    ctx,
    purchaseId: process.env.PURCHASE,
    intentDigest: process.env.DIGEST,
    receipt: JSON.parse(process.env.PAYLOAD),
  });
} else {
  r = gate.attachArtifact({
    ctx,
    purchaseId: process.env.PURCHASE,
    intentDigest: process.env.DIGEST,
    artifact: JSON.parse(process.env.PAYLOAD),
  });
}
store.close();
console.log(JSON.stringify({
  code: r.code,
  receiptId: r.receipt?.id ?? null,
  storedReceiptId: r.storedReceipt?.id ?? null,
  artifactId: r.artifact?.id ?? null,
}));
`;

async function waitForFile(path, timeoutMs = 10_000) {
  const started = Date.now();
  while (!existsSync(path)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${path}`);
    await sleep(10);
  }
}

function runChild({ dbPath, op, purchaseId, payload, ready, go }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", CHILD_SOURCE], {
      cwd: REPO,
      env: {
        ...process.env,
        DB: dbPath,
        OP: op,
        PURCHASE: purchaseId,
        DIGEST: digest,
        PAYLOAD: JSON.stringify(payload),
        READY: ready,
        GO: go,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      let parsed = null;
      try { parsed = JSON.parse(out.trim()); } catch { /* keep null */ }
      resolve({ code, out: out.trim(), err, parsed });
    });
  });
}

async function raceTwo({ dbPath, op, purchaseId, payloadA, payloadB }) {
  const dir = dirname(dbPath);
  const tag = `${op}-${purchaseId}`;
  const go = join(dir, `go-${tag}`);
  const readyA = join(dir, `ready-A-${tag}`);
  const readyB = join(dir, `ready-B-${tag}`);
  const a = runChild({ dbPath, op, purchaseId, payload: payloadA, ready: readyA, go });
  const b = runChild({ dbPath, op, purchaseId, payload: payloadB, ready: readyB, go });
  await Promise.all([waitForFile(readyA), waitForFile(readyB)]);
  writeFileSync(go, "go");
  return Promise.all([a, b]);
}

{
  const dir = mkdtempSync(join(tmpdir(), "x402-idem-regression-"));
  const db = join(dir, "race.db");
  let ok = false;
  let detail = "";
  try {
    const setupStore = createSqliteIdemStore({ dbPath: db });
    const setupGate = createPurchaseGate({
      store: setupStore,
      authenticate,
      clock: () => 1000,
      maxTimeoutSeconds: 60,
      reservationTtlSeconds: 90,
    });
    const settleFirst = setupGate.reserve({ ctx, purchaseId: "reg-race-settle", intentDigest: digest });
    const settleAttach = setupGate.attachArtifact({
      ctx,
      purchaseId: "reg-race-settle",
      intentDigest: digest,
      artifact: { id: "artifact-race-settle" },
    });
    const attachFirst = setupGate.reserve({ ctx, purchaseId: "reg-race-attach", intentDigest: digest });
    setupStore.close();

    const [sa, sb] = await raceTwo({
      dbPath: db,
      op: "settle",
      purchaseId: "reg-race-settle",
      payloadA: { id: "receipt-A", outcome: "OBSERVED" },
      payloadB: { id: "receipt-B", outcome: "OBSERVED" },
    });
    const settleCodes = [sa.parsed?.code, sb.parsed?.code].sort();
    const settleWinner = [sa.parsed, sb.parsed].find((r) => r?.code === "SETTLED");
    const verifyStore = createSqliteIdemStore({ dbPath: db });
    const finalSettle = verifyStore.get("buyer-A\u0000reg-race-settle");

    const [aa, ab] = await raceTwo({
      dbPath: db,
      op: "attach",
      purchaseId: "reg-race-attach",
      payloadA: { id: "artifact-A" },
      payloadB: { id: "artifact-B" },
    });
    const attachCodes = [aa.parsed?.code, ab.parsed?.code].sort();
    const attachWinner = [aa.parsed, ab.parsed].find((r) => r?.code === "SIGNED");
    const finalAttach = verifyStore.get("buyer-A\u0000reg-race-attach");
    verifyStore.close();

    const settleOk =
      settleFirst.code === "RESERVED" &&
      settleAttach.code === "SIGNED" &&
      sa.code === 0 && sb.code === 0 &&
      JSON.stringify(settleCodes) === JSON.stringify(["RECEIPT_CONFLICT", "SETTLED"]) &&
      settleWinner?.receiptId === finalSettle?.receipt?.id;
    const attachOk =
      attachFirst.code === "RESERVED" &&
      aa.code === 0 && ab.code === 0 &&
      JSON.stringify(attachCodes) === JSON.stringify(["ARTIFACT_ALREADY_ATTACHED", "SIGNED"]) &&
      attachWinner?.artifactId === finalAttach?.artifact?.id;
    ok = settleOk && attachOk;
    detail = ok
      ? "two SQLite connections racing the settled transition => one SETTLED + one RECEIPT_CONFLICT; racing the signed transition => one SIGNED + one ARTIFACT_ALREADY_ATTACHED; the stored row carries the winner"
      : `settle=[${settleCodes.join(", ")}] stored=${finalSettle?.receipt?.id ?? "none"} winner=${settleWinner?.receiptId ?? "none"} · attach=[${attachCodes.join(", ")}] stored=${finalAttach?.artifact?.id ?? "none"} winner=${attachWinner?.artifactId ?? "none"} · child exits ${sa.code}/${sb.code}/${aa.code}/${ab.code}`;
  } catch (e) {
    ok = false;
    detail = `concurrent terminal transition check threw: ${e.message}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  record("concurrent_terminal_transitions", ok, detail);
}

// ---- 3. retention expiry ---------------------------------------------------
{
  let now = 1000;
  const store = createMemoryStore();
  const gate = createPurchaseGate({
    store,
    authenticate,
    clock: () => now,
    maxTimeoutSeconds: 10,
    reservationTtlSeconds: 10,
    artifactRetentionSeconds: 30,
  });
  const first = gate.reserve({ ctx, purchaseId: "reg-retain-0001", intentDigest: digest });
  const attach = gate.attachArtifact({
    ctx,
    purchaseId: "reg-retain-0001",
    intentDigest: digest,
    artifact: { id: "artifact-retain" },
  });
  now = 1015;
  const insideRetention = gate.reserve({ ctx, purchaseId: "reg-retain-0001", intentDigest: digest });
  now = 1031;
  const expired = gate.reserve({ ctx, purchaseId: "reg-retain-0001", intentDigest: digest });
  const fresh = gate.reserve({ ctx, purchaseId: "reg-retain-0002", intentDigest: digest });
  const ok =
    first.code === "RESERVED" &&
    attach.code === "SIGNED" &&
    insideRetention.code === "REPLAY" &&
    expired.code === "EXPIRED" &&
    expired.artifact === null &&
    fresh.code === "RESERVED" &&
    fresh.purchaseId === "reg-retain-0002" &&
    store.size() === 2;
  record(
    "retention_expiry",
    ok,
    ok
      ? "same id inside retention => REPLAY; after retainedUntil => EXPIRED; fresh purchase id over the same intent => RESERVED (retention expiry ends same-id replay, not purchase identity)"
      : `first=${first.code} attach=${attach.code} inside=${insideRetention.code} expired=${expired.code} fresh=${fresh.code} rows=${store.size()}`,
  );
}

const failed = checks.filter((c) => !c.ok);
const report = {
  packet: "x402-idem-regression-v0.1",
  commit,
  dirty,
  dirtyFiles,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const reportDigest = sha256(encoded);

if (asJson) {
  process.stdout.write(encoded);
} else {
  console.log(`X402-IDEM-REGRESSION ${report.passed}/${checks.length} — commit ${commit}${dirty ? " (dirty working tree)" : ""}`);
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(32)} ${c.detail}`);
  console.log(`report sha256 ${reportDigest}`);
  console.log("VERIFIED != SAFE · PASS != SAFE — the three cases above, nothing more.");
}
if (failed.length) process.exitCode = 1;
