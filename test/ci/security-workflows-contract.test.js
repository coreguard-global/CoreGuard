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
  if (scorecard?.permissions?.contents !== "read") errors.push("scorecard: needs contents: read");
  const scorecardText = JSON.stringify(scorecard).replaceAll('\\"', '"');
  if (!scorecardText.includes('VERSION="5.7.0"')) errors.push("scorecard: CLI version pin missing");
  if (!scorecardText.includes("scorecard_${VERSION}_linux_amd64.tar.gz")) errors.push("scorecard: CLI tarball pattern missing");
  if (!scorecardText.includes("scorecard_checksums.txt")) errors.push("scorecard: checksum file missing");
  if (!scorecardText.includes("--format json")) errors.push("scorecard: JSON format missing");
  if (!uses(scorecard).some((u) => /^actions\/upload-artifact@/.test(u))) errors.push("scorecard: artifact upload missing");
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
  d = clone(scorecard); delete d.permissions.contents;
  assert.ok(validateSecurity({ codeql, dependencyReview, scorecard: d }).some((e) => /contents: read/.test(e)));
  d = clone(scorecard);
  const runStep = d.jobs.analysis.steps.find((st) => String(st.run || "").includes("--format json"));
  runStep.run = runStep.run.replace("--format json", "");
  assert.ok(validateSecurity({ codeql, dependencyReview, scorecard: d }).some((e) => /JSON format/.test(e)));
  d = clone(dependencyReview);
  const actionStep = d.jobs.review.steps.find((st) => String(st.uses || "").startsWith("actions/dependency-review-action"));
  actionStep.uses = "actions/dependency-review-action@v4";
  assert.ok(validateSecurity({ codeql, dependencyReview: d, scorecard }).some((e) => /commit-pinned/.test(e)));
});
