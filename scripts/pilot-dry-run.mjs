import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

function arg(name){ const i=process.argv.indexOf(name); return i>=0 ? process.argv[i+1] : undefined; }
function sha256(p){ return "sha256:"+createHash("sha256").update(fs.readFileSync(p)).digest("hex"); }

const outDir = path.resolve(arg("--out") || "artifacts/pilot-dry-run");
fs.mkdirSync(outDir, { recursive:true });
const root = process.cwd();

function run(cmd, args){
  const r = spawnSync(cmd, args, { cwd: root, encoding:"utf8" });
  return { status:r.status, stdout:r.stdout||"", stderr:r.stderr||"" };
}

const recipOut = path.join(outDir, "reciprocal");
const r1 = run(process.execPath, ["scripts/aer1-reciprocal.mjs","--out",recipOut]);
let recip = null;
try { recip = JSON.parse(fs.readFileSync(path.join(recipOut,"report.json"),"utf8")); } catch {}
const recipOk = r1.status === 0 && recip && recip.ok === true;

const bundleOut = path.join(outDir, "boundary-bundle");
const r2 = run(process.execPath, ["scripts/boundary-evidence-bundle.mjs","--out",bundleOut]);
let bundle = null;
try { bundle = JSON.parse(fs.readFileSync(path.join(bundleOut,"manifest.json"),"utf8")); } catch {}
const bundleOk = r2.status === 0 && bundle && bundle.contract === "CG-BOUNDARY-EVIDENCE-BUNDLE/1";

const record = {
  contract: "CG-PILOT-DRY-RUN/1",
  generated_at: new Date().toISOString(),
  status: (recipOk && bundleOk) ? "PASS" : "FAIL",
  boundary: {
    paid_customer_commercial_validation: "NOT_PROVEN",
    external_security_audit: "NOT_PERFORMED",
    distributed_replay: "VERIFIED_LOCAL_SHARED_STORE_SIMULATION_ONLY",
    production_multi_region_consensus_ha: "NOT_BUILT",
    production_kms_hsm_ops: "PARTIAL_NOT_BUILT"
  },
  checks: {
    reciprocal: { ok: recipOk, exit: r1.status, fixtures_pass: recip?.summary?.coreguard_fixtures?.pass ?? null, fixtures_total: recip?.summary?.coreguard_fixtures?.total ?? null, corpus_ok: recip?.summary?.aer1_corpus?.ok ?? null, not_evaluated: recip?.summary?.aer1_corpus?.not_evaluated_vectors ?? null, report_sha256: fs.existsSync(path.join(recipOut,"report.json")) ? sha256(path.join(recipOut,"report.json")) : null },
    boundary_bundle: { ok: bundleOk, exit: r2.status, manifest_sha256: fs.existsSync(path.join(bundleOut,"manifest.json")) ? sha256(path.join(bundleOut,"manifest.json")) : null }
  },
  notes: [
    "This is an internal dry-run only. No paid customer, no signed commercial contract, no production pilot.",
    "Distributed replay evidence is local shared-store simulation only.",
    "KMS/HSM and external audit remain unproven/not performed."
  ]
};

fs.writeFileSync(path.join(outDir,"pilot-dry-run-record.json"), JSON.stringify(record,null,2)+"\n");
fs.writeFileSync(path.join(outDir,"pilot-dry-run-record.md"), `# Pilot Dry-Run Record\n\n- Status: **${record.status}**\n- Generated: ${record.generated_at}\n- Reciprocal: ${recipOk ? "PASS" : "FAIL"} (fixtures ${record.checks.reciprocal.fixtures_pass}/${record.checks.reciprocal.fixtures_total}, corpus ok=${record.checks.reciprocal.corpus_ok}, notEvaluated=${record.checks.reciprocal.not_evaluated})\n- Boundary bundle: ${bundleOk ? "PASS" : "FAIL"}\n\n## Boundaries (honest)\n- Paid customer/commercial validation: NOT_PROVEN\n- External security audit: NOT_PERFORMED\n- Distributed replay: VERIFIED_LOCAL_SHARED_STORE_SIMULATION_ONLY\n- Production multi-region consensus/HA: NOT_BUILT\n- Production KMS/HSM + ops: PARTIAL_NOT_BUILT\n`);
console.log(JSON.stringify({ok: record.status==="PASS", outDir, record: path.join(outDir,"pilot-dry-run-record.json")}));
process.exit(record.status==="PASS" ? 0 : 1);
