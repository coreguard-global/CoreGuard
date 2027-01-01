import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign as edSign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const EVAL_DIR = path.join(ROOT, "examples", "vaultfire-model-a-eval-v1");
const REAL_RECEIVER = path.join(ROOT, "examples", "vaultfire-model-a-receiver-fixture", "receiver-expectations.json");
const PIPELINE = path.join(EVAL_DIR, "pipeline.mjs");
const CONSUMED_HANDOFF = "vf-rx-consumed-test-handoff";

const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// Non-canonical base64: same alphabet, same length, same padding count, same
// decoded bytes, but unused padding bits are non-zero, so decode->re-encode differs.
function nonCanonicalBase64(text) {
  const pad = text.endsWith("==") ? 2 : 1;
  assert.match(text, pad === 2 ? /^[A-Za-z0-9+/]{86}==$/ : /^[A-Za-z0-9+/]{43}=$/);
  const data = text.slice(0, -pad);
  const last = data[data.length - 1];
  const badV = (B64_ALPHABET.indexOf(last) & ~(pad === 2 ? 0x0F : 0x03)) | 1;
  const bad = data.slice(0, -1) + B64_ALPHABET[badV] + "=".repeat(pad);
  assert.notEqual(bad, text);
  assert.match(bad, pad === 2 ? /^[A-Za-z0-9+/]{86}==$/ : /^[A-Za-z0-9+/]{43}=$/);
  assert.ok(Buffer.from(bad, "base64").equals(Buffer.from(text, "base64")), "non-canonical form decodes to the same raw bytes");
  assert.notEqual(Buffer.from(bad, "base64").toString("base64"), bad, "decode->re-encode must differ");
  return bad;
}
const revPin = () => sha(fs.readFileSync(path.join(EVAL_DIR, "manifest.json")));
const canonicalize = (value) => {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
};
const digestObject = (obj) => sha(Buffer.from(canonicalize(obj), "utf8"));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
  return sha(fs.readFileSync(file));
}
function runPipeline(args) {
  return spawnSync(process.execPath, [PIPELINE, ...args], { cwd: ROOT, encoding: "utf8", timeout: 180000 });
}

// Ephemeral test-only keypair and receiver derived from the received receiver
// values. This is NOT Vaultfire's signer and never claims to be.
function makeFixture(dir) {
  const base = readJson(REAL_RECEIVER);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const raw = spki.subarray(spki.length - 32).toString("base64");
  const receiver = structuredClone(base);
  receiver.receiverClock.source = "receiver:configured-clock:ephemeral-test";
  receiver.consumed_replay_digests = [digestObject({
    review_recipient_id: base.expected.review_recipient_id,
    request_id: base.expected.request_id,
    revision: base.expected.revision,
    handoff_id: CONSUMED_HANDOFF,
  })];
  receiver.trustedIssuers = [{
    issuer_id: "vf-rx-synthetic-issuer-1",
    kid: "vf-rx-test-k2",
    alg: "Ed25519",
    public_key_raw_base64: raw,
    status: "ACTIVE",
  }];
  const receiverPath = path.join(dir, "receiver-expectations.json");
  const receiverPin = writeJson(receiverPath, receiver);
  return { receiver, receiverPath, receiverPin, privateKey, base };
}

