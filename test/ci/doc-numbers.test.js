/**
 * test/ci/doc-numbers.test.js
 *
 * THE single-source-of-truth bond for test-count claims across the repo's
 * reviewer-facing documents (owner mandate, 2026-11-07): every number a doc
 * states about the test suite must equal `docs/state-snapshot.json#testsTotal`
 * — the machine-measured total — and nothing may drift "because files were
 * updated asynchronously" (the exact defect this closes; the repo's first
 * live audit by an external reviewer flagged 1405/1436/1412/620 sitting side
 * by side without any rule).
 *
 * Scope EXCLUSIONS are deliberate and named, never a shrug:
 *   - docs/STATUS.md: row-bound by test/ci/status-truth.test.js (12 negative
 *     controls) — double-binding the same row from here would create TWO
 *     guards for one value with two failure vocabularies.
 *   - AGENTS.md: the operational-lessons chronicle; its numeric mentions are
 *     HISTORICAL lesson text (e.g. the "696/696" era in [C9]).
 *   - Dated instruments (allowlist below): docs that RECORD what a campaign/
 *     audit/packet/post measured at its own date. Their bodies are verbatim
 *     historical facts (some were already PUBLISHED — rewriting them would
 *     falsify the record), and they cannot be "current" by construction.
 *   - release/** and legacy-quarantine/**: hash-frozen trees never scanned.
 *
 * Design notes:
 *   - [C32] discipline: value-in-row binding is not possible for free prose,
 *     so the bond is: EVERY claim-shaped hit in a NON-allowlisted doc must
 *     equal testsTotal. A claim that a future doc writes with a deliberately
 *     different meaning (e.g. "73/73 adversarial benchmarks" — benchmarks,
 *     never tests) does NOT match the shapes, and adding a "tests"-worded
 *     subset claim must use the allowlist mechanism explicitly.
 *   - [C35] discipline: the scan enumerates the set itself — the guards below
 *     require a real, non-trivial hit count on the committed tree and at
 *     least one README hit, so a scanner that broke to ZERO hits can never
 *     masquerade as a green.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
import { ALLOWED, SHAPES, normalizeForScan, scanContent, listScannerFiles, scanDocFacts, rewriteContent, boundaryClaims, docsNodeClaims, syncPinnedDocs, syncPinnedDocsContent } from "../../scripts/lib/doc-numbers.mjs";

const snapshot = JSON.parse(readFileSync(join(repo, "docs", "state-snapshot.json"), "utf8"));
const TOTAL = Number(snapshot.testsTotal);

/** Dated/posted instrument docs + chronicles: verbatim historical claims. */
test("the testsTotal the guard bonds to is real, measured and non-trivial", () => {
  assert.equal(typeof TOTAL, "number");
  assert.ok(Number.isInteger(TOTAL));
  assert.ok(TOTAL >= 1400, `the suite total regressed below the measured era: ${TOTAL}`);
});

test("no allowlisted path points at a file that no longer exists (stale-exemption trap)", () => {
  const vanished = [...ALLOWED].filter((f) => !existsSync(join(repo, f)));
  assert.deepEqual(vanished, [], "remove or rename stale allowlist entries by name");
});

