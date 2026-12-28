import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

function sha256File(p) {
  const b = fs.readFileSync(p);
  return "sha256:" + createHash("sha256").update(b).digest("hex");
}
function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }
function arg(name) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i+1] : undefined; }

const outDir = path.resolve(arg("--out") || "artifacts/boundary-evidence-bundle");
fs.mkdirSync(outDir, { recursive: true });
const root = process.cwd();

const items = [
  "scripts/aer1-reciprocal.mjs",
  "scripts/key-lifecycle.mjs",
  "packages/agent-commerce/prod/key-lifecycle.mjs",
  "packages/agent-commerce/prod/v2-evidence.mjs",
  "packages/agent-commerce/prod/v2-atomic-acceptance.mjs",
  "packages/agent-commerce/prod/sqlite-storage.mjs",
  "test/integrations/key-lifecycle.test.mjs",
  "test/integrations/key-lifecycle-cli.test.mjs",
  "test/integrations/distributed-replay-simulation.test.mjs",
  "test/integrations/distributed-replay-stress.test.mjs",
  "docs/security/EXTERNAL-AUDIT-PACK.md",
  "docs/pilot/COMMERCIAL-PILOT-PACK.md",
  "G099_BOUNDARY_CLOSURE_REPORT.md",
  "G096_AER1_V162_CHECK_LEDGER.json",
  "interop/aer1-reciprocal/manifest.json",
].map(rel => {
  const abs = path.join(root, rel);
  return { path: rel, exists: exists(abs), sha256: exists(abs) ? sha256File(abs) : null, bytes: exists(abs) ? fs.statSync(abs).size : null };
});

const manifest = {
  contract: "CG-BOUNDARY-EVIDENCE-BUNDLE/1",
  generated_at: new Date().toISOString(),
  root: ".",
  note: "Evidence bundle manifest (hashes only). NOT an external audit, NOT paid-customer validation, NOT production-HA certification.",
  status: {
    external_security_audit: "NOT_PERFORMED",
    paid_customer_commercial_validation: "NOT_PROVEN",
    distributed_replay_local_shared_store_simulation: "VERIFIED_LOCAL_SIMULATION",
    production_multi_region_consensus_ha: "NOT_BUILT",
    production_kms_hsm_ops: "PARTIAL_NOT_BUILT"
  },
  items,
  missing: items.filter(i => !i.exists).map(i => i.path)
};

fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
fs.writeFileSync(path.join(outDir, "README.md"), `# Boundary Evidence Bundle (manifest)\n\nGenerated: ${manifest.generated_at}\n\nThis folder contains a hash manifest of key boundary evidence artifacts.\nIt is NOT an external audit report, NOT customer validation, and NOT a production HA/KMS certification.\n\n- External security audit: NOT_PERFORMED\n- Paid customer/commercial validation: NOT_PROVEN\n- Distributed replay: local shared-store simulation verified; production HA/consensus NOT_BUILT\n- Production KMS/HSM + ops: PARTIAL / NOT_BUILT\n`);
console.log(JSON.stringify({ ok: true, outDir, files: items.length, missing: manifest.missing.length }));
