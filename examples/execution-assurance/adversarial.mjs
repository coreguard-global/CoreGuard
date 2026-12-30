// Adversarial suite for the CoreGuard Execution Assurance reference bundle.
//
// Every case builds a synthetic bundle in a temp directory, mutates one layer,
// reseals the manifest when an attacker could, and runs the cold verifier.
// Expected outcome classes and exit codes:
//   0 = EXECUTION ASSURANCE VERIFIED
//   1 = CHAIN VERIFICATION FAILED (hash, signature, key, pin, structure)
//   2 = REJECTED (authentic records, disallowed or uncovered chain)
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EVAL_NOW,
  anchorBytes,
  buildAssuranceBundle,
  digest,
  keypairFromSeed,
  sealBundle,
  signRecord,
  verifyAssurance,
  writePack,
} from "./assurance.mjs";
import { canonicalJson } from "../aer1-approval-binding/chain.mjs";

function rebuildRecord(oldRecord, payload, key, keyId) {
  const bytes = Buffer.from(canonicalJson(payload), "utf8");
  const meta = { created_at: oldRecord.created_at, id: oldRecord.id, provenance_class: oldRecord.provenance_class, tool: oldRecord.tool };
  const rebuilt = {
    ...oldRecord,
    canonical_bytes: bytes.toString("base64"),
    canonical_byte_length: bytes.length,
    output_hash: digest(bytes),
    input_hash: digest(Buffer.from(canonicalJson(payload.inputs), "utf8")),
    metadata_hash: digest(Buffer.from(canonicalJson(meta), "utf8")),
  };
  return signRecord(rebuilt, key.privateKey, keyId);
}

const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");

function materialize(bundle) {
  const dir = mkdtempSync(join(tmpdir(), "cg-assurance-"));
  const packDir = join(dir, "pack");
  const anchorPath = join(dir, "trust-anchor.json");
  writePack(packDir, bundle.packFiles);
  writeFileSync(anchorPath, bundle.anchorBytes);
  const pins = { ...bundle.pins, anchorPin: digest(bundle.anchorBytes) };
  return { dir, packDir, anchorPath, pins };
}

function readPack(packDir) {
  const out = {};
  for (const name of ["decision.json", "decision_attestation.json", "offer.json", "acceptance.json", "execution.json", "packet.json", "scope.json", "manifest.json"]) {
    try { out[name] = readFileSync(join(packDir, name)); } catch { /* absent */ }
  }
  return out;
}

function reseal(packDir, files) {
  const packFiles = { ...files };
  const { manifestPin } = sealBundle(packFiles);
  for (const [name, bytes] of Object.entries(packFiles)) writeFileSync(join(packDir, name), bytes);
  return manifestPin;
}

function buildCase(options = {}, mutation = null, verifyOptions = {}) {
  const bundle = buildAssuranceBundle(options);
  const { dir, packDir, anchorPath, pins } = materialize(bundle);
  let manifestPin = pins.manifestPin;
  let anchorPin = pins.anchorPin;
  let anchorFilePath = anchorPath;
  let now = verifyOptions.now ?? EVAL_NOW;
  let seenDecisions = null;

  if (mutation) {
    const files = readPack(packDir);
    const record = (name) => JSON.parse(files[name].toString("utf8"));
    const put = (name, value) => { files[name] = json(value); };
    const ctx = {
      files, record, put, bundle, packDir,
      reseal: () => {
        manifestPin = reseal(packDir, files);
        return manifestPin;
      },
      resealAnchor: (anchor) => {
        const bytes = anchorBytes(anchor);
        writeFileSync(join(packDir, "..", "trust-anchor.json"), bytes);
        anchorPin = digest(bytes);
        return anchorPin;
      },
      issuerKey: bundle.keys.issuer,
      executorKey: bundle.keys.executor,
    };
    const result = mutation(ctx) ?? {};
    if ("manifestPin" in result) manifestPin = result.manifestPin;
    if ("anchorPin" in result) anchorPin = result.anchorPin;
    if (result.anchorPath) anchorFilePath = result.anchorPath;
    if ("now" in result) now = result.now;
    if ("seenDecisions" in result) seenDecisions = result.seenDecisions;
    if (result.dir) return result;
  }
  return { dir, packDir, anchorPath: anchorFilePath, anchorPin, manifestPin, now, seenDecisions };
}