test("every doc-number claim in a live doc equals the measured snapshot total", () => {
  const offenders = [];
  for (const f of listScannerFiles()) {
    if (ALLOWED.has(f)) continue;
    const content = readFileSync(join(repo, f), "utf8");
    for (const hit of scanContent(f, content)) {
      const wrong = hit.numbers.some((n) => n !== TOTAL);
      // e.g. "1436 / 1445" or "1405 tests": ANY component refusing the total
      // is a drifted claim. A claim is either exactly the measured truth or
      // it names itself as an allowlisted dated instrument.
      if (wrong || hit.numbers.length === 0) {
        offenders.push(`${f}:${hit.line}: "${hit.claim}" (snapshot total = ${TOTAL})`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    "stale doc test-counts found — derive them from docs/state-snapshot.json or allowlist the dated instrument in this test by name"
  );
});

test("[C35] the enumeration is real: the scanner sees claims on the committed tree", () => {
  let hits = 0;
  let readmeHits = 0;
  let allowedHits = 0;
  for (const f of listScannerFiles()) {
    const content = readFileSync(join(repo, f), "utf8");
    const found = scanContent(f, content);
    hits += found.length;
    if (f === "README.md") readmeHits += found.length;
    if (ALLOWED.has(f)) allowedHits += found.length;
  }
  assert.ok(hits >= 20, `scanner found only ${hits} claim hits — the shapes went blind, this green means nothing`);
  assert.ok(readmeHits >= 1, "README must still carry a live suite-total claim (the front door)");
  assert.ok(allowedHits >= 1, "the allowlist must still cover real dated instruments (never silently empty)");
  // The html leg must carry a REAL hit: the glob gained "*.html" only to scan
  // index.html, and a filter reading an empty list scans nothing while staying
  // green ([C30]) — pin the landing page's own claim to the enumeration.
  const htmlFiles = listScannerFiles().filter((f) => f.endsWith(".html"));
  assert.ok(htmlFiles.includes("index.html"), "the scanner must enumerate index.html on the committed tree");
  const htmlHits = scanContent("index.html", readFileSync(join(repo, "index.html"), "utf8"));
  assert.ok(htmlHits.length >= 1, "index.html must still carry a live suite-total claim for the scanner to see");
});

// ---- Mutation controls: the guard proves it can fail (applied AND bites) ----

test("[controls] each claim shape actually fails a corrupted value", () => {
  const samples = [
    `${TOTAL} / ${TOTAL} pass`,                      // row shape
    `${TOTAL} / ${TOTAL} passing`,                   // ARCHITECTURE shape
    `${TOTAL} tests`,                                // bare prose shape
    `${TOTAL}/1500 unit/integration tests`,          // qualified shape, one side wrong
    `tests: ${TOTAL}`,                               // tests[:=] shape
  ];
  for (const original of samples) {
    const corrupted = original.replace(String(TOTAL), String(TOTAL + 1));
    assert.notEqual(corrupted, original, "corruption did not change the sample");
    const flagged = scanContent("docs/CONTROL-SYNTHETIC.md", "line\n" + corrupted + "\nend")
      .some((h) => h.numbers.some((n) => n !== TOTAL));
    assert.ok(flagged, `shape failed to bite on: ${corrupted}`);
  }
});

test("[controls] the allowlist branch is exercised, not just declared", () => {
  // The pure scanner flags content regardless of path; the ENUMERATOR (the
  // live test's loop) does the exempting. Both halves are proven by hand on
  // the same input — the [C33] branch-loss trap inverted into a control.
  const text = "era text: 1405 tests\n";
  const flagged = scanContent("docs/funding-one-pager-2026-09.md", text);
  assert.equal(flagged.length, 1, "the scanner itself always flags legacy numbers");
  assert.ok(ALLOWED.has("docs/funding-one-pager-2026-09.md"), "the dated instrument must be in the allowlist for the live scan to skip it");
});

test("[controls] markdown decoration cannot hide a stale claim (the ONE-PAGER blind spot)", () => {
  // Measured defect: `docs/ONE-PAGER.md` shipped "`1405/1405` passing" — the
  // backtick sat between the number and the word, so the old shape `\d+/\d+\s+passing`
  // never matched and the guard could not fail. It must bite now.
  const decorated = [
    "- **Tests**: `1405/1405` passing (local)",
    "Tests: **1405 / 1405** passing",
    "the suite is _1405_ tests today",
  ];
  for (const sample of decorated) {
    const found = scanContent("docs/CONTROL-DECORATED.md", sample);
    assert.ok(found.length >= 1, `decorated claim escaped the scanner: ${sample}`);
    assert.ok(found.some((h) => h.numbers.some((n) => n !== TOTAL)),
      `decorated claim did not refuse the snapshot total: ${sample}`);
  }
  // And the same decoration on the TRUE total yields no OFFENDER (the scanner
  // reports hits; only numbers that differ from the snapshot are a failure).
  const ok = scanContent("docs/CONTROL-DECORATED.md", `- **Tests**: \`${TOTAL}/${TOTAL}\` passing`);
  assert.ok(ok.every((h) => h.numbers.every((n) => n === TOTAL)),
    "a decoration-wrapped true total must never be an offender");
});

test("[controls] a claim in a live doc with a deliberately stale number fails by name", () => {
  const path = "docs/CONTROL-AS-LIVE-DOC.md";
  const flagged = scanContent(path, "the suite is 1405 tests today\n");
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].claim, "1405 tests");
});

// ---- Boundary + docs-node facts: the same bond, two more measured fields ----

test("every boundary-audit claim in a live doc equals the measured snapshot", () => {
  const files = Number(snapshot.boundaryAudit.filesScanned);
  const offenders = [];
  for (const f of listScannerFiles()) {
    if (ALLOWED.has(f)) continue;
    const content = readFileSync(join(repo, f), "utf8");
    offenders.push(...boundaryClaims(f, content, files));
  }
  assert.deepEqual(offenders, [],
    `stale boundary-file claims found — run \`npm run docs:numbers:write\` (snapshot filesScanned = ${files})`);
});

test("every docs-node claim in a live doc equals the measured snapshot", () => {
  const docsNode = snapshot.docsNode;
  const offenders = [];
  for (const f of listScannerFiles()) {
    if (ALLOWED.has(f)) continue;
    const content = readFileSync(join(repo, f), "utf8");
    offenders.push(...docsNodeClaims(f, content, docsNode));
  }
  assert.deepEqual(offenders, [],
    `stale docs-node claims found — run \`npm run docs:numbers:write\` (snapshot ${docsNode.executed}/${docsNode.skipListed}/${docsNode.docsCovered})`);
});

test("[controls] the npm-qualified shape bites (the COREDAO blind spot)", () => {
  // Measured defect: "2168 / 2168 npm tests" escaped the older shapes because
  // `npm` was not a recognised qualifier; the file sat stale while the guard
  // stayed green. It must bite now, on both the test and boundary facts.
  const stale = "2168 / 2168 npm tests, 1665 files / 0 violations";
  const hits = scanContent("docs/CONTROL-NPM.md", stale);
  assert.ok(hits.some((h) => h.numbers.some((n) => n !== TOTAL)),
    "npm-qualified test claim escaped the scanner");
  const boundary = boundaryClaims("docs/CONTROL-NPM.md", stale, Number(snapshot.boundaryAudit.filesScanned));
  assert.ok(boundary.length >= 1, "stale boundary claim escaped the scanner");
});

test("[controls] the fixer rewrites every fact back to the snapshot (guard and fixer cannot drift)", () => {
  const files = snapshot.boundaryAudit.filesScanned;
  const d = snapshot.docsNode;
  const stale = "2168 / 2168 npm tests · 1665 files / 0 violations · docs-node 140/90/34";
  const fixed = rewriteContent("docs/CONTROL-FIX.md", stale, snapshot);
  assert.ok(fixed.includes(`${TOTAL} / ${TOTAL} npm tests`), fixed);
  assert.ok(fixed.includes(`${files} files`), fixed);
  assert.ok(fixed.includes(`docs-node ${d.executed}/${d.skipListed}/${d.docsCovered}`), fixed);
  assert.equal(scanContent("docs/CONTROL-FIX.md", fixed).filter((h) => h.numbers.some((n) => n !== TOTAL)).length, 0);
  assert.equal(boundaryClaims("docs/CONTROL-FIX.md", fixed, files).length, 0);
  assert.equal(docsNodeClaims("docs/CONTROL-FIX.md", fixed, d).length, 0);
});

test("pinned docs auto-sync: AGENTS.md and STATUS.md live counters are rewritten from the snapshot", () => {
  const files = snapshot.boundaryAudit.filesScanned;
  const violations = snapshot.boundaryAudit.violations;
  const d = snapshot.docsNode;
  const staleAgents = "- `H1-H8.md` expected numbers ↔ engine version ↔ `npm test` test counts ↔ validator check count (currently 2.1.2 ↔ 16 ↔ 1111 ↔ 649 - historical 637/637 tests)\n";
  const fixedAgents = syncPinnedDocsContent("AGENTS.md", staleAgents, snapshot);
  assert.ok(fixedAgents.includes(`currently 2.1.2 ↔ 16 ↔ ${TOTAL} ↔ 649`), fixedAgents);
  assert.ok(fixedAgents.includes("historical 637/637 tests"), "historical lesson text must stay verbatim");
  assert.ok(!fixedAgents.includes("1111"), fixedAgents);

  const staleStatus = [
    "| Test suite | **1111 / 1111 pass** (see snapshot) |",
    "| Boundary audit (committed tree) | **999 files, 7 violations** (+6 historical 777 files note) |",
    "| Docs-node contract | **1 executed · 2 skip-listed · 3 docs covered** (+ historical note) |",
  ].join("\n");
  const fixedStatus = syncPinnedDocsContent("docs/STATUS.md", staleStatus, snapshot);
  assert.ok(fixedStatus.includes(`**${TOTAL} / ${TOTAL} pass**`), fixedStatus);
  assert.ok(fixedStatus.includes(`**${files} files, ${violations} violations** (+6 historical 777 files note)`), fixedStatus);
  assert.ok(fixedStatus.includes(`**${d.executed} executed · ${d.skipListed} skip-listed · ${d.docsCovered} docs covered**`), fixedStatus);
  assert.ok(!fixedStatus.includes("1111") && !fixedStatus.includes("999 files"), fixedStatus);
  assert.ok(fixedStatus.includes("+6 historical 777 files note"), "notes after the pinned counters must stay untouched");
  assert.equal(syncPinnedDocsContent("README.md", staleStatus, snapshot), staleStatus);
});

test("pinned docs auto-sync: write mode fixes a temp repo and check mode then reports clean", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-pinned-docs-"));
  try {
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "AGENTS.md"), "- `H1-H8.md` expected numbers (currently 2.1.2 ↔ 16 ↔ 1111 ↔ 649 - note)\n");
    writeFileSync(join(dir, "docs", "STATUS.md"), [
      "| Test suite | **1111 / 1111 pass** |",
      "| Boundary audit (committed tree) | **999 files, 7 violations** |",
      "| Docs-node contract | **1 executed · 2 skip-listed · 3 docs covered** |",
    ].join("\n"));
    const before = syncPinnedDocs(dir, snapshot, { write: false });
    assert.equal(before.offenders.length, 2, JSON.stringify(before.offenders));
    const written = syncPinnedDocs(dir, snapshot, { write: true });
    assert.deepEqual(written.changed.sort(), ["AGENTS.md", "docs/STATUS.md"]);
    const agentsAfter = readFileSync(join(dir, "AGENTS.md"), "utf8");
    assert.ok(agentsAfter.includes(`currently 2.1.2 ↔ 16 ↔ ${TOTAL} ↔ 649`), agentsAfter);
    const statusAfter = readFileSync(join(dir, "docs", "STATUS.md"), "utf8");
    assert.equal(syncPinnedDocsContent("docs/STATUS.md", statusAfter, snapshot), statusAfter);
    const after = syncPinnedDocs(dir, snapshot, { write: false });
    assert.deepEqual(after.offenders, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("[C30] the live scan has a non-zero denominator (no green on zero claims)", () => {
  const offenders = scanDocFacts(repo);
  // The live tree must be clean, and the guard must have actually enumerated
  // claims (the separate enumeration test above pins the test-total half; this
  // one proves the boundary/docs-node halves see the live surface).
  assert.deepEqual(offenders, [], "live doc facts drifted from the snapshot");
  let boundaryHits = 0;
  let docsHits = 0;
  for (const f of listScannerFiles()) {
    if (ALLOWED.has(f)) continue;
    const content = readFileSync(join(repo, f), "utf8");
    boundaryHits += boundaryClaims(f, content, Number(snapshot.boundaryAudit.filesScanned)).length;
    docsHits += docsNodeClaims(f, content, snapshot.docsNode).length;
  }
  // Both are ZERO on a clean tree by definition; the denominator is the number
  // of CLAIM-SHAPED lines the scanner recognises, so prove it bites on the
  // exact shapes README uses (a first-occurrence replace can land elsewhere).
  const files = Number(snapshot.boundaryAudit.filesScanned);
  const d = snapshot.docsNode;
  assert.equal(boundaryClaims("README.md", `**${files} files scanned / 0 violations**`, files).length, 0);
  assert.ok(boundaryClaims("README.md", `**${files + 1} files scanned / 0 violations**`, files).length >= 1,
    "boundary scanner did not bite on the README shape");
  assert.equal(docsNodeClaims("README.md", `docs-node ${d.executed} executed · ${d.skipListed} skip-listed · ${d.docsCovered} docs covered`, d).length, 0);
  assert.ok(docsNodeClaims("README.md", `docs-node ${d.executed} executed · ${d.skipListed + 1} skip-listed · ${d.docsCovered} docs covered`, d).length >= 1,
    "docs-node scanner did not bite on the README shape");
  assert.equal(boundaryHits + docsHits, 0, "clean tree must have zero boundary/docs-node offenders");
});
