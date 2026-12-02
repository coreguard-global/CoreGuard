import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHA = /@[0-9a-f]{40}\b/;

function uses(doc) {
  const out = [];
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    if (typeof n.uses === "string") out.push(n.uses);
    Object.values(n).forEach(walk);
  };
  walk(doc);
  return out;
}

export function validateSecurity({ codeql, dependencyReview, scorecard }) {
  const errors = [];
  const c = codeql?.on || {};
  if (!(c.push && c.pull_request && c.schedule)) errors.push("codeql: must run on push, pull_request and schedule");
  if (codeql?.permissions?.["security-events"] !== "write") errors.push("codeql: needs security-events: write");
  const cu = uses(codeql);
  if (!cu.some((u) => /^github\/codeql-action\/init@/.test(u) && SHA.test(u))) errors.push("codeql: init must be commit-pinned");
  if (!cu.some((u) => /^github\/codeql-action\/analyze@/.test(u) && SHA.test(u))) errors.push("codeql: analyze must be commit-pinned");
  if (!dependencyReview?.on?.pull_request) errors.push("dependency-review: must run on pull_request");
  if (dependencyReview?.permissions?.["pull-requests"] !== "write") errors.push("dependency-review: needs pull-requests: write");
  if (!uses(dependencyReview).some((u) => /^actions\/dependency-review-action@/.test(u) && SHA.test(u))) errors.push("dependency-review: action must be commit-pinned");
  if (!scorecard?.on?.schedule) errors.push("scorecard: must run on a schedule");
  if (scorecard?.permissions?.["id-token"] !== "write") errors.push("scorecard: needs id-token: write");
  if (!uses(scorecard).some((u) => /^ossf\/scorecard-action@/.test(u) && SHA.test(u))) errors.push("scorecard: action must be commit-pinned");
  return errors;
}

test("security workflows: CodeQL, dependency review and Scorecard are wired and pinned", () => {
  const docs = {
    codeql: parse(readFileSync(join(REPO, ".github", "workflows", "codeql.yml"), "utf8")),
    dependencyReview: parse(readFileSync(join(REPO, ".github", "workflows", "dependency-review.yml"), "utf8")),
    scorecard: parse(readFileSync(join(REPO, ".github", "workflows", "scorecard.yml"), "utf8")),
  };
  assert.deepEqual(validateSecurity(docs), []);
});

test("security workflows: negative controls bite", () => {
  const codeql = parse(readFileSync(join(REPO, ".github", "workflows", "codeql.yml"), "utf8"));
  const dependencyReview = parse(readFileSync(join(REPO, ".github", "workflows", "dependency-review.yml"), "utf8"));
  const scorecard = parse(readFileSync(join(REPO, ".github", "workflows", "scorecard.yml"), "utf8"));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  let d = clone(codeql); delete d.permissions["security-events"];
  assert.ok(validateSecurity({ codeql: d, dependencyReview, scorecard }).some((e) => /security-events/.test(e)));
  d = clone(scorecard); delete d.permissions["id-token"];
  assert.ok(validateSecurity({ codeql, dependencyReview, scorecard: d }).some((e) => /id-token/.test(e)));
  d = clone(dependencyReview);
  const actionStep = d.jobs.review.steps.find((st) => String(st.uses || "").startsWith("actions/dependency-review-action"));
  actionStep.uses = "actions/dependency-review-action@v4";
  assert.ok(validateSecurity({ codeql, dependencyReview: d, scorecard }).some((e) => /commit-pinned/.test(e)));
});
