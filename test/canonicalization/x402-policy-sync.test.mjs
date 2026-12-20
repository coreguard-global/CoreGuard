/**
 * x402 policy single-source contract.
 *
 * `spec/x402-resource-url-policy-v1.mjs` is the only place the resource.url
 * whitespace policy is decided; the spec text (§2, §3, §10) and the checker are
 * derived surfaces. These tests run `scripts/x402-policy-sync.mjs` on the
 * committed spec, then on mutated copies, so the guard is proven to bite rather
 * than trusted because it printed OK.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-policy-sync.mjs");
const SPEC = join(REPO, "spec", "x402-terms-canonicalization-v0.1.md");

// A nested `node --test` inherits NODE_TEST_CONTEXT and would print
// "recursively within a test file — skipping running files" with exit 0 and no
// summary; delete it so a spawned runner cannot report a green over nothing.
function run(specPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (specPath) args.push("--spec", specPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-policy-mutant-"));
  const copy = join(dir, "spec.md");
  writeFileSync(copy, mutate(readFileSync(SPEC, "utf8")), "utf8");
  return { copy, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("x402 policy: committed spec and checker agree with the module", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /POLICY-SYNC OK/);
  assert.match(r.stdout, /7\/7 checks agreed/);
});

test("x402 policy: a §2 list edit is caught", () => {
  const { copy, cleanup } = mutatedCopy((text) => {
    const span = /`(U\+0009[^`]*)`/.exec(text);
    assert.ok(span, "§2 backticked code-point list not found");
    return text.replace(span[0], "`" + span[1].replace("U+3000", "U+3001") + "`");
  });
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL spec_s2_set/);
  } finally {
    cleanup();
  }
});

test("x402 policy: a §3 control-row edit is caught", () => {
  const { copy, cleanup } = mutatedCopy((text) =>
    text.replace("| U+0085 (NEL) | **yes** | stripped |", "| U+0085 (NEL) | **yes** | kept |"),
  );
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL spec_s3_table/);
  } finally {
    cleanup();
  }
});

test("x402 policy: a §10 WS literal edit is caught", () => {
  const { copy, cleanup } = mutatedCopy((text) => text.replace("0x205f,0x3000", "0x205f"));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL spec_s10_set/);
  } finally {
    cleanup();
  }
});