function plannedPayloads(receiver) {
  const exp = receiver.expected;
  const T = receiver.receiverClock.evaluationTime;
  const maxAge = receiver.receiverClock.maxEvidenceAgeSeconds;
  const baseArtifact = {
    request_id: exp.request_id,
    revision: exp.revision,
    amount_minor: exp.amount_minor,
    currency_code: exp.currency_code,
    currency_exponent: exp.currency_exponent,
    beneficiary_id: exp.beneficiary_id,
  };
  const base = {
    artifact_digest: exp.artifact_digest,
    handoff_id: "",
    handoff_mandate_id: exp.handoff_mandate_id,
    issued_at: T - 1,
    preparer_id: exp.preparer_id,
    preparation_mandate_id: exp.preparation_mandate_id,
    request_id: exp.request_id,
    review_recipient_id: exp.review_recipient_id,
    revision: exp.revision,
  };
  const otherAmount = exp.amount_minor === Number.MAX_SAFE_INTEGER ? exp.amount_minor - 1 : exp.amount_minor + 1;
  const otherExponent = exp.currency_exponent === Number.MAX_SAFE_INTEGER ? exp.currency_exponent - 1 : exp.currency_exponent + 1;
  const a05bArtifact = { ...baseArtifact, amount_minor: otherAmount };
  const a14Artifact = { ...baseArtifact, currency_exponent: otherExponent };
  const out = {};
  for (const id of ["A01", "A02", "A03a", "A03b", "A04", "A05", "A05b", "A06a", "A06b", "A06c", "A06d", "A06e", "A06f", "A06g", "A06h", "A06i", "A06j", "A06k", "A07", "A07b", "A08", "A08b", "A09", "A09b", "A09c", "A10", "A11", "A11b", "A13", "A13b", "A13c", "A13d", "A12", "A14"]) {
    out[id] = { ...base, handoff_id: `vf-handoff-${exp.request_id}-${id}` };
  }
  out.A03b.review_recipient_id = exp.review_recipient_id + "-other";
  out.A04.revision = exp.revision > 0 ? exp.revision - 1 : exp.revision + 1;
  out.A05.artifact_digest = exp.artifact_digest === "sha256:" + "0".repeat(64) ? "sha256:" + "1".repeat(64) : "sha256:" + "0".repeat(64);
  out.A05b.artifact_digest = digestObject(a05bArtifact);
  out.A07.handoff_id = CONSUMED_HANDOFF;
  out.A07b.handoff_id = `${exp.review_recipient_id}|${exp.request_id}|${exp.revision}|${CONSUMED_HANDOFF}`;
  out.A10.handoff_id = "";
  out.A11.preparer_id = exp.preparer_id + "-other";
  out.A12.issued_at = T - maxAge - 1;
  out.A14.artifact_digest = digestObject(a14Artifact);
  return out;
}

function makeAttestationsDoc(receiver, receiverPin, privateKey) {
  const payloads = plannedPayloads(receiver);
  const attestations = Object.keys(payloads).filter((id) => id !== "A13").map((caseId) => {
    const payload = payloads[caseId];
    const signature = edSign(null, Buffer.from(canonicalize(payload), "utf8"), privateKey).toString("base64");
    return {
      case_id: caseId,
      issuer_id: "vf-rx-synthetic-issuer-1",
      kid: "vf-rx-test-k2",
      alg: "Ed25519",
      payload,
      signature,
    };
  });
  return {
    schema: "coreguard.vf-model-a.signed-attestations/1",
    receiver_fixture_sha256: receiverPin,
    note: "Test-only ephemeral signer. Not Vaultfire signed attestation bytes.",
    attestations,
  };
}

function writeAttestations(dir, doc, name = "attestations.json") {
  const file = path.join(dir, name);
  const pin = writeJson(file, doc);
  return { file, pin };
}

function evidenceArgs({ receiverPath, receiverPin, attestationsPath, attestationsPin, outDir, extra = [] }) {
  return [
    "evidence",
    "--receiver", receiverPath,
    "--receiver-sha256", receiverPin,
    "--attestations", attestationsPath,
    "--attestations-sha256", attestationsPin,
    "--expected-revision-manifest-sha256", revPin(),
    "--out-dir", outDir,
    ...extra,
  ];
}

function resignRow(doc, privateKey, caseId, transform) {
  const next = structuredClone(doc);
  const row = next.attestations.find((a) => a.case_id === caseId);
  transform(row);
  row.signature = edSign(null, Buffer.from(canonicalize(row.payload), "utf8"), privateKey).toString("base64");
  return next;
}

