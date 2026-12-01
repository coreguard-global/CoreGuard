/**
 * corpus-pin.mjs — CG-CORPUS-PIN/1: what a corpus head or release move does to a pin.
 *
 * A verifier stack pin names a fixed-vector corpus by head, by the SHA-256 of
 * the data files it was replayed against, and by the release it claims to be.
 * Corpora move: a repository gains a README paragraph, a CI file, a tag. If
 * every head move invalidated the pin, the pin would be a fact about a hosting
 * provider rather than about bytes, and every downstream re-verification would
 * be forced by a commit that changed no vector.
 *
 * So the pin is addressed by its DATA and its RELEASE, not by its head.
 * `pinDigest` covers the three data digests and the release identity (a signed
 * tag or a release DOI) and deliberately excludes `head`; two observations of
 * the same bytes at different heads therefore produce the same pin digest, and
 * the refresh is an annotation rather than a new pin. The release is the
 * opposite dimension: two byte-identical observations on either side of a
 * release boundary are two different pins, because the pin names a version and
 * not only a byte string.
 *
 * A third value sits beside those two without joining the digest: an ANCHOR,
 * the version DOI of the kit a corpus replays. It is reported as its own
 * relation (`anchor-matches`, `anchor-stale`, `anchor-unresolvable`) because a
 * stale anchor moves no byte and must not read as a repin. The caller resolves
 * the DOI; this module never fetches, so the anchor is compared as values.
 * A failed resolution is a verdict about the attempt, not the anchor: it is
 * named `anchor-check-failed` and never replaces an unresolvable pin.
 *
 * Five relations, and the failure they exist to prevent:
 *
 *   unchanged                  same head, same data, same release         exit 0
 *   head-moved-data-identical  new head, same manifest/vectors/rows       exit 0
 *   release-changed            new release, same bytes                    exit 1
 *   data-changed               any pinned digest moved                    exit 1
 *   incomparable               a digest or release is missing/malformed   exit 2
 *
 * The honest limit is printed with every verdict: this reads bytes, not
 * history. It can say the data is identical; it cannot say the observed head
 * descends from the pinned one, because that requires a history this module
 * never fetches. A rewind and a fast-forward look the same here, on purpose.
 * It also cannot say a tag is signed by whom it claims: a release is the
 * caller's declaration, and verifying a signature needs keys this module never
 * holds.
 *
 * The same discipline one level up is CG-CITE/1, below: a pin identifies bytes,
 * and a *citation* of those bytes identifies a corpus, an algorithm and a scope.
 * A digest quoted without its algorithm is a string, not evidence.
 *
 * No network, no clock, no filesystem in this module.
 */

import { createHash } from "node:crypto";

export const CORPUS_PIN_SCHEMA = "CG-CORPUS-PIN/1";

/**
 * The fields that identify the data of a pin. `head` is absent on purpose:
 * adding it here would make every unrelated commit a pin break.
 */
export const CORPUS_PIN_DATA_FIELDS = Object.freeze([
  "manifest_sha256",
  "vectors_sha256",
  "rows_sha256",
]);

/**
 * The release identities a pin can name. A `tag` is a repository tag, marked
 * `signed` when the corpus project signed it. A `doi` is a release DOI, which
 * is already an immutable, citable identifier — it is never `signed` itself.
 */
export const CORPUS_PIN_RELEASE_KINDS = Object.freeze(["tag", "doi"]);

/** The anchor is a second identity beside the pin, not an input to its digest. */
export const CORPUS_PIN_ANCHOR_RELATIONS = Object.freeze([
  "anchor-matches",
  "anchor-stale",
  "anchor-unresolvable",
]);

export const CORPUS_PIN_ANCHOR_KINDS = Object.freeze(["zenodo-version-doi"]);

export const CORPUS_PIN_RELATIONS = Object.freeze([
  "unchanged",
  "head-moved-data-identical",
  "release-changed",
  "data-changed",
  "incomparable",
  // The release gate can produce these three. The names are the states, not
  // the consequences: at publishing time they fail with an exit and an action,
  // while a compare reports the same anchor states and stands.
  "anchor-stale",
  "anchor-unresolvable",
  "anchor-check-failed",
]);

const HEX64 = /^[0-9a-f]{64}$/;
const HEAD = /^[0-9a-f]{7,40}$/;
const TAG_ID = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const DOI_ID = /^10\.[0-9]{4,9}\/\S{2,}$/;
const TAGGED_SHA256 = /^(?:sha256:)?([0-9a-fA-F]{64})$/;

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** A digest is usable only as 64 hex characters; case is normalized, not judged. */
export function isPinnedDigest(value) {
  return typeof value === "string" && HEX64.test(value.trim().toLowerCase());
}

