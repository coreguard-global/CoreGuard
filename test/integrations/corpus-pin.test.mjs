/**
 * corpus-pin.test.mjs — CG-CORPUS-PIN/1, the annex's refresh rule as code.
 *
 * The annex in PR #175 carried one item it did not answer: what a corpus head
 * move does to a pin when the data files are byte-identical. The rule here is
 * the answer, and these tests are what makes it a rule rather than a sentence:
 *
 *   - the same bytes at a new head keep the pin (and the pin digest proves it,
 *     because `head` is not an input to that digest);
 *   - any pinned data digest that moves breaks it, by name;
 *   - a missing or malformed digest is `incomparable` and exits 2, never a pass.
 *
 * The head-move case is the one both reviewers reproduced on 2026-11-29
 * (cf47361 → de36cfd, data files byte-identical). Those values are QUOTED from
 * PR #175, not measured here: this tree has no network and does not vendor that
 * corpus. `de36cfd` is the abbreviated head exactly as it was quoted.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import {
  CORPUS_PIN_SCHEMA,
  CORPUS_PIN_DATA_FIELDS,
  CORPUS_PIN_RELEASE_KINDS,
  CORPUS_PIN_RELATIONS,
  CORPUS_CITATION_SCHEMA,
  CORPUS_CITATION_RELATIONS,
  CORPUS_DIGEST_ALGORITHMS,
  citationVerdict,
  compareCorpusPin,
  compareCorpusRelease,
  formatCitationVerdict,
  formatCorpusPinVerdict,
  isPinnedDigest,
  pinDigest,
  readCorpusPin,
} from "../../packages/agent-commerce/corpus-pin.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(REPO, "scripts", "corpus-pin.mjs");

/** Quoted from PR #175 §2 / Zambo's run: the annex's pinned corpus record. */
const PINNED = Object.freeze({
  head: "cf47361bd79d1bdb54d4c4d2627c71992442aee0",
  manifest_sha256: "b5e3f61ba91b72182fdd73587e6c039f5b2a7efc5e19f8bccd961e6d7237eb64",
  vectors_sha256: "0c5174620a193e172937fe278ea84cbc14d89129d1d58c2503020c6cb9600a04",
  rows_sha256: "c1de781c39e86fef0b44ef7772ab134a4f55cfbb67b45fe724757b7083255691",
});

const withHead = (head, data = PINNED) => ({ ...data, head });

test("the schema names eight relations and three data fields, and head is not one of them", () => {
  assert.equal(CORPUS_PIN_SCHEMA, "CG-CORPUS-PIN/1");
  assert.deepEqual([...CORPUS_PIN_DATA_FIELDS], ["manifest_sha256", "vectors_sha256", "rows_sha256"]);
  assert.deepEqual([...CORPUS_PIN_RELATIONS], [
    "unchanged",
    "head-moved-data-identical",
    "release-changed",
    "data-changed",
    "incomparable",
    "anchor-stale",
    "anchor-unresolvable",
    "anchor-check-failed",
  ]);
  assert.equal(CORPUS_PIN_DATA_FIELDS.includes("head"), false);
  // One name per anchor state. The gate changes the cost (exit + action),
  // never the label, so no state carries a `release-` prefix to fork the
  // vocabulary. `release-changed` is a data dimension, not an anchor state.
  assert.equal(CORPUS_PIN_RELATIONS.some((relation) => relation.startsWith("release-anchor-")), false);
  for (const state of ["anchor-stale", "anchor-unresolvable", "anchor-check-failed"]) {
    assert.equal(CORPUS_PIN_RELATIONS.includes(state), true);
  }
});

test("an unchanged record is unchanged, and needs no replay", () => {
  const verdict = compareCorpusPin(PINNED, withHead(PINNED.head));
  assert.equal(verdict.relation, "unchanged");
  assert.equal(verdict.action, "none");
  assert.equal(verdict.exitCode, 0);
  assert.equal(verdict.requiresReplay, false);
  assert.equal(verdict.headMoved, false);
  assert.equal(verdict.dataIdentical, true);
  assert.equal(verdict.pinnedDigest, verdict.observedDigest);
});