function verifyPack(c) {
  return verifyAssurance(c.packDir, {
    anchorPath: c.anchorPath,
    anchorPin: c.anchorPin,
    manifestPin: c.manifestPin,
    now: c.now,
    seenDecisions: c.seenDecisions,
  });
}

function expectedClass(exitCode) {
  return exitCode === 0 ? "EXECUTION ASSURANCE VERIFIED" : exitCode === 2 ? "REJECTED" : "CHAIN VERIFICATION FAILED";
}

function outcomeClass(result) {
  if (result.outcome === "EXECUTION ASSURANCE VERIFIED") return "EXECUTION ASSURANCE VERIFIED";
  if (result.outcome === "CHAIN VERIFICATION FAILED") return "CHAIN VERIFICATION FAILED";
  if (result.outcome.startsWith("REJECTED")) return "REJECTED";
  return "UNKNOWN";
}

const CASES = [
  {
    name: "happy-path",
    run: () => buildCase(),
    expect: { exit: 0 },
  },
  {
    name: "decision-tool-call-tampered-resealed",
    run: () => buildCase({}, ({ record, put, reseal }) => {
      const d = record("decision.json");
      d.tool_call.arguments.symbol = "ETH";
      put("decision.json", d);
      reseal();
    }),
    expect: { exit: 1, code: "ATTESTATION_FIELDS" },
  },
  {
    name: "decision-bytes-noncanonical-resealed",
    run: () => buildCase({}, ({ files, reseal }) => {
      const d = JSON.parse(files["decision.json"].toString("utf8"));
      files["decision.json"] = Buffer.from(JSON.stringify(d, null, 1), "utf8");
      reseal();
    }),
    expect: { exit: 1, code: "DECISION_NONCANONICAL" },
  },
  {
    name: "attestation-nonce-tampered-resealed",
    run: () => buildCase({}, ({ record, put, reseal }) => {
      const a = record("decision_attestation.json");
      a.nonce = "nonce-attacker";
      put("decision_attestation.json", a);
      reseal();
    }),
    expect: { exit: 1, code: "SIGNATURE_INVALID" },
  },
  {
    name: "execution-argument-changed-and-resigned",
    run: () => buildCase({}, ({ record, put, reseal, executorKey }) => {
      const e = record("execution.json");
      const p = JSON.parse(Buffer.from(e.canonical_bytes, "base64").toString("utf8"));
      p.inputs.tool_call.arguments.symbol = "ETH";
      const rebuilt = rebuildRecord(e, p, executorKey, "zg-executor-1");
      put("execution.json", rebuilt);
      const pkt = record("packet.json");
      const pp = JSON.parse(Buffer.from(pkt.canonical_bytes, "base64").toString("utf8"));
      pp.inputs.execution_receipt = { id: rebuilt.id, output_hash: rebuilt.output_hash };
      put("packet.json", rebuildRecord(pkt, pp, executorKey, "zg-executor-1"));
      reseal();
    }),
    expect: { exit: 2 },
  },
  {
    name: "execution-payload-tampered-without-resignature",
    run: () => buildCase({}, ({ record, put, reseal }) => {
      const e = record("execution.json");
      const p = JSON.parse(Buffer.from(e.canonical_bytes, "base64").toString("utf8"));
      p.inputs.executor = "agent:charlie";
      e.canonical_bytes = Buffer.from(JSON.stringify(p)).toString("base64");
      e.canonical_byte_length = Buffer.from(JSON.stringify(p)).length;
      e.output_hash = digest(Buffer.from(JSON.stringify(p)));
      put("execution.json", e);
      reseal();
    }),
    expect: { exit: 1 },
  },
  {
    name: "acceptance-signature-corrupted",
    run: () => buildCase({}, ({ record, put, reseal }) => {
      const a = record("acceptance.json");
      a.signature.value = a.signature.value.slice(0, -4) + "AAAA";
      put("acceptance.json", a);
      reseal();
    }),
    expect: { exit: 1, code: "SIGNATURE_INVALID" },
  },
  {
    name: "wrong-executor-role-issuer-signs-execution",
    run: () => buildCase({}, ({ record, put, reseal, issuerKey }) => {
      const e = signRecord({ ...record("execution.json") }, issuerKey.privateKey, "cg-issuer-1");
      put("execution.json", e);
      reseal();
    }),
    expect: { exit: 1, code: "KEY_ROLE_MISMATCH" },
  },
  {
    name: "unknown-signing-key",
    run: () => buildCase({}, ({ record, put, reseal }) => {
      const rogue = keypairFromSeed("aa".repeat(32));
      const p = signRecord({ ...record("packet.json") }, rogue.privateKey, "rogue-key-1");
      put("packet.json", p);
      reseal();
    }),
    expect: { exit: 1, code: "SIGNATURE_KEY_UNKNOWN" },
  },
  {
    name: "executor-key-revoked-in-anchor",
    run: () => buildCase({}, ({ bundle, resealAnchor }) => {
      const anchor = JSON.parse(bundle.anchorBytes.toString("utf8"));
      anchor.revoked_key_ids = ["zg-executor-1"];
      resealAnchor(anchor);
    }),
    expect: { exit: 1, code: "KEY_REVOKED" },
  },
  {
    name: "executor-key-not-yet-valid",
    run: () => buildCase({}, ({ bundle, resealAnchor }) => {
      const anchor = JSON.parse(bundle.anchorBytes.toString("utf8"));
      anchor.keys.find((k) => k.key_id === "zg-executor-1").not_before = "2027-01-01T00:00:00Z";
      resealAnchor(anchor);
    }),
    expect: { exit: 1, code: "KEY_OUT_OF_VALIDITY" },
  },
  {
    name: "anchor-pin-missing",
    run: () => buildCase({}, () => ({ anchorPin: null })),
    expect: { exit: 1, code: "ANCHOR_PIN_REQUIRED" },
  },
  {
    name: "anchor-pin-wrong",
    run: () => buildCase({}, () => ({ anchorPin: "sha256:" + "0".repeat(64) })),
    expect: { exit: 1, code: "ANCHOR_PIN_MISMATCH" },
  },
  {
    name: "anchor-stored-inside-pack",
    run: () => buildCase({}, ({ packDir, record, resealAnchor, files }) => {
      const anchor = JSON.parse(readFileSync(join(packDir, "..", "trust-anchor.json"), "utf8"));
      const inside = join(packDir, "trust-anchor.json");
      writeFileSync(inside, anchorBytes(anchor));
      files["trust-anchor.json"] = anchorBytes(anchor);
      const manifestPin = reseal(packDir, files);
      return { anchorPath: inside, anchorPin: digest(anchorBytes(anchor)), manifestPin };
    }),
    expect: { exit: 1, code: "ANCHOR_INSIDE_PACK" },
  },
  {
    name: "manifest-pin-wrong",
    run: () => buildCase({}, () => ({ manifestPin: "sha256:" + "f".repeat(64) })),
    expect: { exit: 1, code: "MANIFEST_PIN_MISMATCH" },
  },
  {
    name: "manifest-pin-missing",
    run: () => buildCase({}, () => ({ manifestPin: null })),
    expect: { exit: 1, code: "MANIFEST_PIN_REQUIRED" },
  },
  {
    name: "unlisted-extra-file-in-pack",
    run: () => buildCase({}, ({ packDir }) => {
      writeFileSync(join(packDir, "injected.txt"), "not in manifest\n");
    }),
    expect: { exit: 1, code: "MANIFEST_FILE_SET_MISMATCH" },
  },
  {
    name: "required-execution-file-missing",
    run: () => buildCase({}, ({ packDir }) => {
      rmSync(join(packDir, "execution.json"));
    }),
    expect: { exit: 1 },
  },
  {
    name: "packet-result-drift-resigned",
    run: () => buildCase({}, ({ record, put, reseal, executorKey }) => {
      const pkt = record("packet.json");
      const p = JSON.parse(Buffer.from(pkt.canonical_bytes, "base64").toString("utf8"));
      p.outputs.delivered.result.price_usd = "99999.99";
      put("packet.json", rebuildRecord(pkt, p, executorKey, "zg-executor-1"));
      reseal();
    }),
    expect: { exit: 1 },
  },
  {
    name: "hold-decision-rejected",
    run: () => buildCase({ verdict: "hold" }),
    expect: { exit: 2 },
  },
  {
    name: "decision-expired-at-evaluation",
    run: () => buildCase({}, () => ({ now: "2026-12-29T01:00:01Z" })),
    expect: { exit: 2, code: "DECISION_EXPIRED" },
  },
  {
    name: "execution-after-decision-expiry",
    run: () => buildCase({ offerAt: "2026-12-29T01:01:00Z", acceptAt: "2026-12-29T01:02:00Z", execAt: "2026-12-29T01:03:00Z", packetAt: "2026-12-29T01:04:00Z" }, () => ({ now: "2026-12-29T02:00:00Z" })),
    expect: { exit: 2 },
  },
  {
    name: "execution-predates-decision",
    run: () => buildCase({ offerAt: "2026-12-28T23:45:00Z", acceptAt: "2026-12-28T23:46:00Z", execAt: "2026-12-28T23:50:00Z", packetAt: "2026-12-28T23:51:00Z" }),
    expect: { exit: 2 },
  },
  {
    name: "record-in-the-future-relative-to-evaluation",
    run: () => buildCase({}, () => ({ now: "2026-12-29T00:11:30Z" })),
    expect: { exit: 2 },
  },
  {
    name: "evaluation-time-missing",
    run: () => buildCase({}, () => ({ now: null })),
    expect: { exit: 1, code: "INVALID_EVALUATION_TIME" },
  },
  {
    name: "decision-replayed-against-consumed-set",
    run: () => {
      const c = buildCase({}, () => ({}));
      const seen = join(c.dir, "seen-decisions.json");
      writeFileSync(seen, JSON.stringify({ consumed: [{ decision_id: "7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40", nonce: "nonce-ea-synthetic-0001" }] }) + "\n");
      return { ...c, seenDecisions: seen };
    },
    expect: { exit: 2, code: "REPLAY" },
  },
  {
    name: "consumed-set-unreadable",
    run: () => {
      const c = buildCase({}, () => ({}));
      return { ...c, seenDecisions: join(c.dir, "does-not-exist.json") };
    },
    expect: { exit: 1, code: "SEEN_SET_INVALID" },
  },
  {
    name: "scope-note-mismatch-resealed",
    run: () => buildCase({}, ({ record, put, reseal }) => {
      const s = record("scope.json");
      s.decision_hash = "sha256:" + "1".repeat(64);
      put("scope.json", s);
      reseal();
    }),
    expect: { exit: 1, code: "SCOPE_MISMATCH" },
  },
];

