// End-to-end proof for the CoreGuard decision record over a real execution receipt:
//   1. run the emitter and check its bytes equal the committed decision.json;
//   2. build a pair pack (decision.json + manifest.json + provided receipt + pair record)
//      in a temp directory, pinned with the manifest SHA-256;
//   3. run verify_pair.py with the pin and show its output and exit code.
//
// The execution receipt is supplied by the caller (--zambo-execution <path>), read in
// place and never written into the repository. The pair record generated in the temp
// directory is synthetic and labelled DEMO_PAIR_OVER_PROVIDED_RECEIPT.
//
// Optional evidence citation: --model-a <dir> --model-a-pin <sha256:...> adds
// inputs.evidence to the pair payload citing the untouched Model A v0.7 package by its
// external manifest pin and bundle.json digest. The pin is required and must come from
// outside the package; the Model A files are only read, never written.
//
// Usage: node examples/aer1-decision-binding/prove.mjs --zambo-execution <path> [--pack-out <dir>] [--python <bin>] [--model-a <dir> --model-a-pin <sha256:...>]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canonicalJson, decide, sha256 } from "./emit.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAIR_TOOL = "bind_authorization_decision_to_execution_receipt";
const DEMO_PROVENANCE_CLASS = "DEMO_PAIR_OVER_PROVIDED_RECEIPT";
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;

function parseArgs(argv) {
  const out = { zamboExecution: null, packOut: null, python: process.env.PYTHON || "python3", modelA: null, modelAPin: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--zambo-execution") out.zamboExecution = argv[++i];
    else if (argv[i] === "--pack-out") out.packOut = argv[++i];
    else if (argv[i] === "--python") out.python = argv[++i];
    else if (argv[i] === "--model-a") out.modelA = argv[++i];
    else if (argv[i] === "--model-a-pin") out.modelAPin = argv[++i];
    else {
      console.error(`unknown argument: ${argv[i]}`);
      process.exit(2);
    }
  }
  if (!out.zamboExecution) {
    console.error("PROVE: FAIL — --zambo-execution <path> is required (real receipt only)");
    process.exit(2);
  }
  if (out.modelAPin && !out.modelA) {
    console.error("PROVE: FAIL — --model-a-pin requires --model-a <dir>");
    process.exit(2);
  }
  if (out.modelA && !out.modelAPin) {
    console.error("PROVE: FAIL — --model-a requires --model-a-pin <sha256:...> (external pin)");
    process.exit(2);
  }
  if (out.modelA && !SHA256_RE.test(out.modelAPin)) {
    console.error("PROVE: FAIL — --model-a-pin must be sha256:<64 hex>");
    process.exit(2);
  }
  return out;
}

// Optional citation of the untouched Model A v0.7 package in inputs.evidence. Reads the
// package bytes, checks them against the external manifest pin, and returns the citation.
function buildEvidenceCitation(dir, pin) {
  const dirPath = path.resolve(dir);
  const manifestBytes = fs.readFileSync(path.join(dirPath, "manifest.json"));
  const actualPin = sha256(manifestBytes);
  if (actualPin !== pin) {
    console.error(`PROVE: FAIL — Model A manifest pin mismatch: expected ${pin}, actual ${actualPin}`);
    process.exit(1);
  }
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  const entry = (manifest.files || {})["bundle.json"];
  const bundleBytes = fs.readFileSync(path.join(dirPath, "bundle.json"));
  const bundleHash = sha256(bundleBytes);
  const entrySha = typeof entry === "string" ? entry : entry && entry.sha256;
  const entryBytes = entry && typeof entry === "object" ? entry.bytes : undefined;
  if (entrySha !== bundleHash || (entryBytes !== undefined && entryBytes !== bundleBytes.length)) {
    console.error("PROVE: FAIL — Model A bundle.json does not match its manifest entry");
    process.exit(1);
  }
  return {
    schema: "coreguard.evidence-citation/1",
    package: "vaultfire-model-a",
    version: "0.7",
    manifest_sha256: pin,
    bundle_sha256: bundleHash,
  };
}

