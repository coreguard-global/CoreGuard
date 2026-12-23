import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DIR = path.join(ROOT, "examples", "vaultfire-vf-cg-02-private-equality");
const ARTIFACT_PATH = path.join(DIR, "artifacts.json");
const VERIFIER_PATH = path.join(DIR, "verify_independent.py");
const ARTIFACT_TEXT = fs.readFileSync(ARTIFACT_PATH, "utf8");
const ARTIFACT = JSON.parse(ARTIFACT_TEXT);
const VERIFIER_SOURCE = fs.readFileSync(VERIFIER_PATH, "utf8");
const HAS_PYTHON = spawnSync("python3", ["--version"], { encoding: "utf8" }).status === 0;

const EXPECTED_CONTROLS = {
  tampered_proof_response: ["EQUALITY_PROOF_INVALID"],
  mismatched_invoice_commitment: ["EQUALITY_PROOF_INVALID"],
  tampered_approval_signature: ["APPROVAL_SIGNATURE_INVALID"],
  tampered_execution_signature: ["EXECUTION_SIGNATURE_INVALID"],
  tampered_grant_signature: ["GRANT_SIGNATURE_INVALID"],
  rogue_approver_key: ["AUTHORITY_KEY_MISMATCH"],
  expired_authority: ["AUTHORITY_EXPIRED"],
};

test("VF-CG-02: generator reproduces the committed artifact byte for byte", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cg-02-"));
  try {
    const out = path.join(tmp, "artifacts.json");
    const run = spawnSync(process.execPath, [path.join(DIR, "run.mjs"), "--out", out, "--quiet"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.readFileSync(out, "utf8"), ARTIFACT_TEXT);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("VF-CG-02: artifact hides invoice values and discloses only commitments, proof, grants and statements", () => {
  assert.equal(ARTIFACT.fixture, "VF-CG-02");
  assert.equal(ARTIFACT.disclosure.invoice_disclosed, false);
  assert.equal(ARTIFACT.disclosure.invoice_digest_disclosed, false);
  assert.equal(ARTIFACT.disclosure.blindings_disclosed, false);
  assert.equal(ARTIFACT.trust.root.publicKeyHex, "d04ab232742bb4ab3a1368bd4615e4e6d0224ab71a016baf8520a332c9778737");
  assert.equal(ARTIFACT.crypto.group.id, "RFC3526-2048-MODP-14");
  assert.equal(ARTIFACT.crypto.group.primeHex.length, 512);
  assert.equal(ARTIFACT.crypto.group.g, "4");
  assert.ok(ARTIFACT.crypto.group.h.length >= 128 && ARTIFACT.crypto.group.h !== "1");

  // Long hex/base64 runs are group elements, signatures and digests; strip
  // them and assert none of the hidden invoice values appears as readable text.
  const readable = ARTIFACT_TEXT.replace(/[0-9a-f]{32,}/g, "").replace(/[A-Za-z0-9+/]{32,}={0,2}/g, "");
  for (const token of ["V-7", "V-8", "4200", "T-4", "VF-CG-01"]) {
    assert.equal(readable.includes(token), false, "artifact leaks hidden token: " + token);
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
  assert.equal(ARTIFACT.negativeControls.length, 7);
  assert.deepEqual(
    Object.fromEntries(ARTIFACT.negativeControls.map((c) => [c.name, c.expect.codes])),
    EXPECTED_CONTROLS,
  );
});

test("VF-CG-02: independent verifier imports only Python stdlib and no CoreGuard code", () => {
  const imports = [...VERIFIER_SOURCE.matchAll(/^(?:import|from)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(imports)].sort(), ["base64", "hashlib", "json", "os", "re", "sys"]);
  assert.equal(VERIFIER_SOURCE.includes("packages/"), false);
  assert.equal(VERIFIER_SOURCE.includes("subprocess"), false);
  assert.equal(VERIFIER_SOURCE.includes("socket"), false);
  assert.equal(VERIFIER_SOURCE.includes("urllib"), false);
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
  const run = spawnSync("python3", ["-c", script], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "RFC8032_OK");
});

test("VF-CG-02: independent Python verifier accepts the bundle and every negative control lands on its exact code", { skip: HAS_PYTHON ? false : "python3 not installed" }, () => {
  const run = spawnSync("python3", [VERIFIER_PATH, ARTIFACT_PATH, "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const out = JSON.parse(run.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.bundle.outcome, "PRIVATE_EQUALITY_VERIFIED");
  assert.deepEqual(out.bundle.codes, []);
  assert.equal(out.bundle_pass, true);
  assert.equal(out.controls.length, 7);
  for (const control of out.controls) {
    assert.equal(control.pass, true, control.name + " expected " + JSON.stringify(control.expected) + " got " + JSON.stringify(control.actual));
    assert.deepEqual(control.actual, EXPECTED_CONTROLS[control.name]);
    assert.equal(control.outcome, "FAILED");
  }
});