export function runAdversarial({ quiet = false } = {}) {
  const rows = [];
  for (const c of CASES) {
    let ctx = null;
    let result = null;
    let ok = false;
    try {
      ctx = c.run();
      result = verifyPack(ctx);
      const codePresent = !c.expect.code || result.checks.some((x) => !x.ok && x.code === c.expect.code) || result.failures.some((f) => f.code === c.expect.code);
      ok = result.exitCode === c.expect.exit && outcomeClass(result) === expectedClass(c.expect.exit) && codePresent;
    } catch (error) {
      result = { outcome: `ERROR ${error?.message ?? error}`, exitCode: -1, checks: [], failures: [], rejection: [] };
    } finally {
      if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true });
    }
    rows.push({ name: c.name, expected: `${expectedClass(c.expect.exit)} (exit ${c.expect.exit}${c.expect.code ? ", " + c.expect.code : ""})`, actual: `${result.outcome} (exit ${result.exitCode})`, ok });
    if (!quiet) console.log(`${ok ? "OK  " : "FAIL"} ${c.name}: ${rows[rows.length - 1].actual} | expected ${rows[rows.length - 1].expected}`);
  }
  return { passed: rows.filter((r) => r.ok).length, total: CASES.length, rows };
}

if (process.argv[1] && process.argv[1].endsWith("adversarial.mjs")) {
  const out = runAdversarial();
  console.log("");
  console.log(`EXECUTION-ASSURANCE ADVERSARIAL: ${out.passed === out.total ? "OK" : "FAIL"} (${out.passed}/${out.total} cases)`);
  process.exit(out.passed === out.total ? 0 : 1);
}
