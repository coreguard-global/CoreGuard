/**
 * corpus-pin.mjs — CG-CORPUS-PIN/1: what a corpus head move does to a pin.
 *
 * A verifier stack pin names a fixed-vector corpus by head and by the SHA-256 of
 * the data files it was replayed against. Corpora move: a repository gains a
 * README paragraph, a CI file, a tag. If every head move invalidated the pin,
 * the pin would be a fact about a hosting provider rather than about bytes, and
 * every downstream re-verification would be forced by a commit that changed no
 * vector.
 *
 * So the pin is addressed by its DATA, not by its head. `pinDigest` covers the
 * three data digests and deliberately excludes `head`; two observations of the
 * same bytes at different heads therefore produce the same pin digest, and the
 * refresh is an annotation rather than a new pin.
 *
 * Four relations, and the failure they exist to prevent:
 *
 *   unchanged                same head                                exit 0
 *   head-moved-data-identical  new head, same manifest/vectors/rows    exit 0
 *   data-changed             any pinned digest moved                   exit 1
 *   incomparable             a digest is missing or malformed          exit 2
 *
 * The honest limit is printed with every verdict: this reads bytes, not
 * history. It can say the data is identical; it cannot say the observed head
 * descends from the pinned one, because that requires a history this module
 * never fetches. A rewind and a fast-forward look the same here, on purpose.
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

export const CORPUS_PIN_RELATIONS = Object.freeze([
  "unchanged",
  "head-moved-data-identical",
  "data-changed",
  "incomparable",
]);

const HEX64 = /^[0-9a-f]{64}$/;
const HEAD = /^[0-9a-f]{7,40}$/;

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** A digest is usable only as 64 hex characters; case is normalized, not judged. */
export function isPinnedDigest(value) {
  return typeof value === "string" && HEX64.test(value.trim().toLowerCase());
}

/**
 * Read the pin fields out of a record. Accepts either the annex shape
 * (`{head, manifest_sha256, vectors_sha256, rows_sha256}`) or a
 * `verification.corpus` block that carries the same names.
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
  const canonical = [
    CORPUS_PIN_SCHEMA,
    ...CORPUS_PIN_DATA_FIELDS.map((field) => `${field}=${p[field]}`),
  ].join("\n");
  return sha256(canonical);
}

/**
 * Compare a pinned corpus record against a fresh observation.
 *
 * `pinned` is the record a verifier already trusts; `observed` is what was just
 * read. Returns a frozen record with the relation, the per-field comparison, a
 * named action, and exit code 0 / 1 / 2 so a CI step can use it directly.
 */
export function compareCorpusPin(pinnedInput, observedInput) {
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

  const unreadable = checks.filter((check) => !check.readable).map((check) => check.field);
  const moved = checks.filter((check) => check.readable && !check.same).map((check) => check.field);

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

  const reasons = [];
  if (unreadable.length > 0) {
    reasons.push(`unreadable digest field(s): ${unreadable.join(", ")} — a missing or malformed digest is never a match`);
  }
  if (moved.length > 0) {
    reasons.push(`data digest(s) moved: ${moved.join(", ")} — the pinned bytes are not the observed bytes`);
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
    dataIdentical: moved.length === 0 && unreadable.length === 0,
    pinnedHead: pinned.head,
    observedHead: observed.head,
    pinnedDigest: pinnedDigest === null ? null : `sha256:${pinnedDigest}`,
    observedDigest: observedDigest === null ? null : `sha256:${observedDigest}`,
    checks: Object.freeze(checks.map(Object.freeze)),
    movedFields: Object.freeze(moved),
    unreadableFields: Object.freeze(unreadable),
    reasons: Object.freeze(reasons),
    limits: Object.freeze([
      "Reads bytes, not history: this rule cannot say the observed head descends from the pinned one, so a rewind and a fast-forward compare alike.",
      "No network and no clock: every value compared is the caller's, and nothing is fetched, refreshed or published here.",
      "A standing pin is a statement about the data it pinned, never about the corpus's correctness, completeness or endorsement.",
    ]),
  });
}

/** One-line human form for a log or a PR comment. */
export function formatCorpusPinVerdict(verdict) {
  const head = verdict.headMoved
    ? `${verdict.pinnedHead ?? "?"} → ${verdict.observedHead ?? "?"}`
    : (verdict.pinnedHead ?? verdict.observedHead ?? "?");
  return [
    `${verdict.schema} ${verdict.relation}`,
    `  head      ${head}`,
    `  pin       ${verdict.pinnedDigest ?? "unreadable"}`,
    `  observed  ${verdict.observedDigest ?? "unreadable"}`,
    `  action    ${verdict.action}${verdict.requiresReplay ? " (replay evidence required)" : ""}`,
  ].join("\n");
}
