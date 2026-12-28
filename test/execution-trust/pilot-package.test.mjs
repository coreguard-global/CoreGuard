import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { writePilotPackage } from "../../scripts/execution-trust-pilot.mjs";
import { verifyBundleStandalone } from "../../examples/execution-trust/verify-bundle.mjs";

const COMMITTED_EVIDENCE = "docs/execution-trust/pilot-evidence";

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-pilot-pkg-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function sha256Hex(value) {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

test("prepared pilot package is deterministic, matches committed evidence and verifies independently", async () => {
  await withDir(async (dir) => {
    const caseData = JSON.parse(readFileSync("examples/execution-trust/pilot-case.json", "utf8"));
    const outA = join(dir, "pilot-a");
    const outB = join(dir, "pilot-b");
    const first = await writePilotPackage(caseData, outA);
    const second = await writePilotPackage(caseData, outB);

    assert.equal(first.report.status, "PILOT_REPORT_READY");
    assert.equal(Object.keys(first.report.acceptance).length, 14);
    assert.equal(Object.values(first.report.acceptance).every(Boolean), true);
    assert.equal(first.manifest.protocol, "CG-ET/1:PILOT-MANIFEST");
    assert.deepEqual(first.manifest, second.manifest);
    assert.equal(first.manifest.files["bundle.json"], second.manifest.files["bundle.json"]);

    const names = readdirSync(outA).sort();
    assert.deepEqual(names, readdirSync(outB).sort());
    assert.deepEqual(names, readdirSync(COMMITTED_EVIDENCE).sort());
    for (const name of names) {
      const generated = readFileSync(join(outA, name), "utf8");
      assert.equal(generated, readFileSync(join(outB, name), "utf8"), `${name} must be reproducible`);
      assert.equal(generated, readFileSync(join(COMMITTED_EVIDENCE, name), "utf8"), `${name} must match committed pilot evidence`);
    }

    const verifyPilot = spawnSync(
      process.execPath,
      ["examples/execution-trust/verify-pilot-evidence.mjs", "--dir", COMMITTED_EVIDENCE],
      { encoding: "utf8" }
    );
    assert.equal(verifyPilot.status, 0, verifyPilot.stderr);
    const pilotVerdict = JSON.parse(verifyPilot.stdout);
    assert.equal(pilotVerdict.ok, true);
    assert.equal(pilotVerdict.verdict, "VALID_PILOT_EVIDENCE_PACKAGE");
    assert.equal(Object.values(pilotVerdict.checks).every(Boolean), true);
    assert.equal(pilotVerdict.bundle.recordCount, 8);

    const verifyBundleCli = spawnSync(
      process.execPath,
      ["examples/execution-trust/verify-bundle.mjs", "--bundle", join(COMMITTED_EVIDENCE, "bundle.json")],
      { encoding: "utf8" }
    );
    assert.equal(verifyBundleCli.status, 0, verifyBundleCli.stderr);
    const bundleVerdict = JSON.parse(verifyBundleCli.stdout);
    assert.equal(bundleVerdict.ok, true);
    assert.equal(bundleVerdict.verdict, "VALID_EVIDENCE_CHAIN");
    assert.equal(bundleVerdict.recordCount, 8);

    const bundle = JSON.parse(readFileSync(join(COMMITTED_EVIDENCE, "bundle.json"), "utf8"));
    const direct = verifyBundleStandalone(bundle);
    assert.equal(direct.ok, true);
    assert.equal(direct.verdict, bundleVerdict.verdict);
    assert.equal(direct.head, bundleVerdict.head);
  });
});

test("pilot evidence verifier rejects altered artifacts and an altered bundle with a refreshed digest", async () => {
  await withDir(async (dir) => {
    const alteredArtifactDir = join(dir, "altered-artifact");
    cpSync(COMMITTED_EVIDENCE, alteredArtifactDir, { recursive: true });
    const readmePath = join(alteredArtifactDir, "report.md");
    writeFileSync(readmePath, `${readFileSync(readmePath, "utf8")}\nTAMPERED\n`, "utf8");
    const artifactCheck = spawnSync(
      process.execPath,
      ["examples/execution-trust/verify-pilot-evidence.mjs", "--dir", alteredArtifactDir],
      { encoding: "utf8" }
    );
    assert.equal(artifactCheck.status, 1);
    const artifactVerdict = JSON.parse(artifactCheck.stdout);
    assert.equal(artifactVerdict.ok, false);
    assert.equal(artifactVerdict.checks.artifactDigests, false);
    assert.equal(artifactVerdict.errors.some((entry) => entry.code === "DIGEST_MISMATCH"), true);

    const alteredBundleDir = join(dir, "altered-bundle");
    cpSync(COMMITTED_EVIDENCE, alteredBundleDir, { recursive: true });
    const bundlePath = join(alteredBundleDir, "bundle.json");
    const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
    bundle.records[0].record.payee = "attacker-controlled-supplier";
    const alteredBundleText = `${JSON.stringify(bundle, null, 2)}\n`;
    writeFileSync(bundlePath, alteredBundleText, "utf8");
    const manifestPath = join(alteredBundleDir, "pilot-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.files["bundle.json"] = `sha256:${sha256Hex(alteredBundleText)}`;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const bundleCheck = spawnSync(
      process.execPath,
      ["examples/execution-trust/verify-pilot-evidence.mjs", "--dir", alteredBundleDir],
      { encoding: "utf8" }
    );
    assert.equal(bundleCheck.status, 1);
    const bundleVerdict = JSON.parse(bundleCheck.stdout);
    assert.equal(bundleVerdict.ok, false);
    assert.equal(bundleVerdict.checks.artifactDigests, true);
    assert.equal(bundleVerdict.checks.bundleValid, false);
    assert.equal(bundleVerdict.checks.transcriptParity, false);
    assert.equal(bundleVerdict.errors.some((entry) => entry.code === "BUNDLE_INVALID"), true);
  });
});