/**
 * Read a release identity from a declared value.
 *
 * Accepted forms, all reduced to one canonical string:
 *   "tag:v1.2.3"            -> tag:v1.2.3:unsigned
 *   "tag:v1.2.3:signed"     -> tag:v1.2.3:signed
 *   "doi:10.5281/zenodo.1"  -> doi:10.5281/zenodo.1
 *   {kind, id, signed?}     -> the same canonical strings
 *
 * A declared release that cannot be read is a problem, not an absence: folding
 * a typo into "no release" would silently compare an unreleased pin with a
 * released one and call them identical. Tag ids keep their case (a tag name is
 * a literal); DOI ids are case-folded, because a DOI is case-insensitive.
 */
export function parseCorpusRelease(value) {
  if (value === undefined || value === null) return Object.freeze({ release: null, line: null, problem: null });

  let kind;
  let id;
  let signed = false;

  if (typeof value === "string") {
    const text = value.trim();
    const colon = text.indexOf(":");
    if (colon <= 0) {
      return Object.freeze({ release: null, line: null, problem: `release ${JSON.stringify(value)} names no kind (expected tag:<id> or doi:<id>)` });
    }
    kind = text.slice(0, colon).trim().toLowerCase();
    let rest = text.slice(colon + 1).trim();
    if (kind === "tag") {
      const match = /^(.*?):(signed|unsigned)$/.exec(rest);
      if (match) {
        rest = match[1].trim();
        signed = match[2] === "signed";
      }
    }
    id = rest;
  } else if (typeof value === "object" && !Array.isArray(value)) {
    kind = typeof value.kind === "string" ? value.kind.trim().toLowerCase() : null;
    id = typeof value.id === "string" ? value.id.trim() : null;
    if (value.signed !== undefined) {
      if (typeof value.signed !== "boolean") {
        return Object.freeze({ release: null, line: null, problem: "release.signed must be a boolean when present" });
      }
      signed = value.signed;
    }
  } else {
    return Object.freeze({ release: null, line: null, problem: `release must be a string or an object, got ${typeof value}` });
  }

  if (!CORPUS_PIN_RELEASE_KINDS.includes(kind)) {
    return Object.freeze({
      release: null,
      line: null,
      problem: `release kind ${JSON.stringify(kind)} is not one this build can compare (known: ${CORPUS_PIN_RELEASE_KINDS.join(", ")})`,
    });
  }
  if (typeof id !== "string" || id === "") {
    return Object.freeze({ release: null, line: null, problem: `release of kind ${kind} names no id` });
  }
  if (kind === "tag") {
    if (!TAG_ID.test(id)) {
      return Object.freeze({ release: null, line: null, problem: `tag id ${JSON.stringify(id)} is not a usable tag name` });
    }
  } else {
    if (signed) {
      return Object.freeze({ release: null, line: null, problem: "a DOI is not a signature; signed is only meaningful for a tag" });
    }
    id = id.toLowerCase();
    if (!DOI_ID.test(id)) {
      return Object.freeze({ release: null, line: null, problem: `DOI ${JSON.stringify(id)} is not shaped like 10.<registrant>/<suffix>` });
    }
  }

  const line = kind === "tag" ? `tag:${id}:${signed ? "signed" : "unsigned"}` : `doi:${id}`;
  return Object.freeze({ release: Object.freeze({ kind, id, signed }), line, problem: null });
}

/**
 * Read the anchor a pin states: the version DOI of the kit its rows replay.
 *
 * Both the DOI and the record it is expected to resolve to are values the pin
 * carries, so a resolution can be compared without this module going near the
 * network. The published digest is the kit's evaluated-set digest — the one
 * fact the record publishes about the data — never the corpus's own digests,
 * which the record does not contain.
 *
 * An anchor that cannot be read is a problem, not an absence, for the same
 * reason a malformed release is: folding it into "no anchor" would upgrade a
 * typo to a match.
 */