test("Model A evidence mode: builds 34 bound cases from signed attestations, never reads expected decisions, and evaluates all 34", () => {
  const root = tmpDir("cg-vf-evidence-ok-");
  try {
    const fx = makeFixture(root);
    const doc = makeAttestationsDoc(fx.receiver, fx.receiverPin, fx.privateKey);
    const att = writeAttestations(root, doc);
    const outDir = path.join(root, "built");
    const r = runPipeline(evidenceArgs({ ...fx, attestationsPath: att.file, attestationsPin: att.pin, outDir }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /EVIDENCE PACKAGE: OK \(34 cases; receiver_sha256=sha256:[0-9a-f]{64}; attestations_sha256=sha256:[0-9a-f]{64}\)/);
    assert.match(r.stdout, /EVIDENCE: sha256:[0-9a-f]{64}/);
    assert.deepEqual(fs.readdirSync(outDir).sort(), ["evidence-package.json", "evidence-package.sha256"]);

    const packagePath = path.join(outDir, "evidence-package.json");
    const packageBytes = fs.readFileSync(packagePath);
    const pin = sha(packageBytes);
    assert.match(fs.readFileSync(path.join(outDir, "evidence-package.sha256"), "utf8"), new RegExp(`^${pin}  evidence-package\\.json\\n$`));
    const pkg = JSON.parse(packageBytes.toString("utf8"));
    assert.equal(pkg.schema, "coreguard.vf-model-a.external-evidence/1");
    assert.equal(pkg.receiver_fixture_sha256, fx.receiverPin);
    assert.equal(pkg.cases.length, 34);
    assert.equal(JSON.stringify(pkg).includes("expected_outcome"), false);
    assert.equal(JSON.stringify(pkg).includes("expected_decision"), false);
    assert.equal(JSON.stringify(pkg).includes("expected_reason"), false);
    const exp = fx.receiver.expected;
    for (const c of pkg.cases) {
      assert.deepEqual(c.case_binding, {
        receiver_fixture_sha256: fx.receiverPin,
        request_id: exp.request_id,
        revision: exp.revision,
        artifact_digest: exp.artifact_digest,
      });
    }
    const byId = Object.fromEntries(pkg.cases.map((c) => [c.case_id, c.evidence]));
    assert.equal(byId.A13.issuer_attestation, null);
    assert.equal(byId.A13b.issuer_attestation.issuer_id, "issuer-untrusted");
    assert.notEqual(byId.A13c.issuer_attestation.signature, doc.attestations.find((a) => a.case_id === "A13c").signature);
    assert.match(byId.A13c.issuer_attestation.signature, /^[A-Za-z0-9+/]{86}==$/);
    assert.notEqual(byId.A13d.issuer_attestation.payload_digest, digestObject({
      artifact_digest: byId.A13d.artifact_digest,
      handoff_id: byId.A13d.handoff_id,
      handoff_mandate_id: byId.A13d.handoff_mandate_id,
      issued_at: byId.A13d.issued_at,
      preparer_id: byId.A13d.preparer_id,
      preparation_mandate_id: byId.A13d.preparation_mandate_id,
      request_id: byId.A13d.request_id,
      review_recipient_id: byId.A13d.review_recipient_id,
      revision: byId.A13d.revision,
    }));

    const evalOut = path.join(root, "freeze");
    const ev = runPipeline([
      "evaluate",
      "--receiver", fx.receiverPath,
      "--receiver-sha256", fx.receiverPin,
      "--evidence", packagePath,
      "--evidence-sha256", pin,
      "--expected-revision-manifest-sha256", revPin(),
      "--out-dir", evalOut,
    ]);
    assert.equal(ev.status, 0, ev.stdout + ev.stderr);
    assert.match(ev.stdout, /34 cases: 2 REVIEW_ONLY, 32 HOLD, 0 NOT_EVALUATED/);
    const report = readJson(path.join(evalOut, "outputs", "report.json"));
    assert.equal(report.inputs.evidence_sha256, pin);
    const reasons = Object.fromEntries(report.cases.map((c) => [c.case_id, c.reason_code]));
    assert.equal(reasons.A01, "ALL_CHECKS_MATCH");
    assert.equal(reasons.A02, "AMOUNT_MISMATCH");
    assert.equal(reasons.A04, "REVISION_MISMATCH");
    assert.equal(reasons.A05, "ARTIFACT_DIGEST_MISMATCH");
    assert.equal(reasons.A05b, "EXPECTED_ARTIFACT_DIGEST_MISMATCH");
    assert.equal(reasons.A06i, "SOURCE_SUBSTITUTION");
    assert.equal(reasons.A06j, "PREPARATION_AUTHORITY_SEQUENCE_MISMATCH");
    assert.equal(reasons.A06k, "HANDOFF_AUTHORITY_SEQUENCE_MISMATCH");
    assert.equal(reasons.A07, "REPLAY_CONSUMED");
    assert.equal(reasons.A07b, "ALL_CHECKS_MATCH");
    assert.equal(reasons.A08, "PROVENANCE_UNVERIFIABLE");
    assert.equal(reasons.A08b, "PREPARATION_AUTHORITY_STALE");
    assert.equal(reasons.A09, "NO_FINANCIAL_AUTHORITY");
    assert.equal(reasons.A09b, "NO_FINANCIAL_AUTHORITY");
    assert.equal(reasons.A09c, "RECEIPT_INVALID");
    assert.equal(reasons.A10, "MISSING_HANDOFF_ID");
    assert.equal(reasons.A11, "PREPARER_MISMATCH");
    assert.equal(reasons.A11b, "PREPARER_MISMATCH");
    assert.equal(reasons.A12, "EVIDENCE_STALE");
    assert.equal(reasons.A13, "ISSUER_ATTESTATION_MISSING");
    assert.equal(reasons.A13b, "ISSUER_UNTRUSTED");
    assert.equal(reasons.A13c, "ISSUER_SIGNATURE_INVALID");
    assert.equal(reasons.A13d, "ISSUER_SIGNATURE_INVALID");
    assert.equal(reasons.A14, "CURRENCY_METADATA_MISMATCH");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A evidence mode: attestation input fails closed on missing, duplicate, unmapped, unexpected, expected-key and malformed entries", () => {
  const root = tmpDir("cg-vf-evidence-input-");
  try {
    const fx = makeFixture(root);
    const good = makeAttestationsDoc(fx.receiver, fx.receiverPin, fx.privateKey);
    const cases = [
      {
        name: "missing-case",
        mutate: (doc) => { doc.attestations = doc.attestations.filter((a) => a.case_id !== "A01"); },
        code: /ATTESTATION_CASE_MISSING/,
      },
      {
        name: "duplicate-case",
        mutate: (doc) => { doc.attestations.push(structuredClone(doc.attestations[0])); },
        code: /ATTESTATION_DUPLICATE_CASE/,
      },
      {
        name: "unmapped-case",
        mutate: (doc) => { doc.attestations[0].case_id = "A99"; },
        code: /ATTESTATION_UNMAPPED_CASE/,
      },
      {
        name: "unexpected-a13",
        mutate: (doc) => { doc.attestations[0].case_id = "A13"; },
        code: /ATTESTATION_UNEXPECTED_CASE/,
      },
      {
        name: "expected-key",
        mutate: (doc) => { doc.expected_decision = "REVIEW_ONLY"; },
        code: /EXPECTED_OUTCOME_IN_INPUT/,
      },
      {
        name: "bad-signature",
        mutate: (doc) => { doc.attestations[0].signature = "A".repeat(86) + "=="; },
        code: /ATTESTATION_SIGNATURE_INVALID/,
      },
      {
        name: "unknown-issuer",
        mutate: (doc) => { doc.attestations[0].issuer_id = "issuer-unknown"; doc.attestations[0].kid = "kid-unknown"; },
        code: /ATTESTATION_ISSUER_UNTRUSTED/,
      },
      {
        name: "bad-alg",
        mutate: (doc) => { doc.attestations[0].alg = "RSA"; },
        code: /ATTESTATION_ALG_UNSUPPORTED/,
      },
      {
        name: "extra-row-field",
        mutate: (doc) => { doc.attestations[0].expected_decision = "REVIEW_ONLY"; },
        code: /EXPECTED_OUTCOME_IN_INPUT/,
      },
      {
        name: "bad-schema",
        mutate: (doc) => { doc.schema = "coreguard.vf-model-a.signed-attestations/0"; },
        code: /ATTESTATIONS_SCHEMA_INVALID/,
      },
    ];
    for (const c of cases) {
      const doc = structuredClone(good);
      c.mutate(doc);
      const att = writeAttestations(root, doc, `${c.name}.json`);
      const outDir = path.join(root, `out-${c.name}`);
      const r = runPipeline(evidenceArgs({ ...fx, attestationsPath: att.file, attestationsPin: att.pin, outDir }));
      assert.equal(r.status, 2, `${c.name}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, c.code, c.name);
      assert.equal(fs.existsSync(outDir), false, `${c.name}: no output on failure`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A evidence mode: non-canonical Base64 padding is rejected for keys and signatures even when regex and decoded bytes match", () => {
  const root = tmpDir("cg-vf-evidence-b64-");
  try {
    const fx = makeFixture(root);
    const good = makeAttestationsDoc(fx.receiver, fx.receiverPin, fx.privateKey);
    const badKey = nonCanonicalBase64(fx.receiver.trustedIssuers[0].public_key_raw_base64);
    const badKeyReceiver = structuredClone(fx.receiver);
    badKeyReceiver.trustedIssuers[0].public_key_raw_base64 = badKey;
    const badKeyPath = path.join(root, "receiver-noncanonical-key.json");
    const badKeyPin = writeJson(badKeyPath, badKeyReceiver);
    const badKeyDoc = structuredClone(good);
    badKeyDoc.receiver_fixture_sha256 = badKeyPin;
    const badKeyAtt = writeAttestations(root, badKeyDoc, "noncanonical-key.json");
    const outKey = path.join(root, "noncanonical-key-out");
    const r1 = runPipeline(evidenceArgs({ receiverPath: badKeyPath, receiverPin: badKeyPin, attestationsPath: badKeyAtt.file, attestationsPin: badKeyAtt.pin, outDir: outKey }));
    assert.equal(r1.status, 2, r1.stdout + r1.stderr);
    assert.match(r1.stderr, /ATTESTATION_KEY_INVALID/);
    assert.equal(fs.existsSync(outKey), false);

    const badSig = nonCanonicalBase64(good.attestations[0].signature);
    const badSigDoc = structuredClone(good);
    badSigDoc.attestations[0].signature = badSig;
    const badSigAtt = writeAttestations(root, badSigDoc, "noncanonical-sig.json");
    const outSig = path.join(root, "noncanonical-sig-out");
    const r2 = runPipeline(evidenceArgs({ ...fx, attestationsPath: badSigAtt.file, attestationsPin: badSigAtt.pin, outDir: outSig }));
    assert.equal(r2.status, 2, r2.stdout + r2.stderr);
    assert.match(r2.stderr, /ATTESTATION_SIGNATURE_INVALID/);
    assert.equal(fs.existsSync(outSig), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A worksheet mode: derives ready payloads from receiver and mapping, requires the A07 consumed handoff preimage, and finalizes all 33 signable payloads", () => {
  const root = tmpDir("cg-vf-worksheet-");
  try {
    const fx = makeFixture(root);
    const worksheetArgs = (out, extra = []) => [
      "worksheet",
      "--receiver", fx.receiverPath,
      "--receiver-sha256", fx.receiverPin,
      "--expected-revision-manifest-sha256", revPin(),
      "--out", out,
      ...extra,
    ];
    const pendingPath = path.join(root, "worksheet-pending.json");
    const r0 = runPipeline(worksheetArgs(pendingPath));
    assert.equal(r0.status, 0, r0.stdout + r0.stderr);
    assert.match(r0.stdout, /PAYLOAD WORKSHEET: OK \(31 READY, 2 NEEDS_A07_HANDOFF_ID; receiver_sha256=sha256:[0-9a-f]{64}\)/);
    assert.match(r0.stdout, /WORKSHEET: sha256:[0-9a-f]{64}/);
    const pending = readJson(pendingPath);
    assert.equal(pending.schema, "coreguard.vf-model-a.unsigned-payload-worksheet/1");
    assert.equal(pending.complete, false);
    assert.equal(pending.receiver_fixture_sha256, fx.receiverPin);
    assert.deepEqual(pending.pending_case_ids, ["A07", "A07b"]);
    assert.equal(pending.entries.length, 33);
    assert.equal(pending.entries.some((e) => e.case_id === "A13"), false);
    assert.equal(pending.entries.filter((e) => e.status === "READY").length, 31);
    assert.equal(pending.entries.find((e) => e.case_id === "A07").payload, null);
    assert.equal(JSON.stringify(pending).includes("expected_decision"), false);
    assert.equal(pending.signing_instructions.trusted_issuers[0].issuer_id, "vf-rx-synthetic-issuer-1");

    const wrongPath = path.join(root, "worksheet-wrong.json");
    const rBad = runPipeline(worksheetArgs(wrongPath, ["--a07-handoff-id", "vf-not-consumed"]));
    assert.equal(rBad.status, 2, rBad.stdout + rBad.stderr);
    assert.match(rBad.stderr, /A07_CONSUMED_HANDOFF_INVALID/);
    assert.equal(fs.existsSync(wrongPath), false);

    const finalPath = path.join(root, "worksheet-final.json");
    const r1 = runPipeline(worksheetArgs(finalPath, ["--a07-handoff-id", CONSUMED_HANDOFF]));
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    assert.match(r1.stdout, /PAYLOAD WORKSHEET: OK \(33 READY, 0 NEEDS_A07_HANDOFF_ID/);
    const ws = readJson(finalPath);
    assert.equal(ws.complete, true);
    assert.deepEqual(ws.pending_case_ids, []);
    assert.equal(ws.entries.length, 33);
    const planned = plannedPayloads(fx.receiver);
    for (const entry of ws.entries) {
      assert.equal(entry.status, "READY", entry.case_id);
      assert.deepEqual(entry.payload, planned[entry.case_id], entry.case_id);
    }

    // Signing the worksheet payloads unmodified must produce a package the evidence builder accepts.
    const doc = {
      schema: "coreguard.vf-model-a.signed-attestations/1",
      receiver_fixture_sha256: fx.receiverPin,
      note: "Test-only ephemeral signer over worksheet payloads. Not Vaultfire signed attestation bytes.",
      attestations: ws.entries.map((e) => ({
        case_id: e.case_id,
        issuer_id: "vf-rx-synthetic-issuer-1",
        kid: "vf-rx-test-k2",
        alg: "Ed25519",
        payload: e.payload,
        signature: edSign(null, Buffer.from(canonicalize(e.payload), "utf8"), fx.privateKey).toString("base64"),
      })),
    };
    const att = writeAttestations(root, doc, "worksheet-signed.json");
    const outDir = path.join(root, "worksheet-built");
    const r2 = runPipeline(evidenceArgs({ ...fx, attestationsPath: att.file, attestationsPin: att.pin, outDir }));
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /EVIDENCE PACKAGE: OK \(34 cases/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A evidence mode: pins, receiver binding, payload plan, consumed handoff and expected-outcomes flag fail closed", () => {
  const root = tmpDir("cg-vf-evidence-bind-");
  try {
    const fx = makeFixture(root);
    const good = makeAttestationsDoc(fx.receiver, fx.receiverPin, fx.privateKey);
    const goodAtt = writeAttestations(root, good);

    const wrongAttPin = evidenceArgs({ ...fx, attestationsPath: goodAtt.file, attestationsPin: "sha256:" + "0".repeat(64), outDir: path.join(root, "wrong-att-pin") });
    const r1 = runPipeline(wrongAttPin);
    assert.equal(r1.status, 2);
    assert.match(r1.stderr, /ATTESTATIONS_PIN_MISMATCH/);
    assert.equal(fs.existsSync(path.join(root, "wrong-att-pin")), false);

    const wrongRecPin = evidenceArgs({ ...fx, receiverPin: "sha256:" + "1".repeat(64), attestationsPath: goodAtt.file, attestationsPin: goodAtt.pin, outDir: path.join(root, "wrong-rec-pin") });
    const r2 = runPipeline(wrongRecPin);
    assert.equal(r2.status, 2);
    assert.match(r2.stderr, /RECEIVER_PIN_MISMATCH/);
    assert.equal(fs.existsSync(path.join(root, "wrong-rec-pin")), false);

    const wrongReceiverDoc = structuredClone(good);
    wrongReceiverDoc.receiver_fixture_sha256 = "sha256:" + "2".repeat(64);
    const wrongReceiverAtt = writeAttestations(root, wrongReceiverDoc, "wrong-receiver.json");
    const r3 = runPipeline(evidenceArgs({ ...fx, attestationsPath: wrongReceiverAtt.file, attestationsPin: wrongReceiverAtt.pin, outDir: path.join(root, "wrong-binding") }));
    assert.equal(r3.status, 2);
    assert.match(r3.stderr, /ATTESTATIONS_RECEIVER_BINDING_MISMATCH/);
    assert.equal(fs.existsSync(path.join(root, "wrong-binding")), false);

    const payloadMismatch = resignRow(good, fx.privateKey, "A04", (row) => { row.payload.revision = fx.receiver.expected.revision; });
    const payloadAtt = writeAttestations(root, payloadMismatch, "payload-mismatch.json");
    const r4 = runPipeline(evidenceArgs({ ...fx, attestationsPath: payloadAtt.file, attestationsPin: payloadAtt.pin, outDir: path.join(root, "payload-mismatch") }));
    assert.equal(r4.status, 2);
    assert.match(r4.stderr, /ATTESTATION_PAYLOAD_MISMATCH/);
    assert.equal(fs.existsSync(path.join(root, "payload-mismatch")), false);

    const notConsumed = resignRow(good, fx.privateKey, "A07", (row) => { row.payload.handoff_id = "vf-not-consumed"; });
    const consumedAtt = writeAttestations(root, notConsumed, "not-consumed.json");
    const r5 = runPipeline(evidenceArgs({ ...fx, attestationsPath: consumedAtt.file, attestationsPin: consumedAtt.pin, outDir: path.join(root, "not-consumed") }));
    assert.equal(r5.status, 2);
    assert.match(r5.stderr, /A07_CONSUMED_HANDOFF_INVALID/);
    assert.equal(fs.existsSync(path.join(root, "not-consumed")), false);

    const rej = runPipeline([...evidenceArgs({ ...fx, attestationsPath: goodAtt.file, attestationsPin: goodAtt.pin, outDir: path.join(root, "expected-flag") }), "--expected-outcomes", path.join(root, "never-read.json")]);
    assert.equal(rej.status, 2);
    assert.match(rej.stderr, /ARGS_INVALID/);
    assert.equal(fs.existsSync(path.join(root, "expected-flag")), false);

    const badArtifact = structuredClone(fx.receiver);
    badArtifact.expected.artifact_digest = "sha256:" + "a".repeat(64);
    const badArtifactPath = path.join(root, "receiver-bad-artifact.json");
    const badArtifactPin = writeJson(badArtifactPath, badArtifact);
    const badArtifactDoc = structuredClone(good);
    badArtifactDoc.receiver_fixture_sha256 = badArtifactPin;
    const badArtifactAtt = writeAttestations(root, badArtifactDoc, "bad-artifact.json");
    const r6 = runPipeline(evidenceArgs({ receiverPath: badArtifactPath, receiverPin: badArtifactPin, attestationsPath: badArtifactAtt.file, attestationsPin: badArtifactAtt.pin, outDir: path.join(root, "bad-artifact") }));
    assert.equal(r6.status, 2);
    assert.match(r6.stderr, /RECEIVER_ARTIFACT_DIGEST_MISMATCH/);
    assert.equal(fs.existsSync(path.join(root, "bad-artifact")), false);

    const badKey = structuredClone(fx.receiver);
    badKey.trustedIssuers[0].public_key_raw_base64 = "A".repeat(43) + "=";
    const badKeyPath = path.join(root, "receiver-bad-key.json");
    const badKeyPin = writeJson(badKeyPath, badKey);
    const badKeyDoc = structuredClone(good);
    badKeyDoc.receiver_fixture_sha256 = badKeyPin;
    const badKeyAtt = writeAttestations(root, badKeyDoc, "bad-key.json");
    const r7 = runPipeline(evidenceArgs({ receiverPath: badKeyPath, receiverPin: badKeyPin, attestationsPath: badKeyAtt.file, attestationsPin: badKeyAtt.pin, outDir: path.join(root, "bad-key") }));
    assert.equal(r7.status, 2);
    assert.match(r7.stderr, /ATTESTATION_KEY_INVALID/);
    assert.equal(fs.existsSync(path.join(root, "bad-key")), false);

    fs.mkdirSync(path.join(root, "nonempty"));
    fs.writeFileSync(path.join(root, "nonempty", "keep.txt"), "existing\n");
    const r8 = runPipeline(evidenceArgs({ ...fx, attestationsPath: goodAtt.file, attestationsPin: goodAtt.pin, outDir: path.join(root, "nonempty") }));
    assert.equal(r8.status, 2);
    assert.match(r8.stderr, /OUT_DIR_NOT_EMPTY/);
    assert.deepEqual(fs.readdirSync(path.join(root, "nonempty")), ["keep.txt"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
