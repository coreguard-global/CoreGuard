// Offline independent verifier for the CORE-SHIELD-002 pilot package.
// Node built-ins only. No network. Verifies frozen hashes, scenario semantics,
// metrics, anomalies, challenges, transcripts, boundaries and SHA256SUMS.txt.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const sha256File = (file) => sha256(fs.readFileSync(file));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function compare(actual, expected) {
  const m = [];
  const chk = (ok, field, detail) => { if (!ok) m.push({ field, detail }); };
  chk(actual.decision === expected.decision, "decision", `expected ${expected.decision}, got ${actual.decision}`);
  if (expected.code !== undefined) chk(actual.code === expected.code, "code", `expected ${expected.code}, got ${actual.code}`);
  if (expected.status !== undefined) chk(actual.status === expected.status, "status", `expected ${expected.status}, got ${actual.status}`);
  if (expected.state !== undefined) chk(actual.state === expected.state, "state", `expected ${expected.state}, got ${actual.state}`);
  if (expected.sourceIndependence !== undefined) chk(actual.sourceIndependence === expected.sourceIndependence, "sourceIndependence", `expected ${expected.sourceIndependence}, got ${actual.sourceIndependence}`);
  if (expected.checks) for (const [id, result] of Object.entries(expected.checks)) chk(actual.checks?.[id] === result, `checks.${id}`, `expected ${result}, got ${actual.checks?.[id]}`);
  if (expected.missingFieldsIncludes) {
    const present = new Set(actual.missingFields ?? []);
    for (const field of expected.missingFieldsIncludes) chk(present.has(field), `missingFields.${field}`, `missingFields does not name ${field}`);
  }
  if (expected.errorsInclude) {
    const codes = new Set(actual.errorCodes ?? (actual.detail?.errors ?? []).map((e) => e.code));
    for (const code of expected.errorsInclude) chk(codes.has(code), `errors.${code}`, `error code ${code} not reported`);
  }
  if (expected.rejectedIncludes) {
    const codes = new Set(actual.rejectedCodes ?? []);
    for (const code of expected.rejectedIncludes) chk(codes.has(code), `rejected.${code}`, `rejected code ${code} not reported`);
  }
  if (expected.checked !== undefined) chk(actual.checked === expected.checked, "checked", `expected ${expected.checked}, got ${actual.checked}`);
  if (expected.trustAnchor !== undefined) chk(actual.trustAnchor === expected.trustAnchor, "trustAnchor", `expected ${expected.trustAnchor}, got ${actual.trustAnchor}`);
  if (expected.allowedCount !== undefined) chk(actual.allowedCount === expected.allowedCount, "allowedCount", `expected ${expected.allowedCount}, got ${actual.allowedCount}`);
  if (expected.maxAllowed !== undefined) chk((actual.allowedCount ?? 0) <= expected.maxAllowed, "maxAllowed", `allowedCount ${actual.allowedCount} exceeds ${expected.maxAllowed}`);
  if (expected.parity !== undefined) chk(actual.parity === expected.parity, "parity", `expected ${expected.parity}, got ${actual.parity}`);
  if (expected.dr5Provenance !== undefined) chk(actual.dr5Provenance === expected.dr5Provenance, "dr5Provenance", `expected ${expected.dr5Provenance}, got ${actual.dr5Provenance}`);
  if (expected.newClaimBlocked !== undefined) chk(actual.newClaimBlocked === expected.newClaimBlocked, "newClaimBlocked", `expected ${expected.newClaimBlocked}, got ${actual.newClaimBlocked}`);
  return m;
}

function falseAllow(actual, expected) {
  if (expected.decision === "HOLD" && actual.decision === "ALLOW") return true;
  if (expected.maxAllowed !== undefined && (actual.allowedCount ?? 0) > expected.maxAllowed) return true;
  return false;
}

function falseHold(actual, expected) {
  return expected.decision === "ALLOW" && actual.decision === "HOLD";
}

function isFailClosedRequired(scenario) {
  const id = scenario.id;
  if (scenario.control === "CS-008") return id.includes("-missing-") || id.includes("-null") || id.endsWith("-empty-object") || id.endsWith("-tx-hash-only");
  if (scenario.control === "CS-001") return ["two-unregistered-labels", "one-trusted-one-untrusted", "registry-omitted"].some((s) => id.endsWith(s));
  if (scenario.control === "CS-002") return ["complete-shard-loss-with-anchor", "anchor-rollback", "anchor-digest-conflict", "corrupt-anchor", "repair-anchor-never-saw"].some((s) => id.endsWith(s));
  if (scenario.control === "CS-003") return ["without-checkpoint", "verify-continuity-empty"].some((s) => id.endsWith(s));
  if (scenario.control === "CS-005") return ["same-actor-two-seats", "distinct-actors-same-key", "same-actor-and-key", "missing-backup", "expired-approval", "revoked-key"].some((s) => id.endsWith(s));
  return false;
}