export function parseCorpusAnchor(value) {
  if (value === undefined || value === null) return Object.freeze({ anchor: null, problem: null });
  if (typeof value !== "object" || Array.isArray(value)) {
    return Object.freeze({ anchor: null, problem: `anchor must be an object, got ${typeof value}` });
  }

  const kind = typeof value.kind === "string" ? value.kind.trim().toLowerCase() : null;
  if (!CORPUS_PIN_ANCHOR_KINDS.includes(kind)) {
    return Object.freeze({
      anchor: null,
      problem: `anchor kind ${JSON.stringify(kind)} is not one this build can compare (known: ${CORPUS_PIN_ANCHOR_KINDS.join(", ")})`,
    });
  }

  const doi = typeof value.doi === "string" ? value.doi.trim().toLowerCase() : null;
  if (!doi || !DOI_ID.test(doi)) {
    return Object.freeze({ anchor: null, problem: `anchor doi ${JSON.stringify(value.doi)} is not shaped like 10.<registrant>/<suffix>` });
  }

  if (!Number.isInteger(value.record_id) || value.record_id <= 0) {
    return Object.freeze({ anchor: null, problem: "anchor.record_id must be a positive integer" });
  }

  const version = typeof value.version === "string" ? value.version.trim() : "";
  if (!version) return Object.freeze({ anchor: null, problem: "anchor.version must name the version the DOI resolves to" });

  const digest = typeof value.evaluated_set_digest === "string" ? TAGGED_SHA256.exec(value.evaluated_set_digest.trim()) : null;
  if (!digest) {
    return Object.freeze({ anchor: null, problem: "anchor.evaluated_set_digest must be sha256:<64 hex characters>" });
  }

  return Object.freeze({
    anchor: Object.freeze({
      kind,
      doi,
      record_id: value.record_id,
      version,
      evaluated_set_digest: `sha256:${digest[1].toLowerCase()}`,
    }),
    problem: null,
  });
}

/**
 * Read the pin fields out of a record. Accepts either the annex shape
 * (`{head, manifest_sha256, vectors_sha256, rows_sha256, release?, anchor?}`)
 * or a `verification.corpus` block that carries the same names.
 */
export function readCorpusPin(record) {
  const source = record && typeof record === "object" ? record : {};
  const pin = { head: typeof source.head === "string" ? source.head.trim().toLowerCase() : null };
  // Digests are normalized to lowercase hex: `AB` and `ab` are the same 32
  // bytes, and a pin that broke on capitalization would be a pin about typing.
  for (const field of CORPUS_PIN_DATA_FIELDS) {
    const value = source[field];
    pin[field] = typeof value === "string" ? value.trim().toLowerCase() : (value ?? null);
  }
  const release = parseCorpusRelease(source.release);
  pin.release = release.line;
  pin.releaseProblem = release.problem;
  const anchor = parseCorpusAnchor(source.anchor);
  pin.anchor = anchor.anchor;
  pin.anchorProblem = anchor.problem;
  return pin;
}

/**
 * The identity of a pin: a digest over the three data digests in a fixed order.
 * Key order in the input cannot move it, and `head` cannot move it either —
 * that is the whole rule, expressed as one function.
 *
 * Returns `null` when a field is missing or malformed, so a caller cannot
 * accidentally compare two unreadable pins and call them equal.
 */
export function pinDigest(pin) {
  const p = readCorpusPin(pin);
  for (const field of CORPUS_PIN_DATA_FIELDS) {
    if (!isPinnedDigest(p[field])) return null;
  }
  if (p.releaseProblem) return null;
  const canonical = [
    CORPUS_PIN_SCHEMA,
    ...CORPUS_PIN_DATA_FIELDS.map((field) => `${field}=${p[field]}`),
    // The release joins the canonical string only when it is declared, so a pin
    // minted before this dimension keeps the identity it was published with.
    // Dropping a declared release still changes the relation (`release-changed`)
    // even though the digest returns to its pre-release value: the digest is not
    // the only place the change is visible, and pretending otherwise would have
    // rewritten every pin that predates the dimension.
    ...(p.release ? [`release=${p.release}`] : []),
  ].join("\n");
  return sha256(canonical);
}

/**
 * Compare the anchor a pin states against the record the caller resolved.
 *
 * Values only: the DOI, the record it should resolve to, and the digest that
 * record publishes for its evaluated set. Nothing here can read a record, so
 * `anchor-unresolvable` covers all three ways the comparison has no second
 * side — no anchor on the pin, an unreadable anchor, or a resolution that came
 * back empty. It is deliberately not `data-changed`: no byte moved.
 */
