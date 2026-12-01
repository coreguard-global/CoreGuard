#!/usr/bin/env node
/**
 * corpus-pin.mjs — run CG-CORPUS-PIN/1, CG-CITE/1 and the anchor rule from the shell.
 *
 * Three questions, one entry point, because they are asked of the same artifacts:
 *
 *   pin mode       when a pinned corpus head moves, does the pin still hold?
 *   citation mode  does a citation name the corpus, algorithm, digest and scope
 *                  a reader can actually look up?
 *   anchor mode    does the DOI a pin names still resolve to the record it expects?
 *
 * The rules and their exit codes live in `packages/agent-commerce/corpus-pin.mjs`;
 * this file only reads arguments, prints the verdict and exits with the code the
 * verdict carries. It never decides a pass or a refusal itself.
 *
 * Usage:
 *   node scripts/corpus-pin.mjs --pinned <record.json> --observed <record.json> [--release <spec>] [--release-anchor] [--anchor-check-failed] [--json] [--out <file>]
 *   node scripts/corpus-pin.mjs --citation <citation.json|inline-json> --registry <registry.json> [--json] [--out <file>]
 *   node scripts/corpus-pin.mjs --anchor <anchor.json|inline-json> --resolved <anchor.json|inline-json> [--json] [--out <file>]
 *
 * A pin record carries `{head, manifest_sha256, vectors_sha256, rows_sha256, release?}`
 * (the annex's `verification.corpus` shape, or a file that contains one).
 * `--release` stamps the observed record with a release identity the file does
 * not carry, which is how a release move is checked without editing the record.
 *
 * A citation carries `{corpus, algorithm, digest, scope?}`. The registry is a
 * JSON array of `{id, algorithm, digest?, scope?, source?}` entries, or an object
 * with that array under `corpora` / `registry`.
 *
 * Exit, pin mode:      0 = the pin stands (unchanged, or head moved with identical data)
 *                      1 = the data or the release moved; a new pin is required
 *                          (a replay only when the data moved)
 *                      2 = a digest or release is missing or malformed
 *
 * Exit, citation mode: 0 = identified
 *                      2 = refused (every other relation)
 *
 * Exit, anchor mode:   0 = anchor-matches, 1 = anchor-stale, 2 = anchor-unresolvable
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  citationVerdict,
  compareCorpusAnchor,
  compareCorpusPin,
  formatCitationVerdict,
  formatCorpusAnchorVerdict,
  formatCorpusPinVerdict,
} from "../packages/agent-commerce/corpus-pin.mjs";

function usage(code = 2) {
  const out = code === 0 ? console.log : console.error;
  out(
    [
      "node scripts/corpus-pin.mjs --pinned <record.json> --observed <record.json> [--release <spec>] [--release-anchor] [--anchor-check-failed] [--json] [--out <file>]",
      "node scripts/corpus-pin.mjs --citation <citation.json|inline-json> --registry <registry.json> [--json] [--out <file>]",
      "node scripts/corpus-pin.mjs --anchor <anchor.json|inline-json> --resolved <anchor.json|inline-json> [--json] [--out <file>]",
      "",
      "  --pinned    the corpus record a verifier already pins",
      "  --observed  the corpus record just read",
      "  --release-anchor  release gate: a stale or unresolvable anchor fails the pin",
      "              (off for a compare, where a stale anchor is reported and stands)",
      "  --anchor-check-failed  the resolution call itself failed: blocks at release as",
      "              anchor-check-failed (exit 2, retry-check), never as an unresolvable anchor",
      "  --release   stamp the observed record with a release identity:",
      "              tag:v1.2.3, tag:v1.2.3:signed, or doi:10.5281/zenodo.1234567",
      "  --citation  the citation to identify: a JSON file, or the JSON itself",
      "  --registry  a JSON registry of corpora (array, or {corpora: [...]})",
      "  --anchor    the anchor the pin states: an anchor object or a record with .anchor",
      "  --resolved  the record the caller resolved the DOI to",
      "  --json      print the verdict as JSON",
      "  --out       also write the verdict to this path",
      "",
      "Pin exit:      0 = pin stands, 1 = data, release or (at release) a stale anchor moved,",
      "               2 = incomparable, an unresolvable anchor at release, or a failed anchor check.",
      "Citation exit: 0 = identified, 2 = refused (never a partial pass).",
      "Anchor exit:   0 = anchor-matches, 1 = anchor-stale, 2 = anchor-unresolvable.",
    ].join("\n"),
  );
  process.exit(code);
}

function fail(message) {
  console.error(`corpus-pin: ${message}`);
  process.exit(2);
}

/** Parse a JSON file, or die with the reason (missing file or bad JSON). */
function readJson(path) {
  try {
    return JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    fail(`${path}: ${error.message}`);
  }
}

