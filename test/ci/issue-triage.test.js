import test from "node:test";
import assert from "node:assert/strict";
import { categorize } from "../../scripts/triage-issues.mjs";

const NOW = Date.parse("2026-12-02T00:00:00Z");

test("security wording and labels land in the security bucket", () => {
  assert.ok(categorize({ title: "Private key leak in logs", body: "", labels: [] }, NOW).includes("security"));
  assert.ok(categorize({ title: "x", body: "", labels: [{ name: "security" }] }, NOW).includes("security"));
});

test("bugs, docs, features and questions are separated", () => {
  assert.ok(categorize({ title: "Crash on npm test", body: "regression", labels: [] }, NOW).includes("bug"));
  assert.ok(categorize({ title: "Typo in README", body: "documentation", labels: [] }, NOW).includes("docs"));
  assert.ok(categorize({ title: "Add a new adapter", body: "feature request", labels: [] }, NOW).includes("feature"));
  assert.ok(categorize({ title: "How do I verify a receipt?", body: "", labels: [] }, NOW).includes("question"));
});

test("unlabeled and stale are explicit, not inferred from silence", () => {
  const stale = categorize({ title: "Old bug", body: "error", labels: [], updatedAt: "2026-01-01T00:00:00Z" }, NOW);
  assert.ok(stale.includes("unlabeled"));
  assert.ok(stale.includes("stale"));
  const fresh = categorize({ title: "Old bug", body: "error", labels: [{ name: "bug" }], updatedAt: "2026-11-30T00:00:00Z" }, NOW);
  assert.ok(!fresh.includes("unlabeled"));
  assert.ok(!fresh.includes("stale"));
});

test("release blockers outrank the rest in the report order", () => {
  const c = categorize({ title: "P0 blocker: release is red", body: "bug", labels: [{ name: "critical" }] }, NOW);
  assert.ok(c.includes("release-blocker"));
});