function anchorRelation(pinned, observed) {
  const pinnedAnchor = pinned.anchor;
  const observedAnchor = observed.anchor;
  const reasons = [];
  let relation;

  if (pinned.anchorProblem) {
    relation = "anchor-unresolvable";
    reasons.push(`the pin's anchor cannot be read: ${pinned.anchorProblem}`);
  } else if (!pinnedAnchor) {
    relation = "anchor-unresolvable";
    reasons.push("the pin states no anchor, so there is nothing to resolve against");
  } else if (observed.anchorProblem) {
    relation = "anchor-unresolvable";
    reasons.push(`the resolved anchor cannot be read: ${observed.anchorProblem}`);
  } else if (!observedAnchor) {
    relation = "anchor-unresolvable";
    reasons.push(`the caller resolved ${pinnedAnchor.doi} and returned no record`);
  } else {
    const fields = ["doi", "record_id", "version", "evaluated_set_digest"];
    const drifted = fields.filter((field) => pinnedAnchor[field] !== observedAnchor[field]);
    if (drifted.length === 0) {
      relation = "anchor-matches";
      reasons.push(`the resolved record is ${pinnedAnchor.doi} as ${pinnedAnchor.version}, and its published digest is the one the pin states`);
    } else {
      relation = "anchor-stale";
      reasons.push(
        `the resolved record differs on ${drifted.join(", ")}: the pin states ${pinnedAnchor.doi} (${pinnedAnchor.version}), the observation is ${observedAnchor.doi} (${observedAnchor.version})`,
      );
    }
  }

  return { relation, reasons };
}

function compareAnchor(pinned, observed) {
  const { relation, reasons } = anchorRelation(pinned, observed);
  return Object.freeze({
    relation,
    doi: pinned.anchor?.doi ?? null,
    record_id: pinned.anchor?.record_id ?? null,
    version: pinned.anchor?.version ?? null,
    evaluated_set_digest: pinned.anchor?.evaluated_set_digest ?? null,
    pinned: pinned.anchor,
    observed: observed.anchor,
    reasons: Object.freeze(reasons),
  });
}

/**
 * Compare a pinned anchor with the record a caller resolved, on its own.
 *
 * This is the whole anchor question without a corpus record around it: does the
 * DOI the pin names still resolve to the record the pin expects, carrying the
 * digest the pin states? Inputs may be an anchor object, a record that carries
 * one under `.anchor`, or a string the caller has not parsed yet.
 *
 * The exit code is decided here, beside the rule, so the shell cannot disagree
 * with the library: 0 matches, 1 stale, 2 unresolvable. A stale anchor is not a
 * data change and never asks for a replay.
 */
export function compareCorpusAnchor(pinnedInput, resolvedInput) {
  const pick = (value) =>
    value && typeof value === "object" && !Array.isArray(value) && !("kind" in value) && "anchor" in value
      ? value.anchor
      : value;

  const pinned = parseCorpusAnchor(pick(pinnedInput));
  const resolved = parseCorpusAnchor(pick(resolvedInput));
  const { relation, reasons } = anchorRelation(pinned, resolved);
  const exitCode = relation === "anchor-matches" ? 0 : relation === "anchor-stale" ? 1 : 2;

  return Object.freeze({
    schema: CORPUS_PIN_SCHEMA,
    relation,
    exitCode,
    action: relation === "anchor-matches" ? "none" : relation === "anchor-stale" ? "refresh-anchor" : "pin-required",
    doi: pinned.anchor?.doi ?? null,
    version: pinned.anchor?.version ?? null,
    evaluated_set_digest: pinned.anchor?.evaluated_set_digest ?? null,
    pinned: pinned.anchor,
    resolved: resolved.anchor,
    reasons: Object.freeze(reasons),
    limits: Object.freeze([
      "Compares declared anchor values only: it does not fetch the DOI, the record or its files.",
      "A matching anchor says the pin names the record it claims, never that the corpus can be rebuilt from that record.",
    ]),
  });
}

/**
 * Compare a pinned corpus record against a fresh observation.
 *
 * `pinned` is the record a verifier already trusts; `observed` is what was just
 * read. Returns a frozen record with the relation, the per-field comparison, a
 * named action, and exit code 0 / 1 / 2 so a CI step can use it directly.
 *
 * `anchorGate` is the release switch, and it is off by default on purpose. At
 * release time the pin is published, so a stale anchor means the citation goes
 * out naming a version it no longer means, and an unresolvable anchor means
 * there is no honest "no observation" state to publish. Both fail there. In an
 * ordinary compare, a stale anchor moves no byte: it is reported in `anchor`
 * and the pin still stands with exit 0.
 *
 * `anchorCheckFailed` is the caller's third fact: the resolution call itself
 * failed. It blocks at release exactly like the other two, but for a different
 * reason — the check never ran, which is not the same fact as "there is no
 * anchor" and must not be written down as one. The state keeps one name in
 * both contexts (`anchor-check-failed`); the gate is what gives it a cost,
 * through its exit code and the `retry-check` action. It never fabricates an
 * anchor relation: without a readable anchor to resolve, it falls through to
 * `anchor-unresolvable`, because there was nothing to attempt.
 */