/** Read a pin record, unwrapping `verification.corpus` when present. */
function readRecord(path) {
  const parsed = readJson(path);
  if (parsed && typeof parsed === "object" && parsed.corpus && typeof parsed.corpus === "object") {
    return parsed.corpus;
  }
  if (parsed && typeof parsed === "object" && parsed.verification && parsed.verification.corpus) {
    return parsed.verification.corpus;
  }
  return parsed;
}

/** A JSON argument is a file when the path exists, otherwise the JSON itself. */
function readJsonArg(raw, label) {
  const asPath = resolve(raw);
  const text = existsSync(asPath) ? readFileSync(asPath, "utf8") : raw;
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${label} is neither a readable file nor JSON: ${error.message}`);
  }
}

/** A registry is an array, or an object that carries one. */
function readRegistry(path) {
  const parsed = readJson(path);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.corpora)) return parsed.corpora;
  if (parsed && Array.isArray(parsed.registry)) return parsed.registry;
  fail(`${path}: expected a JSON array of corpora, or an object with .corpora / .registry`);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("--help") || args.includes("-h")) usage(args.length === 0 ? 2 : 0);

const flags = {
  "--pinned": null,
  "--observed": null,
  "--release": null,
  "--citation": null,
  "--registry": null,
  "--anchor": null,
  "--resolved": null,
  "--out": null,
};

let asJson = false;
let releaseAnchor = false;
let anchorCheckFailed = false;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--json") asJson = true;
  else if (arg === "--release-anchor") releaseAnchor = true;
  else if (arg === "--anchor-check-failed") anchorCheckFailed = true;
  else if (arg in flags) {
    if (i + 1 >= args.length) fail(`${arg} needs a value`);
    flags[arg] = args[++i];
  } else {
    console.error(`corpus-pin: unknown argument ${JSON.stringify(arg)}`);
    usage(2);
  }
}

/**
 * The one place a verdict becomes output. Every mode prints through here, so a
 * mode cannot invent its own exit code, its own JSON shape or its own reason
 * list: the verdict decides all three.
 */
function emit(verdict, format) {
  if (flags["--out"]) writeFileSync(resolve(flags["--out"]), `${JSON.stringify(verdict, null, 2)}\n`);
  if (asJson) {
    console.log(JSON.stringify(verdict, null, 2));
  } else {
    console.log(format(verdict));
    for (const reason of verdict.reasons ?? []) console.log(`  reason    ${reason}`);
    for (const limit of verdict.limits ?? []) console.log(`  limit     ${limit}`);
    console.log(`  exit      ${verdict.exitCode} (${verdict.relation})`);
  }
  process.exit(verdict.exitCode);
}

// The two modes that take a pair of inputs. Each names its flags, so a half
// invocation fails with the flag it is missing instead of a mode-specific copy
// of the same check.
const pairModes = [
  {
    name: "anchor",
    flags: ["--anchor", "--resolved"],
    verdict: () => compareCorpusAnchor(readJsonArg(flags["--anchor"], "anchor"), readJsonArg(flags["--resolved"], "resolved")),
    format: formatCorpusAnchorVerdict,
  },
  {
    name: "citation",
    flags: ["--citation", "--registry"],
    verdict: () => citationVerdict(readJsonArg(flags["--citation"], "citation"), readRegistry(flags["--registry"])),
    format: formatCitationVerdict,
  },
];

for (const mode of pairModes) {
  const given = mode.flags.filter((flag) => flags[flag] !== null);
  if (given.length === 0) continue;
  if (given.length !== mode.flags.length) {
    fail(`${mode.name} mode needs ${mode.flags.join(" and ")}; got ${given.join(", ")}`);
  }
  emit(mode.verdict(), mode.format);
}

if (flags["--pinned"] === null || flags["--observed"] === null) {
  fail("pin mode needs --pinned and --observed");
}

const observed = readRecord(flags["--observed"]);
if (flags["--release"] !== null) observed.release = flags["--release"];

emit(compareCorpusPin(readRecord(flags["--pinned"]), observed, { anchorGate: releaseAnchor, anchorCheckFailed }), formatCorpusPinVerdict);