test("a head move with byte-identical data keeps the pin — the case PR #175 left open", () => {
  const verdict = compareCorpusPin(PINNED, withHead("de36cfd"));
  assert.equal(verdict.relation, "head-moved-data-identical");
  assert.equal(verdict.action, "refresh");
  assert.equal(verdict.exitCode, 0);
  assert.equal(verdict.requiresReplay, false);
  assert.equal(verdict.headMoved, true);
  assert.equal(verdict.dataIdentical, true);
  // The rule, asserted rather than described: same bytes, same pin identity.
  assert.equal(verdict.observedDigest, verdict.pinnedDigest);
  assert.equal(pinDigest(withHead("de36cfd")), pinDigest(PINNED));
  assert.match(formatCorpusPinVerdict(verdict), /cf47361bd79d1bdb54d4c4d2627c71992442aee0 → de36cfd/);
});

test("one pinned data digest moving breaks the pin by field name and demands a replay", () => {
  const moved = { ...PINNED, head: "de36cfd", rows_sha256: "0".repeat(64) };
  const verdict = compareCorpusPin(PINNED, moved);
  assert.equal(verdict.relation, "data-changed");
  assert.equal(verdict.action, "repin");
  assert.equal(verdict.exitCode, 1);
  assert.equal(verdict.requiresReplay, true);
  assert.equal(verdict.dataIdentical, false);
  assert.deepEqual([...verdict.movedFields], ["rows_sha256"]);
  assert.notEqual(verdict.observedDigest, verdict.pinnedDigest);
  assert.ok(verdict.reasons.some((reason) => reason.includes("rows_sha256")));
});

test("control: a missing or malformed digest is incomparable, never a match", () => {
  for (const broken of [
    { ...PINNED, rows_sha256: undefined },
    { ...PINNED, rows_sha256: "abc123" },
    { ...PINNED, vectors_sha256: "g".repeat(64) },
  ]) {
    const verdict = compareCorpusPin(PINNED, broken);
    assert.equal(verdict.relation, "incomparable");
    assert.equal(verdict.action, "pin-required");
    assert.equal(verdict.exitCode, 2);
    assert.equal(verdict.dataIdentical, false);
    assert.ok(verdict.unreadableFields.length > 0);
    assert.equal(verdict.observedDigest, null);
  }
  assert.equal(isPinnedDigest("abc123"), false);
  assert.equal(isPinnedDigest("A".repeat(64)), true, "uppercase hex is the same 32 bytes");
});

test("the pin digest ignores key order and capitalization, and follows only the data", () => {
  const reordered = {
    rows_sha256: PINNED.rows_sha256,
    head: "de36cfd",
    vectors_sha256: PINNED.vectors_sha256,
    manifest_sha256: PINNED.manifest_sha256,
  };
  const upper = Object.fromEntries(
    Object.entries(PINNED).map(([key, value]) => [key, key === "head" ? value : value.toUpperCase()]),
  );
  assert.equal(pinDigest(reordered), pinDigest(PINNED));
  assert.equal(pinDigest(upper), pinDigest(PINNED));
  assert.equal(pinDigest({ ...PINNED, rows_sha256: "0".repeat(64) }) === pinDigest(PINNED), false);
  assert.deepEqual(readCorpusPin(PINNED), { ...PINNED, head: PINNED.head, release: null, releaseProblem: null, anchor: null, anchorProblem: null });
});