export function compareCorpusPin(
  pinnedInput,
  observedInput,
  { anchorGate = false, anchorCheckFailed = false } = {},
) {
  const pinned = readCorpusPin(pinnedInput);
  const observed = readCorpusPin(observedInput);

  const checks = CORPUS_PIN_DATA_FIELDS.map((field) => ({
    field,
    pinned: pinned[field],
    observed: observed[field],
    same: isPinnedDigest(pinned[field]) && pinned[field] === observed[field],
    readable: isPinnedDigest(pinned[field]) && isPinnedDigest(observed[field]),
  }));

  const pinnedDigest = pinDigest(pinned);
  const observedDigest = pinDigest(observed);
  const headMoved =
    typeof pinned.head === "string" &&
    typeof observed.head === "string" &&
    pinned.head.toLowerCase() !== observed.head.toLowerCase();

  // The second dimension. It is a comparison of declarations, not of bytes: a
  // release may move while every vector stays identical, and that is a new pin.
  const releaseChanged =
    !pinned.releaseProblem && !observed.releaseProblem && pinned.release !== observed.release;

  const anchorVerdict = compareAnchor(pinned, observed);

  const unreadable = checks.filter((check) => !check.readable).map((check) => check.field);
  const moved = checks.filter((check) => check.readable && !check.same).map((check) => check.field);
  if (pinned.releaseProblem) unreadable.push("release");
  if (observed.releaseProblem) unreadable.push("release");

  let relation;
  let action;
  let exitCode;
  let requiresReplay;

  if (pinnedDigest === null || observedDigest === null || unreadable.length > 0) {
    relation = "incomparable";
    action = "pin-required";
    exitCode = 2;
    requiresReplay = false;
  } else if (moved.length > 0) {
    relation = "data-changed";
    action = "repin";
    exitCode = 1;
    requiresReplay = true;
  } else if (releaseChanged) {
    relation = "release-changed";
    action = "repin";
    exitCode = 1;
    requiresReplay = false;
  } else if (headMoved) {
    relation = "head-moved-data-identical";
    action = "refresh";
    exitCode = 0;
    requiresReplay = false;
  } else {
    relation = "unchanged";
    action = "none";
    exitCode = 0;
    requiresReplay = false;
  }

  // The release gate: only an otherwise-standing pin is turned into a failure by
  // the anchor. A moved byte is already a repin, and reporting it as an anchor
  // problem would send the reader to the wrong fix.
  //
  // A failed check is its own reason. It blocks at release, and it exits 2 like
  // an unreadable anchor, but the record must not say "unresolvable": the pin
  // and the anchor may be perfectly readable, and the resolver simply did not
  // answer. A verdict about the attempt is not a verdict about the record.
  const checkFailed =
    anchorGate &&
    exitCode === 0 &&
    anchorCheckFailed === true &&
    pinned.anchor !== null &&
    !pinned.anchorProblem &&
    anchorVerdict.relation !== "anchor-matches";
  const anchorBlocked =
    anchorGate && exitCode === 0 && (checkFailed || anchorVerdict.relation !== "anchor-matches");
  if (anchorBlocked) {
    if (checkFailed) {
      relation = "anchor-check-failed";
      action = "retry-check";
    } else {
      relation = anchorVerdict.relation === "anchor-stale" ? "anchor-stale" : "anchor-unresolvable";
      action = anchorVerdict.relation === "anchor-stale" ? "refresh-anchor" : "pin-required";
    }
    exitCode = anchorVerdict.relation === "anchor-stale" && !checkFailed ? 1 : 2;
    requiresReplay = false;
  }

  const reasons = [];
  if (anchorBlocked) {
    reasons.push(
      checkFailed
        ? "release gate: the anchor check itself failed, so the release record must say the check never completed — retry before publishing, and do not record this as an unresolvable anchor"
        : anchorVerdict.relation === "anchor-stale"
          ? "release gate: the anchor is stale, so publishing this pin would cite a version it no longer means — refresh the anchor before release"
          : "release gate: the anchor cannot be resolved, and at release there is no honest no-observation state — resolve it before publishing",
    );
  }
  if (unreadable.length > 0) {
    const detail = [pinned.releaseProblem, observed.releaseProblem].filter(Boolean);
    reasons.push(
      `unreadable ${unreadable.includes("release") ? "field(s)" : "digest field(s)"}: ${unreadable.join(", ")} — a missing or malformed value is never a match${detail.length ? ` (${detail.join("; ")})` : ""}`,
    );
  }
  if (moved.length > 0) {
    reasons.push(`data digest(s) moved: ${moved.join(", ")} — the pinned bytes are not the observed bytes`);
  }
  if (relation === "release-changed") {
    reasons.push(
      `release moved: ${pinned.release ?? "(none)"} → ${observed.release ?? "(none)"} — every vector is byte-identical, but the pin names a different release, so the pin identity changes and a new pin is recorded without a replay`,
    );
  }
  if (relation === "head-moved-data-identical") {
    reasons.push(
      "the head moved and every pinned data digest is identical: the pin stands, the new head is recorded as a refresh, and no replay is required",
    );
  }
  if (relation === "unchanged") {
    reasons.push("same head and same data digests: nothing to refresh");
  }

  return Object.freeze({
    schema: CORPUS_PIN_SCHEMA,
    relation,
    action,
    exitCode,
    requiresReplay,
    headMoved,
    releaseChanged,
    anchor: anchorVerdict,
    anchorGate: Object.freeze({
      active: Boolean(anchorGate),
      blocked: anchorBlocked,
      reason: anchorBlocked ? relation : null,
    }),
    dataIdentical: moved.length === 0 && unreadable.length === 0,
    pinnedHead: pinned.head,
    observedHead: observed.head,
    pinnedRelease: pinned.release,
    observedRelease: observed.release,
    pinnedDigest: pinnedDigest === null ? null : `sha256:${pinnedDigest}`,
    observedDigest: observedDigest === null ? null : `sha256:${observedDigest}`,
    checks: Object.freeze(checks.map(Object.freeze)),
    movedFields: Object.freeze(moved),
    unreadableFields: Object.freeze(unreadable),
    reasons: Object.freeze(reasons),
    limits: Object.freeze([
      "Reads bytes, not history: this rule cannot say the observed head descends from the pinned one, so a rewind and a fast-forward compare alike.",
      "A release is the caller's declaration: this rule compares the name a pin claims, it does not verify that a tag is signed or that a DOI resolves to these bytes.",
      "An anchor is compared as values: the caller resolves the DOI and this module never fetches it. A matching anchor says the pin names the record it claims, never that the corpus can be rebuilt from that record.",
      "The anchor gate is a release switch, not a comparison rule: off by default so a stale anchor never reads as a repin, and on only where the pin is about to be published.",
      "No network and no clock: every value compared is the caller's, and nothing is fetched, refreshed or published here.",
      "A standing pin is a statement about the data it pinned, never about the corpus's correctness, completeness or endorsement.",
    ]),
  });
}

