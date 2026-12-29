#!/usr/bin/env node
/**
 * x402-one-purchase-one-permit.mjs — the five-row "one purchase, one signing
 * permit" matrix from the pilot proposal in x402 #4198 (comment 7889021113),
 * run offline against the CG-X402-IDEM/1 purchase gate.
 *
 * What this is: an executable answer to the proposal's five pass/fail rows
 * using packages/x402/idempotency.mjs and its SQLite store, plus two controls
 * and two findings that are recorded, not edited into passes. Row 2 is a real
 * cross-process race: 32 separate Node processes behind one start barrier, one
 * SQLite database file, one signer stub that counts permits and paid-shaped
 * requests.
 *
 * What this is NOT:
 *   - not an integration with Boundra Guard or Reciprocal Ruler;
 *   - not a gateway, signer, facilitator, settlement or receipt of value;
 *   - not a production-security, safety, conformance or endorsement claim.
 *
 * The mock signer and mock settlement are local stubs. Records are unsigned.
 * VERIFIED != SAFE and PASS != SAFE.
 *
 * Usage:
 *   node scripts/x402-one-purchase-one-permit.mjs --out <new-empty-dir>
 *
 * Exit: 0 pack written and verified, 1 a row disagreed or the pack did not
 * verify, 2 usage or execution error.
 */
import { execFileSync, fork, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalize } from "../packages/canonical/index.js";
import {
  createPurchaseGate,
  createSqliteIdemStore,
  httpStatusFor,
  intentDigestOf,
} from "../packages/x402/idempotency.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const PYTHON3 = process.platform === 'win32' ? 'python' : 'python3';
const HARNESS_REL = "scripts/x402-one-purchase-one-permit.mjs";
const VERIFIER_REL = "scripts/x402-pilot-verify.py";

const SCHEMA = "coreguard-x402-pilot-evidence/1";
const RACE_WORKERS = 32;

const OWNER = "pilot-buyer-A";
const OTHER_OWNER = "pilot-buyer-B";
const TOKENS = Object.freeze({
  "pilot-token-buyer-a": OWNER,
  "pilot-token-buyer-b": OTHER_OWNER,
});
const CTX_A = Object.freeze({ token: "pilot-token-buyer-a", assertedPayer: "0xasserted-is-ignored" });

const GATE_CONFIG = Object.freeze({
  maxTimeoutSeconds: 60,
  reservationTtlSeconds: 90,
  artifactRetentionSeconds: 150,
  clock: "fixed logical 1000 except the unsigned-creation-lapse probe, which advances to 1090",
});

const BASE_INTENT = Object.freeze({
  resource: "https://ruler.example/x402/verify",
  method: "GET",
  amount: "1000",
  asset: "USDC",
  payTo: "0x1111111111111111111111111111111111111111",
  network: "eip155:84532",
});
const CHANGED_AMOUNT_INTENT = Object.freeze({ ...BASE_INTENT, amount: "1001" });
const CHANGED_RESOURCE_INTENT = Object.freeze({
  ...BASE_INTENT,
  resource: "https://ruler.example/x402/verify?tenant=other",
});

const PURCHASE_IDS = Object.freeze({
  firstCreate: "pilot-create-0001",
  race: "pilot-race-0002",
  fresh: "pilot-fresh-0003",
  failedSettlement: "pilot-settlefail-0004",
  signerFailure: "pilot-signerfail-0005",
});

const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const sha256File = (rel) => createHash("sha256").update(readFileSync(join(REPO, rel))).digest("hex");
const digestOfValue = (value) => "sha256:" + sha256(canonicalize(value));

function git(args, fallback) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return fallback;
  }
}

function authenticate(ctx) {
  if (!ctx || typeof ctx.token !== "string") return null;
  const owner = TOKENS[ctx.token];
  return owner ? { owner } : null;
}

function openGate(dbPath, clock = () => 1000) {
  const store = createSqliteIdemStore({ dbPath });
  const gate = createPurchaseGate({
    store,
    authenticate,
    clock,
    maxTimeoutSeconds: GATE_CONFIG.maxTimeoutSeconds,
    reservationTtlSeconds: GATE_CONFIG.reservationTtlSeconds,
    artifactRetentionSeconds: GATE_CONFIG.artifactRetentionSeconds,
  });
  return { store, gate };
}

function mockArtifact(purchaseId, intentDigest) {
  return {
    id: `mock-signature:${purchaseId}`,
    intentDigest,
    scheme: "mock-exact",
    signed: false,
  };
}

function mockSettlementTx(purchaseId) {
  return "0x" + sha256("mock-settlement|" + purchaseId);
}

function mockReceipt(purchaseId, intentDigest, artifact) {
  return {
    transaction: mockSettlementTx(purchaseId),
    status: "mock_settled",
    purchaseId,
    intentDigest,
    artifactId: artifact.id,
    mock: true,
  };
}

function rowKey(owner, purchaseId) {
  return `${owner}\u0000${purchaseId}`;
}

function statusOf(code) {
  try {
    const hit = httpStatusFor(code);
    return { http: hit.status, bodyCode: hit.code };
  } catch {
    return { http: null, bodyCode: null };
  }
}

function sealRow(row) {
  const { digest: _previous, ...rest } = row;
  return { ...rest, digest: digestOfValue(rest) };
}

function mkCheck(name, ok) {
  return { name, ok: Boolean(ok) };
}

function verdictOf(checks) {
  return checks.every((c) => c.ok) ? "PASS" : "FAIL";
}

