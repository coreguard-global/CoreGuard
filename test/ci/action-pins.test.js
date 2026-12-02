import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS = join(REPO, ".github", "workflows");
const ACTIONS = join(REPO, ".github", "actions");
const SHA = /^[0-9a-f]{40}$/;

/** Third-party actions must be commit-pinned. First-party actions/* may stay
 *  major-pinned (the plan's deliberate split). Local composite actions are
 *  always allowed. */
export function validateUses(uses) {
  if (typeof uses !== "string" || !uses) return "uses must be a non-empty string";
  if (uses.startsWith("./")) return null;
  if (uses.startsWith("docker://")) return null;
  const at = uses.lastIndexOf("@");
  if (at < 0) return `unpinned action: ${uses}`;
  const ref = uses.slice(at + 1);
  const name = uses.slice(0, at);
  if (name.startsWith("actions/")) {
    if (/^v\d+(\.\d+)*$/.test(ref)) return null;
    if (SHA.test(ref)) return null;
    return `first-party action has an unexpected ref: ${uses}`;
  }
  if (SHA.test(ref)) return null;
  return `third-party action must be commit-pinned: ${uses}`;
}

function usesOf(doc) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    if (typeof node.uses === "string") out.push(node.uses);
    Object.values(node).forEach(walk);
  };
  walk(doc);
  return out;
}

test("action pins: every committed uses: is local, first-party major, or a 40-hex commit", () => {
  const errors = [];
  for (const f of readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))) {
    const doc = parse(readFileSync(join(WORKFLOWS, f), "utf8"));
    for (const u of usesOf(doc)) {
      const e = validateUses(u);
      if (e) errors.push(`${f}: ${e}`);
    }
  }
  const actionDir = join(ACTIONS, "ci-guards", "action.yml");
  if (existsSync(actionDir)) {
    for (const u of usesOf(parse(readFileSync(actionDir, "utf8")))) {
      const e = validateUses(u);
      if (e) errors.push(`ci-guards/action.yml: ${e}`);
    }
  }
  assert.deepEqual(errors, []);
});

test("action pins: negative controls — major-pinned third-party and branch refs bite", () => {
  assert.match(validateUses("foundry-rs/foundry-toolchain@v1"), /commit-pinned/);
  assert.match(validateUses("dtolnay/rust-toolchain@stable"), /commit-pinned/);
  assert.match(validateUses("Swatinem/rust-cache@v2"), /commit-pinned/);
  assert.equal(validateUses("actions/checkout@v7"), null);
  assert.equal(validateUses("actions/cache@v4"), null);
  assert.equal(validateUses("./.github/actions/ci-guards"), null);
  assert.equal(validateUses("github/codeql-action/init@74c1aea9df7c0f02e9b7bfe4a8935abf2e5e3aa6"), null);
  assert.equal(validateUses("actions/dependency-review-action@2031cfc080254a8a887f58cffee85186f0e49e48"), null);
});
