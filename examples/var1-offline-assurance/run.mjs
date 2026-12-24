#!/usr/bin/env node
/**
 * Offline assurance baseline runner.
 *
 *   node examples/var1-offline-assurance/run.mjs            check committed baseline.json
 *   node examples/var1-offline-assurance/run.mjs --write    rewrite baseline.json
 *
 * Exits 0 only when every probe lands on its expected result, both profiles
 * report at least one named gap, and (in check mode) the generated report is
 * byte-identical to the committed baseline.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildBaselineReport, serializeReport, NACHWEIS_RECEIPT_ID, VAR1_RECEIPT_ID } from "./assurance.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = path.join(HERE, "baseline.json");

export function checkReport(report) {
  const failures = [];
  const push = (name, ok, detail) => {
    if (!ok) failures.push({ name, detail });
  };

  push("two profiles present", report.records?.var1 && report.records?.nachweis_v1, Object.keys(report.records ?? {}));
  const probes = [...(report.records?.var1?.probes ?? []), ...(report.records?.nachweis_v1?.probes ?? [])];
  for (const p of probes) push("probe " + p.name, p.ok === true, p.actual);
  push("VAR/1 baseline is VERIFIED", report.records?.var1?.offline_result === "VERIFIED", report.records?.var1?.offline_result);
  push("VAR/1 offline consistency is VERIFIED", report.records?.var1?.offline_consistency === "VERIFIED", report.records?.var1?.offline_consistency);
  push("VAR/1 verified existence stays open", report.records?.var1?.verified_existence === "NOT_ESTABLISHED_OFFLINE", report.records?.var1?.verified_existence);
  push("VAR/1 receipt id matches fixture", report.records?.var1?.subject?.receipt_id === VAR1_RECEIPT_ID, report.records?.var1?.subject?.receipt_id);
  push("nachweis baseline is ok", report.records?.nachweis_v1?.offline_result === "ok", report.records?.nachweis_v1?.offline_result);
  push("verified existence stays open for both profiles", report.records?.var1?.verified_existence === "NOT_ESTABLISHED_OFFLINE" && report.records?.nachweis_v1?.verified_existence === "NOT_ESTABLISHED_OFFLINE", "missing");
  push("headline risks are named", (report.verification_scope?.headline_risks ?? []).length >= 2, "missing");
  push("nachweis receipt id matches fixture", report.records?.nachweis_v1?.subject?.receipt_id === NACHWEIS_RECEIPT_ID, report.records?.nachweis_v1?.subject?.receipt_id);
  push("VAR/1 names gaps", (report.records?.var1?.not_established_offline ?? []).length > 0, "none");
  push("nachweis names gaps", (report.records?.nachweis_v1?.not_established_offline ?? []).length > 0, "none");
  for (const profile of ["var1", "nachweis_v1"]) {
    push(profile + " future-dated clock gap named", (report.records?.[profile]?.not_established_offline ?? []).some((g) => g.code === "CLOCK_ANCHOR_MISSING"), "missing");
  }
  return { ok: failures.length === 0, failures, probes };
}

function main(argv) {
  const write = argv.includes("--write");
  const report = buildBaselineReport();
  const text = serializeReport(report);
  const check = checkReport(report);

  for (const profile of [report.records.var1, report.records.nachweis_v1]) {
    console.log("");
    console.log(profile.profile + " | offline_consistency=" + profile.offline_consistency + " | verified_existence=" + profile.verified_existence + " | established=" + profile.established_offline.length + " | gaps=" + profile.not_established_offline.length);
    for (const p of profile.probes) {
      console.log("  " + (p.ok ? "PASS" : "FAIL") + "  " + p.name + " -> " + p.actual);
    }
    console.log("  gaps: " + profile.not_established_offline.map((g) => g.code).join(", "));
  }
  console.log("");
  console.log("summary: probes " + report.summary.probes_as_expected + "/" + report.summary.probes_total + " as expected, facts " + report.summary.established_offline_facts + ", named gaps " + report.summary.named_gaps);

  let baselineOk = true;
  if (write) {
    fs.writeFileSync(BASELINE_PATH, text);
    console.log("wrote " + path.relative(process.cwd(), BASELINE_PATH));
  } else {
    const committed = fs.readFileSync(BASELINE_PATH, "utf8");
    baselineOk = committed === text;
    console.log("baseline.json " + (baselineOk ? "matches a fresh run byte for byte" : "DIFFERS from a fresh run; rerun with --write if the change is intended"));
  }

  if (!check.ok) {
    for (const f of check.failures) console.log("FAILED: " + f.name + " (" + JSON.stringify(f.detail) + ")");
  }
  const ok = check.ok && baselineOk;
  console.log(ok ? "VAR1-OFFLINE-ASSURANCE: PASS" : "VAR1-OFFLINE-ASSURANCE: FAIL");
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
