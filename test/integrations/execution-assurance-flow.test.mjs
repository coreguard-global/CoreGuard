// End-to-end HOLD / DECLINE flow controls: no offer, acceptance, execution or
// handover artifact is created, and an operator cannot accidentally resume a
// blocked flow. Synthetic fixtures and test keys only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EVAL_NOW, verifyAssurance } from "../../examples/execution-assurance/assurance.mjs";
import {
  FLOW_STATE_SCHEMA,
  FlowError,
  findForbiddenFlowArtifacts,
  resumeAssuranceFlow,
  startAssuranceFlow,
} from "../../examples/execution-assurance/flow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const FLOW_CLI = path.join(ROOT, "examples", "execution-assurance", "flow.mjs");
const FORBIDDEN = ["offer.json", "acceptance.json", "execution.json", "packet.json"];

function snapshot(dir) {
  const out = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current).sort()) {
      const p = path.join(current, entry);
      const rel = path.relative(dir, p);
      const st = fs.statSync(p);
      if (st.isDirectory()) { out[rel + "/"] = "dir"; walk(p); }
      else out[rel] = Buffer.from(fs.readFileSync(p)).toString("base64");
    }
  };
  walk(dir);
  return out;
}

test("HOLD and DECLINE end-to-end flows create no offer, acceptance, execution or handover artifact", () => {
  for (const [verdict, expectedStatus] of [["hold", "BLOCKED_HOLD"], ["decline", "BLOCKED_DECLINE"]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-flow-${verdict}-`));
    try {
      const result = startAssuranceFlow({ outDir: dir, request: { verdict } });
      assert.equal(result.state.schema, FLOW_STATE_SCHEMA);
      assert.equal(result.state.verdict, verdict);
      assert.equal(result.state.status, expectedStatus);
      assert.equal(result.state.terminal, true);
      assert.equal(result.state.resumable, false);
      assert.equal(result.state.artifacts.created, false);
      assert.deepEqual(result.state.artifacts.files, []);
      assert.equal(result.state.artifacts.pack_dir, null);
      assert.equal(result.artifactsCreated, false);
      assert.deepEqual(result.forbiddenArtifacts, []);
      assert.deepEqual(findForbiddenFlowArtifacts(dir), []);

      // The decision record and terminal state are the only files written.
      assert.deepEqual(fs.readdirSync(dir).sort(), ["decision.json", "flow-state.json"]);
      for (const name of FORBIDDEN) {
        assert.equal(fs.existsSync(path.join(dir, name)), false, `${verdict}: ${name} must not exist`);
        assert.equal(fs.existsSync(path.join(dir, "pack", name)), false, `${verdict}: pack/${name} must not exist`);
      }
      assert.equal(fs.existsSync(path.join(dir, "pack")), false, `${verdict}: no pack directory is created`);
      assert.equal(fs.existsSync(path.join(dir, "trust-anchor.json")), false, `${verdict}: no anchor is created`);
      assert.equal(result.decision.verdict, verdict);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("an operator cannot resume a HOLD or DECLINE flow, even after editing the state flags", () => {
  for (const verdict of ["hold", "decline"]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-flow-resume-${verdict}-`));
    try {
      startAssuranceFlow({ outDir: dir, request: { verdict } });
      const before = snapshot(dir);

      // Normal resume path refuses and leaves the directory byte-identical.
      assert.throws(
        () => resumeAssuranceFlow({ dir }),
        (error) => error instanceof FlowError && error.code === "FLOW_TERMINAL_BLOCKED" && /cannot be resumed/.test(error.message),
      );
      assert.deepEqual(snapshot(dir), before, `${verdict}: refused resume must not create or alter files`);
      assert.deepEqual(findForbiddenFlowArtifacts(dir), []);

      // Accidental/tampered state edit cannot bypass the stored decision verdict.
      const statePath = path.join(dir, "flow-state.json");
      const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
      state.status = "READY_FOR_EXECUTION";
      state.terminal = false;
      state.resumable = true;
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
      const tampered = snapshot(dir);
      assert.throws(
        () => resumeAssuranceFlow({ dir }),
        (error) => error instanceof FlowError && error.code === "FLOW_DECISION_NOT_ALLOWED",
      );
      assert.deepEqual(snapshot(dir), tampered, `${verdict}: tampered resume must not create or alter files`);
      assert.deepEqual(findForbiddenFlowArtifacts(dir), []);

      // Operator CLI also exits 2 and prints the named refusal on the clean flow.
      const cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-flow-cli-${verdict}-`));
      try {
        startAssuranceFlow({ outDir: cleanDir, request: { verdict } });
        const cliBefore = snapshot(cleanDir);
        const run = spawnSync(process.execPath, [FLOW_CLI, "resume", "--dir", cleanDir], { cwd: ROOT, encoding: "utf8" });
        assert.equal(run.status, 2, run.stdout + run.stderr);
        assert.match(run.stderr, /FLOW: REFUSED FLOW_TERMINAL_BLOCKED/);
        assert.deepEqual(snapshot(cleanDir), cliBefore);
        assert.deepEqual(findForbiddenFlowArtifacts(cleanDir), []);
      } finally {
        fs.rmSync(cleanDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("ALLOW flow creates the bound chain only on resume and then refuses a second resume", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-flow-allow-"));
  try {
    const started = startAssuranceFlow({ outDir: dir, request: { verdict: "allow" } });
    assert.equal(started.state.status, "READY_FOR_EXECUTION");
    assert.equal(started.state.resumable, true);
    assert.equal(started.state.terminal, false);
    assert.equal(started.artifactsCreated, false);
    assert.deepEqual(findForbiddenFlowArtifacts(dir), []);

    const resumed = resumeAssuranceFlow({ dir });
    assert.equal(resumed.state.status, "COMPLETED");
    assert.equal(resumed.state.terminal, true);
    assert.equal(resumed.state.resumable, false);
    assert.equal(resumed.artifactsCreated, true);
    assert.deepEqual(resumed.state.artifacts.files, [
      "acceptance.json", "decision.json", "decision_attestation.json",
      "execution.json", "manifest.json", "offer.json", "packet.json", "scope.json",
    ]);
    for (const name of FORBIDDEN) assert.ok(fs.existsSync(path.join(resumed.packDir, name)), `${name} exists for ALLOW`);

    const verified = verifyAssurance(resumed.packDir, {
      anchorPath: resumed.anchorPath,
      anchorPin: resumed.pins.anchorPin,
      manifestPin: resumed.pins.manifestPin,
      now: EVAL_NOW,
    });
    assert.equal(verified.exitCode, 0, JSON.stringify(verified.failures) + JSON.stringify(verified.rejection));
    assert.equal(verified.outcome, "EXECUTION ASSURANCE VERIFIED");

    // A completed flow is terminal: a second resume refuses and changes nothing.
    const before = snapshot(dir);
    assert.throws(
      () => resumeAssuranceFlow({ dir }),
      (error) => error instanceof FlowError && error.code === "FLOW_TERMINAL_BLOCKED",
    );
    assert.deepEqual(snapshot(dir), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
