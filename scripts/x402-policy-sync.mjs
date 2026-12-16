#!/usr/bin/env node
/**
 * x402-policy-sync.mjs — prove that the committed spec and the committed
 * checker still state the same resource.url policy as the single source in
 * `spec/x402-resource-url-policy-v1.mjs`.
 *
 * The policy used to exist twice: as prose in
 * `spec/x402-terms-canonicalization-v0.1.md` (§2 list, §3 control table, §10 `WS`
 * literal) and as code in `scripts/x402-resource-url-check.mjs`. Two copies of a
 * rule agree until someone edits one of them, and nothing goes red when they
 * stop. This command is what goes red.
 *
 * It checks, and exits 1 on the first family of disagreements it finds:
 *
 *   policy_sets          the module's set is 25 unique, ascending code points,
 *                        and its canonical shape still digests to POL-1
 *   spec_s2_set          §2's backticked list, expanded over its ranges, equals the set
 *   spec_s3_table        every §3 row's "in White_Space", "after trim", P0 and
 *                        "refused at" cells are recomputed from the module
 *   spec_s10_set         the `WS` literal inside §10's fence equals the set
 *   spec_s10_behaviour   §10's `trimWS`, executed, matches the module on every
 *                        code point U+0000–U+3000 and on every fixture value
 *   checker_report       the committed fixture still reports 14/14 with the pinned
 *                        report digest, through `scripts/x402-resource-url-check.mjs`
 *   checker_imports      the checker declares no local set and imports the module
 *
 * Usage:
 *   node scripts/x402-policy-sync.mjs [--spec <path>] [--json]
 *
 * `--spec` points the doc checks at another file, which is how the negative
 * controls in `test/canonicalization/x402-policy-sync.test.mjs` prove each check
 * bites on a mutated copy instead of trusting it because it printed OK.
 *
 * Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/exec error.
 * Output: deterministic; ends with a report digest over every check result.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  HOST_RESOLUTION_ONLY,
  POLICY_ID,
  TRIM_SET,
  classify,
  policyShape,
  trimUrl,
} from "../spec/x402-resource-url-policy-v1.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_SPEC = join(REPO, "spec", "x402-terms-canonicalization-v0.1.md");
const CHECKER = join(HERE, "x402-resource-url-check.mjs");
const FIXTURE = join(REPO, "spec", "x402-resource-url-whitespace-v1.json");

/** sha256 of the canonical policy shape; a policy edit must move this on purpose. */
const POLICY_DIGEST = "d1c086f3003096e1077dd099a1e6e8a67d73de835049e25daf179d550d19f0b6";
/** sha256 of the 14-row report from the committed fixture (runtime-independent: same bytes on Node 22 and 24). */
const REPORT_DIGEST = "89848e858ec6e3eae40e56871fd8b7065d288156d47778b9bbb246a03de92fa1";
/** fixture rows the report digest above covers. */
const REPORT_ROWS = 14;

const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

const args = process.argv.slice(2);
const si = args.indexOf("--spec");
const asJson = args.includes("--json");
const specPath = si >= 0 ? resolve(process.cwd(), args[si + 1] ?? "") : DEFAULT_SPEC;
if (si >= 0 && !args[si + 1]) {
  console.error("x402-policy-sync: --spec needs a path");
  process.exit(2);
}

let spec;
try {
  spec = readFileSync(specPath, "utf8");
} catch (e) {
  console.error(`x402-policy-sync: cannot read spec ${specPath}: ${e.message}`);
  process.exit(2);
}

const checks = [];
const record = (id, ok, detail) => checks.push({ id, ok, detail });

function section(startHeading, endHeading) {
  const from = spec.indexOf(startHeading);
  if (from < 0) throw new Error(`section ${JSON.stringify(startHeading)} not found in ${specPath}`);
  const to = endHeading ? spec.indexOf(endHeading, from + startHeading.length) : -1;
  return spec.slice(from, to < 0 ? spec.length : to);
}

// ---- policy_sets -----------------------------------------------------------
{
  const unique = new Set(TRIM_SET).size === TRIM_SET.length;
  const ascending = TRIM_SET.every((cp, i) => i === 0 || cp > TRIM_SET[i - 1]);
  const size25 = TRIM_SET.length === 25;
  const shape = JSON.stringify(policyShape(), null, 2) + "\n";
  const digest = sha256(shape);
  const pinned = digest === POLICY_DIGEST;
  record(
    "policy_sets",
    unique && ascending && size25 && pinned,
    `${TRIM_SET.length} code points, unique=${unique} ascending=${ascending} · ${POLICY_ID} sha256 ${digest.slice(0, 16)}${pinned ? "" : ` (pinned ${POLICY_DIGEST.slice(0, 16)})`}`,
  );
}

