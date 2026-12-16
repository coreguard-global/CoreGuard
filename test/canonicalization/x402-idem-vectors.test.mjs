/**
 * x402 idempotency reservation vectors contract.
 *
 * The two vectors promised in the x402 #4198 thread (A10a same key/same terms,
 * A10b same key/different terms) live in
 * `spec/x402-idempotency-reservation-v0.1.json`; the normative paragraph and
 * run instructions live in the `.md` beside it. These tests run
 * `scripts/x402-idem-vectors.mjs` on the committed files, then on mutated
 * copies, so each check is proven to bite rather than trusted because it
 * printed OK.
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-idem-vectors.mjs");
const VECTORS = join(REPO, "spec", "x402-idempotency-reservation-v0.1.json");
const SPEC = join(REPO, "spec", "x402-idempotency-reservation-v0.1.md");

function run({ vectors, spec } = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (vectors) args.push("--vectors", vectors);
  if (spec) args.push("--spec", spec);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedVectors(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-idem-vectors-mutant-"));
  const copy = join(dir, "vectors.json");
  const parsed = JSON.parse(readFileSync(VECTORS, "utf8"));
  writeFileSync(copy, JSON.stringify(mutate(parsed), null, 2) + "\n", "utf8");
  return { copy, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function mutatedSpec(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-idem-spec-mutant-"));
  const copy = join(dir, "spec.md");
  writeFileSync(copy, mutate(readFileSync(SPEC, "utf8")), "utf8");
  return { copy, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("x402 idem vectors: committed vectors, harnesses, spec and store agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /IDEM-VECTORS OK/);
  assert.match(r.stdout, /9\/9 checks agreed/);
});

test("x402 idem vectors: changing A10b to the same terms is caught", () => {
  const { copy, cleanup } = mutatedVectors((doc) => {
    const a10b = doc.cases.find((c) => c.name === "A10b-same-key-different-terms");
    a10b.steps[2].intentDigest = a10b.steps[0].intentDigest;
    return doc;
  });
  try {
    const r = run({ vectors: copy });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL a10b_conflict/);
  } finally {
    cleanup();
  }
});

test("x402 idem vectors: a tampered A10a expectation fails the harness run", () => {
  const { copy, cleanup } = mutatedVectors((doc) => {
    const a10a = doc.cases.find((c) => c.name === "A10a-same-key-same-terms");
    a10a.expect.at(-1).receipt = "receipt-tampered";
    return doc;
  });
  try {
    const r = run({ vectors: copy });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL vectors_run/);
  } finally {
    cleanup();
  }
});

test("x402 idem vectors: removing a normative term from the spec is caught", () => {
  const { copy, cleanup } = mutatedSpec((text) => text.replaceAll("X-Idempotency-Key", "X-Key"));
  try {
    const r = run({ spec: copy });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL normative_text/);
  } finally {
    cleanup();
  }
});

test("x402 idem vectors: any edit to the vectors moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedVectors((doc) => ({ ...doc, note: doc.note + " edited" }));
  try {
    const r = run({ vectors: copy });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL vectors_digest/);
  } finally {
    cleanup();
  }
});

test("x402 idem vectors: two processes sharing one SQLite file yield one RESERVED and one PENDING", async () => {
  const dir = mkdtempSync(join(tmpdir(), "x402-idem-crossproc-"));
  const db = join(dir, "idem.db");
  const idemUrl = pathToFileURL(join(REPO, "packages", "x402", "idempotency.mjs")).href;
  const script = `
import { createPurchaseGate, createSqliteIdemStore, intentDigestOf } from ${JSON.stringify(idemUrl)};
const store = createSqliteIdemStore({ dbPath: process.env.DB });
const gate = createPurchaseGate({
  store,
  authenticate: (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null),
  clock: () => 1000,
  maxTimeoutSeconds: 60,
  reservationTtlSeconds: 90,
});
const r = gate.reserve({
  ctx: { token: "ok" },
  purchaseId: "cross-proc-0001",
  intentDigest: intentDigestOf({ resource: "/v1/verify", amountCents: 500 }),
});
store.close();
console.log(r.code);
`;
  const runChild = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: REPO,
      env: { ...process.env, DB: db },
      encoding: "utf8",
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out: out.trim(), err }));
  });
  try {
    const [a, b] = await Promise.all([runChild(), runChild()]);
    assert.equal(a.code, 0, a.err);
    assert.equal(b.code, 0, b.err);
    assert.deepEqual([a.out, b.out].sort(), ["PENDING", "RESERVED"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
