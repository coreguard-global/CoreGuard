import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ALLOW, HOLD, decideExecution } from "../../examples/vaultfire-vf-cg-02-private-equality/gate.mjs";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DIR = path.join(ROOT, "examples", "vaultfire-vf-cg-02-private-equality");
const ARTIFACT_PATH = path.join(DIR, "artifacts.json");
const ANCHOR_PATH = path.join(DIR, "trust-anchor.json");
const PY_VERIFIER = path.join(DIR, "verify_independent.py");
const NODE_VERIFIER = path.join(DIR, "verify_independent_openssl.mjs");
const ARTIFACT_TEXT = fs.readFileSync(ARTIFACT_PATH, "utf8");
const ARTIFACT = JSON.parse(ARTIFACT_TEXT);
const ANCHOR_TEXT = fs.readFileSync(ANCHOR_PATH, "utf8");
const PY_SOURCE = fs.readFileSync(PY_VERIFIER, "utf8");
const NODE_SOURCE = fs.readFileSync(NODE_VERIFIER, "utf8");
const RUN_SOURCE = fs.readFileSync(path.join(DIR, "run.mjs"), "utf8");
const HAS_PYTHON = spawnSync(PYTHON3, ["--version"], { encoding: "utf8" }).status === 0;

const EXPECTED_CONTROLS = {
  tampered_proof_response: ["EQUALITY_PROOF_INVALID"],
  mismatched_invoice_commitment: ["EQUALITY_PROOF_INVALID"],
  tampered_approval_signature: ["APPROVAL_SIGNATURE_INVALID"],
  tampered_execution_signature: ["EXECUTION_SIGNATURE_INVALID"],
  tampered_grant_signature: ["GRANT_SIGNATURE_INVALID"],
  rogue_approver_key: ["AUTHORITY_KEY_MISMATCH"],
  expired_authority: ["AUTHORITY_EXPIRED"],
  executor_not_approved: ["EXECUTOR_NOT_APPROVED"],
  authority_scope_mismatch: ["AUTHORITY_SCOPE_MISMATCH"],
  authority_not_yet_valid: ["AUTHORITY_NOT_YET_VALID"],
  time_order_inverted: ["TIME_ORDER_INVALID"],
};

function runPy(artifactPath, extra = []) {
  return spawnSync(PYTHON3, [PY_VERIFIER, artifactPath, ...extra], { cwd: ROOT, encoding: "utf8" });
}

function runNodeVerifier(artifactPath, extra = []) {
  return spawnSync(process.execPath, [NODE_VERIFIER, artifactPath, ...extra], { cwd: ROOT, encoding: "utf8" });
}