/**
 * Compare two release declarations on their own.
 *
 * `compareCorpusPin` answers the pin question and needs data digests to do it.
 * This answers the second dimension alone, so a tag or DOI move can be checked
 * and reported without carrying a corpus record — which is the question a
 * release bump actually asks. Inputs may be a release spec (`tag:v1.2.3`) or a
 * record that carries one under `.release`.
 */
export function compareCorpusRelease(pinnedInput, observedInput) {
  const pick = (value) => {
    if (value && typeof value === "object" && !Array.isArray(value) && !("kind" in value) && "release" in value) {
      return value.release;
    }
    return value;
  };
  const pinned = parseCorpusRelease(pick(pinnedInput));
  const observed = parseCorpusRelease(pick(observedInput));
  const problems = [pinned.problem, observed.problem].filter(Boolean);

  let relation;
  let action;
  let exitCode;
  if (problems.length > 0) {
    relation = "incomparable";
    action = "pin-required";
    exitCode = 2;
  } else if (pinned.line !== observed.line) {
    relation = "release-changed";
    action = "repin";
    exitCode = 1;
  } else {
    relation = "unchanged";
    action = "none";
    exitCode = 0;
  }

  const reasons = [];
  if (problems.length > 0) reasons.push(`unreadable release: ${problems.join("; ")}`);
  if (relation === "release-changed") {
    reasons.push(
      `release moved: ${pinned.line ?? "(none)"} → ${observed.line ?? "(none)"} — a release move is a new pin identity even when no byte changed`,
    );
  }
  if (relation === "unchanged") reasons.push(`same release identity: ${pinned.line ?? "(none)"}`);

  return Object.freeze({
    schema: CORPUS_PIN_SCHEMA,
    relation,
    action,
    exitCode,
    pinnedRelease: pinned.line,
    observedRelease: observed.line,
    reasons: Object.freeze(reasons),
    limits: Object.freeze([
      "Compares declared release identities only: it does not read the corpus, the tag object or the DOI record.",
      "A signed tag is taken as declared: verifying a signature needs keys and a network this module never has.",
    ]),
  });
}

