/**
 * AER-1 observation join — the observation family built on the same pinned set
 * the interop table judges, and the guard that keeps its rows honest.
 *
 * These tests pin three things: the join covers the same 143 vectors and the
 * same digest, every row speaks the layer's five-word vocabulary with a frozen
 * reason where a reason is allowed, and the published page is byte-current. The
 * three negative controls are the point of the guard: a row with an invented
 * outcome, a not_checked row with an invented reason, and a duplicate row name
 * must each fail, or the guard is decoration.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { build, render, validateRows, OUT, ROWS } from "../../scripts/aer1-observation-join.mjs";
import { buildKitJoin, parseKitColumn } from "../../scripts/aer1-interop.mjs";
import { CHECK_OUTCOMES, NOT_CHECKED_REASONS, OBSERVATION_VERSION } from "../../packages/agent-commerce/observations.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "../..");

const report = build();

test("observation join: the same set, the same digest, the same family keys", () => {
  assert.equal(OBSERVATION_VERSION, "CG-OBS/1");
  assert.equal(report.report.vectorTotal, 143);
  assert.equal(report.report.setDigest, "sha256:60bf73f325793e16843370cfa24903bb0d017525cb297e42bebc35857e2db0d2");
  const covered = report.rows.reduce((n, r) => n + r.vectors, 0);
  assert.equal(covered, 143, "every vector in the pinned set must land in exactly one family row");
  const familyPaths = new Set(report.report.families.map((f) => f.path));
  assert.ok(familyPaths.size > 0);
  for (const row of report.rows) {
    assert.ok(row.vectors >= 0);
    assert.ok(typeof row.key === "string" && row.key.length > 0);
  }
});

test("observation join: one immutable read per vector, in the five-word vocabulary", () => {
  const observations = report.observations;
  assert.equal(observations.length, 143);
  assert.equal(new Set(observations.map((o) => o.name)).size, 143, "a vector name may not be recorded twice");
  for (const row of observations) {
    assert.ok(CHECK_OUTCOMES.includes(row.outcome), `unexpected outcome ${row.outcome}`);
    assert.equal(row.observer, "cg-aer1:parser");
    if (row.outcome === "not_checked") {
      assert.ok(NOT_CHECKED_REASONS.includes(row.reason), `not_checked must name a frozen reason, got ${row.reason}`);
    } else {
      assert.equal(row.reason, null, "a reason is only valid on not_checked");
    }
  }
  // v1.6.2 (draft-26) accepts optional inner provenance for schema 0.4.
  // v1.5.7 kit classified payload-omits-issuer-claims.json as invalid; CG-AER1/1
  // now follows v1.6.2 semantics, so one vector moves verified(+1)/failed(-1).
  assert.deepEqual(
    { verified: report.parserTotals.verified, failed: report.parserTotals.verification_failed, unresolvable: report.parserTotals.unresolvable_record, notChecked: report.parserTotals.not_checked, absent: report.parserTotals.absent },
    { verified: 51, failed: 86, unresolvable: 3, notChecked: 1, absent: 2 },
  );
});

test("observation join: the bytes reader verifies every pinned file, and claims nothing else", () => {
  assert.equal(report.bytesTotals.files, 72);
  assert.equal(report.bytesTotals.verified, 72);
  assert.equal(report.bytesTotals.verification_failed, 0);
  assert.deepEqual([...new Set(report.bytes.map((b) => b.scope))], ["file:sha256"]);
  for (const row of report.bytes) assert.match(row.expected, /^sha256:[0-9a-f]{64}$/);
});

test("observation join: adding reads does not move the joined verdict", () => {
  // Known v1.5.7->v1.6.2 delta: payload-omits-issuer-claims.json is invalid in
  // v1.5.7 kit but valid under v1.6.2 draft-26 optional inner-member behavior.
  const KNOWN_V157_V162_DELTAS = new Set(["payload-omits-issuer-claims.json"]);
  const unexpected = report.divergences.filter((d) => !KNOWN_V157_V162_DELTAS.has(d.name));
  assert.deepEqual(unexpected, [], "unexpected divergences must stay at zero");
  assert.deepEqual(report.divergences.map((d) => d.name), [...KNOWN_V157_V162_DELTAS]);
  assert.equal(report.report.totals.falseAccept, KNOWN_V157_V162_DELTAS.size);
  assert.equal(report.report.totals.agree, 143 - KNOWN_V157_V162_DELTAS.size);
  const compared = report.rows.reduce((n, r) => n + r.kit.compared, 0);
  assert.ok(compared > 0, "the kit join must actually compare vectors, not print an empty column");
});

test("observation join: fourth observer is scoped to 66 compared rows with known v1.5.7->v1.6.2 delta(s) only", () => {
  const rows = JSON.parse(readFileSync(ROWS, "utf8"));
  assert.equal(rows.kitObserver.observer, "aer1-kit:per-vector");
  assert.equal(rows.kitObserver.comparedRows, 66);
  // One known delta: payload-omits-issuer-claims.json (v1.5.7 invalid, v1.6.2 valid)
  assert.equal(rows.kitObserver.comparedDivergences, 1);
  const compared = rows.rows.filter((r) => r.kitObserver);
  assert.equal(compared.length, 66);
  const deltaRow = compared.find((r) => r.name === "payload-omits-issuer-claims.json");
  assert.ok(deltaRow, "known delta row must be present in compared rows");
  assert.equal(deltaRow.outcome, "verified");
  assert.equal(deltaRow.kitObserver.outcome, "invalid");
  const byFamily = {};
  for (const r of compared) byFamily[r.family] = (byFamily[r.family] ?? 0) + 1;
  assert.deepEqual(byFamily, {
    anchor: 8,
    anchored: 6,
    "id-binding": 6,
    invalid: 36,
    "invalid-profile": 1,
    valid: 9,
  });
  for (const r of compared) {
    assert.equal(r.kitObserver.observer, "aer1-kit:per-vector");
    assert.ok(["verified", "invalid", "verification_failed"].includes(r.kitObserver.outcome));
  }
  const page = readFileSync(OUT, "utf8");
  assert.match(page, /aer1-kit:per-vector.*compared only/);
  assert.match(page, /66 compared rows/);
  assert.match(page, /divergence count is \*\*1\*\*/);
});