function runGenerator(outPath) {
  return spawnSync(process.execPath, [path.join(DIR, "run.mjs"), "--out", outPath, "--quiet"], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function writeCase(dir, name, artifact, anchor) {
  const artifactPath = path.join(dir, name + ".json");
  fs.writeFileSync(artifactPath, typeof artifact === "string" ? artifact : JSON.stringify(artifact, null, 2), "utf8");
  if (anchor !== undefined) {
    fs.writeFileSync(path.join(dir, name + ".trust.json"), JSON.stringify(anchor, null, 2), "utf8");
  }
  return artifactPath;
}

test("VF-CG-02: generator produces fresh CSPRNG artifacts and both independent verifiers accept them", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cg-02-"));
  try {
    const out = path.join(tmp, "artifacts.json");
    const run = runGenerator(out);
    assert.equal(run.status, 0, run.stderr);
    const anchorOut = path.join(tmp, "trust-anchor.json");
    assert.equal(fs.existsSync(anchorOut), true, "generator must write a public trust anchor beside the artifact");
    const nodeV = runNodeVerifier(out, ["--json"]);
    assert.equal(nodeV.status, 0, nodeV.stderr + nodeV.stdout);
    const nodeOut = JSON.parse(nodeV.stdout);
    assert.equal(nodeOut.ok, true);
    assert.equal(nodeOut.bundle.outcome, "PRIVATE_EQUALITY_VERIFIED");
    assert.equal(nodeOut.controls.length, 11);
    if (HAS_PYTHON) {
      const pyV = runPy(out, ["--json"]);
      assert.equal(pyV.status, 0, pyV.stderr + pyV.stdout);
      const pyOut = JSON.parse(pyV.stdout);
      assert.equal(pyOut.ok, true);
      assert.equal(pyOut.bundle.outcome, "PRIVATE_EQUALITY_VERIFIED");
      assert.equal(pyOut.controls.length, 11);
      assert.deepEqual(
        pyOut.controls.map((c) => [c.name, c.actual, c.outcome]),
        nodeOut.controls.map((c) => [c.name, c.actual, c.outcome]),
      );
    }
    // A second run must produce a different artifact and anchor: keys, invoice,
    // blindings and proof nonces all come from the CSPRNG.
    const anchor1Text = fs.readFileSync(anchorOut, "utf8");
    const out2 = path.join(tmp, "artifacts2.json");
    const run2 = runGenerator(out2);
    assert.equal(run2.status, 0, run2.stderr);
    assert.notEqual(fs.readFileSync(out, "utf8"), fs.readFileSync(out2, "utf8"));
    assert.notEqual(fs.readFileSync(anchorOut, "utf8"), anchor1Text);
    const anchor1 = JSON.parse(anchor1Text);
    const artifact2 = JSON.parse(fs.readFileSync(out2, "utf8"));
    assert.notEqual(anchor1.root.publicKeyHex, artifact2.trust.root.publicKeyHex);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("VF-CG-02: public source and artifact hold no deterministic secrets or hidden invoice values", () => {
  const bannedInSource = [
    "\"11\".repeat(32)",
    "\"22\".repeat(32)",
    "\"33\".repeat(32)",
    "\"44\".repeat(32)",
    "synthetic-deterministic",
    "\"V-7\"",
    "\"V-8\"",
    "\"4200\"",
    "\"T-4\"",
    "\"VF-CG-01\"",
    "seededKey",
    "function scalar(",
    "keyFromSeed",
  ];
  for (const token of bannedInSource) {
    assert.equal(RUN_SOURCE.includes(token), false, "run.mjs still hardcodes: " + token);
  }
  assert.equal(RUN_SOURCE.includes("generateKeyPairSync"), true);
  assert.equal(RUN_SOURCE.includes("randomBytes"), true);
  assert.equal(ARTIFACT.fixture, "VF-CG-02");
  assert.equal(ARTIFACT.disclosure.invoice_disclosed, false);
  assert.equal(ARTIFACT.disclosure.invoice_digest_disclosed, false);
  assert.equal(ARTIFACT.disclosure.blindings_disclosed, false);
  assert.equal(ARTIFACT.negativeControls.length, 11);
  assert.deepEqual(
    Object.fromEntries(ARTIFACT.negativeControls.map((c) => [c.name, c.expect.codes])),
    EXPECTED_CONTROLS,
  );
  assert.equal(ARTIFACT.bundle.authorityGrants.approver.issuer.publicKeyHex, ARTIFACT.trust.root.publicKeyHex);
  assert.equal(ARTIFACT.trust.root.publicKeyHex, JSON.parse(ANCHOR_TEXT).root.publicKeyHex);
  assert.equal(ARTIFACT.trust.root.keyId, JSON.parse(ANCHOR_TEXT).root.keyId);
  assert.match(ARTIFACT.trust.root.publicKeyHex, /^[0-9a-f]{64}$/);
  assert.equal(ARTIFACT.crypto.group.id, "RFC3526-2048-MODP-14");
  assert.equal(ARTIFACT.crypto.group.primeHex.length, 512);
  assert.equal(ARTIFACT.crypto.group.g, "4");
  assert.ok(ARTIFACT.crypto.group.h.length >= 128 && ARTIFACT.crypto.group.h !== "1");
  assert.equal(/"(witness|seed|privateKey|blinding|nonce|invoice)"\s*:/.test(ARTIFACT_TEXT), false);

  // Long hex/base64 runs are group elements, signatures and digests; strip
  // them and assert no withheld legacy invoice token appears as readable text.
  const readableArtifact = ARTIFACT_TEXT.replace(/[0-9a-f]{32,}/g, "").replace(/[A-Za-z0-9+/]{32,}={0,2}/g, "");
  const readableAnchor = ANCHOR_TEXT.replace(/[0-9a-f]{32,}/g, "").replace(/[A-Za-z0-9+/]{32,}={0,2}/g, "");
  for (const token of ["V-7", "V-8", "4200", "T-4", "VF-CG-01", "synthetic-deterministic"]) {
    assert.equal(readableArtifact.includes(token), false, "artifact leaks hidden token: " + token);
    assert.equal(readableAnchor.includes(token), false, "trust anchor leaks hidden token: " + token);
  }
  const proof = ARTIFACT.bundle.equalityProof;
  assert.equal(proof.profile, "VF/EQ-PROOF/v1");
  assert.equal(proof.group, "RFC3526-2048-MODP-14");
  assert.equal(proof.commitments.approved, ARTIFACT.bundle.approvalStatement.commitment);
  assert.equal(proof.commitments.executed, ARTIFACT.bundle.executionStatement.commitment);
  assert.match(proof.challenge, /^[0-9a-f]{64}$/);
  assert.equal(ARTIFACT.bundle.approvalStatement.signer.principal, "human:vf-operator-7");
  assert.equal(ARTIFACT.bundle.approvalStatement.signer.role, "TREASURY_APPROVER");
  assert.equal(ARTIFACT.bundle.executionStatement.signer.principal, "agent:vaultfire-mock-agent");
  assert.equal(ARTIFACT.bundle.executionStatement.signer.role, "PAYMENT_PREPARER");

  // The shared wire-format schema parses and its required bundle fields match
  // the committed artifact shape.
  const schema = JSON.parse(fs.readFileSync(path.join(DIR, "wire-format-v1.schema.json"), "utf8"));
  assert.equal(schema.$defs.grant.properties.schema.const, "vf.authority-grant/1");
  assert.equal(schema.$defs.approvalStatement.properties.schema.const, "vf.approval-statement/1");
  assert.equal(schema.$defs.executionStatement.properties.schema.const, "vf.execution-statement/1");
  for (const key of schema.$defs.grant.required) {
    assert.equal(Object.hasOwn(ARTIFACT.bundle.authorityGrants.approver, key), true, "grant missing " + key);
    assert.equal(Object.hasOwn(ARTIFACT.bundle.authorityGrants.agent, key), true, "grant missing " + key);
  }
  for (const key of schema.$defs.approvalStatement.required) {
    assert.equal(Object.hasOwn(ARTIFACT.bundle.approvalStatement, key), true, "approval missing " + key);
  }
  for (const key of schema.$defs.executionStatement.required) {
    assert.equal(Object.hasOwn(ARTIFACT.bundle.executionStatement, key), true, "execution missing " + key);
  }
  for (const key of schema.$defs.equalityProof.required) {
    assert.equal(Object.hasOwn(ARTIFACT.bundle.equalityProof, key), true, "proof missing " + key);
  }
});

test("VF-CG-02: trust anchor is required and both verifiers fail closed on a mismatch", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cg-02-trust-"));
  try {
    // Artifact trust section changed, anchor untouched.
    const badArtifact = clone(ARTIFACT);
    badArtifact.trust.root.publicKeyHex = "00".repeat(32);
    const badArtifactPath = writeCase(tmp, "bad-artifact", badArtifact);
    const nodeV = runNodeVerifier(badArtifactPath, ["--trust", ANCHOR_PATH, "--json"]);
    assert.equal(nodeV.status, 1);
    const nodeOut = JSON.parse(nodeV.stdout);
    assert.equal(nodeOut.ok, false);
    assert.equal(nodeOut.bundle.outcome, "FAILED");
    assert.ok(nodeOut.bundle.codes.includes("TRUST_ROOT_MISMATCH"));
    if (HAS_PYTHON) {
      const pyV = runPy(badArtifactPath, ["--trust", ANCHOR_PATH, "--json"]);
      assert.equal(pyV.status, 1);
      const pyOut = JSON.parse(pyV.stdout);
      assert.equal(pyOut.ok, false);
      assert.ok(pyOut.bundle.codes.includes("TRUST_ROOT_MISMATCH"));
    }

    // Anchor file changed to a different key.
    const badAnchor = clone(JSON.parse(ANCHOR_TEXT));
    badAnchor.root.publicKeyHex = "11".repeat(32);
    badAnchor.root.keyId = "sha256:" + "0".repeat(64);
    const badAnchorPath = path.join(tmp, "bad-anchor.trust.json");
    fs.writeFileSync(badAnchorPath, JSON.stringify(badAnchor, null, 2), "utf8");
    const nodeBadAnchor = runNodeVerifier(ARTIFACT_PATH, ["--trust", badAnchorPath, "--json"]);
    assert.equal(nodeBadAnchor.status, 1);
    const nodeBadOut = JSON.parse(nodeBadAnchor.stdout);
    assert.ok(nodeBadOut.bundle.codes.includes("TRUST_ROOT_MISMATCH"));
    assert.equal(nodeBadOut.trust_anchor.problems.includes("TRUST_ROOT_MISMATCH"), true);
    if (HAS_PYTHON) {
      const pyBadAnchor = runPy(ARTIFACT_PATH, ["--trust", badAnchorPath, "--json"]);
      assert.equal(pyBadAnchor.status, 1);
      const pyBadOut = JSON.parse(pyBadAnchor.stdout);
      assert.ok(pyBadOut.bundle.codes.includes("TRUST_ROOT_MISMATCH"));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("VF-CG-02: Python verifier imports only Python stdlib and no CoreGuard code", () => {
  const imports = [...PY_SOURCE.matchAll(/^(?:import|from)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(imports)].sort(), ["base64", "hashlib", "json", "os", "re", "sys"]);
  assert.equal(PY_SOURCE.includes("packages/"), false);
  assert.equal(PY_SOURCE.includes("subprocess"), false);
  assert.equal(PY_SOURCE.includes("socket"), false);
  assert.equal(PY_SOURCE.includes("urllib"), false);
});

test("VF-CG-02: Node/OpenSSL verifier imports only Node built-ins and no CoreGuard code", () => {
  const imports = [...NODE_SOURCE.matchAll(/^import\s+[^"]*"([^"]+)"/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(imports)].sort(), ["node:crypto", "node:fs", "node:path", "node:url"]);
  assert.equal(NODE_SOURCE.includes("packages/"), false);
  assert.equal(NODE_SOURCE.includes("import("), false);
  assert.equal(NODE_SOURCE.includes("node:child_process"), false);
  assert.equal(NODE_SOURCE.includes("createPublicKey"), true);
});

test("VF-CG-02: both independent verifiers agree on the committed artifact and every negative control", { skip: HAS_PYTHON ? false : "python3 not installed" }, () => {
  const pyV = runPy(ARTIFACT_PATH, ["--json"]);
  assert.equal(pyV.status, 0, pyV.stderr + pyV.stdout);
  const pyOut = JSON.parse(pyV.stdout);
  const nodeV = runNodeVerifier(ARTIFACT_PATH, ["--json"]);
  assert.equal(nodeV.status, 0, nodeV.stderr + nodeV.stdout);
  const nodeOut = JSON.parse(nodeV.stdout);
  assert.equal(pyOut.ok, true);
  assert.equal(nodeOut.ok, true);
  assert.equal(pyOut.bundle.outcome, nodeOut.bundle.outcome);
  assert.deepEqual(pyOut.bundle.codes, nodeOut.bundle.codes);
  assert.equal(pyOut.controls.length, 11);
  assert.equal(nodeOut.controls.length, 11);
  for (let i = 0; i < pyOut.controls.length; i += 1) {
    assert.equal(pyOut.controls[i].name, nodeOut.controls[i].name);
    assert.deepEqual(pyOut.controls[i].actual, nodeOut.controls[i].actual);
    assert.equal(pyOut.controls[i].outcome, nodeOut.controls[i].outcome);
  }
  assert.equal(pyOut.trust_anchor.root_key_id, nodeOut.trust_anchor.root_key_id);
  assert.equal(pyOut.trust_anchor.sha256, nodeOut.trust_anchor.sha256);
});

test("VF-CG-02: pure-Python Ed25519 verifier matches the RFC 8032 test vector", { skip: HAS_PYTHON ? false : "python3 not installed" }, () => {
  const script = [
    "import sys",
    "sys.path.insert(0, " + JSON.stringify(DIR) + ")",
    "import verify_independent as v",
    "pub = bytes.fromhex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')",
    "sig = bytes.fromhex('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b')",
    "assert v.ed25519_verify(pub, b'', sig) is True",
    "bad = bytearray(sig)",
    "bad[0] ^= 1",
    "assert v.ed25519_verify(pub, b'', bytes(bad)) is False",
    "print('RFC8032_OK')",
  ].join("\n");
  const run = spawnSync(PYTHON3, ["-c", script], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "RFC8032_OK");
});

test("VF-CG-02: OpenSSL Ed25519 path matches RFC 8032 test vector 1 and rejects a mutation", () => {
  const prefix = Buffer.from("302a300506032b6570032100", "hex");
  const pub = Buffer.from("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "hex");
  const sig = Buffer.from("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b", "hex");
  const key = createPublicKey({ key: Buffer.concat([prefix, pub]), format: "der", type: "spki" });
  assert.equal(cryptoVerify(null, Buffer.alloc(0), key, sig), true);
  const bad = Buffer.from(sig);
  bad[0] ^= 1;
  assert.equal(cryptoVerify(null, Buffer.alloc(0), key, bad), false);
});

test("VF-CG-02: Python verifier accepts the bundle and every negative control lands on its exact code", { skip: HAS_PYTHON ? false : "python3 not installed" }, () => {
  const run = runPy(ARTIFACT_PATH, ["--json"]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const out = JSON.parse(run.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.bundle.outcome, "PRIVATE_EQUALITY_VERIFIED");
  assert.deepEqual(out.bundle.codes, []);
  assert.equal(out.bundle_pass, true);
  assert.equal(out.controls.length, 11);
  for (const control of out.controls) {
    assert.equal(control.pass, true, control.name + " expected " + JSON.stringify(control.expected) + " got " + JSON.stringify(control.actual));
    assert.deepEqual(control.actual, EXPECTED_CONTROLS[control.name]);
    assert.equal(control.outcome, "FAILED");
  }
});

test("VF-CG-02: Node/OpenSSL verifier accepts the bundle and every negative control lands on its exact code", () => {
  const run = runNodeVerifier(ARTIFACT_PATH, ["--json"]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const out = JSON.parse(run.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.bundle.outcome, "PRIVATE_EQUALITY_VERIFIED");
  assert.deepEqual(out.bundle.codes, []);
  assert.equal(out.bundle_pass, true);
  assert.equal(out.controls.length, 11);
  for (const control of out.controls) {
    assert.equal(control.pass, true, control.name + " expected " + JSON.stringify(control.expected) + " got " + JSON.stringify(control.actual));
    assert.deepEqual(control.actual, EXPECTED_CONTROLS[control.name]);
    assert.equal(control.outcome, "FAILED");
  }
});

test("VF-CG-02: malformed inputs, field tampering and anchor faults fail closed without crashing either verifier", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cg-02-malformed-"));
  try {
    const P = BigInt("0x" + ARTIFACT.crypto.group.primeHex);
    const Q = (P - 1n) / 2n;
    const mutations = [
      ["missing_proof", (a) => { delete a.bundle.equalityProof; }, "MALFORMED_BUNDLE"],
      ["unknown_proof_profile", (a) => { a.bundle.equalityProof.profile = "VF/EQ-PROOF/v99"; }, "EQUALITY_PROOF_INVALID"],
      ["non_hex_commitment", (a) => { a.bundle.approvalStatement.commitment = "zz-not-hex"; }, "EQUALITY_PROOF_INVALID"],
      ["identity_commitment", (a) => { a.bundle.approvalStatement.commitment = "1"; }, "EQUALITY_PROOF_INVALID"],
      ["non_subgroup_commitment", (a) => {
        const bad = (P - 1n).toString(16);
        a.bundle.approvalStatement.commitment = bad;
        a.bundle.equalityProof.commitments.approved = bad;
      }, "EQUALITY_PROOF_INVALID"],
      ["response_out_of_range", (a) => { a.bundle.equalityProof.responseMessage = Q.toString(16); }, "EQUALITY_PROOF_INVALID"],
      ["truncated_signature", (a) => { a.bundle.approvalStatement.signature = Buffer.alloc(32).toString("base64"); }, "APPROVAL_SIGNATURE_INVALID"],
      ["invalid_base64_signature", (a) => { a.bundle.approvalStatement.signature = "not base64!!!"; }, "APPROVAL_SIGNATURE_INVALID"],
      ["string_epoch", (a) => { a.bundle.approvalStatement.approvalEpoch = String(ARTIFACT.bundle.approvalStatement.approvalEpoch); }, "MALFORMED_BUNDLE"],
      ["missing_grant_subject", (a) => { delete a.bundle.authorityGrants.approver.subject; }, "GRANT_SIGNATURE_INVALID"],
      ["trust_root_mismatch", (a) => { a.trust.root.publicKeyHex = "22".repeat(32); }, "TRUST_ROOT_MISMATCH"],
      ["missing_controls", (a) => { delete a.negativeControls; }, "__ERROR__"],
    ];
    for (const [name, mutate, expectedCode] of mutations) {
      const bad = clone(ARTIFACT);
      mutate(bad);
      const badPath = writeCase(tmp, name, bad);
      const nodeV = runNodeVerifier(badPath, ["--trust", ANCHOR_PATH, "--json"]);
      assert.equal(nodeV.status, 1, name + ": node verifier must reject");
      assert.equal(nodeV.stderr.includes("at "), false, name + ": node verifier crashed: " + nodeV.stderr);
      const nodeOut = JSON.parse(nodeV.stdout);
      assert.equal(nodeOut.ok, false, name);
      if (expectedCode === "__ERROR__") {
        assert.ok(nodeOut.error, name + ": expected a managed error");
      } else {
        assert.equal(nodeOut.bundle.outcome, "FAILED", name);
        assert.ok(nodeOut.bundle.codes.includes(expectedCode), name + ": codes=" + JSON.stringify(nodeOut.bundle.codes));
      }
      if (HAS_PYTHON) {
        const pyV = runPy(badPath, ["--trust", ANCHOR_PATH, "--json"]);
        assert.equal(pyV.status, 1, name + ": python verifier must reject");
        assert.equal(pyV.stderr.includes("Traceback"), false, name + ": python verifier crashed: " + pyV.stderr);
        const pyOut = JSON.parse(pyV.stdout);
        assert.equal(pyOut.ok, false, name);
        if (expectedCode === "__ERROR__") {
          assert.ok(pyOut.error, name + ": expected a managed error");
        } else {
          assert.equal(pyOut.bundle.outcome, "FAILED", name);
          assert.ok(pyOut.bundle.codes.includes(expectedCode), name + ": codes=" + JSON.stringify(pyOut.bundle.codes));
        }
      }
    }
    // Invalid JSON on disk must also fail closed as a managed JSON error.
    const brokenPath = path.join(tmp, "broken.json");
    fs.writeFileSync(brokenPath, "{ not valid json", "utf8");
    for (const [label, run] of [["node", runNodeVerifier], ["python", runPy]]) {
      if (label === "python" && !HAS_PYTHON) continue;
      const res = run(brokenPath, ["--trust", ANCHOR_PATH, "--json"]);
      assert.equal(res.status, 1, label);
      const out = JSON.parse(res.stdout);
      assert.equal(out.ok, false, label);
      assert.match(out.error, /invalid JSON/i);
      assert.equal(res.stderr.includes("Traceback"), false, label);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("VF-CG-02: local gate allows one verified approval and holds reuse and failures", () => {
  const consumed = new Set();
  const approvalId = ARTIFACT.bundle.approvalStatement.approvalId;
  const verified = { outcome: "PRIVATE_EQUALITY_VERIFIED", codes: [] };

  const first = decideExecution({ verification: verified, approvalId, consumedApprovals: consumed });
  assert.equal(first.decision, ALLOW);
  assert.deepEqual(first.codes, []);

  const reuse = decideExecution({ verification: verified, approvalId, consumedApprovals: consumed });
  assert.equal(reuse.decision, HOLD);
  assert.ok(reuse.codes.includes("APPROVAL_REUSED"));

  const otherApproval = decideExecution({
    verification: verified,
    approvalId: approvalId + "-2",
    consumedApprovals: consumed,
  });
  assert.equal(otherApproval.decision, ALLOW);

  const failed = decideExecution({
    verification: { outcome: "FAILED", codes: ["EQUALITY_PROOF_INVALID"] },
    approvalId: approvalId + "-3",
    consumedApprovals: consumed,
  });
  assert.equal(failed.decision, HOLD);
  assert.ok(failed.codes.includes("EQUALITY_PROOF_INVALID"));

  const dirtyVerified = decideExecution({
    verification: { outcome: "PRIVATE_EQUALITY_VERIFIED", codes: ["TRUST_ROOT_MISMATCH"] },
    approvalId: approvalId + "-4",
    consumedApprovals: consumed,
  });
  assert.equal(dirtyVerified.decision, HOLD);

  const missingId = decideExecution({ verification: verified, approvalId: "", consumedApprovals: consumed });
  assert.equal(missingId.decision, HOLD);

  // The committed verifier output drives the gate to ALLOW.
  const nodeOut = JSON.parse(runNodeVerifier(ARTIFACT_PATH, ["--json"]).stdout);
  const gateFromVerifier = decideExecution({
    verification: { outcome: nodeOut.bundle.outcome, codes: nodeOut.bundle.codes },
    approvalId: ARTIFACT.bundle.approvalStatement.approvalId,
    consumedApprovals: new Set(),
  });
  assert.equal(gateFromVerifier.decision, ALLOW);
  // A negative control's verifier result drives the gate to HOLD.
  const control = nodeOut.controls.find((c) => c.name === "mismatched_invoice_commitment");
  const gateFromControl = decideExecution({
    verification: { outcome: control.outcome, codes: control.actual },
    approvalId: approvalId,
    consumedApprovals: new Set(),
  });
  assert.equal(gateFromControl.decision, HOLD);
});

test("VF-CG-02: UNKNOWN never permits execution", () => {
  const inputs = [
    undefined,
    null,
    {},
    { outcome: "" },
    { outcome: "UNKNOWN" },
    { outcome: "UNKNOWN", codes: [] },
    { outcome: "SOME_FUTURE_OUTCOME", codes: [] },
    { outcome: "PRIVATE_EQUALITY_VERIFIED" },
    { outcome: "PRIVATE_EQUALITY_VERIFIED", codes: null },
  ];
  for (const verification of inputs) {
    const result = decideExecution({
      verification,
      approvalId: "VF-CG-02-APR-001",
      consumedApprovals: new Set(),
    });
    assert.equal(result.decision, HOLD, "verification=" + JSON.stringify(verification));
    assert.ok(
      result.codes.length > 0,
      "HOLD must carry a named code for " + JSON.stringify(verification),
    );
  }
  // Explicit UNKNOWN carries the named refusal code.
  assert.deepEqual(
    decideExecution({ verification: { outcome: "UNKNOWN", codes: [] }, approvalId: "x" }).codes,
    ["UNKNOWN_NOT_EXECUTABLE"],
  );
});
