/**
 * test/ci/trust-center.test.js — the presentation layer is a CLAIM, so it gets
 * the same binding as every other number: generated from committed artifacts,
 * Arabic-first with an English mirror, and unable to drift silently.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ARTIFACTS, DEFAULT_REPO, buildAll, checkAll, readArtifacts } from "../../scripts/build-trust-center.mjs";

const REPO = DEFAULT_REPO;
const a = readArtifacts(REPO);
const fmt = (n) => Number(n).toLocaleString("en-US");

test("every generated surface matches its committed artifacts", () => {
  assert.deepEqual(checkAll(REPO), [], "run `npm run trust:build` and commit the result");
});

test("Arabic-first and English-mirrored: lang/dir are correct and the EN page leaks no Arabic", () => {
  const ar = readFileSync(join(REPO, "docs/TRUST-CENTER.html"), "utf8");
  const en = readFileSync(join(REPO, "docs/TRUST-CENTER-en.html"), "utf8");
  assert.match(ar, /<html lang="ar" dir="rtl">/);
  assert.match(en, /<html lang="en" dir="ltr">/);
  assert.ok(/[\u0600-\u06FF]/.test(ar), "AR page must carry Arabic");
  assert.equal((en.match(/[\u0600-\u06FF]/g) || []).length, 0, "EN mirror must not leak Arabic");
});

test("the pages state the measured facts (tests, boundary, docs-node, claims, badges, reputation)", () => {
  const s = a.snapshot, c = a.claims, b = a.badges, rep = a.reputation;
  const ar = readFileSync(join(REPO, "docs/TRUST-CENTER.html"), "utf8");
  const en = readFileSync(join(REPO, "docs/TRUST-CENTER-en.html"), "utf8");
  for (const html of [ar, en]) {
    assert.ok(html.includes(fmt(s.testsTotal)), "tests total missing");
    assert.ok(html.includes(fmt(s.boundaryAudit.filesScanned)), "boundary files missing");
    assert.ok(html.includes(`${s.docsNode.executed} / ${s.docsNode.skipListed} / ${s.docsNode.docsCovered}`), "docs-node triple missing");
    assert.ok(html.includes(`${c.counts.verified} / ${c.counts.total}`), "claims ratio missing");
    assert.ok(html.includes(String(b.issuerCount)), "badge issuer count missing");
    assert.ok(html.includes(rep.grade), "reputation grade missing");
    assert.ok(html.includes("VERIFIED ≠ SAFE") || html.includes("VERIFIED ≠ SAFE"), "the honesty line missing");
  }
});

test("the outputs are DERIVED, not hardcoded (mutate the snapshot in a temp copy)", () => {
  const tmp = mkdtempSync(join(tmpdir(), "cg-trust-"));
  try {
    for (const rel of Object.values(ARTIFACTS)) {
      mkdirSync(dirname(join(tmp, rel)), { recursive: true });
      cpSync(join(REPO, rel), join(tmp, rel));
    }
    const snapPath = join(tmp, "docs/state-snapshot.json");
    const snap = JSON.parse(readFileSync(snapPath, "utf8"));
    const before = snap.testsTotal;
    snap.testsTotal = before + 7;
    writeFileSync(snapPath, JSON.stringify(snap, null, 2) + "\n", "utf8");
    const built = buildAll(tmp);
    const ar = built.get("docs/TRUST-CENTER.html");
    const en = built.get("docs/TRUST-CENTER-en.html");
    assert.ok(ar.includes(fmt(before + 7)), "AR page did not pick up the new total");
    assert.ok(en.includes(fmt(before + 7)), "EN page did not pick up the new total");
    assert.ok(built.get("docs/INVESTOR-ONE-PAGER.md").includes(String(before + 7)), "one-pager did not pick up the new total");
    assert.ok(built.get("docs/assets/badges/manifest.json").includes(String(before + 7)), "badge manifest did not pick up the new total");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("[control] checkAll bites on a tampered output", () => {
  const stale = checkAll(REPO, { "docs/TRUST-CENTER.html": "<!doctype html><p>tampered</p>" });
  assert.ok(stale.includes("docs/TRUST-CENTER.html"), "a mutated page must be flagged stale");
});

test("badge manifest and SVGs carry the measured values", () => {
  const manifest = JSON.parse(readFileSync(join(REPO, "docs/assets/badges/manifest.json"), "utf8"));
  assert.equal(manifest.schema, "CG-BADGES/1");
  const byId = Object.fromEntries(manifest.badges.map((b) => [b.id, b]));
  assert.equal(byId.tests.value, `${a.snapshot.testsTotal} tests`);
  assert.equal(byId.boundary.value, `${a.snapshot.boundaryAudit.filesScanned} files · ${a.snapshot.boundaryAudit.violations} violations`);
  assert.equal(byId.docs.value, `${a.snapshot.docsNode.executed} executed · ${a.snapshot.docsNode.skipListed} skipped`);
  // The static CG-CL/1 badge is outside the generated manifest, so pin its
  // visible value and accessibility label to the canonical registry total.
  const cgcl = readFileSync(join(REPO, "docs/assets/badges/cg-cl-1-claims.svg"), "utf8");
  assert.ok(cgcl.includes(`aria-label="CG-CL/1 claims: ${a.claims.counts.total} claims"`), "claims badge aria-label does not carry the canonical total");
  assert.ok(cgcl.includes(`>${a.claims.counts.total} claims</text>`), "claims badge visible text does not carry the canonical total");
  for (const b of manifest.badges) {
    const svg = readFileSync(join(REPO, "docs/assets/badges", b.file), "utf8");
    assert.match(svg, /<svg /);
    assert.ok(svg.includes(String(b.value.split(" ")[0])), `badge ${b.file} does not carry its value`);
  }
});
