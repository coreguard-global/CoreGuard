/**
 * CG-ZK1 hop-binding checker — record-only guard split (RUNNER-01).
 *
 * Pins the two distinct paths that both yield "not checked" in record-only
 * mode, so a future change cannot collapse them:
 *
 *   Path A — no reference supplied: the mode's native input; presence is
 *            still checked, agreement is not. (goes through the `!reference`
 *            branch of hopBindingCheck)
 *   Path B — reference supplied: present, deliberately ignored for agreement.
 *            (goes through the RECORD_ONLY branch of hopBindingCheck)
 *
 * Both share the outcome string "not checked" but differ in code path and in
 * what the guard validates. Neither establishes agreement.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const CLI = path.join(REPO, "scripts", "check-cg-zk1-hop-binding.mjs");
const BASE_FIXTURE = path.join(REPO, "fixtures", "aer1", "cg-zk1-hop-binding-draft-02.jsonc");

function readBase() {
  // Strip JSONC comments before parsing.
  const raw = fs.readFileSync(BASE_FIXTURE, "utf8");
  const stripped = raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  return JSON.parse(stripped);
}

function writeFixture(dir, name, doc) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, JSON.stringify(doc, null, 2));
  return p;
}

function runCli(args) {
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8" });
}

test("Path A: record-only with NO reference supplied is allowed and yields not checked", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgzk1-"));
  try {
    const doc = readBase();
    for (const c of doc.cases) delete c.reference;
    const fx = writeFixture(dir, "no-ref.json", doc);
    const r = runCli([CLI, fx, "--record-only"]);
    assert.equal(r.status, 0, `expected exit 0, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /hop_binding_check=not checked/);
    assert.match(r.stdout, /\[record-only\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Path B: record-only with a supplied reference ignores it for agreement (not checked)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgzk1-"));
  try {
    const doc = readBase(); // references present
    const fx = writeFixture(dir, "with-ref.json", doc);
    const r = runCli([CLI, fx, "--record-only"]);
    assert.equal(r.status, 0, `expected exit 0, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /hop_binding_check=not checked/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guard split: normal mode still requires a reference (shape failure)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgzk1-"));
  try {
    const doc = readBase();
    for (const c of doc.cases) delete c.reference;
    const fx = writeFixture(dir, "no-ref.json", doc);
    const r = runCli([CLI, fx]);
    assert.equal(r.status, 1, `expected exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /reference block required outside record/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("shape validation preserved: supplied malformed reference fails even in record-only mode", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgzk1-"));
  try {
    const doc = readBase();
    for (const c of doc.cases) c.reference = { prior_receipt_id: "x" }; // malformed: missing fields
    const fx = writeFixture(dir, "bad-ref.json", doc);
    const r = runCli([CLI, fx, "--record-only"]);
    assert.equal(r.status, 1, `expected exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /reference keys drift/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("normal mode with supplied reference still computes agreement (not collapsed to not-checked)", () => {
  const r = runCli([CLI, BASE_FIXTURE]);
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /HB-01-present-match \[normal\]: hop_binding_check=verified/);
  assert.match(r.stdout, /HB-02-divergent-prior-binding \[normal\]: hop_binding_check=verification failed/);
});

test("neither path establishes agreement: record-only never returns verified", () => {
  // Path A
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgzk1-"));
  try {
    const doc = readBase();
    for (const c of doc.cases) delete c.reference;
    const fx = writeFixture(dir, "no-ref.json", doc);
    const rA = runCli([CLI, fx, "--record-only", "--json"]);
    assert.equal(rA.status, 0);
    const jA = JSON.parse(rA.stdout.slice(rA.stdout.indexOf("{"), rA.stdout.lastIndexOf("}") + 1));
    for (const o of jA.outcomes) assert.equal(o.hop_binding_check, "not checked");

    // Path B
    const doc2 = readBase();
    const fx2 = writeFixture(dir, "with-ref.json", doc2);
    const rB = runCli([CLI, fx2, "--record-only", "--json"]);
    assert.equal(rB.status, 0);
    const jB = JSON.parse(rB.stdout.slice(rB.stdout.indexOf("{"), rB.stdout.lastIndexOf("}") + 1));
    for (const o of jB.outcomes) assert.equal(o.hop_binding_check, "not checked");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
