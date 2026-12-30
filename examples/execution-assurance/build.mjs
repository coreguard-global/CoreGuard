// Build the committed synthetic CoreGuard Execution Assurance fixture.
//
// Writes:
//   examples/execution-assurance/anchor/trust-anchor.json   (external trust anchor)
//   examples/execution-assurance/pack/*                     (evidence pack)
//   examples/execution-assurance/expectations.json          (pins + evaluation time + expected outcome)
//
// Deterministic: fixed synthetic keys and times mean the committed bytes are
// reproducible. Run: node examples/execution-assurance/build.mjs
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EVAL_NOW, buildAssuranceBundle, writePack } from "./assurance.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

export function buildFixtureBytes(options = {}) {
  return buildAssuranceBundle(options);
}

function main() {
  const bundle = buildFixtureBytes();
  const anchorDir = join(HERE, "anchor");
  const packDir = join(HERE, "pack");
  mkdirSync(anchorDir, { recursive: true });
  rmSync(packDir, { recursive: true, force: true });
  writeFileSync(join(anchorDir, "trust-anchor.json"), bundle.anchorBytes);
  writePack(packDir, bundle.packFiles);
  const expectations = {
    schema: "coreguard.execution-assurance.expectations/1",
    statement: "Reviewer sheet: pins are taken from the pinned revision, the trust anchor lives outside the pack, and evaluation time is explicit. Synthetic fixture only.",
    evaluation_time: EVAL_NOW,
    trust_anchor_file: "anchor/trust-anchor.json",
    pack_dir: "pack",
    trust_anchor_pin: bundle.pins.anchorPin,
    manifest_pin: bundle.pins.manifestPin,
    expected_outcome: "EXECUTION ASSURANCE VERIFIED",
    expected_exit_code: 0,
    decision_id: bundle.records.decision.id,
    decision_hash: bundle.records.attestation.decision_hash,
    nonce: bundle.records.attestation.nonce,
    synthetic: true,
  };
  writeFileSync(join(HERE, "expectations.json"), JSON.stringify(expectations, null, 2) + "\n");
  console.log(`anchor pin: ${bundle.pins.anchorPin}`);
  console.log(`manifest pin: ${bundle.pins.manifestPin}`);
  console.log("Wrote anchor/trust-anchor.json, pack/* and expectations.json");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