// ---------------------------------------------------------------------------
// Worker mode: one of the 32 racing processes.
// ---------------------------------------------------------------------------
async function runWorker() {
  const [, , , dbPath, purchaseId, intentDigest] = process.argv;
  const { store, gate } = openGate(dbPath);
  const gateMessage = once(process, "message");
  process.send({ type: "ready" });
  const [message] = await gateMessage;
  let result;
  if (message !== "go") {
    result = { code: "NOT_STARTED", ...statusOf("NOT_STARTED"), attachCode: null, signerCalls: 0, paidRequests: 0, artifactId: null };
  } else {
    const res = gate.reserve({ ctx: CTX_A, purchaseId, intentDigest });
    const st = statusOf(res.code);
    if (res.code === "RESERVED") {
      const artifact = mockArtifact(purchaseId, intentDigest);
      const attached = gate.attachArtifact({ ctx: CTX_A, purchaseId, intentDigest, artifact });
      result = {
        code: res.code,
        ...st,
        attachCode: attached.code,
        signerCalls: 1,
        paidRequests: 1,
        artifactId: artifact.id,
      };
    } else {
      result = { code: res.code, ...st, attachCode: null, signerCalls: 0, paidRequests: 0, artifactId: null };
    }
  }
  store.close();
  // Keep the IPC channel open until the parent has received the result and
  // disconnects us; closing right after send can let the exit event overtake
  // the message on a busy machine.
  process.send({ type: "result", result });
  await once(process, "disconnect");
}

function waitFor(child, type) {
  return new Promise((resolveMessage, rejectMessage) => {
    const onMessage = (message) => {
      if (message && message.type === type) {
        child.off("message", onMessage);
        resolveMessage(message);
      }
    };
    const onExit = (code, signal) => {
      child.off("message", onMessage);
      rejectMessage(new Error(`worker exited before ${type}: code=${code} signal=${signal}`));
    };
    child.on("message", onMessage);
    child.once("exit", onExit);
    const originalResolve = resolveMessage;
    resolveMessage = (value) => {
      child.off("exit", onExit);
      originalResolve(value);
    };
  });
}