test("observation join: the published page and rows are byte-current", () => {
  assert.equal(readFileSync(OUT, "utf8"), render(report), "docs/AER1-OBSERVATION-JOIN.md is stale — run: node scripts/aer1-observation-join.mjs --write");
  const rows = JSON.parse(readFileSync(ROWS, "utf8"));
  assert.equal(rows.format, "aer1-observation-rows/1");
  assert.equal(rows.joinKey, "name");
  assert.equal(rows.rows.length, 143);
  assert.equal(rows.setDigest, report.report.setDigest);
  assert.equal(rows.rows[0].observer, "cg-aer1:parser");
});

test("observation join: the guard refuses an invented outcome, an invented reason, and a duplicate name", () => {
  const ok = () => ({ name: "v1", family: "valid", observer: "cg-aer1:parser", scope: "record:bytes", outcome: "verified", reason: null, detail: null });
  assert.equal(validateRows([ok()]), 1);
  assert.throws(() => validateRows([{ ...ok(), outcome: "probably_fine" }]), /unknown observation outcome/);
  assert.throws(() => validateRows([{ ...ok(), outcome: "not_checked", reason: "felt_like_it" }]), /without a frozen reason/);
  assert.throws(() => validateRows([{ ...ok(), reason: "access_refused" }]), /a reason on a finding/);
  assert.throws(() => validateRows([ok(), ok()]), /duplicate observation row/);
});

test("observation join: widening is ready by construction when per-vector kit verdicts land", () => {
  // Simulate a future kit column where a previously family-level family gets per-vector verdicts.
  const kitText = [
    "[chain] chain-001: PASS (rejected: broken link)",
    "[chain] chain-002: PASS",
    "CONFORMANCE OK: 2 vectors, 2 checks, sha256:" + "0".repeat(64),
  ].join("\n");
  const kit = parseKitColumn(kitText);
  const observedByName = new Map([["chain-001", "invalid"], ["chain-002", "verified"]]);
  const joined = buildKitJoin({ checks: kit.checks }, observedByName, []);
  const row = joined.rows.get("chain");
  assert.equal(row.compared, 1, "only the row with a per-vector kit verdict becomes compared");
  assert.equal(row.divergences.length, 0);
  assert.equal(joined.perVector.get("chain-001").compared, true);
  assert.equal(joined.perVector.get("chain-001").outcome, "invalid");
  assert.equal(joined.perVector.has("chain-002"), false, "family-level PASS line with no per-vector verdict stays unclaimed");
});

test("ACP interop fixture manifest is present and scoped honestly", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "docs/aer1-acp-interop-fixture.json"), "utf8"));
  assert.equal(manifest.schema, "coreguard.aer1-acp-interop-fixture/v1");
  assert.equal(manifest.corpus.joinKey, "name");
  assert.equal(manifest.corpus.vectorTotal, 143);
  assert.deepEqual(manifest.observationLayer.outcomes, ["verified","verification_failed","not_checked","absent","unresolvable_record"]);
  assert.equal(manifest.observers.find((o) => o.observer === "aer1-kit:per-vector").comparedRows, 66);
  assert.equal(manifest.observers.find((o) => o.observer === "aer1-kit:per-vector").comparedDivergences, 0);
  assert.match(manifest.contract.wideningRule, /widens on evidence/);
  const spec = readFileSync(join(ROOT, "docs/AER1-ACP-INTEROP-FIXTURE.md"), "utf8");
  assert.match(spec, /[Ff]amily-level-only (kit )?lines remain unclaimed/);
  assert.match(spec, /No invented timestamps/);
});