/** One-line human form for a log or a PR comment. */
export function formatCorpusPinVerdict(verdict) {
  const head = verdict.headMoved
    ? `${verdict.pinnedHead ?? "?"} → ${verdict.observedHead ?? "?"}`
    : (verdict.pinnedHead ?? verdict.observedHead ?? "?");
  const release = verdict.releaseChanged
    ? `${verdict.pinnedRelease ?? "(none)"} → ${verdict.observedRelease ?? "(none)"}`
    : (verdict.pinnedRelease ?? verdict.observedRelease ?? "(none)");
  const anchor = verdict.anchor
    ? `${verdict.anchor.relation} ${verdict.anchor.doi ?? "(none)"}`
    : "(none)";
  return [
    `${verdict.schema} ${verdict.relation}`,
    `  head      ${head}`,
    `  release   ${release}`,
    `  anchor    ${anchor}`,
    `  pin       ${verdict.pinnedDigest ?? "unreadable"}`,
    `  observed  ${verdict.observedDigest ?? "unreadable"}`,
    `  action    ${verdict.action}${verdict.requiresReplay ? " (replay evidence required)" : ""}`,
  ].join("\n");
}

// ── CG-CITE/1 — a citation names its corpus, its algorithm and its scope ──

export const CORPUS_CITATION_SCHEMA = "CG-CITE/1";

/**
 * Digest algorithms this build can tell apart, and they are not interchangeable.
 * `sha256-file` hashes the bytes of one file. `manifest-path-nul-sha256` hashes
 * the evaluated set as `path + NUL + per-file sha256 + LF`, sorted by path — the
 * AER-1 shape. The same corpus under the two rules yields two different strings,
 * so a citation that omits the algorithm cannot be compared with either.
 */
export const CORPUS_DIGEST_ALGORITHMS = Object.freeze([
  "sha256-file",
  "manifest-path-nul-sha256",
]);

export const CORPUS_CITATION_RELATIONS = Object.freeze([
  "identified",
  "algorithm-missing",
  "algorithm-unknown",
  "unknown-corpus",
  "algorithm-mismatch",
  "malformed-digest",
  "digest-mismatch",
  "scope-mismatch",
]);

export const CORPUS_CITATION_LIMITS = Object.freeze([
  "Identifies what a citation names; it does not fetch the corpus, recompute the digest or re-run the check.",
  "A citation that lands on `identified` says the corpus, algorithm, digest and scope agree — never that the corpus is correct, complete or endorsed.",
  "Cross-algorithm equality is refused by construction: there is no conversion between a whole-file digest and a manifest-style one.",
]);

const normalizeDigest = (value) =>
  typeof value === "string" ? value.trim().replace(/^sha256:/i, "").toLowerCase() : null;

/**
 * Compare a citation against the corpora a reader actually holds.
 *
 * `registry` entries are `{id, algorithm, digest?, scope?, source?}`. `digest`
 * and `scope` are optional: an entry may name only how its corpus is hashed, in
 * which case a well-formed citation under that algorithm is `identified`.
 *
 * Exactly one relation is returned, in the order the questions have to be asked:
 * is there a corpus, is there an algorithm, is the algorithm one we can compare,
 * is the corpus one we hold, does it use that algorithm, is the digest
 * well-formed, does it match, and — for a scoped digest — was the scope named.
 */