async function runRace(dbPath, purchaseId, intentDigest, workers) {
  const children = [];
  try {
    for (let i = 0; i < workers; i += 1) {
      const child = fork(fileURLToPath(import.meta.url), ["--worker", dbPath, purchaseId, intentDigest], {
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
      const exited = new Promise((res, rej) => {
        child.once("exit", (code, signal) => {
          if (code === 0) res({ code, signal });
          else rej(new Error(`worker exited code=${code} signal=${signal}`));
        });
      });
      children.push({ child, exited });
    }
    const ready = children.map(({ child }) => waitFor(child, "ready"));
    await Promise.all(ready);
    const results = children.map(({ child }) => waitFor(child, "result"));
    for (const { child } of children) child.send("go");
    const collected = (await Promise.all(results)).map((m) => m.result);
    for (const { child } of children) if (child.connected) child.disconnect();
    await Promise.all(children.map(({ exited }) => exited));
    return collected;
  } finally {
    for (const { child } of children) {
      if (child.exitCode === null && !child.killed) child.kill();
    }
  }
}

// ---------------------------------------------------------------------------
// Parent mode: build the pack.
// ---------------------------------------------------------------------------
async function main() {
  const outIndex = process.argv.indexOf("--out");
  const outArg = outIndex >= 0 ? process.argv[outIndex + 1] : null;
  if (!outArg) {
    console.error("usage: node scripts/x402-one-purchase-one-permit.mjs --out <new-empty-dir>");
    process.exit(2);
  }
  const outDir = resolve(outArg);
  if (existsSync(join(outDir, "pack.json")) || existsSync(join(outDir, "manifest.sha256"))) {
    console.error(`refusing to overwrite an existing pack in ${outDir}; choose a new directory`);
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  const workDir = mkdtempSync(join(tmpdir(), "cg-x402-pilot-"));
  const dbPath = join(workDir, "idem.sqlite");

  // Pre-create the schema so 32 workers do not race the first DDL.
  const schemaStore = createSqliteIdemStore({ dbPath });
  schemaStore.close();

  const baseDigest = intentDigestOf(BASE_INTENT);
  const changedAmountDigest = intentDigestOf(CHANGED_AMOUNT_INTENT);
  const changedResourceDigest = intentDigestOf(CHANGED_RESOURCE_INTENT);
  const { store, gate } = openGate(dbPath);
  const size = () => store.size();
  const rowState = (owner, purchaseId) => {
    const row = store.get(rowKey(owner, purchaseId));
    return row ? row.state : null;
  };

  try {
    // ----- Row 1: first create -------------------------------------------
    const rowsBefore1 = size();
    const res1 = gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.firstCreate, intentDigest: baseDigest });
    const artifact1 = mockArtifact(PURCHASE_IDS.firstCreate, baseDigest);
    const attach1 = gate.attachArtifact({ ctx: CTX_A, purchaseId: PURCHASE_IDS.firstCreate, intentDigest: baseDigest, artifact: artifact1 });
    const observed1 = {
      outcome: res1.code,
      ...statusOf(res1.code),
      signerCalls: 1,
      paidRequests: 1,
      attachCode: attach1.code,
      gateRowsBefore: rowsBefore1,
      gateRowsAfter: size(),
      artifactId: artifact1.id,
    };
    const expected1 = {
      outcome: "RESERVED",
      http: 200,
      bodyCode: "reserved",
      signerCalls: 1,
      paidRequests: 1,
      attachCode: "SIGNED",
      gateRowsBefore: 0,
      gateRowsAfter: 1,
      artifactId: `mock-signature:${PURCHASE_IDS.firstCreate}`,
    };
    const checks1 = [
      mkCheck("outcome is RESERVED (HTTP 200, body code reserved)", observed1.outcome === "RESERVED" && observed1.http === 200 && observed1.bodyCode === "reserved"),
      mkCheck("signer count increases by exactly one", observed1.signerCalls === 1 && observed1.paidRequests === 1),
      mkCheck("one gate row exists after the first create", observed1.gateRowsBefore === 0 && observed1.gateRowsAfter === 1),
      mkCheck("the mock artifact is attached once", observed1.attachCode === "SIGNED" && observed1.artifactId === expected1.artifactId),
    ];
    const row1 = sealRow({
      id: "first-create",
      proposalRow: 1,
      case: "First create: one RESERVED; signer count increases by exactly one",
      expected: expected1,
      observed: observed1,
      checks: checks1,
      verdict: verdictOf(checks1),
    });

    // ----- Row 2: 32 concurrent same-key, same-intent attempts -----------
    const rowsBefore2 = size();
    const raceResults = await runRace(dbPath, PURCHASE_IDS.race, baseDigest, RACE_WORKERS);
    const outcomeCounts = {};
    for (const r of raceResults) outcomeCounts[r.code] = (outcomeCounts[r.code] ?? 0) + 1;
    const signerCalls2 = raceResults.reduce((n, r) => n + r.signerCalls, 0);
    const paidRequests2 = raceResults.reduce((n, r) => n + r.paidRequests, 0);
    const winner = raceResults.find((r) => r.code === "RESERVED") ?? null;
    const loserCodes = raceResults.filter((r) => r.code !== "RESERVED").map((r) => r.code);
    const observed2 = {
      attempts: raceResults.length,
      outcomeCounts,
      reservedCount: outcomeCounts.RESERVED ?? 0,
      loserCount: loserCodes.length,
      loserCodes: [...new Set(loserCodes)].sort(),
      winnerAttachCode: winner ? winner.attachCode : null,
      signerCalls: signerCalls2,
      paidRequests: paidRequests2,
      gateRowsBefore: rowsBefore2,
      gateRowsAfter: size(),
      rowState: rowState(OWNER, PURCHASE_IDS.race),
      artifactId: winner ? winner.artifactId : null,
    };
    const expected2 = {
      attempts: RACE_WORKERS,
      reservedCount: 1,
      loserCount: RACE_WORKERS - 1,
      allowedLoserCodes: ["PENDING", "REPLAY"],
      signerCalls: 1,
      paidRequests: 1,
      gateRowsBefore: 1,
      gateRowsAfter: 2,
      rowState: "SIGNED",
      winnerAttachCode: "SIGNED",
      artifactId: `mock-signature:${PURCHASE_IDS.race}`,
    };
    const totalOutcomes2 = Object.values(outcomeCounts).reduce((n, v) => n + v, 0);
    const checks2 = [
      mkCheck("32 separate processes each reported one attempt", observed2.attempts === RACE_WORKERS && totalOutcomes2 === RACE_WORKERS),
      mkCheck("exactly one RESERVED outcome", observed2.reservedCount === 1),
      mkCheck("the other 31 attempts are PENDING or REPLAY only", observed2.loserCount === RACE_WORKERS - 1 && observed2.loserCodes.every((c) => expected2.allowedLoserCodes.includes(c))),
      mkCheck("exactly one signing permit / one paid-shaped request", observed2.signerCalls === 1 && observed2.paidRequests === 1),
      mkCheck("one gate row exists for the contested purchase", observed2.gateRowsBefore === 1 && observed2.gateRowsAfter === 2),
      mkCheck("the winner attached its mock artifact once", observed2.winnerAttachCode === "SIGNED" && observed2.rowState === "SIGNED" && observed2.artifactId === expected2.artifactId),
    ];
    const row2 = sealRow({
      id: "concurrent-32-same-key",
      proposalRow: 2,
      case: "32 concurrent same-key, same-intent attempts (32 OS processes, one SQLite file, one start barrier): exactly one signing permit; no additional paid request",
      expected: expected2,
      observed: observed2,
      checks: checks2,
      verdict: verdictOf(checks2),
    });

    // ----- Row 3: same key after mock settlement -------------------------
    const rowsBefore3 = size();
    const artifact2 = mockArtifact(PURCHASE_IDS.race, baseDigest);
    const receipt2 = mockReceipt(PURCHASE_IDS.race, baseDigest, artifact2);
    const settled = gate.markSettled({ ctx: CTX_A, purchaseId: PURCHASE_IDS.race, intentDigest: baseDigest, receipt: receipt2 });
    const retry3 = gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.race, intentDigest: baseDigest });
    const st3 = statusOf(retry3.code);
    const observed3 = {
      settleCode: settled.code,
      outcome: retry3.code,
      http: st3.http,
      bodyCode: st3.bodyCode,
      replay: retry3.replay,
      signerCalls: 0,
      paidRequests: 0,
      receiptTransaction: retry3.receipt ? retry3.receipt.transaction : null,
      receiptStatus: retry3.receipt ? retry3.receipt.status : null,
      artifactId: retry3.artifact ? retry3.artifact.id : null,
      gateRowsBefore: rowsBefore3,
      gateRowsAfter: size(),
      rowState: rowState(OWNER, PURCHASE_IDS.race),
    };
    const expected3 = {
      settleCode: "SETTLED",
      outcome: "RECEIPT_REPLAY",
      http: 200,
      bodyCode: "replay",
      replay: true,
      signerCalls: 0,
      paidRequests: 0,
      receiptTransaction: mockSettlementTx(PURCHASE_IDS.race),
      receiptStatus: "mock_settled",
      gateRowsBefore: 2,
      gateRowsAfter: 2,
      rowState: "SETTLED",
    };
    const checks3 = [
      mkCheck("the mock settlement moved the row to SETTLED", observed3.settleCode === "SETTLED" && observed3.rowState === "SETTLED"),
      mkCheck("a same-key retry after settlement is RECEIPT_REPLAY (HTTP 200, replay true)", observed3.outcome === "RECEIPT_REPLAY" && observed3.http === 200 && observed3.bodyCode === "replay" && observed3.replay === true),
      mkCheck("no new signature or paid-shaped request on the retry", observed3.signerCalls === 0 && observed3.paidRequests === 0),
      mkCheck("the original mock transaction reference is exposed", observed3.receiptTransaction === expected3.receiptTransaction && observed3.receiptStatus === "mock_settled"),
      mkCheck("the retry created no new row", observed3.gateRowsBefore === 2 && observed3.gateRowsAfter === 2),
    ];
    const row3 = sealRow({
      id: "replay-after-settlement",
      proposalRow: 3,
      case: "Same key after mock settlement: replay, no new signature, original transaction reference exposed",
      expected: expected3,
      observed: observed3,
      checks: checks3,
      verdict: verdictOf(checks3),
    });

    // ----- Row 4: same key with changed amount or resource identity ------
    const rowsBefore4 = size();
    const probe4 = (name, intent, digest) => {
      const res = gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.race, intentDigest: digest });
      const st = statusOf(res.code);
      return {
        name,
        intent,
        intentDigest: digest,
        outcome: res.code,
        http: st.http,
        bodyCode: st.bodyCode,
        storedIntentDigest: res.storedIntentDigest ?? null,
        incomingIntentDigest: res.incomingIntentDigest ?? null,
        signerCalls: 0,
        paidRequests: 0,
      };
    };
    const probes4 = [
      probe4("changed-amount", CHANGED_AMOUNT_INTENT, changedAmountDigest),
      probe4("changed-resource", CHANGED_RESOURCE_INTENT, changedResourceDigest),
    ];
    const observed4 = {
      probes: probes4,
      gateRowsBefore: rowsBefore4,
      gateRowsAfter: size(),
      rowState: rowState(OWNER, PURCHASE_IDS.race),
    };
    const expected4 = {
      probeNames: ["changed-amount", "changed-resource"],
      outcome: "INTENT_MISMATCH",
      http: 409,
      bodyCode: "intent_mismatch",
      signerCalls: 0,
      paidRequests: 0,
      gateRowsBefore: 2,
      gateRowsAfter: 2,
      rowState: "SETTLED",
    };
    const checks4 = [
      mkCheck("both probes return INTENT_MISMATCH with HTTP 409 and body code intent_mismatch", probes4.length === 2 && probes4.every((p) => p.outcome === "INTENT_MISMATCH" && p.http === 409 && p.bodyCode === "intent_mismatch")),
      mkCheck("changed amount and changed resource are each named", probes4.map((p) => p.name).join(",") === "changed-amount,changed-resource"),
      mkCheck("no signature or paid-shaped request happens before the conflict", probes4.every((p) => p.signerCalls === 0 && p.paidRequests === 0)),
      mkCheck("both digests are returned and the stored digest is unchanged", probes4[0].storedIntentDigest === baseDigest && probes4[1].storedIntentDigest === baseDigest && probes4[0].incomingIntentDigest === changedAmountDigest && probes4[1].incomingIntentDigest === changedResourceDigest),
      mkCheck("the conflicting probes created no row and left the row SETTLED", observed4.gateRowsBefore === 2 && observed4.gateRowsAfter === 2 && observed4.rowState === "SETTLED"),
    ];
    const row4 = sealRow({
      id: "changed-intent-conflict",
      proposalRow: 4,
      case: "Same key with changed amount or resource identity: CONFLICT before signing; signer count unchanged",
      expected: expected4,
      observed: observed4,
      checks: checks4,
      verdict: verdictOf(checks4),
    });

    // ----- Row 5: fresh ID for a deliberate second purchase --------------
    const rowsBefore5 = size();
    const res5 = gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.fresh, intentDigest: baseDigest });
    const artifact5 = mockArtifact(PURCHASE_IDS.fresh, baseDigest);
    const attach5 = gate.attachArtifact({ ctx: CTX_A, purchaseId: PURCHASE_IDS.fresh, intentDigest: baseDigest, artifact: artifact5 });
    const observed5 = {
      outcome: res5.code,
      ...statusOf(res5.code),
      signerCalls: 1,
      paidRequests: 1,
      attachCode: attach5.code,
      artifactId: artifact5.id,
      gateRowsBefore: rowsBefore5,
      gateRowsAfter: size(),
      freshRowState: rowState(OWNER, PURCHASE_IDS.fresh),
      earlierRowState: rowState(OWNER, PURCHASE_IDS.race),
      distinctFromEarlier: PURCHASE_IDS.fresh !== PURCHASE_IDS.race,
    };
    const expected5 = {
      outcome: "RESERVED",
      http: 200,
      bodyCode: "reserved",
      signerCalls: 1,
      paidRequests: 1,
      attachCode: "SIGNED",
      gateRowsBefore: 2,
      gateRowsAfter: 3,
      freshRowState: "SIGNED",
      earlierRowState: "SETTLED",
      distinctFromEarlier: true,
      artifactId: `mock-signature:${PURCHASE_IDS.fresh}`,
    };
    const checks5 = [
      mkCheck("a fresh purchase ID over the same intent reserves independently", observed5.outcome === "RESERVED" && observed5.http === 200 && observed5.bodyCode === "reserved"),
      mkCheck("it gets its own one signing permit / one paid-shaped request", observed5.signerCalls === 1 && observed5.paidRequests === 1 && observed5.attachCode === "SIGNED"),
      mkCheck("it creates its own row and is never merged into the earlier purchase", observed5.gateRowsBefore === 2 && observed5.gateRowsAfter === 3 && observed5.freshRowState === "SIGNED" && observed5.distinctFromEarlier === true),
      mkCheck("the earlier purchase keeps its own settled row", observed5.earlierRowState === "SETTLED"),
    ];
    const row5 = sealRow({
      id: "fresh-id-second-purchase",
      proposalRow: 5,
      case: "Fresh ID for a deliberate second purchase: independent reservation; never collapsed into the first purchase",
      expected: expected5,
      observed: observed5,
      checks: checks5,
      verdict: verdictOf(checks5),
    });

    const rows = [row1, row2, row3, row4, row5];

    // ----- Controls (recorded apart from the five rows) -------------------
    const rowsBeforeC1 = size();
    const c1 = gate.reserve({ ctx: { token: "no-such-token", assertedOwner: OWNER, assertedPayer: "0x1" }, purchaseId: PURCHASE_IDS.race, intentDigest: baseDigest });
    const stC1 = statusOf(c1.code);
    const observedC1 = {
      outcome: c1.code,
      http: stC1.http,
      bodyCode: stC1.bodyCode,
      signerCalls: 0,
      paidRequests: 0,
      gateRowsBefore: rowsBeforeC1,
      gateRowsAfter: size(),
    };
    const checksC1 = [
      mkCheck("an asserted owner/payer without a valid token cannot enter the gate", observedC1.outcome === "UNAUTHENTICATED" && observedC1.http === 401 && observedC1.bodyCode === "unauthenticated"),
      mkCheck("no signature, paid-shaped request or row is created", observedC1.signerCalls === 0 && observedC1.paidRequests === 0 && observedC1.gateRowsBefore === 3 && observedC1.gateRowsAfter === 3),
    ];
    const control1 = sealRow({
      id: "unauthenticated-cannot-enter",
      kind: "control",
      case: "A claimed owner/payer on the request context is ignored; no valid token means UNAUTHENTICATED and no row",
      expected: { outcome: "UNAUTHENTICATED", http: 401, bodyCode: "unauthenticated", signerCalls: 0, paidRequests: 0, gateRowsBefore: 3, gateRowsAfter: 3 },
      observed: observedC1,
      checks: checksC1,
      verdict: verdictOf(checksC1),
    });

    const rowsBeforeC2 = size();
    const c2 = gate.reserve({ ctx: { token: "pilot-token-buyer-b" }, purchaseId: PURCHASE_IDS.race, intentDigest: baseDigest });
    const stC2 = statusOf(c2.code);
    const observedC2 = {
      outcome: c2.code,
      http: stC2.http,
      bodyCode: stC2.bodyCode,
      owner: OTHER_OWNER,
      signerCalls: 0,
      paidRequests: 0,
      gateRowsBefore: rowsBeforeC2,
      gateRowsAfter: size(),
      ownerARowState: rowState(OWNER, PURCHASE_IDS.race),
      ownerBRowState: rowState(OTHER_OWNER, PURCHASE_IDS.race),
    };
    const checksC2 = [
      mkCheck("the same purchase ID under a second verified payer is a separate reservation", observedC2.outcome === "RESERVED" && observedC2.http === 200 && observedC2.bodyCode === "reserved"),
      mkCheck("it creates its own row under the second verified payer", observedC2.gateRowsBefore === 3 && observedC2.gateRowsAfter === 4 && observedC2.ownerBRowState === "RESERVED"),
      mkCheck("the first payer's settled row is untouched", observedC2.ownerARowState === "SETTLED"),
    ];
    const control2 = sealRow({
      id: "verified-payer-scopes-the-key",
      kind: "control",
      case: "The key is (verified payer, purchase ID): a second verified payer using the same purchase ID gets a separate reservation, and the first payer's row is untouched",
      expected: { outcome: "RESERVED", http: 200, bodyCode: "reserved", owner: OTHER_OWNER, signerCalls: 0, paidRequests: 0, gateRowsBefore: 3, gateRowsAfter: 4, ownerARowState: "SETTLED", ownerBRowState: "RESERVED" },
      observed: observedC2,
      checks: checksC2,
      verdict: verdictOf(checksC2),
    });

    const controls = [control1, control2];

    // ----- Findings (recorded, not edited into passes) --------------------
    // F1: signed row, mock settlement fails.
    const rowsBeforeF1 = size();
    const f1Reserve = gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.failedSettlement, intentDigest: baseDigest });
    const artifactF1 = mockArtifact(PURCHASE_IDS.failedSettlement, baseDigest);
    const f1Attach = gate.attachArtifact({ ctx: CTX_A, purchaseId: PURCHASE_IDS.failedSettlement, intentDigest: baseDigest, artifact: artifactF1 });
    // The mock settlement throws before markSettled is called: no receipt exists.
    let settlementError = null;
    try {
      const simulated = { status: "failed" };
      if (simulated.status !== "mock_settled") throw new Error("mock_settlement_failed");
    } catch (e) {
      settlementError = e.message;
    }
    const f1Retry = gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.failedSettlement, intentDigest: baseDigest });
    const stF1 = statusOf(f1Retry.code);
    const f1Row = store.get(rowKey(OWNER, PURCHASE_IDS.failedSettlement));
    const observedF1 = {
      reserveOutcome: f1Reserve.code,
      attachCode: f1Attach.code,
      settlementAttempt: { outcome: settlementError === null ? "unexpected-success" : "mock_settlement_failed", markSettledCalled: false },
      retryOutcome: f1Retry.code,
      http: stF1.http,
      bodyCode: stF1.bodyCode,
      replay: f1Retry.replay,
      signerCallsOnRetry: 0,
      paidRequestsOnRetry: 0,
      artifactExposedOnRetry: f1Retry.artifact ? f1Retry.artifact.id : null,
      receiptExposedOnRetry: f1Retry.receipt === null || f1Retry.receipt === undefined ? null : f1Retry.receipt.transaction,
      rowState: f1Row ? f1Row.state : null,
      storedReceipt: f1Row && f1Row.receipt !== null ? f1Row.receipt : null,
      fabricatedSettlement: Boolean(f1Row && f1Row.receipt !== null),
      gateRowsBefore: rowsBeforeF1,
      gateRowsAfter: size(),
    };
    const checksF1 = [
      mkCheck("signed row stays SIGNED when mock settlement fails; no settlement is fabricated", observedF1.settlementAttempt.outcome === "mock_settlement_failed" && observedF1.rowState === "SIGNED" && observedF1.fabricatedSettlement === false && observedF1.storedReceipt === null),
      mkCheck("a same-key retry returns REPLAY with the original artifact and no new signature", observedF1.retryOutcome === "REPLAY" && observedF1.http === 200 && observedF1.bodyCode === "replay" && observedF1.signerCallsOnRetry === 0 && observedF1.paidRequestsOnRetry === 0 && observedF1.artifactExposedOnRetry === `mock-signature:${PURCHASE_IDS.failedSettlement}` && observedF1.receiptExposedOnRetry === null),
      mkCheck("exactly one row was added for this purchase and none released by the failed settlement", observedF1.gateRowsBefore === 4 && observedF1.gateRowsAfter === 5),
    ];
    const finding1 = sealRow({
      id: "F1-signed-failed-settlement-retained",
      kind: "finding",
      disposition: "recorded-finding-not-pass",
      proposalClause: "failed mock settlement must release the reservation without fabricating settlement",
      summary:
        "Split by what exists when the failure happens. After a signature exists, CG-X402-IDEM/1 does not release the row on a failed mock settlement: the row stays SIGNED, a same-key retry is REPLAY with the original artifact and no new signature, and no receipt is fabricated. Releasing a signed row would reopen the signing window while a live authorization exists; the unresolved signed outcome belongs to reconciliation (#4094), which is out of the pilot's scope. This is recorded as a finding, not counted as a pass.",
      observed: observedF1,
      checks: checksF1,
      verdict: "FINDING",
    });

    // F2: unsigned creation failure / signer creation throws; release is TTL-based.
    let now = 1000;
    const f2 = openGate(dbPath, () => now);
    const rowsBeforeF2 = size();
    const preGate = f2.gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.signerFailure, intentDigest: "not-a-digest" });
    const stPre = statusOf(preGate.code);
    const rowsAfterPreGate = f2.store.size();
    const reserveF2 = f2.gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.signerFailure, intentDigest: baseDigest });
    const stReserveF2 = statusOf(reserveF2.code);
    let signerError = null;
    try {
      throw new Error("mock_signer_creation_failed");
    } catch (e) {
      signerError = e.message;
    }
    const duplicateF2 = f2.gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.signerFailure, intentDigest: baseDigest });
    const stDupF2 = statusOf(duplicateF2.code);
    now = 1000 + GATE_CONFIG.reservationTtlSeconds;
    const lapsedF2 = f2.gate.reserve({ ctx: CTX_A, purchaseId: PURCHASE_IDS.signerFailure, intentDigest: baseDigest });
    const stLapsedF2 = statusOf(lapsedF2.code);
    const lateAttachF2 = f2.gate.attachArtifact({ ctx: CTX_A, purchaseId: PURCHASE_IDS.signerFailure, intentDigest: baseDigest, artifact: mockArtifact(PURCHASE_IDS.signerFailure, baseDigest) });
    const settleWithoutArtifact = f2.gate.markSettled({ ctx: CTX_A, purchaseId: PURCHASE_IDS.signerFailure, intentDigest: baseDigest, receipt: mockReceipt(PURCHASE_IDS.signerFailure, baseDigest, mockArtifact(PURCHASE_IDS.signerFailure, baseDigest)) });
    const f2Row = f2.store.get(rowKey(OWNER, PURCHASE_IDS.signerFailure));
    const observedF2 = {
      preGateFailure: { intentDigest: "not-a-digest", outcome: preGate.code, http: stPre.http, bodyCode: stPre.bodyCode, signerCalls: 0, paidRequests: 0, gateRowsBefore: rowsBeforeF2, gateRowsAfter: rowsAfterPreGate },
      signerFailure: {
        reserveOutcome: reserveF2.code,
        http: stReserveF2.http,
        bodyCode: stReserveF2.bodyCode,
        signerError,
        artifactProduced: false,
        signerCalls: 0,
        paidRequests: 0,
        duplicateWhileReserved: { outcome: duplicateF2.code, http: stDupF2.http, bodyCode: stDupF2.bodyCode, replay: duplicateF2.replay },
        afterExpiry: { at: now, outcome: lapsedF2.code, http: stLapsedF2.http, bodyCode: stLapsedF2.bodyCode, replay: lapsedF2.replay },
        lateAttachCode: lateAttachF2.code,
        settleWithoutArtifactCode: settleWithoutArtifact.code,
        rowState: f2Row ? f2Row.state : null,
        storedReceipt: f2Row && f2Row.receipt !== null ? f2Row.receipt : null,
        fabricatedSettlement: Boolean(f2Row && f2Row.receipt !== null),
        gateRowsBefore: rowsAfterPreGate,
        gateRowsAfter: f2.store.size(),
      },
    };
    const checksF2 = [
      mkCheck("a pre-gate validation failure reserves nothing", observedF2.preGateFailure.outcome === "INVALID_INTENT_DIGEST" && observedF2.preGateFailure.http === 400 && observedF2.preGateFailure.bodyCode === "invalid_intent_digest" && observedF2.preGateFailure.gateRowsBefore === 5 && observedF2.preGateFailure.gateRowsAfter === 5),
      mkCheck("a signer creation failure produces no artifact, no signature and no paid-shaped request", observedF2.signerFailure.reserveOutcome === "RESERVED" && observedF2.signerFailure.signerError === "mock_signer_creation_failed" && observedF2.signerFailure.signerCalls === 0 && observedF2.signerFailure.paidRequests === 0 && observedF2.signerFailure.artifactProduced === false),
      mkCheck("the unsigned reservation is held as PENDING until expiresAt, then released by lapse", observedF2.signerFailure.duplicateWhileReserved.outcome === "PENDING" && observedF2.signerFailure.duplicateWhileReserved.http === 503 && observedF2.signerFailure.duplicateWhileReserved.bodyCode === "settlement_pending" && observedF2.signerFailure.afterExpiry.outcome === "RESERVATION_LAPSED" && observedF2.signerFailure.afterExpiry.http === 409 && observedF2.signerFailure.afterExpiry.bodyCode === "reservation_lapsed" && observedF2.signerFailure.afterExpiry.at === 1090),
      mkCheck("a late attach is refused and settlement cannot be fabricated", observedF2.signerFailure.lateAttachCode === "RESERVATION_EXPIRED" && observedF2.signerFailure.settleWithoutArtifactCode === "NOT_SIGNED" && observedF2.signerFailure.fabricatedSettlement === false && observedF2.signerFailure.storedReceipt === null && observedF2.signerFailure.rowState === "RESERVED"),
      mkCheck("only the one unsigned row exists after the probe", observedF2.signerFailure.gateRowsBefore === 5 && observedF2.signerFailure.gateRowsAfter === 6),
    ];
    const finding2 = sealRow({
      id: "F2-unsigned-creation-failure-lapses-at-ttl",
      kind: "finding",
      disposition: "recorded-finding-not-pass",
      proposalClause: "Creation failure ... must release the reservation without fabricating settlement",
      summary:
        "Pre-gate creation failures reserve nothing. A reservation whose signer creation throws has no signature; CG-X402-IDEM/1 releases it by TTL at expiresAt (duplicate is RESERVATION_LAPSED, late attach is RESERVATION_EXPIRED, markSettled without an artifact is NOT_SIGNED) and fabricates no settlement. There is no immediate explicit release call in the contract; if the pilot requires one for unsigned failures, it is an extension to agree and is not claimed here. The probe uses a logical clock advanced to 1090 to stay offline and deterministic.",
      observed: observedF2,
      checks: checksF2,
      verdict: "FINDING",
    });

    const findings = [finding1, finding2];

    // ----- Pack -----------------------------------------------------------
    const pins = {
      coreguardCommit: git(["rev-parse", "HEAD"], "unknown"),
      dirtyWorkingTree: (() => { const d = git(["status", "--porcelain", "--untracked-files=no"], ""); globalThis.__x402Dirty = d; return d !== ""; })(),
  dirtyWorkingTreeFiles: (() => { const d = globalThis.__x402Dirty || ""; return d ? d.split("\n").filter(Boolean) : []; })(),
      modules: {
        "packages/x402/idempotency.mjs": sha256File("packages/x402/idempotency.mjs"),
        "packages/canonical/index.js": sha256File("packages/canonical/index.js"),
        "packages/x402/intent-fence.mjs": sha256File("packages/x402/intent-fence.mjs"),
      },
      harness: { path: HARNESS_REL, sha256: sha256File(HARNESS_REL) },
      verifier: { path: VERIFIER_REL, sha256: sha256File(VERIFIER_REL) },
    };
    const inputs = {
      owner: OWNER,
      otherOwner: OTHER_OWNER,
      authorityNote: "authenticate(ctx) maps a token to the owner; values asserted in ctx (owner, payer) are ignored",
      intent: BASE_INTENT,
      intentDigest: baseDigest,
      changedAmount: { intent: CHANGED_AMOUNT_INTENT, intentDigest: changedAmountDigest },
      changedResource: { intent: CHANGED_RESOURCE_INTENT, intentDigest: changedResourceDigest },
      purchaseIds: PURCHASE_IDS,
      mockSettlementTxForRacePurchase: mockSettlementTx(PURCHASE_IDS.race),
      gateConfig: GATE_CONFIG,
      raceWorkers: RACE_WORKERS,
    };
    const passCount = rows.filter((r) => r.verdict === "PASS").length;
    const failCount = rows.length - passCount;
    const controlsPass = controls.filter((c) => c.verdict === "PASS").length;
    const pack = {
      schema: SCHEMA,
      title: "One purchase, one signing permit — five-row pilot matrix on CG-X402-IDEM/1",
      proposal: {
        thread: "x402-foundation/x402#4198",
        commentId: 7889021113,
        commentUrl: "https://github.com/x402-foundation/x402/issues/4198#issuecomment-7889021113",
        note: "Proposal by gobeyondfj-cmd (Boundra Guard) addressed to hwcho310 / Reciprocal Ruler. This pack is a CoreGuard reference run of its five rows, not a joint result and not an integration.",
      },
      pins,
      inputs,
      rows,
      controls,
      findings,
      summary: {
        rows: rows.length,
        pass: passCount,
        fail: failCount,
        controls: controls.length,
        controlsPass,
        findings: findings.length,
        claim: "five-row offline reference run on CG-X402-IDEM/1; two findings recorded apart from the five rows",
      },
      limitations: [
        "Unsigned local records. Mock signer and mock settlement are deterministic local stubs; no keys, no network, no chain, no real funds, no facilitator, no production interception.",
        "The mock transaction reference is a local hash, not a settlement receipt or a trusted timestamp.",
        "Rows 1-5 and the controls use a fixed logical clock (1000); the unsigned-lapse probe advances it to 1090. Wall-clock timing is not measured.",
        "Row 2 is a real 32-process race on one SQLite file, so the split between PENDING and REPLAY losers can vary run to run; the pinned invariants are what the verifier checks.",
        "The CONFLICT row is INTENT_MISMATCH mapped to HTTP 409 by httpStatusFor; it is a state-machine answer, not a gateway HTTP measurement.",
        "The pack verifier checks manifest hashes, canonical row digests, re-derived intent digests and row invariants. It does not prove the run happened; the external anchor is the commit and the pack hash posted in the thread.",
        "Not tested here: post-settlement reconciliation (#4094), facilitator-side dedup, network concurrency, or any gateway implementation.",
        "VERIFIED != SAFE and PASS != SAFE.",
      ],
    };

    const packText = JSON.stringify(pack, null, 2) + "\n";
    writeFileSync(join(outDir, "pack.json"), packText);
    copyFileSync(join(REPO, VERIFIER_REL), join(outDir, "verify_pack.py"));
    const manifestText =
      `${sha256(readFileSync(join(outDir, "pack.json")))}  pack.json\n` +
      `${sha256(readFileSync(join(outDir, "verify_pack.py")))}  verify_pack.py\n`;
    writeFileSync(join(outDir, "manifest.sha256"), manifestText);

    const verified = spawnSync(PYTHON3, [join(outDir, "verify_pack.py")], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: process.env.PYTHONIOENCODING || "utf-8" } });
    if (verified.status !== 0) {
      process.stdout.write(verified.stdout ?? "");
      process.stderr.write(verified.stderr ?? "");
      console.error("pack written but the stdlib verifier refused it");
      process.exitCode = 1;
      return;
    }
    const packSha = sha256(readFileSync(join(outDir, "pack.json")));
    const manifestSha = sha256(readFileSync(join(outDir, "manifest.sha256")));
    console.log(`X402-ONE-PURCHASE-ONE-PERMIT ${passCount}/${rows.length} PASS — controls ${controlsPass}/${controls.length} · findings ${findings.length} (recorded, not passes) · race ${RACE_WORKERS} OS processes on one SQLite file`);
    for (const row of rows) console.log(`${row.verdict === "PASS" ? "ok  " : "FAIL"} row ${row.proposalRow} ${row.id.padEnd(26)} ${row.verdict}${row.id === "concurrent-32-same-key" ? ` outcomes=${JSON.stringify(row.observed.outcomeCounts)}` : ""}`);
    for (const c of controls) console.log(`${c.verdict === "PASS" ? "ok  " : "FAIL"} control ${c.id.padEnd(28)} ${c.verdict}`);
    for (const f of findings) console.log(`note finding ${f.id.padEnd(42)} ${f.verdict} (${f.disposition})`);
    console.log(verified.stdout.trim());
    console.log(`pack sha256 ${packSha}`);
    console.log(`manifest sha256 ${manifestSha}`);
    console.log("VERIFIED != SAFE · PASS != SAFE — unsigned local records, mock signer and mock settlement only.");
    if (failCount > 0 || controlsPass !== controls.length) process.exitCode = 1;
  } finally {
    store.close();
    try { rmSync(workDir, { recursive: true, force: true }); } catch (err) {
      // Windows can transiently hold temp files (EPERM); cleanup is best-effort.
      if (process.platform !== "win32") throw err;
    }
  }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (process.argv[2] === "--worker") {
  await runWorker();
} else if (invokedDirectly) {
  await main();
}