// ---- spec_s2_set -----------------------------------------------------------
{
  const span = /`(U\+[0-9A-Fa-f]{4}(?:[^`]*))`/.exec(section("## 2. The trim set, named", "## 3."));
  if (!span) {
    record("spec_s2_set", false, "no backticked U+ list found in §2");
  } else {
    const listed = [];
    for (const token of span[1].trim().split(/\s+/)) {
      const m = /^U\+([0-9A-Fa-f]{4})(?:[\u2013-]U\+([0-9A-Fa-f]{4}))?$/.exec(token);
      if (!m) {
        record("spec_s2_set", false, `§2 token ${JSON.stringify(token)} is not a U+ code point or range`);
        break;
      }
      const lo = parseInt(m[1], 16);
      const hi = m[2] ? parseInt(m[2], 16) : lo;
      for (let cp = lo; cp <= hi; cp++) listed.push(cp);
    }
    if (checks.every((c) => c.id !== "spec_s2_set")) {
      const a = [...new Set(listed)].sort((x, y) => x - y);
      const b = [...TRIM_SET].sort((x, y) => x - y);
      const missing = b.filter((cp) => !a.includes(cp)).map(hex);
      const extra = a.filter((cp) => !b.includes(cp)).map(hex);
      record(
        "spec_s2_set",
        missing.length === 0 && extra.length === 0,
        missing.length || extra.length
          ? `§2 is missing [${missing.join(" ")}] and lists extra [${extra.join(" ")}]`
          : `§2 lists the same ${a.length} code points as the module`,
      );
    }
  }
}

// ---- spec_s3_table ---------------------------------------------------------
{
  const rows = section("## 3. Control rows", "## 4.")
    .split("\n")
    .filter((line) => /^\|\s*(U\+[0-9A-Fa-f]{4}(?:\s*\([^)]*\))?|FEFF interior)\s*\|/.test(line))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
  if (rows.length === 0) {
    record("spec_s3_table", false, "no control rows parsed from §3");
  } else {
    const bad = [];
    for (const cells of rows) {
      const [label, inWs, afterTrim, p0, refusedAt] = cells;
      const cp = label === "FEFF interior" ? 0xfeff : parseInt(label.slice(2, 6), 16);
      const value = label === "FEFF interior" ? `https://exa${String.fromCodePoint(cp)}mple.com` : String.fromCodePoint(cp);
      const trimmed = trimUrl(value);
      const verdict = classify({ url: value });
      const want = {
        "in White_Space": TRIM_SET.includes(cp) ? "yes" : "no",
        "after trim": trimmed.length === 0 ? "stripped" : "kept",
        P0: verdict.outcome === "veto" ? verdict.code.split(": ")[1] : "accepts",
        "refused at": verdict.outcome === "veto" ? "p0_parse" : (verdict.layer ?? ""),
      };
      const got = {
        "in White_Space": inWs.replace(/\*/g, "").toLowerCase(),
        "after trim": afterTrim.toLowerCase(),
        P0: p0.replace(/`/g, ""),
        "refused at": refusedAt.replace(/`/g, ""),
      };
      for (const key of Object.keys(want)) {
        if (want[key] !== got[key]) bad.push(`${label} ${key}: spec says ${JSON.stringify(got[key])}, module says ${JSON.stringify(want[key])}`);
      }
    }
    record(
      "spec_s3_table",
      bad.length === 0,
      bad.length ? bad.join(" · ") : `${rows.length}/${rows.length} control rows agree with the module`,
    );
  }
}