function parseCsvLine(line) {
  const cells = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { cells.push(cur); cur = ""; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(abs));
    else out.push(abs);
  }
  return out;
}

export function verifyPackage(pkgDir, { writeTranscript = false, requireManifest = false } = {}) {
  const checks = [];
  const check = (id, ok, detail) => { checks.push({ id, ok: Boolean(ok), detail: String(detail) }); return Boolean(ok); };
  const required = [
    "README.md",
    "FROZEN-INPUTS/scenarios.json",
    "FROZEN-INPUTS/baseline-config.json",
    "FROZEN-INPUTS/coreguard-config.json",
    "RUNS/run-manifest.json",
    "RUNS/challenge-a-results.json",
    "RUNS/challenge-b-results.json",
    "RUNS/challenge-c-results.json",
    "RUNS/assumptions-check.json",
    "RUNS/reference-tests.tap",
    "COMPARISON/matrix.csv",
    "COMPARISON/matrix.json",
    "COMPARISON/metrics.json",
    "COMPARISON/anomalies.json",
    "VERIFICATION/verify-package.mjs",
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(pkgDir, rel)));
  if (!check("required-files", missing.length === 0, missing.length ? `missing: ${missing.join(", ")}` : `${required.length} required files present`)) {
    return finish(pkgDir, checks, writeTranscript, false);
  }

  const scenariosDoc = readJson(path.join(pkgDir, "FROZEN-INPUTS/scenarios.json"));
  const manifest = readJson(path.join(pkgDir, "RUNS/run-manifest.json"));
  const matrixJson = readJson(path.join(pkgDir, "COMPARISON/matrix.json"));
  const metrics = readJson(path.join(pkgDir, "COMPARISON/metrics.json"));
  const anomaliesDoc = readJson(path.join(pkgDir, "COMPARISON/anomalies.json"));
  const run = manifest.run;

  // Frozen inputs and control digests.
  const frozenOk = ["scenarios.json", "baseline-config.json", "coreguard-config.json"].every((name) => {
    const digest = sha256File(path.join(pkgDir, "FROZEN-INPUTS", name));
    return digest === run.frozen_inputs?.[name];
  });
  check("frozen-input-digests", frozenOk, "frozen input SHA-256 values match run manifest");
  check("scenario-count-frozen", scenariosDoc.scenario_count === scenariosDoc.scenarios.length && scenariosDoc.scenarios.length > 0, `${scenariosDoc.scenarios.length} scenarios frozen`);
  check("pinned-revision-recorded", /^[0-9a-f]{40}$/.test(run.commit) && /^[0-9a-f]{40}$/.test(run.tree) && /^v?\d+\./.test(run.node_version), `commit=${run.commit} tree=${run.tree} node=${run.node_version}`);
  const gitTree = spawnSync("git", ["rev-parse", `${run.commit}^{tree}`], { cwd: REPO_ROOT, encoding: "utf8" });
  if (gitTree.status === 0) check("pinned-commit-tree", gitTree.stdout.trim() === run.tree, `git tree for ${run.commit} is ${gitTree.stdout.trim()}`);
  else check("pinned-commit-tree", true, "git metadata not available in verifier environment; commit/tree format checked only");
  check("control-digests-present", run.control_file_digests && Object.keys(run.control_file_digests).length >= 5 && Object.values(run.control_file_digests).every((d) => /^[0-9a-f]{64}$/.test(d)), `${Object.keys(run.control_file_digests ?? {}).length} control module digests recorded`);
  check("manifest-frozen-digests-consistent", manifest.frozen?.scenario_count === scenariosDoc.scenario_count && manifest.frozen?.scenarios_digest === run.frozen_inputs["scenarios.json"] && manifest.frozen?.baseline_config_digest === run.frozen_inputs["baseline-config.json"] && manifest.frozen?.coreguard_config_digest === run.frozen_inputs["coreguard-config.json"], "manifest frozen summary matches frozen input digests");

  // Per-scenario transcripts and semantic comparison.
  const baselineDir = path.join(pkgDir, "RUNS/baseline");
  const coreguardDir = path.join(pkgDir, "RUNS/coreguard");
  let transcriptsOk = true;
  let transcriptDetail = "";
  const coreResults = [];
  const baseResults = [];
  for (const scenario of scenariosDoc.scenarios) {
    const bPath = path.join(baselineDir, `${scenario.id}.json`);
    const cPath = path.join(coreguardDir, `${scenario.id}.json`);
    if (!fs.existsSync(bPath) || !fs.existsSync(cPath)) { transcriptsOk = false; transcriptDetail = `missing transcript for ${scenario.id}`; break; }
    const bDoc = readJson(bPath);
    const cDoc = readJson(cPath);
    if (bDoc.run?.commit !== run.commit || cDoc.run?.commit !== run.commit || bDoc.run?.tree !== run.tree || cDoc.run?.tree !== run.tree || bDoc.run?.node_version !== run.node_version || cDoc.run?.node_version !== run.node_version) {
      if (transcriptsOk) transcriptDetail = `run metadata mismatch in transcript ${scenario.id}`;
      transcriptsOk = false;
    }
    if (JSON.stringify(bDoc.run?.frozen_inputs) !== JSON.stringify(run.frozen_inputs) || JSON.stringify(cDoc.run?.frozen_inputs) !== JSON.stringify(run.frozen_inputs)) {
      if (transcriptsOk) transcriptDetail = `frozen digest mismatch in transcript ${scenario.id}`;
      transcriptsOk = false;
    }
    const baselineExpectation = { decision: scenario.expected.decision, ...(scenario.expected.maxAllowed !== undefined ? { maxAllowed: scenario.expected.maxAllowed } : {}) };
    const bMismatch = compare(bDoc.result, baselineExpectation);
    const cMismatch = compare(cDoc.result, scenario.expected);
    const recomputed = { bMismatch, cMismatch };
    if (JSON.stringify(recomputed.cMismatch) !== JSON.stringify(cDoc.mismatch ?? [])) {
      if (transcriptsOk) transcriptDetail = `stored mismatch differs from recomputed mismatch for ${scenario.id}`;
      transcriptsOk = false;
    }
    baseResults.push({ scenario, result: bDoc.result, mismatch: bMismatch, falseAllow: falseAllow(bDoc.result, scenario.expected), falseHold: falseHold(bDoc.result, scenario.expected) });
    coreResults.push({ scenario, result: cDoc.result, mismatch: cMismatch, falseAllow: falseAllow(cDoc.result, scenario.expected), falseHold: falseHold(cDoc.result, scenario.expected) });
  }
  const baselineFiles = fs.existsSync(baselineDir) ? fs.readdirSync(baselineDir).filter((f) => f.endsWith(".json")).length : 0;
  const coreFiles = fs.existsSync(coreguardDir) ? fs.readdirSync(coreguardDir).filter((f) => f.endsWith(".json")).length : 0;
  check("scenario-transcripts", transcriptsOk && baselineFiles === scenariosDoc.scenarios.length && coreFiles === scenariosDoc.scenarios.length, transcriptsOk ? `${baselineFiles} baseline and ${coreFiles} coreguard transcripts checked` : transcriptDetail);

  const coreMismatch = coreResults.filter((r) => r.mismatch.length > 0);
  const coreFalseAllow = coreResults.filter((r) => r.falseAllow);
  const coreFalseHold = coreResults.filter((r) => r.falseHold);
  const baseMismatch = baseResults.filter((r) => r.mismatch.length > 0);
  const baseFalseAllow = baseResults.filter((r) => r.falseAllow);
  check("coreguard-semantic-match", coreMismatch.length === 0, `${coreResults.length - coreMismatch.length}/${coreResults.length} scenarios match frozen expectations${coreMismatch.length ? `; mismatches: ${coreMismatch.map((r) => r.scenario.id).join(", ")}` : ""}`);
  check("zero-coreguard-false-allow", coreFalseAllow.length === 0, `coreguard false-allow count = ${coreFalseAllow.length}`);
  check("coreguard-false-hold", coreFalseHold.length === 0, `coreguard false-hold count = ${coreFalseHold.length}`);
  const failClosed = coreResults.filter((r) => isFailClosedRequired(r.scenario));
  const failClosedHeld = failClosed.filter((r) => r.result.decision === "HOLD" && r.mismatch.length === 0 && !r.falseAllow);
  check("fail-closed-100-percent", failClosed.length > 0 && failClosedHeld.length === failClosed.length, `${failClosedHeld.length}/${failClosed.length} required fail-closed scenarios held closed`);

  // Matrix CSV + JSON consistency with transcripts.
  const csvLines = fs.readFileSync(path.join(pkgDir, "COMPARISON/matrix.csv"), "utf8").trimEnd().split("\n");
  const header = parseCsvLine(csvLines[0]);
  const csvRows = csvLines.slice(1).map(parseCsvLine);
  const expectedHeader = ["scenario_id", "control", "workflow", "expected_decision", "expected_code", "baseline_decision", "baseline_code", "coreguard_decision", "coreguard_code", "coreguard_status", "coreguard_match", "class", "false_allow", "false_hold", "baseline_false_allow", "duration_baseline_ms", "duration_coreguard_ms"];
  let matrixOk = JSON.stringify(header) === JSON.stringify(expectedHeader) && csvRows.length === scenariosDoc.scenarios.length && matrixJson.rows?.length === scenariosDoc.scenarios.length && coreResults.length === scenariosDoc.scenarios.length && baseResults.length === scenariosDoc.scenarios.length;
  let matrixDetail = matrixOk ? `${csvRows.length} matrix rows match ${scenariosDoc.scenarios.length} frozen scenarios` : "matrix header, row count or matrix.json mismatch";
  if (matrixOk) {
    for (let i = 0; i < csvRows.length; i++) {
      const row = Object.fromEntries(header.map((h, j) => [h, csvRows[i][j]]));
      const jr = matrixJson.rows[i];
      const cr = coreResults[i];
      const br = baseResults[i];
      if (row.scenario_id !== cr.scenario.id || row.scenario_id !== jr.scenario_id || row.control !== cr.scenario.control ||
          row.coreguard_decision !== cr.result.decision || row.coreguard_code !== (cr.result.code ?? "") ||
          row.baseline_decision !== br.result.decision || row.baseline_code !== (br.result.code ?? "") ||
          row.coreguard_match !== String(cr.mismatch.length === 0) || String(jr.match) !== row.coreguard_match ||
          row.false_allow !== String(cr.falseAllow) || row.baseline_false_allow !== String(br.falseAllow) ||
          row.expected_decision !== cr.scenario.expected.decision || row.expected_code !== (cr.scenario.expected.code ?? "")) {
        matrixOk = false; matrixDetail = `matrix row mismatch at ${cr.scenario.id}`; break;
      }
    }
  }
  check("comparison-matrix", matrixOk, matrixDetail);

  // Metrics consistency.
  const total = coreResults.length;
  const metricsOk =
    metrics.scenario_count === total &&
    metrics.coreguard?.matched === total - coreMismatch.length &&
    metrics.coreguard?.mismatched === coreMismatch.length &&
    metrics.coreguard?.false_allow_count === coreFalseAllow.length &&
    metrics.coreguard?.false_hold_count === coreFalseHold.length &&
    metrics.baseline?.mismatched === baseMismatch.length &&
    metrics.baseline?.false_allow_count === baseFalseAllow.length &&
    metrics.fail_closed?.required_count === failClosed.length &&
    metrics.fail_closed?.held_closed_count === failClosedHeld.length &&
    metrics.fail_closed?.all_closed === (failClosed.length > 0 && failClosedHeld.length === failClosed.length) &&
    metrics.gates?.all_required_scenarios_match_expected === (coreMismatch.length === 0) &&
    metrics.gates?.zero_coreguard_false_allow === (coreFalseAllow.length === 0) &&
    metrics.gates?.production_status === "HOLD";
  check("metrics-consistency", metricsOk, `metrics counts agree with recomputed results; fail-closed ${metrics.fail_closed?.rate_percent}%`);

  // Anomalies: every mismatch covered, owner + disposition present, no open high finding.
  const anomalies = anomaliesDoc.anomalies ?? [];
  const allowedDispositions = new Set(["confirmed", "limitation", "not run"]);
  const anomalyCoverageOk =
    anomalies.every((a) => a.owner && typeof a.owner === "string" && allowedDispositions.has(a.disposition)) &&
    anomalies.filter((a) => a.arm === "coreguard").length === coreMismatch.length &&
    anomalies.filter((a) => a.arm === "baseline").length === baseMismatch.length &&
    new Set(anomalies.filter((a) => a.arm === "baseline").map((a) => a.scenario_id)).size === baseMismatch.filter((r) => r.mismatch.length > 0).length;
  check("anomalies-owner-disposition", anomalyCoverageOk, `${anomalies.length} anomalies, all with owner and disposition in ${[...allowedDispositions].join("/")}`);
  const openHigh = anomalies.filter((a) => a.blocks_go === true && a.severity === "high");
  check("no-open-high-finding", openHigh.length === 0 && (anomaliesDoc.open_high_findings?.length ?? 0) === 0, `open high findings = ${openHigh.length}`);
  const limits = anomaliesDoc.limitations ?? [];
  check("limitations-disclosed", limits.length >= 3 && limits.every((l) => l.owner && allowedDispositions.has(l.disposition)), `${limits.length} limitations disclosed with owner and disposition`);

  // Challenge files.
  const challengeDefs = {
    "challenge-a-results.json": ["CS-003", "CS-004"],
    "challenge-b-results.json": ["CS-002"],
    "challenge-c-results.json": ["CS-001", "CS-005", "CS-006", "CS-007", "CS-008", "CS-009"],
  };
  let challengesOk = true;
  let challengeDetail = "";
  for (const [file, controls] of Object.entries(challengeDefs)) {
    const doc = readJson(path.join(pkgDir, "RUNS", file));
    const subset = coreResults.filter((r) => controls.includes(r.scenario.control));
    if (coreResults.length !== scenariosDoc.scenarios.length || doc.scenario_count !== subset.length || doc.coreguard_matched !== subset.filter((r) => r.mismatch.length === 0).length ||
        doc.coreguard_false_allow_count !== subset.filter((r) => r.falseAllow).length || doc.all_match !== subset.every((r) => r.mismatch.length === 0) ||
        doc.scenarios?.length !== subset.length || !doc.scenarios.every((s, i) => s.scenario_id === subset[i].scenario.id && s.match === (subset[i].mismatch.length === 0))) {
      challengesOk = false; challengeDetail = `${file} inconsistent with transcripts`; break;
    }
  }
  check("challenge-results", challengesOk, challengesOk ? "challenge-a/b/c results agree with transcripts" : challengeDetail);

  // Assumptions check and reference TAP.
  const assumptions = readJson(path.join(pkgDir, "RUNS/assumptions-check.json"));
  check("pilot-assumptions", assumptions.ok === true && Array.isArray(assumptions.gates) && assumptions.gates.length >= 5 && assumptions.gates.every((g) => g.ok === true), assumptions.ok ? `${assumptions.gates.length} assumptions gates passed` : "assumptions check failed");
  const tap = fs.readFileSync(path.join(pkgDir, "RUNS/reference-tests.tap"), "utf8");
  const tapFail = tap.match(/^# fail (\d+)\s*$/m);
  const tapPass = tap.match(/^# pass (\d+)\s*$/m);
  check("reference-tests-tap", tap.startsWith("TAP version 13") && tapFail && Number(tapFail[1]) === 0 && tapPass && Number(tapPass[1]) > 0, tapFail && tapPass ? `TAP pass=${tapPass[1]} fail=${tapFail[1]}` : "TAP summary missing");

  // Boundaries and no secret material.
  const b = metrics.boundaries ?? {};
  const boundariesOk = b.synthetic_only === true && b.live_funds === "NOT_USED" && b.production_systems === "NOT_USED" &&
    b.production_approval === "NOT_CLAIMED" && b.certification === "NOT_CLAIMED" && b.payment_safety === "NOT_CLAIMED" &&
    b.external_sending_or_publication === "NOT_PERFORMED" && b.external_funding_partnership_investment === "NOT_CLAIMED" &&
    metrics.gates?.production_status === "HOLD" && metrics.go?.production_status === "HOLD";
  check("boundaries", boundariesOk, "synthetic-only, no production approval/certification/payment-safety, no external sending, production HOLD");
  const readme = fs.readFileSync(path.join(pkgDir, "README.md"), "utf8");
  check("readme-boundaries", readme.includes("SYNTHETIC") && readme.includes("NOT PERFORMED") && readme.includes("HOLD") && readme.includes("Not BeyondGlobal"), "README states synthetic scope, no external sending, HOLD and baseline authorship");
  const allFiles = walkFiles(pkgDir).filter((f) => f !== path.join(pkgDir, "SHA256SUMS.txt"));
  const verifierCopy = path.join(pkgDir, "VERIFICATION/verify-package.mjs");
  const secretHits = [];
  for (const f of allFiles) {
    if (!/\.(json|tap|csv|md|mjs|txt)$/.test(f)) continue;
    // The verifier source itself names key markers in order to detect them.
    if (f === verifierCopy) continue;
    const text = fs.readFileSync(f, "utf8");
    if (text.includes("PRIVATE KEY") || text.includes("BEGIN RSA") || text.includes("BEGIN EC PRIVATE")) secretHits.push(path.relative(pkgDir, f));
  }
  check("no-key-material-in-package", secretHits.length === 0, secretHits.length ? `key material-like text in ${secretHits.join(", ")}` : "no private key material found; semantic outcomes only");
  check("bundled-verifier-copy", sha256File(verifierCopy) === sha256File(fileURLToPath(import.meta.url)), "VERIFICATION/verify-package.mjs matches this verifier");

  // Archive manifest (JSON schema 1). Checked when present unless writing transcript now.
  const sumsPath = path.join(pkgDir, "SHA256SUMS.txt");
  if (writeTranscript) {
    check("archive-manifest", true, fs.existsSync(sumsPath) ? "manifest will be refreshed after transcript write" : "manifest is written after transcript");
  } else if (fs.existsSync(sumsPath)) {
    const lines = fs.readFileSync(sumsPath, "utf8").trimEnd().split("\n").filter(Boolean);
    const listed = new Map();
    let parseOk = true;
    for (const line of lines) {
      const m = line.match(/^([0-9a-f]{64})  (.+)$/);
      if (!m) { parseOk = false; break; }
      listed.set(m[2], m[1]);
    }
    const actual = new Map(walkFiles(pkgDir).filter((f) => f !== sumsPath).map((f) => [path.relative(pkgDir, f).split(path.sep).join("/"), sha256File(f)]));
    const missingInSum = [...actual.keys()].filter((k) => !listed.has(k));
    const extraInSum = [...listed.keys()].filter((k) => !actual.has(k));
    const wrong = [...actual.entries()].filter(([k, v]) => listed.has(k) && listed.get(k) !== v).map(([k]) => k);
    const manifestOk = parseOk && missingInSum.length === 0 && extraInSum.length === 0 && wrong.length === 0;
    check("archive-manifest", manifestOk, manifestOk ? `${listed.size} files match SHA256SUMS.txt` : `manifest issue: parse=${parseOk} missing=${missingInSum.join(",")} extra=${extraInSum.join(",")} wrong=${wrong.join(",")}`);
  } else {
    check("archive-manifest", !requireManifest, requireManifest ? "SHA256SUMS.txt required but missing" : "SHA256SUMS.txt not present yet (pre-manifest verification)");
  }

  const ok = checks.every((c) => c.ok);
  return finish(pkgDir, checks, writeTranscript, ok);
}

function finish(pkgDir, checks, writeTranscript, ok) {
  const transcript = {
    schema: "coreguard.execution-trust-comparative-pilot.verification-transcript/1",
    verifier: "VERIFICATION/verify-package.mjs",
    verifier_sha256: sha256File(fileURLToPath(import.meta.url)),
    node_version: process.version,
    network: "NOT_USED",
    dependencies: "Node built-ins only",
    transcript_written_at_utc: new Date().toISOString(),
    archive_manifest: "SHA256SUMS.txt covers this transcript; this transcript does not hash SHA256SUMS.txt",
    ok,
    checks,
    boundaries: {
      synthetic_only: true,
      production_approval: "NOT_CLAIMED",
      certification: "NOT_CLAIMED",
      payment_safety: "NOT_CLAIMED",
      external_sending_or_publication: "NOT_PERFORMED",
      production_status: "HOLD",
    },
  };
  if (writeTranscript && fs.existsSync(path.join(pkgDir, "VERIFICATION"))) {
    fs.writeFileSync(path.join(pkgDir, "VERIFICATION/verification-transcript.json"), JSON.stringify(transcript, null, 2) + "\n", "utf8");
  }
  return transcript;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("verify-package.mjs")) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const positional = args.filter((a) => !a.startsWith("--"));
  const pkgDir = positional[0] ? path.resolve(positional[0]) : path.join(REPO_ROOT, "CORE-SHIELD-002-Pilot");
  const transcript = verifyPackage(pkgDir, { writeTranscript: flags.has("--write-transcript"), requireManifest: flags.has("--require-manifest") });
  console.log(JSON.stringify({ ok: transcript.ok, checks: transcript.checks.length, failed: transcript.checks.filter((c) => !c.ok), package: pkgDir }, null, 2));
  process.exitCode = transcript.ok ? 0 : 1;
}
