import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS = join(REPO, ".github", "workflows");
const FILES = readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml")).sort();

export function validateWorkflow(doc, file) {
  const errors = [];
  if (!doc || typeof doc !== "object") return [`${file}: not a mapping`];
  if (!doc.permissions || typeof doc.permissions !== "object") errors.push(`${file}: missing top-level permissions`);
  if (!doc.concurrency || typeof doc.concurrency !== "object") errors.push(`${file}: missing top-level concurrency`);
  for (const [id, job] of Object.entries(doc.jobs || {})) {
    if (!Number.isInteger(job["timeout-minutes"])) errors.push(`${file}: jobs.${id} missing integer timeout-minutes`);
    const steps = Array.isArray(job.steps) ? job.steps : [];
    const usesGuards = steps.some((s) => s.uses === "./.github/actions/ci-guards");
    const runsNpmCi = steps.some((s) => typeof s.run === "string" && /(^|\n)\s*npm ci\b/.test(s.run));
    if (runsNpmCi && !usesGuards) errors.push(`${file}: jobs.${id} runs npm ci without ./.github/actions/ci-guards`);
    for (const s of steps) {
      if (typeof s.run === "string" && /(^|\n)\s*git add (-A|\.)(\s|$)/.test(s.run)) {
        errors.push(`${file}: jobs.${id} uses git add -A/. (explicit paths only)`);
      }
    }
  }
  return errors;
}

test("CI contract: every workflow is least-privilege, concurrent, bounded and guard-ordered", () => {
  const errors = [];
  for (const f of FILES) {
    const doc = parse(readFileSync(join(WORKFLOWS, f), "utf8"));
    errors.push(...validateWorkflow(doc, f));
  }
  assert.deepEqual(errors, []);
});

test("CI contract: the ci-guards action is used by every workflow that installs dependencies", () => {
  const required = ["ci.yml", "ci-fast.yml", "nightly.yml", "dde.yml", "intake.yml", "scaffold.yml", "docs-contract.yml", "state-anchor.yml", "release.yml"];
  for (const f of required) {
    const text = readFileSync(join(WORKFLOWS, f), "utf8");
    assert.match(text, /uses: \.\/\.github\/actions\/ci-guards/, `${f} must use the shared guard action`);
  }
});

test("CI contract: ci.yml shards the suite and combines it against the snapshot", () => {
  const doc = parse(readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"));
  const tests = doc.jobs.tests;
  assert.ok(tests, "ci.yml must define a tests job");
  assert.deepEqual(tests.strategy.matrix.shard, [1, 2, 3, 4]);
  assert.ok(doc.jobs["tests-combine"], "ci.yml must define tests-combine");
  assert.deepEqual(doc.jobs["tests-combine"].needs, ["tests", "tests-node24"]);
});

test("CI contract: negative controls — each rule bites", () => {
  const base = parse(readFileSync(join(WORKFLOWS, "ci-fast.yml"), "utf8"));
  const clone = () => JSON.parse(JSON.stringify(base));

  let d = clone(); delete d.permissions;
  assert.ok(validateWorkflow(d, "x.yml").some((e) => /permissions/.test(e)), "missing permissions must bite");

  d = clone(); delete d.concurrency;
  assert.ok(validateWorkflow(d, "x.yml").some((e) => /concurrency/.test(e)), "missing concurrency must bite");

  d = clone(); delete d.jobs.fast["timeout-minutes"];
  assert.ok(validateWorkflow(d, "x.yml").some((e) => /timeout-minutes/.test(e)), "missing timeout must bite");

  d = clone();
  d.jobs.raw = { "runs-on": "ubuntu-latest", "timeout-minutes": 5, steps: [{ run: "npm ci" }] };
  assert.ok(validateWorkflow(d, "x.yml").some((e) => /without .*ci-guards/.test(e)), "npm ci without the guard action must bite");

  d = clone();
  d.jobs.fast.steps.push({ run: "git add -A" });
  assert.ok(validateWorkflow(d, "x.yml").some((e) => /git add -A/.test(e)), "git add -A must bite");
});
