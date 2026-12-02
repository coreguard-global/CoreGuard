import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function validateDependabot(doc) {
  const errors = [];
  if (doc?.version !== 2) errors.push("version must be 2");
  const updates = Array.isArray(doc?.updates) ? doc.updates : [];
  const ecosystems = updates.map((u) => u["package-ecosystem"]);
  for (const required of ["npm", "github-actions"]) {
    if (!ecosystems.includes(required)) errors.push(`missing ${required} ecosystem`);
  }
  for (const u of updates) {
    if (u.schedule?.interval !== "weekly") errors.push(`${u["package-ecosystem"]}: schedule must be weekly`);
    if (!u.directory) errors.push(`${u["package-ecosystem"]}: missing directory`);
    if (!u.groups || Object.keys(u.groups).length === 0) errors.push(`${u["package-ecosystem"]}: missing grouped updates`);
  }
  return errors;
}

test("dependabot: npm + actions, weekly, grouped", () => {
  const doc = parse(readFileSync(join(REPO, ".github", "dependabot.yml"), "utf8"));
  assert.deepEqual(validateDependabot(doc), []);
});

test("dependabot: negative controls bite", () => {
  const base = { version: 2, updates: [
    { "package-ecosystem": "npm", directory: "/", schedule: { interval: "weekly" }, groups: { prod: { "dependency-type": "production" } } },
    { "package-ecosystem": "github-actions", directory: "/", schedule: { interval: "weekly" }, groups: { actions: { patterns: ["*"] } } },
  ] };
  assert.ok(validateDependabot({ ...base, updates: base.updates.slice(0, 1) }).some((e) => /github-actions/.test(e)));
  assert.ok(validateDependabot({ ...base, updates: [{ ...base.updates[0], schedule: { interval: "daily" } }, base.updates[1]] }).some((e) => /weekly/.test(e)));
  assert.ok(validateDependabot({ ...base, updates: [{ ...base.updates[0], groups: {} }, base.updates[1]] }).some((e) => /grouped/.test(e)));
});