// ---- spec_s10_set + spec_s10_behaviour -------------------------------------
let ref = null;
let tmp = null;
try {
  const fenceSource = section("## 10. Reference implementation", "## 11.");
  const fence = /```js\n([\s\S]*?)```/.exec(fenceSource);
  if (!fence) {
    record("spec_s10_set", false, "no ```js fence found in §10");
    record("spec_s10_behaviour", false, "no §10 reference to execute");
  } else {
    const wsDecl = /const WS = new Set\(\[([\s\S]*?)\]\)/.exec(fence[1]);
    if (!wsDecl) {
      record("spec_s10_set", false, "§10 fence has no `const WS = new Set([...])`");
    } else {
      const declared = [...new Set([...wsDecl[1].matchAll(/0x([0-9A-Fa-f]+)/g)].map((m) => parseInt(m[1], 16)))].sort((x, y) => x - y);
      const moduleSet = [...TRIM_SET].sort((x, y) => x - y);
      const missing = moduleSet.filter((cp) => !declared.includes(cp)).map(hex);
      const extra = declared.filter((cp) => !moduleSet.includes(cp)).map(hex);
      record(
        "spec_s10_set",
        missing.length === 0 && extra.length === 0,
        missing.length || extra.length
          ? `§10 WS is missing [${missing.join(" ")}] and declares extra [${extra.join(" ")}]`
          : `§10 WS declares the same ${declared.length} code points as the module`,
      );
    }

    tmp = mkdtempSync(join(tmpdir(), "x402-policy-sync-"));
    const refPath = join(tmp, "reference.mjs");
    // `trimWS` is a const in the fence; export it so the behaviour check can call
    // the spec's own implementation instead of re-parsing it.
    writeFileSync(refPath, `${fence[1]}\nexport { trimWS };\n`, "utf8");
    try {
      ref = await import(pathToFileURL(refPath).href);
    } catch (e) {
      record("spec_s10_behaviour", false, `§10 reference does not load: ${e.message}`);
    }
    if (ref) {
      if (typeof ref.trimWS !== "function") {
        record("spec_s10_behaviour", false, "§10 reference exports no trimWS");
      } else {
        const divergent = [];
        for (let cp = 0; cp <= 0x3000; cp++) {
          const ch = String.fromCodePoint(cp);
          if (ref.trimWS(ch) !== trimUrl(ch)) divergent.push(`${hex(cp)}: §10 ${JSON.stringify(ref.trimWS(ch))} vs module ${JSON.stringify(trimUrl(ch))}`);
        }
        const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));
        for (const row of fixture.rows) {
          const url = row.resource?.url;
          if (typeof url !== "string") continue;
          if (ref.trimWS(url) !== trimUrl(url)) {
            divergent.push(`${row.id}: §10 ${JSON.stringify(ref.trimWS(url))} vs module ${JSON.stringify(trimUrl(url))}`);
          }
        }
        record(
          "spec_s10_behaviour",
          divergent.length === 0,
          divergent.length
            ? divergent.slice(0, 3).join(" · ") + (divergent.length > 3 ? ` · (+${divergent.length - 3} more)` : "")
            : `§10 trimWS == module trimUrl on U+0000-U+3000 (${0x3001} code points) and on ${fixture.rows.filter((r) => typeof r.resource?.url === "string").length} fixture values`,
        );
      }
    }
  }
} catch (e) {
  record("spec_s10_behaviour", false, `§10 checks failed: ${e.message}`);
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

// ---- checker_report --------------------------------------------------------
{
  const run = spawnSync(process.execPath, [CHECKER, "--json"], { cwd: REPO, encoding: "utf8" });
  if (run.status !== 0) {
    record("checker_report", false, `checker exited ${run.status}: ${(run.stderr || "").split("\n").slice(0, 2).join(" ")}`);
  } else {
    const digest = sha256(run.stdout);
    let report = null;
    try {
      report = JSON.parse(run.stdout);
    } catch (e) {
      record("checker_report", false, `checker report is not JSON: ${e.message}`);
    }
    if (report) {
      const ok = report.failed === 0 && report.passed === REPORT_ROWS && report.rows.length === REPORT_ROWS && digest === REPORT_DIGEST;
      record(
        "checker_report",
        ok,
        `${report.passed}/${report.rows.length} rows matched · report sha256 ${digest.slice(0, 16)}${digest === REPORT_DIGEST ? "" : ` (pinned ${REPORT_DIGEST.slice(0, 16)})`}`,
      );
    }
  }
}

// ---- checker_imports -------------------------------------------------------
{
  const source = readFileSync(CHECKER, "utf8");
  const declaresSet = /new Set\(\s*\[/.test(source);
  const importsModule = source.includes("x402-resource-url-policy-v1.mjs");
  record(
    "checker_imports",
    importsModule && !declaresSet,
    importsModule && !declaresSet
      ? "checker imports the module and declares no local set"
      : `checker ${importsModule ? "" : "does not import the module"}; ${declaresSet ? "it still declares a local Set — two copies again" : ""}`.trim(),
  );
}

// ---- report ----------------------------------------------------------------
const failed = checks.filter((c) => !c.ok);
const report = {
  policy: POLICY_ID,
  spec: specPath.startsWith(REPO) ? specPath.slice(REPO.length + 1).replace(/\\/g, "/") : specPath,
  checks,
  passed: checks.length - failed.length,
  failed: failed.length,
  hostResolutionOnly: HOST_RESOLUTION_ONLY.map(hex),
};
const encoded = JSON.stringify(report, null, 2) + "\n";
const digest = sha256(encoded);

if (asJson) {
  process.stdout.write(encoded);
} else {
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(20)} ${c.detail}`);
  console.log(`\n${report.passed}/${checks.length} checks agreed · report sha256 ${digest}`);
  console.log(
    failed.length
      ? "POLICY-SYNC: DRIFT — the spec, the checker and the policy module no longer state one rule."
      : "POLICY-SYNC OK — spec §2/§3/§10 and the checker agree with the policy module. Agreement is not a safety or conformance claim.",
  );
}
if (failed.length) {
  console.error(JSON.stringify(failed, null, 2));
  process.exitCode = 1;
}