test("the CLI carries the rule end to end: exit 0 on a refresh, 1 on a break, 2 on garbage", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-corpus-pin-"));
  try {
    const pinnedPath = join(dir, "pinned.json");
    const movedHeadPath = join(dir, "observed-head.json");
    const movedDataPath = join(dir, "observed-data.json");
    const brokenPath = join(dir, "observed-broken.json");

    writeFileSync(pinnedPath, JSON.stringify({ verification: { corpus: PINNED } }, null, 2));
    writeFileSync(movedHeadPath, JSON.stringify(withHead("de36cfd"), null, 2));
    writeFileSync(movedDataPath, JSON.stringify({ ...PINNED, head: "de36cfd", rows_sha256: "1".repeat(64) }, null, 2));
    writeFileSync(brokenPath, JSON.stringify({ ...PINNED, rows_sha256: null }, null, 2));

    const run = (observed) =>
      spawnSync(process.execPath, [CLI, "--pinned", pinnedPath, "--observed", observed, "--json"], {
        cwd: REPO,
        encoding: "utf8",
      });

    const refresh = run(movedHeadPath);
    assert.equal(refresh.status, 0, refresh.stderr);
    const refreshVerdict = JSON.parse(refresh.stdout);
    assert.equal(refreshVerdict.relation, "head-moved-data-identical");
    assert.equal(refreshVerdict.observedDigest, refreshVerdict.pinnedDigest);

    const broken = run(movedDataPath);
    assert.equal(broken.status, 1, broken.stderr);
    assert.equal(JSON.parse(broken.stdout).relation, "data-changed");

    const garbage = run(brokenPath);
    assert.equal(garbage.status, 2, garbage.stderr);
    assert.equal(JSON.parse(garbage.stdout).relation, "incomparable");

    // `--release` stamps the observed record, so a release move is checkable
    // against a file that does not carry one.
    writeFileSync(pinnedPath, JSON.stringify({ ...PINNED, release: "tag:v1.0.0:signed" }, null, 2));
    const released = spawnSync(
      process.execPath,
      [CLI, "--pinned", pinnedPath, "--observed", movedHeadPath, "--release", "tag:v1.0.1:signed", "--json"],
      { cwd: REPO, encoding: "utf8" },
    );
    assert.equal(released.status, 1, released.stderr);
    const releasedVerdict = JSON.parse(released.stdout);
    assert.equal(releasedVerdict.relation, "release-changed");
    assert.equal(releasedVerdict.requiresReplay, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every verdict prints its limit: bytes, not history", () => {
  const verdict = compareCorpusPin(PINNED, withHead("de36cfd"));
  assert.ok(verdict.limits.some((limit) => /descends/.test(limit)));
  assert.ok(verdict.limits.some((limit) => /network/i.test(limit)));
  assert.equal(Object.isFrozen(verdict), true);
});

// ── The second dimension: the release a corpus declares ──
//
// Bytes and release answer different questions. A signed tag or a release DOI
// names the version a corpus claims to be, and two byte-identical observations
// can sit on either side of a release boundary. So the pin identity covers both:
// the head still cannot move it, and the release must.

const RELEASED = Object.freeze({ ...PINNED, release: "tag:v1.0.0:signed" });
const RELEASED_NEXT = Object.freeze({ ...PINNED, release: "tag:v1.0.1:signed" });

test("a new release is a new pin even when every vector is byte-identical", () => {
  const verdict = compareCorpusPin(RELEASED, RELEASED_NEXT);
  assert.equal(verdict.relation, "release-changed");
  assert.equal(verdict.action, "repin");
  assert.equal(verdict.exitCode, 1);
  assert.equal(verdict.requiresReplay, false, "no vector moved, so no replay is demanded");
  assert.equal(verdict.dataIdentical, true);
  assert.equal(verdict.releaseChanged, true);
  assert.equal(verdict.pinnedRelease, "tag:v1.0.0:signed");
  assert.equal(verdict.observedRelease, "tag:v1.0.1:signed");
  assert.notEqual(pinDigest(RELEASED_NEXT), pinDigest(RELEASED));
  assert.match(formatCorpusPinVerdict(verdict), /tag:v1\.0\.0:signed → tag:v1\.0\.1:signed/);
});

test("a head move still cannot move the pin, release or no release", () => {
  assert.equal(pinDigest(withHead("de36cfd", RELEASED)), pinDigest(RELEASED));
  const moved = compareCorpusPin(RELEASED, withHead("de36cfd", RELEASED));
  assert.equal(moved.relation, "head-moved-data-identical");
  assert.equal(moved.exitCode, 0);
  assert.equal(moved.releaseChanged, false);
  assert.equal(compareCorpusPin(PINNED, withHead("de36cfd")).pinnedRelease, null);
});

test("control: a release that cannot be read is incomparable, never silently none", () => {
  for (const broken of ["tag:", "branch:main", 42, { kind: "doi" }, { kind: "tag", id: "v1", signed: "yes" }]) {
    const verdict = compareCorpusPin(PINNED, { ...PINNED, release: broken });
    assert.equal(verdict.relation, "incomparable");
    assert.equal(verdict.exitCode, 2);
    assert.ok(verdict.unreadableFields.includes("release"));
    assert.ok(verdict.reasons.some((reason) => reason.includes("release")));
  }
});

test("control: data outranks release, and a tag is not a DOI", () => {
  const both = compareCorpusPin(RELEASED, { ...RELEASED_NEXT, rows_sha256: "1".repeat(64) });
  assert.equal(both.relation, "data-changed");
  assert.equal(both.requiresReplay, true);
  assert.deepEqual([...both.movedFields], ["rows_sha256"]);

  const doi = { ...PINNED, release: "doi:10.5281/zenodo.24618874" };
  assert.equal(compareCorpusPin(RELEASED, doi).relation, "release-changed");
  // DOI ids are case-insensitive; a tag id is not folded.
  assert.equal(compareCorpusPin(doi, { ...PINNED, release: "DOI:10.5281/zenodo.24618874" }).relation, "unchanged");
  assert.deepEqual([...CORPUS_PIN_RELEASE_KINDS], ["tag", "doi"]);
});

test("the release rule answers on its own: canonical form, a move, and garbage", () => {
  assert.equal(compareCorpusRelease("tag:v1.0.0", "tag:v1.0.0:unsigned").relation, "unchanged");
  assert.equal(compareCorpusRelease("tag:v1.0.0", "tag:v1.0.0:unsigned").exitCode, 0);

  const moved = compareCorpusRelease({ release: "tag:v1.0.0:signed" }, { release: "doi:10.5281/zenodo.24618874" });
  assert.equal(moved.relation, "release-changed");
  assert.equal(moved.action, "repin");
  assert.equal(moved.exitCode, 1);
  assert.equal(moved.pinnedRelease, "tag:v1.0.0:signed");
  assert.equal(moved.observedRelease, "doi:10.5281/zenodo.24618874");
  assert.ok(moved.limits.some((limit) => /signature/.test(limit)));

  const garbage = compareCorpusRelease("tag:v1", "branch:main");
  assert.equal(garbage.relation, "incomparable");
  assert.equal(garbage.exitCode, 2);
  assert.ok(garbage.reasons.some((reason) => reason.includes("branch")));
});

test("the release command is real: canonical line, move, and garbage each by exit code", () => {
  const RELEASE_CLI = join(REPO, "scripts", "corpus-release.mjs");
  const runRelease = (...args) => spawnSync(process.execPath, [RELEASE_CLI, ...args, "--json"], { cwd: REPO, encoding: "utf8" });

  const readable = runRelease("--release", "tag:v1.2.3:signed");
  assert.equal(readable.status, 0, readable.stderr);
  assert.equal(JSON.parse(readable.stdout).release, "tag:v1.2.3:signed");

  const moved = runRelease("--pinned", "tag:v1.2.3:signed", "--observed", "tag:v1.2.4:signed");
  assert.equal(moved.status, 1, moved.stderr);
  assert.equal(JSON.parse(moved.stdout).relation, "release-changed");

  const garbage = runRelease("--release", "v1.2.3");
  assert.equal(garbage.status, 2, garbage.stderr);
  assert.equal(JSON.parse(garbage.stdout).relation, "incomparable");
});

// ── CG-CITE/1 ──
//
// The two corpora here are the ones the SEP #329 thread actually contains, and
// they are hashed under two different rules. Every value below is QUOTED from
// that thread and its public records — this tree vendors neither corpus.

const DIVERGENCE_CORPUS = Object.freeze({
  id: "verifier-divergence-corpus",
  algorithm: "sha256-file",
  digest: "0c5174620a193e172937fe278ea84cbc14d89129d1d58c2503020c6cb9600a04",
  scope: null,
  source: "Zenodo DOI 10.5281/zenodo.24618874, head cf47361 (quoted from SEP #329)",
});

const AER1_CORPUS = Object.freeze({
  id: "aer1-kit-corpus",
  algorithm: "manifest-path-nul-sha256",
  digest: "4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2",
  scope: "draft-zambo-aer1-26",
  source: "zambo.dev/aer1/corpus.json, evaluated_set_digest cited by scope (quoted from SEP #329)",
});

const REGISTRY = Object.freeze([DIVERGENCE_CORPUS, AER1_CORPUS]);

const citationOf = (corpus, overrides = {}) => ({ corpus: corpus.id, algorithm: corpus.algorithm, digest: corpus.digest, scope: corpus.scope, ...overrides });

test("both real citations are identified, each by its own corpus and algorithm", () => {
  assert.equal(CORPUS_CITATION_SCHEMA, "CG-CITE/1");
  assert.deepEqual([...CORPUS_DIGEST_ALGORITHMS], ["sha256-file", "manifest-path-nul-sha256"]);
  assert.ok(CORPUS_CITATION_RELATIONS.includes("algorithm-mismatch"));

  const divergence = citationVerdict(citationOf(DIVERGENCE_CORPUS), REGISTRY);
  assert.equal(divergence.relation, "identified");
  assert.equal(divergence.identified, true);
  assert.equal(divergence.citation.algorithm, "sha256-file");

  const aer1 = citationVerdict(citationOf(AER1_CORPUS), REGISTRY);
  assert.equal(aer1.relation, "identified");
  assert.equal(aer1.citation.scope, "draft-zambo-aer1-26");
  assert.match(formatCitationVerdict(aer1), /manifest-path-nul-sha256/);
});

test("control: a digest quoted under another corpus's algorithm is refused, not compared", () => {
  // The exact cross-citation the thread warns about: same string shape, two rules.
  const crossed = citationVerdict(citationOf(AER1_CORPUS, { algorithm: "sha256-file" }), REGISTRY);
  assert.equal(crossed.relation, "algorithm-mismatch");
  assert.equal(crossed.identified, false);
  assert.ok(crossed.reasons.some((reason) => reason.includes("not convertible")));

  const swapped = citationVerdict(
    { corpus: AER1_CORPUS.id, algorithm: AER1_CORPUS.algorithm, digest: DIVERGENCE_CORPUS.digest, scope: AER1_CORPUS.scope },
    REGISTRY,
  );
  assert.equal(swapped.relation, "digest-mismatch");
  assert.equal(swapped.identified, false);
});

test("control: a citation without an algorithm is not identified", () => {
  const bare = citationVerdict({ corpus: AER1_CORPUS.id, digest: AER1_CORPUS.digest }, REGISTRY);
  assert.equal(bare.relation, "algorithm-missing");
  assert.equal(bare.identified, false);
  assert.equal(bare.citation.algorithm, null);

  const foreign = citationVerdict(citationOf(AER1_CORPUS, { algorithm: "blake3-256" }), REGISTRY);
  assert.equal(foreign.relation, "algorithm-unknown");
});

test("control: an unknown corpus is never a pass, and a malformed digest is named", () => {
  const unknown = citationVerdict({ corpus: "some-other-corpus", algorithm: "sha256-file", digest: DIVERGENCE_CORPUS.digest }, REGISTRY);
  assert.equal(unknown.relation, "unknown-corpus");
  assert.equal(unknown.identified, false);
  assert.equal(unknown.registered, null);

  const malformed = citationVerdict(citationOf(DIVERGENCE_CORPUS, { digest: "abc123" }), REGISTRY);
  assert.equal(malformed.relation, "malformed-digest");
  assert.equal(malformed.identified, false);
});

test("control: a scoped digest cited without its scope does not identify what was checked", () => {
  const unscoped = citationVerdict(citationOf(AER1_CORPUS, { scope: null }), REGISTRY);
  assert.equal(unscoped.relation, "scope-mismatch");
  assert.equal(unscoped.identified, false);
  assert.ok(unscoped.reasons.some((reason) => reason.includes("draft-zambo-aer1-26")));
  assert.ok(unscoped.limits.some((limit) => /never that the corpus is correct/.test(limit)));
});

test("the citation mode is runnable: 0 when identified, 2 when refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-corpus-cite-"));
  try {
    const registryPath = join(dir, "registry.json");
    const identifiedPath = join(dir, "identified.json");
    const refusedPath = join(dir, "refused.json");

    writeFileSync(registryPath, JSON.stringify({ corpora: REGISTRY }, null, 2));
    writeFileSync(identifiedPath, JSON.stringify(citationOf(AER1_CORPUS), null, 2));
    writeFileSync(refusedPath, JSON.stringify(citationOf(AER1_CORPUS, { algorithm: "sha256-file" }), null, 2));

    const run = (citation, extra = ["--json"]) =>
      spawnSync(process.execPath, [CLI, "--citation", citation, "--registry", registryPath, ...extra], {
        cwd: REPO,
        encoding: "utf8",
      });

    const identified = run(identifiedPath);
    assert.equal(identified.status, 0, identified.stderr);
    const identifiedVerdict = JSON.parse(identified.stdout);
    assert.equal(identifiedVerdict.relation, "identified");
    assert.equal(identifiedVerdict.exitCode, 0);
    assert.equal(identifiedVerdict.action, "none");

    const refused = run(refusedPath);
    assert.equal(refused.status, 2, refused.stderr);
    const refusedVerdict = JSON.parse(refused.stdout);
    assert.equal(refusedVerdict.relation, "algorithm-mismatch");
    assert.equal(refusedVerdict.exitCode, 2);
    assert.equal(refusedVerdict.action, "refuse");
    // A refused citation is a named relation, never a vague failure.
    assert.ok(refusedVerdict.reasons.some((reason) => reason.includes("not convertible")));

    // Inline JSON is accepted, and the human form states the exit it used.
    const inline = run(JSON.stringify(citationOf(DIVERGENCE_CORPUS)), []);
    assert.equal(inline.status, 0, inline.stderr);
    assert.match(inline.stdout, /exit\s+0 \(identified\)/);

    // An unreadable citation is 2, not an accidental pass.
    const unreadable = run("{not json");
    assert.equal(unreadable.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the anchor mode is runnable: 0 match, 1 stale, 2 unresolvable", () => {
  const PIN_ANCHOR = Object.freeze({
    kind: "zenodo-version-doi",
    doi: "10.5281/zenodo.24513883",
    record_id: 24513883,
    version: "1.6.1",
    evaluated_set_digest: "sha256:4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2",
  });
  const PREVIOUS_ANCHOR = Object.freeze({
    ...PIN_ANCHOR,
    doi: "10.5281/zenodo.23677115",
    record_id: 23677115,
    version: "1.5.7",
    evaluated_set_digest: "sha256:60bf73f325793e16843370cfa24903bb0d017525cb297e42bebc35857e2db0d2",
  });

  const dir = mkdtempSync(join(tmpdir(), "cg-corpus-anchor-"));
  try {
    const pinnedPath = join(dir, "pinned.json");
    const samePath = join(dir, "resolved.json");
    const stalePath = join(dir, "stale.json");
    const emptyPath = join(dir, "empty.json");

    writeFileSync(pinnedPath, JSON.stringify({ anchor: PIN_ANCHOR }, null, 2));
    writeFileSync(samePath, JSON.stringify(PIN_ANCHOR, null, 2));
    writeFileSync(stalePath, JSON.stringify(PREVIOUS_ANCHOR, null, 2));
    writeFileSync(emptyPath, JSON.stringify({}, null, 2));

    const run = (resolved, extra = ["--json"]) =>
      spawnSync(process.execPath, [CLI, "--anchor", pinnedPath, "--resolved", resolved, ...extra], {
        cwd: REPO,
        encoding: "utf8",
      });

    const matched = run(samePath);
    assert.equal(matched.status, 0, matched.stderr);
    const matchedVerdict = JSON.parse(matched.stdout);
    assert.equal(matchedVerdict.relation, "anchor-matches");
    assert.equal(matchedVerdict.exitCode, 0);
    assert.equal(matchedVerdict.action, "none");
    assert.equal(matchedVerdict.doi, PIN_ANCHOR.doi);
    assert.equal(matchedVerdict.evaluated_set_digest, PIN_ANCHOR.evaluated_set_digest);

    const stale = run(stalePath);
    assert.equal(stale.status, 1, stale.stderr);
    const staleVerdict = JSON.parse(stale.stdout);
    assert.equal(staleVerdict.relation, "anchor-stale");
    assert.equal(staleVerdict.exitCode, 1);
    assert.equal(staleVerdict.action, "refresh-anchor");

    // No second side, and a malformed pin anchor, are both unresolvable — 2.
    const empty = run(emptyPath);
    assert.equal(empty.status, 2, empty.stderr);
    assert.equal(JSON.parse(empty.stdout).relation, "anchor-unresolvable");

    const malformed = spawnSync(
      process.execPath,
      [CLI, "--anchor", JSON.stringify({ ...PIN_ANCHOR, doi: "not-a-doi" }), "--resolved", samePath, "--json"],
      { cwd: REPO, encoding: "utf8" },
    );
    assert.equal(malformed.status, 2, malformed.stderr);
    assert.equal(JSON.parse(malformed.stdout).relation, "anchor-unresolvable");

    // The human form states the exit it used.
    const human = run(samePath, []);
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /exit\s+0 \(anchor-matches\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The release switch. Zambo's rule on #175: a stale anchor must not move a
 * compare, because no byte moved; but at release the pin is published, so a
 * stale anchor ships a citation that names a version it no longer means, and an
 * unresolvable one ships an unobserved claim. Strict there, report-only here.
 */
test("a stale anchor stands in a compare and blocks a release", () => {
  const PIN_ANCHOR = Object.freeze({
    kind: "zenodo-version-doi",
    doi: "10.5281/zenodo.24513883",
    record_id: 24513883,
    version: "1.6.1",
    evaluated_set_digest: "sha256:4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2",
  });
  const PREVIOUS_ANCHOR = Object.freeze({
    ...PIN_ANCHOR,
    doi: "10.5281/zenodo.23677115",
    record_id: 23677115,
    version: "1.5.7",
    evaluated_set_digest: "sha256:60bf73f325793e16843370cfa24903bb0d017525cb297e42bebc35857e2db0d2",
  });

  const pinned = { ...PINNED, anchor: PIN_ANCHOR };
  const stale = { ...PINNED, anchor: PREVIOUS_ANCHOR };

  const compared = compareCorpusPin(pinned, stale);
  assert.equal(compared.relation, "unchanged");
  assert.equal(compared.exitCode, 0);
  assert.equal(compared.requiresReplay, false);
  assert.equal(compared.anchor.relation, "anchor-stale");
  assert.deepEqual(compared.anchorGate, { active: false, blocked: false, reason: null });

  const gated = compareCorpusPin(pinned, stale, { anchorGate: true });
  assert.equal(gated.relation, "anchor-stale");
  assert.equal(gated.action, "refresh-anchor");
  assert.equal(gated.exitCode, 1);
  assert.equal(gated.requiresReplay, false);
  assert.deepEqual(gated.anchorGate, { active: true, blocked: true, reason: "anchor-stale" });
  assert.ok(gated.reasons.some((reason) => reason.includes("release gate")));

  const matched = compareCorpusPin(pinned, { ...PINNED, anchor: PIN_ANCHOR }, { anchorGate: true });
  assert.equal(matched.relation, "unchanged");
  assert.equal(matched.exitCode, 0);
  assert.equal(matched.anchorGate.blocked, false);
});

test("an unresolvable anchor is an incomparable release, never a pass and never a repin", () => {
  const PIN_ANCHOR = Object.freeze({
    kind: "zenodo-version-doi",
    doi: "10.5281/zenodo.24513883",
    record_id: 24513883,
    version: "1.6.1",
    evaluated_set_digest: "sha256:4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2",
  });
  const pinned = { ...PINNED, anchor: PIN_ANCHOR };
  const noAnchor = { ...PINNED };

  const gated = compareCorpusPin(pinned, noAnchor, { anchorGate: true });
  assert.equal(gated.relation, "anchor-unresolvable");
  assert.equal(gated.action, "pin-required");
  assert.equal(gated.exitCode, 2);
  assert.equal(gated.requiresReplay, false);
  assert.ok(gated.reasons.some((reason) => reason.includes("no honest no-observation state")));

  // Report-only: the same absence leaves a compare standing.
  const compared = compareCorpusPin(pinned, noAnchor);
  assert.equal(compared.relation, "unchanged");
  assert.equal(compared.exitCode, 0);
});

test("the release gate never relabels a moved byte as an anchor problem", () => {
  const PIN_ANCHOR = Object.freeze({
    kind: "zenodo-version-doi",
    doi: "10.5281/zenodo.24513883",
    record_id: 24513883,
    version: "1.6.1",
    evaluated_set_digest: "sha256:4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2",
  });
  const gated = compareCorpusPin(
    { ...PINNED, anchor: PIN_ANCHOR },
    { ...PINNED, rows_sha256: "0".repeat(64) },
    { anchorGate: true },
  );
  assert.equal(gated.relation, "data-changed");
  assert.equal(gated.exitCode, 1);
  assert.equal(gated.requiresReplay, true);
  assert.equal(gated.anchorGate.blocked, false);
});

test("the CLI's --release-anchor is the switch, and leaving it off keeps the compare report-only", () => {
  const PIN_ANCHOR = Object.freeze({
    kind: "zenodo-version-doi",
    doi: "10.5281/zenodo.24513883",
    record_id: 24513883,
    version: "1.6.1",
    evaluated_set_digest: "sha256:4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2",
  });
  const PREVIOUS_ANCHOR = Object.freeze({
    ...PIN_ANCHOR,
    doi: "10.5281/zenodo.23677115",
    record_id: 23677115,
    version: "1.5.7",
    evaluated_set_digest: "sha256:60bf73f325793e16843370cfa24903bb0d017525cb297e42bebc35857e2db0d2",
  });

  const dir = mkdtempSync(join(tmpdir(), "cg-corpus-release-anchor-"));
  try {
    const pinnedPath = join(dir, "pinned.json");
    const stalePath = join(dir, "stale.json");
    writeFileSync(pinnedPath, JSON.stringify({ ...PINNED, anchor: PIN_ANCHOR }, null, 2));
    writeFileSync(stalePath, JSON.stringify({ ...PINNED, anchor: PREVIOUS_ANCHOR }, null, 2));

    const compare = spawnSync(process.execPath, [CLI, "--pinned", pinnedPath, "--observed", stalePath, "--json"], {
      cwd: REPO,
      encoding: "utf8",
    });
    assert.equal(compare.status, 0, compare.stderr);
    assert.equal(JSON.parse(compare.stdout).relation, "unchanged");

    const release = spawnSync(
      process.execPath,
      [CLI, "--pinned", pinnedPath, "--observed", stalePath, "--release-anchor", "--json"],
      { cwd: REPO, encoding: "utf8" },
    );
    assert.equal(release.status, 1, release.stderr);
    const verdict = JSON.parse(release.stdout);
    assert.equal(verdict.relation, "anchor-stale");
    assert.equal(verdict.anchorGate.blocked, true);

    const failed = spawnSync(
      process.execPath,
      [CLI, "--pinned", pinnedPath, "--observed", stalePath, "--release-anchor", "--anchor-check-failed", "--json"],
      { cwd: REPO, encoding: "utf8" },
    );
    assert.equal(failed.status, 2, failed.stderr);
    assert.equal(JSON.parse(failed.stdout).relation, "anchor-check-failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Zambo's follow-up on #175: a resolution call that failed is its own fact.
 * Folding it into `anchor-unresolvable` would blame the citation for the
 * resolver's outage, so the state is named `anchor-check-failed` in both
 * contexts. At release that state costs an exit 2 and a `retry-check` action,
 * not a repin and not an anchor refresh.
 */
test("a failed anchor check is its own release reason, not an unresolvable anchor", () => {
  const PIN_ANCHOR = Object.freeze({
    kind: "zenodo-version-doi",
    doi: "10.5281/zenodo.24513883",
    record_id: 24513883,
    version: "1.6.1",
    evaluated_set_digest: "sha256:4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2",
  });
  const pinned = { ...PINNED, anchor: PIN_ANCHOR };
  // The resolver call failed: no observation came back, the pin is untouched.
  const noObservation = { ...PINNED };

  const gated = compareCorpusPin(pinned, noObservation, { anchorGate: true, anchorCheckFailed: true });
  assert.equal(gated.relation, "anchor-check-failed");
  assert.equal(gated.action, "retry-check");
  assert.equal(gated.exitCode, 2);
  assert.equal(gated.requiresReplay, false);
  assert.equal(gated.anchorGate.reason, "anchor-check-failed");
  assert.ok(gated.reasons.some((reason) => reason.includes("never completed")));
  assert.ok(!gated.reasons.some((reason) => reason.includes("no honest no-observation state")));

  // Same facts, gate off: the compare still stands and the failure is not a verdict.
  const compared = compareCorpusPin(pinned, noObservation, { anchorCheckFailed: true });
  assert.equal(compared.relation, "unchanged");
  assert.equal(compared.exitCode, 0);
  assert.equal(compared.anchorGate.blocked, false);
});

test("a failed check never invents an anchor to blame", () => {
  // Nothing readable to resolve: the honest answer stays unresolvable.
  const noPinAnchor = { ...PINNED };
  const gated = compareCorpusPin(noPinAnchor, { ...PINNED }, { anchorGate: true, anchorCheckFailed: true });
  assert.equal(gated.relation, "anchor-unresolvable");
  assert.equal(gated.action, "pin-required");
  assert.equal(gated.exitCode, 2);
  assert.equal(gated.anchorGate.reason, gated.relation);
  assert.ok(gated.reasons.some((reason) => reason.includes("no honest no-observation state")));
  assert.ok(!gated.reasons.some((reason) => reason.includes("never completed")));
});