// Pair record citing {id, output_hash} for the decision and the provided receipt.
function pairRecord({ decision, decisionHash, receipt, resultText, evidenceCitation = null }) {
  const inputs = {
    decision: { id: decision.id, output_hash: decisionHash },
    execution_receipt: { id: receipt.id, output_hash: receipt.output_hash },
    tool_call: decision.tool_call,
  };
  if (evidenceCitation) inputs.evidence = evidenceCitation;
  const outputs = {
    decision: { id: decision.id, output_hash: decisionHash },
    execution_receipt: { id: receipt.id, output_hash: receipt.output_hash },
    result_text: resultText,
    verdict: "pair_bound",
  };
  const payload = { inputs, outputs, tool: PAIR_TOOL };
  const payloadBytes = Buffer.from(canonicalJson(payload), "utf8");
  const meta = {
    created_at: "2026-12-29T00:00:01Z",
    id: "5a17e71c-0000-4000-8000-000000000002",
    provenance_class: DEMO_PROVENANCE_CLASS,
    tool: PAIR_TOOL,
  };
  return {
    id: meta.id,
    receipt_schema_version: "0.4",
    receipt_type: "execution",
    created_at: meta.created_at,
    provenance_class: meta.provenance_class,
    tool: meta.tool,
    hash_algorithm: "sha256",
    canonical_bytes: payloadBytes.toString("base64"),
    canonical_byte_length: payloadBytes.length,
    output_hash: sha256(payloadBytes),
    metadata_hash: sha256(Buffer.from(canonicalJson(meta), "utf8")),
  };
}

const args = parseArgs(process.argv.slice(2));
const { decision, bytes, outputHash } = decide();
const committed = fs.readFileSync(path.join(HERE, "decision.json"));
if (!bytes.equals(committed)) {
  console.error("PROVE: FAIL — emitter output differs from the committed decision.json");
  process.exit(1);
}
const manifestBytes = fs.readFileSync(path.join(HERE, "manifest.json"));
const pin = sha256(manifestBytes);
const manifest = JSON.parse(manifestBytes.toString("utf8"));
const entry = manifest.files["decision.json"];
if (!entry || entry.sha256 !== outputHash || entry.bytes !== bytes.length) {
  console.error("PROVE: FAIL — committed manifest.json does not pin the emitted decision.json (re-run emit.mjs)");
  process.exit(1);
}

const packDir = args.packOut ? path.resolve(args.packOut) : fs.mkdtempSync(path.join(os.tmpdir(), "cg-aer1-prove-"));
fs.mkdirSync(packDir, { recursive: true });
fs.writeFileSync(path.join(packDir, "decision.json"), bytes);
fs.writeFileSync(path.join(packDir, "manifest.json"), manifestBytes);

const evidenceCitation = args.modelA ? buildEvidenceCitation(args.modelA, args.modelAPin) : null;
const receiptPath = path.resolve(args.zamboExecution);
const zexec = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
const pair = pairRecord({
  decision,
  decisionHash: outputHash,
  receipt: zexec.receipt,
  resultText: zexec.result_text,
  evidenceCitation,
});
fs.writeFileSync(path.join(packDir, "zambo_execution.json"), JSON.stringify(zexec, null, 2) + "\n");
fs.writeFileSync(path.join(packDir, "pair.json"), JSON.stringify(pair, null, 2) + "\n");

console.log(`emitter decision.json: ${bytes.length} bytes, output_hash ${outputHash}`);
console.log(`manifest pin (external, SHA-256 of manifest.json): ${pin}`);
if (evidenceCitation) {
  console.log(`evidence citation: ${evidenceCitation.package} ${evidenceCitation.version}, manifest ${evidenceCitation.manifest_sha256}, bundle ${evidenceCitation.bundle_sha256}`);
}
console.log(`receipt source: ${receiptPath}`);
console.log(`pack dir: ${packDir}`);
console.log("");

const verifyArgs = [path.join(HERE, "verify_pair.py"), packDir, "--expected-manifest-sha256", pin];
if (args.modelA) verifyArgs.push("--model-a-dir", path.resolve(args.modelA));
const run = spawnSync(args.python, verifyArgs, {
  encoding: "utf8",
});
process.stdout.write(run.stdout || "");
process.stderr.write(run.stderr || "");
if (run.status === 0) {
  console.log("");
  console.log("PROVE: OK — emitter output is pinned and verify_pair.py exited 0");
} else {
  console.error(`PROVE: FAIL — verify_pair.py exited ${run.status}`);
}
process.exit(run.status ?? 1);