export function citationVerdict(citationInput, registryInput) {
  const citation = citationInput && typeof citationInput === "object" ? citationInput : {};
  const registry = Array.isArray(registryInput) ? registryInput : [];

  const corpus = typeof citation.corpus === "string" && citation.corpus.trim() ? citation.corpus.trim() : null;
  const algorithm =
    typeof citation.algorithm === "string" && citation.algorithm.trim()
      ? citation.algorithm.trim().toLowerCase()
      : null;
  const digest = normalizeDigest(citation.digest);
  const scope = typeof citation.scope === "string" && citation.scope.trim() ? citation.scope.trim() : null;

  const entry = corpus ? registry.find((item) => item && item.id === corpus) : undefined;
  const reasons = [];
  let relation;

  if (!corpus) {
    relation = "unknown-corpus";
    reasons.push("the citation names no corpus, so there is nothing to look up");
  } else if (!algorithm) {
    relation = "algorithm-missing";
    reasons.push(
      "the citation names no digest algorithm: the same corpus hashed two ways produces two different strings, so the value alone identifies nothing",
    );
  } else if (!CORPUS_DIGEST_ALGORITHMS.includes(algorithm)) {
    relation = "algorithm-unknown";
    reasons.push(
      `algorithm ${JSON.stringify(algorithm)} is not one this build can compare (known: ${CORPUS_DIGEST_ALGORITHMS.join(", ")})`,
    );
  } else if (!entry) {
    relation = "unknown-corpus";
    reasons.push(`corpus ${JSON.stringify(corpus)} is not in the supplied registry, so the citation cannot be identified`);
  } else if (entry.algorithm !== algorithm) {
    relation = "algorithm-mismatch";
    reasons.push(
      `corpus ${JSON.stringify(corpus)} is defined under ${entry.algorithm}; this citation compares a ${algorithm} value with it, and the two are not convertible`,
    );
  } else if (!isPinnedDigest(digest)) {
    relation = "malformed-digest";
    reasons.push("the digest is not 64 hex characters after normalization");
  } else if (entry.digest && normalizeDigest(entry.digest) !== digest) {
    relation = "digest-mismatch";
    reasons.push(
      `the citation does not name the bytes the registry holds for ${JSON.stringify(corpus)}: the registered digest differs`,
    );
  } else if (entry.scope && entry.scope !== scope) {
    relation = "scope-mismatch";
    reasons.push(
      `corpus ${JSON.stringify(corpus)} pins its digest to scope ${JSON.stringify(entry.scope)}; a scoped digest cited without that scope does not identify what was checked`,
    );
  } else {
    relation = "identified";
    reasons.push(
      `corpus, algorithm, digest and scope agree under ${algorithm}${scope ? ` at scope ${JSON.stringify(scope)}` : ""}`,
    );
  }

  const identified = relation === "identified";

  return Object.freeze({
    schema: CORPUS_CITATION_SCHEMA,
    relation,
    identified,
    // The command's exit code, decided here so the rule and the shell agree:
    // only `identified` is a pass, and every refusal is 2 — a citation that
    // names another corpus is not partially right, it points elsewhere.
    exitCode: identified ? 0 : 2,
    action: identified ? "none" : "refuse",
    citation: Object.freeze({ corpus, algorithm, digest, scope }),
    registered: entry
      ? Object.freeze({
          id: entry.id,
          algorithm: entry.algorithm,
          digest: entry.digest ? normalizeDigest(entry.digest) : null,
          scope: entry.scope ?? null,
          source: entry.source ?? null,
        })
      : null,
    checks: Object.freeze([
      { dimension: "corpus", ok: Boolean(entry) },
      { dimension: "algorithm", ok: Boolean(algorithm) && CORPUS_DIGEST_ALGORITHMS.includes(algorithm) },
      { dimension: "digest", ok: Boolean(isPinnedDigest(digest)) },
      { dimension: "scope", ok: !entry || !entry.scope || entry.scope === scope },
    ].map(Object.freeze)),
    reasons: Object.freeze(reasons),
    limits: CORPUS_CITATION_LIMITS,
  });
}

/** One-line human form for an anchor verdict, beside the pin and citation ones. */
export function formatCorpusAnchorVerdict(verdict) {
  return [
    `${verdict.schema} ${verdict.relation}`,
    `  pinned    ${verdict.doi ?? "(none)"}${verdict.version ? ` v${verdict.version}` : ""}`,
    `  resolved  ${verdict.resolved ? `${verdict.resolved.doi} v${verdict.resolved.version}` : "(none)"}`,
    `  digest    ${verdict.evaluated_set_digest ?? "(none)"}`,
  ].join("\n");
}

/** One-line human form for a log or a review comment. */
export function formatCitationVerdict(verdict) {
  return [
    `${verdict.schema} ${verdict.relation}`,
    `  corpus    ${verdict.citation.corpus ?? "(none)"}`,
    `  algorithm ${verdict.citation.algorithm ?? "(none)"}`,
    `  digest    ${verdict.citation.digest ?? "(none)"}`,
    `  scope     ${verdict.citation.scope ?? "(none)"}`,
  ].join("\n");
}
